pub(crate) mod diagnostics;

use super::files::{self, CLIENTS, DIAGNOSTICS, SESSIONS, TOKENS};
use super::keychain::{self, Account, Keyring, SystemKeyring};
use super::lock::AuthLock;
use super::{ClientRegistration, StorageMode, StoredToken, timestamp};
use crate::{Failure, configuration};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::env;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use time::OffsetDateTime;

const KEYCHAIN_UNAVAILABLE: &str = "System keychain is unavailable.";

pub(super) struct LocalAuth {
    pub(super) scope: String,
    namespace: String,
    pub(super) mode: StorageMode,
    canonical: PathBuf,
    config_path: PathBuf,
    state_dir: PathBuf,
    legacy: Vec<PathBuf>,
    keyring: Box<dyn Keyring>,
}

pub(super) struct LogoutOutcome {
    pub(super) keychain_duplicates: Vec<Account>,
    pub(super) keychain_needs_attention: Vec<Account>,
    pub(super) result: Result<(), Failure>,
}

fn canonical_auth_dir() -> Option<PathBuf> {
    crate::app_config::config_dir().map(|dir| dir.join("auth"))
}

fn session_namespace(scope: &str) -> &str {
    scope.trim_end_matches('/')
}

impl LocalAuth {
    pub(super) fn configured(scope: String) -> Result<Self, Failure> {
        Self::resolve(scope).map_err(super::StorageError::into_failure)
    }

    pub(super) fn resolve(scope: String) -> Result<Self, super::StorageError> {
        let (mode, config_path) = super::storage_mode()?;
        let mut storage = Self::open(scope, mode)?;
        storage.config_path = config_path;
        Ok(storage)
    }

    pub(super) fn for_logout(scope: String) -> Result<Self, Failure> {
        // Keep cleanup available even when auth configuration is malformed.
        let mode = super::storage_mode().map_or(StorageMode::Keychain, |(mode, _)| mode);
        Self::open(scope, mode)
    }

    pub(super) fn open(scope: String, mode: StorageMode) -> Result<Self, Failure> {
        let home = env::home_dir()
            .ok_or_else(|| configuration("Could not locate the GitHits auth directory."))?;
        let canonical = canonical_auth_dir()
            .ok_or_else(|| configuration("Could not locate the GitHits config directory."))?;
        let state_dir = home.join(".githits");
        let legacy = std::iter::once(state_dir.clone())
            .chain(crate::app_config::mac_legacy_config_dir().map(|dir| dir.join("auth")))
            .collect();
        Ok(Self {
            namespace: session_namespace(&scope).to_owned(),
            scope,
            mode,
            config_path: canonical.with_file_name("config.toml"),
            canonical,
            state_dir,
            legacy,
            keyring: Box::new(SystemKeyring),
        })
    }

    pub(super) fn has_recent_session(scope: &str) -> bool {
        canonical_auth_dir().is_some_and(|dir| {
            files::has_recent_session(&dir, session_namespace(scope), OffsetDateTime::now_utc())
        })
    }

    pub(super) fn location(&self) -> String {
        match self.mode {
            StorageMode::File => self.canonical.display().to_string(),
            StorageMode::Keychain => match env::consts::OS {
                "macos" => "macOS Keychain (githits)",
                "windows" => "Windows Credential Manager (githits)",
                _ => "System keychain (githits)",
            }
            .into(),
        }
    }

    pub(super) fn load_tokens(&self) -> Result<Option<StoredToken>, Failure> {
        let lock = match self.mode {
            StorageMode::Keychain => AuthLock::acquire_keychain_read(&self.state_dir),
            StorageMode::File => AuthLock::acquire(&self.state_dir).map(Some),
        }
        .map_err(file_error)?;
        self.read_tokens(lock.is_some())
    }

    fn read_tokens(&self, update_metadata: bool) -> Result<Option<StoredToken>, Failure> {
        let tokens = match self.mode {
            StorageMode::Keychain => keychain::load_tokens(self.keyring.as_ref(), &self.namespace)
                .map_err(|error| self.keychain_error(error))?,
            StorageMode::File => TOKENS
                .migrate(&self.namespace, &self.canonical, &self.legacy, "createdAt")
                .map_err(file_error)?,
        };
        if update_metadata {
            if let Some(tokens) = &tokens {
                files::save_metadata(&self.canonical, &self.namespace, tokens);
            } else {
                // A missing session invalidates its hint. Keep this best-effort
                // so a metadata write failure does not mask the auth result.
                let _ = SESSIONS.update(&self.canonical, &self.namespace, None);
            }
        }
        Ok(tokens)
    }

    pub(super) fn acquire(self: Arc<Self>) -> Result<LockedAuth, Failure> {
        let lock = AuthLock::acquire(&self.state_dir).map_err(file_error)?;
        Ok(LockedAuth {
            store: self,
            _lock: lock,
        })
    }

    pub(super) fn unavailable_keychain_settings(&self, message: &str) -> Option<String> {
        (self.mode == StorageMode::Keychain && message.starts_with(KEYCHAIN_UNAVAILABLE)).then(
            || {
                super::settings_path(&self.config_path)
                    .display()
                    .to_string()
            },
        )
    }

    fn keychain_error(&self, error: keyring_core::Error) -> Failure {
        if keychain::is_read_timeout(&error) {
            return Failure::new(
                keychain::READ_TIMEOUT_CODE,
                keychain::READ_TIMEOUT_MESSAGE,
                true,
            );
        }
        Failure::new(
            "UNKNOWN",
            format!(
                "{KEYCHAIN_UNAVAILABLE} GitHits did not save your sign-in details to an unencrypted file.\n\nOptions:\n  1. Unlock or fix your system keychain.\n  2. Use GITHITS_API_TOKEN for CI/automation.\n  3. If you accept storing your GitHits sign-in details unencrypted on disk, set:\n\n     [auth]\n     storage = \"file\"\n\n     in {}, or run with GITHITS_AUTH_STORAGE=file.\n\nWarning: file storage is plaintext. Use it only on machines where local file access is trusted.",
                self.config_path.display(),
            ),
            false,
        )
    }

    fn file_dirs(&self) -> impl Iterator<Item = &PathBuf> {
        std::iter::once(&self.canonical).chain(&self.legacy)
    }

    fn record_clear(&self, reason: ClearReason) {
        let _ = DIAGNOSTICS.update(
            &self.canonical,
            &self.namespace,
            Some(json!({ "reason": reason, "at": timestamp() })),
        );
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ClearReason {
    Logout,
    TerminalInvalidClient,
    TerminalInvalidRefreshToken,
}

pub(super) struct LockedAuth {
    store: Arc<LocalAuth>,
    _lock: AuthLock,
}

impl LockedAuth {
    pub(super) fn mode(&self) -> StorageMode {
        self.store.mode
    }

    pub(super) fn tokens(&self) -> Result<Option<StoredToken>, Failure> {
        self.store.read_tokens(true)
    }

    pub(super) fn client(&self) -> Result<Option<ClientRegistration>, Failure> {
        let store = &self.store;
        match store.mode {
            StorageMode::Keychain => {
                keychain::load_client(store.keyring.as_ref(), &store.namespace)
                    .map_err(|error| store.keychain_error(error))
            }
            StorageMode::File => CLIENTS
                .migrate(
                    &store.namespace,
                    &store.canonical,
                    &store.legacy,
                    "registeredAt",
                )
                .map_err(file_error),
        }
    }

    pub(super) fn save_session(
        &self,
        client: &ClientRegistration,
        tokens: &StoredToken,
    ) -> Result<(), Failure> {
        self.write_credentials(&self.store.namespace, Some(client), tokens)
    }

    pub(super) fn probe_persistence(&self) -> Result<(), Failure> {
        const PROBE: &str = "__githits_storage_probe__";
        const EPOCH: &str = "1970-01-01T00:00:00.000Z";
        let store = &self.store;
        let namespace = format!("{}/{PROBE}", store.namespace);
        let written = self.write_credentials(
            &namespace,
            Some(&ClientRegistration {
                client_id: PROBE.into(),
                client_secret: PROBE.into(),
                redirect_uri: "http://127.0.0.1:1/callback".into(),
                registered_at: EPOCH.into(),
            }),
            &StoredToken {
                access_token: PROBE.into(),
                refresh_token: Some(PROBE.into()),
                expires_at: Some(EPOCH.into()),
                created_at: Some(EPOCH.into()),
            },
        );
        let clear_tokens = match store.mode {
            StorageMode::Keychain => {
                keychain::clear(store.keyring.as_ref(), &namespace, Account::Tokens)
                    .map_err(|error| store.keychain_error(error))
            }
            StorageMode::File => TOKENS
                .update(&store.canonical, &namespace, None)
                .map_err(file_error),
        };
        let clear_client = self.clear_active_client(&namespace);
        let clear_metadata = SESSIONS
            .update(&store.canonical, &namespace, None)
            .map_err(file_error);
        written
            .and(clear_tokens)
            .and(clear_client)
            .and(clear_metadata)
    }

    pub(super) fn clear_rejected_client(
        &self,
        tokens: &StoredToken,
        client: &ClientRegistration,
    ) -> Result<(), Failure> {
        if self.tokens()?.as_ref() == Some(tokens) && self.client()?.as_ref() == Some(client) {
            self.clear_active_client(&self.store.namespace)?;
        }
        Ok(())
    }

    fn clear_active_client(&self, namespace: &str) -> Result<(), Failure> {
        let store = &self.store;
        match store.mode {
            StorageMode::Keychain => {
                keychain::clear(store.keyring.as_ref(), namespace, Account::Client)
                    .map_err(|error| store.keychain_error(error))
            }
            StorageMode::File => {
                let mut result = Ok(());
                for directory in store.file_dirs() {
                    result = result.and(CLIENTS.update(directory, namespace, None));
                }
                result.map_err(file_error)
            }
        }
    }

    pub(super) fn save_tokens(&self, tokens: &StoredToken) -> Result<(), Failure> {
        self.write_credentials(&self.store.namespace, None, tokens)
    }

    fn write_credentials(
        &self,
        namespace: &str,
        client: Option<&ClientRegistration>,
        tokens: &StoredToken,
    ) -> Result<(), Failure> {
        let store = &self.store;
        match store.mode {
            StorageMode::Keychain => {
                keychain::save_credentials(store.keyring.as_ref(), namespace, client, tokens)
                    .map_err(|error| store.keychain_error(error))?;
            }
            StorageMode::File => {
                if let Some(client) = client {
                    CLIENTS
                        .update(&store.canonical, namespace, Some(json!(client)))
                        .map_err(file_error)?;
                }
                TOKENS
                    .update(&store.canonical, namespace, Some(json!(tokens)))
                    .map_err(file_error)?;
            }
        }
        files::save_metadata(&store.canonical, namespace, tokens);
        Ok(())
    }

    pub(super) fn clear_terminal(&self, invalid_client: bool) -> Result<(), Failure> {
        let store = &self.store;
        let mut result = Ok(());
        match store.mode {
            StorageMode::Keychain => self.clear_keychain_best_effort(Account::Tokens)?,
            StorageMode::File => {
                for directory in store.file_dirs() {
                    let cleared = TOKENS.update(directory, &store.namespace, None);
                    result = result.and(cleared);
                }
            }
        }
        let clear_metadata = SESSIONS.update(&store.canonical, &store.namespace, None);
        result.and(clear_metadata).map_err(file_error)?;
        if invalid_client
            && let Err(error) = self.clear_active_client(&store.namespace)
            && error.code == keychain::READ_TIMEOUT_CODE
        {
            return Err(error);
        }
        store.record_clear(if invalid_client {
            ClearReason::TerminalInvalidClient
        } else {
            ClearReason::TerminalInvalidRefreshToken
        });
        Ok(())
    }

    fn clear_keychain_best_effort(&self, account: Account) -> Result<(), Failure> {
        let store = &self.store;
        match keychain::clear(store.keyring.as_ref(), &store.namespace, account) {
            Err(error) if keychain::is_read_timeout(&error) => Err(store.keychain_error(error)),
            _ => Ok(()),
        }
    }

    pub(super) fn logout(&self) -> LogoutOutcome {
        let outcome = self.clear_logout_credentials();
        if outcome.result.is_ok() {
            self.store.record_clear(ClearReason::Logout);
        }
        outcome
    }

    fn clear_logout_credentials(&self) -> LogoutOutcome {
        let store = &self.store;
        #[cfg(target_os = "linux")]
        if store.mode == StorageMode::File {
            let files = self.clear_logout_files();
            let mut keychain_duplicates = Vec::new();
            let mut keychain_needs_attention = Vec::new();
            for kind in [Account::Tokens, Account::Client] {
                match keychain::clear_inactive(store.keyring.as_ref(), &store.namespace, kind) {
                    Ok(keychain::InactiveDelete::NeedsPrompt) => {
                        keychain_needs_attention.push(kind)
                    }
                    Ok(keychain::InactiveDelete::Duplicate) => keychain_duplicates.push(kind),
                    Ok(keychain::InactiveDelete::Done) | Err(_) => {}
                }
            }
            return LogoutOutcome {
                keychain_duplicates,
                keychain_needs_attention,
                result: logout_result(None, files),
            };
        }

        let clear = |kind| keychain::clear(store.keyring.as_ref(), &store.namespace, kind);
        let tokens = clear(Account::Tokens);
        let client = clear(Account::Client);
        let keychain_error = match store.mode {
            StorageMode::File => None,
            StorageMode::Keychain => tokens.and(client).err(),
        };
        LogoutOutcome {
            keychain_duplicates: Vec::new(),
            keychain_needs_attention: Vec::new(),
            result: logout_result(keychain_error, self.clear_logout_files()),
        }
    }

    fn clear_logout_files(&self) -> Vec<String> {
        let store = &self.store;
        let mut problems = Vec::new();
        for directory in store.file_dirs() {
            for records in [TOKENS, CLIENTS] {
                if let Err(problem) = records.clear_confirmed(directory, &store.namespace) {
                    problems.push(problem);
                }
            }
        }
        if let Err(problem) = SESSIONS.clear_confirmed(&store.canonical, &store.namespace) {
            problems.push(problem);
        }
        problems
    }
}

fn logout_result(
    keychain: Option<keyring_core::Error>,
    mut problems: Vec<String>,
) -> Result<(), Failure> {
    let timeout = keychain.as_ref().is_some_and(keychain::is_read_timeout);
    if let Some(error) = keychain {
        let message = if timeout {
            keychain::READ_TIMEOUT_MESSAGE.to_owned()
        } else {
            logout_keychain_problem(env::consts::OS, &error)
        };
        problems.insert(0, message);
    }
    if problems.is_empty() {
        return Ok(());
    }
    let code = if timeout {
        keychain::READ_TIMEOUT_CODE
    } else {
        "UNKNOWN"
    };
    Err(Failure::new(code, problems.join("\n"), timeout))
}

fn logout_keychain_problem(os: &str, error: &keyring_core::Error) -> String {
    use keyring_core::Error;
    let unlock = "Unlock the keychain or allow access.";
    let (name, advice) = match os {
        "linux" => (
            "the Linux keychain",
            match error {
                Error::PlatformFailure(reason)
                    if reason.to_string() == keychain::DUPLICATE_ENTRIES =>
                {
                    "It holds more than one GitHits entry for this server. Remove them in your keychain app."
                }
                Error::NoStorageAccess(reason) if reason.to_string() == "PermissionDenied" => {
                    "Start your keychain service (for example GNOME Keyring)."
                }
                _ => unlock,
            },
        ),
        "windows" => (
            "Windows Credential Manager",
            "Allow access to Credential Manager.",
        ),
        "macos" => ("the macOS Keychain", unlock),
        _ => ("the system keychain", unlock),
    };
    format!("Could not remove your sign-in from {name}. You may still be signed in. {advice}")
}

pub(super) const FILE_ERROR_PREFIX: &str = "Could not access file auth: ";

pub(super) fn file_error(error: io::Error) -> Failure {
    Failure::new("UNKNOWN", format!("{FILE_ERROR_PREFIX}{error}"), false)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::Value;
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    const SCOPE: &str = "https://mcp.example.test";
    const OTHER: &str = "https://other.example.test";

    pub(in crate::auth) fn stalled_keychain_fixture() -> (tempfile::TempDir, LocalAuth) {
        struct StalledKeyring(keychain::read::ReadGate);

        impl Keyring for StalledKeyring {
            fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
                let (_release, wait) = std::sync::mpsc::channel::<()>();
                self.0.read(
                    account,
                    std::time::Duration::from_millis(5),
                    std::time::Duration::from_millis(75),
                    crate::auth::KEYCHAIN_WAIT_NOTICE
                        .try_with(Clone::clone)
                        .ok()
                        .flatten(),
                    move |_| {
                        let _ = wait.recv();
                        Ok(None)
                    },
                )
            }

            fn write(&self, _account: &str, _password: &str) -> keyring_core::Result<()> {
                panic!("a stalled read must not write credentials")
            }

            fn delete(&self, _account: &str) -> keyring_core::Result<()> {
                Err(keychain::read_timeout())
            }
        }

        let (home, mut store, _) = set_up();
        store.mode = StorageMode::Keychain;
        store.keyring = Box::new(StalledKeyring(keychain::read::ReadGate::default()));
        (home, store)
    }

    #[tokio::test]
    async fn stalled_keychain_read_releases_auth_lock_with_typed_failure() {
        let (_home, store) = stalled_keychain_fixture();
        let (error, lock_was_released) = crate::auth::session::blocking(move || {
            let error = store.load_tokens().err().expect("read times out");
            Ok((error, !store.state_dir.join("auth.lock").exists()))
        })
        .await
        .unwrap();
        assert!(lock_was_released);
        assert_eq!(error.code, keychain::READ_TIMEOUT_CODE);
        assert!(error.retryable);
    }

    #[tokio::test]
    async fn logout_does_not_report_completion_after_a_keychain_deadline() {
        let (_home, store) = stalled_keychain_fixture();
        crate::auth::session::blocking(move || {
            let store = Arc::new(store);
            let error = store.clone().acquire()?.logout().result.unwrap_err();
            assert_eq!(error.code, keychain::READ_TIMEOUT_CODE);
            assert!(matches!(
                DIAGNOSTICS.read(&store.canonical),
                Err(files::DocumentError::Missing)
            ));
            assert!(!TOKENS.read(&store.canonical).unwrap().contains_key(SCOPE));
            Ok(())
        })
        .await
        .unwrap();
    }

    #[test]
    fn logout_resolves_file_mode_and_recovers_from_invalid_config() {
        // Run config selection in a child so other auth tests keep their environment.
        const PROBE: &str = "GITHITS_TEST_LOGOUT_MODE_PROBE";
        const TEST_NAME: &str =
            "auth::storage::tests::logout_resolves_file_mode_and_recovers_from_invalid_config";
        if let Ok(expected) = std::env::var(PROBE) {
            let store = LocalAuth::for_logout(SCOPE.into()).unwrap();
            assert_eq!(
                store.mode,
                StorageMode::parse(&expected, String::new).unwrap()
            );
            return;
        }

        for (configured, expected) in [("file", "file"), ("invalid", "keychain")] {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", TEST_NAME])
                .env(PROBE, expected)
                .env("GITHITS_AUTH_STORAGE", configured)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stdout)
            );
            assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
        }
    }

    #[tokio::test]
    async fn file_mode_logout_finishes_after_an_inactive_keychain_deadline() {
        struct RecordingTimeout(Arc<Mutex<Vec<String>>>);

        impl RecordingTimeout {
            fn record(&self, account: &str) -> keyring_core::Error {
                self.0.lock().unwrap().push(account.to_owned());
                keychain::read_timeout()
            }
        }

        impl Keyring for RecordingTimeout {
            fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
                Err(self.record(account))
            }

            fn write(&self, _account: &str, _password: &str) -> keyring_core::Result<()> {
                panic!("logout must not write credentials")
            }

            fn delete(&self, account: &str) -> keyring_core::Result<()> {
                Err(self.record(account))
            }
        }

        let (_home, mut store, _) = set_up();
        let attempts = Arc::new(Mutex::new(Vec::new()));
        store.keyring = Box::new(RecordingTimeout(attempts.clone()));
        crate::auth::session::blocking(move || {
            let store = Arc::new(store);
            store.clone().acquire()?.logout().result?;
            assert_eq!(
                *attempts.lock().unwrap(),
                [format!("v1:tokens:{SCOPE}"), format!("v1:client:{SCOPE}")]
            );
            for directory in store.file_dirs() {
                assert!(!TOKENS.read(directory).unwrap().contains_key(SCOPE));
                assert!(!CLIENTS.read(directory).unwrap().contains_key(SCOPE));
            }
            assert!(!SESSIONS.read(&store.canonical).unwrap().contains_key(SCOPE));
            assert!(
                DIAGNOSTICS
                    .read(&store.canonical)
                    .unwrap()
                    .contains_key(SCOPE)
            );
            Ok(())
        })
        .await
        .unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn file_mode_logout_reports_only_credentials_known_to_need_a_prompt() {
        struct InactiveKeyring;

        impl Keyring for InactiveKeyring {
            fn read(&self, _account: &str) -> keyring_core::Result<Option<String>> {
                panic!("logout must not read credentials")
            }

            fn write(&self, _account: &str, _password: &str) -> keyring_core::Result<()> {
                panic!("logout must not write credentials")
            }

            fn delete(&self, _account: &str) -> keyring_core::Result<()> {
                panic!("file-mode logout must not prompt")
            }

            fn delete_without_prompt(
                &self,
                account: &str,
            ) -> keyring_core::Result<keychain::InactiveDelete> {
                if account == format!("v1:tokens:{SCOPE}") {
                    return Ok(keychain::InactiveDelete::NeedsPrompt);
                }
                assert_eq!(account, format!("v1:client:{SCOPE}"));
                Err(keyring_core::Error::NoStorageAccess(
                    "fixture access denied".into(),
                ))
            }
        }

        let (_home, mut store, _) = set_up();
        store.keyring = Box::new(InactiveKeyring);
        let outcome = Arc::new(store).acquire().unwrap().logout();
        outcome.result.unwrap();
        assert_eq!(outcome.keychain_needs_attention, [Account::Tokens]);
    }

    #[test]
    fn logout_advice_does_not_expose_os_errors() {
        let denied = keyring_core::Error::NoStorageAccess("private-sentinel".into());
        for (os, expected) in [
            ("linux", "Unlock the keychain"),
            ("windows", "Windows Credential Manager"),
            ("macos", "macOS Keychain"),
        ] {
            let problem = logout_keychain_problem(os, &denied);
            assert!(problem.contains(expected));
            assert!(!problem.contains("private-sentinel"));
        }
        let unavailable = keyring_core::Error::NoStorageAccess("PermissionDenied".into());
        assert!(
            logout_keychain_problem("linux", &unavailable).contains("Start your keychain service")
        );
    }

    #[test]
    fn keychain_logout_reports_incomplete_file_cleanup_after_removing_both_entries() {
        for name in ["auth.json", "client.json", "metadata.json"] {
            let (_home, mut store, keyring) = set_up();
            store.mode = StorageMode::Keychain;
            let file = if name == "client.json" {
                store.legacy[0].join(name)
            } else {
                store.canonical.join(name)
            };
            std::fs::write(&file, "{private-sentinel").unwrap();
            let store = Arc::new(store);
            let error = store
                .clone()
                .acquire()
                .unwrap()
                .logout()
                .result
                .unwrap_err();
            assert!(error.message.contains(name));
            assert!(!error.message.contains("private-sentinel"));
            assert_eq!(std::fs::read_to_string(file).unwrap(), "{private-sentinel");
            for kind in [Account::Tokens, Account::Client] {
                assert!(keyring.read(&kind.name(SCOPE)).unwrap().is_none());
            }
            assert!(!TOKENS.read(&store.legacy[1]).unwrap().contains_key(SCOPE));
            assert!(!store.canonical.join("diagnostics.json").exists());
        }
    }

    #[test]
    fn keychain_logout_reports_denied_deletion_and_still_clears_other_stores() {
        struct Denied(FakeKeyring);
        impl Keyring for Denied {
            fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
                self.0.read(account)
            }
            fn write(&self, _: &str, _: &str) -> keyring_core::Result<()> {
                panic!("unexpected write")
            }
            fn delete(&self, account: &str) -> keyring_core::Result<()> {
                if account == Account::Tokens.name(SCOPE) {
                    return Err(keyring_core::Error::NoStorageAccess(
                        "private-sentinel".into(),
                    ));
                }
                self.0.delete(account)
            }
        }
        let (_home, mut store, keyring) = set_up();
        store.mode = StorageMode::Keychain;
        store.keyring = Box::new(Denied(keyring.clone()));
        let store = Arc::new(store);
        let error = store
            .clone()
            .acquire()
            .unwrap()
            .logout()
            .result
            .unwrap_err();
        assert!(error.message.contains("You may still be signed in."));
        assert!(!error.message.contains("private-sentinel"));
        assert!(
            keyring
                .read(&Account::Tokens.name(SCOPE))
                .unwrap()
                .is_some()
        );
        assert!(
            keyring
                .read(&Account::Client.name(SCOPE))
                .unwrap()
                .is_none()
        );
        for dir in store.file_dirs() {
            assert!(!TOKENS.read(dir).unwrap().contains_key(SCOPE));
        }
        assert!(!SESSIONS.read(&store.canonical).unwrap().contains_key(SCOPE));
        assert!(!store.canonical.join("diagnostics.json").exists());
    }

    #[test]
    fn file_mode_logout_reports_unknown_credential_document_format() {
        let (_home, store) = session_fixture();
        let auth_file = store.canonical.join("auth.json");
        let fixture = r#"{"version":2,"tokens":{}}"#;
        std::fs::write(&auth_file, fixture).unwrap();

        let error = store
            .clone()
            .acquire()
            .unwrap()
            .logout()
            .result
            .unwrap_err();
        assert_eq!(error.code, "UNKNOWN");
        assert_eq!(std::fs::read_to_string(auth_file).unwrap(), fixture);
        assert!(!CLIENTS.read(&store.canonical).unwrap().contains_key(SCOPE));
    }

    #[test]
    fn file_mode_logout_reports_failure_to_remove_session_metadata() {
        use std::fs;

        let (_home, store) = session_fixture();
        let metadata = store.canonical.join("metadata.json");
        // A directory in place of the metadata file makes its removal fail.
        fs::remove_file(&metadata).unwrap();
        fs::create_dir(&metadata).unwrap();
        let result = store.clone().acquire().unwrap().logout().result;
        assert_eq!(result.unwrap_err().code, "UNKNOWN");
        assert!(!TOKENS.read(&store.canonical).unwrap().contains_key(SCOPE));
        assert!(!CLIENTS.read(&store.canonical).unwrap().contains_key(SCOPE));
    }

    #[cfg(unix)]
    #[test]
    fn file_mode_logout_reports_unreadable_auth_file() {
        use std::{fs, os::unix::fs::PermissionsExt};

        let (_home, store) = session_fixture();
        let auth_file = store.canonical.join("auth.json");
        let permissions = fs::metadata(&auth_file).unwrap().permissions();
        fs::set_permissions(&auth_file, fs::Permissions::from_mode(0o000)).unwrap();
        if fs::File::open(&auth_file).is_ok() {
            fs::set_permissions(&auth_file, permissions).unwrap();
            return;
        }

        let result = store.clone().acquire().unwrap().logout().result;
        fs::set_permissions(&auth_file, permissions).unwrap();
        assert_eq!(result.unwrap_err().code, "UNKNOWN");
        assert!(TOKENS.read(&store.canonical).unwrap().contains_key(SCOPE));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn file_mode_logout_reports_unwritable_credential_storage() {
        use std::{fs, os::unix::fs::PermissionsExt};

        let (_home, mut store) = stalled_keychain_fixture();
        store.mode = StorageMode::File;
        crate::auth::session::blocking(move || {
            let directory = &store.canonical;
            let permissions = fs::metadata(directory).unwrap().permissions();
            fs::set_permissions(directory, fs::Permissions::from_mode(0o500)).unwrap();
            if tempfile::tempfile_in(directory).is_ok() {
                fs::set_permissions(directory, permissions).unwrap();
                return Ok(());
            }
            let store = Arc::new(store);
            let result = store.clone().acquire()?.logout().result;
            fs::set_permissions(&store.canonical, permissions).unwrap();

            assert!(
                result
                    .unwrap_err()
                    .message
                    .contains("Could not remove your saved sign-in")
            );
            assert!(TOKENS.read(&store.canonical).unwrap().contains_key(SCOPE));
            for directory in &store.legacy {
                assert!(!TOKENS.read(directory).unwrap().contains_key(SCOPE));
            }
            assert!(matches!(
                DIAGNOSTICS.read(&store.canonical),
                Err(files::DocumentError::Missing)
            ));
            Ok(())
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn proactive_refresh_surfaces_keychain_timeout_at_any_expiry() {
        struct StalledRegistration(FakeKeyring);

        impl Keyring for StalledRegistration {
            fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
                if account.starts_with("v1:client:") {
                    Err(keychain::read_timeout())
                } else {
                    self.0.read(account)
                }
            }

            fn write(&self, account: &str, password: &str) -> keyring_core::Result<()> {
                self.0.write(account, password)
            }

            fn delete(&self, account: &str) -> keyring_core::Result<()> {
                self.0.delete(account)
            }
        }

        for remains_valid in [true, false] {
            let (_home, mut store, keyring) = set_up();
            let now = OffsetDateTime::now_utc();
            let expires_in = if remains_valid { 120 } else { -1 };
            let token = StoredToken {
                access_token: "fixture-access".into(),
                refresh_token: Some("fixture-refresh".into()),
                expires_at: crate::auth::format_timestamp(
                    now + time::Duration::seconds(expires_in),
                ),
                created_at: crate::auth::format_timestamp(now - time::Duration::minutes(58)),
            };
            keychain::save_credentials(&keyring, &store.namespace, None, &token).unwrap();
            store.mode = StorageMode::Keychain;
            store.keyring = Box::new(StalledRegistration(keyring));
            let result = crate::auth::session::resolve(Arc::new(store)).await;
            let error = result.err().expect("refresh surfaces the keychain timeout");
            assert_eq!(error.code, keychain::READ_TIMEOUT_CODE);
            assert!(error.retryable);
        }
    }

    #[derive(Clone, Default)]
    struct FakeKeyring(Arc<Mutex<BTreeMap<String, String>>>);

    impl Keyring for FakeKeyring {
        fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
            Ok(self.0.lock().unwrap().get(account).cloned())
        }

        fn write(&self, account: &str, password: &str) -> keyring_core::Result<()> {
            self.0
                .lock()
                .unwrap()
                .insert(account.into(), password.into());
            Ok(())
        }

        fn delete(&self, account: &str) -> keyring_core::Result<()> {
            self.0.lock().unwrap().remove(account);
            Ok(())
        }
    }

    fn set_up() -> (tempfile::TempDir, LocalAuth, FakeKeyring) {
        set_up_at_scope(SCOPE)
    }

    fn set_up_at_scope(scope: &str) -> (tempfile::TempDir, LocalAuth, FakeKeyring) {
        let home = tempfile::tempdir().unwrap();
        let state_dir = home.path().join(".githits");
        let canonical = home.path().join("config/auth");
        let legacy = vec![state_dir.clone(), home.path().join("legacy/app/auth")];
        let keyring = FakeKeyring::default();
        for directory in std::iter::once(&canonical).chain(&legacy) {
            for namespace in [scope, OTHER] {
                TOKENS
                    .update(
                        directory,
                        namespace,
                        Some(json!({
                            "accessToken": "fake-access",
                            "refreshToken": "fake-refresh",
                            "expiresAt": null,
                            "createdAt": "2025-01-01T00:00:00.000Z",
                        })),
                    )
                    .unwrap();
                CLIENTS
                    .update(
                        directory,
                        namespace,
                        Some(json!({
                            "clientId": "fake-id",
                            "clientSecret": "fake-secret",
                            "redirectUri": "http://127.0.0.1:1",
                            "registeredAt": "2025-01-01T00:00:00.000Z",
                        })),
                    )
                    .unwrap();
                SESSIONS
                    .update(
                        &canonical,
                        namespace,
                        Some(json!({
                            "expiresAt": null,
                            "createdAt": "2025-01-01T00:00:00.000Z",
                        })),
                    )
                    .unwrap();
                keyring
                    .write(&format!("v1:tokens:{namespace}"), "fake-keyring-token")
                    .unwrap();
                keyring
                    .write(&format!("v1:client:{namespace}"), "fake-keyring-client")
                    .unwrap();
            }
        }
        let store = LocalAuth {
            scope: format!("{scope}/"),
            namespace: scope.into(),
            mode: StorageMode::File,
            config_path: canonical.with_file_name("config.toml"),
            canonical,
            state_dir,
            legacy,
            keyring: Box::new(keyring.clone()),
        };
        (home, store, keyring)
    }

    #[test]
    fn file_mode_login_probe_preserves_invalid_legacy_documents() {
        let (_home, store) = session_fixture();
        let legacy = store.legacy[0].join("client.json");
        let fixture = "{truncated";
        std::fs::write(&legacy, fixture).unwrap();

        store
            .clone()
            .acquire()
            .unwrap()
            .probe_persistence()
            .unwrap();
        assert_eq!(std::fs::read_to_string(&legacy).unwrap(), fixture);
        let error = store.acquire().unwrap().logout().result.unwrap_err();
        assert!(
            error
                .message
                .contains(&super::super::settings_path(&legacy).display().to_string())
        );
        assert!(
            error
                .message
                .contains("Check that the file is valid and writable.")
        );
        assert_eq!(std::fs::read_to_string(&legacy).unwrap(), fixture);
    }

    #[test]
    fn browser_login_preflight_and_session_use_the_existing_keychain_records() {
        let (_home, mut store, keyring) = set_up();
        store.mode = StorageMode::Keychain;
        let store = Arc::new(store);
        let transaction = store.clone().acquire().unwrap();
        transaction.probe_persistence().unwrap();
        assert!(
            keyring
                .0
                .lock()
                .unwrap()
                .keys()
                .all(|key| !key.contains("__githits_storage_probe__"))
        );
        let client = ClientRegistration {
            client_id: "fake-client".into(),
            client_secret: "fake-replacement".repeat(200),
            redirect_uri: "http://127.0.0.1:9000/callback".into(),
            registered_at: "2025-01-01T00:00:00.000Z".into(),
        };
        let tokens = StoredToken {
            access_token: "fake-login-access".into(),
            refresh_token: Some("fake-login-refresh".into()),
            created_at: Some("2025-01-01T00:00:00.000Z".into()),
            expires_at: None,
        };
        transaction.save_session(&client, &tokens).unwrap();
        assert!(transaction.tokens().unwrap().as_ref() == Some(&tokens));
        assert!(transaction.client().unwrap().as_ref() == Some(&client));
        #[cfg(windows)]
        assert!(
            keyring
                .read(&format!("v1:client:{SCOPE}"))
                .unwrap()
                .unwrap()
                .starts_with("CHUNKED:")
        );
        transaction.clear_rejected_client(&tokens, &client).unwrap();
        assert!(transaction.client().unwrap().is_none());
        assert!(transaction.tokens().unwrap().as_ref() == Some(&tokens));
        assert!(
            keyring
                .read(&format!("v1:client:{OTHER}"))
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn keychain_reads_wait_for_the_shared_writer() {
        use std::{sync::mpsc, time::Duration};

        let (_home, mut store, keyring) = set_up();
        store.mode = StorageMode::Keychain;
        let store = Arc::new(store);
        let writer = store.clone().acquire().unwrap();
        let (attempted, reader_started) = mpsc::channel();
        let (read, reader_result) = mpsc::channel();
        let reader = std::thread::spawn(move || {
            attempted.send(()).unwrap();
            read.send(store.load_tokens()).unwrap();
        });
        reader_started.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(matches!(
            reader_result.recv_timeout(Duration::from_millis(100)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));

        let replacement = StoredToken {
            access_token: "fake-keyring-replacement".repeat(80),
            refresh_token: Some("fake-refresh".into()),
            created_at: Some("2025-01-01T00:00:00.000Z".into()),
            expires_at: None,
        };
        writer.save_tokens(&replacement).unwrap();
        #[cfg(windows)]
        assert!(
            keyring
                .read(&format!("v1:tokens:{SCOPE}"))
                .unwrap()
                .unwrap()
                .starts_with("CHUNKED:")
        );
        drop(writer);
        let loaded = reader_result
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .unwrap();
        assert!(loaded == Some(replacement));
        assert!(
            keyring
                .read(&format!("v1:tokens:{OTHER}"))
                .unwrap()
                .is_some()
        );
        reader.join().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn read_only_keychain_access_skips_session_metadata() {
        use std::{fs, os::unix::fs::PermissionsExt};

        let (_home, mut store, keyring) = set_up();
        let tokens = json!({
            "accessToken": "fake-keyring-access",
            "refreshToken": "fake-keyring-refresh",
            "createdAt": "2026-01-02T03:04:05.000Z",
            "expiresAt": null,
        });
        keyring
            .write(&format!("v1:tokens:{SCOPE}"), &tokens.to_string())
            .unwrap();
        store.mode = StorageMode::Keychain;
        let metadata_path = store.canonical.join("metadata.json");
        let before = fs::read(&metadata_path).unwrap();
        let permissions = fs::metadata(&store.state_dir).unwrap().permissions();
        fs::set_permissions(&store.state_dir, fs::Permissions::from_mode(0o500)).unwrap();
        // Privileged runners can take the guard despite the fixture permissions.
        if tempfile::tempfile_in(&store.state_dir).is_ok() {
            fs::set_permissions(&store.state_dir, permissions).unwrap();
            return;
        }
        let loaded = store.load_tokens();
        fs::set_permissions(&store.state_dir, permissions).unwrap();
        assert_eq!(loaded.unwrap().unwrap().access_token, "fake-keyring-access");
        assert_eq!(fs::read(metadata_path).unwrap(), before);
    }

    pub(in crate::auth) fn session_fixture_with_client_clear_timeout(
        scope: &str,
    ) -> (tempfile::TempDir, Arc<LocalAuth>) {
        struct StalledClientClear {
            inner: FakeKeyring,
            token_account: String,
        }

        impl Keyring for StalledClientClear {
            fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
                if account.starts_with("v1:client:")
                    && self.inner.read(&self.token_account)?.is_none()
                {
                    return Err(keychain::read_timeout());
                }
                self.inner.read(account)
            }

            fn write(&self, account: &str, password: &str) -> keyring_core::Result<()> {
                self.inner.write(account, password)
            }

            fn delete(&self, account: &str) -> keyring_core::Result<()> {
                if account.starts_with("v1:client:") {
                    return Err(keychain::read_timeout());
                }
                self.inner.delete(account)
            }
        }

        let (home, mut store, inner) = set_up_at_scope(scope);
        let now = OffsetDateTime::now_utc();
        let token = StoredToken {
            access_token: "fixture-access".into(),
            refresh_token: Some("fixture-refresh".into()),
            expires_at: crate::auth::format_timestamp(now + time::Duration::minutes(2)),
            created_at: crate::auth::format_timestamp(now - time::Duration::minutes(58)),
        };
        let client = ClientRegistration {
            client_id: "fixture-client".into(),
            client_secret: "fixture-client-secret".into(),
            redirect_uri: "http://127.0.0.1:1".into(),
            registered_at: timestamp(),
        };
        keychain::save_credentials(&inner, &store.namespace, Some(&client), &token).unwrap();
        store.mode = StorageMode::Keychain;
        store.keyring = Box::new(StalledClientClear {
            inner,
            token_account: format!("v1:tokens:{}", store.namespace),
        });
        (home, Arc::new(store))
    }

    #[derive(Clone, Default)]
    pub(in crate::auth) struct KeychainFaults {
        stalled: Arc<std::sync::atomic::AtomicBool>,
        read_only: Arc<std::sync::atomic::AtomicBool>,
    }

    impl KeychainFaults {
        pub(in crate::auth) fn stall_reads(&self, stalled: bool) {
            self.stalled
                .store(stalled, std::sync::atomic::Ordering::Relaxed);
        }

        pub(in crate::auth) fn refuse_writes(&self) {
            self.read_only
                .store(true, std::sync::atomic::Ordering::Relaxed);
        }
    }

    /// A keychain session whose reads can time out and whose writes can fail.
    pub(in crate::auth) fn session_fixture_with_keychain_faults()
    -> (tempfile::TempDir, Arc<LocalAuth>, KeychainFaults) {
        session_fixture_with_keychain_faults_at(SCOPE)
    }

    pub(in crate::auth) fn session_fixture_with_keychain_faults_at(
        scope: &str,
    ) -> (tempfile::TempDir, Arc<LocalAuth>, KeychainFaults) {
        struct Faulty(FakeKeyring, KeychainFaults);

        impl Keyring for Faulty {
            fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
                if self.1.stalled.load(std::sync::atomic::Ordering::Relaxed) {
                    return Err(keychain::read_timeout());
                }
                self.0.read(account)
            }

            fn write(&self, account: &str, password: &str) -> keyring_core::Result<()> {
                if self.1.read_only.load(std::sync::atomic::Ordering::Relaxed) {
                    return Err(keyring_core::Error::NoStorageAccess(
                        "fixture write refused".into(),
                    ));
                }
                self.0.write(account, password)
            }

            fn delete(&self, account: &str) -> keyring_core::Result<()> {
                self.0.delete(account)
            }
        }

        let (home, mut store, inner) = set_up_at_scope(scope);
        let token = StoredToken {
            access_token: "fake-access".into(),
            refresh_token: Some("fake-refresh".into()),
            expires_at: None,
            created_at: Some("2025-01-01T00:00:00.000Z".into()),
        };
        let client = ClientRegistration {
            client_id: "fake-id".into(),
            client_secret: "fake-secret".into(),
            redirect_uri: "http://127.0.0.1:1".into(),
            registered_at: "2025-01-01T00:00:00.000Z".into(),
        };
        keychain::save_credentials(&inner, &store.namespace, Some(&client), &token).unwrap();
        let faults = KeychainFaults::default();
        store.mode = StorageMode::Keychain;
        store.keyring = Box::new(Faulty(inner, faults.clone()));
        (home, Arc::new(store), faults)
    }

    pub(in crate::auth) fn session_fixture() -> (tempfile::TempDir, Arc<LocalAuth>) {
        let (home, store, _) = set_up();
        (home, Arc::new(store))
    }

    pub(in crate::auth) fn session_fixture_at_scope(
        scope: &str,
    ) -> (tempfile::TempDir, Arc<LocalAuth>) {
        let (home, store, _) = set_up_at_scope(scope);
        (home, Arc::new(store))
    }

    #[cfg(unix)]
    #[test]
    fn terminal_invalid_client_preserves_registration_when_token_clear_fails() {
        use std::{fs, os::unix::fs::PermissionsExt};

        let (_home, store, _) = set_up();
        let transaction = Arc::new(store).acquire().unwrap();
        let directory = &transaction.store.canonical;
        let permissions = fs::metadata(directory).unwrap().permissions();
        fs::set_permissions(directory, fs::Permissions::from_mode(0o500)).unwrap();
        // Privileged test runners can write despite the fixture permissions.
        if tempfile::tempfile_in(directory).is_ok() {
            fs::set_permissions(directory, permissions).unwrap();
            return;
        }
        let result = transaction.clear_terminal(true);
        fs::set_permissions(directory, permissions).unwrap();

        assert!(result.is_err());
        assert!(
            read(directory.join("auth.json"))["tokens"]
                .get(SCOPE)
                .is_some()
        );
        for directory in transaction.store.file_dirs() {
            assert!(
                read(directory.join("client.json"))["clients"]
                    .get(SCOPE)
                    .is_some()
            );
        }
        assert!(!directory.join("diagnostics.json").exists());
    }

    fn read(path: PathBuf) -> Value {
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
    }

    #[test]
    fn logout_clears_all_backends_only_for_the_selected_namespace() {
        let (_home, store, keyring) = set_up();
        let store = Arc::new(store);
        store.clone().acquire().unwrap().logout().result.unwrap();
        for directory in store.file_dirs() {
            for (file, field) in [("auth.json", "tokens"), ("client.json", "clients")] {
                let value = read(directory.join(file));
                assert!(value[field].get(SCOPE).is_none());
                assert!(value[field].get(OTHER).is_some());
            }
        }
        for kind in ["tokens", "client"] {
            assert!(
                keyring
                    .read(&format!("v1:{kind}:{SCOPE}"))
                    .unwrap()
                    .is_none()
            );
            assert!(
                keyring
                    .read(&format!("v1:{kind}:{OTHER}"))
                    .unwrap()
                    .is_some()
            );
        }
        let metadata = read(store.canonical.join("metadata.json"));
        assert!(metadata["sessions"].get(SCOPE).is_none());
        assert!(metadata["sessions"].get(OTHER).is_some());
        let diagnostics = read(store.canonical.join("diagnostics.json"));
        assert_eq!(diagnostics["events"][SCOPE]["reason"], "logout");
    }

    #[test]
    fn terminal_refresh_only_clears_the_active_store_and_related_file_candidates() {
        let (_home, store, keyring) = set_up();
        let store = Arc::new(store);
        store
            .clone()
            .acquire()
            .unwrap()
            .clear_terminal(true)
            .unwrap();
        for directory in store.file_dirs() {
            assert!(
                read(directory.join("auth.json"))["tokens"]
                    .get(SCOPE)
                    .is_none()
            );
            assert!(
                read(directory.join("client.json"))["clients"]
                    .get(SCOPE)
                    .is_none()
            );
        }
        assert!(
            keyring
                .read(&format!("v1:tokens:{SCOPE}"))
                .unwrap()
                .is_some()
        );
        assert!(
            keyring
                .read(&format!("v1:client:{SCOPE}"))
                .unwrap()
                .is_some()
        );
        let diagnostics = read(store.canonical.join("diagnostics.json"));
        assert_eq!(
            diagnostics["events"][SCOPE]["reason"],
            "terminal_invalid_client"
        );
    }
}

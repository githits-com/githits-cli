use super::{ClientRegistration, StoredToken};
#[cfg(not(target_os = "linux"))]
use keyring_core::Entry;
use keyring_core::Error;
use serde::Deserialize;
use serde_json::Value;

const SERVICE: &str = "githits";
pub(super) const DUPLICATE_ENTRIES: &str = "Multiple matching Secret Service credentials";
pub(super) const READ_TIMEOUT_CODE: &str = "KEYCHAIN_TIMEOUT";
pub(super) const READ_TIMEOUT_MESSAGE: &str = "System keychain access timed out. Approve any keychain access prompt or unlock the keychain, then retry.";

#[derive(Debug)]
struct ReadTimeout;

impl std::fmt::Display for ReadTimeout {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(READ_TIMEOUT_MESSAGE)
    }
}

impl std::error::Error for ReadTimeout {}

pub(in crate::auth) fn read_timeout() -> Error {
    Error::PlatformFailure(Box::new(ReadTimeout))
}

pub(super) fn is_read_timeout(error: &Error) -> bool {
    matches!(error, Error::PlatformFailure(cause) if cause.is::<ReadTimeout>())
}

pub(super) trait Keyring: Send + Sync {
    fn read(&self, account: &str) -> keyring_core::Result<Option<String>>;
    fn write(&self, account: &str, password: &str) -> keyring_core::Result<()>;
    fn delete(&self, account: &str) -> keyring_core::Result<()>;
    #[cfg(target_os = "linux")]
    fn delete_without_prompt(&self, account: &str) -> keyring_core::Result<InactiveDelete> {
        self.delete(account).map(|()| InactiveDelete::Done)
    }
}

#[cfg(target_os = "linux")]
pub(super) enum InactiveDelete {
    Done,
    NeedsPrompt,
    Duplicate,
}

pub(super) struct SystemKeyring;

#[cfg(target_os = "linux")]
mod linux;
pub(crate) mod read;

#[cfg(not(target_os = "linux"))]
impl Keyring for SystemKeyring {
    fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
        read::system_read(account, |account| {
            match entry(account).and_then(|entry| entry.get_password()) {
                Ok(password) => Ok(Some(password)),
                Err(Error::NoEntry) => Ok(None),
                Err(error) => Err(error),
            }
        })
    }

    fn write(&self, account: &str, password: &str) -> keyring_core::Result<()> {
        entry(account)?.set_password(password)
    }

    fn delete(&self, account: &str) -> keyring_core::Result<()> {
        match entry(account).and_then(|entry| entry.delete_credential()) {
            Err(Error::NoEntry) => Ok(()),
            result => result,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Account {
    Tokens,
    Client,
}

impl Account {
    pub(super) fn name(self, namespace: &str) -> String {
        let kind = match self {
            Self::Tokens => "tokens",
            Self::Client => "client",
        };
        format!("v1:{kind}:{namespace}")
    }
}

#[cfg(target_os = "linux")]
pub(super) fn clear_inactive(
    storage: &dyn Keyring,
    namespace: &str,
    kind: Account,
) -> keyring_core::Result<InactiveDelete> {
    storage.delete_without_prompt(&kind.name(namespace))
}

pub(super) fn load_tokens(
    storage: &dyn Keyring,
    namespace: &str,
) -> keyring_core::Result<Option<StoredToken>> {
    let value = read_record(storage, &Account::Tokens.name(namespace))?;
    Ok(value.as_deref().and_then(decode_token))
}

pub(super) fn load_client(
    storage: &dyn Keyring,
    namespace: &str,
) -> keyring_core::Result<Option<ClientRegistration>> {
    let value = read_record(storage, &Account::Client.name(namespace))?;
    Ok(value
        .and_then(|raw| serde_json::from_str::<ClientRegistration>(&raw).ok())
        .filter(ClientRegistration::is_complete))
}

pub(super) fn save_credentials(
    storage: &dyn Keyring,
    namespace: &str,
    client: Option<&ClientRegistration>,
    tokens: &StoredToken,
) -> keyring_core::Result<()> {
    let account = Account::Tokens.name(namespace);
    let value = serde_json::to_string(tokens).expect("tokens serialize to JSON");
    let registration = client.map(|record| {
        (
            Account::Client.name(namespace),
            serde_json::to_string(record).expect("registration serializes to JSON"),
        )
    });
    read::with_wait_notice(|| {
        #[cfg(windows)]
        {
            write_chunked(storage, &account, &value, registration)
        }
        #[cfg(not(windows))]
        {
            if let Some((key, client)) = registration {
                storage.write(&key, &client)?;
            }
            storage.write(&account, &value)
        }
    })
}

pub(super) fn clear(
    storage: &dyn Keyring,
    namespace: &str,
    kind: Account,
) -> keyring_core::Result<()> {
    let account = kind.name(namespace);
    read::with_wait_notice(|| {
        #[cfg(windows)]
        {
            delete_chunked(storage, &account)
        }
        #[cfg(not(windows))]
        storage.delete(&account)
    })
}

fn read_record(storage: &dyn Keyring, account: &str) -> keyring_core::Result<Option<String>> {
    #[cfg(windows)]
    {
        read_chunked(account, |key| storage.read(key))
    }
    #[cfg(not(windows))]
    storage.read(account)
}

fn decode_token(raw: &str) -> Option<StoredToken> {
    let value: Value = serde_json::from_str(raw).ok()?;
    let token = StoredToken::deserialize(&value).ok()?;
    // The TypeScript keychain adapter rejects incomplete OAuth records.
    let present = |name| {
        value
            .get(name)
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty())
    };
    let expiry = value.get("expiresAt")?;
    (present("accessToken")
        && present("refreshToken")
        && present("createdAt")
        && (expiry.is_null() || present("expiresAt")))
    .then_some(token)
}

#[cfg(target_os = "macos")]
fn entry(account: &str) -> keyring_core::Result<Entry> {
    use apple_native_keyring_store::keychain::{Cred, MacKeychainDomain};
    Cred::build(MacKeychainDomain::User, SERVICE, account)
}

#[cfg(windows)]
fn entry(account: &str) -> keyring_core::Result<Entry> {
    use keyring_core::api::CredentialStoreApi;
    use std::collections::HashMap;

    windows_native_keyring_store::Store::new_with_configuration(&HashMap::new())?
        .build(SERVICE, account, None)
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn entry(_account: &str) -> keyring_core::Result<Entry> {
    Err(Error::NoEntry)
}

#[cfg(any(windows, test))]
fn read_chunked(
    account: &str,
    read: impl Fn(&str) -> keyring_core::Result<Option<String>>,
) -> keyring_core::Result<Option<String>> {
    let Some(value) = read(account)? else {
        return Ok(None);
    };
    if !value.starts_with("CHUNKED:") {
        return Ok(Some(value));
    }
    let Some((write_id, count)) = parse_sentinel(&value) else {
        return Ok(None);
    };

    let mut password = String::new();
    for index in 0..count {
        let chunk = format!("{account}:chunk:{write_id}:{index}");
        let Some(chunk) = read(&chunk)? else {
            super::write_stderr(format_args!(
                "Warning: Incomplete chunked keychain entry for \"{account}\" (missing chunk {index} of {count}). Treating as missing."
            ));
            return Ok(None);
        };
        password.push_str(&chunk);
    }
    Ok(Some(password))
}

#[cfg(any(windows, test))]
fn parse_sentinel(value: &str) -> Option<(&str, usize)> {
    let (id, count) = value.strip_prefix("CHUNKED:")?.split_once(':')?;
    let count = count.parse().ok()?;
    (!id.is_empty() && (1..=100).contains(&count)).then_some((id, count))
}

#[cfg(any(windows, test))]
fn old_sentinel(
    storage: &dyn Keyring,
    account: &str,
) -> keyring_core::Result<Option<(String, usize)>> {
    match storage.read(account) {
        Ok(Some(raw)) => Ok(parse_sentinel(&raw).map(|(id, count)| (id.to_owned(), count))),
        Err(error) if is_read_timeout(&error) => Err(error),
        _ => Ok(None),
    }
}

#[cfg(any(windows, test))]
fn clear_chunks(storage: &dyn Keyring, account: &str, sentinel: Option<(String, usize)>) {
    if let Some((id, count)) = sentinel {
        for index in 0..count {
            let _ = storage.delete(&format!("{account}:chunk:{id}:{index}"));
        }
    }
}

#[cfg(any(windows, test))]
fn delete_chunked(storage: &dyn Keyring, account: &str) -> keyring_core::Result<()> {
    clear_chunks(storage, account, old_sentinel(storage, account)?);
    storage.delete(account)
}

#[cfg(any(windows, test))]
fn write_chunked(
    storage: &dyn Keyring,
    account: &str,
    value: &str,
    registration: Option<(String, String)>,
) -> keyring_core::Result<()> {
    // A replacement sign-in must locate both old records before touching
    // either one. Rotation has already spent the previous refresh token.
    let old = if let Some((key, client)) = registration {
        let old_client = old_sentinel(storage, &key)?;
        let old_tokens = old_sentinel(storage, account)?;
        write_chunks(storage, &key, &client, old_client)?;
        old_tokens
    } else {
        old_sentinel(storage, account).unwrap_or_default()
    };
    write_chunks(storage, account, value, old)
}

#[cfg(any(windows, test))]
fn write_chunks(
    storage: &dyn Keyring,
    account: &str,
    value: &str,
    old: Option<(String, usize)>,
) -> keyring_core::Result<()> {
    let chunks = split_chunks(value);
    if chunks.len() == 1 {
        storage.write(account, value)?;
    } else {
        if chunks.len() > 100 {
            return Err(Error::Invalid(
                "credential".into(),
                "The credential exceeds the Windows keychain chunk limit.".into(),
            ));
        }
        let id = uuid::Uuid::new_v4().simple();
        for (index, chunk) in chunks.iter().enumerate() {
            storage.write(&format!("{account}:chunk:{id}:{index}"), chunk)?;
        }
        // Keep the old credential readable until all new chunks are present.
        storage.write(account, &format!("CHUNKED:{id}:{}", chunks.len()))?;
    }
    clear_chunks(storage, account, old);
    Ok(())
}

#[cfg(any(windows, test))]
fn split_chunks(value: &str) -> Vec<&str> {
    let mut chunks = Vec::new();
    let mut start = 0;
    let mut units = 0;
    for (index, ch) in value.char_indices() {
        if units + ch.len_utf16() > 1200 {
            chunks.push(&value[start..index]);
            start = index;
            units = 0;
        }
        units += ch.len_utf16();
    }
    chunks.push(&value[start..]);
    chunks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_typescript_keychain_record_and_rejects_missing_refresh_or_expiry() {
        assert!(
            decode_token(
                r#"{"accessToken":"fake-access","createdAt":"2026-01-01","expiresAt":null}"#
            )
            .is_none()
        );
        assert!(decode_token(r#"{"accessToken":"fake-access","refreshToken":"fake-refresh","createdAt":"2026-01-01"}"#).is_none());
        assert!(decode_token(r#"{"accessToken":"fake-access","refreshToken":"fake-refresh","createdAt":"2026-01-01","expiresAt":null}"#).is_some());
    }

    #[derive(Default)]
    struct ChunkFixture {
        entries: std::sync::Mutex<std::collections::BTreeMap<String, String>>,
        operations: std::sync::Mutex<Vec<String>>,
        refuse_commit: bool,
        stalled: Option<&'static str>,
    }

    impl ChunkFixture {
        fn seeded(refuse_commit: bool) -> Self {
            Self {
                entries: std::sync::Mutex::new(std::collections::BTreeMap::from([
                    ("entry".into(), "CHUNKED:old:2".into()),
                    ("entry:chunk:old:0".into(), "fake-old-".into()),
                    ("entry:chunk:old:1".into(), "password".into()),
                ])),
                refuse_commit,
                ..Self::default()
            }
        }
    }

    impl Keyring for ChunkFixture {
        fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
            if self.stalled == Some(account) {
                return Err(read_timeout());
            }
            Ok(self.entries.lock().unwrap().get(account).cloned())
        }

        fn write(&self, account: &str, password: &str) -> keyring_core::Result<()> {
            self.operations
                .lock()
                .unwrap()
                .push(format!("write {account}"));
            if account == "entry" && self.refuse_commit {
                return Err(Error::NoStorageAccess("fake publication failure".into()));
            }
            self.entries
                .lock()
                .unwrap()
                .insert(account.into(), password.into());
            Ok(())
        }

        fn delete(&self, account: &str) -> keyring_core::Result<()> {
            self.operations
                .lock()
                .unwrap()
                .push(format!("delete {account}"));
            self.entries.lock().unwrap().remove(account);
            Ok(())
        }
    }

    #[test]
    fn windows_chunk_write_commits_last_and_preserves_old_value_on_failure() {
        let password = "x".repeat(1400);
        let fixture = ChunkFixture::seeded(false);
        write_chunked(&fixture, "entry", &password, None).unwrap();
        let recovered = read_chunked("entry", |key| fixture.read(key))
            .unwrap()
            .unwrap();
        assert_eq!(recovered, password);
        let operations = fixture.operations.lock().unwrap();
        assert!(operations[0].starts_with("write entry:chunk:"));
        assert!(operations[1].starts_with("write entry:chunk:"));
        assert_eq!(
            &operations[2..],
            [
                "write entry",
                "delete entry:chunk:old:0",
                "delete entry:chunk:old:1"
            ]
        );

        let failed = ChunkFixture::seeded(true);
        assert!(write_chunked(&failed, "entry", &password, None).is_err());
        let previous = read_chunked("entry", |key| failed.read(key)).unwrap();
        assert_eq!(previous.as_deref(), Some("fake-old-password"));
        assert!(
            failed
                .operations
                .lock()
                .unwrap()
                .iter()
                .all(|op| !op.starts_with("delete"))
        );
    }

    #[test]
    fn windows_sign_in_replaces_both_records_and_cleans_up_old_chunks() {
        let storage = ChunkFixture::seeded(false);
        storage.entries.lock().unwrap().extend([
            ("client".into(), "CHUNKED:old:2".into()),
            ("client:chunk:old:0".into(), "old-".into()),
            ("client:chunk:old:1".into(), "registration".into()),
        ]);
        let tokens = "t".repeat(1400);
        let client = "c".repeat(1300);
        write_chunked(
            &storage,
            "entry",
            &tokens,
            Some(("client".into(), client.clone())),
        )
        .unwrap();
        for (account, expected) in [("entry", tokens), ("client", client)] {
            assert_eq!(
                read_chunked(account, |key| storage.read(key)).unwrap(),
                Some(expected)
            );
            for i in 0..2 {
                assert!(
                    storage
                        .read(&format!("{account}:chunk:old:{i}"))
                        .unwrap()
                        .is_none()
                );
            }
        }
    }

    #[test]
    fn windows_sign_in_timeout_keeps_old_chunks_reachable_for_logout() {
        for account in ["client", "entry"] {
            let mut storage = ChunkFixture::seeded(false);
            storage.stalled = Some(account);
            let result = write_chunked(
                &storage,
                "entry",
                "replacement",
                Some(("client".into(), "new registration".into())),
            );
            assert!(is_read_timeout(&result.unwrap_err()));
            assert!(storage.operations.lock().unwrap().is_empty());
            storage.stalled = None;
            delete_chunked(&storage, "entry").unwrap();
            assert!(storage.entries.lock().unwrap().is_empty());
        }
    }

    #[test]
    fn windows_rotation_proceeds_and_delete_stops_when_the_sentinel_read_times_out() {
        #[derive(Default)]
        struct StalledSentinel(std::sync::Mutex<Vec<String>>);

        impl Keyring for StalledSentinel {
            fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
                assert_eq!(account, "entry");
                Err(read_timeout())
            }

            fn write(&self, account: &str, _password: &str) -> keyring_core::Result<()> {
                self.0.lock().unwrap().push(account.into());
                Ok(())
            }

            fn delete(&self, _account: &str) -> keyring_core::Result<()> {
                panic!("a stalled sentinel read must stop deletes");
            }
        }

        let storage = StalledSentinel::default();
        write_chunked(&storage, "entry", &"x".repeat(1400), None).unwrap();
        let writes = storage.0.lock().unwrap().clone();
        assert_eq!(writes.len(), 3);
        assert!(
            writes[..2]
                .iter()
                .all(|key| key.starts_with("entry:chunk:"))
        );
        assert_eq!(writes[2], "entry");
        assert!(is_read_timeout(
            &delete_chunked(&storage, "entry").unwrap_err()
        ));
    }

    #[test]
    fn windows_chunks_keep_surrogate_pairs_intact() {
        let value = format!("{}💡end", "x".repeat(1199));
        let chunks = split_chunks(&value);
        assert!(
            chunks
                .iter()
                .all(|chunk| chunk.encode_utf16().count() <= 1200)
        );
        assert_eq!(chunks.concat(), value);
    }

    #[test]
    fn joins_windows_chunks_in_order_and_reports_a_missing_chunk_as_missing() {
        let account = "v1:tokens:https://mcp.example.test";
        let read = |key: &str, missing: bool| match key.strip_prefix(account).unwrap() {
            "" => Some("CHUNKED:a1b2c3:2".to_owned()),
            ":chunk:a1b2c3:0" => Some("fake-".to_owned()),
            ":chunk:a1b2c3:1" if !missing => Some("value".to_owned()),
            _ => None,
        };
        assert_eq!(
            read_chunked(account, |key| Ok(read(key, false)))
                .unwrap()
                .as_deref(),
            Some("fake-value")
        );
        assert_eq!(
            read_chunked(account, |key| Ok(read(key, true))).unwrap(),
            None
        );
        let inaccessible = read_chunked(account, |key| {
            if key == account {
                Ok(read(key, false))
            } else {
                Err(Error::NoStorageAccess("fixture".into()))
            }
        });
        assert!(matches!(inaccessible, Err(Error::NoStorageAccess(_))));
    }
}

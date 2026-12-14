pub(crate) use super::ClearReason;
use super::LocalAuth;
use crate::Failure;
use crate::app_config::{ConfigFile, ConfigLocation, default_config_path, read_config_file};
use crate::auth::files::{CLIENTS, DIAGNOSTICS, DocumentError, Records, SESSIONS, TOKENS};
use crate::auth::{
    AuthConfigError, AuthConfigShape, StorageMode, auth_scope, env_storage_mode,
    parse_auth_storage_mode,
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Probe<T> {
    Present(T),
    Missing,
    Invalid(InvalidReason),
    Unreadable,
    Unavailable,
    Skipped,
}

impl From<DocumentError> for Probe<()> {
    fn from(error: DocumentError) -> Self {
        match error {
            DocumentError::Missing => Self::Missing,
            DocumentError::InvalidJson => Self::Invalid(InvalidReason::Json),
            DocumentError::InvalidShape => Self::Invalid(InvalidReason::JsonShape),
            DocumentError::Unreadable => Self::Unreadable,
            DocumentError::InvalidData | DocumentError::Unavailable => Self::Unavailable,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum InvalidReason {
    Json,
    JsonShape,
    Toml,
    ConfigShape(AuthConfigShape),
    StorageMode,
    Timestamps,
    LastClear,
}

impl InvalidReason {
    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::Json => "Invalid JSON",
            Self::JsonShape => "Unexpected JSON shape",
            Self::Toml => "Invalid TOML in GitHits config",
            Self::ConfigShape(shape) => shape.message(),
            Self::StorageMode => "Invalid auth storage mode. Use \"keychain\" or \"file\".",
            Self::Timestamps => "Unexpected timestamp data",
            Self::LastClear => "diagnostics.json has an unrecognized last-clear event",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ModeSource {
    Default,
    Environment,
    Config,
    Legacy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FileSource {
    File,
    Config,
    Legacy,
}

#[derive(Debug)]
pub(crate) struct StorageConfig {
    pub(crate) path: PathBuf,
    pub(crate) file: Probe<()>,
    pub(crate) file_source: FileSource,
    pub(crate) mode: Probe<StorageMode>,
    pub(crate) source: ModeSource,
}

#[derive(Debug)]
pub(crate) struct AuthSnapshot {
    pub(crate) config: StorageConfig,
    pub(crate) env_token_present: bool,
    pub(crate) directories: Vec<AuthDirectory>,
}

#[derive(Debug)]
pub(crate) struct AuthDirectory {
    pub(crate) path: PathBuf,
    pub(crate) legacy: bool,
    pub(crate) auth: AuthFile<TokenTimes>,
    pub(crate) client: AuthFile<DiagnosticTime>,
    pub(crate) metadata: AuthFile<SessionTimes>,
    pub(crate) diagnostics: AuthFile<ClearEvent>,
}

#[derive(Debug)]
pub(crate) struct AuthFile<T> {
    pub(crate) file: Probe<()>,
    pub(crate) record: Probe<T>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct TokenTimes {
    pub(crate) created_at: DiagnosticTime,
    pub(crate) expires_at: Option<DiagnosticTime>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct SessionTimes {
    pub(crate) token: TokenTimes,
    pub(crate) updated_at: DiagnosticTime,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ClearEvent {
    pub(crate) reason: ClearReason,
    pub(crate) at: DiagnosticTime,
}

/// A checked ISO timestamp. Preserve the stored spelling when displaying it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DiagnosticTime {
    pub(crate) parsed: OffsetDateTime,
    pub(crate) text: String,
}

/// Inspect the selected namespace in existing plaintext files without accessing
/// the keyring or reconciling, refreshing, or writing stored authentication.
pub(crate) fn read() -> Result<AuthSnapshot, Failure> {
    let paths = LocalAuth::open(auth_scope(), StorageMode::File)?;
    let config = match env_storage_mode() {
        Some(override_mode) => environment_mode(default_config_path()?, &override_mode),
        None => configured_mode(read_config_file()?),
    };
    Ok(snapshot(
        &paths,
        config,
        std::env::var_os("GITHITS_API_TOKEN").is_some_and(|value| !value.is_empty()),
    ))
}

fn environment_mode(path: PathBuf, value: &str) -> StorageConfig {
    let file = match fs::metadata(&path) {
        Ok(_) => Probe::Present(()),
        Err(error) => Probe::from(DocumentError::from(error)),
    };
    let mode = match StorageMode::parse(value, String::new) {
        Ok(mode) => Probe::Present(mode),
        Err(_) => Probe::Invalid(InvalidReason::StorageMode),
    };
    StorageConfig {
        path,
        file,
        file_source: FileSource::File,
        mode,
        source: ModeSource::Environment,
    }
}

fn configured_mode(config: ConfigFile) -> StorageConfig {
    let ConfigFile {
        path,
        location,
        contents,
    } = config;
    let (location, file_location) = match location {
        ConfigLocation::Canonical => (ModeSource::Config, FileSource::Config),
        ConfigLocation::Legacy => (ModeSource::Legacy, FileSource::Legacy),
    };
    let (file, mode, source, file_source) = match contents {
        Ok(contents) => match parse_auth_storage_mode(&contents, &path) {
            Ok(Some(mode)) => (
                Probe::Present(()),
                Probe::Present(mode),
                location,
                file_location,
            ),
            Ok(None) => (
                Probe::Present(()),
                Probe::Present(StorageMode::Keychain),
                ModeSource::Default,
                file_location,
            ),
            Err(error) => {
                let reason = match error {
                    AuthConfigError::Toml(_) => InvalidReason::Toml,
                    AuthConfigError::Mode(_) => InvalidReason::StorageMode,
                    AuthConfigError::Shape(shape) => InvalidReason::ConfigShape(shape),
                };
                (
                    Probe::Invalid(reason),
                    Probe::Invalid(reason),
                    location,
                    file_location,
                )
            }
        },
        Err(error) => match DocumentError::from(error) {
            DocumentError::InvalidData => (
                Probe::Invalid(InvalidReason::Toml),
                Probe::Invalid(InvalidReason::Toml),
                location,
                file_location,
            ),
            DocumentError::Missing => (
                Probe::Missing,
                Probe::Present(StorageMode::Keychain),
                ModeSource::Default,
                FileSource::File,
            ),
            error => (
                Probe::from(error),
                Probe::Skipped,
                location,
                FileSource::File,
            ),
        },
    };
    StorageConfig {
        path,
        file,
        file_source,
        mode,
        source,
    }
}

fn snapshot(paths: &LocalAuth, config: StorageConfig, env_token_present: bool) -> AuthSnapshot {
    let mut seen = HashSet::new();
    let directories = std::iter::once(&paths.canonical)
        .chain(paths.legacy.iter().rev())
        .filter(|path| seen.insert(path.as_path()))
        .map(|path| probe_directory(path, &paths.namespace, path != &paths.canonical))
        .collect();
    AuthSnapshot {
        config,
        env_token_present,
        directories,
    }
}

fn probe_directory(path: &Path, namespace: &str, legacy: bool) -> AuthDirectory {
    AuthDirectory {
        path: path.to_owned(),
        legacy,
        auth: probe_file(
            &TOKENS,
            path,
            namespace,
            InvalidReason::Timestamps,
            token_times,
        ),
        client: probe_file(
            &CLIENTS,
            path,
            namespace,
            InvalidReason::Timestamps,
            |value| timestamp(&value["registeredAt"]),
        ),
        metadata: probe_file(
            &SESSIONS,
            path,
            namespace,
            InvalidReason::Timestamps,
            |value| {
                Some(SessionTimes {
                    token: token_times(value)?,
                    updated_at: timestamp(&value["updatedAt"])?,
                })
            },
        ),
        diagnostics: probe_file(
            &DIAGNOSTICS,
            path,
            namespace,
            InvalidReason::LastClear,
            |value| {
                Some(ClearEvent {
                    reason: ClearReason::deserialize(&value["reason"]).ok()?,
                    at: timestamp(&value["at"])?,
                })
            },
        ),
    }
}

fn probe_file<T>(
    records: &Records,
    path: &Path,
    namespace: &str,
    invalid_record: InvalidReason,
    project: impl FnOnce(&Value) -> Option<T>,
) -> AuthFile<T> {
    let (file, record) = match records.read(path) {
        Ok(records) => (
            Probe::Present(()),
            match records.get(namespace) {
                Some(record) => {
                    project(record).map_or(Probe::Invalid(invalid_record), Probe::Present)
                }
                None => Probe::Missing,
            },
        ),
        Err(DocumentError::Missing) => (Probe::Missing, Probe::Missing),
        Err(error) => (Probe::from(error), Probe::Skipped),
    };
    AuthFile { file, record }
}

fn token_times(value: &Value) -> Option<TokenTimes> {
    let created_at = timestamp(&value["createdAt"])?;
    let expires_at = match value.get("expiresAt")? {
        Value::Null => None,
        value => Some(timestamp(value)?),
    };
    Some(TokenTimes {
        created_at,
        expires_at,
    })
}

fn timestamp(value: &Value) -> Option<DiagnosticTime> {
    let text = value.as_str()?;
    // The TypeScript ISO schema requires uppercase separators and seconds below 60.
    if text.as_bytes().get(10) != Some(&b'T')
        || text.ends_with('z')
        || text.as_bytes().get(17..19) == Some(b"60")
    {
        return None;
    }
    let parsed = OffsetDateTime::parse(text, &Rfc3339).ok()?;
    Some(DiagnosticTime {
        parsed,
        text: text.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::storage::tests::session_fixture;
    use serde_json::json;

    const FIXTURE_DATE: &str = "2026-01-02T03:04:05.000Z";
    const SECRET_MARKER: &str = "test-only-redaction-marker";

    fn config_for_fixture(path: &Path, contents: &str) -> StorageConfig {
        configured_mode(ConfigFile {
            path: path.into(),
            location: ConfigLocation::Canonical,
            contents: Ok(contents.into()),
        })
    }

    #[test]
    fn auth_diagnostics_project_only_current_namespace_timestamps_and_clear_reasons() {
        let (_home, paths) = session_fixture();
        for (file, record) in [
            (
                &TOKENS,
                json!({
                    "accessToken": SECRET_MARKER,
                    "refreshToken": SECRET_MARKER,
                    "createdAt": FIXTURE_DATE,
                    "expiresAt": null,
                }),
            ),
            (
                &CLIENTS,
                json!({
                    "clientId": SECRET_MARKER,
                    "clientSecret": SECRET_MARKER,
                    "redirectUri": SECRET_MARKER,
                    "registeredAt": FIXTURE_DATE,
                }),
            ),
            (
                &SESSIONS,
                json!({
                    "createdAt": FIXTURE_DATE,
                    "expiresAt": FIXTURE_DATE,
                    "updatedAt": FIXTURE_DATE,
                    "unrecognized": SECRET_MARKER,
                }),
            ),
            (
                &DIAGNOSTICS,
                json!({
                    "reason": "terminal_invalid_client",
                    "at": FIXTURE_DATE,
                    "secret": SECRET_MARKER,
                }),
            ),
        ] {
            file.update(&paths.canonical, &paths.namespace, Some(record))
                .unwrap();
        }
        let config = config_for_fixture(&paths.config_path, "[auth]\nstorage = \"file\"");
        let files = [
            "auth.json",
            "client.json",
            "metadata.json",
            "diagnostics.json",
        ];
        let before = files.map(|file| fs::read(paths.canonical.join(file)).unwrap());
        let report = snapshot(&paths, config, true);
        let date = timestamp(&json!(FIXTURE_DATE)).unwrap();
        let directory = &report.directories[0];

        assert_eq!(report.config.path, paths.config_path);
        assert_eq!(report.config.mode, Probe::Present(StorageMode::File));
        assert_eq!(report.config.source, ModeSource::Config);
        assert_eq!(report.config.file_source, FileSource::Config);
        assert!(report.env_token_present);
        assert_eq!(directory.path, paths.canonical);
        assert!(!directory.legacy);
        assert!(
            report.directories[1..]
                .iter()
                .all(|directory| directory.legacy)
        );

        assert_eq!(directory.auth.file, Probe::Present(()));
        assert_eq!(
            directory.auth.record,
            Probe::Present(TokenTimes {
                created_at: date.clone(),
                expires_at: None
            })
        );
        assert_eq!(directory.client.record, Probe::Present(date.clone()));
        assert_eq!(
            directory.metadata.record,
            Probe::Present(SessionTimes {
                token: TokenTimes {
                    created_at: date.clone(),
                    expires_at: Some(date.clone())
                },
                updated_at: date.clone(),
            })
        );
        assert_eq!(
            directory.diagnostics.record,
            Probe::Present(ClearEvent {
                reason: ClearReason::TerminalInvalidClient,
                at: date,
            })
        );
        assert!(!format!("{report:?}").contains(SECRET_MARKER));
        assert_eq!(
            files.map(|file| fs::read(paths.canonical.join(file)).unwrap()),
            before
        );

        let absent = probe_directory(&paths.canonical, "https://missing.example.test", false);
        assert_eq!(absent.auth.record, Probe::Missing);
        assert_eq!(absent.client.record, Probe::Missing);
        assert_eq!(absent.metadata.record, Probe::Missing);
        assert_eq!(absent.diagnostics.record, Probe::Missing);
    }

    #[test]
    fn auth_diagnostics_discard_malformed_file_content_and_record_excerpts() {
        let (_home, paths) = session_fixture();
        fs::write(paths.canonical.join("auth.json"), SECRET_MARKER).unwrap();
        CLIENTS
            .update(
                &paths.canonical,
                &paths.namespace,
                Some(json!({
                    "registeredAt": SECRET_MARKER,
                })),
            )
            .unwrap();
        SESSIONS
            .update(
                &paths.canonical,
                &paths.namespace,
                Some(json!({
                    "createdAt": FIXTURE_DATE,
                    "expiresAt": null,
                    "updatedAt": SECRET_MARKER,
                })),
            )
            .unwrap();
        DIAGNOSTICS
            .update(
                &paths.canonical,
                &paths.namespace,
                Some(json!({
                    "reason": SECRET_MARKER,
                    "at": FIXTURE_DATE,
                })),
            )
            .unwrap();

        let config = config_for_fixture(
            &paths.config_path,
            &format!("[auth]\nstorage = \"{SECRET_MARKER}\""),
        );
        let report = snapshot(&paths, config, false);
        let directory = &report.directories[0];
        assert_eq!(
            report.config.file,
            Probe::Invalid(InvalidReason::StorageMode)
        );
        assert_eq!(
            report.config.mode,
            Probe::Invalid(InvalidReason::StorageMode)
        );
        assert!(!report.env_token_present);
        assert_eq!(directory.auth.file, Probe::Invalid(InvalidReason::Json));
        assert_eq!(directory.auth.record, Probe::Skipped);
        assert_eq!(
            directory.client.record,
            Probe::Invalid(InvalidReason::Timestamps)
        );
        assert_eq!(
            directory.metadata.record,
            Probe::Invalid(InvalidReason::Timestamps)
        );
        assert_eq!(
            directory.diagnostics.record,
            Probe::Invalid(InvalidReason::LastClear)
        );
        assert!(!format!("{report:?}").contains(SECRET_MARKER));
    }

    #[test]
    fn auth_diagnostics_match_effective_native_config_policy() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("config.toml");
        fs::write(&path, "[auth]\nstorage = 123").unwrap();
        let malformed = config_for_fixture(&path, "[auth]\nstorage = 123");
        assert_eq!(
            malformed.mode,
            Probe::Invalid(InvalidReason::ConfigShape(AuthConfigShape::StorageString))
        );
        assert!(parse_auth_storage_mode("[auth]\nstorage = 123", &path).is_err());

        let overridden = environment_mode(path.clone(), "file");
        assert_eq!(overridden.file, Probe::Present(()));
        assert_eq!(overridden.mode, Probe::Present(StorageMode::File));
        assert_eq!(overridden.source, ModeSource::Environment);
        assert_eq!(overridden.file_source, FileSource::File);
        let invalid_override = environment_mode(path, SECRET_MARKER);
        assert_eq!(
            invalid_override.mode,
            Probe::Invalid(InvalidReason::StorageMode)
        );
        assert!(!format!("{invalid_override:?}").contains(SECRET_MARKER));
    }

    #[test]
    fn auth_diagnostics_distinguish_missing_and_inaccessible_files() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path();
        fs::create_dir(dir.join("client.json")).unwrap();
        let probe = probe_directory(dir, "https://fixture.example", false);
        assert_eq!(probe.auth.file, Probe::Missing);
        assert_eq!(probe.auth.record, Probe::Missing);
        assert!(matches!(
            probe.client.file,
            Probe::Unreadable | Probe::Unavailable
        ));
        assert_eq!(probe.client.record, Probe::Skipped);
    }
}

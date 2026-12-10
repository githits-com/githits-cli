mod files;
mod keychain;
mod lock;

use crate::{Failure, auth_failure, configuration};
use githits_tools::{ApiClient, BearerToken, Url};
use serde::Deserialize;
use serde_json::{Value, json};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use time::macros::format_description;

pub(crate) fn add_terms_action(error: &mut Failure) {
    const ACTION: &str = "githits settings terms accept";
    if error.code == "TERMS_ACCEPTANCE_REQUIRED"
        && let Some(Value::Object(details)) = &mut error.details
    {
        error.message = format!("Terms acceptance required. Run `{ACTION}`, then retry.");
        details.insert("action".into(), json!(ACTION));
    }
}

pub struct Environment {
    pub api_url: Url,
    pub mcp_namespace: String,
}

impl Environment {
    pub fn from_env() -> Result<Self, Failure> {
        let (api, mcp) = match env::var("GITHITS_ENV").ok().as_deref() {
            None | Some("prod") => ("https://api.githits.dev", "https://mcp.githits.com"),
            Some("dev") => ("https://api-dev.githits.dev", "https://mcp-dev.githits.com"),
            Some(value) if value.trim().is_empty() => {
                ("https://api.githits.dev", "https://mcp.githits.com")
            }
            _ => {
                return Err(configuration("Invalid GITHITS_ENV: use prod or dev."));
            }
        };
        let api_url = env::var_os("GITHITS_PUBLIC_API_URL").unwrap_or_else(|| api.into());
        let api_url = api_url
            .to_str()
            .and_then(|value| Url::parse(value).ok())
            .ok_or_else(|| configuration("Invalid GITHITS_PUBLIC_API_URL: expected an HTTPS URL or an HTTP loopback URL."))?;
        ApiClient::validate_base_url(&api_url).map_err(|_| configuration(
                "Invalid GITHITS_PUBLIC_API_URL: use HTTPS. Plain HTTP is allowed only for localhost, 127.0.0.1, or [::1].",
            ))?;
        let mcp_namespace = env::var("GITHITS_MCP_URL").unwrap_or_else(|_| mcp.into());
        Ok(Self {
            api_url,
            mcp_namespace: mcp_namespace.trim_end_matches('/').into(),
        })
    }

    pub async fn credential(&self) -> Result<BearerToken, Failure> {
        if let Some(token) = env_value("GITHITS_API_TOKEN") {
            return resolve_credential(Some(&token), || Ok(None), OffsetDateTime::now_utc());
        }

        let namespace = self.mcp_namespace.clone();
        let credential = tokio::task::spawn_blocking(move || {
            // Keychain prompts and file-lock contention must not block stdio
            // protocol work or the async HTTP runtime.
            read_stored_token(&namespace)
        })
        .await
        .map_err(|_| Failure::new("UNKNOWN", "Could not read the GitHits credential.", false))??;
        resolve_credential(None, || Ok(credential), OffsetDateTime::now_utc())
    }
}

fn env_value(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredToken {
    access_token: String,
    expires_at: Option<String>,
    created_at: Option<String>,
}

fn resolve_credential(
    env_token: Option<&str>,
    store: impl FnOnce() -> Result<Option<StoredToken>, Failure>,
    now: OffsetDateTime,
) -> Result<BearerToken, Failure> {
    if let Some(token) = env_token {
        return BearerToken::new(token).map_err(|_| {
            auth_failure(
                "AUTH_REQUIRED",
                "The supplied authentication credential is invalid.",
                "local",
            )
        });
    }
    let token = store()?.ok_or_else(missing_credential)?;
    if let Some(expires_at) = token.expires_at {
        let expires_at =
            OffsetDateTime::parse(&expires_at, &Rfc3339).map_err(|_| expired_credential())?;
        if expires_at <= now {
            return Err(expired_credential());
        }
    }
    BearerToken::new(&token.access_token).map_err(|_| missing_credential())
}

fn missing_credential() -> Failure {
    auth_failure(
        "AUTH_REQUIRED",
        "No local GitHits authentication token found.",
        "local",
    )
}

fn expired_credential() -> Failure {
    auth_failure(
        "REAUTH_REQUIRED",
        "The stored GitHits authentication token has expired.",
        "local",
    )
}

#[derive(Deserialize)]
struct Config {
    auth: Option<AuthConfig>,
}

#[derive(Deserialize)]
struct AuthConfig {
    storage: Option<String>,
}

enum StorageMode {
    Keychain,
    File,
}

impl StorageMode {
    fn parse(value: &str, source: impl FnOnce() -> String) -> Result<Self, Failure> {
        match value.trim().to_ascii_lowercase().as_str() {
            "keychain" | "" => Ok(Self::Keychain),
            "file" => Ok(Self::File),
            _ => Err(configuration(&format!(
                "{}: Invalid auth storage mode \"{value}\". Use \"keychain\" or \"file\". File mode stores OAuth credentials unencrypted on disk.",
                source(),
            ))),
        }
    }
}

fn config_dir() -> Option<PathBuf> {
    let root = if cfg!(windows) {
        env::var_os("APPDATA")
            .map(PathBuf::from)
            .or_else(|| env::home_dir().map(|home| home.join("AppData/Roaming")))
    } else {
        env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| env::home_dir().map(|home| home.join(".config")))
    };
    Some(root?.join("githits"))
}

fn read_stored_token(namespace: &str) -> Result<Option<StoredToken>, Failure> {
    let mode = env::var("GITHITS_AUTH_STORAGE").ok();
    let mode = match mode.filter(|mode| !mode.trim().is_empty()) {
        Some(mode) => StorageMode::parse(&mode, || "Invalid GITHITS_AUTH_STORAGE".into())?,
        None => read_configured_storage_mode()?,
    };
    let home = env::home_dir()
        .ok_or_else(|| configuration("Could not locate the GitHits auth directory."))?;
    let state_dir = home.join(".githits");
    match mode {
        StorageMode::Keychain => {
            locked_keychain_read(&state_dir, || keychain::load_tokens(namespace))
        }
        StorageMode::File => {
            let canonical = config_dir()
                .ok_or_else(|| configuration("Could not locate the GitHits config directory."))?
                .join("auth");
            let legacy: Vec<_> = std::iter::once(state_dir.clone())
                .chain(mac_legacy_config_dir().map(|dir| dir.join("auth")))
                .collect();
            files::load_tokens(namespace, &canonical, &legacy, &state_dir).map_err(|error| {
                Failure::new(
                    "UNKNOWN",
                    format!("Could not read file auth: {error}"),
                    false,
                )
            })
        }
    }
}

fn locked_keychain_read(
    state_dir: &Path,
    read: impl FnOnce() -> keyring_core::Result<Option<StoredToken>>,
) -> Result<Option<StoredToken>, Failure> {
    let _guard = lock::AuthLock::acquire(state_dir).map_err(|error| {
        Failure::new(
            "UNKNOWN",
            format!("Could not acquire the auth storage lock: {error}"),
            false,
        )
    })?;
    read().map_err(|_| {
        Failure::new(
            "UNKNOWN",
            "System keychain is unavailable. Unlock it, use GITHITS_API_TOKEN, or explicitly configure file storage.",
            false,
        )
    })
}

fn timestamp() -> String {
    format_timestamp(OffsetDateTime::now_utc()).expect("system clock has a representable UTC date")
}

fn format_timestamp(value: OffsetDateTime) -> Option<String> {
    value
        .format(format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
        ))
        .ok()
}

fn mac_legacy_config_dir() -> Option<PathBuf> {
    cfg!(target_os = "macos")
        .then(env::home_dir)
        .flatten()
        .map(|home| home.join("Library/Application Support/githits"))
}

fn read_configured_storage_mode() -> Result<StorageMode, Failure> {
    for dir in config_dir().into_iter().chain(mac_legacy_config_dir()) {
        let path = dir.join("config.toml");
        match fs::read_to_string(&path) {
            Ok(contents) => {
                let config: Config = toml::from_str(&contents).map_err(|error| {
                    let mut detail = error.message().to_owned();
                    if let Some(span) = error.span() {
                        let (mut line, mut column) = (1, 1);
                        for (_, character) in
                            contents.char_indices().take_while(|(i, _)| *i < span.start)
                        {
                            if character == '\n' {
                                line += 1;
                                column = 1;
                            } else {
                                column += 1;
                            }
                        }
                        detail = format!("{detail} at line {line}, column {column}");
                    }
                    configuration(&format!(
                        "Cannot parse GitHits config at {}: {detail}",
                        path.display(),
                    ))
                })?;
                let mode = config
                    .auth
                    .and_then(|auth| auth.storage)
                    .unwrap_or_default();
                return StorageMode::parse(&mode, || {
                    format!("Invalid GitHits config at {}", path.display())
                });
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(configuration(&format!(
                    "Cannot parse GitHits config at {}: {error}",
                    path.display(),
                )));
            }
        }
    }
    Ok(StorageMode::Keychain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keychain_reads_wait_for_the_shared_lock_before_reading_windows_chunks() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
            mpsc,
        };
        use std::time::Duration;

        let home = tempfile::tempdir().unwrap();
        let writer = lock::AuthLock::acquire(home.path()).unwrap();
        let state_dir = home.path().to_owned();
        let committed = Arc::new(AtomicBool::new(false));
        let committed_for_reader = committed.clone();
        let (attempted, reader_started) = mpsc::channel();
        let (read, reader_result) = mpsc::channel();
        let reader = std::thread::spawn(move || {
            attempted.send(()).unwrap();
            let result = locked_keychain_read(&state_dir, || {
                // A captured old sentinel would point at missing chunks until
                // the refresh publishes its replacement.
                if !committed_for_reader.load(Ordering::Acquire) {
                    return Ok(None);
                }
                Ok(Some(StoredToken {
                    access_token: "fake-replacement".into(),
                    expires_at: None,
                    created_at: None,
                }))
            });
            read.send(result).unwrap();
        });
        reader_started.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(matches!(
            reader_result.recv_timeout(Duration::from_millis(100)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));
        committed.store(true, Ordering::Release);
        drop(writer);
        let token = reader_result
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(token.access_token, "fake-replacement");
        reader.join().unwrap();
    }

    #[test]
    fn credential_lookup_prefers_the_environment_and_detects_expiry() {
        let now = OffsetDateTime::UNIX_EPOCH;
        let result = resolve_credential(Some("fixture"), || panic!("store must not be read"), now);
        assert!(result.is_ok());
        let result = resolve_credential(None, || Ok(None), now).unwrap_err();
        assert_eq!(result.code, "AUTH_REQUIRED");
        let token = |date: &str| StoredToken {
            access_token: "fixture".into(),
            expires_at: Some(date.into()),
            created_at: None,
        };
        let result = resolve_credential(None, || Ok(Some(token("1971-01-01T00:00:00Z"))), now);
        assert!(result.is_ok());
        let result =
            resolve_credential(None, || Ok(Some(token("1970-01-01T00:00:00Z"))), now).unwrap_err();
        assert_eq!(result.code, "REAUTH_REQUIRED");
        assert!(crate::error_text(&result, 80).contains("npx githits@latest login"));
    }
}

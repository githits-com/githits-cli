use crate::{Failure, auth_failure, configuration};
use githits_tools::{ApiClient, BearerToken, Url};
use serde::Deserialize;
use serde_json::{Value, json};
use std::cmp::Reverse;
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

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
        let mcp_namespace = env_value("GITHITS_MCP_URL").unwrap_or_else(|| mcp.into());
        Ok(Self {
            api_url,
            mcp_namespace: mcp_namespace.trim_end_matches('/').into(),
        })
    }

    pub fn credential(&self) -> Result<BearerToken, Failure> {
        resolve_credential(
            env_value("GITHITS_API_TOKEN").as_deref(),
            || read_stored_token(&self.mcp_namespace),
            OffsetDateTime::now_utc(),
        )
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

#[derive(Deserialize)]
struct AuthFile {
    version: u8,
    tokens: BTreeMap<String, Value>,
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
    match mode {
        StorageMode::Keychain => read_keychain(namespace),
        StorageMode::File => Ok(read_file(namespace)),
    }
}

fn read_file(namespace: &str) -> Option<StoredToken> {
    let canonical =
        config_dir().and_then(|path| read_token_file(&path.join("auth/auth.json"), namespace));
    let legacy_paths = mac_legacy_config_dir()
        .map(|path| path.join("auth/auth.json"))
        .into_iter()
        .chain(env::home_dir().map(|home| home.join(".githits/auth.json")));
    select_file_token(
        canonical,
        legacy_paths.filter_map(|path| read_token_file(&path, namespace)),
    )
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

fn read_token_file(path: &Path, namespace: &str) -> Option<StoredToken> {
    let contents = fs::read(path).ok()?;
    let mut store: AuthFile = serde_json::from_slice(&contents).ok()?;
    if store.version != 1 {
        return None;
    }
    serde_json::from_value(store.tokens.remove(namespace)?).ok()
}

fn select_file_token(
    canonical: Option<StoredToken>,
    legacy: impl Iterator<Item = StoredToken>,
) -> Option<StoredToken> {
    let mut candidates: Vec<_> = canonical
        .into_iter()
        .map(|token| (true, token))
        .chain(legacy.map(|token| (false, token)))
        .map(|(canonical, token)| {
            let timestamp = token
                .created_at
                .as_deref()
                .and_then(|value| OffsetDateTime::parse(value, &Rfc3339).ok());
            (canonical, token, timestamp)
        })
        .collect();
    if candidates.len() < 2 {
        return candidates.pop().map(|(_, token, _)| token);
    }
    candidates.sort_by_key(|(_, _, timestamp)| Reverse(*timestamp));
    if candidates
        .iter()
        .all(|(_, _, timestamp)| timestamp.is_some())
        && candidates[0].2 != candidates[1].2
    {
        return candidates.into_iter().next().map(|(_, token, _)| token);
    }
    // As in the TypeScript file store, ties or invalid timestamps are ambiguous.
    candidates
        .into_iter()
        .find(|(canonical, _, _)| *canonical)
        .map(|(_, token, _)| token)
}

#[cfg(target_os = "macos")]
fn read_keychain(namespace: &str) -> Result<Option<StoredToken>, Failure> {
    use apple_native_keyring_store::keychain::{Cred, MacKeychainDomain};
    let credential = Cred::build(
        MacKeychainDomain::User,
        "githits",
        &format!("v1:tokens:{namespace}"),
    )
    .and_then(|entry| entry.get_password());
    match credential {
        Ok(contents) => Ok(serde_json::from_str(&contents).ok()),
        Err(keyring_core::Error::NoEntry) => Ok(None),
        Err(_) => Err(Failure::new(
            "UNKNOWN",
            "Could not read the GitHits credential from the macOS Keychain. Grant Keychain access or set GITHITS_API_TOKEN.",
            false,
        )),
    }
}

#[cfg(not(target_os = "macos"))]
fn read_keychain(_namespace: &str) -> Result<Option<StoredToken>, Failure> {
    // Platform keychain support beyond macOS belongs to the host-features phase.
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_mode_preserves_legacy_lookup_and_canonical_ambiguity_rules() {
        let token = |access_token: &str, created_at: &str| StoredToken {
            access_token: access_token.into(),
            expires_at: None,
            created_at: Some(created_at.into()),
        };
        let older = || token("older-file-fixture", "2025-01-01T00:00:00Z");
        let newer = || token("newer-file-fixture", "2026-01-01T00:00:00Z");
        let same_age = || token("legacy-file-fixture", "2025-01-01T00:00:00Z");
        assert_eq!(
            select_file_token(None, [newer()].into_iter())
                .unwrap()
                .access_token,
            "newer-file-fixture",
        );
        assert_eq!(
            select_file_token(Some(older()), [newer()].into_iter())
                .unwrap()
                .access_token,
            "newer-file-fixture",
        );
        assert_eq!(
            select_file_token(Some(older()), [same_age()].into_iter())
                .unwrap()
                .access_token,
            "older-file-fixture",
        );
        assert_eq!(
            select_file_token(
                Some(older()),
                [token("undated-file", "invalid")].into_iter()
            )
            .unwrap()
            .access_token,
            "older-file-fixture",
        );
        assert!(select_file_token(None, [older(), same_age()].into_iter()).is_none());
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

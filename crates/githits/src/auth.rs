use crate::{Failure, auth_failure, configuration};
use githits_tools::{BearerToken, Url};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::PathBuf;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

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
        let api_url = env_value("GITHITS_PUBLIC_API_URL").unwrap_or_else(|| api.into());
        let api_url =
            Url::parse(&api_url).map_err(|_| configuration("Invalid GITHITS_PUBLIC_API_URL."))?;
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

#[derive(Default, Deserialize)]
struct Config {
    auth: Option<AuthConfig>,
}

#[derive(Deserialize)]
struct AuthConfig {
    storage: Option<String>,
}

#[derive(Deserialize)]
struct AuthFile {
    version: u8,
    tokens: BTreeMap<String, StoredToken>,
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
    let mode = match env_value("GITHITS_AUTH_STORAGE") {
        Some(mode) => mode,
        None => {
            let config = match config_dir().map(|path| fs::read_to_string(path.join("config.toml")))
            {
                Some(Ok(contents)) => toml::from_str::<Config>(&contents)
                    .map_err(|_| configuration("Invalid GitHits config.toml."))?,
                Some(Err(error)) if error.kind() != std::io::ErrorKind::NotFound => {
                    return Err(configuration("Could not read GitHits config.toml."));
                }
                _ => Config::default(),
            };
            config
                .auth
                .and_then(|auth| auth.storage)
                .unwrap_or_default()
        }
    };
    match mode.trim().to_ascii_lowercase().as_str() {
        "keychain" | "" => Ok(read_keychain(namespace)),
        "file" => Ok(read_file(namespace)),
        _ => Err(configuration(
            "Invalid auth storage mode. Use \"keychain\" or \"file\".",
        )),
    }
}

fn read_file(namespace: &str) -> Option<StoredToken> {
    let path = config_dir()?.join("auth/auth.json");
    let contents = fs::read(path).ok()?;
    let mut store: AuthFile = serde_json::from_slice(&contents).ok()?;
    (store.version == 1)
        .then(|| store.tokens.remove(namespace))
        .flatten()
}

#[cfg(target_os = "macos")]
fn read_keychain(namespace: &str) -> Option<StoredToken> {
    use apple_native_keyring_store::keychain::{Cred, MacKeychainDomain};
    let entry = Cred::build(
        MacKeychainDomain::User,
        "githits",
        &format!("v1:tokens:{namespace}"),
    )
    .ok()?;
    serde_json::from_str(&entry.get_password().ok()?).ok()
}

#[cfg(not(target_os = "macos"))]
fn read_keychain(_namespace: &str) -> Option<StoredToken> {
    // Platform keychain support beyond macOS belongs to the host-features phase.
    None
}

#[cfg(test)]
mod tests {
    use super::*;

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
        };
        let result = resolve_credential(None, || Ok(Some(token("1971-01-01T00:00:00Z"))), now);
        assert!(result.is_ok());
        let result =
            resolve_credential(None, || Ok(Some(token("1970-01-01T00:00:00Z"))), now).unwrap_err();
        assert_eq!(result.code, "REAUTH_REQUIRED");
        assert!(crate::error_text(&result, 80).contains("npx githits@latest login"));
    }
}

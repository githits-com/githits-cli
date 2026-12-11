mod browser;
mod callback;
mod commands;
mod files;
mod keychain;
mod lock;
mod login;
mod oauth;
mod session;
mod storage;

use crate::{Failure, auth_failure, configuration, service_url};
pub(crate) use commands::{AuthCommand, logout};
use githits_tools::{ApiClient, ApiError, BearerToken, Url};
pub(crate) use keychain::read::{KEYCHAIN_WAIT_NOTICE, WAIT_MESSAGE, WaitNotice};
pub(crate) use login::{LoginArgs, PORT_REQUIREMENT};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::env;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use storage::LocalAuth;
pub(crate) use storage::diagnostics;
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

#[cfg(test)]
pub(crate) async fn stalled_keychain_fixture_error() -> Failure {
    let (_home, store) = storage::tests::stalled_keychain_fixture();
    session::resolve(Arc::new(store))
        .await
        .err()
        .expect("a stalled keychain read returns a failure")
}

pub struct Environment {
    pub api_url: Url,
    pub mcp_namespace: String,
    pub app_url: &'static str,
}

impl Environment {
    pub fn from_env() -> Result<Self, Failure> {
        let development = is_development()?;
        let app_url = if development {
            "https://dev.githits.com/"
        } else {
            "https://app.githits.com/"
        };
        let api_url = env::var_os(service_url::PUBLIC_API_URL_ENV)
            .unwrap_or_else(|| service_url::default_api_url(development).into());
        let api_url = service_url::api_url(&api_url).map_err(|message| configuration(&message))?;
        let mcp_namespace = auth_scope();
        Ok(Self {
            api_url,
            mcp_namespace,
            app_url,
        })
    }

    pub async fn credential(&self) -> Result<Credential, Failure> {
        credential_for_request(&self.mcp_namespace).await
    }
}

pub(crate) async fn credential_for_request(scope: &str) -> Result<Credential, Failure> {
    if let Some(token) = env_value("GITHITS_API_TOKEN") {
        let bearer = BearerToken::new(&token)
            .map_err(|_| oauth_failure("The supplied authentication credential is invalid."))?;
        return Ok(Credential {
            bearer,
            store: None,
        });
    }
    let scope = scope.to_owned();
    let store = session::blocking(move || LocalAuth::configured(scope).map(Arc::new)).await?;
    let tokens = session::resolve(store.clone()).await?;
    let bearer = BearerToken::new(&tokens.access_token).map_err(|_| missing_credential())?;
    Ok(Credential {
        bearer,
        store: Some(store),
    })
}

pub(crate) struct Credential {
    bearer: BearerToken,
    store: Option<Arc<LocalAuth>>,
}

impl Credential {
    pub(crate) fn bearer(&self) -> &BearerToken {
        &self.bearer
    }

    pub(crate) fn is_environment_override(&self) -> bool {
        self.store.is_none()
    }

    pub(crate) async fn force_refresh(&self) -> Result<Option<BearerToken>, Failure> {
        let Some(store) = &self.store else {
            return Ok(None);
        };
        let fresh = session::refresh(
            store.clone(),
            session::RefreshWhen::Rejected(self.bearer().clone()),
        )
        .await?;
        fresh
            .filter(|tokens| !tokens.is_expired(OffsetDateTime::now_utc()))
            .map(|tokens| BearerToken::new(&tokens.access_token).map_err(|_| missing_credential()))
            .transpose()
    }

    pub(crate) fn provide(
        self,
        api_url: Url,
        diagnostics: impl Fn(githits_tools::RequestDiagnostics<'_>) + Send + Sync + 'static,
    ) -> Result<ApiClient, Failure> {
        let refresh_enabled = !self.is_environment_override();
        let Self { bearer, store } = self;
        let configuration_error = |_| configuration("Invalid GITHITS_PUBLIC_API_URL.");
        if !refresh_enabled {
            return ApiClient::new(api_url, move || Ok(bearer.clone()), diagnostics)
                .map_err(configuration_error);
        }
        let bearer = Arc::new(std::sync::Mutex::new(bearer));
        let current = bearer.clone();
        let api = ApiClient::new(
            api_url,
            move || {
                Ok(current
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .clone())
            },
            diagnostics,
        )
        .map_err(configuration_error)?;
        Ok(api.with_authentication_refresh(move |rejected| {
            let credential = Credential {
                bearer: rejected,
                store: store.clone(),
            };
            let bearer = bearer.clone();
            async move {
                let fresh = match credential.force_refresh().await {
                    Ok(Some(fresh)) => fresh,
                    Err(error) if error.code == keychain::READ_TIMEOUT_CODE => {
                        return Err(ApiError::KeychainReadTimeout {
                            message: error.message,
                        });
                    }
                    Err(error) if matches!(error.code, "TIMEOUT" | "NETWORK") => {
                        return Err(ApiError::AuthenticationRefreshTimeout {
                            message: error.message,
                        });
                    }
                    Ok(None) | Err(_) => return Ok(None),
                };
                *bearer
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = fresh.clone();
                Ok(Some(fresh))
            }
        }))
    }
}

pub(crate) fn auth_scope() -> String {
    env::var("GITHITS_MCP_URL").unwrap_or_else(|_| {
        if env::var("GITHITS_ENV").as_deref() == Ok("dev") {
            "https://mcp-dev.githits.com".into()
        } else {
            "https://mcp.githits.com".into()
        }
    })
}

fn is_development() -> Result<bool, Failure> {
    match env::var("GITHITS_ENV").ok().as_deref() {
        Some("dev") => Ok(true),
        None | Some("prod") => Ok(false),
        Some(value) if value.trim().is_empty() => Ok(false),
        _ => Err(configuration("Invalid GITHITS_ENV: use prod or dev.")),
    }
}

fn env_value(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredToken {
    access_token: String,
    refresh_token: Option<String>,
    expires_at: Option<String>,
    created_at: Option<String>,
}

#[derive(Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClientRegistration {
    client_id: String,
    client_secret: String,
    redirect_uri: String,
    registered_at: String,
}

impl ClientRegistration {
    fn is_complete(&self) -> bool {
        [
            &self.client_id,
            &self.client_secret,
            &self.redirect_uri,
            &self.registered_at,
        ]
        .iter()
        .all(|value| !value.is_empty())
    }
}

impl StoredToken {
    fn expiry(&self) -> Option<OffsetDateTime> {
        self.expires_at
            .as_deref()
            .and_then(|date| OffsetDateTime::parse(date, &Rfc3339).ok())
    }

    fn created(&self) -> Option<OffsetDateTime> {
        self.created_at
            .as_deref()
            .and_then(|date| OffsetDateTime::parse(date, &Rfc3339).ok())
    }

    fn is_expired(&self, now: OffsetDateTime) -> bool {
        self.expiry()
            .map_or(self.expires_at.is_some(), |expires| expires <= now)
    }
}

fn oauth_failure(message: &str) -> Failure {
    auth_failure("AUTH_REQUIRED", message, "local")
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StorageMode {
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

fn storage_mode() -> Result<(StorageMode, PathBuf), Failure> {
    let mode = env::var("GITHITS_AUTH_STORAGE").ok();
    match mode.filter(|mode| !mode.trim().is_empty()) {
        Some(mode) => {
            let mode = StorageMode::parse(&mode, || "Invalid GITHITS_AUTH_STORAGE".into())?;
            Ok((mode, default_config_path()?))
        }
        None => read_configured_storage_mode(),
    }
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

fn default_config_path() -> Result<PathBuf, Failure> {
    config_dir()
        .map(|dir| dir.join("config.toml"))
        .ok_or_else(|| configuration("Could not locate the GitHits config directory."))
}

#[derive(Clone, Copy)]
enum ConfigLocation {
    Canonical,
    Legacy,
}

struct AuthConfigFile {
    path: PathBuf,
    location: ConfigLocation,
    contents: std::io::Result<String>,
}

fn read_auth_config_file() -> Result<AuthConfigFile, Failure> {
    let canonical = default_config_path()?;
    let contents = fs::read_to_string(&canonical);
    if contents
        .as_ref()
        .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
        && let Some(dir) = mac_legacy_config_dir()
    {
        let path = dir.join("config.toml");
        let legacy = fs::read_to_string(&path);
        if !legacy
            .as_ref()
            .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
        {
            return Ok(AuthConfigFile {
                path,
                location: ConfigLocation::Legacy,
                contents: legacy,
            });
        }
    }
    Ok(AuthConfigFile {
        path: canonical,
        location: ConfigLocation::Canonical,
        contents,
    })
}

fn parse_auth_storage_mode(
    contents: &str,
    path: &std::path::Path,
) -> Result<Option<StorageMode>, AuthConfigError> {
    let config: toml::Table = toml::from_str(contents).map_err(|error| {
        let mut detail = error.message().to_owned();
        if let Some(span) = error.span() {
            let (mut line, mut column) = (1, 1);
            for (_, character) in contents.char_indices().take_while(|(i, _)| *i < span.start) {
                if character == '\n' {
                    line += 1;
                    column = 1;
                } else {
                    column += 1;
                }
            }
            detail = format!("{detail} at line {line}, column {column}");
        }
        AuthConfigError::Toml(configuration(&format!(
            "Cannot parse GitHits config at {}: {detail}",
            path.display(),
        )))
    })?;
    let Some(auth) = config.get("auth") else {
        return Ok(None);
    };
    let auth = auth
        .as_table()
        .ok_or(AuthConfigError::Shape(AuthConfigShape::AuthTable))?;
    let storage = auth
        .get("storage")
        .map(|value| {
            value
                .as_str()
                .ok_or(AuthConfigError::Shape(AuthConfigShape::StorageString))
        })
        .transpose()?;
    storage
        .filter(|mode| !mode.trim().is_empty())
        .map(|mode| {
            StorageMode::parse(mode, || {
                format!("Invalid GitHits config at {}", path.display())
            })
            .map_err(AuthConfigError::Mode)
        })
        .transpose()
}

enum AuthConfigError {
    Toml(Failure),
    Mode(Failure),
    Shape(AuthConfigShape),
}

impl AuthConfigError {
    fn into_failure(self, path: &std::path::Path) -> Failure {
        match self {
            Self::Toml(failure) | Self::Mode(failure) => failure,
            Self::Shape(shape) => configuration(&format!(
                "Invalid GitHits config at {}: {}",
                path.display(),
                shape.message()
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AuthConfigShape {
    AuthTable,
    StorageString,
}

impl AuthConfigShape {
    fn message(self) -> &'static str {
        match self {
            Self::AuthTable => "Expected auth to be a TOML table.",
            Self::StorageString => "Expected auth.storage to be a string.",
        }
    }
}

fn read_configured_storage_mode() -> Result<(StorageMode, PathBuf), Failure> {
    let AuthConfigFile { path, contents, .. } = read_auth_config_file()?;
    match contents {
        Ok(contents) => Ok((
            parse_auth_storage_mode(&contents, &path)
                .map_err(|error| error.into_failure(&path))?
                .unwrap_or(StorageMode::Keychain),
            path,
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok((StorageMode::Keychain, path))
        }
        Err(error) => Err(configuration(&format!(
            "Cannot parse GitHits config at {}: {error}",
            path.display(),
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn forced_refresh_deadline_is_retryable_without_resubmitting_the_example() {
        use githits_tools::{ExampleInput, Format};
        use std::{
            sync::atomic::{AtomicUsize, Ordering},
            time::Duration,
        };
        use tokio::{io::AsyncWriteExt, net::TcpListener, sync::oneshot, time};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (_home, store) = storage::tests::session_fixture_at_scope(&url);
        let metadata = json!({
            "authorization_endpoint": format!("{url}/authorize"),
            "registration_endpoint": format!("{url}/register"),
            "token_endpoint": format!("{url}/token")
        });
        let (token_started, request_seen) = oneshot::channel();
        let server = tokio::spawn(async move {
            for (route, status, body) in [
                (
                    "POST /v1/examples/search HTTP/1.1",
                    "401 Unauthorized",
                    r#"{"code":"AUTHENTICATION_REQUIRED"}"#.to_owned(),
                ),
                (
                    "GET /.well-known/oauth-authorization-server HTTP/1.1",
                    "200 OK",
                    metadata.to_string(),
                ),
            ] {
                let mut socket = read_fixture_request(&listener, route).await;
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                socket.write_all(response.as_bytes()).await.unwrap();
            }
            let _stalled_token_request =
                read_fixture_request(&listener, "POST /token HTTP/1.1").await;
            token_started.send(()).unwrap();
            std::future::pending::<()>().await;
        });
        let submitted = Arc::new(AtomicUsize::new(0));
        let observed = submitted.clone();
        let credential = Credential {
            bearer: BearerToken::new("fake-access").unwrap(),
            store: Some(store),
        };
        let client = credential
            .provide(Url::parse(&url).unwrap(), move |_| {
                observed.fetch_add(1, Ordering::Relaxed);
            })
            .unwrap();
        let generation = tokio::spawn(async move {
            ExampleInput {
                query: "fixture".into(),
                language: None,
                license_mode: None,
                format: Format::Json,
            }
            .run_with_recovery(&client, Some("Check Agent sessions."))
            .await
        });

        let bound = Duration::from_secs(5);
        time::timeout(bound, request_seen).await.unwrap().unwrap();
        // Let the real OAuth request reach the endpoint before advancing the
        // runtime clock across its configured client deadline.
        time::pause();
        time::advance(oauth::OAUTH_TIMEOUT + Duration::from_secs(1)).await;
        time::resume();
        let error = time::timeout(bound, generation)
            .await
            .unwrap()
            .unwrap()
            .err()
            .expect("the OAuth client deadline must stop generation");
        server.abort();

        assert_eq!(error.code, "TIMEOUT");
        assert_eq!(error.message, "GitHits OAuth request timed out.");
        assert!(error.retryable);
        assert_eq!(submitted.load(Ordering::Relaxed), 1);
    }

    async fn read_fixture_request(
        listener: &tokio::net::TcpListener,
        route: &str,
    ) -> tokio::net::TcpStream {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

        let (socket, _) = listener.accept().await.unwrap();
        let mut socket = BufReader::new(socket);
        let mut line = String::new();
        socket.read_line(&mut line).await.unwrap();
        assert_eq!(line.trim_end(), route);
        let mut length = 0;
        loop {
            line.clear();
            assert_ne!(socket.read_line(&mut line).await.unwrap(), 0);
            if line == "\r\n" {
                break;
            }
            if let Some((name, value)) = line.split_once(':')
                && name.eq_ignore_ascii_case("content-length")
            {
                length = value.trim().parse().unwrap();
            }
        }
        socket.read_exact(&mut vec![0; length]).await.unwrap();
        socket.into_inner()
    }

    #[test]
    fn auth_config_requires_a_table_and_string_storage() {
        let path = std::path::Path::new("config.toml");
        for contents in [
            "auth = 2026-01-02",
            "auth = \"synthetic-config-marker\"",
            "auth = []",
            "[auth]\nstorage = 123",
        ] {
            assert!(
                parse_auth_storage_mode(contents, path).is_err(),
                "accepted an invalid auth config"
            );
        }
        assert!(matches!(
            parse_auth_storage_mode("auth = { storage = \"file\" }", path),
            Ok(Some(StorageMode::File))
        ));
        assert!(matches!(
            parse_auth_storage_mode("[auth]\nstorage = \" \"", path),
            Ok(None)
        ));
    }

    #[test]
    fn stored_credential_detects_expiry_and_the_proactive_threshold() {
        let now = OffsetDateTime::UNIX_EPOCH;
        let tokens = StoredToken {
            access_token: "fixture".into(),
            refresh_token: Some("fake-refresh".into()),
            expires_at: Some("1970-01-01T01:00:00Z".into()),
            created_at: Some("1970-01-01T00:00:00Z".into()),
        };
        assert!(!session::proactive_due(
            &tokens,
            now + time::Duration::minutes(53)
        ));
        assert!(session::proactive_due(
            &tokens,
            now + time::Duration::minutes(54)
        ));
        assert!(tokens.is_expired(now + time::Duration::hours(1)));
        assert!(crate::error_text(&expired_credential(), 80).contains("npx githits@latest login"));
    }
}

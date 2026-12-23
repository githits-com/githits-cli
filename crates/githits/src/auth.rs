mod auto_login;
mod browser;
mod callback;
mod commands;
mod files;
mod keychain;
mod lock;
mod login;
mod oauth;
mod session;
pub(crate) mod setup;
mod storage;

use crate::app_config::{ConfigFile, default_config_path, read_config_file};
use crate::{Failure, auth_failure, configuration, service_url};
pub(crate) use auto_login::{AutoLogin, LoginService};
pub(crate) use commands::{AuthCommand, logout};
use githits_tools::{ApiClient, ApiError, BearerToken, Url};
pub(crate) use keychain::read::{CredentialNotice, KEYCHAIN_WAIT_NOTICE, WAIT_MESSAGE, WaitNotice};
pub(crate) use login::{LoginArgs, PORT_REQUIREMENT, parse_port};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
pub(crate) use session::finish_rotation;
use std::env;
use std::path::{Path, PathBuf};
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

/// A keychain write that outlasts the notice delay, run as storage runs it.
#[cfg(test)]
pub(crate) async fn slow_keychain_write_fixture() -> Failure {
    session::blocking::<()>(|| {
        keychain::read::notify_slow_write_fixture();
        Err(Failure::new("UNKNOWN", "fixture write finished", false))
    })
    .await
    .expect_err("the fixture reports its marker failure")
}

#[cfg(test)]
pub(crate) fn warn_unsaved_refresh_fixture() {
    session::emit_unsaved_warning(StorageMode::Keychain);
}

/// The report for a refresh whose save failed, sent as `settle` sends it.
#[cfg(test)]
pub(crate) async fn unsaved_refresh_fixture() -> Failure {
    session::blocking::<()>(|| {
        keychain::read::notify_slow_write_fixture();
        warn_unsaved_refresh_fixture();
        Err(Failure::new("UNKNOWN", "fixture request finished", false))
    })
    .await
    .expect_err("the fixture reports its marker failure")
}

pub struct Environment {
    pub api_url: Url,
    pub mcp_namespace: String,
    pub app_url: &'static str,
}

impl Environment {
    pub fn from_env() -> Result<Self, Failure> {
        let development = is_development()?;
        crate::attribution::validate_session_override()?;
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

#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) enum StagedStatus {
    Authenticated,
    Required,
    Unsaved(StorageMode),
    Unknown,
    InvalidOverride(&'static str),
    Configuration(String),
}

fn supplied_bearer(token: &str) -> Result<BearerToken, &'static str> {
    BearerToken::new(token.trim_matches([' ', '\t', '\r', '\n'])).map_err(|error| match error {
        ApiError::MissingCredential => "GITHITS_API_TOKEN is set but empty.",
        _ => "GITHITS_API_TOKEN contains a line break or another character that a token cannot contain.",
    })
}

pub(crate) fn invalid_override(reason: &str) -> String {
    format!(
        "{reason} Set it to your GitHits API token, or unset it to use your saved GitHits sign-in."
    )
}

fn override_status() -> Option<StagedStatus> {
    match env_api_token() {
        Err(_) => Some(StagedStatus::InvalidOverride(
            "GITHITS_API_TOKEN is not valid UTF-8 text.",
        )),
        Ok(token) => token.map(|token| match supplied_bearer(&token) {
            Ok(_) => StagedStatus::Authenticated,
            Err(reason) => StagedStatus::InvalidOverride(reason),
        }),
    }
}

/// A staged install may refresh an existing session, but must never start login.
/// Validate only the namespace selector here. The refresh path owns network settings.
pub(crate) async fn staged_status() -> Result<StagedStatus, Failure> {
    async fn check() -> Result<StagedStatus, Failure> {
        is_development()?;
        if let Some(status) = override_status() {
            return Ok(status);
        }
        let scope = auth_scope();
        let store = session::blocking(move || LocalAuth::configured(scope).map(Arc::new)).await?;
        staged_session_status(
            session::resolve_session(store, session::SaveWarning::Immediate).await?,
        )
    }
    staged_result(check().await)
}

fn staged_session_status(
    session: Option<(StoredToken, RefreshSource)>,
) -> Result<StagedStatus, Failure> {
    // A replacement session held only by this invocation is unusable by
    // the next agent, even if its bearer expired while waiting for storage.
    match session {
        None => Ok(StagedStatus::Required),
        Some((_, RefreshSource::Unsaved(mode))) => Ok(StagedStatus::Unsaved(mode)),
        Some((tokens, _)) => {
            session::usable_bearer(&tokens)?.ok_or_else(expired_credential)?;
            Ok(StagedStatus::Authenticated)
        }
    }
}

fn staged_result(result: Result<StagedStatus, Failure>) -> Result<StagedStatus, Failure> {
    match result {
        Ok(status) => Ok(status),
        Err(error) if error.code == keychain::READ_TIMEOUT_CODE => Err(error),
        Err(error) if error.code == "INVALID_ARGUMENT" => {
            Ok(StagedStatus::Configuration(error.message))
        }
        Err(_) => Ok(StagedStatus::Unknown),
    }
}

pub(crate) async fn credential_for_request(scope: &str) -> Result<Credential, Failure> {
    crate::proxy::scheme_proxies()?;
    if let Some(token) = env_api_token()? {
        let bearer = supplied_bearer(&token)
            .map_err(|_| oauth_failure("The supplied authentication credential is invalid."))?;
        return Ok(Credential {
            bearer,
            refresh: RefreshSource::Environment,
        });
    }
    let scope = scope.to_owned();
    let store = session::blocking(move || LocalAuth::configured(scope).map(Arc::new)).await?;
    session::resolve(store)
        .await?
        .ok_or_else(missing_credential)
}

#[derive(Clone)]
enum RefreshSource {
    Environment,
    Local(Arc<LocalAuth>, std::time::Instant),
    Throttled(Failure),
    // A proactive exchange spent the refresh token still on disk.
    Unsaved(StorageMode),
}

pub(crate) struct Credential {
    bearer: BearerToken,
    refresh: RefreshSource,
}

impl Credential {
    pub(crate) fn bearer(&self) -> &BearerToken {
        &self.bearer
    }

    pub(crate) fn is_environment_override(&self) -> bool {
        matches!(self.refresh, RefreshSource::Environment)
    }

    pub(crate) async fn refresh_after_terms(&self) -> Option<Result<(), StorageMode>> {
        if let RefreshSource::Unsaved(mode) = self.refresh {
            return Some(Err(mode));
        }
        self.force_refresh()
            .await
            .ok()
            .flatten()
            .and_then(|fresh| fresh.terms_refresh_status())
    }

    async fn force_refresh(&self) -> Result<Option<session::Refreshed>, Failure> {
        let (store, started) = match &self.refresh {
            RefreshSource::Environment | RefreshSource::Unsaved(_) => return Ok(None),
            RefreshSource::Throttled(error) => return Err(error.clone()),
            RefreshSource::Local(store, started) => (store, *started),
        };
        session::refresh(
            store.clone(),
            session::RefreshWhen::Rejected(self.bearer().clone(), started),
            session::SaveWarning::Immediate,
        )
        .await
    }

    pub(crate) fn provide(
        self,
        api_url: Url,
        diagnostics: impl Fn(githits_tools::RequestDiagnostics<'_>) + Send + Sync + 'static,
    ) -> Result<ApiClient, Failure> {
        let refresh_enabled = !self.is_environment_override();
        let Self { bearer, refresh } = self;
        let configuration_error = |error: ApiError| match error {
            ApiError::ClientBuild(ref source) => {
                crate::proxy::client_error(source, &error.to_string())
            }
            _ => configuration("Invalid GITHITS_PUBLIC_API_URL."),
        };
        let builder = crate::proxy::client_builder()?;
        if !refresh_enabled {
            return ApiClient::with_http_builder(
                api_url,
                move || Ok(bearer.clone()),
                diagnostics,
                builder,
            )
            .map_err(configuration_error);
        }
        let bearer = Arc::new(std::sync::Mutex::new(bearer));
        let current = bearer.clone();
        let api = ApiClient::with_http_builder(
            api_url,
            move || {
                Ok(current
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .clone())
            },
            diagnostics,
            builder,
        )
        .map_err(configuration_error)?;
        Ok(api.with_authentication_refresh(move |rejected| {
            let credential = Credential {
                bearer: rejected,
                refresh: refresh.clone(),
            };
            let bearer = bearer.clone();
            async move {
                let fresh = match credential.force_refresh().await {
                    Ok(Some(fresh)) => match session::usable_bearer(&fresh.tokens) {
                        Ok(Some(bearer)) => bearer,
                        _ => return Ok(None),
                    },
                    Err(error) if error.code == keychain::READ_TIMEOUT_CODE => {
                        return Err(ApiError::KeychainReadTimeout {
                            message: error.message,
                        });
                    }
                    Err(error) if error.code == "RATE_LIMITED" => {
                        return Err(ApiError::AuthenticationRefreshRateLimited {
                            message: error.message,
                            retry_after_seconds: error
                                .details
                                .as_ref()
                                .and_then(|d| d["retryAfterSeconds"].as_u64()),
                        });
                    }
                    Err(error) if error.code == "TIMEOUT" => {
                        return Err(ApiError::AuthenticationRefreshTimeout {
                            message: error.message,
                            timeout_ms: error.details.and_then(|d| d["timeoutMs"].as_u64()),
                        });
                    }
                    Err(ref error)
                        if matches!(error.code, "PROTOCOL_ERROR" | "AUTH_REQUIRED")
                            && let Some(action) =
                                error.details.as_ref().and_then(|d| d["action"].as_str()) =>
                    {
                        if error.code == "AUTH_REQUIRED" {
                            return Err(ApiError::MissingSignInDetails {
                                message: error.message.clone(),
                                action: action.to_owned(),
                            });
                        }
                        return Err(ApiError::AuthenticationRefreshProtocol {
                            message: error.message.clone(),
                            action: action.to_owned(),
                        });
                    }
                    Err(error) if error.code == "NETWORK" => {
                        return Err(ApiError::AuthenticationRefreshNetwork {
                            message: error.message,
                        });
                    }
                    // Storage failures must not be reported as the original
                    // rejection.
                    Err(error) if error.code == "UNKNOWN" => {
                        return Err(ApiError::CredentialStorage {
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

pub(crate) const DEFAULT_MCP_URL: &str = "https://mcp.githits.com";

pub(crate) fn auth_scope() -> String {
    env::var("GITHITS_MCP_URL").unwrap_or_else(|_| {
        if env::var("GITHITS_ENV").as_deref() == Ok("dev") {
            "https://mcp-dev.githits.com".into()
        } else {
            DEFAULT_MCP_URL.into()
        }
    })
}

pub(crate) fn is_development() -> Result<bool, Failure> {
    match env::var("GITHITS_ENV").as_deref() {
        Ok("dev") => Ok(true),
        Err(env::VarError::NotPresent) | Ok("prod") => Ok(false),
        Ok(value) if value.trim().is_empty() => Ok(false),
        _ => Err(configuration("Invalid GITHITS_ENV: use prod or dev.")),
    }
}

// A closed diagnostic pipe must not change the command's exit status.
fn write_stderr(message: impl std::fmt::Display) {
    use std::io::Write;
    let _ = writeln!(std::io::stderr().lock(), "{message}");
}

// Presence checks must not discard a non-Unicode override and select OAuth.
fn raw_env_api_token() -> Option<std::ffi::OsString> {
    env::var_os("GITHITS_API_TOKEN").filter(|value| !value.is_empty())
}

fn env_api_token() -> Result<Option<String>, Failure> {
    raw_env_api_token()
        .map(std::ffi::OsString::into_string)
        .transpose()
        .map_err(|_| configuration("GITHITS_API_TOKEN must be valid UTF-8."))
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
    pub(crate) fn save_failure(self) -> &'static str {
        match self {
            Self::Keychain => "the system keychain is unavailable",
            Self::File => "the sign-in file could not be written",
        }
    }

    fn parse(value: &str, source: impl FnOnce() -> String) -> Result<Self, Failure> {
        match value.trim().to_ascii_lowercase().as_str() {
            "keychain" | "" => Ok(Self::Keychain),
            "file" => Ok(Self::File),
            _ => Err(Self::invalid(source())),
        }
    }

    fn invalid(source: String) -> Failure {
        configuration(&format!(
            r#"{source} must be "keychain" or "file". With "file", your GitHits sign-in is stored unencrypted on disk."#,
        ))
    }
}

fn env_storage_mode() -> Option<String> {
    env::var("GITHITS_AUTH_STORAGE")
        .ok()
        .filter(|mode| !mode.trim().is_empty())
}

fn storage_override() -> Result<Option<StorageMode>, Failure> {
    env_storage_mode()
        .map(|value| StorageMode::parse(&value, || "`GITHITS_AUTH_STORAGE`".into()))
        .transpose()
}

// Keep the invalid setting distinct until setup has chosen its recovery.
// Other commands still receive the original configuration diagnostic.
enum StorageError {
    InvalidOverride(Failure),
    Config(PathBuf, Box<AuthConfigError>),
    Other(Failure),
}

impl StorageError {
    fn invalid_setting(&self) -> Option<String> {
        match self {
            Self::InvalidOverride(_) => Some("`GITHITS_AUTH_STORAGE`".into()),
            Self::Config(path, error)
                if matches!(
                    **error,
                    AuthConfigError::Mode(_)
                        | AuthConfigError::Shape(AuthConfigShape::StorageString)
                ) =>
            {
                Some(storage_setting(path))
            }
            _ => None,
        }
    }

    fn into_failure(self) -> Failure {
        match self {
            Self::InvalidOverride(error) | Self::Other(error) => error,
            Self::Config(path, error) => error.into_failure(&path),
        }
    }
}

impl From<Failure> for StorageError {
    fn from(error: Failure) -> Self {
        Self::Other(error)
    }
}

fn storage_mode() -> Result<(StorageMode, PathBuf), StorageError> {
    match storage_override().map_err(StorageError::InvalidOverride)? {
        Some(mode) => Ok((mode, default_config_path()?)),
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

fn settings_path(path: &Path) -> PathBuf {
    if let Some(home) = env::home_dir()
        && let Ok(relative) = path.strip_prefix(home)
    {
        return Path::new("~").join(relative);
    }
    path.to_owned()
}

fn storage_setting(path: &Path) -> String {
    format!("`auth.storage` in `{}`", settings_path(path).display())
}

fn parse_auth_storage_mode(
    contents: &str,
    path: &Path,
) -> Result<Option<StorageMode>, AuthConfigError> {
    let config: toml::Table = toml::from_str(contents).map_err(|error| {
        let location = crate::app_config::toml_location(contents, &error);
        AuthConfigError::Toml(configuration(&format!(
            "Your GitHits settings file `{}` is not valid TOML{location}. Fix the file, then run the command again.",
            settings_path(path).display(),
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
            StorageMode::parse(mode, || storage_setting(path)).map_err(AuthConfigError::Mode)
        })
        .transpose()
}

enum AuthConfigError {
    Toml(Failure),
    Mode(Failure),
    Shape(AuthConfigShape),
}

impl AuthConfigError {
    fn into_failure(self, path: &Path) -> Failure {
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

fn read_configured_storage_mode() -> Result<(StorageMode, PathBuf), StorageError> {
    let ConfigFile { path, contents, .. } = read_config_file()?;
    match contents {
        Ok(contents) => Ok((
            parse_auth_storage_mode(&contents, &path)
                .map_err(|error| StorageError::Config(path.clone(), Box::new(error)))?
                .unwrap_or(StorageMode::Keychain),
            path,
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok((StorageMode::Keychain, path))
        }
        Err(error) if error.kind() == std::io::ErrorKind::InvalidData => {
            Err(StorageError::Other(configuration(&format!(
                "Your GitHits settings file `{}` is not valid UTF-8 text. Save it as UTF-8, then run the command again.",
                settings_path(&path).display(),
            ))))
        }
        Err(_) => Err(StorageError::Other(configuration(&format!(
            "Could not read your GitHits settings file `{}`. Check that the path points to a file you can read, then run the command again.",
            settings_path(&path).display(),
        )))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staged_status_distinguishes_absence_from_a_failed_refresh() {
        for status in [
            StagedStatus::Authenticated,
            StagedStatus::Required,
            StagedStatus::InvalidOverride("invalid"),
        ] {
            assert_eq!(staged_result(Ok(status.clone())).unwrap(), status);
        }
        let offline = Failure::new("NETWORK", "fixture offline", true);
        let missing_registration = oauth_failure("fixture missing client");
        for failure in [offline, missing_registration] {
            assert_eq!(staged_result(Err(failure)).unwrap(), StagedStatus::Unknown);
        }
        let timeout = Failure::new(keychain::READ_TIMEOUT_CODE, "fixture timeout", true);
        assert_eq!(
            staged_result(Err(timeout)).unwrap_err().code,
            keychain::READ_TIMEOUT_CODE
        );
    }

    #[test]
    fn unsaved_refresh_needs_forced_login_even_after_expiry() {
        let (_home, store) = storage::tests::session_fixture();
        let mut tokens = store.load_tokens().unwrap().unwrap();
        for offset in [-1, 60] {
            tokens.expires_at =
                format_timestamp(OffsetDateTime::now_utc() + time::Duration::seconds(offset));
            let source = RefreshSource::Unsaved(StorageMode::File);
            let outcome = staged_session_status(Some((tokens.clone(), source)));
            assert_eq!(
                staged_result(outcome).unwrap(),
                StagedStatus::Unsaved(StorageMode::File)
            );
        }
    }

    #[tokio::test]
    async fn an_unsaved_proactive_refresh_cannot_refresh_the_stored_session_again() {
        let credential = Credential {
            bearer: BearerToken::new("fixture-bearer").unwrap(),
            refresh: RefreshSource::Unsaved(StorageMode::File),
        };
        assert_eq!(
            credential.refresh_after_terms().await,
            Some(Err(StorageMode::File))
        );
    }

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
            refresh: RefreshSource::Local(store, std::time::Instant::now()),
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
        assert_eq!(
            error.details,
            Some(serde_json::json!({"timeoutMs": 120_000}))
        );
        assert_eq!(
            error.message,
            "The GitHits sign-in service did not respond in time."
        );
        assert!(error.retryable);
        assert_eq!(submitted.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn proactive_refresh_surfaces_timeout_after_terminal_rejection() {
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (_home, store) = storage::tests::session_fixture_with_client_clear_timeout(&url);
        let error = resolve_after_rejected_refresh(listener, &url, store, || {}).await;
        assert_eq!(error.code, keychain::READ_TIMEOUT_CODE);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn proactive_refresh_surfaces_file_failure_after_terminal_rejection() {
        use std::{fs, os::unix::fs::PermissionsExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (home, store) = storage::tests::session_fixture_at_scope(&url);
        let transaction = store.clone().acquire().unwrap();
        let mut token = transaction.tokens().unwrap().unwrap();
        let now = OffsetDateTime::now_utc();
        token.created_at = format_timestamp(now - time::Duration::minutes(59));
        token.expires_at = format_timestamp(now + time::Duration::minutes(1));
        transaction.save_tokens(&token).unwrap();
        drop(transaction);

        let directory = home.path().join("config/auth");
        let permissions = fs::metadata(&directory).unwrap().permissions();
        let read_only = fs::Permissions::from_mode(0o500);
        fs::set_permissions(&directory, read_only.clone()).unwrap();
        let can_write = tempfile::tempfile_in(&directory).is_ok();
        fs::set_permissions(&directory, permissions.clone()).unwrap();
        if can_write {
            return;
        }
        let blocked = directory.clone();
        let error = resolve_after_rejected_refresh(listener, &url, store, move || {
            fs::set_permissions(&blocked, read_only).unwrap();
        })
        .await;
        fs::set_permissions(&directory, permissions).unwrap();
        assert_eq!(error.code, "UNKNOWN");
    }

    #[tokio::test]
    async fn proactive_refresh_keeps_valid_bearer_after_discovery_failure() {
        use tokio::{io::AsyncWriteExt, net::TcpListener};

        for (status, body) in [("403 Forbidden", "{}"), ("200 OK", "{truncated")] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let (_home, store) = storage::tests::session_fixture_at_scope(&url);
            let transaction = store.clone().acquire().unwrap();
            let mut token = transaction.tokens().unwrap().unwrap();
            let now = OffsetDateTime::now_utc();
            token.created_at = format_timestamp(now - time::Duration::minutes(59));
            token.expires_at = format_timestamp(now + time::Duration::minutes(1));
            transaction.save_tokens(&token).unwrap();
            drop(transaction);

            let server = tokio::spawn(async move {
                let mut socket = read_fixture_request(
                    &listener,
                    "GET /.well-known/oauth-authorization-server HTTP/1.1",
                )
                .await;
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                socket.write_all(response.as_bytes()).await.unwrap();
            });
            let credential =
                tokio::time::timeout(std::time::Duration::from_secs(5), session::resolve(store))
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
            server.await.unwrap();
            assert!(credential.bearer == BearerToken::new(&token.access_token).unwrap());
        }
    }

    #[tokio::test]
    async fn auth_status_reports_a_saved_refresh_when_reads_stall_after_the_exchange() {
        use tokio::{io::AsyncWriteExt, net::TcpListener};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (_home, store, faults) = storage::tests::session_fixture_with_keychain_faults_at(&url);
        let transaction = store.clone().acquire().unwrap();
        let mut token = transaction.tokens().unwrap().unwrap();
        token.expires_at = Some("2025-01-01T01:00:00.000Z".into());
        transaction.save_tokens(&token).unwrap();
        drop(transaction);
        let metadata = json!({
            "authorization_endpoint": format!("{url}/authorize"),
            "registration_endpoint": format!("{url}/register"),
            "token_endpoint": format!("{url}/token")
        });
        let stalled = faults.clone();
        let server = tokio::spawn(async move {
            for (route, body) in [
                (
                    "GET /.well-known/oauth-authorization-server HTTP/1.1",
                    metadata.to_string(),
                ),
                (
                    "POST /token HTTP/1.1",
                    r#"{"access_token":"fake-fresh-access","refresh_token":"fake-fresh-refresh","expires_in":3600}"#.to_owned(),
                ),
            ] {
                let mut socket = read_fixture_request(&listener, route).await;
                if route.starts_with("POST") {
                    // Every read after the exchange would time out.
                    stalled.stall_reads(true);
                }
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        });

        let status = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            commands::status_for(store.clone()),
        )
        .await
        .unwrap()
        .unwrap();
        server.await.unwrap();

        assert!(
            status.starts_with("Authenticated (token refreshed).\n"),
            "{status}"
        );
        faults.stall_reads(false);
        let saved = store.load_tokens().unwrap().unwrap();
        assert_eq!(saved.access_token, "fake-fresh-access");
    }

    async fn resolve_after_rejected_refresh(
        listener: tokio::net::TcpListener,
        url: &str,
        store: Arc<LocalAuth>,
        before_rejection: impl FnOnce() + Send + 'static,
    ) -> Failure {
        use tokio::io::AsyncWriteExt;

        let metadata = json!({
            "authorization_endpoint": format!("{url}/authorize"),
            "registration_endpoint": format!("{url}/register"),
            "token_endpoint": format!("{url}/token")
        });
        let server = tokio::spawn(async move {
            let mut before_rejection = Some(before_rejection);
            for (route, status, body) in [
                (
                    "GET /.well-known/oauth-authorization-server HTTP/1.1",
                    "200 OK",
                    metadata.to_string(),
                ),
                (
                    "POST /token HTTP/1.1",
                    "400 Bad Request",
                    r#"{"error":"invalid_client"}"#.to_owned(),
                ),
            ] {
                let mut socket = read_fixture_request(&listener, route).await;
                if status == "400 Bad Request" {
                    before_rejection.take().unwrap()();
                }
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        });

        let result =
            tokio::time::timeout(std::time::Duration::from_secs(5), session::resolve(store))
                .await
                .unwrap();
        server.await.unwrap();
        result.err().expect("rejected bearer cannot be reused")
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

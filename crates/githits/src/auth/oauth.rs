use super::{ClientRegistration, timestamp};
use crate::{Failure, configuration};
use githits_tools::Url;
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;
use tokio::time::Instant;

pub(super) const OAUTH_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Rejection {
    InvalidClient,
    InvalidRefreshToken,
}

pub(super) enum RefreshError {
    Rejected(Rejection),
    Failed(Failure),
}

impl From<Failure> for RefreshError {
    fn from(error: Failure) -> Self {
        Self::Failed(error)
    }
}

#[derive(Deserialize)]
struct Metadata {
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ExpiresIn {
    Number(f64),
    Text(String),
}

impl ExpiresIn {
    fn duration(self) -> Option<time::Duration> {
        let seconds = match self {
            Self::Number(value) => value,
            Self::Text(value) => {
                let (integer, fraction) =
                    value.trim().split_once('.').unwrap_or((value.trim(), ""));
                if integer.is_empty()
                    || !integer.bytes().all(|byte| byte.is_ascii_digit())
                    || !fraction.bytes().all(|byte| byte.is_ascii_digit())
                    || (value.trim().contains('.') && fraction.is_empty())
                {
                    return None;
                }
                value.trim().parse().ok()?
            }
        };
        (seconds > 0.0)
            .then(|| time::Duration::checked_seconds_f64(seconds))
            .flatten()
    }
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<ExpiresIn>,
}

pub(super) struct RefreshedToken {
    pub(super) access: String,
    pub(super) refresh: Option<String>,
    pub(super) lifetime: time::Duration,
}

pub(super) struct Endpoints {
    pub(super) authorization: Url,
    registration: Url,
    token: Url,
}

pub(super) fn transport() -> Result<Client, Failure> {
    crate::proxy::client_builder()?
        .timeout(OAUTH_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| configuration("Could not configure OAuth transport."))
}

pub(super) enum DiscoveryError {
    Failed(Failure),
    Status(StatusCode),
    InvalidJson,
    MissingEndpoints,
    InvalidServiceUrl(&'static str),
}

impl DiscoveryError {
    pub(super) fn login_failure(self) -> Failure {
        match self {
            Self::Failed(error) => error,
            Self::InvalidServiceUrl(reason) => protocol_error(format!(
                "the sign-in service returned {reason}. {SERVICE_URL_ADVICE}"
            )),
            Self::Status(status) => protocol_error(format!(
                "Failed to discover OAuth endpoints: {} {}",
                status.as_u16(),
                status.canonical_reason().unwrap_or_default(),
            )),
            Self::InvalidJson => protocol_error("OAuth metadata response was not valid JSON."),
            Self::MissingEndpoints => protocol_error("OAuth metadata missing required endpoints"),
        }
    }

    fn refresh_failure(self) -> Failure {
        match self {
            Self::Failed(error) => error,
            Self::Status(StatusCode::GATEWAY_TIMEOUT) => timeout_error(),
            Self::InvalidServiceUrl(reason) => protocol_error(format!(
                "The sign-in service returned {reason}. {SERVICE_URL_ADVICE}"
            )),
            Self::Status(status) => http_error("The GitHits sign-in service returned", status),
            Self::InvalidJson | Self::MissingEndpoints => incomplete_response(),
        }
    }
}

pub(super) async fn discover(http: &Client, mcp_url: &str) -> Result<Endpoints, DiscoveryError> {
    let discovery = discovery_url(mcp_url).map_err(DiscoveryError::Failed)?;
    let started = Instant::now();
    let request_error = |error| DiscoveryError::Failed(network_error(error, started));
    let response = http.get(discovery).send().await.map_err(request_error)?;
    if response.status() == StatusCode::TOO_MANY_REQUESTS {
        return Err(DiscoveryError::Failed(crate::rate_limited(
            "Too many GitHits sign-in requests.",
            &response,
        )));
    }
    if !response.status().is_success() {
        return Err(DiscoveryError::Status(response.status()));
    }
    let bytes = response.bytes().await.map_err(request_error)?;
    let metadata: Metadata = serde_json::from_slice(&bytes).map_err(|error| {
        if error.is_data() {
            DiscoveryError::MissingEndpoints
        } else {
            DiscoveryError::InvalidJson
        }
    })?;
    if [
        &metadata.authorization_endpoint,
        &metadata.registration_endpoint,
        &metadata.token_endpoint,
    ]
    .iter()
    .any(|endpoint| endpoint.is_empty())
    {
        return Err(DiscoveryError::MissingEndpoints);
    }
    Ok(Endpoints {
        authorization: oauth_url(&metadata.authorization_endpoint)?,
        registration: oauth_url(&metadata.registration_endpoint)?,
        token: oauth_url(&metadata.token_endpoint)?,
    })
}

pub(super) async fn refresh(
    mcp_url: &str,
    client: &ClientRegistration,
    refresh_token: &str,
) -> Result<RefreshedToken, RefreshError> {
    let http = transport()?;
    let endpoint = discover(&http, mcp_url)
        .await
        .map_err(DiscoveryError::refresh_failure)?
        .token;
    let started = Instant::now();
    let response = http
        .post(endpoint)
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", client.client_id.as_str()),
            ("client_secret", client.client_secret.as_str()),
            ("refresh_token", refresh_token),
        ])
        .send()
        .await
        .map_err(|error| network_error(error, started))?;
    let status = response.status();
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(crate::rate_limited("Too many GitHits sign-in requests.", &response).into());
    }
    if status == StatusCode::GATEWAY_TIMEOUT {
        return Err(timeout_error().into());
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| network_error(error, started))?;
    if !status.is_success() {
        return Err(match classify_rejection(status, &bytes) {
            Some(rejection) => RefreshError::Rejected(rejection),
            None => http_error(
                "Could not refresh your GitHits sign-in: the sign-in service returned",
                status,
            )
            .into(),
        });
    }
    let invalid = incomplete_response;
    decode_tokens(
        serde_json::from_slice(&bytes).map_err(|_| invalid())?,
        false,
        invalid,
    )
    .map_err(Into::into)
}

#[derive(Deserialize)]
struct Registration {
    client_id: String,
    client_secret: String,
}

pub(super) struct ExchangeError {
    pub(super) message: String,
    pub(super) rejected_client: bool,
}

impl From<Failure> for ExchangeError {
    fn from(error: Failure) -> Self {
        Self {
            message: error.message,
            rejected_client: false,
        }
    }
}

impl Endpoints {
    pub(super) async fn register(
        &self,
        http: &Client,
        redirect: &str,
        attributed: &str,
    ) -> Result<ClientRegistration, Failure> {
        let started = Instant::now();
        let response = http
            .post(self.registration.clone())
            .json(&json!({
                "client_name": "GitHits CLI",
                "redirect_uris": [redirect, attributed],
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "token_endpoint_auth_method": "client_secret_post",
            }))
            .send()
            .await
            .map_err(|error| network_error(error, started))?;
        let status = response.status();
        if !status.is_success() {
            let bytes = response.bytes().await.unwrap_or_default();
            return Err(login_http_error(
                "Client registration failed",
                status,
                &bytes,
                &[],
            ));
        }
        let data = json_response(
            response,
            started,
            "Client registration response was not valid JSON.",
        )
        .await?;
        let missing = || protocol_error("Client registration response missing required fields");
        let registration: Registration = serde_json::from_value(data).map_err(|_| missing())?;
        if registration.client_id.is_empty() || registration.client_secret.is_empty() {
            return Err(missing());
        }
        Ok(ClientRegistration {
            client_id: registration.client_id,
            client_secret: registration.client_secret,
            redirect_uri: redirect.into(),
            registered_at: timestamp(),
        })
    }

    pub(super) async fn exchange(
        &self,
        http: &Client,
        client: &ClientRegistration,
        redirect: &str,
        code: &str,
        verifier: &str,
    ) -> Result<RefreshedToken, ExchangeError> {
        let started = Instant::now();
        let response = http
            .post(self.token.clone())
            .form(&[
                ("grant_type", "authorization_code"),
                ("client_id", &client.client_id),
                ("client_secret", &client.client_secret),
                ("code", code),
                ("code_verifier", verifier),
                ("redirect_uri", redirect),
            ])
            .send()
            .await
            .map_err(|error| network_error(error, started))?;
        let status = response.status();
        if !status.is_success() {
            let bytes = response.bytes().await.unwrap_or_default();
            let rejected_client =
                classify_rejection(status, &bytes) == Some(Rejection::InvalidClient);
            let error = login_http_error(
                "Token exchange failed",
                status,
                &bytes,
                &[&client.client_secret, code, verifier],
            );
            return Err(ExchangeError {
                message: error.message,
                rejected_client,
            });
        }
        let data = json_response(
            response,
            started,
            "Token exchange response was not valid JSON.",
        )
        .await?;
        let missing = || protocol_error("Token response missing required fields");
        if data.get("expires_in").is_some_and(Value::is_null) {
            return Err(missing().into());
        }
        decode_tokens(
            serde_json::from_value(data).map_err(|_| missing())?,
            true,
            missing,
        )
        .map_err(Into::into)
    }
}

async fn json_response(
    response: reqwest::Response,
    started: Instant,
    invalid: &str,
) -> Result<Value, Failure> {
    let bytes = response
        .bytes()
        .await
        .map_err(|error| network_error(error, started))?;
    serde_json::from_slice(&bytes).map_err(|_| protocol_error(invalid))
}

fn decode_tokens(
    token: TokenResponse,
    require_refresh: bool,
    invalid: impl Fn() -> Failure,
) -> Result<RefreshedToken, Failure> {
    if token.access_token.is_empty()
        || token.refresh_token.as_deref() == Some("")
        || (require_refresh && token.refresh_token.is_none())
    {
        return Err(invalid());
    }
    let lifetime = match token.expires_in {
        Some(expires_in) => expires_in.duration().ok_or_else(invalid)?,
        None => time::Duration::hours(1),
    };
    Ok(RefreshedToken {
        access: token.access_token,
        refresh: token.refresh_token,
        lifetime,
    })
}

fn discovery_url(mcp_url: &str) -> Result<Url, Failure> {
    let mut url = crate::service_url::parse(mcp_url, "GITHITS_MCP_URL").map_err(|error| {
        configuration(&format!(
            "{error} To use the default GitHits service, unset GITHITS_MCP_URL."
        ))
    })?;
    url.set_path(&format!(
        "{}/.well-known/oauth-authorization-server",
        url.path().trim_end_matches('/')
    ));
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

fn login_http_error(
    message: &str,
    status: StatusCode,
    bytes: &[u8],
    sensitive: &[&str],
) -> Failure {
    let mut error = http_error(&format!("{message} with"), status);
    let body = serde_json::from_slice::<Value>(bytes).unwrap_or_default();
    let detail = ["detail", "error_description", "message", "msg", "error"]
        .into_iter()
        .filter_map(|field| body[field].as_str())
        .map(|value| bounded_line(&redact(value.to_owned(), sensitive)))
        .find(|value| !value.is_empty());
    if let Some(detail) = detail {
        error.message.push(' ');
        error.message.push_str(&detail);
    }
    error
}

pub(super) fn redact(mut message: String, sensitive: &[&str]) -> String {
    for value in sensitive.iter().copied().filter(|value| !value.is_empty()) {
        message = message.replace(value, "[redacted]");
    }
    message
}

pub(super) fn bounded_line(value: &str) -> String {
    let line = value.replace(char::is_control, " ");
    let normalized = line.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.encode_utf16().count() <= 500 {
        return normalized;
    }
    let mut units = normalized.encode_utf16().take(497).collect::<Vec<_>>();
    units.extend([46; 3]);
    String::from_utf16_lossy(&units)
}

pub(super) const SERVICE_URL_ADVICE: &str = "Contact support@githits.com.";

fn oauth_url(value: &str) -> Result<Url, DiscoveryError> {
    use DiscoveryError::InvalidServiceUrl;
    let url = Url::parse(value).map_err(|_| InvalidServiceUrl("an invalid URL"))?;
    let https = url.scheme() == "https";
    let loopback = url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(https || loopback) {
        return Err(InvalidServiceUrl("an insecure URL"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(InvalidServiceUrl("a URL with a user name or password"));
    }
    Ok(url)
}

pub(super) fn protocol_error(message: impl Into<String>) -> Failure {
    Failure::new("PROTOCOL_ERROR", message, false)
}

fn incomplete_response() -> Failure {
    Failure {
        details: Some(json!({"action": "If this keeps happening, contact support@githits.com."})),
        ..protocol_error("The GitHits sign-in service returned an incomplete response.")
    }
}

fn http_error(message: &str, status: StatusCode) -> Failure {
    Failure::new(
        "BACKEND_ERROR",
        format!("{message} HTTP {}.", status.as_u16()),
        status.is_server_error(),
    )
}

fn network_error(error: reqwest::Error, started: Instant) -> Failure {
    // Socket timeouts can fire before the configured request deadline.
    if error.is_timeout() && started.elapsed() >= OAUTH_TIMEOUT {
        Failure {
            details: Some(json!({"timeoutMs": OAUTH_TIMEOUT.as_millis()})),
            ..timeout_error()
        }
    } else {
        Failure::new(
            "NETWORK",
            "Could not reach the GitHits sign-in service.",
            true,
        )
    }
}

fn timeout_error() -> Failure {
    Failure::new(
        "TIMEOUT",
        "The GitHits sign-in service did not respond in time.",
        true,
    )
}

fn classify_rejection(status: StatusCode, bytes: &[u8]) -> Option<Rejection> {
    if !status.is_client_error() {
        return None;
    }
    let body = serde_json::from_slice::<serde_json::Value>(bytes).unwrap_or_default();
    let code = ["error", "error_code", "code"]
        .into_iter()
        .filter_map(|field| body[field].as_str())
        .find(|value| !value.trim().is_empty())
        .map(str::to_ascii_lowercase);
    if matches!(
        code.as_deref(),
        Some(
            "invalid_grant"
                | "refresh_token_not_found"
                | "refresh_token_already_used"
                | "session_not_found"
                | "session_expired"
        )
    ) {
        return Some(Rejection::InvalidRefreshToken);
    }
    let text = String::from_utf8_lossy(bytes).to_ascii_lowercase();
    let descriptions = ["error_description", "errorDescription", "message", "msg"]
        .into_iter()
        .filter_map(|field| body[field].as_str())
        .map(str::to_ascii_lowercase)
        .collect::<Vec<_>>();
    let invalid_client = code.as_deref() == Some("invalid_client")
        || [
            "client not found",
            "client id not found",
            "client_id not found",
            "client does not match",
            "client authentication required",
            "invalid client credentials",
        ]
        .iter()
        .any(|reason| {
            text.contains(reason) || descriptions.iter().any(|value| value.contains(reason))
        });
    invalid_client.then_some(Rejection::InvalidClient)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_reports_userinfo_without_echoing_it() {
        let error = discovery_url("https://fixture@mcp.example.test").unwrap_err();
        assert_eq!(
            error.message,
            "Invalid GITHITS_MCP_URL: remove the user name and password. To use the default GitHits service, unset GITHITS_MCP_URL."
        );
    }

    #[test]
    fn oauth_error_detail_replaces_terminal_controls() {
        let body = r#"{"detail":"One\u001bTwo\u007fThree\u0084Four\u009bFive café"}"#;
        let error = login_http_error(
            "OAuth request failed",
            StatusCode::BAD_REQUEST,
            body.as_bytes(),
            &[],
        );
        assert_eq!(
            error.message,
            "OAuth request failed with HTTP 400. One Two Three Four Five café"
        );
    }

    #[test]
    fn discovery_gateway_timeout_has_no_local_duration() {
        let failure = DiscoveryError::Status(StatusCode::GATEWAY_TIMEOUT).refresh_failure();
        assert_eq!(failure.code, "TIMEOUT");
        assert!(failure.retryable);
        assert!(failure.details.is_none());
    }

    #[tokio::test]
    async fn early_transport_timeout_is_not_the_sign_in_deadline() {
        // A bound loopback socket accepts connections at the OS level but
        // never sends an HTTP response.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/token", listener.local_addr().unwrap());
        let started = Instant::now();
        let error = Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(100))
            .build()
            .unwrap()
            .post(url)
            .send()
            .await
            .unwrap_err();
        let failure = network_error(error, started);
        assert_eq!(failure.code, "NETWORK");
        assert!(failure.details.is_none());
        assert!(failure.retryable);
        assert_eq!(
            failure.message,
            "Could not reach the GitHits sign-in service."
        );
    }

    #[test]
    fn terminal_refresh_rejections_follow_provider_codes_and_client_text() {
        for body in [
            br#"{"error":"invalid_client"}"#.as_slice(),
            br#"{"error_code":"invalid_client"}"#.as_slice(),
            br#"{"code":"unauthorized","message":"Client authentication required"}"#.as_slice(),
            b"Client ID not found".as_slice(),
        ] {
            assert!(
                classify_rejection(StatusCode::UNAUTHORIZED, body)
                    == Some(Rejection::InvalidClient)
            );
            assert!(classify_rejection(StatusCode::SERVICE_UNAVAILABLE, body).is_none());
        }
        for body in [
            br#"{"code":"invalid_grant"}"#.as_slice(),
            br#"{"error_code":"refresh_token_already_used"}"#.as_slice(),
            br#"{"error":"session_expired"}"#.as_slice(),
        ] {
            assert!(
                classify_rejection(StatusCode::BAD_REQUEST, body)
                    == Some(Rejection::InvalidRefreshToken)
            );
        }
        assert!(
            classify_rejection(StatusCode::UNAUTHORIZED, br#"{"code":"unauthorized"}"#).is_none()
        );
    }
}

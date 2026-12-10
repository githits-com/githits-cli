use super::ClientRegistration;
use crate::{Failure, configuration};
use githits_tools::Url;
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use std::time::Duration;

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

pub(super) async fn refresh(
    mcp_url: &str,
    client: &ClientRegistration,
    refresh_token: &str,
) -> Result<RefreshedToken, RefreshError> {
    let discovery = discovery_url(mcp_url)?;
    let http = Client::builder()
        .timeout(OAUTH_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| configuration("Could not configure OAuth transport."))?;
    let response = http.get(discovery).send().await.map_err(network_error)?;
    let status = response.status();
    if !status.is_success() {
        return Err(http_error("Failed to discover OAuth endpoints", status).into());
    }
    let bytes = response.bytes().await.map_err(network_error)?;
    let metadata: Metadata = serde_json::from_slice(&bytes)
        .map_err(|_| protocol_error("OAuth metadata missing required endpoints."))?;
    oauth_url(
        &metadata.authorization_endpoint,
        "Invalid OAuth authorization endpoint",
    )?;
    oauth_url(
        &metadata.registration_endpoint,
        "Invalid OAuth registration endpoint",
    )?;
    let endpoint = oauth_url(&metadata.token_endpoint, "Invalid OAuth token endpoint")?;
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
        .map_err(network_error)?;
    let status = response.status();
    let bytes = response.bytes().await.map_err(network_error)?;
    if !status.is_success() {
        return Err(match classify_rejection(status, &bytes) {
            Some(rejection) => RefreshError::Rejected(rejection),
            None if status == StatusCode::GATEWAY_TIMEOUT => timeout_error().into(),
            None => http_error("Token refresh failed", status).into(),
        });
    }
    let invalid = || protocol_error("Token response missing required fields.");
    let token: TokenResponse = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    if token.access_token.is_empty() || token.refresh_token.as_deref() == Some("") {
        return Err(invalid().into());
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
    let mut url = oauth_url(mcp_url, "Invalid GITHITS_MCP_URL")
        .map_err(|error| configuration(&error.message))?;
    url.set_path(&format!(
        "{}/.well-known/oauth-authorization-server",
        url.path().trim_end_matches('/')
    ));
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

fn oauth_url(value: &str, message: &str) -> Result<Url, Failure> {
    let url = Url::parse(value)
        .map_err(|_| protocol_error(format!("{message}: expected a valid URL.")))?;
    let https = url.scheme() == "https";
    let loopback = url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(https || loopback) || !url.username().is_empty() || url.password().is_some() {
        return Err(protocol_error(format!(
            "{message}: use HTTPS or a loopback HTTP URL."
        )));
    }
    Ok(url)
}

pub(super) fn protocol_error(message: impl Into<String>) -> Failure {
    Failure::new("PROTOCOL_ERROR", message, false)
}

fn http_error(message: &str, status: StatusCode) -> Failure {
    Failure::new(
        "BACKEND_ERROR",
        format!("{message} with HTTP {}.", status.as_u16()),
        status.is_server_error(),
    )
}

fn network_error(error: reqwest::Error) -> Failure {
    if error.is_timeout() {
        timeout_error()
    } else {
        Failure::new(
            "NETWORK",
            "Could not reach the GitHits OAuth endpoint.",
            true,
        )
    }
}

fn timeout_error() -> Failure {
    Failure::new("TIMEOUT", "GitHits OAuth request timed out.", true)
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

    #[tokio::test]
    async fn oauth_transport_timeout_remains_retryable() {
        // A bound loopback socket accepts connections at the OS level but
        // never sends an HTTP response.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/token", listener.local_addr().unwrap());
        let error = Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(100))
            .build()
            .unwrap()
            .post(url)
            .send()
            .await
            .unwrap_err();
        let failure = network_error(error);
        assert_eq!(failure.code, "TIMEOUT");
        assert!(failure.retryable);
        assert_eq!(failure.message, "GitHits OAuth request timed out.");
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

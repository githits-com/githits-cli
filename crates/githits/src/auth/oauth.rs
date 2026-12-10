use super::ClientRegistration;
use githits_tools::Url;
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use std::time::Duration;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Rejection {
    InvalidClient,
    InvalidRefreshToken,
}

pub(super) struct RefreshError {
    pub(super) message: String,
    pub(super) rejection: Option<Rejection>,
}

impl RefreshError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            rejection: None,
        }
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
    let discovery = oauth_url(
        &format!(
            "{}/.well-known/oauth-authorization-server",
            mcp_url.trim_end_matches('/')
        ),
        "Invalid GITHITS_MCP_URL",
    )?;
    let http = Client::builder()
        .timeout(Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| RefreshError::new("Could not configure OAuth transport."))?;
    let response = http.get(discovery).send().await.map_err(network_error)?;
    if !response.status().is_success() {
        return Err(RefreshError::new(format!(
            "Failed to discover OAuth endpoints: HTTP {}.",
            response.status().as_u16()
        )));
    }
    let metadata: Metadata = response
        .json()
        .await
        .map_err(|_| RefreshError::new("OAuth metadata missing required endpoints."))?;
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
        return Err(RefreshError {
            message: format!("Token refresh failed with HTTP {}.", status.as_u16()),
            rejection: classify_rejection(status, &bytes),
        });
    }
    let invalid = || RefreshError::new("Token response missing required fields.");
    let token: TokenResponse = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    if token.access_token.is_empty() || token.refresh_token.as_deref() == Some("") {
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

fn oauth_url(value: &str, message: &str) -> Result<Url, RefreshError> {
    let url = Url::parse(value)
        .map_err(|_| RefreshError::new(format!("{message}: expected a valid URL.")))?;
    let https = url.scheme() == "https";
    let loopback = url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(https || loopback) || !url.username().is_empty() || url.password().is_some() {
        return Err(RefreshError::new(format!(
            "{message}: use HTTPS or a loopback HTTP URL."
        )));
    }
    Ok(url)
}

fn network_error(error: reqwest::Error) -> RefreshError {
    let message = if error.is_timeout() {
        "GitHits OAuth request timed out."
    } else {
        "Could not reach the GitHits OAuth endpoint."
    };
    RefreshError::new(message)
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

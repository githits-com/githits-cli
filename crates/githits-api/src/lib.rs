//! Async client for the GitHits public API. The caller supplies credentials,
//! the base URL, and the destination for diagnostics.

mod changelog;
mod code_diff;
mod dependencies;
mod example;
mod grep;
mod list;
mod package;
mod read;
mod resolve_target;
mod search;
mod upgrade_review;
mod vulnerabilities;

pub use changelog::*;
pub use code_diff::*;
pub use dependencies::*;
pub use example::*;
pub use grep::*;
pub use list::*;
pub use package::*;
pub use read::*;
pub use reqwest::Url;
pub use resolve_target::*;
pub use search::*;
pub use upgrade_review::*;
pub use vulnerabilities::*;

use reqwest::{RequestBuilder, StatusCode, header};
use serde::{Deserialize, de::DeserializeOwned};
use std::time::{Duration, Instant};
use thiserror::Error;
use time::{OffsetDateTime, format_description::well_known::Rfc2822};

/// A bearer credential whose debug output is redacted by its header value.
#[derive(Clone, Debug)]
pub struct BearerToken(header::HeaderValue);

impl BearerToken {
    pub fn new(token: &str) -> Result<Self, ApiError> {
        if token.is_empty() {
            return Err(ApiError::MissingCredential);
        }
        let mut value = header::HeaderValue::from_str(&format!("Bearer {token}"))
            .map_err(|_| ApiError::InvalidCredential)?;
        value.set_sensitive(true);
        Ok(Self(value))
    }
}

/// One completed request, including failures before an HTTP response arrives.
#[derive(Debug)]
pub struct RequestDiagnostics<'a> {
    pub method: &'static str,
    pub path: &'a str,
    pub status: Option<u16>,
    pub duration: Duration,
    pub bytes: usize,
}

#[derive(Debug, Error)]
pub enum ApiError {
    #[error("Invalid public API configuration.")]
    InvalidConfiguration,
    #[error("No local GitHits authentication token found.")]
    MissingCredential,
    #[error("The supplied authentication credential is invalid.")]
    InvalidCredential,
    #[error("Authentication required.")]
    Unauthenticated,
    #[error("Access denied.")]
    Forbidden,
    #[error("Terms acceptance required.")]
    TermsAcceptanceRequired(Box<PublicProblem>),
    #[error("Package not found.")]
    PackageNotFound,
    #[error("Version not found.")]
    VersionNotFound {
        available_versions: Vec<String>,
        latest_version: Option<String>,
        detail: Option<String>,
    },
    #[error("The package has no published releases.")]
    NoReleasedVersions,
    #[error("The package has no current release. Request an exact published version.")]
    NoCurrentRelease,
    #[error("The public API rejected the request.")]
    InvalidRequest {
        code: Option<String>,
        detail: Option<String>,
    },
    #[error("The public API rate limited the request.")]
    RateLimited { retry_after_seconds: Option<u64> },
    #[error("The public API request timed out.")]
    Timeout,
    #[error("The public API request failed.")]
    UpstreamFailure { retryable: bool },
    #[error("The public API request failed.")]
    TargetUpstreamFailure { retryable: bool },
    #[error("The public API returned an invalid response.")]
    MalformedResponse,
    #[error("The public API could not be reached.")]
    Network,
}

impl ApiError {
    fn from_response(status: StatusCode, bytes: &[u8], retry_after_seconds: Option<u64>) -> Self {
        if status == StatusCode::FORBIDDEN {
            return match serde_json::from_slice::<PublicProblem>(bytes) {
                Ok(mut problem) if problem.code == "TERMS_ACCEPTANCE_REQUIRED" => {
                    problem.status = status.as_u16();
                    problem.retry_after_seconds = retry_after_seconds;
                    Self::TermsAcceptanceRequired(Box::new(problem))
                }
                _ => Self::Forbidden,
            };
        }
        #[derive(Deserialize)]
        struct Problem {
            code: String,
            detail: Option<String>,
            #[serde(default)]
            available_package_versions: Vec<String>,
            latest_version: Option<String>,
            retryable: Option<bool>,
        }

        let problem = serde_json::from_slice::<Problem>(bytes).ok();
        let retryable = problem
            .as_ref()
            .and_then(|problem| problem.retryable)
            .unwrap_or(matches!(status.as_u16(), 502 | 503));
        match status.as_u16() {
            400 | 422 => {
                let (code, detail) =
                    problem.map_or((None, None), |problem| (Some(problem.code), problem.detail));
                Self::InvalidRequest { code, detail }
            }
            401 => Self::Unauthenticated,
            404 => match problem {
                Some(problem) => match problem.code.as_str() {
                    "PACKAGE_NOT_FOUND" => Self::PackageNotFound,
                    "VERSION_NOT_FOUND" => Self::VersionNotFound {
                        available_versions: problem.available_package_versions,
                        latest_version: problem.latest_version,
                        detail: problem.detail,
                    },
                    "NO_RELEASED_VERSIONS" => Self::NoReleasedVersions,
                    "NO_CURRENT_RELEASE" => Self::NoCurrentRelease,
                    _ => Self::UpstreamFailure { retryable },
                },
                None => Self::UpstreamFailure { retryable },
            },
            429 => Self::RateLimited {
                retry_after_seconds,
            },
            502 if problem.is_some_and(|problem| problem.code == "UPSTREAM_ERROR") => {
                Self::TargetUpstreamFailure { retryable }
            }
            504 => Self::Timeout,
            _ => Self::UpstreamFailure { retryable },
        }
    }
}

fn retry_after(value: &header::HeaderValue) -> Option<u64> {
    let value = value.to_str().ok()?;
    if let Ok(seconds) = value.parse() {
        return Some(seconds);
    }
    let deadline = OffsetDateTime::parse(value, &Rfc2822).ok()?;
    let remaining = (deadline - OffsetDateTime::now_utc()).as_seconds_f64();
    Some(remaining.ceil().max(0.0) as u64)
}

const REQUEST_ALLOWANCE: Duration = Duration::from_secs(30);

type CredentialProvider = dyn Fn() -> Result<BearerToken, ApiError> + Send + Sync;
type DiagnosticsSink = dyn Fn(RequestDiagnostics<'_>) + Send + Sync;

pub struct ApiClient {
    http: reqwest::Client,
    base_url: Url,
    credentials: Box<CredentialProvider>,
    diagnostics: Box<DiagnosticsSink>,
}

impl ApiClient {
    /// Validate the transport before a host loads its credential.
    pub fn validate_base_url(base_url: &Url) -> Result<(), ApiError> {
        let loopback = matches!(
            base_url.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]")
        );
        if !(base_url.scheme() == "https" || (base_url.scheme() == "http" && loopback))
            || base_url.host().is_none()
            || !base_url.username().is_empty()
            || base_url.password().is_some()
            || base_url.query().is_some()
            || base_url.fragment().is_some()
        {
            return Err(ApiError::InvalidConfiguration);
        }
        Ok(())
    }

    pub fn new(
        base_url: Url,
        credentials: impl Fn() -> Result<BearerToken, ApiError> + Send + Sync + 'static,
        diagnostics: impl Fn(RequestDiagnostics<'_>) + Send + Sync + 'static,
    ) -> Result<Self, ApiError> {
        Self::validate_base_url(&base_url)?;
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(REQUEST_ALLOWANCE)
            .build()
            .map_err(|_| ApiError::InvalidConfiguration)?;
        Ok(Self {
            http,
            base_url,
            credentials: Box::new(credentials),
            diagnostics: Box::new(diagnostics),
        })
    }

    async fn get_package(&self, request: PackageRequest<'_>) -> Result<PackageInfo, ApiError> {
        let url = self.package_url(request.registry, request.name, None)?;
        let fields = request
            .groups
            .iter()
            .map(|group| group.selector())
            .collect::<Vec<_>>()
            .join(",");
        let mut http_request = self.http.get(url.clone());
        if !fields.is_empty() {
            http_request = http_request.query(&[("fields", fields)]);
        }
        if let Some(version) = request.version {
            http_request = http_request.query(&[("version", version)]);
        }

        let response = self.send(http_request, "GET", url.path()).await?;
        if response.status.is_success() {
            serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)
        } else {
            Err(response.into_api_error())
        }
    }

    fn package_url(
        &self,
        registry: &str,
        name: &str,
        operation: Option<&str>,
    ) -> Result<Url, ApiError> {
        // The URL library drops dot segments rather than encoding them.
        if [registry, name]
            .into_iter()
            .any(|value| matches!(value, "" | "." | ".."))
        {
            return Err(ApiError::InvalidRequest {
                code: None,
                detail: None,
            });
        }
        self.url(
            ["v1", "packages", registry, name]
                .into_iter()
                .chain(operation),
        )
    }

    fn url<'a>(&self, segments: impl IntoIterator<Item = &'a str>) -> Result<Url, ApiError> {
        let mut url = self.base_url.clone();
        url.path_segments_mut()
            .map_err(|_| ApiError::InvalidConfiguration)?
            .pop_if_empty()
            .extend(segments);
        Ok(url)
    }

    async fn send(
        &self,
        request: RequestBuilder,
        method: &'static str,
        path: &str,
    ) -> Result<ApiResponse, ApiError> {
        let token = (self.credentials)()?;
        let start = Instant::now();
        let response = request.header(header::AUTHORIZATION, token.0).send().await;
        let mut status = None;
        let mut retry_after_seconds = None;
        let mut bytes = Vec::new();
        let response = async {
            let mut response = response?;
            status = Some(response.status());
            if response.status() == StatusCode::TOO_MANY_REQUESTS {
                retry_after_seconds = response
                    .headers()
                    .get(header::RETRY_AFTER)
                    .and_then(retry_after);
            }
            while let Some(chunk) = response.chunk().await? {
                bytes.extend_from_slice(&chunk);
            }
            Ok::<_, reqwest::Error>(response.status())
        }
        .await;
        (self.diagnostics)(RequestDiagnostics {
            method,
            path,
            status: status.map(|value| value.as_u16()),
            duration: start.elapsed(),
            bytes: bytes.len(),
        });
        match response {
            Ok(status) => Ok(ApiResponse {
                status,
                retry_after_seconds,
                bytes,
            }),
            Err(error) if error.is_timeout() => Err(ApiError::Timeout),
            Err(_) => Err(ApiError::Network),
        }
    }
}

struct ApiResponse {
    status: StatusCode,
    retry_after_seconds: Option<u64>,
    bytes: Vec<u8>,
}

impl ApiResponse {
    fn into_api_error(self) -> ApiError {
        ApiError::from_response(self.status, &self.bytes, self.retry_after_seconds)
    }

    fn public_problem<P: DeserializeOwned>(
        self,
        common: impl FnOnce(&mut P) -> &mut PublicProblem,
    ) -> Result<P, ApiError> {
        let Ok(mut problem) = serde_json::from_slice(&self.bytes) else {
            return Err(self.into_api_error());
        };
        let fields = common(&mut problem);
        fields.status = self.status.as_u16();
        fields.retry_after_seconds = self.retry_after_seconds;
        Ok(problem)
    }
}

/// Standard public problem facts, shared by operations with and without extensions.
#[derive(Debug, Deserialize, Error)]
#[error("{detail}")]
pub struct PublicProblem {
    #[serde(skip)]
    pub status: u16,
    pub code: String,
    pub detail: String,
    pub instance: Option<String>,
    pub retryable: Option<bool>,
    pub terms_url: Option<String>,
    pub acceptance_url: Option<String>,
    pub pool: Option<String>,
    pub limit: Option<u64>,
    pub resets_at: Option<String>,
    #[serde(skip)]
    pub retry_after_seconds: Option<u64>,
}

fn grep_timeout(wait_ms: Option<u32>, cursor: Option<&str>) -> Duration {
    let wait_ms = if cursor.is_some_and(|cursor| !cursor.trim().is_empty()) {
        0
    } else {
        wait_ms.unwrap_or_default().min(MAX_GREP_WAIT_TIMEOUT_MS)
    };
    indexing_deadline(wait_ms)
}

fn indexing_deadline(wait_ms: u32) -> Duration {
    // Leave time for the server to deliver its own deadline response and
    // retain the TypeScript client's minimum for ordinary requests.
    (REQUEST_ALLOWANCE + Duration::from_millis(u64::from(wait_ms)) + Duration::from_secs(5))
        .max(Duration::from_secs(120))
}

impl GrepApi for ApiClient {
    async fn grep(&self, request: GrepRequest) -> Result<GrepResponse, GrepError> {
        let timeout = grep_timeout(request.wait_timeout_ms, request.cursor.as_deref());
        let url = self.url(["v1", "grep"])?;
        let http_request = self.http.post(url.clone()).timeout(timeout).json(&request);
        let response = self.send(http_request, "POST", url.path()).await?;
        if response.status.is_success() {
            return serde_json::from_slice(&response.bytes)
                .map_err(|_| ApiError::MalformedResponse.into());
        }
        let problem = response.public_problem(|problem: &mut GrepProblem| &mut problem.common)?;
        Err(Box::new(problem).into())
    }
}

impl PackageApi for ApiClient {
    async fn package_info(&self, request: PackageRequest<'_>) -> Result<PackageInfo, ApiError> {
        self.get_package(request).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grep_transport_can_receive_the_server_deadline_response() {
        for (wait_ms, cursor, seconds) in [
            (None, None, 120),
            (Some(30_000), None, 120),
            (Some(120_000), None, 155),
            (Some(210_000), None, 245),
            (Some(210_001), None, 245),
            (Some(210_000), Some("opaque"), 120),
            (Some(210_000), Some("  "), 245),
        ] {
            assert_eq!(grep_timeout(wait_ms, cursor), Duration::from_secs(seconds));
        }
    }

    #[test]
    fn retry_after_accepts_both_header_forms() {
        assert_eq!(
            retry_after(&header::HeaderValue::from_static("30")),
            Some(30)
        );
        assert_eq!(
            retry_after(&header::HeaderValue::from_static(
                "Wed, 01 Jan 2020 00:00:00 GMT"
            )),
            Some(0)
        );
        assert_eq!(
            retry_after(&header::HeaderValue::from_static("invalid")),
            None
        );
    }
}

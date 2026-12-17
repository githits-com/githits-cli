//! Async client for the GitHits public API. The caller supplies credentials,
//! the base URL, and the destination for diagnostics.

pub mod advisory;
mod changelog;
mod code_diff;
mod dependencies;
mod discovery;
mod example;
mod grep;
mod list;
pub use discovery::*;
mod package;
mod read;
mod research;
mod resolve_target;
mod search;
mod upgrade_review;
mod vulnerabilities;
mod vulnerability_batch;

pub use changelog::*;
pub use code_diff::*;
pub use dependencies::*;
pub use example::*;
pub use grep::*;
pub use list::*;
pub use package::*;
pub use read::*;
pub use reqwest::Url;
pub use research::*;
pub use resolve_target::*;
pub use search::*;
pub use upgrade_review::*;
pub use vulnerabilities::*;
pub use vulnerability_batch::*;

use reqwest::{RequestBuilder, StatusCode, header};
use serde::{Deserialize, de::DeserializeOwned};
use std::time::{Duration, Instant};
use thiserror::Error;
use time::{OffsetDateTime, format_description::well_known::Rfc2822};

/// A bearer credential whose debug output is redacted by its header value.
#[derive(Clone, Debug, PartialEq, Eq)]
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

    /// Attaches this credential as a sensitive authorization header.
    pub fn authorize_request(&self, request: RequestBuilder) -> RequestBuilder {
        request.header(header::AUTHORIZATION, self.0.clone())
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
    /// Response bytes discarded after a complete Research terminal event.
    pub ignored_trailing_research_bytes: usize,
}

/// Local client identity supplied by the host for public API requests.
/// The host normalizes these values before passing them to the API client.
pub struct ClientAttribution<'a> {
    pub client_name: &'a str,
    pub client_version: &'a str,
    pub session_id: &'a str,
    pub agent: Option<&'a str>,
}

#[derive(Debug, Error)]
pub enum ApiError {
    #[error("Invalid public API configuration.")]
    InvalidConfiguration,
    #[error("Could not configure the connection to the GitHits public API.")]
    ClientBuild(#[source] reqwest::Error),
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
    #[error("Package withdrawn from the registry.")]
    RegistryWithdrawn { detail: Option<String> },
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
    #[error("{message}")]
    AuthenticationRefreshRateLimited {
        message: String,
        retry_after_seconds: Option<u64>,
    },
    #[error("The public API request timed out.")]
    Timeout,
    /// The configured request deadline elapsed locally, distinct from a gateway timeout.
    #[error("The public API request timed out.")]
    RequestDeadline(Duration),
    /// OAuth could not complete after the public API rejected its bearer token.
    #[error("{message}")]
    AuthenticationRefreshTimeout {
        message: String,
        timeout_ms: Option<u64>,
    },
    #[error("{message}")]
    AuthenticationRefreshNetwork { message: String },
    #[error("{message}")]
    AuthenticationRefreshProtocol { message: String, action: String },
    #[error("{message}")]
    MissingSignInDetails { message: String, action: String },
    #[error("{message}")]
    KeychainReadTimeout { message: String },
    /// Local credential storage failed while refreshing after a rejection.
    #[error("{message}")]
    CredentialStorage { message: String },
    #[error("The public API request failed.")]
    UpstreamFailure { retryable: bool },
    #[error("The public API request failed.")]
    TargetUpstreamFailure { retryable: bool },
    #[error("The public API returned an invalid response.")]
    MalformedResponse,
    #[error("The public API could not be reached.")]
    Network,
    /// Connection setup failed before the request could be submitted.
    #[error("The public API connection could not be established.")]
    Connect,
}

#[derive(Deserialize)]
struct PackageProblem {
    code: String,
    detail: Option<String>,
    reason: Option<String>,
    #[serde(default)]
    available_package_versions: Vec<String>,
    latest_version: Option<String>,
    retryable: Option<bool>,
}

fn validate_package_identity(registry: &str, name: &str) -> Result<(), ApiError> {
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
    Ok(())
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
        Self::from_package_problem(
            status,
            serde_json::from_slice(bytes).ok(),
            retry_after_seconds,
        )
    }

    fn from_package_problem(
        status: StatusCode,
        problem: Option<PackageProblem>,
        retry_after_seconds: Option<u64>,
    ) -> Self {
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
                    "PACKAGE_NOT_FOUND"
                        if problem.reason.as_deref() == Some("registry_withdrawn") =>
                    {
                        Self::RegistryWithdrawn {
                            detail: problem.detail,
                        }
                    }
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

/// Parse Retry-After for service and host HTTP clients.
pub fn retry_after(value: &header::HeaderValue) -> Option<u64> {
    let value = value.to_str().ok()?;
    if let Ok(seconds) = value.parse() {
        return Some(seconds);
    }
    let deadline = OffsetDateTime::parse(value, &Rfc2822).ok()?;
    let remaining = (deadline - OffsetDateTime::now_utc()).as_seconds_f64();
    Some(remaining.ceil().max(0.0) as u64)
}

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(250);
const INDEXING_BASE_ALLOWANCE: Duration = Duration::from_secs(30);

type CredentialProvider = dyn Fn() -> Result<BearerToken, ApiError> + Send + Sync;
type RefreshFuture = std::pin::Pin<
    Box<dyn std::future::Future<Output = Result<Option<BearerToken>, ApiError>> + Send>,
>;
type AuthenticationRefresh = dyn Fn(BearerToken) -> RefreshFuture + Send + Sync;
type DiagnosticsSink = dyn Fn(RequestDiagnostics<'_>) + Send + Sync;

pub struct ApiClient {
    http: reqwest::Client,
    base_url: Url,
    credentials: Box<CredentialProvider>,
    diagnostics: Box<DiagnosticsSink>,
    client_headers: header::HeaderMap,
    refresh_authentication: Option<Box<AuthenticationRefresh>>,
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
        Self::with_http_builder(
            base_url,
            credentials,
            diagnostics,
            reqwest::Client::builder(),
        )
    }

    /// Accept host transport settings while retaining API redirect, retry and timeout policy.
    pub fn with_http_builder(
        base_url: Url,
        credentials: impl Fn() -> Result<BearerToken, ApiError> + Send + Sync + 'static,
        diagnostics: impl Fn(RequestDiagnostics<'_>) + Send + Sync + 'static,
        builder: reqwest::ClientBuilder,
    ) -> Result<Self, ApiError> {
        Self::validate_base_url(&base_url)?;
        let http = builder
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(DEFAULT_REQUEST_TIMEOUT)
            .build()
            .map_err(ApiError::ClientBuild)?;
        Ok(Self {
            http,
            base_url,
            credentials: Box::new(credentials),
            diagnostics: Box::new(diagnostics),
            client_headers: header::HeaderMap::new(),
            refresh_authentication: None,
        })
    }

    /// Re-authorize once when the public API explicitly rejects the GitHits credential.
    /// Hosts retain ownership of credential refresh and storage. A declined
    /// refresh preserves the rejected response. A refresh transport failure is
    /// returned without retrying the original request.
    pub fn with_authentication_refresh<F, Fut>(mut self, refresh: F) -> Self
    where
        F: Fn(BearerToken) -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = Result<Option<BearerToken>, ApiError>> + Send + 'static,
    {
        self.refresh_authentication = Some(Box::new(move |rejected| Box::pin(refresh(rejected))));
        self
    }

    /// Attach host-supplied identity without exposing it through diagnostics.
    /// Returns [`ApiError::InvalidConfiguration`] if a value cannot be sent as an HTTP header.
    pub fn with_attribution(
        mut self,
        attribution: ClientAttribution<'_>,
    ) -> Result<Self, ApiError> {
        let mut headers = header::HeaderMap::new();
        for (name, value, sensitive) in [
            (
                "x-githits-client-name",
                Some(attribution.client_name),
                false,
            ),
            (
                "x-githits-client-version",
                Some(attribution.client_version),
                false,
            ),
            ("x-githits-session-id", Some(attribution.session_id), true),
            ("x-githits-agent", attribution.agent, true),
        ] {
            if let Some(value) = value {
                let mut value = header::HeaderValue::from_bytes(value.as_bytes())
                    .map_err(|_| ApiError::InvalidConfiguration)?;
                value.set_sensitive(sensitive);
                headers.insert(name, value);
            }
        }
        self.client_headers = headers;
        Ok(self)
    }

    async fn get_package(&self, request: PackageRequest<'_>) -> Result<PackageInfo, ApiError> {
        let url = self.package_url(request.registry, request.name, None)?;
        let fields = request.fields();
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
        validate_package_identity(registry, name)?;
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
        let retry = self
            .refresh_authentication
            .as_ref()
            .and_then(|refresh| request.try_clone().map(|request| (refresh, request)));
        let response = self
            .send_attempt(request, method, path, token.clone())
            .await?;
        if let Some((refresh, request)) = retry
            && response.rejected_bearer()
            && let Some(token) = refresh(token).await?
        {
            return self.send_attempt(request, method, path, token).await;
        }
        Ok(response)
    }

    fn authorized_request(&self, request: RequestBuilder, token: &BearerToken) -> RequestBuilder {
        token.authorize_request(request.headers(self.client_headers.clone()))
    }

    async fn send_attempt(
        &self,
        request: RequestBuilder,
        method: &'static str,
        path: &str,
        token: BearerToken,
    ) -> Result<ApiResponse, ApiError> {
        let start = Instant::now();
        let request = self
            .authorized_request(request, &token)
            .build()
            .map_err(|_| ApiError::Network)?;
        let deadline = request
            .timeout()
            .copied()
            .unwrap_or(DEFAULT_REQUEST_TIMEOUT);
        let response = self.http.execute(request).await;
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
            ignored_trailing_research_bytes: 0,
        });
        match response {
            Ok(status) => Ok(ApiResponse {
                status,
                retry_after_seconds,
                bytes,
            }),
            // Retain only rejections we can classify from the status alone.
            // A 401 can require provider reconnection or a new GitHits sign-in.
            Err(_)
                if let Some(rejection) =
                    status.filter(|s| matches!(s.as_u16(), 400 | 422 | 429)) =>
            {
                Ok(ApiResponse {
                    status: rejection,
                    bytes: Vec::new(),
                    retry_after_seconds,
                })
            }
            Err(error) if error.is_connect() => Err(ApiError::Connect),
            Err(error) if error.is_timeout() && start.elapsed() >= deadline => {
                Err(ApiError::RequestDeadline(deadline))
            }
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

fn refreshable_rejection(status: u16, code: &str) -> bool {
    matches!(
        (status, code),
        (401, "AUTHENTICATION_REQUIRED") | (403, "TERMS_ACCEPTANCE_REQUIRED")
    )
}

impl ApiResponse {
    fn rejected_bearer(&self) -> bool {
        matches!(
            self.status,
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ) && serde_json::from_slice::<serde_json::Value>(&self.bytes).is_ok_and(|problem| {
            problem["code"]
                .as_str()
                .is_some_and(|code| refreshable_rejection(self.status.as_u16(), code))
        })
    }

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
    (INDEXING_BASE_ALLOWANCE + Duration::from_millis(u64::from(wait_ms)) + Duration::from_secs(5))
        .max(Duration::from_secs(120))
}

impl GrepApi for ApiClient {
    async fn grep(&self, request: GrepRequest) -> Result<GrepResponse, GrepError> {
        let timeout = grep_timeout(request.wait_timeout_ms, request.cursor.as_deref());
        let url = self.url(["v1", "grep"])?;
        let http_request = self.http.post(url.clone()).timeout(timeout).json(&request);
        let http_request = if request.fields.is_empty() {
            http_request
        } else {
            let fields = request
                .fields
                .iter()
                .map(|field| match field {
                    GrepGroup::ResolutionDetails => "resolution_details",
                    GrepGroup::PathWarnings => "path_warnings",
                    GrepGroup::IndexingEstimates => "indexing_estimates",
                })
                .collect::<Vec<_>>()
                .join(",");
            http_request.query(&[("fields", fields)])
        };
        let response = self.send(http_request, "POST", url.path()).await?;
        if response.status.is_success() {
            let page: GrepResponse =
                serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)?;
            if request.fields.iter().any(|field| match field {
                GrepGroup::ResolutionDetails => page.target_resolutions.is_none(),
                GrepGroup::PathWarnings => page.path_warnings.is_none(),
                GrepGroup::IndexingEstimates => page.indexing_estimates.is_none(),
            }) {
                return Err(ApiError::MalformedResponse.into());
            }
            return Ok(page);
        }
        let problem =
            response.public_problem(|problem: &mut GrepProblem| &mut problem.repository.common)?;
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
    fn both_attempts_preserve_sensitive_attribution_and_bearer_headers() {
        let url = Url::parse("https://api.example.test/").unwrap();
        let api = ApiClient::new(
            url.clone(),
            || BearerToken::new("fixture-initial-bearer"),
            |_| {},
        )
        .unwrap()
        .with_attribution(ClientAttribution {
            client_name: "githits-fixture",
            client_version: "0.0.0",
            session_id: "fixture-session",
            agent: Some("fixture-agent"),
        })
        .unwrap();
        let first = api.http.get(url);
        let retry = first.try_clone().unwrap();
        for (request, bearer) in [
            (first, "fixture-initial-bearer"),
            (retry, "fixture-renewed-bearer"),
        ] {
            let bearer = BearerToken::new(bearer).unwrap();
            let built = api.authorized_request(request, &bearer).build().unwrap();
            let headers = built.headers();
            assert!(headers[header::AUTHORIZATION].is_sensitive());
            assert!(headers["x-githits-session-id"].is_sensitive());
            assert!(headers["x-githits-agent"].is_sensitive());
            assert!(!headers["x-githits-client-name"].is_sensitive());
            assert!(!headers["x-githits-client-version"].is_sensitive());
        }
    }

    #[test]
    fn only_a_public_bearer_rejection_can_trigger_refresh() {
        for (status, body, rejected) in [
            (
                StatusCode::UNAUTHORIZED,
                br#"{"code":"AUTHENTICATION_REQUIRED"}"#.as_slice(),
                true,
            ),
            (
                StatusCode::UNAUTHORIZED,
                br#"{"code":"REAUTH_REQUIRED"}"#.as_slice(),
                false,
            ),
            (StatusCode::UNAUTHORIZED, br#"{}"#.as_slice(), false),
            (
                StatusCode::FORBIDDEN,
                br#"{"code":"TERMS_ACCEPTANCE_REQUIRED"}"#.as_slice(),
                true,
            ),
            (
                StatusCode::FORBIDDEN,
                br#"{"code":"FORBIDDEN"}"#.as_slice(),
                false,
            ),
            (
                StatusCode::FORBIDDEN,
                br#"{"code":"AUTHENTICATION_REQUIRED"}"#.as_slice(),
                false,
            ),
        ] {
            let response = ApiResponse {
                status,
                retry_after_seconds: None,
                bytes: body.to_vec(),
            };
            assert_eq!(response.rejected_bearer(), rejected);
        }
    }

    pub(super) async fn stalled_client(connect: bool) -> (ApiClient, tokio::task::JoinHandle<()>) {
        stalled_response(
            connect,
            b"HTTP/1.1 503 Error\r\nContent-Length: 40\r\n\r\n{",
        )
        .await
    }

    pub(super) async fn stalled_response(
        connect: bool,
        response: &'static [u8],
    ) -> (ApiClient, tokio::task::JoinHandle<()>) {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let scheme = if connect { "https" } else { "http" };
        let mut api = ApiClient::new(
            format!("{scheme}://{}/", listener.local_addr().unwrap())
                .parse()
                .unwrap(),
            || BearerToken::new("local-fixture"),
            |_| {},
        )
        .unwrap();
        api.http = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_millis(300))
            .read_timeout(Duration::from_secs(1))
            .build()
            .unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            if !connect {
                socket.readable().await.unwrap();
                socket.write_all(response).await.unwrap();
            }
            socket.read_to_end(&mut vec![]).await.unwrap();
        });
        (api, server)
    }

    async fn stalled_example(connect: bool) -> ExampleError {
        let (api, server) = stalled_client(connect).await;
        let error = api
            .generate_example(&ExampleRequest {
                query: "fixture".into(),
                language: None,
                license_mode: None,
            })
            .await
            .unwrap_err();
        server.await.unwrap();
        error
    }

    #[tokio::test]
    async fn stalled_example_does_not_infer_auth_or_not_found_from_status() {
        for response in [
            &b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 40\r\n\r\n{"[..],
            &b"HTTP/1.1 404 Not Found\r\nContent-Length: 40\r\n\r\n{"[..],
        ] {
            let (api, server) = stalled_response(false, response).await;
            let error = api
                .generate_example(&ExampleRequest {
                    query: "fixture".into(),
                    language: None,
                    license_mode: None,
                })
                .await
                .unwrap_err();
            server.await.unwrap();
            assert!(matches!(error, ExampleError::Api(ApiError::Timeout)));
        }
    }

    #[tokio::test]
    async fn partial_advisory_rejection_keeps_the_http_status_and_delay() {
        use crate::advisory::{AdvisoryApi, AdvisoryError, AdvisoryRequest};
        let (api, server) = stalled_response(
            false,
            b"HTTP/1.1 429 Rate Limited\r\nRetry-After: 17\r\nContent-Length: 40\r\n\r\n{",
        )
        .await;
        let result = api.advisory(AdvisoryRequest::new("fixture").unwrap()).await;
        server.await.unwrap();
        assert!(matches!(
            result,
            Err(AdvisoryError::Http {
                status: 429,
                retry_after_seconds: Some(17)
            })
        ));
    }

    #[tokio::test]
    async fn throttled_example_keeps_retry_after_when_the_body_stalls() {
        let (api, server) = stalled_response(
            false,
            b"HTTP/1.1 429 Rate Limited\r\nRetry-After: 17\r\nContent-Length: 40\r\n\r\n{",
        )
        .await;
        let error = api
            .generate_example(&ExampleRequest {
                query: "fixture".into(),
                language: None,
                license_mode: None,
            })
            .await
            .unwrap_err();
        server.await.unwrap();
        assert!(
            matches!(
                error,
                ExampleError::Api(ApiError::RateLimited {
                    retry_after_seconds: Some(17)
                })
            ),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn example_body_timeout_keeps_submission_uncertain() {
        let error = stalled_example(false).await;
        assert!(
            matches!(error, ExampleError::Api(ApiError::Timeout)),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn example_connect_timeout_precedes_submission() {
        let error = stalled_example(true).await;
        assert!(
            matches!(error, ExampleError::Api(ApiError::Connect)),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn request_deadline_stays_active_after_receiving_headers() {
        use std::sync::{Arc, Mutex};
        use tokio::{
            io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
            net::TcpListener,
            time::timeout,
        };

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = BufReader::new(socket);
            let mut line = String::new();
            loop {
                line.clear();
                assert_ne!(socket.read_line(&mut line).await.unwrap(), 0);
                if line == "\r\n" {
                    break;
                }
            }
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 12\r\n\r\npartial")
                .await
                .unwrap();
            assert_eq!(socket.read(&mut [0]).await.unwrap(), 0);
        });
        let events = Arc::new(Mutex::new(Vec::new()));
        let recorded = events.clone();
        let client = ApiClient::new(
            url.clone(),
            || BearerToken::new("local-deadline-fixture"),
            move |event| recorded.lock().unwrap().push((event.status, event.bytes)),
        )
        .unwrap();
        let request = client.http.get(url).timeout(Duration::from_secs(1));
        assert!(matches!(
            client.send(request, "GET", "/").await,
            Err(ApiError::RequestDeadline(duration)) if duration == Duration::from_secs(1)
        ));
        assert_eq!(*events.lock().unwrap(), [(Some(200), 7)]);
        timeout(Duration::from_secs(5), server)
            .await
            .unwrap()
            .unwrap();
    }

    #[test]
    fn public_api_deadlines_allow_slow_responses_but_bound_connection_setup() {
        assert_eq!(CONNECT_TIMEOUT, Duration::from_secs(30));
        assert_eq!(DEFAULT_REQUEST_TIMEOUT, Duration::from_secs(250));
    }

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

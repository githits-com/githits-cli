use crate::{ApiClient, ApiError, PublicProblem};
use serde::{Deserialize, Serialize};
use std::{future::Future, str::FromStr, time::Duration};
use thiserror::Error;

// Leave room for the public API's 240-second generation deadline to deliver
// its response. Shorter lookup deadlines still apply to other routes.
pub const EXAMPLE_REQUEST_TIMEOUT: Duration = Duration::from_secs(245);

/// Generate and save one example. An uncertain outcome must not be retried automatically.
pub trait ExampleApi: Send + Sync {
    fn generate_example(
        &self,
        request: &ExampleRequest,
    ) -> impl Future<Output = Result<ExampleResponse, ExampleError>> + Send;
}

#[derive(Debug, Serialize)]
pub struct ExampleRequest {
    pub query: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license_mode: Option<ExampleLicenseMode>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ExampleLicenseMode {
    Strict,
    Yolo,
    Custom,
}

impl FromStr for ExampleLicenseMode {
    type Err = &'static str;

    fn from_str(mode: &str) -> Result<Self, Self::Err> {
        match mode {
            "strict" => Ok(Self::Strict),
            "yolo" => Ok(Self::Yolo),
            "custom" => Ok(Self::Custom),
            _ => Err("expected strict, yolo, or custom"),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct ExampleResponse {
    pub result: String,
    /// Authoritative saved-solution identity, independent of any earlier Markdown link.
    pub solution_id: String,
    pub search_status: ExampleSearchStatus,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ExampleSearchStatus {
    Complete,
    Degraded,
}

#[derive(Debug, Error)]
pub enum ExampleError {
    #[error(transparent)]
    Api(#[from] ApiError),
    #[error(transparent)]
    Problem(Box<PublicProblem>),
}

impl ExampleApi for ApiClient {
    async fn generate_example(
        &self,
        request: &ExampleRequest,
    ) -> Result<ExampleResponse, ExampleError> {
        let url = self.url(["v1", "examples", "search"])?;
        let http_request = self
            .http
            .post(url.clone())
            .timeout(EXAMPLE_REQUEST_TIMEOUT)
            .json(request);
        let response = self.send(http_request, "POST", url.path()).await?;
        if response.status.is_success() {
            serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse.into())
        } else {
            let problem = response.public_problem(|problem: &mut PublicProblem| problem)?;
            Err(ExampleError::Problem(Box::new(problem)))
        }
    }
}

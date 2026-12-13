use crate::{ApiClient, ApiError, IndexingWorkEstimate, indexing_deadline};
use serde::{Deserialize, Serialize};
use std::{future::Future, time::Duration};
use thiserror::Error;

/// One page of the public inventory, usable by a native or embedding host.
/// A page with more entries includes a nonblank continuation cursor.
pub trait ListApi: Send + Sync {
    fn list(
        &self,
        request: &ListRequest,
    ) -> impl Future<Output = Result<ListResponse, ListError>> + Send;
}

pub const MAX_LIST_WAIT_TIMEOUT_MS: u32 = 210_000;

#[derive(Debug, Serialize)]
pub struct ListRequest {
    #[serde(skip)]
    pub fields: Vec<ListGroup>,
    pub target: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recursive: Option<bool>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub file_types: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub languages: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub intents: Vec<ListIntent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    pub wait_timeout_ms: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ListIntent {
    Production,
    Test,
    Benchmark,
    Example,
    Generated,
    Fixture,
    Build,
    Vendor,
}

#[derive(Debug, Deserialize)]
pub struct ListResponse {
    pub hint: Option<String>,
    #[serde(default)]
    pub indexing_estimates: Vec<IndexingWorkEstimate>,
    pub inventory_kind: String,
    pub requested_target: String,
    pub canonical_target: Option<String>,
    pub entries: Vec<ListEntry>,
    pub has_more: bool,
    pub next_cursor: Option<String>,
    pub indexed_version: Option<String>,
    pub resolution: Option<ListResolution>,
    pub target_resolution: Option<ListTargetResolution>,
    pub code_index_state: Option<String>,
    pub indexing_status: Option<String>,
    pub indexing_ref: Option<String>,
    pub available_versions: Option<Vec<ListAvailableVersion>>,
    pub indexing_estimate: Option<ListIndexingEstimate>,
    pub inventory_state: Option<String>,
    pub crawl_status: Option<String>,
    pub coverage_state: Option<String>,
    pub coverage_reason: Option<String>,
    pub preparation: Option<ListPreparation>,
}

#[derive(Debug, Deserialize)]
pub struct ListEntry {
    pub kind: String,
    pub path: String,
    pub read: Option<ListReadAction>,
    pub browse: Option<ListBrowseAction>,
    pub title: Option<String>,
    pub language: Option<String>,
    pub file_type: Option<String>,
    pub intent: Option<String>,
    pub byte_size: Option<u64>,
    pub line_count: Option<u64>,
    pub content_hash: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ListReadAction {
    pub target: String,
    pub path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ListBrowseAction {
    pub target: String,
    pub paths: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
pub struct ListResolution {
    pub requested_version: Option<String>,
    pub requested_ref: Option<String>,
    pub resolved_ref: Option<String>,
    pub commit_sha: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ListTargetResolution {
    pub requested: Option<ListIdentity>,
    pub resolved_requested: Option<ListIdentity>,
    pub served: Option<ListIdentity>,
    pub freshness: Option<String>,
    pub freshness_reason: Option<String>,
    pub indexing_ref: Option<String>,
    // The public API returns empty arrays when recovery alternatives are unavailable.
    pub available_versions: Vec<ListAvailableVersion>,
    pub available_refs: Vec<ListAvailableVersion>,
    pub suggested_refs: Vec<ListAvailableVersion>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListGroup {
    Hint,
    IndexingEstimates,
    ResolutionDetails,
}

pub type ListIdentity = crate::SourceIdentity;
pub type ListAvailableVersion = crate::SourceAlternative;
pub type ListIndexingEstimate = crate::IndexingDuration;

#[derive(Debug, Deserialize)]
pub struct ListPreparation {
    pub selected: u64,
    pub enqueued: u64,
    pub repair_limit_reached: u64,
    pub active_jobs: Vec<ListPreparationJob>,
    pub awaited: Vec<ListPreparationWait>,
}

#[derive(Debug, Deserialize)]
pub struct ListPreparationJob {
    pub mode: Option<String>,
    pub state: String,
}

#[derive(Debug, Deserialize)]
pub struct ListPreparationWait {
    pub mode: Option<String>,
    /// Stable compatibility outcome.
    pub outcome: String,
    /// Exact execution result, including superseded and failed waits.
    pub status: String,
}

pub type ListProblem = crate::RepositoryProblem;

#[derive(Debug, Error)]
pub enum ListError {
    #[error(transparent)]
    Transport(#[from] ApiError),
    #[error(transparent)]
    Problem(#[from] Box<ListProblem>),
}

fn list_timeout(wait_timeout_ms: u32) -> Duration {
    indexing_deadline(wait_timeout_ms.min(MAX_LIST_WAIT_TIMEOUT_MS))
}

impl ListApi for ApiClient {
    async fn list(&self, request: &ListRequest) -> Result<ListResponse, ListError> {
        let url = self.url(["v1", "list"])?;
        let http_request = self
            .http
            .post(url.clone())
            .timeout(list_timeout(request.wait_timeout_ms))
            .json(request);
        let http_request = if request.fields.is_empty() {
            http_request
        } else {
            let fields = request
                .fields
                .iter()
                .map(|field| match field {
                    ListGroup::Hint => "hint",
                    ListGroup::IndexingEstimates => "indexing_estimates",
                    ListGroup::ResolutionDetails => "resolution_details",
                })
                .collect::<Vec<_>>()
                .join(",");
            http_request.query(&[("fields", fields)])
        };
        let response = self.send(http_request, "POST", url.path()).await?;
        if response.status.is_success() {
            let page: ListResponse =
                serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)?;
            if page.has_more
                && page
                    .next_cursor
                    .as_deref()
                    .is_none_or(|cursor| cursor.trim().is_empty())
            {
                return Err(ApiError::MalformedResponse.into());
            }
            return Ok(page);
        }
        let problem = response.public_problem(|problem: &mut ListProblem| &mut problem.common)?;
        Err(Box::new(problem).into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_deadline_covers_the_configured_wait() {
        assert_eq!(list_timeout(0), Duration::from_secs(120));
        assert_eq!(list_timeout(30_000), Duration::from_secs(120));
        assert_eq!(
            list_timeout(MAX_LIST_WAIT_TIMEOUT_MS),
            Duration::from_secs(245)
        );
    }
}

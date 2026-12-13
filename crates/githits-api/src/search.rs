use crate::{ApiClient, ApiError, ApiResponse, RepositoryProblem, indexing_deadline};
use reqwest::RequestBuilder;
use serde::{Deserialize, Serialize};
use std::future::Future;
use thiserror::Error;

/// Discovery across indexed targets and observations of an existing search.
pub trait SearchApi: Send + Sync {
    fn search(
        &self,
        request: &SearchRequest,
        groups: &[SearchGroup],
    ) -> impl Future<Output = Result<SearchObservation, SearchError>> + Send;

    fn search_status(
        &self,
        search_ref: &str,
        wait_timeout_ms: u32,
        groups: &[SearchGroup],
    ) -> impl Future<Output = Result<SearchObservation, SearchError>> + Send;
}

pub const MAX_SEARCH_WAIT_TIMEOUT_MS: u32 = 210_000;

/// Public evidence selectors supported by both operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SearchGroup {
    Results,
    ResultsWithHighlights,
    RepositoryEvidence,
    DocumentationPreview,
    Read,
    LocatorDetails,
    IndexingStatus,
    IndexingEstimates,
    ResolutionDetails,
    Sources,
    Progress,
}

impl SearchGroup {
    fn selector(self) -> &'static str {
        match self {
            Self::Results => "results",
            Self::ResultsWithHighlights => "results.highlights",
            Self::RepositoryEvidence => "results.repository_evidence",
            Self::DocumentationPreview => "results.documentation_preview",
            Self::Read => "results.read",
            Self::LocatorDetails => "results.locator_details",
            Self::IndexingStatus => "sources.indexing_status",
            Self::IndexingEstimates => "progress.indexing_estimates",
            Self::ResolutionDetails => "resolution_details",
            Self::Sources => "sources",
            Self::Progress => "progress",
        }
    }
}

#[derive(Debug, Serialize)]
pub struct SearchRequest {
    pub query: String,
    pub targets: Vec<SearchTarget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sources: Option<Vec<SearchSource>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filters: Option<SearchFilters>,
    pub allow_partial_results: bool,
    pub limit: u16,
    pub offset: u32,
    pub wait_timeout_ms: u32,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum SearchTarget {
    Package {
        registry: String,
        name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        version: Option<String>,
    },
    Repository {
        repo_url: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        git_ref: Option<String>,
    },
    Site {
        site: String,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchSource {
    Docs,
    Code,
    Symbol,
}

/// Request filters use the public API's canonical snake-case spellings.
#[derive(Debug, Default, Deserialize, Serialize)]
pub struct SearchFilters {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path_prefix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_intent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_only: Option<bool>,
}

/// One observation. A retained reference can accompany both active and terminal
/// responses. A result can be absent while work is pending or when unselected.
#[derive(Debug, Deserialize)]
pub struct SearchObservation {
    pub completed: bool,
    pub selected_fields: Vec<String>,
    pub status: Option<String>,
    pub search_ref: Option<String>,
    pub expires_at: Option<String>,
    pub query_warnings: Vec<String>,
    pub targets: Option<Vec<SearchTargetProgress>>,
    pub result: Option<SearchEvidence>,
    pub sources: Option<SearchSources>,
    pub progress: Option<SearchProgress>,
}

#[derive(Debug, Deserialize)]
pub struct SearchEvidence {
    pub query: String,
    pub query_warnings: Vec<String>,
    pub sources: Vec<String>,
    pub results: Vec<SearchHit>,
    pub page: SearchPage,
    pub partial_results: bool,
    pub source_status: Vec<SearchSourceStatus>,
    pub evidence_notice: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SearchPage {
    pub offset: u32,
    pub limit: u32,
    pub returned: u32,
    pub has_more: bool,
}

#[derive(Debug, Deserialize)]
pub struct SearchHit {
    pub repository_evidence: Option<SearchRepositoryEvidence>,
    pub documentation_preview: Option<SearchDocumentationPreview>,
    pub read: Option<SearchRead>,
    pub id: String,
    pub result_type: String,
    pub target_label: String,
    pub requested_target_label: Option<String>,
    pub fresh_target_label: Option<String>,
    pub served_target_label: Option<String>,
    pub freshness: Option<String>,
    pub title: Option<String>,
    pub summary: Option<String>,
    pub score: Option<f64>,
    pub coverage: Option<SearchCoverage>,
    pub locator: SearchLocator,
    pub highlights: Option<SearchHighlights>,
}

#[derive(Debug, Deserialize)]
pub struct SearchHighlights {
    pub title: Option<Vec<[u32; 2]>>,
    pub summary: Option<Vec<[u32; 2]>>,
}

#[derive(Debug, Deserialize)]
pub struct SearchLocator {
    pub indexed_range: Option<SearchLineRange>,
    pub symbol_context: Option<SearchSymbolContext>,
    pub qualified_path: Option<String>,
    pub kind: Option<String>,
    pub category: Option<String>,
    pub language: Option<String>,
    pub registry: Option<String>,
    pub package_name: Option<String>,
    pub version: Option<String>,
    pub page_id: Option<String>,
    pub docs_read_target: Option<String>,
    pub source_kind: Option<String>,
    pub source_url: Option<String>,
    pub repo_url: Option<String>,
    pub git_ref: Option<String>,
    pub commit_sha: Option<String>,
    pub requested_ref: Option<String>,
    pub file_path: Option<String>,
    pub repository_file_path: Option<String>,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub evidence_range: Option<SearchEvidenceRange>,
    pub match_line: Option<u32>,
    pub symbol_ref: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SearchEvidenceRange {
    pub start_line: u32,
    pub end_line: u32,
    pub match_line: Option<u32>,
    pub range_kind: Option<String>,
    pub match_spans_truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct SearchSources {
    pub sources: Vec<String>,
    pub source_status: Vec<SearchSourceDetails>,
    pub partial_results: bool,
    pub evidence_notice: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SearchSourceStatus {
    pub indexing_status: Option<String>,
    pub source: String,
    pub target_label: String,
    pub requested_target_label: Option<String>,
    pub fresh_target_label: Option<String>,
    pub served_target_label: Option<String>,
    pub code_index_state: Option<String>,
    pub coverage: Option<SearchCoverage>,
    pub result_count: Option<u32>,
    pub ignored_filters: Vec<String>,
    pub incompatible_filters: Vec<String>,
    pub ignored_query_features: Vec<String>,
    pub incompatible_query_features: Vec<String>,
    pub note: Option<String>,
    pub target_resolution: Option<SearchResolution>,
}

#[derive(Debug, Deserialize)]
pub struct SearchSourceDetails {
    #[serde(flatten)]
    pub status: SearchSourceStatus,
    pub applied_filters: Vec<String>,
    pub applied_query_features: Vec<String>,
    pub contributors: Vec<SearchContributor>,
    pub suggested_site_targets: Vec<String>,
    pub suggested_site_targets_truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct SearchCoverage {
    pub coverage_state: String,
    pub coverage_reason: Option<String>,
    pub pages_crawled: u32,
    pub frontier_remaining: Option<u32>,
    pub artifact_overflow_page_count: Option<u32>,
    pub estimated_total_pages: Option<u32>,
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SearchContributor {
    pub kind: String,
    pub state: String,
    pub freshness: Option<String>,
    pub result_count: u32,
    pub repository_url: Option<String>,
    pub commit_sha: Option<String>,
    pub site_key: Option<String>,
    pub site_url: Option<String>,
    pub coverage: Option<SearchCoverage>,
}

#[derive(Debug, Deserialize)]
pub struct SearchProgress {
    #[serde(default)]
    pub indexing_estimates: Vec<crate::IndexingWorkEstimate>,
    pub targets_ready: u32,
    pub targets_total: u32,
    pub elapsed_ms: u32,
    pub query: String,
    pub sources: Vec<String>,
    pub requested_sources: Vec<String>,
    pub target_mode: Option<String>,
    pub requested_targets: Vec<SearchRequestedTarget>,
    pub filters: SearchFilters,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
    pub targets: Vec<SearchTargetDetails>,
}

#[derive(Debug, Deserialize)]
pub struct SearchRequestedTarget {
    pub registry: Option<String>,
    pub name: Option<String>,
    pub version: Option<String>,
    pub repo_url: Option<String>,
    pub git_ref: Option<String>,
    pub site: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SearchTargetProgress {
    pub requested: String,
    pub resolved_requested: Option<String>,
    pub served: Option<String>,
    pub freshness: Option<String>,
    pub indexing_ref: Option<String>,
    pub target_resolution: Option<SearchResolution>,
    pub coverage: Option<SearchCoverage>,
}

#[derive(Debug, Deserialize)]
pub struct SearchTargetDetails {
    #[serde(flatten)]
    pub progress: SearchTargetProgress,
    pub requested_ref_kind: Option<String>,
    pub available_versions: Vec<SearchAlternative>,
    pub available_refs: Vec<SearchAlternative>,
    pub suggested_refs: Vec<SearchAlternative>,
}

#[derive(Debug, Deserialize)]
pub struct SearchResolution {
    pub requested: Option<SearchIdentity>,
    pub resolved_requested: Option<SearchIdentity>,
    pub served: Option<SearchIdentity>,
    pub freshness: Option<String>,
    pub freshness_reason: Option<String>,
    pub indexing_ref: Option<String>,
}

pub type SearchIdentity = crate::SourceIdentity;
pub type SearchAlternative = crate::SourceAlternative;

#[derive(Debug, Error)]
pub enum SearchError {
    #[error(transparent)]
    Transport(#[from] ApiError),
    #[error(transparent)]
    Problem(#[from] Box<RepositoryProblem>),
}

impl SearchApi for ApiClient {
    async fn search(
        &self,
        request: &SearchRequest,
        groups: &[SearchGroup],
    ) -> Result<SearchObservation, SearchError> {
        validate_wait(request.wait_timeout_ms)?;
        let url = self.url(["v1", "searches"])?;
        let query = self
            .http
            .post(url.clone())
            .timeout(indexing_deadline(request.wait_timeout_ms))
            .json(request);
        decode(self.send(select(query, groups), "POST", url.path()).await?)
    }

    async fn search_status(
        &self,
        search_ref: &str,
        wait_timeout_ms: u32,
        groups: &[SearchGroup],
    ) -> Result<SearchObservation, SearchError> {
        validate_wait(wait_timeout_ms)?;
        // The URL library drops dot segments rather than encoding them.
        if matches!(search_ref, "" | "." | "..") {
            return Err(ApiError::InvalidRequest {
                code: Some("VALIDATION_ERROR".into()),
                detail: Some("search_ref must be a nonempty path segment.".into()),
            }
            .into());
        }
        let url = self.url(["v1", "searches", search_ref])?;
        let query = self
            .http
            .get(url)
            .timeout(indexing_deadline(wait_timeout_ms))
            .query(&[("wait_timeout_ms", wait_timeout_ms)]);
        // Log the route without the caller's opaque search reference.
        decode(
            self.send(select(query, groups), "GET", "/v1/searches/{search_ref}")
                .await?,
        )
    }
}

fn validate_wait(wait_timeout_ms: u32) -> Result<(), ApiError> {
    if wait_timeout_ms > MAX_SEARCH_WAIT_TIMEOUT_MS {
        return Err(ApiError::InvalidRequest {
            code: Some("VALIDATION_ERROR".into()),
            detail: Some(format!(
                "wait_timeout_ms exceeds the public API limit of {MAX_SEARCH_WAIT_TIMEOUT_MS} ms."
            )),
        });
    }
    Ok(())
}

fn select(request: RequestBuilder, groups: &[SearchGroup]) -> RequestBuilder {
    if groups.is_empty() {
        return request;
    }
    let fields = groups
        .iter()
        .map(|group| group.selector())
        .collect::<Vec<_>>()
        .join(",");
    request.query(&[("fields", fields)])
}

fn decode(response: ApiResponse) -> Result<SearchObservation, SearchError> {
    if response.status.is_success() {
        return serde_json::from_slice(&response.bytes)
            .map_err(|_| ApiError::MalformedResponse.into());
    }
    let problem = response.public_problem(|problem: &mut RepositoryProblem| &mut problem.common)?;
    Err(Box::new(problem).into())
}

#[derive(Debug, Deserialize)]
pub struct SearchRead {
    pub target: String,
    pub path: Option<String>,
    pub selector: Option<String>,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
}
#[derive(Debug, Deserialize)]
pub struct SearchLineRange {
    pub start_line: u32,
    pub end_line: u32,
}
#[derive(Debug, Deserialize)]
pub struct SearchSymbolContext {
    pub name: String,
    pub qualified_path: Option<String>,
    pub kind: Option<String>,
    pub relation: String,
    pub definition_range: Option<SearchSymbolDefinition>,
}
#[derive(Debug, Deserialize)]
pub struct SearchSymbolDefinition {
    pub file_path: String,
    pub repository_file_path: String,
    pub start_line: u32,
    pub end_line: u32,
}
#[derive(Debug, Deserialize)]
pub struct SearchDocumentationPreview {
    pub text: String,
    pub highlights: Vec<[u32; 2]>,
}
#[derive(Debug, Deserialize)]
pub struct SearchRepositoryEvidence {
    pub matched_fields: Option<Vec<String>>,
    pub matched_source: Option<SearchMatchedSource>,
    pub semantic_context: Option<SearchSemanticContext>,
}
#[derive(Debug, Deserialize)]
pub struct SearchMatchedSource {
    #[serde(flatten)]
    pub range: SearchEvidenceRange,
    pub lines_omitted_before: bool,
    pub lines_omitted_after: bool,
    pub lines: Vec<SearchMatchedLine>,
}
#[derive(Debug, Deserialize)]
pub struct SearchMatchedLine {
    pub line_number: u32,
    pub text: String,
    pub highlights: Vec<[u32; 2]>,
    pub prefix_truncated: bool,
    pub suffix_truncated: bool,
}
#[derive(Debug, Deserialize)]
pub struct SearchSemanticContext {
    pub scopes: Vec<SearchSemanticScope>,
    pub scope_chain_truncated: bool,
    pub preferred_location: Option<SearchPreferredLocation>,
}
#[derive(Debug, Deserialize)]
pub struct SearchPreferredLocation {
    pub file_path: String,
    pub start_line: u32,
    pub end_line: u32,
}
#[derive(Debug, Deserialize)]
pub struct SearchSemanticScope {
    pub name: String,
    pub qualified_path: String,
    pub kind: String,
    pub parent_qualified_path: Option<String>,
    pub start_line: u32,
    pub end_line: u32,
    pub parameter_names: Vec<String>,
    pub return_type: Option<String>,
    pub symbol_ref: String,
}

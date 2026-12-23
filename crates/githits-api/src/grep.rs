use crate::{ApiError, RepositoryProblem};
use serde::{Deserialize, Serialize};
use std::future::Future;
use thiserror::Error;

/// The public search operation an embedding host can implement for tests.
pub trait GrepApi: Send + Sync {
    fn grep(
        &self,
        request: GrepRequest,
    ) -> impl Future<Output = Result<GrepResponse, GrepError>> + Send;
}

pub const MAX_GREP_WAIT_TIMEOUT_MS: u32 = 210_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GrepGroup {
    ResolutionDetails,
    PathWarnings,
    IndexingEstimates,
}

#[derive(Debug, Serialize)]
pub struct GrepRequest {
    #[serde(skip)]
    pub fields: Vec<GrepGroup>,
    pub targets: Vec<GrepTarget>,
    pub pattern: String,
    pub pattern_type: GrepPatternType,
    pub ignore_case: bool,
    pub context_lines_before: u8,
    pub context_lines_after: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_matches: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wait_timeout_ms: Option<u32>,
}

#[derive(Debug, Serialize)]
pub struct GrepTarget {
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corpus: Option<GrepCorpus>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub path_selectors: Vec<GrepPathSelector>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GrepPatternType {
    Literal,
    Regex,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GrepCorpus {
    Source,
    Documentation,
    All,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct GrepPathSelector {
    pub kind: GrepSelectorKind,
    pub value: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GrepSelectorKind {
    Exact,
    Prefix,
    Glob,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepResponse {
    #[serde(skip_serializing)]
    pub target_resolutions: Option<Vec<GrepInputResolution>>,
    #[serde(skip_serializing)]
    pub path_warnings: Option<Vec<GrepPathWarning>>,
    #[serde(skip_serializing)]
    pub indexing_estimates: Option<Vec<crate::IndexingWorkEstimate>>,
    pub hits: Vec<GrepHit>,
    pub targets: Vec<GrepTargetStatus>,
    pub unavailable_targets: Vec<GrepUnavailableTarget>,
    pub traversal: String,
    pub next_cursor: Option<String>,
    pub total_matches: u64,
}

#[derive(Debug, Deserialize)]
pub struct GrepInputResolution {
    pub input_index: u64,
    pub target: String,
    pub target_resolution: crate::ListTargetResolution,
}

#[derive(Debug, Deserialize)]
pub struct GrepPathWarning {
    pub target: String,
    pub repository_subpath: String,
    pub suggestions: Vec<GrepPathSuggestion>,
}

#[derive(Debug, Deserialize)]
pub struct GrepPathSuggestion {
    pub target: String,
    pub path: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GrepHit {
    Repository {
        #[serde(flatten)]
        evidence: GrepHitEvidence,
        file_path: String,
        repo_url: String,
        commit_sha: String,
        repository_file_path: String,
    },
    Site {
        #[serde(flatten)]
        evidence: GrepHitEvidence,
        page_url: String,
    },
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepHitEvidence {
    pub target_index: u64,
    pub line: u64,
    pub line_content: String,
    pub line_slice: GrepSlice,
    pub context_before_slices: Vec<GrepSlice>,
    pub context_after_slices: Vec<GrepSlice>,
    pub match_start_byte: u64,
    pub match_end_byte: u64,
    pub source_match_start_byte: u64,
    pub source_match_end_byte: u64,
    pub read: GrepReadAction,
    pub content_safety: GrepSafety,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepSlice {
    pub content: String,
    pub start_byte: u64,
    pub end_byte: u64,
    pub original_line_bytes: u64,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepReadAction {
    pub target: String,
    // Required on the wire, with an explicit null for a page locator.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub path: Option<String>,
    pub start_line: u64,
    pub end_line: u64,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepSafety {
    pub filtered: bool,
    pub modifications: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepTargetStatus {
    pub target_index: u64,
    pub requested_input_indices: Vec<u64>,
    pub kind: String,
    pub target: String,
    pub traversal: String,
    pub readiness: String,
    pub error_code: Option<String>,
    pub retryable: bool,
    pub public_message: Option<String>,
    pub requested_ref: Option<String>,
    pub commit_sha: Option<String>,
    pub corpus: Option<String>,
    pub files_scanned: Option<u64>,
    pub files_in_scope: Option<u64>,
    pub binary_files_skipped: Option<u64>,
    pub files_too_large_skipped: Option<u64>,
    pub file_issues: Option<Vec<GrepFileIssue>>,
    pub file_issues_omitted: Option<u64>,
    pub repo_url: Option<String>,
    pub canonical_site: Option<String>,
    pub url_prefixes: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepFileIssue {
    pub file_path: String,
    pub code: String,
    pub line: u64,
    pub line_bytes: u64,
    pub match_start_byte: Option<u64>,
    pub match_end_byte: Option<u64>,
    pub content_safety: GrepSafety,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepUnavailableTarget {
    pub input_index: u64,
    pub target: String,
    #[serde(flatten)]
    pub details: GrepTargetIssueDetails,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepPreparationIssue {
    pub input_index: Option<u64>,
    pub target: Option<String>,
    #[serde(flatten)]
    pub details: GrepTargetIssueDetails,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepTargetIssueDetails {
    pub reason: String,
    pub retryable: bool,
    pub progress_ref: Option<String>,
    pub suggested_site_targets: Option<Vec<String>>,
    pub message: Option<String>,
    pub repo_url: Option<String>,
    pub requested_version: Option<String>,
    pub suggested_refs: Option<Vec<GrepAvailableVersion>>,
    pub available_refs: Option<Vec<GrepAvailableVersion>>,
    pub available_versions: Option<Vec<GrepAvailableVersion>>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GrepAvailableVersion {
    pub r#ref: String,
    pub version: Option<String>,
}

#[derive(Debug, Error)]
pub enum GrepError {
    #[error(transparent)]
    Transport(#[from] ApiError),
    #[error(transparent)]
    Problem(#[from] Box<GrepProblem>),
}

/// A public search failure with the source diagnostic and preparation evidence.
#[derive(Debug, Deserialize, Error)]
#[error("{repository}")]
pub struct GrepProblem {
    #[serde(flatten)]
    pub repository: RepositoryProblem,
    #[serde(default)]
    pub target_issues: Vec<GrepPreparationIssue>,
}

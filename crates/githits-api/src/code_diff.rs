use crate::{ApiClient, ApiError, PublicProblem};
use serde::{Deserialize, Serialize};
use std::future::Future;
use thiserror::Error;

/// Compare two exact source trees through the public API.
pub trait CodeDiffApi: Send + Sync {
    fn code_diff(
        &self,
        request: &CodeDiffRequest<'_>,
    ) -> impl Future<Output = Result<CodeDiffResponse, CodeDiffError>> + Send;
}

#[derive(Debug, Serialize)]
pub struct CodeDiffRequest<'a> {
    #[serde(flatten)]
    pub target: CodeDiffTarget<'a>,
    #[serde(skip)]
    pub fields: CodeDiffFields,
    #[serde(skip)]
    pub resolution_details: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_files: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_patch_bytes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path_prefix: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path_glob: Option<&'a str>,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(untagged)]
pub enum CodeDiffTarget<'a> {
    Package {
        registry: &'a str,
        name: &'a str,
        from_version: &'a str,
        to_version: &'a str,
    },
    Repository {
        repo_url: &'a str,
        from_ref: &'a str,
        to_ref: &'a str,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CodeDiffFields {
    Inventory,
    Stats,
    Patch,
}

impl CodeDiffFields {
    fn selector(self) -> &'static str {
        match self {
            Self::Inventory => "files",
            Self::Stats => "files.stats",
            Self::Patch => "files.patch",
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct CodeDiffResponse {
    pub package: Option<CodeDiffPackage>,
    pub from_resolution: CodeDiffResolution,
    pub to_resolution: CodeDiffResolution,
    pub summary: CodeDiffSummary,
    pub scope: CodeDiffScope,
    pub content_coverage: String,
    pub content_failure: Option<CodeDiffContentFailure>,
    pub files: Vec<CodeDiffFile>,
    pub has_more_files: bool,
}

#[derive(Debug, Deserialize)]
pub struct CodeDiffPackage {
    pub registry: String,
    pub name: String,
    pub repo_url: String,
}

#[derive(Debug, Deserialize)]
pub struct CodeDiffResolution {
    #[serde(default, deserialize_with = "crate::discovery::selected_release")]
    pub release_correspondence: Option<Option<String>>,
    pub requested: String,
    pub resolved_version: Option<String>,
    pub ref_kind: String,
    pub r#ref: String,
    pub commit_sha: String,
    pub version_source: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CodeDiffSummary {
    pub files_changed: u64,
    pub added: u64,
    pub deleted: u64,
    pub modified: u64,
    pub mode_changed: u64,
    pub type_changed: u64,
    pub inventory_complete: bool,
    pub unprojectable_files: u64,
}

#[derive(Debug, Deserialize)]
pub struct CodeDiffScope {
    pub status: String,
    pub from_subpath: Option<String>,
    pub to_subpath: Option<String>,
    pub path_prefix: Option<String>,
    pub path_glob: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CodeDiffFile {
    pub path: String,
    pub path_encoding: String,
    pub status: String,
    pub mode_changed: bool,
    pub type_changed: bool,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
    pub content_status: String,
    pub patch: Option<String>,
    pub content_omission_reason: Option<String>,
    pub content_safety: CodeDiffContentSafety,
}

#[derive(Debug, Deserialize)]
pub struct CodeDiffContentSafety {
    pub filtered: bool,
    pub modifications: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct CodeDiffContentFailure {
    pub code: String,
    pub retryable: bool,
    pub retry_after_ms: Option<u64>,
    pub stage: Option<String>,
    pub limit_kind: Option<String>,
}

#[derive(Debug, Error)]
pub enum CodeDiffError {
    #[error(transparent)]
    Transport(#[from] ApiError),
    #[error(transparent)]
    Problem(#[from] Box<CodeDiffProblem>),
}

/// Optional recovery fields come from the comparison provider in source order.
#[derive(Debug, Deserialize, Error)]
#[error("{common}")]
pub struct CodeDiffProblem {
    #[serde(flatten)]
    pub common: PublicProblem,
    pub package: Option<CodeDiffPackage>,
    pub from_resolution: Option<CodeDiffResolution>,
    pub to_resolution: Option<CodeDiffResolution>,
    pub side: Option<CodeDiffSide>,
    pub registry: Option<String>,
    pub repo_url: Option<String>,
    pub git_ref: Option<String>,
    pub available_versions: Option<Vec<CodeDiffRefAlternative>>,
    pub published_versions: Option<Vec<String>>,
    pub published_versions_truncated: Option<bool>,
    pub available_refs: Option<Vec<CodeDiffRefAlternative>>,
    pub suggested_refs: Option<Vec<CodeDiffRefAlternative>>,
    pub ref_kinds: Option<Vec<String>>,
    pub retry_after_ms: Option<u64>,
    pub stage: Option<String>,
    pub limit_kind: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CodeDiffSide {
    From,
    To,
}

#[derive(Debug, Deserialize)]
pub struct CodeDiffRefAlternative {
    pub r#ref: String,
    pub version: Option<String>,
}

impl CodeDiffApi for ApiClient {
    async fn code_diff(
        &self,
        request: &CodeDiffRequest<'_>,
    ) -> Result<CodeDiffResponse, CodeDiffError> {
        let url = self.url(["v1", "code", "diff"])?;
        let mut fields = request.fields.selector().to_owned();
        if request.resolution_details {
            fields.push_str(",resolution_details");
        }
        let http_request = self
            .http
            .post(url.clone())
            .query(&[("fields", fields)])
            .json(request);
        let response = self.send(http_request, "POST", url.path()).await?;
        if response.status.is_success() {
            return serde_json::from_slice(&response.bytes)
                .map_err(|_| ApiError::MalformedResponse.into());
        }
        let problem =
            response.public_problem(|problem: &mut CodeDiffProblem| &mut problem.common)?;
        Err(Box::new(problem).into())
    }
}

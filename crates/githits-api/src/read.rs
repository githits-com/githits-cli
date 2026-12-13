use crate::{ApiClient, ApiError, RepositoryProblem, indexing_deadline};
use serde::{Deserialize, Serialize};
use std::future::Future;
use thiserror::Error;

/// The public read operation used by native and embedding hosts.
pub trait ReadApi: Send + Sync {
    fn read(
        &self,
        request: ReadRequest,
    ) -> impl Future<Output = Result<ReadResponse, ReadError>> + Send;
}

pub const MAX_READ_WAIT_TIMEOUT_MS: u32 = 210_000;

/// One indexed file or page locator. The API interprets the opaque target.
#[derive(Debug, Serialize)]
pub struct ReadRequest {
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selector: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_line: Option<u32>,
    pub wait_timeout_ms: u32,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ReadResponse {
    Code(Box<ReadCode>),
    Documentation(Box<ReadDocumentation>),
    SymbolResolution(ReadSymbolResolution),
}

#[derive(Debug, Deserialize)]
pub struct ReadCode {
    pub path: String,
    pub repository_file_path: String,
    pub is_binary: bool,
    pub code_index_state: String,
    pub indexing_ref: Option<String>,
    pub target_resolution: ReadCodeResolution,
    pub metadata: ReadCodeMetadata,
    pub content: ReadCodeContent,
}

#[derive(Debug, Deserialize)]
pub struct ReadCodeResolution {
    pub requested: ReadCodeIdentity,
    pub resolved_requested: ReadCodeIdentity,
    pub served: ReadCodeIdentity,
    pub freshness: Option<String>,
    pub freshness_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReadCodeIdentity {
    pub kind: Option<String>,
    pub registry: Option<String>,
    pub name: Option<String>,
    pub version: Option<String>,
    pub repo_url: Option<String>,
    pub git_ref: Option<String>,
    pub commit_sha: Option<String>,
    pub committed_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReadCodeMetadata {
    pub language: Option<String>,
    pub total_lines: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct ReadCodeContent {
    /// Null for a binary file. Empty text is a present empty string.
    pub body: Option<String>,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
}

/// A symbol lookup that did not select one definition to read.
#[derive(Debug, Deserialize)]
pub struct ReadSymbolResolution {
    pub status: String,
    pub candidates: Vec<ReadSymbolCandidate>,
    pub has_more: bool,
    pub repo_url: String,
    pub git_ref: String,
    pub code_index_state: String,
}

#[derive(Debug, Deserialize)]
pub struct ReadSymbolCandidate {
    pub name: Option<String>,
    pub qualified_path: Option<String>,
    pub kind: Option<String>,
    pub arity: Option<u32>,
    pub file_path: Option<String>,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct ReadDocumentation {
    pub id: String,
    pub docs_read_target: String,
    pub source: ReadDocumentationSource,
    pub metadata: ReadDocumentationMetadata,
    pub content: ReadDocumentationContent,
}

#[derive(Debug, Deserialize)]
pub struct ReadDocumentationSource {
    pub kind: String,
    pub url: String,
    pub repo_url: Option<String>,
    pub git_ref: Option<String>,
    pub file_path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReadDocumentationMetadata {
    pub owner: Option<ReadDocumentationOwner>,
    pub title: String,
    pub content_format: String,
    pub breadcrumbs: Vec<String>,
    pub last_updated_at: Option<String>,
    pub source_label: Option<String>,
    pub requested_ref: Option<String>,
    pub base_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReadDocumentationOwner {
    pub registry: Option<String>,
    pub name: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReadDocumentationContent {
    pub body: String,
    pub total_lines: u32,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub anchor: Option<String>,
}

#[derive(Debug, Error)]
pub enum ReadError {
    #[error(transparent)]
    Transport(#[from] ApiError),
    #[error(transparent)]
    Problem(#[from] Box<RepositoryProblem>),
}

impl ReadApi for ApiClient {
    async fn read(&self, mut request: ReadRequest) -> Result<ReadResponse, ReadError> {
        if request
            .path
            .as_ref()
            .is_some_and(|path| path.trim().is_empty())
        {
            request.path = None;
        }
        let url = self.url(["v1", "read"])?;
        // The public API returns metadata and content under its default selection.
        let http_request = self
            .http
            .get(url.clone())
            .timeout(indexing_deadline(
                request.wait_timeout_ms.min(MAX_READ_WAIT_TIMEOUT_MS),
            ))
            .query(&request);
        let response = self.send(http_request, "GET", url.path()).await?;
        if response.status.is_success() {
            return serde_json::from_slice(&response.bytes)
                .map_err(|_| ApiError::MalformedResponse.into());
        }
        let problem =
            response.public_problem(|problem: &mut RepositoryProblem| &mut problem.common)?;
        Err(Box::new(problem).into())
    }
}

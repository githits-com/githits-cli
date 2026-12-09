use crate::{ApiClient, ApiError};
use serde::{Deserialize, Serialize};
use std::{future::Future, time::Duration};
use thiserror::Error;

/// The public read operation used by native and embedding hosts.
pub trait ReadApi: Send + Sync {
    fn read(
        &self,
        request: ReadRequest,
    ) -> impl Future<Output = Result<ReadResponse, ReadError>> + Send;
}

pub const MAX_READ_WAIT_TIMEOUT_MS: u32 = 60_000;

/// One indexed file or page locator. The API interprets the opaque target.
#[derive(Debug, Serialize)]
pub struct ReadRequest {
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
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
    Problem(#[from] Box<ReadProblem>),
}

/// A read failure with the public operation code and diagnostic evidence.
#[derive(Debug, Deserialize, Error)]
#[error("{detail}")]
pub struct ReadProblem {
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

impl ReadApi for ApiClient {
    async fn read(&self, request: ReadRequest) -> Result<ReadResponse, ReadError> {
        let url = self.url(["v1", "read"])?;
        // The public API returns metadata and content under its default selection.
        // Apply the TypeScript deadline for any supported read wait (0–60 seconds).
        let http_request = self
            .http
            .get(url.clone())
            .timeout(Duration::from_secs(120))
            .query(&request);
        let response = self.send(http_request, "GET", url.path()).await?;
        if response.status.is_success() {
            return serde_json::from_slice(&response.bytes)
                .map_err(|_| ApiError::MalformedResponse.into());
        }
        match serde_json::from_slice::<ReadProblem>(&response.bytes) {
            Ok(mut problem) => {
                problem.status = response.status.as_u16();
                problem.retry_after_seconds = response.retry_after_seconds;
                Err(Box::new(problem).into())
            }
            Err(_) => Err(response.into_api_error().into()),
        }
    }
}

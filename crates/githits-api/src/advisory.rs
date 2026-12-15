//! Advisory evidence by source ID, independent of package-version assessments.

use crate::{ApiClient, ApiError, PublicProblem};
use serde::Deserialize;
use std::future::Future;
use unicode_general_category::{GeneralCategory, get_general_category};

/// A single page of whole package groups. The caller owns continuation.
pub trait AdvisoryApi: Send + Sync {
    fn advisory(
        &self,
        request: AdvisoryRequest<'_>,
    ) -> impl Future<Output = Result<AdvisoryReport, AdvisoryError>> + Send;
}

#[derive(Debug)]
pub struct AdvisoryRequest<'a> {
    id: &'a str,
    pub limit: Option<u8>,
    pub after: Option<&'a str>,
}

impl<'a> AdvisoryRequest<'a> {
    /// Validate before resolving credentials. Dot segments cannot be represented
    /// as one path segment because the URL parser normalizes them away.
    pub fn new(id: &'a str) -> Result<Self, ApiError> {
        let id = id.trim();
        if matches!(id, "." | "..") {
            return Err(ApiError::InvalidRequest {
                code: Some("VALIDATION_ERROR".into()),
                detail: Some("An advisory ID cannot be '.' or '..'.".into()),
            });
        }
        if id.is_empty()
            || id.len() > 512
            || id.chars().any(|c| {
                c.is_whitespace()
                    || c.is_control()
                    || get_general_category(c) == GeneralCategory::Format
            })
        {
            return Err(ApiError::InvalidRequest {
                code: Some("VALIDATION_ERROR".into()),
                detail: Some("Advisory ID must contain 1-512 UTF-8 bytes without embedded whitespace, control or format characters.".into()),
            });
        }
        Ok(Self {
            id,
            limit: None,
            after: None,
        })
    }

    pub fn id(&self) -> &'a str {
        self.id
    }
}

#[derive(Debug, thiserror::Error)]
pub enum AdvisoryError {
    #[error(transparent)]
    Transport(#[from] ApiError),
    #[error(transparent)]
    Problem(#[from] Box<AdvisoryProblem>),
}

#[derive(Debug, Deserialize, thiserror::Error)]
#[error("{common}")]
pub struct AdvisoryProblem {
    #[serde(flatten)]
    pub common: PublicProblem,
    pub candidate_ids: Option<Vec<String>>,
    pub candidate_ids_truncated: Option<bool>,
    #[serde(default)]
    pub diagnostics: Vec<Diagnostic>,
}

impl AdvisoryApi for ApiClient {
    async fn advisory(
        &self,
        request: AdvisoryRequest<'_>,
    ) -> Result<AdvisoryReport, AdvisoryError> {
        if request.limit.is_some_and(|n| !(1..=8).contains(&n))
            || request.after.is_some_and(|cursor| cursor.trim().is_empty())
        {
            return Err(ApiError::InvalidRequest {
                code: None,
                detail: None,
            }
            .into());
        }
        let url = self.url(["v1", "vulnerabilities", request.id])?;
        let mut call = self.http.get(url.clone());
        if let Some(limit) = request.limit {
            call = call.query(&[("limit", limit)]);
        }
        if let Some(after) = request.after {
            call = call.query(&[("after", after)]);
        }
        let response = self.send(call, "GET", url.path()).await?;
        if !response.status.is_success() {
            let problem =
                response.public_problem(|problem: &mut AdvisoryProblem| &mut problem.common)?;
            return Err(Box::new(problem).into());
        }
        let report: AdvisoryReport =
            serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)?;
        if report.requested_id != request.id {
            return Err(ApiError::MalformedResponse.into());
        }
        Ok(report)
    }
}

/// A source advisory and the independently acquired package associations.
#[derive(Debug, Deserialize)]
pub struct AdvisoryReport {
    pub requested_id: String,
    pub advisory: Option<SourceAdvisory>,
    pub affected_packages: Option<Connection>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Deserialize)]
pub struct SourceAdvisory {
    pub osv_id: String,
    pub aliases: Vec<String>,
    pub summary: Option<String>,
    pub details: Option<String>,
    pub source_url: String,
    pub published_at: Option<String>,
    pub modified_at: String,
    pub withdrawn_at: Option<String>,
    pub severity: Vec<Severity>,
    pub references: Vec<Reference>,
    pub affected: Vec<Affected>,
    pub content_safety: ContentSafety,
}

#[derive(Debug, Deserialize)]
pub struct Severity {
    pub r#type: String,
    pub score: String,
    pub source: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Reference {
    pub r#type: String,
    pub url: Option<String>,
}

/// Original source entries can describe a Git range without a package.
#[derive(Debug, Deserialize)]
pub struct Affected {
    pub package: Option<Package>,
    pub severity: Vec<Severity>,
    pub ranges: Vec<Range>,
    pub versions: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct Package {
    pub name: String,
    pub ecosystem: String,
    pub purl: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Range {
    pub r#type: String,
    pub repo: Option<String>,
    pub events: Vec<RangeEvent>,
}

#[derive(Debug, Deserialize)]
pub struct RangeEvent {
    pub introduced: Option<String>,
    pub fixed: Option<String>,
    pub last_affected: Option<String>,
    pub limit: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ContentSafety {
    pub filtered: bool,
    pub modifications: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct Connection {
    pub entries: Vec<PackageGroup>,
    pub page_info: PageInfo,
    pub coverage: Coverage,
}

#[derive(Debug, Deserialize)]
pub struct PackageGroup {
    pub package: Identity,
    pub source_evidence: Option<SourceEvidence>,
    pub advisories: Vec<LocalAdvisory>,
}

#[derive(Debug, Deserialize)]
pub struct Identity {
    pub name: String,
    pub registry: Option<String>,
    pub ecosystem: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SourceEvidence {
    pub osv_id: String,
    pub source_url: String,
    pub modified_at: String,
    pub withdrawn_at: Option<String>,
    pub affected: Vec<Affected>,
    pub affected_version_ranges: Option<Vec<String>>,
    pub fixed_in_versions: Vec<String>,
    pub affected_version_display: Option<Display>,
    pub content_safety: ContentSafety,
}

#[derive(Debug, Deserialize)]
pub struct LocalAdvisory {
    pub osv_id: Option<String>,
    pub source_url: String,
    pub registry: Option<String>,
    pub package_name: Option<String>,
    pub summary: Option<String>,
    pub severity_score: Option<f64>,
    pub severity_type: Option<String>,
    pub affected_version_ranges: Option<Vec<String>>,
    pub fixed_in_versions: Option<Vec<String>>,
    pub published_at: Option<String>,
    pub modified_at: Option<String>,
    pub withdrawn_at: Option<String>,
    pub aliases: Vec<String>,
    pub is_malicious: Option<bool>,
    pub affected_version_display: Option<Display>,
    pub content_safety: ContentSafety,
}

#[derive(Debug, Deserialize)]
pub struct Display {
    pub ranges: Vec<String>,
    pub total_count: u32,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct PageInfo {
    pub total_count: u32,
    pub has_next_page: bool,
    pub end_cursor: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Coverage {
    pub source_status: String,
    pub imported_status: String,
}

#[derive(Debug, Deserialize)]
pub struct Diagnostic {
    pub section: String,
    pub code: String,
    pub message: String,
    pub retryable: bool,
    pub candidate_ids: Option<Vec<String>>,
    pub candidate_ids_truncated: Option<bool>,
    pub path: Option<String>,
}

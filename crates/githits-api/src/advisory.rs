//! Advisory evidence by source ID, independent of package-version assessments.

use crate::{ApiClient, ApiError, PublicProblem};
mod result;
pub use result::*;
use serde::{Deserialize, Serialize};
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
    source_only: bool,
    /// Request original source metadata on the first page of a verbose report.
    pub detailed: bool,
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
            detailed: false,
            source_only: false,
            limit: None,
            after: None,
        })
    }

    /// Full OSV record for a package finding. Only the standard first package group is needed.
    pub fn source(id: &'a str) -> Result<Self, ApiError> {
        Ok(Self {
            source_only: true,
            detailed: true,
            limit: Some(1),
            ..Self::new(id)?
        })
    }

    pub fn id(&self) -> &'a str {
        self.id
    }
}

#[derive(Debug, thiserror::Error)]
pub enum AdvisoryError {
    #[error("Advisory service returned HTTP {status}.")]
    Http {
        status: u16,
        retry_after_seconds: Option<u64>,
    },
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
    pub affected_packages: Option<Connection>,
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
        let first = request.after.is_none();
        let projects = first && !request.source_only && request.id.starts_with("GHSA-");
        let metadata = first && request.detailed;
        let max = if projects { 7 } else { 8 };
        if request.limit.is_some_and(|n| !(1..=max).contains(&n)) {
            return Err(ApiError::InvalidRequest {
                code: Some("VALIDATION_ERROR".into()),
                detail: Some(format!("limit must be in the range 1-{max}.")),
            }
            .into());
        }
        if request.after.is_some_and(|cursor| cursor.trim().is_empty()) {
            return Err(ApiError::InvalidRequest {
                code: Some("VALIDATION_ERROR".into()),
                detail: Some("after must be a nonblank cursor from a prior page.".into()),
            }
            .into());
        }
        let url = self.url(["v1", "vulnerabilities", request.id])?;
        let mut call = self.http.get(url.clone());
        let fields = match (metadata, projects) {
            (true, true) => Some("advisory.source_metadata,github_project_records"),
            (true, false) => Some("advisory.source_metadata"),
            (false, true) => Some("github_project_records"),
            (false, false) => None,
        };
        if let Some(fields) = fields {
            call = call.query(&[("fields", fields)]);
        }
        if let Some(limit) = request.limit {
            call = call.query(&[("limit", limit)]);
        }
        if let Some(after) = request.after {
            call = call.query(&[("after", after)]);
        }
        let response = self.send(call, "GET", url.path()).await?;
        if !response.status.is_success() {
            let status = response.status.as_u16();
            let retry_after_seconds = response.retry_after_seconds;
            let problem = response
                .public_problem(|problem: &mut AdvisoryProblem| &mut problem.common)
                .map_err(|error| match status {
                    401 | 403 => AdvisoryError::Transport(error),
                    _ => AdvisoryError::Http {
                        status,
                        retry_after_seconds,
                    },
                })?;
            return Err(Box::new(problem).into());
        }
        let report: AdvisoryReport =
            serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)?;
        if report.requested_id != request.id {
            return Err(ApiError::MalformedResponse.into());
        }
        if metadata
            && report
                .advisory
                .as_ref()
                .is_some_and(|source| source.source_metadata.is_none())
        {
            return Err(ApiError::MalformedResponse.into());
        }
        if let Some(records) = &report.github_project_records {
            if records.iter().any(|record| record.osv_id != request.id) {
                return Err(ApiError::MalformedResponse.into());
            }
        } else if projects
            && !report
                .diagnostics
                .iter()
                .any(|d| d.section == "github_project")
        {
            return Err(ApiError::MalformedResponse.into());
        }
        Ok(report)
    }
}

// The public response requires nullable fields to be present. Explicit
// deserialization keeps missing evidence distinct from a reported null.
/// A source advisory and the independently acquired package associations.
#[derive(Debug, Deserialize)]
pub struct AdvisoryReport {
    pub requested_id: String,
    /// Absent on the pre-migration REST route; malformed supplied data is rejected.
    pub advisory_result: Option<AdvisoryResult>,
    /// A selected empty array is a checked result. A failed read has a project diagnostic.
    pub github_project_records: Option<Vec<ProjectRecord>>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub advisory: Option<SourceAdvisory>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub affected_packages: Option<Connection>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Deserialize)]
pub struct SourceAdvisory {
    pub source_metadata: Option<SourceMetadata>,
    pub osv_id: String,
    pub aliases: Vec<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub summary: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub details: Option<String>,
    pub source_url: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub published_at: Option<String>,
    pub modified_at: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub withdrawn_at: Option<String>,
    pub severity: Vec<Severity>,
    pub references: Vec<Reference>,
    pub affected: Vec<Affected>,
    pub content_safety: ContentSafety,
}

#[derive(Debug, Deserialize)]
pub struct SourceMetadata {
    pub schema_version: String,
    pub related_ids: Vec<String>,
    pub upstream_ids: Vec<String>,
    pub credits: Vec<Credit>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Credit {
    pub name: String,
    pub contact: Vec<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub r#type: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ProjectRecord {
    pub osv_id: String,
    pub source_url: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub summary: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub withdrawn_at: Option<String>,
    pub affected: Vec<ProjectAffected>,
}

#[derive(Debug, Deserialize)]
pub struct ProjectAffected {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub package: Option<ProjectPackage>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub vulnerable_version_range: Option<String>,
    /// An empty string explicitly declares no listed patch.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub patched_versions: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ProjectPackage {
    pub ecosystem: String,
    pub name: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Severity {
    pub r#type: String,
    pub score: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub source: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Reference {
    pub r#type: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub url: Option<String>,
}

/// Original source entries can describe a Git range without a package.
#[derive(Debug, Deserialize)]
pub struct Affected {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub package: Option<Package>,
    pub severity: Vec<Severity>,
    pub ranges: Vec<Range>,
    pub versions: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Package {
    pub name: String,
    pub ecosystem: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub purl: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Range {
    pub r#type: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub repo: Option<String>,
    pub events: Vec<RangeEvent>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct RangeEvent {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub introduced: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub fixed: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub last_affected: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub limit: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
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
    pub publisher_claims: Option<PublisherClaims>,
    pub package: Identity,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub source_evidence: Option<SourceEvidence>,
    pub advisories: Vec<LocalAdvisory>,
}

#[derive(Debug, Deserialize)]
pub struct Identity {
    pub name: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub registry: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub ecosystem: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SourceEvidence {
    pub osv_id: String,
    pub source_url: String,
    pub modified_at: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub withdrawn_at: Option<String>,
    pub affected: Vec<Affected>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub affected_version_ranges: Option<Vec<String>>,
    pub fixed_in_versions: Vec<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub affected_version_display: Option<Display>,
    pub content_safety: ContentSafety,
}

#[derive(Debug, Deserialize)]
pub struct LocalAdvisory {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub osv_id: Option<String>,
    pub source_url: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub registry: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub package_name: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub summary: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub severity_score: Option<f64>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub severity_type: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub affected_version_ranges: Option<Vec<String>>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub fixed_in_versions: Option<Vec<String>>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub published_at: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub modified_at: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub withdrawn_at: Option<String>,
    pub aliases: Vec<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub is_malicious: Option<bool>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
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
    #[serde(deserialize_with = "Deserialize::deserialize")]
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
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub candidate_ids: Option<Vec<String>>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub candidate_ids_truncated: Option<bool>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub path: Option<String>,
}

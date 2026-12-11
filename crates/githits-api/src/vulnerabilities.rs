use crate::{ApiClient, ApiError};
use serde::{Deserialize, Serialize};
use std::future::Future;

/// Vulnerability assessment for one published release.
pub trait VulnerabilityApi: Send + Sync {
    fn package_vulnerabilities(
        &self,
        request: VulnerabilityRequest<'_>,
    ) -> impl Future<Output = Result<VulnerabilityReport, ApiError>> + Send;
}

#[derive(Debug)]
pub struct VulnerabilityRequest<'a> {
    pub registry: &'a str,
    pub name: &'a str,
    pub version: Option<&'a str>,
    pub fields: &'a [VulnerabilityGroup],
    pub scope: Option<VulnerabilityScope>,
    pub min_severity: Option<VulnerabilitySeverity>,
    pub include_withdrawn: Option<bool>,
    pub include_bundled_only_findings: Option<bool>,
    pub limit: Option<u8>,
    pub after: Option<&'a str>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VulnerabilityGroup {
    Summary,
    Advisories,
    UpgradePaths,
    Bundled,
}

impl VulnerabilityGroup {
    fn selector(self) -> &'static str {
        match self {
            Self::Summary => "vulnerabilities.summary",
            Self::Advisories => "vulnerabilities.advisories",
            Self::UpgradePaths => "vulnerabilities.upgrade_paths",
            Self::Bundled => "vulnerabilities.bundled",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VulnerabilityScope {
    Affected,
    NonAffecting,
    Unknown,
    All,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum VulnerabilitySeverity {
    Low,
    Medium,
    High,
    Critical,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityReport {
    pub package: VulnerabilityPackage,
    pub filters: VulnerabilityFilters,
    pub vulnerabilities: VulnerabilityEvidence,
}

#[derive(Debug, Deserialize, Eq, PartialEq)]
pub struct VulnerabilityPackage {
    pub registry: String,
    pub name: String,
    pub version: Option<String>,
}

#[derive(Debug, Deserialize, Eq, PartialEq)]
pub struct VulnerabilityFilters {
    pub advisory_scope: VulnerabilityScope,
    pub min_severity: Option<VulnerabilitySeverity>,
    pub include_withdrawn: bool,
    pub include_bundled_only_findings: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityEvidence {
    pub summary: Option<VulnerabilitySummary>,
    pub advisories: Option<VulnerabilityAdvisories>,
    pub bundled: Option<VulnerabilityBundled>,
    pub upgrade_paths: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilitySummary {
    pub affected_vulnerability_count: u64,
    pub regular_affected_vulnerability_count: u64,
    pub bundled_group_count: u64,
    pub bundled_advisory_count: u64,
    pub non_affecting_vulnerability_count: u64,
    pub all_vulnerability_count: u64,
    pub unknown_vulnerability_count: u64,
    pub current_version_affected: Option<bool>,
    pub assessment_status: String,
    pub assessment_reasons: Vec<String>,
    #[serde(default)]
    pub coverage_gaps: Vec<VulnerabilityCoverageGap>,
}

/// An unresolved advisory check and the available recovery step.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityCoverageGap {
    pub check: String,
    pub reason: String,
    pub message: String,
    pub next_step: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub advisory_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diverged_fix_boundary: Option<VulnerabilityDivergedFixBoundary>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct VulnerabilityDivergedFixBoundary {
    pub subject: String,
    pub fixes: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityAdvisories {
    pub entries: Vec<VulnerabilityAdvisory>,
    pub page_info: VulnerabilityPageInfo,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityPageInfo {
    pub total_count: u64,
    pub has_next_page: bool,
    pub end_cursor: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityAdvisory {
    pub osv_id: String,
    pub summary: Option<String>,
    pub severity_score: Option<f64>,
    pub is_malicious: Option<bool>,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub duplicate_ids: Vec<String>,
    pub affected_version_display: Option<VulnerabilityRangeDisplay>,
    pub affects_inspected_version: bool,
    pub assessment_status: String,
    pub assessment_reasons: Vec<String>,
    pub matched_affected_version_ranges: Vec<String>,
    #[serde(default)]
    pub fixed_in_versions: Vec<String>,
    pub published_at: Option<String>,
    pub modified_at: Option<String>,
    pub withdrawn_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityRangeDisplay {
    pub ranges: Vec<String>,
    pub total_count: u64,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityBundled {
    pub groups: Vec<VulnerabilityBundledGroup>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityBundledGroup {
    pub component: String,
    pub component_version: String,
    pub platform: String,
    pub artifact_path: String,
    pub artifact_digest: Option<String>,
    pub match_basis: Option<String>,
    pub uncertainty_flags: Option<Vec<String>>,
    pub upstream_commit: Option<String>,
    pub member_paths: Vec<String>,
    pub advisory_count: u64,
    pub advisory_ids: Vec<String>,
    #[serde(default)]
    pub component_advisories: Vec<VulnerabilityBundledComponentAdvisory>,
    pub component_severity_summary: Option<VulnerabilityBundledSeveritySummary>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityBundledComponentAdvisory {
    pub advisory_id: String,
    pub severity_score: Option<f64>,
    pub severity_type: Option<String>,
    pub severity_band: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityBundledSeveritySummary {
    pub highest_score: Option<f64>,
    pub critical: u64,
    pub high: u64,
    pub medium: u64,
    pub low: u64,
    pub unscored: u64,
}

impl VulnerabilityApi for ApiClient {
    async fn package_vulnerabilities(
        &self,
        request: VulnerabilityRequest<'_>,
    ) -> Result<VulnerabilityReport, ApiError> {
        #[derive(Serialize)]
        struct Parameters<'a> {
            version: Option<&'a str>,
            fields: Option<String>,
            advisory_scope: Option<VulnerabilityScope>,
            min_severity: Option<VulnerabilitySeverity>,
            include_withdrawn: Option<bool>,
            include_bundled_only_findings: Option<bool>,
            limit: Option<u8>,
            after: Option<&'a str>,
        }
        let url = self.package_url(request.registry, request.name, Some("vulnerabilities"))?;
        let parameters = Parameters {
            version: request.version,
            fields: (!request.fields.is_empty()).then(|| {
                request
                    .fields
                    .iter()
                    .map(|field| field.selector())
                    .collect::<Vec<_>>()
                    .join(",")
            }),
            advisory_scope: request.scope,
            min_severity: request.min_severity,
            include_withdrawn: request.include_withdrawn,
            include_bundled_only_findings: request.include_bundled_only_findings,
            limit: request.limit,
            after: request.after,
        };
        let call = self.http.get(url.clone()).query(&parameters);
        let response = self.send(call, "GET", url.path()).await?;
        if response.status.is_success() {
            serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)
        } else {
            Err(response.into_api_error())
        }
    }
}

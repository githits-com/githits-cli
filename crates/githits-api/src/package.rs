use crate::ApiError;
use serde::Deserialize;
use std::future::Future;

/// The request boundary an embedding host can implement for tests.
pub trait PackageApi: Send + Sync {
    fn package_info(
        &self,
        request: PackageRequest<'_>,
    ) -> impl Future<Output = Result<PackageInfo, ApiError>> + Send;
}

#[derive(Clone, Copy, Debug)]
pub struct PackageRequest<'a> {
    pub registry: &'a str,
    pub name: &'a str,
    pub version: Option<&'a str>,
    pub groups: &'a [DataGroup],
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DataGroup {
    Package,
    SelectedVersion,
    Downloads,
    GithubRepository,
    /// Whether GitHub still serves the repository, and when that was read.
    GithubAvailability,
    Security,
    SecurityAssessment,
    /// Severity of the affecting advisories and counts of the bundled ones.
    SecuritySeverity,
    /// Undecided counts for each bundled component, with each check's progress.
    SecurityComponents,
    SecurityCoverageGaps,
    SecuritySourceChecks,
    RegistryRepository,
    RegistryLatestDifference,
    AdvisoryHistory,
    RecentAdvisories,
    LicenseInfo,
    LicenseEvidence,
    LicenseArtifacts,
    RecentChangelogBodies,
    ChangelogMetadata,
    ChangelogBody,
    VersionRecovery,
    Lifecycle,
}

impl DataGroup {
    pub fn selector(self) -> &'static str {
        match self {
            Self::Package => "package",
            Self::SelectedVersion => "selected_version",
            Self::Downloads => "package.downloads",
            Self::GithubRepository => "package.github_repository",
            Self::GithubAvailability => "package.github_repository.availability",
            Self::Security => "security",
            Self::SecuritySeverity => "security.severity",
            Self::SecurityComponents => "security.components",
            Self::SecurityAssessment => "security.assessment",
            Self::SecuritySourceChecks => "security.source_checks",
            Self::SecurityCoverageGaps => "security.coverage_gaps",
            Self::RegistryRepository => "selected_version.registry_repository",
            Self::RegistryLatestDifference => "selected_version.registry_latest_difference",
            Self::LicenseInfo => "selected_version.license_info",
            Self::LicenseEvidence => "selected_version.license_info.evidence",
            Self::LicenseArtifacts => "selected_version.license_info.artifacts",
            Self::RecentAdvisories => "advisory_history.recent",
            Self::RecentChangelogBodies => "selected_version.recent_changelogs.body",
            Self::AdvisoryHistory => "advisory_history",
            Self::ChangelogMetadata => "selected_version.changelog",
            Self::ChangelogBody => "selected_version.changelog.body",
            Self::VersionRecovery => "version_recovery",
            Self::Lifecycle => "selected_version.lifecycle",
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct PackageInfo {
    #[serde(default)]
    pub facet_errors: Vec<PackageFacetError>,
    pub package: Package,
    pub selected_version: SelectedVersion,
    pub security: Option<Security>,
    pub advisory_history: Option<PackageAdvisoryHistory>,
}

/// Active package advisories across releases, distinct from release-level checks.
#[derive(Debug, Deserialize)]
pub struct PackageAdvisoryHistory {
    pub recent: Option<Vec<PackageAdvisory>>,
    pub total: u64,
}

#[derive(Debug, Deserialize)]
pub struct Package {
    pub registry: String,
    pub name: String,
    pub latest_version: Option<String>,
    pub latest_version_published_at: Option<String>,
    pub version_count: Option<u64>,
    pub description: Option<String>,
    pub homepage: Option<String>,
    pub repository_url: Option<String>,
    pub downloads: Option<Downloads>,
    pub github_repository: Option<GithubRepository>,
}

#[derive(Debug, Deserialize)]
pub struct Downloads {
    pub last_month: Option<u64>,
    pub total: Option<u64>,
    pub refreshed_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct GithubRepository {
    pub stars: Option<u64>,
    pub forks: Option<u64>,
    pub open_issues: Option<u64>,
    pub archived: Option<bool>,
    pub language: Option<String>,
    pub topics: Option<Vec<String>>,
    pub pushed_at: Option<String>,
    /// `available`, `not_found` or `replaced`. This and the fields below arrive
    /// only with `DataGroup::GithubAvailability`.
    pub availability: Option<String>,
    pub availability_checked_at: Option<String>,
    /// When these repository facts were read.
    pub observed_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SelectedVersion {
    pub requested_version: Option<String>,
    pub resolved_version: String,
    pub is_latest: bool,
    pub published_at: Option<String>,
    pub license: Option<String>,
    pub license_info: Option<LicenseInfo>,
    pub registry_repository: Option<RegistryRepository>,
    pub registry_latest_difference: Option<RegistryLatestDifference>,
    pub changelog: Option<Changelog>,
    pub recent_changelogs: Option<Vec<ChangelogEntry>>,
    pub lifecycle: Option<Lifecycle>,
}

#[derive(Debug, Deserialize)]
pub struct RegistryLatestDifference {
    pub version: String,
    pub reason: String,
}

#[derive(Debug, Deserialize, serde::Serialize)]
pub struct RegistryRepository {
    pub id: String,
    pub name: String,
    pub url: String,
}

#[derive(Debug, Deserialize)]
pub struct Changelog {
    pub detail_source: Option<String>,
    pub has_changelog: bool,
    pub entry: ChangelogEntry,
}

#[derive(Debug, Deserialize, Eq, PartialEq)]
pub struct ChangelogEntry {
    pub version: Option<String>,
    pub normalized_version: Option<String>,
    pub published_at: Option<String>,
    pub html_url: Option<String>,
    pub body: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Lifecycle {
    pub upstream_support: Option<UpstreamSupport>,
    pub findings: Vec<LifecycleFinding>,
    pub retained_warnings: Vec<LifecycleWarning>,
    pub content_safety: ContentSafety,
}

#[derive(Debug, Deserialize)]
pub struct UpstreamSupport {
    pub product: String,
    pub line: String,
    pub version: String,
    pub scope: String,
    pub status: String,
    pub ends_on: Option<String>,
    pub stale: bool,
    pub security_evidence: Vec<SupportClaim>,
    pub status_evidence: Option<Vec<SupportStatusClaim>>,
    pub gaps: Vec<SupportGap>,
}

#[derive(Debug, Deserialize)]
pub struct SupportClaim {
    pub source: String,
    pub observed_at: String,
    pub ends_on: String,
    pub authority: String,
    pub method: String,
}

#[derive(Debug, Deserialize)]
pub struct SupportStatusClaim {
    pub source: String,
    pub observed_at: String,
    pub status: String,
    pub authority: String,
    pub method: String,
}

#[derive(Debug, Deserialize)]
pub struct SupportGap {
    pub source: String,
    pub reason: String,
}

#[derive(Debug, Deserialize)]
pub struct LifecycleFinding {
    pub kind: String,
    pub scope: String,
    pub source: String,
    pub source_version: Option<String>,
    pub observed_at: Option<String>,
    pub reason: Option<String>,
    pub reason_codes: Vec<String>,
    pub replacement: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LifecycleWarning {
    pub classification: String,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ContentSafety {
    pub filtered: bool,
}

#[derive(Debug, Deserialize)]
pub struct Security {
    #[serde(default)]
    pub source_checks: Vec<crate::SourceCheck>,
    pub affected_vulnerability_count: u64,
    pub selected_version_affected: bool,
    pub assessment_status: String,
    pub assessment_complete: Option<bool>,
    pub assessment_reasons: Option<Vec<String>>,
    pub coverage_gaps: Option<Vec<crate::VulnerabilityCoverageGap>>,
    pub unknown_vulnerability_count: u64,
    pub package_vulnerability_count: Option<u64>,
    /// This and the fields up to the matched severity arrive only with
    /// `DataGroup::SecuritySeverity`.
    pub affected_severity: Option<crate::VulnerabilityMatchedSeverity>,
    pub affected_malware_count: Option<u64>,
    /// Bundled advisories GitHits could not decide.
    pub undecided_bundled_advisory_count: Option<u64>,
    /// Those whose published range includes the bundled version.
    pub version_matched_bundled_advisory_count: Option<u64>,
    pub version_matched_bundled_severity: Option<crate::VulnerabilityMatchedSeverity>,
    /// This and the count below arrive only with `DataGroup::SecurityComponents`.
    pub component_coverage: Option<Vec<PackageComponentCoverage>>,
    /// Undecided advisories that no component row holds.
    pub undecided_outside_components_count: Option<u64>,
}

/// Undecided counts for one bundled component version on one platform.
#[derive(Debug, Deserialize)]
pub struct PackageComponentCoverage {
    pub component: String,
    pub component_version: String,
    pub platform: String,
    pub unresolved_advisory_count: u64,
    pub continuing_advisory_count: u64,
}

#[derive(Debug, Deserialize)]
pub struct PackageAdvisory {
    pub osv_id: Option<String>,
    pub summary: Option<String>,
    pub published_at: Option<String>,
    pub severity_score: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct LicenseInfo {
    pub publisher: Option<Vec<LicenseObservation>>,
    pub inspection: Option<LicenseInspection>,
    pub repository: Option<LicenseRepository>,
    pub artifacts: Option<Vec<LicenseArtifact>>,
    pub identified_expression: Option<String>,
    pub release_value: Option<String>,
    pub display_value: Option<String>,
    pub kind: String,
    pub scope: Option<String>,
    pub status: String,
    pub limitations: Vec<LicenseLimitation>,
    pub explanation: String,
    pub policy_evidence: Option<LicensePolicyEvidence>,
}

#[derive(Debug, Deserialize)]
pub struct LicenseObservation {
    pub field: String,
    pub scope: String,
    pub statements: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct LicenseInspection {
    pub status: String,
    pub causes: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct LicenseRepository {
    pub repository_url: String,
    pub commit_sha: String,
    pub status: String,
    pub blockers: Option<Vec<String>>,
    pub files: Vec<LicenseRead>,
}

#[derive(Debug, Deserialize, serde::Serialize)]
pub struct LicenseRead {
    pub target: String,
    pub path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LicenseArtifact {
    pub archive_url: String,
    pub archive_sha256: Option<String>,
    pub files: Vec<LicenseArtifactFile>,
}

#[derive(Debug, Deserialize)]
pub struct LicenseArtifactFile {
    pub path: Option<String>,
    pub available: bool,
}

#[derive(Debug, Deserialize)]
pub struct LicenseLimitation {
    pub code: String,
    pub source: String,
    pub message: String,
}

#[derive(Debug, Deserialize, serde::Serialize)]
pub struct LicensePolicyEvidence {
    pub basis: String,
    pub terms: Vec<String>,
    pub references: Vec<LicenseReference>,
}

#[derive(Debug, Deserialize, serde::Serialize)]
pub struct LicenseReference {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// A selected part of a package or vulnerability report that could not be read.
#[derive(Clone, Debug, Deserialize)]
pub struct PackageFacetError {
    pub facet: String,
    pub code: String,
    pub detail: String,
    pub retryable: Option<bool>,
}

impl PackageRequest<'_> {
    pub(crate) fn fields(&self) -> String {
        self.groups
            .iter()
            .map(|group| group.selector())
            .collect::<Vec<_>>()
            .join(",")
    }
}

pub const MAX_PKG_INFO_TARGETS: usize = 30;

pub trait PackageBatchApi: Send + Sync {
    fn package_info_batch(
        &self,
        requests: &[PackageRequest<'_>],
    ) -> impl Future<Output = Result<Vec<Result<PackageInfo, ApiError>>, ApiError>> + Send;
}

impl PackageBatchApi for crate::ApiClient {
    async fn package_info_batch(
        &self,
        requests: &[PackageRequest<'_>],
    ) -> Result<Vec<Result<PackageInfo, ApiError>>, ApiError> {
        #[derive(serde::Serialize)]
        struct Target<'a> {
            registry: &'a str,
            name: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            version: Option<&'a str>,
            fields: String,
        }
        #[derive(Deserialize)]
        struct Batch {
            results: Vec<Item>,
        }
        #[derive(Deserialize)]
        struct Item {
            index: usize,
            info: Option<PackageInfo>,
            error: Option<Problem>,
            #[serde(default)]
            facet_errors: Vec<PackageFacetError>,
        }
        #[derive(Deserialize)]
        struct Problem {
            status: u16,
            #[serde(flatten)]
            problem: crate::PackageProblem,
        }
        if !(1..=MAX_PKG_INFO_TARGETS).contains(&requests.len()) {
            return Err(ApiError::InvalidRequest {
                code: None,
                detail: Some(format!(
                    "Package info batches accept 1 to {MAX_PKG_INFO_TARGETS} targets."
                )),
            });
        }
        for request in requests {
            crate::validate_package_identity(request.registry, request.name)?;
        }
        let targets = requests
            .iter()
            .map(|r| Target {
                registry: r.registry,
                name: r.name,
                version: r.version,
                fields: r.fields(),
            })
            .collect::<Vec<_>>();
        let url = self.url(["v1", "packages", "batch"])?;
        let request = self
            .http
            .post(url.clone())
            .json(&serde_json::json!({"targets":targets}));
        let response = self.send(request, "POST", url.path()).await?;
        if !response.status.is_success() {
            return Err(response.into_api_error());
        }
        let batch: Batch =
            serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)?;
        if batch.results.len() != requests.len() {
            return Err(ApiError::MalformedResponse);
        }
        batch
            .results
            .into_iter()
            .enumerate()
            .map(|(index, item)| {
                if index != item.index {
                    return Err(ApiError::MalformedResponse);
                }
                match (item.info, item.error) {
                    (Some(mut info), None) => {
                        info.facet_errors = item.facet_errors;
                        Ok(Ok(info))
                    }
                    (None, Some(error)) => {
                        let status = reqwest::StatusCode::from_u16(error.status)
                            .map_err(|_| ApiError::MalformedResponse)?;
                        Ok(Err(ApiError::from_package_problem(
                            status,
                            Some(error.problem),
                            None,
                        )))
                    }
                    _ => Err(ApiError::MalformedResponse),
                }
            })
            .collect()
    }
}

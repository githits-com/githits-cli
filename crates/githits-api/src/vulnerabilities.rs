use crate::{ApiClient, ApiError, PackageFacetError};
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
    /// Keep only the non-affecting advisories that a source says do apply.
    pub disputed_only: Option<bool>,
    pub limit: Option<u8>,
    pub transitive_advisory_limit: Option<u16>,
    pub after: Option<&'a str>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VulnerabilityGroup {
    Lifecycle,
    Summary,
    Coverage,
    SourceChecks,
    Advisories,
    Related,
    UpgradePaths,
    UpgradePathDetails,
    UpgradeGuidance,
    /// Includes the guidance, without the unfinished checks of each candidate.
    UpgradeGuidanceCompact,
    UpgradeProfiles,
    UpgradeCoverage,
    Bundled,
    BundledDetails,
    Components,
    /// Includes the components. Gap messages leave out what their component's
    /// reasons say, and are empty when those say everything.
    ComponentShortMessages,
    ComponentDetails,
    Transitive,
    TransitiveAdvisories,
    Evidence,
    EvidenceReferences,
    Analysis,
    /// Includes the analysis.
    AnalysisClaims,
    UpstreamAdvisories,
    NonAffectingExamples,
}

impl VulnerabilityGroup {
    fn selector(self) -> &'static str {
        match self {
            Self::Lifecycle => "lifecycle",
            Self::Summary => "vulnerabilities.summary",
            Self::SourceChecks => "vulnerabilities.source_checks",
            Self::Coverage => "vulnerabilities.coverage",
            Self::Advisories => "vulnerabilities.advisories",
            Self::Related => "vulnerabilities.related",
            Self::UpgradeGuidance => "vulnerabilities.upgrade_guidance",
            Self::UpgradeGuidanceCompact => "vulnerabilities.upgrade_guidance.compact",
            Self::UpgradePaths => "vulnerabilities.upgrade_paths",
            Self::UpgradePathDetails => "vulnerabilities.upgrade_paths.details",
            Self::UpgradeProfiles => "vulnerabilities.upgrade_guidance.profiles",
            Self::UpgradeCoverage => "vulnerabilities.upgrade_guidance.coverage",
            Self::Transitive => "vulnerabilities.transitive",
            Self::TransitiveAdvisories => "vulnerabilities.transitive.advisories",
            Self::Evidence => "vulnerabilities.evidence",
            Self::EvidenceReferences => "vulnerabilities.evidence.references",
            Self::Analysis => "vulnerabilities.analysis",
            Self::AnalysisClaims => "vulnerabilities.analysis.claims",
            Self::UpstreamAdvisories => "vulnerabilities.upstream_advisories",
            Self::NonAffectingExamples => "vulnerabilities.non_affecting_examples",
            Self::Bundled => "vulnerabilities.bundled",
            Self::BundledDetails => "vulnerabilities.bundled.details",
            Self::Components => "vulnerabilities.components",
            Self::ComponentShortMessages => "vulnerabilities.components.short_messages",
            Self::ComponentDetails => "vulnerabilities.components.details",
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
    pub lifecycle: Option<crate::Lifecycle>,
    pub package: VulnerabilityPackage,
    pub filters: VulnerabilityFilters,
    pub vulnerabilities: VulnerabilityEvidence,
    #[serde(default)]
    pub facet_errors: Vec<PackageFacetError>,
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
    pub disputed_only: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityEvidence {
    pub summary: Option<VulnerabilitySummary>,
    pub advisories: Option<VulnerabilityAdvisories>,
    pub related: Option<VulnerabilityAdvisories>,
    pub bundled: Option<VulnerabilityBundled>,
    pub upgrade_guidance: Option<VulnerabilityUpgradeGuidance>,
    pub transitive: Option<VulnerabilityTransitive>,
    pub upgrade_paths: Option<Vec<String>>,
    pub upgrade_path_details: Option<Vec<VulnerabilityUpgradePathDetail>>,
    pub component_coverage: Option<Vec<VulnerabilityComponentCoverage>>,
    /// Undecided advisories that no component row holds.
    pub undecided_outside_components_count: Option<u64>,
    /// With `VulnerabilityGroup::UpstreamAdvisories`. The inner value is `None`
    /// when they could not be read.
    #[serde(default, deserialize_with = "present")]
    pub upstream_advisories: Option<Option<VulnerabilityUpstreamAdvisories>>,
    pub non_affecting_examples: Option<VulnerabilityNonAffectingExamples>,
}

/// Tell a null value from a missing field.
pub(crate) fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

/// The upstream maintainer's advisories for a vcpkg port.
#[derive(Debug, Deserialize, Serialize)]
pub struct VulnerabilityUpstreamAdvisories {
    pub truncated: bool,
    pub entries: Vec<VulnerabilityUpstreamAdvisory>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityUpstreamAdvisory {
    pub osv_id: String,
    pub ghsa_id: String,
    pub source_url: String,
    pub summary: String,
    pub description_excerpt: Option<String>,
    pub description_truncated: bool,
    pub repository_url: String,
    /// The upstream commit that the port builds, before its own patches.
    pub commit_sha: String,
    #[serde(serialize_with = "upper_case")]
    pub commit_status: String,
    /// False when a commit range is unresolved, even if another one matches.
    pub complete: bool,
    pub components: Vec<VulnerabilityUpstreamComponent>,
}

fn upper_case<S: serde::Serializer>(code: &str, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&code.to_ascii_uppercase())
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityUpstreamComponent {
    pub name: Option<String>,
    pub ecosystem: Option<String>,
    pub vulnerable_version_range: Option<String>,
    pub patched_versions: Option<String>,
}

/// Up to three advisories that do not affect the inspected version.
#[derive(Debug, Deserialize)]
pub struct VulnerabilityNonAffectingExamples {
    pub entries: Vec<VulnerabilityNonAffectingExample>,
    pub latest_advisory_modified_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityNonAffectingExample {
    pub osv_id: String,
    #[serde(default)]
    pub fixed_in_versions: Vec<String>,
    pub advisory_publications: Vec<VulnerabilityPublication>,
}

/// What GitHits could not finish checking for one bundled component version on
/// one platform. A row can have nothing unresolved and carry only its other facts.
#[derive(Clone, Debug, Deserialize)]
pub struct VulnerabilityComponentCoverage {
    pub component: String,
    pub component_version: String,
    pub platform: String,
    pub unresolved_advisory_count: u64,
    pub continuing_advisory_count: u64,
    /// Files of the component, and those without a vendor patch check.
    pub member_count: u64,
    pub unchecked_vendor_patch_member_count: u64,
    pub advisory_ids: Vec<String>,
    /// Unresolved advisories whose published range includes the version.
    pub version_matched_advisory_ids: Vec<String>,
    pub version_matched_severity: VulnerabilityMatchedSeverity,
    #[serde(default)]
    pub distribution_origins: Vec<VulnerabilityDistributionOrigin>,
    /// Why the advisories are unresolved, with `VulnerabilityGroup::ComponentDetails`.
    #[serde(default)]
    pub reasons: Vec<VulnerabilityCoverageReason>,
}

/// One reason why advisories of a component are unresolved.
#[derive(Clone, Debug, Deserialize)]
pub struct VulnerabilityCoverageReason {
    pub reason_code: String,
    pub summary: String,
    pub next_step: String,
    pub progress: String,
    pub advisory_count: u64,
    pub advisory_ids: Vec<String>,
}

/// The Linux distribution package a shipped file came from. The fields after
/// `architecture` arrive only with `VulnerabilityGroup::ComponentDetails`.
#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq)]
pub struct VulnerabilityDistributionOrigin {
    /// `verified_build` or `declared_sbom`.
    pub evidence_kind: String,
    pub distribution: String,
    pub package_name: String,
    pub release: String,
    pub stream: Option<String>,
    pub architecture: Option<String>,
    pub package_type: Option<String>,
    #[serde(default)]
    pub member_paths: Vec<String>,
    pub source_package: Option<String>,
    pub purl: Option<String>,
    pub declaration_path: Option<String>,
    pub original_path: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct VulnerabilityMatchedSeverity {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub highest_score: Option<f64>,
    pub critical: u64,
    pub high: u64,
    pub medium: u64,
    pub low: u64,
    pub unscored: u64,
}

/// What the registry says about one version of `upgrade_paths`.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityUpgradePathDetail {
    pub version: String,
    /// `upgrade`, `downgrade`, `same` or `unordered`.
    pub direction: String,
    /// `None` when the version cannot be classified.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub prerelease: Option<bool>,
    /// `published`, `not_published`, `unverified` or `not_checked`.
    pub publication: String,
    /// The build an advisory names, when this version is another build of that release.
    pub source_named_version: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityTransitive {
    pub resolved_version_count: u64,
    pub affected_package_count: u64,
    pub affected_finding_count: u64,
    pub non_affecting_finding_count: u64,
    pub unknown_finding_count: u64,
    pub advisories: Option<VulnerabilityTransitiveAdvisories>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityTransitiveAdvisories {
    pub total_count: u64,
    pub package_count: u64,
    pub by_severity: VulnerabilityTransitiveSeverityCounts,
    pub truncated: bool,
    pub entries: Vec<VulnerabilityTransitiveAdvisory>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct VulnerabilityTransitiveSeverityCounts {
    pub malware: u64,
    pub critical: u64,
    pub high: u64,
    pub medium: u64,
    pub low: u64,
    pub unrated: u64,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityTransitiveAdvisory {
    pub registry: String,
    pub name: String,
    pub version: String,
    pub osv_id: String,
    pub aliases: Option<Vec<String>>,
    pub summary: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub severity_score: Option<f64>,
    pub severity_type: Option<String>,
    pub is_malicious: Option<bool>,
    pub assessment_status: String,
    pub assessment_reasons: Vec<String>,
    pub matched_affected_version_ranges: Vec<String>,
    pub fixed_in_versions: Option<Vec<String>>,
    pub nearest_fixed_version: Option<String>,
    pub higher_fixed_versions: Vec<String>,
    pub advisory_publications: Option<Vec<VulnerabilityPublication>>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct VulnerabilityPublication {
    #[serde(rename(serialize = "advisoryId"))]
    pub advisory_id: String,
    #[serde(rename(serialize = "sourcePublisher"))]
    pub source: String,
    #[serde(rename(serialize = "url"))]
    pub advisory_url: String,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilitySummary {
    #[serde(default)]
    pub source_checks: Vec<SourceCheck>,
    pub affected_vulnerability_count: u64,
    pub regular_affected_vulnerability_count: u64,
    pub bundled_group_count: u64,
    pub bundled_advisory_count: u64,
    pub non_affecting_vulnerability_count: u64,
    /// Those that a source says do apply, with `VulnerabilityGroup::Analysis`.
    pub non_affecting_disagreement_count: Option<u64>,
    pub all_vulnerability_count: u64,
    pub unknown_vulnerability_count: u64,
    pub current_version_affected: Option<bool>,
    pub assessment_status: String,
    pub assessment_complete: Option<bool>,
    pub assessment_reasons: Vec<String>,
    #[serde(default)]
    pub coverage_gaps: Vec<VulnerabilityCoverageGap>,
}

/// A local advisory lookup and the independently reported collection history.
#[derive(Debug, Deserialize)]
pub struct SourceCheck {
    pub source: String,
    pub status: String,
    pub refresh: Option<String>,
    pub last_success_at: Option<String>,
    pub last_full_success_at: Option<String>,
}

/// An unresolved advisory check and the available recovery step.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityCoverageGap {
    pub check: String,
    pub reason: String,
    pub message: String,
    pub next_step: String,
    #[serde(
        deserialize_with = "Deserialize::deserialize",
        skip_serializing_if = "Option::is_none"
    )]
    pub retry_at: Option<String>,
    #[serde(
        deserialize_with = "Deserialize::deserialize",
        skip_serializing_if = "Option::is_none"
    )]
    pub advisory_id: Option<String>,
    /// How many advisories one check covers when it names no single one.
    #[serde(
        deserialize_with = "Deserialize::deserialize",
        skip_serializing_if = "Option::is_none"
    )]
    pub advisory_count: Option<u64>,
    #[serde(
        deserialize_with = "Deserialize::deserialize",
        skip_serializing_if = "Option::is_none"
    )]
    pub sample_advisory_ids: Option<Vec<String>>,
    /// The bundled component the check is about. These arrive only with
    /// `VulnerabilityGroup::Components`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    /// `continuing`, `request_again` or `stopped`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<String>,
    /// Empty when every advisory of the check is decided; absent for a check
    /// of the whole report.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undecided_advisory_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing)]
    pub distribution_origins: Vec<VulnerabilityDistributionOrigin>,
    /// What the message says beyond the reasons of the check's component row;
    /// empty when they explain it. This and the fields below arrive only with
    /// `VulnerabilityGroup::ComponentDetails`.
    #[serde(default, skip_serializing)]
    pub additional_message: Option<String>,
    /// Every advisory of the check.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub advisory_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diverged_fix_boundary: Option<VulnerabilityFixBoundary>,
}

/// A shipped commit and fixes that are on another branch.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct VulnerabilityFixBoundary {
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
pub struct VulnerabilityOriginalChecks {
    pub entries: Vec<VulnerabilityOriginalCheck>,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityOriginalCheck {
    pub kind: String,
    pub relationship: String,
    pub advisory_id: String,
    pub source: String,
    pub advisory_url: Option<String>,
    pub assessment_status: String,
    pub complete: bool,
    pub reasons: Vec<String>,
    pub repository_url: Option<String>,
    pub commit_sha: Option<String>,
    pub proof_kind: Option<String>,
    pub evaluated_at: Option<String>,
    pub checked_at: Option<String>,
    pub source_stale: Option<bool>,
    pub source_content_changed: Option<bool>,
    pub withdrawn_at: Option<String>,
    /// With `VulnerabilityGroup::EvidenceReferences`.
    #[serde(default)]
    pub supporting_references: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityAdvisory {
    pub assessment_complete: Option<bool>,
    pub evidence: Option<VulnerabilityOriginalChecks>,
    #[serde(default)]
    pub advisory_publications: Vec<VulnerabilityPublication>,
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
    pub verified_source_fix: Option<VulnerabilityVerifiedSourceFix>,
    /// With `VulnerabilityGroup::Analysis`, on package advisories.
    pub analysis: Option<VulnerabilityFindingAnalysis>,
}

/// The conclusion of one finding, with the source claims behind it. Codes are
/// open: the service can add values.
#[derive(Clone, Debug, Deserialize)]
pub struct VulnerabilityFindingAnalysis {
    pub package_version: Option<String>,
    pub source_commit_sha: Option<String>,
    pub source_commit_url: Option<String>,
    pub conclusion: String,
    pub reason_code: String,
    pub reason: String,
    /// The claims that conflicts name; all of them with
    /// `VulnerabilityGroup::AnalysisClaims`.
    pub claims: Vec<VulnerabilityClaim>,
    pub conflicts: Vec<VulnerabilityClaimConflict>,
    pub open_checks: Vec<VulnerabilityChangeCheck>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct VulnerabilityClaim {
    pub id: String,
    pub source_publisher: String,
    pub source_id: String,
    pub source_url: String,
    pub origin: String,
    pub kind: String,
    pub statement: String,
    pub version_range: Option<String>,
    pub commit_sha: Option<String>,
    pub commit_url: Option<String>,
    pub implies: String,
    pub fix_check: Option<String>,
    pub contained_in_source: Option<bool>,
    pub contained_commit_sha: Option<String>,
    pub contained_commit_url: Option<String>,
    pub backport_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct VulnerabilityClaimConflict {
    pub kind: String,
    pub claim_ids: Vec<String>,
    pub decided_by_claim_id: Option<String>,
    pub reason: String,
}

/// A linked change whose presence in the release is still open.
#[derive(Clone, Debug, Deserialize)]
pub struct VulnerabilityChangeCheck {
    pub code: String,
    pub retry_at: Option<String>,
    pub source_id: String,
    pub source_publisher: String,
    pub reference_url: Option<String>,
    pub linked_commit_sha: Option<String>,
    pub sources: Option<Vec<VulnerabilityChangeCheckSource>>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct VulnerabilityChangeCheckSource {
    pub source_id: String,
    pub source_publisher: String,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityVerifiedSourceFix {
    pub version: String,
    pub candidate_source_sha: Option<String>,
    pub fix_sha: Option<String>,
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
    /// With `VulnerabilityGroup::BundledDetails`.
    pub advisories: Option<VulnerabilityBundledAdvisories>,
}

/// One page of the advisories of the bundled groups. It can be empty and still
/// have a cursor.
#[derive(Debug, Deserialize)]
pub struct VulnerabilityBundledAdvisories {
    pub entries: Vec<VulnerabilityBundledAdvisory>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityBundledAdvisory {
    pub osv_id: String,
    /// This and the publications are absent when the advisory list of the same
    /// response has them.
    pub summary: Option<String>,
    pub advisory_publications: Option<Vec<VulnerabilityPublication>>,
    pub matches: VulnerabilityBundledMatches,
    /// With `VulnerabilityGroup::Analysis`.
    pub analysis: Option<VulnerabilityFindingAnalysis>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityBundledMatches {
    pub entries: Vec<VulnerabilityBundledMatch>,
}

/// What one original advisory matches in one group of the same response.
#[derive(Debug, Deserialize)]
pub struct VulnerabilityBundledMatch {
    /// The position in `VulnerabilityBundled::groups`.
    pub group_index: usize,
    pub advisory_id: String,
    pub source: String,
    pub members: Vec<VulnerabilityBundledMember>,
    /// The release whose artifact for the platform was verified to clear it.
    pub verified_replacement_version: Option<String>,
    pub complete: bool,
    #[serde(default)]
    pub supporting_references: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityBundledMember {
    /// The position in the group's `member_paths`.
    pub member_index: usize,
    pub matched_symbol_count: Option<u64>,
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
    pub component_severity: VulnerabilityBundledComponentSeverity,
    pub replacement_check: Option<VulnerabilityReplacementCheck>,
    /// With `VulnerabilityGroup::Components`.
    #[serde(default)]
    pub distribution_origins: Vec<VulnerabilityDistributionOrigin>,
}

/// Replacement proof for the installed wheel of a bundled group. Both profile
/// lists together name every platform profile the wheel covers.
#[derive(Debug, Deserialize)]
pub struct VulnerabilityReplacementCheck {
    pub verified_versions: Vec<String>,
    pub verified_profiles: Vec<String>,
    pub unverified_profiles: Vec<String>,
    /// Why proof is missing for `unverified_profiles`.
    pub message: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityBundledComponentSeverity {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub highest_score: Option<f64>,
    pub scores: Vec<VulnerabilityBundledComponentScoreGroup>,
}

#[derive(Debug, Deserialize)]
pub struct VulnerabilityBundledComponentScoreGroup {
    pub band: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub score: Option<f64>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub score_type: Option<String>,
    pub advisory_ids: Vec<String>,
}

/// Package-level upgrade evidence, selected separately from verified paths.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityUpgradeGuidance {
    pub status: String,
    pub coverage_gaps: Vec<VulnerabilityCoverageGap>,
    pub candidates: Vec<VulnerabilityUpgradeCandidate>,
    pub upstream_releases: Vec<VulnerabilityUpstreamRelease>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityUpgradeCandidate {
    pub version: String,
    pub status: String,
    pub package_check: String,
    pub artifact_path: Option<String>,
    pub artifact_digest: Option<String>,
    pub required_glibc_version: Option<String>,
    pub components: Vec<VulnerabilityUpgradeComparison>,
    /// `None` with `VulnerabilityGroup::UpgradeGuidanceCompact`. Empty means that
    /// no check is unfinished.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coverage_gaps: Option<Vec<VulnerabilityCoverageGap>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profiles: Option<Vec<VulnerabilityUpgradeProfile>>,
    /// With `VulnerabilityGroup::UpgradeCoverage`.
    #[serde(default, skip_serializing)]
    pub component_coverage: Vec<VulnerabilityComponentCoverage>,
}

/// How one candidate compares on one platform profile, such as `linux-arm64`.
/// Its verdict and counts are about that platform's wheels alone.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityUpgradeProfile {
    pub profile: String,
    pub status: String,
    pub platform: Option<String>,
    pub artifact_path: Option<String>,
    pub artifact_digest: Option<String>,
    pub required_glibc_version: Option<String>,
    pub required_musl_version: Option<String>,
    /// Why this platform is undecided or was not compared.
    pub reason: Option<VulnerabilityUpgradeReason>,
    pub components: Vec<VulnerabilityUpgradeComparison>,
    /// These two arrive only with `VulnerabilityGroup::UpgradeCoverage`.
    #[serde(default, skip_serializing)]
    pub component_coverage: Vec<VulnerabilityComponentCoverage>,
    #[serde(default, skip_serializing)]
    pub coverage_gaps: Vec<VulnerabilityCoverageGap>,
}

#[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityUpgradeReason {
    pub code: String,
    pub summary: String,
    pub next_step: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub retry_at: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityUpgradeComparison {
    pub component: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixes_component: Option<bool>,
    pub installed_versions: Vec<String>,
    pub candidate_versions: Vec<String>,
    pub cleared_advisory_count: u64,
    pub remaining_advisory_ids: Vec<String>,
    pub unresolved_advisory_ids: Vec<String>,
    pub introduced_advisory_ids: Vec<String>,
    pub unresolved_candidate_advisory_ids: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VulnerabilityUpstreamRelease {
    pub component: String,
    pub advisory_ids: Vec<String>,
    pub newest_release: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub fixed_release: Option<String>,
    pub checked_at: String,
}

/// The `fields` value of a request; none selects the endpoint's default.
pub(crate) fn selectors(fields: &[VulnerabilityGroup]) -> Option<String> {
    (!fields.is_empty()).then(|| {
        fields
            .iter()
            .map(|field| field.selector())
            .collect::<Vec<_>>()
            .join(",")
    })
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
            disputed_only: Option<bool>,
            limit: Option<u8>,
            transitive_advisory_limit: Option<u16>,
            after: Option<&'a str>,
        }
        let url = self.package_url(request.registry, request.name, Some("vulnerabilities"))?;
        let parameters = Parameters {
            version: request.version,
            fields: selectors(request.fields),
            advisory_scope: request.scope,
            min_severity: request.min_severity,
            include_withdrawn: request.include_withdrawn,
            include_bundled_only_findings: request.include_bundled_only_findings,
            disputed_only: request.disputed_only,
            limit: request.limit,
            transitive_advisory_limit: request.transitive_advisory_limit,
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_compact_candidate_tells_unselected_gaps_from_none() {
        let mut candidate = json!({
            "version":"2.0.0","status":"verified","package_check":"non_affecting","components":[],
        });
        let read = |value: &serde_json::Value| {
            serde_json::from_value::<VulnerabilityUpgradeCandidate>(value.clone())
                .unwrap()
                .coverage_gaps
        };
        assert!(read(&candidate).is_none());
        candidate["coverage_gaps"] = json!([]);
        assert!(read(&candidate).unwrap().is_empty());
    }

    #[test]
    fn coverage_gap_requires_nullable_fields() {
        let payload = json!({
            "check":"package_version_ranges",
            "reason":"invalid_range",
            "message":"The advisory range could not be evaluated.",
            "next_step":"Check the publisher's affected releases.",
            "retry_at":null,
            "advisory_id":null,
            "advisory_count":null,
            "sample_advisory_ids":null,
        });
        let gap: VulnerabilityCoverageGap = serde_json::from_value(payload.clone()).unwrap();
        assert!(gap.advisory_id.is_none());
        assert!(gap.retry_at.is_none());

        for field in [
            "advisory_id",
            "retry_at",
            "advisory_count",
            "sample_advisory_ids",
        ] {
            let mut missing = payload.clone();
            missing.as_object_mut().unwrap().remove(field);
            assert!(
                serde_json::from_value::<VulnerabilityCoverageGap>(missing)
                    .unwrap_err()
                    .to_string()
                    .contains(field)
            );
        }
    }
}

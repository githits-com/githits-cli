use crate::{ApiClient, ApiError, VulnerabilitySeverity};
use serde::{Deserialize, Serialize};
use std::{future::Future, time::Duration};

/// Review a batch of package upgrades through the public aggregate endpoint.
pub trait UpgradeReviewApi: Send + Sync {
    fn review_package_upgrades(
        &self,
        request: UpgradeReviewRequest<'_>,
    ) -> impl Future<Output = Result<UpgradeReviewBatch, ApiError>> + Send;
}

#[derive(Debug, Serialize)]
pub struct UpgradeReviewRequest<'a> {
    pub packages: &'a [UpgradeReviewPackage<'a>],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_severity: Option<VulnerabilitySeverity>,
    #[serde(skip)]
    pub fields: &'a [UpgradeReviewGroup],
}

#[derive(Debug, Serialize)]
pub struct UpgradeReviewPackage<'a> {
    pub registry: &'a str,
    pub name: &'a str,
    pub current_version: &'a str,
    pub target_version: &'a str,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UpgradeReviewGroup {
    DirectSecurity,
    DirectSecurityPublications,
    TransitiveSecurity,
    DirectDependencies,
    TransitiveDependencies,
    DependencyIssues,
    Compatibility,
    Changelog,
    ChangelogBody,
}

impl UpgradeReviewGroup {
    fn selector(self) -> &'static str {
        match self {
            Self::DirectSecurity => "security.direct",
            Self::DirectSecurityPublications => "security.direct.publications",
            Self::TransitiveSecurity => "security.transitive",
            Self::DirectDependencies => "dependencies.direct",
            Self::TransitiveDependencies => "dependencies.transitive",
            Self::DependencyIssues => "dependencies.issues",
            Self::Compatibility => "compatibility",
            Self::Changelog => "changelog",
            Self::ChangelogBody => "changelog.body",
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct UpgradeReviewBatch {
    pub total: u64,
    pub reviews: Vec<UpgradeReview>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeReview {
    pub registry: String,
    pub name: String,
    pub current_version: String,
    pub target_version: String,
    pub version_delta: String,
    pub unknown_details: Vec<UpgradeUnknownEvidence>,
    pub security: Option<UpgradeSecurity>,
    pub dependency_changes: Option<UpgradeDependencyChanges>,
    pub dependency_issues: Option<UpgradeDependencyIssues>,
    pub compatibility: Option<UpgradeCompatibility>,
    pub changelog: Option<UpgradeChangelog>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeUnknownEvidence {
    pub section: String,
    pub code: String,
    pub message: String,
    pub retryable: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeSecurity {
    pub current: Option<UpgradeVersionSecurity>,
    pub target: Option<UpgradeVersionSecurity>,
    pub introduced: Option<Vec<UpgradeAdvisory>>,
    pub fixed: Option<Vec<UpgradeAdvisory>>,
    pub unchanged: Option<Vec<UpgradeAdvisory>>,
    pub transitive: Option<UpgradeTransitiveSecurity>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeVersionSecurity {
    pub version: String,
    pub published_at: Option<String>,
    pub deprecated: Option<bool>,
    pub deprecation_reason: Option<String>,
    pub assessment_status: String,
    pub affected_count: u64,
    pub unknown_count: u64,
    pub non_affecting_count: u64,
    pub all_count: u64,
    pub advisories: Vec<UpgradeAdvisory>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeAdvisory {
    pub id: Option<String>,
    pub aliases: Vec<String>,
    pub summary: Option<String>,
    pub severity: Option<f64>,
    pub severity_label: Option<String>,
    pub fixed_in: Vec<String>,
    pub is_malicious: Option<bool>,
    #[serde(default)]
    pub advisory_publications: Vec<UpgradeAdvisoryPublication>,
}

/// Link and attribution for one original advisory in the target finding.
#[derive(Debug, Deserialize)]
pub struct UpgradeAdvisoryPublication {
    pub advisory_id: String,
    pub source: String,
    pub advisory_url: String,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeTransitiveSecurity {
    pub current_affected: u64,
    pub target_affected: u64,
    pub introduced_packages: Vec<String>,
    pub fixed_packages: Vec<String>,
    pub introduced_package_details: UpgradeTransitivePage,
    pub fixed_package_details: UpgradeTransitivePage,
    pub still_affected_package_details: UpgradeTransitivePage,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeTransitivePage {
    pub entries: Vec<UpgradeTransitivePackage>,
    pub total_count: u64,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeTransitivePackage {
    pub id: String,
    pub registry: String,
    pub name: String,
    pub versions: Vec<String>,
    pub affected_count: u64,
    pub max_severity_score: Option<f64>,
    pub max_severity_label: Option<String>,
    pub advisory_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeDependencyChanges {
    pub direct: Option<UpgradeChangeGroup>,
    pub transitive: Option<UpgradeChangeGroup>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeChangeGroup {
    pub added: Vec<UpgradeChange>,
    pub removed: Vec<UpgradeChange>,
    pub changed: Vec<UpgradeChange>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeChange {
    pub name: String,
    pub registry: Option<String>,
    pub version: Option<String>,
    pub from_versions: Vec<String>,
    pub to_versions: Vec<String>,
    pub constraint: Option<String>,
    pub r#type: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeDependencyIssues {
    pub current_total: u64,
    pub target_total: u64,
    pub introduced_deprecated: Vec<String>,
    pub introduced_duplicates: Vec<String>,
    pub introduced_conflicts: Vec<String>,
    pub introduced_outdated: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeCompatibility {
    pub peer_dependency_changes: Vec<String>,
    pub notes: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeChangelog {
    pub source: Option<String>,
    pub fallback: Option<String>,
    pub entries: Vec<UpgradeChangelogEntry>,
    pub total_entries: u64,
    pub total_entries_with_bodies: u64,
    pub truncated: bool,
    pub has_release_note_bodies: bool,
}

#[derive(Debug, Deserialize)]
pub struct UpgradeChangelogEntry {
    pub detail_source: Option<String>,
    pub version: Option<String>,
    pub published_at: Option<String>,
    pub html_url: Option<String>,
    pub body: Option<String>,
    pub body_preview: Option<String>,
    pub headline: Option<String>,
}

impl UpgradeReviewApi for ApiClient {
    async fn review_package_upgrades(
        &self,
        request: UpgradeReviewRequest<'_>,
    ) -> Result<UpgradeReviewBatch, ApiError> {
        let url = self.url(["v1", "package-upgrade-reviews"])?;
        let mut http_request = self
            .http
            .post(url.clone())
            // The aggregate has the same 120-second request budget as TypeScript.
            .timeout(Duration::from_secs(120))
            .json(&request);
        if !request.fields.is_empty() {
            let selectors = request
                .fields
                .iter()
                .map(|field| field.selector())
                .collect::<Vec<_>>()
                .join(",");
            http_request = http_request.query(&[("fields", selectors)]);
        }
        let response = self.send(http_request, "POST", url.path()).await?;
        if !response.status.is_success() {
            return Err(response.into_api_error());
        }
        serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)
    }
}

//! Additive public REST publisher-evidence outcome.
use super::{Package, Range, Reference};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
pub struct AdvisoryResult {
    pub status: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub advisory: Option<ResolvedAdvisory>,
}

#[derive(Debug, Deserialize)]
pub struct ResolvedAdvisory {
    pub id: String,
    pub aliases: Vec<String>,
    pub aliases_truncated: bool,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub summary: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub details: Option<String>,
    pub details_truncated: bool,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub published_at: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub modified_at: Option<String>,
    pub advisory_publications: Publications,
}

#[derive(Debug, Deserialize)]
pub struct Publications {
    pub entries: Vec<Publication>,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct Publication {
    pub original_id: String,
    pub source_publisher: String,
    pub url: String,
    pub state: String,
    pub representative: bool,
    pub severity: Vec<PublicationSeverity>,
    pub references: Vec<Reference>,
    pub affected: Vec<ReportedAffected>,
    pub severity_truncated: bool,
    pub references_truncated: bool,
    pub affected_truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct PublicationSeverity {
    pub r#type: String,
    pub score: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub source: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub provider: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct ReportedAffected {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub provider: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub package: Option<Package>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub package_name: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub vendor: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub product: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub collection_url: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub repository: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub default_status: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub vulnerable_version_range: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub patched_versions: Option<String>,
    pub ranges: Vec<Range>,
    pub versions: Vec<String>,
    pub version_rules: Vec<VersionRule>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct VersionRule {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub version: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub version_type: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub status: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub less_than: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub less_than_or_equal: Option<String>,
    pub changes: Vec<VersionChange>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct VersionChange {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub at: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub status: Option<String>,
}

/// Ordered package-scoped originals, additive for pre-claim REST servers.
#[derive(Debug, Deserialize)]
pub struct PublisherClaims {
    pub entries: Vec<PublisherClaim>,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct PublisherClaim {
    pub original_id: String,
    pub source_publisher: String,
    pub url: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub affected: Option<PublisherClaimAffected>,
}

/// The selected claim detail preserves original spelling and nullable raw fields.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct PublisherClaimAffected {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub provider: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub package_name: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub product: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub default_status: Option<String>,
    pub version_rules: Vec<VersionRule>,
}

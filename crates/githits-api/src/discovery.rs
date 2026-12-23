//! Source and indexing evidence shared by inventory and search.
use serde::{Deserialize, Serialize};
#[derive(Debug, Deserialize)]
pub struct SourceIdentity {
    pub kind: Option<String>,
    pub registry: Option<String>,
    pub package_name: Option<String>,
    pub version: Option<String>,
    pub repo_url: Option<String>,
    pub git_ref: Option<String>,
    pub commit_sha: Option<String>,
    pub committed_at: Option<String>,
    pub release_correspondence: Option<String>,
}
#[derive(Debug, Deserialize, Serialize)]
pub struct SourceAlternative {
    pub version: Option<String>,
    pub r#ref: String,
}
#[derive(Debug, Deserialize)]
pub struct IndexingDuration {
    pub lower_seconds: Option<u64>,
    pub upper_seconds: Option<u64>,
    pub elapsed_seconds: Option<u64>,
    pub sample_count: Option<u64>,
    pub source: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct IndexingWorkEstimate {
    pub kind: String,
    pub targets: Vec<String>,
    pub repo_url: Option<String>,
    pub commit_sha: Option<String>,
    pub estimate: Option<IndexingDuration>,
    pub unavailable_reason: Option<String>,
}

/// RepositoryProblem and ListProblem share repository lookup facts. List can
/// additionally return preparation state, and read can explain a rejected path.
#[derive(Debug, Deserialize, thiserror::Error)]
#[error("{common}")]
pub struct RepositoryProblem {
    #[serde(flatten)]
    pub common: crate::PublicProblem,
    #[serde(default, deserialize_with = "optional_field")]
    pub repo_url: Option<String>,
    #[serde(default, deserialize_with = "optional_field")]
    pub git_ref: Option<String>,
    #[serde(default, deserialize_with = "optional_field")]
    pub available_refs: Option<Vec<SourceAlternative>>,
    #[serde(default, deserialize_with = "optional_field")]
    pub suggested_refs: Option<Vec<SourceAlternative>>,
    pub indexing_ref: Option<String>,
    #[serde(default, deserialize_with = "optional_field")]
    pub indexing_estimates: Option<Vec<IndexingWorkEstimate>>,
    #[serde(default, deserialize_with = "optional_field")]
    pub package: Option<String>,
    #[serde(default, deserialize_with = "optional_field")]
    pub hint: Option<String>,
    #[serde(default, deserialize_with = "optional_field")]
    pub available_versions: Option<Vec<SourceAlternative>>,
    #[serde(default, deserialize_with = "optional_field")]
    pub indexing_estimate: Option<IndexingDuration>,
    pub commit_sha: Option<String>,
    pub reason: Option<String>,
    pub exclusion_reason: Option<String>,
}

/// A malformed optional field must not discard the backend problem
/// or the other independently supplied alternatives.
fn optional_field<'de, D: serde::Deserializer<'de>, T: serde::de::DeserializeOwned>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).ok())
}

// A selected but unassessed release is explicit null. An unselected field
// must stay absent, including on partial failures.
pub(crate) fn selected_release<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

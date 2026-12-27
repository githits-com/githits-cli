use crate::{ApiClient, ApiError};
use serde::{Deserialize, Serialize};
use std::future::Future;

/// Rank public package, repository and documentation-site identities.
pub trait ResolveTargetApi: Send + Sync {
    fn resolve_target(
        &self,
        request: &ResolveTargetRequest,
    ) -> impl Future<Output = Result<ResolveTargetResponse, ApiError>> + Send;
}

#[derive(Debug, Serialize)]
pub struct ResolveTargetRequest {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub registries: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preferred_kind: Option<ResolveTargetPreference>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub intent_hints: Vec<String>,
    pub limit: u8,
    #[serde(skip)]
    pub include_ranking: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ResolveTargetPreference {
    Package,
    Repository,
    Site,
}

#[derive(Debug, Deserialize)]
pub struct ResolveTargetResponse {
    pub best: Option<String>,
    pub protected_matches: Vec<String>,
    pub targets: Vec<ResolveTargetCandidate>,
    pub ambiguous: bool,
    pub ambiguous_reason: String,
    pub related_targets_truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct ResolveTargetCandidate {
    /// Address for subsequent requests, also used in best and protected matches.
    pub target: String,
    pub kind: String,
    pub registry: Option<String>,
    pub package_name: Option<String>,
    pub latest_version: Option<String>,
    pub group_key: Option<String>,
    pub r#match: Option<ResolveTargetMatch>,
    pub latest_version_malicious_status: String,
    pub latest_version_malicious_evidence: Option<ResolveTargetMaliciousEvidence>,
    pub display_name: Option<String>,
    pub description: Option<String>,
    pub repository_url: Option<String>,
    pub repository_owner: Option<String>,
    pub repository_name: Option<String>,
    pub documentation_url: Option<String>,
    pub stars: Option<u64>,
    pub downloads_last_month: Option<u64>,
    pub downloads_total: Option<u64>,
    pub license: Option<String>,
    pub docs_available: Option<bool>,
    pub code_available: Option<bool>,
    pub docs_page_count: Option<u64>,
    pub code_file_count: Option<u64>,
}

#[derive(Debug, Deserialize)]
pub struct ResolveTargetMatch {
    pub confidence: String,
    pub protected: bool,
    pub matched_aliases: Option<Vec<String>>,
    pub match_tier: Option<i64>,
    pub name_similarity: Option<f64>,
    pub score: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct ResolveTargetMaliciousEvidence {
    pub advisories: Vec<ResolveTargetMaliciousAdvisory>,
    pub total_count: u64,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct ResolveTargetMaliciousAdvisory {
    pub osv_id: String,
    pub classification_reasons: Vec<String>,
}

impl ResolveTargetApi for ApiClient {
    async fn resolve_target(
        &self,
        request: &ResolveTargetRequest,
    ) -> Result<ResolveTargetResponse, ApiError> {
        let url = self.url(["v1", "experimental", "targets", "resolve"])?;
        let fields = if request.include_ranking {
            "details,availability,ranking"
        } else {
            "details,availability"
        };
        let http_request = self
            .http
            .post(url.clone())
            .query(&[("fields", fields)])
            .json(request);
        let response = self.send(http_request, "POST", url.path()).await?;
        if !response.status.is_success() {
            return Err(response.into_api_error());
        }
        serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)
    }
}

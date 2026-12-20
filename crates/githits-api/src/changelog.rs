use crate::{ApiClient, ApiError, ChangelogEntry};
use serde::{Deserialize, Serialize};
use std::future::Future;

/// Public package changelog timeline and statement projection.
pub trait ChangelogApi: Send + Sync {
    fn package_changelog(
        &self,
        request: ChangelogRequest<'_>,
    ) -> impl Future<Output = Result<ChangelogTimeline, ApiError>> + Send;
}

#[derive(Clone, Copy, Debug)]
pub struct ChangelogRequest<'a> {
    pub registry: &'a str,
    pub name: &'a str,
    pub version: Option<&'a str>,
    pub from_version: Option<&'a str>,
    pub to_version: Option<&'a str>,
    pub limit: Option<u8>,
    pub fields: &'a [ChangelogGroup],
    pub statements_offset: Option<u32>,
    pub statements_tiers: &'a [ChangelogTier],
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChangelogGroup {
    Entries,
    EntryBodies,
    Statements,
    StatementClassifications,
    StatementCoverage,
    StatementFullText,
}

impl ChangelogGroup {
    fn selector(self) -> &'static str {
        match self {
            Self::Entries => "entries",
            Self::EntryBodies => "entries.body",
            Self::Statements => "statements",
            Self::StatementClassifications => "statements.classification",
            Self::StatementCoverage => "statements.coverage",
            Self::StatementFullText => "statements.full_text",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ChangelogTier {
    MustAct,
    ShouldKnow,
    NoImpact,
    Unclassified,
    #[serde(other)]
    Unknown,
}

impl ChangelogTier {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::MustAct => "must_act",
            Self::ShouldKnow => "should_know",
            Self::NoImpact => "no_impact",
            Self::Unclassified => "unclassified",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ChangelogTimelineMode {
    Latest,
    Range,
    Exact,
}

#[derive(Debug, Deserialize)]
pub struct ChangelogTimeline {
    pub mode: ChangelogTimelineMode,
    pub package: ChangelogTimelinePackage,
    pub source: Option<String>,
    pub entries: Option<Vec<ChangelogEntry>>,
    pub statements: Option<ChangelogStatementPage>,
}

#[derive(Debug, Deserialize, Eq, PartialEq)]
pub struct ChangelogTimelinePackage {
    pub registry: String,
    pub name: String,
    pub from_version: Option<String>,
    pub to_version: Option<String>,
    pub limit: Option<u8>,
}

#[derive(Debug, Deserialize)]
pub struct ChangelogStatementPage {
    pub total_count: u32,
    pub matching_count: u32,
    pub remaining_count: u32,
    pub next_offset: Option<u32>,
    pub has_more: bool,
    pub items: Option<Vec<ChangelogStatement>>,
    pub coverage: Vec<ChangelogStatementCoverage>,
}

#[derive(Debug, Deserialize)]
pub struct ChangelogStatement {
    pub version: String,
    pub position: u32,
    pub source_index: u32,
    pub source_position: u32,
    pub heading: Option<String>,
    pub source: Option<String>,
    pub url: Option<String>,
    pub text: String,
    pub text_truncated: bool,
    pub full_text: Option<String>,
    pub context: Option<ChangelogStatementContext>,
    pub commits: Option<Vec<String>>,
    pub commits_omitted: Option<u32>,
    #[serde(default)]
    pub classification: ChangelogClassification,
}

#[derive(Debug, Default, Deserialize)]
#[serde(untagged)]
pub enum ChangelogClassification {
    Assessed(ChangelogStatementClassification),
    Unassessed(()),
    #[default]
    #[serde(skip)]
    Unselected,
}

#[derive(Debug, Deserialize)]
pub struct ChangelogStatementContext {
    pub heading: Option<String>,
    pub text: String,
    pub text_truncated: bool,
    pub full_text: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ChangelogStatementClassification {
    pub tier: ChangelogTier,
    pub ambiguous: bool,
    pub kind: Option<String>,
    pub tier_confidence: Option<f64>,
    pub kind_confidence: Option<f64>,
    pub model: String,
    pub formulation: String,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
pub struct ChangelogStatementCoverage {
    pub version: String,
    pub generation: Option<ChangelogStatementGeneration>,
    pub statements_total: u32,
    pub status: Option<String>,
    pub statements_assessed: Option<u32>,
    pub statements_not_assessed: Option<u32>,
    pub statements_no_impact: Option<u32>,
    pub statements_unclassified: Option<u32>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct ChangelogVersionCoverage {
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generation: Option<ChangelogStatementGeneration>,
    pub status: String,
    pub statements_total: u32,
    pub statements_assessed: u32,
    pub statements_not_assessed: u32,
    pub statements_no_impact: u32,
    pub statements_unclassified: u32,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct ChangelogStatementGeneration {
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl ChangelogApi for ApiClient {
    async fn package_changelog(
        &self,
        request: ChangelogRequest<'_>,
    ) -> Result<ChangelogTimeline, ApiError> {
        #[derive(Serialize)]
        struct Parameters<'a> {
            registry: &'a str,
            name: &'a str,
            version: Option<&'a str>,
            from_version: Option<&'a str>,
            to_version: Option<&'a str>,
            limit: Option<u8>,
            fields: Option<String>,
            statements_offset: Option<u32>,
            statements_tiers: Option<String>,
        }
        let url = self.url(["v1", "changelog"])?;
        let parameters = Parameters {
            registry: request.registry,
            name: request.name,
            version: request.version,
            from_version: request.from_version,
            to_version: request.to_version,
            limit: request.limit,
            fields: (!request.fields.is_empty()).then(|| {
                request
                    .fields
                    .iter()
                    .map(|field| field.selector())
                    .collect::<Vec<_>>()
                    .join(",")
            }),
            statements_offset: request.statements_offset,
            statements_tiers: (!request.statements_tiers.is_empty()).then(|| {
                request
                    .statements_tiers
                    .iter()
                    .map(|tier| tier.as_str())
                    .collect::<Vec<_>>()
                    .join(",")
            }),
        };
        let request = self.http.get(url.clone()).query(&parameters);
        let response = self.send(request, "GET", url.path()).await?;
        if response.status.is_success() {
            serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)
        } else {
            Err(response.into_api_error())
        }
    }
}

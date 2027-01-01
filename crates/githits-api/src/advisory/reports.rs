//! Original advisory reports, each as its source published it.

use super::{AdvisoryError, ContentSafety, Credit, Reference, Severity, advisory_error};
use crate::{ApiClient, ApiError};
use serde::{Deserialize, Serialize};
use std::future::Future;

/// The most reports that one request can name.
pub const MAX_ADVISORY_REPORTS: usize = 100;

/// A finding's advisory ID and its `advisory_source`. Sources can share an ID
/// and describe the advisory differently.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
pub struct AdvisoryReportId<'a> {
    pub advisory_id: &'a str,
    pub source: &'a str,
}

pub type AdvisoryReportResult = Result<OriginalReport, Box<AdvisoryReportProblem>>;

pub trait AdvisoryReportsApi: Send + Sync {
    /// Read up to `MAX_ADVISORY_REPORTS` reports. The results have the order of
    /// `reports`, and one that cannot be read leaves the others valid.
    fn advisory_reports(
        &self,
        reports: &[AdvisoryReportId<'_>],
    ) -> impl Future<Output = Result<Vec<AdvisoryReportResult>, AdvisoryError>> + Send;
}

/// Some sources never give some lists, which are then empty: `aliases` of the
/// CVE List, `severity` and `credits` of Packagist, and `related_ids` and
/// `upstream_ids` of every source but OSV.
#[derive(Debug, Deserialize)]
pub struct OriginalReport {
    pub id: String,
    pub url: String,
    pub aliases: Vec<String>,
    pub related_ids: Vec<String>,
    pub upstream_ids: Vec<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub summary: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub details: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub published_at: Option<String>,
    pub modified_at: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub withdrawn_at: Option<String>,
    pub severity: Vec<Severity>,
    pub references: Vec<Reference>,
    pub credits: Vec<Credit>,
    pub content_safety: ContentSafety,
}

/// Why one report of a batch could not be read.
#[derive(Debug, Deserialize)]
pub struct AdvisoryReportProblem {
    pub status: u16,
    pub code: String,
    pub detail: String,
    pub retryable: Option<bool>,
    /// When a used-up allowance resets.
    pub resets_at: Option<String>,
    /// Such as `record_too_large`. Values can be added.
    pub reason: Option<String>,
}

impl AdvisoryReportsApi for ApiClient {
    async fn advisory_reports(
        &self,
        reports: &[AdvisoryReportId<'_>],
    ) -> Result<Vec<AdvisoryReportResult>, AdvisoryError> {
        #[derive(Serialize)]
        struct Request<'a> {
            reports: &'a [AdvisoryReportId<'a>],
        }
        #[derive(Deserialize)]
        struct Batch {
            results: Vec<Item>,
        }
        #[derive(Deserialize)]
        struct Item {
            index: usize,
            report: Option<OriginalReport>,
            error: Option<Box<AdvisoryReportProblem>>,
        }
        let url = self.url(["v1", "vulnerabilities", "reports", "batch"])?;
        let request = self.http.post(url.clone()).json(&Request { reports });
        let response = self.send(request, "POST", url.path()).await?;
        if !response.status.is_success() {
            return Err(advisory_error(response));
        }
        let batch: Batch =
            serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)?;
        if batch.results.len() != reports.len() {
            return Err(ApiError::MalformedResponse.into());
        }
        batch
            .results
            .into_iter()
            .enumerate()
            .map(|(index, item)| match (item.report, item.error) {
                (Some(report), None) if item.index == index => Ok(Ok(report)),
                (None, Some(problem)) if item.index == index => Ok(Err(problem)),
                _ => Err(ApiError::MalformedResponse.into()),
            })
            .collect()
    }
}

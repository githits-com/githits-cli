//! What batch text adds to the findings and bundled groups of each target: the
//! ranges and titles of its affected advisories, and its related advisories.
//! The batch response has the first page of each list. The single report has
//! the rest.
use super::project::compare_for_text;
use githits_api::{
    ApiError, VulnerabilityAdvisory, VulnerabilityApi, VulnerabilityAssessment,
    VulnerabilityBatchAdvisory, VulnerabilityGroup, VulnerabilityPageInfo, VulnerabilityRequest,
    VulnerabilityScope, VulnerabilityTarget,
};

/// An advisory list. A page that fails leaves out details, never a finding.
/// Only a refused sign-in fails the batch.
pub(super) struct List<T> {
    pub entries: Vec<T>,
    pub complete: bool,
}

impl<T> Default for List<T> {
    fn default() -> Self {
        Self {
            entries: Vec::new(),
            complete: true,
        }
    }
}

#[derive(Default)]
pub(super) struct Pages {
    pub affected: List<VulnerabilityBatchAdvisory>,
    /// In the order of the text.
    pub related: List<VulnerabilityAdvisory>,
}

impl Pages {
    /// `own_only` leaves out advisories that apply only to bundled code.
    pub async fn load(
        api: &impl VulnerabilityApi,
        target: &VulnerabilityTarget,
        assessment: &mut VulnerabilityAssessment,
        own_only: Option<bool>,
    ) -> Result<Self, ApiError> {
        let version = assessment.version.as_deref();
        let request = |fields, scope, own_only| VulnerabilityRequest {
            registry: target.registry,
            name: &target.name,
            version,
            fields,
            scope,
            min_severity: None,
            include_withdrawn: None,
            include_bundled_only_findings: own_only,
            disputed_only: None,
            limit: None,
            transitive_advisory_limit: None,
            after: None,
        };
        let advisories = assessment.advisories.take();
        let affected = rest(
            api,
            request(
                &[VulnerabilityGroup::Advisories],
                Some(VulnerabilityScope::Affected),
                own_only,
            ),
            advisories.map(|page| (page.entries, page.page_info)),
            |row| &row.osv_id,
            |row| VulnerabilityBatchAdvisory {
                osv_id: row.osv_id,
                summary: row.summary,
                matched_affected_version_ranges: row.matched_affected_version_ranges,
            },
        );
        let related = assessment.related.take();
        let related = rest(
            api,
            request(&[VulnerabilityGroup::Related], None, None),
            related.map(|page| (page.entries, page.page_info)),
            |row| &row.osv_id,
            |row| row,
        );
        let (affected, mut related) = futures_util::future::try_join(affected, related).await?;
        related.entries.sort_by(compare_for_text);
        Ok(Self { affected, related })
    }
}

/// `first` with the pages after it. Every page has to add new rows up to the
/// first page's total, which bounds the requests. The host renews a refused
/// sign-in once per request, so a refusal seen here is final.
async fn rest<T>(
    api: &impl VulnerabilityApi,
    request: VulnerabilityRequest<'_>,
    first: Option<(Vec<T>, VulnerabilityPageInfo)>,
    id: fn(&T) -> &String,
    convert: fn(VulnerabilityAdvisory) -> T,
) -> Result<List<T>, ApiError> {
    let Some((mut entries, mut info)) = first else {
        return Ok(List {
            entries: Vec::new(),
            complete: false,
        });
    };
    let total = info.total_count;
    while info.has_next_page && (entries.len() as u64) < total {
        let response = api
            .package_vulnerabilities(VulnerabilityRequest {
                after: info.end_cursor.as_deref(),
                ..request
            })
            .await;
        if let Err(
            error @ (ApiError::Unauthenticated
            | ApiError::MissingCredential
            | ApiError::InvalidCredential
            | ApiError::MissingSignInDetails { .. }
            | ApiError::TermsAcceptanceRequired(_)),
        ) = response
        {
            return Err(error);
        }
        let next = response
            .ok()
            .filter(|report| report.package.version.as_deref() == request.version)
            .and_then(|report| {
                let lists = report.vulnerabilities;
                if request.fields == [VulnerabilityGroup::Related] {
                    lists.related
                } else {
                    lists.advisories
                }
            });
        let Some(page) = next.filter(|page| page.page_info.total_count == total) else {
            break;
        };
        let known = entries.len();
        for row in page.entries.into_iter().map(convert) {
            if !entries.iter().any(|own| id(own) == id(&row)) {
                entries.push(row);
            }
        }
        if entries.len() == known {
            break;
        }
        info = page.page_info;
    }
    Ok(List {
        complete: !info.has_next_page && entries.len() as u64 == total,
        entries,
    })
}

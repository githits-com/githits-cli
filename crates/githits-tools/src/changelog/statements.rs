use super::{ChangelogQuery, changed, malformed};
use crate::{Format, ToolError};
use futures_util::{StreamExt, stream};
use githits_api::ChangelogVersionCoverage;
use githits_api::{
    ChangelogApi, ChangelogClassification, ChangelogEntry, ChangelogGroup, ChangelogRequest,
    ChangelogStatement, ChangelogStatementCoverage, ChangelogStatementPage, ChangelogTier,
    ChangelogTimeline,
};

// GET /v1/changelog defaults to its maximum page size.
const PAGE_SIZE: u32 = 100;

#[derive(Debug)]
pub struct ChangelogStatements {
    pub items: Vec<ChangelogStatement>,
    pub total_count: u32,
    pub matching_count: u32,
    pub coverage: Vec<ChangelogVersionCoverage>,
}

pub(super) async fn collect(
    query: &ChangelogQuery,
    api: &impl ChangelogApi,
    request: ChangelogRequest<'_>,
    timeline: &mut ChangelogTimeline,
    entries: &[ChangelogEntry],
) -> Result<ChangelogStatements, ToolError> {
    let first = timeline.statements.take().ok_or_else(malformed)?;
    let total_count = first.total_count;
    let matching_count = first.matching_count;
    let filtered = !request.statements_tiers.is_empty();
    let mut group = Collected::new(entries, &first.coverage, total_count)?;
    if matching_count > total_count || (!filtered && matching_count != total_count) {
        return Err(malformed());
    }
    let next = group.append(&first, request.statements_tiers, query.format)?;
    group.items.extend(first.items.ok_or_else(malformed)?);
    let coverage = first.coverage;
    let mut next = next;
    let fields: Vec<_> = request
        .fields
        .iter()
        .copied()
        .filter(|field| !matches!(field, ChangelogGroup::Entries | ChangelogGroup::EntryBodies))
        .collect();
    let fetch = |offset| {
        query.fetch(
            api,
            ChangelogRequest {
                fields: &fields,
                statements_offset: Some(offset),
                ..request
            },
        )
    };
    // Only speculate after a full first page. Buffered yields in request order,
    // so validation and errors always see the same prefix as serial pagination.
    let mut pending = (next == Some(PAGE_SIZE)).then(|| {
        stream::iter((PAGE_SIZE..matching_count).step_by(PAGE_SIZE as usize))
            .map(fetch)
            .buffered(3)
    });
    while let Some(offset) = next {
        let response = match &mut pending {
            Some(pages) => pages.next().await.ok_or_else(malformed)??,
            None => fetch(offset).await?,
        };
        if response.mode != timeline.mode
            || response.package != timeline.package
            || response.source != timeline.source
            || response
                .entries
                .as_deref()
                .is_some_and(|page_entries| !same_entry_metadata(page_entries, entries))
        {
            return Err(changed());
        }
        let page = response.statements.ok_or_else(malformed)?;
        if page.total_count != total_count
            || page.matching_count != matching_count
            || !same_coverage(&coverage, &page.coverage, filtered)
        {
            return Err(changed());
        }
        next = group.append(&page, request.statements_tiers, query.format)?;
        // A short page invalidates all predicted offsets. Drop outstanding
        // reads and follow the server's next offset for the rest of the report.
        if next.is_some_and(|next| next - offset != PAGE_SIZE) {
            pending = None;
        }
        group.items.extend(page.items.ok_or_else(malformed)?);
    }
    let coverage = group
        .counts
        .into_iter()
        .zip(coverage)
        .map(|(counts, coverage)| finish(counts, coverage, filtered))
        .collect::<Result<_, _>>()?;
    Ok(ChangelogStatements {
        items: group.items,
        total_count,
        matching_count,
        coverage,
    })
}

fn same_entry_metadata(first: &[ChangelogEntry], current: &[ChangelogEntry]) -> bool {
    first.len() == current.len()
        && first.iter().zip(current).all(|(a, b)| {
            a.version == b.version
                && a.normalized_version == b.normalized_version
                && a.html_url == b.html_url
                && a.published_at == b.published_at
        })
}

fn same_coverage(
    first: &[ChangelogStatementCoverage],
    current: &[ChangelogStatementCoverage],
    filtered: bool,
) -> bool {
    if filtered {
        return first == current;
    }
    first.len() == current.len()
        && first.iter().zip(current).all(|(a, b)| {
            a.version == b.version
                && a.statements_total == b.statements_total
                && a.generation == b.generation
                && (a.statements_total != 0 || a.status == b.status)
        })
}

#[derive(Default)]
struct Counts {
    total: u32,
    assessed: u32,
    no_impact: u32,
    unclassified: u32,
}

struct Collected<'a> {
    coverage_positions: std::collections::HashMap<&'a str, (usize, u32)>,
    counts: Vec<Counts>,
    last: Option<(usize, u32, u32)>,
    items: Vec<ChangelogStatement>,
}

impl<'a> Collected<'a> {
    fn new(
        entries: &'a [ChangelogEntry],
        coverage: &[ChangelogStatementCoverage],
        total: u32,
    ) -> Result<Self, ToolError> {
        if entries.len() != coverage.len() {
            return Err(malformed());
        }
        let mut coverage_positions = std::collections::HashMap::new();
        let mut sum = 0u64;
        for (index, (entry, coverage)) in entries.iter().zip(coverage).enumerate() {
            let version = entry.version.as_deref().ok_or_else(malformed)?;
            if version != coverage.version
                || coverage_positions
                    .insert(version, (index, coverage.statements_total))
                    .is_some()
            {
                return Err(malformed());
            }
            sum += u64::from(coverage.statements_total);
        }
        if sum != u64::from(total) {
            return Err(malformed());
        }
        Ok(Self {
            coverage_positions,
            counts: (0..coverage.len()).map(|_| Counts::default()).collect(),
            last: None,
            items: Vec::new(),
        })
    }

    fn append(
        &mut self,
        page: &ChangelogStatementPage,
        tiers: &[ChangelogTier],
        format: Format,
    ) -> Result<Option<u32>, ToolError> {
        let filtered = !tiers.is_empty();
        let items = page.items.as_ref().ok_or_else(malformed)?;
        let offset = self.items.len() as u32;
        let next = offset + items.len() as u32;
        if items.len() > PAGE_SIZE as usize
            || page.matching_count.checked_sub(next) != Some(page.remaining_count)
            || page.has_more != (page.remaining_count > 0)
            || (page.has_more && items.is_empty())
            || page.next_offset != page.has_more.then_some(next)
        {
            return Err(malformed());
        }
        for item in items {
            let &(index, total) = self
                .coverage_positions
                .get(item.version.as_str())
                .ok_or_else(malformed)?;
            let previous = self.last.filter(|(previous, _, _)| *previous == index);
            if item.position >= total
                || self.last.is_some_and(|(previous, _, _)| previous > index)
                || previous.is_some_and(|(_, position, source)| {
                    item.position <= position || item.source_index < source
                })
                || (!filtered
                    && item.position != previous.map_or(0, |(_, position, _)| position + 1))
                || matches!(item.classification, ChangelogClassification::Unselected)
                || (format == Format::Json
                    && (item.full_text.is_none()
                        || item
                            .context
                            .as_ref()
                            .is_some_and(|context| context.full_text.is_none())))
            {
                return Err(malformed());
            }
            if filtered
                && !matches!(&item.classification, ChangelogClassification::Assessed(label) if tiers.contains(&label.tier))
            {
                return Err(malformed());
            }
            let counts = &mut self.counts[index];
            counts.total += 1;
            if let ChangelogClassification::Assessed(label) = &item.classification {
                counts.assessed += 1;
                counts.no_impact += u32::from(label.tier == ChangelogTier::NoImpact);
                counts.unclassified += u32::from(label.tier == ChangelogTier::Unclassified);
            }
            self.last = Some((index, item.position, item.source_index));
        }
        Ok(page.next_offset)
    }
}

fn finish(
    counts: Counts,
    coverage: ChangelogStatementCoverage,
    filtered: bool,
) -> Result<ChangelogVersionCoverage, ToolError> {
    let total = coverage.statements_total;
    let status = coverage.status.ok_or_else(malformed)?;
    let (status, assessed, not_assessed, no_impact, unclassified) = if filtered {
        let assessed = coverage.statements_assessed.ok_or_else(malformed)?;
        let not_assessed = coverage.statements_not_assessed.ok_or_else(malformed)?;
        let no_impact = coverage.statements_no_impact.ok_or_else(malformed)?;
        let unclassified = coverage.statements_unclassified.ok_or_else(malformed)?;
        if total.checked_sub(assessed) != Some(not_assessed)
            || assessed
                .checked_sub(no_impact)
                .is_none_or(|left| unclassified > left)
        {
            return Err(malformed());
        }
        (status, assessed, not_assessed, no_impact, unclassified)
    } else {
        if counts.total != total {
            return Err(malformed());
        }
        let status = if total == 0 || matches!(status.as_str(), "without_notes" | "unparseable") {
            status
        } else if counts.assessed == total {
            "classified".into()
        } else {
            "not_assessed".into()
        };
        (
            status,
            counts.assessed,
            total - counts.assessed,
            counts.no_impact,
            counts.unclassified,
        )
    };
    Ok(ChangelogVersionCoverage {
        version: coverage.version,
        generation: coverage.generation,
        status,
        statements_total: total,
        statements_assessed: assessed,
        statements_not_assessed: not_assessed,
        statements_no_impact: no_impact,
        statements_unclassified: unclassified,
    })
}

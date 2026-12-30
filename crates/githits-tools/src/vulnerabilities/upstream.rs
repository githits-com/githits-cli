//! The upstream maintainer's advisories for a vcpkg port. Their status applies
//! to the upstream commit, before the port's own patches, so they never change
//! the verdict on the port.
use crate::{ToolError, publications::is_publication_url};
use githits_api::{
    ApiError, PackageFacetError, VulnerabilityProblem,
    VulnerabilityUpstreamAdvisories as Advisories,
};
use serde_json::Map;
use std::collections::HashMap;

/// What an unsettled port says when there are upstream advisories to read.
const ASSESS_PORT: &str = "Port assessment incomplete. Check upstream evidence against your build.";

const UNREAD: &str = "The upstream advisories of this port could not be read.";

fn failed(errors: &[PackageFacetError]) -> Option<&PackageFacetError> {
    errors
        .iter()
        .find(|error| error.facet == "vulnerabilities.upstream_advisories")
}

/// The error of a report whose upstream advisories could not be read. Unlike a
/// null page without an error, this is a failed request: the caller can retry.
pub(super) fn failure(errors: &[PackageFacetError]) -> Option<ToolError> {
    let error = failed(errors)?;
    // Without advice, a retry can help with each known code but not with others.
    let retryable = error.retryable;
    let known = ToolError::from_batch_api(match error.code.as_str() {
        "TIMEOUT" => ApiError::Timeout,
        "RATE_LIMITED" => ApiError::RateLimited {
            retry_after_seconds: None,
        },
        "UPSTREAM_ERROR" => ApiError::TargetUpstreamFailure {
            retryable: retryable.unwrap_or(true),
        },
        _ => ApiError::UpstreamFailure {
            retryable: retryable.unwrap_or(false),
        },
    });
    Some(ToolError {
        message: UNREAD.into(),
        retryable: retryable.unwrap_or(known.retryable),
        ..known
    })
}

/// The same failure for one position of a batch, which keeps the API's code.
pub(super) fn problem(errors: &[PackageFacetError]) -> Option<VulnerabilityProblem> {
    let failure = failure(errors)?;
    let error = failed(errors)?;
    Some(VulnerabilityProblem {
        code: error.code.clone(),
        detail: failure.message,
        retryable: Some(failure.retryable),
        details: Map::new(),
    })
}

/// The verdict on a release without confirmed advisories.
pub(super) fn none_confirmed(page: Option<&Option<Advisories>>) -> &'static str {
    if has_entries(page) {
        ASSESS_PORT
    } else {
        super::outcome::NONE_CONFIRMED
    }
}

pub(super) fn has_entries(page: Option<&Option<Advisories>>) -> bool {
    page.and_then(Option::as_ref)
        .is_some_and(|page| !page.entries.is_empty())
}

/// The excerpts a batch printed, with the position of their first target.
pub(super) type Excerpts = HashMap<(String, bool, String), usize>;

/// Unwrapped rows. `page` is `None` when the report did not ask, and holds
/// `None` when the backend could not read the advisories. A compact batch
/// refers to an excerpt that an earlier target printed.
pub(super) fn lines(
    page: Option<&Option<Advisories>>,
    mut shown: Option<(&mut Excerpts, usize)>,
) -> Vec<String> {
    let page = match page {
        None => return Vec::new(),
        Some(None) => return vec!["Upstream advisory evidence unavailable.".into()],
        Some(Some(page)) if page.entries.is_empty() && !page.truncated => return Vec::new(),
        Some(Some(page)) => page,
    };
    let mut lines =
        vec!["Upstream only. Check local build settings and patches for exposure.".into()];
    for entry in &page.entries {
        let ids = if entry.osv_id == entry.ghsa_id {
            entry.osv_id.clone()
        } else {
            format!("{} / {}", entry.osv_id, entry.ghsa_id)
        };
        lines.push(format!("{ids} | {}", entry.summary));
        lines.push(format!(
            "Git commit: {}{} | {} @ {}",
            entry.commit_status.replace('_', "-"),
            if entry.complete { "" } else { " (incomplete)" },
            entry.repository_url,
            entry.commit_sha
        ));
        for component in &entry.components {
            let known = |value: &Option<String>| value.clone().filter(|text| !text.is_empty());
            let name = match (known(&component.ecosystem), known(&component.name)) {
                (Some(ecosystem), Some(name)) => format!("{ecosystem}:{name}"),
                (ecosystem, name) => name
                    .or(ecosystem)
                    .unwrap_or_else(|| "Component unknown".into()),
            };
            lines.push(format!(
                "{name} | affected: {} | source patches: {}",
                known(&component.vulnerable_version_range).unwrap_or_else(|| "unknown".into()),
                known(&component.patched_versions).unwrap_or_else(|| "not reported".into())
            ));
        }
        if let Some(excerpt) = entry
            .description_excerpt
            .as_ref()
            .filter(|text| !text.is_empty())
        {
            let first = shown.as_mut().and_then(|(shown, position)| {
                let key = (
                    entry.ghsa_id.clone(),
                    entry.description_truncated,
                    excerpt.clone(),
                );
                Some(*shown.entry(key).or_insert(*position)).filter(|first| first != position)
            });
            if let Some(first) = first {
                lines.push(format!("Same advisory excerpt as [{first}]."));
            } else {
                lines.push(if entry.description_truncated {
                    "Advisory excerpt (partial)".into()
                } else {
                    "Advisory excerpt".into()
                });
                let rows = excerpt.lines().map(str::trim).filter(|row| !row.is_empty());
                lines.extend(rows.map(|row| format!("  {row}")));
            }
        }
        if is_publication_url(&entry.source_url) {
            lines.push(entry.source_url.clone());
        }
    }
    if page.truncated {
        lines.push("Upstream advisory list truncated.".into());
    }
    for line in &mut lines {
        *line = line.replace(['\r', '\n'], " ");
    }
    lines
}

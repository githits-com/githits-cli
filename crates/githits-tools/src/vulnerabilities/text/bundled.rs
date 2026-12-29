//! Affected bundled components: risk and upstream fixes belong to one installed version.
use super::super::project::{bundled_scores, version_key};
use super::super::upgrades::{self, Installed, distinct, platform_name};
use super::{
    compact_coverage_gaps, format_advisory_ids, plural, prose, sanitize, verbose_coverage_gaps,
};
use githits_api::{
    VulnerabilityBundledComponentScoreGroup as Score, VulnerabilityBundledGroup as Group,
    VulnerabilityCoverageGap, VulnerabilityUpgradeGap, VulnerabilityUpgradeGuidance as Guidance,
    VulnerabilityUpstreamRelease as Release,
};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub(super) const BUNDLED_COMPONENTS_HEADING: &str = "Affected bundled components";

/// The affected components of a compact report or a batch target. With an
/// upgrade `verified` to fix everything, upstream releases add nothing.
pub(in crate::vulnerabilities) fn compact_section(
    installed: &[Installed<'_>],
    guidance: Option<&Guidance>,
    verified: bool,
) -> Vec<String> {
    let platforms = unique(installed.iter().map(|group| group.platform));
    let mut heading = String::from(BUNDLED_COMPONENTS_HEADING);
    if let [shared] = platforms.as_slice() {
        heading.push_str(&format!(" ({})", platform_name(shared)));
    }
    let gap_ids: HashSet<_> = guidance
        .iter()
        .flat_map(|guidance| &guidance.coverage_gaps)
        .flat_map(|gap| {
            gap.advisory_id
                .iter()
                .chain(gap.sample_advisory_ids.iter().flatten())
        })
        .collect();
    let components = unique(installed.iter().map(|group| group.component));
    let (mut rows, mut verdicts, mut unchecked) = (Vec::new(), Vec::new(), Vec::new());
    for component in &components {
        let groups: Vec<_> = installed
            .iter()
            .filter(|group| group.component == *component)
            .collect();
        if groups.iter().any(|g| flag(g, "downstream_patch_state")) {
            unchecked.push(prose(component));
        }
        let mut releases: Vec<_> = guidance
            .iter()
            .flat_map(|guidance| &guidance.upstream_releases)
            .filter(|release| {
                release.component == *component
                    && release
                        .advisory_ids
                        .iter()
                        .any(|id| groups.iter().any(|group| group.ids.contains(id)))
            })
            .collect();
        releases.sort_by_cached_key(|release| {
            (
                release.fixed_release.is_none(),
                release.fixed_release.as_deref().map(version_key),
            )
        });
        // Without an upgrade to compare, one shared boundary says it all.
        let boundary = releases.first().filter(|first| {
            guidance.is_some_and(|guidance| guidance.candidates.is_empty())
                && releases.iter().all(|release| {
                    release.fixed_release.is_none()
                        && release.newest_release == first.newest_release
                })
                && groups.iter().flat_map(|group| group.ids).all(|id| {
                    !gap_ids.contains(id)
                        && releases
                            .iter()
                            .any(|release| release.advisory_ids.contains(id))
                })
        });
        if let Some(first) = boundary {
            verdicts.push(format!(
                "  No fix yet: {} has none through {}",
                prose(component),
                sanitize(&first.newest_release)
            ));
        }
        if boundary.is_some() || verified {
            releases.clear();
        }
        for version in unique(groups.iter().map(|group| group.version)) {
            let own: Vec<_> = groups
                .iter()
                .copied()
                .filter(|group| group.version == version)
                .collect();
            rows.extend(summary(&own, platforms.len() == 1, &releases, &gap_ids));
        }
    }
    let mut lines = vec![heading];
    if unchecked.len() == components.len() {
        lines.push("  Vendor patches not checked.".into());
    } else if !unchecked.is_empty() {
        lines.push(format!(
            "  Vendor patches not checked for {}.",
            unchecked.join(", ")
        ));
    }
    lines.extend(rows);
    lines.extend(verdicts);
    lines
}

fn batch_gap_lines(gaps: &[VulnerabilityUpgradeGap], verbose: bool, lookup: bool) -> Vec<String> {
    let gaps: Vec<_> = gaps
        .iter()
        .map(|gap| VulnerabilityCoverageGap {
            check: gap.check.clone(),
            reason: gap.reason.clone(),
            message: gap.message.clone(),
            next_step: gap.next_step.clone(),
            retry_at: gap.retry_at.clone(),
            advisory_id: gap.advisory_id.clone(),
            advisory_count: gap.advisory_count,
            sample_advisory_ids: gap.sample_advisory_ids.clone(),
        })
        .collect();
    if verbose {
        verbose_coverage_gaps(&gaps, lookup)
    } else {
        compact_coverage_gaps(&gaps, lookup)
    }
}

/// The open checks of a batch target's bundled components, then of each suggested upgrade.
pub(in crate::vulnerabilities) fn batch_checks(
    name: &str,
    guidance: &Guidance,
    verbose: bool,
    lookup: bool,
) -> Vec<Vec<String>> {
    let mut blocks = vec![batch_gap_lines(&guidance.coverage_gaps, verbose, lookup)];
    for candidate in &guidance.candidates {
        let gaps = batch_gap_lines(&candidate.coverage_gaps, verbose, lookup);
        if !gaps.is_empty() {
            let heading = format!(
                "Upgrade to {} {}",
                sanitize(name),
                sanitize(&candidate.version)
            );
            blocks.push(
                std::iter::once(heading)
                    .chain(gaps.into_iter().map(|line| format!("  {line}")))
                    .collect(),
            );
        }
    }
    blocks.retain(|block| !block.is_empty());
    blocks
}

fn component_heading(identity: &str, count: u64) -> String {
    format!(
        "  {identity}: {count} {}",
        plural(count, "advisory", "advisories")
    )
}

pub(super) fn unique<'a>(values: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    values.filter(|value| seen.insert(*value)).collect()
}

fn flag(group: &Installed<'_>, flag: &str) -> bool {
    group.flags.iter().any(|known| known == flag)
}

const BANDS: [&str; 5] = ["critical", "high", "medium", "low", "unscored"];
fn band_order(band: &str) -> usize {
    BANDS.iter().position(|v| *v == band).unwrap_or(BANDS.len())
}
fn compare_score(a: &Score, b: &Score) -> std::cmp::Ordering {
    band_order(&a.band)
        .cmp(&band_order(&b.band))
        .then_with(|| b.score.unwrap_or(-1.).total_cmp(&a.score.unwrap_or(-1.)))
}

/// A group's advisories, most severe first, then those without a score.
pub(super) fn ranked_ids(group: &Group) -> Vec<&String> {
    let scores: HashMap<_, _> = bundled_scores(&group.component_severity).collect();
    let mut ids: Vec<_> = group.advisory_ids.iter().collect();
    ids.sort_by(|a, b| {
        match (scores.get(a.as_str()), scores.get(b.as_str())) {
            (Some(left), Some(right)) => compare_score(left, right),
            (left, right) => right.is_some().cmp(&left.is_some()),
        }
        .then_with(|| a.cmp(b))
    });
    ids
}

fn summary(
    rows: &[&Installed<'_>],
    shared: bool,
    releases: &[&Release],
    gaps: &HashSet<&String>,
) -> Vec<String> {
    let first = rows[0];
    let mut ranked = rows
        .iter()
        .flat_map(|group| bundled_scores(group.severity))
        .collect::<Vec<_>>();
    ranked.sort_by(|(a, left), (b, right)| compare_score(left, right).then_with(|| a.cmp(b)));
    let mut seen = HashSet::new();
    ranked.retain(|(id, _)| seen.insert(*id));
    let ids = ranked.iter().map(|(id, _)| *id).collect::<Vec<_>>();
    let mut bands = BTreeMap::new();
    for (_, score) in &ranked {
        *bands
            .entry((band_order(&score.band), score.band.as_str()))
            .or_insert(0) += 1;
    }
    let distribution = bands
        .iter()
        .map(|((_, band), count)| format!("{count} {}", sanitize(band)))
        .collect::<Vec<_>>()
        .join(", ");
    let highest = ranked
        .iter()
        .filter_map(|(_, score)| score.score)
        .max_by(f64::total_cmp)
        .map_or_else(String::new, |v| format!(" (highest {v})"));
    let platforms = if shared {
        String::new()
    } else {
        format!(
            " ({})",
            distinct(rows.iter().map(|group| platform_name(group.platform))).join(", ")
        )
    };
    let count = ids.len() as u64;
    let identity = format!(
        "{} {}{platforms}",
        prose(first.component),
        sanitize(first.version)
    );
    let mut lines = vec![format!(
        "{}, {distribution}{highest}",
        component_heading(&identity, count)
    )];
    if let Some(summary) = upstream(&ids, releases, gaps) {
        lines.push(format!("    Upstream: {summary}"));
    }
    if !ids.is_empty() {
        lines.push(format!("    IDs: {}", format_advisory_ids(&ids)));
    }
    let mut caveats = Vec::new();
    if rows
        .iter()
        .all(|row| flag(row, "optional_feature_applicability"))
    {
        caveats.push("Requires an optional feature that may be disabled".to_owned());
    }
    for key in unique(
        rows.iter()
            .flat_map(|group| group.flags.iter().map(String::as_str)),
    ) {
        if !matches!(
            key,
            "optional_feature_applicability" | "downstream_patch_state"
        ) {
            caveats.push(format!(
                "{} unverified",
                prose(key).to_ascii_lowercase().replace('_', " ")
            ));
        }
    }
    if !caveats.is_empty() {
        lines.push(format!("    {}.", caveats.join("; ")));
    }
    lines
}

fn upstream(ids: &[&str], releases: &[&Release], gaps: &HashSet<&String>) -> Option<String> {
    let mut outcomes = HashMap::<&str, BTreeSet<usize>>::new();
    let mut labels = Vec::new();
    for release in releases {
        let label = match &release.fixed_release {
            Some(v) => format!("fixed in {}", sanitize(v)),
            None => format!("not fixed through {}", sanitize(&release.newest_release)),
        };
        let index = labels
            .iter()
            .position(|value| value == &label)
            .unwrap_or_else(|| {
                labels.push(label);
                labels.len() - 1
            });
        for id in &release.advisory_ids {
            outcomes.entry(id).or_default().insert(index);
        }
    }
    let mut counts = vec![0; labels.len()];
    let mut extra = Vec::new();
    let mut partial = false;
    for id in ids {
        let label = match outcomes.get(id) {
            Some(results) => {
                partial |= gaps.iter().any(|gap| gap.as_str() == *id);
                if results.len() == 1 {
                    counts[*results.first().unwrap()] += 1;
                    continue;
                }
                "with differing results"
            }
            None => "unknown",
        };
        if let Some((_, n)) = extra.iter_mut().find(|(value, _)| *value == label) {
            *n += 1;
        } else {
            extra.push((label, 1));
        }
    }
    if extra == [("unknown", ids.len())] || ids.is_empty() {
        return None;
    }
    let mut summary = Vec::new();
    for (label, n) in labels.iter().zip(counts) {
        if n > 0 {
            let value = if summary.is_empty() {
                label
            } else {
                label.strip_prefix("fixed ").unwrap_or(label)
            };
            summary.push(format!("{n} {value}"));
        }
    }
    summary.extend(extra.iter().map(|(label, n)| format!("{n} {label}")));
    let qualifier = if partial { " (incomplete check)" } else { "" };
    Some(format!("{}{qualifier}", summary.join(", ")))
}

// A gap can describe a sample across components. Only move it under a
// component when its complete set of IDs identifies exactly one owner.
fn gap_owner<'a>(
    gap: &githits_api::VulnerabilityUpgradeGap,
    groups: &'a [Group],
) -> Option<&'a str> {
    let ids = gap
        .advisory_id
        .iter()
        .chain(gap.sample_advisory_ids.iter().flatten())
        .collect::<Vec<_>>();
    if ids.is_empty()
        || gap
            .advisory_count
            .is_some_and(|count| count != ids.len() as u64)
    {
        return None;
    }
    let components = unique(groups.iter().map(|g| g.component.as_str()));
    let mut owners = components.into_iter().filter(|component| {
        ids.iter().all(|id| {
            groups
                .iter()
                .any(|g| g.component == *component && g.advisory_ids.contains(id))
        })
    });
    let first = owners.next()?;
    owners.next().is_none().then_some(first)
}

fn gap_detail(gap: &githits_api::VulnerabilityUpgradeGap, partial: bool) -> String {
    let label = if partial {
        "Incomplete check"
    } else {
        "Not determined"
    };
    let id = gap
        .advisory_id
        .as_ref()
        .map_or_else(String::new, |id| format!("{}. ", sanitize(id)));
    let retry = gap.retry_at.as_ref().map_or_else(String::new, |time| {
        format!(" Scheduled retry: {}.", sanitize(time))
    });
    format!(
        "{label}: {id}{} {}{retry}",
        prose(&gap.message),
        prose(&gap.next_step)
    )
}

pub(super) fn release_details(
    guidance: &Guidance,
    component: &str,
    name: &str,
    groups: &[Group],
    installed: &[Installed<'_>],
) -> Vec<String> {
    let mut lines = Vec::new();
    let mut rows = guidance
        .upstream_releases
        .iter()
        .filter(|r| r.component == component)
        .collect::<Vec<_>>();
    let gaps = guidance
        .coverage_gaps
        .iter()
        .filter(|gap| gap_owner(gap, groups) == Some(component))
        .collect::<Vec<_>>();
    if !rows.is_empty() || !gaps.is_empty() {
        rows.sort_by_cached_key(|r| r.fixed_release.as_deref().map(version_key));
        let dates = unique(
            rows.iter()
                .map(|r| r.checked_at.split('T').next().unwrap_or_default()),
        );
        let date = if let [one] = dates.as_slice() {
            format!(" (checked {})", sanitize(one))
        } else {
            String::new()
        };
        lines.push(format!("  Upstream {} releases{date}", prose(component)));
        let mut outcomes = Vec::<(String, String, Vec<&str>)>::new();
        for row in &rows {
            let mut notes = Vec::new();
            let label = match &row.fixed_release {
                Some(v) => format!("Fixed in {}", sanitize(v)),
                None => {
                    notes.push(format!("newest release {}", sanitize(&row.newest_release)));
                    "No fix yet".into()
                }
            };
            if dates.len() > 1 {
                notes.push(format!(
                    "checked {}",
                    sanitize(row.checked_at.split('T').next().unwrap_or_default())
                ));
            }
            let suffix = if notes.is_empty() {
                String::new()
            } else {
                format!(" ({})", notes.join(", "))
            };
            if let Some((_, _, ids)) = outcomes
                .iter_mut()
                .find(|(key, note, _)| *key == label && *note == suffix)
            {
                ids.extend(row.advisory_ids.iter().map(String::as_str));
            } else {
                outcomes.push((
                    label,
                    suffix,
                    row.advisory_ids.iter().map(String::as_str).collect(),
                ));
            }
        }
        for (label, suffix, ids) in outcomes {
            let names = unique(ids.into_iter())
                .into_iter()
                .map(sanitize)
                .collect::<Vec<_>>()
                .join(", ");
            lines.push(format!("    {label}: {names}{suffix}"));
        }
        for gap in gaps {
            let partial = gap
                .advisory_id
                .iter()
                .chain(gap.sample_advisory_ids.iter().flatten())
                .any(|id| rows.iter().any(|row| row.advisory_ids.contains(id)));
            lines.push(format!("    {}", gap_detail(gap, partial)));
        }
        let sampled = guidance.coverage_gaps.iter().any(|gap| {
            gap.advisory_count.unwrap_or_default()
                > gap
                    .sample_advisory_ids
                    .as_ref()
                    .map_or(0, |ids| ids.len() as u64)
        });
        if !sampled {
            let checked = guidance
                .upstream_releases
                .iter()
                .filter(|row| row.component == component)
                .flat_map(|row| &row.advisory_ids)
                .chain(guidance.coverage_gaps.iter().flat_map(|gap| {
                    gap.advisory_id
                        .iter()
                        .chain(gap.sample_advisory_ids.iter().flatten())
                }))
                .map(String::as_str)
                .collect::<HashSet<_>>();
            let missing = unique(
                groups
                    .iter()
                    .filter(|group| group.component == component)
                    .flat_map(|group| group.advisory_ids.iter().map(String::as_str))
                    .filter(|id| !checked.contains(id)),
            );
            if !missing.is_empty() {
                lines.push(format!(
                    "    No release result: {}",
                    missing
                        .iter()
                        .map(|id| sanitize(id))
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
        }
    }
    // The opening says when there is no newer release.
    if guidance.status != "no_newer_stable_release" {
        lines.extend(upgrades::component_rows(
            name, component, installed, guidance,
        ));
    }
    lines
}

pub(super) fn guidance_notes(guidance: &Guidance, groups: &[Group]) -> Vec<String> {
    let mut lines = Vec::new();
    for gap in guidance
        .coverage_gaps
        .iter()
        .filter(|gap| gap_owner(gap, groups).is_none())
    {
        lines.push(format!("  {}", gap_detail(gap, true)));
    }
    if !guidance.upstream_releases.is_empty() && guidance.candidates.is_empty() {
        lines.push(
            "    An upstream fix helps only once this package ships a build that includes it."
                .into(),
        );
    }
    lines
}

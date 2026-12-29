//! Affected bundled components: risk and upstream fixes belong to one installed version.
use super::super::coverage::component_check_lines;
use super::super::origins;
use super::super::platforms::{
    At, ComponentRow, checked_platforms, every_platform_line, fold_rows, folded_line, heading,
    id_line, merge_platforms, platform_names,
};
use super::super::project::{bundled_scores, version_key};
use super::super::severity::{compare_libraries, highest, ranked, spread};
use super::super::upgrades::{self, Installed, distinct, group_by, platform_name};
use super::{format_advisory_ids, plural, prose, sanitize, verbose_coverage_gaps};
use githits_api::{
    VulnerabilityBundledComponentScoreGroup as Score, VulnerabilityBundledGroup as Group,
    VulnerabilityComponentCoverage as Coverage, VulnerabilityCoverageGap, VulnerabilityUpgradeGap,
    VulnerabilityUpgradeGuidance as Guidance, VulnerabilityUpstreamRelease as Release,
};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub(super) const BUNDLED_COMPONENTS_HEADING: &str = "Affected bundled components";

/// The affected components of a compact report or a batch target, the most
/// severe first. With an upgrade `verified` to fix everything, upstream releases
/// add nothing. `checks` are those about an affected component.
pub(in crate::vulnerabilities) fn compact_section(
    installed: &[Installed<'_>],
    coverage: &[Coverage],
    checks: &[&VulnerabilityCoverageGap],
    guidance: Option<&Guidance>,
    verified: bool,
) -> Vec<String> {
    let platforms = distinct(installed.iter().map(|group| group.platform));
    // One affected platform is in the heading. A platform is checked when it has
    // any result, affected or not.
    let checked = if platforms.len() == 1 {
        platforms.clone()
    } else {
        checked_platforms(installed, coverage)
    };
    let mut components = group_by(installed, |group| group.component);
    components.sort_by(|(_, a), (_, b)| {
        compare_libraries(&ranked(a.iter().copied()), &ranked(b.iter().copied()))
    });
    let gap_ids: HashSet<_> = guidance
        .iter()
        .flat_map(|guidance| &guidance.coverage_gaps)
        .flat_map(|gap| {
            gap.advisory_id
                .iter()
                .chain(gap.sample_advisory_ids.iter().flatten())
        })
        .collect();
    let (mut rows, mut verdicts, mut names) = (Vec::new(), Vec::new(), Vec::new());
    for (component, groups) in &components {
        let (releases, verdict) = component_releases(component, groups, guidance, &gap_ids);
        verdicts.extend(verdict);
        let releases = if verified { Vec::new() } else { releases };
        let upstream_line = |own: &[&Installed<'_>], indent: &str| {
            let ids: Vec<_> = ranked(own.iter().copied())
                .iter()
                .map(|row| row.id)
                .collect();
            upstream(&ids, &releases, &gap_ids).map(|text| format!("{indent}Upstream: {text}"))
        };
        let mut merged = merge_platforms(groups.iter().copied(), advisory_flags);
        merged.sort_by(|a, b| {
            compare_libraries(&ranked(a.iter().copied()), &ranked(b.iter().copied()))
        });
        for (own, folded) in fold_rows(merged, advisory_flags) {
            let advisories = ranked(own.iter().copied());
            let ids: Vec<_> = advisories.iter().map(|row| row.id).collect();
            let row = ComponentRow {
                component: own[0].component,
                version: own[0].version,
                platforms: platform_names(own.iter().map(|group| group.platform), &checked),
                count: ids.len(),
                qualifier: "",
                spread: spread(&advisories),
                highest: highest(&advisories),
            };
            let all: Vec<_> = own.iter().chain(folded.iter().flatten()).copied().collect();
            rows.push(row.line());
            rows.extend(
                origins::row_labels(&all, coverage)
                    .iter()
                    .map(|label| format!("    {label}")),
            );
            rows.extend(upstream_line(&own, "    "));
            if !ids.is_empty() {
                rows.push(id_line(&ids, "    "));
            }
            rows.extend(caveats(&own).map(|text| format!("    {text}")));
            rows.extend(component_check_lines(checks, installed, &all));
            names.push(row.platforms);
            for smaller in &folded {
                let own = ranked(smaller.iter().copied());
                // The others can be undecided here, so the row only names them.
                let missing: Vec<_> = ids
                    .iter()
                    .filter(|id| !own.iter().any(|row| row.id == **id))
                    .copied()
                    .collect();
                rows.push(folded_line(
                    smaller.iter().map(|group| group.platform),
                    own.len(),
                    highest(&own),
                    &missing,
                ));
                rows.extend(upstream_line(smaller, "      "));
                rows.extend(caveats(smaller).map(|text| format!("      {text}")));
            }
        }
    }
    let mut lines = vec![heading(BUNDLED_COMPONENTS_HEADING, &platforms)];
    lines.extend(vendor_patch_caveat(&components, coverage));
    lines.extend(every_platform_line(&names, &[]));
    lines.extend(rows);
    lines.extend(verdicts);
    lines
}

/// The upstream releases that fix a component's advisories, or without an
/// upgrade to compare the one boundary that says it all.
fn component_releases<'a>(
    component: &str,
    groups: &[&Installed<'_>],
    guidance: Option<&'a Guidance>,
    gap_ids: &HashSet<&String>,
) -> (Vec<&'a Release>, Option<String>) {
    let mut releases: Vec<_> = guidance
        .iter()
        .flat_map(|guidance| &guidance.upstream_releases)
        .filter(|release| {
            release.component == component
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
    let boundary = releases.first().filter(|first| {
        guidance.is_some_and(|guidance| guidance.candidates.is_empty())
            && releases.iter().all(|release| {
                release.fixed_release.is_none() && release.newest_release == first.newest_release
            })
            && groups.iter().flat_map(|group| group.ids).all(|id| {
                !gap_ids.contains(id)
                    && releases
                        .iter()
                        .any(|release| release.advisory_ids.contains(id))
            })
    });
    match boundary {
        Some(first) => {
            let verdict = format!(
                "  No fix yet: {} has none through {}",
                prose(component),
                sanitize(&first.newest_release)
            );
            (Vec::new(), Some(verdict))
        }
        None => (releases, None),
    }
}

const OPTIONAL_FEATURE: &str = "optional_feature_applicability";
const PATCH_STATE: &str = "downstream_patch_state";

/// Each advisory with its flags, which must agree before platforms share a row.
/// Two flags are not part of it, because the text names what they apply to.
fn advisory_flags<'a>(groups: &[&Installed<'a>]) -> BTreeMap<&'a str, String> {
    let mut flags = BTreeMap::<&str, BTreeSet<String>>::new();
    for group in groups {
        let mut own: Vec<_> = group
            .flags
            .iter()
            .filter(|flag| ![OPTIONAL_FEATURE, PATCH_STATE].contains(&flag.as_str()))
            .map(String::as_str)
            .collect();
        own.sort_unstable();
        for id in group.ids {
            flags.entry(id).or_default().insert(own.join(","));
        }
    }
    flags
        .into_iter()
        .map(|(id, own)| (id, own.into_iter().collect::<Vec<_>>().join(";")))
        .collect()
}

/// Names each component version whose vendor patches were not checked, with the
/// platforms and files only where they differ.
fn vendor_patch_caveat(
    components: &[(&str, Vec<&Installed<'_>>)],
    coverage: &[Coverage],
) -> Option<String> {
    let mut names = Vec::new();
    let mut everywhere = true;
    for (component, groups) in components {
        let counted = |own: &[&Installed<'_>]| {
            coverage
                .iter()
                .find(|row| own.iter().any(|group| group.same_place(*row)))
        };
        let flagged = |own: &[&Installed<'_>]| own.iter().any(|group| flag(group, PATCH_STATE));
        let places = group_by(groups.iter().copied(), |group| {
            (group.version, group.platform)
        });
        if counted(groups).is_none() && places.iter().all(|(_, own)| flagged(own)) {
            names.push(prose(component));
            continue;
        }
        everywhere = false;
        // The files not checked on one platform; `None` when all of them are.
        let files = |own: &[&Installed<'_>]| match counted(own) {
            None => flagged(own).then(String::new),
            Some(row) => match row.unchecked_vendor_patch_member_count {
                0 => None,
                count if count < row.member_count => {
                    Some(format!("{count} of {} files", row.member_count))
                }
                _ => Some(String::new()),
            },
        };
        let mut versions: Vec<(&str, Vec<String>)> = Vec::new();
        for row in merge_platforms(groups.iter().copied(), files) {
            let Some(own) = files(&row) else { continue };
            let version = row[0].version;
            let of_version = groups.iter().filter(|group| group.version == version);
            let checked = distinct(of_version.map(|group| group.platform));
            let detail = [
                platform_names(row.iter().map(|group| group.platform), &checked),
                own,
            ]
            .into_iter()
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
            match versions.iter_mut().find(|(known, _)| *known == version) {
                Some((_, details)) => details.push(detail),
                None => versions.push((version, vec![detail])),
            }
        }
        names.extend(versions.into_iter().map(|(version, mut details)| {
            details.retain(|detail| !detail.is_empty());
            let name = format!("{} {}", prose(component), sanitize(version));
            if details.is_empty() {
                name
            } else {
                format!("{name} ({})", details.join("; "))
            }
        }));
    }
    if names.is_empty() {
        None
    } else if everywhere {
        Some("  Vendor patches not checked.".into())
    } else {
        Some(format!(
            "  Vendor patches not checked for {}.",
            names.join(", ")
        ))
    }
}

/// Which of a row's advisories need an optional feature, and on which platforms
/// where they differ. One needs it only when every group that lists it on that
/// platform says so.
fn optional_features(row: &[&Installed<'_>]) -> Vec<String> {
    let platforms = group_by(
        row.iter().copied().filter(|group| !group.ids.is_empty()),
        |group| group.platform,
    );
    let results = group_by(platforms, |(_, groups)| {
        ranked(groups.iter().copied())
            .iter()
            .map(|row| row.id)
            .partition::<Vec<_>, _>(|id| {
                groups.iter().all(|group| {
                    flag(group, OPTIONAL_FEATURE) || !group.ids.iter().any(|own| own == id)
                })
            })
    });
    let several = results.len() > 1;
    results
        .iter()
        .filter(|((optional, _), _)| !optional.is_empty())
        .map(|((optional, always), same)| {
            let count = optional.len() as u64;
            // Name whichever IDs are fewer. The row says how many advisories it
            // has, which can be more than one of its platforms has.
            let subject = if always.is_empty() && several {
                format!(
                    "{count} {}",
                    plural(count, "advisory requires", "advisories require")
                )
            } else if always.is_empty() {
                "requires".into()
            } else if optional.len() > always.len() {
                format!("all but {} require", format_advisory_ids(always))
            } else {
                format!(
                    "{} {}",
                    format_advisory_ids(optional),
                    plural(count, "requires", "require")
                )
            };
            let caveat = format!("{subject} an optional feature that may be disabled");
            if several {
                let names: Vec<_> = same
                    .iter()
                    .map(|(platform, _)| platform_name(platform))
                    .collect();
                format!("on {}: {caveat}", names.join(", "))
            } else {
                caveat
            }
        })
        .collect()
}

/// The caveats of a row's flags, as one sentence.
fn caveats(row: &[&Installed<'_>]) -> Option<String> {
    let mut caveats = optional_features(row);
    let flags = row.iter().flat_map(|group| group.flags).map(String::as_str);
    caveats.extend(
        distinct(flags)
            .into_iter()
            .filter(|flag| ![OPTIONAL_FEATURE, PATCH_STATE].contains(flag))
            .map(|flag| {
                format!(
                    "{} unverified",
                    prose(flag).to_ascii_lowercase().replace('_', " ")
                )
            }),
    );
    let mut text = caveats.join("; ");
    text.get_mut(..1)?.make_ascii_uppercase();
    Some(format!("{text}."))
}

fn batch_gap_lines(gaps: &[VulnerabilityUpgradeGap], lookup: bool) -> Vec<String> {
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
            component: None,
            component_version: None,
            platform: None,
            progress: None,
            undecided_advisory_ids: None,
        })
        .collect();
    verbose_coverage_gaps(&gaps, lookup)
}

/// The open checks of a batch target's bundled components, then of each suggested
/// upgrade. Compact text leaves them to verbose text.
pub(in crate::vulnerabilities) fn batch_checks(
    name: &str,
    guidance: &Guidance,
    lookup: bool,
) -> Vec<Vec<String>> {
    let mut blocks = vec![batch_gap_lines(&guidance.coverage_gaps, lookup)];
    for candidate in &guidance.candidates {
        let gaps = batch_gap_lines(&candidate.coverage_gaps, lookup);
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

#[cfg(test)]
mod tests {
    use super::*;
    use githits_api::VulnerabilityPlatformGroup;
    use serde_json::{Value, json};

    const X64: &str = "manylinux_2_28_x86_64";
    const ARM: &str = "manylinux_2_28_aarch64";
    const MUSL: &str = "musllinux_1_2_x86_64";

    fn group(
        component: &str,
        platform: &str,
        ids: &[(&str, f64)],
        flags: &[&str],
    ) -> VulnerabilityPlatformGroup {
        let names: Vec<_> = ids.iter().map(|(id, _)| id).collect();
        let scores: Vec<_> = ids
            .iter()
            .map(|(id, score)| json!({"score": score, "score_type": "CVSS_V3", "band": "", "advisory_ids": [id]}))
            .collect();
        serde_json::from_value(json!({
            "component": component, "component_version": "1", "platform": platform,
            "uncertainty_flags": flags, "advisory_count": ids.len(), "advisory_ids": names,
            "component_severity": {"highest_score": null, "scores": scores}
        }))
        .unwrap()
    }

    fn coverage(component: &str, platform: &str, unchecked: u64, origins: Value) -> Coverage {
        serde_json::from_value(json!({
            "component": component, "component_version": "1", "platform": platform,
            "unresolved_advisory_count": 0, "continuing_advisory_count": 0,
            "member_count": 3, "unchecked_vendor_patch_member_count": unchecked,
            "advisory_ids": [], "version_matched_advisory_ids": [],
            "version_matched_severity": {
                "highest_score": null, "critical": 0, "high": 0, "medium": 0, "low": 0,
                "unscored": 0
            },
            "distribution_origins": origins
        }))
        .unwrap()
    }

    fn section(groups: &[VulnerabilityPlatformGroup], coverage: &[Coverage]) -> Vec<String> {
        let installed: Vec<_> = groups.iter().map(Installed::from).collect();
        compact_section(&installed, coverage, &[], None, false)
    }

    #[test]
    fn the_most_severe_component_and_advisory_come_first() {
        let groups = [
            group(
                "many",
                X64,
                &[("L-1", 3.0), ("M-1", 5.0), ("M-2", 5.5)],
                &[],
            ),
            group("worst", X64, &[("M-3", 5.0), ("C-1", 9.8)], &[]),
        ];
        assert_eq!(
            section(&groups, &[])[1..],
            [
                "  worst 1: 2 advisories, 1 critical, 1 medium (highest 9.8)",
                "    IDs: C-1, M-3",
                "  many 1: 3 advisories, 2 medium, 1 low (highest 5.5)",
                "    IDs: M-2, M-1, L-1",
            ]
        );
    }

    #[test]
    fn a_smaller_platform_prints_under_the_row_that_has_its_advisories() {
        let all = [("H-1", 8.0), ("H-2", 7.5), ("M-1", 5.0)];
        let groups = [
            group("ssl", X64, &all, &[]),
            group("ssl", ARM, &all, &[]),
            group("ssl", MUSL, &all[1..], &[]),
        ];
        let (x64, arm, musl) = (platform_name(X64), platform_name(ARM), platform_name(MUSL));
        assert_eq!(
            section(&groups, &[]),
            [
                "Affected bundled components".to_owned(),
                format!("  ssl 1 ({x64}, {arm}): 3 advisories, 2 high, 1 medium (highest 8)"),
                "    IDs: H-1, H-2, M-1".into(),
                format!("    {musl}: 2 of these advisories (highest 7.5), all but H-1"),
            ]
        );
        // Another flag is another result, so the row stands alone.
        let groups = [
            group("ssl", X64, &all, &[]),
            group("ssl", MUSL, &all[1..], &["build_configuration"]),
        ];
        let text = section(&groups, &[]).join("\n");
        assert!(!text.contains("of these advisories"), "{text}");
        assert!(
            text.contains("    Build configuration unverified."),
            "{text}"
        );
    }

    #[test]
    fn a_platform_with_no_advisory_makes_the_others_name_theirs() {
        let groups = [
            group("ssl", X64, &[("H-1", 8.0)], &[]),
            group("ssl", ARM, &[("H-1", 8.0)], &[]),
            group("zlib", X64, &[("M-1", 5.0)], &[]),
        ];
        let text = section(&groups, &[]);
        assert_eq!(
            text[1..3],
            [
                "  A row without platforms covers every checked platform.",
                "  ssl 1: 1 advisory, 1 high (highest 8)",
            ]
        );
        assert_eq!(
            text[4],
            format!(
                "  zlib 1 ({}): 1 advisory, 1 medium (highest 5)",
                platform_name(X64)
            )
        );
        // A checked platform without an affected component counts too.
        let text = section(&groups, &[coverage("other", MUSL, 0, json!([]))]).join("\n");
        assert!(!text.contains("every checked platform"), "{text}");
    }

    #[test]
    fn unchecked_vendor_patches_name_what_was_not_checked() {
        let ids = [("H-1", 8.0)];
        let flagged = |component| group(component, X64, &ids, &[PATCH_STATE]);
        let caveat = |groups: &[_], coverage: &[_]| {
            section(groups, coverage)
                .into_iter()
                .find(|line| line.contains("Vendor patches"))
        };
        assert_eq!(caveat(&[group("ssl", X64, &ids, &[])], &[]), None);
        assert_eq!(
            caveat(&[flagged("ssl"), flagged("zlib")], &[]).unwrap(),
            "  Vendor patches not checked."
        );
        let part = [
            coverage("ssl", X64, 1, json!([])),
            coverage("zlib", X64, 0, json!([])),
        ];
        assert_eq!(
            caveat(&[flagged("ssl"), flagged("zlib")], &part).unwrap(),
            "  Vendor patches not checked for ssl 1 (1 of 3 files)."
        );
        let groups = [flagged("ssl"), group("ssl", ARM, &ids, &[])];
        let platforms = [
            coverage("ssl", X64, 3, json!([])),
            coverage("ssl", ARM, 0, json!([])),
        ];
        assert_eq!(
            caveat(&groups, &platforms).unwrap(),
            format!(
                "  Vendor patches not checked for ssl 1 ({}).",
                platform_name(X64)
            )
        );
    }

    #[test]
    fn an_optional_feature_names_the_fewer_advisories() {
        let caveat = |optional: &[(&str, f64)], always: &[(&str, f64)]| {
            section(
                &[
                    group("ssl", X64, optional, &[OPTIONAL_FEATURE]),
                    group("ssl", X64, always, &[]),
                ],
                &[],
            )
            .into_iter()
            .find(|line| line.contains("optional feature"))
        };
        let (a, b, c) = (("A", 8.0), ("B", 8.0), ("C", 8.0));
        let rest = "an optional feature that may be disabled.";
        assert_eq!(
            caveat(&[a, b], &[]).unwrap(),
            format!("    Requires {rest}")
        );
        assert_eq!(
            caveat(&[a], &[b, c]).unwrap(),
            format!("    A requires {rest}")
        );
        assert_eq!(
            caveat(&[a, b], &[c]).unwrap(),
            format!("    All but C require {rest}")
        );
        // An advisory that one copy has without the feature does not need it.
        assert_eq!(caveat(&[a], &[a]), None);
    }

    #[test]
    fn an_origin_states_evidence_and_groups_equal_builds() {
        let build = |release: &str, architecture: &str| {
            json!({
                "evidence_kind": "verified_build", "distribution": "AlmaLinux",
                "package_name": "openssl-libs", "release": release, "stream": "AlmaLinux 8",
                "architecture": architecture
            })
        };
        let ids = [("H-1", 8.0)];
        let groups = [group("ssl", X64, &ids, &[]), group("ssl", ARM, &ids, &[])];
        let labels = |x64: Value, arm: Value| {
            let coverage = [coverage("ssl", X64, 0, x64), coverage("ssl", ARM, 0, arm)];
            section(&groups, &coverage)
                .into_iter()
                .filter(|line| line.contains("istribution") || line.contains("SBOM"))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            labels(
                json!([build("1-1", "x86_64"), build("1-2", "x86_64")]),
                json!([build("1-1", "aarch64"), build("1-2", "aarch64")])
            ),
            [
                "    Verified distribution builds: AlmaLinux 8 openssl-libs 1-1, 1-2 (x86_64, aarch64)"
            ]
        );
        assert_eq!(
            labels(json!([build("1-1", "x86_64")]), json!([])),
            [format!(
                "    {}: Verified distribution build: AlmaLinux 8 openssl-libs 1-1 (x86_64)",
                platform_name(X64)
            )]
        );
        let mut declared = build("1-1", "x86_64");
        declared["evidence_kind"] = json!("declared_sbom");
        declared["stream"] = json!(null);
        assert_eq!(
            labels(json!([declared]), json!([declared])),
            [
                "    The SBOM declares a member from AlmaLinux package openssl-libs 1-1. GitHits has not checked whether that package includes the fix."
            ]
        );
    }
}

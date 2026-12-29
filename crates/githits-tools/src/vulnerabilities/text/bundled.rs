//! Package decisions span components. Risk and upstream fixes belong to one installed version.
use super::super::project::{bundled_scores, severity_band, version_key};
use super::{
    VulnerabilityOutcome, VulnerabilitySyntax, VulnerabilityTextOptions, compact_coverage_gaps,
    format_advisory_ids, list, plural, prose, sanitize, verbose_coverage_gaps, wrap_indented,
};
use githits_api::{
    VulnerabilityAssessment, VulnerabilityBundledComponentScoreGroup as Score,
    VulnerabilityBundledGroup as Group, VulnerabilityCoverageGap,
    VulnerabilityUpgradeCandidate as Candidate, VulnerabilityUpgradeGap,
    VulnerabilityUpstreamRelease as Release,
};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub(super) const BUNDLED_COMPONENTS_HEADING: &str = "Affected bundled components";
const CHECKS_PENDING: &str =
    "GitHits has not finished checking newer package releases for these fixes.";

fn component_heading(identity: &str, count: u64) -> String {
    format!(
        "  {identity}: {count} {}",
        plural(count, "advisory", "advisories")
    )
}

fn upgrade_platform(glibc: Option<&str>) -> Option<String> {
    glibc.map(|glibc| format!("requires glibc {}+", sanitize(glibc)))
}

fn candidate_blocker(status: &str) -> Option<&'static str> {
    match status {
        "incompatible_platform" => Some("has no compatible build"),
        "checks_in_progress" => Some("checks in progress"),
        "unverified" => Some("unverified"),
        _ => None,
    }
}

fn candidate_verdict(status: &str) -> Option<&'static str> {
    match status {
        "verified" => Some("verified"),
        "conditional_platform" => Some("platform requirements apply"),
        "partial" => Some("partial fix"),
        "still_affected" => Some("still affected"),
        _ => None,
    }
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

/// Render one line per component using the distinct counts already computed by the API.
pub(in crate::vulnerabilities) fn batch_bundled_lines(
    name: &str,
    assessment: &VulnerabilityAssessment,
    verbose: bool,
    lookup: bool,
) -> Vec<String> {
    let mut lines = Vec::new();
    if !assessment.bundled_advisory_groups.is_empty() {
        lines.push(BUNDLED_COMPONENTS_HEADING.into());
    }
    for group in &assessment.bundled_advisory_groups {
        let identity = format!(
            "{} {}",
            prose(&group.component),
            list(&group.installed_versions)
        );
        let highest = group.component_severity_summary.highest_score;
        let severity = match (highest, severity_band(highest)) {
            (Some(score), Some(band)) => format!("highest {band} {score}"),
            (Some(score), None) => format!("highest {score}"),
            (None, _) => "severity unknown".into(),
        };
        lines.push(format!(
            "{} | {severity}",
            component_heading(&identity, group.advisory_count)
        ));
    }
    let Some(guidance) = &assessment.bundled_upgrade_guidance else {
        return lines;
    };
    let name = sanitize(name);
    if guidance.candidates.is_empty() {
        lines.push(match guidance.status.as_str() {
            "no_newer_stable_release" => format!("  Upgrade: no newer stable {name} release"),
            "checks_in_progress" => "  Upgrade: checks in progress".into(),
            _ => "  Upgrade: no verified replacement".into(),
        });
    } else if guidance.status == "checks_in_progress"
        && !guidance
            .candidates
            .iter()
            .any(|candidate| candidate.status == "checks_in_progress")
    {
        lines.push(format!("  {CHECKS_PENDING}"));
    }
    lines.extend(
        batch_gap_lines(&guidance.coverage_gaps, verbose, lookup)
            .into_iter()
            .map(|line| format!("  {line}")),
    );
    for candidate in &guidance.candidates {
        let status = candidate.status.as_str();
        let verdict = candidate_verdict(status).or_else(|| candidate_blocker(status));
        let fixed_names: HashSet<_> = if verdict.is_some() && status != "incompatible_platform" {
            candidate
                .components
                .iter()
                .filter(|component| component.fixes_component)
                .map(|component| component.component.as_str())
                .collect()
        } else {
            HashSet::new()
        };
        let (fixed, remaining): (Vec<_>, Vec<_>) = assessment
            .bundled_advisory_groups
            .iter()
            .map(|group| group.component.as_str())
            .partition(|component| fixed_names.contains(component));
        let total = fixed.len() + remaining.len();
        let partial = status == "partial";
        let mut detail = Vec::new();
        if !fixed.is_empty() || (partial && total > 0) {
            let mut fixes = format!(
                "fixes {} of {total} {}",
                fixed.len(),
                plural(total as u64, "component", "components")
            );
            if !remaining.is_empty() && remaining.len() < fixed.len() {
                let names = remaining
                    .iter()
                    .map(|name| prose(name))
                    .collect::<Vec<_>>()
                    .join(", ");
                fixes.push_str(&format!("; still affected or unresolved: {names}"));
            } else if !fixed.is_empty() && !remaining.is_empty() {
                let names = fixed
                    .iter()
                    .map(|name| prose(name))
                    .collect::<Vec<_>>()
                    .join(", ");
                fixes.push_str(&format!(": {names}"));
            }
            detail.push(fixes);
        }
        let qualification = if partial && total > 0 {
            if fixed.is_empty() {
                "some advisories fixed"
            } else if remaining.is_empty() {
                "other checks failed or incomplete"
            } else {
                ""
            }
        } else {
            verdict.unwrap_or("verdict unknown")
        };
        let platform = upgrade_platform(candidate.required_glibc_version.as_deref());
        match (status, qualification, platform) {
            ("conditional_platform", _, Some(platform)) | (_, "", Some(platform)) => {
                detail.push(platform);
            }
            (_, label, Some(platform)) => detail.push(format!("{label}, {platform}")),
            (_, "", None) => {}
            (_, label, None) => detail.push(label.into()),
        };
        lines.push(format!(
            "  Upgrade: {name} {} {}",
            sanitize(&candidate.version),
            detail.join(" | ")
        ));
        lines.extend(
            batch_gap_lines(&candidate.coverage_gaps, verbose, lookup)
                .into_iter()
                .map(|line| format!("    {line}")),
        );
    }
    lines
}

pub(super) struct Decision<'a> {
    pub(super) candidate: &'a Candidate,
    fixed: usize,
    pub(super) verified: bool,
    line: String,
}

pub(super) fn review_target<'a>(choices: &[Decision<'a>]) -> Option<&'a str> {
    let mut eligible = choices.iter().filter(|row| {
        row.fixed > 0
            && row.candidate.package_check == "non_affecting"
            && matches!(row.candidate.status.as_str(), "verified" | "partial")
            && row.candidate.required_glibc_version.is_none()
    });
    let first = eligible.next()?;
    eligible
        .next()
        .is_none()
        .then_some(first.candidate.version.as_str())
}

impl VulnerabilityOutcome {
    pub(super) fn decisions(&self) -> Vec<Decision<'_>> {
        let Some(guidance) = &self.guidance else {
            return vec![];
        };
        let mut installed = HashMap::<&str, HashSet<&str>>::new();
        for group in &self.bundled {
            installed
                .entry(&group.component)
                .or_default()
                .extend(group.advisory_ids.iter().map(String::as_str));
        }
        let ids = installed
            .values()
            .flatten()
            .copied()
            .collect::<HashSet<_>>();
        let mut choices = guidance
            .candidates
            .iter()
            .map(|candidate| decision(candidate, &self.package.name, &installed, &ids))
            .collect::<Vec<_>>();
        if choices.iter().any(|row| row.fixed > 0) {
            choices.retain(|row| row.fixed > 0 || row.candidate.status == "checks_in_progress");
        }
        choices
    }

    pub(super) fn compact_bundled(
        &self,
        options: VulnerabilityTextOptions,
        choices: &[Decision<'_>],
    ) -> String {
        let platforms = unique(self.bundled.iter().map(|g| g.platform.as_str()));
        let mut heading = String::from(BUNDLED_COMPONENTS_HEADING);
        if let [shared] = platforms.as_slice() {
            heading.push_str(&format!(" ({})", platform(shared)));
        }
        let mut lines = vec![heading];
        lines.extend(choices.iter().map(|choice| choice.line.clone()));
        let mut summaries = Vec::new();
        let components = unique(self.bundled.iter().map(|group| group.component.as_str()));
        let mut unchecked = Vec::new();
        let mut no_fix = false;
        let gaps = self
            .guidance
            .iter()
            .flat_map(|g| &g.coverage_gaps)
            .collect::<Vec<_>>();
        let gap_ids = gaps
            .iter()
            .flat_map(|g| {
                g.advisory_id
                    .iter()
                    .chain(g.sample_advisory_ids.iter().flatten())
            })
            .collect::<HashSet<_>>();
        for component in &components {
            let groups = self
                .bundled
                .iter()
                .filter(|g| g.component == *component)
                .collect::<Vec<_>>();
            if groups.iter().any(|g| flag(g, "downstream_patch_state")) {
                unchecked.push(prose(component));
            }
            let mut releases = self
                .guidance
                .iter()
                .flat_map(|g| &g.upstream_releases)
                .filter(|r| {
                    r.component == *component
                        && r.advisory_ids
                            .iter()
                            .any(|id| groups.iter().any(|g| g.advisory_ids.contains(id)))
                })
                .collect::<Vec<_>>();
            releases.sort_by_cached_key(|r| {
                (
                    r.fixed_release.is_none(),
                    r.fixed_release.as_deref().map(version_key),
                )
            });
            let boundary = releases.first().filter(|first| {
                choices.is_empty()
                    && releases.iter().all(|r| {
                        r.fixed_release.is_none() && r.newest_release == first.newest_release
                    })
                    && groups.iter().flat_map(|g| &g.advisory_ids).all(|id| {
                        !gap_ids.contains(id)
                            && releases.iter().any(|r| r.advisory_ids.contains(id))
                    })
            });
            if let Some(first) = boundary {
                lines.push(format!(
                    "  No fix yet: {} has none through {}",
                    prose(component),
                    sanitize(&first.newest_release)
                ));
                no_fix = true;
            }
            if boundary.is_some() || choices.iter().any(|c| c.verified) {
                releases.clear();
            }
            for version in unique(groups.iter().map(|g| g.component_version.as_str())) {
                let rows = groups
                    .iter()
                    .copied()
                    .filter(|g| g.component_version == version)
                    .collect::<Vec<_>>();
                summaries.extend(summary(&rows, platforms.len() == 1, &releases, &gap_ids));
            }
        }
        if !no_fix
            && choices.is_empty()
            && self
                .guidance
                .as_ref()
                .is_some_and(|g| g.status == "no_newer_stable_release")
        {
            lines.push(format!(
                "  Upgrade: no newer stable {} release",
                sanitize(&self.package.name)
            ));
        }
        lines.extend(summaries);
        let mut package_gap = false;
        for gap in gaps {
            let message = match gap.reason.as_str() {
                "artifact_reader_refresh_pending" => {
                    "GitHits still needs to recheck the files shipped in this package version."
                }
                "upgrade_catalog_unavailable" => {
                    "GitHits could not check which newer versions of this package are available."
                }
                _ => continue,
            };
            lines.push(format!("  {message}"));
            package_gap = true;
            break;
        }
        if !package_gap
            && self
                .guidance
                .as_ref()
                .is_some_and(|g| g.status == "checks_in_progress")
            && !choices
                .iter()
                .any(|c| c.candidate.status == "checks_in_progress")
        {
            lines.push(format!("  {CHECKS_PENDING}"));
        }
        let vendor = if unchecked.is_empty() {
            String::new()
        } else if unchecked.len() == components.len() {
            "Vendor patches not checked. ".into()
        } else {
            format!("Vendor patches not checked for {}. ", unchecked.join(", "))
        };
        let flag = match options.syntax {
            VulnerabilitySyntax::Cli => "--verbose",
            VulnerabilitySyntax::Mcp => "verbose=true",
        };
        lines.push(format!("{vendor}Use {flag} for files and evidence."));
        lines
            .iter()
            .map(|line| wrap_indented(line, options.width))
            .collect::<Vec<_>>()
            .join("\n")
    }
}

fn decision<'a>(
    candidate: &'a Candidate,
    name: &str,
    installed: &HashMap<&str, HashSet<&str>>,
    ids: &HashSet<&str>,
) -> Decision<'a> {
    let prefix = format!(
        "  Upgrade: {} {}",
        sanitize(name),
        sanitize(&candidate.version)
    );
    let platform = upgrade_platform(candidate.required_glibc_version.as_deref())
        .map_or_else(String::new, |platform| format!(", {platform}"));
    let blocked = |reason: &str| Decision {
        candidate,
        fixed: 0,
        verified: false,
        line: format!("{prefix} {reason}{platform}"),
    };
    if let Some(reason) = candidate_blocker(&candidate.status) {
        return blocked(reason);
    }
    if candidate_verdict(&candidate.status).is_none() {
        return blocked("verdict unknown");
    }
    let mut remaining = HashSet::new();
    let mut unresolved = HashSet::new();
    let mut added = HashSet::new();
    for (component, current) in installed {
        let Some(row) = candidate
            .components
            .iter()
            .find(|r| r.component == *component)
        else {
            return blocked("comparison incomplete");
        };
        let open = row
            .remaining_advisory_ids
            .iter()
            .chain(&row.unresolved_advisory_ids)
            .map(String::as_str)
            .collect::<HashSet<_>>();
        if !open.is_subset(current)
            || row.cleared_advisory_count != (current.len() - open.len()) as u64
        {
            return blocked("comparison incomplete");
        }
        remaining.extend(&row.remaining_advisory_ids);
        unresolved.extend(&row.unresolved_advisory_ids);
    }
    // A finding new to this component may already be installed in another.
    for row in &candidate.components {
        for id in &row.introduced_advisory_ids {
            if ids.contains(id.as_str()) {
                remaining.insert(id);
            } else {
                added.insert(id);
            }
        }
        unresolved.extend(
            row.unresolved_candidate_advisory_ids
                .iter()
                .filter(|id| ids.contains(id.as_str())),
        );
    }
    let unknown = unresolved.difference(&remaining).count();
    let fixed = ids.len() - remaining.len() - unknown;
    let mut details = Vec::<String>::new();
    if fixed == 0 && !remaining.is_empty() {
        details.push(format!(
            "{} still {}",
            remaining.len(),
            plural(remaining.len() as u64, "applies", "apply")
        ));
    }
    if fixed == 0 && !added.is_empty() {
        details.push(format!("{} new", added.len()));
    }
    if unknown > 0 {
        details.push(format!("{unknown} unresolved"));
    }
    if fixed > 0 && !added.is_empty() {
        details.push(format!("{} new", added.len()));
    }
    match candidate.package_check.as_str() {
        "affected" => details.push("package itself affected".into()),
        "non_affecting" => {
            if candidate.status == "still_affected" && remaining.is_empty() && added.is_empty() {
                details.push("still affected".into());
            }
            if candidate.status == "partial" && fixed == ids.len() && added.is_empty() {
                details.push("other checks failed or incomplete".into());
            }
        }
        _ => details.push("package check incomplete".into()),
    }
    if candidate.status == "conditional_platform" && platform.is_empty() {
        details.push("platform requirements apply".into());
    }
    let bundle = match candidate.components.as_slice() {
        [row] if fixed > 0 && !row.candidate_versions.is_empty() => format!(
            " ({} {})",
            prose(&row.component),
            super::list(&row.candidate_versions)
        ),
        _ => String::new(),
    };
    let verdict = if fixed > 0 {
        format!("fixes {fixed} of {}", ids.len())
    } else if !remaining.is_empty() || !added.is_empty() {
        "does not help".into()
    } else {
        "no confirmed fixes".into()
    };
    let note = if details.is_empty() {
        String::new()
    } else {
        format!(" ({})", details.join(", "))
    };
    Decision {
        candidate,
        fixed,
        verified: candidate.status == "verified" && fixed == ids.len() && details.is_empty(),
        line: format!("{prefix}{bundle} {verdict}{note}{platform}"),
    }
}

pub(super) fn unique<'a>(values: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    values.filter(|value| seen.insert(*value)).collect()
}

fn flag(group: &Group, flag: &str) -> bool {
    group.uncertainty_flags.iter().flatten().any(|f| f == flag)
}

fn platform(value: &str) -> String {
    if value == "linux-x64" {
        "Linux x64".into()
    } else {
        sanitize(value)
    }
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
    let scores: HashMap<_, _> = bundled_scores(group).collect();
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
    rows: &[&Group],
    shared: bool,
    releases: &[&Release],
    gaps: &HashSet<&String>,
) -> Vec<String> {
    let first = rows[0];
    let mut ranked = rows
        .iter()
        .flat_map(|group| bundled_scores(group))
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
            unique(rows.iter().map(|g| g.platform.as_str()))
                .into_iter()
                .map(platform)
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    let count = ids.len() as u64;
    let identity = format!(
        "{} {}{platforms}",
        prose(&first.component),
        sanitize(&first.component_version)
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
            .flat_map(|g| g.uncertainty_flags.iter().flatten().map(String::as_str)),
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
    guidance: &githits_api::VulnerabilityUpgradeGuidance,
    component: &str,
    name: &str,
    groups: &[Group],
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
    if guidance.status == "no_newer_stable_release" {
        lines.push(format!(
            "    Upgrade: no newer stable {} release",
            sanitize(name)
        ));
    } else {
        lines.extend(
            guidance
                .candidates
                .iter()
                .map(|candidate| component_upgrade(candidate, component, name)),
        );
    }
    lines
}

fn component_upgrade(candidate: &Candidate, component: &str, name: &str) -> String {
    let prefix = format!(
        "    Upgrade: {} {}",
        sanitize(name),
        sanitize(&candidate.version)
    );
    let platform = upgrade_platform(candidate.required_glibc_version.as_deref())
        .map_or_else(String::new, |platform| format!(", {platform}"));
    if let Some(reason) = candidate_blocker(&candidate.status) {
        let platform = if candidate.status == "incompatible_platform" {
            ""
        } else {
            &platform
        };
        return format!("{prefix} {reason}{platform}");
    }
    if candidate_verdict(&candidate.status).is_none() {
        return format!("{prefix} verdict unknown{platform}");
    }
    let row = candidate
        .components
        .iter()
        .find(|r| r.component == component);
    let known = row.map_or(0, |r| r.remaining_advisory_ids.len());
    let unknown = row.map_or(0, |r| r.unresolved_advisory_ids.len());
    let added = row.map_or(0, |r| r.introduced_advisory_ids.len());
    let mut details = Vec::<String>::new();
    let verdict = if candidate.status == "still_affected" {
        if known > 0 {
            details.push(format!(
                "{known} still {}",
                plural(known as u64, "applies", "apply")
            ));
        }
        if added > 0 {
            details.push(format!("{added} new"));
        }
        if unknown > 0 {
            details.push(format!("{unknown} unresolved"));
        }
        if known + added > 0 {
            "does not help".into()
        } else {
            format!("still affected, {} fixes unverified", prose(component))
        }
    } else if let Some(row) = row
        && (row.cleared_advisory_count > 0 || known + unknown > 0)
    {
        let fixed = row.cleared_advisory_count;
        let total = fixed + known as u64 + unknown as u64;
        if unknown > 0 {
            details.push(format!("{unknown} unresolved"));
        }
        if added > 0 {
            details.push(format!(
                "{added} new {}",
                plural(added as u64, "advisory", "advisories")
            ));
        }
        if candidate.status == "partial" && fixed == total && added == 0 {
            details.push("other checks failed or incomplete".into());
        }
        if candidate.status == "conditional_platform" && platform.is_empty() {
            details.push("platform requirements apply".into());
        }
        let bundle = if row.candidate_versions.is_empty() {
            String::new()
        } else {
            format!(
                "bundles {} {}, ",
                prose(component),
                super::list(&row.candidate_versions)
            )
        };
        format!("{bundle}fixes {fixed} of {total}")
    } else {
        format!("has no {} comparison", prose(component))
    };
    let notes = if details.is_empty() {
        String::new()
    } else {
        format!(" ({})", details.join(", "))
    };
    format!("{prefix} {verdict}{notes}{platform}")
}

pub(super) fn guidance_notes(
    guidance: &githits_api::VulnerabilityUpgradeGuidance,
    groups: &[Group],
) -> Vec<String> {
    let mut lines = Vec::new();
    for gap in guidance
        .coverage_gaps
        .iter()
        .filter(|gap| gap_owner(gap, groups).is_none())
    {
        lines.push(format!("  {}", gap_detail(gap, true)));
    }
    if guidance.status == "checks_in_progress"
        && !guidance
            .candidates
            .iter()
            .any(|row| row.status == "checks_in_progress")
        && !guidance
            .coverage_gaps
            .iter()
            .any(|gap| gap.advisory_id.is_none() && gap.advisory_count.is_none())
    {
        lines.push(format!("  {CHECKS_PENDING}"));
    }
    if !guidance.upstream_releases.is_empty() && guidance.candidates.is_empty() {
        lines.push(
            "    An upstream fix helps only once this package ships a build that includes it."
                .into(),
        );
    }
    lines
}

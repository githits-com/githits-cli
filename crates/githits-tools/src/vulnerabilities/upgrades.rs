//! What each suggested upgrade does for the installed bundled advisories.
//! Single reports and batches state it in the same words.
use super::text::{plural, prose};
use crate::sanitize;
use githits_api::{
    VulnerabilityBundledComponentSeverity, VulnerabilityBundledGroup, VulnerabilityPlatformGroup,
    VulnerabilityUpgradeCandidate as Candidate, VulnerabilityUpgradeComparison,
    VulnerabilityUpgradeGuidance as Guidance,
};
use std::collections::HashSet;

const CHECKS_PENDING: &str =
    "GitHits has not finished checking newer package releases for these fixes.";

/// One affected component version on one platform, from either report.
pub(super) struct Installed<'a> {
    pub component: &'a str,
    pub version: &'a str,
    pub platform: &'a str,
    pub flags: &'a [String],
    pub ids: &'a [String],
    pub severity: &'a VulnerabilityBundledComponentSeverity,
}

impl<'a> From<&'a VulnerabilityBundledGroup> for Installed<'a> {
    fn from(group: &'a VulnerabilityBundledGroup) -> Self {
        Self {
            component: &group.component,
            version: &group.component_version,
            platform: &group.platform,
            flags: group.uncertainty_flags.as_deref().unwrap_or_default(),
            ids: &group.advisory_ids,
            severity: &group.component_severity,
        }
    }
}

impl<'a> From<&'a VulnerabilityPlatformGroup> for Installed<'a> {
    fn from(group: &'a VulnerabilityPlatformGroup) -> Self {
        Self {
            component: &group.component,
            version: &group.component_version,
            platform: &group.platform,
            flags: &group.uncertainty_flags,
            ids: &group.advisory_ids,
            severity: &group.component_severity,
        }
    }
}

/// A platform as text names it.
pub(super) fn platform_name(platform: &str) -> String {
    match platform {
        "any" => "any platform".into(),
        "linux-x64" => "Linux x64".into(),
        "windows-x64" => "Windows x64".into(),
        other => sanitize(other),
    }
}

pub(super) fn distinct<T: PartialEq>(items: impl IntoIterator<Item = T>) -> Vec<T> {
    let mut seen = Vec::new();
    for item in items {
        if !seen.contains(&item) {
            seen.push(item);
        }
    }
    seen
}

/// The distinct advisories of each component, in order of first appearance.
type Advisories<'a> = Vec<(&'a str, HashSet<&'a str>)>;

pub(super) fn advisories_by_component<'a>(
    groups: impl IntoIterator<Item = &'a Installed<'a>>,
) -> Advisories<'a> {
    let mut installed: Advisories<'a> = Vec::new();
    for group in groups {
        let ids = group.ids.iter().map(String::as_str);
        match installed
            .iter_mut()
            .find(|(name, _)| *name == group.component)
        {
            Some((_, known)) => known.extend(ids),
            None => installed.push((group.component, ids.collect())),
        }
    }
    installed
}

/// One library's row in a comparison.
#[derive(Clone)]
struct Row<'a> {
    component: &'a str,
    candidate_versions: Vec<&'a str>,
    cleared: usize,
    remaining: Vec<&'a str>,
    unresolved: Vec<&'a str>,
    introduced: Vec<&'a str>,
    unresolved_candidate: Vec<&'a str>,
}

impl<'a> From<&'a VulnerabilityUpgradeComparison> for Row<'a> {
    fn from(row: &'a VulnerabilityUpgradeComparison) -> Self {
        fn ids(list: &[String]) -> Vec<&str> {
            distinct(list.iter().map(String::as_str))
        }
        Self {
            component: &row.component,
            candidate_versions: ids(&row.candidate_versions),
            cleared: row.cleared_advisory_count as usize,
            remaining: ids(&row.remaining_advisory_ids),
            unresolved: ids(&row.unresolved_advisory_ids),
            introduced: ids(&row.introduced_advisory_ids),
            unresolved_candidate: ids(&row.unresolved_candidate_advisory_ids),
        }
    }
}

/// One suggested upgrade as the report compares it.
struct View<'a> {
    version: &'a str,
    status: &'a str,
    package_check: &'a str,
    glibc: Option<&'a str>,
    rows: Vec<Row<'a>>,
    /// The components the backend says the upgrade fixes. Clearing every
    /// installed advisory is not enough: the upgrade can add others. This holds
    /// while other checks run, so it does not depend on the comparison.
    fixes: HashSet<&'a str>,
}

impl<'a> View<'a> {
    fn new(candidate: &'a Candidate) -> Self {
        Self {
            version: &candidate.version,
            status: &candidate.status,
            package_check: &candidate.package_check,
            glibc: candidate.required_glibc_version.as_deref(),
            rows: candidate.components.iter().map(Row::from).collect(),
            fixes: candidate
                .components
                .iter()
                .filter(|row| row.fixes_component == Some(true) && installable(&candidate.status))
                .map(|row| row.component.as_str())
                .collect(),
        }
    }

    /// The libc the upgrade's wheel needs; empty when it needs no newer one.
    fn floor(&self) -> String {
        self.glibc.map_or_else(String::new, |version| {
            format!("requires glibc {}+", sanitize(version))
        })
    }
}

fn blocker(status: &str) -> Option<&'static str> {
    match status {
        "verified" | "conditional_platform" | "partial" | "still_affected" => None,
        "incompatible_platform" => Some("has no compatible build"),
        "checks_in_progress" => Some("checks in progress"),
        "unverified" => Some("unverified"),
        _ => Some("verdict unknown"),
    }
}

/// Whether the status is a known one of an upgrade that has a compatible build.
fn installable(status: &str) -> bool {
    matches!(
        status,
        "verified"
            | "conditional_platform"
            | "partial"
            | "still_affected"
            | "checks_in_progress"
            | "unverified"
    )
}

/// How many of the `total` installed advisories the upgrade may or may not
/// fix. The upgrade can have undecided advisories of its own, so this does not
/// call these undecided.
fn unknown_outcome(count: usize, total: usize) -> String {
    match (count, total) {
        (_, 1) => "outcome unknown".into(),
        (count, total) if count == total => format!("outcome unknown for all {total}"),
        _ => format!("outcome unknown for {count} of the {total}"),
    }
}

fn note(parts: &[String]) -> String {
    if parts.is_empty() {
        String::new()
    } else {
        format!(" ({})", parts.join(", "))
    }
}

/// One suggested upgrade against the installed advisories. It clears an
/// advisory only when it clears every affected copy.
struct Comparison<'a> {
    version: String,
    floor: String,
    /// Why there is no comparison, if there is none.
    blocker: Option<&'static str>,
    total: usize,
    fixed: usize,
    remaining: HashSet<&'a str>,
    unresolved: HashSet<&'a str>,
    /// Confirmed advisories that no installed component has.
    added: Vec<&'a str>,
    verified: bool,
    bundle: String,
    /// Every qualification, for a row of evidence.
    details: Vec<String>,
    /// Those the sentence does not state as counts.
    remarks: Vec<String>,
}

fn compare<'a>(installed: &Advisories<'a>, view: &View<'a>, direct: bool) -> Comparison<'a> {
    let ids: HashSet<_> = installed.iter().flat_map(|(_, ids)| ids).copied().collect();
    let introduced = || {
        view.rows
            .iter()
            .flat_map(|row| row.introduced.iter().copied())
    };
    let mut result = Comparison {
        version: sanitize(view.version),
        floor: view.floor(),
        blocker: blocker(view.status),
        total: ids.len(),
        fixed: 0,
        remaining: HashSet::new(),
        unresolved: HashSet::new(),
        added: distinct(introduced().filter(|id| !ids.contains(id))),
        verified: false,
        bundle: String::new(),
        details: Vec::new(),
        remarks: Vec::new(),
    };
    if result.blocker.is_some() {
        return result;
    }
    let (mut remaining, mut unresolved) = (HashSet::new(), HashSet::new());
    for (component, current) in installed {
        let row = view.rows.iter().find(|row| row.component == *component);
        let consistent = row.filter(|row| {
            let open: HashSet<_> = row
                .remaining
                .iter()
                .chain(&row.unresolved)
                .copied()
                .collect();
            open.is_subset(current) && row.cleared + open.len() == current.len()
        });
        let Some(row) = consistent else {
            result.blocker = Some("comparison incomplete");
            return result;
        };
        remaining.extend(&row.remaining);
        unresolved.extend(&row.unresolved);
    }
    // An advisory new to one component can be installed in another.
    remaining.extend(introduced().filter(|id| ids.contains(id)));
    unresolved.extend(
        view.rows
            .iter()
            .flat_map(|row| &row.unresolved_candidate)
            .filter(|id| ids.contains(*id)),
    );
    unresolved.retain(|id| !remaining.contains(id));
    let total = ids.len();
    let fixed = total - remaining.len() - unresolved.len();
    let (left, added) = (remaining.len(), result.added.len());
    if let ([row], 1) = (view.rows.as_slice(), installed.len())
        && fixed > 0
        && !row.candidate_versions.is_empty()
    {
        let versions: Vec<_> = row.candidate_versions.iter().map(|v| sanitize(v)).collect();
        result.bundle = format!(" ({} {})", prose(row.component), versions.join(", "));
    }
    let new = (added > 0).then(|| format!("{added} new"));
    if fixed == 0 {
        if left > 0 {
            let verb = plural(left as u64, "applies", "apply");
            result.details.push(format!("{left} still {verb}"));
        }
        result.details.extend(new.clone());
    }
    let mut notes = Vec::new();
    if !unresolved.is_empty() {
        notes.push(unknown_outcome(unresolved.len(), total));
    }
    let after_new = notes.len();
    match view.package_check {
        "affected" => notes.push("package itself affected".into()),
        "non_affecting" if view.status == "still_affected" && left + added == 0 => {
            notes.push("still affected".into());
        }
        "non_affecting" if view.status == "partial" && fixed == total && added == 0 => {
            notes.push("other checks failed or incomplete".into());
        }
        "non_affecting" => {}
        _ => notes.push("package check incomplete".into()),
    }
    if view.status == "conditional_platform" && result.floor.is_empty() {
        notes.push("platform requirements apply".into());
    }
    result.details.extend(notes[..after_new].iter().cloned());
    if fixed > 0 {
        result.details.extend(new);
    }
    result.details.extend(notes[after_new..].iter().cloned());
    result.verified = view.status == "verified" && fixed == total && result.details.is_empty();
    if direct && view.package_check == "non_affecting" {
        result.remarks.push("package itself not affected".into());
    }
    if result.verified {
        result.remarks.push("verified".into());
    }
    result.remarks.extend(notes);
    result.fixed = fixed;
    result.remaining = remaining;
    result.unresolved = unresolved;
    result
}

impl Comparison<'_> {
    /// Known to leave or add confirmed advisories and to fix none.
    fn worse(&self) -> bool {
        self.blocker.is_none()
            && self.fixed == 0
            && !(self.remaining.is_empty() && self.added.is_empty())
    }

    fn floor_suffix(&self) -> String {
        if self.floor.is_empty() {
            String::new()
        } else {
            format!(", {}", self.floor)
        }
    }

    /// The verdict as a row of evidence.
    fn line(&self, name: &str) -> String {
        let verdict = match self.blocker {
            Some(reason) => format!(" {reason}"),
            None => {
                let verdict = if self.fixed > 0 {
                    format!("fixes {} of {}", self.fixed, self.total)
                } else if self.worse() {
                    "does not help".into()
                } else {
                    "no confirmed fixes".into()
                };
                format!("{} {verdict}{}", self.bundle, note(&self.details))
            }
        };
        format!(
            "  Upgrade: {} {}{verdict}{}",
            sanitize(name),
            self.version,
            self.floor_suffix()
        )
    }

    /// The verdict in the report's upgrade sentence; `noun` follows the count fixed.
    fn phrase(&self, noun: &str) -> String {
        let floor = self.floor_suffix();
        let version = &self.version;
        if let Some(reason) = self.blocker {
            let reason = match reason {
                "checks in progress" => "is still being checked",
                "unverified" => "is unverified",
                "comparison incomplete" => "could not be compared",
                "verdict unknown" => "has an unknown verdict",
                other => other,
            };
            return format!("{version} {reason}{floor}");
        }
        let added = self.added.len();
        let result = if self.fixed == 0 {
            let outcome: Vec<_> = [("leaves", self.remaining.len()), ("adds", added)]
                .into_iter()
                .filter(|(_, count)| *count > 0)
                .map(|(verb, count)| format!("{verb} {count}"))
                .collect();
            if outcome.is_empty() {
                "has no confirmed fixes".into()
            } else {
                outcome.join(" and ")
            }
        } else {
            let count = if self.fixed < self.total {
                format!("{} of {}", self.fixed, self.total)
            } else {
                match self.fixed {
                    1 if noun.is_empty() => "it".into(),
                    1 => "the".into(),
                    2 => "both".into(),
                    total => format!("all {total}"),
                }
            };
            let adds = if added > 0 {
                format!(" and adds {added}")
            } else {
                String::new()
            };
            format!("fixes {count}{noun}{adds}")
        };
        format!(
            "{version}{} {result}{}{floor}",
            self.bundle,
            note(&self.remarks)
        )
    }
}

/// The upgrade outcome of a report's bundled advisories, for its opening.
#[derive(Default)]
pub(super) struct Outcome<'a> {
    pub sentence: String,
    /// Some upgrade is verified to fix every bundled advisory.
    pub verified: bool,
    /// The one upgrade worth a review, if exactly one is.
    pub review_target: Option<&'a str>,
}

impl Outcome<'_> {
    /// The verified versions the sentence names.
    pub fn stated<'g>(&self, guidance: Option<&'g Guidance>) -> Vec<&'g str> {
        guidance
            .iter()
            .flat_map(|guidance| &guidance.candidates)
            .filter(|candidate| candidate.status == "verified")
            .map(|candidate| candidate.version.as_str())
            .collect()
    }
}

/// `direct` tells whether the package itself is affected.
pub(super) fn outcome<'a>(
    name: &str,
    groups: &'a [Installed<'a>],
    guidance: Option<&'a Guidance>,
    direct: bool,
) -> Option<Outcome<'a>> {
    let guidance = guidance.filter(|_| !groups.is_empty())?;
    let installed = advisories_by_component(groups);
    let views: Vec<_> = guidance.candidates.iter().map(View::new).collect();
    let comparisons: Vec<_> = views
        .iter()
        .map(|view| compare(&installed, view, direct))
        .collect();
    Some(Outcome {
        sentence: upgrade_sentence(
            name,
            &guidance.status,
            &comparisons,
            direct,
            pending_check(guidance),
        ),
        verified: comparisons.iter().any(|row| row.verified),
        review_target: only(
            views
                .iter()
                .zip(&comparisons)
                .filter(|(view, row)| reviewable(view, row))
                .map(|(view, _)| view.version),
        ),
    })
}

fn reviewable(view: &View<'_>, row: &Comparison<'_>) -> bool {
    row.fixed > 0
        && row.floor.is_empty()
        && view.package_check == "non_affecting"
        && matches!(view.status, "verified" | "partial")
}

fn only<T>(mut items: impl Iterator<Item = T>) -> Option<T> {
    let first = items.next()?;
    items.next().is_none().then_some(first)
}

/// Why GitHits can offer no upgrade yet, or not every one.
fn pending_check(guidance: &Guidance) -> Option<&'static str> {
    let check = guidance
        .coverage_gaps
        .iter()
        .find_map(|gap| match gap.reason.as_str() {
            "artifact_reader_refresh_pending" => {
                Some("GitHits still needs to recheck the files shipped in this package version.")
            }
            "upgrade_catalog_unavailable" => {
                Some("GitHits could not check which newer versions of this package are available.")
            }
            _ => None,
        });
    let running = guidance.status == "checks_in_progress"
        && !guidance
            .candidates
            .iter()
            .any(|candidate| candidate.status == "checks_in_progress");
    check.or(running.then_some(CHECKS_PENDING))
}

/// Upgrades that fix something come first.
fn upgrade_sentence(
    name: &str,
    status: &str,
    choices: &[Comparison<'_>],
    direct: bool,
    pending: Option<&str>,
) -> String {
    // "Them" would be ambiguous after the package's own advisories.
    let them = if direct {
        "the bundled advisories"
    } else {
        "them"
    };
    if choices.is_empty() {
        if status == "no_newer_stable_release" {
            return format!(
                "No upgrade is available: there is no newer stable {} release.",
                sanitize(name)
            );
        }
        return pending.map_or_else(
            || format!("No upgrade is confirmed to fix {them}."),
            str::to_owned,
        );
    }
    let (helpful, others): (Vec<_>, Vec<_>) = choices.iter().partition(|choice| choice.fixed > 0);
    let phrases: Vec<_> = helpful
        .iter()
        .chain(&others)
        .enumerate()
        .map(|(index, choice)| {
            let total = choice.total;
            let noun = match (index, total) {
                (0, 1) if !helpful.is_empty() => " bundled advisory",
                (0, _) if !helpful.is_empty() => " bundled advisories",
                _ => "",
            };
            choice.phrase(noun)
        })
        .collect();
    let phrases = phrases.join("; ");
    let lead = if !helpful.is_empty() {
        format!("Upgrade to {phrases}.")
    } else if status == "no_verified_replacement" && choices.iter().all(|choice| choice.worse()) {
        format!("No upgrade fixes {them}: {phrases}.")
    } else {
        format!("No upgrade is confirmed to fix {them}: {phrases}.")
    };
    pending.map_or_else(|| lead.clone(), |pending| format!("{lead} {pending}"))
}

/// One row per suggested upgrade and result for a verbose batch, which also
/// names the components each upgrade fixes.
pub(super) fn batch_rows(name: &str, groups: &[Installed<'_>], guidance: &Guidance) -> Vec<String> {
    let installed = advisories_by_component(groups);
    guidance
        .candidates
        .iter()
        .map(|candidate| {
            let view = View::new(candidate);
            let result = compare(&installed, &view, false);
            let mut parts = vec![result.line(name)];
            let (fixed, left): (Vec<_>, Vec<_>) = installed
                .iter()
                .partition(|(name, _)| view.fixes.contains(name));
            let names = |rows: &[&(&str, HashSet<&str>)]| {
                rows.iter()
                    .map(|(name, _)| prose(name))
                    .collect::<Vec<_>>()
                    .join(", ")
            };
            if !fixed.is_empty() {
                let total = installed.len();
                let noun = plural(total as u64, "component", "components");
                let which = if left.is_empty() {
                    String::new()
                } else if left.len() < fixed.len() {
                    format!("; still affected or undecided: {}", names(&left))
                } else {
                    format!(": {}", names(&fixed))
                };
                parts.push(format!("fixes {} of {total} {noun}{which}", fixed.len()));
            }
            if result.verified {
                parts.push("verified".into());
            }
            parts.join(" | ")
        })
        .collect()
}

/// What each suggested upgrade does for one component of a verbose report.
pub(super) fn component_rows(
    name: &str,
    component: &str,
    groups: &[Installed<'_>],
    guidance: &Guidance,
) -> Vec<String> {
    let installed = advisories_by_component(groups);
    guidance
        .candidates
        .iter()
        .map(|candidate| {
            format!(
                "    Upgrade: {} {}",
                sanitize(name),
                component_verdict(component, &installed, &View::new(candidate))
            )
        })
        .collect()
}

impl Comparison<'_> {
    fn cleared(&self, ids: &HashSet<&str>) -> usize {
        ids.iter()
            .filter(|id| !self.remaining.contains(*id) && !self.unresolved.contains(*id))
            .count()
    }
}

/// A component's share of the comparison, so that it agrees with the opening.
fn component_verdict<'a>(component: &str, installed: &Advisories<'a>, view: &View<'a>) -> String {
    let result = compare(installed, view, false);
    let version = &result.version;
    let floor = result.floor_suffix();
    if let Some(reason) = result.blocker {
        let floor = if view.status == "incompatible_platform" {
            ""
        } else {
            &floor
        };
        return format!("{version} {reason}{floor}");
    }
    let name = prose(component);
    let row = view.rows.iter().find(|row| row.component == component);
    let ids = installed.iter().find(|(known, _)| *known == component);
    let (Some(row), Some((_, ids))) = (row, ids) else {
        return format!("{version} has no {name} comparison{floor}");
    };
    let total = ids.len();
    let fixed = result.cleared(ids);
    let remaining = ids
        .iter()
        .filter(|id| result.remaining.contains(*id))
        .count();
    let unknown = total - fixed - remaining;
    let added = row
        .introduced
        .iter()
        .filter(|id| result.added.contains(id))
        .count();
    let mut details = Vec::new();
    // The opening counts what an upgrade fixes even if others remain.
    if view.status == "still_affected" && fixed == 0 {
        if remaining > 0 {
            let verb = plural(remaining as u64, "applies", "apply");
            details.push(format!("{remaining} still {verb}"));
        }
        if added > 0 {
            details.push(format!("{added} new"));
        }
        if unknown > 0 {
            details.push(unknown_outcome(unknown, total));
        }
        let verdict = if remaining + added > 0 {
            "does not help".into()
        } else {
            format!("still affected, {name} fixes unverified")
        };
        return format!("{version} {verdict}{}{floor}", note(&details));
    }
    if unknown > 0 {
        details.push(unknown_outcome(unknown, total));
    }
    if added > 0 {
        let noun = plural(added as u64, "advisory", "advisories");
        details.push(format!("{added} new {noun}"));
    }
    if view.status == "partial" && fixed == total && added == 0 {
        details.push("other checks failed or incomplete".into());
    }
    if view.status == "conditional_platform" && floor.is_empty() {
        details.push("platform requirements apply".into());
    }
    let bundles = if row.candidate_versions.is_empty() {
        String::new()
    } else {
        let versions: Vec<_> = row.candidate_versions.iter().map(|v| sanitize(v)).collect();
        format!(" bundles {name} {},", versions.join(", "))
    };
    format!(
        "{version}{bundles} fixes {fixed} of {total}{}{floor}",
        note(&details)
    )
}

/// The TypeScript cases, so that both clients say the same.
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn letters(ids: &str) -> Vec<String> {
        ids.chars().map(String::from).collect()
    }

    fn group(component: &str, ids: &str) -> VulnerabilityPlatformGroup {
        serde_json::from_value(json!({
            "component": component, "component_version": "1", "platform": "linux-x64",
            "uncertainty_flags": [], "advisory_count": ids.len(), "advisory_ids": letters(ids),
            "component_severity": {"highest_score": null, "scores": []}
        }))
        .unwrap()
    }

    fn row(cleared: usize, remaining: &str, added: &str, unresolved: &str) -> Value {
        json!({
            "component": "OpenSSL", "installed_versions": ["1"], "candidate_versions": [],
            "cleared_advisory_count": cleared, "remaining_advisory_ids": letters(remaining),
            "introduced_advisory_ids": letters(added),
            "unresolved_advisory_ids": letters(unresolved),
            "unresolved_candidate_advisory_ids": []
        })
    }

    fn upgrade(version: &str, status: &str, components: &[Value]) -> Value {
        json!({
            "version": version, "status": status, "package_check": "non_affecting",
            "coverage_gaps": [], "components": components
        })
    }

    /// The sentence, whether an upgrade is verified, and the review target.
    fn outcome_of(
        groups: &[VulnerabilityPlatformGroup],
        candidates: &[Value],
        direct: bool,
        status: &str,
    ) -> (String, bool, Option<String>) {
        let guidance: Guidance = serde_json::from_value(json!({
            "status": status, "coverage_gaps": [], "upstream_releases": [],
            "candidates": candidates
        }))
        .unwrap();
        let installed: Vec<_> = groups.iter().map(Installed::from).collect();
        let result = outcome("pkg", &installed, Some(&guidance), direct).unwrap();
        (
            result.sentence,
            result.verified,
            result.review_target.map(str::to_owned),
        )
    }

    fn sentence(groups: &[VulnerabilityPlatformGroup], candidates: &[Value]) -> String {
        outcome_of(groups, candidates, false, "no_verified_replacement").0
    }

    #[test]
    fn a_definite_verdict_is_told_apart_from_an_open_one() {
        let groups = [group("OpenSSL", "abcd")];
        let leaves = upgrade("2", "still_affected", &[row(0, "abcd", "x", "")]);
        let helps = upgrade("3", "partial", &[row(2, "a", "", "b")]);
        let open = upgrade("4", "unverified", &[]);
        assert_eq!(
            sentence(&groups, std::slice::from_ref(&leaves)),
            "No upgrade fixes them: 2 leaves 4 and adds 1."
        );
        assert_eq!(
            sentence(&groups, &[leaves.clone(), open]),
            "No upgrade is confirmed to fix them: 2 leaves 4 and adds 1; 4 is unverified."
        );
        // Counts that do not add up give no result.
        assert_eq!(
            sentence(&groups, &[upgrade("2", "partial", &[row(1, "a", "", "")])]),
            "No upgrade is confirmed to fix them: 2 could not be compared."
        );
        // An upgrade that fixes something leads and is the one to review.
        let (text, verified, target) =
            outcome_of(&groups, &[leaves, helps], true, "no_verified_replacement");
        assert_eq!(
            text,
            "Upgrade to 3 fixes 2 of 4 bundled advisories (package itself not affected, \
             outcome unknown for 1 of the 4); 2 leaves 4 and adds 1 (package itself not affected)."
        );
        assert!(!verified);
        assert_eq!(target.as_deref(), Some("3"));
    }

    #[test]
    fn an_advisory_of_two_components_is_fixed_only_in_both() {
        let mut second = row(1, "b", "", "");
        second["component"] = json!("zlib");
        assert_eq!(
            sentence(
                &[group("OpenSSL", "ab"), group("zlib", "bc")],
                &[upgrade("2", "partial", &[row(2, "", "", ""), second])]
            ),
            "Upgrade to 2 fixes 2 of 3 bundled advisories."
        );
    }

    #[test]
    fn a_verdict_reached_elsewhere_does_not_hide_running_checks() {
        let candidate = [upgrade("2", "partial", &[row(1, "b", "", "")])];
        assert_eq!(
            outcome_of(
                &[group("OpenSSL", "ab")],
                &candidate,
                false,
                "checks_in_progress"
            )
            .0,
            format!("Upgrade to 2 fixes 1 of 2 bundled advisories. {CHECKS_PENDING}")
        );
    }

    #[test]
    fn a_batch_counts_the_components_the_backend_calls_fixed() {
        let groups = [group("OpenSSL", "ab")];
        let installed: Vec<_> = groups.iter().map(Installed::from).collect();
        let line = |fixes: bool, added: &str, open: &str| {
            let mut compared = row(2, "", added, "");
            compared["fixes_component"] = json!(fixes);
            compared["unresolved_candidate_advisory_ids"] = json!(letters(open));
            let guidance: Guidance = serde_json::from_value(json!({
                "status": "no_verified_replacement", "coverage_gaps": [], "upstream_releases": [],
                "candidates": [upgrade("2", "partial", &[compared])]
            }))
            .unwrap();
            batch_rows("pkg", &installed, &guidance).join("\n")
        };
        assert!(line(true, "", "").contains("fixes 1 of 1 component"));
        // Every installed advisory is cleared, but the upgrade brings its own.
        for (added, open) in [("x", ""), ("", "y")] {
            let text = line(false, added, open);
            assert!(!text.contains("component"), "{text}");
        }
    }

    #[test]
    fn a_batch_names_fixed_components_while_other_checks_run() {
        let groups = [group("OpenSSL", "ab"), group("zlib", "c")];
        let installed: Vec<_> = groups.iter().map(Installed::from).collect();
        let line = |status: &str| {
            let mut fixed = row(2, "", "", "");
            fixed["fixes_component"] = json!(true);
            let guidance: Guidance = serde_json::from_value(json!({
                "status": "checks_in_progress", "coverage_gaps": [], "upstream_releases": [],
                "candidates": [upgrade("2", status, &[fixed])]
            }))
            .unwrap();
            batch_rows("pkg", &installed, &guidance).join("\n")
        };
        let fixes = "| fixes 1 of 2 components: OpenSSL";
        for (status, verdict) in [
            ("checks_in_progress", "checks in progress"),
            ("unverified", "unverified"),
            // The comparison lacks zlib, which leaves the backend's verdict.
            ("partial", "comparison incomplete"),
        ] {
            let text = line(status);
            assert!(text.contains(verdict) && text.ends_with(fixes), "{text}");
        }
        for status in ["incompatible_platform", "future_status"] {
            let text = line(status);
            assert!(!text.contains("components"), "{text}");
        }
    }
}

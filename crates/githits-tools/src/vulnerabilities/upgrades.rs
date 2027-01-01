//! What each suggested upgrade does for the installed bundled advisories.
//! Single reports and batches state it in the same words.
use super::text::{open_reason, plural, prose};
use crate::sanitize;
use githits_api::{
    VulnerabilityBundledComponentSeverity, VulnerabilityBundledGroup,
    VulnerabilityComponentCoverage as Coverage, VulnerabilityCoverageGap as Gap,
    VulnerabilityPlatformGroup, VulnerabilityReplacementCheck,
    VulnerabilityUpgradeCandidate as Candidate, VulnerabilityUpgradeComparison,
    VulnerabilityUpgradeGuidance as Guidance, VulnerabilityUpgradeReason as Reason,
};
use std::collections::HashSet;

const CHECKS_PENDING: &str =
    "GitHits has not finished checking newer package releases for these fixes.";
/// The profile compared in a report without a comparison per platform.
const COMPARED_PROFILE: &str = "linux-x64";

/// One affected component version on one platform, from either report.
pub(super) struct Installed<'a> {
    pub component: &'a str,
    pub version: &'a str,
    pub platform: &'a str,
    pub flags: &'a [String],
    pub ids: &'a [String],
    pub severity: &'a VulnerabilityBundledComponentSeverity,
    check: Option<&'a VulnerabilityReplacementCheck>,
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
            check: group.replacement_check.as_ref(),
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
            check: group.replacement_check.as_ref(),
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

/// Items with an equal key together, in order of first appearance.
pub(super) fn group_by<T, K: PartialEq>(
    items: impl IntoIterator<Item = T>,
    key: impl Fn(&T) -> K,
) -> Vec<(K, Vec<T>)> {
    let mut groups: Vec<(K, Vec<T>)> = Vec::new();
    for item in items {
        let own = key(&item);
        match groups.iter_mut().find(|(known, _)| *known == own) {
            Some((_, group)) => group.push(item),
            None => groups.push((own, vec![item])),
        }
    }
    groups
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
    /// False for a copy only the upgrade ships.
    installed: bool,
    candidate_versions: Vec<&'a str>,
    cleared: usize,
    remaining: Vec<&'a str>,
    unresolved: Vec<&'a str>,
    introduced: Vec<&'a str>,
    unresolved_candidate: Vec<&'a str>,
    /// Several rows that cannot be joined, so what they do not confirm is unknown.
    ambiguous: bool,
}

impl<'a> From<&'a VulnerabilityUpgradeComparison> for Row<'a> {
    fn from(row: &'a VulnerabilityUpgradeComparison) -> Self {
        fn ids(list: &[String]) -> Vec<&str> {
            distinct(list.iter().map(String::as_str))
        }
        Self {
            component: &row.component,
            installed: !row.installed_versions.is_empty(),
            candidate_versions: ids(&row.candidate_versions),
            cleared: row.cleared_advisory_count as usize,
            remaining: ids(&row.remaining_advisory_ids),
            unresolved: ids(&row.unresolved_advisory_ids),
            introduced: ids(&row.introduced_advisory_ids),
            unresolved_candidate: ids(&row.unresolved_candidate_advisory_ids),
            ambiguous: false,
        }
    }
}

/// One row per library. Rows of copies only the upgrade ships add their
/// advisories to the installed version's result. Rows of several installed
/// versions give no result for the library as a whole, because one advisory
/// can be cleared in both; without an installed version there is none either.
fn join_rows(rows: &[VulnerabilityUpgradeComparison]) -> Vec<Row<'_>> {
    let rows = rows.iter().map(|row| {
        let mut row = Row::from(row);
        if !row.installed {
            // Its advisories are evidence about the upgrade alone.
            let remaining = std::mem::take(&mut row.remaining);
            row.introduced = distinct(row.introduced.into_iter().chain(remaining));
            let unresolved = std::mem::take(&mut row.unresolved);
            row.unresolved_candidate =
                distinct(row.unresolved_candidate.into_iter().chain(unresolved));
        }
        row
    });
    group_by(rows, |row| row.component)
        .into_iter()
        .map(|(component, own)| {
            let mut installed = own.iter().filter(|row| row.installed);
            let first = installed.next();
            let ambiguous = first.is_none() || installed.next().is_some();
            let cleared = first.filter(|_| !ambiguous).map_or(0, |row| row.cleared);
            Row {
                component,
                installed: first.is_some(),
                candidate_versions: distinct(
                    own.iter().flat_map(|row| row.candidate_versions.clone()),
                ),
                cleared,
                remaining: distinct(own.iter().flat_map(|row| row.remaining.clone())),
                unresolved: distinct(own.iter().flat_map(|row| row.unresolved.clone())),
                introduced: distinct(own.iter().flat_map(|row| row.introduced.clone())),
                unresolved_candidate: distinct(
                    own.iter().flat_map(|row| row.unresolved_candidate.clone()),
                ),
                ambiguous,
            }
        })
        .collect()
}

/// One suggested upgrade as compared on one platform, or as a whole.
struct View<'a> {
    version: &'a str,
    status: &'a str,
    package_check: &'a str,
    glibc: Option<&'a str>,
    musl: Option<&'a str>,
    reason: Option<&'a Reason>,
    rows: Vec<Row<'a>>,
    coverage: &'a [Coverage],
    gaps: &'a [Gap],
    /// The components the backend says the upgrade fixes. Clearing every
    /// installed advisory is not enough: the upgrade can add others. This holds
    /// while other checks run, so it does not depend on the comparison. `None` on
    /// one platform, where the counts decide.
    fixes: Option<HashSet<&'a str>>,
}

impl<'a> View<'a> {
    fn whole(candidate: &'a Candidate, status: &'a str) -> Self {
        Self {
            version: &candidate.version,
            status,
            package_check: &candidate.package_check,
            glibc: candidate.required_glibc_version.as_deref(),
            musl: None,
            reason: None,
            rows: candidate.components.iter().map(Row::from).collect(),
            coverage: &candidate.component_coverage,
            gaps: candidate.coverage_gaps.as_deref().unwrap_or_default(),
            fixes: Some(
                candidate
                    .components
                    .iter()
                    .filter(|row| row.fixes_component == Some(true) && installable(status))
                    .map(|row| row.component.as_str())
                    .collect(),
            ),
        }
    }

    /// A platform the comparison leaves out is unverified.
    fn on(candidate: &'a Candidate, profile: &str) -> Self {
        let own = candidate
            .profiles
            .iter()
            .flatten()
            .find(|row| row.profile == profile);
        Self {
            version: &candidate.version,
            status: own.map_or("unverified", |row| &row.status),
            package_check: &candidate.package_check,
            glibc: own.and_then(|row| row.required_glibc_version.as_deref()),
            musl: own.and_then(|row| row.required_musl_version.as_deref()),
            reason: own.and_then(|row| row.reason.as_ref()),
            rows: own.map_or_else(Vec::new, |row| join_rows(&row.components)),
            coverage: own.map_or(&[], |row| &row.component_coverage),
            gaps: own.map_or(&[], |row| &row.coverage_gaps),
            fixes: None,
        }
    }

    /// The libc the upgrade's wheel needs; empty when it needs no newer one.
    fn floor(&self) -> String {
        let floors: Vec<_> = [("glibc", self.glibc), ("musl", self.musl)]
            .into_iter()
            .filter_map(|(libc, version)| Some(format!("{libc} {}+", sanitize(version?))))
            .collect();
        if floors.is_empty() {
            String::new()
        } else {
            format!("requires {}", floors.join(" and "))
        }
    }
}

/// One affected platform with every suggested upgrade's result on it.
struct Wheel<'a> {
    profile: &'a str,
    groups: Vec<&'a Installed<'a>>,
    views: Vec<View<'a>>,
}

/// The affected platforms in the backend's order; none when the report has no
/// comparison per platform. An upgrade can ship its wheel under another tag,
/// so only each group's replacement check links it to a profile.
fn wheels<'a>(groups: &'a [Installed<'a>], candidates: &'a [Candidate]) -> Vec<Wheel<'a>> {
    distinct(
        candidates
            .iter()
            .flat_map(|candidate| candidate.profiles.iter().flatten())
            .map(|row| row.profile.as_str()),
    )
    .into_iter()
    .filter_map(|profile| {
        let own: Vec<_> = groups
            .iter()
            .filter(|group| {
                group
                    .check
                    .is_none_or(|check| profiles(check).any(|name| name == profile))
            })
            .collect();
        (!own.is_empty()).then(|| Wheel {
            profile,
            groups: own,
            views: candidates
                .iter()
                .map(|candidate| View::on(candidate, profile))
                .collect(),
        })
    })
    .collect()
}

fn profiles(check: &VulnerabilityReplacementCheck) -> impl Iterator<Item = &String> {
    check
        .verified_profiles
        .iter()
        .chain(&check.unverified_profiles)
}

/// Names platforms by the tags of their installed wheels, as component rows
/// do. When another part of the text is about the same wheel, the profile
/// tells them apart.
fn wheel_names(own: &[&Wheel<'_>], all: &[Wheel<'_>]) -> String {
    let others: HashSet<_> = all
        .iter()
        .filter(|wheel| !own.iter().any(|known| known.profile == wheel.profile))
        .flat_map(|wheel| wheel.groups.iter().map(|group| group.platform))
        .collect();
    distinct(own.iter().flat_map(|wheel| {
        if wheel
            .groups
            .iter()
            .any(|group| others.contains(group.platform))
        {
            vec![platform_name(wheel.profile)]
        } else {
            wheel
                .groups
                .iter()
                .map(|group| platform_name(group.platform))
                .collect()
        }
    }))
    .join(", ")
}

/// Which affected groups a report without a comparison per platform compared.
/// There the backend compares the x86-64 glibc wheel alone, and the other
/// groups' replacement checks say why they have no result.
struct Scope<'a> {
    compared: Vec<&'a Installed<'a>>,
    views: Vec<View<'a>>,
    /// Backend text for the platforms outside the comparison.
    notes: Vec<&'a str>,
    /// The compared platforms, when other affected ones are not.
    platforms: String,
}

fn scope<'a>(groups: &'a [Installed<'a>], candidates: &'a [Candidate]) -> Scope<'a> {
    let covers = |group: &Installed<'_>, compared: bool| {
        group.check.is_some_and(|check| {
            profiles(check).any(|profile| (profile == COMPARED_PROFILE) == compared)
        })
    };
    let compared: Vec<_> = groups
        .iter()
        .filter(|group| group.check.is_none() || covers(group, true))
        .collect();
    let open: Vec<_> = groups.iter().filter(|group| covers(group, false)).collect();
    let platforms = if open.is_empty() {
        String::new()
    } else if compared.iter().any(|group| covers(group, false)) {
        platform_name(COMPARED_PROFILE)
    } else {
        distinct(compared.iter().map(|group| platform_name(group.platform))).join(", ")
    };
    Scope {
        // The backend lowers a verified status to partial while another
        // platform has no proof. The wheel it was compared with keeps its own.
        views: candidates
            .iter()
            .map(|candidate| {
                let verified = !compared.is_empty()
                    && compared.iter().all(|group| {
                        group.check.is_some_and(|check| {
                            check.verified_versions.contains(&candidate.version)
                        })
                    });
                View::whole(
                    candidate,
                    if verified {
                        "verified"
                    } else {
                        &candidate.status
                    },
                )
            })
            .collect(),
        notes: distinct(
            open.iter()
                .filter_map(|group| group.check?.message.as_deref()),
        ),
        compared,
        platforms,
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

fn upgrade_label(platforms: &str) -> String {
    if platforms.is_empty() {
        "Upgrade".into()
    } else {
        format!("Upgrade ({platforms})")
    }
}

fn note(parts: &[String]) -> String {
    if parts.is_empty() {
        String::new()
    } else {
        format!(" ({})", parts.join(", "))
    }
}

/// How the report's upgrade sentence phrases one result.
#[derive(Default)]
struct PhraseOptions {
    /// Replaces the libc the upgrade needs.
    floor: Option<String>,
    /// Says that an unverified upgrade has no comparison on these platforms.
    per_platform: bool,
    /// Named where the phrase would otherwise claim an unqualified full fix.
    platforms: String,
    /// Advisories of every platform the phrase is about, when all are fixed.
    total: Option<usize>,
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
    /// The sentence can call a full fix unqualified.
    plain: bool,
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
        plain: false,
    };
    if result.blocker.is_some() {
        return result;
    }
    let (mut remaining, mut unresolved) = (HashSet::new(), HashSet::new());
    for (component, current) in installed {
        let row = view.rows.iter().find(|row| row.component == *component);
        if let Some(row) = row.filter(|row| row.ambiguous) {
            for id in current {
                if row.remaining.contains(id) {
                    remaining.insert(*id);
                } else {
                    unresolved.insert(*id);
                }
            }
            continue;
        }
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
    result.plain = fixed == total && added == 0 && notes.is_empty();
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
    /// Nothing of the comparison is confirmed either way.
    fn undecided(&self) -> bool {
        self.fixed == 0
            && self.remaining.is_empty()
            && (self.blocker.is_some() || self.added.is_empty())
    }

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

    /// The verdict as a row of evidence, naming the platforms it is for.
    fn line(&self, name: &str, platforms: &str) -> String {
        let label = upgrade_label(platforms);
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
            "  {label}: {} {}{verdict}{}",
            sanitize(name),
            self.version,
            self.floor_suffix()
        )
    }

    /// The verdict in the report's upgrade sentence; `noun` follows the count fixed.
    fn phrase(&self, noun: &str, options: &PhraseOptions) -> String {
        let floor = options.floor.clone().unwrap_or_else(|| self.floor_suffix());
        let version = &self.version;
        if let Some(reason) = self.blocker {
            let reason = match reason {
                "checks in progress" => "is still being checked",
                "unverified" if !options.per_platform => "is unverified",
                "unverified" | "comparison incomplete" => "could not be compared",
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
                match options.total.unwrap_or(self.fixed) {
                    1 if noun.is_empty() => "it".into(),
                    1 => "the".into(),
                    2 => "both".into(),
                    total => format!("all {total}"),
                }
            };
            let on = if self.plain && floor.is_empty() && !options.platforms.is_empty() {
                format!(" on {}", options.platforms)
            } else {
                String::new()
            };
            let adds = if added > 0 {
                format!(" and adds {added}")
            } else {
                String::new()
            };
            format!("fixes {count}{noun}{on}{adds}")
        };
        format!(
            "{version}{} {result}{}{floor}",
            self.bundle,
            note(&self.remarks)
        )
    }
}

/// A comparison with how its sentence phrases it.
struct Choice<'a, 'b> {
    comparison: &'b Comparison<'a>,
    options: PhraseOptions,
}

/// The upgrade outcome of a report's bundled advisories, for its opening.
#[derive(Default)]
pub(super) struct Outcome<'a> {
    /// One line for each set of platforms with its own result.
    pub sentence: String,
    /// Some upgrade is verified to fix every bundled advisory.
    pub verified: bool,
    /// The sentence covers only some of the affected platforms.
    scoped: bool,
    /// The one upgrade worth a review, if exactly one is.
    pub review_target: Option<&'a str>,
}

impl Outcome<'_> {
    /// The verified versions the sentence names for every affected platform.
    pub fn stated<'g>(&self, guidance: Option<&'g Guidance>) -> Vec<&'g str> {
        guidance
            .iter()
            .filter(|_| !self.scoped)
            .flat_map(|guidance| &guidance.candidates)
            .filter(|candidate| candidate.status == "verified")
            .map(|candidate| candidate.version.as_str())
            .collect()
    }
}

/// `direct` tells whether the package itself is affected, and `paths` are the
/// versions verified on every platform. An outcome that holds for some
/// affected platforms names them, then says why the others have none.
pub(super) fn outcome<'a>(
    name: &str,
    groups: &'a [Installed<'a>],
    guidance: Option<&'a Guidance>,
    direct: bool,
    paths: &[String],
) -> Option<Outcome<'a>> {
    let Some(guidance) = guidance.filter(|_| !groups.is_empty()) else {
        // Without guidance a replacement check can still say why.
        let messages = groups
            .iter()
            .filter_map(|group| group.check?.message.as_deref());
        let sentence = prose(&distinct(messages).join(" "));
        return (!sentence.is_empty()).then(|| Outcome {
            sentence,
            ..Outcome::default()
        });
    };
    let wheels = wheels(groups, &guidance.candidates);
    if !wheels.is_empty() {
        return Some(platform_outcome(
            name, groups, &wheels, guidance, direct, paths,
        ));
    }
    let scope = scope(groups, &guidance.candidates);
    let reasons = prose(&scope.notes.join(" "));
    // A package without a newer release has none for any platform.
    let settled = guidance.status == "no_newer_stable_release";
    if scope.compared.is_empty() && !settled {
        return (!reasons.is_empty()).then(|| Outcome {
            sentence: reasons,
            ..Outcome::default()
        });
    }
    let installed = advisories_by_component(scope.compared.iter().copied());
    let comparisons: Vec<_> = scope
        .views
        .iter()
        .map(|view| compare(&installed, view, direct))
        .collect();
    let choices: Vec<_> = comparisons
        .iter()
        .map(|comparison| Choice {
            comparison,
            options: PhraseOptions::default(),
        })
        .collect();
    let partial = !scope.platforms.is_empty();
    let pending = pending_check(guidance, scope.views.iter().map(|view| view.status));
    let sentence = upgrade_sentence(name, &guidance.status, &choices, direct || partial, pending);
    let whole = settled || (reasons.is_empty() && !partial);
    Some(Outcome {
        sentence: if whole {
            sentence
        } else {
            let only = if partial && !choices.is_empty() {
                format!("{}: ", scope.platforms)
            } else {
                String::new()
            };
            format!("{only}{sentence} {reasons}").trim_end().to_owned()
        },
        verified: whole && comparisons.iter().any(|row| row.verified),
        scoped: !whole,
        review_target: only(
            scope
                .views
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

/// The outcome from the comparison per platform. Platforms on which every
/// upgrade has the same result share a line, the most helpful first. The libc
/// an upgrade needs is part of no result: it follows it, for its platforms.
fn platform_outcome<'a>(
    name: &str,
    groups: &'a [Installed<'a>],
    wheels: &[Wheel<'a>],
    guidance: &'a Guidance,
    direct: bool,
    paths: &[String],
) -> Outcome<'a> {
    let candidates = &guidance.candidates;
    let installed: Vec<_> = wheels
        .iter()
        .map(|wheel| advisories_by_component(wheel.groups.iter().copied()))
        .collect();
    let results: Vec<Vec<Comparison<'_>>> = wheels
        .iter()
        .zip(&installed)
        .map(|(wheel, installed)| {
            let compare = |view| compare(installed, view, direct);
            wheel.views.iter().map(compare).collect()
        })
        .collect();
    // Counts say what they can; an undecided result needs its reason.
    let reason = |wheel: usize, index: usize| {
        wheels[wheel].views[index]
            .reason
            .filter(|_| results[wheel][index].undecided())
    };
    let share = |total: Option<usize>| {
        group_by(0..wheels.len(), |&wheel| {
            let key = |(index, row): (usize, &Comparison<'_>)| {
                let options = PhraseOptions {
                    floor: Some(String::new()),
                    total,
                    ..PhraseOptions::default()
                };
                let total = total.unwrap_or(row.total);
                (row.phrase("", &options), reason(wheel, index), total)
            };
            results[wheel]
                .iter()
                .enumerate()
                .map(key)
                .collect::<Vec<_>>()
        })
        .into_iter()
        .map(|(_, members)| members)
        .collect::<Vec<_>>()
    };
    // Upgrades verified on every platform fix the distinct advisories of all.
    let total = results
        .iter()
        .flatten()
        .all(|row| row.verified)
        .then(|| {
            let ids: HashSet<_> = installed
                .iter()
                .flatten()
                .flat_map(|(_, ids)| ids)
                .collect();
            ids.len()
        })
        .filter(|total| share(Some(*total)).len() == 1);
    let mut shared = share(total);
    // A platform outside the comparison has only the backend's reason.
    let notes = distinct(groups.iter().filter_map(|group| {
        let check = group.check?;
        let compared = |profile: &String| wheels.iter().any(|wheel| wheel.profile == profile);
        let open = check.unverified_profiles.iter().any(|name| !compared(name));
        check.message.as_deref().filter(|_| open)
    }));
    let scoped = shared.len() > 1 || !notes.is_empty();
    shared.sort_by_key(|members| {
        std::cmp::Reverse(
            results[members[0]]
                .iter()
                .map(|row| match (row.fixed, row.undecided()) {
                    (0, true) => 0,
                    (0, false) => 1,
                    (fixed, _) if fixed == row.total && row.added.is_empty() => 3,
                    _ => 2,
                })
                .max(),
        )
    });
    let mut lines: Vec<String> = shared
        .iter()
        .map(|members| {
            let names = |own: &[usize]| {
                wheel_names(
                    &own.iter().map(|&wheel| &wheels[wheel]).collect::<Vec<_>>(),
                    wheels,
                )
            };
            let first = &results[members[0]];
            let mut choices = Vec::new();
            let mut open = Vec::new();
            for (index, comparison) in first.iter().enumerate() {
                let floors: Vec<_> = group_by(members.iter().copied(), |&wheel| {
                    &results[wheel][index].floor
                })
                .into_iter()
                .filter(|(floor, _)| !floor.is_empty())
                .map(|(floor, own)| {
                    if own.len() == members.len() {
                        floor.clone()
                    } else {
                        format!("{floor} on {}", names(&own))
                    }
                })
                .collect();
                let mut options = PhraseOptions {
                    per_platform: true,
                    // Only the backend can say that an upgrade fixes everything.
                    platforms: if scoped || paths.contains(&candidates[index].version) {
                        String::new()
                    } else {
                        names(members)
                    },
                    total,
                    floor: Some(String::new()),
                };
                // An open result with a reason is a sentence of its own. Its
                // libc floor stands with its version, so that the reason
                // follows the result it explains.
                if let Some(reason) = reason(members[0], index) {
                    let version = &comparison.version;
                    let result = comparison.phrase("", &options)[version.len()..].to_owned();
                    let version = format!("{version}{}", note(&floors));
                    open.push((version, (result, reason)));
                } else {
                    options.floor = Some(floors.iter().map(|floor| format!(", {floor}")).collect());
                    choices.push(Choice {
                        comparison,
                        options,
                    });
                }
            }
            let mut sentences = Vec::new();
            if !choices.is_empty() || open.is_empty() {
                // With an open result nobody can say that no upgrade helps.
                let status = if open.is_empty() {
                    &guidance.status
                } else {
                    ""
                };
                sentences.push(upgrade_sentence(
                    name,
                    status,
                    &choices,
                    direct || scoped,
                    None,
                ));
            }
            for ((result, reason), own) in group_by(open, |(_, key)| key.clone()) {
                let versions: Vec<_> = own.into_iter().map(|(version, _)| version).collect();
                sentences.push(format!(
                    "{}{result}: {}",
                    versions.join(", "),
                    open_reason(reason)
                ));
            }
            let only = if scoped {
                format!("{}: ", names(members))
            } else {
                String::new()
            };
            format!("{only}{}", sentences.join(" "))
        })
        .collect();
    let statuses = candidates
        .iter()
        .map(|candidate| candidate.status.as_str())
        .chain(
            wheels
                .iter()
                .flat_map(|wheel| wheel.views.iter().map(|view| view.status)),
        );
    lines.extend(pending_check(guidance, statuses).map(str::to_owned));
    lines.extend(notes.into_iter().map(prose));
    let each = |index: usize| (0..wheels.len()).map(move |wheel| (wheel, index));
    Outcome {
        sentence: lines.join("\n"),
        verified: candidates.iter().enumerate().any(|(index, candidate)| {
            paths.contains(&candidate.version)
                && each(index).all(|(wheel, index)| results[wheel][index].verified)
        }),
        scoped,
        review_target: only(
            candidates
                .iter()
                .enumerate()
                .filter(|(index, _)| {
                    each(*index).any(|(wheel, index)| {
                        reviewable(&wheels[wheel].views[index], &results[wheel][index])
                    })
                })
                .map(|(_, candidate)| candidate.version.as_str()),
        ),
    }
}

/// Why GitHits can offer no upgrade yet, or not every one.
fn pending_check<'a>(
    guidance: &Guidance,
    mut statuses: impl Iterator<Item = &'a str>,
) -> Option<&'static str> {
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
        && !statuses.any(|status| status == "checks_in_progress");
    check.or(running.then_some(CHECKS_PENDING))
}

/// Upgrades that fix something come first.
fn upgrade_sentence(
    name: &str,
    status: &str,
    choices: &[Choice<'_, '_>],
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
    let (helpful, others): (Vec<_>, Vec<_>) = choices
        .iter()
        .partition(|choice| choice.comparison.fixed > 0);
    let phrases: Vec<_> = helpful
        .iter()
        .chain(&others)
        .enumerate()
        .map(|(index, choice)| {
            let total = choice.options.total.unwrap_or(choice.comparison.total);
            let noun = match (index, total) {
                (0, 1) if !helpful.is_empty() => " bundled advisory",
                (0, _) if !helpful.is_empty() => " bundled advisories",
                _ => "",
            };
            choice.comparison.phrase(noun, &choice.options)
        })
        .collect();
    let phrases = phrases.join("; ");
    let lead = if !helpful.is_empty() {
        format!("Upgrade to {phrases}.")
    } else if status == "no_verified_replacement"
        && choices.iter().all(|choice| choice.comparison.worse())
    {
        format!("No upgrade fixes {them}: {phrases}.")
    } else {
        format!("No upgrade is confirmed to fix {them}: {phrases}.")
    };
    pending.map_or_else(|| lead.clone(), |pending| format!("{lead} {pending}"))
}

/// The suggested upgrades with the checks behind each result.
pub(super) struct Compared<'a> {
    /// The affected platforms that were compared when others were not, in a
    /// report without a comparison per platform.
    pub scope: String,
    pub upgrades: Vec<(&'a str, Vec<ComparedOn<'a>>)>,
}

/// One suggested upgrade's result, on one platform if they were compared apart.
pub(super) struct ComparedOn<'a> {
    pub platform: Option<String>,
    /// Confirmed advisories that no installed component has.
    pub added: Vec<&'a str>,
    pub package_affected: bool,
    pub reason: Option<&'a Reason>,
    pub components: Vec<ComparedComponent<'a>>,
    pub coverage: &'a [Coverage],
    pub gaps: &'a [Gap],
}

/// The advisories that a component of an upgrade is not free of.
pub(super) struct ComparedComponent<'a> {
    pub name: &'a str,
    pub unresolved: Vec<&'a str>,
    pub confirmed: Vec<&'a str>,
}

impl<'a> ComparedOn<'a> {
    fn new(groups: &[&'a Installed<'a>], view: &View<'a>, platform: Option<String>) -> Self {
        let installed = advisories_by_component(groups.iter().copied());
        let both = |one: &[&'a str], other: &[&'a str]| distinct([one, other].concat());
        Self {
            platform,
            added: compare(&installed, view, false).added,
            package_affected: view.package_check == "affected",
            reason: view.reason,
            components: view
                .rows
                .iter()
                .map(|row| ComparedComponent {
                    name: row.component,
                    unresolved: both(&row.unresolved, &row.unresolved_candidate),
                    confirmed: both(&row.remaining, &row.introduced),
                })
                .collect(),
            coverage: view.coverage,
            gaps: view.gaps,
        }
    }
}

pub(super) fn compared<'a>(groups: &'a [Installed<'a>], guidance: &'a Guidance) -> Compared<'a> {
    let wheels = wheels(groups, &guidance.candidates);
    let scope = scope(groups, &guidance.candidates);
    let results = |index: usize| {
        if wheels.is_empty() {
            return vec![ComparedOn::new(&scope.compared, &scope.views[index], None)];
        }
        wheels
            .iter()
            .map(|wheel| {
                let name = wheel_names(&[wheel], &wheels);
                ComparedOn::new(&wheel.groups, &wheel.views[index], Some(name))
            })
            .collect()
    };
    Compared {
        upgrades: guidance
            .candidates
            .iter()
            .enumerate()
            .map(|(index, candidate)| (candidate.version.as_str(), results(index)))
            .collect(),
        scope: if wheels.is_empty() {
            scope.platforms
        } else {
            String::new()
        },
    }
}

/// One row per suggested upgrade and result for a verbose batch, which also
/// names the components each upgrade fixes.
pub(super) fn batch_rows(name: &str, groups: &[Installed<'_>], guidance: &Guidance) -> Vec<String> {
    let wheels = wheels(groups, &guidance.candidates);
    let scope = scope(groups, &guidance.candidates);
    let mut lines = Vec::new();
    for index in 0..guidance.candidates.len() {
        let row = |own: &[&Installed<'_>], view: &View<'_>, platforms: &str| {
            let installed = advisories_by_component(own.iter().copied());
            let result = compare(&installed, view, false);
            let mut parts = vec![result.line(name, platforms)];
            let (fixed, left): (Vec<_>, Vec<_>) = installed.iter().partition(|(name, ids)| {
                view.fixes.as_ref().map_or_else(
                    || result.blocker.is_none() && result.cleared(ids) == ids.len(),
                    |fixes| fixes.contains(name),
                )
            });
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
        };
        if wheels.is_empty() {
            lines.push(row(&scope.compared, &scope.views[index], &scope.platforms));
            continue;
        }
        let same = group_by(&wheels, |wheel| row(&wheel.groups, &wheel.views[index], ""));
        for (text, own) in &same {
            lines.push(if own.len() == wheels.len() {
                text.clone()
            } else {
                row(
                    &own[0].groups,
                    &own[0].views[index],
                    &wheel_names(own, &wheels),
                )
            });
        }
    }
    lines
}

/// What each suggested upgrade does for one component of a verbose report, a
/// row for each set of platforms with its own result.
pub(super) fn component_rows(
    name: &str,
    component: &str,
    groups: &[Installed<'_>],
    guidance: &Guidance,
) -> Vec<String> {
    let wheels = wheels(groups, &guidance.candidates);
    let own: Vec<_> = wheels
        .iter()
        .filter(|wheel| {
            wheel
                .groups
                .iter()
                .any(|group| group.component == component)
        })
        .collect();
    let line = |platforms: &str, verdict: &str| {
        format!(
            "    {}: {} {verdict}",
            upgrade_label(platforms),
            sanitize(name)
        )
    };
    if own.is_empty() {
        let scope = scope(groups, &guidance.candidates);
        if !wheels.is_empty()
            || !scope
                .compared
                .iter()
                .any(|group| group.component == component)
        {
            return Vec::new();
        }
        let installed = advisories_by_component(scope.compared.iter().copied());
        return scope
            .views
            .iter()
            .map(|view| {
                line(
                    &scope.platforms,
                    &component_verdict(component, &installed, view),
                )
            })
            .collect();
    }
    (0..guidance.candidates.len())
        .flat_map(|index| {
            group_by(own.iter().copied(), |wheel| {
                let installed = advisories_by_component(wheel.groups.iter().copied());
                component_verdict(component, &installed, &wheel.views[index])
            })
            .into_iter()
            .map(|(verdict, same)| {
                let platforms = if same.len() == own.len() {
                    String::new()
                } else {
                    wheel_names(&same, &wheels)
                };
                line(&platforms, &verdict)
            })
            .collect::<Vec<_>>()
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

    const X64: &str = "manylinux_2_17_x86_64";
    const ARM: &str = "manylinux_2_17_aarch64";
    const MUSL: &str = "musllinux_1_1_x86_64";
    const REASON: &str = "GitHits could not finish the inventory. Check the release.";

    fn letters(ids: &str) -> Vec<String> {
        ids.chars().map(String::from).collect()
    }

    fn group(profile: &str, ids: &str) -> VulnerabilityPlatformGroup {
        let platform = match profile {
            "linux-x64" => X64,
            "linux-arm64" => ARM,
            _ => MUSL,
        };
        serde_json::from_value(json!({
            "component": "OpenSSL", "component_version": "1", "platform": platform,
            "uncertainty_flags": [], "advisory_count": ids.len(), "advisory_ids": letters(ids),
            "component_severity": {"highest_score": null, "scores": []},
            "replacement_check": {
                "verified_versions": [], "verified_profiles": [],
                "unverified_profiles": [profile],
                "message": format!("No replacement was verified for the {profile} wheel.")
            }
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

    fn with(mut value: Value, fields: Value) -> Value {
        let fields = fields.as_object().unwrap().clone();
        value.as_object_mut().unwrap().extend(fields);
        value
    }

    fn on(profile: &str, components: &[Value]) -> Value {
        json!({"profile": profile, "status": "partial", "components": components})
    }

    fn open(profile: &str) -> Value {
        with(
            on(profile, &[]),
            json!({"status": "unverified", "reason": {
                "code": "upgrade_inventory_incomplete",
                "summary": "GitHits could not finish the inventory.",
                "next_step": "Check the release.", "retry_at": null
            }}),
        )
    }

    fn upgrade(version: &str, profiles: &[Value]) -> Value {
        json!({
            "version": version, "status": "partial", "package_check": "non_affecting",
            "coverage_gaps": [], "components": profiles[0]["components"], "profiles": profiles
        })
    }

    /// An upgrade the backend compared without a result per platform.
    fn whole(version: &str, status: &str, components: &[Value]) -> Value {
        json!({
            "version": version, "status": status, "package_check": "non_affecting",
            "coverage_gaps": [], "components": components
        })
    }

    /// The sentence, whether an upgrade is verified for every platform, and the review target.
    fn outcome_of(
        groups: &[VulnerabilityPlatformGroup],
        candidates: &[Value],
        paths: &[&str],
        status: &str,
    ) -> (String, bool, Option<String>) {
        let guidance: Guidance = serde_json::from_value(json!({
            "status": status, "coverage_gaps": [], "upstream_releases": [],
            "candidates": candidates
        }))
        .unwrap();
        let installed: Vec<_> = groups.iter().map(Installed::from).collect();
        let paths: Vec<_> = paths.iter().map(ToString::to_string).collect();
        let result = outcome("pkg", &installed, Some(&guidance), false, &paths).unwrap();
        (
            result.sentence,
            result.verified,
            result.review_target.map(str::to_owned),
        )
    }

    fn sentence(groups: &[VulnerabilityPlatformGroup], candidates: &[Value]) -> String {
        outcome_of(groups, candidates, &[], "no_verified_replacement").0
    }

    #[test]
    fn platforms_with_the_same_result_share_a_line_and_the_best_leads() {
        let groups = [
            group("linux-x64", "abc"),
            group("linux-arm64", "abc"),
            group("linuxmusl-x64", "ab"),
        ];
        let verified = with(
            on("linuxmusl-x64", &[row(2, "", "", "")]),
            json!({"status": "verified"}),
        );
        let candidate = upgrade(
            "2",
            &[
                on("linux-x64", &[row(1, "bc", "x", "")]),
                on("linux-arm64", &[row(1, "bc", "x", "")]),
                verified,
            ],
        );
        assert_eq!(
            outcome_of(&groups, &[candidate], &[], "no_verified_replacement"),
            (
                format!(
                    "{MUSL}: Upgrade to 2 fixes both bundled advisories (verified).\n\
                     {X64}, {ARM}: Upgrade to 2 fixes 1 of 3 bundled advisories and adds 1."
                ),
                false,
                Some("2".into())
            )
        );
        let same = upgrade(
            "2",
            &[
                on("linux-x64", &[row(0, "abc", "", "")]),
                on("linux-arm64", &[row(0, "abc", "", "")]),
            ],
        );
        assert_eq!(
            sentence(&groups[..2], &[same]),
            "No upgrade fixes them: 2 leaves 3."
        );
    }

    #[test]
    fn only_a_proven_path_claims_an_unqualified_full_fix() {
        let groups = [group("linux-x64", "abc"), group("linux-arm64", "abcd")];
        let verified = |profile, cleared| {
            with(
                on(profile, &[row(cleared, "", "", "")]),
                json!({"status": "verified"}),
            )
        };
        let both = [with(
            upgrade("2", &[verified("linux-x64", 3), verified("linux-arm64", 4)]),
            json!({"status": "verified"}),
        )];
        let status = "verified_replacement_available";
        // Distinct advisories of both platforms, not their sum.
        let (text, proven, _) = outcome_of(&groups, &both, &["2"], status);
        assert_eq!(
            text,
            "Upgrade to 2 fixes all 4 bundled advisories (verified)."
        );
        assert!(proven);
        let (text, proven, _) = outcome_of(&groups, &both, &[], status);
        assert_eq!(
            text,
            format!("Upgrade to 2 fixes all 4 bundled advisories on {X64}, {ARM} (verified).")
        );
        assert!(!proven);
    }

    #[test]
    fn a_libc_floor_names_the_platforms_that_have_it() {
        let groups = [group("linux-x64", "ab"), group("linuxmusl-x64", "ab")];
        let partial = [row(1, "b", "", "")];
        let musl = with(
            on("linuxmusl-x64", &partial),
            json!({"required_musl_version": "1.2"}),
        );
        assert_eq!(
            sentence(
                &groups,
                &[upgrade("2", &[on("linux-x64", &partial), musl.clone()])]
            ),
            format!("Upgrade to 2 fixes 1 of 2 bundled advisories, requires musl 1.2+ on {MUSL}.")
        );
        assert_eq!(
            sentence(&groups[1..], &[upgrade("2", &[musl])]),
            "Upgrade to 2 fixes 1 of 2 bundled advisories, requires musl 1.2+."
        );
    }

    #[test]
    fn an_open_result_gives_the_backend_reason_beside_what_is_known() {
        let groups = [group("linux-x64", "ab"), group("linux-arm64", "ab")];
        let newer = with(
            open("linux-arm64"),
            json!({"required_glibc_version": "2.27"}),
        );
        let three = upgrade(
            "3",
            &[on("linux-x64", &[row(1, "b", "", "")]), newer.clone()],
        );
        let left = [row(0, "ab", "", "")];
        let two = upgrade("2", &[on("linux-x64", &left), on("linux-arm64", &left)]);
        // Not "No upgrade fixes": the open one might.
        assert_eq!(
            sentence(&groups, &[three, two]),
            format!(
                "{X64}: Upgrade to 3 fixes 1 of 2 bundled advisories; 2 leaves 2.\n\
                 {ARM}: No upgrade is confirmed to fix the bundled advisories: 2 leaves 2. \
                 3 (requires glibc 2.27+) could not be compared: {REASON}"
            )
        );
        let blocked = [open("linux-x64"), open("linux-arm64")];
        assert_eq!(
            sentence(&groups, &[upgrade("3", &blocked), upgrade("2", &blocked)]),
            format!("3, 2 could not be compared: {REASON}")
        );
        assert_eq!(
            sentence(&groups, &[upgrade("3", &[open("linux-x64"), newer])]),
            format!("3 (requires glibc 2.27+ on {ARM}) could not be compared: {REASON}")
        );
        let mut retry = open("linux-arm64");
        retry["reason"]["retry_at"] = json!("2026-12-27T10:00:30Z");
        assert!(
            sentence(&groups[1..], &[upgrade("3", &[retry])])
                .ends_with("Check the release. Read again after 2026-12-27 10:01 UTC.")
        );
    }

    #[test]
    fn a_platform_outside_the_comparison_keeps_the_backend_message() {
        let groups = [group("linux-x64", "ab"), group("linux-arm64", "ab")];
        let candidate = upgrade("2", &[on("linux-x64", &[row(1, "b", "", "")])]);
        let message = "No replacement was verified for the linux-arm64 wheel.";
        assert_eq!(
            sentence(&groups, &[candidate]),
            format!("{X64}: Upgrade to 2 fixes 1 of 2 bundled advisories.\n{message}")
        );
        // Without a comparison per platform, the other wheel is still named as open.
        let mut single = upgrade("2", &[on("linux-x64", &[row(1, "b", "", "")])]);
        single["profiles"] = Value::Null;
        assert_eq!(
            sentence(&groups, &[single]),
            format!("{X64}: Upgrade to 2 fixes 1 of 2 bundled advisories. {message}")
        );
        assert_eq!(
            outcome_of(&groups, &[], &[], "no_newer_stable_release").0,
            "No upgrade is available: there is no newer stable pkg release."
        );
    }

    #[test]
    fn a_universal_wheel_is_told_apart_by_profile() {
        let mut any = group("linux-x64", "ab");
        any.platform = "any".into();
        any.replacement_check
            .as_mut()
            .unwrap()
            .unverified_profiles
            .push("linux-arm64".into());
        let candidate = upgrade(
            "2",
            &[
                on("linux-x64", &[row(1, "b", "", "")]),
                on("linux-arm64", &[row(0, "ab", "", "")]),
            ],
        );
        assert_eq!(
            sentence(&[any], &[candidate]),
            "Linux x64: Upgrade to 2 fixes 1 of 2 bundled advisories.\n\
             linux-arm64: No upgrade fixes the bundled advisories: 2 leaves 2."
        );
    }

    #[test]
    fn pending_checks_are_stated_once() {
        let groups = [group("linux-x64", "ab"), group("linux-arm64", "ab")];
        let candidate = upgrade(
            "2",
            &[
                on("linux-x64", &[row(1, "b", "", "")]),
                on("linux-arm64", &[row(0, "ab", "", "")]),
            ],
        );
        let (text, ..) = outcome_of(&groups, &[candidate], &[], "checks_in_progress");
        assert_eq!(
            text.matches("has not finished checking").count(),
            1,
            "{text}"
        );
    }

    #[test]
    fn rows_that_cannot_be_joined_claim_no_fix() {
        let groups = [group("linux-x64", "abcd")];
        let versions =
            |installed: &[&str], row| with(row, json!({"installed_versions": installed}));
        let compared =
            |rows: &[Value]| sentence(&groups, &[upgrade("2", &[on("linux-x64", rows)])]);
        // One advisory can be cleared in both installed versions.
        assert_eq!(
            compared(&[
                versions(&["1"], row(2, "", "", "")),
                versions(&["1.1"], row(1, "a", "", ""))
            ]),
            "No upgrade fixes them: 2 leaves 1 (outcome unknown for 3 of the 4)."
        );
        // A copy only the upgrade ships adds its advisories to the installed result.
        assert_eq!(
            compared(&[
                versions(&["1"], row(4, "", "", "")),
                versions(&[], row(0, "ax", "", ""))
            ]),
            "Upgrade to 2 fixes 3 of 4 bundled advisories and adds 1."
        );
        // Counts that do not add up give no result.
        assert_eq!(
            compared(&[row(1, "a", "", "")]),
            "No upgrade is confirmed to fix them: 2 could not be compared."
        );
    }

    #[test]
    fn an_affected_package_is_told_whether_the_upgrade_clears_it_too() {
        let groups = [group("linux-x64", "ab")];
        let guidance: Guidance = serde_json::from_value(json!({
            "status": "no_verified_replacement", "coverage_gaps": [], "upstream_releases": [],
            "candidates": [whole("2", "partial", &[row(1, "b", "", "")])]
        }))
        .unwrap();
        let installed: Vec<_> = groups.iter().map(Installed::from).collect();
        assert_eq!(
            outcome("pkg", &installed, Some(&guidance), true, &[])
                .unwrap()
                .sentence,
            "Upgrade to 2 fixes 1 of 2 bundled advisories (package itself not affected)."
        );
    }

    #[test]
    fn a_definite_verdict_is_told_apart_from_an_open_one() {
        let groups = [group("linux-x64", "abcd")];
        let leaves = whole("2", "still_affected", &[row(0, "abcd", "x", "")]);
        let helps = whole("3", "partial", &[row(2, "a", "", "b")]);
        let open = whole("4", "unverified", &[]);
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
            sentence(&groups, &[whole("2", "partial", &[row(1, "a", "", "")])]),
            "No upgrade is confirmed to fix them: 2 could not be compared."
        );
        // An upgrade that fixes something leads and is the one to review.
        let (text, verified, target) =
            outcome_of(&groups, &[leaves, helps], &[], "no_verified_replacement");
        assert_eq!(
            text,
            "Upgrade to 3 fixes 2 of 4 bundled advisories (outcome unknown for 1 of the 4); 2 leaves 4 and adds 1."
        );
        assert!(!verified);
        assert_eq!(target.as_deref(), Some("3"));
    }

    #[test]
    fn an_advisory_of_two_components_is_fixed_only_in_both() {
        let mut second = row(1, "b", "", "");
        second["component"] = json!("zlib");
        let mut other = group("linux-x64", "bc");
        other.component = "zlib".into();
        assert_eq!(
            sentence(
                &[group("linux-x64", "ab"), other],
                &[whole("2", "partial", &[row(2, "", "", ""), second])]
            ),
            "Upgrade to 2 fixes 2 of 3 bundled advisories."
        );
    }

    #[test]
    fn a_batch_counts_the_components_the_backend_calls_fixed() {
        let groups = [group("linux-x64", "ab")];
        let installed: Vec<_> = groups.iter().map(Installed::from).collect();
        let line = |fixes: bool, added: &str, open: &str, per_platform: bool| {
            let mut compared = row(2, "", added, "");
            compared["fixes_component"] = json!(fixes);
            compared["unresolved_candidate_advisory_ids"] = json!(letters(open));
            let candidate = if per_platform {
                upgrade("2", &[on("linux-x64", &[compared])])
            } else {
                whole("2", "partial", &[compared])
            };
            let guidance: Guidance = serde_json::from_value(json!({
                "status": "no_verified_replacement", "coverage_gaps": [], "upstream_releases": [],
                "candidates": [candidate]
            }))
            .unwrap();
            batch_rows("pkg", &installed, &guidance).join("\n")
        };
        assert!(line(true, "", "", false).contains("fixes 1 of 1 component"));
        // Every installed advisory is cleared, but the upgrade brings its own.
        for (added, open) in [("x", ""), ("", "y")] {
            let text = line(false, added, open, false);
            assert!(!text.contains("component"), "{text}");
            // One platform's result follows from its counts.
            let text = line(false, added, open, true);
            assert!(text.contains("fixes 1 of 1 component"), "{text}");
        }
    }

    #[test]
    fn a_replacement_check_gives_its_reason_without_guidance() {
        let groups = [
            group("linux-x64", "a"),
            group("linux-x64", "b"),
            group("linux-musl-x64", "a"),
        ];
        let installed: Vec<_> = groups.iter().map(Installed::from).collect();
        let result = outcome("pkg", &installed, None, false, &[]).unwrap();
        assert_eq!(
            result.sentence,
            "No replacement was verified for the linux-x64 wheel. \
             No replacement was verified for the linux-musl-x64 wheel."
        );
        assert!(!result.verified && result.review_target.is_none());
        let mut silent = group("linux-x64", "a");
        silent.replacement_check = None;
        assert!(outcome("pkg", &[Installed::from(&silent)], None, false, &[]).is_none());
    }

    #[test]
    fn a_batch_names_fixed_components_while_other_checks_run() {
        let mut groups = [group("linux-x64", "ab"), group("linux-x64", "c")];
        groups[1].component = "zlib".into();
        let installed: Vec<_> = groups.iter().map(Installed::from).collect();
        let line = |status: &str, per_platform: bool| {
            let mut fixed = row(2, "", "", "");
            fixed["fixes_component"] = json!(true);
            let candidate = if per_platform {
                let mut profile = on("linux-x64", &[fixed]);
                profile["status"] = json!(status);
                upgrade("2", &[profile])
            } else {
                whole("2", status, &[fixed])
            };
            let guidance: Guidance = serde_json::from_value(json!({
                "status": "checks_in_progress", "coverage_gaps": [], "upstream_releases": [],
                "candidates": [candidate]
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
            let text = line(status, false);
            assert!(text.contains(verdict) && text.ends_with(fixes), "{text}");
            // A platform's count needs its comparison.
            let text = line(status, true);
            assert!(
                text.contains(verdict) && !text.contains("components"),
                "{text}"
            );
        }
        for status in ["incompatible_platform", "future_status"] {
            let text = line(status, false);
            assert!(!text.contains("components"), "{text}");
        }
    }
}

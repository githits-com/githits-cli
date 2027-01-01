//! What GitHits could not decide, for single reports and batch targets.
//! The backend decides which advisories are undecided; text gives each one
//! once, where a reader needs it.
use super::coverage_text::{Components, is_in_rows};
use super::origins::gap_lines;
use super::platforms::{
    At, ComponentRow, checked_platforms, every_platform_line, fold_rows, folded_line, heading,
    id_line, merge_platforms, platform_names,
};
use super::report_call;
use super::severity::{BANDS, Rated, compare_libraries};
use super::text::{
    VulnerabilitySyntax, lookup_line, mentions_advisory_id, plural, prose, retry_minute,
    verbose_flag,
};
use super::upgrades::{Installed, distinct, group_by, platform_name};
use crate::sanitize;
use githits_api::{
    PackageComponentCoverage, VulnerabilityComponentCoverage as Coverage,
    VulnerabilityCoverageGap as Gap, VulnerabilityDistributionOrigin,
    VulnerabilityMatchedSeverity as Severity, VulnerabilityUpgradeGuidance,
};
use std::collections::{BTreeMap, BTreeSet, HashSet};

/// What a report knows and lists, against which its open checks are placed.
pub(super) struct Known<'a> {
    pub rows: &'a [Coverage],
    pub gaps: &'a [Gap],
    pub installed: &'a [Installed<'a>],
    /// The names of each listed finding that is undecided; none for the others.
    pub findings: Vec<Vec<&'a str>>,
    pub related: Vec<Vec<&'a str>>,
    /// The names of the listed advisories that affect the package itself.
    pub affected: Vec<&'a str>,
    /// Whether every advisory that affects the release is known by name.
    pub all_affected_known: bool,
    /// Whether anything is confirmed to affect the release.
    pub confirmed: bool,
    /// Whether the scope shows bundled components. Where it does not, those that
    /// are possibly affected count as undecided.
    pub shows_bundled: bool,
    pub severity_filtered: bool,
    pub verbose: bool,
    /// Whether the text of an affected row names a row's unchecked patches.
    pub patches_stated: &'a dyn Fn(&Coverage) -> bool,
    /// Origins that the text of an affected row details.
    pub origins_stated: HashSet<&'a VulnerabilityDistributionOrigin>,
    /// The release as `registry:name@version`.
    pub target: String,
    pub syntax: VulnerabilitySyntax,
}

/// The open checks of a report, each in the one place that prints it.
#[derive(Default)]
pub(super) struct Open<'a> {
    /// How many bundled advisories possibly affect the release.
    pub possible: usize,
    /// What GitHits could not decide about bundled components.
    pub statement: Option<String>,
    /// The call that gives the reasons.
    pub command: Option<String>,
    /// Why each finding, and each related advisory, is undecided.
    pub findings: Vec<Option<String>>,
    pub related: Listed,
    /// The bundled components that each finding is undecided for, when nothing
    /// outside them leaves it open.
    pub headings: Vec<Option<String>>,
    /// Checks about an affected component that name no advisory.
    pub component_checks: Vec<&'a Gap>,
    /// Each undecided component with its reasons, in verbose text.
    pub components: Vec<String>,
    /// The checks that those rows can print.
    pub component_gaps: Vec<Gap>,
    /// Undecided advisories that nothing else in the report lists.
    pub advisories: Vec<String>,
    /// Checks about the release, or about components it lists nowhere.
    pub release_checks: Vec<String>,
    /// The undecided advisories with a check outside the component rows.
    pub outside: usize,
    possible_rows: Vec<&'a Coverage>,
    still_checked: bool,
    checked_platforms: Vec<&'a str>,
    severity_filtered: bool,
    confirmed: bool,
    verbose: bool,
}

/// Reasons for the entries of a list.
#[derive(Default)]
pub(super) struct Listed {
    /// Reasons that several entries share, with the entries' IDs unless it is
    /// about all of them.
    pub shared: Vec<(String, Vec<String>)>,
    pub reasons: Vec<Option<String>>,
}

impl Listed {
    fn is_empty(&self) -> bool {
        self.reasons.iter().all(Option::is_none)
    }
}

impl<'a> Open<'a> {
    pub fn new(known: &Known<'a>) -> Self {
        let rows = known.rows;
        let lookup = known.syntax == VulnerabilitySyntax::Cli;
        // A check whose advisories are all decided would present them as undecided.
        let gaps: Vec<_> = known
            .gaps
            .iter()
            .filter(|gap| {
                gap.undecided_advisory_ids
                    .as_ref()
                    .is_none_or(|ids| !ids.is_empty())
            })
            .collect();
        let (checks, advisory_gaps): (Vec<_>, Vec<_>) =
            gaps.iter().copied().partition(|gap| is_release_check(gap));
        let outside: HashSet<_> = listed_ids(advisory_gaps.iter().copied(), rows).collect();
        let owned: Vec<Gap> = advisory_gaps.iter().copied().cloned().collect();
        let (direct, rest) = place(&owned, &known.findings, known.verbose);
        // The list of findings has no heading for a reason that several share.
        let (findings, rest) = if direct.shared.is_empty() {
            (direct.reasons, rest)
        } else {
            (Vec::new(), owned)
        };
        let headings: Vec<_> = known
            .findings
            .iter()
            .map(|names| {
                (!names.iter().any(|id| outside.contains(id)))
                    .then(|| components_heading(names, rows))
                    .flatten()
            })
            .collect();
        let (related, rest) = place(&rest, &known.related, known.verbose);

        let possible_rows: Vec<_> = rows
            .iter()
            .filter(|row| known.shows_bundled && !row.version_matched_advisory_ids.is_empty())
            .collect();
        let possible: HashSet<_> = possible_rows
            .iter()
            .flat_map(|row| &row.version_matched_advisory_ids)
            .map(String::as_str)
            .collect();
        let confirmed: HashSet<_> = known
            .affected
            .iter()
            .copied()
            .chain(
                known
                    .installed
                    .iter()
                    .flat_map(|group| group.ids)
                    .map(String::as_str),
            )
            .collect();
        let mut listed = possible.clone();
        // With nothing confirmed the statement opens the report and counts these.
        if known.confirmed {
            listed.extend(known.findings.iter().flatten().copied());
            if !known.verbose {
                listed.extend(listed_ids(rest.iter(), rows));
            }
        }
        let kind = if !listed.is_empty() {
            " other"
        } else if !confirmed.is_empty() && known.all_affected_known {
            " more"
        } else {
            ""
        };
        let checked = checked_platforms(known.installed, rows);
        let mut undecided = undecided_statement(rows, &[], &checked, kind, |id| {
            !confirmed.contains(id) && !listed.contains(id)
        });
        if known.verbose {
            let ids = rows.iter().flat_map(|row| &row.advisory_ids);
            undecided = with_affected(undecided, ids.map(String::as_str), &confirmed);
        }
        let again = (!known.verbose
            && gaps.iter().any(|gap| {
                in_component_row(gap, rows) && gap.progress.as_deref() == Some("request_again")
            }))
        .then(|| {
            format!(
                "Some checks can be requested again; {} shows when.",
                verbose_flag(known.syntax)
            )
        });
        let in_rows: HashSet<_> = rows.iter().flat_map(|row| &row.advisory_ids).collect();
        let bundled_findings = known.confirmed
            && known
                .findings
                .iter()
                .flatten()
                .any(|id| in_rows.contains(&(*id).to_owned()));
        let call = format!(
            "{} {}",
            report_call(&known.target, known.syntax),
            verbose_flag(known.syntax)
        );
        let command = if undecided.is_some() || !possible.is_empty() {
            Some(format!("{REASONS_AND_IDS}{call}"))
        } else {
            bundled_findings.then(|| format!("{REASONS}{call}"))
        };
        let statement = command.is_some().then(|| {
            undecided
                .into_iter()
                .chain(again)
                .collect::<Vec<_>>()
                .join(" ")
        });

        // A scope without affected components has no section to hold their checks.
        let shown = if known.shows_bundled {
            known.installed
        } else {
            &[]
        };
        let mut component_checks = checks_of(&checks, shown.iter(), |_| true);
        // A check of a component whose undecided advisories are counted is left
        // to verbose text, which lists those with it.
        let undecided_rows = rows.iter().filter(|row| row.unresolved_advisory_count > 0);
        let counted = checks_of(&checks, undecided_rows, |_| true);
        let mut components = Vec::new();
        if known.verbose {
            component_checks.retain(|check| !counted.iter().any(|own| std::ptr::eq(*own, *check)));
            let heads = [
                statement.clone().filter(|text| !text.is_empty()),
                (!possible.is_empty()).then(|| {
                    "The reasons below include those of the possibly affected advisories.".into()
                }),
                bundled_findings.then(|| {
                    "The reasons below include those of the undecided advisories listed above."
                        .into()
                }),
            ];
            let heads: Vec<_> = heads.into_iter().flatten().collect();
            components = Components {
                rows,
                gaps: &rest,
                checks: &counted,
                statement: (!heads.is_empty()).then(|| heads.join(" ")),
                gap_origins: gaps
                    .iter()
                    .flat_map(|gap| &gap.distribution_origins)
                    .collect(),
                possible_listed: known.shows_bundled,
                patches_stated: known.patches_stated,
                upgrade: None,
                origins_stated: &known.origins_stated,
            }
            .lines();
        }
        let release: Vec<_> = checks
            .into_iter()
            .filter(|check| {
                !component_checks
                    .iter()
                    .chain(&counted)
                    .any(|own| std::ptr::eq(*own, *check))
            })
            .collect();
        Self {
            possible: possible.len(),
            statement: statement.filter(|text| !text.is_empty()),
            command: command.filter(|_| !known.verbose),
            findings,
            headings,
            related,
            component_checks,
            components,
            advisories: if known.verbose {
                let open = rest.iter().filter(|gap| !is_in_rows(gap, rows));
                coverage_gaps(open, lookup, &[], true)
            } else {
                let open = rest.iter().filter(|gap| !in_component_row(gap, rows));
                coverage_gaps(open, lookup, rows, false)
            },
            component_gaps: if known.verbose { rest } else { Vec::new() },
            release_checks: release_checks(&release, known.verbose),
            outside: outside.len(),
            // Where a row has others that the statement counts, that one says it.
            still_checked: possible_rows.iter().any(|row| {
                row.continuing_advisory_count > 0
                    && row.advisory_ids.iter().all(|id| {
                        row.version_matched_advisory_ids.contains(id)
                            || confirmed.contains(id.as_str())
                    })
            }),
            possible_rows,
            checked_platforms: checked,
            severity_filtered: known.severity_filtered,
            confirmed: known.confirmed,
            verbose: known.verbose,
        }
    }

    /// Whether the report says somewhere what is not decided.
    pub fn explained(&self) -> bool {
        self.statement.is_some()
            || self.possible > 0
            || self.findings.iter().any(Option::is_some)
            || !self.related.is_empty()
            || !self.component_checks.is_empty()
            || !self.components.is_empty()
            || !self.advisories.is_empty()
            || !self.release_checks.is_empty()
    }

    /// Whether text lists reasons that verbose text gives in full.
    pub fn has_reasons(&self) -> bool {
        self.findings.iter().any(Option::is_some)
            || !self.related.is_empty()
            || !self.advisories.is_empty()
            || !self.release_checks.is_empty()
    }

    /// `verdict`, with what is possibly affected or undecided when nothing is
    /// confirmed, as one sentence if short.
    pub fn with_verdict(&self, verdict: &str) -> String {
        let scope = if self.severity_filtered {
            " of any severity"
        } else {
            ""
        };
        // Only that verdict counts the same advisories.
        let noun = if verdict == super::outcome::NONE_CONFIRMED && scope.is_empty() {
            ""
        } else {
            plural(self.possible as u64, " advisory", " advisories")
        };
        let possible = (self.possible > 0).then(|| {
            format!(
                "{}{noun}{scope} possibly {} bundled components.",
                self.possible,
                plural(self.possible as u64, "affects", "affect")
            )
        });
        let open = possible
            .into_iter()
            .chain(self.statement.clone())
            .collect::<Vec<_>>()
            .join(" ");
        if open.is_empty() || verdict.is_empty() {
            return format!("{verdict}{open}");
        }
        match verdict.strip_suffix('.') {
            Some(clause) if !clause.contains(['.', ';']) => format!("{clause}; {open}"),
            _ => format!("{verdict} {open}"),
        }
    }

    /// Bundled components whose version is in a published range while GitHits
    /// could not confirm the shipped code. `above` is the affected section.
    /// Only verbose text has the IDs.
    pub fn possible_section(&self, above: &[String]) -> Vec<String> {
        let possible = &self.possible_rows;
        if possible.is_empty() {
            return Vec::new();
        }
        let platforms = distinct(possible.iter().map(|row| row.platform.as_str()));
        // As for affected components, one platform is in the heading.
        let checked = if platforms.len() == 1 {
            &platforms
        } else {
            &self.checked_platforms
        };
        let mut merged = merge_platforms(possible.iter().copied(), |own| {
            own.iter()
                .map(|row| {
                    (
                        &row.version_matched_advisory_ids,
                        &row.version_matched_severity,
                    )
                })
                .collect::<Vec<_>>()
        });
        merged.sort_by(|a, b| {
            let count = |row: &[&Coverage]| row[0].version_matched_advisory_ids.len();
            compare_libraries(
                &[most_severe(&a[0].version_matched_severity)],
                &[most_severe(&b[0].version_matched_severity)],
            )
            .then_with(|| count(b).cmp(&count(a)))
        });
        let running = if self.still_checked {
            " Some are still being checked; read again later."
        } else {
            ""
        };
        let mut lines = vec![
            heading("Possibly affected bundled components", &platforms),
            format!(
                "  Not confirmed: published version ranges include these versions, but GitHits could not confirm that the shipped code is affected.{running}"
            ),
        ];
        let names = |row: &[&Coverage]| {
            platform_names(row.iter().map(|row| row.platform.as_str()), checked)
        };
        let all_names: Vec<_> = merged.iter().map(|row| names(row)).collect();
        lines.extend(every_platform_line(&all_names, above));
        // Versions of a library stay together, as in the affected rows.
        for (_, versions) in group_by(merged, |row| row[0].component.as_str()) {
            for (row, folded) in fold_rows(versions, |row| {
                row[0]
                    .version_matched_advisory_ids
                    .iter()
                    .map(|id| (id.as_str(), String::new()))
                    .collect()
            }) {
                let first = row[0];
                let severity = &first.version_matched_severity;
                lines.push(
                    ComponentRow {
                        component: &first.component,
                        version: &first.component_version,
                        platforms: names(&row),
                        count: first.version_matched_advisory_ids.len(),
                        qualifier: if self.severity_filtered {
                            " of any severity"
                        } else {
                            ""
                        },
                        spread: bands(severity)
                            .filter(|(_, count)| *count > 0)
                            .map(|(band, count)| format!("{count} {band}"))
                            .collect::<Vec<_>>()
                            .join(", "),
                        highest: severity.highest_score,
                    }
                    .line(),
                );
                let ids = &first.version_matched_advisory_ids;
                if self.verbose {
                    let ids: Vec<_> = ids.iter().map(String::as_str).collect();
                    lines.push(id_line(&ids, "    "));
                }
                lines.extend(folded.iter().map(|smaller| {
                    let own = &smaller[0].version_matched_advisory_ids;
                    // Naming the others needs a list to compare them with.
                    let missing: Vec<_> = ids
                        .iter()
                        .filter(|id| self.verbose && !own.contains(id))
                        .map(String::as_str)
                        .collect();
                    folded_line(
                        smaller.iter().map(|row| row.platform.as_str()),
                        own.len(),
                        smaller[0].version_matched_severity.highest_score,
                        &missing,
                    )
                }));
            }
        }
        // Without a statement the call is only about these.
        if self.confirmed && self.statement.is_none() {
            lines.extend(self.command.iter().map(|command| format!("  {command}")));
        }
        lines
    }

    /// What follows the findings: undecided advisories first, then checks about
    /// the release. With nothing confirmed the opening holds the statement.
    pub fn sections(&self) -> Vec<Vec<String>> {
        let statement = if self.verbose {
            self.components.clone()
        } else if self.confirmed && (self.statement.is_some() || self.possible == 0) {
            self.statement
                .iter()
                .chain(&self.command)
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        let mut sections = [
            self.advisories.clone(),
            statement,
            self.release_checks.clone(),
        ];
        if self.verbose {
            sections.swap(0, 1);
        }
        sections
            .into_iter()
            .filter(|section| !section.is_empty())
            .collect()
    }
}

/// Names the bundled components, with their platforms, that leave one of these
/// advisories undecided.
fn components_heading(names: &[&str], rows: &[Coverage]) -> Option<String> {
    let own = rows
        .iter()
        .filter(|row| row.advisory_ids.iter().any(|id| names.contains(&&**id)));
    let components: Vec<_> = merge_platforms(own, |_| ())
        .iter()
        .map(|row| {
            let platforms: Vec<_> = row.iter().map(|row| platform_name(&row.platform)).collect();
            format!(
                "{} {} ({})",
                prose(&row[0].component),
                sanitize(&row[0].component_version),
                platforms.join(", ")
            )
        })
        .collect();
    (!components.is_empty()).then(|| format!("Undecided for bundled {}:", components.join("; ")))
}

pub(crate) const FINDINGS_LABEL: &str = "Advisories and fixes: ";
pub(crate) const REASONS_AND_IDS: &str = "Reasons and IDs: ";
/// When the text already lists every ID.
const REASONS: &str = "Reasons: ";

/// A row with a command stays whole, so that it can be pasted.
pub(crate) fn is_command_row(line: &str) -> bool {
    let row = line.trim_start();
    row.starts_with("Details: githits vulns ")
        || row.starts_with(REASONS_AND_IDS)
        || row.starts_with(REASONS)
        || row.starts_with(FINDINGS_LABEL)
}

fn bands(severity: &Severity) -> impl Iterator<Item = (&'static str, u64)> {
    BANDS.into_iter().zip([
        severity.critical,
        severity.high,
        severity.medium,
        severity.low,
        severity.unscored,
    ])
}

fn most_severe(severity: &Severity) -> Rated<'static> {
    let band = bands(severity).find(|(_, count)| *count > 0);
    Rated::of(
        band.map_or("unrated", |(band, _)| band),
        severity.highest_score,
    )
}

/// The statement with how many affected advisories are among `ids` too, for text
/// that lists all of these below.
pub(super) fn with_affected<'i>(
    statement: Option<String>,
    ids: impl Iterator<Item = &'i str>,
    confirmed: &HashSet<&str>,
) -> Option<String> {
    let both = ids
        .filter(|id| confirmed.contains(id))
        .collect::<HashSet<_>>()
        .len() as u64;
    if both == 0 {
        return statement;
    }
    let both = format!(
        "{both} of the affected advisories {} also undecided for another component, version or platform.",
        plural(both, "is", "are")
    );
    Some(statement.map_or(both.clone(), |text| format!("{text} {both}")))
}

/// The one statement about bundled advisories GitHits could not decide. Rows for
/// several platforms can share an advisory, so it counts each `counted` one once,
/// then per platform where they differ. `unlisted` ones are in no row, so with any
/// there are no counts per platform.
pub(super) fn undecided_statement(
    rows: &[Coverage],
    unlisted: &[&str],
    checked: &[&str],
    kind: &str,
    counted: impl Fn(&str) -> bool,
) -> Option<String> {
    let ids = |own: &[&Coverage]| -> BTreeSet<String> {
        own.iter()
            .flat_map(|row| &row.advisory_ids)
            .filter(|id| counted(id))
            .cloned()
            .collect()
    };
    let all: Vec<_> = rows.iter().collect();
    let mut every = ids(&all);
    every.extend(
        unlisted
            .iter()
            .filter(|id| counted(id))
            .map(|id| (*id).to_owned()),
    );
    let count = every.len();
    if count == 0 {
        return None;
    }
    // The backend counts these per row: rows that share advisories have no sum,
    // and a row with an advisory left out above has no count of its own.
    let pending: Vec<_> = rows
        .iter()
        .filter(|row| row.continuing_advisory_count > 0 && !ids(&[row]).is_empty())
        .collect();
    let mut seen = HashSet::new();
    let exact = pending
        .iter()
        .flat_map(|row| row.advisory_ids.iter().collect::<BTreeSet<_>>())
        .all(|id| counted(id) && seen.insert(id));
    let continuing = if pending.is_empty() {
        String::new()
    } else {
        let running = if exact {
            let sum: u64 = pending
                .iter()
                .map(|row| row.continuing_advisory_count)
                .sum();
            sum.to_string()
        } else {
            "some".into()
        };
        format!(" ({running} still being checked; read again later)")
    };
    // A file for any platform is part of each platform's result.
    let mut places = Vec::new();
    if unlisted.is_empty() && !checked.contains(&"any") {
        let open = rows.iter().filter(|row| row.unresolved_advisory_count > 0);
        let platforms = group_by(open, |row| row.platform.as_str())
            .into_iter()
            .map(|(platform, own)| (platform, ids(&own)))
            .filter(|(_, ids)| !ids.is_empty());
        places = group_by(platforms, |(_, ids)| ids.clone())
            .into_iter()
            .map(|(ids, own)| {
                let own = own.iter().map(|(platform, _)| *platform);
                (ids.len(), platform_names(own, checked))
            })
            .collect();
    }
    let places = match places.as_slice() {
        [] => String::new(),
        [(_, names)] if names.is_empty() => String::new(),
        [(_, names)] => format!(" on {names}"),
        several => {
            let several: Vec<_> = several
                .iter()
                .map(|(count, names)| format!("{count} on {names}"))
                .collect();
            format!(": {}", several.join("; "))
        }
    };
    Some(undecided_sentence(count as u64, kind, &continuing, &places))
}

/// `kind` is empty, ` more` or ` other`, by what the count adds to.
pub(crate) fn undecided_sentence(count: u64, kind: &str, continuing: &str, places: &str) -> String {
    let noun = plural(count, "advisory applies", "advisories apply");
    format!("GitHits could not determine whether {count}{kind} bundled {noun}{continuing}{places}.")
}

/// ` (1 malware, 2 high)`, or nothing when every count is zero.
pub(crate) fn severity_split(severity: &Severity, malware: u64) -> String {
    let counts: Vec<_> = std::iter::once(("malware", malware))
        .chain(bands(severity))
        .filter(|(_, count)| *count > 0)
        .map(|(band, count)| format!("{count} {band}"))
        .collect();
    if counts.is_empty() {
        String::new()
    } else {
        format!(" ({})", counts.join(", "))
    }
}

pub(super) fn advisory_id(gap: &Gap) -> Option<&str> {
    gap.advisory_id.as_deref().filter(|id| !id.is_empty())
}

/// Whether a check is about this component, version and platform. One without a
/// platform is the same on several, and its message names them.
fn is_about(gap: &Gap, row: &Coverage) -> bool {
    gap.component.as_ref() == Some(&row.component)
        && gap.component_version.as_ref() == Some(&row.component_version)
        && gap
            .platform
            .as_ref()
            .is_none_or(|platform| *platform == row.platform)
}

/// Whether a component row replaces this check of its advisories.
fn in_component_row(gap: &Gap, rows: &[Coverage]) -> bool {
    (advisory_id(gap).is_some() || gap.advisory_count.is_some())
        && rows.iter().any(|row| is_about(gap, row))
}

/// The undecided advisories a check names and no component row lists.
fn gap_ids<'g>(gap: &'g Gap, rows: &[Coverage]) -> Vec<&'g str> {
    match advisory_id(gap) {
        Some(id) => vec![id],
        None if rows.iter().any(|row| is_about(gap, row)) => Vec::new(),
        None => gap
            .undecided_advisory_ids
            .iter()
            .flatten()
            .map(String::as_str)
            .collect(),
    }
}

fn listed_ids<'g>(
    gaps: impl Iterator<Item = &'g Gap>,
    rows: &[Coverage],
) -> impl Iterator<Item = &'g str> {
    gaps.filter(|gap| !in_component_row(gap, rows))
        .flat_map(|gap| gap_ids(gap, rows))
}

/// The checks about these entries. Each goes to the first one it is about, so
/// that it prints once, and is returned when that one is `own`. A check without
/// a version goes with none: only the backend knows which one it is about.
pub(super) fn checks_of<'g, 'e, T: At + 'e>(
    checks: &[&'g Gap],
    entries: impl Iterator<Item = &'e T> + Clone,
    own: impl Fn(&'e T) -> bool,
) -> Vec<&'g Gap> {
    checks
        .iter()
        .copied()
        .filter(|check| {
            let (Some(component), Some(version)) = (&check.component, &check.component_version)
            else {
                return false;
            };
            entries
                .clone()
                .find(|entry| {
                    entry.component().eq_ignore_ascii_case(component)
                        && entry.version() == version
                        && check
                            .platform
                            .as_ref()
                            .is_none_or(|name| name == entry.platform())
                })
                .is_some_and(&own)
        })
        .collect()
}

/// The checks of one row (`own`, of all `entries`) that name no advisory. A
/// check that is not about every platform of the row names its own.
pub(super) fn component_check_lines<T: At>(
    checks: &[&Gap],
    entries: &[&T],
    own: &[&T],
    verbose: bool,
) -> Vec<String> {
    let checks = checks_of(checks, entries.iter().copied(), |entry| {
        own.iter().any(|group| std::ptr::eq(*group, entry))
    });
    let platforms = distinct(own.iter().map(|group| group.platform()));
    let text = |check: &&Gap| {
        (
            guidance(&[check], verbose),
            origins(&[check], "      ", verbose),
        )
    };
    group_by(checks, text)
        .into_iter()
        .flat_map(|((text, origins), same)| {
            let about: Vec<_> = same
                .iter()
                .filter_map(|check| check.platform.as_deref())
                .collect();
            let names = if platforms.len() > 1 && about.len() == same.len() {
                platform_names(about, &platforms)
            } else {
                String::new()
            };
            let names = if names.is_empty() {
                names
            } else {
                format!(" ({names})")
            };
            std::iter::once(format!("    Check incomplete{names}: {text}")).chain(origins)
        })
        .collect()
}

/// The origins of checks with the same guidance, each once.
fn origins(gaps: &[&Gap], indent: &str, verbose: bool) -> Vec<String> {
    let own = gaps.iter().filter(|_| verbose);
    distinct(own.flat_map(|gap| gap_lines(&gap.distribution_origins, indent)))
}

/// The checks of a package overview that name no advisory. Its counts of the
/// undecided components (`rows`) stand for theirs, except in verbose text.
pub(crate) fn release_check_lines(
    gaps: &[Gap],
    rows: &[PackageComponentCoverage],
    verbose: bool,
) -> Vec<String> {
    let mut checks: Vec<_> = gaps.iter().filter(|gap| is_release_check(gap)).collect();
    if !verbose {
        let rows = rows.iter().filter(|row| row.unresolved_advisory_count > 0);
        let counted = checks_of(&checks, rows, |_| true);
        checks.retain(|check| !counted.iter().any(|other| std::ptr::eq(*other, *check)));
    }
    release_checks(&checks, verbose)
}

pub(super) fn release_checks(checks: &[&Gap], verbose: bool) -> Vec<String> {
    let (components, release): (Vec<_>, Vec<_>) = checks
        .iter()
        .copied()
        .partition(|check| check.component.is_some());
    let with_origins = |text: String, check: &Gap| {
        let origins = origins(&[check], "  ", verbose);
        std::iter::once(text)
            .chain(origins)
            .collect::<Vec<_>>()
            .join("\n")
    };
    let mut lines = Vec::new();
    let mut section = |title: &str, own: Vec<String>| {
        if !own.is_empty() {
            if !lines.is_empty() {
                lines.push(String::new());
            }
            lines.push(title.to_owned());
            let own = distinct(own);
            let own = own.iter().flat_map(|text| text.split('\n'));
            lines.extend(own.map(|line| format!("  {line}")));
        }
    };
    section(
        "Incomplete checks for bundled components",
        components
            .iter()
            .map(|check| {
                let mut name = prose(check.component.as_deref().unwrap_or_default());
                if let Some(version) = &check.component_version {
                    name.push_str(&format!(" {}", sanitize(version)));
                }
                if let Some(platform) = &check.platform {
                    name.push_str(&format!(" ({})", platform_name(platform)));
                }
                let text = format!("{name}: {}", guidance(&[check], verbose));
                with_origins(text, check)
            })
            .collect(),
    );
    section(
        "Incomplete checks for this release",
        if verbose {
            let text = |check: &&Gap| with_origins(guidance(&[check], true), check);
            release.iter().map(text).collect()
        } else {
            coverage_gaps(release.into_iter(), false, &[], false)
        },
    );
    lines
}

/// Put each check under the listed advisory it is about. `listed` holds each
/// entry's names, its ID first. Guidance about several heads the list, and the
/// checks of advisories the report does not list are returned.
/// Verbose text keeps a check with origins apart, to detail them.
fn place(gaps: &[Gap], listed: &[Vec<&str>], verbose: bool) -> (Listed, Vec<Gap>) {
    let mut rest = Vec::new();
    let mut checks = Vec::new();
    for gap in gaps {
        let detailed = verbose && !gap.distribution_origins.is_empty();
        let ids = if gap.component.is_some() || detailed {
            Vec::new()
        } else {
            gap_ids(gap, &[])
        };
        let entries: Vec<_> = listed
            .iter()
            .enumerate()
            .filter(|(_, names)| ids.iter().any(|id| names.contains(id)))
            .map(|(index, _)| index)
            .collect();
        if entries.is_empty() {
            rest.push(gap.clone());
            continue;
        }
        let left: Vec<_> = ids
            .iter()
            .filter(|id| !listed.iter().any(|names| names.contains(id)))
            .map(|id| (*id).to_owned())
            .collect();
        if !left.is_empty() {
            rest.push(Gap {
                undecided_advisory_ids: Some(left),
                ..gap.clone()
            });
        }
        checks.push((gap, entries));
    }
    let groups = group_guidance(checks, verbose);
    // Under a shared reason, an entry without one of its own prints none.
    let shared = groups.iter().any(|(_, members, _)| members.len() > 1);
    let mut placed = Listed {
        shared: Vec::new(),
        reasons: vec![shared.then(String::new); listed.len()],
    };
    for (text, mut members, _) in groups {
        if let [entry] = members.as_slice() {
            placed.reasons[*entry] = Some(text);
            continue;
        }
        members.sort_unstable();
        let ids = if members.len() == listed.len() {
            Vec::new()
        } else {
            let first = |index: usize| listed[index].first();
            members
                .into_iter()
                .filter_map(first)
                .map(|id| sanitize(id))
                .collect()
        };
        placed.shared.push((text, ids));
    }
    (placed, rest)
}

/// Each distinct guidance once, with every member it is about: an advisory ID
/// or a list position. Guidance about the same members reads as one, and the
/// widest comes first.
fn group_guidance<T: Ord + Copy>(
    checks: Vec<(&Gap, Vec<T>)>,
    verbose: bool,
) -> Vec<(String, Vec<T>, Vec<&Gap>)> {
    let uses = group_by(checks, |(gap, _)| {
        (guidance(&[gap], verbose), origins(&[gap], "", verbose))
    });
    let uses = uses.into_iter().map(|(_, own)| {
        let gap = own[0].0;
        (
            gap,
            distinct(own.into_iter().flat_map(|(_, members)| members)),
        )
    });
    let sorted = |(_, members): &(&Gap, Vec<T>)| {
        let mut members = members.clone();
        members.sort_unstable();
        members
    };
    let mut groups = group_by(uses, sorted);
    groups.sort_by(|(a, _), (b, _)| {
        b.len()
            .cmp(&a.len())
            .then_with(|| a.first().cmp(&b.first()))
    });
    groups
        .into_iter()
        .map(|(_, mut own)| {
            let gaps: Vec<_> = own.iter().map(|(gap, _)| *gap).collect();
            (guidance(&gaps, verbose), own.swap_remove(0).1, gaps)
        })
        .collect()
}

/// Whether a check is about the release rather than any advisory.
pub(crate) fn is_release_check(gap: &Gap) -> bool {
    advisory_id(gap).is_none()
        && gap.advisory_count.is_none()
        && gap.undecided_advisory_ids.is_none()
}

/// Verbose text prints a component's reasons beside its checks, so there a check
/// says only what it adds to them.
pub(super) fn beside_reasons(gaps: &mut [Gap]) {
    for gap in gaps {
        if let Some(message) = &mut gap.additional_message {
            std::mem::swap(message, &mut gap.message);
        }
    }
}

/// The same for the checks of each suggested upgrade.
pub(super) fn upgrades_beside_reasons(guidance: &mut VulnerabilityUpgradeGuidance) {
    for candidate in &mut guidance.candidates {
        beside_reasons(candidate.coverage_gaps.as_deref_mut().unwrap_or_default());
        for profile in candidate.profiles.iter_mut().flatten() {
            beside_reasons(&mut profile.coverage_gaps);
        }
    }
}

/// Checks grouped by guidance under the number of advisories they leave
/// undecided. Checks overlap, so the header counts IDs, and gives no number when
/// a group names none. Checks about no advisory follow, uncounted.
pub(super) fn coverage_gaps<'g>(
    gaps: impl Iterator<Item = &'g Gap>,
    lookup: bool,
    rows: &[Coverage],
    verbose: bool,
) -> Vec<String> {
    let mut checks = Vec::new();
    let mut unnamed = BTreeMap::new();
    let mut countable = true;
    for gap in gaps {
        let ids = gap_ids(gap, rows);
        if ids.is_empty() {
            let origins = origins(&[gap], "    ", verbose);
            unnamed.insert(guidance(&[gap], verbose), origins);
            countable &=
                gap.advisory_count.unwrap_or(0) == 0 || rows.iter().any(|row| is_about(gap, row));
        } else {
            checks.push((gap, ids));
        }
    }
    // Groups keep the backend's ID order; single advisories follow by ID.
    checks.sort_by_key(|(gap, _)| advisory_id(gap));
    let undecided: HashSet<_> = checks
        .iter()
        .flat_map(|(_, ids)| ids.iter().copied())
        .collect();
    // A grouped message can name some of its advisories, so its IDs stay a row.
    let grouped: HashSet<_> = checks
        .iter()
        .filter(|(gap, _)| advisory_id(gap).is_none())
        .flat_map(|(_, ids)| ids.iter().copied())
        .collect();
    let mut lines = Vec::new();
    if !undecided.is_empty() {
        lines.push(if countable {
            let count = undecided.len() as u64;
            format!(
                "{count} undecided {}",
                plural(count, "advisory", "advisories")
            )
        } else {
            "Undecided advisories".into()
        });
    }
    for (text, ids, gaps) in group_guidance(checks, verbose) {
        match ids.as_slice() {
            [id] if lookup => {
                lines.push(format!("  {text}"));
                lines.extend(lookup_line(&[id], true, "  "));
            }
            // Without a lookup, one ID labels its guidance unless that names it.
            [id] if !grouped.contains(id) => lines.push(if mentions_advisory_id(&text, id) {
                format!("  {text}")
            } else {
                format!("  {}: {text}", sanitize(id))
            }),
            ids => {
                lines.push(format!("  {text}"));
                lines.push(id_line(ids, "  "));
            }
        }
        lines.extend(origins(&gaps, "    ", verbose));
    }
    lines.extend(
        unnamed
            .into_iter()
            .flat_map(|(text, origins)| std::iter::once(text).chain(origins)),
    );
    lines
}

/// The message without its leading advisory ID, which the label or lookup of
/// its group names: identical causes group only without it.
pub(super) fn message(gap: &Gap) -> &str {
    advisory_id(gap)
        .and_then(|id| gap.message.strip_prefix(id)?.strip_prefix(" — "))
        .unwrap_or(&gap.message)
}

/// When to come back to a check that did not stop. The backend's next step
/// already says what to do, so only a time is added to it. Verbose text keeps
/// the exact time.
pub(super) fn retry_note(gap: &Gap, verbose: bool) -> Option<String> {
    let at = gap.retry_at.as_deref().and_then(|at| {
        if verbose {
            Some(sanitize(at))
        } else {
            retry_minute(at)
        }
    });
    let unsaid = gap.next_step.trim().is_empty();
    match (gap.progress.as_deref(), at) {
        (Some("continuing"), Some(at)) => Some(format!("Read again after {at}.")),
        (Some("continuing"), None) if unsaid => {
            Some("GitHits is still checking; read again later.".into())
        }
        (Some("request_again"), Some(at)) => Some(format!("Request again after {at}.")),
        (Some("request_again"), None) if unsaid => {
            Some("Request again to continue this check.".into())
        }
        (None, Some(at)) => Some(format!("(retry after {at}).")),
        _ => None,
    }
}

/// What each check about an affected advisory says: those about it alone, then
/// those about several. One about a component explains only its own rows.
pub(super) fn guidance_about(gaps: &[Gap], id: &str, at: &impl At) -> Vec<String> {
    let applies = |gap: &&Gap| {
        gap.component.is_none()
            || gap.component.as_deref() == Some(at.component())
                && gap.component_version.as_deref() == Some(at.version())
                && gap
                    .platform
                    .as_deref()
                    .is_none_or(|own| own == at.platform())
    };
    let (alone, several): (Vec<_>, Vec<_>) = gaps
        .iter()
        .filter(applies)
        .filter(|gap| {
            advisory_id(gap) == Some(id)
                || gap.advisory_ids.iter().flatten().any(|known| known == id)
        })
        .partition(|gap| advisory_id(gap) == Some(id));
    alone
        .into_iter()
        .chain(several)
        .map(|gap| {
            // The reasons of a component row are not beside the advisory.
            let whole = gap.additional_message.as_ref().unwrap_or(&gap.message);
            format!("{} {}", prose(whole), prose(&gap.next_step))
        })
        .collect()
}

/// Each check keeps the backend's reason and next step. One advisory's reasons
/// come first and a shared next step appears once; one with a time to come back
/// stays whole. Reason-code, then text order (UTF-16, as in TypeScript) keeps
/// identical guidance identical whatever the order of the checks.
fn guidance(gaps: &[&Gap], verbose: bool) -> String {
    let mut gaps = gaps.to_vec();
    gaps.sort_by_cached_key(|gap| {
        (
            gap.reason.clone(),
            message(gap).encode_utf16().collect::<Vec<_>>(),
        )
    });
    let (mut reasons, mut steps, mut retries) = (Vec::new(), Vec::new(), BTreeSet::new());
    for gap in gaps {
        let Some(note) = retry_note(gap, verbose) else {
            reasons.push(prose(message(gap)));
            steps.push(prose(&gap.next_step));
            continue;
        };
        let text = prose(&format!("{} {}", message(gap), gap.next_step));
        // Without a progress state the time belongs to the sentence before it.
        let text = if gap.progress.is_none() {
            text.strip_suffix('.').unwrap_or(&text)
        } else {
            &text
        };
        retries.insert(format!("{text} {note}"));
    }
    distinct(reasons)
        .into_iter()
        .chain(distinct(steps))
        .chain(retries)
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::{Value, json};

    const STEP: &str = "Check the publisher's affected releases.";

    /// A check about `id`, or about the release without one.
    fn compact_coverage_gaps(gaps: &[Gap], lookup: bool) -> Vec<String> {
        coverage_gaps(gaps.iter(), lookup, &[], false)
    }

    pub fn gap(reason: &str, message: &str, next_step: &str, id: Option<&str>) -> Gap {
        serde_json::from_value(json!({
            "check": "shipped_components", "reason": reason, "message": message,
            "next_step": next_step, "retry_at": null, "advisory_id": id,
            "advisory_count": null, "sample_advisory_ids": null
        }))
        .unwrap()
    }

    fn diverged(id: &str, message: &str) -> Gap {
        gap("diverged_git_fix_boundary", message, STEP, Some(id))
    }

    /// A row whose unresolved advisories are `ids`, of which `matched` have a
    /// version match.
    fn row(component: &str, platform: &str, ids: &[&str], matched: &[&str]) -> Value {
        json!({
            "component": component, "component_version": "1.0", "platform": platform,
            "unresolved_advisory_count": ids.len(), "continuing_advisory_count": 0,
            "member_count": 1, "unchecked_vendor_patch_member_count": 0,
            "advisory_ids": ids, "version_matched_advisory_ids": matched,
            "version_matched_severity": {
                "highest_score": 7.5, "critical": 0, "high": matched.len(), "medium": 0,
                "low": 0, "unscored": 0
            },
            "distribution_origins": []
        })
    }

    fn rows(rows: &[Value]) -> Vec<Coverage> {
        serde_json::from_value(json!(rows)).unwrap()
    }

    fn known<'a>(rows: &'a [Coverage], gaps: &'a [Gap]) -> Known<'a> {
        Known {
            rows,
            gaps,
            installed: &[],
            findings: Vec::new(),
            related: Vec::new(),
            affected: vec!["P-1"],
            all_affected_known: true,
            confirmed: true,
            shows_bundled: true,
            verbose: false,
            patches_stated: &|_| false,
            origins_stated: HashSet::new(),
            severity_filtered: false,
            target: "pypi:demo@1.0".into(),
            syntax: VulnerabilitySyntax::Cli,
        }
    }

    #[test]
    fn retry_never_suggests_a_minute_before_the_deadline() {
        for (at, shown) in [
            ("2026-12-10T23:59:00.000001Z", "2026-12-11 00:00"),
            ("2026-12-10T23:59:00.0000000001Z", "2026-12-11 00:00"),
            ("2026-12-11T00:00:00.000000+00:00", "2026-12-11 00:00"),
            ("2026-12-10T00:15:00+02:00", "2026-12-09 22:15"),
        ] {
            let mut open = gap("projection_incomplete", "Incomplete.", "Retry.", None);
            open.retry_at = Some(at.into());
            assert_eq!(
                compact_coverage_gaps(&[open], false),
                [format!("Incomplete. Retry (retry after {shown} UTC).")]
            );
        }
    }

    #[test]
    fn progress_says_when_to_come_back() {
        let at = Some("2026-12-11T00:00:00Z");
        for (progress, step, at, expected) in [
            (
                "continuing",
                "Wait.",
                at,
                "Open. Wait. Read again after 2026-12-11 00:00 UTC.",
            ),
            ("continuing", "Wait.", None, "Open. Wait."),
            (
                "continuing",
                "",
                None,
                "Open. GitHits is still checking; read again later.",
            ),
            (
                "request_again",
                "Ask.",
                at,
                "Open. Ask. Request again after 2026-12-11 00:00 UTC.",
            ),
            (
                "request_again",
                "",
                None,
                "Open. Request again to continue this check.",
            ),
            // A stopped check has no time to come back.
            ("stopped", "Look.", at, "Open. Look."),
        ] {
            let mut open = gap("r", "Open.", step, None);
            open.progress = Some(progress.into());
            open.retry_at = at.map(Into::into);
            assert_eq!(compact_coverage_gaps(&[open], false), [expected]);
        }
    }

    #[test]
    fn identical_guidance_groups_under_a_count_of_advisories() {
        let gaps = [
            diverged("CVE-3", "Needs evidence."),
            diverged("CVE-1", "CVE-1 — Needs  release\nevidence."),
            diverged("CVE-2", "Needs release evidence."),
            // Two checks of one advisory count it once.
            diverged("CVE-2", "Needs release evidence."),
        ];
        let group = [
            "3 undecided advisories".to_owned(),
            format!("  Needs release evidence. {STEP}"),
            "  IDs: CVE-1, CVE-2".into(),
        ];
        let mcp = compact_coverage_gaps(&gaps, false);
        assert_eq!(mcp[..3], group);
        assert_eq!(mcp[3..], [format!("  CVE-3: Needs evidence. {STEP}")]);
        let cli = compact_coverage_gaps(&gaps, true);
        assert_eq!(cli[..3], group);
        assert_eq!(
            cli[3..],
            [
                format!("  Needs evidence. {STEP}"),
                "  Details: githits vulns CVE-3".into()
            ]
        );
    }

    #[test]
    fn a_label_names_only_an_advisory_the_guidance_does_not() {
        for (id, message, label) in [
            (
                "CVE-2024-1000",
                "A Git scope for CVE-2024-1000 is open.",
                "",
            ),
            // A longer ID that contains it does not name it.
            (
                "CVE-2024-1000",
                "A Git scope for CVE-2024-10001 is open.",
                "CVE-2024-1000: ",
            ),
        ] {
            assert_eq!(
                compact_coverage_gaps(&[diverged(id, message)], false)[1..],
                [format!("  {label}{message} {STEP}")]
            );
        }
    }

    #[test]
    fn a_group_without_ids_leaves_no_number() {
        let mut group = gap("r", "Several are open.", "Look.", None);
        group.advisory_count = Some(4);
        assert_eq!(
            compact_coverage_gaps(&[group.clone(), diverged("CVE-1", "Open.")], false),
            [
                "Undecided advisories".to_owned(),
                format!("  CVE-1: Open. {STEP}"),
                "Several are open. Look.".into(),
            ]
        );
        group.undecided_advisory_ids = Some(vec!["CVE-2".into(), "CVE-3".into()]);
        assert_eq!(
            compact_coverage_gaps(&[group], true),
            [
                "2 undecided advisories",
                "  Several are open. Look.",
                "  IDs: CVE-2, CVE-3"
            ]
        );
    }

    #[test]
    fn the_statement_counts_an_advisory_once_and_names_differing_platforms() {
        let statement = |rows: &[Coverage]| Open::new(&known(rows, &[])).statement.unwrap();
        let same = rows(&[
            row("zlib", "linux-x64", &["A", "B"], &[]),
            row("zlib", "windows-x64", &["A", "B"], &[]),
        ]);
        assert_eq!(
            statement(&same),
            "GitHits could not determine whether 2 more bundled advisories apply."
        );
        let mut running = row("zlib", "windows-x64", &["A"], &[]);
        running["continuing_advisory_count"] = json!(1);
        let differ = rows(&[row("zlib", "linux-x64", &["A", "B", "P-1"], &[]), running]);
        assert_eq!(
            statement(&differ),
            "GitHits could not determine whether 2 more bundled advisories apply (1 still being checked; read again later): 2 on Linux x64; 1 on Windows x64."
        );
    }

    #[test]
    fn possibly_affected_components_leave_the_undecided_count() {
        let coverage = rows(&[
            row("krb5", "linux-x64", &["A", "B", "C", "D"], &["A", "B", "C"]),
            row("krb5", "windows-x64", &["A", "B"], &["A", "B"]),
        ]);
        let open = Open::new(&known(&coverage, &[]));
        assert_eq!(open.possible, 3);
        assert_eq!(
            open.possible_section(&[]),
            [
                "Possibly affected bundled components",
                "  Not confirmed: published version ranges include these versions, but GitHits could not confirm that the shipped code is affected.",
                "  krb5 1.0 (Linux x64): 3 advisories, 3 high (highest 7.5)",
                "    Windows x64: 2 of these advisories (highest 7.5)",
            ]
        );
        assert_eq!(
            open.sections(),
            [[
                "GitHits could not determine whether 1 other bundled advisory applies on Linux x64.",
                "Reasons and IDs: githits pkg vulns 'pypi:demo@1.0' --verbose",
            ]]
        );
        // With nothing confirmed, the verdict holds both.
        let open = Open::new(&Known {
            confirmed: false,
            affected: Vec::new(),
            ..known(&coverage, &[])
        });
        assert_eq!(
            open.with_verdict(crate::vulnerabilities::outcome::NONE_CONFIRMED),
            "No advisories are confirmed to affect this version; 3 possibly affect bundled components. GitHits could not determine whether 1 other bundled advisory applies on Linux x64."
        );
        assert!(open.sections().is_empty());
        // A scope without bundled components counts them as undecided.
        let hidden = Open::new(&Known {
            shows_bundled: false,
            ..known(&coverage, &[])
        });
        assert_eq!(hidden.possible, 0);
        assert!(hidden.statement.unwrap().contains("whether 4 more bundled"));
    }

    #[test]
    fn a_check_prints_in_one_place() {
        let coverage = rows(&[row("zlib", "linux-x64", &["A"], &[])]);
        let of_zlib = |mut gap: Gap| {
            gap.component = Some("zlib".into());
            gap.component_version = Some("1.0".into());
            gap.platform = Some("linux-x64".into());
            gap
        };
        let mut again = of_zlib(diverged("A", "Row reason."));
        again.progress = Some("request_again".into());
        let mut decided = diverged("P-1", "Already confirmed.");
        decided.undecided_advisory_ids = Some(Vec::new());
        let mut elsewhere = gap("r", "Files unread.", "Look.", None);
        elsewhere.component = Some("curl".into());
        let gaps = [
            again,
            of_zlib(gap("r", "Counted already.", "Look.", None)),
            decided,
            diverged("F-1", "Finding reason."),
            diverged("R-1", "Shared reason."),
            diverged("R-2", "Shared reason."),
            diverged("X-1", "Listed nowhere."),
            elsewhere,
            gap("r", "Import running.", "Wait.", None),
        ];
        let open = Open::new(&Known {
            findings: vec![Vec::new(), vec!["GHSA-1", "F-1"]],
            related: vec![vec!["R-1"], vec!["R-2"], vec!["R-3"]],
            ..known(&coverage, &gaps)
        });
        assert_eq!(
            open.findings,
            [None, Some(format!("Finding reason. {STEP}"))]
        );
        assert_eq!(
            open.related.shared,
            [(
                format!("Shared reason. {STEP}"),
                vec!["R-1".to_owned(), "R-2".to_owned()]
            )]
        );
        assert_eq!(open.advisories[2], "  Details: githits vulns X-1");
        assert_eq!(
            open.release_checks,
            [
                "Incomplete checks for bundled components",
                "  curl: Files unread. Look.",
                "",
                "Incomplete checks for this release",
                "  Import running. Wait.",
            ]
        );
        assert!(open.statement.unwrap().ends_with(
            "1 other bundled advisory applies. Some checks can be requested again; --verbose shows when."
        ));
    }
}

//! Verbose text of what GitHits could not decide about bundled components: each
//! component with the backend's reasons, and every advisory a reason covers.
use super::coverage::{component_check_lines, message, retry_note};
use super::origins::{FileNotes, gap_labels, merged_lines};
use super::platforms::{fold_rows, folded_line, id_line, merge_platforms};
use super::text::{mentions_advisory_id, plural, prose};
use super::upgrades::{distinct, group_by, platform_name};
use crate::sanitize;
use githits_api::{
    VulnerabilityComponentCoverage as Coverage, VulnerabilityCoverageGap as Gap,
    VulnerabilityDistributionOrigin as Origin,
};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

const CONTINUING: &str = "still being checked";

/// The component rows of a report, with what the rest of its text already says.
pub(super) struct Components<'a> {
    pub rows: &'a [Coverage],
    /// Checks that name advisories, and those about a component as a whole.
    pub gaps: &'a [Gap],
    pub checks: &'a [&'a Gap],
    /// The report's undecided statement heads the rows.
    pub statement: Option<String>,
    /// Origins that the text lists with a check.
    pub gap_origins: HashSet<&'a Origin>,
    /// Whether the possibly affected section lists its IDs above.
    pub possible_listed: bool,
    /// Whether an affected row already names a row's unchecked vendor patches.
    pub patches_stated: &'a dyn Fn(&Coverage) -> bool,
    /// What a suggested upgrade adds; `None` for the release itself.
    pub upgrade: Option<Upgrade<'a>>,
    /// Origins that the text of an affected row details.
    pub origins_stated: &'a HashSet<&'a Origin>,
}

/// The parts that only the rows of a suggested upgrade have.
pub(super) struct Upgrade<'a> {
    /// Unresolved advisories that no reason names.
    pub unlisted: Vec<&'a Unlisted<'a>>,
    /// Every platform with a result, also those without a row.
    pub checked: Vec<&'a str>,
    pub installed: &'a Release<'a>,
}

/// Unresolved advisories of a suggested upgrade's component that no row holds.
#[derive(Clone, PartialEq)]
pub(super) struct Unlisted<'a> {
    pub component: &'a str,
    pub ids: Vec<&'a str>,
    /// Given when several platforms were compared; it then has a line of its own.
    pub platforms: Option<String>,
}

impl Unlisted<'_> {
    pub fn lines(&self) -> Vec<String> {
        let count = self.ids.len() as u64;
        let platforms = self
            .platforms
            .as_ref()
            .map_or_else(String::new, |names| format!(" ({names})"));
        let mut lines = vec![format!(
            "{}{platforms}: {count} {} without a per-advisory check",
            prose(self.component),
            plural(count, "advisory", "advisories")
        )];
        lines.extend(listed(&self.ids, "  "));
        lines
    }
}

/// The installed release, whose rows an upgrade's rows can point to.
pub(super) struct Release<'a> {
    /// Such as `lxml 5.3.0`.
    pub name: String,
    /// Where its rows are from the upgrade: `above` or `below`.
    pub position: &'static str,
    pub rows: &'a [Coverage],
    /// The checks that its rows print.
    pub gaps: &'a [Gap],
}

impl Release<'_> {
    /// An upgrade's row has the platform's name in text.
    fn row(&self, at: &Coverage) -> Option<&Coverage> {
        self.rows.iter().find(|row| {
            row.component == at.component
                && row.component_version == at.component_version
                && platform_name(&row.platform) == platform_name(&at.platform)
        })
    }

    fn has_origin(&self, origin: &Origin) -> bool {
        self.rows
            .iter()
            .any(|row| row.distribution_origins.contains(origin))
    }

    /// Whether its row at the same place prints the same note.
    fn has_note(&self, note: &Note<'_>, at: &Coverage) -> bool {
        let Some(row) = self.row(at).filter(|row| row.unresolved_advisory_count > 0) else {
            return false;
        };
        let rows: Vec<_> = undecided(self.rows);
        self.gaps
            .iter()
            .filter(|gap| {
                rows_for_gap(gap, &rows)
                    .iter()
                    .any(|own| std::ptr::eq(*own, row))
            })
            .filter_map(|gap| row_note(gap, row))
            .any(|own| own.says_the_same(note))
    }
}

/// What an upgrade's entry has in common with the installed release.
struct Same<'a> {
    lines: Vec<String>,
    /// The advisories that still need their reasons.
    rest: Vec<&'a str>,
}

/// The advisories of an upgrade's entry that the installed release has undecided
/// for the same reasons, on every platform of the entry: a pointer to them, and
/// the others. The first platform has all of the entry's advisories.
fn same_as_installed<'a>(every: &[&'a Coverage], installed: &Release<'_>) -> Same<'a> {
    let own = reasons_by_id(every[0]);
    let places: Vec<_> = every
        .iter()
        .map(|entry| (*entry, installed.row(entry)))
        .collect();
    let known: Vec<_> = places
        .iter()
        .map(|(entry, row)| (*entry, row.map(reasons_by_id).unwrap_or_default()))
        .collect();
    let (same, rest): (Vec<_>, Vec<_>) = own.keys().copied().partition(|id| {
        known.iter().all(|(entry, reasons)| {
            !entry.advisory_ids.iter().any(|own| own == id) || reasons.get(id) == own.get(id)
        })
    });
    if same.is_empty() {
        return Same {
            lines: Vec::new(),
            rest,
        };
    }
    let all = distinct(
        places
            .iter()
            .filter_map(|(_, row)| *row)
            .flat_map(|row| reasons_by_id(row).into_keys()),
    );
    let missing: Vec<_> = all.iter().filter(|id| !same.contains(id)).collect();
    let (name, position) = (sanitize(&installed.name), installed.position);
    let total = all.len() as u64;
    let noun = plural(total, "advisory", "advisories");
    let lines = if missing.is_empty() && rest.is_empty() {
        vec![format!(
            "    The same advisories, for the same reasons, as in {name}; they are listed {position}."
        )]
    } else if missing.is_empty() {
        vec![format!(
            "    The {total} {noun} listed {position} for {name}, for the same reasons, and {} more:",
            rest.len()
        )]
    } else if missing.len() < same.len() {
        // Name whichever IDs are fewer.
        let missing: Vec<_> = missing.into_iter().map(|id| sanitize(id)).collect();
        vec![format!(
            "    {} of the {total} advisories listed {position} for {name}, for the same reasons: all but {}.",
            same.len(),
            missing.join(", ")
        )]
    } else {
        let mut lines = vec![format!(
            "    {} for the same {} as in {name}, listed {position}.",
            same.len(),
            plural(same.len() as u64, "reason", "reasons")
        )];
        lines.extend(listed(&same, "      "));
        lines
    };
    Same { lines, rest }
}

/// The advisories of a row's reason that its entry lists, by the reason's index.
type Reason<'a> = (usize, Vec<&'a str>);

/// What a check adds to the row it belongs to.
struct Note<'a> {
    /// The reason it follows, if one has all of its advisories.
    at: Option<usize>,
    /// Its message and next step, where the row lacks them.
    texts: Vec<String>,
    ids: Vec<&'a str>,
    advisory_id: Option<&'a str>,
    progress: String,
    /// What it is about, whether or not text names it.
    scope: HashSet<&'a Origin>,
    /// Names its origins, when they are not exactly the row's.
    origins: Vec<String>,
    platforms: Vec<&'a str>,
}

impl Note<'_> {
    fn says_the_same(&self, other: &Note<'_>) -> bool {
        self.texts == other.texts
            && self.progress == other.progress
            && self.scope == other.scope
            && self.ids.iter().collect::<HashSet<_>>() == other.ids.iter().collect()
    }
}

/// The ID lists of one row, so that a repeated one becomes a pointer.
struct Lists<'a> {
    /// The IDs that the possibly affected section has for this version.
    possible: HashSet<&'a str>,
    /// The first ID of each list so far, by its IDs.
    printed: HashMap<BTreeSet<&'a str>, &'a str>,
}

impl<'a> Lists<'a> {
    fn lines(&mut self, ids: &[&'a str], indent: &str) -> Vec<String> {
        let key: BTreeSet<_> = ids.iter().copied().collect();
        if let Some(first) = self.printed.get(&key)
            && ids.len() > 2
        {
            return vec![format!(
                "{indent}The same {} as above, from {} on.",
                ids.len(),
                sanitize(first)
            )];
        }
        let rest: Vec<_> = ids
            .iter()
            .filter(|id| !self.possible.contains(**id))
            .map(|id| sanitize(id))
            .collect();
        let count = self.possible.len();
        if count < 3 || ids.len() - rest.len() < count {
            if let Some(first) = ids.first() {
                self.printed.insert(key, first);
            }
            return listed(ids, indent);
        }
        let rest = if rest.is_empty() {
            ".".into()
        } else {
            format!(", and {}", rest.join(", "))
        };
        vec![format!(
            "{indent}All {count} listed above as possibly affecting it{rest}"
        )]
    }

    /// The IDs of a note under a reason that has the IDs `above`.
    fn note_lines(&mut self, ids: &[&'a str], above: Option<&[&str]>, indent: &str) -> Vec<String> {
        let own: HashSet<_> = ids.iter().copied().collect();
        let Some(above) = above else {
            return self.lines(ids, indent);
        };
        let missing: Vec<_> = above.iter().filter(|id| !own.contains(**id)).collect();
        if above.len() - missing.len() != own.len() {
            self.lines(ids, indent)
        } else if missing.is_empty() {
            Vec::new()
        } else if missing.len() < own.len() && missing.len() <= 3 {
            let missing: Vec<_> = missing.into_iter().map(|id| sanitize(id)).collect();
            vec![format!(
                "{indent}The advisories above, all but {}.",
                missing.join(", ")
            )]
        } else {
            self.lines(ids, indent)
        }
    }
}

impl Components<'_> {
    /// One entry per component version with undecided advisories, then each
    /// reason under its next step. Platforms with the same advisories for the
    /// same reasons share an entry. What a check adds follows the reason it is
    /// about. Rows without an undecided advisory follow with their origins.
    pub fn lines(self) -> Vec<String> {
        let checked = match &self.upgrade {
            Some(upgrade) if !upgrade.checked.is_empty() => upgrade.checked.clone(),
            _ => distinct(self.rows.iter().map(|row| row.platform.as_str())),
        };
        let unlisted = self
            .upgrade
            .as_ref()
            .map_or(&[][..], |upgrade| &upgrade.unlisted);
        let (rows, settled): (Vec<_>, Vec<_>) = self
            .rows
            .iter()
            .partition(|row| row.unresolved_advisory_count > 0);
        let mut lines = Vec::new();
        if !rows.is_empty() || !unlisted.is_empty() {
            lines.extend(self.statement.clone());
        }
        let is_of = |rest: &Unlisted<'_>, row: &Coverage| {
            rest.component.eq_ignore_ascii_case(&row.component)
        };
        let entries = fold_rows(merge(&rows), |row| reasons_by_id(row[0]));
        for (index, (merged, folded)) in entries.iter().enumerate() {
            let every: Vec<_> = merged
                .iter()
                .chain(folded.iter().flatten())
                .copied()
                .collect();
            self.entry(&mut lines, &rows, merged, folded, &every, &checked);
            // They follow the last entry of their component.
            for rest in unlisted {
                let later = entries[index + 1..]
                    .iter()
                    .any(|(next, _)| is_of(rest, next[0]));
                if rest.platforms.is_none() && is_of(rest, merged[0]) && !later {
                    lines.push(format!(
                        "    {} more without a per-advisory check",
                        rest.ids.len()
                    ));
                    lines.extend(listed(&rest.ids, "      "));
                }
            }
        }
        for rest in unlisted {
            if rest.platforms.is_some() || !rows.iter().any(|row| is_of(rest, row)) {
                lines.extend(rest.lines().iter().map(|line| format!("  {line}")));
            }
        }
        let mut headed = false;
        for merged in merge(&settled) {
            let facts = self.facts(&merged, |origin| {
                self.gap_origins.contains(origin) || self.origins_stated.contains(origin)
            });
            if facts.is_empty() {
                continue;
            }
            if !std::mem::replace(&mut headed, true) {
                lines.push("Bundled components without undecided advisories".into());
            }
            lines.push(format!("  {}", identity(&merged, &checked)));
            lines.extend(facts);
        }
        lines
    }

    fn entry(
        &self,
        lines: &mut Vec<String>,
        rows: &[&Coverage],
        merged: &[&Coverage],
        folded: &[Vec<&Coverage>],
        every: &[&Coverage],
        checked: &[&str],
    ) {
        let row = merged[0];
        let total = row.unresolved_advisory_count;
        let continuing = match row.continuing_advisory_count {
            0 => String::new(),
            count => format!(", {count} {CONTINUING}"),
        };
        let installed = self.upgrade.as_ref().map(|upgrade| upgrade.installed);
        let same = installed.map(|installed| same_as_installed(every, installed));
        let shown: Vec<Reason<'_>> = row
            .reasons
            .iter()
            .enumerate()
            .map(|(at, reason)| {
                let ids = reason.advisory_ids.iter().map(String::as_str);
                let rest = |id: &&str| same.as_ref().is_none_or(|same| same.rest.contains(id));
                (at, ids.filter(rest).collect())
            })
            .collect();
        // The backend's count holds for the reason's whole list.
        let count = |(at, ids): &Reason<'_>| {
            let reason = &row.reasons[*at];
            if ids.len() == reason.advisory_ids.len() {
                reason.advisory_count
            } else {
                ids.len() as u64
            }
        };
        let shown: Vec<_> = shown.into_iter().filter(|own| count(own) > 0).collect();
        let open = same.as_ref().map_or(total, |same| same.rest.len() as u64);
        let repeated = if shown.iter().map(count).sum::<u64>() > open {
            ", some with several reasons"
        } else {
            ""
        };
        lines.push(format!(
            "  {}: {total} {}{continuing}{repeated}",
            identity(merged, checked),
            plural(total, "advisory", "advisories")
        ));
        for smaller in folded {
            let own = &smaller[0].advisory_ids;
            let missing: Vec<_> = row
                .advisory_ids
                .iter()
                .filter(|id| !own.contains(id))
                .map(String::as_str)
                .collect();
            let platforms = smaller.iter().map(|row| row.platform.as_str());
            lines.push(folded_line(platforms, own.len(), None, &missing));
        }
        lines.extend(self.facts(every, |origin| self.origins_stated.contains(origin)));
        lines.extend(component_check_lines(self.checks, rows, every, true));
        lines.extend(same.iter().flat_map(|same| same.lines.clone()));
        // A pointer to the installed release stands for the reasons and for the
        // checks that are the same there, not for what the upgrade adds to them.
        let elsewhere = |note: &Note<'_>, at: &Coverage| {
            let (Some(installed), Some(same)) = (installed, &same) else {
                return false;
            };
            !note.ids.iter().any(|id| same.rest.contains(id)) && installed.has_note(note, at)
        };
        let notes = self.notes(rows, every, &shown, elsewhere);
        let mut lists = Lists {
            possible: if self.possible_listed {
                self.possible_ids(row)
            } else {
                HashSet::new()
            },
            printed: HashMap::new(),
        };
        for (step, own) in group_by(&shown, |(at, _)| prose(&row.reasons[*at].next_step)) {
            if !step.is_empty() {
                lines.push(format!("    {step}"));
            }
            for entry in own {
                let (at, ids) = entry;
                let reason = &row.reasons[*at];
                let running = reason.progress == "continuing";
                let still = if running {
                    format!(", {CONTINUING}")
                } else {
                    String::new()
                };
                lines.push(format!(
                    "      {}{still}: {}",
                    count(entry),
                    prose(&reason.summary)
                ));
                lines.extend(lists.lines(ids, "        "));
                let above = Some((ids.as_slice(), running));
                lines.extend(note_lines(
                    &notes,
                    Some(*at),
                    every.len(),
                    above,
                    &mut lists,
                    "        ",
                ));
            }
        }
        lines.extend(note_lines(
            &notes,
            None,
            every.len(),
            None,
            &mut lists,
            "    ",
        ));
    }

    /// The builds and unchecked vendor patches of a row.
    fn facts(&self, merged: &[&Coverage], known: impl Fn(&Origin) -> bool) -> Vec<String> {
        let installed = self.upgrade.as_ref().map(|upgrade| upgrade.installed);
        let in_installed =
            |origin: &Origin| installed.is_some_and(|installed| installed.has_origin(origin));
        let origins = merged.iter().flat_map(|row| {
            row.distribution_origins
                .iter()
                .filter(|origin| !known(origin) && !in_installed(origin))
                .map(|origin| (row.platform.as_str(), origin))
        });
        let platforms = distinct(merged.iter().map(|row| row.platform.as_str()));
        let mut lines = merged_lines(
            &origins.collect::<Vec<_>>(),
            &platforms,
            "    ",
            &FileNotes::new(),
        );
        let shared = merged
            .iter()
            .flat_map(|row| &row.distribution_origins)
            .any(in_installed);
        lines.extend(installed.filter(|_| shared).map(|installed| {
            format!(
                "    From the same distribution builds as in {}.",
                sanitize(&installed.name)
            )
        }));
        let patches: Vec<_> = merged
            .iter()
            .map(|row| {
                let own = unchecked_files(row);
                let stated = (self.patches_stated)(row)
                    || installed
                        .and_then(|installed| installed.row(row))
                        .is_some_and(|same| unchecked_files(same) == own);
                own.filter(|_| !stated).map(|files| {
                    format!(
                        "    Vendor patches not checked for {} {}{files}.",
                        prose(&row.component),
                        sanitize(&row.component_version)
                    )
                })
            })
            .collect();
        if patches.windows(2).all(|pair| pair[0] == pair[1]) {
            lines.extend(patches.into_iter().next().flatten());
        } else {
            for (row, patch) in merged.iter().zip(patches) {
                if let Some(patch) = patch {
                    lines.push(format!("    {}:", platform_name(&row.platform)));
                    lines.push(format!("  {patch}"));
                }
            }
        }
        lines
    }

    /// The one ID list that the possibly affected section has for a version.
    fn possible_ids(&self, row: &Coverage) -> HashSet<&str> {
        let lists = self.rows.iter().filter(|other| {
            other.component == row.component && other.component_version == row.component_version
        });
        let lists: Vec<_> = lists.map(|row| &row.version_matched_advisory_ids).collect();
        let mut largest: &[String] = &[];
        for list in &lists {
            if list.len() > largest.len() {
                largest = list;
            }
        }
        // Without one that holds the others, the section has several.
        if lists
            .iter()
            .flat_map(|list| list.iter())
            .all(|id| largest.contains(id))
        {
            largest.iter().map(String::as_str).collect()
        } else {
            HashSet::new()
        }
    }

    /// What the checks add to an entry with the platforms `merged`.
    fn notes<'n>(
        &'n self,
        rows: &[&'n Coverage],
        merged: &[&'n Coverage],
        shown: &[Reason<'_>],
        elsewhere: impl Fn(&Note<'n>, &Coverage) -> bool,
    ) -> Vec<Note<'n>> {
        let mut notes: Vec<Note<'n>> = Vec::new();
        for gap in self.gaps {
            let own = rows_for_gap(gap, rows);
            for row in merged {
                if !own.iter().any(|other| std::ptr::eq(*other, *row)) {
                    continue;
                }
                let Some(mut note) = row_note(gap, row).filter(|note| !elsewhere(note, row)) else {
                    continue;
                };
                note.at = smallest_reason(shown, &note.ids);
                let same = notes.iter_mut().find(|known| {
                    known.at == note.at
                        && known.texts == note.texts
                        && known.ids == note.ids
                        && known.progress == note.progress
                        && known.origins == note.origins
                });
                match same {
                    Some(known) if known.platforms.contains(&row.platform.as_str()) => {}
                    Some(known) => known.platforms.push(&row.platform),
                    None => notes.push(note),
                }
            }
        }
        // The same text about advisories of several reasons follows the smallest
        // that lists all of them, else every reason.
        let indices = group_by(0..notes.len(), |&index| {
            (notes[index].texts.clone(), notes[index].origins.clone())
        });
        for (_, same) in indices {
            if distinct(same.iter().map(|&index| notes[index].at)).len() > 1 {
                let ids: Vec<_> = same
                    .iter()
                    .flat_map(|&index| notes[index].ids.clone())
                    .collect();
                let at = smallest_reason(shown, &ids);
                for index in same {
                    notes[index].at = at;
                }
            }
        }
        notes
    }
}

fn listed(ids: &[&str], indent: &str) -> Vec<String> {
    if ids.is_empty() {
        Vec::new()
    } else {
        vec![id_line(ids, indent)]
    }
}

/// Which files of a row had no vendor patch check, unless each had one: empty for
/// all of them.
fn unchecked_files(row: &Coverage) -> Option<String> {
    match row.unchecked_vendor_patch_member_count {
        0 => None,
        count if count < row.member_count => {
            Some(format!(" ({count} of {} files)", row.member_count))
        }
        _ => Some(String::new()),
    }
}

fn undecided(rows: &[Coverage]) -> Vec<&Coverage> {
    rows.iter()
        .filter(|row| row.unresolved_advisory_count > 0)
        .collect()
}

/// Why a row leaves each of its advisories undecided, to compare rows.
fn reasons_by_id(row: &Coverage) -> BTreeMap<&str, String> {
    let mut reasons: BTreeMap<_, Vec<_>> = row
        .advisory_ids
        .iter()
        .map(|id| (id.as_str(), Vec::new()))
        .collect();
    for reason in &row.reasons {
        for id in &reason.advisory_ids {
            if let Some(own) = reasons.get_mut(id.as_str()) {
                own.push([&*reason.summary, &reason.next_step, &reason.progress].join("\0"));
            }
        }
    }
    reasons
        .into_iter()
        .map(|(id, mut own)| {
            own.sort_unstable();
            (id, own.join("\u{1}"))
        })
        .collect()
}

/// Platforms with the same undecided advisories for the same reasons share a
/// row. Origins, unchecked files and checks can differ within one.
fn merge<'a>(rows: &[&'a Coverage]) -> Vec<Vec<&'a Coverage>> {
    merge_platforms(rows.iter().copied(), |own| {
        own.iter()
            .map(|row| {
                (
                    row.unresolved_advisory_count,
                    row.continuing_advisory_count,
                    reasons_by_id(row),
                )
            })
            .collect::<Vec<_>>()
    })
}

/// Names a row, with its platforms in a report that has several.
fn identity(row: &[&Coverage], checked: &[&str]) -> String {
    let name = format!(
        "{} {}",
        prose(&row[0].component),
        sanitize(&row[0].component_version)
    );
    if checked.len() < 2 {
        return name;
    }
    let platforms: Vec<_> = row.iter().map(|row| platform_name(&row.platform)).collect();
    format!("{name} ({})", platforms.join(", "))
}

/// The most specific reason with every one of the advisories.
fn smallest_reason(reasons: &[Reason<'_>], ids: &[&str]) -> Option<usize> {
    reasons
        .iter()
        .filter(|(_, own)| ids.iter().all(|id| own.iter().any(|other| other == id)))
        .min_by_key(|(_, own)| own.len())
        .map(|(at, _)| *at)
}

/// The undecided advisories a check names.
fn named_ids(gap: &Gap) -> Vec<&str> {
    match gap.advisory_id.as_deref().filter(|id| !id.is_empty()) {
        Some(id) => vec![id],
        None => gap
            .undecided_advisory_ids
            .iter()
            .flatten()
            .map(String::as_str)
            .collect(),
    }
}

/// The undecided rows a check belongs to: they give a reason for each of its
/// advisories. One that fits several versions belongs to none, since only the
/// backend knows which it is about.
fn rows_for_gap<'a>(gap: &Gap, rows: &[&'a Coverage]) -> Vec<&'a Coverage> {
    let ids = named_ids(gap);
    if ids.is_empty() {
        return Vec::new();
    }
    let matches = |own: &Option<String>, value: &str| own.as_ref().is_none_or(|own| own == value);
    let own: Vec<_> = rows
        .iter()
        .copied()
        .filter(|row| {
            gap.component.as_ref() == Some(&row.component)
                && matches(&gap.component_version, &row.component_version)
                && matches(&gap.platform, &row.platform)
                && ids
                    .iter()
                    .all(|id| row.advisory_ids.iter().any(|own| own == id))
        })
        .collect();
    if distinct(own.iter().map(|row| &row.component_version)).len() > 1 {
        Vec::new()
    } else {
        own
    }
}

/// Whether the rows say all of a check, or print what it adds to them.
pub(super) fn is_in_rows(gap: &Gap, rows: &[Coverage]) -> bool {
    is_explained(gap) || !rows_for_gap(gap, &undecided(rows)).is_empty()
}

/// The backend sends no message for a check that the reasons explain.
pub(super) fn is_explained(gap: &Gap) -> bool {
    prose(&gap.message).is_empty() && gap.retry_at.is_none() && gap.distribution_origins.is_empty()
}

/// The message and next step of a check, each whole, unless the row has the same
/// text for every advisory of the check. Only reasons with its progress count,
/// since the same words can be about a check that stopped and one that runs. A
/// check with a retry time, or about other origins than the row's, keeps all of
/// its text, because these qualify it.
fn row_note<'a>(gap: &'a Gap, row: &'a Coverage) -> Option<Note<'a>> {
    let ids = named_ids(gap);
    let state = |progress: &str| match progress {
        "continuing" => 0,
        "request_again" => 1,
        _ => 2,
    };
    let own_state = state(gap.progress.as_deref().unwrap_or_default());
    let scope: HashSet<_> = gap.distribution_origins.iter().collect();
    let whole_row = scope.is_empty() || scope == row.distribution_origins.iter().collect();
    let stated: Vec<HashSet<String>> = ids
        .iter()
        .map(|id| {
            row.reasons
                .iter()
                .filter(|reason| {
                    state(&reason.progress) == own_state
                        && reason.advisory_ids.iter().any(|own| own == id)
                })
                .flat_map(|reason| [prose(&reason.summary), prose(&reason.next_step)])
                .collect()
        })
        .collect();
    let partial = gap.retry_at.is_none() && whole_row && stated.iter().all(|own| !own.is_empty());
    let texts: Vec<_> = [message(gap), &gap.next_step]
        .into_iter()
        .map(prose)
        .filter(|text| {
            !text.is_empty() && !(partial && stated.iter().all(|own| own.contains(text)))
        })
        .collect();
    if texts.is_empty() {
        return None;
    }
    let time = if own_state < 2 && gap.retry_at.is_some() {
        retry_note(gap, true)
    } else {
        None
    };
    let mut progress = Vec::new();
    match own_state {
        0 => progress.push(CONTINUING.to_owned()),
        1 if time.is_none() => progress.push("can be requested again".into()),
        2 => progress.push(STOPPED.into()),
        _ => {}
    }
    progress.extend(time.map(|time| {
        let time = time.trim_end_matches('.');
        format!("{}{}", time[..1].to_ascii_lowercase(), &time[1..])
    }));
    Some(Note {
        at: None,
        texts,
        ids,
        advisory_id: gap.advisory_id.as_deref().filter(|id| !id.is_empty()),
        progress: progress.join(", "),
        scope,
        origins: if whole_row {
            Vec::new()
        } else {
            gap_labels(&gap.distribution_origins, &row.distribution_origins)
        },
        platforms: vec![&row.platform],
    })
}

const STOPPED: &str = "stopped";

/// `Also:` lines with what checks add under the reason `at`, or under none.
/// Those that differ only in the advisory they name, their platforms or their
/// progress share a line, which says what each is about.
fn note_lines<'a>(
    notes: &[Note<'a>],
    at: Option<usize>,
    platforms: usize,
    above: Option<(&[&str], bool)>,
    lists: &mut Lists<'a>,
    indent: &str,
) -> Vec<String> {
    let (above, running) = above.map_or((None, false), |(ids, running)| (Some(ids), running));
    let own = notes.iter().filter(|note| note.at == at);
    let groups = group_by(own, |note| {
        let texts: Vec<_> = note
            .texts
            .iter()
            .map(|text| match note.advisory_id {
                Some(id) => text.replace(id, "\0"),
                None => text.clone(),
            })
            .collect();
        (texts, note.origins.clone())
    });
    let mut lines = Vec::new();
    for (_, group) in groups {
        let text = (0..group[0].texts.len())
            .flat_map(|index| distinct(group.iter().map(|note| note.texts[index].as_str())))
            .collect::<Vec<_>>()
            .join(" ");
        let scopes = note_scopes(&group, platforms, running);
        let same_ids = scopes.iter().all(|(_, ids)| {
            ids.iter().collect::<HashSet<_>>() == scopes[0].1.iter().collect::<HashSet<_>>()
        });
        let label = if same_ids {
            let labels: Vec<_> = scopes.iter().map(|(label, _)| label.as_str()).collect();
            let labels: Vec<_> = labels.into_iter().filter(|text| !text.is_empty()).collect();
            labels.join("; ")
        } else {
            String::new()
        };
        let label = if label.is_empty() {
            label
        } else {
            format!(" ({label})")
        };
        lines.push(format!("{indent}Also{label}: {text}"));
        if !same_ids {
            for (label, ids) in &scopes {
                lines.push(format!("{indent}  {label}:"));
                let indent = format!("{indent}    ");
                let own = lists.note_lines(ids, above, &indent);
                // Under its reason, a list that says nothing means all of its IDs.
                lines.extend(if own.is_empty() {
                    listed(ids, &indent)
                } else {
                    own
                });
            }
        } else if !group.iter().all(|note| {
            note.advisory_id
                .is_some_and(|id| mentions_advisory_id(&text, id))
        }) {
            lines.extend(lists.note_lines(&scopes[0].1, above, &format!("{indent}  ")));
        }
        lines.extend(
            group[0]
                .origins
                .iter()
                .map(|line| format!("{indent}  {line}")),
        );
    }
    lines
}

/// What notes with one text are about: their advisories for each set of
/// platforms and progress. A label has what differs from the row, or from the
/// other notes.
fn note_scopes<'a>(
    notes: &[&Note<'a>],
    platforms: usize,
    running: bool,
) -> Vec<(String, Vec<&'a str>)> {
    let usual = if running { CONTINUING } else { STOPPED };
    let same_progress = notes
        .iter()
        .all(|note| note.progress == notes[0].progress && note.progress == usual);
    let everywhere = notes.iter().all(|note| note.platforms.len() == platforms);
    let scopes = group_by(notes.iter().copied(), |note| {
        let mut platforms = note.platforms.clone();
        platforms.sort_unstable();
        (platforms, note.progress.as_str())
    });
    scopes
        .into_iter()
        .map(|((_, progress), own)| {
            let names = if own[0].platforms.len() < platforms {
                let names: Vec<_> = own[0]
                    .platforms
                    .iter()
                    .map(|name| platform_name(name))
                    .collect();
                names.join(", ")
            } else if everywhere {
                String::new()
            } else {
                "all platforms".into()
            };
            let progress = if same_progress { "" } else { progress };
            let label: Vec<_> = [names.as_str(), progress]
                .into_iter()
                .filter(|text| !text.is_empty())
                .collect();
            let ids = own.iter().flat_map(|note| note.ids.iter().copied());
            (label.join(", "), distinct(ids))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const STEP: &str = "Check the publisher's affected releases.";

    fn reason(summary: &str, progress: &str, ids: &[&str]) -> Value {
        json!({
            "reason_code": "code", "summary": summary, "next_step": STEP, "progress": progress,
            "advisory_count": ids.len(), "advisory_ids": ids
        })
    }

    fn row(platform: &str, ids: &[&str], reasons: &[Value]) -> Value {
        json!({
            "component": "curl", "component_version": "8.0", "platform": platform,
            "unresolved_advisory_count": ids.len(), "continuing_advisory_count": 0,
            "member_count": 2, "unchecked_vendor_patch_member_count": 0,
            "advisory_ids": ids, "reasons": reasons, "version_matched_advisory_ids": [],
            "version_matched_severity": {
                "highest_score": null, "critical": 0, "high": 0, "medium": 0, "low": 0,
                "unscored": 0
            },
            "distribution_origins": []
        })
    }

    fn gap(message: &str, id: &str, platform: Option<&str>) -> Gap {
        serde_json::from_value(json!({
            "check": "shipped_components", "reason": "code", "message": message,
            "next_step": STEP, "retry_at": null, "advisory_id": id, "advisory_count": null,
            "sample_advisory_ids": null, "component": "curl", "component_version": "8.0",
            "platform": platform, "progress": "stopped"
        }))
        .unwrap()
    }

    fn lines_with(rows: &[Value], gaps: &[Gap], patches_stated: bool) -> Vec<String> {
        let rows: Vec<Coverage> = serde_json::from_value(json!(rows)).unwrap();
        Components {
            rows: &rows,
            gaps,
            checks: &[],
            statement: Some("Undecided.".into()),
            gap_origins: HashSet::new(),
            possible_listed: true,
            patches_stated: &|_| patches_stated,
            upgrade: None,
            origins_stated: &HashSet::new(),
        }
        .lines()
    }

    fn lines(rows: &[Value], gaps: &[Gap]) -> Vec<String> {
        lines_with(rows, gaps, false)
    }

    #[test]
    fn an_entry_has_each_reason_once_with_all_of_its_advisories() {
        let reasons = [
            reason("No tag matches.", "stopped", &["A", "B"]),
            reason("The range is unusable.", "continuing", &["B", "C"]),
        ];
        let ids = ["A", "B", "C"];
        assert_eq!(
            lines(
                &[row("linux-x64", &ids, &reasons), row("any", &ids, &reasons)],
                &[]
            ),
            [
                "Undecided.",
                "  curl 8.0 (Linux x64, any platform): 3 advisories, some with several reasons",
                "    Check the publisher's affected releases.",
                "      2: No tag matches.",
                "        IDs: A, B",
                "      2, still being checked: The range is unusable.",
                "        IDs: B, C",
            ]
        );
    }

    #[test]
    fn a_platform_with_fewer_advisories_folds_into_the_entry() {
        let all = ["A", "B", "C"];
        let text = lines(
            &[
                row("linux-x64", &all, &[reason("No tag.", "stopped", &all)]),
                row("any", &all[..2], &[reason("No tag.", "stopped", &all[..2])]),
            ],
            &[],
        );
        assert_eq!(text[1], "  curl 8.0 (Linux x64): 3 advisories");
        assert_eq!(
            text[2],
            "    any platform: 2 of these advisories, all but C"
        );
        assert_eq!(text.len(), 6, "{text:?}");
    }

    #[test]
    fn a_check_follows_its_reason_with_only_what_it_adds() {
        let rows = [row(
            "linux-x64",
            &["A", "B"],
            &[reason("No tag matches.", "stopped", &["A", "B"])],
        )];
        // The reason already says this for the same advisory.
        assert_eq!(lines(&rows, &[gap("No tag matches.", "A", None)]).len(), 5);
        assert_eq!(
            lines(&rows, &[gap("Commit 12 is not in A.", "A", None)])[4..],
            ["        IDs: A, B", "        Also: Commit 12 is not in A.",]
        );
        // A scheduled check keeps its step, which the time qualifies.
        let mut later = gap("No tag matches.", "A", None);
        later.retry_at = Some("2026-12-10T10:00:00Z".into());
        later.progress = Some("continuing".into());
        let text = lines(&rows, &[later]);
        assert!(text[5].contains("still being checked"), "{text:?}");
        assert!(text[5].contains(STEP), "{text:?}");
        assert!(text[5].contains("2026-12-10"), "{text:?}");
    }

    #[test]
    fn a_check_of_one_platform_says_which() {
        let own = [reason("No tag matches.", "stopped", &["A"])];
        let rows = [row("linux-x64", &["A"], &own), row("any", &["A"], &own)];
        let text = lines(&rows, &[gap("Commit 12 is newer.", "A", Some("any"))]);
        assert_eq!(text[5], "        Also (any platform): Commit 12 is newer.");
    }

    #[test]
    fn a_check_belongs_to_the_rows_only_when_they_hold_its_advisory() {
        let rows: Vec<Coverage> = serde_json::from_value(json!([row(
            "linux-x64",
            &["A"],
            &[reason("No tag matches.", "stopped", &["A"])]
        )]))
        .unwrap();
        assert!(is_in_rows(&gap("Commit 12.", "A", None), &rows));
        assert!(!is_in_rows(&gap("Commit 12.", "D", None), &rows));
        assert!(!is_in_rows(&gap("Commit 12.", "A", Some("any")), &rows));
        // The backend sends no text for a check that the reasons explain.
        assert!(is_in_rows(&gap("", "D", None), &rows));
    }

    /// A suggested upgrade's row against the installed release's.
    fn upgrade_lines(own: (Value, &[Gap]), theirs: (Value, &[Gap])) -> Vec<String> {
        let parse = |row: Value| serde_json::from_value::<Vec<Coverage>>(json!([row])).unwrap();
        let (rows, installed) = (parse(own.0), parse(theirs.0));
        Components {
            rows: &rows,
            gaps: own.1,
            checks: &[],
            statement: None,
            gap_origins: HashSet::new(),
            possible_listed: false,
            patches_stated: &|_| false,
            upgrade: Some(Upgrade {
                unlisted: Vec::new(),
                checked: vec!["linux-x64"],
                installed: &Release {
                    name: "demo 1".into(),
                    position: "above",
                    rows: &installed,
                    gaps: theirs.1,
                },
            }),
            origins_stated: &HashSet::new(),
        }
        .lines()
    }

    #[test]
    fn an_upgrade_tells_checks_of_different_builds_apart() {
        let build = |release: &str| {
            json!({
                "evidence_kind":"verified_build","distribution":"alpine","package_type":"apk",
                "package_name":"curl","release":release,"stream":"alpine:3.22"
            })
        };
        let at = |origins: &[Value]| {
            let mut own = row("linux-x64", &["A"], &[reason("No tag.", "stopped", &["A"])]);
            own["distribution_origins"] = json!(origins);
            own
        };
        let about = |origins: &[Value]| {
            let mut own = gap("See the notice.", "A", None);
            own.distribution_origins = serde_json::from_value(json!(origins)).unwrap();
            [own]
        };
        let also = |own: (Value, &[Gap]), theirs: (Value, &[Gap])| {
            upgrade_lines(own, theirs)
                .join("\n")
                .contains("Also: See the notice.")
        };
        let (first, second) = ([build("2-r0")], [build("2-r1")]);
        assert!(!also(
            (at(&first), &about(&first)),
            (at(&first), &about(&first))
        ));
        // Each row lists its own build, so neither check names it again.
        assert!(also(
            (at(&second), &about(&second)),
            (at(&first), &about(&first))
        ));
        // Nor is a check without a build the same as one about a build.
        assert!(also(
            (at(&first), &about(&[])),
            (at(&first), &about(&first))
        ));
    }

    #[test]
    fn an_upgrade_points_to_shared_advisories_in_id_order() {
        let at = |ids: &[&str], reasons: &[(&str, &[&str])]| {
            let reasons: Vec<_> = reasons
                .iter()
                .map(|(summary, ids)| reason(summary, "stopped", ids))
                .collect();
            row("linux-x64", ids, &reasons)
        };
        // Fewer are missing than shared, so those are named.
        let text = upgrade_lines(
            (at(&["C", "B", "A"], &[("No tag.", &["C", "B", "A"])]), &[]),
            (
                at(
                    &["E", "D", "C", "B", "A"],
                    &[("No tag.", &["E", "D", "C", "B", "A"])],
                ),
                &[],
            ),
        )
        .join("\n");
        assert!(
            text.contains("for the same reasons: all but D, E."),
            "{text}"
        );
        // Otherwise the shared ones are.
        let text = upgrade_lines(
            (at(&["B", "A"], &[("No tag.", &["B", "A"])]), &[]),
            (
                at(&["D", "C", "B", "A"], &[("No tag.", &["D", "C", "B", "A"])]),
                &[],
            ),
        );
        let list = text
            .iter()
            .position(|line| line.contains("2 for the same reasons"));
        assert_eq!(text[list.unwrap() + 1], "      IDs: A, B", "{text:?}");
    }

    #[test]
    fn unchecked_vendor_patches_are_stated_once() {
        let mut open = row("any", &["A"], &[reason("No tag.", "stopped", &["A"])]);
        open["unchecked_vendor_patch_member_count"] = json!(1);
        let mut settled = row("any", &[], &[]);
        settled["component"] = json!("zlib");
        settled["unchecked_vendor_patch_member_count"] = json!(2);
        let rows = [open, settled];
        let text = lines(&rows, &[]);
        assert_eq!(
            text[2],
            "    Vendor patches not checked for curl 8.0 (1 of 2 files)."
        );
        assert_eq!(
            text[6..],
            [
                "Bundled components without undecided advisories",
                "  zlib 8.0",
                "    Vendor patches not checked for zlib 8.0.",
            ]
        );
        let stated = lines_with(&rows, &[], true).join("\n");
        assert!(!stated.contains("Vendor patches"), "{stated}");
    }
}

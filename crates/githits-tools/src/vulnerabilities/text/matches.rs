//! Affected bundled components in verbose text: each component version with its
//! advisories, the files they match and where those came from. Wheels with the
//! same result share a row, and what the section has said once is not repeated.
use super::super::analysis::Explained;
use super::super::coverage::{component_check_lines, guidance_about};
use super::super::origins::{FileNotes, affected_origins, merged_lines};
use super::super::platforms::id_line;
use super::super::project::{advisory_summary, bundled_scores, visible_summary};
use super::super::severity::{ranked, ranked_ids, spread};
use super::super::upgrades::{Installed, distinct, group_by, platform_name};
use super::{plural, prose};
use crate::format::escape_line_value;
use crate::publications::{Links, publisher_name};
use crate::sanitize;
use githits_api::{
    VulnerabilityAdvisory, VulnerabilityBatchAdvisory, VulnerabilityBundledAdvisory as Matched,
    VulnerabilityBundledComponentScoreGroup as Score, VulnerabilityBundledGroup as Group,
    VulnerabilityComponentCoverage as Coverage, VulnerabilityCoverageGap as Gap,
    VulnerabilityDistributionOrigin as Origin,
};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// What a report knows about its affected bundled components.
#[derive(Clone, Copy)]
pub(super) struct Findings<'a> {
    pub groups: &'a [Group],
    /// The groups in the same order.
    pub installed: &'a [Installed<'a>],
    pub matches: &'a HashMap<String, Matched>,
    /// The advisories the report lists for the package itself.
    pub listed: &'a [VulnerabilityAdvisory],
    pub coverage: &'a [Coverage],
    pub gaps: &'a [Gap],
    /// Checks about an affected component that name no advisory.
    pub checks: &'a [&'a Gap],
    pub width: usize,
}

/// A row of a wheel's file list.
#[derive(Clone, PartialEq)]
enum Row<'a> {
    File { path: &'a str, notes: Vec<String> },
    Fix(String),
}

/// The files of an advisory with what their matches say.
#[derive(Clone, Debug, PartialEq)]
struct Notes {
    /// Matching symbols, with publishers where their counts differ.
    symbols: String,
    /// `None` when `symbols` names them.
    publishers: Option<String>,
}

impl Notes {
    /// `matches` are the symbol count and publisher of each record.
    fn new(matches: &[(u64, &str)]) -> Self {
        let label = |count: u64| format!("{count} matching {}", plural(count, "symbol", "symbols"));
        let mut counts = BTreeMap::<u64, BTreeSet<&str>>::new();
        for (symbols, publisher) in matches {
            counts.entry(*symbols).or_default().insert(publisher);
        }
        let names = |own: &BTreeSet<&str>| own.iter().copied().collect::<Vec<_>>().join(", ");
        match counts.first_key_value() {
            Some((count, own)) if counts.len() == 1 => Self {
                symbols: if *count > 0 {
                    label(*count)
                } else {
                    String::new()
                },
                publishers: Some(names(own)),
            },
            _ => Self {
                symbols: counts
                    .iter()
                    .rev()
                    .map(|(count, own)| format!("{} from {}", label(*count), names(own)))
                    .collect::<Vec<_>>()
                    .join("; "),
                publishers: None,
            },
        }
    }

    fn row<'a>(&self, path: &'a str) -> Row<'a> {
        let publishers = self.publishers.as_deref().map(matched_from);
        Row::File {
            path,
            notes: (!self.symbols.is_empty())
                .then(|| self.symbols.clone())
                .into_iter()
                .chain(publishers)
                .collect(),
        }
    }
}

fn matched_from(publishers: &str) -> String {
    format!("matched from {publishers}")
}

/// One advisory of a wheel.
struct Entry<'a> {
    id: &'a str,
    /// Its ID and severity, title and open checks.
    lines: Vec<String>,
    /// What the row adds to the first line.
    note: String,
    files: Vec<Row<'a>>,
}

/// The result of one group, before wheels with the same one are combined.
struct Block<'a> {
    group: &'a Group,
    installed: &'a Installed<'a>,
    counts: String,
    basis: String,
    files: Vec<Row<'a>>,
    entries: Vec<Entry<'a>>,
}

pub(super) struct Rows<'a> {
    findings: Findings<'a>,
    described: Described<'a>,
    /// Platforms with several wheels, whose rows name the wheel.
    several: HashSet<&'a str>,
}

impl<'a> Rows<'a> {
    pub fn new(findings: Findings<'a>) -> Self {
        let wheels = distinct(findings.groups.iter().map(wheel));
        let several = group_by(wheels, |(platform, _)| *platform)
            .into_iter()
            .filter(|(_, own)| own.len() > 1)
            .map(|(platform, _)| platform)
            .collect();
        Self {
            findings,
            described: Described::new(findings.listed),
            several,
        }
    }

    /// Every affected wheel, once for all of the components it bundles.
    pub fn artifacts(&self) -> Vec<String> {
        let wheels = distinct(self.findings.groups.iter().map(wheel));
        let platforms = distinct(wheels.iter().map(|(platform, _)| *platform)).len();
        wheels
            .into_iter()
            .map(|(platform, path)| {
                let platform = if platforms > 1 {
                    format!(" ({})", platform_name(platform))
                } else {
                    String::new()
                };
                format!("  Artifact{platform}: {}", sanitize(path))
            })
            .collect()
    }

    /// The rows of one component. A row of the same library can have the same
    /// files, such as one for an optional feature; they are listed once.
    pub fn component(&mut self, component: &str, links: &mut Links) -> Vec<String> {
        let findings = self.findings;
        let blocks: Vec<_> = findings
            .groups
            .iter()
            .enumerate()
            .filter(|(_, group)| group.component == component)
            .map(|(index, _)| self.block(index, links))
            .collect();
        let same = group_by(blocks, |block| {
            let entries: Vec<_> = block
                .entries
                .iter()
                .map(|entry| (entry.lines.clone(), entry.note.clone()))
                .collect();
            (
                &block.group.component_version,
                block.counts.clone(),
                block.basis.clone(),
                entries,
            )
        });
        let mut lines = Vec::new();
        let mut files = HashMap::new();
        let mut origins = Vec::new();
        for (_, wheels) in same {
            let platforms = distinct(wheels.iter().map(|block| &block.group.platform));
            if platforms.len() == wheels.len() {
                self.row(&mut lines, wheels, &mut files, &mut origins);
            } else {
                for block in wheels {
                    self.row(&mut lines, vec![block], &mut files, &mut origins);
                }
            }
        }
        lines
    }

    fn row(
        &mut self,
        lines: &mut Vec<String>,
        wheels: Vec<Block<'a>>,
        printed: &mut PrintedFiles<'a>,
        listed_origins: &mut Vec<(&'a String, &'a str, &'a [Origin])>,
    ) {
        let Findings {
            coverage, checks, ..
        } = self.findings;
        let first = &wheels[0];
        let group = first.group;
        let platforms: Vec<_> = wheels
            .iter()
            .map(|block| block.group.platform.as_str())
            .collect();
        let names: Vec<_> = platforms.iter().map(|name| platform_name(name)).collect();
        let files = wheels.iter().flat_map(|block| {
            let (platform, artifact) = wheel(block.group);
            let version = block.group.component_version.as_str();
            block.files.iter().filter_map(move |row| match row {
                Row::File { path, notes } => {
                    Some(((version, platform, artifact, *path), notes.join("; ")))
                }
                Row::Fix(_) => None,
            })
        });
        let above = listed_above(files.collect(), printed);
        let repeated = above.is_some();

        let artifact = |block: &Block<'_>| {
            self.several
                .contains(block.group.platform.as_str())
                .then(|| sanitize(&block.group.artifact_path))
        };
        let mut header = vec![
            format!(
                "{} {} ({})",
                prose(&group.component),
                sanitize(&group.component_version),
                names.join(", ")
            ),
            format!("{}{}", first.counts, above.unwrap_or_default()),
        ];
        if !first.basis.is_empty() {
            header.push(first.basis.clone());
        }
        if let ([_], Some(path)) = (wheels.as_slice(), artifact(first)) {
            header.push(format!("artifact {path}"));
        }
        lines.push(format!("  {}", header.join(" | ")));
        if wheels.len() > 1 {
            for (block, name) in wheels.iter().zip(&names) {
                if let Some(path) = artifact(block) {
                    lines.push(format!("    Artifact ({name}): {path}"));
                }
            }
        }

        // A file that an origin lists has its match there.
        let mut placed_files = HashSet::new();
        if !repeated {
            let mut notes = FileNotes::new();
            for block in &wheels {
                for row in &block.files {
                    if let Row::File { path, notes: own } = row {
                        notes.insert((&block.group.platform, path), own.clone());
                    }
                }
            }
            let mut placed = Vec::new();
            for block in &wheels {
                let platform = block.group.platform.as_str();
                let own = affected_origins(block.group, coverage);
                let key = (&block.group.component_version, platform, own);
                if !listed_origins.contains(&key) {
                    listed_origins.push(key);
                    placed.extend(own.iter().map(|origin| (platform, origin)));
                }
            }
            lines.extend(merged_lines(&placed, &platforms, "    ", &notes));
            let files = placed.iter().flat_map(|(platform, origin)| {
                let paths = origin.member_paths.iter();
                paths.map(|path| (*platform, path.as_str()))
            });
            placed_files = files.collect();
        }
        let entries: Vec<_> = self.findings.installed.iter().collect();
        let own: Vec<_> = wheels.iter().map(|block| block.installed).collect();
        lines.extend(component_check_lines(checks, &entries, &own, true));
        if !repeated {
            let files: Vec<Vec<_>> = wheels
                .iter()
                .map(|block| {
                    let platform = block.group.platform.as_str();
                    let rows = block.files.iter().filter(|row| match row {
                        Row::File { path, .. } => !placed_files.contains(&(platform, *path)),
                        Row::Fix(_) => true,
                    });
                    rows.cloned().collect()
                })
                .collect();
            lines.extend(wheel_files(&files, &names, "    "));
        }
        let entries = first.entries.iter().enumerate().map(|(index, entry)| {
            let files: Vec<Vec<_>> = wheels
                .iter()
                .map(|block| block.entries[index].files.clone())
                .collect();
            (entry, wheel_files(&files, &names, "      "))
        });
        let name = format!(
            "{} {}",
            prose(&group.component),
            sanitize(&group.component_version)
        );
        lines.extend(self.described.lines(name, entries.collect()));
    }

    fn block(&self, index: usize, links: &mut Links) -> Block<'a> {
        let findings = self.findings;
        let group = &findings.groups[index];
        let installed = &findings.installed[index];
        let count = group.advisory_count;
        let highest = group
            .component_severity
            .highest_score
            .map_or_else(String::new, |score| format!(" (highest {score})"));
        let members = group.member_paths.len() as u64;
        let counts = format!(
            "{count} {}: {}{highest}, {members} matching {}",
            plural(count, "advisory", "advisories"),
            spread(&ranked([installed])),
            plural(members, "file", "files")
        );
        let mut entries = Vec::new();
        let mut matched = Vec::new();
        for id in ranked_ids(group) {
            let (entry, files) = self.entry(group, index, id, links);
            entries.push(entry);
            matched.push(files);
        }
        let unmatched: Vec<_> = group
            .member_paths
            .iter()
            .filter(|path| {
                !matched
                    .iter()
                    .any(|files| files.contains_key(path.as_str()))
            })
            .map(|path| Row::File {
                path,
                notes: Vec::new(),
            })
            .collect();
        let shared = share_files(&mut entries, matched, unmatched.is_empty());
        Block {
            group,
            installed,
            counts,
            basis: basis(group),
            files: unmatched.into_iter().chain(shared).collect(),
            entries,
        }
    }

    /// One advisory of a group, and the files it matches there.
    fn entry(
        &self,
        group: &'a Group,
        index: usize,
        id: &'a str,
        links: &mut Links,
    ) -> (Entry<'a>, Files<'a>) {
        let row = self.findings.matches.get(id);
        let references = row
            .and_then(|row| row.advisory_publications.as_ref())
            .map(|own| links.references(own.iter(), usize::MAX))
            .unwrap_or_default();
        let score = bundled_scores(&group.component_severity).find(|(known, _)| *known == id);
        let mut lines = advisory_lines(
            id,
            &references,
            score.map(|(_, score)| score),
            row.and_then(|row| row.summary.as_deref()),
        );
        let own: Vec<_> = row
            .into_iter()
            .flat_map(|row| &row.matches.entries)
            .filter(|found| found.group_index == index)
            .collect();
        // An affected advisory whose check is incomplete takes its reason from
        // the check about it; a complete one is settled.
        if own.iter().any(|found| !found.complete) {
            let place = Installed::from(group);
            let reasons = distinct(guidance_about(self.findings.gaps, id, &place));
            if reasons.is_empty() {
                lines.push("      Check incomplete.".into());
            }
            lines.extend(
                reasons
                    .iter()
                    .map(|reason| format!("      Check incomplete: {reason}")),
            );
        }
        if let Some(row) = row {
            let explained = Explained {
                analysis: row.analysis.as_ref(),
                publications: row.advisory_publications.as_deref().unwrap_or_default(),
            };
            let prefix = |label: &str| format!("      {label:<8} ");
            lines.extend(explained.lines(true, prefix, self.findings.width));
        }
        let mut files = Vec::<(&str, Vec<(u64, &str)>)>::new();
        let mut fixes = Vec::new();
        for found in own {
            for file in &found.members {
                let path = group.member_paths[file.member_index].as_str();
                let own = (
                    file.matched_symbol_count.unwrap_or_default(),
                    publisher_name(&found.source),
                );
                match files.iter_mut().find(|(known, _)| *known == path) {
                    Some((_, matches)) => matches.push(own),
                    None => files.push((path, vec![own])),
                }
            }
            if let Some(version) = &found.verified_replacement_version {
                fixes.push(Row::Fix(format!(
                    "Verified fix for this advisory on {}: {}.",
                    platform_name(&group.platform),
                    sanitize(version)
                )));
            }
        }
        let entry = Entry {
            id,
            lines,
            note: String::new(),
            files: distinct(fixes),
        };
        let files = files
            .into_iter()
            .map(|(path, matches)| (path, Notes::new(&matches)))
            .collect();
        (entry, Files(files))
    }
}

/// A file of a wheel: component version, platform, artifact and path.
type FileKey<'a> = (&'a str, &'a str, &'a str, &'a str);

/// The notes on each row printed for a file.
type PrintedFiles<'a> = HashMap<FileKey<'a>, HashSet<String>>;

/// Points to the rows above when they have all of a group's files. Notes that
/// differ from those rows move into the pointer, if all of the files have the
/// same. Otherwise the files get their own rows, recorded in `printed`.
fn listed_above<'a>(
    files: Vec<(FileKey<'a>, String)>,
    printed: &mut PrintedFiles<'a>,
) -> Option<String> {
    let (_, first) = files.first()?;
    if files.iter().all(|(key, _)| printed.contains_key(key)) {
        let known = files.iter().all(|(key, notes)| {
            let rows = &printed[key];
            rows.len() == 1 && rows.contains(notes)
        });
        if known {
            return Some(" (listed above)".into());
        }
        if !first.is_empty() && files.iter().all(|(_, notes)| notes == first) {
            return Some(format!(" (listed above; {})", sanitize(first)));
        }
    }
    for (key, notes) in files {
        printed.entry(key).or_default().insert(notes);
    }
    None
}

fn wheel(group: &Group) -> (&str, &str) {
    (&group.platform, &group.artifact_path)
}

/// An affected bundled advisory in verbose text, for single reports and
/// batches: its ID and severity, then its title on a row of its own.
fn advisory_lines(
    id: &str,
    references: &str,
    score: Option<&Score>,
    summary: Option<&str>,
) -> Vec<String> {
    let score = score.map_or_else(String::new, |row| {
        let band = match row.band.as_str() {
            "unscored" => "unrated".into(),
            band => prose(band).to_ascii_lowercase().replace('_', " "),
        };
        let value = row
            .score
            .map_or_else(String::new, |score| format!(" {score}"));
        let label = if row.score_type.as_deref() == Some("SEVERITY_LABEL") {
            " (publisher label)"
        } else {
            ""
        };
        format!(" | {band}{value}{label}")
    });
    let mut lines = vec![format!("    {}{references}{score}", sanitize(id))];
    lines.extend(visible_summary(summary).and_then(title_line));
    lines
}

/// The titles of a batch target's bundled advisories, which its groups list by
/// ID alone.
pub(in crate::vulnerabilities) struct Titles<'a> {
    titles: HashMap<&'a str, Option<&'a str>>,
    described: Described<'a>,
}

impl<'a> Titles<'a> {
    /// `listed` are the package's own advisories above the section.
    pub fn new(
        advisories: &'a [VulnerabilityBatchAdvisory],
        listed: &'a [VulnerabilityAdvisory],
    ) -> Self {
        let titles = advisories.iter();
        Self {
            titles: titles
                .map(|row| (row.osv_id.as_str(), row.summary.as_deref()))
                .collect(),
            described: Described::new(listed),
        }
    }

    /// Whether a title was read. Without one a row lists its IDs.
    pub fn any(&self) -> bool {
        !self.titles.is_empty()
    }

    /// The advisories `ids` of a component row that covers `groups`.
    pub fn lines(&mut self, groups: &[&Installed<'a>], ids: &[&'a str]) -> Vec<String> {
        let entries: Vec<_> = ids
            .iter()
            .map(|id| {
                let scores = groups
                    .iter()
                    .flat_map(|group| bundled_scores(group.severity));
                // Platforms can rate an advisory differently; the row has the highest.
                let score = scores
                    .filter(|(known, _)| known == id)
                    .map(|(_, score)| score)
                    .max_by(|a, b| a.score.unwrap_or(-1.).total_cmp(&b.score.unwrap_or(-1.)));
                let title = self.titles.get(id).copied().flatten();
                Entry {
                    id,
                    lines: advisory_lines(id, "", score, title),
                    note: String::new(),
                    files: Vec::new(),
                }
            })
            .collect();
        let name = format!(
            "{} {}",
            prose(groups[0].component),
            sanitize(groups[0].version)
        );
        let entries = entries.iter().map(|entry| (entry, Vec::new()));
        self.described.lines(name, entries.collect())
    }
}

fn title_line(summary: &str) -> Option<String> {
    let title = prose(summary);
    (!title.is_empty()).then(|| format!("      {title}"))
}

/// The files an advisory matches, in order.
struct Files<'a>(Vec<(&'a str, Notes)>);

impl<'a> Files<'a> {
    fn get(&self, path: &str) -> Option<&Notes> {
        self.0
            .iter()
            .find(|(known, _)| *known == path)
            .map(|(_, notes)| notes)
    }

    fn contains_key(&self, path: &str) -> bool {
        self.get(path).is_some()
    }

    /// The publishers of its files, each once.
    fn publishers(&self) -> Vec<Option<&str>> {
        distinct(self.0.iter().map(|(_, notes)| notes.publishers.as_deref()))
    }
}

/// Moves the files that every advisory matches above them and returns those,
/// unless other files take that place. A file names the publishers whose records
/// match it. When these differ only by advisory, the file has the most common
/// ones and the other advisories name theirs. When they differ by file too, each
/// advisory lists its own files.
fn share_files<'a>(
    entries: &mut [Entry<'a>],
    matched: Vec<Files<'a>>,
    can_share: bool,
) -> Vec<Row<'a>> {
    let everywhere = |same: &dyn Fn(&Notes, &Notes) -> bool| -> Vec<(&'a str, Notes)> {
        let Some((first, others)) = matched.split_first().filter(|_| can_share) else {
            return Vec::new();
        };
        first
            .0
            .iter()
            .filter(|(path, notes)| {
                others
                    .iter()
                    .all(|own| own.get(path).is_some_and(|other| same(notes, other)))
            })
            .cloned()
            .collect()
    };
    let common = everywhere(&|a, b| a.symbols == b.symbols);
    let uniform = everywhere(&|a, b| a == b);
    let own: Vec<_> = matched.iter().map(Files::publishers).collect();
    let by_advisory =
        uniform.len() < common.len() && own.iter().all(|own| matches!(own.as_slice(), [Some(_)]));
    let usual = if by_advisory {
        let mut counts = group_by(own.iter().map(|own| own[0]), |name| *name);
        counts.sort_by_key(|(_, same)| std::cmp::Reverse(same.len()));
        counts[0].0
    } else {
        None
    };
    let mut shared = if by_advisory { common } else { uniform };
    if by_advisory {
        for (_, notes) in &mut shared {
            notes.publishers = usual.map(str::to_owned);
        }
    }
    for ((entry, files), own) in entries.iter_mut().zip(&matched).zip(&own) {
        if by_advisory
            && own[0] != usual
            && let Some(publishers) = own[0]
        {
            entry.note = format!(" | {}", matched_from(publishers));
        }
        let rows = files
            .0
            .iter()
            .filter(|(path, _)| !shared.iter().any(|(above, _)| above == path))
            .map(|(path, notes)| notes.row(path));
        entry.files.splice(0..0, rows);
    }
    shared.iter().map(|(path, notes)| notes.row(path)).collect()
}

/// Each wheel's rows once, naming the wheels unless all have the row.
fn wheel_files(files: &[Vec<Row<'_>>], platforms: &[String], indent: &str) -> Vec<String> {
    let rows = files
        .iter()
        .zip(platforms)
        .flat_map(|(own, platform)| own.iter().map(move |row| (row, platform.as_str())));
    group_by(rows, |(row, _)| *row)
        .into_iter()
        .map(|(row, having)| match row {
            Row::Fix(text) => format!("{indent}{text}"),
            Row::File { path, notes } => {
                let owners = distinct(having.iter().map(|(_, platform)| *platform));
                let mut all = Vec::new();
                if owners.len() < platforms.len() {
                    all.push(owners.join(", "));
                }
                all.extend(notes.iter().cloned());
                let notes = if all.is_empty() {
                    String::new()
                } else {
                    format!(" ({})", sanitize(&all.join("; ")))
                };
                format!("{indent}File: {}{notes}", escape_line_value(path))
            }
        })
        .collect()
}

/// How the files were matched, and what that leaves open.
fn basis(group: &Group) -> String {
    let words = |code: &str| prose(code).to_ascii_lowercase().replace('_', " ");
    let mut parts = Vec::new();
    parts.extend(
        group
            .match_basis
            .as_ref()
            .map(|basis| match basis.as_str() {
                "linked_code" => "linked into the binary".into(),
                "verified_nested_package" => "nested package verified".into(),
                "declared_source_release" => "package declares this source release".into(),
                "verified_native_identity" => "identified from the binary".into(),
                _ => words(basis),
            }),
    );
    parts.extend(group.upstream_commit.as_ref().map(|commit| {
        let short: String = sanitize(commit).chars().take(12).collect();
        format!("upstream commit {short}")
    }));
    let flags = group.uncertainty_flags.iter().flatten();
    parts.extend(flags.map(|flag| match flag.as_str() {
        "downstream_patch_state" => "vendor patches not checked".into(),
        "optional_feature_applicability" => {
            "requires an optional feature that may be disabled".into()
        }
        _ => format!("{} unverified", words(flag)),
    }));
    parts.join(", ")
}

/// The advisories the section has described. One that affects several versions of
/// a component in the same words is described once; later rows give its ID and
/// what is their own. Its title is left out when the package's own advisories
/// above have it.
struct Described<'a> {
    texts: HashMap<&'a str, Vec<String>>,
    /// The advisories of the first row of each component version.
    rows: Vec<(String, Vec<&'a str>)>,
    titles: HashMap<&'a str, String>,
}

impl<'a> Described<'a> {
    fn new(listed: &'a [VulnerabilityAdvisory]) -> Self {
        Self {
            texts: HashMap::new(),
            rows: Vec::new(),
            titles: listed
                .iter()
                .filter_map(|row| {
                    let title = advisory_summary(row).and_then(title_line)?;
                    Some((row.osv_id.as_str(), title))
                })
                .collect(),
        }
    }

    /// `entries` with the row's own files and fixes, for the component version
    /// `name`.
    fn lines(&mut self, name: String, entries: Vec<(&Entry<'a>, Vec<String>)>) -> Vec<String> {
        let mut lines = Vec::new();
        let mut repeated = Vec::new();
        for (entry, files) in &entries {
            let id = entry.id;
            if self.texts.get(id) != Some(&entry.lines) {
                self.texts.insert(id, entry.lines.clone());
                let title = self.titles.get(id);
                let (first, rest) = entry.lines.split_first().expect("an ID line");
                lines.push(format!("{first}{}", entry.note));
                lines.extend(rest.iter().filter(|line| Some(*line) != title).cloned());
                lines.extend(files.iter().cloned());
            } else if !files.is_empty() || !entry.note.is_empty() {
                lines.push(format!(
                    "    {} (described above){}",
                    sanitize(id),
                    entry.note
                ));
                lines.extend(files.iter().cloned());
            } else {
                repeated.push(id);
            }
        }
        // An earlier row whose advisories are all here stands for its IDs.
        let whole = self
            .rows
            .iter()
            .filter(|(_, ids)| ids.len() > 2 && ids.iter().all(|id| repeated.contains(id)))
            .min_by_key(|(_, ids)| std::cmp::Reverse(ids.len()));
        if let Some((row, ids)) = whole {
            let rest: Vec<_> = repeated
                .iter()
                .filter(|id| !ids.contains(id))
                .map(|id| sanitize(id))
                .collect();
            let rest = if rest.is_empty() {
                ".".into()
            } else {
                format!(", and {}", rest.join(", "))
            };
            lines.push(format!(
                "    Described above: all {} in the first row of {row}{rest}",
                ids.len()
            ));
        } else if !repeated.is_empty() {
            lines.push("    Described above:".into());
            lines.push(id_line(&repeated, "      "));
        }
        if !self.rows.iter().any(|(known, _)| *known == name) {
            let ids = entries.iter().map(|(entry, _)| entry.id).collect();
            self.rows.push((name, ids));
        }
        lines
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const X64: &str = "manylinux_2_28_x86_64";
    const ARM: &str = "manylinux_2_28_aarch64";

    fn group(version: &str, platform: &str, files: &[&str], ids: &[&str]) -> Value {
        json!({
            "component":"ssl","component_version":version,"platform":platform,
            "artifact_path":format!("/{platform}.whl"),"artifact_digest":null,
            "match_basis":"linked_code","uncertainty_flags":[],"upstream_commit":null,
            "member_paths":files,"advisory_count":ids.len(),"advisory_ids":ids,
            "component_severity":{"highest_score":null,"scores":[
                {"band":"unscored","score":null,"score_type":null,"advisory_ids":ids}
            ]},
            "replacement_check":null,"distribution_origins":[]
        })
    }

    /// A match of one source with files of a group, by position.
    fn found(group: usize, source: &str, files: &[usize]) -> Value {
        let members: Vec<_> = files
            .iter()
            .map(|at| json!({"member_index":at,"matched_symbol_count":null}))
            .collect();
        json!({
            "group_index":group,"advisory_id":"original","source":source,"members":members,
            "verified_replacement_version":null,"complete":true
        })
    }

    fn matched(id: &str, matches: &[Value]) -> Value {
        json!({
            "advisory_source":"osv","osv_id":id,"summary":format!("Title of {id}"),"advisory_publications":[],
            "matches":{"entries":matches}
        })
    }

    fn lines_with(
        groups: &[Value],
        matches: &[Value],
        coverage: &[Value],
        gaps: &[Value],
    ) -> Vec<String> {
        fn parse<T: serde::de::DeserializeOwned>(rows: &[Value]) -> Vec<T> {
            serde_json::from_value(Value::from(rows)).unwrap()
        }
        let groups: Vec<Group> = parse(groups);
        let installed: Vec<_> = groups.iter().map(Installed::from).collect();
        let matches = parse::<Matched>(matches);
        let matches = matches
            .into_iter()
            .map(|row| (row.osv_id.clone(), row))
            .collect();
        Rows::new(Findings {
            groups: &groups,
            installed: &installed,
            matches: &matches,
            listed: &[],
            coverage: &parse(coverage),
            gaps: &parse(gaps),
            checks: &[],
            width: 80,
        })
        .component("ssl", &mut Links::default())
    }

    fn lines(groups: &[Value], matches: &[Value]) -> Vec<String> {
        lines_with(groups, matches, &[], &[])
    }

    #[test]
    fn a_file_that_every_advisory_matches_is_listed_once_above_them() {
        let groups = [group("1", X64, &["a.so", "b.so"], &["A", "B"])];
        let matches = [
            matched("A", &[found(0, "osv", &[0, 1])]),
            matched("B", &[found(0, "osv", &[0])]),
        ];
        assert_eq!(
            lines(&groups, &matches),
            [
                "  ssl 1 (manylinux_2_28_x86_64) | 2 advisories: 2 unrated, 2 matching files | linked into the binary",
                "    File: a.so (matched from OSV)",
                "    A | unrated",
                "      Title of A",
                "      File: b.so (matched from OSV)",
                "    B | unrated",
                "      Title of B",
            ]
        );
    }

    #[test]
    fn a_file_without_a_match_is_listed_and_each_advisory_keeps_its_own() {
        let groups = [group("1", X64, &["a.so", "b.so"], &["A"])];
        assert_eq!(
            lines(&groups, &[matched("A", &[found(0, "osv", &[0])])])[1..],
            [
                "    File: b.so",
                "    A | unrated",
                "      Title of A",
                "      File: a.so (matched from OSV)",
            ]
        );
    }

    #[test]
    fn an_advisory_names_only_publishers_that_differ_from_the_usual() {
        let groups = [group("1", X64, &["a.so"], &["A", "B", "C"])];
        let both = [found(0, "osv", &[0]), found(0, "cve_list", &[0])];
        let matches = [
            matched("A", &[found(0, "osv", &[0])]),
            matched("B", &both),
            matched("C", &[found(0, "osv", &[0])]),
        ];
        let text = lines(&groups, &matches);
        assert_eq!(text[1], "    File: a.so (matched from OSV)");
        assert_eq!(text[2], "    A | unrated");
        assert_eq!(text[4], "    B | unrated | matched from CVE List, OSV");
        assert_eq!(text[6], "    C | unrated");
    }

    #[test]
    fn symbol_counts_name_publishers_where_they_differ() {
        assert_eq!(
            Notes::new(&[(2, "OSV"), (2, "CVE List")]),
            Notes {
                symbols: "2 matching symbols".into(),
                publishers: Some("CVE List, OSV".into())
            }
        );
        assert_eq!(
            Notes::new(&[(1, "OSV"), (3, "CVE List")]),
            Notes {
                symbols: "3 matching symbols from CVE List; 1 matching symbol from OSV".into(),
                publishers: None
            }
        );
    }

    #[test]
    fn wheels_with_the_same_result_share_a_row_and_name_only_what_differs() {
        let groups = [
            group("1", X64, &["a.so"], &["A"]),
            group("1", ARM, &["b.so"], &["A"]),
        ];
        let mut fixed = found(1, "osv", &[0]);
        fixed["verified_replacement_version"] = json!("2.0");
        let text = lines(&groups, &[matched("A", &[found(0, "osv", &[0]), fixed])]);
        assert_eq!(
            text,
            [
                "  ssl 1 (manylinux_2_28_x86_64, manylinux_2_28_aarch64) | 1 advisory: 1 unrated, 1 matching file | linked into the binary",
                "    File: a.so (manylinux_2_28_x86_64; matched from OSV)",
                "    File: b.so (manylinux_2_28_aarch64; matched from OSV)",
                "    A | unrated",
                "      Title of A",
                "      Verified fix for this advisory on manylinux_2_28_aarch64: 2.0.",
            ]
        );
    }

    #[test]
    fn wheels_of_one_platform_name_their_artifact() {
        let mut other = group("1", X64, &["a.so"], &["A"]);
        other["artifact_path"] = json!("/other.whl");
        let groups = [group("1", X64, &["a.so"], &["A"]), other];
        let text = lines(
            &groups,
            &[matched(
                "A",
                &[found(0, "osv", &[0]), found(1, "osv", &[0])],
            )],
        );
        let headers: Vec<_> = text
            .iter()
            .filter(|line| line.starts_with("  ssl"))
            .collect();
        assert_eq!(headers.len(), 2, "{text:?}");
        assert!(headers[0].ends_with("| artifact /manylinux_2_28_x86_64.whl"));
        assert!(headers[1].ends_with("| artifact /other.whl"));
    }

    /// Each case gives the matches of every group, by source, and what the last
    /// group shows.
    #[test]
    fn a_group_points_to_files_that_an_earlier_one_listed() {
        type Matches = &'static [(&'static str, &'static [usize])];
        const OSV: Matches = &[("osv", &[0, 1])];
        const BOTH: Matches = &[("osv", &[0, 1]), ("cve_list", &[0, 1])];
        const BY_FILE: Matches = &[("osv", &[0, 1]), ("cve_list", &[0])];
        const ONE_FILE: Matches = &[("osv", &[0])];
        let cases: [(&[Matches], &str, &[&str]); 8] = [
            (&[OSV, OSV], " (listed above)", &[]),
            (
                &[OSV, BOTH],
                " (listed above; matched from CVE List, OSV)",
                &[],
            ),
            (
                &[OSV, BY_FILE],
                "",
                &[
                    "    File: a.so (matched from CVE List, OSV)",
                    "    File: b.so (matched from OSV)",
                ],
            ),
            (&[OSV, &[]], "", &["    File: a.so", "    File: b.so"]),
            // One file has a match and the other has none.
            (
                &[OSV, ONE_FILE],
                "",
                &["    File: b.so", "      File: a.so (matched from OSV)"],
            ),
            // A pointer prints no row, so later groups compare with the first.
            (
                &[OSV, BOTH, BOTH],
                " (listed above; matched from CVE List, OSV)",
                &[],
            ),
            (&[OSV, BOTH, OSV], " (listed above)", &[]),
            // The rows above differ from each other, so the pointer says which.
            (
                &[OSV, BY_FILE, OSV],
                " (listed above; matched from OSV)",
                &[],
            ),
        ];
        for (all, pointer, rows) in cases {
            let ids = ["A", "B", "C"];
            let groups: Vec<_> = (0..all.len())
                .map(|at| {
                    let mut own = group("1", X64, &["a.so", "b.so"], &[ids[at]]);
                    let flags = ["optional_feature_applicability", "build_options"];
                    own["uncertainty_flags"] = json!(flags[..at]);
                    own
                })
                .collect();
            let matches: Vec<_> = all
                .iter()
                .enumerate()
                .map(|(at, own)| {
                    let own: Vec<_> = own
                        .iter()
                        .map(|(source, files)| found(at, source, files))
                        .collect();
                    matched(ids[at], &own)
                })
                .collect();
            let text = lines(&groups, &matches);
            let headers: Vec<_> = (0..text.len())
                .filter(|at| text[*at].starts_with("  ssl"))
                .collect();
            assert_eq!(headers.len(), all.len(), "{text:?}");
            let last = &text[headers[all.len() - 1]..];
            assert!(
                last[0].contains(&format!("2 matching files{pointer} |")),
                "{text:?}"
            );
            let own: Vec<_> = last.iter().filter(|line| line.contains("File:")).collect();
            assert_eq!(own, rows, "{text:?}");
        }
    }

    #[test]
    fn files_with_and_without_notes_are_not_reduced_to_a_pointer() {
        let file = |path, notes: &str| (("1", X64, "/a.whl", path), notes.to_owned());
        let osv = "matched from OSV";
        for (a, b) in [(osv, ""), ("", osv)] {
            let mut printed = PrintedFiles::new();
            let first = vec![
                file("a.so", "matched from CVE List"),
                file("b.so", "matched from CVE List"),
            ];
            assert_eq!(listed_above(first, &mut printed), None);
            let mixed = vec![file("a.so", a), file("b.so", b)];
            assert_eq!(listed_above(mixed, &mut printed), None);
        }
    }

    #[test]
    fn a_later_version_points_to_advisories_described_above() {
        let ids = ["A", "B", "C"];
        let groups = [
            group("1", X64, &["a.so"], &ids),
            group("2", X64, &["b.so"], &ids),
        ];
        let both = [found(0, "osv", &[0]), found(1, "osv", &[0])];
        let text = lines(&groups, &ids.map(|id| matched(id, &both)));
        assert_eq!(
            text[text.len() - 3..],
            [
                "  ssl 2 (manylinux_2_28_x86_64) | 3 advisories: 3 unrated, 1 matching file | linked into the binary",
                "    File: b.so (matched from OSV)",
                "    Described above: all 3 in the first row of ssl 1.",
            ]
        );
    }

    #[test]
    fn an_origin_lists_its_files_with_their_matches() {
        let origin = json!({
            "evidence_kind":"verified_build","distribution":"centos","package_type":"rpm",
            "package_name":"openssl-libs","release":"1.0","stream":"centos:7",
            "architecture":"x86_64","source_package":"openssl","member_paths":["a.so"]
        });
        let coverage = json!({
            "component":"ssl","component_version":"1","platform":X64,
            "unresolved_advisory_count":0,"continuing_advisory_count":0,
            "member_count":2,"unchecked_vendor_patch_member_count":0,
            "advisory_ids":[],"version_matched_advisory_ids":[],
            "version_matched_severity":{
                "highest_score":null,"critical":0,"high":0,"medium":0,"low":0,"unscored":0
            },
            "distribution_origins":[origin]
        });
        let groups = [group("1", X64, &["a.so", "b.so"], &["A"])];
        let text = lines_with(
            &groups,
            &[matched("A", &[found(0, "osv", &[0, 1])])],
            &[coverage],
            &[],
        );
        assert_eq!(
            text[1..5],
            [
                "    Verified distribution build: centos:7 openssl-libs 1.0 (x86_64)",
                "      File: a.so (matched from OSV)",
                "      Source package: openssl",
                "    File: b.so (matched from OSV)",
            ]
        );
    }

    #[test]
    fn a_file_of_several_packages_is_listed_once_with_each() {
        let origin = |package: &str, release: &str, files: &[&str]| {
            json!({
                "evidence_kind":"verified_build","distribution":"centos","package_type":"rpm",
                "package_name":package,"release":release,"stream":"centos:7",
                "architecture":"x86_64","source_package":package,"member_paths":files
            })
        };
        let mut own = group("1", X64, &["a.so", "b.so"], &["A"]);
        own["distribution_origins"] = json!([
            origin("ssl-libs", "1.0", &["a.so", "b.so"]),
            origin("ssl-fips", "1.0", &["a.so"]),
            origin("ssl-fips", "1.1", &["c.so"]),
        ]);
        let text = lines_with(
            &[own],
            &[matched("A", &[found(0, "osv", &[0, 1])])],
            &[],
            &[],
        );
        assert_eq!(
            text[1..8],
            [
                "    Verified distribution build: centos:7 ssl-libs 1.0 (x86_64)",
                "      File: b.so (matched from OSV)",
                "      Source package: ssl-libs",
                "    Verified distribution builds: centos:7 ssl-fips 1.0, 1.1 (x86_64)",
                "      File: c.so (1.1)",
                "      Source package: ssl-fips",
                "    File: a.so (in centos:7 ssl-libs and centos:7 ssl-fips 1.0; matched from OSV)",
            ]
        );
        assert_eq!(text.join("\n").matches("a.so").count(), 1);
    }

    #[test]
    fn an_incomplete_match_gives_the_checks_about_its_advisory() {
        let gap = |component: Option<&str>, message: &str| {
            json!({
                "check":"range","reason":"unresolved","message":message,"next_step":"Look upstream.",
                "retry_at":null,"advisory_id":"A","advisory_count":null,"sample_advisory_ids":null,
                "component":component,"component_version":component.map(|_| "1")
            })
        };
        let groups = [group("1", X64, &["a.so"], &["A"])];
        let mut open = found(0, "osv", &[0]);
        open["complete"] = json!(false);
        let matches = [matched("A", &[open])];
        let text = lines_with(
            &groups,
            &matches,
            &[],
            &[
                gap(Some("other"), "Not this one."),
                gap(Some("ssl"), "Fix unknown."),
            ],
        );
        assert_eq!(
            text[4..],
            ["      Check incomplete: Fix unknown. Look upstream."]
        );
        let text = lines(&groups, &matches);
        assert_eq!(text[4..], ["      Check incomplete."]);
    }
}

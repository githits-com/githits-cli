use super::{error::preparation_reason, evidence};
use crate::format::{repository_name, sanitize, shell_control, shell_quote};
use githits_api::{GrepHit, GrepResponse, GrepSlice, GrepTargetStatus};
use serde_json::json;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;
use unicode_width::UnicodeWidthStr;

#[derive(Clone, Copy, Eq, PartialEq)]
pub enum GrepSyntax {
    Cli,
    Mcp,
}

#[derive(Clone, Copy)]
pub struct GrepTextOptions {
    pub width: usize,
    pub color: bool,
    pub syntax: GrepSyntax,
}

const BOLD: &str = "\x1b[1m";
const DIM: &str = "\x1b[2m";
const YELLOW: &str = "\x1b[33m";
const RESET: &str = "\x1b[0m";

pub(super) fn preparing(reason: &str) -> bool {
    matches!(
        reason,
        "repository_indexing"
            | "documentation_publishing"
            | "documentation_discovery"
            | "site_v6_required"
            | "starting_url_pending"
    )
}

pub(super) fn render(
    result: &GrepResponse,
    requested: &[String],
    options: GrepTextOptions,
) -> String {
    let groups = group_hits(&result.hits);
    let matched: HashSet<_> = result
        .hits
        .iter()
        .map(|hit| evidence(hit).target_index)
        .collect();
    let repository = result
        .hits
        .iter()
        .any(|hit| matches!(hit, GrepHit::Repository { .. }));
    let site = result
        .hits
        .iter()
        .any(|hit| matches!(hit, GrepHit::Site { .. }));
    let pending = |details: &githits_api::GrepTargetIssueDetails| {
        details.retryable && preparing(&details.reason)
    };
    let scope_gap = result.targets.iter().any(page_gap);
    let page_gap = scope_gap
        || !result.unavailable_targets.is_empty()
        || !complete_or_resumable(&result.traversal);
    let preparation_only = !scope_gap
        && !result.unavailable_targets.is_empty()
        && !matches!(result.traversal.as_str(), "failed" | "cursor_expired")
        && result
            .unavailable_targets
            .iter()
            .all(|target| pending(&target.details));
    let nothing_searched = (!result.targets.is_empty() || !result.unavailable_targets.is_empty())
        && result.targets.iter().all(unsearched);
    let exhaustive = result.traversal == "complete"
        && result.unavailable_targets.is_empty()
        && result.targets.iter().all(|scope| {
            scope.readiness == "current" && scope.traversal == "complete" && !self::page_gap(scope)
        });
    let width = options.width.max(1);
    let headline = if !result.hits.is_empty() {
        let lines = groups
            .iter()
            .map(|group| {
                group
                    .iter()
                    .map(|hit| evidence(hit).line)
                    .collect::<HashSet<_>>()
                    .len()
            })
            .sum::<usize>();
        let noun = match (repository, site) {
            (true, true) => "files/pages",
            (_, true) => {
                if groups.len() == 1 {
                    "page"
                } else {
                    "pages"
                }
            }
            _ => {
                if groups.len() == 1 {
                    "file"
                } else {
                    "files"
                }
            }
        };
        format!(
            "Found {} match{} on {lines} line{} in {} {noun}.",
            result.total_matches,
            suffix(result.total_matches, "es"),
            suffix(lines as u64, "s"),
            groups.len()
        )
    } else if result.next_cursor.is_some() {
        if preparation_only {
            "No matches on this page; some requested content is still being prepared."
        } else if page_gap {
            "No matches on this page; some requested content could not be searched."
        } else {
            "No matches on this page."
        }
        .into()
    } else if preparation_only {
        format!(
            "No matches available yet; {}requested content is still being prepared.",
            if nothing_searched { "" } else { "some " }
        )
    } else if nothing_searched {
        "None of the requested content could be searched.".into()
    } else if exhaustive {
        "No matches found.".into()
    } else {
        "No matches returned; some requested content could not be searched.".into()
    };
    let mut page = Page {
        lines: Vec::new(),
        width,
    };
    page.prose(headline);
    if options.color {
        page.lines[0] = format!("{BOLD}{}{RESET}", page.lines[0]);
    }

    if !result.targets.is_empty() {
        page.lines.extend([String::new(), "Sources:".into()]);
        for source in sources(&result.targets, &matched, exhaustive) {
            page.prose(format!("  - {source}"));
        }
    }

    let mut notes = HashSet::new();
    for entry in result.target_resolutions.iter().flatten() {
        let searched = result.targets.iter().any(|scope| {
            scope.kind == "repository"
                && scope.requested_input_indices.contains(&entry.input_index)
                && (matches!(scope.readiness.as_str(), "current" | "stale")
                    || matched.contains(&scope.target_index))
        });
        if let Some(note) = correspondence(&entry.target_resolution, searched)
            && notes.insert(note.clone())
        {
            page.prose(note);
        }
    }

    let estimates = result.indexing_estimates.as_deref().unwrap_or_default();
    for (heading, is_pending) in [("Preparing:", true), ("Not searched:", false)] {
        let omitted: Vec<_> = result
            .unavailable_targets
            .iter()
            .filter(|target| pending(&target.details) == is_pending)
            .collect();
        if !omitted.is_empty() || (is_pending && !estimates.is_empty()) {
            page.lines.extend([String::new(), heading.into()]);
        }
        let attached = if is_pending {
            append_estimates(&mut page, estimates, &omitted)
        } else {
            HashSet::new()
        };
        for item in omitted {
            if attached.contains(&item.input_index) {
                continue;
            }
            let details = &item.details;
            let name = &item.target;
            let message = details
                .message
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let retry = if details.retryable {
                "you can retry"
            } else {
                "do not retry unchanged"
            };
            let site_suggestions = details
                .suggested_site_targets
                .as_deref()
                .unwrap_or_default();
            if is_pending {
                let state = if details.reason == "repository_indexing" {
                    "indexing"
                } else {
                    "preparing documentation"
                };
                page.prose(format!("  - {}", sanitize(&format!("{name} ({state})"))));
            } else if message.is_some() && details.reason == "package_source_ref_not_found" {
                page.prose(format!(
                    "  - {name}: published, but source not searched (no matching ref)."
                ));
                let refs: Vec<_> = details
                    .suggested_refs
                    .iter()
                    .flatten()
                    .take(3)
                    .map(|entry| entry.r#ref.as_str())
                    .collect();
                if !refs.is_empty() {
                    page.prose(format!("    Nearby refs: {}.", refs.join(", ")));
                }
            } else if let Some(message) = message {
                let retry = if details.retryable {
                    "You can retry."
                } else {
                    "Do not retry unchanged."
                };
                page.prose(format!("  - {message} {retry}"));
            } else {
                let choose = if details.reason == "no_grep_scopes"
                    && !details.retryable
                    && site_suggestions.is_empty()
                {
                    "; choose a different package, repository or site target"
                } else {
                    ""
                };
                page.prose(format!(
                    "  - {name}: {}; {retry}{choose}",
                    preparation_reason(&details.reason)
                ));
            }
            for site in site_suggestions {
                page.prose(format!("    Search hosted documentation instead: {site}"));
            }
        }
    }
    for scope in &result.targets {
        coverage(&mut page, scope);
    }
    if result.traversal == "cursor_expired" {
        page.prose("Cursor expired; the search could not continue.");
    } else if result.traversal != "complete"
        && (result.next_cursor.is_none() || result.traversal != "resumable_limit")
        && (result.unavailable_targets.is_empty() || result.traversal == "failed")
        && result
            .targets
            .iter()
            .all(|scope| complete_or_resumable(&scope.traversal) && inspected(&scope.readiness))
    {
        let note = if result.next_cursor.is_some() {
            if result.hits.is_empty() {
                "The service did not explain why or whether retrying would help."
            } else {
                "Some requested content could not be searched; the service did not explain why or whether retrying would help."
            }
        } else {
            "The search did not finish, and no continuation cursor was returned. The service did not explain why the full search stopped or whether retrying would help."
        };
        page.prose(note);
    }

    let warnings = warnings(result);
    if !warnings.is_empty() {
        page.lines.push(String::new());
    }
    for warning in warnings {
        page.lines.push(format!("Warning: {warning}"));
    }
    for (index, group) in groups.iter().enumerate() {
        let first = evidence(group[0]);
        let path = first
            .read
            .path
            .as_deref()
            .map(|value| format!(" {}", locator(value, options.syntax)))
            .unwrap_or_default();
        let display = match group[0] {
            GrepHit::Site { page_url, .. } if page_url != &first.read.target => {
                format!(" [page: {}]", escape(page_url, false, true))
            }
            _ => String::new(),
        };
        page.lines.extend([
            String::new(),
            format!(
                "[{}] {}{path}{display}",
                index + 1,
                locator(&first.read.target, options.syntax)
            ),
        ]);
        append_matches(&mut page.lines, group, options.color);
        if group
            .iter()
            .any(|hit| evidence(hit).content_safety.filtered)
        {
            page.prose("Safety normalization applied; physical source coordinates remain in JSON.");
        }
    }
    let mut read = Vec::new();
    if repository {
        read.push(action(
            match options.syntax {
                GrepSyntax::Cli => {
                    r#"Files: githits read --literal-path --lines $start-$end -- "$target" "$path""#
                }
                GrepSyntax::Mcp => {
                    "Files: read target=$target path=$path start_line=$start end_line=$end"
                }
            },
            options.color,
        ));
    }
    if site {
        read.push(action(
            match options.syntax {
                GrepSyntax::Cli => r#"Pages: githits read --lines $start-$end -- "$url""#,
                GrepSyntax::Mcp => "Pages: read target=$url start_line=$start end_line=$end",
            },
            options.color,
        ));
    }
    footer(&mut page.lines, "Read:", read, options.color);
    if let Some(cursor) = &result.next_cursor {
        let operand = match options.syntax {
            GrepSyntax::Cli => format!("--cursor {}", shell_quote(cursor)),
            GrepSyntax::Mcp => format!("cursor={}", quote_json(cursor)),
        };
        footer(
            &mut page.lines,
            "More results:",
            vec!["Continue with:".into(), action(&operand, options.color)],
            options.color,
        );
    }
    let cursor = if options.syntax == GrepSyntax::Cli {
        "--cursor"
    } else {
        "cursor"
    };
    let mut follow = Vec::new();
    let footer_width = width.max(20) - 2;
    if result.traversal == "cursor_expired" {
        push_prose(
            &mut follow,
            &format!("To restart the full search, repeat the original grep and omit {cursor}."),
            footer_width,
        );
    } else {
        let retries: HashSet<_> = result
            .unavailable_targets
            .iter()
            .filter(|item| item.details.retryable)
            .map(|item| item.input_index)
            .chain(
                result
                    .targets
                    .iter()
                    .filter(|scope| scope.retryable && self::page_gap(scope))
                    .flat_map(|scope| scope.requested_input_indices.iter().copied()),
            )
            .collect();
        if !retries.is_empty() {
            follow.push("Repeat this grep for:".into());
            for (index, target) in requested
                .iter()
                .enumerate()
                .filter(|(index, _)| retries.contains(&(*index as u64)))
            {
                let position = if requested.iter().filter(|value| *value == target).count() > 1 {
                    format!(" (target {})", index + 1)
                } else {
                    String::new()
                };
                follow.push(action(
                    &format!("  {}{position}", locator(target, options.syntax)),
                    options.color,
                ));
            }
        } else if !estimates.is_empty() {
            push_prose(
                &mut follow,
                "To check for newer results, repeat this grep.",
                footer_width,
            );
        }
        if !retries.is_empty() || !estimates.is_empty() {
            let note = if !estimates.is_empty()
                || result
                    .unavailable_targets
                    .iter()
                    .any(|item| pending(&item.details))
            {
                let ms = crate::indexing::wait(estimates, None);
                let wait = match options.syntax {
                    GrepSyntax::Cli => format!("--wait {ms}"),
                    GrepSyntax::Mcp => format!("wait_timeout_ms={ms}"),
                };
                format!("Use {wait}; omit {cursor}.")
            } else {
                format!("Omit {cursor} to start a new search.")
            };
            push_prose(&mut follow, &note, footer_width);
        }
    }
    footer(&mut page.lines, "Follow-up:", follow, options.color);
    page.lines.join("\n")
}

struct Page {
    lines: Vec<String>,
    width: usize,
}

impl Page {
    fn prose(&mut self, value: impl AsRef<str>) {
        push_prose(&mut self.lines, value.as_ref(), self.width);
    }
}

fn suffix(count: u64, plural: &'static str) -> &'static str {
    if count == 1 { "" } else { plural }
}

fn action(value: &str, color: bool) -> String {
    if color {
        format!("{DIM}{value}{RESET}")
    } else {
        value.into()
    }
}

fn footer(lines: &mut Vec<String>, label: &str, body: Vec<String>, color: bool) {
    if !body.is_empty() {
        lines.push(String::new());
        lines.push(if color {
            format!("{BOLD}{label}{RESET}")
        } else {
            label.into()
        });
        lines.extend(body.into_iter().map(|line| format!("  {line}")));
    }
}

fn inspected(readiness: &str) -> bool {
    matches!(readiness, "current" | "stale" | "unspecified")
}

fn unsearched(scope: &GrepTargetStatus) -> bool {
    scope.files_scanned == Some(0) && (scope.traversal == "failed" || !inspected(&scope.readiness))
}

fn complete_or_resumable(value: &str) -> bool {
    matches!(value, "complete" | "resumable_limit")
}

fn count(value: Option<u64>) -> u64 {
    value.unwrap_or_default()
}

fn page_gap(scope: &GrepTargetStatus) -> bool {
    !(scope.readiness == "current"
        || (scope.readiness == "unspecified" && scope.traversal == "resumable_limit"))
        || !complete_or_resumable(&scope.traversal)
        || scope.error_code.is_some()
        || count(scope.binary_files_skipped) > 0
        || count(scope.files_too_large_skipped) > 0
        || count(scope.file_issues_omitted) > 0
        || scope
            .file_issues
            .as_ref()
            .is_some_and(|issues| !issues.is_empty())
}

fn coverage(page: &mut Page, scope: &GrepTargetStatus) {
    let mut notes = Vec::new();
    if scope.readiness == "unspecified" && scope.traversal != "resumable_limit" {
        notes.push("source readiness unknown");
    } else if !matches!(scope.readiness.as_str(), "unspecified" | "current") {
        notes.push(match scope.readiness.as_str() {
            "stale" => "stale snapshot",
            "not_available" => "unavailable",
            "missing_ref" => "requested ref missing",
            "reader_open_failed" => "could not open repository reader",
            "incomplete" => "incomplete index",
            "resource_limit" => "resource limit reached",
            "version_unsupported" => "unsupported documentation version",
            "read_failed" => "could not read documentation",
            other => other,
        });
    }
    if !complete_or_resumable(&scope.traversal) {
        notes.push(match scope.traversal.as_str() {
            "failed" => "search failed",
            "cursor_expired" => "cursor expired",
            _ => "incomplete search",
        });
    }
    if page_gap(scope) {
        notes.push(if scope.retryable {
            "you can retry"
        } else {
            "do not retry unchanged"
        });
    }
    let mut details = Vec::new();
    if let Some(msg) = scope
        .public_message
        .as_deref()
        .filter(|msg| !msg.is_empty())
    {
        let annotation = scope
            .error_code
            .as_ref()
            .map(|code| format!(" [{code}]"))
            .unwrap_or_default();
        details.push(format!("Reason: {msg}{annotation}"));
    } else if let Some(code) = &scope.error_code {
        details.push(format!("Error: {code}."));
    } else if scope.traversal == "failed" {
        details.push("No further failure details were provided.".into());
    }
    if !notes.is_empty() || !details.is_empty() {
        if scope.readiness == "stale"
            && let Some(commit) = &scope.commit_sha
        {
            if scope.repo_url.is_some() {
                if let Some(requested) = &scope.requested_ref {
                    details.push(format!("Requested ref: {requested}."));
                }
            } else {
                let requested = scope
                    .requested_ref
                    .as_ref()
                    .map(|requested| format!("; requested {requested}"))
                    .unwrap_or_default();
                details.push(format!("Served {commit}{requested}."));
            }
        }
        if let (Some(scanned), Some(total)) = (scope.files_scanned, scope.files_in_scope)
            && scanned != total
        {
            details.push(format!(
                "Searched {scanned} of {total} file{}.",
                suffix(total, "s")
            ));
        }
    }
    for (amount, label) in [
        (count(scope.binary_files_skipped), "binary"),
        (count(scope.files_too_large_skipped), "oversized"),
    ] {
        if amount > 0 {
            details.push(format!(
                "Skipped {amount} {label} file{}.",
                suffix(amount, "s")
            ));
        }
    }
    for issue in scope.file_issues.iter().flatten() {
        let line = if issue.line > 0 {
            format!(":{}", issue.line)
        } else {
            " (aggregate)".into()
        };
        let safety = if issue.content_safety.filtered {
            "; safety normalization applied"
        } else {
            ""
        };
        details.push(format!(
            "File issue {}{line}; {}{safety}.",
            issue.file_path, issue.code
        ));
    }
    if count(scope.file_issues_omitted) > 0 {
        details.push(format!(
            "{} additional file issue(s) omitted.",
            count(scope.file_issues_omitted)
        ));
    }
    if !notes.is_empty() || !details.is_empty() {
        let prefix = if scope.kind == "repository" {
            "Repository"
        } else {
            "Hosted docs"
        };
        let note = notes.join("; ");
        let note = if note.is_empty() {
            String::new()
        } else if note.ends_with(['.', '!', '?']) {
            format!(" {note}")
        } else {
            format!(" {note}.")
        };
        page.prose(format!("{prefix} {}:{note}", scope.target));
        for detail in details {
            page.prose(format!("  {detail}"));
        }
    }
}

struct Source<'a> {
    key: serde_json::Value,
    target: String,
    flags: Vec<&'static str>,
    requested: Vec<&'a str>,
    matched: bool,
    hosted: bool,
}

fn sources(targets: &[GrepTargetStatus], matched: &HashSet<u64>, exhaustive: bool) -> Vec<String> {
    let mut sources = Vec::<Source>::new();
    for scope in targets {
        let mut target = scope.target.clone();
        let mut identity = json!([scope.kind, scope.target]);
        let mut flags = Vec::new();
        let hosted = scope.kind == "site" && scope.canonical_site.is_some();
        if hosted && let Some(site) = &scope.canonical_site {
            let path = site
                .split_once("://")
                .map_or(site.as_str(), |(_, path)| path);
            target = format!("site:{}", path.strip_suffix('/').unwrap_or(path));
            identity = json!([scope.kind, site]);
        }
        if scope.kind == "repository"
            && let Some(repo) = &scope.repo_url
        {
            target = repository_label(repo, scope.commit_sha.as_deref());
            if let Some(sha) = &scope.commit_sha {
                identity = json!([scope.kind, repo, sha, scope.corpus]);
                match scope.corpus.as_deref() {
                    Some("source") => flags.push("source files"),
                    Some("documentation") => flags.push("repository docs"),
                    _ => {}
                }
            }
        }
        if scope.readiness == "stale" {
            flags.push("older snapshot");
        }
        let has_hits = matched.contains(&scope.target_index);
        if !has_hits && unsearched(scope) {
            flags.push("not searched");
        }
        if scope.readiness == "unspecified" && scope.traversal == "resumable_limit" {
            flags.push("not reached on this page");
        }
        let key = json!([
            identity,
            scope.readiness,
            scope.traversal,
            scope.files_scanned,
            scope.files_in_scope,
            scope.error_code,
            scope.binary_files_skipped,
            scope.files_too_large_skipped,
            scope.file_issues,
            scope.file_issues_omitted,
            scope.url_prefixes
        ]);
        let position = sources
            .iter()
            .position(|source| source.key == key)
            .unwrap_or_else(|| {
                sources.push(Source {
                    key,
                    target,
                    flags,
                    requested: Vec::new(),
                    matched: false,
                    hosted,
                });
                sources.len() - 1
            });
        let source = &mut sources[position];
        source.matched |= has_hits;
        if scope.kind == "repository"
            && let (Some(sha), Some(requested)) = (&scope.commit_sha, &scope.requested_ref)
            && requested.len() == 40
            && requested.bytes().all(|byte| byte.is_ascii_hexdigit())
            && !requested.eq_ignore_ascii_case(sha)
            && !source.requested.contains(&scope.target.as_str())
        {
            source.requested.push(&scope.target);
        }
    }
    sources
        .into_iter()
        .map(
            |Source {
                 target,
                 flags,
                 requested,
                 matched,
                 hosted,
                 ..
             }| {
                let mut flags: Vec<_> = flags.into_iter().map(str::to_owned).collect();
                if !requested.is_empty() {
                    flags.push(format!("requested: {}", requested.join(", ")));
                }
                if !matched
                    && !flags.iter().any(|flag| {
                        matches!(flag.as_str(), "not searched" | "not reached on this page")
                    })
                {
                    flags.push(
                        if exhaustive {
                            "no results"
                        } else {
                            "no matches returned"
                        }
                        .into(),
                    );
                }
                if hosted {
                    flags.push("hosted documentation".into());
                }
                sanitize(&if flags.is_empty() {
                    target
                } else {
                    format!("{target} ({})", flags.join(", "))
                })
            },
        )
        .collect()
}

fn repository_label(repo: &str, sha: Option<&str>) -> String {
    let label = repository_name(repo);
    sha.map(|value| format!("{label}@{}", value.chars().take(8).collect::<String>()))
        .unwrap_or(label)
}

fn group_hits(hits: &[GrepHit]) -> Vec<Vec<&GrepHit>> {
    let mut indices = HashMap::new();
    let mut groups = Vec::<Vec<&GrepHit>>::new();
    for hit in hits {
        let item = evidence(hit);
        let key = (
            item.target_index,
            item.read.target.as_str(),
            item.read.path.as_deref(),
        );
        let index = *indices.entry(key).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[index].push(hit);
    }
    groups
}

fn append_matches<'a>(lines: &mut Vec<String>, hits: &[&'a GrepHit], color: bool) {
    let mut rows = BTreeMap::<_, (&GrepSlice, Vec<(usize, usize)>)>::new();
    let mut add = |line, slice: &'a GrepSlice, span| {
        let (_, spans) = rows
            .entry((
                line,
                slice.start_byte,
                slice.end_byte,
                slice.content.as_str(),
            ))
            .or_insert((slice, Vec::new()));
        if let Some(span) = span {
            spans.push(span);
        }
    };
    for hit in hits {
        let hit = evidence(hit);
        for (index, slice) in hit.context_before_slices.iter().enumerate() {
            add(
                hit.line
                    .saturating_sub((hit.context_before_slices.len() - index) as u64),
                slice,
                None,
            );
        }
        add(
            hit.line,
            &hit.line_slice,
            Some((hit.match_start_byte as usize, hit.match_end_byte as usize)),
        );
        for (index, slice) in hit.context_after_slices.iter().enumerate() {
            add(hit.line.saturating_add(index as u64 + 1), slice, None);
        }
    }
    let gutter = rows
        .last_key_value()
        .map_or(1, |((number, ..), _)| number.to_string().len());
    let has_context = rows.values().any(|(_, spans)| spans.is_empty());
    let mut last = None;
    for ((number, ..), (slice, mut spans)) in rows {
        if has_context && last.is_some_and(|previous: u64| previous.saturating_add(1) < number) {
            lines.push("--".into());
        }
        last = Some(number);
        let delimiter = if spans.is_empty() { '-' } else { ':' };
        let mut content = if slice.start_byte > 0 {
            "[...] ".into()
        } else {
            String::new()
        };
        if color {
            spans.sort_unstable();
            let mut merged: Vec<(usize, usize)> = Vec::new();
            for (start, end) in spans.into_iter().filter(|(start, end)| start < end) {
                if let Some((_, previous_end)) = merged.last_mut()
                    && start <= *previous_end
                {
                    *previous_end = (*previous_end).max(end);
                } else {
                    merged.push((start, end));
                }
            }
            let mut start = 0;
            for (left, right) in merged {
                content.push_str(&escape(&slice.content[start..left], true, false));
                write!(
                    content,
                    "{BOLD}{YELLOW}{}{RESET}",
                    escape(&slice.content[left..right], true, false)
                )
                .unwrap();
                start = right;
            }
            content.push_str(&escape(&slice.content[start..], true, false));
        } else {
            content.push_str(&escape(&slice.content, true, false));
        }
        if slice.end_byte < slice.original_line_bytes {
            content.push_str(" [...]");
        }
        lines.push(format!("{number:>gutter$}{delimiter} {content}"));
    }
}

fn escape(value: &str, tabs: bool, backslashes: bool) -> String {
    let mut output = String::new();
    for character in value.chars() {
        if shell_control(character) && !(tabs && character == '\t') {
            write!(output, "\\u{:04x}", character as u32).unwrap();
        } else {
            if backslashes && character == '\\' {
                output.push('\\');
            }
            output.push(character);
        }
    }
    output
}

pub(super) fn push_prose(lines: &mut Vec<String>, value: &str, width: usize) {
    let text = escape(value, false, true);
    let trimmed = text.trim_start_matches(' ');
    let indent = text.len() - trimmed.len();
    let prefix = indent + usize::from(trimmed.starts_with("- ")) * 2;
    let mut current = text[..prefix].to_owned();
    for word in text[prefix..].split(' ') {
        if current.len() > prefix && current.width() + 1 + word.width() > width {
            lines.push(current);
            current = format!("{}{word}", " ".repeat(prefix));
        } else {
            if current.len() > prefix {
                current.push(' ');
            }
            current.push_str(word);
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
}

fn quote_json(value: &str) -> String {
    escape(&json!(value).to_string(), false, false)
}

fn locator(value: &str, syntax: GrepSyntax) -> String {
    let safe = |byte: u8| byte.is_ascii_alphanumeric() || b"_./:@%+=-".contains(&byte);
    if value.bytes().next().is_some_and(safe)
        && value.bytes().all(|byte| safe(byte) || byte == b'#')
    {
        return value.into();
    }
    match syntax {
        GrepSyntax::Cli => shell_quote(value),
        GrepSyntax::Mcp => quote_json(value),
    }
}

pub(super) fn warnings(result: &GrepResponse) -> Vec<String> {
    let mut warnings = Vec::new();
    for warning in result.path_warnings.iter().flatten() {
        let mut message = format!(
            "Path is prefixed with package path {}.",
            quote_json(&warning.repository_subpath)
        );
        if let Some(suggestion) = warning
            .suggestions
            .iter()
            .find(|s| s.target == warning.target)
        {
            write!(message, " Did you mean {}?", quote_json(&suggestion.path)).unwrap();
        }
        if !warnings.contains(&message) {
            warnings.push(message);
        }
    }
    warnings
}

fn correspondence(
    resolution: &githits_api::ListTargetResolution,
    searched: bool,
) -> Option<String> {
    let identity = resolution
        .served
        .as_ref()
        .or(resolution.resolved_requested.as_ref())?;
    let package = [
        &resolution.served,
        &resolution.resolved_requested,
        &resolution.requested,
    ]
    .into_iter()
    .flatten()
    .find_map(|source| {
        let registry = source.registry.as_deref()?;
        let name = source.package_name.as_deref()?;
        if registry.eq_ignore_ascii_case("maven") {
            name.rsplit(':').next()
        } else {
            Some(name)
        }
    });
    let target = match (package, &identity.version) {
        (Some(name), Some(version)) => format!("{name}@{version}"),
        (Some(name), None) => name.to_owned(),
        _ => "the requested package".to_owned(),
    };
    let notice = match identity.release_correspondence.as_deref()? {
        "tag_inferred" => format!("version tag, match to {target} unconfirmed"),
        "unverified" => format!("match to {target} unconfirmed"),
        "declared_revision_unavailable" => {
            format!("listed revision for {target} unavailable; another revision selected")
        }
        _ => return None,
    };
    let role = if resolution.served.is_some() && searched {
        "Source"
    } else {
        "Selected source"
    };
    let commit = identity.commit_sha.as_deref().map(|sha| {
        if sha.len() >= 12 && sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            &sha[..7]
        } else {
            sha
        }
    });
    let revision = identity.git_ref.as_deref().or(commit);
    let locator = match (&identity.repo_url, revision) {
        (Some(url), Some(reference)) => format!("{}@{reference}", repository_name(url)),
        (Some(url), None) => repository_name(url),
        (None, Some(reference)) => reference.to_owned(),
        _ => return Some(sanitize(&format!("{role}: {notice}"))),
    };
    let detail = match (identity.git_ref.as_ref(), commit) {
        (Some(_), Some(sha)) if identity.git_ref != identity.commit_sha => {
            format!("commit {sha}, ")
        }
        _ => String::new(),
    };
    Some(sanitize(&format!("{role}: {locator} ({detail}{notice})")))
}

// Keep per-input recovery advice under the work it belongs to. A single
// repository commit can be shared by multiple logical package inputs.
fn append_estimates(
    page: &mut Page,
    estimates: &[githits_api::IndexingWorkEstimate],
    omitted: &[&githits_api::GrepUnavailableTarget],
) -> HashSet<u64> {
    let mut attached = HashSet::new();
    for entry in estimates {
        let repository = entry.kind == "repository";
        let concrete = entry
            .repo_url
            .as_deref()
            .zip(entry.commit_sha.as_deref())
            .filter(|_| repository);
        let name = concrete.map_or_else(
            || entry.targets.join(", "),
            |(url, sha)| repository_label(url, Some(sha)),
        );
        let state = if repository {
            "indexing"
        } else {
            "preparing documentation"
        };
        let timing =
            crate::indexing::timing(entry.estimate.as_ref(), entry.unavailable_reason.as_deref());
        page.prose(format!("  - {} ({state}, {timing})", sanitize(&name)));
        let inputs: Vec<_> = omitted
            .iter()
            .copied()
            .filter(|item| {
                entry.targets.contains(&item.target)
                    && repository == (item.details.reason == "repository_indexing")
            })
            .collect();
        let mut seen = HashSet::new();
        for item in &inputs {
            attached.insert(item.input_index);
            let target = &item.target;
            if !seen.insert(target) {
                continue;
            }
            let suggestions: Vec<_> = inputs
                .iter()
                .filter(|i| i.target == *target)
                .flat_map(|i| i.details.suggested_site_targets.iter().flatten())
                .collect();
            if inputs.len() > 1
                || entry.targets.len() > 1
                || concrete.is_some()
                || !suggestions.is_empty()
            {
                page.prose(format!("    Requested: {target}"));
            }
            for site in suggestions {
                page.prose(format!("      Search hosted documentation instead: {site}"));
            }
        }
        if concrete.is_some() {
            let rest = entry
                .targets
                .iter()
                .filter(|target| !seen.contains(target))
                .cloned()
                .collect::<Vec<_>>();
            if !rest.is_empty() {
                page.prose(format!("    Requested: {}", rest.join(", ")));
            }
        }
    }

    attached
}

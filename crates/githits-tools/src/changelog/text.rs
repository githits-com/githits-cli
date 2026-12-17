use super::{ChangelogMode, ChangelogOutcome, ChangelogStatements, ChangelogView};
use crate::format::sanitize;
use githits_api::{ChangelogClassification, ChangelogStatement, ChangelogTier};
use regex::Regex;
use std::sync::LazyLock;
use unicode_width::UnicodeWidthStr;

const UPSTREAM_NOTES_UNAVAILABLE: &str = "Upstream release notes aren't available to this request.";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ChangelogSyntax {
    Cli,
    Mcp,
}

#[derive(Clone, Copy)]
pub struct ChangelogTextOptions {
    pub syntax: ChangelogSyntax,
    pub color: bool,
    pub width: usize,
}

impl ChangelogTextOptions {
    fn full_statement_hint(self, upgrade: bool) -> &'static str {
        if upgrade {
            return match self.syntax {
                ChangelogSyntax::Cli => "use --verbose --json for full text",
                ChangelogSyntax::Mcp => "use verbose=true with format=\"json\" for full text",
            };
        }
        match self.syntax {
            ChangelogSyntax::Cli => "use --json for full text",
            ChangelogSyntax::Mcp => "pass format=\"json\" for full text",
        }
    }

    fn full_body_hint(self) -> &'static str {
        match self.syntax {
            ChangelogSyntax::Cli => "use --verbatim for full original notes",
            ChangelogSyntax::Mcp => "pass verbatim=true for full original notes",
        }
    }
}

impl ChangelogOutcome {
    /// Render the source-ordered report with host-native expansion instructions.
    pub fn text(&self, mut options: ChangelogTextOptions) -> String {
        options.width = if options.width == 0 {
            80
        } else {
            options.width.max(20)
        };
        let count = self.entries.len();
        let heading = format!(
            "{}:{} | {} | {count} release{}",
            self.query.target.registry,
            self.query.target.name,
            self.mode_text(),
            if count == 1 { "" } else { "s" },
        );
        let mut lines = wrap_prose(&heading, "", "", options.width)
            .into_iter()
            .map(|line| paint(&line, "1", options.color))
            .collect::<Vec<_>>();
        if let Some(statements) = &self.statements {
            let filtered = self
                .query
                .changes
                .is_some_and(|changes| !changes.tiers().is_empty());
            statement_summary(&mut lines, statements, filtered, options);
        }
        if self.entries.is_empty() {
            lines.extend(["".into(), "No releases in this selection.".into()]);
        }
        let notices = self.notices();
        for entry in &self.entries {
            lines.push(String::new());
            let version = entry.version.as_deref();
            let mut title = version.unwrap_or("(unversioned)").to_owned();
            if let Some(date) = &entry.published_at {
                title.push_str(&format!(" ({})", date_label(date)));
            }
            lines.extend(
                wrap_prose(&title, "", "", options.width)
                    .into_iter()
                    .map(|line| highlight(&line, options.color)),
            );
            let coverage = self.statements.as_ref().and_then(|block| {
                block
                    .coverage
                    .iter()
                    .find(|row| Some(row.version.as_str()) == version)
            });
            let upstream_missing = self.has_changelog == Some(false)
                || coverage.is_some_and(|row| row.status == "without_notes");
            for notice in notices
                .iter()
                .filter(|notice| Some(notice.version) == version)
            {
                render_notice(&mut lines, notice, options, upstream_missing);
            }
            let items = self.statements.as_ref().map(|block| {
                block
                    .items
                    .iter()
                    .filter(|item| Some(item.version.as_str()) == version)
            });
            if let Some(items) = items.filter(|items| items.clone().next().is_some()) {
                render_statements(&mut lines, items, options, false);
                continue;
            }
            let explained = coverage.is_some_and(|row| {
                render_generation(&mut lines, row, upstream_missing, options.width)
            });
            if let Some(url) = entry.html_url.as_deref().filter(|url| !url.is_empty()) {
                prose(&mut lines, url, "  ", options.width);
            }
            if explained {
                continue;
            }
            if self.query.view == ChangelogView::Verbatim
                && let Some(body) = &entry.body
            {
                original_notes(&mut lines, body, self.query.body_preview_lines(), options);
            } else if let Some(coverage) = coverage {
                let message = if coverage.statements_total > 0 {
                    "No statements match this filter."
                } else if upstream_missing {
                    UPSTREAM_NOTES_UNAVAILABLE
                } else if coverage.status == "unparseable" {
                    "Upstream notes contain no parsed statements."
                } else {
                    "No statements match this filter."
                };
                prose(&mut lines, message, "  ", options.width);
            } else if upstream_missing {
                prose(&mut lines, UPSTREAM_NOTES_UNAVAILABLE, "  ", options.width);
            }
        }
        format!("{}\n", lines.join("\n"))
    }

    fn mode_text(&self) -> String {
        match self.query.mode() {
            ChangelogMode::Exact => format!(
                "exact {}",
                self.entries
                    .first()
                    .and_then(|entry| entry.version.as_deref())
                    .unwrap_or_default()
            ),
            ChangelogMode::Range => format!(
                "range ({}, {}] (start excluded; end included)",
                self.query.from_version.as_deref().unwrap_or("earliest"),
                self.query.to_version.as_deref().unwrap_or("latest"),
            ),
            ChangelogMode::Latest => self
                .query
                .to_version
                .as_deref()
                .map_or_else(|| "latest".into(), |cap| format!("latest up to {cap}")),
        }
    }
}

fn statement_summary(
    lines: &mut Vec<String>,
    statements: &ChangelogStatements,
    filtered: bool,
    options: ChangelogTextOptions,
) {
    lines.extend(["".into(), highlight("Changelog statements", options.color)]);
    let counts = |status| {
        statements
            .coverage
            .iter()
            .filter(|entry| entry.status == status)
            .count()
    };
    let classified = counts("classified");
    let not_assessed = counts("not_assessed");
    let without_notes = counts("without_notes");
    let unparseable = counts("unparseable");
    let matching = if filtered { "matching " } else { "" };
    prose(
        lines,
        &format!(
            "{} {matching}statements of {} parsed | versions: {classified} classified | {not_assessed} not assessed | {without_notes} without notes in this response | {unparseable} without parsed statements",
            statements.items.len(),
            statements.total_count
        ),
        "  ",
        options.width,
    );
    if statements.items.iter().any(|item| {
        matches!(&item.classification, ChangelogClassification::Assessed(label) if !matches!(label.tier, ChangelogTier::Unclassified | ChangelogTier::Unknown))
    }) {
        prose(
            lines,
            "! requires action | kind tags: should know | plain: no impact identified",
            "  ",
            options.width,
        );
    }
    if filtered {
        let unclassified: u64 = statements
            .coverage
            .iter()
            .map(|entry| u64::from(entry.statements_not_assessed))
            .sum();
        let oversize: u64 = statements
            .coverage
            .iter()
            .map(|entry| u64::from(entry.statements_unclassified))
            .sum();
        prose(
            lines,
            &format!(
                "Filter excludes {unclassified} unclassified and {oversize} too-long-to-classify statements."
            ),
            "  ",
            options.width,
        );
    }
    if without_notes > 0 || unparseable > 0 {
        prose(
            lines,
            "Missing or unparseable notes are not evidence of no risk.",
            "  ",
            options.width,
        );
    }
}

/// Returns whether generation already explains an empty statement selection.
pub(crate) fn render_generation(
    lines: &mut Vec<String>,
    release: &super::ChangelogVersionCoverage,
    missing: bool,
    width: usize,
) -> bool {
    match release.generation.as_ref().map(|g| g.status.as_str()) {
        Some("generated") if release.statements_total == 0 => {
            prose(
                lines,
                "No actionable statements (generated from commits).",
                "  ",
                width,
            );
            true
        }
        Some("pending") => missing,
        _ => false,
    }
}

pub(crate) fn render_notice(
    lines: &mut Vec<String>,
    notice: &super::project::Notice<'_>,
    options: ChangelogTextOptions,
    missing: bool,
) {
    if missing && notice.kind == "commit_analysis_incomplete" {
        prose(
            lines,
            &format!(
                "Upstream release notes aren't available to this request and {}",
                notice.message
            ),
            "  ",
            options.width,
        );
    } else {
        prose(lines, &notice.message, "  ", options.width);
    }
    if let Some(command) = notice.retry_command(options.syntax) {
        prose(
            lines,
            &format!("Please retry later with {command}"),
            "  ",
            options.width,
        );
    }
}

pub(crate) fn render_statements<'a>(
    lines: &mut Vec<String>,
    items: impl Iterator<Item = &'a ChangelogStatement>,
    options: ChangelogTextOptions,
    upgrade: bool,
) {
    let mut source_index = None;
    let mut heading = None;
    for item in items {
        if source_index != Some(item.source_index) {
            source_index = Some(item.source_index);
            heading = None;
            let source = item.source.as_deref().map(str::to_ascii_lowercase);
            let source_name = source_label(source.as_deref());
            let reference = if source.as_deref() == Some("generated") {
                "(generated from commits)".into()
            } else if let Some(url) = item.url.as_deref().filter(|url| !url.is_empty()) {
                format!("{source_name}: {url}")
            } else {
                format!("{source_name} (source URL unavailable)")
            };
            prose(lines, &reference, "  ", options.width);
        }
        if item.heading.as_deref() != heading {
            heading = item.heading.as_deref();
            if let Some(label) = heading.filter(|label| !label.is_empty()) {
                prose(lines, label, "    ", options.width);
            }
        }
        if let Some(context) = &item.context {
            let label = context
                .heading
                .as_deref()
                .filter(|label| !label.is_empty() && Some(*label) != heading)
                .map_or_else(
                    || "Context for next statement".into(),
                    |label| format!("Context for next statement - {label}"),
                );
            prose(lines, &label, "    ", options.width);
            render_quote(lines, &context.text, "      ", options.width);
            if context.text_truncated {
                prose(
                    lines,
                    &format!(
                        "Context truncated; {}.",
                        options.full_statement_hint(upgrade)
                    ),
                    "      ",
                    options.width,
                );
            }
        }
        let (annotation, style, ambiguous) = annotation(&item.classification);
        let mut prefix = "    * ".to_owned();
        if let Some(annotation) = &annotation {
            prefix.push_str(annotation);
            prefix.push(' ');
        }
        if ambiguous {
            prefix.push_str("(uncertain) ");
        }
        let start = lines.len();
        render_quote(lines, &item.text, &prefix, options.width);
        if options.color
            && let Some(line) = lines.get_mut(start)
        {
            if let Some(marker) = annotation
                && line
                    .strip_prefix("    * ")
                    .is_some_and(|line| line.starts_with(&marker))
            {
                line.replace_range(6..6 + marker.len(), &paint(&marker, style, true));
            }
            if ambiguous {
                *line = line.replacen("(uncertain)", &paint("(uncertain)", "2", true), 1);
            }
        }
        if item.text_truncated {
            prose(
                lines,
                &format!(
                    "Statement truncated; {}.",
                    options.full_statement_hint(upgrade)
                ),
                "      ",
                options.width,
            );
        }
    }
}

fn annotation(label: &ChangelogClassification) -> (Option<String>, &'static str, bool) {
    let ChangelogClassification::Assessed(label) = label else {
        return (Some("[unclassified]".into()), "2", false);
    };
    let kind = label.kind.as_deref().map(str::to_ascii_lowercase);
    let kind = match kind.as_deref() {
        Some("removes_or_renames_api") => Some("removal"),
        Some("changes_behavior_or_default") => Some("behavior"),
        Some("raises_runtime_or_platform_requirement") => Some("runtime/platform"),
        Some("changes_packaging_or_module_format") => Some("packaging/modules"),
        Some("deprecates_without_removal") => Some("deprecation"),
        Some("security_fix") => Some("security fix"),
        Some("notable_change") => Some("notable change"),
        _ => None,
    };
    let (marker, style) = match label.tier {
        ChangelogTier::Unknown => (Some("[unclassified]".into()), "2"),
        ChangelogTier::NoImpact => (None, "36"),
        ChangelogTier::Unclassified => (Some("[too long to classify - read it]".into()), "36"),
        ChangelogTier::MustAct => (Some(format!("[!{}]", kind.unwrap_or_default())), "31"),
        ChangelogTier::ShouldKnow => (Some(format!("[{}]", kind.unwrap_or("should know"))), "33"),
    };
    (
        marker,
        if label.ambiguous { "2" } else { style },
        label.ambiguous,
    )
}

/// Keep nested bullets and code distinct while wrapping prose at the caller's width.
fn render_quote(lines: &mut Vec<String>, text: &str, prefix: &str, width: usize) {
    static BULLET: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^ *(?:[-*+]|[0-9]+[.)]) +").expect("literal markdown bullet pattern")
    });
    let mut content_indent = 0;
    let mut fenced = false;
    for (index, line) in text.split('\n').enumerate() {
        let safe = sanitize(&line.replace('\t', "    "));
        let leading = safe.len() - safe.trim_start_matches(' ').len();
        let value = if index == 0 {
            content_indent = BULLET.find(&safe).map_or(0, |found| found.end());
            &safe[content_indent..]
        } else {
            safe.trim_start()
        };
        if value.trim().is_empty() {
            lines.push(String::new());
            continue;
        }
        let indent = if index == 0 {
            prefix.to_owned()
        } else {
            " ".repeat(6 + leading)
        };
        let fence = value.starts_with("```") || value.starts_with("~~~");
        let nested_bullet = BULLET.is_match(value.trim_start());
        let code = leading >= content_indent + 4 && !nested_bullet;
        if fenced || fence || code {
            lines.push(format!("{indent}{value}"));
        } else {
            let continuation = if index == 0 {
                "      ".into()
            } else {
                format!("{indent}{}", if nested_bullet { "  " } else { "" })
            };
            let initial = &indent[..indent.len() - indent.trim_start().len()];
            lines.extend(wrap_prose(
                &format!("{indent}{value}"),
                initial,
                &continuation,
                width,
            ));
        }
        if fence {
            fenced = !fenced;
        }
    }
}

fn original_notes(
    lines: &mut Vec<String>,
    body: &str,
    preview: Option<u8>,
    options: ChangelogTextOptions,
) {
    if body.trim().is_empty() {
        lines.push("  (empty release notes)".into());
        return;
    }
    let body_lines = body.split('\n').collect::<Vec<_>>();
    let cap = preview.map_or(body_lines.len(), usize::from);
    lines.extend(
        body_lines
            .iter()
            .take(cap)
            .map(|line| format!("  {}", sanitize(&line.replace('\t', "    ")))),
    );
    if body_lines.len() > cap {
        lines.push(format!(
            "  ... (+{} more lines - {})",
            body_lines.len() - cap,
            options.full_body_hint(),
        ));
    }
}

fn source_label(source: Option<&str>) -> &str {
    match source {
        Some("releases") => "Release notes",
        Some("changelog_file") => "Changelog",
        Some("hexdocs") => "HexDocs",
        Some("registry_release_notes") => "Registry notes",
        Some(source) if !source.is_empty() => source,
        _ => "Notes",
    }
}

pub(crate) fn date_label(value: &str) -> &str {
    let bytes = value.as_bytes();
    if bytes.len() >= 10
        && bytes[..10].iter().enumerate().all(|(index, byte)| {
            if matches!(index, 4 | 7) {
                *byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        })
    {
        &value[..10]
    } else {
        value
    }
}

fn prose(lines: &mut Vec<String>, value: &str, indent: &str, width: usize) {
    lines.extend(wrap_prose(value, indent, indent, width));
}

fn wrap_prose(value: &str, first: &str, continuation: &str, width: usize) -> Vec<String> {
    let value = sanitize(value);
    let mut lines = Vec::new();
    let mut line = first.to_owned();
    for word in value.split_whitespace() {
        if !line.trim().is_empty() {
            if line.width() + 1 + word.width() > width {
                lines.push(std::mem::replace(&mut line, continuation.into()));
            } else if !line.ends_with(' ') {
                line.push(' ');
            }
        }
        line.push_str(word);
    }
    if !line.trim().is_empty() {
        lines.push(line);
    }
    lines
}

fn paint(value: &str, code: &str, color: bool) -> String {
    if color {
        format!("\x1b[{code}m{value}\x1b[0m")
    } else {
        value.into()
    }
}

fn highlight(value: &str, color: bool) -> String {
    if color {
        format!("\x1b[1m\x1b[36m{value}\x1b[0m")
    } else {
        value.into()
    }
}

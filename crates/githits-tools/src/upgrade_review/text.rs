use super::{
    UpgradeReviewOutcome,
    project::{has_changes, nothing_reviewed, reviewed_versions},
};
use crate::format::{
    is_labelled_url,
    lifecycle::{has_notice, registry_notice, upgrade_support},
    quote_cli_arg, sanitize,
};
use githits_api::{
    UpgradeAdvisory, UpgradeChange, UpgradeChangeGroup, UpgradeCompatibility,
    UpgradeDependencyChanges, UpgradeDependencyIssues, UpgradeReview, UpgradeSecurity,
    UpgradeTransitivePage, UpgradeUnknownEvidence, UpgradeVersionSecurity,
};

use unicode_width::UnicodeWidthStr;

pub use crate::ChangelogSyntax as UpgradeReviewSyntax;
use crate::changelog::{
    analysis_notices, empty_release_message, render_notice, render_statement, render_statements,
};

#[derive(Clone, Copy)]
pub struct UpgradeReviewTextOptions {
    pub syntax: UpgradeReviewSyntax,
    pub width: usize,
    pub color: bool,
    pub verbose: bool,
}

impl UpgradeReviewOutcome {
    pub fn text(&self, mut options: UpgradeReviewTextOptions) -> String {
        options.width = options.width.max(20);
        let mut report = Text {
            lines: Vec::new(),
            advisory_links: Default::default(),
            min_severity: self.min_severity,
            options,
        };
        let mut reviews: Vec<_> = self.batch.reviews.iter().collect();
        reviews.sort_by_key(|review| {
            std::cmp::Reverse(
                review
                    .risk_coverage
                    .as_ref()
                    .map(|risk| risk.items_must_act_confident),
            )
        });
        let batch = reviews.len() > 1;
        if !options.verbose {
            for review in reviews {
                let index = self
                    .batch
                    .reviews
                    .iter()
                    .position(|row| std::ptr::eq(row, review))
                    .unwrap_or_default();
                report.compact(review, self, batch.then_some(index + 1));
            }
            report.advisory_sources();
            if let [r] = self.batch.reviews.as_slice()
                && r.security
                    .as_ref()
                    .and_then(|s| s.target.as_ref())
                    .is_some_and(|v| v.affected_count > 0)
            {
                let target = format!("{}:{}@{}", r.registry, r.name, reviewed_versions(r).1);
                let command = vulnerability_follow_up(options.syntax, &target, false);
                report.line(&format!("Target advisories: {command}"), "");
            }
            if self.batch.reviews.iter().all(nothing_reviewed) {
                return format!("{}\n", report.lines.join("\n").trim_end());
            }
            let hint = match options.syntax {
                UpgradeReviewSyntax::Cli => {
                    "--verbose (use --changes actionable for required actions)."
                }
                UpgradeReviewSyntax::Mcp => {
                    "verbose=true (use changes=\"actionable\" for required actions)."
                }
            };
            report.wrapped("Full evidence: ", hint, "  ", "");
            return format!("{}\n", report.lines.join("\n").trim_end());
        }
        report.line(
            &format!(
                "Upgrade review - {} {}",
                reviews.len(),
                if batch { "packages" } else { "package" }
            ),
            "1",
        );
        if batch {
            if let Some(level) = self.min_severity {
                report.line(
                    &format!(
                        "Filter  severity >= {}",
                        crate::vulnerabilities::severity_name(level)
                    ),
                    "",
                );
            }
            report.batch(self, &reviews);
        }
        if !batch || options.verbose {
            for review in reviews {
                report.review(review, self, batch);
            }
        }
        report.advisory_sources();
        format!("{}\n", report.lines.join("\n").trim_end())
    }
}

/// Blank lines around a quote are no part of its list.
fn unpadded(value: &str) -> &str {
    let content = value.len() - value.trim_start().len();
    let start = value[..content].rfind('\n').map_or(0, |at| at + 1);
    let value = &value[start..];
    let tail = value.trim_end();
    if value[tail.len()..].contains('\n') {
        tail
    } else {
        value
    }
}

struct Text {
    min_severity: Option<githits_api::VulnerabilitySeverity>,
    lines: Vec<String>,
    advisory_links: crate::publications::Links,
    options: UpgradeReviewTextOptions,
}

impl Text {
    fn compact(
        &mut self,
        r: &UpgradeReview,
        outcome: &UpgradeReviewOutcome,
        position: Option<usize>,
    ) {
        if !self.lines.is_empty() {
            self.lines.push(String::new());
        }
        let id = identity(r);
        self.line(
            &position.map_or_else(|| id.clone(), |p| format!("#{p} {id}")),
            "1;36",
        );
        if nothing_reviewed(r) {
            self.not_reviewed(r);
            self.lifecycle(r, false);
            return;
        }
        self.security(r);
        self.lifecycle(r, false);
        self.deprecation(r);
        if !r.unknown_details.is_empty() {
            self.section("Coverage gaps", "33");
            for detail in &r.unknown_details {
                self.wrapped("  ", &unknown(detail), "    ", "33");
            }
        }
        self.guides(r, "");
        if let Some(c) = &r.compatibility {
            for peer in c.peer_dependency_changes.iter().take(10) {
                self.wrapped("Peer: ", peer, "  ", "");
            }
            if c.peer_dependency_changes.len() > 10 {
                self.line(
                    &format!("+{} peer changes", c.peer_dependency_changes.len() - 10),
                    "",
                );
            }
        }
        if let Some(d) = r
            .dependency_changes
            .as_ref()
            .and_then(|d| d.direct.as_ref())
            && has_changes(d)
        {
            self.wrapped(
                "Direct dependencies: ",
                &format!(
                    "{} added, {} removed, {} changed",
                    d.added.len(),
                    d.removed.len(),
                    d.changed.len()
                ),
                "  ",
                "",
            );
        }
        if let Some(i) = &r.dependency_issues {
            self.wrapped("Dependency issues: ",&format!("{} -> {} | introduced: {} deprecated, {} duplicates, {} conflicts, {} outdated",i.current_total,i.target_total,i.introduced_deprecated.len(),i.introduced_duplicates.len(),i.introduced_conflicts.len(),i.introduced_outdated.len()),"  ","");
        }
        if let Some(block) = &r.changelog_statements {
            if block.coverage.is_empty() {
                self.line("No release coverage available.", "33");
            }
            self.wrapped(
                "Changes: ",
                &format!(
                    "{} of {} match {}",
                    block.matching_count,
                    block.total_count,
                    outcome.selection()
                ),
                "  ",
                "",
            );
            if let Some(risk) = &r.risk_coverage {
                self.risk_counts(risk, false);
            }
            if r.changelog.as_ref().and_then(|c| c.fallback.as_deref()) == Some("package_versions")
            {
                self.wrapped(
                    "",
                    "Using package-version metadata for the release list.",
                    "  ",
                    "",
                );
            }
            for gap in super::project::grouped_analysis(r, &block.coverage, false) {
                let label = if gap.count == 1 {
                    gap.notice.version.to_string()
                } else {
                    format!(
                        "{} releases ({} ... {}):",
                        gap.count, gap.notice.version, gap.last_version
                    )
                };
                self.wrapped("", &format!("{label} {}", gap.notice.message), "  ", "");
                if let Some(command) = gap.notice.retry_command(self.options.syntax) {
                    self.line(&format!("  Please retry later with {command}"), "");
                }
            }
            if position.is_none()
                && let Some(items) = &block.items
            {
                let mut last_url = None;
                for item in super::project::change_preview(items) {
                    let label = match &item.classification {
                        githits_api::ChangelogClassification::Assessed(c) => format!(
                            "{}{}",
                            match c.tier.as_str() {
                                "must_act" => "action",
                                "should_know" => "review",
                                "no_impact" => "no impact",
                                other => other,
                            },
                            if c.ambiguous { ", uncertain" } else { "" }
                        ),
                        _ => "unclassified".into(),
                    };
                    let excerpt = if !matches!(&item.classification,githits_api::ChangelogClassification::Assessed(c) if c.tier==githits_api::ChangelogTier::MustAct)
                    {
                        item.text
                            .char_indices()
                            .nth(240)
                            .map(|(i, _)| &item.text[..i])
                    } else {
                        None
                    };
                    let intro = format!(
                        "{}{} [{label}] {} {}",
                        item.version,
                        if item.source.as_deref() == Some("generated") {
                            " (generated from commits)"
                        } else {
                            ""
                        },
                        item.heading.as_deref().unwrap_or_default(),
                        item.context
                            .as_ref()
                            .and_then(|c| c.heading.as_deref())
                            .filter(|h| Some(*h) != item.heading.as_deref())
                            .unwrap_or_default(),
                    );
                    let end = if item.text_truncated || excerpt.is_some() {
                        "..."
                    } else {
                        ""
                    };
                    let context = item.context.as_ref().map_or("", |c| unpadded(&c.text));
                    let quote = format!("{}{end}", unpadded(excerpt.unwrap_or(&item.text)));
                    let parts: Vec<_> = [context, &quote]
                        .into_iter()
                        .filter(|part| !part.is_empty())
                        .collect();
                    if parts.iter().any(|part| part.contains('\n')) {
                        // Nested items and code keep their lines, as in verbose output.
                        let intro = sanitize(&intro);
                        let intro = intro.split_whitespace().collect::<Vec<_>>().join(" ");
                        render_statement(
                            &mut self.lines,
                            &parts.join("\n"),
                            &format!("{intro} "),
                            self.options.width,
                            2,
                            true,
                        );
                    } else {
                        self.wrapped("", &format!("{intro} {}", parts.join(" ")), "  ", "");
                    }
                    if excerpt.is_some() {
                        self.wrapped(
                            "",
                            "Excerpt. Use verbose for the full bounded quote.",
                            "  ",
                            "",
                        );
                    }
                    if item.text_truncated
                        || item.context.as_ref().is_some_and(|c| c.text_truncated)
                    {
                        self.wrapped(
                            "",
                            match self.options.syntax {
                                UpgradeReviewSyntax::Cli => {
                                    "Truncated. Use --verbose --json for full text."
                                }
                                UpgradeReviewSyntax::Mcp => {
                                    "Truncated. Use verbose=true with format=\"json\" for full text."
                                }
                            },
                            "  ",
                            "",
                        );
                    }
                    let url = item.url.as_deref().or_else(|| {
                        r.changelog
                            .as_ref()?
                            .entries
                            .iter()
                            .find(|e| e.version.as_ref() == Some(&item.version))?
                            .html_url
                            .as_deref()
                    });
                    if let Some(url) = url
                        && Some(url) != last_url
                    {
                        self.line(url, "");
                        last_url = Some(url);
                    }
                }
                if items.len() > 2 {
                    self.line(&format!("+{} more matching changes", items.len() - 2), "");
                }
            }
        }
    }

    fn line(&mut self, value: &str, style: &str) {
        let value = sanitize(value);
        self.lines.push(if self.options.color && !style.is_empty() {
            format!("\x1b[{style}m{value}\x1b[0m")
        } else {
            value
        });
    }

    fn section(&mut self, title: &str, style: &str) {
        self.lines.push(String::new());
        self.line(title, style);
    }

    fn wrapped(&mut self, prefix: &str, value: &str, continuation: &str, style: &str) {
        let prefix = sanitize(prefix);
        let mut line = prefix.clone();
        let clean = sanitize(&value.replace(['\r', '\n', '\t'], " "));
        for word in clean.split_whitespace() {
            let at_prefix = line == prefix;
            let separator = if at_prefix { "" } else { " " };
            if line.encode_utf16().count() + separator.len() + word.encode_utf16().count()
                <= self.options.width
                || is_labelled_url(&line, word)
                || (at_prefix && prefix.trim_end().encode_utf16().count() >= self.options.width)
            {
                line.push_str(separator);
                line.push_str(word);
            } else {
                if !line.trim().is_empty() {
                    self.line(line.trim_end(), style);
                }
                line = format!("{continuation}{word}");
            }
        }
        self.line(line.trim_end(), style);
    }

    fn limit(&self, compact: usize) -> usize {
        if self.options.verbose {
            usize::MAX
        } else {
            compact
        }
    }

    fn batch(&mut self, outcome: &UpgradeReviewOutcome, reviews: &[&UpgradeReview]) {
        let summary = outcome.summary();
        let with_transitive = reviews
            .iter()
            .filter(|review| {
                review
                    .security
                    .as_ref()
                    .is_some_and(|security| security.transitive.is_some())
            })
            .count();
        let mut clauses = vec![
            format!("{} with reported unknowns", summary.with_unknowns),
            format!(
                "{} with added direct vulnerabilities",
                summary.with_added_advisories
            ),
        ];
        let not_reviewed = reviews.iter().filter(|r| nothing_reviewed(r)).count();
        if not_reviewed > 0 {
            clauses.insert(0, format!("{not_reviewed} not reviewed"));
        }
        let gaps = reviews
            .iter()
            .filter_map(|review| review.risk_coverage.as_ref())
            .filter(|risk| {
                risk.versions_not_assessed > 0
                    || risk.versions_without_notes > 0
                    || risk.versions_unparseable > 0
            })
            .count();
        if gaps > 0 {
            let position = if not_reviewed > 0 { 2 } else { 1 };
            clauses.insert(
                position,
                format!("{gaps} with classification coverage gaps"),
            );
        }
        if with_transitive == 0 {
            clauses.push("transitive security not checked".into());
        } else {
            clauses.push(format!(
                "{} with added transitive vulnerabilities",
                summary.with_transitive_vulnerability_additions
            ));
            if with_transitive < reviews.len() {
                clauses.push(format!(
                    "{} without transitive security evidence",
                    reviews.len() - with_transitive
                ));
            }
        }
        clauses.push(format!(
            "{} with direct dependency changes",
            summary.with_direct_dependency_changes
        ));
        self.wrapped(
            "Across packages: ",
            &clauses.join(" | "),
            "                 ",
            "",
        );
        self.section("Batch triage - statement totals", "1");
        for review in reviews {
            self.triage(review, outcome);
        }
        self.wrapped(
            "  ",
            "Counts separate backend-confident statements from uncertain ones; ranking uses only confident action totals. Totals cover the whole range independently of the detailed statement filter.",
            "  ",
            "",
        );
        self.wrapped("  ", "Counts reflect available agent classifications. Missing or unparseable notes are not evidence of no risk.", "  ", "");
        if !self.options.verbose {
            self.wrapped(
                "  ",
                "Use verbose for full per-package quotes and evidence.",
                "  ",
                "",
            );
        }
        if outcome.changes.is_some() {
            self.wrapped("  ", &format!("Changes filter: {} (applies to detailed reports; triage shows whole-range totals).", outcome.selection()), "  ", "");
        }
    }

    /// The entry itself failed, so its package section adds nothing to the reason.
    fn not_reviewed(&mut self, review: &UpgradeReview) {
        let reason = |detail: &UpgradeUnknownEvidence| {
            if detail.section == "package_metadata" {
                detail.message.clone()
            } else {
                unknown(detail)
            }
        };
        if let [detail] = review.unknown_details.as_slice() {
            self.wrapped("  Not reviewed: ", &reason(detail), "    ", "33");
            return;
        }
        self.line("  Not reviewed:", "33");
        for detail in &review.unknown_details {
            self.wrapped("    ", &reason(detail), "      ", "33");
        }
    }

    fn triage(&mut self, review: &UpgradeReview, outcome: &UpgradeReviewOutcome) {
        // Only verbose batches reach this table; the reason follows in the detail.
        if nothing_reviewed(review) {
            self.line(&format!("  {} | not reviewed", identity(review)), "");
            return;
        }
        let security = review.security.as_ref();
        let current = security.and_then(|value| value.current.as_ref());
        let target = security.and_then(|value| value.target.as_ref());
        let deprecation = if review
            .lifecycle
            .as_ref()
            .and_then(|l| l.target.as_ref())
            .is_some_and(has_notice)
        {
            ""
        } else {
            match target.and_then(|value| value.deprecated) {
                Some(true) => "deprecated | ",
                Some(false) => "not deprecated | ",
                None => "",
            }
        };
        let current_unknown = current.map(|value| value.unknown_count);
        let target_unknown = target.map(|value| value.unknown_count);
        let uncertainty = if current_unknown.unwrap_or(0) > 0 || target_unknown.unwrap_or(0) > 0 {
            format!(
                " / {} -> {} unknown advisories",
                display_count(current_unknown, "?"),
                display_count(target_unknown, "?")
            )
        } else {
            String::new()
        };
        let assessment_text = [("current", current), ("target", target)]
            .into_iter()
            .filter_map(|(label, summary)| {
                let summary = summary?;
                if summary.unknown_count > 0
                    && summary.assessment_status.eq_ignore_ascii_case("unknown")
                {
                    return None;
                }
                uncertainty_text(summary, self.min_severity.is_some())
                    .map(|text| format!("{label}: {text}"))
            })
            .collect::<Vec<_>>()
            .join(" / ");
        let mut direct = format!(
            "{}: {} added / {} without a verified fix{uncertainty}",
            if self.min_severity.is_some() {
                "direct matches"
            } else {
                "direct vulnerabilities"
            },
            display_count(security.and_then(|value| count(&value.introduced)), "?"),
            display_count(security.and_then(|value| count(&value.unchanged)), "?"),
        );
        if !assessment_text.is_empty() {
            direct.push_str(&format!(" / {assessment_text}"));
        }
        if target.is_none() {
            direct.push_str(" / target assessment unavailable");
        }
        let transitive = security
            .and_then(|value| value.transitive.as_ref())
            .map_or_else(
                || "transitive: not checked".into(),
                |value| {
                    format!(
                        "{}: {} added / {} {}",
                        if self.min_severity.is_some() {
                            "transitive matches"
                        } else {
                            "transitive"
                        },
                        value.introduced_package_details.total_count,
                        value.still_affected_package_details.total_count,
                        if self.min_severity.is_some() {
                            "remaining"
                        } else {
                            "still affected"
                        }
                    )
                },
            );
        let peer = review
            .compatibility
            .as_ref()
            .map(|value| value.peer_dependency_changes.len() as u64);
        let notes = review
            .compatibility
            .as_ref()
            .map(|value| value.notes.len() as u64);
        let dependency_count = review
            .dependency_changes
            .as_ref()
            .and_then(|value| value.direct.as_ref())
            .map(|group| (group.added.len() + group.removed.len() + group.changed.len()) as u64);
        let issues = review
            .dependency_issues
            .as_ref()
            .map(|value| issue_count(value) as u64);
        self.lines.push(String::new());
        self.wrapped("  ", &identity(review), "    ", "1;36");
        self.evidence(review, outcome, true);
        self.wrapped("    ", &format!(
            "{deprecation}{direct} | {transitive} | {} peer dependency changes | {} compatibility notes | {} direct dependency changes | {} dependency issues | {} unknowns",
            display_count(peer, "not checked"),
            display_count(notes, "not checked"),
            display_count(dependency_count, "not checked"),
            display_count(issues, "not checked"),
            review.unknown_details.len(),
        ), "    ", "");
        if !self.options.verbose {
            self.lifecycle(review, true);
            if let Some(summary) = target {
                self.compact_target_advisories(&summary.advisories);
            }
            self.guides(review, "    ");
            if review
                .risk_coverage
                .as_ref()
                .is_some_and(|risk| risk.versions_not_assessed > 0)
            {
                let notice = crate::changelog::incomplete_notice(
                    &review.registry,
                    &review.name,
                    reviewed_versions(review).1,
                );
                if let Some(command) = notice.retry_command(self.options.syntax) {
                    self.wrapped("    ", &notice.message, "    ", "");
                    self.line(
                        &format!("    For the target release, retry later with {command}"),
                        "",
                    );
                }
            }
            for detail in &review.unknown_details {
                self.wrapped("    Unknown: ", &unknown(detail), "      ", "");
            }
        }
    }

    fn evidence(&mut self, review: &UpgradeReview, outcome: &UpgradeReviewOutcome, triage: bool) {
        let indent = if triage { "    " } else { "  " };
        let Some(block) = &review.changelog_statements else {
            self.wrapped(indent, "Statement evidence unavailable.", indent, "");
            return;
        };
        if block.coverage.is_empty() {
            self.wrapped(indent, "No release coverage available.", indent, "");
            return;
        }
        let Some(risk) = &review.risk_coverage else {
            self.wrapped(indent, "Classification coverage unavailable.", indent, "");
            return;
        };
        self.risk_counts(risk, triage);
        let selection = outcome.selection();
        let options = crate::ChangelogTextOptions {
            syntax: self.options.syntax,
            width: self.options.width,
            color: self.options.color,
        };
        if triage {
            return;
        }
        let Some(items) = &block.items else { return };
        self.wrapped(
            indent,
            &format!(
                "Selection: {selection} | {} matching statements of {} parsed.",
                block.matching_count, block.total_count
            ),
            indent,
            "",
        );
        if selection != "all" {
            let no_impact = risk.items_no_impact;
            let excluded = if selection == "focused" {
                format!("Filter excludes {no_impact} no-impact statements.")
            } else {
                let unassessed: u64 = block
                    .coverage
                    .iter()
                    .map(|release| u64::from(release.statements_not_assessed))
                    .sum();
                let extra = if selection == "actionable" {
                    ", and should-know statements"
                } else {
                    ""
                };
                format!(
                    "Filter excludes {no_impact} no-impact and {unassessed} unclassified statements, and {} too-long-to-classify statements{extra}.",
                    risk.items_unclassified
                )
            };
            self.wrapped(indent, &excluded, indent, "");
        }
        if risk.versions_without_notes > 0 || risk.versions_unparseable > 0 {
            self.wrapped(
                indent,
                "Missing or unparseable notes are not evidence of no risk.",
                indent,
                "",
            );
        }
        if review
            .changelog
            .as_ref()
            .and_then(|notes| notes.fallback.as_deref())
            == Some("package_versions")
        {
            self.wrapped(
                "  ",
                "Using package-version metadata for the release list.",
                "  ",
                "",
            );
        }
        self.wrapped(
            indent,
            "! requires action | kind tags: should know | plain: no impact identified",
            indent,
            "",
        );
        self.releases(review, &block.coverage, items, options);
    }

    fn guides(&mut self, review: &UpgradeReview, indent: &str) {
        for guide in review.migration_guides.iter().flatten() {
            let label = guide.label.trim();
            let label = if label == guide.url
                || matches!(
                    label.to_ascii_lowercase().as_str(),
                    "" | "migration guide" | "upgrade guide"
                ) {
                String::new()
            } else {
                format!(" ({label})")
            };
            self.wrapped(
                indent,
                &format!("Migration guide available at {}{label}", guide.url),
                "    ",
                "",
            );
        }
    }

    fn risk_counts(&mut self, risk: &githits_api::UpgradeRiskCoverage, triage: bool) {
        let act = tier_count(
            if triage { "act" } else { "require action" },
            risk.items_must_act_confident,
            risk.items_must_act_ambiguous,
        );
        let know = tier_count(
            if triage { "know" } else { "should know" },
            risk.items_should_know_confident,
            risk.items_should_know_ambiguous,
        );
        let mut counts = format!("{act} | {know}");
        if self.options.verbose || risk.items_unclassified > 0 {
            counts.push_str(&format!(
                " | {} too long to classify",
                risk.items_unclassified
            ));
        }
        let mut versions = format!("{} classified", risk.versions_classified);
        for (n, label) in [
            (risk.versions_not_assessed, "not assessed"),
            (risk.versions_without_notes, "without notes in this review"),
        ] {
            if self.options.verbose || n > 0 {
                versions.push_str(&format!(" | {n} {label}"));
            }
        }
        if risk.versions_unparseable > 0 {
            versions.push_str(&format!(" | {} unparseable", risk.versions_unparseable));
        }
        let no_impact = risk.items_no_impact;
        if triage {
            self.wrapped(
                "    ",
                &format!("{counts} | versions: {versions} | {no_impact} labeled no impact"),
                "    ",
                "",
            );
        } else {
            self.wrapped("  ", &counts, "  ", "");
            let noun = if no_impact == 1 && !self.options.verbose {
                "statement"
            } else {
                "statements"
            };
            self.wrapped(
                if self.options.verbose {
                    "  Classification coverage: "
                } else {
                    "  Releases: "
                },
                &format!("{versions} | {no_impact} {noun} labeled no impact"),
                "    ",
                "",
            );
        }
    }

    fn releases(
        &mut self,
        review: &UpgradeReview,
        coverage: &[crate::ChangelogVersionCoverage],
        items: &[githits_api::ChangelogStatement],
        options: crate::ChangelogTextOptions,
    ) {
        let notices = analysis_notices(coverage, &review.registry, &review.name);
        let mut items = items.iter().peekable();
        for release in coverage {
            let has_items = items
                .peek()
                .is_some_and(|item| item.version == release.version);
            let mut selected =
                std::iter::from_fn(|| items.next_if(|item| item.version == release.version))
                    .peekable();
            let mut release_notices = notices
                .iter()
                .filter(|notice| notice.version == release.version)
                .peekable();
            if selected.peek().is_none()
                && release.statements_total > 0
                && release.generation.is_none()
                && release_notices.peek().is_none()
            {
                continue;
            }
            let entry = review.changelog.as_ref().and_then(|log| {
                log.entries
                    .iter()
                    .find(|entry| entry.version.as_ref() == Some(&release.version))
            });
            let mut title = release.version.clone();
            if let Some(date) = entry.and_then(|entry| entry.published_at.as_deref()) {
                title.push_str(&format!(" ({})", crate::changelog::date_label(date)));
            }
            self.lines.push(String::new());
            self.wrapped("  ", &title, "  ", "1");
            // The standalone renderer owns source and quote indentation within a release.
            let start = self.lines.len();
            let indent = if options.width >= 22 { "  " } else { "" };
            let nested = crate::ChangelogTextOptions {
                width: options.width - indent.len(),
                ..options
            };
            let missing = release.status == "without_notes";
            for notice in release_notices {
                render_notice(&mut self.lines, notice, nested, missing);
            }
            if has_items {
                render_statements(&mut self.lines, selected, nested, true);
            }
            for line in &mut self.lines[start..] {
                if !line.is_empty() {
                    line.insert_str(0, indent);
                }
            }
            if !has_items {
                if let Some(url) = entry.and_then(|entry| entry.html_url.as_deref()) {
                    self.wrapped("    ", url, "    ", "");
                }
                if let Some(message) = empty_release_message(release, missing) {
                    self.wrapped("    ", message, "    ", "");
                }
            }
        }
    }

    fn review(&mut self, review: &UpgradeReview, outcome: &UpgradeReviewOutcome, batch: bool) {
        self.section(&identity(review), "1;36");
        if nothing_reviewed(review) {
            self.not_reviewed(review);
            self.lifecycle(review, false);
            return;
        }
        self.lifecycle(review, false);
        if !review.unknown_details.is_empty() {
            self.section("Unknown evidence", "1;33");
            for detail in &review.unknown_details {
                self.wrapped("  - ", &unknown(detail), "    ", "");
            }
        }
        self.guides(review, "  ");
        self.security(review);
        if !batch {
            self.advisory_sources();
        }
        self.deprecation(review);
        self.section("Changelog statements", "1");
        self.evidence(review, outcome, false);
        if let Some(compatibility) = &review.compatibility {
            self.compatibility(compatibility);
        }
        if let Some(changes) = &review.dependency_changes {
            self.dependencies(changes);
        }
        if let Some(issues) = &review.dependency_issues {
            self.issues(issues);
        }
    }

    fn bundled_components(&mut self, rows: &[githits_api::UpgradeBundledComponent]) {
        let versions = |list: &Option<Vec<String>>| match list.as_deref() {
            None => "unknown".to_owned(),
            Some([]) => "none found".to_owned(),
            Some(items) => items.join(", "),
        };
        for row in rows {
            let mut counts = match row.target_affected_count {
                None => "affected count unknown".to_owned(),
                Some(count) => format!("{count} affected"),
            };
            for (count, label) in [
                (row.fixed_count, "fixed"),
                (row.introduced_count, "added"),
                (row.unchanged_count, "not confirmed fixed"),
            ] {
                if count > 0 {
                    counts.push_str(&format!(" | {count} {label}"));
                }
            }
            self.wrapped(
                "  Bundled: ",
                &format!(
                    "{} {} -> {}: {counts}",
                    row.component,
                    versions(&row.current_versions),
                    versions(&row.target_versions),
                ),
                "           ",
                "",
            );
        }
    }

    fn severity_filter(&mut self, review: &UpgradeReview, evidence: &UpgradeSecurity) {
        use crate::vulnerabilities::{
            NO_DEPENDENCY_MATCH, no_severity_match, severity_filter_hint,
        };
        let empty = |side: &UpgradeVersionSecurity| {
            (side.affected_count == 0
                && !matches!(
                    side.assessment_status.as_str(),
                    "unsupported" | "not_assessed"
                ))
            .then(|| {
                no_severity_match(
                    side.assessment_status.eq_ignore_ascii_case("affected"),
                    side.all_count > 0,
                )
            })
        };
        let current = evidence.current.as_ref().and_then(empty);
        let target = evidence.target.as_ref().and_then(empty);
        if let Some(message) = current
            && current == target
            && evidence
                .current
                .as_ref()
                .is_some_and(|side| !side.assessment_status.eq_ignore_ascii_case("affected"))
        {
            self.wrapped("  ", message, "    ", "");
        } else {
            for (side, message) in [("Current", current), ("Target", target)] {
                if let Some(message) = message {
                    self.wrapped(&format!("  {side}: "), message, "    ", "");
                }
            }
        }
        let dependencies = evidence.transitive.as_ref().and_then(|t| {
            match (t.current_affected == 0, t.target_affected == 0) {
                (true, true) => Some("  "),
                (true, false) => Some("  Current: "),
                (false, true) => Some("  Target: "),
                _ => None,
            }
        });
        if let Some(prefix) = dependencies {
            let message = if super::project::incomplete(review, "transitive_security") {
                "Dependency check incomplete. No confirmed dependency finding matches the severity filter."
            } else {
                NO_DEPENDENCY_MATCH
            };
            self.wrapped(prefix, message, "    ", "");
        }
        if current.is_some() || target.is_some() || dependencies.is_some() {
            let option = match self.options.syntax {
                UpgradeReviewSyntax::Cli => "--min-severity",
                UpgradeReviewSyntax::Mcp => "min_severity",
            };
            self.wrapped("  ", &severity_filter_hint(option), "    ", "");
        }
    }

    fn security(&mut self, review: &UpgradeReview) {
        if review.security.is_none() && self.options.verbose && self.min_severity.is_none() {
            return;
        }
        if self.options.verbose {
            self.section("Security", "1");
        }
        if let Some(level) = self.min_severity {
            self.wrapped(
                "  ",
                &format!(
                    "Filter severity >= {}",
                    crate::vulnerabilities::severity_name(level)
                ),
                "    ",
                "",
            );
        }
        let Some(evidence) = &review.security else {
            self.line("Security assessment unavailable", "33");
            return;
        };
        if self.min_severity.is_some() {
            self.severity_filter(review, evidence);
        }
        let current = evidence.current.as_ref().map(|value| value.affected_count);
        let target = evidence.target.as_ref().map(|value| value.affected_count);
        let added = count(&evidence.introduced);
        let fixed = count(&evidence.fixed);
        let unchanged = count(&evidence.unchanged);
        let attention = added.unwrap_or(0) > 0 || unchanged.unwrap_or(0) > 0;
        let mut direct = format!(
            "{}{} -> {} {}",
            display_count(current, "unknown"),
            if self.options.verbose && self.min_severity.is_none() {
                " affected"
            } else {
                ""
            },
            display_count(target, "unknown"),
            if self.min_severity.is_some() {
                "matching findings"
            } else {
                "affected"
            }
        );
        for (n, label) in [
            (fixed, "fixed"),
            (added, "added"),
            (
                unchanged,
                if self.options.verbose {
                    "without a verified fix"
                } else {
                    "not confirmed fixed"
                },
            ),
        ] {
            if self.options.verbose || n != Some(0) {
                direct.push_str(&format!(" | {} {label}", display_count(n, "unknown")));
            }
        }
        self.wrapped(
            "  Direct: ",
            &direct,
            "          ",
            if attention { "33" } else { "" },
        );
        if let Some(rows) = &evidence.bundled_components {
            self.bundled_components(rows);
        }
        for (label, summary) in [("Current", &evidence.current), ("Target", &evidence.target)] {
            if let Some(summary) = summary {
                let coverage_incomplete = !self.options.verbose
                    && super::project::incomplete(review, &format!("{label}_vulnerabilities"));
                if coverage_incomplete {
                    self.line(&format!("  {label} coverage incomplete"), "33");
                }
                self.assessment(review, label, summary, coverage_incomplete);
            }
        }
        if !self.options.verbose
            && let Some(target) = &evidence.target
        {
            self.compact_target_advisories(&target.advisories);
        }
        if let Some(transitive) = &evidence.transitive {
            let introduced = transitive.introduced_package_details.total_count;
            let fixed = transitive.fixed_package_details.total_count;
            let remaining = transitive.still_affected_package_details.total_count;
            let mut summary = if self.min_severity.is_some() {
                let gap = if !self.options.verbose
                    && super::project::incomplete(review, "transitive_security")
                {
                    "incomplete | "
                } else {
                    ""
                };
                format!(
                    "{gap}{} -> {} packages with matches",
                    transitive.current_affected, transitive.target_affected
                )
            } else if self.options.verbose {
                format!(
                    "{} affected packages -> {}",
                    transitive.current_affected, transitive.target_affected
                )
            } else {
                let gap = if super::project::incomplete(review, "transitive_security") {
                    "incomplete | "
                } else {
                    ""
                };
                format!(
                    "{gap}{} -> {} confirmed affected packages",
                    transitive.current_affected, transitive.target_affected
                )
            };
            for (n, label) in [
                (fixed, "fixed"),
                (introduced, "added"),
                (
                    remaining,
                    if self.min_severity.is_some() {
                        "remaining matches"
                    } else {
                        "still affected"
                    },
                ),
            ] {
                if self.options.verbose || n > 0 {
                    summary.push_str(&format!(" | {n} {label}"));
                }
            }
            self.wrapped(
                "  Transitive: ",
                &summary,
                "             ",
                if introduced > 0 || remaining > 0 {
                    "33"
                } else {
                    ""
                },
            );
        } else {
            self.line("  Transitive: not checked", "33");
        }
        if !self.options.verbose {
            return;
        }
        for (label, findings, version, style) in [
            (
                "Added direct advisories",
                &evidence.introduced,
                &evidence.target,
                "33",
            ),
            (
                "Fixed direct advisories",
                &evidence.fixed,
                &evidence.current,
                "",
            ),
            (
                "Current direct advisories without a verified fix",
                &evidence.unchanged,
                &evidence.target,
                "33",
            ),
        ] {
            if let Some(findings) = findings {
                self.advisories(label, findings, version.as_ref(), style);
            }
        }
        if let Some(transitive) = &evidence.transitive {
            self.transitive_page(
                "Added transitive vulnerable packages",
                &transitive.introduced_package_details,
                "33",
            );
            self.transitive_page(
                "Still affected transitive packages",
                &transitive.still_affected_package_details,
                "33",
            );
            self.transitive_page(
                "Fixed transitive vulnerable packages",
                &transitive.fixed_package_details,
                "",
            );
        }
    }

    fn assessment(
        &mut self,
        review: &UpgradeReview,
        label: &str,
        summary: &UpgradeVersionSecurity,
        coverage_incomplete: bool,
    ) {
        let uncertainty = uncertainty_text(summary, self.min_severity.is_some());
        let explanation = if summary.unknown_count > 0 {
            let noun = if summary.all_count == 1 {
                "advisory"
            } else {
                "advisories"
            };
            let mut explanation = format!(
                "{} of {} {noun} not evaluable",
                summary.unknown_count, summary.all_count
            );
            if !summary.assessment_status.eq_ignore_ascii_case("unknown")
                && let Some(text) = uncertainty
            {
                explanation.push_str("; ");
                explanation.push_str(&text);
            }
            if !self.options.verbose {
                explanation.push('.');
            }
            explanation
        } else if let Some(text) = uncertainty {
            text
        } else {
            return;
        };
        if coverage_incomplete {
            self.wrapped("    ", &explanation, "    ", "");
        } else {
            self.wrapped(&format!("  {label}: "), &explanation, "    ", "");
        }
        if summary.unknown_count > 0 {
            let target = format!("{}:{}@{}", review.registry, review.name, summary.version);
            let command = vulnerability_follow_up(self.options.syntax, &target, true);
            self.line(&format!("    Try: {command}"), "");
        }
    }

    fn compact_target_advisories(&mut self, advisories: &[UpgradeAdvisory]) {
        if advisories.is_empty() {
            return;
        }
        self.line("  Open on target:", "");
        for advisory in super::project::ranked(advisories) {
            let mut row = advisory_label(advisory)
                + &self
                    .advisory_links
                    .references(advisory.advisory_publications.iter(), 1);
            if !advisory.fixed_in.is_empty() {
                row.push_str(&format!(" fixed in {}", advisory.fixed_in.join(", ")));
            }
            self.wrapped("    ", &row, "      ", "");
            if let Some(title) = super::project::compact_summary(advisory.summary.as_deref()) {
                self.wrapped("      ", &title, "        ", "");
            }
            if let Some(notice) = advisory
                .assessment_reasons
                .as_deref()
                .and_then(crate::vulnerabilities::target_advisory_notice)
            {
                self.wrapped("      ", &notice, "        ", "");
            }
        }
        if advisories.len() > 2 {
            self.line(&format!("    +{} more confirmed", advisories.len() - 2), "");
        }
    }

    fn advisory_sources(&mut self) {
        let links = std::mem::take(&mut self.advisory_links.0);
        if links.is_empty() {
            return;
        }
        self.section("Advisory sources", "1");
        for (index, link) in links.into_iter().enumerate() {
            self.wrapped(&format!("  [{}] ", index + 1), &link.row(), "      ", "");
        }
    }

    fn advisories(
        &mut self,
        label: &str,
        advisories: &[UpgradeAdvisory],
        version: Option<&UpgradeVersionSecurity>,
        style: &str,
    ) {
        if advisories.is_empty() {
            return;
        }
        self.line(&format!("  {label}"), style);
        let limit = self.limit(2);
        // A comparison row has no assessment; the release it is about has one.
        let assessed = version
            .into_iter()
            .flat_map(|release| &release.advisories)
            .filter_map(|row| Some((row.id.as_deref()?, row)))
            .collect::<std::collections::HashMap<_, _>>();
        for advisory in advisories.iter().take(limit) {
            let prefix = format!(
                "    - {}{}",
                advisory_label(advisory),
                self.advisory_links
                    .references(advisory.advisory_publications.iter(), usize::MAX)
            );
            let own = advisory.id.as_deref().and_then(|id| assessed.get(id));
            let reasons = own
                .and_then(|row| row.assessment_reasons.as_deref())
                .unwrap_or_default();
            let notice = crate::vulnerabilities::target_advisory_notice(reasons);
            let mut explanations: Vec<_> = Vec::new();
            for text in reasons
                .iter()
                .filter_map(|reason| crate::vulnerabilities::assessment_reason(reason))
                .filter(|text| !notice.as_deref().is_some_and(|own| own.contains(text)))
            {
                if !explanations.contains(&text) {
                    explanations.push(text);
                }
            }
            let prose = [
                own.and_then(|row| row.assessment_status.as_deref())
                    .filter(|status| !status.eq_ignore_ascii_case("not_assessed"))
                    .and_then(|status| status_uncertainty(status, true)),
                notice
                    .zip(version)
                    .map(|(notice, release)| format!("{}: {notice}", release.version)),
                (!explanations.is_empty()).then(|| explanations.join("; ")),
                advisory.summary.clone().filter(|text| !text.is_empty()),
                (!advisory.fixed_in.is_empty())
                    .then(|| format!("fixed in {}", advisory.fixed_in.join(", "))),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" | ");
            if prose.is_empty() {
                self.line(&prefix, "");
            } else {
                self.wrapped(&format!("{prefix}: "), &prose, "      ", "");
            }
        }
        self.more_with_verbose(advisories.len(), limit);
    }

    fn transitive_page(&mut self, label: &str, page: &UpgradeTransitivePage, style: &str) {
        if page.total_count == 0 {
            return;
        }
        self.line(&format!("  {label}"), style);
        let limit = self.limit(2);
        for package in page.entries.iter().take(limit) {
            let heading = format!(
                "    - {}:{}@{}",
                package.registry,
                package.name,
                package.versions.join("|")
            );
            let label = package
                .max_severity_label
                .as_deref()
                .filter(|s| !s.is_empty());
            let highest = match (package.max_severity_score, label) {
                (Some(score), Some(label)) => format!(", highest {score} {label}"),
                (Some(score), None) => format!(", highest {score}"),
                (None, Some(label)) => format!(", highest {label}"),
                (None, None) => String::new(),
            };
            let facts = format!("{} affected{highest}", package.affected_count);
            let row = format!("{heading} | {facts}");
            if row.width() <= self.options.width {
                self.line(&row, "");
            } else {
                self.line(&heading, "");
                self.wrapped("      ", &facts, "      ", "");
            }
            // The producer can omit a linked finding from the display ID list.
            let mut ids: Vec<_> = package.advisory_ids.iter().map(String::as_str).collect();
            for link in &package.advisory_publications {
                if !ids.contains(&link.finding_id.as_str())
                    && crate::publications::is_publication_url(&link.publication.advisory_url)
                {
                    ids.push(&link.finding_id);
                }
            }
            if !ids.is_empty() {
                let ids = ids
                    .into_iter()
                    .map(|id| {
                        let refs = self.advisory_links.references(
                            package
                                .advisory_publications
                                .iter()
                                .filter(|p| p.finding_id == id)
                                .map(|p| &p.publication),
                            usize::MAX,
                        );
                        format!("{id}{refs}")
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                self.wrapped("      Advisories: ", &ids, "                  ", "");
            }
        }
        self.more_with_verbose(page.entries.len(), limit);
        let additional = page.total_count.saturating_sub(page.entries.len() as u64);
        if page.truncated || additional > 0 {
            self.line(
                &format!("    - ... +{additional} more not returned by backend page"),
                "",
            );
        }
    }

    fn lifecycle(&mut self, review: &UpgradeReview, compact: bool) {
        let Some(pair) = &review.lifecycle else {
            return;
        };
        let (indent, body) = if compact {
            ("    ", "    ")
        } else {
            ("", "  ")
        };
        let width = self.options.width - body.len();
        let verbose = self.options.verbose;
        let flag = match self.options.syntax {
            UpgradeReviewSyntax::Cli => "--verbose",
            UpgradeReviewSyntax::Mcp => "verbose=true",
        };
        let support = upgrade_support(pair.current.as_ref(), pair.target.as_ref(), verbose);
        let current = registry_notice(
            pair.current.as_ref(),
            reviewed_versions(review).0,
            width,
            verbose,
            false,
            flag,
        );
        let target = registry_notice(
            pair.target.as_ref(),
            reviewed_versions(review).1,
            width,
            verbose,
            false,
            flag,
        );
        let mut section = |title: &str, lines: Vec<String>, registry: bool| {
            if lines.is_empty() {
                return;
            }
            if !compact {
                self.lines.push(String::new());
            }
            self.line(&format!("{indent}{title}"), "1");
            for line in lines {
                let style = if registry || line.starts_with("WARNING:") {
                    "33"
                } else {
                    ""
                };
                if registry {
                    self.line(&format!("{body}{line}"), style);
                } else {
                    self.wrapped(body, &line, &format!("{body}  "), style);
                }
            }
        };
        section("Upstream security support", support, false);
        let mut notice = |title: &str, text: &str| {
            section(title, text.lines().map(str::to_owned).collect(), true)
        };
        let matching_reasons = pair
            .current
            .as_ref()
            .zip(pair.target.as_ref())
            .is_some_and(|(a, b)| publisher_reasons(a).eq(publisher_reasons(b)));
        match (current, target) {
            (Some(a), Some(b)) if a == b && matching_reasons => {
                notice("Registry notice for both releases", &a)
            }
            (current, target) => {
                if let Some(text) = current {
                    notice("Current registry notice", &text);
                }
                if let Some(text) = target {
                    notice("Target registry notice", &text);
                }
            }
        }
    }

    fn deprecation(&mut self, review: &UpgradeReview) {
        let security = review.security.as_ref();
        let pair = review.lifecycle.as_ref();
        let current = security
            .and_then(|s| s.current.as_ref())
            .is_some_and(|s| s.deprecated == Some(true))
            && !pair
                .and_then(|p| p.current.as_ref())
                .is_some_and(has_notice);
        let target = security.and_then(|s| s.target.as_ref()).filter(|s| {
            s.deprecated == Some(true)
                && !pair.and_then(|p| p.target.as_ref()).is_some_and(has_notice)
        });
        if !current && target.is_none() {
            return;
        }
        self.section("Deprecation", "1");
        if current {
            self.line("  Current: deprecated", "33");
        }
        if let Some(target) = target {
            let reason = target
                .deprecation_reason
                .as_deref()
                .filter(|v| !v.is_empty())
                .map_or_else(|| "deprecated".into(), |text| format!("deprecated: {text}"));
            self.wrapped("  Target: ", &reason, "          ", "33");
        }
    }

    fn compatibility(&mut self, compatibility: &UpgradeCompatibility) {
        if compatibility.peer_dependency_changes.is_empty() && compatibility.notes.is_empty() {
            return;
        }
        self.section("Compatibility", "1");
        if !compatibility.peer_dependency_changes.is_empty() {
            self.line("  Peer dependency changes", "");
            let limit = self.limit(10);
            for change in compatibility.peer_dependency_changes.iter().take(limit) {
                self.wrapped("    - ", change, "      ", "");
            }
            self.more_with_verbose(compatibility.peer_dependency_changes.len(), limit);
        }
        for note in &compatibility.notes {
            self.wrapped("  Note: ", note, "        ", "");
        }
    }

    fn dependencies(&mut self, changes: &UpgradeDependencyChanges) {
        self.section("Dependencies", "1");
        if let Some(direct) = &changes.direct {
            self.dependency_group("Direct", direct, true);
        }
        if let Some(transitive) = &changes.transitive {
            self.dependency_group("Transitive", transitive, self.options.verbose);
            if !self.options.verbose && has_changes(transitive) {
                self.line(
                    "  More transitive dependency details are available with verbose output.",
                    "",
                );
            }
        }
    }

    fn dependency_group(&mut self, scope: &str, group: &UpgradeChangeGroup, show_rows: bool) {
        self.line(
            &format!(
                "  {scope}: {} added | {} removed | {} changed",
                group.added.len(),
                group.removed.len(),
                group.changed.len()
            ),
            "",
        );
        if !show_rows {
            return;
        }
        let limit = self.limit(5);
        for (label, items) in [
            ("added", &group.added),
            ("removed", &group.removed),
            ("changed", &group.changed),
        ] {
            if items.is_empty() {
                continue;
            }
            let extra = items.len().saturating_sub(limit);
            let detail = if extra == 0 {
                String::new()
            } else {
                format!(" (+{extra} more) with verbose output")
            };
            self.line(&format!("  {scope} {label}{detail}"), "");
            for item in items.iter().take(limit) {
                self.line(&format!("    - {}", change_item(item)), "");
            }
        }
    }

    fn issues(&mut self, issues: &UpgradeDependencyIssues) {
        self.section("Dependency issues", "1");
        let introduced = issue_count(issues);
        let previous = issues.current_total;
        let proposed = issues.target_total;
        if introduced == 0 {
            self.line(
                &format!(
                    "  none introduced | current total: {previous} | target total: {proposed}"
                ),
                "",
            );
            return;
        }
        self.line(
            &format!(
                "  {introduced} introduced | current total: {previous} | target total: {proposed}"
            ),
            "33",
        );
        let limit = self.limit(5);
        for (name, values) in issue_groups(issues) {
            if values.is_empty() {
                continue;
            }
            self.line(&format!("  Introduced {name}"), "33");
            for value in values.iter().take(limit) {
                self.line(&format!("    - {value}"), "");
            }
            self.more_with_verbose(values.len(), limit);
        }
    }

    fn more_with_verbose(&mut self, count: usize, limit: usize) {
        if count > limit {
            self.line(
                &format!("    - ... +{} more with verbose output", count - limit),
                "",
            );
        }
    }
}

// Compact notices can share the same 157-character prefix but differ in the advice.
fn publisher_reasons(data: &githits_api::Lifecycle) -> impl Iterator<Item = Option<&str>> {
    data.findings
        .iter()
        .map(|f| f.reason.as_deref())
        .chain(data.retained_warnings.iter().map(|w| w.reason.as_deref()))
}

fn tier_count(label: &str, confident: u32, uncertain: u32) -> String {
    if uncertain == 0 {
        format!("{confident} {label}")
    } else {
        format!("{confident} {label} (+{uncertain} uncertain)")
    }
}

/// Name each reviewed release, and the request where it named something else.
fn identity(review: &UpgradeReview) -> String {
    let release = |version: &str, requested: &str| {
        if version == requested {
            version.to_owned()
        } else {
            format!("{version} (requested {requested})")
        }
    };
    let (current, target) = reviewed_versions(review);
    format!(
        "{}:{} {} -> {} ({})",
        review.registry,
        review.name,
        release(current, &review.current_version),
        release(target, &review.target_version),
        review.version_delta
    )
}

fn unknown(evidence: &UpgradeUnknownEvidence) -> String {
    format!(
        "{}: {}",
        evidence.section.to_ascii_lowercase().replace('_', " "),
        evidence.message
    )
}

fn vulnerability_follow_up(syntax: UpgradeReviewSyntax, target: &str, unknown: bool) -> String {
    let target = sanitize(target);
    match syntax {
        UpgradeReviewSyntax::Cli => {
            let scope = if unknown { " --scope unknown" } else { "" };
            format!("githits pkg vulns {}{scope}", quote_cli_arg(&target))
        }
        UpgradeReviewSyntax::Mcp => {
            let scope = if unknown {
                " advisory_scope=\"unknown\""
            } else {
                ""
            };
            format!("pkg_vulns target={}{scope}", serde_json::json!(target))
        }
    }
}

fn count(rows: &Option<Vec<UpgradeAdvisory>>) -> Option<u64> {
    rows.as_ref().map(|values| values.len() as u64)
}

fn display_count(count: Option<u64>, unavailable: &str) -> String {
    count.map_or_else(|| unavailable.into(), |count| count.to_string())
}

fn uncertainty_text(summary: &UpgradeVersionSecurity, filtered: bool) -> Option<String> {
    let affected = summary.affected_count > 0;
    if filtered && !affected && summary.assessment_status.eq_ignore_ascii_case("affected") {
        return None;
    }
    status_uncertainty(&summary.assessment_status, affected)
}

/// What `status` adds to a row that already says whether the release is affected.
fn status_uncertainty(status: &str, affected: bool) -> Option<String> {
    let status = status.to_ascii_uppercase();
    match (status.as_str(), affected) {
        ("AFFECTED", true) | ("NON_AFFECTING", false) => None,
        ("UNSUPPORTED", _) => Some("vulnerability data unavailable for this package assessment; no findings is not evidence of safety".into()),
        ("UNKNOWN", _) => Some("assessment incomplete".into()),
        ("NOT_ASSESSED", _) => Some("no concrete version assessed".into()),
        _ => Some(status),
    }
}

fn severity(label: Option<&str>, score: Option<f64>) -> String {
    label.map_or_else(String::new, |label| match score {
        Some(score) => format!(" {label}({score})"),
        None => format!(" {label}"),
    })
}

fn advisory_label(advisory: &UpgradeAdvisory) -> String {
    let id = advisory
        .id
        .as_deref()
        .or_else(|| advisory.aliases.first().map(String::as_str))
        .unwrap_or("unknown-id");
    let severity = severity(advisory.severity_label.as_deref(), advisory.severity);
    let malicious = if advisory.is_malicious == Some(true) {
        " malicious"
    } else {
        ""
    };
    format!("{id}{severity}{malicious}")
}

pub(super) fn advisory_sort_score(advisory: &UpgradeAdvisory) -> f64 {
    advisory.severity.unwrap_or_else(|| {
        match advisory
            .severity_label
            .as_deref()
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            Some("critical") => 9.0,
            Some("high") => 7.0,
            Some("medium") => 4.0,
            Some("low") => 0.1,
            _ => -1.0,
        }
    })
}

fn change_item(item: &UpgradeChange) -> String {
    let name = item.registry.as_ref().map_or_else(
        || item.name.clone(),
        |registry| format!("{registry}:{}", item.name),
    );
    let from = item.from_versions.join("|");
    let to = item.to_versions.join("|");
    if !from.is_empty() && !to.is_empty() && from != to {
        format!("{name} {from} -> {to}")
    } else if !to.is_empty() {
        format!("{name}@{to}")
    } else if !from.is_empty() {
        format!("{name}@{from}")
    } else {
        name
    }
}

fn issue_groups(issues: &UpgradeDependencyIssues) -> [(&'static str, &[String]); 4] {
    [
        ("deprecated", &issues.introduced_deprecated),
        ("duplicates", &issues.introduced_duplicates),
        ("conflicts", &issues.introduced_conflicts),
        ("outdated", &issues.introduced_outdated),
    ]
}

fn issue_count(issues: &UpgradeDependencyIssues) -> usize {
    issue_groups(issues)
        .iter()
        .map(|(_, rows)| rows.len())
        .sum()
}

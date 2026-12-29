use crate::publications::{Links, primary, publisher_name};
mod bundled;
use super::outcome;
use super::project::{
    advisory_dates, advisory_summary, bundled_scores, bundled_severity_counts, compare_for_text,
    severity_band,
};
use super::source_checks::clock;
use super::upgrade_paths::Paths;
use super::upgrades::{self, Installed, platform_name};
use super::{
    VulnerabilityAdvisory, VulnerabilityOutcome, VulnerabilityScope, VulnerabilitySeverity,
};
use crate::format::{escape_line_value, sanitize, shell_quote, wrap_terminal_prose};
pub(super) use bundled::{batch_checks, compact_section};
use githits_api::{VulnerabilityCoverageGap, VulnerabilityUpgradeReason};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use time::{OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum VulnerabilitySyntax {
    Cli,
    Mcp,
}

#[derive(Clone, Copy)]
pub struct VulnerabilityTextOptions {
    pub syntax: VulnerabilitySyntax,
    pub verbose: bool,
    pub color: bool,
    pub width: usize,
}

pub(crate) fn severity_name(severity: VulnerabilitySeverity) -> &'static str {
    match severity {
        VulnerabilitySeverity::Low => "low",
        VulnerabilitySeverity::Medium => "medium",
        VulnerabilitySeverity::High => "high",
        VulnerabilitySeverity::Critical => "critical",
    }
}

pub(crate) fn severity_filter_hint(option: &str) -> String {
    format!("Lower {option} to see lower ratings, or omit it to include unrated findings.")
}

pub(crate) fn no_severity_match(affected: bool, other_matches: bool) -> &'static str {
    match (affected, other_matches) {
        (true, true) => {
            "This version is affected, but no affected finding matches the severity filter."
        }
        (true, false) => "This version is affected, but no finding matches the severity filter.",
        (false, true) => "No affected finding matches the severity filter.",
        (false, false) => "No finding matches the severity filter.",
    }
}

pub(crate) const NO_DEPENDENCY_MATCH: &str = "No dependency finding matches the severity filter.";

fn filter_hint(options: VulnerabilityTextOptions) -> String {
    severity_filter_hint(match options.syntax {
        VulnerabilitySyntax::Cli => "--severity",
        VulnerabilitySyntax::Mcp => "min_severity",
    })
}

/// The single-report call that lists one release's advisories and fixes.
pub(crate) fn report_call(target: &str, syntax: VulnerabilitySyntax) -> String {
    match syntax {
        VulnerabilitySyntax::Cli => format!("githits pkg vulns {}", shell_quote(target)),
        VulnerabilitySyntax::Mcp => format!("pkg_vulns target={}", serde_json::json!(target)),
    }
}

pub(crate) fn reviewed_fix_pointer(
    target: &str,
    syntax: VulnerabilitySyntax,
    width: usize,
) -> String {
    let call = match syntax {
        VulnerabilitySyntax::Cli => format!("githits pkg vulns {}", crate::quote_cli_arg(target)),
        VulnerabilitySyntax::Mcp => format!("pkg_vulns target={}", serde_json::json!(target)),
    };
    let explanation = wrap_terminal_prose(
        "GitHub and the project disagree about fixes in this version. See which:",
        width,
    );
    format!("{explanation}\n{}", sanitize(&call))
}

impl VulnerabilityOutcome {
    /// Render regular findings alongside separately rated bundled evidence.
    pub fn text(&self, mut options: VulnerabilityTextOptions) -> String {
        options.width = if options.width == 0 {
            80
        } else {
            options.width.max(20)
        };
        let package = &self.package;
        let target = paint(&sanitize(&package.name), 1, options.color);
        let registry = sanitize(&package.registry);
        let header = package.version.as_deref().map_or_else(
            || format!("{target} | {registry} (no release selected)"),
            |version| format!("{target} @ {} | {registry}", sanitize(version)),
        );
        let mut lines = vec![header];
        if let Some(requested) = &self.query.target.version
            && package.version.as_ref() != Some(requested)
        {
            lines.push(paint(
                &format!("(requested {})", sanitize(requested)),
                2,
                options.color,
            ));
        }
        let scope = self.query.scope.unwrap_or(VulnerabilityScope::Affected);
        match scope {
            VulnerabilityScope::Affected => {}
            VulnerabilityScope::NonAffecting => {
                lines.push("Scope   non-affecting advisories only".into())
            }
            VulnerabilityScope::Unknown => lines.push("Scope   unknown".into()),
            VulnerabilityScope::All => lines.push("Scope   all advisories".into()),
        }
        if let Some(severity) = self.query.min_severity {
            let band = severity_name(severity);
            lines.push(format!("Filter  severity >= {band}"));
        }
        if self.query.include_withdrawn == Some(true) {
            lines.push("Filter  include withdrawn".into());
        }
        let count = self.summary.affected_vulnerability_count;
        let show_bundled = matches!(
            scope,
            VulnerabilityScope::Affected | VulnerabilityScope::All
        );
        let installed: Vec<_> = self.bundled.iter().map(Installed::from).collect();
        let direct = self.direct_affected();
        let upgrade = upgrades::outcome(
            &package.name,
            &installed,
            self.guidance.as_ref(),
            direct > 0,
            &self.upgrade_paths,
        )
        .filter(|_| show_bundled);
        let stated = upgrade
            .as_ref()
            .map_or_else(Vec::new, |upgrade| upgrade.stated(self.guidance.as_ref()));
        let paths = Paths {
            versions: &self.upgrade_paths,
            details: &self.upgrade_path_details,
        };
        if count == 0 {
            let filtered =
                self.query.min_severity.is_some() || self.query.include_withdrawn == Some(true);
            if self.filtered_zero() {
                let affected = self.summary.assessment_status == "affected"
                    || self.summary.current_version_affected == Some(true);
                let other_matches = !self.advisories.is_empty()
                    || self.summary.non_affecting_vulnerability_count > 0
                    || self.summary.unknown_vulnerability_count > 0
                    || self
                        .related
                        .as_ref()
                        .is_some_and(|page| !page.entries.is_empty());
                let headline = no_severity_match(affected, other_matches);
                lines.push(wrap_indented(headline, options.width));
                lines.push(wrap_indented(&filter_hint(options), options.width));
            } else {
                lines.push(wrap_indented(
                    &self.no_affected(scope, filtered),
                    options.width,
                ));
            }
            if self.summary.source_checks.is_empty()
                && !filtered
                && scope == VulnerabilityScope::Affected
                && package.version.is_some()
                && self.summary.assessment_status != "unsupported"
            {
                lines.push(wrap_indented(
                    "Source coverage and feed freshness unavailable.",
                    options.width,
                ));
            }
        } else {
            lines.push(paint(
                &wrap_terminal_prose(&self.affected(&installed), options.width),
                33,
                options.color && self.summary.current_version_affected == Some(true),
            ));
            let bundled = !installed.is_empty();
            let guidance = [
                upgrade.as_ref().map(|upgrade| upgrade.sentence.clone()),
                paths
                    .sentence(&stated, direct, bundled)
                    .filter(|_| package.version.is_some()),
                paths.unpublished(),
            ];
            for sentence in guidance.iter().flatten().flat_map(|text| text.split('\n')) {
                lines.push(wrap_terminal_prose(sentence, options.width));
            }
            let selected = self.advisories.len() as u64;
            let noun = plural(selected, "advisory", "advisories");
            match scope {
                VulnerabilityScope::All => lines.push(format!(
                    "  showing {selected} {noun} across affected, non-affecting and unknown scopes"
                )),
                VulnerabilityScope::NonAffecting => {
                    lines.push(format!("  showing {selected} non-affecting {noun}"))
                }
                _ => {}
            }
        }
        self.assessment_hint(&mut lines, scope, options);
        let mut links = Links::default();
        let release_check = !self.query.details
            && !options.verbose
            && !self.query.include_transitive
            && self.query.target.version.is_some()
            && scope == VulnerabilityScope::Affected
            && self.query.min_severity.is_none()
            && self.query.include_withdrawn != Some(true);
        let has_related = self.related.as_ref().is_some_and(|r| !r.entries.is_empty());
        let inline_details = release_check
            && !has_related
            && self
                .advisories
                .iter()
                .any(|r| r.assessment_status == "affected");
        let lifecycle = crate::format::lifecycle::release_sections(
            self.lifecycle.as_ref(),
            package.version.as_deref().unwrap_or_default(),
            options.width,
            options.verbose,
            false,
            verbose_flag(options.syntax),
        );
        let checks = super::source_checks::lines(
            &self.summary.source_checks,
            options.verbose,
            options.width,
            !self.summary.coverage_gaps.is_empty(),
        );
        if !lifecycle.is_empty() {
            lines.push(String::new());
            lines.push(lifecycle.join("\n\n"));
            if !checks.is_empty() {
                lines.push(String::new());
            }
        }
        lines.extend(checks);
        let mut blocks = vec![lines.join("\n")];
        let notice = self.assessment_notice(options);
        if !notice.is_empty() {
            blocks.push(notice);
        }
        // The upgrade review leads the findings.
        let review = upgrade.as_ref().and_then(|upgrade| upgrade.review_target);
        if count > 0
            && let Some(version) = &package.version
            && (review.is_some()
                || !self.upgrade_paths.is_empty()
                || self
                    .advisories
                    .iter()
                    .any(|a| a.assessment_status == "affected"))
        {
            let action = upgrade_review_action(
                &package.registry,
                &package.name,
                version,
                paths.review_target(&stated).or(review),
                options.syntax,
            );
            blocks.push(if inline_details {
                let details = match options.syntax {
                    VulnerabilitySyntax::Cli => "Details: --details",
                    VulnerabilitySyntax::Mcp => "Details: details=true",
                };
                format!("{details}\n{action}")
            } else {
                action
            });
        }
        if !self.advisories.is_empty() {
            blocks.push(advisory_list(
                &mut links,
                &self.advisories,
                options,
                if release_check {
                    AdvisoryStyle::Release
                } else {
                    AdvisoryStyle::Package
                },
            ));
        }
        if show_bundled && !installed.is_empty() {
            if options.verbose {
                blocks.push(self.bundled_text(&installed, options, &mut links));
            } else {
                let verified = upgrade.as_ref().is_some_and(|upgrade| upgrade.verified);
                let section = compact_section(
                    &installed,
                    &self.component_coverage,
                    self.guidance.as_ref(),
                    verified,
                )
                .iter()
                .map(|line| wrap_indented(line, options.width))
                .collect::<Vec<_>>()
                .join("\n");
                blocks.push(section);
                blocks.push(format!(
                    "Use {} for files and evidence.",
                    verbose_flag(options.syntax)
                ));
            }
        }
        self.sources.append_bundled(&mut blocks, options.width);
        if let Some(related) = &self.related
            && related.total_count > 0
        {
            let mut section = vec![wrap_prose(
                "Related vulnerabilities (package applicability unproved)",
                options.width,
            )];
            if !related.entries.is_empty() {
                section.push(advisory_list(
                    &mut links,
                    &related.entries,
                    options,
                    AdvisoryStyle::Related,
                ));
            }
            self.sources.append_related(&mut section, options.width);
            blocks.push(section.join("\n"));
        }
        if self.query.include_transitive {
            blocks.push(self.transitive_text(options, &mut links));
        }
        if let Some(sources) = advisory_sources(&links, options.width) {
            blocks.push(sources);
        }
        if self.query.details {
            self.sources.append_direct(&mut blocks, options.width);
        } else if has_related || (!inline_details && !self.advisories.is_empty()) {
            let scope = if has_related {
                "selected package and Related advisories"
            } else {
                "selected package advisories"
            };
            let hint = match options.syntax {
                VulnerabilitySyntax::Cli => {
                    let first = self
                        .advisories
                        .iter()
                        .chain(self.related.iter().flat_map(|page| &page.entries))
                        .find(|row| !row.osv_id.is_empty());
                    let details = format!("Full reports: add --details for {scope}.");
                    if let Some(row) = first
                        && !self
                            .advisories
                            .iter()
                            .any(|a| a.osv_id == row.osv_id && !a.advisory_publications.is_empty())
                    {
                        let action =
                            advisory_action("Full advisory report:", &row.osv_id, options.width);
                        format!("{action}\n{details}")
                    } else {
                        details
                    }
                }
                VulnerabilitySyntax::Mcp => {
                    format!("Full advisory report: use details=true for {scope}.")
                }
            };
            blocks.push(wrap_terminal_prose(&hint, options.width));
        }
        if (self.query.details || self.advisories.is_empty())
            && let Some(dep) = self
                .transitive
                .as_ref()
                .and_then(|g| g.advisories.as_ref())
                .and_then(|p| p.entries.first())
        {
            let action = match options.syntax {
                VulnerabilitySyntax::Cli => advisory_action("Full dependency advisory report:", &dep.osv_id, options.width),
                VulnerabilitySyntax::Mcp => "For dependency advisory reports, call pkg_vulns on the dependency registry:name@resolvedVersion with details=true.".into(),
            };
            let hint = if self.advisories.is_empty() {
                action
            } else {
                let separator = if options.syntax == VulnerabilitySyntax::Cli {
                    '\n'
                } else {
                    ' '
                };
                format!("Source results cover selected direct advisories.{separator}{action}")
            };
            blocks.push(wrap_terminal_prose(&hint, options.width));
        }
        format!("{}\n", blocks.join("\n\n"))
    }

    fn assessment_notice(&self, options: VulnerabilityTextOptions) -> String {
        let mut blocks = Vec::new();
        // Every finding is listed, so a disputed one carries its own notice.
        if !self
            .advisories
            .iter()
            .any(|row| reviewed_fix_notice(&row.assessment_reasons).is_some())
            && let Some(notice) = reviewed_fix_notice(&self.summary.assessment_reasons)
        {
            let mut flags = Vec::new();
            if self.query.min_severity.is_some() {
                flags.push(if options.syntax == VulnerabilitySyntax::Cli {
                    "--severity"
                } else {
                    "min_severity"
                });
            }
            if matches!(
                self.query.scope,
                Some(VulnerabilityScope::NonAffecting | VulnerabilityScope::Unknown)
            ) {
                flags.push(if options.syntax == VulnerabilitySyntax::Cli {
                    "--scope"
                } else {
                    "advisory_scope"
                });
            }
            let message = if flags.is_empty() {
                notice.to_owned()
            } else {
                format!(
                    "Your filter hides a disputed advisory. {notice} Omit {} to see it.",
                    flags.join(" and ")
                )
            };
            blocks.push(wrap_indented(&message, options.width));
        }
        let mut reasons = self
            .summary
            .assessment_reasons
            .iter()
            .filter(|reason| {
                !(self.summary.assessment_status == "unsupported"
                    && reason.eq_ignore_ascii_case("UNSUPPORTED_NATIVE_CORPUS"))
            })
            .filter_map(|reason| report_assessment_reason(reason, &self.summary.coverage_gaps))
            .collect::<Vec<_>>();
        if reasons.is_empty()
            && self.summary.assessment_complete == Some(false)
            && self.summary.coverage_gaps.is_empty()
            && self.summary.assessment_status != "unsupported"
        {
            reasons.push(INCOMPLETE_ASSESSMENT);
        }
        if !reasons.is_empty() && (options.verbose || self.summary.coverage_gaps.is_empty()) {
            blocks.push(wrap_indented(
                &format!("{}.", reasons.join(". ")),
                options.width,
            ));
        }
        if !self.summary.coverage_gaps.is_empty() && !options.verbose {
            let mut summary = compact_coverage_gaps(
                &self.summary.coverage_gaps,
                options.syntax == VulnerabilitySyntax::Cli,
            );
            if self.bundled.is_empty()
                || matches!(
                    self.query.scope,
                    Some(VulnerabilityScope::Unknown | VulnerabilityScope::NonAffecting)
                )
            {
                summary.push(match options.syntax {
                    VulnerabilitySyntax::Cli => "Use --verbose for complete evidence.".into(),
                    VulnerabilitySyntax::Mcp => "Use verbose=true for complete evidence.".into(),
                });
            }
            blocks.push(
                summary
                    .iter()
                    .map(|line| keep_lookup_whole(line, |line| wrap_indented(line, options.width)))
                    .collect::<Vec<_>>()
                    .join("\n"),
            );
        } else if !self.summary.coverage_gaps.is_empty() {
            let mut lines = vec!["Advisory coverage gaps".into()];
            let mut recovery = Vec::new();
            for gap in &self.summary.coverage_gaps {
                lines.push(prose(&advisory_gap_message(gap)));
                if let Some(id) = gap.advisory_id.as_deref().filter(|id| !id.is_empty()) {
                    lines.extend(lookup_line(
                        &[id],
                        options.syntax == VulnerabilitySyntax::Cli,
                        "",
                    ));
                }
                let next_step = gap.retry_at.as_ref().map_or_else(
                    || prose(&gap.next_step),
                    |retry_at| prose(&format!("{} Scheduled retry: {retry_at}.", gap.next_step)),
                );
                if !recovery.contains(&next_step) {
                    recovery.push(next_step);
                }
            }
            lines.extend(recovery);
            blocks.push(
                lines
                    .iter()
                    .map(|line| keep_lookup_whole(line, |line| wrap_indented(line, options.width)))
                    .collect::<Vec<_>>()
                    .join("\n"),
            );
        }
        blocks.join("\n")
    }

    fn filtered_zero(&self) -> bool {
        self.query.min_severity.is_some()
            && self.summary.affected_vulnerability_count == 0
            && self.package.version.is_some()
            && !matches!(
                self.summary.assessment_status.as_str(),
                "unsupported" | "not_assessed"
            )
    }

    /// The advisories that affect the package itself.
    fn direct_affected(&self) -> u64 {
        if self.bundled.is_empty() {
            self.summary.affected_vulnerability_count
        } else {
            self.summary.regular_affected_vulnerability_count
        }
    }

    /// What is affected and how severe it is.
    fn affected(&self, installed: &[Installed<'_>]) -> String {
        let summary = &self.summary;
        let direct = self.direct_affected();
        // A severity filter counts only the package advisories it matches.
        let checked = self.query.min_severity.is_none()
            && self.package.version.is_some()
            && !matches!(
                summary.assessment_status.as_str(),
                "unsupported" | "not_assessed"
            );
        // A scope, a filter or a partial list can leave some rows out.
        let rows: Vec<_> = self
            .advisories
            .iter()
            .filter(|row| row.assessment_status == "affected")
            .collect();
        let spread = if rows.len() as u64 == direct {
            outcome::package_spread(rows)
        } else {
            String::new()
        };
        outcome::affected_outcome(
            (direct > 0 || checked).then_some(direct),
            &spread,
            outcome::bundled_total(installed),
        )
        .unwrap_or_else(|| outcome::AFFECTED_VERSION.into())
    }

    fn no_affected(&self, scope: VulnerabilityScope, filtered: bool) -> String {
        if self.summary.assessment_status == "unsupported" {
            return outcome::unchecked_package(true, !self.bundled.is_empty());
        }
        if self.package.version.is_none() || self.summary.assessment_status == "not_assessed" {
            return outcome::unchecked_package(false, !self.bundled.is_empty());
        }
        if reviewed_fix_notice(&self.summary.assessment_reasons).is_some() {
            return outcome::AFFECTED_VERSION.into();
        }
        if self.summary.assessment_complete == Some(false)
            || self.summary.unknown_vulnerability_count > 0
            || self.summary.assessment_status != "non_affecting"
        {
            return outcome::NONE_CONFIRMED.into();
        }
        if !self.advisories.is_empty() {
            match scope {
                VulnerabilityScope::NonAffecting => return "No known advisories affect this version; non-affecting advisories are listed below.".into(),
                VulnerabilityScope::All => return "No known advisories affect this version; package advisories are listed below.".into(),
                _ => {}
            }
        }
        let empty = match scope {
            VulnerabilityScope::NonAffecting => {
                "No known advisories affect this version; the package has no non-affecting advisories."
            }
            VulnerabilityScope::All => {
                "No known advisories affect this version; the package has no known advisories."
            }
            VulnerabilityScope::Unknown => {
                "No known advisories affect this version, and none are undecided."
            }
            VulnerabilityScope::Affected if filtered => {
                return "No advisories matching the filter affect this version.".into();
            }
            VulnerabilityScope::Affected => {
                return match self.summary.non_affecting_vulnerability_count {
                    0 => outcome::NONE_KNOWN.into(),
                    n => format!(
                        "No known advisories affect this version ({n} {} {} not apply).",
                        plural(n, "advisory", "advisories"),
                        plural(n, "does", "do")
                    ),
                };
            }
        };
        // An empty list proves nothing while a check is incomplete.
        if self.summary.assessment_complete == Some(true) && self.summary.coverage_gaps.is_empty() {
            empty.into()
        } else {
            outcome::NONE_CONFIRMED.into()
        }
    }

    fn assessment_hint(
        &self,
        lines: &mut Vec<String>,
        scope: VulnerabilityScope,
        options: VulnerabilityTextOptions,
    ) {
        let summary = &self.summary;
        let unknown = summary.unknown_vulnerability_count;
        let non_affecting = summary.non_affecting_vulnerability_count;
        let uncertainty = match summary.assessment_status.as_str() {
            "affected"
                if summary.affected_vulnerability_count > 0
                    || self.query.min_severity.is_some() =>
            {
                None
            }
            "non_affecting" if summary.affected_vulnerability_count == 0 => None,
            "unsupported" => Some(
                "vulnerability data unavailable for this package assessment; no findings is not evidence of safety",
            ),
            // The undecided advisories or the listed checks say what is missing.
            "unknown" if unknown > 0 || !summary.coverage_gaps.is_empty() => None,
            "unknown" => Some(INCOMPLETE_ASSESSMENT),
            "not_assessed" => Some("no concrete version assessed"),
            status => Some(status),
        };
        if unknown == 0 && uncertainty.is_none() && summary.assessment_status != "unknown" {
            return;
        }
        let mut counts = Vec::new();
        if non_affecting > 0 {
            counts.push(format!(
                "{non_affecting} {} {} not affect this version",
                plural(non_affecting, "advisory", "advisories"),
                plural(non_affecting, "does", "do")
            ));
        }
        if unknown > 0 {
            counts.push(if non_affecting > 0 {
                format!("{unknown} undecided")
            } else {
                format!(
                    "{unknown} {} undecided",
                    plural(unknown, "advisory", "advisories")
                )
            });
        }
        let mut sentences = Vec::new();
        if !counts.is_empty() {
            let all = summary.all_vulnerability_count;
            // A total equal to the one count shown adds nothing.
            let total = if self.bundled.is_empty() && (unknown > 0 || all != non_affecting) {
                format!(" ({all} in total)")
            } else {
                String::new()
            };
            sentences.push(format!("{}{total}.", counts.join(", ")));
        }
        if unknown > 0 {
            sentences.push(
                match (scope, options.syntax) {
                    (VulnerabilityScope::Unknown, _) => "The reasons are below.",
                    (_, VulnerabilitySyntax::Cli) => "Use --scope unknown to list the undecided.",
                    (_, VulnerabilitySyntax::Mcp) => {
                        "Use advisory_scope=\"unknown\" to list the undecided."
                    }
                }
                .into(),
            );
        }
        if let Some(uncertainty) = uncertainty {
            let mut text = prose(uncertainty);
            if let Some(first) = text.get_mut(..1) {
                first.make_ascii_uppercase();
            }
            sentences.push(format!("{text}."));
        }
        if !sentences.is_empty() {
            lines.push(wrap_indented(&sentences.join(" "), options.width));
        }
    }

    fn bundled_text(
        &self,
        installed: &[Installed<'_>],
        options: VulnerabilityTextOptions,
        links: &mut Links,
    ) -> String {
        let mut lines = vec![bundled::BUNDLED_COMPONENTS_HEADING.into()];
        for component in bundled::unique(self.bundled.iter().map(|g| g.component.as_str())) {
            for group in self.bundled.iter().filter(|g| g.component == component) {
                let platform = platform_name(&group.platform);
                let members = group.member_paths.len() as u64;
                let files = group
                    .member_paths
                    .iter()
                    .map(|path| format!("    File: {}", escape_line_value(path)));
                let count = group.advisory_count;
                let noun = plural(count, "advisory", "advisories");
                let distribution = bundled_severity_counts(group)
                    .into_iter()
                    .filter(|(_, count)| *count > 0)
                    .map(|(band, count)| format!("{count} {}", prose(band)))
                    .collect::<Vec<_>>()
                    .join(", ");
                let highest = group
                    .component_severity
                    .highest_score
                    .map_or_else(String::new, |score| format!(" (highest {score})"));
                let group_count = format!("{count} {noun}: {distribution}{highest}");
                let mut proof = Vec::new();
                if let Some(basis) = &group.match_basis {
                    proof.push(match basis.as_str() {
                        "linked_code" => "linked into the binary".into(),
                        "verified_nested_package" => "nested package verified".into(),
                        "declared_source_release" => "package declares this source release".into(),
                        "verified_native_identity" => "identified from the binary".into(),
                        _ => prose(basis).to_ascii_lowercase().replace('_', " "),
                    });
                }
                if let Some(commit) = &group.upstream_commit {
                    let short: String = sanitize(commit).chars().take(12).collect();
                    proof.push(format!("upstream commit {short}"));
                }
                let identity = format!(
                    "{} {} ({platform})",
                    prose(&group.component),
                    sanitize(&group.component_version),
                );
                let uncertainty = group
                    .uncertainty_flags
                    .iter()
                    .flatten()
                    .map(|flag| match flag.as_str() {
                        "downstream_patch_state" => "vendor patches not checked".into(),
                        "optional_feature_applicability" => {
                            "requires an optional feature that may be disabled".into()
                        }
                        _ => {
                            let label = prose(flag).to_ascii_lowercase().replace('_', " ");
                            format!("{label} unverified")
                        }
                    })
                    .collect::<Vec<_>>();
                proof.extend(uncertainty);
                let mut line = format!(
                    "  {identity} | {group_count}, {members} matching {}",
                    plural(members, "file", "files")
                );
                if !proof.is_empty() {
                    line.push_str(" | ");
                    line.push_str(&proof.join(", "));
                }
                lines.push(format!(
                    "{line} | artifact {}",
                    sanitize(&group.artifact_path)
                ));
                lines.extend(files);
                let scores: HashMap<_, _> = bundled_scores(&group.component_severity).collect();
                for id in super::severity::ranked_ids(group) {
                    let summary = self
                        .bundled_advisories
                        .get(id)
                        .and_then(advisory_summary)
                        .map(prose)
                        .filter(|value| !value.is_empty());
                    let score = scores.get(id.as_str()).map_or_else(String::new, |row| {
                        let band = prose(&row.band).to_ascii_lowercase().replace('_', " ");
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
                    let refs = self
                        .bundled_advisories
                        .get(id)
                        .map(|row| links.references(row.advisory_publications.iter(), usize::MAX))
                        .unwrap_or_default();
                    lines.push(format!("    {}{refs}{score}", sanitize(id)));
                    // Titles take their own row, like direct advisory blocks.
                    if let Some(summary) = summary {
                        lines.push(format!("      {summary}"));
                    }
                }
            }
            if let Some(guidance) = &self.guidance {
                lines.extend(bundled::release_details(
                    guidance,
                    component,
                    &self.package.name,
                    &self.bundled,
                    installed,
                ));
            }
        }
        if let Some(guidance) = &self.guidance {
            lines.extend(bundled::guidance_notes(guidance, &self.bundled));
        }
        lines
            .into_iter()
            // Keep each escaped path intact, including embedded spaces.
            .map(|line| {
                if line.starts_with("    File: ") {
                    line
                } else {
                    keep_lookup_whole(&line, |line| wrap_indented(line, options.width))
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn transitive_text(&self, options: VulnerabilityTextOptions, links: &mut Links) -> String {
        let width = options.width;
        let Some(graph) = &self.transitive else {
            return wrap_prose("Resolved dependency assessment unavailable.", width);
        };
        let count = graph.affected_finding_count;
        let packages = graph.affected_package_count;
        let versions = graph.resolved_version_count;
        let mut lines = vec!["Resolved dependencies".into()];
        if self.query.min_severity.is_some() && count == 0 {
            let message = if graph.non_affecting_finding_count > 0
                || graph.unknown_finding_count > 0
                || graph
                    .advisories
                    .as_ref()
                    .is_some_and(|page| page.total_count > 0)
            {
                "No affected dependency finding matches the severity filter."
            } else {
                NO_DEPENDENCY_MATCH
            };
            lines.push(wrap_prose(message, width));
            if !self.filtered_zero() {
                lines.push(wrap_prose(&filter_hint(options), width));
            }
            lines.push(wrap_prose(
                &format!(
                    "{versions} resolved package {} checked.",
                    plural(versions, "version", "versions")
                ),
                width,
            ));
        } else {
            lines.push(wrap_prose(
                &format!(
                    "{count} affected advisory {} in {packages} dependency {}; {versions} resolved package {} checked.",
                    plural(count, "occurrence", "occurrences"),
                    plural(packages, "package", "packages"),
                    plural(versions, "version", "versions")
                ),
                width,
            ));
        }
        let Some(page) = &graph.advisories else {
            lines.push(wrap_prose("Dependency advisory list unavailable.", width));
            return lines.join("\n");
        };
        let scope = self.query.scope.unwrap_or(VulnerabilityScope::Affected);
        if graph.unknown_finding_count > 0
            && scope != VulnerabilityScope::All
            && (scope != VulnerabilityScope::Unknown
                || page
                    .entries
                    .iter()
                    .any(|row| !row.assessment_reasons.is_empty()))
        {
            lines.push(wrap_prose(unknown_hint(scope, options.syntax), width));
        }
        let counts = &page.by_severity;
        let bands = [
            ("malware", counts.malware),
            ("critical", counts.critical),
            ("high", counts.high),
            ("medium", counts.medium),
            ("low", counts.low),
            ("unrated", counts.unrated),
        ]
        .into_iter()
        .filter(|(_, count)| *count > 0)
        .map(|(band, count)| format!("{count} {band}"))
        .collect::<Vec<_>>();
        if scope == VulnerabilityScope::All {
            lines.push(wrap_prose(
                &format!(
                    "{} non-affecting | {} unknown",
                    graph.non_affecting_finding_count, graph.unknown_finding_count
                ),
                width,
            ));
        }
        if scope != VulnerabilityScope::Affected {
            lines.push(wrap_prose(
                &format!(
                    "Selected scope: {} findings across {} packages",
                    page.total_count, page.package_count
                ),
                width,
            ));
        }
        if !bands.is_empty() {
            lines.push(wrap_words(&bands.join(" | "), width, "  ", "  "));
        }
        if page.truncated {
            lines.push(wrap_prose(
                &format!(
                    "Showing {} of {} findings. The dependency list is capped at 500.",
                    page.entries.len(),
                    page.total_count
                ),
                width,
            ));
        }
        if !page.entries.is_empty() {
            lines.push(String::new());
        }
        for row in &page.entries {
            let label = if row.is_malicious == Some(true) {
                "malware"
            } else {
                severity_band(row.severity_score).unwrap_or("unrated")
            };
            let mut title = format!(
                "  {label:<8}  {}@{}",
                sanitize(&row.name),
                sanitize(&row.version)
            );
            if row.assessment_status != "affected" {
                title.push_str(&format!(
                    " [{}]",
                    sanitize(&row.assessment_status).replace('_', "-")
                ));
            }
            title.push_str(&format!(
                "  {}{}",
                sanitize(&row.osv_id),
                links.references(row.advisory_publications.iter().flatten(), usize::MAX)
            ));
            let indent = "            ";
            let affected = row.assessment_status == "affected";
            // A compact affected row carries its fix, or without one the matched
            // range, on the headline when it fits; otherwise the detail rows stay.
            let mut fix_on_headline = false;
            if !options.verbose && affected {
                let ranges: Vec<_> = row
                    .matched_affected_version_ranges
                    .iter()
                    .map(|range| sanitize(range))
                    .collect();
                let fix = match (&row.nearest_fixed_version, ranges.is_empty()) {
                    (Some(version), _) => format!("fix {}", sanitize(version)),
                    (None, false) => format!("affected {}, no fix reported", ranges.join(", ")),
                    (None, true) => "no fix reported".to_owned(),
                };
                let candidate = format!("{title}  {fix}");
                if candidate.width() <= width {
                    title = candidate;
                    fix_on_headline = true;
                }
            }
            lines.push(title);
            // Titles take their own row under the coordinate, like direct advisories.
            if let Some(summary) = super::visible_summary(row.summary.as_deref())
                .map(prose)
                .filter(|s| !s.is_empty())
            {
                lines.push(wrap_words(&summary, width, indent, indent));
            }
            let detail = |name: &str, value: &str| {
                let prefix = format!("{indent}{name:<15}");
                wrap_words(value, width, &prefix, &" ".repeat(prefix.len() + 1))
            };
            let notice = reviewed_fix_notice(&row.assessment_reasons);
            if let Some(notice) = notice {
                lines.push(detail("reason", notice));
            }
            if affected {
                if !fix_on_headline && !row.matched_affected_version_ranges.is_empty() {
                    lines.push(dependency_list(
                        "matched",
                        &row.matched_affected_version_ranges,
                        width,
                    ));
                }
                if !fix_on_headline {
                    lines.push(detail(
                        "nearest fix",
                        row.nearest_fixed_version
                            .as_deref()
                            .unwrap_or("no higher fix reported"),
                    ));
                }
                if options.verbose && row.higher_fixed_versions.len() > 1 {
                    let others = row
                        .higher_fixed_versions
                        .iter()
                        .filter(|version| Some(*version) != row.nearest_fixed_version.as_ref());
                    lines.push(dependency_list("other fixes", others, width));
                }
            } else if scope == VulnerabilityScope::Unknown && row.assessment_reasons.is_empty() {
                lines.push(detail("reason", "This finding could not be evaluated."));
            } else {
                let mut reasons = row
                    .assessment_reasons
                    .iter()
                    .filter_map(|r| assessment_reason(r))
                    .peekable();
                if row.assessment_status.eq_ignore_ascii_case("unknown")
                    && reasons.peek().is_none()
                    && notice.is_none()
                    && !row.assessment_reasons.is_empty()
                {
                    lines.push(detail("reason", &format!("{INCOMPLETE_ASSESSMENT}.")));
                }
                for reason in reasons {
                    lines.push(detail("reason", reason));
                }
            }
            if options.verbose
                && let Some(ids) = &row.aliases
                && !ids.is_empty()
            {
                lines.push(dependency_list("aliases", ids, width));
            }
        }
        lines.join("\n")
    }
}

fn advisory_action(label: &str, id: &str, width: usize) -> String {
    let command = format!("githits vulns --verbose --json -- {}", shell_quote(id));
    let separator = if label.width() + 1 + command.width() > width {
        '\n'
    } else {
        ' '
    };
    format!("{label}{separator}{command}")
}

/// Every advisory ID, for display where no lookup command names them.
fn format_advisory_ids(ids: &[&str]) -> String {
    ids.iter()
        .map(|id| sanitize(id))
        .collect::<Vec<_>>()
        .join(", ")
}

#[derive(Clone, Copy, PartialEq)]
enum AdvisoryStyle {
    Release,
    Package,
    Related,
    /// Batch findings: concise when affected, and a missing fix is stated for every finding.
    Batch,
}

/// Compact text keeps full finding blocks for up to this many findings.
const FULL_FINDING_LIMIT: usize = 3;

/// How one finding renders inside its list.
#[derive(Default)]
struct Layout {
    /// One row: headline with its fix, then the title; ranges and links stay in verbose output.
    row: bool,
    /// Repository check printed once above a verbose list.
    shared_evidence: Option<Vec<String>>,
}

/// The surface's spelling of verbose output.
pub(super) fn verbose_flag(syntax: VulnerabilitySyntax) -> &'static str {
    match syntax {
        VulnerabilitySyntax::Cli => "--verbose",
        VulnerabilitySyntax::Mcp => "verbose=true",
    }
}

fn advisory_list(
    links: &mut Links,
    rows: &[VulnerabilityAdvisory],
    options: VulnerabilityTextOptions,
    style: AdvisoryStyle,
) -> String {
    let labels: Vec<_> = rows.iter().map(severity_label).collect();
    let label_width = labels.iter().map(String::len).max().unwrap_or_default();
    let layout = Layout {
        row: !options.verbose && rows.len() > FULL_FINDING_LIMIT,
        shared_evidence: options
            .verbose
            .then(|| shared_evidence_context(rows))
            .flatten(),
    };
    let mut blocks: Vec<_> = rows
        .iter()
        .zip(labels)
        .map(|(row, label)| advisory_text(links, row, &label, label_width, options, style, &layout))
        .collect();
    if layout.row {
        blocks = vec![blocks.join("\n")];
    }
    if let Some(shared) = &layout.shared_evidence {
        let mut head = vec!["Repository check referenced below:".to_owned()];
        head.extend(
            shared
                .iter()
                .map(|line| wrap_words(line, options.width, "  ", "    ")),
        );
        blocks.insert(0, head.join("\n"));
    }
    blocks.join("\n\n")
}

/// The numbered section that headline references point to.
pub(super) fn advisory_sources(links: &Links, width: usize) -> Option<String> {
    if links.0.is_empty() {
        return None;
    }
    let mut sources = vec!["Advisory sources".to_owned()];
    for (i, link) in links.0.iter().enumerate() {
        sources.push(wrap_words(
            &link.row(),
            width,
            &format!("  [{}]", i + 1),
            "      ",
        ));
    }
    Some(sources.join("\n"))
}

/// Batch findings reuse the report's layout and order: full blocks for a few
/// findings, otherwise one row each, joined as one block.
pub(super) struct BatchFindings {
    pub rows: bool,
    /// Rendered blocks in report order, with the index of the finding each shows.
    pub blocks: Vec<(usize, String)>,
}

pub(super) fn batch_advisory_blocks(
    links: &mut Links,
    rows: &[VulnerabilityAdvisory],
    options: VulnerabilityTextOptions,
) -> BatchFindings {
    // Findings follow the single report's order.
    let mut order: Vec<usize> = (0..rows.len()).collect();
    order.sort_by(|&left, &right| compare_for_text(&rows[left], &rows[right]));
    let labels: Vec<_> = order
        .iter()
        .map(|&index| severity_label(&rows[index]))
        .collect();
    let label_width = labels.iter().map(String::len).max().unwrap_or_default();
    let layout = Layout {
        row: !options.verbose && rows.len() > FULL_FINDING_LIMIT,
        shared_evidence: None,
    };
    let blocks = order
        .iter()
        .zip(labels)
        .map(|(&index, label)| {
            let text = advisory_text(
                links,
                &rows[index],
                &label,
                label_width,
                options,
                AdvisoryStyle::Batch,
                &layout,
            );
            (index, text)
        })
        .collect();
    BatchFindings {
        rows: layout.row,
        blocks,
    }
}

/// Package upgrade review follow-up shared by single and batch reports.
pub(super) fn upgrade_review_action(
    registry: &str,
    name: &str,
    version: &str,
    target: Option<&str>,
    syntax: VulnerabilitySyntax,
) -> String {
    match syntax {
        VulnerabilitySyntax::Cli => format!(
            "githits pkg upgrade-review {} --to {}",
            shell_quote(&format!("{registry}:{name}@{version}")),
            target.map_or_else(|| "TARGET".into(), shell_quote),
        ),
        VulnerabilitySyntax::Mcp => sanitize(&format!(
            "pkg_upgrade_review registry={} package_name={} current_version={} target_version={}",
            serde_json::json!(registry),
            serde_json::json!(name),
            serde_json::json!(version),
            serde_json::json!(target.unwrap_or("TARGET")),
        )),
    }
}

fn advisory_text(
    links: &mut Links,
    row: &VulnerabilityAdvisory,
    label: &str,
    label_width: usize,
    options: VulnerabilityTextOptions,
    style: AdvisoryStyle,
    layout: &Layout,
) -> String {
    let (published, modified, withdrawn) = advisory_dates(row);
    let color = match (
        withdrawn.is_some(),
        row.is_malicious,
        severity_band(row.severity_score),
    ) {
        (true, _, _) => 2,
        (_, Some(true), _) | (_, _, Some("critical")) => 31,
        (_, _, Some("high" | "medium")) => 33,
        _ => 2,
    };
    let assessment = match row.assessment_status.as_str() {
        "affected" => "affects this version",
        "non_affecting" => "non-affecting",
        "unknown" => "unknown",
        status => status,
    };
    let concise = matches!(style, AdvisoryStyle::Release | AdvisoryStyle::Batch)
        && row.assessment_status == "affected";
    // Compact concise blocks name their primary publication; others cite the sources section.
    // Rows are located by ID; their publications stay in verbose output.
    let citation = (concise && !options.verbose && !layout.row)
        .then(|| primary(&row.osv_id, &row.advisory_publications))
        .flatten();
    let mut id = sanitize(&row.osv_id);
    if citation.is_none() && !layout.row {
        id.push_str(&links.references(row.advisory_publications.iter(), usize::MAX));
    }
    let mut metadata = vec![id];
    // Rows mark only findings that do not affect this version.
    if !concise
        && style != AdvisoryStyle::Related
        && !(layout.row && assessment == "affects this version")
    {
        metadata.push(format!("[{}]", sanitize(assessment)));
    } else if concise && !row.aliases.is_empty() {
        let mut aliases = list(&row.aliases[..row.aliases.len().min(2)]);
        if row.aliases.len() > 2 {
            let more = row.aliases.len() - 2;
            aliases.push_str(&format!(
                ", +{more} {}",
                plural(more as u64, "alias", "aliases")
            ));
        }
        metadata.push(aliases);
    }
    if withdrawn.is_some() {
        metadata.push("[withdrawn]".into());
    }
    if !concise && !layout.row {
        metadata.extend(published.iter().cloned());
    }
    let affecting = style != AdvisoryStyle::Related && assessment == "affects this version";
    let matched = &row.matched_affected_version_ranges;
    let bound = matched.iter().any(|range| {
        range
            .split('<')
            .skip(1)
            .any(|s| s.trim_start().starts_with(|c: char| c.is_ascii_digit()))
    });
    let no_fix = if bound {
        "none reported (upper bound only)"
    } else {
        "none reported"
    };
    let fixes: Vec<_> = row.fixed_in_versions.iter().map(|v| sanitize(v)).collect();
    let label = format!("{label:<label_width$}");
    let plain = format!("  {label}  {}", metadata.join("  "));
    let row_ranges: Vec<String> = matched
        .iter()
        .map(|range| {
            if range.starts_with("osv-invalid:") {
                "(unevaluable source range)".into()
            } else {
                sanitize(range)
            }
        })
        .collect();
    // A row carries its fix, or without one the matched range, on the headline
    // when it fits. A range never stands alone, so a bound is not read as a fix.
    let reports_no_fix = affecting || style == AdvisoryStyle::Batch;
    let row_fix = layout
        .row
        .then(|| {
            if !fixes.is_empty() {
                Some(format!("fixed in {}", fixes.join(", ")))
            } else if !row_ranges.is_empty() {
                let qualifier = if reports_no_fix {
                    ", no fix reported"
                } else {
                    ""
                };
                Some(format!("affected {}{qualifier}", row_ranges.join(", ")))
            } else if reports_no_fix {
                Some(format!(
                    "no fix reported{}",
                    &no_fix["none reported".len()..]
                ))
            } else {
                None
            }
        })
        .flatten()
        .filter(|fix| plain.width() + 2 + fix.width() <= options.width);
    if let Some(fix) = &row_fix {
        metadata.push(fix.clone());
    }
    let metadata = metadata.join("  ");
    let mut lines = vec![format!(
        "  {}  {metadata}",
        paint(&label, color, options.color)
    )];
    // Titles always get their own row so a list scans the same at any width.
    if let Some(summary) = advisory_summary(row)
        .map(prose)
        .filter(|text| !text.is_empty())
    {
        lines.push(wrap_words(&summary, options.width, "    ", "    "));
    }
    let notice = reviewed_fix_notice(&row.assessment_reasons);
    if let Some(notice) = notice {
        lines.push(wrap_words(notice, options.width, "    ", "    "));
    }
    let incomplete = row.assessment_complete == Some(false) && style != AdvisoryStyle::Related;
    let reasons = row
        .assessment_reasons
        .iter()
        .filter_map(|r| assessment_reason(r))
        .collect::<Vec<_>>()
        .join("; ");
    if incomplete
        || (assessment == "unknown"
            && !row.assessment_reasons.is_empty()
            && reasons.is_empty()
            && notice.is_none()
            && style != AdvisoryStyle::Related)
    {
        let message = if reasons.is_empty() {
            INCOMPLETE_ASSESSMENT
        } else {
            &reasons
        };
        lines.push(wrap_words(
            &format!("{message}."),
            options.width,
            "    ",
            "  ",
        ));
    }
    // Detail rows hang under the headline; wrapped values align with the
    // value column. Lists keep each item whole; free text wraps by word.
    let detail_width = if options.verbose { 12 } else { 8 };
    let prefix = |name: &str| format!("    {name:<detail_width$} ");
    let detail = |lines: &mut Vec<String>, name: &str, value: String| {
        let words: Vec<_> = sanitize(&value)
            .split_whitespace()
            .map(str::to_owned)
            .collect();
        lines.push(detail_items(&prefix(name), &words, " ", options.width));
    };
    let detail_list = |lines: &mut Vec<String>, name: &str, items: Vec<String>| {
        lines.push(detail_items(&prefix(name), &items, ", ", options.width));
    };
    if !reasons.is_empty() && !affecting && !incomplete {
        detail(&mut lines, "reason", reasons);
    }
    let ranges = row
        .affected_version_display
        .as_ref()
        .filter(|_| !layout.row);
    let show_match = concise
        && !row.matched_affected_version_ranges.is_empty()
        && ranges.is_none_or(|r| !r.truncated);
    if let Some(ranges) = ranges
        && !show_match
        && !ranges.ranges.is_empty()
    {
        let hidden = if ranges.truncated {
            ranges
                .total_count
                .saturating_sub(ranges.ranges.len() as u64)
        } else {
            0
        };
        detail_list(
            &mut lines,
            "affected",
            range_list(&ranges.ranges, hidden, options),
        );
    }
    if affecting
        && !layout.row
        && !matched.is_empty()
        && ranges.is_none_or(|ranges| {
            show_match
                || ranges.truncated
                || ranges.ranges.len() != matched.len()
                || !matched.iter().all(|range| ranges.ranges.contains(range))
        })
    {
        detail_list(&mut lines, "matched", range_list(matched, 0, options));
    }
    // Otherwise the headline already names the fix or the matched range.
    if row_fix.is_none() {
        if layout.row && fixes.is_empty() && !row_ranges.is_empty() {
            detail_list(&mut lines, "affected", row_ranges);
        }
        if !fixes.is_empty() {
            let mut fixes = fixes;
            if !layout.row
                && let Some(last) = fixes.last_mut()
            {
                last.push_str(" (source-reported)");
            }
            detail_list(&mut lines, "fixed in", fixes);
        } else if reports_no_fix {
            detail(&mut lines, "fix", no_fix.into());
        }
    }
    if style == AdvisoryStyle::Related
        && let Some(fix) = &row.verified_source_fix
    {
        lines.push(wrap_words(
            &format!("Upstream fix verified in vcpkg source: {}", fix.version),
            options.width,
            "    ",
            "    ",
        ));
        if options.verbose {
            for (name, sha) in [
                ("source SHA", &fix.candidate_source_sha),
                ("fix SHA", &fix.fix_sha),
            ] {
                if let Some(value) = sha.as_ref().filter(|s| !s.is_empty()) {
                    detail(&mut lines, name, value.clone());
                }
            }
        }
    }
    if options.verbose {
        if !row.aliases.is_empty() {
            detail_list(
                &mut lines,
                "aliases",
                row.aliases.iter().map(|v| sanitize(v)).collect(),
            );
        }
        if let Some(score) = row.severity_score.filter(|score| *score > 0.0) {
            detail(&mut lines, "severity", format!("{score} (CVSS)"));
        }
        // A non-concise headline already shows the publication date.
        let published = published.filter(|_| concise);
        for (label, value) in [
            ("published", published),
            ("modified", modified),
            ("withdrawn", withdrawn),
        ] {
            if let Some(value) = value {
                detail(&mut lines, label, value);
            }
        }
        if row.is_malicious == Some(true) {
            detail(&mut lines, "malicious", "yes".into());
        }
        if let Some(checks) = &row.evidence {
            // Sources can report the same check twice; print each distinct row once.
            // The key is the full rendering, so hoisting never merges distinct rows.
            let mut printed = BTreeSet::new();
            for e in &checks.entries {
                if printed.insert(evidence_lines(e, options.width, None)) {
                    lines.extend(evidence_lines(
                        e,
                        options.width,
                        layout.shared_evidence.as_deref(),
                    ));
                }
            }
            if checks.truncated {
                lines.push("    Further evidence checks omitted by the source.".into());
            }
        }
    }
    if let Some(p) = citation {
        let mut label = format!("    {}", sanitize(publisher_name(&p.source)));
        if p.advisory_id != row.osv_id {
            label.push_str(&format!(" {}", sanitize(&p.advisory_id)));
        }
        if label.width() + 2 + p.advisory_url.width() <= options.width {
            lines.push(format!("{label}  {}", p.advisory_url));
        } else {
            lines.push(label);
            lines.push(format!("      {}", p.advisory_url));
        }
    }
    lines.join("\n")
}

/// Where and when an evidence row was checked: `Repository: ...` when it
/// names a repository, then `Checked: <time>; source <state>.`
fn evidence_context(e: &githits_api::VulnerabilityOriginalCheck) -> Vec<String> {
    let mut lines = Vec::new();
    let mut location = Vec::new();
    if let Some(url) = &e.repository_url {
        location.push(sanitize(url));
    }
    if let Some(sha) = &e.commit_sha {
        location.push(format!(
            "@{}",
            sanitize(&sha.chars().take(12).collect::<String>())
        ));
    }
    if !location.is_empty() {
        if let Some(kind) = &e.proof_kind {
            location.push(format!("({})", sanitize(&kind.replace('_', " "))));
        }
        lines.push(format!("Repository: {}", location.join(" ")));
    }
    let state = e
        .source_stale
        .map(|stale| if stale { "stale" } else { "current" });
    match (&e.checked_at, state) {
        (Some(time), Some(state)) => lines.push(format!(
            "Checked: {}; source {state}.",
            clock(&sanitize(time))
        )),
        (Some(time), None) => lines.push(format!("Checked: {}.", clock(&sanitize(time)))),
        (None, Some(state)) => lines.push(format!("Source check: {state}.")),
        (None, None) => {}
    }
    lines
}

/// The repository context most evidence rows in a verbose list share, printed
/// once above the list. Rows that share it point back to it; other contexts
/// stay on their rows, and rows without one carry no pointer.
fn shared_evidence_context(rows: &[VulnerabilityAdvisory]) -> Option<Vec<String>> {
    let mut counts: BTreeMap<Vec<String>, usize> = BTreeMap::new();
    let mut order = Vec::new();
    for e in rows
        .iter()
        .filter_map(|row| row.evidence.as_ref())
        .flat_map(|checks| &checks.entries)
    {
        let context = evidence_context(e);
        if context
            .first()
            .is_some_and(|line| line.starts_with("Repository: "))
        {
            let count = counts.entry(context.clone()).or_default();
            if *count == 0 {
                order.push(context);
            }
            *count += 1;
        }
    }
    let mut shared: Option<(Vec<String>, usize)> = None;
    for context in order {
        let count = counts[&context];
        if count > shared.as_ref().map_or(1, |(_, best)| *best) {
            shared = Some((context, count));
        }
    }
    shared.map(|(context, _)| context)
}

fn evidence_lines(
    e: &githits_api::VulnerabilityOriginalCheck,
    width: usize,
    shared: Option<&[String]>,
) -> Vec<String> {
    let human = |s: &str| {
        if s == "non_affecting" {
            "non-affecting".to_owned()
        } else {
            s.replace('_', " ")
        }
    };
    let mut lines = Vec::new();
    let mut push = |prefix: &str, value: &str| lines.push(wrap_words(value, width, prefix, "  "));
    push(
        "    Evidence:",
        &format!(
            "{} | {} | {} | {}{}",
            human(&e.kind),
            human(&e.relationship),
            e.advisory_id,
            human(&e.assessment_status),
            if e.complete { "" } else { "; incomplete" }
        ),
    );
    let reasons = e
        .reasons
        .iter()
        .filter_map(|r| assessment_reason(r))
        .collect::<Vec<_>>();
    if !reasons.is_empty() {
        push("      Reason:", &reasons.join("; "));
    } else if !e.complete && !e.reasons.is_empty() {
        push("      Reason:", INCOMPLETE_ASSESSMENT);
    }
    let context = evidence_context(e);
    let shared = shared == Some(context.as_slice());
    if !shared {
        for line in &context {
            push("      ", line);
        }
    }
    if let Some(time) = &e.evaluated_at {
        let marker = if shared {
            " (repository check above)"
        } else {
            ""
        };
        push("      Evaluated:", &format!("{}{marker}", clock(time)));
    } else if shared {
        push("      ", "Repository check above.");
    }
    if let Some(time) = &e.withdrawn_at {
        push("      Source withdrawn:", &clock(time));
    }
    if e.source_content_changed == Some(true) {
        push("      ", "Source content changed since assessment.");
    }
    lines
}

fn range_list(
    ranges: &[String],
    backend_hidden: u64,
    options: VulnerabilityTextOptions,
) -> Vec<String> {
    let limit = if options.verbose {
        ranges.len()
    } else if options.width >= 160 {
        8
    } else if options.width >= 120 {
        6
    } else {
        4
    };
    let shown = ranges.len().min(limit);
    let safe = ranges[..shown]
        .iter()
        .map(|range| {
            if range.starts_with("osv-invalid:") {
                "(unevaluable source range)".into()
            } else {
                sanitize(range)
            }
        })
        .collect::<Vec<_>>();
    let hidden = ranges.len() - shown;
    let action = if options.syntax == VulnerabilitySyntax::Mcp {
        "use verbose=true"
    } else {
        "use -v"
    };
    let hint = match (hidden, backend_hidden) {
        (0, 0) => return safe,
        (0, _) => format!("... (+{backend_hidden} ranges omitted by service)"),
        (_, 0) => format!("... (+{hidden} more; {action})"),
        _ => format!("... (+{hidden} more with {action}; +{backend_hidden} omitted by service)"),
    };
    let mut items = safe;
    items.push(paint(&hint, 2, options.color));
    items
}

pub(super) fn severity_label(row: &VulnerabilityAdvisory) -> String {
    let band = severity_band(row.severity_score);
    if row.is_malicious == Some(true) {
        band.map_or_else(|| "MALWARE".into(), |band| format!("MALWARE | {band}"))
    } else {
        band.unwrap_or("unrated").into()
    }
}

fn unknown_hint(scope: VulnerabilityScope, syntax: VulnerabilitySyntax) -> &'static str {
    match (scope, syntax) {
        (VulnerabilityScope::Unknown, _) => "unknown = not evaluable; reasons below",
        (_, VulnerabilitySyntax::Mcp) => {
            "unknown = not evaluable, list with advisory_scope=\"unknown\""
        }
        (_, VulnerabilitySyntax::Cli) => "unknown = not evaluable, list with --scope unknown",
    }
}

pub(crate) const INCOMPLETE_ASSESSMENT: &str = "Some advisory results could not be determined";

const REVIEWED_FIX: &str = "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.";

/// A source disagreement explains an affected finding, independent of completeness.
pub(crate) fn reviewed_fix_notice(reasons: &[String]) -> Option<&'static str> {
    reasons
        .iter()
        .any(|reason| reason.eq_ignore_ascii_case("REVIEWED_FIX_DISAGREEMENT"))
        .then_some(REVIEWED_FIX)
}

/// A report reason. Listed gaps state why shipped-code checks are incomplete,
/// including a remainder gap for checks beyond the backend's display limit, so
/// the summary reason is not repeated above them.
pub(crate) fn report_assessment_reason(
    reason: &str,
    gaps: &[VulnerabilityCoverageGap],
) -> Option<&'static str> {
    if reason.eq_ignore_ascii_case("SHIPPED_COMPONENTS_INCOMPLETE") && !gaps.is_empty() {
        return None;
    }
    assessment_reason(reason)
}

/// Whether `text` names advisory `id` as a whole ID: no letter, digit, `-` or
/// `_` touches it, so `CVE-2024-1000` is not found inside `CVE-2024-10001`.
pub(crate) fn mentions_advisory_id(text: &str, id: &str) -> bool {
    let id_char = |c: char| c.is_alphanumeric() || c == '-' || c == '_';
    !id.is_empty()
        && text.char_indices().any(|(at, _)| {
            text[at..].starts_with(id)
                && !text[..at].chars().next_back().is_some_and(id_char)
                && !text[at + id.len()..].chars().next().is_some_and(id_char)
        })
}

/// Backend messages usually name their advisory. When an advisory-scoped
/// message does not, the client names it, so every line says which advisory
/// it explains.
pub(crate) fn advisory_gap_message(gap: &VulnerabilityCoverageGap) -> String {
    match gap.advisory_id.as_deref() {
        Some(id) if !id.is_empty() && !mentions_advisory_id(&gap.message, id) => {
            format!("{id} — {}", gap.message)
        }
        _ => gap.message.clone(),
    }
}

pub(crate) fn assessment_reason(reason: &str) -> Option<&'static str> {
    Some(match reason.to_ascii_uppercase().as_str() {
        "SOURCE_NOT_ASSESSED" => "Some advisory assessments are not available for this release",
        "SOURCE_PREPARING" => "Some advisory assessments are still running",
        "SOURCE_INCOMPLETE" => INCOMPLETE_ASSESSMENT,
        "SOURCE_UNAVAILABLE" => "Some advisory data is unavailable",
        "RELATED_APPLICABILITY_UNPROVED" => {
            "Related findings are not established as affecting this package"
        }
        "UNSUPPORTED_NATIVE_CORPUS" => "Advisory corpus coverage is incomplete for this registry",
        "LOOKUP_FAILED" => "Advisory lookup failed",
        "INVALID_VERSION" => "Version could not be evaluated",
        "STANDALONE_NPM_ROOT_VERIFIED" => {
            "The repository evidence was verified against the npm package root"
        }
        "UNSUPPORTED_BRANCH_VERSION" => "This branch version could not be evaluated",
        "DIVERGED_GIT_FIX_BOUNDARY" => {
            "The fix history diverges on this branch. Check the original fix and branch"
        }
        "SHIPPED_COMPONENTS_INCOMPLETE" => "Bundled-component checks are incomplete",
        "CVE_ENVIRONMENT_UNPROVED" => "The environment required by the CVE could not be verified",
        "FIX_CATALOGUE_UNAVAILABLE" => "The fix catalogue is unavailable",
        "INVALID_RANGE" => "Advisory range could not be evaluated",
        "MISSING_RANGES" => "Advisory has no affected ranges",
        _ => return None,
    })
}

fn wrap_indented(value: &str, width: usize) -> String {
    let prefix = &value[..value.len() - value.trim_start().len()];
    wrap_words(value, width, prefix, prefix)
}

fn wrap_prose(value: &str, width: usize) -> String {
    wrap_words(value, width, "", "  ")
}

pub(super) fn wrap_words(value: &str, width: usize, first: &str, continuation: &str) -> String {
    let safe = sanitize(value);
    let mut line = first.to_owned();
    let mut output = Vec::new();
    let mut words = safe.split_whitespace().peekable();
    while let Some(word) = words.next() {
        let joined;
        let word = if (word == "--scope" && words.peek() == Some(&"unknown"))
            || (word
                .strip_prefix('+')
                .is_some_and(|count| count.parse::<u64>().is_ok())
                && words.peek().is_some_and(|s| s.starts_with("more")))
        {
            joined = format!("{word} {}", words.next().unwrap());
            joined.as_str()
        } else {
            word
        };
        if !line.trim().is_empty() {
            if line.width() + 1 + word.width() > width {
                output.push(std::mem::replace(&mut line, continuation.into()));
            } else {
                line.push(' ');
            }
        }
        line.push_str(word);
    }
    output.push(line);
    output.join("\n")
}

/// Keep each version, range or alias intact when a dependency detail wraps.
fn dependency_list<'a>(
    label: &str,
    values: impl IntoIterator<Item = &'a String>,
    width: usize,
) -> String {
    let values: Vec<_> = values.into_iter().map(|value| sanitize(value)).collect();
    detail_items(&format!("            {label:<15} "), &values, ", ", width)
}

/// Wrap a labelled detail value: the first item follows the prefix, and
/// continuation rows align with the value column. Items are never split.
fn detail_items(prefix: &str, items: &[String], separator: &str, width: usize) -> String {
    let continuation = " ".repeat(prefix.width());
    let mut line = prefix.to_owned();
    let mut rows = Vec::new();
    for (index, item) in items.iter().enumerate() {
        if index > 0 {
            if visible_width(&line) + separator.width() + visible_width(item) > width {
                rows.push(line.trim_end().to_owned());
                line = continuation.clone();
            } else {
                line.push_str(separator);
            }
        }
        line.push_str(item);
    }
    rows.push(line.trim_end().to_owned());
    rows.join("\n")
}

pub(super) fn list(items: &[String]) -> String {
    items
        .iter()
        .map(|value| sanitize(value))
        .collect::<Vec<_>>()
        .join(", ")
}

/// CLI lookup for advisory IDs named by unresolved checks. MCP has no advisory lookup tool.
pub(crate) fn advisory_lookup_command(ids: &[&str]) -> String {
    let separator = if ids.iter().any(|id| id.starts_with('-')) {
        "-- "
    } else {
        ""
    };
    let ids = ids
        .iter()
        .map(|id| crate::quote_cli_arg(id))
        .collect::<Vec<_>>()
        .join(" ");
    format!("githits vulns {separator}{ids}")
}

/// Callers never wrap an advisory lookup row, as with `File:` rows, so the
/// command pastes as one line however many IDs it names.
pub(crate) fn keep_lookup_whole(line: &str, wrap: impl FnOnce(&str) -> String) -> String {
    if line.trim_start().starts_with("Details: githits vulns ") {
        sanitize(line)
    } else {
        wrap(line)
    }
}

/// A separate row keeps the command whole; it names every ID.
fn lookup_line(ids: &[&str], lookup: bool, indent: &str) -> Vec<String> {
    if !lookup || ids.is_empty() {
        return Vec::new();
    }
    vec![format!("{indent}Details: {}", advisory_lookup_command(ids))]
}

pub(crate) fn compact_coverage_gaps(
    gaps: &[VulnerabilityCoverageGap],
    lookup: bool,
) -> Vec<String> {
    let mut by_advisory = BTreeMap::<&str, Vec<&VulnerabilityCoverageGap>>::new();
    let mut report_wide = BTreeSet::new();
    let mut advisory_checks = 0;
    for gap in gaps {
        if let Some(id) = gap.advisory_id.as_deref() {
            advisory_checks += 1;
            by_advisory.entry(id).or_default().push(gap);
        } else {
            report_wide.insert(compact_gap_guidance(&mut [gap]));
        }
    }

    let mut lines = Vec::new();
    if advisory_checks > 0 {
        lines.push(format!(
            "{advisory_checks} unresolved advisory {}",
            plural(advisory_checks, "check", "checks")
        ));
    }
    // Keep the groups in the order of their first advisory ID.
    let mut by_guidance = BTreeMap::<String, Vec<&str>>::new();
    for (id, mut checks) in by_advisory {
        by_guidance
            .entry(compact_gap_guidance(&mut checks))
            .or_default()
            .push(id);
    }
    let mut groups = by_guidance.into_iter().collect::<Vec<_>>();
    groups.sort_by_key(|(_, ids)| ids[0]);
    for (guidance, ids) in groups {
        if lookup {
            // CLI text has no label: the lookup row after the guidance names the IDs.
            lines.push(format!("  {guidance}"));
            lines.extend(lookup_line(&ids, lookup, "  "));
            continue;
        }
        // MCP labels the guidance with its IDs unless the guidance names them all.
        if ids.iter().all(|id| mentions_advisory_id(&guidance, id)) {
            lines.push(format!("  {guidance}"));
        } else {
            lines.push(format!("  {}: {guidance}", format_advisory_ids(&ids)));
        }
    }
    lines.extend(report_wide);
    lines
}

pub(super) fn verbose_coverage_gaps(
    gaps: &[VulnerabilityCoverageGap],
    lookup: bool,
) -> Vec<String> {
    let mut lines = Vec::new();
    for gap in gaps {
        let subject = gap
            .advisory_id
            .as_ref()
            .filter(|id| !id.is_empty() && !mentions_advisory_id(&gap.message, id))
            .map_or_else(String::new, |id| format!("{id}. "));
        lines.push(format!(
            "{}: {subject}{} {}",
            gap.reason, gap.message, gap.next_step
        ));
        if let Some(retry) = &gap.retry_at {
            lines.push(format!("Scheduled retry: {retry}"));
        }
        let ids: Vec<_> = gap
            .advisory_id
            .as_deref()
            .filter(|id| !id.is_empty())
            .into_iter()
            .collect();
        lines.extend(lookup_line(&ids, lookup, ""));
    }
    lines
}

fn compact_gap_message(gap: &VulnerabilityCoverageGap) -> String {
    let Some(id) = gap.advisory_id.as_deref() else {
        return gap.message.clone();
    };
    if gap.reason == "bundled_git_scope_unresolved" {
        let prefix = format!("GitHits could not tell whether {id} affects the bundled code. ");
        if let Some(cause) = gap.message.strip_prefix(&prefix) {
            return format!("Bundled code match unresolved. {cause}");
        }
        let legacy = format!(
            "The retained repository assessment for {id} did not settle the shipped source ("
        );
        if let Some(causes) = gap
            .message
            .strip_prefix(&legacy)
            .and_then(|s| s.strip_suffix(")."))
        {
            return format!("Bundled code match unresolved ({causes}).");
        }
    }
    gap.message
        .strip_prefix(&format!("{id} — "))
        .unwrap_or(&gap.message)
        .to_owned()
}

fn compact_retry_minute(value: &str) -> Option<OffsetDateTime> {
    let utc = OffsetDateTime::parse(value, &Rfc3339)
        .ok()?
        .to_offset(UtcOffset::UTC);
    // Parsing discards digits beyond nanoseconds. Even a smaller nonzero
    // fraction puts the first safe retry in the next minute.
    let fractional = value.split_once('.').is_some_and(|(_, tail)| {
        tail.bytes()
            .take_while(u8::is_ascii_digit)
            .any(|digit| digit != b'0')
    });
    Some(if utc.second() != 0 || fractional {
        utc.saturating_add(time::Duration::minutes(1))
    } else {
        utc
    })
}

/// The backend's reason for an undecided upgrade, its next step, and when to
/// read the result again.
pub(super) fn open_reason(reason: &VulnerabilityUpgradeReason) -> String {
    let retry = reason
        .retry_at
        .as_deref()
        .map(|at| match compact_retry_minute(at) {
            Some(utc) => format!(
                "Read again after {} {:02}:{:02} UTC.",
                utc.date(),
                utc.hour(),
                utc.minute()
            ),
            None => "GitHits is still checking; read again later.".into(),
        });
    [prose(&reason.summary), prose(&reason.next_step)]
        .into_iter()
        .chain(retry)
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Each gap keeps the backend's reason and next step. One advisory's reasons
/// come first and a shared next step appears once; a scheduled retry stays with
/// its own gap. Reason-code, then text order (UTF-16, as in TypeScript) keeps
/// identical guidance identical whatever the gap order.
fn compact_gap_guidance(gaps: &mut [&VulnerabilityCoverageGap]) -> String {
    gaps.sort_by_cached_key(|gap| {
        (
            gap.reason.clone(),
            compact_gap_message(gap).encode_utf16().collect::<Vec<_>>(),
        )
    });
    let mut reasons = Vec::new();
    let mut steps = Vec::new();
    let mut retries = BTreeSet::new();
    for gap in gaps.iter() {
        let Some(utc) = gap.retry_at.as_deref().and_then(compact_retry_minute) else {
            push_unique(&mut reasons, prose(&compact_gap_message(gap)));
            push_unique(&mut steps, prose(&gap.next_step));
            continue;
        };
        let mut guidance = prose(&format!("{} {}", compact_gap_message(gap), gap.next_step));
        if guidance.ends_with('.') {
            guidance.pop();
        }
        retries.insert(format!(
            "{guidance} (retry after {} {:02}:{:02} UTC).",
            utc.date(),
            utc.hour(),
            utc.minute()
        ));
    }
    reasons
        .into_iter()
        .chain(steps)
        .chain(retries)
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn push_unique(texts: &mut Vec<String>, text: String) {
    if !texts.contains(&text) {
        texts.push(text);
    }
}

pub(super) fn prose(value: &str) -> String {
    sanitize(&value.split_whitespace().collect::<Vec<_>>().join(" "))
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn plural<'a>(count: u64, one: &'a str, many: &'a str) -> &'a str {
    if count == 1 { one } else { many }
}

/// Terminal cells a line occupies, ignoring the SGR styling `paint` adds.
fn visible_width(text: &str) -> usize {
    let mut width = 0;
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            // Skip the escape sequence through its final letter.
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            width += c.width().unwrap_or(0);
        }
    }
    width
}

fn paint(value: &str, code: u8, color: bool) -> String {
    if color {
        format!("\x1b[{code}m{value}\x1b[0m")
    } else {
        value.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_bundled_git_checks_group_only_matching_ids() {
        let gaps = [("A", "A"), ("B", "B"), ("C", "D")].map(|(id, embedded)| VulnerabilityCoverageGap {
            check: "shipped_components".into(),
            reason: "bundled_git_scope_unresolved".into(),
            message: format!("GitHits could not tell whether {embedded} affects the bundled code. The advisory does not give a usable range of commits."),
            next_step: "Check affected releases.".into(),
            retry_at: None,
            advisory_id: Some(id.into()),
            advisory_count: None,
            sample_advisory_ids: None,
        });
        let lines = compact_coverage_gaps(&gaps, false);
        assert!(lines.contains(&"  A, B: Bundled code match unresolved. The advisory does not give a usable range of commits. Check affected releases.".to_string()));
        assert!(lines.contains(&format!(
            "  C: {} Check affected releases.",
            gaps[2].message
        )));
    }

    #[test]
    fn compact_legacy_git_causes_group_in_display_order() {
        let mut gaps = Vec::new();
        for (id, causes) in [
            ("A", "range"),
            ("A", "events"),
            ("B", "events"),
            ("B", "range"),
        ] {
            gaps.push(VulnerabilityCoverageGap {
                check: "shipped_components".into(),
                reason: "bundled_git_scope_unresolved".into(),
                message: format!("The retained repository assessment for {id} did not settle the shipped source ({causes})."),
                next_step: "Inspect.".into(), retry_at: None, advisory_id: Some(id.into()),
                advisory_count: None, sample_advisory_ids: None,
            });
        }
        assert_eq!(
            compact_coverage_gaps(&gaps, false)[1],
            "  A, B: Bundled code match unresolved (events). Bundled code match unresolved (range). Inspect."
        );
    }

    #[test]
    fn compact_retry_never_suggests_a_minute_before_the_deadline() {
        let gaps = [
            "2026-12-10T23:59:00.000001Z",
            "2026-12-10T23:59:00.0000000001Z",
            "2026-12-11T00:00:00.000000+00:00",
        ]
        .map(|retry_at| VulnerabilityCoverageGap {
            check: "shipped_components".into(),
            reason: "bundled_git_scope_unresolved".into(),
            message: "Incomplete.".into(),
            next_step: "Retry.".into(),
            retry_at: Some(retry_at.into()),
            advisory_id: None,
            advisory_count: None,
            sample_advisory_ids: None,
        });
        assert_eq!(
            compact_coverage_gaps(&gaps, false),
            ["Incomplete. Retry (retry after 2026-12-11 00:00 UTC)."]
        );
    }

    #[test]
    fn compact_names_every_grouped_advisory_id_once_in_one_cli_lookup() {
        let guidance = "GitHits needs release evidence. Check the publisher's affected releases.";
        for count in [1, 2, 3, 4, 10, 50] {
            let ids = (1..=count)
                .map(|index| format!("CVE-fixture-{index:02}"))
                .collect::<Vec<_>>();
            let gaps = ids
                .iter()
                .map(|id| VulnerabilityCoverageGap {
                    check: "shipped_components".into(),
                    reason: "diverged_git_fix_boundary".into(),
                    message: "GitHits needs release evidence.".into(),
                    next_step: "Check the publisher's affected releases.".into(),
                    retry_at: None,
                    advisory_id: Some(id.clone()),
                    advisory_count: None,
                    sample_advisory_ids: None,
                })
                .collect::<Vec<_>>();
            // MCP has no lookup tool, so its label names every ID.
            assert_eq!(
                compact_coverage_gaps(&gaps, false)[1..],
                [format!("  {}: {guidance}", ids.join(", "))]
            );
            // The CLI lookup row is the only place the IDs appear, and it names all of them.
            assert_eq!(
                compact_coverage_gaps(&gaps, true)[1..],
                [
                    format!("  {guidance}"),
                    format!("  Details: githits vulns {}", ids.join(" ")),
                ]
            );
            // Verbose output gives every advisory its own lookup.
            let lookups = verbose_coverage_gaps(&gaps, true)
                .into_iter()
                .filter(|line| line.starts_with("Details: "))
                .collect::<Vec<_>>();
            assert_eq!(
                lookups,
                ids.iter()
                    .map(|id| format!("Details: githits vulns {id}"))
                    .collect::<Vec<_>>()
            );
        }
    }

    #[test]
    fn lookup_keeps_the_separator_for_a_leading_dash_id() {
        let gaps = ["-GHSA-dash", "CVE-1", "CVE-2", "CVE-3"].map(|id| VulnerabilityCoverageGap {
            check: "shipped_components".into(),
            reason: "diverged_git_fix_boundary".into(),
            message: "The fix status is uncertain.".into(),
            next_step: "Check affected releases or patch history.".into(),
            retry_at: None,
            advisory_id: Some(id.into()),
            advisory_count: None,
            sample_advisory_ids: None,
        });
        assert_eq!(
            compact_coverage_gaps(&gaps, true)[2..],
            ["  Details: githits vulns -- -GHSA-dash CVE-1 CVE-2 CVE-3"]
        );
    }

    #[test]
    fn compact_retry_guidance_distinguishes_different_utc_dates() {
        let gaps = ["2026-12-10T00:15:00+02:00", "2026-12-11T00:15:00+02:00"].map(|retry_at| {
            VulnerabilityCoverageGap {
                check: "cve_list_package_claims".into(),
                reason: "projection_incomplete".into(),
                message: "GitHits is still importing CVE List package claims.".into(),
                next_step: "Retry when the import finishes.".into(),
                retry_at: Some(retry_at.into()),
                advisory_id: None,
                advisory_count: None,
                sample_advisory_ids: None,
            }
        });
        let lines = compact_coverage_gaps(&gaps, false).join(" ");
        assert!(lines.contains("retry after 2026-12-09 22:15 UTC"));
        assert!(lines.contains("retry after 2026-12-10 22:15 UTC"));
    }

    fn gap(
        reason: &str,
        message: &str,
        next_step: &str,
        id: Option<&str>,
    ) -> VulnerabilityCoverageGap {
        VulnerabilityCoverageGap {
            check: "shipped_components".into(),
            reason: reason.into(),
            message: message.into(),
            next_step: next_step.into(),
            retry_at: None,
            advisory_id: id.map(Into::into),
            advisory_count: None,
            sample_advisory_ids: None,
        }
    }

    /// Mirrors the TypeScript test: each reason that once had generic wording
    /// states the backend's reason and next step.
    #[test]
    fn compact_gaps_state_the_backend_reason_for_every_former_generic_code() {
        let cases = [
            (
                "diverged_git_fix_boundary",
                "A Git scope for CVE-1 remains unresolved. The advisory supplies a release range, but it does not settle all recorded Git boundaries.",
                None,
            ),
            (
                "invalid_range",
                "CVE-1 — GitHits could not evaluate the advisory's affected range.",
                Some("GitHits could not evaluate the advisory's affected range."),
            ),
            (
                "exact_publisher_unproved",
                "GitHits could not verify all GitHub publishers declared for this package and release.",
                None,
            ),
            (
                "publisher_coverage_limited",
                "Microsoft's vcpkg advisory feed covers selected known port findings.",
                None,
            ),
            (
                "missing_recipe_source",
                "The exact port recipe has no verified upstream source commit.",
                None,
            ),
            (
                "source_unavailable",
                "GitHits could not read the CVE product evidence.",
                None,
            ),
            (
                "related_component_unproved",
                "The evidence does not establish that the affected component is included in this package release.",
                None,
            ),
        ];
        for (reason, message, stripped) in cases {
            for id in [Some("CVE-1"), None] {
                let text = compact_coverage_gaps(&[gap(reason, message, "Check it.", id)], false)
                    .join(" ");
                let expected = match id {
                    Some(_) => stripped.unwrap_or(message),
                    None => message,
                };
                assert!(
                    text.contains(&format!("{expected} Check it.")),
                    "{reason}: {text}"
                );
            }
        }
    }

    /// Mirrors the TypeScript tests: only verbatim-equal guidance groups.
    #[test]
    fn compact_gaps_group_only_identical_backend_guidance() {
        let diverged = |id: &str, message: &str, step: &str| {
            gap("diverged_git_fix_boundary", message, step, Some(id))
        };
        let step = "Check the publisher's affected releases.";
        let named = ["CVE-1", "CVE-2"].map(|id| {
            diverged(
                id,
                &format!("A Git scope for {id} remains unresolved. Needs evidence."),
                step,
            )
        });
        assert_eq!(
            compact_coverage_gaps(&named, false)[1..],
            [
                format!("  A Git scope for CVE-1 remains unresolved. Needs evidence. {step}"),
                format!("  A Git scope for CVE-2 remains unresolved. Needs evidence. {step}"),
            ]
        );
        let causes = [
            diverged("CVE-1", "The fix is on another path.", step),
            diverged("CVE-2", "The tag is unproved.", step),
        ];
        assert_eq!(
            compact_coverage_gaps(&causes, false)[1..],
            [
                format!("  CVE-1: The fix is on another path. {step}"),
                format!("  CVE-2: The tag is unproved. {step}"),
            ]
        );
        let same = [
            diverged("CVE-1", "Needs  release\nevidence.", step),
            diverged("CVE-2", "Needs release evidence.", step),
            diverged("CVE-3", "Needs release evidence.", "Check the fix history."),
        ];
        assert_eq!(
            compact_coverage_gaps(&same, false)[1..],
            [
                format!("  CVE-1, CVE-2: Needs release evidence. {step}"),
                "  CVE-3: Needs release evidence. Check the fix history.".to_owned(),
            ]
        );
    }

    /// Mirrors the TypeScript test: MCP labels guidance only with IDs it does
    /// not already name.
    #[test]
    fn compact_mcp_label_names_only_ids_the_guidance_does_not() {
        let step = "Check the publisher's affected releases.";
        let diverged =
            |id: &str, message: &str| gap("diverged_git_fix_boundary", message, step, Some(id));
        let mcp =
            |gaps: &[VulnerabilityCoverageGap]| compact_coverage_gaps(gaps, false)[1..].to_vec();
        // The message names its advisory, so a label would repeat it.
        assert_eq!(
            mcp(&[diverged(
                "CVE-2020-14212",
                "A Git scope for CVE-2020-14212 remains unresolved."
            )]),
            [format!(
                "  A Git scope for CVE-2020-14212 remains unresolved. {step}"
            )]
        );
        // A longer ID that merely contains the advisory ID does not name it.
        assert_eq!(
            mcp(&[diverged(
                "CVE-2024-1000",
                "A Git scope for CVE-2024-10001 remains unresolved."
            )]),
            [format!(
                "  CVE-2024-1000: A Git scope for CVE-2024-10001 remains unresolved. {step}"
            )]
        );
        // A group keeps its label unless the guidance names every ID in it.
        let shared = "The fix for CVE-1 is on another path.";
        assert_eq!(
            mcp(&[diverged("CVE-1", shared), diverged("CVE-2", shared)]),
            [format!("  CVE-1, CVE-2: {shared} {step}")]
        );
        let both = "CVE-1 and CVE-2 share a fix on another path.";
        assert_eq!(
            mcp(&[diverged("CVE-1", both), diverged("CVE-2", both)]),
            [format!("  {both} {step}")]
        );
        // The CLI never labels guidance; its lookup row names the IDs.
        assert_eq!(
            compact_coverage_gaps(&[diverged("CVE-1", "The fix is on another path.")], true)[1..],
            [
                format!("  The fix is on another path. {step}"),
                "  Details: githits vulns CVE-1".to_owned(),
            ]
        );
    }

    /// Mirrors the TypeScript test: any listed gap, including a display-limit
    /// remainder, replaces the summary reason.
    #[test]
    fn listed_gaps_replace_the_shipped_summary_reason() {
        let reason = "shipped_components_incomplete";
        let shipped = gap("diverged_git_fix_boundary", "m", "s", Some("CVE-1"));
        assert_eq!(report_assessment_reason(reason, &[shipped]), None);
        let mut gaps: Vec<_> = (0..10)
            .map(|index| {
                let mut gap = gap("invalid_range", "m", "s", None);
                gap.check = "package_version_ranges".into();
                gap.advisory_id = Some(format!("CVE-{index}"));
                gap
            })
            .collect();
        let mut remainder = gap(
            "additional_checks",
            "2 more advisory checks are unresolved.",
            "s",
            None,
        );
        remainder.check = "advisory_coverage".into();
        gaps.push(remainder);
        assert_eq!(report_assessment_reason(reason, &gaps), None);
        assert_eq!(
            report_assessment_reason(reason, &[]),
            Some("Bundled-component checks are incomplete")
        );
    }

    /// Mirrors the TypeScript test: identical messages that do not name their
    /// advisory group under one lookup, and verbose lines name each advisory.
    #[test]
    fn unnamed_advisory_messages_group_and_verbose_names_each_advisory() {
        let message = "The recorded Git boundaries are not settled.";
        let step = "Check the publisher's affected releases.";
        let gaps = ["CVE-2024-25062", "CVE-2024-34459"]
            .map(|id| gap("diverged_git_fix_boundary", message, step, Some(id)));
        assert_eq!(
            compact_coverage_gaps(&gaps, true),
            [
                "2 unresolved advisory checks".to_owned(),
                format!("  {message} {step}"),
                "  Details: githits vulns CVE-2024-25062 CVE-2024-34459".to_owned(),
            ]
        );
        assert_eq!(
            compact_coverage_gaps(&gaps, false)[1],
            format!("  CVE-2024-25062, CVE-2024-34459: {message} {step}")
        );
        let verbose = verbose_coverage_gaps(&gaps, false);
        for id in ["CVE-2024-25062", "CVE-2024-34459"] {
            assert!(verbose.contains(&format!(
                "diverged_git_fix_boundary: {id}. {message} {step}"
            )));
            assert_eq!(
                advisory_gap_message(&gaps[0]),
                format!("CVE-2024-25062 — {message}")
            );
        }
    }

    /// Mirrors the TypeScript test: only a whole ID counts as named.
    #[test]
    fn advisory_ids_are_matched_at_id_boundaries() {
        for (message, named) in [
            ("The range is invalid.", false),
            ("CVE-2024-1000 — The range is invalid.", true),
            ("The range for CVE-2024-1000.", true),
            ("CVE-2024-10001 — The range is invalid.", false),
            ("XCVE-2024-1000 and CVE-2024-1000_b.", false),
            ("CVE-2024-10001 and CVE-2024-1000 differ.", true),
            ("CVE-2024-1000\u{1D7D9} — The range is invalid.", false),
            ("\u{1D7D9}CVE-2024-1000 — The range is invalid.", false),
            ("\u{1F600}CVE-2024-1000 — The range is invalid.", true),
            ("CVE-2024-1000\u{345} — The range is invalid.", false),
        ] {
            assert_eq!(
                mentions_advisory_id(message, "CVE-2024-1000"),
                named,
                "{message}"
            );
            let gap = gap("invalid_range", message, "Check it.", Some("CVE-2024-1000"));
            let expected = if named {
                message.to_owned()
            } else {
                format!("CVE-2024-1000 — {message}")
            };
            assert_eq!(advisory_gap_message(&gap), expected);
            let verbose = verbose_coverage_gaps(&[gap], false);
            assert_eq!(
                verbose[0].starts_with("invalid_range: CVE-2024-1000. "),
                !named
            );
        }
    }

    /// Mirrors TypeScript: an empty advisory ID is treated as absent.
    #[test]
    fn empty_advisory_id_adds_no_subject_or_lookup() {
        let gap = gap(
            "invalid_range",
            "The range is invalid.",
            "Check it.",
            Some(""),
        );
        assert_eq!(advisory_gap_message(&gap), "The range is invalid.");
        assert_eq!(
            verbose_coverage_gaps(&[gap], true),
            ["invalid_range: The range is invalid. Check it."]
        );
    }

    #[test]
    fn report_wide_gap_does_not_create_an_advisory_header() {
        let import = VulnerabilityCoverageGap {
            check: "cve_list_package_claims".into(),
            reason: "projection_incomplete".into(),
            message: "GitHits is still importing CVE List package claims.".into(),
            next_step: "Retry when the import finishes.".into(),
            retry_at: None,
            advisory_id: None,
            advisory_count: None,
            sample_advisory_ids: None,
        };
        assert_eq!(
            compact_coverage_gaps(&[import], false),
            ["GitHits is still importing CVE List package claims. Retry when the import finishes."]
        );
    }
}

use crate::publications::{Links, primary, publisher_name};
mod bundled;
mod matches;
use super::analysis::Explained;
use super::coverage::{Known, Listed, Open, is_command_row, is_release_check};
use super::coverage_text::Release;
use super::origins::affected_origins;
use super::outcome;
use super::platforms::{At, id_line};
use super::project::{advisory_dates, advisory_summary, compare_for_text, severity_band};
use super::source_checks::clock;
use super::upgrade_coverage;
use super::upgrade_paths::Paths;
use super::upgrades::{self, Installed};
use super::{
    VulnerabilityAdvisory, VulnerabilityOutcome, VulnerabilityScope, VulnerabilitySeverity,
};
use super::{examples, upstream};
use crate::format::{is_labelled_url, sanitize, shell_quote, wrap_terminal_prose};
pub(super) use bundled::compact_section;
use githits_api::{
    VulnerabilityComponentCoverage, VulnerabilityCoverageGap, VulnerabilityDistributionOrigin,
    VulnerabilityRangeDisplay, VulnerabilityUpgradeReason,
};
pub(super) use matches::Titles;
use std::cell::Cell;
use std::cmp::Reverse;
use std::collections::{BTreeSet, HashSet};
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

/// Exclusions that a source opposes, up to the request that lists them.
pub(super) fn disputed_lead(count: u64, version: Option<&str>) -> String {
    let subject = version.map_or_else(
        || "this package version".into(),
        |version| format!("package version {}", sanitize(version)),
    );
    format!(
        "{count} non-affecting {} disputed: a package source says {} {subject}. List {} with",
        plural(count, "advisory is", "advisories are"),
        plural(count, "it affects", "they affect"),
        plural(count, "it", "them")
    )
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
            VulnerabilityScope::NonAffecting if self.query.disputed => {
                lines.push("Scope   non-affecting advisories a package source disputes".into());
            }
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
        // Groups list only the files that match, so their flags speak for a
        // component only with as many files as it has.
        let patches_stated = |row: &VulnerabilityComponentCoverage| {
            let own = self.bundled.iter().filter(|group| {
                Installed::from(*group).same_place(row)
                    && group
                        .uncertainty_flags
                        .iter()
                        .flatten()
                        .any(|flag| flag == bundled::PATCH_STATE)
            });
            let files: HashSet<_> = own.flat_map(|group| group.member_paths.iter()).collect();
            show_bundled
                && row.unchecked_vendor_patch_member_count == row.member_count
                && files.len() as u64 >= row.member_count
        };
        let origins_stated = self
            .bundled
            .iter()
            .filter(|_| show_bundled && options.verbose)
            .flat_map(|group| affected_origins(group, &self.component_coverage))
            .collect();
        let open = self.open(&installed, &patches_stated, origins_stated, options);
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
                        .is_some_and(|page| !page.entries.is_empty())
                    || upstream::has_entries(self.upstream.as_ref());
                if upstream::has_entries(self.upstream.as_ref()) && self.incomplete() {
                    let warning = upstream::none_confirmed(self.upstream.as_ref());
                    lines.push(wrap_indented(warning, options.width));
                }
                let headline = no_severity_match(affected, other_matches);
                lines.push(wrap_indented(&open.with_verdict(headline), options.width));
                lines.push(wrap_indented(&filter_hint(options), options.width));
            } else {
                let verdict = self.no_affected(scope, filtered, &open);
                lines.push(wrap_indented(&open.with_verdict(&verdict), options.width));
            }
            lines.extend(open.command.iter().map(|command| sanitize(command)));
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
                &wrap_terminal_prose(&self.affected(&installed, &open), options.width),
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
                    let disputed = if self.query.disputed { "disputed " } else { "" };
                    lines.push(format!(
                        "  showing {selected} {disputed}non-affecting {noun}"
                    ));
                }
                _ => {}
            }
        }
        self.assessment_hint(&mut lines, scope, &open, options);
        if let Some(count) = self.disputed_exclusions().filter(|count| *count > 0) {
            let option = match options.syntax {
                VulnerabilitySyntax::Cli => "--scope disputed",
                VulnerabilitySyntax::Mcp => "advisory_scope=\"disputed\"",
            };
            let lead = disputed_lead(count, package.version.as_deref());
            lines.push(wrap_terminal_prose(
                &format!("{lead} {option}."),
                options.width,
            ));
        }
        // The verdicts stand without their explanation.
        if options.verbose && self.analysis_error.is_some() {
            lines.push(wrap_terminal_prose(super::analysis::UNREAD, options.width));
        }
        let mut links = Links::default();
        let release_check = !self.query.details
            && !options.verbose
            && !self.query.include_transitive
            && self.query.target.version.is_some()
            && scope == VulnerabilityScope::Affected
            && self.query.min_severity.is_none()
            && self.query.include_withdrawn != Some(true);
        let has_related = self.related.as_ref().is_some_and(|r| !r.entries.is_empty());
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
        let evidence = self.examples().map_or_else(Vec::new, |examples| {
            let version = package.version.as_deref();
            examples::lines(
                examples,
                version,
                options.verbose,
                options.width,
                &mut links,
            )
        });
        let own = upstream::lines(self.upstream.as_ref(), None);
        // Undecided advisories matter more than evidence about excluded ones.
        let evidence_first = open.sections().is_empty() && open.possible == 0;
        if own.is_empty() && evidence_first {
            lines.extend(evidence.iter().cloned());
        }
        let mut blocks = vec![lines.join("\n")];
        if !own.is_empty() {
            blocks.push(wrap_upstream(&own, options.width));
            if evidence_first && !evidence.is_empty() {
                blocks.push(evidence.join("\n"));
            }
        }
        let notice = self.assessment_notice(&open, options);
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
            blocks.push(upgrade_review_action(
                &package.registry,
                &package.name,
                version,
                paths.review_target(&stated).or(review),
                options.syntax,
            ));
        }
        let related = self.related.iter().flat_map(|related| &related.entries);
        let shared_evidence = options
            .verbose
            .then(|| SharedEvidence::new(self.advisories.iter().chain(related)))
            .flatten();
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
                &open.findings,
                &open.headings,
                shared_evidence.as_ref(),
            ));
        }
        let mut affected = Vec::new();
        if show_bundled && !installed.is_empty() {
            blocks.push(if options.verbose {
                self.bundled_text(&installed, &open.component_checks, options, &mut links)
            } else {
                let verified = upgrade.as_ref().is_some_and(|upgrade| upgrade.verified);
                affected = compact_section(
                    &installed,
                    &self.component_coverage,
                    &open.component_checks,
                    self.guidance.as_ref(),
                    verified,
                    false,
                    None,
                );
                wrap_lines(&affected, options.width)
            });
        }
        if let Some(guidance) = self
            .guidance
            .as_ref()
            .filter(|_| show_bundled && options.verbose)
        {
            let release = Release {
                name: format!(
                    "{} {}",
                    package.name,
                    package.version.as_deref().unwrap_or_default()
                )
                .trim()
                .into(),
                position: "below",
                rows: &self.component_coverage,
                gaps: &open.component_gaps,
            };
            let lookup = options.syntax == VulnerabilitySyntax::Cli;
            let checks =
                upgrade_coverage::blocks(&package.name, &installed, guidance, &release, lookup);
            for block in checks {
                let block: Vec<_> = block.iter().map(|line| format!("  {line}")).collect();
                blocks.push(wrap_lines(&block, options.width));
            }
        }
        let possible = open.possible_section(&affected);
        if !possible.is_empty() {
            blocks.push(wrap_lines(&possible, options.width));
        }
        self.sources.append_bundled(&mut blocks, options.width);
        if let Some(related) = &self.related
            && related.total_count > 0
        {
            let mut section = related_section(
                &mut links,
                &related.entries,
                &open.related,
                options,
                shared_evidence.as_ref(),
            );
            self.sources.append_related(&mut section, options.width);
            blocks.push(section.join("\n"));
        }
        if self.query.include_transitive {
            blocks.push(self.transitive_text(options, &mut links));
        }
        // Findings lead. What GitHits could not decide follows them, then checks
        // about the release itself.
        let sections = open.sections();
        blocks.extend(
            sections
                .iter()
                .map(|section| wrap_lines(section, options.width)),
        );
        if !evidence_first && !evidence.is_empty() {
            blocks.push(evidence.join("\n"));
        }
        if let Some(sources) = advisory_sources(&links, options.width) {
            blocks.push(sources);
        }
        let mut hints = Vec::new();
        // The call for the reasons already asks for verbose text.
        if !options.verbose
            && open.command.is_none()
            && (!affected.is_empty() || open.has_reasons() || !sections.is_empty())
        {
            hints.push(format!(
                "Use {} for {}.",
                verbose_flag(options.syntax),
                if affected.is_empty() {
                    "complete evidence"
                } else {
                    "files and evidence"
                }
            ));
        }
        if !self.query.details && (has_related || !self.advisories.is_empty()) {
            let flag = match options.syntax {
                VulnerabilitySyntax::Cli => "--details",
                VulnerabilitySyntax::Mcp => "details=true",
            };
            hints.push(format!("Use {flag} for full advisory texts."));
        }
        if !hints.is_empty() {
            blocks.push(wrap_lines(&hints, options.width));
        }
        if self.query.details {
            self.sources.append_direct(&mut blocks, options.width);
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

    /// What GitHits could not decide, each in the one place that prints it.
    fn open<'a>(
        &'a self,
        installed: &'a [Installed<'a>],
        patches_stated: &'a dyn Fn(&VulnerabilityComponentCoverage) -> bool,
        origins_stated: HashSet<&'a VulnerabilityDistributionOrigin>,
        options: VulnerabilityTextOptions,
    ) -> Open<'a> {
        fn names(row: &VulnerabilityAdvisory) -> Vec<&str> {
            std::iter::once(&row.osv_id)
                .chain(&row.aliases)
                .map(String::as_str)
                .collect()
        }
        let affected: Vec<_> = self
            .advisories
            .iter()
            .filter(|row| row.assessment_status == "affected")
            .collect();
        let package = &self.package;
        let version = package
            .version
            .as_ref()
            .map_or_else(String::new, |version| format!("@{version}"));
        Open::new(&Known {
            rows: &self.component_coverage,
            gaps: &self.summary.coverage_gaps,
            installed,
            findings: self
                .advisories
                .iter()
                .map(|row| match row.assessment_status.as_str() {
                    "unknown" => names(row),
                    _ => Vec::new(),
                })
                .collect(),
            related: self
                .related
                .iter()
                .flat_map(|related| &related.entries)
                .map(names)
                .collect(),
            // A severity filter also leaves out affected bundled advisories.
            all_affected_known: affected.len() as u64 == self.direct_affected()
                && self.query.min_severity.is_none(),
            affected: affected.into_iter().flat_map(names).collect(),
            confirmed: self.summary.affected_vulnerability_count > 0,
            shows_bundled: matches!(
                self.query.scope,
                None | Some(VulnerabilityScope::Affected | VulnerabilityScope::All)
            ),
            severity_filtered: self.query.min_severity.is_some(),
            verbose: options.verbose,
            patches_stated,
            origins_stated,
            target: format!("{}:{}{version}", package.registry, package.name),
            syntax: options.syntax,
        })
    }

    fn assessment_notice(&self, open: &Open<'_>, options: VulnerabilityTextOptions) -> String {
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
            .filter_map(|reason| {
                report_assessment_reason(
                    reason,
                    &self.summary.coverage_gaps,
                    &self.component_coverage,
                )
            })
            .collect::<Vec<_>>();
        if reasons.is_empty()
            && self.summary.assessment_complete == Some(false)
            && self.summary.coverage_gaps.is_empty()
            && !open.explained()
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
        blocks.join("\n")
    }

    /// Exclusions that a source opposes. The list of them has no need for it.
    pub(super) fn disputed_exclusions(&self) -> Option<u64> {
        self.summary
            .non_affecting_disagreement_count
            .filter(|_| !self.query.disputed)
    }

    /// Whether the check of the package itself left something open.
    fn incomplete(&self) -> bool {
        self.summary.assessment_complete == Some(false)
            || self.summary.unknown_vulnerability_count > 0
            || self.summary.assessment_status != "non_affecting"
    }

    /// What a report without affected advisories ruled out.
    pub(super) fn examples(&self) -> Option<&githits_api::VulnerabilityNonAffectingExamples> {
        self.examples
            .as_ref()
            .filter(|_| self.summary.affected_vulnerability_count == 0)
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
    fn affected(&self, installed: &[Installed<'_>], open: &Open<'_>) -> String {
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
            open.statement.is_some() || open.possible > 0,
        )
        .unwrap_or_else(|| outcome::AFFECTED_VERSION.into())
    }

    fn no_affected(&self, scope: VulnerabilityScope, filtered: bool, open: &Open<'_>) -> String {
        let bundled = !self.bundled.is_empty() || open.statement.is_some() || open.possible > 0;
        if self.summary.assessment_status == "unsupported" {
            return outcome::unchecked_package(true, bundled);
        }
        if self.package.version.is_none() || self.summary.assessment_status == "not_assessed" {
            return outcome::unchecked_package(false, bundled);
        }
        if reviewed_fix_notice(&self.summary.assessment_reasons).is_some() {
            return outcome::AFFECTED_VERSION.into();
        }
        if self.incomplete() {
            return upstream::none_confirmed(self.upstream.as_ref()).into();
        }
        if !self.advisories.is_empty() {
            match scope {
                VulnerabilityScope::NonAffecting => return "No known advisories affect this version; non-affecting advisories are listed below.".into(),
                VulnerabilityScope::All => return "No known advisories affect this version; package advisories are listed below.".into(),
                _ => {}
            }
        }
        let empty = match scope {
            VulnerabilityScope::NonAffecting if self.query.disputed => {
                "No known advisories affect this version; no non-affecting advisory is disputed."
            }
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
        if self.nothing_undecided() {
            empty.into()
        } else {
            outcome::NONE_CONFIRMED.into()
        }
    }

    /// Whether the backend settled every advisory. An empty list proves
    /// nothing while a check is incomplete or under a severity filter, which
    /// also applies to the counts. A missing count proves nothing either. The
    /// backend can keep a check whose advisories are all decided.
    fn nothing_undecided(&self) -> bool {
        self.summary.assessment_complete == Some(true)
            && self.query.min_severity.is_none()
            && self.summary.unknown_vulnerability_count == 0
            && self.undecided_outside_components == Some(0)
            && self
                .component_coverage
                .iter()
                .all(|row| row.unresolved_advisory_count == 0)
    }

    /// The answer to `--scope unknown` when the outcome line speaks only of
    /// affected advisories.
    fn none_undecided(&self, scope: VulnerabilityScope) -> Option<&'static str> {
        if scope != VulnerabilityScope::Unknown
            || self.summary.affected_vulnerability_count == 0
            || self.undecided_outside_components != Some(0)
        {
            None
        } else if self.query.min_severity.is_some() {
            // The filter also applies to the counts, so they can hide some.
            Some("No undecided advisories match the severity filter.")
        } else {
            self.nothing_undecided()
                .then_some("No advisories are undecided for this version.")
        }
    }

    /// The undecided advisories that no component row holds, and how to list
    /// them. Those of the rows have a statement of their own.
    fn undecided_totals(
        &self,
        outside: u64,
        scope: VulnerabilityScope,
        open: &Open<'_>,
        syntax: VulnerabilitySyntax,
    ) -> String {
        let summary = &self.summary;
        let mut sentences = Vec::new();
        let excluded = summary.non_affecting_vulnerability_count;
        if excluded > 0
            && scope != VulnerabilityScope::NonAffecting
            && summary.coverage_gaps.is_empty()
            && self.component_coverage.is_empty()
        {
            sentences.push(format!(
                "{excluded} {} {} not affect this version.",
                plural(excluded, "advisory", "advisories"),
                plural(excluded, "does", "do")
            ));
        }
        let selected = scope == VulnerabilityScope::Unknown;
        let listed = self
            .advisories
            .iter()
            .filter(|row| row.assessment_status == "unknown")
            .count() as u64;
        if selected && listed > 0 {
            let bundled = open.headings.iter().flatten().count() as u64;
            let only = match bundled {
                0 => String::new(),
                1 if listed == 1 => ", only for a bundled component".into(),
                _ if bundled == listed => ", only for bundled components".into(),
                _ => format!(", {bundled} of them only for bundled components"),
            };
            sentences.push(format!(
                "Showing {listed} undecided {}{only}.",
                plural(listed, "advisory", "advisories")
            ));
        }
        // The list gives each ID, its reason and, in the CLI, its lookup.
        let below = open.outside as u64 >= outside;
        let listable = !selected && summary.unknown_vulnerability_count > 0;
        if outside > 0 && !(below && (syntax == VulnerabilitySyntax::Cli || !listable)) {
            sentences.push(format!(
                "GitHits could not determine whether {outside} {} to the package or to bundled files it could not identify.",
                plural(outside, "advisory applies", "advisories apply")
            ));
            if listable {
                let action = match syntax {
                    VulnerabilitySyntax::Cli => "--scope unknown",
                    VulnerabilitySyntax::Mcp => "advisory_scope=\"unknown\"",
                };
                sentences.push(if below {
                    format!("Use {action} for severity and affected ranges.")
                } else {
                    format!("Use {action} to list.")
                });
            }
        }
        sentences.join(" ")
    }

    fn assessment_hint(
        &self,
        lines: &mut Vec<String>,
        scope: VulnerabilityScope,
        open: &Open<'_>,
        options: VulnerabilityTextOptions,
    ) {
        let summary = &self.summary;
        let unknown = summary.unknown_vulnerability_count;
        if let Some(outside) = self
            .undecided_outside_components
            .filter(|outside| unknown > 0 || *outside > 0)
        {
            let text = self.undecided_totals(outside, scope, open, options.syntax);
            if !text.is_empty() {
                lines.push(wrap_indented(&text, options.width));
            }
            return;
        }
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
            "unknown" if unknown > 0 || !summary.coverage_gaps.is_empty() || open.explained() => {
                None
            }
            "unknown" => Some(INCOMPLETE_ASSESSMENT),
            "not_assessed" => Some("no concrete version assessed"),
            status => Some(status),
        };
        if unknown == 0 && uncertainty.is_none() && summary.assessment_status != "unknown" {
            if let Some(text) = self.none_undecided(scope) {
                lines.push(wrap_indented(text, options.width));
            }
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
        checks: &[&VulnerabilityCoverageGap],
        options: VulnerabilityTextOptions,
        links: &mut Links,
    ) -> String {
        let mut lines = vec![bundled::BUNDLED_COMPONENTS_HEADING.into()];
        let mut rows = matches::Rows::new(matches::Findings {
            groups: &self.bundled,
            installed,
            matches: &self.bundled_matches,
            listed: &self.advisories,
            coverage: &self.component_coverage,
            gaps: &self.summary.coverage_gaps,
            checks,
            width: options.width,
        });
        lines.extend(rows.artifacts());
        let mut last_release = None;
        for (component, _) in bundled::by_component(installed) {
            lines.extend(rows.component(component, links));
            if let Some(guidance) = &self.guidance {
                let details = bundled::release_details(
                    guidance,
                    component,
                    &self.package.name,
                    &self.bundled,
                    installed,
                );
                lines.extend(details.lines);
                if details.needs_fix_hint {
                    last_release = Some(lines.len());
                }
            }
        }
        // The hint is about the releases above it, not about later checks.
        if let Some(end) = last_release {
            lines.insert(end, bundled::UPSTREAM_FIX_HINT.into());
        }
        if let Some(guidance) = &self.guidance {
            lines.extend(bundled::guidance_notes(guidance, &self.bundled));
        }
        lines
            .into_iter()
            // Keep each escaped path intact, including embedded spaces.
            .map(|line| {
                if line.trim_start().starts_with("File: ") || visible_width(&line) <= options.width
                {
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
            // The ranges say why the version is not affected, so compact text
            // has all of them too.
            if !affected
                && let Some(display) = &row.affected_version_display
                && !display.ranges.is_empty()
            {
                let all = VulnerabilityTextOptions {
                    verbose: true,
                    ..options
                };
                let prefix = format!("{indent}{:<15} ", "affected");
                let ranges = range_list(&display.ranges, 0, all);
                lines.push(detail_items(&prefix, &ranges, ", ", width));
                let omitted = omitted_ranges(display);
                if omitted > 0 {
                    let column = " ".repeat(prefix.len());
                    lines.push(wrap_words(&omitted_note(omitted), width, &column, &column));
                }
            }
            // Affected rows show their checked fixes above instead.
            if options.verbose
                && !affected
                && let Some(fixes) = &row.fixed_in_versions
                && !fixes.is_empty()
            {
                lines.push(dependency_list("advisory fixes", fixes, width));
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
struct Layout<'a> {
    /// One row: headline with its fix, then the title; ranges and links stay in verbose output.
    row: bool,
    /// Repository check that a verbose report prints once.
    shared_evidence: Option<&'a SharedEvidence>,
}

/// The surface's spelling of verbose output.
pub(crate) fn verbose_flag(syntax: VulnerabilitySyntax) -> &'static str {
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
    checks: &[Option<String>],
    headings: &[Option<String>],
    shared_evidence: Option<&SharedEvidence>,
) -> String {
    let labels: Vec<_> = rows.iter().map(severity_label).collect();
    let label_width = labels.iter().map(String::len).max().unwrap_or_default();
    let layout = Layout {
        row: !options.verbose && rows.len() > FULL_FINDING_LIMIT,
        shared_evidence,
    };
    // Rows without a heading come first, so that none reads as part of a group.
    let heading = |index: usize| headings.get(index).and_then(Option::as_deref);
    let mut groups = upgrades::group_by(rows.iter().zip(labels).enumerate(), |(index, _)| {
        heading(*index)
    });
    groups.sort_by_key(|(heading, _)| heading.is_some());
    let mut render = |(index, (row, label)): (usize, (&VulnerabilityAdvisory, String))| {
        // The heading says what is undecided, so an entry without a check of
        // its own has no reason to print.
        let check = checks
            .get(index)
            .and_then(Option::as_deref)
            .or_else(|| heading(index).map(|_| ""));
        advisory_text(
            links,
            row,
            &label,
            label_width,
            options,
            style,
            &layout,
            check,
        )
    };
    let mut blocks = Vec::new();
    for (heading, own) in groups {
        let mut own: Vec<_> = own.into_iter().map(&mut render).collect();
        if layout.row {
            own = vec![own.join("\n")];
        }
        if let (Some(heading), Some(first)) = (heading, own.first_mut()) {
            *first = format!("{}\n{first}", wrap_prose(heading, options.width));
        }
        blocks.extend(own);
    }
    if let Some(shared) = shared_evidence.and_then(|shared| shared.heading(rows, options.width)) {
        blocks.insert(0, shared);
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
    checks: &[Option<String>],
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
                checks.get(index).and_then(Option::as_deref),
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

/// `check` says why GitHits could not decide the advisory, in place of its
/// assessment reasons.
#[expect(clippy::too_many_arguments)]
fn advisory_text(
    links: &mut Links,
    row: &VulnerabilityAdvisory,
    label: &str,
    label_width: usize,
    options: VulnerabilityTextOptions,
    style: AdvisoryStyle,
    layout: &Layout,
    check: Option<&str>,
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
    } else if concise && !options.verbose && !row.aliases.is_empty() {
        // Verbose text has a row for them.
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
    let reasons = check.map_or_else(
        || {
            row.assessment_reasons
                .iter()
                .filter_map(|r| assessment_reason(r))
                .collect::<Vec<_>>()
                .join("; ")
        },
        str::to_owned,
    );
    let unexplained = assessment == "unknown"
        && !row.assessment_reasons.is_empty()
        && reasons.is_empty()
        && notice.is_none()
        && style != AdvisoryStyle::Related;
    if check != Some("") && (incomplete || unexplained) {
        let message = if reasons.is_empty() {
            INCOMPLETE_ASSESSMENT
        } else {
            &reasons
        };
        lines.push(wrap_words(
            &if check.is_some() {
                message.to_owned()
            } else {
                format!("{message}.")
            },
            options.width,
            "    ",
            "    ",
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
        detail_list(
            &mut lines,
            "affected",
            range_list(&ranges.ranges, omitted_ranges(ranges), options),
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
    }
    let explained = Explained {
        analysis: row.analysis.as_ref(),
        publications: &row.advisory_publications,
    };
    lines.extend(explained.lines(options.verbose, prefix, options.width));
    if options.verbose
        && let Some(checks) = &row.evidence
    {
        // Sources can report the same check twice; print each distinct row once.
        // The key is the full rendering, so hoisting never merges distinct rows.
        let mut printed = BTreeSet::new();
        for e in &checks.entries {
            if printed.insert(evidence_lines(e, options.width, None)) {
                lines.extend(evidence_lines(e, options.width, layout.shared_evidence));
            }
        }
        if checks.truncated {
            lines.push("    Further evidence checks omitted by the source.".into());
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

/// The repository context most evidence rows of a verbose report share, printed
/// once above its first list that has it, with their usual evaluation time. Rows
/// that share it point back to it and name only another time; other contexts stay
/// on their rows, and rows without one carry no pointer.
pub(super) struct SharedEvidence {
    context: Vec<String>,
    evaluated: Option<String>,
    printed: Cell<bool>,
}

impl SharedEvidence {
    fn new<'a>(rows: impl IntoIterator<Item = &'a VulnerabilityAdvisory>) -> Option<Self> {
        let checks = rows
            .into_iter()
            .filter_map(|row| row.evidence.as_ref())
            .flat_map(|checks| &checks.entries)
            .map(|check| (evidence_context(check), check))
            // Only a repository location is worth hoisting.
            .filter(|(context, _)| {
                context
                    .first()
                    .is_some_and(|line| line.starts_with("Repository: "))
            });
        let mut contexts = upgrades::group_by(checks, |(context, _)| context.clone());
        contexts.sort_by_key(|(_, same)| Reverse(same.len()));
        let (context, same) = contexts.into_iter().next()?;
        if same.len() < 2 {
            return None;
        }
        let times = same
            .iter()
            .map(|(_, check)| check.evaluated_at.as_deref().map(clock));
        let mut times = upgrades::group_by(times, Clone::clone);
        times.sort_by_key(|(_, same)| Reverse(same.len()));
        Some(Self {
            context,
            evaluated: times.swap_remove(0).0,
            printed: Cell::new(false),
        })
    }

    fn has(&self, check: &githits_api::VulnerabilityOriginalCheck) -> bool {
        evidence_context(check) == self.context
    }

    /// The check itself, for the first list that refers to it.
    fn heading(&self, rows: &[VulnerabilityAdvisory], width: usize) -> Option<String> {
        let mut checks = rows
            .iter()
            .filter_map(|row| row.evidence.as_ref())
            .flat_map(|checks| &checks.entries);
        if self.printed.get() || !checks.any(|check| self.has(check)) {
            return None;
        }
        self.printed.set(true);
        let evaluated = self
            .evaluated
            .iter()
            .map(|time| format!("Evaluated: {time}"));
        let lines = self.context.iter().cloned().chain(evaluated);
        Some(
            std::iter::once("Repository check referenced below:".to_owned())
                .chain(lines.map(|line| wrap_words(&line, width, "  ", "    ")))
                .collect::<Vec<_>>()
                .join("\n"),
        )
    }
}

fn evidence_lines(
    e: &githits_api::VulnerabilityOriginalCheck,
    width: usize,
    shared: Option<&SharedEvidence>,
) -> Vec<String> {
    let human = |s: &str| {
        if s == "non_affecting" {
            "non-affecting".to_owned()
        } else {
            s.replace('_', " ")
        }
    };
    let shared = shared.filter(|shared| shared.has(e));
    let mut lines = Vec::new();
    // A wrapped row continues under its label.
    let wrapped = |prefix: &str, value: &str| {
        let indent = &prefix[..prefix.len() - prefix.trim_start().len()];
        wrap_words(value, width, prefix, indent)
    };
    let mut push = |prefix: &str, value: &str| lines.push(wrapped(prefix, value));
    push(
        "    Evidence:",
        &format!(
            "{} | {} | {} | {}{}{}",
            human(&e.kind),
            human(&e.relationship),
            e.advisory_id,
            human(&e.assessment_status),
            if e.complete { "" } else { "; incomplete" },
            if shared.is_some() {
                " | repository check above"
            } else {
                ""
            }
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
    // A reference stays whole, so that it pastes as one line.
    lines.extend(
        e.supporting_references
            .iter()
            .map(|reference| format!("      Reference: {}", sanitize(reference))),
    );
    let mut push = |prefix: &str, value: &str| lines.push(wrapped(prefix, value));
    if shared.is_none() {
        for line in &evidence_context(e) {
            push("      ", line);
        }
    }
    let evaluated = e.evaluated_at.as_deref().map(clock);
    if let Some(time) = evaluated
        && shared.is_none_or(|shared| shared.evaluated.as_ref() != Some(&time))
    {
        push("      Evaluated:", &time);
    }
    if let Some(time) = &e.withdrawn_at {
        push("      Source withdrawn:", &clock(time));
    }
    if e.source_content_changed == Some(true) {
        push("      ", "Source content changed since assessment.");
    }
    lines
}

/// How many ranges the service left out.
fn omitted_ranges(display: &VulnerabilityRangeDisplay) -> u64 {
    if display.truncated {
        display
            .total_count
            .saturating_sub(display.ranges.len() as u64)
    } else {
        0
    }
}

fn omitted_note(count: u64) -> String {
    let noun = plural(count, "range", "ranges");
    format!("... (+{count} {noun} omitted by service)")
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
        (0, _) => omitted_note(backend_hidden),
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

/// Notices for a target advisory: the source disagreements that tell the
/// reader to check the sources before choosing this release.
pub(crate) fn target_advisory_notice(reasons: &[String]) -> Option<String> {
    let conflict = reasons
        .iter()
        .any(|reason| reason.eq_ignore_ascii_case("SOURCE_CONFLICT"))
        .then(|| assessment_reason("SOURCE_CONFLICT").map(|text| format!("{text}.")))
        .flatten();
    let notices = [reviewed_fix_notice(reasons).map(str::to_owned), conflict]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    (!notices.is_empty()).then(|| notices.join(" "))
}

/// A report reason. Listed gaps state why shipped-code checks are incomplete,
/// including a remainder gap for checks beyond the backend's display limit, so
/// the summary reason is not repeated above them. A reason about one advisory
/// is left to the check that names the advisory: "Version could not be
/// evaluated" is wrong for a release with other advisories confirmed.
pub(crate) fn report_assessment_reason(
    reason: &str,
    gaps: &[VulnerabilityCoverageGap],
    rows: &[VulnerabilityComponentCoverage],
) -> Option<&'static str> {
    if reason.eq_ignore_ascii_case("SHIPPED_COMPONENTS_INCOMPLETE")
        && !(gaps.is_empty() && rows.is_empty())
    {
        return None;
    }
    let one_advisory = ["INVALID_VERSION", "RELATED_APPLICABILITY_UNPROVED"]
        .iter()
        .any(|own| reason.eq_ignore_ascii_case(own));
    if one_advisory && !gaps.iter().all(is_release_check) {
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
        "SOURCE_CONFLICT" => {
            "Independent sources disagree about whether this release is affected. Check the sources before choosing a fix"
        }
        "PACKAGE_REVIEW_UNPROVED" => {
            "The reviewed advisory could not be verified against the maintainer's repository and revision"
        }
        "PACKAGE_PATCH_SPELLING_UNPROVED" => {
            "The advisory's prerelease fix version could not be matched to a published version, so it is not recommended yet"
        }
        "SHIPPED_COMPONENTS_INCOMPLETE" => "Bundled-component checks are incomplete",
        "CVE_ENVIRONMENT_UNPROVED" => "The environment required by the CVE could not be verified",
        "FIX_CATALOGUE_UNAVAILABLE" => "The fix catalogue is unavailable",
        "INVALID_RANGE" => "Advisory range could not be evaluated",
        "MISSING_RANGES" => "Advisory has no affected ranges",
        _ => return None,
    })
}

/// A reason or a note, which continues under its text rather than its count.
fn is_reason(line: &str) -> bool {
    let Some((label, _)) = line.trim_start().split_once(": ") else {
        return false;
    };
    let count = label.strip_suffix(", still being checked").unwrap_or(label);
    let scope = label
        .strip_prefix("Also (")
        .and_then(|scope| scope.strip_suffix(')'));
    label == "Also"
        || scope.is_some_and(|scope| !scope.contains(')'))
        || (!count.is_empty() && count.bytes().all(|byte| byte.is_ascii_digit()))
}

/// Rows of prose, each on its own line.
fn wrap_upstream(lines: &[String], width: usize) -> String {
    let lines = lines.iter().map(|line| wrap_terminal_prose(line, width));
    lines.collect::<Vec<_>>().join("\n")
}

/// Lines of a section, wrapped at their own indent. Command and file rows stay
/// whole.
pub(super) fn wrap_lines(lines: &[String], width: usize) -> String {
    lines
        .iter()
        .map(|line| {
            if line.trim_start().starts_with("File: ") {
                return sanitize(line);
            }
            keep_lookup_whole(line, |line| {
                let prefix = &line[..line.len() - line.trim_start().len()];
                let more = if is_reason(line) { "  " } else { "" };
                wrap_words(line, width, prefix, &format!("{prefix}{more}"))
            })
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Advisories that are not proven to apply to the package, for single reports
/// and batches.
pub(super) fn related_section(
    links: &mut Links,
    rows: &[VulnerabilityAdvisory],
    checks: &Listed,
    options: VulnerabilityTextOptions,
    evidence: Option<&SharedEvidence>,
) -> Vec<String> {
    let mut section = vec![wrap_prose(
        "Related vulnerabilities (package applicability unproved)",
        options.width,
    )];
    section.extend(shared_reasons(checks, options.width));
    if !rows.is_empty() {
        let style = AdvisoryStyle::Related;
        section.push(advisory_list(
            links,
            rows,
            options,
            style,
            &checks.reasons,
            &[],
            evidence,
        ));
    }
    section
}

/// The reasons that several related advisories share, above their list.
fn shared_reasons(related: &Listed, width: usize) -> Vec<String> {
    let mut lines = Vec::new();
    for (reason, ids) in &related.shared {
        lines.push(wrap_words(reason, width, "  ", "  "));
        if !ids.is_empty() {
            let ids: Vec<_> = ids.iter().map(String::as_str).collect();
            lines.push(wrap_indented(&id_line(&ids, "    "), width));
        }
        lines.push(String::new());
    }
    lines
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
            if !is_labelled_url(&line, word) && line.width() + 1 + word.width() > width {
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
    if is_command_row(line) {
        sanitize(line)
    } else {
        wrap(line)
    }
}

/// A separate row keeps the command whole; it names every ID.
pub(super) fn lookup_line(ids: &[&str], lookup: bool, indent: &str) -> Vec<String> {
    if !lookup || ids.is_empty() {
        return Vec::new();
    }
    vec![format!("{indent}Details: {}", advisory_lookup_command(ids))]
}

/// The first whole minute at which a retry can help.
pub(super) fn retry_minute(value: &str) -> Option<String> {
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
    let utc = if utc.second() != 0 || fractional {
        utc.saturating_add(time::Duration::minutes(1))
    } else {
        utc
    };
    Some(format!(
        "{} {:02}:{:02} UTC",
        utc.date(),
        utc.hour(),
        utc.minute()
    ))
}

/// The backend's reason for an undecided upgrade, its next step, and when to
/// read the result again.
pub(super) fn open_reason(reason: &VulnerabilityUpgradeReason) -> String {
    let retry = reason.retry_at.as_deref().map(|at| match retry_minute(at) {
        Some(at) => format!("Read again after {at}."),
        None => "GitHits is still checking; read again later.".into(),
    });
    [prose(&reason.summary), prose(&reason.next_step)]
        .into_iter()
        .chain(retry)
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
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
    use super::super::coverage::tests::gap;
    use super::*;

    #[test]
    fn a_link_stays_beside_its_label() {
        let url = "https://example.test/a/long/path/to/an/advisory";
        assert_eq!(
            super::wrap_words(
                &format!("[1] GitHub, OSV: {url} (withdrawn)"),
                20,
                "  ",
                "    "
            ),
            format!("  [1] GitHub, OSV: {url}\n    (withdrawn)")
        );
        assert_eq!(
            super::wrap_words(&format!("Read more about it at {url}"), 22, "", ""),
            format!("Read more about it at\n{url}")
        );
        // A label that wraps keeps the link on its last line.
        assert_eq!(
            super::wrap_words(
                &format!("CVE-1 (GitHub), CVE-2 (OSV) - {url}"),
                20,
                "",
                "  "
            ),
            format!("CVE-1 (GitHub),\n  CVE-2 (OSV) - {url}")
        );
    }

    #[test]
    fn lookup_keeps_the_separator_for_a_leading_dash_id() {
        assert_eq!(
            lookup_line(&["-GHSA-dash", "CVE-1"], true, "  "),
            ["  Details: githits vulns -- -GHSA-dash CVE-1"]
        );
    }

    /// Mirrors the TypeScript test: any listed gap, including a display-limit
    /// remainder, replaces the summary reason.
    #[test]
    fn listed_gaps_replace_the_shipped_summary_reason() {
        let reason = "shipped_components_incomplete";
        let shipped = gap("diverged_git_fix_boundary", "m", "s", Some("CVE-1"));
        assert_eq!(report_assessment_reason(reason, &[shipped], &[]), None);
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
        assert_eq!(report_assessment_reason(reason, &gaps, &[]), None);
        assert_eq!(
            report_assessment_reason(reason, &[], &[]),
            Some("Bundled-component checks are incomplete")
        );
    }

    /// Mirrors the TypeScript wording table.
    #[test]
    fn source_conflict_tells_the_reader_to_check_the_sources() {
        for reason in ["SOURCE_CONFLICT", "source_conflict"] {
            assert_eq!(
                assessment_reason(reason),
                Some(
                    "Independent sources disagree about whether this release is affected. Check the sources before choosing a fix"
                )
            );
        }
    }

    /// Mirrors the TypeScript wording table for the package verdict reasons.
    #[test]
    fn package_verdict_reasons_say_what_could_not_be_verified() {
        for (reason, text) in [
            (
                "PACKAGE_REVIEW_UNPROVED",
                "The reviewed advisory could not be verified against the maintainer's repository and revision",
            ),
            (
                "package_patch_spelling_unproved",
                "The advisory's prerelease fix version could not be matched to a published version, so it is not recommended yet",
            ),
        ] {
            assert_eq!(assessment_reason(reason), Some(text));
        }
    }

    /// Mirrors the TypeScript target notice: each disagreement once, in order.
    #[test]
    fn a_target_notice_names_each_source_disagreement() {
        let reasons = |codes: &[&str]| codes.iter().map(|c| (*c).to_owned()).collect::<Vec<_>>();
        let conflict = "Independent sources disagree about whether this release is affected. Check the sources before choosing a fix.";
        assert_eq!(
            target_advisory_notice(&reasons(&["source_conflict"])).as_deref(),
            Some(conflict)
        );
        assert_eq!(
            target_advisory_notice(&reasons(&["REVIEWED_FIX_DISAGREEMENT", "SOURCE_CONFLICT"])),
            Some(format!("{REVIEWED_FIX} {conflict}"))
        );
        assert_eq!(target_advisory_notice(&reasons(&["FUTURE_REASON"])), None);
    }

    #[test]
    fn a_wrapped_reason_continues_under_its_text() {
        let lines = [
            "    12, still being checked: No release tag matches the commit",
            "    Also (any platform, stopped): No release tag matches it",
            "    Check: the release notes for the affected versions first",
            "    File: package/a deliberately long path/with spaces/lib.so",
        ]
        .map(str::to_owned);
        assert_eq!(
            wrap_lines(&lines, 40),
            concat!(
                "    12, still being checked: No release\n",
                "      tag matches the commit\n",
                "    Also (any platform, stopped): No\n",
                "      release tag matches it\n",
                "    Check: the release notes for the\n",
                "    affected versions first\n",
                "    File: package/a deliberately long path/with spaces/lib.so",
            )
        );
    }

    /// A reason about one advisory is wrong for a release with others confirmed.
    #[test]
    fn a_reason_about_one_advisory_is_left_to_its_check() {
        let gap = |id| gap("invalid_range", "Unusable.", "Check it.", id);
        for reason in ["INVALID_VERSION", "RELATED_APPLICABILITY_UNPROVED"] {
            assert_eq!(
                report_assessment_reason(reason, &[gap(Some("A"))], &[]),
                None
            );
            assert_eq!(
                report_assessment_reason(reason, &[gap(None)], &[]),
                assessment_reason(reason)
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
        }
    }
}

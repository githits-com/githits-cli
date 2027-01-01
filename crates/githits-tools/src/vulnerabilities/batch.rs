use super::batch_pages::Pages;
use super::coverage::{Known, Open, coverage_gaps};
use super::coverage_json::{self, Codes};
use super::coverage_text::Release;
use super::{
    VulnerabilitySyntax, VulnerabilityTextOptions, malformed,
    outcome::{
        AFFECTED_VERSION, NONE_CONFIRMED, NONE_KNOWN, affected_outcome, bundled_total,
        package_spread, unchecked_package,
    },
    platforms::At,
    project::{add_analysis, guidance_json, path_details_json},
    text::{
        Titles, advisory_sources, batch_advisory_blocks, compact_section, disputed_lead,
        keep_lookup_whole, prose, related_section, upgrade_review_action, verbose_flag, wrap_lines,
    },
    upgrade_coverage,
    upgrade_paths::Paths,
    upgrades::{self, Installed},
    upstream::{self, Excerpts},
};
use crate::format::sanitize;
use crate::publications::{Links, primary};
use crate::{Format, Target, ToolError, has_retry_guidance, wrap_terminal_prose};
use githits_api::{
    VulnerabilityAdvisory, VulnerabilityApi, VulnerabilityAssessment, VulnerabilityBatchApi,
    VulnerabilityComponentCoverage, VulnerabilityFinding, VulnerabilityGroup,
    VulnerabilityPlatformGroup, VulnerabilityProblem, VulnerabilityPublication,
    VulnerabilityResult, VulnerabilityTarget,
};
use serde_json::{Value, json};

pub struct VulnerabilityBatchQuery<'a> {
    specs: &'a [String],
    targets: Vec<VulnerabilityTarget>,
}

pub struct VulnerabilityBatchOutcome<'a> {
    items: Vec<BatchItem<'a>>,
}

struct BatchItem<'a> {
    spec: &'a str,
    package_name: String,
    result: VulnerabilityResult,
    pages: Pages,
}

impl<'a> VulnerabilityBatchQuery<'a> {
    pub fn prepare(specs: &'a [String]) -> Result<Self, ToolError> {
        if !(1..=30).contains(&specs.len()) {
            return Err(ToolError::argument(
                "Vulnerability batches accept 1 to 30 targets.",
            ));
        }
        let targets = specs
            .iter()
            .map(|spec| {
                let missing_version = || {
                    ToolError::argument(format!(
                        "Expected registry:name@version with an exact version for '{spec}'."
                    ))
                };
                // The shared optional-version parser suggests dropping a trailing @.
                if spec.trim_end().ends_with('@') {
                    return Err(missing_version());
                }
                let Target {
                    registry,
                    name,
                    version,
                } = Target::parse(spec)?;
                // The exact endpoint rejects ranges per position. Rejecting a selector
                // here would discard valid siblings and duplicate registry rules.
                let version = version.ok_or_else(missing_version)?;
                Ok(VulnerabilityTarget {
                    registry,
                    name,
                    version,
                })
            })
            .collect::<Result<_, ToolError>>()?;
        Ok(Self { specs, targets })
    }

    /// Compact JSON leaves out the comparison of each upgrade per platform. Only
    /// compact text groups the open checks by component.
    pub async fn run(
        self,
        api: &(impl VulnerabilityBatchApi + VulnerabilityApi),
        format: Format,
        verbose: bool,
    ) -> Result<VulnerabilityBatchOutcome<'a>, ToolError> {
        // Compact text gives the result of each upgrade and how many advisories
        // are undecided, not the checks behind them.
        let checks = format == Format::Json || verbose;
        let mut fields = vec![
            VulnerabilityGroup::UpgradePathDetails,
            if checks {
                VulnerabilityGroup::UpgradeGuidance
            } else {
                VulnerabilityGroup::UpgradeGuidanceCompact
            },
            VulnerabilityGroup::Bundled,
        ];
        // Only PyPI releases ship several wheels.
        if (format == Format::Text || verbose)
            && self.targets.iter().any(|target| target.registry == "pypi")
        {
            fields.push(VulnerabilityGroup::UpgradeProfiles);
        }
        if checks {
            fields.extend([
                VulnerabilityGroup::UpgradeCoverage,
                VulnerabilityGroup::Components,
                VulnerabilityGroup::ComponentDetails,
            ]);
        } else {
            fields.push(VulnerabilityGroup::ComponentShortMessages);
        }
        fields.push(if format == Format::Json && verbose {
            VulnerabilityGroup::AnalysisClaims
        } else {
            VulnerabilityGroup::Analysis
        });
        if self.targets.iter().any(|target| target.registry == "vcpkg") {
            fields.push(VulnerabilityGroup::UpstreamAdvisories);
        }
        // Compact text lists bundled advisories by ID, so it needs no title.
        let own_only = (format == Format::Text && !verbose).then_some(false);
        if format == Format::Text {
            fields.extend([VulnerabilityGroup::Advisories, VulnerabilityGroup::Related]);
        }
        let mut results = api
            .package_vulnerabilities_batch(&self.targets, &fields, own_only)
            .await
            .map_err(ToolError::from_batch_api)?;
        if results.len() != self.specs.len() {
            return Err(malformed());
        }
        for result in &mut results {
            let failed = result
                .as_ref()
                .ok()
                .and_then(|own| upstream::problem(&own.facet_errors));
            if let Some(problem) = failed {
                *result = Err(problem);
            }
        }
        for assessment in results.iter_mut().flatten() {
            for analysis in assessment.findings.iter().flat_map(|row| &row.analysis) {
                super::analysis::check(analysis)?;
            }
            if format == Format::Text {
                super::coverage::beside_reasons(&mut assessment.coverage_gaps);
                if let Some(guidance) = &mut assessment.upgrade_guidance {
                    super::coverage::upgrades_beside_reasons(guidance);
                }
            }
            // The REST response retains uppercase GraphQL reason names.
            for reason in &mut assessment.assessment_reasons {
                reason.make_ascii_lowercase();
            }
            let mut affected = 0;
            let mut unknown = 0;
            for finding in &assessment.findings {
                match finding.assessment_status.as_str() {
                    "affected" => affected += 1,
                    "unknown" => unknown += 1,
                    _ => return Err(malformed()),
                }
            }
            if affected != assessment.affected_vulnerability_count
                || unknown != assessment.unknown_vulnerability_count
            {
                return Err(malformed());
            }
        }
        let pages = self.targets.iter().zip(&mut results);
        let pages = pages.map(async |(target, result)| match result {
            Ok(assessment) if format == Format::Text => {
                Pages::load(api, target, assessment, own_only).await
            }
            _ => Ok(Pages::default()),
        });
        let pages = futures_util::future::try_join_all(pages)
            .await
            .map_err(ToolError::from_batch_api)?;
        Ok(VulnerabilityBatchOutcome {
            items: self
                .specs
                .iter()
                .zip(self.targets)
                .zip(results.into_iter().zip(pages))
                .map(|((spec, target), (result, pages))| BatchItem {
                    spec,
                    package_name: target.name,
                    result,
                    pages,
                })
                .collect(),
        })
    }
}

impl VulnerabilityBatchOutcome<'_> {
    /// MCP exposes the same lookup codes as the TypeScript service mapper.
    pub fn for_mcp(mut self) -> Self {
        for item in &mut self.items {
            if let Err(problem) = &mut item.result {
                let code = match problem.code.as_str() {
                    "PACKAGE_NOT_FOUND" | "NOT_FOUND" => "NOT_FOUND",
                    "VALIDATION_ERROR" | "UNSUPPORTED_REGISTRY" => "INVALID_ARGUMENT",
                    "VERSION_NOT_FOUND" | "TIMEOUT" | "RATE_LIMITED" => continue,
                    _ => "BACKEND_ERROR",
                };
                if code != problem.code {
                    problem
                        .details
                        .insert("apiCode".into(), json!(problem.code));
                    problem.code = code.into();
                }
            }
        }
        self
    }

    /// How many targets are affected, then how many results are incomplete.
    fn summary(&self) -> String {
        let total = self.items.len();
        let failed = self.failed();
        if failed == total {
            return format!("Vulnerability assessments incomplete: all {total} lookups failed.");
        }
        let (mut affected, mut clear, mut unchecked, mut unconfirmed, mut incomplete) =
            (0, 0, 0, 0, 0);
        for assessment in self
            .items
            .iter()
            .filter_map(|item| item.result.as_ref().ok())
        {
            let complete = is_complete(assessment);
            incomplete += usize::from(!complete);
            let status = assessment.assessment_status.as_str();
            let outcome = if status == "affected"
                || assessment.affected_vulnerability_count > 0
                || !assessment.platform_groups.is_empty()
            {
                &mut affected
            // A complete assessment does not cover what is open for a component.
            } else if complete
                && assessment
                    .component_coverage
                    .iter()
                    .all(|row| row.unresolved_advisory_count == 0)
            {
                &mut clear
            } else if matches!(status, "unsupported" | "not_assessed") {
                &mut unchecked
            } else {
                &mut unconfirmed
            };
            *outcome += 1;
        }
        let mut outcomes = vec![format!(
            "Vulnerabilities: {affected} of {total} {} affected",
            if total == 1 { "target" } else { "targets" }
        )];
        for (count, label) in [
            (clear, "with no known advisories"),
            (unconfirmed, "with none confirmed"),
            (unchecked, "not checked"),
        ] {
            if count > 0 {
                outcomes.push(format!("{count} {label}"));
            }
        }
        let mut summary = outcomes.join(", ");
        for (count, one, many, state) in [
            (incomplete, "assessment", "assessments", "incomplete"),
            (failed, "lookup", "lookups", "failed"),
        ] {
            if count > 0 {
                let noun = if count == 1 { one } else { many };
                summary.push_str(&format!("; {count} {noun} {state}"));
            }
        }
        format!("{summary}.")
    }

    pub fn failed(&self) -> usize {
        self.items
            .iter()
            .filter(|item| item.result.is_err())
            .count()
    }

    pub fn json(&self, verbose: bool, retry: impl Fn(&str) -> String) -> Value {
        let results: Vec<_> = self
            .items
            .iter()
            .map(
                |BatchItem {
                     spec: target,
                     result,
                     ..
                 }| match result {
                    Ok(assessment) => {
                        let mut row = json!({"target": target, "assessment": assessment});
                        for (index, finding) in assessment.findings.iter().enumerate() {
                            if let Some(score) = finding.severity_score {
                                row["assessment"]["findings"][index]["severityScore"] =
                                    crate::format::json_score(score);
                            }
                            add_analysis(
                                &mut row["assessment"]["findings"][index],
                                finding.analysis.as_ref(),
                                !verbose,
                            );
                        }
                        if let Some(error) = super::analysis::failed(&assessment.facet_errors) {
                            row["assessment"]["analysisError"] = super::analysis::error_json(error);
                        }
                        row["assessment"]["upgradePathDetails"] =
                            path_details_json(&assessment.upgrade_path_details);
                        row["assessment"]["bundledAdvisoryGroups"] =
                            assessment.platform_groups.iter().map(group_json).collect();
                        row["assessment"]["coverageGaps"] =
                            coverage_json::gaps(&assessment.coverage_gaps, Codes::Plain);
                        row["assessment"]["componentCoverage"] =
                            coverage_json::rows(&assessment.component_coverage, Codes::Plain);
                        if let Some(guidance) = &assessment.upgrade_guidance {
                            let mut projected = guidance_json(guidance, Codes::Plain);
                            // The batch response has no artifacts, and its JSON leaves
                            // upstream releases to the single report.
                            projected
                                .as_object_mut()
                                .unwrap()
                                .remove("upstreamReleases");
                            for candidate in projected["candidates"].as_array_mut().unwrap() {
                                let candidate = candidate.as_object_mut().unwrap();
                                candidate.remove("artifactPath");
                                candidate.remove("artifactDigest");
                            }
                            row["assessment"]["bundledUpgradeGuidance"] = projected;
                        }
                        if let Some(data) =
                            crate::format::lifecycle_json(assessment.lifecycle.as_ref(), verbose)
                        {
                            row["assessment"]["lifecycle"] = data;
                        }
                        row
                    }
                    Err(error) => {
                        let details = version_error(target, error, &retry)
                            .and_then(|error| error.details)
                            .unwrap_or_else(|| Value::Object(error.details.clone()));
                        json!({
                            "target": target,
                            "error": error.detail,
                            "code": error.code,
                            "retryable": error.retryable.unwrap_or(false),
                            "details": details,
                        })
                    }
                },
            )
            .collect();
        json!({"results":results})
    }

    pub fn text(
        &self,
        mut options: VulnerabilityTextOptions,
        retry: impl Fn(&str) -> String,
    ) -> String {
        options.width = if options.width == 0 {
            80
        } else {
            options.width.max(20)
        };
        let wrap = |line: &str| wrap_terminal_prose(line, options.width);
        let mut output = vec![wrap(&self.summary())];
        // One numbered sources section for the batch, as in single reports.
        let mut links = Links::default();
        let mut excerpts = Excerpts::new();
        for (
            index,
            BatchItem {
                spec: target,
                package_name,
                result,
                pages,
            },
        ) in self.items.iter().enumerate()
        {
            output.push(String::new());
            output.push(wrap(&format!("[{}] {target}", index + 1)));
            let assessment = match result {
                Err(error) => {
                    let body_width = body_width(options);
                    let text = if let Some(recovery) = version_error(target, error, &retry) {
                        recovery.text(body_width, None)
                    } else {
                        let mut text = wrap_terminal_prose(
                            &format!("Error ({}): {}", error.code, error.detail),
                            body_width,
                        );
                        if error.retryable == Some(true) && !has_retry_guidance(&error.detail) {
                            text.push_str("\nTry again.");
                        }
                        text
                    };
                    output.extend(indent(&text));
                    continue;
                }
                Ok(assessment) => assessment,
            };
            output.extend(target_body(
                &mut links,
                (!options.verbose).then_some((&mut excerpts, index + 1)),
                target,
                package_name,
                assessment,
                pages,
                options,
            ));
        }
        if let Some(sources) = advisory_sources(&links, options.width) {
            output.push(String::new());
            output.push(sources);
        }
        output.join("\n")
    }
}

const BATCH_INDENT: &str = "  ";

/// One target's body: indented prose, then the shared advisory blocks, then guidance.
fn target_body(
    links: &mut Links,
    excerpts: Option<(&mut Excerpts, usize)>,
    target: &str,
    package_name: &str,
    assessment: &VulnerabilityAssessment,
    pages: &Pages,
    options: VulnerabilityTextOptions,
) -> Vec<String> {
    let body_width = body_width(options);
    let wrap = |line: &str| keep_lookup_whole(line, |line| wrap_terminal_prose(line, body_width));
    let mut lines = Vec::new();
    let notice = super::reviewed_fix_notice(&assessment.assessment_reasons);
    let disputed = |finding: &VulnerabilityFinding| {
        notice.is_some()
            && finding.assessment_status == "affected"
            && assessment
                .version
                .as_ref()
                .is_some_and(|version| finding.fixed_in_versions.contains(version))
    };
    let requested = target.rsplit_once('@').map(|(_, version)| version.trim());
    match assessment.version.as_deref() {
        Some(version) if Some(version) != requested => {
            lines.push(format!("Inspected version: {version}"));
        }
        None => lines.push("Inspected version unconfirmed.".into()),
        _ => {}
    }
    let rows: Vec<_> = assessment
        .findings
        .iter()
        .map(|finding| {
            let own = pages.affected.entries.iter();
            let own = own.filter(|row| row.osv_id == finding.osv_id);
            VulnerabilityAdvisory {
                matched_affected_version_ranges: own
                    .flat_map(|row| row.matched_affected_version_ranges.clone())
                    .collect(),
                ..batch_advisory(finding, disputed(finding))
            }
        })
        .collect();
    let installed: Vec<_> = assessment
        .platform_groups
        .iter()
        .map(Installed::from)
        .collect();
    let guidance = assessment.upgrade_guidance.as_ref();
    let direct = assessment.affected_vulnerability_count;
    let upgrade = upgrades::outcome(
        package_name,
        &installed,
        guidance,
        direct > 0,
        &assessment.upgrade_paths,
    );
    let stated = upgrade
        .as_ref()
        .map_or_else(Vec::new, |upgrade| upgrade.stated(guidance));
    let paths = Paths {
        versions: &assessment.upgrade_paths,
        details: &assessment.upgrade_path_details,
    };
    let upgrades = [
        upgrade.as_ref().map(|upgrade| upgrade.sentence.clone()),
        paths
            .sentence(&stated, direct, !installed.is_empty())
            .filter(|_| assessment.version.is_some()),
        paths.unpublished(),
    ];
    let coverage = &assessment.component_coverage;
    // The line above the affected components names their unchecked patches.
    let patches_stated =
        |row: &VulnerabilityComponentCoverage| installed.iter().any(|group| group.same_place(row));
    let open = open_checks(
        assessment,
        pages,
        &installed,
        target,
        &patches_stated,
        options,
    );
    lines.extend(opening(
        assessment,
        &rows,
        &installed,
        &open,
        upgrades
            .iter()
            .flatten()
            .flat_map(|text| text.split('\n'))
            .map(str::to_owned),
    ));
    if options.verbose && super::analysis::failed(&assessment.facet_errors).is_some() {
        lines.push(super::analysis::UNREAD.into());
    }
    let notices = crate::format::lifecycle::release_sections(
        assessment.lifecycle.as_ref(),
        assessment.version.as_deref().unwrap_or_default(),
        body_width,
        options.verbose,
        false,
        verbose_flag(options.syntax),
    );
    let summary_end = lines.len();
    let upstream = upstream::lines(assessment.upstream_advisories.as_ref(), excerpts);
    lines.extend(upstream);
    if options.verbose || assessment.coverage_gaps.is_empty() {
        let reasons = assessment
            .assessment_reasons
            .iter()
            .filter_map(|reason| {
                super::text::report_assessment_reason(reason, &assessment.coverage_gaps, coverage)
            })
            .collect::<Vec<_>>();
        // Some line has to say what the missing part of an incomplete result is.
        if !is_complete(assessment)
            && assessment.version.is_some()
            && !matches!(
                assessment.assessment_status.as_str(),
                "unsupported" | "not_assessed"
            )
            && assessment.unknown_vulnerability_count == 0
            && assessment
                .findings
                .iter()
                .all(|finding| finding.assessment_complete)
            && notice.is_none()
            && reasons.is_empty()
            && assessment.coverage_gaps.is_empty()
            && !open.explained()
        {
            lines.push(format!("{}.", super::INCOMPLETE_ASSESSMENT));
        }
        lines.extend(reasons.into_iter().map(|reason| format!("{reason}.")));
    }
    let lookup = options.syntax == VulnerabilitySyntax::Cli;
    let mut head = lines.iter().map(|line| wrap(line)).collect::<Vec<_>>();
    if notice.is_some() && !assessment.findings.iter().any(disputed) {
        let inspected = match (target.rsplit_once('@'), assessment.version.as_ref()) {
            (Some((name, _)), Some(version)) => format!("{name}@{version}"),
            _ => target.to_string(),
        };
        head.insert(
            summary_end,
            super::reviewed_fix_pointer(&inspected, options.syntax, body_width),
        );
    }
    if let Some(count) = assessment
        .non_affecting_disagreement_count
        .filter(|count| *count > 0)
    {
        let name = target.rsplit_once('@').map_or(target, |(name, _)| name);
        let version = assessment.version.as_deref().or(requested);
        let pin = version.map_or_else(|| target.into(), |version| format!("{name}@{version}"));
        let option = match options.syntax {
            VulnerabilitySyntax::Cli => "--scope disputed",
            VulnerabilitySyntax::Mcp => "advisory_scope=\"disputed\"",
        };
        let call = super::report_call(&pin, options.syntax);
        let lead = format!("{}:", disputed_lead(count, version));
        head.insert(
            summary_end,
            format!("{}\n{} {option}", wrap(&lead), sanitize(&call)),
        );
    }
    if !notices.is_empty() {
        let separator = if head.len() > summary_end { "\n" } else { "" };
        head.insert(
            summary_end,
            wrap(&format!("\n{}{separator}", notices.join("\n\n"))),
        );
    }
    let listed = batch_advisory_blocks(links, &rows, options, &open.findings);
    // Rows are located by ID; full blocks also name a source without a publication.
    let findings: Vec<String> = if listed.rows {
        vec![
            listed
                .blocks
                .into_iter()
                .map(|(_, block)| block)
                .collect::<Vec<_>>()
                .join("\n"),
        ]
    } else {
        listed
            .blocks
            .into_iter()
            .map(|(index, block)| {
                let row = &rows[index];
                // The shared block cites every publication; the source URL covers the rest.
                if primary(&row.osv_id, &row.advisory_publications).is_some() {
                    block
                } else {
                    let url = &assessment.findings[index].source_url;
                    format!("{block}\n    {}", sanitize(url))
                }
            })
            .collect()
    };
    let review = upgrade.as_ref().and_then(|upgrade| upgrade.review_target);
    let affected = assessment
        .findings
        .iter()
        .any(|finding| finding.assessment_status == "affected");
    let mut body: Vec<String> = head.iter().flat_map(|text| indent(text)).collect();
    // The upgrade review leads the findings, as in a single report.
    if let (Some(version), Ok(pin)) = (assessment.version.as_deref(), Target::parse(target))
        && (!assessment.upgrade_paths.is_empty() || review.is_some() || affected)
    {
        body.push(String::new());
        body.extend(indent(&upgrade_review_action(
            pin.registry,
            &pin.name,
            version,
            paths.review_target(&stated).or(review),
            options.syntax,
        )));
    }
    for block in &findings {
        body.push(String::new());
        body.push(block.clone());
    }
    let mut sections = Vec::new();
    if !installed.is_empty() {
        let verified = upgrade.as_ref().is_some_and(|upgrade| upgrade.verified);
        let mut section = compact_section(
            &installed,
            coverage,
            &open.component_checks,
            guidance,
            verified,
            options.verbose,
            options
                .verbose
                .then(|| Titles::new(&pages.affected.entries, &rows)),
        );
        if let Some(guidance) = guidance.filter(|_| options.verbose) {
            let checks = coverage_gaps(guidance.coverage_gaps.iter(), lookup, &[], true);
            section.extend(checks.iter().map(|line| format!("  {line}")));
            section.extend(upgrades::batch_rows(package_name, &installed, guidance));
        }
        sections.push(section);
    }
    sections.push(open.possible_section(sections.first().map_or(&[], Vec::as_slice)));
    write_sections(&mut body, &sections, body_width);
    if !pages.related.entries.is_empty() {
        let options = VulnerabilityTextOptions {
            width: body_width,
            ..options
        };
        let section = related_section(links, &pages.related.entries, &open.related, options, None);
        body.push(String::new());
        body.extend(indent(&section.join("\n")));
    }
    let mut sections = open.sections();
    if let Some(guidance) = guidance.filter(|_| options.verbose) {
        let installed_release = Release {
            name: format!(
                "{package_name} {}",
                assessment.version.as_deref().unwrap_or_default()
            )
            .trim()
            .into(),
            position: "above",
            rows: coverage,
            gaps: &open.component_gaps,
        };
        sections.extend(upgrade_coverage::blocks(
            package_name,
            &installed,
            guidance,
            &installed_release,
            lookup,
        ));
    }
    sections.push(unread(
        pages,
        affected,
        options.verbose && !installed.is_empty(),
    ));
    write_sections(&mut body, &sections, body_width);
    body
}

fn write_sections(body: &mut Vec<String>, sections: &[Vec<String>], width: usize) {
    for section in sections.iter().filter(|section| !section.is_empty()) {
        body.push(String::new());
        body.extend(indent(&wrap_lines(section, width)));
    }
}

/// Names the details that a failed page leaves out.
fn unread(pages: &Pages, ranges: bool, titles: bool) -> Vec<String> {
    let missing: Vec<_> = [
        (titles && !pages.affected.complete, "advisory titles"),
        (ranges && !pages.affected.complete, "matched version ranges"),
        (!pages.related.complete, "related advisories"),
    ]
    .into_iter()
    .filter_map(|(missing, name)| missing.then_some(name))
    .collect();
    if missing.is_empty() {
        return Vec::new();
    }
    let missing = missing.join(", ");
    vec![format!(
        "Some details could not be loaded: {missing}. Try this target again."
    )]
}

fn related_names(row: &VulnerabilityAdvisory) -> Vec<&str> {
    std::iter::once(&row.osv_id)
        .chain(&row.aliases)
        .map(String::as_str)
        .collect()
}

/// One component version on one platform, with its distinct advisories.
fn group_json(group: &VulnerabilityPlatformGroup) -> Value {
    let flags: Vec<_> = group
        .uncertainty_flags
        .iter()
        .map(|flag| flag.to_ascii_uppercase())
        .collect();
    let mut projected = json!({
        "component": group.component,
        "componentVersion": group.component_version,
        "platform": group.platform,
        "uncertaintyFlags": flags,
        "advisoryIds": group.advisory_ids,
        "advisoryCount": group.advisory_count,
        "componentSeveritySummary": {
            "highestScore": group.component_severity.highest_score.map(crate::format::json_score),
        },
    });
    if !group.distribution_origins.is_empty() {
        projected["distributionOrigins"] =
            coverage_json::origins(&group.distribution_origins, Codes::Plain);
    }
    projected
}

/// Target bodies indent under their heading; findings keep the report's own indent.
fn body_width(options: VulnerabilityTextOptions) -> usize {
    options.width.saturating_sub(BATCH_INDENT.len()).max(20)
}

fn indent(text: &str) -> Vec<String> {
    text.split('\n')
        .map(|line| {
            if line.is_empty() {
                String::new()
            } else {
                format!("{BATCH_INDENT}{line}")
            }
        })
        .collect()
}

/// Batch findings carry only the facts the shared advisory block renders.
fn batch_advisory(finding: &VulnerabilityFinding, disputed: bool) -> VulnerabilityAdvisory {
    VulnerabilityAdvisory {
        assessment_complete: Some(finding.assessment_complete),
        evidence: None,
        advisory_publications: finding
            .advisory_publications
            .iter()
            .filter(|p| !p.original_id.is_empty())
            .map(|p| VulnerabilityPublication {
                advisory_id: p.original_id.clone(),
                source: p.source_publisher.clone(),
                advisory_url: p.url.clone(),
            })
            .collect(),
        osv_id: finding.osv_id.clone(),
        summary: finding.summary.as_deref().map(prose),
        severity_score: finding.severity_score,
        is_malicious: Some(finding.is_malicious),
        aliases: finding.aliases.clone(),
        duplicate_ids: Vec::new(),
        affected_version_display: None,
        affects_inspected_version: finding.assessment_status == "affected",
        assessment_status: finding.assessment_status.clone(),
        assessment_reasons: if disputed {
            vec!["reviewed_fix_disagreement".into()]
        } else {
            Vec::new()
        },
        matched_affected_version_ranges: Vec::new(),
        fixed_in_versions: finding.fixed_in_versions.clone(),
        published_at: None,
        modified_at: None,
        withdrawn_at: None,
        verified_source_fix: None,
        analysis: finding.analysis.clone(),
    }
}

/// Keep the indexed problem's metadata while using the single-report recovery contract.
fn version_error(
    target: &str,
    problem: &VulnerabilityProblem,
    retry: impl Fn(&str) -> String,
) -> Option<ToolError> {
    if problem.code != "VERSION_NOT_FOUND" {
        return None;
    }
    let mut details = problem.details.clone();
    if let Some(requested) = details.remove("requested_version") {
        details.insert("requestedVersion".into(), requested);
    }
    if let Some(versions) = details.remove("available_package_versions")
        && versions.is_array()
    {
        details.insert("availablePackageVersions".into(), versions);
    }
    if let Some(latest) = details.remove("latest_version") {
        details.insert("latestVersion".into(), latest);
    }
    let pin = Target::parse(target).ok()?;
    let package = format!("{}:{}", pin.registry, pin.name);
    let version = pin.version.as_deref()?;
    let matching_pin = details
        .get("package")
        .and_then(Value::as_str)
        .is_some_and(|name| package.eq_ignore_ascii_case(name.trim()))
        && details
            .get("requestedVersion")
            .and_then(Value::as_str)
            .map(str::trim)
            .is_some_and(|requested| {
                // Go adds a tag prefix and Swift removes it in version-miss responses.
                version == requested
                    || match pin.registry {
                        "go" => requested.strip_prefix('v') == Some(version),
                        "swift" => version.strip_prefix('v') == Some(requested),
                        _ => false,
                    }
            });
    let error = ToolError {
        details: Some(Value::Object(details)),
        ..ToolError::new(
            "VERSION_NOT_FOUND",
            format!("Error ({}): {}", problem.code, problem.detail),
            problem.retryable.unwrap_or(false),
        )
    };
    Some(if matching_pin {
        error.with_version_retry(retry)
    } else {
        error
    })
}

fn is_complete(assessment: &VulnerabilityAssessment) -> bool {
    matches!(
        assessment.assessment_status.as_str(),
        "affected" | "non_affecting"
    ) && assessment.version.is_some()
        && assessment.assessment_complete
        && assessment.coverage_gaps.is_empty()
        && assessment.unknown_vulnerability_count == 0
        && assessment
            .findings
            .iter()
            .all(|finding| finding.assessment_complete)
}

/// What compact text says of the target's open checks.
fn open_checks<'a>(
    assessment: &'a VulnerabilityAssessment,
    pages: &'a Pages,
    installed: &'a [Installed<'a>],
    target: &str,
    patches_stated: &'a dyn Fn(&VulnerabilityComponentCoverage) -> bool,
    options: VulnerabilityTextOptions,
) -> Open<'a> {
    fn names(finding: &VulnerabilityFinding) -> Vec<&str> {
        std::iter::once(&finding.osv_id)
            .chain(&finding.aliases)
            .map(String::as_str)
            .collect()
    }
    let with_status = |status: &'static str| {
        move |finding: &'a VulnerabilityFinding| {
            if finding.assessment_status == status {
                names(finding)
            } else {
                Vec::new()
            }
        }
    };
    let name = target.rsplit_once('@').map_or(target, |(name, _)| name);
    Open::new(&Known {
        rows: &assessment.component_coverage,
        gaps: &assessment.coverage_gaps,
        installed,
        findings: assessment
            .findings
            .iter()
            .map(with_status("unknown"))
            .collect(),
        related: pages.related.entries.iter().map(related_names).collect(),
        affected: assessment
            .findings
            .iter()
            .flat_map(with_status("affected"))
            .collect(),
        all_affected_known: true,
        confirmed: assessment.affected_vulnerability_count > 0 || !installed.is_empty(),
        shows_bundled: true,
        severity_filtered: false,
        verbose: options.verbose,
        patches_stated,
        origins_stated: std::collections::HashSet::new(),
        target: assessment
            .version
            .as_ref()
            .map_or_else(|| target.into(), |version| format!("{name}@{version}")),
        syntax: options.syntax,
    })
}

/// The target's verdict, as a single report opens, what upgrades do for it,
/// and its undecided advisories.
fn opening(
    assessment: &VulnerabilityAssessment,
    rows: &[VulnerabilityAdvisory],
    installed: &[Installed<'_>],
    open: &Open<'_>,
    upgrades: impl Iterator<Item = String>,
) -> Vec<String> {
    let status = assessment.assessment_status.as_str();
    let unassessed = matches!(status, "unsupported" | "not_assessed");
    let direct = assessment.affected_vulnerability_count;
    let undecided = open.statement.is_some() || open.possible > 0;
    let outcome = affected_outcome(
        (direct > 0 || (assessment.version.is_some() && !unassessed)).then_some(direct),
        &package_spread(rows.iter().filter(|row| row.affects_inspected_version)),
        bundled_total(installed),
        undecided,
    );
    let affected = outcome.is_some();
    let mut lines: Vec<_> = outcome.into_iter().chain(upgrades).collect();
    if !affected && undecided {
        // Nothing claims a package that was not assessed has no advisories.
        let checked = assessment.version.is_some() && !unassessed;
        lines.push(open.with_verdict(if checked { NONE_CONFIRMED } else { "" }));
        lines.extend(open.command.clone());
    }
    if affected
        && direct == 0
        && status == "affected"
        && installed.iter().all(|group| {
            group
                .flags
                .iter()
                .any(|flag| flag == "optional_feature_applicability")
        })
    {
        lines.push(
            "Affected through bundled code if an affected optional feature is enabled.".into(),
        );
    }
    if unassessed {
        lines.push(unchecked_package(
            status == "unsupported",
            !installed.is_empty() || undecided,
        ));
    } else if affected || undecided || !is_complete(assessment) {
        if !affected && !undecided {
            lines.push(upstream::none_confirmed(assessment.upstream_advisories.as_ref()).into());
        }
        match assessment.unknown_vulnerability_count {
            0 => {}
            1 => lines.push("1 package advisory undecided.".into()),
            count => lines.push(format!("{count} package advisories undecided.")),
        }
    } else {
        let verdict = if status == "non_affecting" {
            NONE_KNOWN
        } else {
            AFFECTED_VERSION
        };
        lines.push(verdict.into());
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::VulnerabilitySyntax;
    use githits_api::ApiError;

    /// The batch `results`, and `next` with the pages of the single report. A
    /// row without advisory lists has empty ones. A further page of the list
    /// `failed` ends in the `failure`.
    struct Fixture(Value);

    fn page_failure(name: &str) -> ApiError {
        match name {
            "sign_in" => ApiError::Unauthenticated,
            "terms" => ApiError::TermsAcceptanceRequired(Box::new(
                serde_json::from_value(json!({
                    "code": "TERMS_ACCEPTANCE_REQUIRED", "detail": "Accept the terms."
                }))
                .unwrap(),
            )),
            "refresh_network" => ApiError::AuthenticationRefreshNetwork {
                message: "Could not reach the GitHits sign-in service.".into(),
            },
            "rate_limit" => ApiError::RateLimited {
                retry_after_seconds: Some(1),
            },
            "timeout" => ApiError::Timeout,
            "upstream" => ApiError::UpstreamFailure { retryable: true },
            other => panic!("unknown failure {other}"),
        }
    }

    fn empty_page() -> Value {
        json!({"entries": [], "page_info": {"total_count": 0, "has_next_page": false, "end_cursor": null}})
    }

    impl VulnerabilityApi for Fixture {
        async fn package_vulnerabilities(
            &self,
            request: githits_api::VulnerabilityRequest<'_>,
        ) -> Result<githits_api::VulnerabilityReport, ApiError> {
            let (list, own_only) = match request.fields {
                [VulnerabilityGroup::Related] => ("related", None),
                _ => ("advisories", Some(false)),
            };
            assert_eq!(request.include_bundled_only_findings, own_only);
            assert_eq!(request.after, Some("more"));
            if self.0["failed"] == json!(list) {
                return Err(page_failure(self.0["failure"].as_str().unwrap()));
            }
            let page = self.0["next"]
                .get(list)
                .ok_or(ApiError::MalformedResponse)?;
            Ok(serde_json::from_value(json!({
                "package": {"registry": "npm", "name": request.name, "version": request.version},
                "filters": {"advisory_scope": "affected", "min_severity": null,
                    "include_withdrawn": false, "include_bundled_only_findings": own_only},
                "vulnerabilities": {list: page}
            }))
            .unwrap())
        }
    }

    impl VulnerabilityBatchApi for Fixture {
        async fn package_vulnerabilities_batch(
            &self,
            _targets: &[VulnerabilityTarget],
            _fields: &[VulnerabilityGroup],
            _include_bundled_only_findings: Option<bool>,
        ) -> Result<Vec<VulnerabilityResult>, ApiError> {
            let rows = self.0["results"].as_array().unwrap();
            Ok(rows
                .iter()
                .map(|row| {
                    let mut row = row.clone();
                    for list in ["advisories", "related"] {
                        if row.get(list).is_none() {
                            row[list] = empty_page();
                        }
                    }
                    serde_json::from_value(row).unwrap()
                })
                .map(Ok)
                .collect())
        }
    }

    /// One advisory of a component on Linux x64.
    fn platform_group(component: &str, version: &str, id: &str, score: f64) -> Value {
        json!({
            "component": component, "component_version": version, "platform": "linux-x64",
            "uncertainty_flags": [], "advisory_count": 1, "advisory_ids": [id],
            "component_severity": {"highest_score": score, "scores": [
                {"band": "high", "score": score, "score_type": "CVSS_V3", "advisory_ids": [id]}
            ]},
            "replacement_check": null
        })
    }

    fn finding(id: &str, summary: &str, score: f64) -> Value {
        json!({
            "osv_id": id, "summary": summary, "fixed_in_versions": [],
            "source_url": format!("https://osv.example/{id}"), "aliases": [],
            "severity_score": score, "severity_type": "CVSS_V3", "is_malicious": false,
            "assessment_status": "affected", "assessment_complete": true,
            "advisory_publications": []
        })
    }

    /// Mirrors the TypeScript test: compact CLI names every grouped ID once, in one lookup.
    #[tokio::test]
    async fn names_every_grouped_advisory_once() {
        let guidance = "GitHits needs release evidence. Check the publisher's affected releases.";
        for count in [1, 3, 4, 10] {
            let ids = (1..=count)
                .map(|index| format!("CVE-{index:02}"))
                .collect::<Vec<_>>();
            let gaps = ids
                .iter()
                .map(|id| {
                    json!({"advisory_count": null,"sample_advisory_ids": null,"check": "shipped_components", "reason": "diverged_git_fix_boundary",
                        "message": "GitHits needs release evidence.",
                        "next_step": "Check the publisher's affected releases.",
                        "retry_at": null, "advisory_id": id})
                })
                .collect::<Vec<_>>();
            let row = json!({
                "version": "1.0.0", "assessment_status": "unknown", "assessment_reasons": [],
                "assessment_complete": false, "coverage_gaps": gaps,
                "affected_vulnerability_count": 0, "unknown_vulnerability_count": 0,
                "non_affecting_vulnerability_count": 0, "upgrade_paths": [], "upgrade_path_details": [], "findings": [],
                "upgrade_guidance": null, "bundled": {"platform_groups": []}
            });
            let api = Fixture(json!({"results": [row]}));
            let specs = ["npm:demo@1.0.0".to_owned()];
            let outcome = VulnerabilityBatchQuery::prepare(&specs)
                .unwrap()
                .run(&api, Format::Text, true)
                .await
                .unwrap();
            let render = |syntax, verbose| {
                let options = VulnerabilityTextOptions {
                    syntax,
                    verbose,
                    color: false,
                    width: 200,
                };
                outcome.text(options, |_| String::new())
            };
            let cli = render(VulnerabilitySyntax::Cli, false);
            // One advisory is a lookup; several are a list.
            let named = match ids.as_slice() {
                [id] => format!("Details: githits vulns {id}"),
                ids => format!("IDs: {}", ids.join(", ")),
            };
            assert!(
                cli.ends_with(&format!("\n    {guidance}\n    {named}")),
                "{cli}"
            );
            assert_eq!(cli.matches("CVE-").count(), count);
            assert!(!cli.contains("not shown"), "{cli}");
            let mcp = render(VulnerabilitySyntax::Mcp, false);
            let flat = mcp.split_whitespace().collect::<Vec<_>>().join(" ");
            let named = match ids.as_slice() {
                [id] => format!("{id}: {guidance}"),
                ids => format!("{guidance} IDs: {}", ids.join(", ")),
            };
            assert!(flat.contains(&named), "{mcp}");
            assert_eq!(mcp.matches("CVE-").count(), count);
            assert!(!mcp.contains("Details:"));
            assert!(!mcp.contains("not shown"));
            let verbose = render(VulnerabilitySyntax::Cli, true);
            assert_eq!(cli.lines().last(), verbose.lines().last());
            assert_eq!(verbose.matches("CVE-").count(), count);
        }
    }

    /// A complete assessment of the package does not cover open component rows.
    #[tokio::test]
    async fn open_component_rows_keep_a_target_from_being_called_clear() {
        let row = |matched: &[&str], unresolved: &[&str]| {
            json!({
                "version": "1.0.0", "assessment_status": "non_affecting", "assessment_reasons": [],
                "assessment_complete": true, "coverage_gaps": [],
                "affected_vulnerability_count": 0, "unknown_vulnerability_count": 0,
                "non_affecting_vulnerability_count": 0, "upgrade_paths": [],
                "upgrade_path_details": [], "findings": [],
                "upgrade_guidance": null, "bundled": {"platform_groups": []},
                "component_coverage": [{
                    "component": "zlib", "component_version": "1.3", "platform": "linux-x64",
                    "unresolved_advisory_count": unresolved.len(), "continuing_advisory_count": 0,
                    "member_count": 1, "unchecked_vendor_patch_member_count": 0,
                    "advisory_ids": unresolved, "version_matched_advisory_ids": matched,
                    "version_matched_severity": {
                        "highest_score": 7.5, "critical": 0, "high": matched.len(), "medium": 0,
                        "low": 0, "unscored": 0
                    },
                    "distribution_origins": []
                }]
            })
        };
        let api = Fixture(json!({"results": [row(&[], &[]), row(&["A"], &["A", "B"])]}));
        let specs = ["npm:clear@1.0.0".to_owned(), "npm:open@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api, Format::Text, false)
            .await
            .unwrap();
        let options = VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Mcp,
            verbose: false,
            color: false,
            width: 200,
        };
        let text = outcome.text(options, |_| String::new());
        let (clear, open) = text.split_once("[2] npm:open@1.0.0").unwrap();
        assert!(clear.contains("0 of 2 targets affected"), "{text}");
        assert!(clear.contains("1 with no known advisories"), "{text}");
        assert!(clear.contains(NONE_KNOWN), "{text}");
        assert!(!open.contains(NONE_KNOWN), "{text}");
        assert!(
            open.contains("1 possibly affects bundled components."),
            "{text}"
        );
        assert!(
            open.contains("whether 1 other bundled advisory applies."),
            "{text}"
        );
        assert!(
            open.contains("zlib 1.3: 1 advisory, 1 high (highest 7.5)"),
            "{text}"
        );
    }

    /// Mirrors the TypeScript test: without an affected package, only a single
    /// qualifying upgrade is worth a review.
    #[tokio::test]
    async fn offers_no_bundled_review_unless_exactly_one_candidate_qualifies() {
        let candidate = |version: &str, status: &str, fixes: bool, glibc: Option<&str>| {
            json!({
                "version": version, "status": status, "required_glibc_version": glibc,
                "package_check": "non_affecting", "coverage_gaps": [],
                "components": [{"component": "tar", "installed_versions": ["6.2.1"],
                    "candidate_versions": [], "cleared_advisory_count": u8::from(fixes),
                    "remaining_advisory_ids": if fixes { json!([]) } else { json!(["CVE-tar"]) },
                    "unresolved_advisory_ids": [], "introduced_advisory_ids": [],
                    "unresolved_candidate_advisory_ids": []}]
            })
        };
        let cases = [
            (
                "several qualify",
                json!([
                    candidate("5.0.0", "verified", true, None),
                    candidate("6.0.0", "partial", true, None)
                ]),
            ),
            (
                "needs a newer glibc",
                json!([candidate("5.0.0", "partial", true, Some("2.28"))]),
            ),
            (
                "fixes no component",
                json!([candidate("5.0.0", "verified", false, None)]),
            ),
        ];
        for (label, candidates) in cases {
            let row = json!({
                "version": "4.0.7", "assessment_status": "affected", "assessment_reasons": [],
                "assessment_complete": true, "coverage_gaps": [],
                "affected_vulnerability_count": 0, "unknown_vulnerability_count": 0,
                "non_affecting_vulnerability_count": 0, "upgrade_paths": [], "upgrade_path_details": [], "findings": [],
                "bundled": {"platform_groups": [platform_group("tar", "6.2.1", "CVE-tar", 9.0)]},
                "upgrade_guidance": {"status": "complete", "coverage_gaps": [], "upstream_releases": [],
                    "candidates": candidates}
            });
            let api = Fixture(json!({"results": [row]}));
            let specs = ["npm:form-data@4.0.7".to_owned()];
            let outcome = VulnerabilityBatchQuery::prepare(&specs)
                .unwrap()
                .run(&api, Format::Text, true)
                .await
                .unwrap();
            let text = outcome.text(
                VulnerabilityTextOptions {
                    syntax: VulnerabilitySyntax::Cli,
                    verbose: false,
                    color: false,
                    width: 100,
                },
                |_| String::new(),
            );
            assert!(!text.contains("upgrade-review"), "{label}: {text}");
        }
    }

    /// An advisory of several components counts once.
    #[tokio::test]
    async fn counts_a_shared_bundled_advisory_once() {
        let component = |name: &str| platform_group(name, "1.0.0", "CVE-shared", 7.5);
        let api = Fixture(json!({"results": [{
            "version": "1.0.0", "assessment_status": "affected", "assessment_complete": true,
            "assessment_reasons": [], "coverage_gaps": [], "affected_vulnerability_count": 1,
            "non_affecting_vulnerability_count": 0, "upgrade_guidance": null,
            "unknown_vulnerability_count": 0, "upgrade_paths": [], "upgrade_path_details": [],
            "findings": [finding("CVE-shared", "Shared parser flaw", 7.5)],
            "bundled": {"platform_groups": [component("libxml2"), component("libxslt")]}
        }]}));
        let specs = ["npm:lib@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api, Format::Text, true)
            .await
            .unwrap();
        let text = outcome.text(
            VulnerabilityTextOptions {
                syntax: VulnerabilitySyntax::Cli,
                verbose: false,
                color: false,
                width: 200,
            },
            |_| String::new(),
        );
        assert!(
            text.contains("1 advisory affects the package itself (1 high); 1 affects bundled components (1 high)."),
            "{text}"
        );
    }

    /// Mirrors the TypeScript batch layout test so both hosts render the same text.
    #[tokio::test]
    async fn every_finding_renders_as_a_row_after_the_upgrade() {
        let findings: Vec<_> = (0..12)
            .map(|i| {
                let mut row = finding(&format!("GHSA-row-{i:02}"), &format!("Finding {i}"), 9.9);
                row["fixed_in_versions"] = json!(["2.0.0"]);
                row
            })
            .collect();
        let api = Fixture(json!({"results": [{
            "version": "1.0.0", "assessment_status": "affected", "assessment_complete": true,
            "assessment_reasons": [], "coverage_gaps": [], "affected_vulnerability_count": 12,
            "non_affecting_vulnerability_count": 0, "upgrade_guidance": null,
            "unknown_vulnerability_count": 0, "upgrade_paths": ["2.0.0"], "upgrade_path_details": [],
            "findings": findings, "bundled": {"platform_groups": []}
        }]}));
        let specs = ["npm:lib@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api, Format::Text, true)
            .await
            .unwrap();
        for syntax in [VulnerabilitySyntax::Cli, VulnerabilitySyntax::Mcp] {
            let options = VulnerabilityTextOptions {
                syntax,
                verbose: false,
                color: false,
                width: 80,
            };
            let text = outcome.text(options, |_| String::new());
            let lines: Vec<_> = text.lines().collect();
            let first = lines
                .iter()
                .position(|line| *line == "  critical  GHSA-row-00  fixed in 2.0.0")
                .unwrap();
            assert!(lines[..first].iter().any(|line| line.contains("upgrade")));
            assert_eq!(lines[first + 1], "    Finding 0");
            assert!(lines[first + 2].starts_with("  critical  GHSA-row-01"));
            for i in 0..12 {
                assert!(text.contains(&format!("GHSA-row-{i:02}")), "{text}");
            }
            assert!(!text.contains("not shown"));
            assert!(!text.contains("https://osv.example"));
            let verbose = outcome.text(
                VulnerabilityTextOptions {
                    verbose: true,
                    ..options
                },
                |_| String::new(),
            );
            assert!(verbose.contains("GHSA-row-11"));
        }
    }

    /// Mirrors the TypeScript test: reordering keeps each block's own source link.
    #[tokio::test]
    async fn keeps_each_reordered_full_block_with_its_own_source_link() {
        let mut critical = finding("GHSA-critical", "Title of GHSA-critical", 9.8);
        critical["advisory_publications"] = json!([{"original_id": "GHSA-critical",
            "source_publisher": "github_project", "url": "https://project.example/GHSA-critical"}]);
        // Service order is the reverse of report order; one finding has a publication.
        let findings = vec![
            finding("GHSA-low", "Title of GHSA-low", 2.0),
            finding("GHSA-medium", "Title of GHSA-medium", 5.0),
            critical,
        ];
        let links = [
            ("GHSA-critical", "https://project.example/GHSA-critical"),
            ("GHSA-medium", "https://osv.example/GHSA-medium"),
            ("GHSA-low", "https://osv.example/GHSA-low"),
        ];
        let api = Fixture(json!({"results": [{
            "version": "1.0.0", "assessment_status": "affected", "assessment_complete": true,
            "assessment_reasons": [], "coverage_gaps": [], "affected_vulnerability_count": 3,
            "non_affecting_vulnerability_count": 0, "upgrade_guidance": null,
            "unknown_vulnerability_count": 0, "upgrade_paths": ["2.0.0"], "upgrade_path_details": [],
            "findings": findings, "bundled": {"platform_groups": []}
        }]}));
        let specs = ["npm:lib@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api, Format::Text, true)
            .await
            .unwrap();
        for syntax in [VulnerabilitySyntax::Cli, VulnerabilitySyntax::Mcp] {
            let text = outcome.text(
                VulnerabilityTextOptions {
                    syntax,
                    verbose: false,
                    color: false,
                    width: 80,
                },
                |_| String::new(),
            );
            let lines: Vec<_> = text.lines().collect();
            let mut previous = 0;
            for (id, link) in links {
                let start = lines
                    .iter()
                    .position(|line| {
                        line.strip_prefix("  ")
                            .is_some_and(|rest| rest.split_whitespace().nth(1) == Some(id))
                    })
                    .unwrap_or_else(|| panic!("{text}"));
                assert!(start > previous, "{text}");
                previous = start;
                let end = lines[start..]
                    .iter()
                    .position(|line| line.is_empty())
                    .map_or(lines.len(), |offset| start + offset);
                let block = lines[start..end].join("\n");
                assert!(block.contains(&format!("Title of {id}")), "{block}");
                assert!(block.contains(link), "{block}");
                for (other, url) in links {
                    if other != id {
                        assert!(!block.contains(url), "{block}");
                    }
                }
            }
        }
    }

    fn related(id: &str, score: f64) -> Value {
        json!({
            "osv_id": id, "summary": format!("Title of {id}"), "severity_score": score,
            "aliases": [], "duplicate_ids": [], "affects_inspected_version": false,
            "assessment_status": "unknown", "assessment_reasons": [],
            "matched_affected_version_ranges": [], "fixed_in_versions": []
        })
    }

    fn affecting(id: &str) -> Value {
        json!({"osv_id": id, "summary": format!("Title of {id}"), "matched_affected_version_ranges": ["<2.0"]})
    }

    fn listing(entries: &[Value], total: usize) -> Value {
        json!({"entries": entries, "page_info": {
            "total_count": total, "has_next_page": entries.len() < total, "end_cursor": "more"
        }})
    }

    /// A release with one finding of its own and one bundled advisory.
    fn affected_release() -> Value {
        json!({
            "version": "1.0", "assessment_status": "affected", "assessment_complete": true,
            "assessment_reasons": [], "coverage_gaps": [], "affected_vulnerability_count": 1,
            "non_affecting_vulnerability_count": 0, "upgrade_guidance": null,
            "unknown_vulnerability_count": 0, "upgrade_paths": [], "upgrade_path_details": [],
            "findings": [finding("GHSA-1", "Title of GHSA-1", 7.5)],
            "bundled": {"platform_groups": [platform_group("zlib", "1.2", "CVE-1", 9.8)]},
        })
    }

    async fn batch_text(body: Value, verbose: bool) -> String {
        let specs = ["npm:demo@1.0".to_owned()];
        let query = VulnerabilityBatchQuery::prepare(&specs).unwrap();
        let outcome = query
            .run(&Fixture(body), Format::Text, verbose)
            .await
            .unwrap();
        let options = VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose,
            color: false,
            width: 100,
        };
        outcome.text(options, |_| String::new())
    }

    #[tokio::test]
    async fn text_reads_every_page_of_the_advisory_lists() {
        let mut row = affected_release();
        row["advisories"] = listing(&[affecting("GHSA-0")], 2);
        row["related"] = listing(&[related("GHSA-8", 5.0)], 2);
        let mut own = related("GHSA-1", 7.5);
        own["matched_affected_version_ranges"] = json!(["<2.0"]);
        let next = json!({"advisories": listing(&[own], 1), "related": listing(&[related("GHSA-9", 9.8)], 1)});
        // The later page repeats the total of the first.
        let mut next = next;
        for list in ["advisories", "related"] {
            next[list]["page_info"]["total_count"] = json!(2);
        }
        let text = batch_text(json!({"results": [row], "next": next}), false).await;
        assert_eq!(text.matches("<2.0").count(), 1, "{text}");
        let heading = "  Related vulnerabilities (package applicability unproved)\n";
        let (_, section) = text.split_once(heading).unwrap();
        assert!(
            section.find("GHSA-9").unwrap() < section.find("GHSA-8").unwrap(),
            "{text}"
        );
        assert!(!text.contains("could not be loaded"), "{text}");
    }

    /// A failed page leaves the findings and names what is missing.
    #[tokio::test]
    async fn text_names_the_details_a_failed_page_leaves_out() {
        let mut row = affected_release();
        row["advisories"] = json!(null);
        row["related"] = listing(&[related("GHSA-8", 5.0)], 2);
        for (verbose, missing) in [
            (false, "matched version ranges, related advisories"),
            (
                true,
                "advisory titles, matched version ranges, related advisories",
            ),
        ] {
            let text = batch_text(json!({"results": [row]}), verbose).await;
            let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
            let line =
                format!("Some details could not be loaded: {missing}. Try this target again.");
            assert_eq!(words.matches(&line).count(), 1, "{text}");
            for id in ["GHSA-1", "CVE-1", "GHSA-8"] {
                assert!(text.contains(id), "{id}: {text}");
            }
        }
    }

    #[tokio::test]
    async fn verbose_text_titles_bundled_advisories_once() {
        let mut row = affected_release();
        row["advisories"] = listing(&[affecting("GHSA-1"), affecting("CVE-1")], 2);
        let body = json!({"results": [row]});
        let text = batch_text(body.clone(), true).await;
        assert_eq!(
            text.matches("      CVE-1 | high 9.8\n        Title of CVE-1")
                .count(),
            1,
            "{text}"
        );
        assert_eq!(text.matches("Title of GHSA-1").count(), 1, "{text}");
        let text = batch_text(body, false).await;
        assert!(!text.contains("Title of CVE-1"), "{text}");
    }

    /// Verbose text has a row for the aliases, so the headline leaves them out.
    #[tokio::test]
    async fn aliases_print_once() {
        let mut row = affected_release();
        row["findings"][0]["aliases"] = json!(["CVE-7"]);
        for verbose in [false, true] {
            let text = batch_text(json!({"results": [row]}), verbose).await;
            assert_eq!(text.matches("CVE-7").count(), 1, "{text}");
        }
    }

    /// A compact batch prints an excerpt once and points to it.
    #[tokio::test]
    async fn targets_share_the_excerpt_of_an_upstream_advisory() {
        let port = json!({
            "version": "3.4.4#0", "assessment_status": "unknown", "assessment_complete": false,
            "assessment_reasons": [], "coverage_gaps": [], "affected_vulnerability_count": 0,
            "non_affecting_vulnerability_count": 0, "upgrade_guidance": null,
            "unknown_vulnerability_count": 0, "upgrade_paths": [], "upgrade_path_details": [],
            "findings": [], "bundled": {"platform_groups": []},
            "upstream_advisories": {"truncated": false, "entries": [{
                "osv_id": "GHSA-1", "ghsa_id": "GHSA-1", "source_url": "https://e.test/GHSA-1",
                "summary": "Bad read", "description_excerpt": "Only when enabled.",
                "description_truncated": false, "repository_url": "https://e.test/repo",
                "commit_sha": "abc", "commit_status": "affected", "complete": true, "components": []
            }]}
        });
        let mut unread = port.clone();
        unread["upstream_advisories"] = json!(null);
        let api = Fixture(json!({"results": [port, port, unread]}));
        let specs = [
            "vcpkg:a@1".to_owned(),
            "vcpkg:b@1".into(),
            "vcpkg:c@1".into(),
        ];
        let query = VulnerabilityBatchQuery::prepare(&specs).unwrap();
        let outcome = query.run(&api, Format::Text, false).await.unwrap();
        for (verbose, excerpts, pointers) in [(false, 1, 1), (true, 2, 0)] {
            let options = VulnerabilityTextOptions {
                syntax: VulnerabilitySyntax::Cli,
                verbose,
                color: false,
                width: 80,
            };
            let text = outcome.text(options, |_| String::new());
            assert_eq!(
                text.matches("    Only when enabled.\n").count(),
                excerpts,
                "{text}"
            );
            assert_eq!(
                text.matches("  Same advisory excerpt as [1].\n").count(),
                pointers,
                "{text}"
            );
            assert_eq!(text.matches("  GHSA-1 | Bad read\n").count(), 2, "{text}");
            assert_eq!(
                text.matches("Port assessment incomplete.").count(),
                2,
                "{text}"
            );
            assert_eq!(
                text.matches("Upstream advisory evidence unavailable.")
                    .count(),
                1
            );
        }
        let json = outcome.json(false, |_| String::new());
        let own = |index: usize| &json["results"][index]["assessment"]["upstreamAdvisories"];
        assert_eq!(own(0)["entries"][0]["commitStatus"], "AFFECTED");
        assert_eq!(own(2), &json!(null));
    }

    /// A failed read fails its own target; a null without an error does not.
    #[tokio::test]
    async fn an_unread_upstream_fails_only_its_target() {
        let port = |errors: Value| {
            json!({
                "version": "1#0", "assessment_status": "unknown", "assessment_complete": false,
                "assessment_reasons": [], "coverage_gaps": [], "affected_vulnerability_count": 0,
                "non_affecting_vulnerability_count": 0, "upgrade_guidance": null,
                "unknown_vulnerability_count": 0, "upgrade_paths": [], "upgrade_path_details": [],
                "findings": [], "bundled": {"platform_groups": []},
                "upstream_advisories": null, "facet_errors": errors
            })
        };
        let error = |code: &str, retryable: Value| {
            let mut error = json!({"facet": "vulnerabilities.upstream_advisories", "code": code,
                "detail": "Use the rest.", "retryable": retryable});
            if error["retryable"] == "absent" {
                error.as_object_mut().unwrap().remove("retryable");
            }
            json!([error])
        };
        let api = Fixture(json!({"results": [
            port(json!([])),
            port(error("RATE_LIMITED", json!(true))),
            port(error("UPSTREAM_ERROR", json!(false))),
            port(error("TIMEOUT", json!(null))),
            port(error("UPSTREAM_ERROR", json!(null))),
            port(error("UPSTREAM_ERROR", json!("absent"))),
        ]}));
        let specs = ["a", "b", "c", "d", "e", "f"].map(|name| format!("vcpkg:{name}@1"));
        for format in [Format::Text, Format::Json] {
            for verbose in [false, true] {
                let query = VulnerabilityBatchQuery::prepare(&specs).unwrap();
                let outcome = query.run(&api, format, verbose).await.unwrap();
                assert_eq!(outcome.failed(), 5);
                let json = outcome.json(verbose, str::to_owned);
                let rows = json["results"].as_array().unwrap();
                assert_eq!(rows[0]["assessment"]["upstreamAdvisories"], json!(null));
                for (row, code, retryable) in [
                    (&rows[1], "RATE_LIMITED", true),
                    (&rows[2], "UPSTREAM_ERROR", false),
                    (&rows[3], "TIMEOUT", true),
                    (&rows[4], "UPSTREAM_ERROR", true),
                    (&rows[5], "UPSTREAM_ERROR", true),
                ] {
                    assert!(row.get("assessment").is_none(), "{row}");
                    assert_eq!(row["code"], code);
                    assert_eq!(row["retryable"], retryable);
                    assert_eq!(
                        row["error"],
                        "The upstream advisories of this port could not be read."
                    );
                }
            }
        }
    }

    #[tokio::test]
    async fn only_a_refusal_on_a_further_page_fails_the_batch() {
        let specs = ["npm:demo@1.0".to_owned(), "npm:demo@1.0".to_owned()];
        for list in ["advisories", "related"] {
            let mut row = affected_release();
            row[list] = listing(&[], 1);
            let run = async |failure: &str| {
                let api = Fixture(json!({
                    "results": [affected_release(), row], "failed": list, "failure": failure
                }));
                let query = VulnerabilityBatchQuery::prepare(&specs).unwrap();
                query.run(&api, Format::Text, false).await
            };
            for failure in ["sign_in", "terms"] {
                let error = run(failure).await.err().unwrap();
                let expected = ToolError::from_batch_api(page_failure(failure));
                assert_eq!(error.json(), expected.json(), "{list}: {failure}");
            }
            for failure in ["refresh_network", "rate_limit", "timeout", "upstream"] {
                let outcome = run(failure).await.unwrap();
                let complete: Vec<_> = outcome
                    .items
                    .iter()
                    .map(|item| (item.pages.affected.complete, item.pages.related.complete))
                    .collect();
                let failed = (list != "advisories", list != "related");
                assert_eq!(complete, [(true, true), failed], "{list}: {failure}");
                let findings = &outcome.items[1].result.as_ref().unwrap().findings;
                assert_eq!(findings.len(), 1, "{list}: {failure}");
            }
        }
    }

    /// Records the selection of each request.
    #[derive(Default)]
    struct Selections(std::sync::Mutex<Vec<Vec<VulnerabilityGroup>>>);

    impl VulnerabilityBatchApi for Selections {
        async fn package_vulnerabilities_batch(
            &self,
            _targets: &[VulnerabilityTarget],
            fields: &[VulnerabilityGroup],
            _include_bundled_only_findings: Option<bool>,
        ) -> Result<Vec<VulnerabilityResult>, ApiError> {
            self.0.lock().unwrap().push(fields.to_vec());
            Err(ApiError::Timeout)
        }
    }

    impl VulnerabilityApi for Selections {
        async fn package_vulnerabilities(
            &self,
            _request: githits_api::VulnerabilityRequest<'_>,
        ) -> Result<githits_api::VulnerabilityReport, ApiError> {
            unreachable!("a failed batch has no pages to complete")
        }
    }

    #[tokio::test]
    async fn only_a_batch_with_a_port_asks_for_upstream_advisories() {
        for (specs, expected) in [
            (vec!["npm:a@1", "vcpkg:b@1"], true),
            (vec!["npm:a@1", "pypi:b@1"], false),
        ] {
            let specs: Vec<_> = specs.into_iter().map(str::to_owned).collect();
            let api = Selections::default();
            for format in [Format::Text, Format::Json] {
                for verbose in [false, true] {
                    let query = VulnerabilityBatchQuery::prepare(&specs).unwrap();
                    assert!(query.run(&api, format, verbose).await.is_err());
                }
            }
            let calls = api.0.into_inner().unwrap();
            assert_eq!(calls.len(), 4);
            for fields in calls {
                let asked = fields.contains(&VulnerabilityGroup::UpstreamAdvisories);
                assert_eq!(asked, expected, "{specs:?}: {fields:?}");
                // A batch has no examples.
                assert!(!fields.contains(&VulnerabilityGroup::NonAffectingExamples));
            }
        }
    }

    /// The error names no finding, so the target states it once.
    #[tokio::test]
    async fn a_failed_analysis_read_is_reported_once_for_its_target() {
        let specs = ["npm:lib@1.0.0".to_owned()];
        let api = Fixture(json!({"results": [{
            "version": "1.0.0", "assessment_status": "affected", "assessment_complete": true,
            "assessment_reasons": [], "coverage_gaps": [],
            "affected_vulnerability_count": 2, "non_affecting_vulnerability_count": 0,
            "upgrade_guidance": null, "unknown_vulnerability_count": 0,
            "upgrade_paths": [], "upgrade_path_details": [],
            "findings": [finding("CVE-1", "One", 5.0), finding("CVE-2", "Two", 5.0)],
            "bundled": {"platform_groups": []},
            "facet_errors": [{"facet": "vulnerabilities.analysis", "code": "TIMEOUT",
                "detail": "Could not read it.", "retryable": true}]
        }]}));
        for verbose in [false, true] {
            let query = VulnerabilityBatchQuery::prepare(&specs).unwrap();
            let outcome = query.run(&api, Format::Json, verbose).await.unwrap();
            let json = outcome.json(verbose, str::to_owned);
            let assessment = &json["results"][0]["assessment"];
            assert_eq!(
                assessment["analysisError"],
                json!({"message": "Could not read it.", "code": "UPSTREAM_ERROR", "retryable": true})
            );
            for row in assessment["findings"].as_array().unwrap() {
                assert!(row.get("analysisError").is_none(), "{row}");
            }
            let query = VulnerabilityBatchQuery::prepare(&specs).unwrap();
            let outcome = query.run(&api, Format::Text, verbose).await.unwrap();
            let options = VulnerabilityTextOptions {
                width: 80,
                color: false,
                verbose,
                syntax: VulnerabilitySyntax::Cli,
            };
            let text = outcome.text(options, str::to_owned);
            let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
            let said = words.matches("The analysis of some findings could not be read");
            assert_eq!(said.count(), usize::from(verbose), "{text}");
        }
    }

    /// Mirrors the TypeScript test: findings follow report order, not service order.
    #[tokio::test]
    async fn lists_every_finding_in_report_order_each_disputed_one_with_its_warning() {
        let order = [
            ("GHSA-m-2", 5.0),
            ("GHSA-c-2", 9.1),
            ("GHSA-h-1", 7.5),
            ("GHSA-c-1", 9.8),
            ("GHSA-l-1", 2.0),
            ("GHSA-m-1", 6.0),
            ("GHSA-h-3", 8.0),
            ("GHSA-l-2", 3.0),
            ("GHSA-h-2", 7.0),
            ("GHSA-c-3", 9.0),
            ("GHSA-m-3", 4.5),
            ("GHSA-l-3", 1.0),
            ("GHSA-z-low", 0.5),
        ];
        let findings: Vec<_> = order
            .iter()
            .map(|(id, score)| {
                let mut row = finding(id, "Finding", *score);
                row["fixed_in_versions"] = if *id == "GHSA-z-low" {
                    json!(["1.0.0"])
                } else {
                    json!(["2.0.0"])
                };
                row
            })
            .collect();
        let api = Fixture(json!({"results": [{
            "version": "1.0.0", "assessment_status": "affected", "assessment_complete": true,
            "assessment_reasons": ["reviewed_fix_disagreement"], "coverage_gaps": [],
            "affected_vulnerability_count": 13, "non_affecting_vulnerability_count": 0,
            "non_affecting_disagreement_count": 1,
            "upgrade_guidance": null, "unknown_vulnerability_count": 0,
            "upgrade_paths": ["2.0.0"], "upgrade_path_details": [], "findings": findings, "bundled": {"platform_groups": []}
        }]}));
        let specs = ["npm:lib@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api, Format::Text, true)
            .await
            .unwrap();
        for syntax in [VulnerabilitySyntax::Cli, VulnerabilitySyntax::Mcp] {
            let text = outcome.text(
                VulnerabilityTextOptions {
                    syntax,
                    verbose: false,
                    color: false,
                    width: 80,
                },
                |_| String::new(),
            );
            let lines: Vec<_> = text.lines().collect();
            let shown: Vec<_> = lines
                .iter()
                .filter_map(|line| {
                    let mut words = line.strip_prefix("  ")?.split_whitespace();
                    words
                        .next()
                        .filter(|word| word.starts_with(char::is_lowercase))?;
                    words.next().filter(|word| word.starts_with("GHSA-"))
                })
                .collect();
            assert_eq!(
                shown,
                [
                    "GHSA-c-1",
                    "GHSA-c-2",
                    "GHSA-c-3",
                    "GHSA-h-3",
                    "GHSA-h-1",
                    "GHSA-h-2",
                    "GHSA-m-1",
                    "GHSA-m-2",
                    "GHSA-m-3",
                    "GHSA-l-2",
                    "GHSA-l-1",
                    "GHSA-l-3",
                    "GHSA-z-low",
                ]
            );
            let disputed = lines
                .iter()
                .position(|line| line.contains("GHSA-z-low"))
                .unwrap();
            // The warning follows the disputed row's title.
            assert!(
                lines[disputed + 1..disputed + 3]
                    .iter()
                    .any(|line| line.starts_with("    GitHub's reviewed advisory")),
                "{text}"
            );
            assert!(!text.contains("not shown"));
            assert!(!text.contains("See which"));
            // The excluded advisory is one call away, on a line of its own.
            let call = match syntax {
                VulnerabilitySyntax::Cli => "npm:lib@1.0.0' --scope disputed",
                VulnerabilitySyntax::Mcp => "advisory_scope=\"disputed\"",
            };
            let at = lines.iter().position(|line| line.contains(call));
            let lead = lines[..at.expect(&text)].join(" ");
            assert!(
                lead.contains("1 non-affecting advisory is disputed"),
                "{text}"
            );
        }
        let json = outcome.json(false, |_| String::new());
        let ids: Vec<_> = json["results"][0]["assessment"]["findings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|finding| finding["osvId"].as_str().unwrap())
            .collect();
        let expected: Vec<_> = order.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids, expected);
    }

    #[tokio::test]
    async fn indents_each_target_and_renders_direct_findings_as_advisory_blocks() {
        let mut high = finding(
            "GHSA-high",
            "Code injection through templates in a deliberately long advisory title",
            8.1,
        );
        high["fixed_in_versions"] = json!(["2.0.0", "2.0.1"]);
        high["aliases"] = json!(["CVE-high", "CVE-high-2", "CVE-high-3"]);
        high["advisory_publications"] = json!([{"original_id": "GHSA-high",
            "source_publisher": "github_project", "url": "https://project.example/GHSA-high"}]);
        let base = json!({
            "assessment_status": "affected", "assessment_reasons": [],
            "non_affecting_vulnerability_count": 0, "upgrade_guidance": null
        });
        let mut bundled = base.clone();
        bundled.as_object_mut().unwrap().extend(
            json!({
                "version": "3.0.0", "assessment_complete": false,
                "coverage_gaps": [{"advisory_count": null,"sample_advisory_ids": null,"check": "range", "reason": "invalid_events",
                    "message": "CVE-gap — The advisory gives no usable commits.",
                    "next_step": "Ask the publisher for ranges.", "retry_at": null,
                    "advisory_id": "CVE-gap"}],
                "affected_vulnerability_count": 0, "unknown_vulnerability_count": 0,
                "upgrade_paths": [], "upgrade_path_details": [], "findings": [],
                "bundled": {"platform_groups": [platform_group("tar", "6.2.1", "CVE-tar", 9.2)]}
            })
            .as_object()
            .unwrap()
            .clone(),
        );
        let mut affected = base;
        affected.as_object_mut().unwrap().extend(
            json!({
                "version": "1.0.0", "assessment_complete": true, "coverage_gaps": [],
                "affected_vulnerability_count": 2, "unknown_vulnerability_count": 0,
                "upgrade_paths": ["2.0.1"], "upgrade_path_details": [],
                "findings": [high, finding("GHSA-medium", "ReDoS", 5.3)],
                "bundled": {"platform_groups": []}
            })
            .as_object()
            .unwrap()
            .clone(),
        );
        let api = Fixture(json!({"results": [bundled, affected]}));
        let specs = ["npm:tool@3.0.0".to_owned(), "npm:lib@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api, Format::Text, true)
            .await
            .unwrap();
        let sized = |syntax, verbose, width| VulnerabilityTextOptions {
            syntax,
            verbose,
            color: false,
            width,
        };
        let options = |syntax, verbose| sized(syntax, verbose, 60);
        let cli = outcome.text(options(VulnerabilitySyntax::Cli, false), |_| String::new());
        assert_eq!(
            cli,
            [
                "Vulnerabilities: 2 of 2 targets affected; 1 assessment",
                "incomplete.",
                "",
                "[1] npm:tool@3.0.0",
                "  1 advisory affects bundled components (1 high); none are",
                "  known to affect the package itself.",
                "",
                "  Affected bundled components (Linux x64)",
                "    tar 6.2.1: 1 advisory, 1 high (highest 9.2)",
                "      IDs: CVE-tar",
                "",
                "  1 undecided advisory",
                "    The advisory gives no usable commits. Ask the publisher",
                "    for ranges.",
                "    Details: githits vulns CVE-gap",
                "",
                "[2] npm:lib@1.0.0",
                "  2 advisories affect this version (1 high, 1 medium).",
                "  Version 2.0.1 fixes both advisories.",
                "",
                "  githits pkg upgrade-review 'npm:lib@1.0.0' --to '2.0.1'",
                "",
                "  high    GHSA-high  CVE-high, CVE-high-2, +1 alias",
                "    Code injection through templates in a deliberately long",
                "    advisory title",
                "    fixed in 2.0.0, 2.0.1 (source-reported)",
                "    GitHub  https://project.example/GHSA-high",
                "",
                "  medium  GHSA-medium",
                "    ReDoS",
                "    fix      none reported",
                "    https://osv.example/GHSA-medium",
            ]
            .join("\n"),
        );
        let mcp = outcome.text(options(VulnerabilitySyntax::Mcp, false), |_| String::new());
        assert!(!mcp.contains("Details:"));
        assert!(mcp.contains(
            "  Version 2.0.1 fixes both advisories.\n\n  pkg_upgrade_review registry=\"npm\" package_name=\"lib\" current_version=\"1.0.0\" target_version=\"2.0.1\""
        ));
        let verbose = outcome.text(options(VulnerabilitySyntax::Cli, true), |_| String::new());
        let lines: Vec<_> = verbose.lines().collect();
        assert!(lines.contains(&"    Details: githits vulns CVE-gap"));
        let high = lines
            .iter()
            .position(|line| *line == "  high    GHSA-high [1]")
            .unwrap();
        // Verbose blocks cite the single report's sources section instead of URLs.
        assert_eq!(
            lines[high + 1..high + 7],
            [
                "    Code injection through templates in a deliberately long",
                "    advisory title",
                "    fixed in     2.0.0, 2.0.1 (source-reported)",
                "    aliases      CVE-high, CVE-high-2, CVE-high-3",
                "    severity     8.1 (CVSS)",
                "",
            ]
        );
        assert!(lines.contains(&"    https://osv.example/GHSA-medium"));
        // Narrow terminals wrap detail values under their value column.
        let narrow = outcome.text(sized(VulnerabilitySyntax::Cli, false, 40), |_| {
            String::new()
        });
        let narrow: Vec<_> = narrow.lines().collect();
        let high = narrow
            .iter()
            .position(|line| *line == "  high    GHSA-high  CVE-high, CVE-high-2, +1 alias")
            .unwrap();
        assert_eq!(
            narrow[high + 1..high + 8],
            [
                "    Code injection through templates in",
                "    a deliberately long advisory title",
                "    fixed in 2.0.0",
                "             2.0.1 (source-reported)",
                "    GitHub",
                "      https://project.example/GHSA-high",
                "",
            ]
        );
        let narrow = outcome.text(sized(VulnerabilitySyntax::Cli, true, 40), |_| String::new());
        let narrow: Vec<_> = narrow.lines().collect();
        let high = narrow
            .iter()
            .position(|line| *line == "  high    GHSA-high [1]")
            .unwrap();
        assert_eq!(
            narrow[high + 3..high + 8],
            [
                "    fixed in     2.0.0",
                "                 2.0.1 (source-reported)",
                "    aliases      CVE-high, CVE-high-2",
                "                 CVE-high-3",
                "    severity     8.1 (CVSS)",
            ]
        );
        assert!(!verbose.contains("https://osv.example/GHSA-high"));
        assert!(
            verbose
                .ends_with("\n\nAdvisory sources\n  [1] GitHub: https://project.example/GHSA-high")
        );
    }
}

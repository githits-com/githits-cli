use super::{
    VulnerabilitySyntax, VulnerabilityTextOptions, malformed,
    project::severity_band,
    text::{
        advisory_sources, batch_advisory_blocks, batch_bundled_lines, compact_coverage_gaps, prose,
        upgrade_review_action, verbose_coverage_gaps, verbose_flag,
    },
};
use crate::format::sanitize;
use crate::publications::{Links, primary};
use crate::{Target, ToolError, has_retry_guidance, wrap_terminal_prose};
use githits_api::{
    VulnerabilityAdvisory, VulnerabilityAssessment, VulnerabilityBatchApi, VulnerabilityFinding,
    VulnerabilityProblem, VulnerabilityPublication, VulnerabilityResult, VulnerabilityTarget,
};
use serde_json::{Value, json};
use std::collections::HashSet;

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

    pub async fn run(
        self,
        api: &impl VulnerabilityBatchApi,
    ) -> Result<VulnerabilityBatchOutcome<'a>, ToolError> {
        let mut results = api
            .package_vulnerabilities_batch(&self.targets)
            .await
            .map_err(ToolError::from_batch_api)?;
        if results.len() != self.specs.len() {
            return Err(malformed());
        }
        for assessment in results.iter_mut().flatten() {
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
        Ok(VulnerabilityBatchOutcome {
            items: self
                .specs
                .iter()
                .zip(self.targets)
                .zip(results)
                .map(|((spec, target), result)| BatchItem {
                    spec,
                    package_name: target.name,
                    result,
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
            .map(|BatchItem { spec: target, result, .. }| match result {
                Ok(assessment) => {
                    let mut row = json!({"target": target, "assessment": assessment});
                    for (index, finding) in assessment.findings.iter().enumerate() {
                        if let Some(score) = finding.severity_score {
                            row["assessment"]["findings"][index]["severityScore"] =
                                crate::format::json_score(score);
                        }
                    }
                    for (index, group) in assessment.bundled_advisory_groups.iter().enumerate() {
                        if let Some(score) = group.component_severity_summary.highest_score {
                            row["assessment"]["bundledAdvisoryGroups"][index]["componentSeveritySummary"]
                                ["highestScore"] = crate::format::json_score(score);
                        }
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
            })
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
        let total = self.items.len();
        let complete = self
            .items
            .iter()
            .filter(|item| item.result.as_ref().is_ok_and(is_complete))
            .count();
        let failed = self.failed();
        let summary = if failed == total {
            format!("Vulnerability assessments incomplete: all {total} lookups failed.")
        } else {
            format!(
                "Vulnerability assessments: {complete}/{total} complete, {} incomplete, {failed} failed",
                total - complete - failed
            )
        };
        let wrap = |line: &str| wrap_terminal_prose(line, options.width);
        let mut output = vec![wrap(&summary)];
        // One numbered sources section for the batch, as in single reports.
        let mut links = Links::default();
        for (
            index,
            BatchItem {
                spec: target,
                package_name,
                result,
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
                target,
                package_name,
                assessment,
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
    target: &str,
    package_name: &str,
    assessment: &VulnerabilityAssessment,
    options: VulnerabilityTextOptions,
) -> Vec<String> {
    let body_width = body_width(options);
    let wrap = |line: &str| wrap_terminal_prose(line, body_width);
    let mut lines = Vec::new();
    let requested = target.rsplit_once('@').map(|(_, version)| version.trim());
    match assessment.version.as_deref() {
        Some(version) if Some(version) != requested => {
            lines.push(format!("Inspected version: {version}"));
        }
        None => lines.push("Inspected version unconfirmed.".into()),
        _ => {}
    }
    lines.push(assessment_summary(assessment));
    let notices = crate::format::lifecycle::release_sections(
        assessment.lifecycle.as_ref(),
        assessment.version.as_deref().unwrap_or_default(),
        body_width,
        options.verbose,
        false,
        verbose_flag(options.syntax),
    );
    let summary_end = lines.len();
    let notice = super::reviewed_fix_notice(&assessment.assessment_reasons);
    let matches = |finding: &VulnerabilityFinding| {
        finding.assessment_status == "affected"
            && assessment
                .version
                .as_ref()
                .is_some_and(|version| finding.fixed_in_versions.contains(version))
    };
    if options.verbose || assessment.coverage_gaps.is_empty() {
        let reasons = assessment
            .assessment_reasons
            .iter()
            .filter_map(|reason| super::assessment_reason(reason))
            .collect::<Vec<_>>();
        if !assessment.assessment_complete
            && !assessment.assessment_reasons.is_empty()
            && notice.is_none()
            && reasons.is_empty()
            && assessment.coverage_gaps.is_empty()
        {
            lines.push(format!("{}.", super::INCOMPLETE_ASSESSMENT));
        }
        lines.extend(reasons.into_iter().map(str::to_owned));
    }
    let lookup = options.syntax == VulnerabilitySyntax::Cli;
    lines.extend(if options.verbose {
        verbose_coverage_gaps(&assessment.coverage_gaps, lookup)
    } else {
        compact_coverage_gaps(&assessment.coverage_gaps, lookup)
    });
    let mut head = lines.iter().map(|line| wrap(line)).collect::<Vec<_>>();
    if notice.is_some() && !assessment.findings.iter().any(matches) {
        let inspected = match (target.rsplit_once('@'), assessment.version.as_ref()) {
            (Some((name, _)), Some(version)) => format!("{name}@{version}"),
            _ => target.to_string(),
        };
        head.insert(
            summary_end,
            super::reviewed_fix_pointer(&inspected, options.syntax, body_width),
        );
    }
    if !notices.is_empty() {
        let separator = if head.len() > summary_end { "\n" } else { "" };
        head.insert(
            summary_end,
            wrap(&format!("\n{}{separator}", notices.join("\n\n"))),
        );
    }
    let rows: Vec<_> = assessment
        .findings
        .iter()
        .map(|finding| batch_advisory(finding, notice.is_some() && matches(finding)))
        .collect();
    let listed = batch_advisory_blocks(links, &rows, options);
    // A capped finding's reviewed-fix disagreement stays visible above the list,
    // as in a single report.
    let hidden_disputes: Vec<_> = listed
        .hidden_indices
        .iter()
        .map(|&index| &assessment.findings[index])
        .filter(|finding| matches(finding))
        .map(|finding| sanitize(&finding.osv_id))
        .collect();
    if let Some(notice) = notice
        && !hidden_disputes.is_empty()
    {
        head.insert(
            summary_end,
            wrap(&format!("{}: {notice}", hidden_disputes.join(", "))),
        );
    }
    // Rows are located by ID; full blocks also name a source without a publication.
    let findings: Vec<String> = if listed.rows {
        let mut blocks = vec![
            listed
                .blocks
                .into_iter()
                .map(|(_, block)| block)
                .collect::<Vec<_>>()
                .join("\n"),
        ];
        blocks.extend(listed.hidden.map(|line| indent(&line).join("\n")));
        blocks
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
    let mut tail: Vec<_> = batch_bundled_lines(
        package_name,
        assessment,
        options.verbose,
        options.syntax == VulnerabilitySyntax::Cli,
    )
    .iter()
    .map(|line| wrap(line))
    .collect();
    let verified: HashSet<_> = assessment
        .bundled_upgrade_guidance
        .iter()
        .flat_map(|guidance| &guidance.candidates)
        .filter(|candidate| candidate.status == "verified")
        .map(|candidate| candidate.version.as_str())
        .collect();
    let upgrades: Vec<_> = assessment
        .upgrade_paths
        .iter()
        .map(String::as_str)
        .filter(|version| !verified.contains(version))
        .collect();
    if !upgrades.is_empty() {
        tail.push(wrap(&format!(
            "Verified {}: {}",
            if upgrades.len() == 1 {
                "upgrade"
            } else {
                "upgrades"
            },
            upgrades.join(", ")
        )));
    }
    let affected_bundled = assessment.assessment_status == "affected"
        && !assessment.bundled_advisory_groups.is_empty();
    if let (Some(version), Ok(pin)) = (assessment.version.as_deref(), Target::parse(target))
        && (!assessment.upgrade_paths.is_empty()
            || affected_bundled
            || assessment
                .findings
                .iter()
                .any(|finding| finding.assessment_status == "affected"))
    {
        let review = match assessment.upgrade_paths.as_slice() {
            [] => bundled_review_target(assessment),
            [only] => Some(only.as_str()),
            _ => None,
        };
        tail.push(upgrade_review_action(
            pin.registry,
            &pin.name,
            version,
            review,
            options.syntax,
        ));
    }
    let mut body: Vec<String> = head.iter().flat_map(|text| indent(text)).collect();
    // Upgrades lead the findings, as in a single report, unless bundled
    // guidance names their target after the findings.
    let lead = assessment.bundled_advisory_groups.is_empty() && !tail.is_empty();
    if lead {
        body.push(String::new());
        body.extend(tail.iter().flat_map(|text| indent(text)));
    }
    for block in &findings {
        body.push(String::new());
        body.push(block.clone());
    }
    if !lead {
        if !findings.is_empty() && !tail.is_empty() {
            body.push(String::new());
        }
        body.extend(tail.iter().flat_map(|text| indent(text)));
    }
    body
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
    }
}

/// The one bundled candidate worth reviewing: it fixes an installed component
/// with a verified or partial verdict and no platform requirement.
fn bundled_review_target(assessment: &VulnerabilityAssessment) -> Option<&str> {
    let mut reviewable = assessment
        .bundled_upgrade_guidance
        .iter()
        .flat_map(|guidance| &guidance.candidates)
        .filter(|candidate| {
            matches!(candidate.status.as_str(), "verified" | "partial")
                && candidate.required_glibc_version.is_none()
                && candidate.components.iter().any(|c| c.fixes_component)
        });
    match (reviewable.next(), reviewable.next()) {
        (Some(only), None) => Some(only.version.as_str()),
        _ => None,
    }
}

fn finding_breakdown(findings: &[VulnerabilityFinding]) -> String {
    if findings.len() < 2 {
        return String::new();
    }
    let mut counts = [0usize; 6];
    for finding in findings {
        let index = if finding.is_malicious {
            0
        } else {
            match severity_band(finding.severity_score) {
                Some("critical") => 1,
                Some("high") => 2,
                Some("medium") => 3,
                Some("low") => 4,
                _ => 5,
            }
        };
        counts[index] += 1;
    }
    let parts: Vec<_> = ["MALWARE", "critical", "high", "medium", "low", "unrated"]
        .iter()
        .zip(counts)
        .filter(|(_, count)| *count > 0)
        .map(|(label, count)| format!("{count} {label}"))
        .collect();
    format!(" | {}", parts.join(", "))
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

fn assessment_summary(assessment: &VulnerabilityAssessment) -> String {
    let complete = is_complete(assessment);
    match assessment.assessment_status.as_str() {
        "unsupported" => return "Direct vulnerability assessment unsupported.".into(),
        "not_assessed" => return "Direct vulnerability assessment unavailable.".into(),
        "non_affecting" if complete && assessment.findings.is_empty() => {
            return "No known direct vulnerabilities found.".into();
        }
        _ => {}
    }
    let affected = assessment.affected_vulnerability_count;
    let unknown = assessment.unknown_vulnerability_count;
    let bundled = !assessment.bundled_advisory_groups.is_empty();
    let bundled_only = bundled && affected == 0 && assessment.assessment_status == "affected";
    let direct = if bundled { " direct" } else { "" };
    let breakdown = finding_breakdown(&assessment.findings);
    if complete {
        if bundled_only {
            "Affected through bundled code.".into()
        } else {
            format!("{affected}{direct} affected{breakdown}")
        }
    } else {
        let bundled_verdict = if bundled_only {
            "Affected through bundled code.\n"
        } else {
            ""
        };
        format!(
            "{bundled_verdict}Assessment incomplete | {affected}{direct} affected, {unknown}{direct} unknown{breakdown}"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::VulnerabilitySyntax;
    use githits_api::ApiError;

    struct Fixture(Value);

    impl VulnerabilityBatchApi for Fixture {
        async fn package_vulnerabilities_batch(
            &self,
            _targets: &[VulnerabilityTarget],
        ) -> Result<Vec<VulnerabilityResult>, ApiError> {
            let rows = self.0["results"].as_array().unwrap();
            Ok(rows
                .iter()
                .map(|row| serde_json::from_value(row.clone()).unwrap())
                .map(Ok)
                .collect())
        }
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

    /// Mirrors the TypeScript test: compact CLI names a group's IDs once, in a capped lookup.
    #[tokio::test]
    async fn names_grouped_advisories_once_with_a_capped_cli_lookup() {
        let guidance = "Fix status uncertain. Check affected releases or patch history.";
        for (count, note) in [
            (1, ""),
            (3, ""),
            (4, "\n    1 advisory not shown; --verbose lists all 4."),
        ] {
            let ids = (1..=count)
                .map(|index| format!("CVE-{index}"))
                .collect::<Vec<_>>();
            let gaps = ids
                .iter()
                .map(|id| {
                    json!({"check": "shipped_components", "reason": "diverged_git_fix_boundary",
                        "message": "The fix status is uncertain.",
                        "next_step": "Check affected releases or patch history.",
                        "retry_at": null, "advisory_id": id})
                })
                .collect::<Vec<_>>();
            let row = json!({
                "version": "1.0.0", "assessment_status": "unknown", "assessment_reasons": [],
                "assessment_complete": false, "coverage_gaps": gaps,
                "affected_vulnerability_count": 0, "unknown_vulnerability_count": 0,
                "non_affecting_vulnerability_count": 0, "upgrade_paths": [], "findings": [],
                "upgrade_guidance": null, "bundled": {"groups": []}
            });
            let api = Fixture(json!({"results": [row]}));
            let specs = ["npm:demo@1.0.0".to_owned()];
            let outcome = VulnerabilityBatchQuery::prepare(&specs)
                .unwrap()
                .run(&api)
                .await
                .unwrap();
            let render = |syntax, verbose| {
                let options = VulnerabilityTextOptions {
                    syntax,
                    verbose,
                    color: false,
                    width: 100,
                };
                outcome.text(options, |_| String::new())
            };
            let cli = render(VulnerabilitySyntax::Cli, false);
            let shown = ids.iter().take(3).cloned().collect::<Vec<_>>().join(" ");
            assert!(
                cli.contains(&format!(
                    "\n    {guidance}\n    Details: githits vulns {shown}{note}"
                )),
                "{cli}"
            );
            assert_eq!(cli.matches("CVE-").count(), count.min(3));
            let label = if count > 3 {
                format!("{count} (CVE-1, CVE-2, CVE-3 +{} more)", count - 3)
            } else {
                ids.join(", ")
            };
            let mcp = render(VulnerabilitySyntax::Mcp, false);
            assert!(mcp.contains(&format!("\n    {label}: {guidance}")), "{mcp}");
            assert!(!mcp.contains("Details:"));
            let verbose = render(VulnerabilitySyntax::Cli, true);
            let lookups = verbose
                .lines()
                .filter(|line| line.contains("Details: "))
                .collect::<Vec<_>>();
            let expected = ids
                .iter()
                .map(|id| format!("  Details: githits vulns {id}"))
                .collect::<Vec<_>>();
            assert_eq!(lookups, expected);
        }
    }

    /// Mirrors the TypeScript test: a narrow capped lookup wraps between IDs.
    #[tokio::test]
    async fn narrow_capped_lookup_wraps_between_ids_and_keeps_the_separator() {
        let ids = [
            "-GHSA-dash",
            "CVE-2026-100001",
            "CVE-2026-100002",
            "CVE-2026-100003",
        ];
        let gaps = ids
            .iter()
            .map(|id| {
                json!({"check": "shipped_components", "reason": "diverged_git_fix_boundary",
                    "message": "The fix status is uncertain.",
                    "next_step": "Check affected releases or patch history.",
                    "retry_at": null, "advisory_id": id})
            })
            .collect::<Vec<_>>();
        let row = json!({
            "version": "1.0.0", "assessment_status": "unknown", "assessment_reasons": [],
            "assessment_complete": false, "coverage_gaps": gaps,
            "affected_vulnerability_count": 0, "unknown_vulnerability_count": 0,
            "non_affecting_vulnerability_count": 0, "upgrade_paths": [], "findings": [],
            "upgrade_guidance": null, "bundled": {"groups": []}
        });
        let api = Fixture(json!({"results": [row]}));
        let specs = ["npm:demo@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api)
            .await
            .unwrap();
        let options = VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose: false,
            color: false,
            width: 40,
        };
        let text = outcome.text(options, |_| String::new());
        let lines: Vec<_> = text.lines().collect();
        let row = lines
            .iter()
            .position(|line| *line == "  4 unresolved advisory checks")
            .unwrap_or_else(|| panic!("{text}"));
        // A leading-dash ID keeps the `--` separator; wrapping breaks only between words.
        assert_eq!(
            lines[row + 1..],
            [
                "    Fix status uncertain. Check affected",
                "    releases or patch history.",
                "    Details: githits vulns -- -GHSA-dash",
                "    CVE-2026-100001 CVE-2026-100002",
                "    1 advisory not shown; --verbose",
                "    lists all 4.",
            ],
            "{text}"
        );
    }

    /// Mirrors the TypeScript test: only a single qualifying candidate names the review target.
    #[tokio::test]
    async fn keeps_the_bundled_review_target_open_unless_exactly_one_candidate_qualifies() {
        let candidate = |version: &str, status: &str, fixes: bool, glibc: Option<&str>| {
            json!({
                "version": version, "status": status, "required_glibc_version": glibc,
                "coverage_gaps": [],
                "components": [{"component": "tar", "installed_versions": ["6.2.1"],
                    "fixes_component": fixes, "cleared_advisory_count": u8::from(fixes)}]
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
                "non_affecting_vulnerability_count": 0, "upgrade_paths": [], "findings": [],
                "bundled": {"groups": [{"component": "tar", "installed_versions": ["6.2.1"],
                    "advisory_count": 1, "component_severity": {"highest_score": 9.0}}]},
                "upgrade_guidance": {"status": "complete", "coverage_gaps": [],
                    "candidates": candidates}
            });
            let api = Fixture(json!({"results": [row]}));
            let specs = ["npm:form-data@4.0.7".to_owned()];
            let outcome = VulnerabilityBatchQuery::prepare(&specs)
                .unwrap()
                .run(&api)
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
            assert!(
                text.contains("  githits pkg upgrade-review 'npm:form-data@4.0.7' --to TARGET"),
                "{label}: {text}"
            );
        }
    }

    /// Mirrors the TypeScript batch layout test so both hosts render the same text.
    #[tokio::test]
    async fn many_findings_render_as_capped_rows_after_the_upgrade() {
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
            "unknown_vulnerability_count": 0, "upgrade_paths": ["2.0.0"],
            "findings": findings, "bundled": {"groups": []}
        }]}));
        let specs = ["npm:lib@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api)
            .await
            .unwrap();
        for (syntax, flag) in [
            (VulnerabilitySyntax::Cli, "--verbose"),
            (VulnerabilitySyntax::Mcp, "verbose=true"),
        ] {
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
            assert!(text.contains("GHSA-row-09") && !text.contains("GHSA-row-10"));
            assert!(text.contains(&format!("  2 advisories not shown; {flag} lists all 12.")));
            assert!(!text.contains("https://osv.example"));
            let verbose = outcome.text(
                VulnerabilityTextOptions {
                    verbose: true,
                    ..options
                },
                |_| String::new(),
            );
            assert!(verbose.contains("GHSA-row-11") && !verbose.contains("not shown"));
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
            "unknown_vulnerability_count": 0, "upgrade_paths": ["2.0.0"],
            "findings": findings, "bundled": {"groups": []}
        }]}));
        let specs = ["npm:lib@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api)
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

    /// Mirrors the TypeScript test: the cap follows report order, not service order.
    #[tokio::test]
    async fn caps_findings_in_report_order_and_keeps_a_capped_disagreement_visible() {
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
            "upgrade_guidance": null, "unknown_vulnerability_count": 0,
            "upgrade_paths": ["2.0.0"], "findings": findings, "bundled": {"groups": []}
        }]}));
        let specs = ["npm:lib@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api)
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
                    "GHSA-c-1", "GHSA-c-2", "GHSA-c-3", "GHSA-h-1", "GHSA-h-2", "GHSA-h-3",
                    "GHSA-m-1", "GHSA-m-2", "GHSA-m-3", "GHSA-l-1",
                ]
            );
            let warning = lines
                .iter()
                .position(|line| line.starts_with("  GHSA-z-low: GitHub's reviewed advisory"))
                .unwrap();
            let first = lines
                .iter()
                .position(|line| line.contains("GHSA-c-1"))
                .unwrap();
            assert!(warning < first);
            assert!(text.contains("3 advisories not shown"));
            assert!(!text.contains("See which"));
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
                "coverage_gaps": [{"check": "range", "reason": "invalid_events",
                    "message": "CVE-gap — The advisory gives no usable commits.",
                    "next_step": "Ask the publisher for ranges.", "retry_at": null,
                    "advisory_id": "CVE-gap"}],
                "affected_vulnerability_count": 0, "unknown_vulnerability_count": 0,
                "upgrade_paths": [], "findings": [],
                "bundled": {"groups": [{"component": "tar", "installed_versions": ["6.2.1"],
                    "advisory_count": 1, "component_severity": {"highest_score": 9.2}}]}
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
                "upgrade_paths": ["2.0.1"],
                "findings": [high, finding("GHSA-medium", "ReDoS", 5.3)],
                "bundled": {"groups": []}
            })
            .as_object()
            .unwrap()
            .clone(),
        );
        let api = Fixture(json!({"results": [bundled, affected]}));
        let specs = ["npm:tool@3.0.0".to_owned(), "npm:lib@1.0.0".to_owned()];
        let outcome = VulnerabilityBatchQuery::prepare(&specs)
            .unwrap()
            .run(&api)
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
                "Vulnerability assessments: 1/2 complete, 1 incomplete, 0",
                "failed",
                "",
                "[1] npm:tool@3.0.0",
                "  Affected through bundled code.",
                "  Assessment incomplete | 0 direct affected, 0 direct",
                "  unknown",
                "  1 unresolved advisory check",
                "    The advisory gives no usable commits. Ask the publisher",
                "    for ranges.",
                "    Details: githits vulns CVE-gap",
                "  Potentially affected bundled components",
                "    tar 6.2.1: 1 advisory | highest critical 9.2",
                "  githits pkg upgrade-review 'npm:tool@3.0.0' --to TARGET",
                "",
                "[2] npm:lib@1.0.0",
                "  2 affected | 1 high, 1 medium",
                "",
                "  Verified upgrade: 2.0.1",
                "  githits pkg upgrade-review 'npm:lib@1.0.0' --to '2.0.1'",
                "",
                "  high    GHSA-high  CVE-high, CVE-high-2, +1 alias",
                "    Code injection through templates in a deliberately long",
                "    advisory title",
                "    fixed in 2.0.0, 2.0.1 (source-reported)",
                "    GITHUB_PROJECT  https://project.example/GHSA-high",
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
            "  Verified upgrade: 2.0.1\n  pkg_upgrade_review registry=\"npm\" package_name=\"lib\" current_version=\"1.0.0\" target_version=\"2.0.1\""
        ));
        let verbose = outcome.text(options(VulnerabilitySyntax::Cli, true), |_| String::new());
        let lines: Vec<_> = verbose.lines().collect();
        assert!(lines.contains(&"  Details: githits vulns CVE-gap"));
        let high = lines
            .iter()
            .position(|line| *line == "  high    GHSA-high [1]  CVE-high, CVE-high-2, +1 alias")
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
                "    GITHUB_PROJECT",
                "      https://project.example/GHSA-high",
                "",
            ]
        );
        let narrow = outcome.text(sized(VulnerabilitySyntax::Cli, true, 40), |_| String::new());
        let narrow: Vec<_> = narrow.lines().collect();
        let high = narrow
            .iter()
            .position(|line| *line == "  high    GHSA-high [1]  CVE-high, CVE-high-2, +1 alias")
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
        assert!(verbose.ends_with(
            "\n\nAdvisory sources\n  [1] GHSA-high (GITHUB_PROJECT) -\n      https://project.example/GHSA-high"
        ));
    }
}

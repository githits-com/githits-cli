use super::{
    VulnerabilityTextOptions, malformed,
    text::{batch_bundled_lines, compact_coverage_gaps, verbose_coverage_gaps},
};
use crate::{Target, ToolError, has_retry_guidance, wrap_terminal_prose};
use githits_api::{
    VulnerabilityAssessment, VulnerabilityBatchApi, VulnerabilityProblem, VulnerabilityResult,
    VulnerabilityTarget,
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
        options: VulnerabilityTextOptions,
        retry: impl Fn(&str) -> String,
    ) -> String {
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
                    if let Some(recovery) = version_error(target, error, &retry) {
                        output.push(recovery.text(options.width, None));
                        continue;
                    }
                    output.push(wrap(&format!("Error ({}): {}", error.code, error.detail)));
                    if error.retryable == Some(true) && !has_retry_guidance(&error.detail) {
                        output.push("Try again.".into());
                    }
                    continue;
                }
                Ok(assessment) => assessment,
            };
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
                options.width.max(20),
                options.verbose,
                false,
            );
            let summary_end = lines.len();
            let notice = super::reviewed_fix_notice(&assessment.assessment_reasons);
            let matches = |finding: &githits_api::VulnerabilityFinding| {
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
            lines.extend(if options.verbose {
                verbose_coverage_gaps(&assessment.coverage_gaps)
            } else {
                compact_coverage_gaps(&assessment.coverage_gaps)
            });
            let missing_fixes = assessment
                .findings
                .iter()
                .filter(|finding| finding.fixed_in_versions.is_empty())
                .count();
            let summarize_missing = !options.verbose && missing_fixes > 1;
            if summarize_missing {
                lines.push(format!(
                    "No source-reported fix for {missing_fixes} of {} findings.",
                    assessment.findings.len()
                ));
            }
            for f in &assessment.findings {
                let score = f
                    .severity_score
                    .map(|s| format!(" | {} {s}", f.severity_type.as_deref().unwrap_or("score")))
                    .unwrap_or_else(|| " | severity unknown".into());
                lines.push(format!(
                    "{} | {}{}{}",
                    f.osv_id,
                    f.assessment_status,
                    score,
                    if f.is_malicious { " | malicious" } else { "" }
                ));
                if let Some(title) = f.summary.as_deref().map(super::text::prose)
                    && super::visible_summary(Some(&title)).is_some()
                {
                    lines.push(title);
                }
                if !f.fixed_in_versions.is_empty() {
                    lines.push(format!(
                        "Source-reported fixes: {}",
                        super::text::list(&f.fixed_in_versions)
                    ));
                } else if !summarize_missing {
                    lines.push("Fix not reported".into());
                }
                if let Some(notice) = notice
                    && matches(f)
                {
                    lines.push(format!("{}: {notice}", f.osv_id));
                }
                if !options.verbose {
                    let primary = crate::publications::primary_by(
                        &f.osv_id,
                        f.advisory_publications
                            .iter()
                            .filter(|p| !p.original_id.is_empty()),
                        |p| (&p.original_id, &p.source_publisher, &p.url),
                    );
                    lines.push(primary.map_or(&f.source_url, |p| &p.url).clone());
                    continue;
                }
                if !f.aliases.is_empty() {
                    lines.push(format!("Aliases: {}", f.aliases.join(", ")));
                }
                lines.push(f.source_url.clone());
                let mut seen = std::collections::HashSet::from([&f.source_url]);
                for publication in &f.advisory_publications {
                    if seen.insert(&publication.url) {
                        lines.push(format!(
                            "{} {}",
                            publication.source_publisher, publication.url
                        ));
                    }
                }
            }
            lines.extend(batch_bundled_lines(
                package_name,
                assessment,
                options.verbose,
            ));
            let verified: std::collections::HashSet<_> = assessment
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
                lines.push(format!("Verified upgrades: {}", upgrades.join(", ")));
            }
            let mut lines = lines.iter().map(|line| wrap(line)).collect::<Vec<_>>();
            if notice.is_some() && !assessment.findings.iter().any(matches) {
                let inspected = match (target.rsplit_once('@'), assessment.version.as_ref()) {
                    (Some((name, _)), Some(version)) => format!("{name}@{version}"),
                    _ => target.to_string(),
                };
                lines.insert(
                    summary_end,
                    super::reviewed_fix_pointer(&inspected, options.syntax, options.width),
                );
            }
            if !notices.is_empty() {
                let separator = if lines.len() > summary_end { "\n" } else { "" };
                lines.insert(
                    summary_end,
                    wrap(&format!("\n{}{separator}", notices.join("\n\n"))),
                );
            }
            output.extend(lines);
        }
        output.join("\n")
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
    if complete {
        if bundled_only {
            "Affected through bundled code.".into()
        } else {
            format!("{affected}{direct} affected")
        }
    } else {
        let bundled_verdict = if bundled_only {
            "Affected through bundled code.\n"
        } else {
            ""
        };
        format!(
            "{bundled_verdict}Assessment incomplete | {affected}{direct} affected, {unknown}{direct} unknown"
        )
    }
}

mod batch;
mod details;
pub use batch::{VulnerabilityBatchOutcome, VulnerabilityBatchQuery};
mod project;
pub(crate) use project::severity_band;
pub use project::{encode_uri_component, visible_summary};
pub(crate) mod source_checks;
mod text;

pub(crate) use text::{
    INCOMPLETE_ASSESSMENT, NO_DEPENDENCY_MATCH, advisory_gap_message, advisory_lookup_command,
    assessment_reason, compact_coverage_gaps, keep_lookup_whole, no_severity_match,
    reviewed_fix_notice, reviewed_fix_pointer, severity_filter_hint, severity_name,
};
pub use text::{VulnerabilitySyntax, VulnerabilityTextOptions};

use crate::{ApiError, Format, Target, ToolError};
use githits_api::{
    VulnerabilityAdvisories, VulnerabilityAdvisory, VulnerabilityApi, VulnerabilityBundledGroup,
    VulnerabilityFilters, VulnerabilityGroup, VulnerabilityPackage, VulnerabilityReport,
    VulnerabilityRequest, VulnerabilityScope, VulnerabilitySeverity, VulnerabilitySummary,
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

use VulnerabilityGroup::{Advisories, Bundled, Coverage, Related, UpgradePaths};
use VulnerabilityScope::{Affected, All, NonAffecting, Unknown};
use VulnerabilitySeverity::{Critical, High, Low, Medium};

#[derive(Debug, Deserialize)]
pub struct VulnerabilityInput {
    #[serde(default)]
    pub target: String,
    pub min_severity: Option<String>,
    pub advisory_scope: Option<String>,
    pub include_withdrawn: Option<bool>,
    pub include_transitive: Option<bool>,
    pub details: Option<bool>,
    pub verbose: Option<bool>,
    #[serde(default)]
    pub format: Format,
}

pub struct VulnerabilityQuery {
    target: Target,
    scope: Option<VulnerabilityScope>,
    min_severity: Option<VulnerabilitySeverity>,
    include_withdrawn: Option<bool>,
    verbose: bool,
    details: bool,
    json_output: bool,
    include_transitive: bool,
}

struct RelatedAdvisories {
    entries: Vec<VulnerabilityAdvisory>,
    total_count: u64,
}

pub struct VulnerabilityOutcome {
    query: VulnerabilityQuery,
    sources: details::Sources,
    lifecycle: Option<githits_api::Lifecycle>,
    package: VulnerabilityPackage,
    summary: VulnerabilitySummary,
    undecided_bundled: Option<usize>,
    advisories: Vec<VulnerabilityAdvisory>,
    transitive: Option<githits_api::VulnerabilityTransitive>,
    related: Option<RelatedAdvisories>,
    bundled: Vec<VulnerabilityBundledGroup>,
    bundled_advisories: HashMap<String, VulnerabilityAdvisory>,
    upgrade_paths: Vec<String>,
    guidance: Option<githits_api::VulnerabilityUpgradeGuidance>,
}

pub fn supports_registry(registry: &str) -> bool {
    !registry.eq_ignore_ascii_case("zig")
}

impl VulnerabilityInput {
    pub fn prepare(self) -> Result<VulnerabilityQuery, ToolError> {
        self.prepare_for(VulnerabilitySyntax::Cli)
    }

    pub fn prepare_for(self, syntax: VulnerabilitySyntax) -> Result<VulnerabilityQuery, ToolError> {
        let target = Target::parse(&self.target)?;
        if !supports_registry(target.registry) {
            return Err(ToolError::argument(
                "pkg vulns only supports npm, pypi, hex, crates, nuget, maven, vcpkg, packagist, rubygems, go, swift, and pub. Got: zig.",
            ));
        }
        let target = target.normalise_for_report()?;
        let min_severity = self
            .min_severity
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .map(|raw| match raw.trim().to_ascii_lowercase().as_str() {
                "low" => Ok(Low),
                "medium" => Ok(Medium),
                "high" => Ok(High),
                "critical" => Ok(Critical),
                _ => Err(ToolError::argument(format!(
                    "Unsupported severity '{raw}'. Expected one of: low, medium, high, critical."
                ))),
            })
            .transpose()?;
        let scope = self.advisory_scope.as_deref().filter(|value| !value.trim().is_empty())
            .map(|raw| match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
                "affected" => Ok(Affected),
                "non_affecting" => Ok(NonAffecting),
                "unknown" => Ok(Unknown),
                "all" => Ok(All),
                "disputed" => Err(disputed_scope_unsupported(&self.target, syntax)),
                _ => Err(ToolError::argument(format!("Unsupported advisory scope '{raw}'. Expected one of: affected, non_affecting, unknown, all."))),
            }).transpose()?;
        if self.include_transitive == Some(true) && target.registry == "vcpkg" {
            return Err(ToolError::argument(
                "Transitive vulnerability analysis is unavailable for vcpkg. Request a direct vulnerability report for the port.",
            ));
        }
        Ok(VulnerabilityQuery {
            target,
            scope,
            min_severity,
            include_withdrawn: self.include_withdrawn,
            details: self.details == Some(true),
            verbose: self.verbose == Some(true),
            include_transitive: self.include_transitive == Some(true),
            json_output: self.format == Format::Json,
        })
    }
}

/// The shared descriptor advertises `disputed`, but this client cannot list
/// disputed exclusions until the public API passes package finding analysis
/// through. Name the clients that can.
fn disputed_scope_unsupported(target: &str, syntax: VulnerabilitySyntax) -> ToolError {
    let target = target.trim();
    // The npm CLI command is shell syntax; the MCP call quotes as JSON.
    let cli = format!(
        "npx githits pkg vulns {} --scope disputed",
        crate::format::shell_quote(target)
    );
    let what = "To list non-affecting advisories a package source disputes";
    ToolError::argument(match syntax {
        VulnerabilitySyntax::Mcp => format!(
            "This client does not support advisory_scope=\"disputed\" yet. {what}, call pkg_vulns target={} advisory_scope=\"disputed\" on the hosted GitHits MCP server (https://mcp.githits.com), or run the npm CLI: {cli}",
            serde_json::json!(target)
        ),
        VulnerabilitySyntax::Cli => format!(
            "This client does not support --scope disputed yet. {what}, run the npm CLI: {cli}, or use the hosted GitHits MCP server (https://mcp.githits.com)."
        ),
    })
}

impl VulnerabilityQuery {
    pub async fn run(
        self,
        api: &(impl VulnerabilityApi + githits_api::advisory::AdvisoryApi),
    ) -> Result<VulnerabilityOutcome, ToolError> {
        let mut fields = vec![
            Coverage,
            VulnerabilityGroup::SourceChecks,
            Advisories,
            UpgradePaths,
            Bundled,
            Related,
            VulnerabilityGroup::Lifecycle,
        ];
        if self.json_output || matches!(self.scope, None | Some(Affected | All)) {
            fields.push(VulnerabilityGroup::UpgradeGuidance);
        }
        if self.include_transitive {
            fields.push(VulnerabilityGroup::TransitiveAdvisories);
        }
        fields.push(VulnerabilityGroup::Evidence);
        let mut request = VulnerabilityRequest {
            registry: self.target.registry,
            name: &self.target.name,
            version: self.target.version.as_deref(),
            fields: &fields,
            transitive_advisory_limit: None,
            scope: self.scope,
            min_severity: self.min_severity,
            include_withdrawn: self.include_withdrawn,
            include_bundled_only_findings: Some(false),
            limit: None,
            after: None,
        };
        let VulnerabilityReport {
            lifecycle,
            package,
            filters,
            mut vulnerabilities,
        } = self.fetch(api, &request).await?;
        let summary = vulnerabilities.summary.take().ok_or_else(malformed)?;
        let bundled = vulnerabilities.bundled.ok_or_else(malformed)?.groups;
        let bundled_ids: HashSet<_> = bundled
            .iter()
            .flat_map(|group| group.advisory_ids.iter().map(String::as_str))
            .collect();
        if bundled.len() as u64 != summary.bundled_group_count
            || bundled_ids.len() as u64 != summary.bundled_advisory_count
            || bundled
                .iter()
                .any(|group| group.advisory_ids.len() as u64 != group.advisory_count)
        {
            return Err(malformed());
        }
        // A cursor belongs to the resolved release and to the exact row filters.
        request.version = package.version.as_deref();
        request.fields = &[Advisories, VulnerabilityGroup::Evidence, Coverage];
        request.transitive_advisory_limit = None;
        let mut advisories = self
            .collect_pages(
                api,
                &package,
                &request,
                vulnerabilities.advisories.ok_or_else(malformed)?,
                None,
            )
            .await?;

        let related = if let Some(first) = vulnerabilities.related {
            let total_count = first.page_info.total_count;
            let entries = self
                .collect_pages(
                    api,
                    &package,
                    &VulnerabilityRequest {
                        fields: &[Related, VulnerabilityGroup::Evidence],
                        scope: None,
                        include_bundled_only_findings: None,
                        ..request
                    },
                    first,
                    None,
                )
                .await?;
            Some(RelatedAdvisories {
                entries,
                total_count,
            })
        } else {
            None
        };

        let undecided_bundled = self
            .bundled_overlap(api, &request, &package, &summary, &advisories)
            .await;
        let bundled_advisories = if (self.verbose || self.details)
            && matches!(filters.advisory_scope, Affected | All)
            && !bundled.is_empty()
        {
            request.fields = if self.verbose || self.json_output {
                &[Advisories, VulnerabilityGroup::Evidence]
            } else {
                &[Advisories]
            };
            request.scope = Some(Affected);
            request.include_bundled_only_findings = Some(true);
            let first = self.fetch(api, &request).await?;
            if first.package != package {
                return Err(changed_report());
            }
            self.collect_pages(
                api,
                &package,
                &request,
                first.vulnerabilities.advisories.ok_or_else(malformed)?,
                Some(bundled_ids),
            )
            .await?
        } else {
            Vec::new()
        };
        // Direct text reports follow the ranked findings. JSON source arrays retain page order.
        if !self.json_output {
            project::sort_advisories(&mut advisories);
        }
        let sources = if self.details {
            details::Sources::load(api, &advisories, &bundled_advisories, related.as_ref()).await?
        } else {
            details::Sources::default()
        };
        if self.json_output {
            project::sort_advisories(&mut advisories);
        }
        Ok(VulnerabilityOutcome {
            sources,
            query: self,
            lifecycle,
            package,
            summary,
            undecided_bundled,
            advisories,
            related,
            transitive: vulnerabilities.transitive,
            bundled,
            bundled_advisories: bundled_advisories
                .into_iter()
                .map(|row| (row.osv_id.clone(), row))
                .collect(),
            guidance: vulnerabilities.upgrade_guidance,
            upgrade_paths: vulnerabilities.upgrade_paths.unwrap_or_default(),
        })
    }

    /// A shipped-component check may also concern an advisory confirmed elsewhere.
    /// Match IDs against the unknown scope before relating its count to these checks.
    async fn bundled_overlap(
        &self,
        api: &impl VulnerabilityApi,
        request: &VulnerabilityRequest<'_>,
        package: &VulnerabilityPackage,
        summary: &VulnerabilitySummary,
        advisories: &[VulnerabilityAdvisory],
    ) -> Option<usize> {
        let total = summary.unknown_vulnerability_count;
        if self.json_output || total == 0 {
            return None;
        }
        let bundled: HashSet<_> = summary
            .coverage_gaps
            .iter()
            .filter(|gap| gap.check == "shipped_components")
            .filter_map(|gap| gap.advisory_id.as_deref())
            .collect();
        if bundled.is_empty() || bundled.len() as u64 > total {
            return None;
        }

        // Reuse a selected list, otherwise try one bounded page for this release.
        // A missing or incomplete page only disables the overlap sentence.
        let page;
        let rows = if matches!(request.scope, Some(Unknown | All)) {
            advisories
        } else {
            if total > 20 || request.version.is_none() {
                return None;
            }
            let report = self
                .fetch(
                    api,
                    &VulnerabilityRequest {
                        fields: &[Advisories],
                        scope: Some(Unknown),
                        limit: Some(20),
                        ..*request
                    },
                )
                .await
                .ok()?;
            page = report.vulnerabilities.advisories?;
            if report.package != *package
                || page.page_info.has_next_page
                || page.page_info.total_count != total
            {
                return None;
            }
            &page.entries
        };
        let unknown: HashSet<_> = rows
            .iter()
            .filter(|row| row.assessment_status == "unknown")
            .map(|row| row.osv_id.as_str())
            .collect();
        (unknown.len() as u64 == total && !unknown.contains("") && bundled.is_subset(&unknown))
            .then_some(bundled.len())
    }

    async fn fetch(
        &self,
        api: &impl VulnerabilityApi,
        request: &VulnerabilityRequest<'_>,
    ) -> Result<VulnerabilityReport, ToolError> {
        let report = api
            .package_vulnerabilities(VulnerabilityRequest { ..*request })
            .await
            .map_err(|error| match &error {
                ApiError::InvalidRequest {
                    code: Some(code), ..
                } if request.after.is_some() && code == "VALIDATION_ERROR" => changed_report(),
                _ => ToolError::from_package_report(error, &self.target),
            })?;
        let expected = VulnerabilityFilters {
            advisory_scope: request.scope.unwrap_or(Affected),
            min_severity: request.min_severity,
            include_withdrawn: request.include_withdrawn.unwrap_or(false),
            include_bundled_only_findings: request.include_bundled_only_findings,
        };
        if report.filters != expected {
            return Err(malformed());
        }
        if let Some(page) = report
            .vulnerabilities
            .transitive
            .as_ref()
            .and_then(|graph| graph.advisories.as_ref())
        {
            for row in &page.entries {
                let consistent = match &row.nearest_fixed_version {
                    Some(nearest) => {
                        row.assessment_status == "affected"
                            && row.higher_fixed_versions.contains(nearest)
                    }
                    None => row.higher_fixed_versions.is_empty(),
                };
                if !consistent {
                    return Err(malformed());
                }
            }
        }
        Ok(report)
    }

    async fn collect_pages(
        &self,
        api: &impl VulnerabilityApi,
        package: &VulnerabilityPackage,
        request: &VulnerabilityRequest<'_>,
        mut page: VulnerabilityAdvisories,
        mut wanted: Option<HashSet<&str>>,
    ) -> Result<Vec<VulnerabilityAdvisory>, ToolError> {
        let total = page.page_info.total_count;
        let mut cursors = HashSet::new();
        let mut seen = HashSet::new();
        let mut rows = Vec::new();
        loop {
            if page.page_info.total_count != total {
                return Err(changed_report());
            }
            for row in page.entries {
                if !seen.insert(row.osv_id.clone()) {
                    return Err(malformed());
                }
                if wanted
                    .as_mut()
                    .is_none_or(|ids| ids.remove(row.osv_id.as_str()))
                {
                    rows.push(row);
                }
            }
            let count = seen.len() as u64;
            if count > total || (!page.page_info.has_next_page && count != total) {
                return Err(malformed());
            }
            if wanted.as_ref().is_some_and(HashSet::is_empty) {
                return Ok(rows);
            }
            if !page.page_info.has_next_page {
                return if wanted.is_none() {
                    Ok(rows)
                } else {
                    Err(changed_report())
                };
            }
            let after = page
                .page_info
                .end_cursor
                .filter(|cursor| !cursor.trim().is_empty())
                .ok_or_else(malformed)?;
            if !cursors.insert(after.clone()) {
                return Err(malformed());
            }
            let next = self
                .fetch(
                    api,
                    &VulnerabilityRequest {
                        after: Some(&after),
                        ..*request
                    },
                )
                .await?;
            if &next.package != package {
                return Err(changed_report());
            }
            page = if request.fields.contains(&Related) {
                next.vulnerabilities.related
            } else {
                next.vulnerabilities.advisories
            }
            .ok_or_else(malformed)?;
        }
    }
}

fn malformed() -> ToolError {
    ToolError::new(
        "PROTOCOL_ERROR",
        ApiError::MalformedResponse.to_string(),
        false,
    )
}

fn changed_report() -> ToolError {
    ToolError::new(
        "BACKEND_ERROR",
        "Vulnerability results changed during pagination.",
        true,
    )
}

mod analysis;
mod batch;
mod batch_pages;
mod coverage;
mod coverage_json;
mod coverage_text;
mod details;
mod examples;
pub use batch::{VulnerabilityBatchOutcome, VulnerabilityBatchQuery};
mod origins;
mod outcome;
mod platforms;
mod project;
pub(crate) use project::severity_band;
pub use project::{encode_uri_component, visible_summary};
mod severity;
pub(crate) mod source_checks;
mod text;
mod upgrade_coverage;
mod upgrade_paths;
mod upgrades;
mod upstream;

pub(crate) use coverage::{
    FINDINGS_LABEL, REASONS_AND_IDS, is_command_row, is_release_check, release_check_lines,
    severity_split, undecided_sentence,
};
pub(crate) use coverage_json::severity_json;
pub(crate) use text::{
    INCOMPLETE_ASSESSMENT, NO_DEPENDENCY_MATCH, assessment_reason, mentions_advisory_id,
    no_severity_match, report_call, reviewed_fix_notice, reviewed_fix_pointer,
    severity_filter_hint, severity_name, target_advisory_notice, verbose_flag,
};
pub use text::{VulnerabilitySyntax, VulnerabilityTextOptions};

use crate::{ApiError, Format, Target, ToolError};
use githits_api::{
    PackageFacetError, VulnerabilityAdvisories, VulnerabilityAdvisory, VulnerabilityApi,
    VulnerabilityBundled, VulnerabilityBundledAdvisories, VulnerabilityBundledAdvisory,
    VulnerabilityBundledGroup, VulnerabilityFilters, VulnerabilityGroup, VulnerabilityPackage,
    VulnerabilityReport, VulnerabilityRequest, VulnerabilityScope, VulnerabilitySeverity,
    VulnerabilitySummary,
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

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
    /// Only the non-affecting advisories that a source says do apply.
    disputed: bool,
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
    /// Why some analysis is missing; no one knows of which finding.
    analysis_error: Option<PackageFacetError>,
    summary: VulnerabilitySummary,
    advisories: Vec<VulnerabilityAdvisory>,
    transitive: Option<githits_api::VulnerabilityTransitive>,
    related: Option<RelatedAdvisories>,
    bundled: Vec<VulnerabilityBundledGroup>,
    /// The advisory records of the bundled groups, for JSON.
    bundled_advisories: HashMap<String, VulnerabilityAdvisory>,
    /// What each bundled advisory matches, in verbose text and full JSON.
    bundled_matches: HashMap<String, VulnerabilityBundledAdvisory>,
    component_coverage: Vec<githits_api::VulnerabilityComponentCoverage>,
    /// Undecided advisories that no component row holds, when the report says.
    undecided_outside_components: Option<u64>,
    upgrade_paths: Vec<String>,
    upgrade_path_details: Vec<githits_api::VulnerabilityUpgradePathDetail>,
    guidance: Option<githits_api::VulnerabilityUpgradeGuidance>,
    /// `None` unless the package is a vcpkg port.
    upstream: Option<Option<githits_api::VulnerabilityUpstreamAdvisories>>,
    examples: Option<githits_api::VulnerabilityNonAffectingExamples>,
}

pub fn supports_registry(registry: &str) -> bool {
    !registry.eq_ignore_ascii_case("zig")
}

impl VulnerabilityInput {
    pub fn prepare(self) -> Result<VulnerabilityQuery, ToolError> {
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
        let mut disputed = false;
        let scope = self.advisory_scope.as_deref().filter(|value| !value.trim().is_empty())
            .map(|raw| match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
                "affected" => Ok(Affected),
                "non_affecting" => Ok(NonAffecting),
                "unknown" => Ok(Unknown),
                "all" => Ok(All),
                "disputed" => {
                    disputed = true;
                    Ok(NonAffecting)
                }
                _ => Err(ToolError::argument(format!("Unsupported advisory scope '{raw}'. Expected one of: affected, non_affecting, disputed, unknown, all."))),
            }).transpose()?;
        if disputed && self.include_transitive == Some(true) {
            return Err(ToolError::argument(
                "The disputed scope lists direct package advisories. Request it without transitive analysis.",
            ));
        }
        if self.include_transitive == Some(true) && target.registry == "vcpkg" {
            return Err(ToolError::argument(
                "Transitive vulnerability analysis is unavailable for vcpkg. Request a direct vulnerability report for the port.",
            ));
        }
        Ok(VulnerabilityQuery {
            target,
            scope,
            disputed,
            min_severity,
            include_withdrawn: self.include_withdrawn,
            details: self.details == Some(true),
            verbose: self.verbose == Some(true),
            include_transitive: self.include_transitive == Some(true),
            json_output: self.format == Format::Json,
        })
    }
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
            VulnerabilityGroup::UpgradePathDetails,
            Bundled,
            Related,
            VulnerabilityGroup::Lifecycle,
        ];
        let guidance = self.json_output || matches!(self.scope, None | Some(Affected | All));
        if guidance {
            fields.push(VulnerabilityGroup::UpgradeGuidance);
            // Only PyPI releases ship several wheels. Compact JSON keeps the
            // comparison of each upgrade as a whole.
            if self.target.registry == "pypi" && (!self.json_output || self.verbose || self.details)
            {
                fields.push(VulnerabilityGroup::UpgradeProfiles);
            }
        }
        // Compact text gives the result of each upgrade, not the checks behind it.
        if guidance && (self.json_output || self.verbose) {
            fields.push(VulnerabilityGroup::UpgradeCoverage);
        }
        fields.push(VulnerabilityGroup::Components);
        // Compact text says how many are undecided, not why.
        if self.json_output || self.verbose {
            fields.push(VulnerabilityGroup::ComponentDetails);
        }
        if self.include_transitive {
            // Text shows the matched ranges of an affected row, and every
            // range only to explain the rows that these scopes add.
            let ranges = self.json_output || !matches!(self.scope, None | Some(Affected));
            fields.push(if ranges {
                VulnerabilityGroup::TransitiveAdvisoryRanges
            } else {
                VulnerabilityGroup::TransitiveAdvisories
            });
        }
        // Full JSON has the evidence of verbose text, also when only
        // `--details` asks for it.
        let detailed = self.verbose || self.json_output && self.details;
        // Text lists the affected bundled components in these scopes only. Source
        // reports need the sources that a finding cites, which only the matches have.
        let matches =
            (detailed || self.details) && matches!(self.scope, None | Some(Affected | All));
        if matches {
            fields.push(VulnerabilityGroup::BundledDetails);
        }
        let evidence = if detailed {
            VulnerabilityGroup::EvidenceReferences
        } else {
            VulnerabilityGroup::Evidence
        };
        fields.push(evidence);
        // Text and compact JSON need only the claims that disagree.
        let analysis = if self.json_output && detailed {
            VulnerabilityGroup::AnalysisClaims
        } else {
            VulnerabilityGroup::Analysis
        };
        fields.push(analysis);
        if self.target.registry == "vcpkg" {
            fields.push(VulnerabilityGroup::UpstreamAdvisories);
        }
        // Only a clean report shows these, and nothing knows yet whether it is.
        if self.target.version.is_some()
            && !self.include_transitive
            && self.min_severity.is_none()
            && self.include_withdrawn != Some(true)
            && matches!(self.scope, None | Some(Affected))
        {
            fields.push(VulnerabilityGroup::NonAffectingExamples);
        }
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
            disputed_only: self.disputed.then_some(true),
            limit: None,
            after: None,
        };
        let unread = OnceLock::new();
        let VulnerabilityReport {
            lifecycle,
            package,
            filters,
            mut vulnerabilities,
            ..
        } = self.fetch(api, &request, &unread).await?;
        let mut summary = vulnerabilities.summary.take().ok_or_else(malformed)?;
        if !self.json_output {
            coverage::beside_reasons(&mut summary.coverage_gaps);
        }
        if !self.json_output
            && let Some(guidance) = &mut vulnerabilities.upgrade_guidance
        {
            coverage::upgrades_beside_reasons(guidance);
        }
        let VulnerabilityBundled {
            groups: bundled,
            advisories: first_matches,
        } = vulnerabilities.bundled.ok_or_else(malformed)?;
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
        let page_fields = [Advisories, evidence, Coverage, analysis];
        request.fields = &page_fields;
        request.transitive_advisory_limit = None;
        let matched = async {
            match first_matches {
                Some(first) if matches && !bundled.is_empty() => {
                    let listed = vulnerabilities.advisories.as_ref();
                    let listed = listed.map_or(&[][..], |page| &page.entries);
                    // Only JSON gives the references of a match, and it takes
                    // the analysis from the records. Compact text gives neither.
                    let fields = [
                        VulnerabilityGroup::BundledDetails,
                        if self.json_output {
                            VulnerabilityGroup::EvidenceReferences
                        } else {
                            analysis
                        },
                    ];
                    let request = VulnerabilityRequest {
                        fields: if detailed { &fields } else { &fields[..1] },
                        // These filters belong to the package list only.
                        scope: None,
                        include_bundled_only_findings: None,
                        ..request
                    };
                    self.collect_matches(api, &unread, &package, &request, &bundled, listed, first)
                        .await
                }
                None if matches && !bundled.is_empty() => Err(malformed()),
                _ => Ok(Vec::new()),
            }
        };
        // Text has all it prints in the matches. JSON adds the dates, aliases and
        // analysis of the records.
        let records = async {
            let wanted = self.json_output
                && detailed
                && matches!(filters.advisory_scope, Affected | All)
                && !bundled.is_empty();
            if !wanted {
                return Ok(Vec::new());
            }
            let request = VulnerabilityRequest {
                fields: if self.json_output {
                    &[Advisories, analysis]
                } else {
                    &[Advisories]
                },
                scope: Some(Affected),
                include_bundled_only_findings: Some(true),
                ..request
            };
            let first = self.fetch(api, &request, &unread).await?;
            if first.package != package {
                return Err(changed_report());
            }
            let page = first.vulnerabilities.advisories.ok_or_else(malformed)?;
            self.collect_pages(api, &unread, &package, &request, page, Some(bundled_ids))
                .await
        };
        // Both can take several pages of a large report.
        let (bundled_matches, bundled_advisories) =
            futures_util::future::try_join(matched, records).await?;
        let mut advisories = self
            .collect_pages(
                api,
                &unread,
                &package,
                &request,
                vulnerabilities.advisories.ok_or_else(malformed)?,
                None,
            )
            .await?;

        let mut related = if let Some(first) = vulnerabilities.related {
            let total_count = first.page_info.total_count;
            let entries = self
                .collect_pages(
                    api,
                    &unread,
                    &package,
                    &VulnerabilityRequest {
                        fields: &[Related, evidence],
                        scope: None,
                        include_bundled_only_findings: None,
                        disputed_only: None,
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

        // Direct text reports follow the ranked findings. JSON source arrays retain page order.
        if !self.json_output {
            advisories.sort_by(project::compare_for_text);
            if let Some(related) = &mut related {
                related.entries.sort_by(project::compare_for_text);
            }
        }
        let sources = if self.details {
            // JSON lists the reports in the order of the records.
            let order: Vec<_> = if bundled_advisories.is_empty() {
                bundled_matches.iter().map(|row| &row.osv_id).collect()
            } else {
                bundled_advisories.iter().map(|row| &row.osv_id).collect()
            };
            let cited: HashMap<_, _> = bundled_matches
                .iter()
                .filter_map(|row| Some((&row.osv_id, row.advisory_publications.as_deref()?)))
                .collect();
            let shown = order
                .into_iter()
                .map(|id| (id, cited.get(id).copied().unwrap_or_default()))
                .collect();
            details::Sources::load(api, &advisories, shown, related.as_ref()).await?
        } else {
            details::Sources::default()
        };
        if self.json_output {
            project::sort_advisories(&mut advisories);
        }
        Ok(VulnerabilityOutcome {
            sources,
            query: self,
            analysis_error: unread.into_inner(),
            lifecycle,
            package,
            summary,
            advisories,
            related,
            transitive: vulnerabilities.transitive,
            bundled,
            bundled_advisories: bundled_advisories
                .into_iter()
                .map(|row| (row.osv_id.clone(), row))
                .collect(),
            bundled_matches: bundled_matches
                .into_iter()
                .map(|row| (row.osv_id.clone(), row))
                .collect(),
            component_coverage: vulnerabilities.component_coverage.unwrap_or_default(),
            undecided_outside_components: vulnerabilities.undecided_outside_components_count,
            guidance: vulnerabilities.upgrade_guidance,
            upstream: vulnerabilities.upstream_advisories,
            examples: vulnerabilities.non_affecting_examples,
            upgrade_paths: vulnerabilities.upgrade_paths.unwrap_or_default(),
            upgrade_path_details: vulnerabilities.upgrade_path_details.unwrap_or_default(),
        })
    }

    async fn fetch(
        &self,
        api: &impl VulnerabilityApi,
        request: &VulnerabilityRequest<'_>,
        unread: &OnceLock<PackageFacetError>,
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
            disputed_only: request.disputed_only,
        };
        if report.filters != expected {
            return Err(malformed());
        }
        if let Some(error) = analysis::failed(&report.facet_errors) {
            // The first failure of the report's pages speaks for all.
            unread.get_or_init(|| error.clone());
        }
        if let Some(error) = upstream::failure(&report.facet_errors) {
            return Err(error);
        }
        let parts = &report.vulnerabilities;
        let package = parts.advisories.iter().flat_map(|page| &page.entries);
        let bundled = parts.bundled.iter().flat_map(|own| &own.advisories);
        let bundled = bundled.flat_map(|page| &page.entries);
        for analysis in package
            .flat_map(|row| &row.analysis)
            .chain(bundled.flat_map(|row| &row.analysis))
        {
            analysis::check(analysis)?;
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

    /// What each advisory of the `bundled` groups matches. `listed` are the
    /// advisories of the first response, which has their titles and links once.
    #[allow(clippy::too_many_arguments)]
    async fn collect_matches(
        &self,
        api: &impl VulnerabilityApi,
        unread: &OnceLock<PackageFacetError>,
        package: &VulnerabilityPackage,
        request: &VulnerabilityRequest<'_>,
        bundled: &[VulnerabilityBundledGroup],
        listed: &[VulnerabilityAdvisory],
        mut page: VulnerabilityBundledAdvisories,
    ) -> Result<Vec<VulnerabilityBundledAdvisory>, ToolError> {
        let mut wanted: HashSet<_> = bundled
            .iter()
            .flat_map(|group| group.advisory_ids.iter().map(String::as_str))
            .collect();
        let mut cursors = HashSet::new();
        let mut rows = Vec::new();
        loop {
            for mut row in page.entries {
                let in_groups = row.matches.entries.iter().all(|found| {
                    bundled.get(found.group_index).is_some_and(|group| {
                        let files = group.member_paths.len();
                        found.members.iter().all(|file| file.member_index < files)
                    })
                });
                if !in_groups || !wanted.remove(row.osv_id.as_str()) {
                    return Err(malformed());
                }
                if let Some(known) = listed.iter().find(|known| known.osv_id == row.osv_id) {
                    row.summary = row.summary.or_else(|| known.summary.clone());
                    row.advisory_publications
                        .get_or_insert_with(|| known.advisory_publications.clone());
                }
                rows.push(row);
            }
            let Some(after) = page.next_cursor else {
                return if wanted.is_empty() {
                    Ok(rows)
                } else {
                    Err(changed_report())
                };
            };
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
                    unread,
                )
                .await?;
            let next_bundled = next.vulnerabilities.bundled.ok_or_else(malformed)?;
            // Matches point into the groups of their own response.
            if &next.package != package || !same_groups(bundled, &next_bundled.groups) {
                return Err(changed_report());
            }
            page = next_bundled.advisories.ok_or_else(malformed)?;
        }
    }

    async fn collect_pages(
        &self,
        api: &impl VulnerabilityApi,
        unread: &OnceLock<PackageFacetError>,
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
                    unread,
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

fn same_groups(a: &[VulnerabilityBundledGroup], b: &[VulnerabilityBundledGroup]) -> bool {
    fn key(group: &VulnerabilityBundledGroup) -> impl PartialEq + '_ {
        (
            &group.component,
            &group.component_version,
            &group.platform,
            &group.artifact_path,
            &group.member_paths,
            &group.advisory_ids,
        )
    }
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| key(a) == key(b))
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

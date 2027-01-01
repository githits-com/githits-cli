use super::coverage_json::{self, Codes, Place};
use super::{VulnerabilityAdvisory, VulnerabilityOutcome, VulnerabilityScope};
use crate::format::{date, json_score};
use crate::publications::{primary, publication_json, publisher};
use githits_api::{
    VulnerabilityBundledComponentScoreGroup, VulnerabilityBundledComponentSeverity,
    VulnerabilityBundledGroup, VulnerabilityFindingAnalysis, VulnerabilityPublication,
    VulnerabilityUpgradeGuidance, VulnerabilityUpgradePathDetail,
};
use serde_json::{Value, json};
use std::cmp::{Ordering, Reverse};
use std::collections::{BTreeMap, HashMap};
use std::fmt::Write;

// Keep unknown wire values intact while matching established JSON spellings.
fn guidance_status(value: &str, known: &[&str]) -> Value {
    if known.contains(&value) {
        json!(value.to_ascii_uppercase())
    } else {
        json!(value)
    }
}

/// Upgrade guidance as JSON names it, for single reports and batches.
/// `codes` are those of the component rows; every other code is in capitals.
pub(super) fn guidance_json(guidance: &VulnerabilityUpgradeGuidance, codes: Codes) -> Value {
    let candidate_status = |status: &str| {
        guidance_status(
            status,
            &[
                "verified",
                "partial",
                "still_affected",
                "incompatible_platform",
                "conditional_platform",
                "checks_in_progress",
                "unverified",
            ],
        )
    };
    let mut projected = json!(guidance);
    projected["coverageGaps"] =
        coverage_json::upgrade_gaps(&guidance.coverage_gaps, Place::Guidance);
    projected["status"] = guidance_status(
        &guidance.status,
        &[
            "verified_replacement_available",
            "checks_in_progress",
            "no_fixed_upstream_release",
            "no_newer_stable_release",
            "no_verified_replacement",
        ],
    );
    for (index, candidate) in guidance.candidates.iter().enumerate() {
        let row = &mut projected["candidates"][index];
        row["status"] = candidate_status(&candidate.status);
        row["packageCheck"] = guidance_status(
            &candidate.package_check,
            &[
                "affected",
                "non_affecting",
                "unknown",
                "unsupported",
                "not_assessed",
            ],
        );
        row["coverageGaps"] =
            coverage_json::upgrade_gaps(&candidate.coverage_gaps, Place::Candidate);
        row["componentCoverage"] = coverage_json::rows(&candidate.component_coverage, codes);
        for (index, profile) in candidate.profiles.iter().flatten().enumerate() {
            let row = &mut row["profiles"][index];
            row["status"] = candidate_status(&profile.status);
            row["coverageGaps"] =
                coverage_json::upgrade_gaps(&profile.coverage_gaps, Place::Profile);
            row["componentCoverage"] = coverage_json::rows(&profile.component_coverage, codes);
        }
    }
    projected
}

/// The evidence of each verified upgrade as JSON names it, single or batch.
pub(super) fn path_details_json(details: &[VulnerabilityUpgradePathDetail]) -> Value {
    let mut projected = json!(details);
    for (index, path) in details.iter().enumerate() {
        projected[index]["direction"] = json!(path.direction.to_ascii_uppercase());
        projected[index]["publication"] = json!(path.publication.to_ascii_uppercase());
    }
    projected
}

impl VulnerabilityOutcome {
    /// Project the directly backed evidence into the shared CLI and MCP report.
    pub fn json(&self) -> Value {
        let package = &self.package;
        let counts = &self.summary;
        let compact = !self.query.verbose && !self.query.details;
        let status = counts.assessment_status.to_ascii_uppercase();
        let reasons: Vec<_> = counts
            .assessment_reasons
            .iter()
            .map(|reason| reason.to_ascii_uppercase())
            .collect();
        let mut summary = json!({
            "scope":"direct_package",
            "total":counts.affected_vulnerability_count,
            "affectedVulnerabilityCount":counts.affected_vulnerability_count,
            "nonAffectingVulnerabilityCount":counts.non_affecting_vulnerability_count,
            "allVulnerabilityCount":counts.all_vulnerability_count,
            "unknownVulnerabilityCount":counts.unknown_vulnerability_count,
            "assessmentStatus":status,
        });
        if !compact || !reasons.is_empty() {
            summary["assessmentReasons"] = json!(reasons);
        }
        if let Some(checks) = super::source_checks::evidence(&counts.source_checks, compact) {
            summary["corpusChecks"] = checks;
        } else if counts.affected_vulnerability_count == 0 {
            summary["sourceCoverage"] = json!("unknown");
            summary["feedFreshness"] = json!("unknown");
        }
        // A filtered zero in older responses cannot establish that the version is unaffected.
        if self.query.min_severity.is_some() && counts.affected_vulnerability_count == 0 {
            if status == "NON_AFFECTING" {
                summary.as_object_mut().unwrap().remove("assessmentStatus");
            }
            if status == "AFFECTED" || counts.current_version_affected == Some(true) {
                summary["affected"] = json!(true);
            }
        } else if let Some(affected) = counts.current_version_affected {
            summary["affected"] = json!(affected);
        }
        if let Some(complete) = counts.assessment_complete {
            summary["assessmentComplete"] = json!(complete);
        }
        if !counts.coverage_gaps.is_empty() {
            if !compact {
                summary["coverageGaps"] =
                    coverage_json::gaps(&counts.coverage_gaps, Codes::Capital);
            } else {
                coverage_json::compact_gaps(
                    &counts.coverage_gaps,
                    summary.as_object_mut().unwrap(),
                );
            }
        }
        if !self.component_coverage.is_empty() {
            summary["componentCoverage"] =
                coverage_json::rows(&self.component_coverage, Codes::Capital);
        }
        if let Some(count) = self.undecided_outside_components {
            summary["undecidedOutsideComponentsCount"] = json!(count);
        }
        if let Some(count) = self.disputed_exclusions() {
            summary["nonAffectingDisagreementCount"] = json!(count);
        }
        if !self.bundled.is_empty() {
            summary["regularAffectedVulnerabilityCount"] =
                json!(counts.regular_affected_vulnerability_count);
        }
        if let Some(examples) = self.examples() {
            super::examples::add_json(
                summary.as_object_mut().unwrap(),
                examples,
                package.version.as_deref(),
                compact,
            );
        }
        if !self.advisories.is_empty() {
            summary["bySeverity"] = Value::Object(
                ["malware", "critical", "high", "medium", "low", "unrated"]
                    .into_iter()
                    .zip(severity_counts(&self.advisories))
                    .filter(|(_, count)| *count != 0)
                    .map(|(key, count)| (key.into(), json!(count)))
                    .collect(),
            );
        }
        let mut result = json!({"registry":package.registry,"name":package.name,"version":package.version,"summary":summary});
        if let Some(data) = crate::format::lifecycle_json(self.lifecycle.as_ref(), !compact) {
            result["lifecycle"] = data;
        }
        if let Some(upstream) = &self.upstream {
            result["upstreamAdvisories"] = json!(upstream);
        }
        if self.query.include_transitive {
            result["transitive"] = self.transitive_json();
        }
        if let Some(related) = &self.related
            && (!compact || related.total_count > 0)
        {
            let advisories = related
                .entries
                .iter()
                .map(|row| {
                    let mut projected = advisory(row, compact);
                    projected["relationship"] = json!("RELATED");
                    if let Some(fix) = &row.verified_source_fix {
                        projected["verifiedSourceFix"] = if compact {
                            json!({"version":fix.version})
                        } else {
                            omit_nulls(json!({"version":fix.version,"candidateSourceSha":fix.candidate_source_sha,"fixSha":fix.fix_sha}))
                        };
                    }
                    projected
                })
                .collect::<Vec<_>>();
            result["related"] = json!({"totalCount":related.total_count,"advisories":advisories});
        }

        if let Some(requested) = &self.query.target.version
            && package.version.as_ref() != Some(requested)
        {
            result["requestedVersion"] = json!(requested);
        }
        let scope = self.query.scope;
        let advisory_scope = if self.query.disputed {
            Some(json!("disputed"))
        } else {
            scope
                .filter(|scope| *scope != VulnerabilityScope::Affected)
                .map(|scope| json!(scope))
        };
        let filter = omit_nulls(json!({
            "minSeverity":self.query.min_severity,
            "includeWithdrawn":self.query.include_withdrawn.filter(|value| *value),
            "advisoryScope":advisory_scope,
        }));
        if !filter.as_object().unwrap().is_empty() {
            result["filter"] = filter;
        }
        if !self.advisories.is_empty() {
            result["advisories"] = Value::Array(
                self.advisories
                    .iter()
                    .map(|row| advisory(row, compact))
                    .collect(),
            );
        }
        if !self.bundled.is_empty() {
            result["bundledAdvisoryGroups"] = Value::Array(self.bundled.iter().enumerate().map(|(index, group)| {
                let mut projected = omit_nulls(json!({
                    "component":group.component,"componentVersion":group.component_version,
                    "platform":group.platform,"artifactPath":group.artifact_path,
                    "artifactDigest":group.artifact_digest,
                    "matchBasis":group.match_basis.as_ref().map(|basis| basis.to_ascii_uppercase()),
                    "uncertaintyFlags":group.uncertainty_flags.as_ref().map(|flags| flags.iter().map(|flag| flag.to_ascii_uppercase()).collect::<Vec<_>>()),
                    "memberPaths":group.member_paths,
                    "advisoryCount":group.advisory_count,
                }));
                if !group.distribution_origins.is_empty() {
                    projected["distributionOrigins"] = coverage_json::origins(&group.distribution_origins, Codes::Capital);
                }
                if self.query.verbose || group.upstream_commit.is_some() {
                    projected["upstreamCommit"] = json!(group.upstream_commit);
                }
                if !compact {
                    let scores: HashMap<_, _> = bundled_scores(&group.component_severity).collect();
                    let mut severity_summary = json!({});
                    for (band, count) in bundled_severity_counts(group) {
                        severity_summary[band] = json!(count);
                    }
                    severity_summary["highestScore"] = json!(group.component_severity.highest_score.map(json_score));
                    projected["componentSeveritySummary"] = severity_summary;
                    projected["advisories"] = Value::Array(group.advisory_ids.iter().map(|id| {
                        let mut advisory = if let Some(row) = self.bundled_advisories.get(id) {
                            let (published, modified, withdrawn) = advisory_dates(row);
                            // The matches carry the links; the records would need their original checks.
                            let links = self.bundled_matches.get(id).and_then(|own| own.advisory_publications.as_deref());
                            let mut advisory = omit_nulls(json!({
                                "advisoryPublications":publications(id, links.unwrap_or_default()), "id":id,"aliases":some_items(&row.aliases),"summary":advisory_summary(row),
                                "publishedAt":published,"modifiedAt":modified,"withdrawnAt":withdrawn,
                            }));
                            add_analysis(&mut advisory, row.analysis.as_ref(), false);
                            advisory
                        } else { json!({"id":id}) };
                        if let Some(own) = self.bundled_matches.get(id) {
                            advisory["advisorySource"] = json!(publisher(&own.advisory_source));
                        }
                        self.add_matches(&mut advisory, id, index);
                        if let Some(severity) = scores.get(id.as_str()) {
                            advisory["severityScore"] = json!(severity.score.map(json_score));
                            advisory["severityType"] = json!(severity.score_type);
                            advisory["severityBand"] = json!(severity.band.to_ascii_uppercase());
                        }
                        advisory
                    }).collect());
                } else {
                    projected["componentSeverity"] = json!({
                        "highestScore":group.component_severity.highest_score.map(json_score),
                        "scores":group.component_severity.scores.iter().map(|score| json!({
                            "band":score.band,
                            "score":score.score.map(json_score),
                            "scoreType":score.score_type,
                            "advisoryIds":score.advisory_ids,
                        })).collect::<Vec<_>>(),
                    });
                }
                projected
            }).collect());
        }
        if let Some(guidance) = &self.guidance {
            let mut projected = guidance_json(guidance, Codes::Capital);
            // Single reports give this verdict only for each platform.
            for candidate in projected["candidates"].as_array_mut().unwrap() {
                for component in candidate["components"].as_array_mut().unwrap() {
                    component.as_object_mut().unwrap().remove("fixesComponent");
                }
            }
            result["bundledUpgradeGuidance"] = projected;
        }
        if !self.upgrade_paths.is_empty() {
            result["upgradePathsStatus"] = json!("candidates_only");
            result["upgradePaths"] = json!(self.upgrade_paths);
            result["upgradePathDetails"] = path_details_json(&self.upgrade_path_details);
        }
        if let Some(error) = &self.analysis_error {
            result["analysisError"] = super::analysis::error_json(error);
        }
        self.sources.project(&mut result);
        result
    }

    /// The files of the group at `index` that match an advisory, by publisher.
    fn add_matches(&self, advisory: &mut Value, id: &str, index: usize) {
        let Some(row) = self.bundled_matches.get(id) else {
            return;
        };
        let own = row.matches.entries.iter();
        let own: Vec<_> = own.filter(|found| found.group_index == index).collect();
        if own.iter().any(|found| !found.complete) {
            advisory["assessmentComplete"] = json!(false);
        }
        if own.is_empty() {
            return;
        }
        let paths = &self.bundled[index].member_paths;
        advisory["matches"] = own
            .iter()
            .map(|found| {
                omit_nulls(json!({
                    "sourceId":(found.advisory_id != id).then_some(&found.advisory_id),
                    "sourcePublisher":publisher(&found.source),
                    "members":found.members.iter().map(|file| omit_nulls(json!({
                        "path":paths[file.member_index],
                        "matchedSymbolCount":file.matched_symbol_count,
                    }))).collect::<Vec<_>>(),
                    "replacement":found.verified_replacement_version.as_ref().map(|version| json!({"version":version})),
                    "supportingReferences":some_items(&found.supporting_references),
                }))
            })
            .collect();
    }

    fn transitive_json(&self) -> Value {
        let Some(graph) = &self.transitive else {
            return Value::Null;
        };
        let mut summary = json!({
            "totalPackagesAnalyzed": graph.resolved_version_count,
            "affectedPackageCount": graph.affected_package_count,
            "affectedCount": graph.affected_finding_count,
            "nonAffectingCount": graph.non_affecting_finding_count,
            "unknownCount": graph.unknown_finding_count,
            "totalCount": graph.affected_finding_count + graph.non_affecting_finding_count + graph.unknown_finding_count,
        });
        let mut result = json!({
            "scope":"resolved_dependencies",
            "advisoryScope":self.query.scope.unwrap_or(VulnerabilityScope::Affected),
            "withdrawnAdvisoriesIncluded":false,
        });
        if let Some(page) = &graph.advisories {
            summary["packageCount"] = json!(page.package_count);
            summary["occurrenceCount"] = json!(page.total_count);
            summary["bySeverity"] = json!(page.by_severity);
            result["truncated"] = json!(page.truncated);
            let mut packages = BTreeMap::new();
            for row in &page.entries {
                let mut occurrence = omit_nulls(json!({
                    "id":row.osv_id, "advisorySource":publisher(&row.advisory_source),
                    "aliases":row.aliases, "summary":visible_summary(row.summary.as_deref()),
                    "resolvedVersion":row.version,
                    "severityLabel":severity_band(row.severity_score),
                    "severity":row.severity_score.filter(|score| *score > 0.0).map(json_score),
                    "isMalicious":row.is_malicious.filter(|value| *value),
                    "assessmentStatus":match row.assessment_status.as_str() {
                        "affected" | "non_affecting" => None,
                        "unknown" => Some("UNKNOWN"),
                        "not_assessed" => Some("NOT_ASSESSED"),
                        "unsupported" => Some("UNSUPPORTED"),
                        other => Some(other),
                    },
                    "assessmentReasons":some_items(&row.assessment_reasons),
                    "affectsResolvedVersion":row.assessment_status == "affected",
                    "matchedAffectedVersionRanges":row.matched_affected_version_ranges,
                    "fixedIn":row.fixed_in_versions.as_ref().filter(|versions| !versions.is_empty()),
                    "nearestFixedVersion":row.nearest_fixed_version,
                    "fixVersionsAboveResolved":row.higher_fixed_versions,
                    "advisoryPublications":row.advisory_publications.as_ref().map(|ps|ps.iter().map(|p|publication_json(Some(&row.osv_id),p)).collect::<Vec<_>>()),
                }));
                if let Some(display) = &row.affected_version_display {
                    if !display.ranges.is_empty() {
                        occurrence["affectedRanges"] = json!(display.ranges);
                    }
                    if display.truncated {
                        occurrence["affectedVersionRangesCount"] = json!(display.total_count);
                        occurrence["affectedVersionRangesTruncated"] = json!(true);
                    }
                }
                packages
                    .entry((&row.registry, &row.name))
                    .or_insert_with(Vec::new)
                    .push(occurrence);
            }
            result["packages"] = Value::Array(
                packages
                    .into_iter()
                    .map(|((registry, name), occurrences)| {
                        let mut package =
                            json!({"registry":registry,"name":name,"occurrences":occurrences});
                        if !page.truncated {
                            package["occurrenceCount"] = json!(occurrences.len());
                        }
                        package
                    })
                    .collect(),
            );
        }
        result["summary"] = summary;
        result
    }
}

pub(super) fn bundled_scores(
    severity: &VulnerabilityBundledComponentSeverity,
) -> impl Iterator<Item = (&str, &VulnerabilityBundledComponentScoreGroup)> {
    severity.scores.iter().flat_map(|score| {
        score
            .advisory_ids
            .iter()
            .map(move |id| (id.as_str(), score))
    })
}

pub(super) fn bundled_severity_counts(group: &VulnerabilityBundledGroup) -> Vec<(&str, u64)> {
    let mut counts = BTreeMap::new();
    for score in &group.component_severity.scores {
        *counts.entry(score.band.as_str()).or_default() += score.advisory_ids.len() as u64;
    }
    ["critical", "high", "medium", "low", "unscored"]
        .map(|band| (band, counts.remove(band).unwrap_or_default()))
        .into_iter()
        .chain(counts)
        .collect()
}

/// Why the finding has its conclusion.
pub(super) fn add_analysis(
    finding: &mut Value,
    analysis: Option<&VulnerabilityFindingAnalysis>,
    compact: bool,
) {
    if let Some(analysis) = analysis {
        finding["analysis"] = super::analysis::json(analysis, compact);
    }
}

fn publications(id: &str, links: &[VulnerabilityPublication]) -> Option<Vec<Value>> {
    (!links.is_empty()).then(|| {
        links
            .iter()
            .map(|link| publication_json(Some(id), link))
            .collect()
    })
}

fn advisory(row: &VulnerabilityAdvisory, compact: bool) -> Value {
    let (published, modified, withdrawn) = advisory_dates(row);
    let status = row.assessment_status.to_ascii_uppercase();
    let assumed = if row.affects_inspected_version {
        "AFFECTED"
    } else {
        "NON_AFFECTING"
    };
    let mut result = omit_nulls(json!({
        "id":row.osv_id,
        "advisorySource":publisher(&row.advisory_source),
        "aliases":some_items(&row.aliases),
        "summary":advisory_summary(row),
        "severity":row.severity_score.filter(|score| *score > 0.0).map(json_score),
        "severityLabel":severity_band(row.severity_score),
        "assessmentStatus":(status != assumed).then_some(&status),
        "assessmentReasons":(!row.assessment_reasons.is_empty()).then(|| row.assessment_reasons.iter().map(|reason| reason.to_ascii_uppercase()).collect::<Vec<_>>()),
        "affectsInspectedVersion":row.affects_inspected_version,
        "matchedAffectedVersionRanges":some_items(&row.matched_affected_version_ranges),
        "duplicateIds":some_items(&row.duplicate_ids),
        "fixEvidence":(status == "AFFECTED").then_some(if row.fixed_in_versions.is_empty() { "not_reported" } else { "source_reported" }),
        "fixedIn":some_items(&row.fixed_in_versions),
        "publishedAt":published,
        "modifiedAt":modified,
        "withdrawnAt":withdrawn,
        "isMalicious":row.is_malicious.filter(|value| *value),
    }));
    add_analysis(&mut result, row.analysis.as_ref(), compact);
    if compact {
        citation_json(&mut result, &row.osv_id, &row.advisory_publications);
    } else {
        if let Some(ps) = publications(&row.osv_id, &row.advisory_publications) {
            result["advisoryPublications"] = json!(ps);
        }
        if let Some(complete) = row.assessment_complete {
            result["assessmentComplete"] = json!(complete);
        }
        if let Some(checks) = &row.evidence {
            result["evidence"]=checks.entries.iter().map(|e|{
let mut check = json!({
                "kind":e.kind.to_ascii_uppercase(), "relationship":e.relationship.to_ascii_uppercase(),
                "sourceId":e.advisory_id,"assessmentStatus":e.assessment_status.to_ascii_uppercase(),
                "complete":e.complete,"reasons":e.reasons,"repositoryUrl":e.repository_url,
                "commitSha":e.commit_sha,"proofKind":e.proof_kind.as_deref().map(str::to_ascii_uppercase),
                "evaluatedAt":e.evaluated_at,"checkedAt":e.checked_at,"withdrawnAt":e.withdrawn_at,
                "sourceStale":e.source_stale,"sourceContentChanged":e.source_content_changed,
                "sourcePublisher":publisher(&e.source),"advisoryUrl":e.advisory_url
            });
if let Some(references) = some_items(&e.supporting_references) {
check["supportingReferences"] = json!(references);
}
check
}).collect();
            if checks.truncated {
                result["evidenceTruncated"] = json!(true);
            }
        }
    }
    if compact && row.duplicate_ids.iter().all(|id| row.aliases.contains(id)) {
        result.as_object_mut().unwrap().remove("duplicateIds");
    }
    if let Some(display) = &row.affected_version_display {
        let matched_only = compact
            && status == "AFFECTED"
            && !row.matched_affected_version_ranges.is_empty()
            && !display.truncated;
        if !matched_only && !display.ranges.is_empty() {
            result["affectedRanges"] = json!(display.ranges);
        }
        if !compact || display.truncated || display.total_count != display.ranges.len() as u64 {
            result["affectedVersionRangesCount"] = json!(display.total_count);
        }
        if display.truncated {
            result["affectedVersionRangesTruncated"] = json!(true);
        }
    }
    result
}

/// Match TypeScript's encodeURIComponent for a single path or query component.
pub fn encode_uri_component(id: &str) -> String {
    let mut encoded = String::new();
    for byte in id.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            write!(encoded, "%{byte:02X}").expect("writing to a String cannot fail");
        }
    }
    encoded
}

/// The one link that compact JSON gives for an advisory, and whose it is.
pub(super) fn citation_json(
    row: &mut Value,
    id: &str,
    publications: &[githits_api::VulnerabilityPublication],
) {
    if let Some(p) = primary(id, publications) {
        row["advisoryUrl"] = json!(p.advisory_url);
        row["sourcePublisher"] = json!(publisher(&p.source));
        if p.advisory_id != id {
            row["sourceId"] = json!(p.advisory_id);
        }
    } else {
        row["advisoryUrl"] = json!(advisory_record_url(id));
    }
}

fn advisory_record_url(id: &str) -> String {
    let encoded = encode_uri_component(id);
    if id.starts_with("CVE-") {
        format!("https://www.cve.org/CVERecord?id={encoded}")
    } else if id.starts_with("GHSA-") {
        format!("https://github.com/advisories/{encoded}")
    } else {
        format!("https://osv.dev/vulnerability/{encoded}")
    }
}

pub(super) fn omit_nulls(mut value: Value) -> Value {
    value
        .as_object_mut()
        .unwrap()
        .retain(|_, value| !value.is_null());
    value
}

pub(super) fn some_items<T>(items: &[T]) -> Option<&[T]> {
    (!items.is_empty()).then_some(items)
}

pub(super) fn advisory_summary(row: &VulnerabilityAdvisory) -> Option<&str> {
    visible_summary(row.summary.as_deref())
}

pub fn visible_summary(summary: Option<&str>) -> Option<&str> {
    summary.filter(|text| {
        !text.is_empty() && !text.trim().eq_ignore_ascii_case("no summary available")
    })
}

pub(super) fn advisory_dates(
    row: &VulnerabilityAdvisory,
) -> (Option<String>, Option<String>, Option<String>) {
    let published = date(row.published_at.as_deref());
    let modified =
        date(row.modified_at.as_deref()).filter(|modified| published.as_ref() != Some(modified));
    let withdrawn = date(row.withdrawn_at.as_deref());
    (published, modified, withdrawn)
}

fn severity_rank(score: Option<f64>) -> usize {
    match score {
        Some(score) if score >= 9.0 => 4,
        Some(score) if score >= 7.0 => 3,
        Some(score) if score >= 4.0 => 2,
        Some(score) if score > 0.0 => 1,
        _ => 0,
    }
}

pub(super) fn severity_counts<'a>(
    rows: impl IntoIterator<Item = &'a VulnerabilityAdvisory>,
) -> [usize; 6] {
    let mut counts = [0; 6];
    for row in rows {
        let bucket = if row.is_malicious == Some(true) {
            0
        } else {
            5 - severity_rank(row.severity_score)
        };
        counts[bucket] += 1;
    }
    counts
}

pub(crate) fn severity_band(score: Option<f64>) -> Option<&'static str> {
    [
        None,
        Some("low"),
        Some("medium"),
        Some("high"),
        Some("critical"),
    ][severity_rank(score)]
}

pub(super) fn sort_advisories(rows: &mut [VulnerabilityAdvisory]) {
    rows.sort_by_cached_key(advisory_order);
}

/// JSON order: active first, malware first, then severity, recency and ID.
fn advisory_order(row: &VulnerabilityAdvisory) -> impl Ord + use<> {
    (
        date(row.withdrawn_at.as_deref()).is_some(),
        Reverse(row.is_malicious == Some(true)),
        Reverse(severity_rank(row.severity_score)),
        Reverse(date(row.published_at.as_deref())),
        row.osv_id.clone(),
    )
}

/// Text order: like JSON, but by score within a band instead of by date, which
/// batches do not have.
pub(super) fn compare_for_text(
    left: &VulnerabilityAdvisory,
    right: &VulnerabilityAdvisory,
) -> Ordering {
    let rank = |row: &VulnerabilityAdvisory| {
        (
            date(row.withdrawn_at.as_deref()).is_some(),
            Reverse(row.is_malicious == Some(true)),
            Reverse(severity_rank(row.severity_score)),
        )
    };
    let score = |row: &VulnerabilityAdvisory| row.severity_score.unwrap_or_default().max(0.0);
    rank(left)
        .cmp(&rank(right))
        .then_with(|| score(right).total_cmp(&score(left)))
        .then_with(|| left.osv_id.cmp(&right.osv_id))
}

pub(super) fn version_key(version: &str) -> (Vec<u64>, bool, Option<String>) {
    let (base, pre) = version
        .split_once('-')
        .map_or((version, None), |(base, pre)| (base, Some(pre)));
    let base = base.strip_prefix(['v', 'V']).unwrap_or(base);
    let mut segments: Vec<_> = base
        .split('.')
        .map(|segment| {
            let segment = segment.trim_start();
            let length = segment.bytes().take_while(u8::is_ascii_digit).count();
            segment[..length].parse().unwrap_or(0)
        })
        .collect();
    while segments.last() == Some(&0) {
        segments.pop();
    }
    (segments, pre.is_none(), pre.map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn advisory_urls_encode_the_identity_like_typescript() {
        let fixtures: Vec<Value> = serde_json::from_str(include_str!(
            "../../../githits-api/tests/fixtures/advisory-record-urls.json"
        ))
        .unwrap();
        for fixture in fixtures {
            assert_eq!(
                advisory_record_url(fixture["id"].as_str().unwrap()),
                fixture["url"].as_str().unwrap()
            );
        }
    }
}

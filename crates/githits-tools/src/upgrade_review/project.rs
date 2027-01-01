use super::UpgradeReviewOutcome;
use crate::publications::publisher;
use githits_api::{
    UpgradeAdvisory, UpgradeChange, UpgradeChangeGroup, UpgradeChangelog, UpgradeChangelogEntry,
    UpgradeDependencyChanges, UpgradeDependencyIssues, UpgradeReview, UpgradeSecurity,
    UpgradeTransitivePackage, UpgradeTransitiveSecurity, UpgradeUnknownEvidence,
    UpgradeVersionSecurity,
};
use serde::Serialize;
use serde_json::{Value, json};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    total: u64,
    pub with_unknowns: usize,
    pub with_added_advisories: usize,
    pub with_direct_dependency_changes: usize,
    pub with_transitive_vulnerability_additions: usize,
}

impl UpgradeReviewOutcome {
    /// Project the available aggregate evidence into the shared upgrade review envelope.
    pub fn json(&self) -> Value {
        let mut result = json!({"summary": self.summary()});
        if !self.verbose {
            result["view"] = json!("summary");
            result["checks"] = json!({
                "transitiveSecurity": self.include_transitive_security,
                "dependencyIssues": self.include_dependency_issues,
                "minSeverity": self.min_severity.unwrap_or(githits_api::VulnerabilitySeverity::Low),
            });
        }
        // Move the projected values into the envelope. json! would serialize them again.
        result["reviews"] = self
            .batch
            .reviews
            .iter()
            .map(|review| {
                let mut row = if self.verbose {
                    project_review(review, self.selection(), true)
                } else {
                    compact_review(review, self.selection(), self.batch.reviews.len() == 1)
                };
                if self.min_severity.is_some() {
                    // Older filtered responses report negatives for versions with hidden matches.
                    for side in ["current", "target"] {
                        if row["security"][side]["affectedCount"] == 0
                            && row["security"][side]["assessmentStatus"] == "NON_AFFECTING"
                        {
                            row["security"][side]
                                .as_object_mut()
                                .unwrap()
                                .remove("assessmentStatus");
                        }
                    }
                }
                row
            })
            .collect();
        optional(
            &mut result,
            "filter",
            self.changes
                .map(|changes| json!({"changes": changes.name()})),
        );
        if self.verbose
            && let Some(level) = self.min_severity
        {
            result["filter"]["minSeverity"] = json!(level);
        }
        result
    }

    pub(super) fn summary(&self) -> Summary {
        let reviews = &self.batch.reviews;
        Summary {
            total: self.batch.total,
            with_unknowns: reviews
                .iter()
                .filter(|review| !review.unknown_details.is_empty())
                .count(),
            with_added_advisories: reviews
                .iter()
                .filter(|review| {
                    review
                        .security
                        .as_ref()
                        .and_then(|security| security.introduced.as_ref())
                        .is_some_and(|items| !items.is_empty())
                })
                .count(),
            with_direct_dependency_changes: reviews
                .iter()
                .filter(|review| {
                    review
                        .dependency_changes
                        .as_ref()
                        .and_then(|changes| changes.direct.as_ref())
                        .is_some_and(has_changes)
                })
                .count(),
            with_transitive_vulnerability_additions: reviews
                .iter()
                .filter(|review| {
                    review
                        .security
                        .as_ref()
                        .and_then(|security| security.transitive.as_ref())
                        .is_some_and(|security| security.introduced_package_details.total_count > 0)
                })
                .count(),
        }
    }
}

/// The releases behind the evidence, or the request where no release matched.
/// The review echoes the request, which can be a selector such as latest or 5.x.
pub(super) fn reviewed_versions(review: &UpgradeReview) -> (&str, &str) {
    (
        review
            .current_resolved_version
            .as_deref()
            .unwrap_or(&review.current_version),
        review
            .target_resolved_version
            .as_deref()
            .unwrap_or(&review.target_version),
    )
}

fn add_resolved_versions(review: &UpgradeReview, value: &mut Value) {
    optional(
        value,
        "currentResolvedVersion",
        review.current_resolved_version.as_deref(),
    );
    optional(
        value,
        "targetResolvedVersion",
        review.target_resolved_version.as_deref(),
    );
}

/// The backend explains the failure but returned no evidence for the pair, so
/// its zero counts mean nothing.
pub(super) fn nothing_reviewed(review: &UpgradeReview) -> bool {
    !review.unknown_details.is_empty()
        && review.security.as_ref().is_none_or(|s| {
            s.current.is_none()
                && s.target.is_none()
                && s.transitive.is_none()
                && s.bundled_components.is_none()
        })
        && review.dependency_changes.is_none()
        && review.dependency_issues.is_none()
        && review.migration_guides.as_ref().is_none_or(Vec::is_empty)
        && review.compatibility.is_none()
        && review
            .changelog_statements
            .as_ref()
            .is_none_or(|statements| statements.coverage.is_empty())
}

pub(super) fn has_changes(group: &UpgradeChangeGroup) -> bool {
    !group.added.is_empty() || !group.removed.is_empty() || !group.changed.is_empty()
}

fn project_review(review: &UpgradeReview, selection: &str, verbose: bool) -> Value {
    let mut result = json!({
        "registry": review.registry,
        "name": review.name,
        "currentVersion": review.current_version,
        "targetVersion": review.target_version,
        "versionDelta": review.version_delta,
        "unknowns": review.unknown_details.iter().map(|detail| &detail.message).collect::<Vec<_>>(),
        "unknownDetails": review.unknown_details.iter().map(project_unknown).collect::<Vec<_>>(),
    });
    add_resolved_versions(review, &mut result);
    optional(
        &mut result,
        "latestVersion",
        review.latest_version.as_deref(),
    );
    if let Some(pair) = &review.lifecycle {
        for (key, side) in [("current", &pair.current), ("target", &pair.target)] {
            if let Some(value) = crate::format::lifecycle_json(side.as_ref(), verbose) {
                result["lifecycle"][key] = value;
            }
        }
    }
    optional(
        &mut result,
        "changelog",
        review.changelog.as_ref().map(project_changelog),
    );
    if let Some(risk) = &review.risk_coverage {
        result["changelog"]["riskCoverage"] = json!(risk);
    }
    if let Some(block) = &review.changelog_statements {
        let statements = &mut result["changelog"]["statements"];
        *statements = json!({
            "selection": selection,
            "totalCount": block.total_count,
            "matchingCount": block.matching_count,
            "coverage": block.coverage,
        });
        if let Some(items) = &block.items {
            statements["count"] = json!(items.len());
            statements["items"] = items
                .iter()
                .map(crate::changelog::project_statement)
                .collect();
        }
        let notices =
            crate::changelog::analysis_notices(&block.coverage, &review.registry, &review.name);
        if !notices.is_empty() {
            result["changelog"]["analysis"] = json!(notices);
        }
    }
    optional(
        &mut result,
        "migrationGuides",
        review.migration_guides.as_ref(),
    );
    optional(
        &mut result,
        "security",
        review.security.as_ref().map(project_security),
    );
    optional(
        &mut result,
        "compatibility",
        review.compatibility.as_ref().map(|value| {
            json!({
                "peerDependencyChanges": value.peer_dependency_changes,
                "notes": value.notes,
            })
        }),
    );
    optional(
        &mut result,
        "dependencyChanges",
        review.dependency_changes.as_ref().map(project_dependencies),
    );
    optional(
        &mut result,
        "dependencyIssues",
        review.dependency_issues.as_ref().map(project_issues),
    );
    result
}

fn project_unknown(evidence: &UpgradeUnknownEvidence) -> Value {
    let mut value = json!({
        "section": evidence.section.to_ascii_uppercase(),
        "code": evidence.code,
        "message": evidence.message,
    });
    optional(&mut value, "retryable", evidence.retryable);
    value
}

fn component_security(security: &UpgradeSecurity) -> Value {
    let mut result = json!({});
    if let Some(rows) = &security.bundled_components {
        result["bundledComponents"] = Value::Array(
            rows.iter()
                .map(|row| {
                    json!({
                        "component":row.component,
                        "currentVersions":row.current_versions,
                        "targetVersions":row.target_versions,
                        "fixedCount":row.fixed_count,
                        "notAddressedCount":row.unchanged_count,
                        "introducedCount":row.introduced_count,
                        "targetAffectedCount":row.target_affected_count,
                    })
                })
                .collect(),
        );
    }
    result
}

fn project_security(security: &UpgradeSecurity) -> Value {
    let mut result = component_security(security);
    for (first, second, advisories) in [
        ("added", "introduced", &security.introduced),
        ("removed", "fixed", &security.fixed),
        ("notAddressed", "unchanged", &security.unchanged),
    ] {
        if let Some(advisories) = advisories {
            let findings = Value::Array(advisories.iter().map(project_advisory).collect());
            result[first] = findings.clone();
            result[second] = findings;
        }
    }
    optional(
        &mut result,
        "current",
        security.current.as_ref().map(project_version_security),
    );
    optional(
        &mut result,
        "target",
        security.target.as_ref().map(project_version_security),
    );
    optional(
        &mut result,
        "transitive",
        security.transitive.as_ref().map(project_transitive),
    );
    result
}

fn project_version_security(security: &UpgradeVersionSecurity) -> Value {
    let mut result = json!({
        "version": security.version,
        "affectedCount": security.affected_count,
        "unknownVulnerabilityCount": security.unknown_count,
        "nonAffectingCount": security.non_affecting_count,
        "allCount": security.all_count,
        "assessmentStatus": security.assessment_status.to_ascii_uppercase(),
        "advisories": security.advisories.iter().map(project_advisory).collect::<Vec<_>>(),
    });
    optional(&mut result, "publishedAt", security.published_at.as_deref());
    optional(&mut result, "deprecated", security.deprecated);
    optional(
        &mut result,
        "deprecationReason",
        security.deprecation_reason.as_deref(),
    );
    result
}

fn project_advisory(advisory: &UpgradeAdvisory) -> Value {
    let mut result = json!({
        "aliases": advisory.aliases,
        "advisorySource": publisher(&advisory.advisory_source),
        "fixedIn": advisory.fixed_in,
    });
    if !advisory.advisory_publications.is_empty() {
        result["advisoryPublications"] = advisory
            .advisory_publications
            .iter()
            .map(|p| crate::publications::publication_json(advisory.id.as_deref(), p))
            .collect();
    }
    optional(&mut result, "id", advisory.id.as_deref());
    optional(&mut result, "summary", advisory.summary.as_deref());
    optional(
        &mut result,
        "severity",
        advisory.severity.map(crate::format::json_score),
    );
    optional(
        &mut result,
        "severityLabel",
        advisory
            .severity_label
            .as_deref()
            .map(str::to_ascii_lowercase),
    );
    optional(&mut result, "isMalicious", advisory.is_malicious);
    // Every listed advisory affects its release, so only another status is news.
    optional(
        &mut result,
        "assessmentStatus",
        advisory
            .assessment_status
            .as_deref()
            .filter(|status| *status != "affected")
            .map(str::to_ascii_uppercase),
    );
    optional(
        &mut result,
        "assessmentReasons",
        advisory
            .assessment_reasons
            .as_ref()
            .filter(|reasons| !reasons.is_empty())
            .map(|reasons| {
                reasons
                    .iter()
                    .map(|reason| reason.to_ascii_uppercase())
                    .collect::<Vec<_>>()
            }),
    );
    result
}

fn project_transitive(security: &UpgradeTransitiveSecurity) -> Value {
    let introduced = &security.introduced_package_details;
    let fixed = &security.fixed_package_details;
    let remaining = &security.still_affected_package_details;
    json!({
        "currentAffected": security.current_affected,
        "targetAffected": security.target_affected,
        "introducedPackages": security.introduced_packages,
        "fixedPackages": security.fixed_packages,
        "introducedPackageDetails": introduced.entries.iter().map(project_transitive_package).collect::<Vec<_>>(),
        "introducedPackageDetailsTotalCount": introduced.total_count,
        "introducedPackageDetailsTruncated": introduced.truncated,
        "fixedPackageDetails": fixed.entries.iter().map(project_transitive_package).collect::<Vec<_>>(),
        "fixedPackageDetailsTotalCount": fixed.total_count,
        "fixedPackageDetailsTruncated": fixed.truncated,
        "stillAffectedPackageDetails": remaining.entries.iter().map(project_transitive_package).collect::<Vec<_>>(),
        "stillAffectedPackageDetailsTotalCount": remaining.total_count,
        "stillAffectedPackageDetailsTruncated": remaining.truncated,
    })
}

fn project_transitive_package(package: &UpgradeTransitivePackage) -> Value {
    let mut result = json!({
        "id": package.id,
        "registry": package.registry,
        "name": package.name,
        "versions": package.versions,
        "affectedCount": package.affected_count,
        "advisoryIds": package.advisory_ids,
        "advisories": package.advisories.iter().map(|advisory| json!({
            "advisoryId": advisory.advisory_id,
            "advisorySource": publisher(&advisory.advisory_source),
        })).collect::<Vec<_>>(),
    });
    if !package.advisory_publications.is_empty() {
        result["advisoryPublications"] = package
            .advisory_publications
            .iter()
            .map(|p| crate::publications::publication_json(Some(&p.finding_id), &p.publication))
            .collect();
    }
    optional(
        &mut result,
        "maxSeverityScore",
        package.max_severity_score.map(crate::format::json_score),
    );
    optional(
        &mut result,
        "maxSeverityLabel",
        package
            .max_severity_label
            .as_deref()
            .map(str::to_ascii_lowercase),
    );
    result
}

fn project_dependencies(changes: &UpgradeDependencyChanges) -> Value {
    let mut output = json!({});
    for (name, group) in [
        ("direct", changes.direct.as_ref()),
        ("transitive", changes.transitive.as_ref()),
    ] {
        if let Some(group) = group {
            output[name] = json!({
                "added": group.added.iter().map(project_change).collect::<Vec<_>>(),
                "removed": group.removed.iter().map(project_change).collect::<Vec<_>>(),
                "changed": group.changed.iter().map(project_change).collect::<Vec<_>>(),
            });
        }
    }
    output
}

fn project_change(change: &UpgradeChange) -> Value {
    let mut output = json!({
        "name": change.name,
        "fromVersions": change.from_versions,
        "toVersions": change.to_versions,
    });
    optional(
        &mut output,
        "registry",
        change.registry.as_deref().map(str::to_ascii_lowercase),
    );
    optional(&mut output, "version", change.version.as_deref());
    optional(&mut output, "constraint", change.constraint.as_deref());
    optional(
        &mut output,
        "type",
        change.r#type.as_deref().map(str::to_ascii_lowercase),
    );
    output
}

fn project_issues(issues: &UpgradeDependencyIssues) -> Value {
    json!({
        "currentTotal": issues.current_total,
        "targetTotal": issues.target_total,
        "introducedDeprecated": issues.introduced_deprecated,
        "introducedDuplicates": issues.introduced_duplicates,
        "introducedConflicts": issues.introduced_conflicts,
        "introducedOutdated": issues.introduced_outdated,
    })
}

fn project_changelog(changelog: &UpgradeChangelog) -> Value {
    let mut result = json!({
        "entries": changelog.entries.iter().map(project_entry).collect::<Vec<_>>(),
        "totalEntries": changelog.total_entries,
        "totalEntriesWithBodies": changelog.total_entries_with_bodies,
        "truncated": changelog.truncated,
        "hasReleaseNoteBodies": changelog.has_release_note_bodies,
    });
    optional(&mut result, "source", changelog.source.as_deref());
    optional(&mut result, "fallback", changelog.fallback.as_deref());
    result
}

fn project_entry(entry: &UpgradeChangelogEntry) -> Value {
    let mut result = json!({"version": entry.version});
    optional(&mut result, "detailSource", entry.detail_source.as_deref());
    optional(&mut result, "publishedAt", entry.published_at.as_deref());
    optional(&mut result, "htmlUrl", entry.html_url.as_deref());
    optional(&mut result, "body", entry.body.as_deref());
    optional(&mut result, "bodyPreview", entry.body_preview.as_deref());
    optional(&mut result, "headline", entry.headline.as_deref());
    result
}

fn optional(object: &mut Value, key: &str, value: Option<impl Serialize>) {
    if let Some(value) = value {
        object[key] = json!(value);
    }
}
pub(super) fn change_preview(
    items: &[githits_api::ChangelogStatement],
) -> Vec<&githits_api::ChangelogStatement> {
    use githits_api::{ChangelogClassification, ChangelogTier};
    let priority = |item: &githits_api::ChangelogStatement| match &item.classification {
        ChangelogClassification::Assessed(c) if c.tier == ChangelogTier::MustAct => {
            u8::from(c.ambiguous)
        }
        _ => 2,
    };
    let mut selected: Vec<_> = (0..=2)
        .flat_map(|tier| {
            items
                .iter()
                .enumerate()
                .filter(move |(_, item)| priority(item) == tier)
        })
        .take(2)
        .collect();
    selected.sort_by_key(|(index, _)| *index);
    selected.into_iter().map(|(_, item)| item).collect()
}

/// Keep the same bounded advisory title in compact JSON and terminal previews.
pub(super) fn compact_summary(summary: Option<&str>) -> Option<String> {
    let title = crate::sanitize(&summary?.split_whitespace().collect::<Vec<_>>().join(" "));
    let title = crate::visible_summary(Some(title.trim()))?;
    if title.chars().count() > 140 {
        let start = title.chars().take(137).collect::<String>();
        Some(format!("{}...", start.trim_end()))
    } else {
        Some(title.to_owned())
    }
}

pub(super) fn ranked(advisories: &[UpgradeAdvisory]) -> Vec<&UpgradeAdvisory> {
    let mut rows: Vec<_> = advisories.iter().collect();
    rows.sort_by(|a, b| {
        (b.is_malicious == Some(true))
            .cmp(&(a.is_malicious == Some(true)))
            .then_with(|| {
                super::text::advisory_sort_score(b).total_cmp(&super::text::advisory_sort_score(a))
            })
    });
    rows.truncate(2);
    rows
}

pub(super) fn incomplete(review: &UpgradeReview, section: &str) -> bool {
    review.unknown_details.iter().any(|u| {
        u.section.eq_ignore_ascii_case(section)
            && if section == "transitive_security" {
                matches!(
                    u.code.as_str(),
                    "transitive_vulnerability_checks_incomplete"
                        | "transitive_dependencies_unresolved"
                )
            } else {
                u.code == "vulnerability_checks_incomplete"
            }
    })
}

fn summary_security(review: &UpgradeReview, s: &UpgradeSecurity) -> Value {
    use crate::format::lifecycle::has_notice;
    let mut value = component_security(s);
    for (key, rows) in [
        ("addedCount", &s.introduced),
        ("fixedCount", &s.fixed),
        ("notAddressedCount", &s.unchanged),
    ] {
        optional(&mut value, key, rows.as_ref().map(Vec::len));
    }
    let pair = review.lifecycle.as_ref();
    for (key, version, native) in [
        ("current", &s.current, pair.and_then(|p| p.current.as_ref())),
        ("target", &s.target, pair.and_then(|p| p.target.as_ref())),
    ] {
        if let Some(v) = version {
            value[key] = json!({"affectedCount":v.affected_count,"unknownVulnerabilityCount":v.unknown_count,"assessmentStatus":v.assessment_status.to_ascii_uppercase(),"allCount":v.all_count});
            if incomplete(review, &format!("{key}_vulnerabilities")) {
                value[key]["coverageIncomplete"] = json!(true);
            }
            if v.deprecated == Some(true) && !native.is_some_and(has_notice) {
                value[key]["deprecated"] = json!(true);
                optional(
                    &mut value[key],
                    "deprecationReason",
                    v.deprecation_reason.as_ref(),
                );
            }
        }
    }
    if let Some(target) = &s.target {
        let examples: Vec<_> = ranked(&target.advisories)
            .into_iter()
            .map(|a| {
                let mut example = json!({});
                optional(&mut example, "id", a.id.as_ref());
                optional(
                    &mut example,
                    "summary",
                    compact_summary(a.summary.as_deref()),
                );
                optional(
                    &mut example,
                    "severity",
                    a.severity.map(crate::format::json_score),
                );
                optional(
                    &mut example,
                    "severityLabel",
                    a.severity_label
                        .as_ref()
                        .map(|label| label.to_ascii_lowercase()),
                );
                optional(&mut example, "isMalicious", a.is_malicious);
                if !a.fixed_in.is_empty() {
                    example["fixedIn"] = json!(a.fixed_in);
                }
                if let Some(p) = a
                    .advisory_publications
                    .iter()
                    .find(|p| crate::publications::is_publication_url(&p.advisory_url))
                {
                    example["url"] = json!(p.advisory_url);
                    example["originalId"] = json!(p.advisory_id);
                    example["sourcePublisher"] = json!(publisher(&p.source));
                }
                example
            })
            .collect();
        value["targetExamplesOmitted"] = json!(target.advisories.len() - examples.len());
        if !examples.is_empty() {
            value["targetExamples"] = Value::Array(examples);
        }
    }
    if let Some(t) = &s.transitive {
        value["transitive"] = json!({"currentAffected":t.current_affected,"targetAffected":t.target_affected,
 "introducedCount":t.introduced_package_details.total_count,"fixedCount":t.fixed_package_details.total_count,"stillAffectedCount":t.still_affected_package_details.total_count,
 "introducedTruncated":t.introduced_package_details.truncated,"fixedTruncated":t.fixed_package_details.truncated,"stillAffectedTruncated":t.still_affected_package_details.truncated});
        if incomplete(review, "transitive_security") {
            value["transitive"]["coverageIncomplete"] = json!(true);
        }
    }
    value
}

// Group equivalent notices in release order, preferring a target-version retry.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AnalysisGroup<'a> {
    #[serde(flatten)]
    pub notice: crate::changelog::Notice<'a>,
    pub count: usize,
    pub last_version: &'a str,
}
pub(super) fn grouped_analysis<'a>(
    review: &UpgradeReview,
    coverage: &'a [crate::ChangelogVersionCoverage],
    preserve_reasons: bool,
) -> Vec<AnalysisGroup<'a>> {
    let mut positions = std::collections::HashMap::new();
    let mut groups: Vec<AnalysisGroup<'_>> = Vec::new();
    for mut notice in crate::changelog::analysis_notices(coverage, &review.registry, &review.name) {
        let version = notice.version;
        // Text groups by displayed explanation. JSON also distinguishes raw reasons.
        let reason = if preserve_reasons {
            notice.reason
        } else {
            None
        };
        let key = (notice.kind, notice.message.clone(), reason);
        let next = groups.len();
        let position = *positions.entry(key).or_insert(next);
        if position == next {
            groups.push(AnalysisGroup {
                notice,
                count: 1,
                last_version: version,
            });
        } else {
            let group = &mut groups[position];
            group.count += 1;
            group.last_version = version;
            if version == reviewed_versions(review).1 {
                notice.version = group.notice.version;
                group.notice = notice;
            }
        }
    }
    groups
}

fn compact_review(r: &UpgradeReview, selection: &str, single: bool) -> Value {
    let mut value = json!({"registry":r.registry,"name":r.name,"currentVersion":r.current_version,"targetVersion":r.target_version,"versionDelta":r.version_delta});
    add_resolved_versions(r, &mut value);
    optional(&mut value, "latestVersion", r.latest_version.as_deref());
    if !r.unknown_details.is_empty() {
        value["unknownDetails"] = r.unknown_details.iter().map(project_unknown).collect();
    }
    if let Some(pair) = &r.lifecycle {
        for (key, side) in [("current", &pair.current), ("target", &pair.target)] {
            if let Some(v) = crate::format::lifecycle_json(side.as_ref(), false) {
                value["lifecycle"][key] = v;
            }
        }
    }
    optional(
        &mut value,
        "security",
        r.security.as_ref().map(|s| summary_security(r, s)),
    );
    optional(
        &mut value,
        "migrationGuides",
        r.migration_guides.as_ref().filter(|g| !g.is_empty()),
    );
    if let Some(d) = r
        .dependency_changes
        .as_ref()
        .and_then(|d| d.direct.as_ref())
    {
        value["dependencyChanges"]["direct"] = json!({"addedCount":d.added.len(),"removedCount":d.removed.len(),"changedCount":d.changed.len()});
    }
    if let Some(c) = &r.compatibility {
        let peers = &c.peer_dependency_changes;
        value["compatibility"] = json!({"peerChangeCount":peers.len(),"peerDependencyChanges":&peers[..peers.len().min(10)],"omittedCount":peers.len().saturating_sub(10),"noteCount":c.notes.len()});
    }
    if let Some(i) = &r.dependency_issues {
        value["dependencyIssues"] = json!({"currentTotal":i.current_total,"targetTotal":i.target_total,"introducedDeprecated":i.introduced_deprecated.len(),"introducedDuplicates":i.introduced_duplicates.len(),"introducedConflicts":i.introduced_conflicts.len(),"introducedOutdated":i.introduced_outdated.len()});
    }
    let c = &mut value["changelog"];
    *c = json!({"riskCoverage":r.risk_coverage});
    if let Some(b) = &r.changelog_statements {
        let analysis = grouped_analysis(r, &b.coverage, true);
        if !analysis.is_empty() {
            c["analysis"] = json!(analysis);
        }
        let e = &mut c["statements"];
        *e = json!({"selection":selection,"totalCount":b.total_count,"matchingCount":b.matching_count});
        if single && let Some(items) = &b.items {
            e["omittedCount"] = json!(items.len().saturating_sub(2));
            e["changeExamples"] = change_preview(items)
                .into_iter()
                .map(|item| {
                    let mut row = crate::changelog::project_statement(item);
                    if let Some(map) = row.as_object_mut() {
                        map.retain(|key, _| {
                            matches!(
                                key.as_str(),
                                "version"
                                    | "heading"
                                    | "source"
                                    | "url"
                                    | "text"
                                    | "textTruncated"
                                    | "context"
                                    | "classification"
                            )
                        });
                    }
                    if let Some(map) = row["classification"].as_object_mut() {
                        map.retain(|key, _| matches!(key.as_str(), "kind" | "tier" | "ambiguous"));
                    }
                    if let Some(entry) = r.changelog.as_ref().and_then(|c| {
                        c.entries
                            .iter()
                            .find(|e| e.version.as_deref() == Some(&item.version))
                    }) {
                        optional(&mut row, "publishedAt", entry.published_at.as_ref());
                        if item.url.is_none() {
                            optional(&mut row, "url", entry.html_url.as_ref());
                        }
                    }
                    row
                })
                .collect();
            optional(
                c,
                "fallback",
                r.changelog.as_ref().and_then(|c| c.fallback.as_ref()),
            );
        }
    }
    value
}

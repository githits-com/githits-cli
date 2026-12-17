use super::UpgradeReviewOutcome;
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
        // Move the projected values into the envelope. json! would serialize them again.
        result["reviews"] = self
            .batch
            .reviews
            .iter()
            .map(|review| project_review(review, self.selection(), self.verbose))
            .collect();
        optional(
            &mut result,
            "filter",
            self.changes
                .map(|changes| json!({"changes": changes.name()})),
        );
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

fn project_security(security: &UpgradeSecurity) -> Value {
    let mut result = json!({});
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
        "fixedIn": advisory.fixed_in,
    });
    if !advisory.advisory_publications.is_empty() {
        result["advisoryPublications"] = advisory
            .advisory_publications
            .iter()
            .map(|p| publication_json(advisory.id.as_deref(), p))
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
    result
}

pub(super) fn publisher(source: &str) -> &str {
    match source {
        "osv" => "OSV",
        "vcpkg" => "VCPKG",
        "github_project" => "GITHUB_PROJECT",
        "cve_list" => "CVE_LIST",
        other => other,
    }
}

fn publication_json(id: Option<&str>, p: &githits_api::UpgradeAdvisoryPublication) -> Value {
    json!({"advisoryId":id,"originalId":p.advisory_id,"sourcePublisher":publisher(&p.source),"url":p.advisory_url})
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
    });
    if !package.advisory_publications.is_empty() {
        result["advisoryPublications"] = package
            .advisory_publications
            .iter()
            .map(|p| publication_json(Some(&p.finding_id), &p.publication))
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

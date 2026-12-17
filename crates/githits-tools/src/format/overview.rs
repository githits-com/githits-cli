use super::{changelog_summary, date, nonempty_object, sanitize};
use crate::vulnerabilities::severity_band;
use githits_api::{LicenseInfo, PackageInfo, SelectedVersion};
use serde_json::{Value, json};

pub(super) fn assesses_selected_version(release: &SelectedVersion) -> bool {
    release.requested_version.is_some()
        || release.registry_latest_difference.is_some()
        || !release.is_latest
}

pub(super) fn assessment_json(
    security: &githits_api::Security,
    release: &SelectedVersion,
    verbose: bool,
) -> Value {
    let affects_key = if assesses_selected_version(release) {
        "affectsSelectedVersion"
    } else {
        "affectsLatest"
    };
    let reasons = security.assessment_reasons.as_ref().map(|reasons| {
        reasons
            .iter()
            .map(|reason| reason.to_ascii_uppercase())
            .collect::<Vec<_>>()
    });
    let gaps: Vec<_> = security
        .coverage_gaps
        .iter()
        .flatten()
        .map(|gap| {
            // Package summary JSON carries the explanation. The separate ID
            // selects the compact text grouping, as in the TypeScript host.
            super::without_nulls(json!({
                "check": gap.check, "reason": gap.reason, "message": gap.message,
                "nextStep": gap.next_step, "retryAt": gap.retry_at,
            }))
        })
        .collect();
    super::without_nulls(json!({
        "total": security.affected_vulnerability_count,
        (affects_key): security.selected_version_affected,
        "assessmentStatus": security.assessment_status.to_ascii_uppercase(),
        "assessmentComplete": security.assessment_complete,
        "corpusChecks": crate::vulnerabilities::source_checks::evidence(&security.source_checks, !verbose),
        "assessmentReasons": reasons,
        "coverageGaps": (!gaps.is_empty()).then_some(gaps),
        "unknownVulnerabilityCount": security.unknown_vulnerability_count,
    }))
}

pub(super) fn license(release: &SelectedVersion) -> Option<&str> {
    match &release.license_info {
        Some(info) if release.requested_version.is_some() => info.release_value.as_deref(),
        Some(info) => info.display_value.as_deref(),
        // The API defines this as selected-release only, without package fallback.
        None => release.license.as_deref(),
    }
}

pub(super) fn license_json(info: &LicenseInfo) -> Value {
    let limits = info.limitations.iter().map(|limit| json!({
        "code":limit.code.to_ascii_uppercase(), "source":limit.source.to_ascii_uppercase(), "message":limit.message
    })).collect::<Vec<_>>();
    let mut result = super::without_nulls(json!({
        "limitations":limits,
        "displayValue":info.display_value,
        "releaseValue":info.release_value,
        "kind":info.kind.to_ascii_uppercase(),
        "scope":info.scope.as_ref().map(|s|s.to_ascii_uppercase()),
        "status":info.status,
        "explanation":info.explanation
    }));
    result["identifiedExpression"] = json!(info.identified_expression);
    if let Some(policy) = &info.policy_evidence {
        result["policyEvidence"] = json!(policy);
    }
    result
}

pub(super) fn license_text(info: &LicenseInfo, width: usize) -> String {
    let mut lines = vec!["License evidence".to_owned()];
    let mut add = |value: String| {
        let line = super::wrap(&value, width.saturating_sub(2), false);
        let (first, rest) = line.split_once('\n').unwrap_or((&line, ""));
        lines.push(format!("  {first}"));
        let rest = super::wrap(rest, width.saturating_sub(4), false);
        lines.extend(rest.lines().map(|line| format!("    {line}")));
    };
    add(format!(
        "Identified expression: {}",
        info.identified_expression
            .as_deref()
            .unwrap_or("unresolved")
    ));
    let mut source = vec![info.kind.to_ascii_uppercase()];
    source.extend(info.scope.as_ref().map(|scope| scope.to_ascii_uppercase()));
    source.push(info.status.clone());
    add(format!("Source: {}", source.join(" / ")));
    for limit in &info.limitations {
        add(format!(
            "{}: {}",
            limit.source.to_ascii_uppercase(),
            limit.message
        ));
    }
    lines.join("\n")
}

pub(super) fn advisories(report: &PackageInfo) -> Vec<Value> {
    report
        .advisory_history
        .iter()
        .flat_map(|h| h.recent.iter().flatten())
        .filter_map(|row| {
            let score = row.severity_score;
            nonempty_object(json!({
                "id":row.osv_id.as_ref().filter(|v|!v.is_empty()),
                "summary":row.summary.as_ref().filter(|v|!v.is_empty()),
                "severity":score,
                "severityLabel":severity_band(score),
                "publishedAt":date(row.published_at.as_deref()),
            }))
        })
        .collect()
}

pub(super) fn changes(release: &SelectedVersion) -> Option<Vec<Value>> {
    if release.requested_version.is_some() {
        return None;
    }
    let entries = release
        .recent_changelogs
        .as_ref()?
        .iter()
        .filter_map(|entry| {
            let version = entry
                .version
                .as_ref()
                .filter(|v| !v.is_empty())
                .or_else(|| entry.normalized_version.as_ref().filter(|v| !v.is_empty()))?;
            Some(super::without_nulls(json!({
                "version":version,"date":date(entry.published_at.as_deref()),
                "summary":changelog_summary(entry.body.as_deref())
            })))
        })
        .collect::<Vec<_>>();
    (!entries.is_empty()).then_some(entries)
}

pub(super) fn history_text(report: &PackageInfo, heading: impl Fn(&str) -> String) -> Vec<String> {
    let mut sections = Vec::new();
    let rows = advisories(report);
    if !rows.is_empty() {
        let mut lines = vec![heading("Native advisory history (all versions)")];
        let width = rows
            .iter()
            .filter_map(|r| r["severityLabel"].as_str())
            .map(str::len)
            .max()
            .unwrap_or_default();
        for row in rows {
            let mut fields = Vec::new();
            if let Some(label) = row["severityLabel"].as_str() {
                fields.push(format!("{label:width$}"));
            }
            fields.extend(
                ["id", "publishedAt", "summary"]
                    .into_iter()
                    .filter_map(|k| row[k].as_str().map(sanitize)),
            );
            lines.push(format!("  {}", fields.join("  ")));
        }
        sections.push(lines.join("\n"));
    }
    if let Some(rows) = changes(&report.selected_version) {
        let mut lines = vec![heading("Recent changes")];
        for row in rows {
            let fields = ["version", "date", "summary"]
                .into_iter()
                .filter_map(|k| row[k].as_str().map(sanitize))
                .collect::<Vec<_>>();
            lines.push(format!("  {}", fields.join("  ")));
        }
        sections.push(lines.join("\n"));
    }
    sections
}

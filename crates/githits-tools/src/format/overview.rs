use super::{changelog_summary, date, nonempty_object, sanitize};
use crate::vulnerabilities::{severity_band, severity_json};
use githits_api::{PackageInfo, SelectedVersion};
use serde_json::{Value, json};
use unicode_width::UnicodeWidthStr;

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
            // The vulnerability report has the advisories of each check.
            super::without_nulls(json!({
                "check": gap.check, "reason": gap.reason, "message": gap.message,
                "nextStep": gap.next_step, "retryAt": gap.retry_at,
                "progress": gap.progress.as_ref().map(|value| value.to_ascii_uppercase()),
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
        "affectedSeveritySummary": security.affected_severity.as_ref().map(severity_json),
        "affectedMalwareCount": security.affected_malware_count,
        "undecidedBundledAdvisoryCount": security.undecided_bundled_advisory_count,
        "versionMatchedBundledAdvisoryCount": security.version_matched_bundled_advisory_count,
        "versionMatchedBundledSeveritySummary":
            security.version_matched_bundled_severity.as_ref().map(severity_json),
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

/// A release's version and date, with its summary wrapped beside them.
pub(super) fn change_row(
    version: &str,
    date: Option<&str>,
    summary: Option<&str>,
    width: usize,
) -> String {
    let mut line = format!("  {version}");
    if let Some(date) = date {
        line.push_str(&format!("  {date}"));
    }
    if let Some(summary) = summary {
        line.push_str("  ");
        let column = line.width();
        let summary = super::text::wrap(summary, width.saturating_sub(column).max(1), true);
        line.push_str(&summary.replace('\n', &format!("\n{}", " ".repeat(column))));
    }
    line
}

pub(super) fn history_text(
    report: &PackageInfo,
    width: usize,
    heading: impl Fn(&str) -> String,
) -> Vec<String> {
    let mut sections = Vec::new();
    let rows = advisories(report);
    if !rows.is_empty() {
        let total = report.advisory_history.as_ref().map_or(0, |h| h.total);
        let mut lines = vec![heading(&if (rows.len() as u64) < total {
            format!(
                "Recent advisories for the package itself ({} of {total}, all versions)",
                rows.len()
            )
        } else {
            "Advisories for the package itself (all versions)".into()
        })];
        let label_width = rows
            .iter()
            .filter_map(|r| r["severityLabel"].as_str())
            .map(str::len)
            .max()
            .unwrap_or_default();
        for row in rows {
            let mut fields = Vec::new();
            if let Some(label) = row["severityLabel"].as_str() {
                fields.push(format!("{label:label_width$}"));
            }
            fields.extend(
                ["id", "publishedAt"]
                    .into_iter()
                    .filter_map(|k| row[k].as_str().map(sanitize)),
            );
            lines.push(format!("  {}", fields.join("  ")));
            // Titles take their own row, as in the vulnerability report.
            if let Some(summary) = row["summary"].as_str() {
                let title = super::text::wrap(summary, width.saturating_sub(4).max(1), true);
                lines.extend(title.lines().map(|line| format!("    {line}")));
            }
        }
        sections.push(lines.join("\n"));
    }
    if let Some(rows) = changes(&report.selected_version) {
        let mut lines = vec![heading("Recent changes")];
        for row in rows {
            let field = |key: &str| row[key].as_str().map(sanitize);
            lines.push(change_row(
                &field("version").unwrap_or_default(),
                field("date").as_deref(),
                row["summary"].as_str(),
                width,
            ));
        }
        sections.push(lines.join("\n"));
    }
    sections
}

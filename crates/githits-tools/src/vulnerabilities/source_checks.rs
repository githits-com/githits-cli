//! Package overviews and vulnerability reports use the same local lookup and
//! refresh evidence. Neither tells us whether a release is affected.
use super::text::wrap_words;
use githits_api::SourceCheck;
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

// The public API permits new values. Only translate known wire spellings.
fn spelling(value: &str, known: &[&str]) -> String {
    if known.contains(&value) {
        value.to_ascii_uppercase()
    } else {
        value.to_owned()
    }
}

pub(crate) fn evidence(checks: &[SourceCheck], compact: bool) -> Option<Value> {
    if checks.is_empty() {
        return None;
    }
    let mut rows = Vec::new();
    let mut keyed = serde_json::Map::new();
    for check in checks {
        let corpus = spelling(
            &check.source,
            &[
                "osv_packages",
                "cve_list_packages",
                "github_project_packages",
                "osv_repository",
                "vcpkg",
            ],
        );
        let state = match check.status.as_str() {
            "found" => "READ".to_owned(),
            status => spelling(status, &["empty", "partial", "unavailable", "not_checked"]),
        };
        let refresh = check.refresh.as_deref().map(|value| {
            spelling(
                value,
                &[
                    "failed",
                    "partial",
                    "not_tracked",
                    "not_started",
                    "running",
                    "unavailable",
                    "succeeded",
                ],
            )
        });
        if compact {
            let mut item = json!({"state":state});
            if let Some(refresh) = refresh {
                item["refresh"] = json!(refresh);
            }
            keyed.insert(corpus, item);
        } else {
            rows.push(json!({
                "corpus": corpus, "state": state, "acquisitionStatus":refresh,
                "lastSuccessAt":check.last_success_at, "lastFullSuccessAt":check.last_full_success_at
            }));
        }
    }
    Some(if compact {
        Value::Object(keyed)
    } else {
        Value::Array(rows)
    })
}

fn scope(source: &str, verbose: bool) -> &str {
    match source {
        "osv_packages" => "OSV registry",
        "cve_list_packages" if verbose => "CVE compatible import",
        "cve_list_packages" => "CVE",
        "github_project_packages" if verbose => "GitHub project poll",
        "github_project_packages" => "GitHub project",
        "osv_repository" if verbose => "OSV repository",
        "osv_repository" => "OSV repo",
        "vcpkg" => "vcpkg ports",
        other => other,
    }
}

fn state(value: &str, verbose: bool) -> &str {
    match (value, verbose) {
        ("found", true) => "records read",
        ("found", false) => "Records",
        ("empty", true) => "no records",
        ("empty", false) => "Empty",
        ("partial", true) => "partial",
        ("partial", false) => "Partial",
        ("unavailable", true) => "unavailable",
        ("unavailable", false) => "Unavailable",
        ("not_checked", true) => "not checked",
        ("not_checked", false) => "Not checked",
        _ => value,
    }
}

fn refresh(value: &str) -> &str {
    match value {
        "failed" => "refresh failed",
        "partial" => "refresh partial",
        "not_tracked" => "untracked",
        "not_started" => "no poll yet",
        "running" => "refresh running",
        "unavailable" => "refresh history unavailable",
        "succeeded" => "refresh succeeded",
        other => other,
    }
}

/// A backend timestamp as the report prints times, e.g. `2026-12-23 12:00Z`.
pub(crate) fn clock(value: &str) -> String {
    static UTC: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"T(\d\d:\d\d):\d\d(?:\.\d+)?Z$").unwrap());
    UTC.replace(value, " ${1}Z").into_owned()
}

fn detailed(check: &SourceCheck) -> String {
    let mut parts = vec![state(&check.status, true).to_owned()];
    if let Some(status) = check.refresh.as_deref()
        && (status != "succeeded" || check.last_success_at.is_none())
    {
        parts.push(refresh(status).to_owned());
    }
    if check.source != "osv_repository"
        && let Some(time) = &check.last_success_at
    {
        parts.push(format!("success {}", clock(time)));
    }
    if check.source == "osv_packages"
        && let Some(time) = &check.last_full_success_at
    {
        parts.push(format!("full {}", clock(time)));
    }
    format!("{}: {}", scope(&check.source, true), parts.join(", "))
}

fn compact(checks: &[SourceCheck]) -> String {
    // Preserve first-seen group order and the order of sources within each group.
    let mut groups: Vec<(&str, Vec<String>)> = Vec::new();
    for check in checks {
        let mut name = scope(&check.source, false).to_owned();
        if let Some(status) = check.refresh.as_deref().filter(|s| *s != "succeeded") {
            name.push_str(&format!(" ({})", refresh(status)));
        }
        if let Some((_, names)) = groups.iter_mut().find(|(key, _)| *key == check.status) {
            names.push(name);
        } else {
            groups.push((&check.status, vec![name]));
        }
    }
    groups
        .into_iter()
        .map(|(key, names)| format!("{}: {}", state(key, false), names.join(", ")))
        .collect::<Vec<_>>()
        .join(" | ")
}

pub(crate) fn lines(
    checks: &[SourceCheck],
    verbose: bool,
    width: usize,
    has_gaps: bool,
) -> Vec<String> {
    if checks.is_empty() {
        return Vec::new();
    }
    let mut lines = if verbose {
        checks.iter().map(detailed).collect()
    } else {
        vec![compact(checks)]
    };
    if !has_gaps
        && checks.iter().any(|check| {
            matches!(
                check.refresh.as_deref(),
                Some("failed" | "partial" | "unavailable")
            ) || matches!(
                check.status.as_str(),
                "partial" | "not_checked" | "unavailable"
            )
        })
    {
        lines.push("Check current maintainer advisories before relying on these results.".into());
    }
    lines
        .into_iter()
        .map(|line| wrap_words(&line, width, "", "  "))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_observation_values_retain_their_spelling() {
        let checks = serde_json::from_value::<Vec<SourceCheck>>(json!([
            {"source":"partnerFeed","status":"futureState","refresh":"mixedCase"},
            {"source":"partnerfeed","status":"not_checked","refresh":"not_tracked"}
        ]))
        .unwrap();
        assert_eq!(
            evidence(&checks, true).unwrap(),
            json!({
                "partnerFeed":{"state":"futureState","refresh":"mixedCase"},
                "partnerfeed":{"state":"NOT_CHECKED","refresh":"NOT_TRACKED"}
            })
        );
        let detailed = evidence(&checks, false).unwrap();
        assert_eq!(detailed[0]["corpus"], "partnerFeed");
        assert_eq!(detailed[0]["state"], "futureState");
        assert_eq!(detailed[0]["acquisitionStatus"], "mixedCase");
    }
}

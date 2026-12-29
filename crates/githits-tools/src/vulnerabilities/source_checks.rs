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

fn source_name(source: &str) -> &str {
    match source {
        "osv_packages" => "OSV",
        "cve_list_packages" => "CVE List",
        "github_project_packages" => "GitHub project advisories",
        "osv_repository" => "OSV repository data",
        "vcpkg" => "vcpkg ports",
        other => other,
    }
}

fn state(value: &str) -> &str {
    match value {
        "found" => "records found",
        "empty" => "no records",
        "partial" => "only partly read",
        "unavailable" => "unavailable",
        "not_checked" => "not checked",
        other => other,
    }
}

fn update(value: &str) -> &str {
    match value {
        "failed" => "last update failed",
        "partial" => "last update incomplete",
        "not_tracked" => "project not tracked",
        "not_started" => "not fetched yet",
        "running" => "update in progress",
        "unavailable" => "update status unknown",
        "succeeded" => "last update succeeded",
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
    let mut line = format!("{}: {}", source_name(&check.source), state(&check.status));
    if let Some(status) = check.refresh.as_deref()
        && (status != "succeeded" || check.last_success_at.is_none())
    {
        line.push_str(&format!(" ({})", update(status)));
    }
    let mut times = Vec::new();
    if check.source != "osv_repository"
        && let Some(time) = &check.last_success_at
    {
        times.push(format!("last updated {}", clock(time)));
    }
    if check.source == "osv_packages"
        && let Some(time) = &check.last_full_success_at
    {
        times.push(format!("last full import {}", clock(time)));
    }
    if !times.is_empty() {
        line.push_str(&format!("; {}", times.join(", ")));
    }
    line
}

/// One sentence: which sources have records, which have none, which are missing.
fn compact(checks: &[SourceCheck]) -> String {
    const ORDER: [(&str, &str); 5] = [
        ("found", "records found in"),
        ("empty", "no records in"),
        ("partial", "only partly read:"),
        ("unavailable", "unavailable:"),
        ("not_checked", "not checked:"),
    ];
    let mut groups: Vec<(&str, Vec<String>)> = Vec::new();
    for check in checks {
        let mut name = source_name(&check.source).to_owned();
        if let Some(status) = check.refresh.as_deref().filter(|s| *s != "succeeded") {
            name.push_str(&format!(" ({})", update(status)));
        }
        if let Some((_, names)) = groups.iter_mut().find(|(key, _)| *key == check.status) {
            names.push(name);
        } else {
            groups.push((&check.status, vec![name]));
        }
    }
    let position = |key: &str| ORDER.iter().position(|(state, _)| *state == key);
    // Found, none, then what was not read, whatever order the sources have.
    groups.sort_by_key(|(key, _)| position(key).unwrap_or(ORDER.len()));
    let parts = groups
        .into_iter()
        .map(|(key, mut names)| {
            let last = names.pop().unwrap_or_default();
            let joined = if names.is_empty() {
                last
            } else {
                let conjunction = if key == "empty" { "or" } else { "and" };
                format!("{} {conjunction} {last}", names.join(", "))
            };
            match position(key) {
                Some(index) => format!("{} {joined}", ORDER[index].1),
                None => format!("{key}: {joined}"),
            }
        })
        .collect::<Vec<_>>();
    format!("Advisory sources: {}.", parts.join("; "))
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

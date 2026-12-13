//! Shared list and search presentation of total indexing durations.
use crate::format::sanitize;
use githits_api::{IndexingDuration, IndexingWorkEstimate};
use serde_json::{Value, json};

pub(crate) fn duration(value: &IndexingDuration) -> Value {
    json!({
        "lowerSeconds": value.lower_seconds, "upperSeconds": value.upper_seconds,
        "elapsedSeconds": value.elapsed_seconds, "sampleCount": value.sample_count,
        "source": value.source,
    })
}

pub(crate) fn estimates(entries: &[IndexingWorkEstimate]) -> Vec<Value> {
    entries.iter().map(|row| {
        let compact = |mut value: Value| {
            value.as_object_mut().unwrap().retain(|_, v| !v.is_null());
            value
        };
        compact(json!({
            "kind": row.kind.to_ascii_uppercase(), "targets": row.targets,
            "repositoryUrl": row.repo_url, "commitSha": row.commit_sha,
            "unavailableReason": row.unavailable_reason.as_ref().map(|s| s.to_ascii_uppercase()),
            "estimate": row.estimate.as_ref().map(duration).map(compact),
        }))
    }).collect()
}

/// Round the longest total up with ten seconds of headroom. Unknown work
/// keeps the default wait floor. Elapsed time is not a remaining-time estimate.
pub(crate) fn wait(entries: &[IndexingWorkEstimate], single: Option<&IndexingDuration>) -> u32 {
    let mut upper = None;
    let mut unknown = false;
    let mut observe = |value: Option<&IndexingDuration>| match value.and_then(|v| v.upper_seconds) {
        Some(seconds) => upper = upper.max(Some(seconds)),
        None => unknown = true,
    };
    if entries.is_empty() {
        observe(single);
    } else {
        for entry in entries {
            observe(entry.estimate.as_ref());
        }
    }
    upper.map_or(30_000, |seconds| {
        ((seconds.min(110) as u32 + 10).div_ceil(10) * 10_000).max(if unknown { 30_000 } else { 0 })
    })
}

pub(crate) fn timing(value: &IndexingDuration) -> String {
    let mut text = match (value.lower_seconds, value.upper_seconds) {
        (Some(low), Some(high)) => format!("estimated total: {low}-{high}s"),
        (_, Some(high)) => format!("estimated total up to {high}s"),
        _ => "no estimate available".into(),
    };
    if let Some(elapsed) = value.elapsed_seconds {
        text.push_str(&format!(", elapsed: {elapsed}s"));
    }
    text
}

pub(crate) fn preparation(lines: &mut Vec<String>, entry: &IndexingWorkEstimate, width: usize) {
    use crate::format::{repository_name, source::source_bullet, wrap};
    let requested = sanitize(&entry.targets.join(", "));
    let repo = entry
        .repo_url
        .as_ref()
        .zip(entry.commit_sha.as_ref())
        .filter(|_| entry.kind == "repository");
    let target = repo.map_or_else(
        || requested.clone(),
        |(url, sha)| {
            format!(
                "{}@{}",
                repository_name(url),
                sha.chars().take(8).collect::<String>()
            )
        },
    );
    let state = if entry.kind == "documentation" {
        "preparing documentation"
    } else {
        "indexing"
    };
    let timing = entry.estimate.as_ref().map_or_else(
        || {
            if entry.unavailable_reason.as_deref() == Some("no_history") {
                "no estimate yet".into()
            } else {
                "no estimate available".into()
            }
        },
        timing,
    );
    lines.push(source_bullet(
        &format!("{target} ({state}, {timing})"),
        width,
    ));
    if repo.is_some() {
        let text = wrap(&format!("Requested: {requested}"), width - 4, false);
        lines.push(format!("    {}", text.replace('\n', "\n    ")));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wait_uses_total_duration_and_accounts_for_uncovered_work() {
        let short = json!({"kind":"repository","targets":["demo"],"estimate":{"upper_seconds":6,"elapsed_seconds":5}});
        let work = |v| serde_json::from_value::<Vec<IndexingWorkEstimate>>(v).unwrap();
        assert_eq!(wait(&work(json!([short])), None), 20_000);
        assert_eq!(
            wait(&work(json!([short,{"kind":"site","targets":[]} ])), None),
            30_000
        );
        assert_eq!(
            wait(
                &work(
                    json!([short,{"kind":"repository","targets":[],"estimate":{"upper_seconds":150}}])
                ),
                None
            ),
            120_000
        );
    }
}

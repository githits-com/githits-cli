//! Shared list, grep and search presentation of total indexing durations.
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

fn compact(mut value: Value) -> Value {
    value.as_object_mut().unwrap().retain(|_, v| !v.is_null());
    value
}

pub(crate) fn compact_duration(value: &IndexingDuration) -> Value {
    compact(duration(value))
}

pub(crate) fn estimates(entries: &[IndexingWorkEstimate]) -> Vec<Value> {
    entries.iter().map(|row| {
        compact(json!({
            "kind": row.kind.to_ascii_uppercase(), "targets": row.targets,
            "repositoryUrl": row.repo_url, "commitSha": row.commit_sha,
            "unavailableReason": row.unavailable_reason.as_ref().map(|s| s.to_ascii_uppercase()),
            "estimate": row.estimate.as_ref().map(compact_duration),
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

pub(crate) fn duration_parts(
    lower: Option<u64>,
    upper: Option<u64>,
    elapsed: Option<u64>,
) -> Vec<String> {
    let mut parts = Vec::new();
    if let (Some(low), Some(high)) = (lower, upper) {
        parts.push(format!("estimated total: {low}-{high}s"));
    } else if let Some(high) = upper {
        parts.push(format!("estimated total up to {high}s"));
    }
    if let Some(elapsed) = elapsed {
        parts.push(format!("elapsed: {elapsed}s"));
    }
    parts
}

pub(crate) fn timing(value: Option<&IndexingDuration>, reason: Option<&str>) -> String {
    let mut parts = duration_parts(
        value.and_then(|v| v.lower_seconds),
        value.and_then(|v| v.upper_seconds),
        value.and_then(|v| v.elapsed_seconds),
    );
    match reason {
        Some("no_history") => parts.push("no estimate yet".into()),
        Some("unsupported_work") => parts.push("no estimate available".into()),
        _ if parts.is_empty() => parts.push("estimate unavailable".into()),
        _ => {}
    }
    parts.join(", ")
}

pub(crate) fn preparation<'a>(
    lines: &mut Vec<String>,
    entry: &IndexingWorkEstimate,
    width: usize,
    historical: bool,
    resolutions: impl Iterator<
        Item = (
            Option<&'a githits_api::SourceIdentity>,
            Option<&'a githits_api::SourceIdentity>,
        ),
    >,
) {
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
    } else if historical {
        "indexing at last check"
    } else {
        "indexing"
    };
    let mut details = vec![
        state.to_owned(),
        timing(entry.estimate.as_ref(), entry.unavailable_reason.as_deref()),
    ];
    let mut date = None;
    let mut head = false;
    // Preparation describes the requested commit, which can differ from the served snapshot.
    if let Some((url, sha)) = repo {
        for (request, identity) in resolutions {
            if let Some(identity) = identity
                && identity.repo_url.as_ref() == Some(url)
                && identity.commit_sha.as_ref() == Some(sha)
            {
                date = date.or_else(|| identity.committed_at.as_deref()?.get(..10));
                head |= matches!(
                    request.and_then(|r| r.kind.as_deref()),
                    Some("repo_head" | "repo_default_branch")
                );
            }
        }
    }
    if let Some(date) = date {
        details.push(format!("committed {date}"));
    }
    if head {
        details.push("observed HEAD".into());
    }
    lines.push(source_bullet(
        &format!("{target} ({})", details.join(", ")),
        width,
    ));
    let implicit_head = head
        && entry.targets.len() == 1
        && matches!(
            crate::repository_target::parse_repository_target(&entry.targets[0]),
            Some(Ok(_))
        );
    if repo.is_some() && !implicit_head {
        let text = wrap(&format!("Requested: {requested}"), width - 4, false);
        lines.push(format!("    {}", text.replace('\n', "\n    ")));
    }
}

pub(crate) fn append_preparing(
    lines: &mut Vec<String>,
    target: &str,
    state: &str,
    timing: &[String],
    width: usize,
) {
    use crate::format::{escape_line_value, source::source_bullet};
    let timing = if timing.is_empty() {
        "no estimate available".to_owned()
    } else {
        timing.join(", ")
    };
    lines.push(String::new());
    lines.push("Preparing:".into());
    lines.push(source_bullet(
        &format!("{} ({state}, {timing})", escape_line_value(target)),
        width,
    ));
}

pub(crate) fn pending_error(
    error: &crate::ToolError,
    target: &str,
    width: usize,
    headline: &str,
) -> String {
    use crate::format::{source::effective_width, wrap_terminal_prose};
    let site = target.starts_with("site:");
    let mut lines = vec![headline.to_owned()];
    let details = error.details.as_ref().unwrap_or(&serde_json::Value::Null);
    let estimate = &details["indexingEstimate"];
    let timing = duration_parts(
        estimate["lowerSeconds"].as_u64(),
        estimate["upperSeconds"].as_u64(),
        estimate["elapsedSeconds"].as_u64(),
    );
    let state = if site {
        "preparing documentation"
    } else {
        "indexing"
    };
    append_preparing(&mut lines, target, state, &timing, width);
    let refs = details["availableRefs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| row["ref"].as_str())
        .collect::<Vec<_>>();
    let versions = details["availableVersions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| {
            row["version"]
                .as_str()
                .or_else(|| row["ref"].as_str().filter(|r| !refs.contains(r)))
        })
        .collect::<Vec<_>>();
    let mut groups = Vec::new();
    for (label, values) in [("versions/refs", versions), ("refs", refs)] {
        if values.is_empty() {
            continue;
        }
        let mut summary = format!("{label} {}", values[..values.len().min(5)].join(", "));
        if values.len() > 5 {
            summary.push_str(&format!(" (+{} more)", values.len() - 5));
        }
        groups.push(summary);
    }
    if !groups.is_empty() {
        lines.push(wrap_terminal_prose(
            &format!("    Indexed alternatives: {}", groups.join(", ")),
            effective_width(width),
        ));
    }
    if let Some(hint) = details["hint"].as_str().filter(|h| {
        !h.is_empty() && !lines.join("\n").contains(h) && Some(*h) != details["action"].as_str()
    }) {
        lines.push(String::new());
        lines.push(wrap_terminal_prose(hint, effective_width(width)));
    }
    if let Some(action) = details["action"].as_str() {
        lines.push(String::new());
        lines.push(action.to_owned());
    }
    lines.join("\n")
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
    #[test]
    fn upper_only_evidence_remains_visible_alongside_elapsed_time() {
        let estimate: IndexingDuration =
            serde_json::from_value(json!({"upper_seconds":45,"elapsed_seconds":2})).unwrap();
        assert_eq!(
            timing(Some(&estimate), None),
            "estimated total up to 45s, elapsed: 2s"
        );
    }
}

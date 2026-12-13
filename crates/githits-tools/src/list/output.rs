use super::{ListSyntax, ListTextOptions};
use crate::format::{
    shell_quote,
    source::{SourceResolution, effective_width, source_bullet},
    wrap,
};
use crate::indexing;
use githits_api::{ListAvailableVersion, ListEntry, ListResponse, ListTargetResolution};
use serde_json::{Value, json};
use std::fmt::Write as _;

pub(super) fn json(result: &ListResponse) -> Value {
    let entries: Vec<_> = result.entries.iter().map(|entry| {
        json!({
            "kind": entry.kind.to_ascii_uppercase(),
            "path": entry.path,
            "title": entry.title,
            "read": entry.read.as_ref().map(|action| json!({"target":action.target,"path":action.path})),
            "browse": entry.browse.as_ref().map(|action| json!({"target":action.target,"paths":action.paths})),
            "language": entry.language,
            "fileType": entry.file_type,
            "intent": entry.intent,
            "byteSize": entry.byte_size,
            "lineCount": entry.line_count,
            "contentHash": entry.content_hash,
        })
    }).collect();
    let preparation = result.preparation.as_ref().map(|evidence| {
        json!({
            "selected": evidence.selected,
            "enqueued": evidence.enqueued,
            "activeJobs": evidence.active_jobs.iter().map(|job| json!({"mode":job.mode,"state":job.state})).collect::<Vec<_>>(),
            "awaited": evidence.awaited.iter().map(|wait| {
                // The TypeScript outcome is the exact wait status.
                json!({"mode":wait.mode,"outcome":wait.status.to_ascii_uppercase()})
            }).collect::<Vec<_>>(),
        })
    });
    let upper = |value: &Option<String>| value.as_ref().map(|value| value.to_ascii_uppercase());
    json!({
        "hint":result.hint,"indexingEstimates":indexing::estimates(&result.indexing_estimates),
        "inventoryKind": result.inventory_kind.to_ascii_uppercase(),
        "requestedTarget": result.requested_target,
        "canonicalTarget": result.canonical_target,
        "entries": entries,
        "hasMore": result.has_more,
        "nextCursor": result.next_cursor,
        "indexedVersion": result.indexed_version,
        "codeIndexState": upper(&result.code_index_state),
        "indexingStatus": upper(&result.indexing_status),
        "indexingRef": result.indexing_ref,
        "inventoryState": upper(&result.inventory_state),
        "crawlStatus": upper(&result.crawl_status),
        "coverageState": upper(&result.coverage_state),
        "coverageReason": result.coverage_reason,
        "preparation": preparation,
        "resolution": result.resolution.as_ref().map(|value| json!({
            "requestedVersion": value.requested_version, "requestedRef": value.requested_ref,
            "resolvedRef": value.resolved_ref, "commitSha": value.commit_sha,
        })),
        "targetResolution": result.target_resolution.as_ref().map(resolution),
        "availableVersions": result.available_versions.as_deref().map(versions),
        "indexingEstimate":result.indexing_estimate.as_ref().map(indexing::duration),
    })
}

fn resolution(value: &ListTargetResolution) -> Value {
    json!({
        "requested": value.requested.as_ref().map(crate::format::source::identity_json),
        "resolvedRequested": value.resolved_requested.as_ref().map(crate::format::source::identity_json),
        "served": value.served.as_ref().map(crate::format::source::identity_json),
        "freshness": value.freshness,
        "freshnessReason": value.freshness_reason,
        "indexingRef": value.indexing_ref,
        "availableVersions": versions(&value.available_versions),
        "availableRefs": versions(&value.available_refs),
        "suggestedRefs": versions(&value.suggested_refs),
    })
}

fn versions(values: &[ListAvailableVersion]) -> Vec<Value> {
    values
        .iter()
        .map(|value| json!({"version": value.version, "ref": value.r#ref}))
        .collect()
}

pub(super) fn text(result: &ListResponse, has_after: bool, options: ListTextOptions) -> String {
    let site = result.inventory_kind == "site";
    let paths: Vec<_> = result
        .entries
        .iter()
        .map(|entry| entry_path(entry, site))
        .collect();
    if options.silent {
        return paths.join("\n");
    }
    let pending = !result.indexing_estimates.is_empty()
        || result.code_index_state.as_deref() == Some("indexing");
    let source_base = result
        .canonical_target
        .as_deref()
        .unwrap_or(&result.requested_target);
    let provenance = result
        .target_resolution
        .as_ref()
        .map(SourceResolution::from);
    let site_target = site.then(|| shared_site_target(&result.entries)).flatten();
    let mut lines = Vec::new();
    if paths.is_empty() {
        if !site
            && !pending
            && let Some(hint) = result.hint.as_deref().filter(|hint| !hint.is_empty())
        {
            lines.extend(hint.split('\n').map(crate::format::sanitize));
        } else {
            lines.push(empty_message(site, pending).into());
        }
    }
    if site {
        if !paths.is_empty() || !pending {
            let target = site_target.unwrap_or(&result.requested_target);
            lines.push("Sources:".into());
            lines.push(source_bullet(
                &format!("{target} (hosted documentation)"),
                options.width,
            ));
        }
        if let Some(target) = site_target {
            lines.push(format!(
                "Read pages: {}",
                read_action(target, true, options.syntax)
            ));
        }
    } else {
        let source = provenance.as_ref().and_then(SourceResolution::served_row);
        let source = source.as_deref().or_else(|| {
            ((provenance.is_none() && (!pending || !paths.is_empty()))
                || provenance
                    .as_ref()
                    .is_some_and(|resolution| resolution.freshness == Some("current")))
            .then_some(source_base)
        });
        if let Some(source) = source {
            lines.push("Sources:".into());
            lines.push(source_bullet(source, options.width));
        }
        if !paths.is_empty() {
            lines.push(format!(
                "Read files: {}",
                read_action(source_base, false, options.syntax)
            ));
        }
    }
    let refresh = !paths.is_empty()
        || result
            .next_cursor
            .as_ref()
            .is_some_and(|value| !value.is_empty());
    lines.extend(paths);

    if !result.indexing_estimates.is_empty() {
        lines.push(String::new());
        lines.push("Preparing:".into());
        for entry in &result.indexing_estimates {
            indexing::preparation(
                &mut lines,
                entry,
                effective_width(options.width),
                false,
                result
                    .target_resolution
                    .iter()
                    .map(|r| (r.requested.as_ref(), r.resolved_requested.as_ref())),
            );
        }
    } else if pending {
        if let Some(single) = &result.indexing_estimate {
            lines.push(String::new());
            lines.push("Preparing:".into());
            lines.push(source_bullet(
                &format!(
                    "{} (indexing, {})",
                    escape(&result.requested_target),
                    indexing::timing(Some(single), None)
                ),
                options.width,
            ));
        } else {
            append_preparing(
                &mut lines,
                &result.requested_target,
                "indexing",
                options.width,
            );
        }
    }
    if !site
        && let (Some(provenance), Some(resolution)) = (provenance, &result.target_resolution)
        && provenance.freshness != Some("current")
    {
        let mut details = provenance.freshness_details();
        details.extend(recovery_details(resolution));
        if !details.is_empty() {
            lines.push(String::new());
            lines.extend(details.iter().map(|line| {
                wrap(line, effective_width(options.width) - 2, false).replace('\n', "\n  ")
            }));
        }
    }
    if let Some(cursor) = result
        .next_cursor
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        let flag = match options.syntax {
            ListSyntax::Cli => format!("  --after {}", shell_quote(cursor)),
            ListSyntax::Mcp => format!("  after={}", json!(cursor)),
        };
        lines.push(String::new());
        lines.push(dim("More results:", options.color));
        lines.push(dim(&flag, options.color));
    }
    if pending {
        lines.push(String::new());
        lines.push(retry_action(
            options.syntax,
            refresh,
            has_after,
            indexing::wait(
                &result.indexing_estimates,
                result.indexing_estimate.as_ref(),
            ),
        ));
    }
    lines.join("\n")
}

fn recovery_details(resolution: &ListTargetResolution) -> Vec<String> {
    let labels = |versions: &[ListAvailableVersion]| {
        versions
            .iter()
            .map(|value| {
                match value
                    .version
                    .as_deref()
                    .filter(|version| !version.is_empty())
                {
                    Some(version) => format!("{version}@{}", value.r#ref),
                    None => value.r#ref.clone(),
                }
            })
            .collect::<Vec<_>>()
            .join(",")
    };
    let mut parts = Vec::new();
    if !resolution.available_versions.is_empty() {
        parts.push(format!(
            "versions={}",
            labels(&resolution.available_versions)
        ));
    }
    if !resolution.available_refs.is_empty() {
        parts.push(format!("refs={}", labels(&resolution.available_refs)));
    }
    let mut details = Vec::new();
    if !parts.is_empty() {
        details.push(format!("queryable now: {}", parts.join(" | ")));
    }
    if !resolution.suggested_refs.is_empty() {
        details.push(format!(
            "suggested refs (may need indexing): {}",
            labels(&resolution.suggested_refs)
        ));
    }
    details
}

pub(super) fn retry_action(
    syntax: ListSyntax,
    refresh: bool,
    has_after: bool,
    wait_ms: u32,
) -> String {
    let retry = if refresh {
        "To check for newer results, retry list"
    } else {
        "Retry this list"
    };
    let (wait, after) = match syntax {
        ListSyntax::Cli => (format!("--wait {wait_ms}"), " Omit --after."),
        ListSyntax::Mcp => (format!("wait_timeout_ms={wait_ms}"), " Omit after."),
    };
    format!("{retry} with {wait}.{}", if has_after { after } else { "" })
}

pub(super) fn append_preparing(lines: &mut Vec<String>, target: &str, state: &str, width: usize) {
    lines.push(String::new());
    lines.push("Preparing:".into());
    lines.push(source_bullet(
        &format!("{} ({state}, no estimate available)", escape(target)),
        width,
    ));
}

pub(super) fn empty_message(site: bool, pending: bool) -> &'static str {
    match (site, pending) {
        (true, true) => "No pages available yet.",
        (true, false) => "No pages.",
        (false, true) => "No files available yet.",
        (false, false) => "No files.",
    }
}

fn read_action(target: &str, site: bool, syntax: ListSyntax) -> String {
    match syntax {
        ListSyntax::Mcp => format!("read target={} path=$path", json!(target)),
        ListSyntax::Cli => {
            let path_flag = if site { "" } else { " --literal-path" };
            format!(
                "githits read{path_flag} -- {} \"$path\"",
                shell_quote(target)
            )
        }
    }
}

fn page_site_target(entry: &ListEntry) -> Option<&str> {
    let action = entry.read.as_ref()?;
    (entry.kind == "page" && action.path.is_some() && action.target.starts_with("site:"))
        .then_some(action.target.as_str())
}

fn shared_site_target(entries: &[ListEntry]) -> Option<&str> {
    let mut targets = entries.iter().filter_map(page_site_target);
    let first = targets.next()?;
    targets.all(|target| target == first).then_some(first)
}

fn entry_path(entry: &ListEntry, site: bool) -> String {
    if entry.kind == "page"
        && let Some(action) = &entry.read
    {
        return escape(if site && page_site_target(entry).is_some() {
            action.path.as_deref().expect("scoped page path")
        } else {
            &action.target
        });
    }
    let mut path = escape(&entry.path);
    if entry.kind == "directory" && !entry.path.ends_with('/') {
        path.push('/');
    }
    path
}

fn dim(text: &str, color: bool) -> String {
    if color {
        format!("\x1b[2m{text}\x1b[0m")
    } else {
        text.into()
    }
}

fn escape(value: &str) -> String {
    let mut out = String::new();
    for character in value.chars() {
        match character {
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}' => {
                write!(out, "\\u{:04x}", character as u32).unwrap();
            }
            _ => out.push(character),
        }
    }
    out
}

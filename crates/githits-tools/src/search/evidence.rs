use super::SearchSyntax;
use crate::format::shell_quote;
use githits_api::{SearchHit, SearchRead, SearchRepositoryEvidence};
use serde_json::{Value, json};

pub(super) fn follow_up(hit: &SearchHit) -> String {
    if let Some(action) = action(hit, SearchSyntax::Mcp) {
        return action;
    }
    let locator = &hit.locator;
    let code = matches!(
        hit.result_type.as_str(),
        "repository_code" | "repository_symbol"
    );
    let package = locator
        .registry
        .as_ref()
        .zip(locator.package_name.as_ref())
        .is_some_and(|(registry, name)| {
            hit.target_label.starts_with(&format!("{registry}:{name}"))
        });
    let reason = if code && locator.repo_url.is_some() && locator.commit_sha.is_none() && !package {
        "exact revision"
    } else if code && locator.file_path.is_none() && locator.repository_file_path.is_none() {
        "filePath"
    } else {
        "read target"
    };
    format!("follow-up unavailable: missing {reason}")
}

/// Producer actions can point to a different target or range than the displayed hit.
pub(super) fn action(hit: &SearchHit, syntax: SearchSyntax) -> Option<String> {
    let read = hit.read.as_ref()?;
    let mut parts = Vec::new();
    match syntax {
        SearchSyntax::Mcp => {
            parts.push(format!("read target={}", json!(read.target)));
            if let Some(path) = &read.path {
                parts.push(format!("path={}", json!(path)));
            }
            if let Some(selector) = &read.selector {
                parts.push(format!("selector={}", json!(selector)));
            }
            let (start, end) = bounded_range(hit, read);
            if let Some(start) = start {
                parts.push(format!("start_line={start}"));
            }
            if let Some(end) = end {
                parts.push(format!("end_line={end}"));
            }
        }
        SearchSyntax::Cli => {
            parts.push(format!("githits read {}", shell_quote(&read.target)));
            if let Some(path) = read.path.as_deref().filter(|path| !path.starts_with('-')) {
                parts.push(shell_quote(path));
            }
            if read.path.as_ref().is_some_and(|path| {
                path.rsplit_once(':').is_some_and(|(_, suffix)| {
                    let (start, end) = suffix.split_once('-').unwrap_or((suffix, ""));
                    !start.is_empty()
                        && start
                            .bytes()
                            .chain(end.bytes())
                            .all(|byte| byte.is_ascii_digit())
                })
            }) {
                parts.push("--literal-path".into());
            }
            if let Some(selector) = &read.selector {
                let separator = if selector.starts_with('-') { "=" } else { " " };
                parts.push(format!("--selector{separator}{}", shell_quote(selector)));
            }
            match (read.start_line, read.end_line) {
                (Some(start), Some(end)) => parts.push(format!("--lines {start}-{end}")),
                (Some(start), None) => parts.push(format!("--start {start}")),
                (None, Some(end)) => parts.push(format!("--lines -{end}")),
                _ => {}
            }
            if let Some(path) = read.path.as_deref().filter(|path| path.starts_with('-')) {
                parts.push(format!("-- {}", shell_quote(path)));
            }
        }
    }
    Some(parts.join(" "))
}

/// Keep the unseen portions of the producer selection available in text.
pub(super) fn read_footer(hit: &SearchHit, syntax: SearchSyntax) -> Option<Vec<String>> {
    let read = hit.read.as_ref()?;
    let mut lines = vec![action(hit, syntax)?];
    if syntax == SearchSyntax::Mcp {
        let (start, end) = bounded_range(hit, read);
        if let (Some(first), Some(from)) = (read.start_line, start)
            && first < from
        {
            lines.push(format!("Earlier: start_line={first} end_line={}", from - 1));
        }
        if let (Some(last), Some(to)) = (read.end_line, end)
            && to < last
        {
            lines.push(format!("Continue: start_line={} end_line={last}", to + 1));
        }
    }
    Some(lines)
}

pub(super) fn repository(hit: &SearchHit, evidence: &SearchRepositoryEvidence) -> Value {
    let loc = &hit.locator;
    let context = evidence.semantic_context.as_ref().map(|context| json!({
        "scopes": context.scopes.iter().map(|scope| json!({
            "name": scope.name, "qualifiedPath": scope.qualified_path, "kind": scope.kind,
            "parentQualifiedPath": scope.parent_qualified_path,
            "declarationStartLine": scope.start_line, "declarationEndLine": scope.end_line,
            "parameterNames": scope.parameter_names, "returnType": scope.return_type,
            "symbolRef": scope.symbol_ref,
        })).collect::<Vec<_>>(),
        "scopeChainTruncated": context.scope_chain_truncated,
        "preferredRead": context.preferred_location.as_ref().map(|location| json!({
            "targetLabel": hit.target_label, "registry": loc.registry,
            "packageName": loc.package_name, "version": loc.version, "repoUrl": loc.repo_url,
            "gitRef": loc.git_ref, "commitSha": loc.commit_sha, "requestedRef": loc.requested_ref,
            "filePath": location.file_path, "repositoryFilePath": loc.repository_file_path,
            "startLine": location.start_line, "endLine": location.end_line,
        })),
    }));
    let source = evidence.matched_source.as_ref().map(|source| json!({
        "startLine": source.range.start_line, "endLine": source.range.end_line,
        "matchLine": source.range.match_line, "rangeKind": source.range.range_kind,
        "matchSpansTruncated": source.range.match_spans_truncated,
        "linesOmittedBefore": source.lines_omitted_before, "linesOmittedAfter": source.lines_omitted_after,
        "lines": source.lines.iter().map(|line| json!({
            "lineNumber": line.line_number, "text": line.text, "highlights": line.highlights,
            "prefixTruncated": line.prefix_truncated, "suffixTruncated": line.suffix_truncated,
        })).collect::<Vec<_>>(),
    }));
    json!({
        "semanticContext": context, "matchedSource": source,
        "bm25MatchFields": evidence.matched_fields.as_ref().map(|fields|
            fields.iter().map(|field| field.to_ascii_uppercase()).collect::<Vec<_>>()),
    })
}

/// MCP file reads have a fixed span. Keep the matched lines inside the
/// producer window instead of letting read truncate from the beginning.
fn bounded_range(hit: &SearchHit, read: &SearchRead) -> (Option<u32>, Option<u32>) {
    use crate::read::MAX_SPAN;
    let bounds = (read.start_line, read.end_line);
    let (Some(start), Some(end)) = bounds else {
        return bounds;
    };
    if read.path.is_none() || end.saturating_sub(start) < MAX_SPAN {
        return bounds;
    }
    if read.path != hit.locator.file_path && read.path != hit.locator.repository_file_path {
        return (Some(start), Some(start + (MAX_SPAN - 1)));
    }
    let range = match &hit.repository_evidence {
        Some(evidence) if evidence.semantic_context.is_some() => {
            evidence.matched_source.as_ref().map(|source| &source.range)
        }
        _ => hit.locator.evidence_range.as_ref(),
    };
    let first = range
        .map_or(start, |range| {
            let span = range.end_line.saturating_sub(range.start_line) + 1;
            if span <= MAX_SPAN {
                range.start_line.saturating_sub((MAX_SPAN - span) / 2)
            } else {
                range
                    .match_line
                    .unwrap_or(range.start_line)
                    .saturating_sub((MAX_SPAN - 1) / 2)
            }
        })
        .clamp(start, end - MAX_SPAN + 1);
    (Some(first), Some(first + (MAX_SPAN - 1)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn large_file_window_follows_the_match_and_end_only_ranges_use_cli_lines() {
        let mut hit:SearchHit=serde_json::from_value(json!({
            "id":"a","target_label":"npm:demo","result_type":"repository_code",
            "read":{"target":"npm:demo","path":"-file:12","start_line":1,"end_line":900},
            "locator":{"repository_file_path":"-file:12","evidence_range":{"start_line":697,"end_line":700,"match_line":698,"match_spans_truncated":false}}
        })).unwrap();
        assert_eq!(
            action(&hit, SearchSyntax::Mcp).unwrap(),
            r#"read target="npm:demo" path="-file:12" start_line=549 end_line=848"#
        );
        hit.locator.repository_file_path = Some("different.ts".into());
        assert!(
            action(&hit, SearchSyntax::Mcp)
                .unwrap()
                .ends_with("start_line=1 end_line=300")
        );
        hit.read.as_mut().unwrap().start_line = None;
        assert_eq!(
            action(&hit, SearchSyntax::Cli).unwrap(),
            "githits read 'npm:demo' --literal-path --lines -900 -- '-file:12'"
        );
    }
}

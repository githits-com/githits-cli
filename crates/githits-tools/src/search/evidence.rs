use super::SearchSyntax;
use crate::format::shell_quote;
use githits_api::{SearchHit, SearchRead, SearchRepositoryEvidence};
use serde_json::{Value, json};

/// Producer actions can point to a different target or range than the displayed hit.
pub(super) fn action(read: &SearchRead, syntax: SearchSyntax) -> String {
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
            if let Some(start) = read.start_line {
                parts.push(format!("start_line={start}"));
            }
            if let Some(end) = read.end_line {
                parts.push(format!("end_line={end}"));
            }
        }
        SearchSyntax::Cli => {
            parts.push(format!("githits read {}", shell_quote(&read.target)));
            if let Some(path) = read.path.as_deref().filter(|path| !path.starts_with('-')) {
                parts.push(shell_quote(path));
            }
            if read.path.as_ref().is_some_and(|path| {
                path.rsplit_once(':')
                    .is_some_and(|(_, suffix)| suffix.starts_with(|c: char| c.is_ascii_digit()))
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
                (None, Some(end)) => parts.push(format!("--end {end}")),
                _ => {}
            }
            if let Some(path) = read.path.as_deref().filter(|path| path.starts_with('-')) {
                parts.push(format!("-- {}", shell_quote(path)));
            }
        }
    }
    parts.join(" ")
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

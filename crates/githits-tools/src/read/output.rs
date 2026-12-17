use super::{ReadSyntax, ReadTextOptions, span};
use crate::{
    Format, ToolError,
    format::{
        date, sanitize, shell_quote,
        source::{SourceResolution, effective_width, source_bullet},
        wrap,
    },
};
use githits_api::{ReadCode, ReadCodeIdentity, ReadDocumentation, ReadSymbolResolution};
use serde_json::{Value, json};

pub(super) struct CodeOptions<'a> {
    pub target: &'a str,
    pub path: Option<&'a str>,
    pub exact_file: bool,
    pub capped: bool,
    pub start: Option<u32>,
    pub end: Option<u32>,
    pub format: Format,
    pub text: ReadTextOptions,
}

pub(super) fn code(mut result: ReadCode, options: CodeOptions<'_>) -> String {
    let readability_cap = span(options.end);
    let mut hint = None;
    if options.text.syntax == ReadSyntax::Mcp && !result.is_binary {
        if options.exact_file {
            if let (true, Some(end), Some(total)) = (
                options.capped,
                result.content.end_line,
                result.metadata.total_lines,
            ) && end < total
            {
                hint = Some(capped_hint(
                    options.start,
                    options.end,
                    result.content.start_line.unwrap_or(1),
                    end,
                    total,
                ));
            }
        } else if let Some(start) = result.content.start_line {
            let lines = code_lines(&result);
            if lines.len() > readability_cap as usize {
                result.content.body = Some(lines[..readability_cap as usize].join("\n"));
                result.content.end_line = Some(start + readability_cap - 1);
            }
        }
    }

    if options.format == Format::Json {
        let identity = &result.target_resolution.requested;
        let registry = identity.registry.as_ref().map(|value| value.to_lowercase());
        let mut git_ref = identity.git_ref.as_deref();
        if options.exact_file
            && options.text.syntax == ReadSyntax::Cli
            && is_snapshot_page_id(options.target, options.path)
        {
            git_ref = result.target_resolution.served.commit_sha.as_deref();
        }
        return without_nulls(json!({
            "path": result.path,
            "registry": registry,
            "name": identity.name,
            "repoUrl": identity.repo_url,
            "gitRef": git_ref,
            "language": result.metadata.language,
            "totalLines": result.metadata.total_lines,
            "startLine": result.content.start_line,
            "endLine": result.content.end_line,
            "content": if result.is_binary { None } else { result.content.body.as_deref() },
            "isBinary": result.is_binary.then_some(true),
            "targetResolution": resolution(&result),
            "indexingEstimates": result.indexing_estimates.as_deref().map(crate::indexing::estimates),
            "hint": hint
        }))
        .to_string();
    }
    code_text(&result, hint.as_deref(), options.text)
}

pub(super) fn symbol_resolution(
    result: ReadSymbolResolution,
    target: &str,
    explicit_selector: Option<&str>,
    format: Format,
    syntax: ReadSyntax,
) -> String {
    let (base, fragment) = target.split_once('#').unwrap_or((target, ""));
    let selector = explicit_selector.unwrap_or(fragment);
    let search = || match syntax {
        ReadSyntax::Cli => format!(
            "githits search --in {} --source symbol -- {}",
            shell_quote(base),
            shell_quote(selector),
        ),
        ReadSyntax::Mcp => format!(
            r#"search({{"query":{},"target":{},"source":"symbol"}})"#,
            json!(selector),
            json!(base),
        ),
    };
    let action = match result.status.as_str() {
        "NOT_FOUND" if result.suggestions.as_ref().is_none_or(Vec::is_empty) => Some(format!(
            "Search related names with {} or inspect the indexed files.",
            search(),
        )),
        "SNAPSHOT_UNSUPPORTED" => Some(match syntax {
            ReadSyntax::Cli => format!(
                "Use {}, then githits read <target> <path> --start N --end M with the returned file and range.",
                search(),
            ),
            ReadSyntax::Mcp => format!(
                "Use {}, then read the returned exact path with start_line and end_line.",
                search(),
            ),
        }),
        _ => None,
    };
    if format == Format::Json {
        let candidates: Vec<_> = result
            .candidates
            .iter()
            .map(|symbol| {
                json!({
                    "name": symbol.name,
                    "qualifiedPath": symbol.qualified_path,
                    "kind": symbol.kind,
                    "arity": symbol.arity,
                    "filePath": symbol.file_path,
                    "startLine": symbol.start_line,
                    "endLine": symbol.end_line,
                })
            })
            .collect();
        return without_nulls(json!({
            "status": result.status,
            "candidates": candidates,
            "message":result.message.as_deref().filter(|s|!s.is_empty()),
            "suggestions":result.suggestions.as_ref().map(|rows|rows.iter().map(|s|json!({
                "name":s.name,"qualifiedPath":s.qualified_path,"arity":s.arity,
                "filePath":s.file_path,"reason":s.reason,
            })).collect::<Vec<_>>()),
            "hasMore": result.has_more,
            "repoUrl": result.repo_url,
            "gitRef": result.git_ref,
            "codeIndexState": result.code_index_state.to_ascii_uppercase(),
            "target": target,
            "selector": selector,
            "action": action,
        }))
        .to_string();
    }

    let mut lines = vec![format!("{}: {selector}", result.status)];
    if !result.candidates.is_empty() || result.suggestions.as_ref().is_some_and(|s| !s.is_empty()) {
        lines.push(format!("Paths are relative to {base}."));
    }
    lines.push(format!(
        "Repository: {}@{}",
        result.repo_url, result.git_ref
    ));
    if let Some(message) = result.message.filter(|s| !s.is_empty()) {
        lines.push(sanitize(&message));
    }
    let bound = |line: Option<u32>| line.map_or_else(|| "?".into(), |n| n.to_string());
    for candidate in &result.candidates {
        lines.push(format!(
            "Candidate: {} | {}:{}-{}",
            candidate
                .qualified_path
                .as_deref()
                .or(candidate.name.as_deref())
                .unwrap_or(selector),
            candidate.file_path.as_deref().unwrap_or("?"),
            bound(candidate.start_line),
            bound(candidate.end_line),
        ));
    }
    for suggestion in result.suggestions.iter().flatten() {
        let name = suggestion
            .qualified_path
            .as_ref()
            .unwrap_or(&suggestion.name);
        let path = suggestion.file_path.as_deref().unwrap_or("?");
        let reason = suggestion
            .reason
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|r| format!(" | {r}"))
            .unwrap_or_default();
        lines.push(sanitize(&format!("Suggestion: {name} | {path}{reason}")));
    }
    if result.has_more {
        lines.push(if target.contains('#') {
            "More matches exist; narrow with an exact path.".into()
        } else {
            "More matches exist; narrow with an exact path or qualified selector.".into()
        });
    }
    lines.extend(action);
    lines.push(String::new());
    lines.join("\n")
}

fn is_snapshot_page_id(target: &str, path: Option<&str>) -> bool {
    path.is_some_and(|path| target.ends_with(&format!("/{path}")))
        && target.match_indices('@').any(|(index, _)| {
            let suffix = &target.as_bytes()[index + 1..];
            suffix.get(40) == Some(&b'/') && suffix[..40].iter().all(u8::is_ascii_hexdigit)
        })
}

fn without_nulls(mut value: Value) -> Value {
    value
        .as_object_mut()
        .expect("read JSON envelope")
        .retain(|_, value| !value.is_null());
    value
}

fn resolution(result: &ReadCode) -> Value {
    fn identity(value: &ReadCodeIdentity) -> Value {
        let mut identity = without_nulls(json!({
            "kind": value.kind,
            "registry": value.registry,
            "packageName": value.name,
            "version": value.version,
            "repoUrl": value.repo_url,
            "gitRef": value.git_ref,
            "commitSha": value.commit_sha,
            "committedAt": value.committed_at,
        }));
        if let Some(assessment) = &value.release_correspondence {
            identity["releaseCorrespondence"] = json!(assessment);
        }
        identity
    }
    let source = &result.target_resolution;
    without_nulls(json!({
        "requested": identity(&source.requested),
        "resolvedRequested": identity(&source.resolved_requested),
        "served": identity(&source.served),
        "freshness": source.freshness,
        "freshnessReason": source.freshness_reason,
        "indexingRef": result.indexing_ref,
        "availableVersions":source.available_versions.as_deref().map(crate::format::source::alternatives),
        "availableRefs":source.available_refs.as_deref().map(crate::format::source::alternatives),
        "suggestedRefs":source.suggested_refs.as_deref().map(crate::format::source::alternatives),
    }))
}

fn capped_hint(
    start: Option<u32>,
    end: Option<u32>,
    actual_start: u32,
    actual_end: u32,
    total: u32,
) -> String {
    let requested = match (start, end) {
        (None, None) => "no range".into(),
        (Some(start), None) => format!("start_line={start}, no end_line"),
        (None, Some(end)) => format!("end_line={end}, no start_line"),
        (Some(start), Some(end)) => format!("lines {start}-{end}"),
    };
    let label = if end.is_some() {
        "explicit-range ceiling"
    } else {
        "default span"
    };
    let limit = span(end);
    let next = actual_end + 1;
    let end_argument = end
        .map(|end| format!(" end_line={}", end.min(total)))
        .unwrap_or_default();
    format!(
        "Returned lines {actual_start}-{actual_end}/{total} ({label}: {limit} lines; you requested {requested}). To continue, retry with start_line={next}{end_argument}. Use start_line/end_line to read only the lines needed around a search/grep match. Each retry also costs context, so aim for one well-sized read."
    )
}

fn code_lines(result: &ReadCode) -> Vec<&str> {
    let Some(body) = result
        .content
        .body
        .as_deref()
        .filter(|body| !body.is_empty())
    else {
        return Vec::new();
    };
    let mut lines: Vec<_> = body.split('\n').collect();
    if let (Some(start), Some(end)) = (result.content.start_line, result.content.end_line)
        && end >= start
    {
        let count = (end - start).saturating_add(1) as usize;
        while lines.len() > count && lines.last() == Some(&"") {
            lines.pop();
        }
    } else if lines.last() == Some(&"") {
        lines.pop();
    }
    lines
}

fn styled(text: &str, style: &str, color: bool) -> String {
    if color {
        format!("\x1b[{style}m{text}\x1b[0m")
    } else {
        text.into()
    }
}

fn range_label(
    start: Option<u32>,
    end: Option<u32>,
    total: Option<u32>,
    cli: bool,
) -> Option<String> {
    match (start, end, total) {
        (Some(start), Some(end), Some(total)) => {
            let separator = if cli { " of " } else { "/" };
            Some(format!("lines {start}-{end}{separator}{total}"))
        }
        (Some(start), Some(end), None) => Some(format!("lines {start}-{end}")),
        (_, _, Some(total)) => Some(format!("{total} lines")),
        _ => None,
    }
}

fn code_text(result: &ReadCode, hint: Option<&str>, options: ReadTextOptions) -> String {
    let cli = options.syntax == ReadSyntax::Cli;
    let sentinel = if result.is_binary {
        Some(if cli {
            "Binary file — cannot display as text."
        } else {
            "Binary file - cannot display as text."
        })
    } else if result.content.body.is_none() || (!cli && result.content.body.as_deref() == Some(""))
    {
        Some("(no content returned)")
    } else {
        None
    };
    if cli && !options.verbose {
        return match sentinel {
            Some(text) => format!("{}\n", styled(text, "2", options.color)),
            None => result.content.body.clone().unwrap_or_default(),
        };
    }

    let mut headers = Vec::new();
    if !cli {
        headers.push("read".to_owned());
    }
    headers.push(result.path.clone());
    if let Some(language) = &result.metadata.language {
        headers.push(language.clone());
    }
    if let Some(range) = range_label(
        result.content.start_line,
        result.content.end_line,
        result.metadata.total_lines,
        cli,
    ) {
        headers.push(range);
    }
    let header = headers.join(if cli { " · " } else { " | " });
    let mut lines = vec![styled(&header, "1", options.color)];
    let resolution = SourceResolution::from(&result.target_resolution);
    if let Some(source) = resolution.served_row() {
        lines.push("Sources:".into());
        lines.push(source_bullet(&source, options.width));
    }
    lines.push(String::new());
    if let Some(sentinel) = sentinel {
        lines.push(styled(sentinel, "2", options.color));
    } else {
        let body = code_lines(result);
        let start = result.content.start_line.unwrap_or(1);
        let width = (start as usize + body.len().saturating_sub(1))
            .to_string()
            .len();
        for (index, line) in body.into_iter().enumerate() {
            let label = format!("{:>width$}", start as usize + index);
            lines.push(format!("{}  {line}", styled(&label, "2", options.color)));
        }
    }
    if let Some(hint) = hint {
        lines.push(String::new());
        lines.push(if cli {
            styled(hint, "2", options.color)
        } else {
            format!("hint: {hint}")
        });
    }
    let source = &result.target_resolution;
    let work = result.indexing_estimates.as_deref().unwrap_or_default();
    if !work.is_empty() {
        lines.extend([String::new(), "Preparing:".into()]);
        let requested = source.requested.source_identity();
        let resolved = source.resolved_requested.source_identity();
        for row in work {
            crate::indexing::preparation(
                &mut lines,
                row,
                effective_width(options.width),
                false,
                std::iter::once((Some(&requested), Some(&resolved))),
            );
        }
    }
    let mut details = resolution.freshness_details(work);
    if resolution.freshness != Some("current") {
        details.extend(crate::format::source::recovery_details(
            source.available_versions.as_deref().unwrap_or_default(),
            source.available_refs.as_deref().unwrap_or_default(),
            source.suggested_refs.as_deref().unwrap_or_default(),
        ));
    }
    let served = &source.served;
    let name = [served, &source.resolved_requested, &source.requested]
        .into_iter()
        .find_map(|v| {
            let registry = v.registry.as_deref()?;
            let name = v.name.as_deref()?;
            if registry.eq_ignore_ascii_case("maven") {
                name.rsplit(':').next()
            } else {
                Some(name)
            }
        });
    details.extend(crate::format::source::correspondence(
        "Source",
        name,
        served.version.as_deref(),
        served
            .release_correspondence
            .as_ref()
            .and_then(|v| v.as_deref()),
        served.repo_url.as_deref(),
        served.git_ref.as_deref(),
        served.commit_sha.as_deref(),
    ));
    if !details.is_empty() {
        lines.push(String::new());
        lines.extend(details.iter().map(|line| {
            styled(
                &wrap(&sanitize(line), effective_width(options.width) - 2, false)
                    .replace('\n', "\n  "),
                "2",
                options.color,
            )
        }));
    }
    if !work.is_empty() {
        let ms = crate::indexing::wait(work, None).min(60_000);
        let wait = if cli {
            format!("--wait {ms}")
        } else {
            format!("wait_timeout_ms={ms}")
        };
        lines.push(String::new());
        lines.push(format!(
            "To check for a newer file, retry read with {wait}."
        ));
    }
    if cli {
        lines.push(String::new());
    }
    lines.join("\n")
}

pub(super) fn documentation(
    mut result: ReadDocumentation,
    end: Option<u32>,
    format: Format,
    options: ReadTextOptions,
) -> Result<String, ToolError> {
    let range = &mut result.content;
    let mut hint = None;
    match (range.start_line, range.end_line) {
        (Some(start), Some(actual_end))
            if start > 0 && start <= actual_end && actual_end <= range.total_lines =>
        {
            let lines: Vec<_> = range.body.split('\n').collect();
            if lines.len() != (actual_end - start + 1) as usize {
                return Err(super::error::malformed());
            }
            let limit = span(end);
            if format == Format::Text
                && options.syntax == ReadSyntax::Mcp
                && lines.len() > limit as usize
            {
                range.body = lines[..limit as usize].join("\n");
                range.end_line = Some(start + limit - 1);
                hint = Some(format!(
                    "Continue with read target={} start_line={} end_line={actual_end}.",
                    json!(result.docs_read_target),
                    start + limit
                ));
            }
        }
        (None, None) if range.body.is_empty() && range.total_lines == 0 => {}
        _ => return Err(super::error::malformed()),
    }
    let repository = result.source.kind == "repository";
    if repository
        && (result.source.repo_url.is_none()
            || result.source.git_ref.is_none()
            || result.source.file_path.is_none())
    {
        return Err(super::error::malformed());
    }
    let metadata = &result.metadata;
    let owner = metadata.owner.as_ref();
    let registry = owner
        .and_then(|owner| owner.registry.as_ref())
        .map(|value| value.to_lowercase());
    let name = owner.and_then(|owner| owner.name.as_deref());
    let version = owner.and_then(|owner| owner.version.as_deref());
    let updated = date(metadata.last_updated_at.as_deref());
    let kind = match result.source.kind.as_str() {
        "repository" => Some("repo"),
        "crawled" => Some("crawled"),
        _ => None,
    };
    if format == Format::Json {
        return Ok(without_nulls(json!({
            "pageId": result.id,
            "docsReadTarget": result.docs_read_target,
            "totalLines": range.total_lines,
            "startLine": range.start_line,
            "endLine": range.end_line,
            "anchor": range.anchor,
            "registry": registry,
            "name": name,
            "version": version,
            "title": nonempty(&metadata.title),
            "format": nonempty(&metadata.content_format),
            "content": range.body,
            "breadcrumbs": (!metadata.breadcrumbs.is_empty()).then_some(&metadata.breadcrumbs),
            "lastUpdatedAt": updated,
            "sourceKind": kind,
            "sourceUrl": result.source.url,
            "sourceLabel": metadata.source_label,
            "repoUrl": result.source.repo_url,
            "gitRef": result.source.git_ref,
            "requestedRef": metadata.requested_ref,
            "filePath": result.source.file_path,
            "baseUrl": metadata.base_url,
        }))
        .to_string());
    }

    let cli = options.syntax == ReadSyntax::Cli;
    if cli && !options.verbose {
        return Ok(result.content.body);
    }
    let mut lines = Vec::new();
    if cli {
        let badge = kind.unwrap_or("crawled");
        let target = match (registry, name, version) {
            (Some(registry), Some(name), Some(version)) => format!("{registry}:{name}@{version}"),
            (Some(registry), Some(name), None) => format!("{registry}:{name}"),
            _ => "documentation".into(),
        };
        let label = styled(&format!("{target} [{badge}]"), "1", options.color);
        lines.push(format!(
            "{label} - {}",
            nonempty(&metadata.title).unwrap_or(&result.id)
        ));
        if result.docs_read_target != result.id {
            lines.push(format!("docsReadTarget: {}", result.docs_read_target));
        }
        lines.push(format!("pageId: {}", result.id));
    } else {
        let mut header = vec!["read".into(), result.docs_read_target.clone()];
        header.extend(nonempty(&metadata.title).map(str::to_owned));
        header.extend(range_label(
            range.start_line,
            range.end_line,
            Some(range.total_lines),
            false,
        ));
        lines.push(header.join(" | "));
    }
    if result.source.url != result.docs_read_target {
        lines.push(format!("source: {}", result.source.url));
    }
    if let Some(path) = &result.source.file_path {
        let reference = if cli {
            metadata
                .requested_ref
                .as_ref()
                .or(result.source.git_ref.as_ref())
        } else {
            result.source.git_ref.as_ref()
        };
        lines.push(match reference {
            Some(reference) => format!("file: {path} @ {reference}"),
            None => format!("file: {path}"),
        });
    }
    if cli {
        if let Some(updated) = updated {
            lines.push(format!("updated: {updated}"));
        }
        lines.push(match (range.start_line, range.end_line) {
            (Some(start), Some(end)) => format!("range: {start}-{end}/{}", range.total_lines),
            _ => "range: empty/0".into(),
        });
        if let Some(anchor) = &range.anchor {
            lines.push(format!("anchor: {anchor}"));
        }
        if !metadata.breadcrumbs.is_empty() {
            lines.push(format!("breadcrumbs: {}", metadata.breadcrumbs.join(" > ")));
        }
    }
    lines.push(String::new());
    if !range.body.is_empty() {
        lines.push(result.content.body);
    }
    if let Some(hint) = hint {
        lines.push(String::new());
        lines.push(format!("hint: {hint}"));
    }
    if cli {
        lines.push(String::new());
    }
    Ok(lines.join("\n"))
}

fn nonempty(value: &str) -> Option<&str> {
    (!value.is_empty()).then_some(value)
}

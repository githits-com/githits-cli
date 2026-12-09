use super::{ReadSyntax, ReadTextOptions, span};
use crate::{
    Format, ToolError,
    format::{date, repository_name, sanitize, wrap},
};
use githits_api::{ReadCode, ReadCodeIdentity, ReadCodeResolution, ReadDocumentation};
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
            "hint": hint
        }))
        .to_string();
    }
    code_text(&result, hint.as_deref(), options.text)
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
        without_nulls(json!({
            "kind": value.kind,
            "registry": value.registry,
            "packageName": value.name,
            "version": value.version,
            "repoUrl": value.repo_url,
            "gitRef": value.git_ref,
            "commitSha": value.commit_sha
        }))
    }
    let source = &result.target_resolution;
    without_nulls(json!({
        "requested": identity(&source.requested),
        "resolvedRequested": identity(&source.resolved_requested),
        "served": identity(&source.served),
        "freshness": source.freshness,
        "freshnessReason": source.freshness_reason,
        "indexingRef": result.indexing_ref,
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
    let resolution = &result.target_resolution;
    if let Some(source) = identity_label(&resolution.served) {
        lines.push("Sources:".into());
        let mut details = Vec::new();
        if resolution.served.commit_sha.is_some()
            && let Some(reference) = resolution
                .served
                .git_ref
                .as_deref()
                .filter(|reference| !sha_like(reference))
        {
            details.push(format!("indexed from ref {reference}"));
        }
        let freshness = match resolution.freshness.as_deref() {
            Some("fallback_recent") => Some("older snapshot"),
            Some("provisional") => Some("provisional"),
            _ => None,
        };
        details.extend(freshness.map(str::to_owned));
        let suffix = if details.is_empty() {
            String::new()
        } else {
            format!(" ({})", details.join(", "))
        };
        let prose = wrap(
            &format!("{source}{suffix}"),
            effective_width(options.width) - 4,
            false,
        );
        lines.push(format!("  - {}", prose.replace('\n', "\n    ")));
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
    let freshness = freshness_details(resolution);
    if !freshness.is_empty() {
        lines.push(String::new());
        lines.extend(freshness.iter().map(|line| {
            styled(
                &wrap(&sanitize(line), effective_width(options.width), false),
                "2",
                options.color,
            )
        }));
    }
    if cli {
        lines.push(String::new());
    }
    lines.join("\n")
}

fn effective_width(width: usize) -> usize {
    if width == 0 { 80 } else { width.max(5) }
}

fn sha_like(reference: &str) -> bool {
    (7..=40).contains(&reference.len()) && reference.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn identity_label(identity: &ReadCodeIdentity) -> Option<String> {
    let short_commit = identity
        .commit_sha
        .as_ref()
        .map(|sha| sha.chars().take(8).collect::<String>());
    let revision = short_commit.as_deref().or(identity.git_ref.as_deref());
    if let Some(repo) = &identity.repo_url {
        let name = repository_name(repo);
        return Some(
            revision
                .map(|ref_name| format!("{name}@{ref_name}"))
                .unwrap_or(name),
        );
    }
    if let (Some(registry), Some(name)) = (&identity.registry, &identity.name) {
        let version = identity
            .version
            .as_ref()
            .map(|value| format!("@{value}"))
            .unwrap_or_default();
        return Some(format!("{}:{name}{version}", registry.to_lowercase()));
    }
    revision.or(identity.version.as_deref()).map(str::to_owned)
}

fn freshness_details(resolution: &ReadCodeResolution) -> Vec<String> {
    let state = resolution.freshness.as_deref();
    if state == Some("current") {
        return Vec::new();
    }
    let mut details = Vec::new();
    let requested = &resolution.resolved_requested;
    let served = &resolution.served;
    if !(requested.repo_url.is_some()
        && requested.commit_sha.is_some()
        && requested.repo_url == served.repo_url
        && requested.commit_sha == served.commit_sha)
        && let Some(label) = identity_label(requested)
    {
        let observed = requested.commit_sha.is_some()
            && matches!(
                resolution.requested.kind.as_deref(),
                Some("repo_head" | "repo_default_branch")
            );
        details.push(format!(
            "Requested: {label}{}",
            if observed { " (observed HEAD)" } else { "" }
        ));
    }
    if state == Some("unavailable") {
        details.push("Target unavailable.".into());
    }
    let reason = resolution.freshness_reason.as_deref();
    match reason {
        Some("ref_resolution_deferred") => details.push("Branch resolution is deferred.".into()),
        Some("requested_ref_indexing" | "no_current_fallback") => {
            details.push("Requested ref is being indexed.".into())
        }
        _ if state == Some("indexing") => details.push("Requested target is being indexed.".into()),
        _ => {}
    }
    if !matches!(
        state,
        Some("fallback_recent" | "indexing" | "provisional" | "unavailable")
    ) {
        let reason = reason
            .map(|reason| format!("; reason: {reason}"))
            .unwrap_or_default();
        details.push(format!(
            "Resolution state: {}{reason}",
            state.unwrap_or("unknown")
        ));
    } else if let Some(reason) = reason
        && !matches!(
            reason,
            "exact_current"
                | "exact_provisional"
                | "no_current_fallback"
                | "ref_resolution_deferred"
                | "requested_ref_indexing"
        )
    {
        details.push(format!("Resolution reason: {reason}"));
    }
    details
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

use super::super::project::bind_patch_headers;
use super::{byte_escape_warning, failure_detail, filtered_warning, nonempty, summary_label};
use crate::{CodeDiffOutcome, CodeDiffView, format::sanitize};
use githits_api::{CodeDiffFile, CodeDiffResolution, CodeDiffResponse};

const MAX_PREVIEW_BYTES: usize = 320;
const MAX_FILE_ROWS: usize = 20;

impl CodeDiffOutcome {
    pub fn mcp_text(&self) -> String {
        let result = &self.result;
        let view = self.query.view;
        let scope = &result.scope;
        let mut scope_label = safe(&scope.status);
        let from_root = nonempty(scope.from_subpath.as_deref());
        let to_root = nonempty(scope.to_subpath.as_deref());
        if from_root.is_some() || to_root.is_some() {
            scope_label.push_str(&format!(
                ", roots {} -> {}",
                safe(from_root.unwrap_or("?")),
                safe(to_root.unwrap_or("?"))
            ));
        }
        if let Some(glob) = nonempty(scope.path_glob.as_deref()) {
            scope_label.push_str(&format!(", glob {}", safe(glob)));
        }
        let target = safe(&self.target_label());
        let from = safe(&result.from_resolution.requested);
        let to = safe(&result.to_resolution.requested);
        let mut output = vec![
            format!("Code diff: {target}"),
            format!("Requested endpoints: {from} -> {to}"),
            format!(
                "Resolved endpoints: {} -> {}",
                resolution(&result.from_resolution),
                resolution(&result.to_resolution)
            ),
            format!("Scope: {scope_label}"),
            format!("Summary: {}", summary_label(result)),
            format!("Content: {}", safe(&result.content_coverage)),
        ];
        output.extend(self.release_notes(80));
        let uncertain_patch = view == CodeDiffView::Patch && uncertain_patch(result);
        warnings(&mut output, result, view, uncertain_patch);
        let previews = file_rows(&mut output, result, view);
        output.push(next_action(
            result,
            view,
            uncertain_patch,
            previews,
            &target,
            &from,
            &to,
        ));
        output.join("\n") + "\n"
    }
}

fn resolution(resolution: &CodeDiffResolution) -> String {
    let version = nonempty(resolution.resolved_version.as_deref())
        .map_or_else(String::new, |version| {
            format!(", version {}", safe(version))
        });
    format!(
        "{} ({}{version})",
        safe(&resolution.r#ref),
        safe(&resolution.commit_sha)
    )
}

fn warnings(
    rows: &mut Vec<String>,
    result: &CodeDiffResponse,
    view: CodeDiffView,
    uncertain_patch: bool,
) {
    let mut warn = |message: &str| rows.push(format!("Warning: {message}"));
    if result.scope.status == "unknown" {
        warn(
            "legacy unknown scope metadata; treat this diff as repository-wide, so unrelated paths may be included.",
        );
    }
    let summary = &result.summary;
    if !summary.inventory_complete {
        warn("the authoritative file inventory is incomplete.");
    }
    if summary.unprojectable_files > 0 {
        warn(&format!(
            "{} matching path(s) could not be projected safely.",
            summary.unprojectable_files
        ));
    }
    if result.has_more_files {
        warn(&format!(
            "more matching files exist than the {} returned.",
            result.files.len()
        ));
    }
    match result.content_coverage.as_str() {
        "partial" => warn("requested content is partial."),
        "failed" => warn(&format!(
            "requested content failed after inventory completed{}.",
            failure_detail(result.content_failure.as_ref())
        )),
        _ => {}
    }
    if let Some(message) = byte_escape_warning(result) {
        warn(&message);
    }
    if view == CodeDiffView::Patch
        && let Some(message) = filtered_warning(result)
    {
        warn(&message);
    }
    if uncertain_patch {
        warn(
            "patch content is not presented as authoritative or safely applicable; use inventory/stat evidence or JSON details.",
        );
    }
}

fn file_rows(rows: &mut Vec<String>, result: &CodeDiffResponse, view: CodeDiffView) -> usize {
    if result.files.is_empty() {
        rows.push(
            if result.summary.files_changed == 0 {
                "No changes between the requested endpoints."
            } else {
                "No file rows were returned; inspect the structured JSON evidence."
            }
            .into(),
        );
        return 0;
    }
    rows.push("Files:".into());
    let mut previews = 0;
    for file in result.files.iter().take(MAX_FILE_ROWS) {
        previews += usize::from(file_row(rows, file, view));
    }
    if result.files.len() > MAX_FILE_ROWS {
        rows.push(format!("  ... {} additional file(s) omitted from compact text; use format=json for the complete list.", result.files.len() - MAX_FILE_ROWS));
    }
    previews
}

fn file_row(rows: &mut Vec<String>, file: &CodeDiffFile, view: CodeDiffView) -> bool {
    let path = safe(&file.path);
    if view == CodeDiffView::NameOnly {
        rows.push(format!("  {path}"));
        return false;
    }
    let mut detail = format!("status={}", safe(&file.status));
    if matches!(view, CodeDiffView::Patch | CodeDiffView::Stat) {
        detail.push_str(&format!(", content={}", safe(&file.content_status)));
        if file.additions.is_some() || file.deletions.is_some() {
            detail.push_str(&format!(
                ", +{}/-{}",
                file.additions.unwrap_or_default(),
                file.deletions.unwrap_or_default()
            ));
        }
    }
    rows.push(format!("  {path} [{detail}]"));
    if view != CodeDiffView::Patch {
        return false;
    }
    if file.path_encoding == "utf8"
        && !file.content_safety.filtered
        && file.content_status == "patch"
        && let Some(patch) = &file.patch
    {
        let (preview, truncated) = preview(&bind_patch_headers(patch, file));
        if let Some((first, rest)) = preview.split_first() {
            let label = if truncated {
                "patch preview (truncated)"
            } else {
                "patch preview"
            };
            rows.push(format!("    {label}: {first}"));
            rows.extend(rest.iter().map(|line| format!("      {line}")));
        }
        return truncated;
    }
    if let Some(reason) = nonempty(file.content_omission_reason.as_deref()) {
        rows.push(format!("    patch omitted: {}", safe(reason)));
    }
    false
}

fn next_action(
    result: &CodeDiffResponse,
    view: CodeDiffView,
    uncertain_patch: bool,
    previews: usize,
    target: &str,
    from: &str,
    to: &str,
) -> String {
    let scope_recovery = result.scope.status == "unknown"
        || !result.summary.inventory_complete
        || result.summary.unprojectable_files > 0
        || result.has_more_files;
    let content_recovery =
        matches!(result.content_coverage.as_str(), "partial" | "failed") || uncertain_patch;
    let endpoints =
        format!("Next: call code_diff again with target {target}, from \"{from}\", to \"{to}\"");
    if scope_recovery || content_recovery || previews > 0 {
        let mut recovery = Vec::new();
        if scope_recovery {
            recovery.push("narrow `path_glob` or set `max_files` to a larger bound".into());
        }
        if content_recovery && previews == 0 {
            recovery.push("use view \"stat\" or format \"json\" for structured evidence".into());
        }
        if previews > 0 {
            let noun = if previews == 1 { "preview" } else { "previews" };
            recovery.push(format!("use format \"json\" for the full returned patch content ({previews} {noun} truncated); still subject to max_patch_bytes/backend coverage, and JSON cannot recover backend-omitted content"));
        }
        return format!(
            "{endpoints}; {}. Raw diffs do not prove compatibility or upgrade safety.",
            recovery.join("; ")
        );
    }
    let next = if view == CodeDiffView::Stat {
        "patch"
    } else {
        "stat"
    };
    format!(
        "{endpoints}, and view \"{next}\" as needed; raw diffs do not prove compatibility or upgrade safety."
    )
}

fn uncertain_patch(page: &CodeDiffResponse) -> bool {
    !page.summary.inventory_complete
        || page.summary.unprojectable_files > 0
        || page.has_more_files
        || page.content_coverage != "complete"
        || page.files.iter().any(|file| {
            file.path_encoding == "byte_escaped"
                || file.content_safety.filtered
                || file.patch.is_none()
        })
}

fn safe(value: &str) -> String {
    sanitize(value)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn preview(patch: &str) -> (Vec<String>, bool) {
    let mut all: Vec<_> = patch.split('\n').map(sanitize).collect();
    while all.last().is_some_and(String::is_empty) {
        all.pop();
    }
    let mut remaining = MAX_PREVIEW_BYTES;
    let mut retained = Vec::new();
    for mut line in all {
        let separator = usize::from(!retained.is_empty());
        if line.len() + separator > remaining {
            let mut end = remaining.saturating_sub(separator);
            while !line.is_char_boundary(end) {
                end -= 1;
            }
            line.truncate(end);
            if !line.is_empty() {
                retained.push(line);
            }
            return (retained, true);
        }
        remaining -= line.len() + separator;
        retained.push(line);
    }
    (retained, false)
}

mod mcp;

use super::{
    CodeDiffOutcome, CodeDiffView, Target,
    project::{bind_patch_headers, quote_git_path},
};
use crate::format::sanitize;
use githits_api::{CodeDiffContentFailure, CodeDiffFile, CodeDiffResponse};
use serde_json::json;
use unicode_width::UnicodeWidthStr;

#[derive(Clone, Copy, Default)]
pub struct CodeDiffTerminalOptions {
    pub width: usize,
    pub color: bool,
    pub verbose: bool,
}

pub struct CodeDiffTerminal {
    pub stdout: String,
    pub stderr: String,
    pub patch_suppressed: bool,
}

impl CodeDiffOutcome {
    pub fn terminal(&self, options: CodeDiffTerminalOptions) -> CodeDiffTerminal {
        let patch_suppressed = self.query.view == CodeDiffView::Patch && suppress_patch(self);
        let mut diagnostics = self.diagnostics(options);
        if patch_suppressed {
            diagnostics.push(warn(
                "Patch output was suppressed because the result is not safely applicable. Use --stat or --name-status to inspect changes, or --json for structured partial evidence.",
                options.color,
            ));
        }
        CodeDiffTerminal {
            stdout: if patch_suppressed {
                String::new()
            } else {
                self.primary(options.color)
            },
            stderr: lines(diagnostics),
            patch_suppressed,
        }
    }

    fn primary(&self, color: bool) -> String {
        let files = &self.result.files;
        match self.query.view {
            CodeDiffView::NameOnly => lines(
                files
                    .iter()
                    .map(|file| quote_git_path(&file.path))
                    .collect(),
            ),
            CodeDiffView::NameStatus => lines(
                files
                    .iter()
                    .map(|file| {
                        let (letter, code) = match file.status.as_str() {
                            "added" => ("A", 32),
                            "deleted" => ("D", 31),
                            _ => ("M", 33),
                        };
                        format!(
                            "{}\t{}",
                            paint(letter, code, color),
                            quote_git_path(&file.path)
                        )
                    })
                    .collect(),
            ),
            CodeDiffView::Stat => stats(&self.result, color),
            CodeDiffView::Patch => patches(files, color),
        }
    }

    fn release_notes(&self, width: usize) -> Vec<String> {
        let Some(package) = &self.result.package else {
            return Vec::new();
        };
        let name = if package.registry.eq_ignore_ascii_case("maven") {
            package.name.rsplit(':').next()
        } else {
            Some(package.name.as_str())
        };
        [
            ("From source", &self.result.from_resolution),
            ("To source", &self.result.to_resolution),
        ]
        .into_iter()
        .filter_map(|(role, side)| {
            let note = crate::format::source::correspondence(
                role,
                name,
                side.resolved_version.as_deref(),
                side.release_correspondence.as_ref()?.as_deref(),
                Some(&package.repo_url),
                Some(&side.r#ref),
                Some(&side.commit_sha),
            )?;
            Some(crate::format::wrap_terminal_prose(
                &note,
                crate::format::source::effective_width(width),
            ))
        })
        .collect()
    }

    fn diagnostics(&self, options: CodeDiffTerminalOptions) -> Vec<String> {
        let result = &self.result;
        let view = self.query.view;
        let scope = &result.scope;
        let mut diagnostics = if options.verbose {
            self.verbose_context()
        } else {
            Vec::new()
        };
        diagnostics.extend(self.release_notes(options.width));
        let mut warning = |message: &str| diagnostics.push(warn(message, options.color));
        if scope.status == "unknown" {
            warning(if nonempty(scope.path_glob.as_deref()).is_some() {
                "GitHits returned legacy unknown scope metadata, so the path glob was applied repository-wide. Matching paths from anywhere in the repository may be included; narrow the path glob if needed."
            } else if result.has_more_files {
                "GitHits returned legacy unknown scope metadata. Treat this diff as repository-wide; unrelated paths may be included."
            } else {
                "GitHits returned legacy unknown scope metadata. Treat this diff as repository-wide; unrelated paths may be included. Add a path glob after `--` to narrow the diff."
            });
        }
        if !result.summary.inventory_complete {
            warning("The authoritative file inventory is incomplete.");
        }
        if result.has_more_files {
            let recovery = if nonempty(scope.path_glob.as_deref()).is_some() {
                "Narrow the path glob or raise --max-files (up to 300)."
            } else {
                "Add a path glob after `--` or raise --max-files (up to 300)."
            };
            warning(&format!(
                "More matching files exist than the {} returned. {recovery}",
                result.files.len()
            ));
        }
        let unprojectable = result.summary.unprojectable_files;
        if unprojectable > 0 {
            warning(&format!(
                "{unprojectable} matching path(s) could not be projected safely."
            ));
        }
        match result.content_coverage.as_str() {
            "partial" => warning(if view == CodeDiffView::Patch {
                "Requested content is partial; inspect per-file status with --stat or --json."
            } else {
                "Requested content is partial; inspect the returned rows or use --json."
            }),
            "failed" => warning(&format!(
                "Requested content failed after the file inventory completed{}.",
                failure_detail(result.content_failure.as_ref())
            )),
            _ => {}
        }
        if let Some(message) = byte_escape_warning(result) {
            warning(&message);
        }
        if view == CodeDiffView::Patch {
            if let Some(message) = filtered_warning(result) {
                warning(&message);
            }
            for (status, label) in [("binary", "binary"), ("metadata_only", "metadata-only")] {
                let count = result
                    .files
                    .iter()
                    .filter(|file| file.content_status == status)
                    .count();
                if count > 0 {
                    warning(&format!(
                        "{count} {label} {} cannot be represented as an applicable text patch.",
                        plural(count as u64, "change", "changes")
                    ));
                }
            }
        }
        diagnostics
    }

    fn verbose_context(&self) -> Vec<String> {
        let result = &self.result;
        let from = &result.from_resolution;
        let to = &result.to_resolution;
        let scope = &result.scope;
        let mut scope_label = format!("scope: {}", scope.status);
        if scope.from_subpath.is_some() || scope.to_subpath.is_some() {
            let from = json!(scope.from_subpath.as_deref().unwrap_or("?"));
            let to = json!(scope.to_subpath.as_deref().unwrap_or("?"));
            scope_label.push_str(&format!(", roots {from} -> {to}"));
        }
        if let Some(glob) = nonempty(scope.path_glob.as_deref()) {
            scope_label.push_str(&format!(", glob {}", json!(sanitize(glob))));
        }
        vec![
            format!("target: {}", self.target_label()),
            format!(
                "range: {} ({}) -> {} ({})",
                sanitize(&from.requested),
                from.commit_sha,
                sanitize(&to.requested),
                to.commit_sha
            ),
            format!("summary: {}", summary_label(result)),
            scope_label,
            format!(
                "returned: {}, content: {}",
                result.files.len(),
                result.content_coverage
            ),
        ]
    }

    fn target_label(&self) -> String {
        match &self.query.target {
            Target::Package { registry, name } => {
                let (registry, name) = self
                    .result
                    .package
                    .as_ref()
                    .map_or((*registry, name.as_str()), |package| {
                        (package.registry.as_str(), package.name.as_str())
                    });
                format!("{}:{}", sanitize(&registry.to_lowercase()), sanitize(name))
            }
            Target::Repository { url } => sanitize(url),
        }
    }
}

fn suppress_patch(outcome: &CodeDiffOutcome) -> bool {
    let page = &outcome.result;
    let allow_file_limit = outcome.query.max_files.is_some();
    let allow_budget = outcome.query.max_patch_bytes.is_some();
    !page.summary.inventory_complete
        || page.summary.unprojectable_files > 0
        || (page.has_more_files && !allow_file_limit)
        || page.content_coverage == "failed"
        || (page.content_coverage == "partial" && !allow_budget)
        || page.files.iter().any(|file| {
            file.path_encoding == "byte_escaped"
                || file.content_safety.filtered
                || (file.patch.is_none() && !(allow_budget && budget_omission(file)))
        })
}

fn budget_omission(file: &CodeDiffFile) -> bool {
    file.content_status == "omitted"
        && matches!(
            file.content_omission_reason.as_deref(),
            Some("content_budget" | "total_patch_bytes")
        )
}

fn stats(result: &CodeDiffResponse, color: bool) -> String {
    let files = &result.files;
    if files.is_empty() {
        return String::new();
    }
    let paths: Vec<_> = files
        .iter()
        .map(|file| quote_git_path(&file.path))
        .collect();
    let path_width = paths.iter().map(|path| path.width()).max().unwrap_or(0);
    let count_width = files
        .iter()
        .filter_map(|file| file.additions.zip(file.deletions))
        .map(|(added, deleted)| (u128::from(added) + u128::from(deleted)).to_string().len())
        .max()
        .unwrap_or(1);
    let (mut additions, mut deletions) = (0_u128, 0_u128);
    let mut output = Vec::new();
    for (file, path) in files.iter().zip(paths) {
        let padding = path_width - path.width();
        let detail = match file.additions.zip(file.deletions) {
            Some((added, deleted)) => {
                additions += u128::from(added);
                deletions += u128::from(deleted);
                stat_counts(added, deleted, count_width, color)
            }
            None => match file.content_status.as_str() {
                "binary" => "binary content differs",
                "metadata_only" => "metadata differs",
                "omitted" => "content omitted",
                "unavailable" => "content unavailable",
                _ => "line statistics unavailable",
            }
            .into(),
        };
        output.push(format!(" {path}{:padding$} | {detail}", ""));
    }
    let count = files.len() as u64;
    let complete = result.summary.inventory_complete
        && result.summary.unprojectable_files == 0
        && !result.has_more_files
        && count == result.summary.files_changed;
    let qualifier = if complete { "" } else { "returned " };
    let noun = plural(count, "file", "files");
    let mut total = format!(" {count} {qualifier}{noun} changed");
    for (value, singular, plural, marker, code) in [
        (additions, "insertion", "insertions", "+", 32),
        (deletions, "deletion", "deletions", "-", 31),
    ] {
        if value > 0 {
            let word = if value == 1 { singular } else { plural };
            total.push_str(&format!(", {value} {word}({})", paint(marker, code, color)));
        }
    }
    output.push(total);
    lines(output)
}

fn stat_counts(additions: u64, deletions: u64, width: usize, color: bool) -> String {
    let total = u128::from(additions) + u128::from(deletions);
    if total == 0 {
        return format!("{:>width$}", 0);
    }
    let bar_width = total.min(40) as usize;
    let pluses = (additions as f64 / total as f64 * bar_width as f64).round() as usize;
    let pluses = pluses.clamp(
        usize::from(additions > 0),
        bar_width - usize::from(deletions > 0),
    );
    format!(
        "{total:>width$} {}{}",
        paint(&"+".repeat(pluses), 32, color),
        paint(&"-".repeat(bar_width - pluses), 31, color)
    )
}

fn patches(files: &[CodeDiffFile], color: bool) -> String {
    let mut result = String::new();
    for file in files {
        if let Some(patch) = &file.patch {
            let patch = bind_patch_headers(patch, file);
            for line in patch.split_inclusive('\n') {
                let (body, ending) = line
                    .strip_suffix('\n')
                    .map_or((line, ""), |line| (line, "\n"));
                let code = if body.starts_with("@@") {
                    36
                } else if body.starts_with('+') {
                    32
                } else if body.starts_with('-') {
                    31
                } else {
                    0
                };
                result.push_str(&paint(body, code, color));
                result.push_str(ending);
            }
            if !patch.ends_with('\n') {
                result.push('\n');
            }
        } else {
            // The patch gate admits missing content only for an explicit aggregate budget.
            let reason = file
                .content_omission_reason
                .as_ref()
                .map_or(String::new(), |reason| format!(" ({})", sanitize(reason)));
            result.push_str(&paint(
                &format!("Patch omitted: {}{reason}", quote_git_path(&file.path)),
                33,
                color,
            ));
            result.push('\n');
        }
    }
    result
}

fn paint(value: &str, code: u8, color: bool) -> String {
    if color && code != 0 && !value.is_empty() {
        format!("\x1b[{code}m{value}\x1b[0m")
    } else {
        value.into()
    }
}

fn warn(value: &str, color: bool) -> String {
    format!("{} {value}", paint("⚠", 33, color))
}

fn lines(rows: Vec<String>) -> String {
    if rows.is_empty() {
        String::new()
    } else {
        rows.join("\n") + "\n"
    }
}

fn plural<'a>(count: u64, singular: &'a str, plural: &'a str) -> &'a str {
    if count == 1 { singular } else { plural }
}

fn nonempty(value: Option<&str>) -> Option<&str> {
    value.filter(|value| !value.is_empty())
}

fn summary_label(page: &CodeDiffResponse) -> String {
    let summary = &page.summary;
    format!(
        "{} changed, {} added, {} deleted, {} modified",
        summary.files_changed, summary.added, summary.deleted, summary.modified
    )
}

fn failure_detail(failure: Option<&CodeDiffContentFailure>) -> String {
    failure.map_or_else(String::new, |failure| {
        let parts = [
            Some(failure.code.as_str()),
            failure.stage.as_deref(),
            failure.limit_kind.as_deref(),
        ]
        .into_iter()
        .filter_map(nonempty)
        .map(sanitize)
        .collect::<Vec<_>>()
        .join(", ");
        format!(" ({parts})")
    })
}

fn byte_escape_warning(page: &CodeDiffResponse) -> Option<String> {
    let count = page
        .files
        .iter()
        .filter(|file| file.path_encoding == "byte_escaped")
        .count();
    (count > 0).then(|| format!("{count} path(s) are display-only byte escapes and cannot be reused as exact identities."))
}

fn filtered_warning(page: &CodeDiffResponse) -> Option<String> {
    let count = page
        .files
        .iter()
        .filter(|file| file.content_safety.filtered)
        .count();
    (count > 0).then(|| format!("{count} patch(es) were modified for content safety."))
}

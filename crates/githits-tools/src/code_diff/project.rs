use super::{CodeDiffOutcome, CodeDiffView, Target};
use githits_api::{CodeDiffContentFailure, CodeDiffFile, CodeDiffResolution, CodeDiffScope};
use serde::Serialize;
use serde_json::{Value, json};
use std::{borrow::Cow, fmt::Write};

pub(super) fn project(outcome: &CodeDiffOutcome) -> Value {
    let result = &outcome.result;
    let view = outcome.query.view;
    let target = match &outcome.query.target {
        Target::Package { registry, name } => match &result.package {
            Some(package) => json!({
                "kind": "package", "registry": package.registry.to_lowercase(),
                "name": package.name, "repoUrl": package.repo_url,
            }),
            None => json!({"kind": "package", "registry": registry, "name": name}),
        },
        Target::Repository { url } => json!({"kind": "repository", "repoUrl": url}),
    };
    let summary = &result.summary;
    let mut payload = json!({
        "target": target,
        "view": view,
        "from": resolution(&result.from_resolution),
        "to": resolution(&result.to_resolution),
        "summary": {
            "filesChanged": summary.files_changed,
            "added": summary.added,
            "deleted": summary.deleted,
            "modified": summary.modified,
            "modeChanged": summary.mode_changed,
            "typeChanged": summary.type_changed,
            "inventoryComplete": summary.inventory_complete,
            "unprojectableFiles": summary.unprojectable_files,
        },
        "scope": scope(&result.scope),
        "contentCoverage": result.content_coverage.to_lowercase(),
        "files": result.files.iter().map(|file| file_projection(file, view)).collect::<Vec<_>>(),
        "hasMoreFiles": result.has_more_files,
    });
    if let Some(failure) = &result.content_failure {
        payload["contentFailure"] = content_failure(failure);
    }
    payload
}

pub(super) fn resolution(resolution: &CodeDiffResolution) -> Value {
    let mut value = json!({"requested": resolution.requested, "ref": resolution.r#ref,
        "commitSha": resolution.commit_sha, "refKind": resolution.ref_kind.to_lowercase()});
    optional(
        &mut value,
        "releaseCorrespondence",
        resolution.release_correspondence.as_ref(),
    );
    optional(
        &mut value,
        "resolvedVersion",
        resolution.resolved_version.as_deref(),
    );
    optional(
        &mut value,
        "versionSource",
        resolution.version_source.as_deref().map(str::to_lowercase),
    );
    value
}

fn scope(scope: &CodeDiffScope) -> Value {
    let mut value = json!({"status": scope.status.to_lowercase()});
    optional(&mut value, "fromSubpath", scope.from_subpath.as_deref());
    optional(&mut value, "toSubpath", scope.to_subpath.as_deref());
    optional(&mut value, "pathPrefix", scope.path_prefix.as_deref());
    optional(&mut value, "pathGlob", scope.path_glob.as_deref());
    value
}

fn content_failure(failure: &CodeDiffContentFailure) -> Value {
    let mut value = json!({"code": failure.code, "retryable": failure.retryable});
    optional(&mut value, "retryAfterMs", failure.retry_after_ms);
    optional(&mut value, "stage", failure.stage.as_deref());
    optional(&mut value, "limitKind", failure.limit_kind.as_deref());
    value
}

fn file_projection(file: &CodeDiffFile, view: CodeDiffView) -> Value {
    let mut row = json!({"path": file.path, "pathEncoding": file.path_encoding.to_lowercase()});
    if view == CodeDiffView::NameOnly {
        return row;
    }
    row["status"] = json!(file.status.to_lowercase());
    if view == CodeDiffView::NameStatus {
        return row;
    }
    row["modeChanged"] = json!(file.mode_changed);
    row["typeChanged"] = json!(file.type_changed);
    row["contentStatus"] = json!(file.content_status.to_lowercase());
    optional(&mut row, "additions", file.additions);
    optional(&mut row, "deletions", file.deletions);
    if view == CodeDiffView::Patch {
        let safety = &file.content_safety;
        row["contentSafety"] = json!({"filtered": safety.filtered,
            "modifications": safety.modifications.iter().map(|value| value.to_lowercase()).collect::<Vec<_>>()});
        optional(
            &mut row,
            "patch",
            file.patch
                .as_deref()
                .map(|patch| bind_patch_headers(patch, file)),
        );
        optional(
            &mut row,
            "contentOmissionReason",
            file.content_omission_reason.as_deref(),
        );
    }
    row
}

fn optional<T: Serialize>(object: &mut Value, key: &str, value: Option<T>) {
    if let Some(value) = value {
        object[key] = json!(value);
    }
}

/// Bind only known raw patch placeholders. Keep the remaining patch bytes unchanged.
pub(super) fn bind_patch_headers<'a>(patch: &'a str, file: &CodeDiffFile) -> Cow<'a, str> {
    let Some((from, rest)) = patch.split_once('\n') else {
        return Cow::Borrowed(patch);
    };
    let Some((to, body)) = rest.split_once('\n') else {
        return Cow::Borrowed(patch);
    };
    if from != "--- a/file" && to != "+++ b/file" {
        return Cow::Borrowed(patch);
    }
    let path = |prefix| quote_git_path(&format!("{prefix}/{}", file.path));
    let from = if from == "--- a/file" {
        let source = if file.status.eq_ignore_ascii_case("added") {
            "/dev/null".into()
        } else {
            path("a")
        };
        Cow::Owned(format!("--- {source}"))
    } else {
        Cow::Borrowed(from)
    };
    let to = if to == "+++ b/file" {
        let destination = if file.status.eq_ignore_ascii_case("deleted") {
            "/dev/null".into()
        } else {
            path("b")
        };
        Cow::Owned(format!("+++ {destination}"))
    } else {
        Cow::Borrowed(to)
    };
    Cow::Owned(format!("{from}\n{to}\n{body}"))
}

pub(super) fn quote_git_path(path: &str) -> String {
    let mut quoted = false;
    let mut output = String::new();
    for character in path.chars() {
        match character {
            '"' | '\\' => {
                quoted = true;
                output.push('\\');
                output.push(character);
            }
            '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}' => {
                quoted = true;
                let mut utf8 = [0; 4];
                for byte in character.encode_utf8(&mut utf8).bytes() {
                    write!(&mut output, "\\{byte:03o}").unwrap();
                }
            }
            _ => output.push(character),
        }
    }
    if quoted {
        format!("\"{output}\"")
    } else {
        output
    }
}

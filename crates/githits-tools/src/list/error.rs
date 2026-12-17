use super::{DEFAULT_LIST_WAIT_MS, ListSyntax, ListTextOptions, output};
use crate::{
    Format, ToolError,
    error::{source_auth, source_terms, source_transport},
    format::{
        repository_name, shell_quote,
        source::{alternatives, effective_width},
        wrap_terminal_prose,
    },
    indexing,
};
use githits_api::{ListError, ListRequest};
use serde_json::json;

pub(super) fn map(
    error: ListError,
    request: &ListRequest,
    format: Format,
    options: ListTextOptions,
) -> ToolError {
    let problem = match error {
        ListError::Problem(problem) => problem,
        ListError::Transport(error) => {
            return source_transport(error, "Malformed response from the list service.");
        }
    };
    let common = &problem.common;
    if common.status == 401 {
        return source_auth(
            "GitHits could not accept the authentication token.",
            "server",
        );
    }
    if common.code == "TERMS_ACCEPTANCE_REQUIRED" {
        return source_terms(common, options.syntax == ListSyntax::Cli);
    }
    let code = match (common.code.as_str(), common.status) {
        ("LIST_TARGET_NOT_FOUND" | "REPOSITORY_NOT_FOUND", _) => "NOT_FOUND",
        ("REF_NOT_FOUND" | "AMBIGUOUS_REF", _) => "REF_NOT_FOUND",
        ("VERSION_NOT_FOUND", _) => "VERSION_NOT_FOUND",
        ("PACKAGE_INDEXING", _) => "INDEXING",
        ("SOURCE_INVENTORY_SCOPE_UNAVAILABLE", _) => "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
        ("LIST_PAGE_TOO_LARGE", _) => "LIST_PAGE_TOO_LARGE",
        ("LIST_UNSUPPORTED_API", _) => "LIST_UNSUPPORTED_API",
        ("VALIDATION_ERROR", _) => "INVALID_ARGUMENT",
        (_, 403) => "ACCESS_DENIED",
        (_, 429) => "RATE_LIMITED",
        (_, 504) => "TIMEOUT",
        _ => "BACKEND_ERROR",
    };
    let mut details = crate::error::repository_details(&problem, |target| {
        Some(scope_retry(target, request, format, options))
    });
    if common.code != "REPOSITORY_NOT_FOUND"
        && code != "ACCESS_DENIED"
        && !matches!(code, "REF_NOT_FOUND" | "VERSION_NOT_FOUND")
    {
        let diagnostic = if common.code == "LIST_TARGET_NOT_FOUND" {
            "apiCode"
        } else {
            "graphqlCode"
        };
        details[diagnostic] = json!(common.code);
    }
    if let Some(value) = common.retry_after_seconds {
        details["retryAfterSeconds"] = json!(value);
    }
    if let Some(value) = problem.indexing_ref {
        details["indexingRef"] = json!(value);
    }

    if let Some(value) = &problem.commit_sha {
        details["commitSha"] = json!(value);
    }
    let mut message = common.detail.clone();
    match code {
        "INVALID_ARGUMENT" => message.push_str(if request.after.is_some() {
            " Retry once without `after`; if validation still fails, correct the request."
        } else {
            " Correct the request and try again."
        }),
        "INDEXING" => {
            if let Some(label) = &problem.package {
                details["package"] = json!(label);
            }
            if let Some(hint) = &problem.hint {
                details["hint"] = json!(hint);
            }
            if let Some(rows) = &problem.available_versions {
                details["availableVersions"] = json!(alternatives(rows));
            }
            if let Some(estimate) = &problem.indexing_estimate {
                details["indexingEstimate"] = indexing::compact_duration(estimate);
            }
            details["action"] = json!(output::retry_action(
                options.syntax,
                false,
                request.after.is_some(),
                indexing::wait(&[], problem.indexing_estimate.as_ref())
            ))
        }
        "SOURCE_INVENTORY_SCOPE_UNAVAILABLE" => {
            message =
                "GitHits could not determine which repository files belong to this package.".into();
            if let (Some(repo), Some(sha)) = (problem.repo_url, problem.commit_sha) {
                let target = format!("{}@{sha}", repository_name(&repo));
                message.push_str(" Try listing the repository instead; add the package folder prefix to paths if needed.");
                details["action"] = json!(scope_retry(&target, request, format, options));
            }
        }
        _ => {}
    }
    let retryable = common
        .retryable
        .unwrap_or(matches!(code, "INDEXING" | "RATE_LIMITED" | "TIMEOUT"));
    ToolError {
        details: (!details.as_object().expect("list error details").is_empty()).then_some(details),
        ..ToolError::new(code, message, retryable)
    }
}

fn scope_retry(
    target: &str,
    request: &ListRequest,
    format: Format,
    options: ListTextOptions,
) -> String {
    let intents: Vec<_> = request
        .intents
        .iter()
        .map(|intent| {
            let name = json!(intent);
            name.as_str()
                .expect("serialized list intent")
                .to_ascii_uppercase()
        })
        .collect();
    let wait = (request.wait_timeout_ms != DEFAULT_LIST_WAIT_MS).then_some(request.wait_timeout_ms);
    match options.syntax {
        ListSyntax::Mcp => {
            let mut action = json!({
                "target": target,
                "paths": nonempty(&request.paths),
                "recursive": request.recursive,
                "file_types": nonempty(&request.file_types),
                "languages": nonempty(&request.languages),
                "intents": nonempty(&intents),
                "limit": request.limit,
                "wait_timeout_ms": wait,
                "format": (format == Format::Json).then_some("json"),
            });
            action
                .as_object_mut()
                .expect("list retry arguments")
                .retain(|_, value| !value.is_null());
            format!("list {action}")
        }
        ListSyntax::Cli => {
            let mut arguments = vec!["githits".into(), "list".into()];
            if request.recursive == Some(true) {
                arguments.push("--recursive".into());
            }
            for (flag, values) in [
                ("--file-type", &request.file_types),
                ("--language", &request.languages),
                ("--intent", &intents),
            ] {
                for value in values {
                    arguments.push(flag.into());
                    arguments.push(shell_quote(value));
                }
            }
            if let Some(limit) = request.limit {
                arguments.extend(["--limit".into(), limit.to_string()]);
            }
            if let Some(wait) = wait {
                arguments.extend(["--wait".into(), wait.to_string()]);
            }
            if format == Format::Json {
                arguments.push("--json".into());
            } else if options.silent {
                arguments.push("--silent".into());
            }
            arguments.extend(["--".into(), shell_quote(target)]);
            arguments.extend(request.paths.iter().map(|path| shell_quote(path)));
            arguments.join(" ")
        }
    }
}

fn nonempty(values: &[String]) -> Option<&[String]> {
    (!values.is_empty()).then_some(values)
}

pub fn format_list_error(error: &ToolError, target: &str, width: usize) -> String {
    if error.code != "INDEXING" {
        return error.text(width, None);
    }
    let site = target.starts_with("site:");
    let mut lines = vec![output::empty_message(site, true).into()];
    let details = error.details.as_ref().unwrap_or(&serde_json::Value::Null);
    let estimate = &details["indexingEstimate"];
    let timing = indexing::duration_parts(
        estimate["lowerSeconds"].as_u64(),
        estimate["upperSeconds"].as_u64(),
        estimate["elapsedSeconds"].as_u64(),
    );
    let state = if site {
        "preparing documentation"
    } else {
        "indexing"
    };
    output::append_preparing(&mut lines, target, state, &timing, width);
    if let Some(rows) = details["availableVersions"]
        .as_array()
        .filter(|v| !v.is_empty())
    {
        let mut summary = rows
            .iter()
            .take(5)
            .filter_map(|row| row["version"].as_str().or_else(|| row["ref"].as_str()))
            .collect::<Vec<_>>()
            .join(", ");
        if rows.len() > 5 {
            summary.push_str(&format!(" (+{} more)", rows.len() - 5));
        }
        lines.push(wrap_terminal_prose(
            &format!("    Indexed alternatives: versions/refs {summary}"),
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

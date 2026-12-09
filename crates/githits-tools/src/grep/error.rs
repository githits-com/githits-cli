use super::{DEFAULT_WAIT_MS, GrepSyntax, GrepTextOptions, MAX_GREP_TARGETS, json_output, text};
use crate::{ToolError, format::sanitize};
use githits_api::{ApiError, GrepError, GrepPreparationIssue, GrepProblem};
use serde_json::{Value, json};

pub(super) fn map(error: GrepError, syntax: GrepSyntax) -> ToolError {
    let problem = match error {
        GrepError::Problem(problem) => problem,
        GrepError::Transport(error) => return transport(error),
    };
    public_problem(*problem, syntax)
}

fn transport(error: ApiError) -> ToolError {
    let message = error.to_string();
    match error {
        ApiError::MissingCredential | ApiError::InvalidCredential => auth(&message, "local"),
        ApiError::Unauthenticated => auth(
            "GitHits could not accept the authentication token.",
            "server",
        ),
        ApiError::Forbidden => ToolError::new("ACCESS_DENIED", message, false),
        ApiError::Timeout => ToolError::new("TIMEOUT", message, true),
        ApiError::Network => ToolError::new("NETWORK", message, true),
        ApiError::MalformedResponse => {
            ToolError::new("PROTOCOL_ERROR", "Malformed grep response.", false)
        }
        ApiError::InvalidRequest { code, detail } => ToolError {
            details: code.map(|code| json!({"apiCode": code})),
            ..ToolError::argument(detail.unwrap_or(message))
        },
        ApiError::RateLimited {
            retry_after_seconds,
        } => ToolError {
            details: retry_after_seconds.map(|seconds| json!({"retryAfterSeconds": seconds})),
            ..ToolError::new("RATE_LIMITED", message, true)
        },
        ApiError::UpstreamFailure { retryable } | ApiError::TargetUpstreamFailure { retryable } => {
            ToolError::new("BACKEND_ERROR", message, retryable)
        }
        _ => ToolError::new("BACKEND_ERROR", message, false),
    }
}

fn auth(message: &str, source: &str) -> ToolError {
    ToolError {
        details: Some(json!({"authSource":source})),
        ..ToolError::new("AUTH_REQUIRED", message, false)
    }
}

fn public_problem(problem: GrepProblem, syntax: GrepSyntax) -> ToolError {
    let GrepProblem {
        common: problem,
        target_issues,
    } = problem;
    if problem.status == 401 {
        return auth(
            "GitHits could not accept the authentication token.",
            "server",
        );
    }
    let public_code = problem.code.as_str();
    if public_code == "TERMS_ACCEPTANCE_REQUIRED" {
        let mut details = json!({
            "termsUrl": problem.terms_url.as_deref().unwrap_or("https://githits.com/legal/terms-of-service/"),
            "acceptanceUrl": problem.acceptance_url.as_deref().unwrap_or("https://app.githits.com/settings/privacy"),
        });
        if syntax == GrepSyntax::Cli {
            details["action"] = json!("githits settings terms accept");
        }
        return ToolError {
            details: Some(details),
            ..ToolError::new(
                "TERMS_ACCEPTANCE_REQUIRED",
                "Terms acceptance required.",
                false,
            )
        };
    }

    let code = match (public_code, problem.status) {
        ("GREP_TARGET_PREPARATION_REQUIRED", _) => target_issues
            .iter()
            .map(issue_code)
            .find(|code| *code != "INDEXING")
            .unwrap_or(
                if target_issues.is_empty() || problem.retryable == Some(false) {
                    "UNRESOLVABLE"
                } else {
                    "INDEXING"
                },
            ),
        (
            "GREP_CURSOR_INVALID"
            | "MULTI_GREP_CURSOR_INVALID"
            | "MULTI_GREP_CURSOR_EXPIRED"
            | "VALIDATION_ERROR"
            | "INVALID_ARGUMENT",
            _,
        ) => "INVALID_ARGUMENT",
        ("GREP_BACKEND_PROTOCOL_ERROR", _) => "PROTOCOL_ERROR",
        (_, 403) => "ACCESS_DENIED",
        (_, 404) => "NOT_FOUND",
        (_, 429) => "RATE_LIMITED",
        (_, 504) => "TIMEOUT",
        _ => "BACKEND_ERROR",
    };
    let retryable = problem.retryable.unwrap_or(
        matches!(code, "INDEXING" | "TIMEOUT" | "RATE_LIMITED")
            || (code == "BACKEND_ERROR" && problem.status >= 500),
    );
    // Retain the legacy error key when both APIs expose the same grep code.
    let key = if public_code.starts_with("GREP_") || public_code.starts_with("MULTI_GREP_") {
        "graphqlCode"
    } else {
        "apiCode"
    };
    let mut details = json!({(key):public_code});
    if let Some(seconds) = problem.retry_after_seconds {
        details["retryAfterSeconds"] = json!(seconds);
    }
    if public_code.contains("CURSOR") && code == "INVALID_ARGUMENT" {
        details["hint"] =
            json!("Restart explicitly without the cursor, using the same targets and controls.");
    }
    if !target_issues.is_empty() {
        details["targetIssues"] = json!(
            target_issues
                .iter()
                .take(MAX_GREP_TARGETS)
                .map(issue_json)
                .collect::<Vec<_>>()
        );
        let hints = target_issues
            .iter()
            .take(MAX_GREP_TARGETS)
            .enumerate()
            .filter_map(|(index, issue)| {
                if index == 0
                    && code != "INDEXING"
                    && public_code == "GREP_TARGET_PREPARATION_REQUIRED"
                {
                    return None;
                }
                let reason = preparation_reason(&issue.details.reason);
                let reason = if reason != issue.details.reason {
                    reason
                } else if code == "INDEXING" {
                    "target is being prepared"
                } else {
                    "target is unavailable"
                };
                let diagnostic = if code == "INDEXING" {
                    reason
                } else if let Some(message) = issue.details.message.as_deref() {
                    if message.is_empty() || problem.detail.contains(message) {
                        return None;
                    }
                    if message.ends_with(&format!("Reason: {}.", issue.details.reason)) {
                        reason
                    } else {
                        message
                    }
                } else {
                    reason
                };
                let target = issue_label(issue)
                    .map(|name| format!("{name}: "))
                    .unwrap_or_default();
                Some(format!("{target}{diagnostic}"))
            })
            .collect::<Vec<_>>();
        if !hints.is_empty() {
            details["hint"] = json!(hints.join("\n"));
        }
    }
    if code == "INDEXING" {
        let wait = match syntax {
            GrepSyntax::Cli => format!("--wait {DEFAULT_WAIT_MS}"),
            GrepSyntax::Mcp => format!("wait_timeout_ms={DEFAULT_WAIT_MS}"),
        };
        details["action"] = json!(format!("Retry this grep with {wait}."));
    }
    ToolError {
        details: Some(details),
        ..ToolError::new(code, problem.detail, retryable)
    }
}

fn issue_code(issue: &GrepPreparationIssue) -> &'static str {
    let details = &issue.details;
    let reason = details.reason.as_str();
    match reason {
        "repository_not_found" | "package_not_found" | "package_source_not_found" => "NOT_FOUND",
        "repository_ref_not_found" | "ref_not_found" => "REF_NOT_FOUND",
        "package_version_not_found"
        | "package_version_unresolved"
        | "package_source_ref_not_found" => "VERSION_NOT_FOUND",
        "repository_ref_ambiguous" | "site_ambiguous" => "INVALID_ARGUMENT",
        "repository_resolution_error" | "repository_unavailable" => "BACKEND_ERROR",
        reason if text::preparing(reason) && details.retryable => "INDEXING",
        reason
            if !reason.trim().is_empty()
                && preparation_reason(reason) == reason
                && details.retryable
                && details
                    .progress_ref
                    .as_ref()
                    .is_some_and(|value| !value.trim().is_empty()) =>
        {
            "INDEXING"
        }
        _ => "UNRESOLVABLE",
    }
}

fn issue_label(issue: &GrepPreparationIssue) -> Option<String> {
    issue.target.clone().or_else(|| {
        issue
            .input_index
            .map(|index| format!("Target {}", index + 1))
    })
}

fn issue_json(issue: &GrepPreparationIssue) -> Value {
    let details = &issue.details;
    let mut fields = serde_json::Map::from_iter([
        ("input_index".into(), json!(issue.input_index)),
        ("target".into(), json!(issue.target)),
        ("reason".into(), json!(details.reason)),
        ("retryable".into(), json!(details.retryable)),
        ("progress_ref".into(), json!(details.progress_ref)),
        ("message".into(), json!(details.message)),
        ("repo_url".into(), json!(details.repo_url)),
        (
            "suggested_refs".into(),
            json_output::refs(details.suggested_refs.as_deref()),
        ),
        (
            "available_refs".into(),
            json_output::refs(details.available_refs.as_deref()),
        ),
        (
            "available_versions".into(),
            json_output::refs(details.available_versions.as_deref()),
        ),
        (
            "suggested_site_targets".into(),
            json!(details.suggested_site_targets),
        ),
    ]);
    fields.retain(|_, value| !value.is_null());
    Value::Object(fields)
}

pub fn format_grep_error(
    error: &ToolError,
    target: Option<&str>,
    options: GrepTextOptions,
) -> String {
    let details = error.details.as_ref().unwrap_or(&Value::Null);
    if error.code == "INDEXING" {
        let issue = details["targetIssues"]
            .as_array()
            .filter(|issues| issues.len() == 1)
            .map(|issues| &issues[0]);
        let label = target.map(str::to_owned).or_else(|| {
            issue.and_then(|issue| {
                issue["target"].as_str().map(str::to_owned).or_else(|| {
                    issue["input_index"]
                        .as_u64()
                        .map(|index| format!("Target {}", index + 1))
                })
            })
        });
        let state = match issue.and_then(|issue| issue["reason"].as_str()) {
            Some("repository_indexing") => "indexing",
            Some(reason) if text::preparing(reason) => "preparing documentation",
            Some(_) => "preparing",
            None if label
                .as_deref()
                .is_some_and(|label| label.starts_with("site:")) =>
            {
                "preparing documentation"
            }
            _ => "indexing",
        };
        let mut lines = vec![
            "No matches available yet.".into(),
            String::new(),
            "Preparing:".into(),
        ];
        text::push_prose(
            &mut lines,
            &format!(
                "  - {} ({state}, no estimate available)",
                label.map_or_else(|| "Source".into(), |target| sanitize(&target))
            ),
            options.width,
        );
        if issue.is_none()
            && let Some(hint) = details["hint"].as_str()
        {
            lines.push(String::new());
            for line in hint.lines() {
                text::push_prose(&mut lines, line, options.width);
            }
        }
        if let Some(action) = details["action"].as_str() {
            lines.extend([String::new(), sanitize(action)]);
        }
        return lines.join("\n");
    }
    match (options.syntax, details["hint"].as_str()) {
        (GrepSyntax::Mcp, Some(hint)) => error.text_with_hint(options.width, hint),
        (GrepSyntax::Cli, Some(hint)) => {
            let output = error.text(options.width, None);
            let hint = hint
                .lines()
                .map(sanitize)
                .collect::<Vec<_>>()
                .join("\n    ");
            format!("{output}\n  hint: {hint}")
        }
        (_, None) => error.text(options.width, None),
    }
}

pub(super) fn preparation_reason(reason: &str) -> &str {
    match reason {
        "repository_indexing" => "repository is being indexed",
        "documentation_publishing" => "documentation is being prepared",
        "no_grep_scopes" => "no searchable source or documentation is available",
        "repository_not_found" => "repository was not found",
        "package_not_found" => "package was not found",
        "package_source_not_found" => "package source was not found",
        "repository_ref_not_found" | "ref_not_found" => "repository ref was not found",
        "package_source_ref_not_found" => "package source ref was not found",
        "package_version_not_found" => "package source ref could not be resolved",
        "package_version_unresolved" => "package version could not be resolved",
        "repository_ref_ambiguous" => "repository ref is ambiguous",
        "repository_legally_blocked" => "repository access is legally blocked",
        "repository_resolution_error" => "repository resolution failed",
        "repository_unavailable" => "repository is unavailable",
        "package_source_unsupported" => "package source is unsupported",
        "package_security_removed" => "package source was removed for security reasons",
        "package_scope_unavailable" => "package source scope is unavailable",
        "package_release_unusable" => "package release is unusable",
        "no_site_pages" => "no searchable documentation pages are available",
        "site_ambiguous" => "documentation site is ambiguous",
        "site_not_indexed" => "documentation site is not indexed",
        "site_no_docs" | "documentation_site_no_docs" => {
            "documentation site has no searchable pages"
        }
        "site_redirected" => "documentation site has moved",
        "site_failed" | "documentation_site_failed" => "documentation site preparation failed",
        "site_v6_required" => "documentation site requires a publication format update",
        "documentation_site_not_admitted" => "documentation site has not been admitted",
        "documentation_source_resolution_required" => "documentation source must be resolved",
        "documentation_site_identity_blocked" => "documentation site identity needs resolution",
        "documentation_discovery" => "documentation sources are being discovered",
        "documentation_unavailable" => "documentation is unavailable",
        "starting_url_pending" => "requested documentation URL is being prepared",
        "starting_url_missed_at_cap" => {
            "requested documentation URL was not reached before the crawl limit"
        }
        "starting_url_absent_from_current_corpus" => {
            "requested documentation URL is absent from the current corpus"
        }
        _ => reason,
    }
}

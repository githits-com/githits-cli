use super::SearchSyntax;
use crate::{
    ToolError,
    error::{source_auth, source_terms, source_transport},
};
use githits_api::SearchError;
use serde_json::json;

pub(super) fn map(error: SearchError, status_request: bool, syntax: SearchSyntax) -> ToolError {
    let problem = match error {
        SearchError::Transport(error) => {
            return source_transport(error, "Malformed response from the search service.");
        }
        SearchError::Problem(problem) => problem,
    };
    if problem.status == 401 {
        return source_auth(
            "GitHits could not accept the authentication token.",
            "server",
        );
    }
    if problem.code == "TERMS_ACCEPTANCE_REQUIRED" {
        return source_terms(&problem, syntax == SearchSyntax::Cli);
    }
    if status_request && problem.status == 404 && problem.code == "NOT_FOUND" {
        return ToolError::new("NOT_FOUND", "Search session not found.", false);
    }
    let code = match (problem.code.as_str(), problem.status) {
        ("REF_NOT_FOUND" | "AMBIGUOUS_REF", _) => "REF_NOT_FOUND",
        ("VERSION_NOT_FOUND", _) => "VERSION_NOT_FOUND",
        (
            "REPOSITORY_NOT_FOUND" | "PACKAGE_NOT_FOUND" | "NO_RELEASED_VERSIONS" | "NOT_FOUND",
            _,
        ) => "NOT_FOUND",
        ("VALIDATION_ERROR" | "INVALID_SESSION_ID" | "UNSUPPORTED_PACKAGE_VARIANTS", _) => {
            "INVALID_ARGUMENT"
        }
        (_, 403) => "ACCESS_DENIED",
        (_, 429) => "RATE_LIMITED",
        (_, 504) => "TIMEOUT",
        _ => "BACKEND_ERROR",
    };
    let retryable = problem
        .retryable
        .unwrap_or(matches!(code, "RATE_LIMITED" | "TIMEOUT"));
    let mut details = json!({});
    if let Some(seconds) = problem.retry_after_seconds {
        details["retryAfterSeconds"] = json!(seconds);
    }
    if let Some(pool) = &problem.pool {
        details["pool"] = json!(pool);
    }
    if let Some(limit) = problem.limit {
        details["limit"] = json!(limit);
    }
    if let Some(resets_at) = &problem.resets_at {
        details["resetsAt"] = json!(resets_at);
    }
    ToolError {
        details: (details != json!({})).then_some(details),
        ..ToolError::new(code, problem.detail, retryable)
    }
}

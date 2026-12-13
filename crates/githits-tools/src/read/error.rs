use super::{DEFAULT_READ_WAIT_MS, ReadSyntax};
use crate::format::shell_quote;
use crate::{
    ToolError,
    error::{source_auth, source_terms, source_transport},
};
use githits_api::ReadError;
use serde_json::json;

pub(super) fn malformed() -> ToolError {
    ToolError::new(
        "PROTOCOL_ERROR",
        "Malformed response from read service.",
        false,
    )
}

pub(super) fn map(
    error: ReadError,
    path: Option<&str>,
    exact_file: bool,
    syntax: ReadSyntax,
) -> ToolError {
    let failure = match error {
        ReadError::Problem(problem) => problem,
        ReadError::Transport(error) => {
            return source_transport(error, "Malformed response from read service.");
        }
    };
    let problem = &failure.common;
    if problem.status == 401 {
        return source_auth(
            "GitHits could not accept the authentication token.",
            "server",
        );
    }
    if problem.code == "TERMS_ACCEPTANCE_REQUIRED" {
        return source_terms(problem, syntax == ReadSyntax::Cli);
    }
    let code = match (problem.code.as_str(), problem.status) {
        ("REPOSITORY_NOT_FOUND", _) => "NOT_FOUND",
        ("FILE_NOT_FOUND", _) => "FILE_NOT_FOUND",
        ("FILE_PATH_EXCLUDED", _) => "FILE_PATH_EXCLUDED",
        ("SOURCE_FILE_INVENTORY_UNKNOWN", _) => "SOURCE_FILE_INVENTORY_UNKNOWN",
        ("VERSION_NOT_FOUND", _) => "VERSION_NOT_FOUND",
        ("REF_NOT_FOUND" | "AMBIGUOUS_REF", _) => "REF_NOT_FOUND",
        ("PACKAGE_INDEXING", _) => "INDEXING",
        ("REF_UNRESOLVABLE", _) => "UNRESOLVABLE",
        ("DOCUMENTATION_SECTION_UNRESOLVED", _) => "DOCUMENTATION_SECTION_UNRESOLVED",
        ("DOCUMENTATION_PAGE_OWNER_CONFLICT", _) => "DOCUMENTATION_PAGE_OWNER_CONFLICT",
        (_, 400 | 422) => "INVALID_ARGUMENT",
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

    let mut details = crate::error::repository_details(&failure, |target| {
        Some(match syntax {
            ReadSyntax::Cli => format!(
                "Retry githits read with {} as the target.",
                shell_quote(target)
            ),
            ReadSyntax::Mcp => format!("Retry read with target={}.", json!(target)),
        })
    });
    if let Some(reason) = failure.exclusion_reason {
        details["exclusionReason"] = json!(reason);
    }
    if let Some(reason) = failure.reason {
        details["reason"] = json!(reason);
    }
    if let Some(seconds) = problem.retry_after_seconds {
        details["retryAfterSeconds"] = json!(seconds);
    }
    if exact_file
        && matches!(
            code,
            "FILE_NOT_FOUND" | "FILE_PATH_EXCLUDED" | "SOURCE_FILE_INVENTORY_UNKNOWN"
        )
    {
        if let Some(path) = path {
            details["filePath"] = json!(path);
        }
        let prefix = path
            .and_then(|path| {
                path.rsplit_once('/')
                    .map(|(prefix, _)| &path[..prefix.len() + 1])
            })
            .unwrap_or("");
        let action = match syntax {
            ReadSyntax::Cli => format!(
                "Use `{}`, then `githits read` a returned file path.",
                list_command(prefix)
            ),
            ReadSyntax::Mcp if prefix.is_empty() => {
                "Use `list` without `paths`, then `read` a returned file path.".into()
            }
            ReadSyntax::Mcp => format!(
                "Use `list` with `paths: {}`, then `read` a returned file path.",
                json!([prefix])
            ),
        };
        details["action"] = json!(action);
    }
    if code == "INDEXING" {
        let wait = match syntax {
            ReadSyntax::Cli => format!("--wait {DEFAULT_READ_WAIT_MS}"),
            ReadSyntax::Mcp => format!("wait_timeout_ms={DEFAULT_READ_WAIT_MS}"),
        };
        details["action"] = json!(format!("Retry this read with {wait}."));
    }
    if matches!(code, "INVALID_ARGUMENT" | "BACKEND_ERROR") {
        details["apiCode"] = json!(problem.code);
    }
    ToolError {
        details: (!details
            .as_object()
            .expect("public error details")
            .is_empty())
        .then_some(details),
        ..ToolError::new(code, failure.common.detail, retryable)
    }
}

pub(super) fn list_command(prefix: &str) -> String {
    if prefix.is_empty() {
        return "githits list <target>".into();
    }
    let terminator = if prefix.starts_with('-') { "-- " } else { "" };
    format!("githits list <target> {terminator}{}", shell_quote(prefix))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_section_and_exclusion_reasons_and_recovers_repository_identity() {
        for (body, key, value) in [
            (
                json!({"code":"DOCUMENTATION_SECTION_UNRESOLVED","reason":"future_reason"}),
                "reason",
                "future_reason",
            ),
            (
                json!({"code":"FILE_PATH_EXCLUDED","exclusion_reason":"generated"}),
                "exclusionReason",
                "generated",
            ),
            (
                json!({"code":"REPOSITORY_NOT_FOUND","repo_url":"https://github.com/example/demo","git_ref":"HEAD"}),
                "requestedRef",
                "HEAD",
            ),
        ] {
            let mut body = body;
            body["detail"] = json!("Unavailable.");
            let error = map(
                ReadError::Problem(serde_json::from_value(body).unwrap()),
                Some("path"),
                true,
                ReadSyntax::Mcp,
            );
            assert_eq!(error.details.unwrap()[key], value);
        }
    }
}

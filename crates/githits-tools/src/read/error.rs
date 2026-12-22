use super::ReadSyntax;
use crate::format::shell_quote;
use crate::{
    ToolError,
    error::{repository_url_validation_action, source_auth, source_terms, source_transport},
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
    if code == "INVALID_ARGUMENT"
        && let Some(action) = repository_url_validation_action(&problem.detail)
    {
        details["action"] = json!(action);
    }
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
        let work = failure.indexing_estimates.as_deref().unwrap_or_default();
        let ms = crate::indexing::wait(work, None).min(60_000);
        if let Some(duration) = work.first().and_then(|row| row.estimate.as_ref()) {
            details["indexingEstimate"] = crate::indexing::compact_duration(duration);
        }
        for (key, rows) in [
            ("availableVersions", failure.available_versions.as_deref()),
            ("availableRefs", failure.available_refs.as_deref()),
            ("suggestedRefs", failure.suggested_refs.as_deref()),
        ] {
            if let Some(rows) = rows {
                if rows.is_empty() {
                    details
                        .as_object_mut()
                        .expect("public error details")
                        .remove(key);
                } else {
                    details[key] = json!(crate::format::source::alternatives(rows));
                }
            }
        }
        if let Some(rows) = failure
            .available_versions
            .as_ref()
            .filter(|v| !v.is_empty())
        {
            details["hint"] = json!(if rows.iter().any(|row| row.version.is_some()) {
                "Choose an indexed package version for immediate results."
            } else {
                "Target the repository at an indexed ref for immediate results."
            });
        }
        let wait = match syntax {
            ReadSyntax::Cli => format!("--wait {ms}"),
            ReadSyntax::Mcp => format!("wait_timeout_ms={ms}"),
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
    fn read_preserves_the_repository_validation_failure_and_next_step() {
        let detail = "Repository target must be a supported public URL.";
        let body = json!({"code":"VALIDATION_ERROR","detail":detail});
        let mut problem: githits_api::RepositoryProblem = serde_json::from_value(body).unwrap();
        problem.common.status = 400;
        let error = map(
            ReadError::from(Box::new(problem)),
            Some("README.md"),
            true,
            ReadSyntax::Cli,
        );
        assert_eq!(error.code, "INVALID_ARGUMENT");
        assert_eq!(error.message, detail);
        assert!(
            error
                .text(60, None)
                .contains("Check the repository's public HTTPS clone URL.")
        );
    }

    #[test]
    fn read_advice_keeps_indexed_refs_and_omits_empty_choices() {
        let mut body = json!({"code":"PACKAGE_INDEXING","detail":"Preparing.","available_versions":[],"available_refs":[{"ref":"main","version":null},{"ref":"v1"}],"suggested_refs":[]});
        for expected in ["refs main, v1", "versions/refs 1.0, refs main, v1"] {
            let error = map(
                ReadError::Problem(serde_json::from_value(body.clone()).unwrap()),
                Some("path"),
                true,
                ReadSyntax::Mcp,
            );
            let details = error.details.as_ref().unwrap();
            assert_eq!(
                details["availableRefs"],
                json!([{"ref":"main"},{"ref":"v1"}])
            );
            assert!(details.get("suggestedRefs").is_none());
            assert_eq!(
                details.get("availableVersions").is_some(),
                expected.starts_with("versions")
            );
            let text = crate::format_read_indexing(&error, "github:owner/repo", 120);
            assert!(
                text.contains(&format!("Indexed alternatives: {expected}")),
                "{text}"
            );
            body["available_versions"] = json!([{"ref":"main"},{"ref":"v1","version":"1.0"}]);
        }
    }

    #[test]
    fn read_advice_uses_selected_choices_and_caps_the_total_wait() {
        let body = json!({"code":"PACKAGE_INDEXING","detail":"Preparing.","available_versions":[{"ref":"main","version":null}],
        "indexing_estimates":[{"kind":"repository","targets":["github:owner/repo"],"estimate":{"lower_seconds":20,"upper_seconds":105,"elapsed_seconds":12}}]});
        let error = map(
            ReadError::Problem(serde_json::from_value(body).unwrap()),
            Some("path"),
            true,
            ReadSyntax::Mcp,
        );
        let details = error.details.as_ref().unwrap();
        assert_eq!(details["availableVersions"], json!([{"ref":"main"}]));
        assert!(details.get("indexingRef").is_none());
        assert_eq!(
            details["action"],
            "Retry this read with wait_timeout_ms=60000."
        );
        let text = crate::format_read_indexing(&error, "github:owner/repo", 120);
        for expected in [
            "estimated total: 20-105s, elapsed: 12s",
            "versions/refs main",
            "Target the repository at an indexed ref",
        ] {
            assert!(text.contains(expected), "{text}");
        }
    }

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

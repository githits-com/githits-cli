use super::SearchSyntax;
use crate::{
    ToolError,
    error::{repository_url_validation_action, source_auth, source_terms, source_transport},
};
use githits_api::SearchError;
use serde_json::json;

pub(super) fn map(error: SearchError, status_request: bool, syntax: SearchSyntax) -> ToolError {
    let failure = match error {
        SearchError::Transport(error) => {
            return source_transport(error, "Malformed response from the search service.");
        }
        SearchError::Problem(problem) => problem,
    };
    let problem = &failure.common;
    if problem.status == 401 {
        return source_auth(
            "GitHits could not accept the authentication token.",
            "server",
        );
    }
    if problem.code == "TERMS_ACCEPTANCE_REQUIRED" {
        return source_terms(problem, syntax == SearchSyntax::Cli);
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
    let mut details = crate::error::repository_details(&failure, |target| {
        (!status_request).then(|| match syntax {
            SearchSyntax::Cli => format!(
                "Retry githits search replacing the missing target with --in {}.",
                crate::format::shell_quote(target)
            ),
            SearchSyntax::Mcp => format!(
                "Retry search replacing the missing entry in targets with {}.",
                json!(target)
            ),
        })
    });
    if code == "INVALID_ARGUMENT"
        && let Some(action) = repository_url_validation_action(&problem.detail)
    {
        details["action"] = json!(action);
    }
    if matches!(code, "BACKEND_ERROR" | "RATE_LIMITED" | "TIMEOUT") {
        details["graphqlCode"] = json!(problem.code);
        details["status"] = json!(problem.status);
    }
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
        ..ToolError::new(code, failure.common.detail, retryable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use githits_api::RepositoryProblem;

    fn problem(status: u16, body: serde_json::Value) -> SearchError {
        let mut problem: RepositoryProblem = serde_json::from_value(body).unwrap();
        problem.common.status = status;
        problem.common.retry_after_seconds = (status == 429).then_some(15);
        Box::new(problem).into()
    }

    #[test]
    fn search_keeps_repository_url_validation_and_recovery() {
        let detail = "targets[0].repo_url: must be a credential-free supported repository root URL without query, fragment or unsafe path segments.";
        let error = map(
            problem(400, json!({"code":"VALIDATION_ERROR","detail":detail})),
            false,
            SearchSyntax::Cli,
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
    fn preserves_supplied_alternatives_and_suggests_only_a_returned_ref() {
        for syntax in [SearchSyntax::Cli, SearchSyntax::Mcp] {
            let error = map(
                problem(
                    404,
                    json!({"code":"REF_NOT_FOUND","detail":"Missing.","git_ref":"bad","repo_url":"https://gitlab.com/group/name","available_refs":[{"ref":"dev","version":null}],"suggested_refs":[]}),
                ),
                false,
                syntax,
            );
            let details = error.details.unwrap();
            assert_eq!(
                details["availableRefs"],
                json!([{"ref":"dev","version":null}])
            );
            assert_eq!(details["suggestedRefs"], json!([]));
            let action = details["action"].as_str().unwrap();
            assert!(action.contains("https://gitlab.com/group/name@dev"));
            assert_eq!(action.contains("--in"), syntax == SearchSyntax::Cli);
        }
    }
    #[test]
    fn search_ref_retry_preserves_literal_at_in_repository_path() {
        let error = map(
            problem(
                404,
                json!({
                    "code": "REF_NOT_FOUND",
                    "detail": "Missing.",
                    "repo_url": "https://git.example.org/team/project@archive",
                    "available_refs": [{"ref": "main"}]
                }),
            ),
            false,
            SearchSyntax::Cli,
        );
        let details = error.details.unwrap();
        assert_eq!(
            details["repoUrl"],
            "https://git.example.org/team/project@archive"
        );
        assert!(
            details["action"]
                .as_str()
                .unwrap()
                .contains("https://git.example.org/team/project%40archive@main")
        );
    }

    #[test]
    fn distinguishes_poll_not_found_from_other_lookup_failures() {
        for (source_code, status_request, expected_code, expected_message) in [
            ("NOT_FOUND", true, "NOT_FOUND", "Search session not found."),
            ("NOT_FOUND", false, "NOT_FOUND", "Lookup failed."),
            ("REPOSITORY_NOT_FOUND", false, "NOT_FOUND", "Lookup failed."),
            ("REF_NOT_FOUND", false, "REF_NOT_FOUND", "Lookup failed."),
            ("AMBIGUOUS_REF", false, "REF_NOT_FOUND", "Lookup failed."),
        ] {
            let error = map(
                problem(404, json!({"code":source_code,"detail":"Lookup failed."})),
                status_request,
                SearchSyntax::Mcp,
            );
            assert_eq!(
                (error.code, error.message.as_str(), error.retryable),
                (expected_code, expected_message, false)
            );
            assert_eq!(
                error.details,
                (source_code == "AMBIGUOUS_REF").then(|| json!({"apiCode":"AMBIGUOUS_REF"}))
            );
        }
    }

    #[test]
    fn retains_public_diagnostics_for_generic_backend_failures_and_timeouts() {
        for (status, source_code, expected_code, retryable) in [
            (500, "INTERNAL_ERROR", "BACKEND_ERROR", false),
            (504, "TIMEOUT", "TIMEOUT", true),
        ] {
            let error = map(
                problem(
                    status,
                    json!({"code":source_code,"detail":"Source failure."}),
                ),
                false,
                SearchSyntax::Mcp,
            );
            assert_eq!((error.code, error.retryable), (expected_code, retryable));
            assert_eq!(
                error.details,
                Some(json!({"graphqlCode":source_code,"status":status}))
            );
        }
    }

    #[test]
    fn maps_public_rate_limits_auth_and_terms_without_inventing_recovery() {
        let error = map(
            problem(
                429,
                json!({"code":"RATE_LIMITED","detail":"Try later.","pool":"search","limit":500,"resets_at":"2026-01-02T03:04:05Z"}),
            ),
            false,
            SearchSyntax::Mcp,
        );
        assert_eq!((error.code, error.retryable), ("RATE_LIMITED", true));
        assert_eq!(
            error.details,
            Some(
                json!({"graphqlCode":"RATE_LIMITED","status":429,"retryAfterSeconds":15,"pool":"search","limit":500,"resetsAt":"2026-01-02T03:04:05Z"})
            )
        );
        let error = map(
            problem(
                401,
                json!({"code":"UNAUTHENTICATED","detail":"Authentication failed."}),
            ),
            false,
            SearchSyntax::Mcp,
        );
        assert_eq!((error.code, error.retryable), ("AUTH_REQUIRED", false));
        assert_eq!(error.details, Some(json!({"authSource":"server"})));
        for syntax in [SearchSyntax::Cli, SearchSyntax::Mcp] {
            let error = map(
                problem(
                    403,
                    json!({"code":"TERMS_ACCEPTANCE_REQUIRED","detail":"Terms required.","terms_url":"https://example.test/terms","acceptance_url":"https://example.test/account"}),
                ),
                false,
                syntax,
            );
            assert_eq!(
                (error.code, error.retryable),
                ("TERMS_ACCEPTANCE_REQUIRED", false)
            );
            let details = error.details.unwrap();
            assert_eq!(details["termsUrl"], "https://example.test/terms");
            assert_eq!(details["acceptanceUrl"], "https://example.test/account");
            assert_eq!(details.get("action").is_some(), syntax == SearchSyntax::Cli);
        }
    }
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    #[test]
    fn corrections_precede_inventory_and_poll_errors_have_no_operand() {
        for status in [true, false] {
            let mut problem:githits_api::RepositoryProblem=serde_json::from_value(json!({"code":"REF_NOT_FOUND","detail":"Missing ref.","repo_url":"https://github.com/x/y","git_ref":"bad","available_refs":[{"ref":"main"}],"suggested_refs":[{"ref":"v2"}]})).unwrap();
            problem.common.status = 404;
            let details = map(
                SearchError::Problem(Box::new(problem)),
                status,
                SearchSyntax::Cli,
            )
            .details
            .unwrap();
            assert_eq!(details["suggestedRefs"][0]["ref"], "v2");
            if status {
                assert!(details.get("action").is_none());
            } else {
                assert!(details["action"].as_str().unwrap().contains("@v2"));
            }
        }
    }
    #[test]
    fn malformed_optional_inventory_keeps_the_message_and_valid_sibling() {
        let problem:githits_api::RepositoryProblem=serde_json::from_value(json!({"code":"REF_NOT_FOUND","detail":"Missing ref.","repo_url":"https://github.com/x/y","available_refs":[42],"suggested_refs":[{"ref":"v2"}]})).unwrap();
        assert_eq!(problem.common.detail, "Missing ref.");
        assert!(problem.available_refs.is_none());
        assert_eq!(problem.suggested_refs.unwrap()[0].r#ref, "v2");
    }
}

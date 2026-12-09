use super::Syntax;
use crate::{
    ToolError,
    error::{source_auth, source_terms, source_transport},
};
use githits_api::{CodeDiffError, CodeDiffRefAlternative, CodeDiffSide};
use serde_json::{Value, json};

pub(super) fn map(error: CodeDiffError, syntax: Syntax) -> ToolError {
    let problem = match error {
        CodeDiffError::Transport(error) => {
            return source_transport(error, "Malformed response from code navigation service.");
        }
        CodeDiffError::Problem(problem) => problem,
    };
    let common = &problem.common;
    if common.status == 401 {
        return source_auth(
            "GitHits could not accept the authentication token.",
            "server",
        );
    }
    if common.code == "TERMS_ACCEPTANCE_REQUIRED" {
        return source_terms(common, syntax == Syntax::Cli);
    }
    let code = match (common.code.as_str(), common.status) {
        ("RAW_DIFF_UNAVAILABLE", _) => "RAW_DIFF_UNAVAILABLE",
        ("VALIDATION_ERROR" | "INVALID_SESSION_ID", _) => "INVALID_ARGUMENT",
        ("VERSION_NOT_FOUND", _) => "VERSION_NOT_FOUND",
        ("REF_NOT_FOUND" | "AMBIGUOUS_REF", _) => "REF_NOT_FOUND",
        ("REPOSITORY_NOT_FOUND" | "PACKAGE_NOT_FOUND" | "NOT_FOUND", _) => "NOT_FOUND",
        ("RATE_LIMITED", _) | (_, 429) => "RATE_LIMITED",
        ("TIMEOUT", _) | (_, 504) => "TIMEOUT",
        (_, 403) => "ACCESS_DENIED",
        _ => "BACKEND_ERROR",
    };
    let mut details = json!({});
    if let Some(side) = problem.side {
        details["side"] = json!(side);
    }
    if let Some(registry) = &problem.registry {
        details["registry"] = json!(registry);
    }
    if let Some(repo_url) = &problem.repo_url {
        details["repoUrl"] = json!(repo_url);
    }
    if let Some(git_ref) = &problem.git_ref {
        details["gitRef"] = json!(git_ref);
    }
    if let Some(versions) = &problem.published_versions {
        details["publishedVersions"] = json!(versions);
    }
    if let Some(truncated) = problem.published_versions_truncated {
        details["publishedVersionsTruncated"] = json!(truncated);
    }
    if let Some(kinds) = &problem.ref_kinds {
        details["refKinds"] = json!(kinds);
    }
    if let Some(stage) = &problem.stage {
        details["stage"] = json!(stage);
    }
    if let Some(limit) = &problem.limit_kind {
        details["limitKind"] = json!(limit);
    }
    if let Some(seconds) = common.retry_after_seconds {
        details["retryAfterSeconds"] = json!(seconds);
    }
    if let Some(milliseconds) = problem.retry_after_ms {
        details["retryAfterMs"] = json!(milliseconds);
    }
    if let Some(pool) = &common.pool {
        details["pool"] = json!(pool);
    }
    if let Some(limit) = common.limit {
        details["limit"] = json!(limit);
    }
    if let Some(resets_at) = &common.resets_at {
        details["resetsAt"] = json!(resets_at);
    }
    for (field, values) in [
        ("availableVersions", problem.available_versions.as_deref()),
        ("availableRefs", problem.available_refs.as_deref()),
        ("suggestedRefs", problem.suggested_refs.as_deref()),
    ] {
        if let Some(values) = values {
            details[field] = Value::Array(values.iter().map(alternative).collect());
        }
    }
    ToolError {
        details: (details != json!({})).then_some(details),
        ..ToolError::new(
            code,
            common.detail.clone(),
            common
                .retryable
                .unwrap_or(matches!(code, "RATE_LIMITED" | "TIMEOUT")),
        )
    }
}

fn alternative(alternative: &CodeDiffRefAlternative) -> Value {
    let mut item = json!({"ref": alternative.r#ref});
    if let Some(version) = &alternative.version {
        item["version"] = json!(version);
    }
    item
}

/// A producer-supplied replacement for only one side of the original comparison.
pub struct CodeDiffRetry<'a> {
    pub side: CodeDiffSide,
    pub replacement: &'a str,
}

pub fn code_diff_retry(error: &ToolError) -> Option<CodeDiffRetry<'_>> {
    let details = error.details.as_ref()?;
    let side = match details["side"].as_str()? {
        "from" => CodeDiffSide::From,
        "to" => CodeDiffSide::To,
        _ => return None,
    };
    let list = |name| {
        details[name]
            .as_array()
            .filter(|entries| !entries.is_empty())
    };
    let replacement = match error.code {
        "VERSION_NOT_FOUND" => {
            if details["repoUrl"].as_str().is_some() && list("suggestedRefs").is_some() {
                return None;
            }
            list("availableVersions")
                .and_then(|rows| {
                    rows.iter()
                        .filter_map(|row| row["version"].as_str())
                        .find(|value| !value.is_empty())
                })
                .or_else(|| list("publishedVersions")?.first()?.as_str())?
        }
        "REF_NOT_FOUND" => {
            if list("refKinds").is_some() {
                return None;
            }
            list("suggestedRefs")
                .or_else(|| list("availableRefs"))
                .or_else(|| list("availableVersions"))?
                .first()?["ref"]
                .as_str()?
        }
        _ => return None,
    };
    if replacement.is_empty() || replacement.contains('\0') {
        return None;
    }
    Some(CodeDiffRetry { side, replacement })
}

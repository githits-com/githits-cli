use super::Syntax;
use crate::{
    ToolError,
    error::{repository_url_validation_action, source_auth, source_terms, source_transport},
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
        ("VALIDATION_ERROR", _) => "INVALID_ARGUMENT",
        ("VERSION_NOT_FOUND", _) => "VERSION_NOT_FOUND",
        ("REF_NOT_FOUND" | "AMBIGUOUS_REF", _) => "REF_NOT_FOUND",
        ("REPOSITORY_NOT_FOUND" | "PACKAGE_NOT_FOUND" | "NOT_FOUND", _) => "NOT_FOUND",
        ("RATE_LIMITED", _) | (_, 429) => "RATE_LIMITED",
        ("TIMEOUT", _) | (_, 504) => "TIMEOUT",
        (_, 403) => "ACCESS_DENIED",
        _ => "BACKEND_ERROR",
    };
    let mut details = json!({});
    if code == "INVALID_ARGUMENT"
        && let Some(action) = repository_url_validation_action(&common.detail)
    {
        details["action"] = json!(action);
    }
    if let (Some(from), Some(to)) = (&problem.from_resolution, &problem.to_resolution) {
        // Partial errors preserve the service enums. Successful diff JSON uses
        // the lower-case presentation vocabulary instead.
        let side = |r: &githits_api::CodeDiffResolution| {
            let mut v = super::project::resolution(r);
            v["refKind"] = json!(r.ref_kind.to_ascii_uppercase());
            if let Some(source) = &r.version_source {
                v["versionSource"] = json!(source.to_ascii_uppercase());
            }
            v
        };
        let mut pair = json!({"from":side(from),"to":side(to)});
        if let Some(package) = &problem.package {
            pair["package"] = json!({"registry":package.registry.to_ascii_uppercase(),"name":package.name,"repoUrl":package.repo_url});
        }
        details["codeDiffResolution"] = pair;
    }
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

impl CodeDiffRetry<'_> {
    /// Replace the failed endpoint in the original range and keep the other operands intact.
    pub fn cli_action(&self, original: &[String], range: &str) -> Option<String> {
        let (from, to) = range.split_once("..")?;
        let updated = match self.side {
            CodeDiffSide::From => format!("{}..{to}", self.replacement),
            CodeDiffSide::To => format!("{from}..{}", self.replacement),
        };
        let separator = original
            .iter()
            .position(|arg| arg == "--")
            .unwrap_or(original.len());
        let positional = original[..separator].iter().rposition(|arg| arg == range)?;
        if updated == range {
            return None;
        }
        let args = original
            .iter()
            .enumerate()
            .map(|(index, arg)| {
                let arg = if index == positional { &updated } else { arg };
                if !arg.is_empty()
                    && arg
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"_:@%+=,./-".contains(&byte))
                {
                    arg.clone()
                } else {
                    crate::format::shell_quote(arg)
                }
            })
            .collect::<Vec<_>>()
            .join(" ");
        Some(format!("Try: githits {args}"))
    }
}

pub fn code_diff_retry(error: &ToolError) -> Option<CodeDiffRetry<'_>> {
    let details = error.details.as_ref()?;
    let side = match details["side"].as_str()? {
        "from" => CodeDiffSide::From,
        "to" => CodeDiffSide::To,
        _ => return None,
    };
    let replacement = suggestions(error, details).into_iter().next()?;
    if replacement.is_empty() || replacement.contains('\0') {
        return None;
    }
    Some(CodeDiffRetry { side, replacement })
}

fn entries<'a>(details: &'a Value, key: &str) -> &'a [Value] {
    details[key]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn strings<'a>(details: &'a Value, key: &str) -> Vec<&'a str> {
    entries(details, key)
        .iter()
        .filter_map(Value::as_str)
        .collect()
}

fn suggestions<'a>(error: &ToolError, details: &'a Value) -> Vec<&'a str> {
    match error.code {
        "VERSION_NOT_FOUND" => {
            if details["repoUrl"].as_str().is_some()
                && !entries(details, "suggestedRefs").is_empty()
            {
                return Vec::new();
            }
            let versions: Vec<_> = entries(details, "availableVersions")
                .iter()
                .filter_map(|row| row["version"].as_str())
                .filter(|value| !value.is_empty())
                .collect();
            if versions.is_empty() {
                strings(details, "publishedVersions")
            } else {
                versions
            }
        }
        "REF_NOT_FOUND" if entries(details, "refKinds").is_empty() => {
            ["suggestedRefs", "availableRefs", "availableVersions"]
                .into_iter()
                .map(|key| entries(details, key))
                .find(|values| !values.is_empty())
                .unwrap_or_default()
                .iter()
                .filter_map(|row| row["ref"].as_str())
                .collect()
        }
        _ => Vec::new(),
    }
}

// Compare the complete list before wrapping or truncating. A version prefix is not a match.
fn lists_alternatives(message: &str, choices: &[&str]) -> bool {
    let list = format!(": {}", choices.join(", "));
    message
        .split(". ")
        .any(|sentence| sentence.trim_end_matches('.').ends_with(&list))
}

/// Human output for CodeDiff comparison errors, including the failed side and retry when supplied.
pub fn format_code_diff_error(error: &ToolError, cli: bool, width: usize) -> String {
    use crate::format::{sanitize, wrap};

    let details = error.details.as_ref().unwrap_or(&Value::Null);
    let action = details["action"].as_str();
    let side = details["side"].as_str();
    let stage = details["stage"].as_str();
    let limit = details["limitKind"].as_str();
    let lookup = matches!(error.code, "REF_NOT_FOUND" | "VERSION_NOT_FOUND");
    let truncated = details["publishedVersionsTruncated"]
        .as_bool()
        .unwrap_or_default();
    let ref_kinds = strings(details, "refKinds");
    let versions = entries(details, "availableVersions");
    let available_refs = entries(details, "availableRefs");
    let mut rows = vec![error.message.clone()];
    if lookup {
        let suggestions = suggestions(error, details);
        let identity = if error.code == "REF_NOT_FOUND" && !suggestions.is_empty() {
            details["repoUrl"]
                .as_str()
                .zip(details["gitRef"].as_str())
                .map(|(repo, reference)| format!("Repository {repo} has no ref {reference}."))
        } else {
            None
        };
        if let Some(identity) = identity {
            rows[0] = identity;
            if suggestions.len() > 1 || action.is_none() {
                rows.push(format!(
                    "Did you mean {}?",
                    recovery_list(&suggestions, 5, truncated)
                ));
            }
        } else if (side.is_some() || stage.is_some())
            && !error.message.to_ascii_lowercase().contains("did you mean")
        {
            let retry_choice = suggestions.first().copied();
            let (label, choices, truncated) = if error.code == "REF_NOT_FOUND" {
                ("Available refs", suggestions, truncated)
            } else if !versions.is_empty() {
                (
                    "Available versions/refs",
                    versions
                        .iter()
                        .filter_map(|entry| {
                            entry["version"]
                                .as_str()
                                .filter(|v| !v.is_empty())
                                .or_else(|| entry["ref"].as_str())
                        })
                        .collect(),
                    false,
                )
            } else {
                ("Published versions", suggestions, truncated)
            };
            if !choices.is_empty()
                && !(choices.len() == 1
                    && choices.first().copied() == retry_choice
                    && action.is_some())
                && !lists_alternatives(&error.message, &choices)
            {
                rows.push(format!(
                    "{label}: {}",
                    recovery_list(&choices, 5, truncated)
                ));
            }
        }
    } else if !cli {
        let formatted_versions: Vec<_> = versions
            .iter()
            .filter_map(|entry| {
                let reference = entry["ref"].as_str()?;
                let version = entry["version"].as_str();
                Some(version.map_or_else(
                    || reference.to_owned(),
                    |version| format!("{version} (ref: {reference})"),
                ))
            })
            .collect();
        let refs: Vec<_> = available_refs
            .iter()
            .filter_map(|entry| entry["ref"].as_str())
            .collect();
        let published = strings(details, "publishedVersions");
        if !versions.is_empty() || !refs.is_empty() || !published.is_empty() {
            rows.push(String::new());
        }
        if !formatted_versions.is_empty() {
            rows.push(format!(
                "Available versions/refs: {}",
                recovery_list(&formatted_versions, 5, false)
            ));
        }
        if !refs.is_empty() {
            rows.push(format!(
                "Available refs: {}",
                recovery_list(&refs, 5, false)
            ));
        }
        if !published.is_empty() {
            rows.push(format!("Published versions: {}", published.join(", ")));
        }
    }
    if !cli || lookup {
        if !ref_kinds.is_empty() {
            rows.push(format!("Matching ref types: {}", ref_kinds.join(", ")));
        }
        if let Some(side) = side {
            rows.push(format!("Comparison side: {side}"));
        }
    }
    if lookup {
        if let Some(stage) = stage {
            rows.push(format!("Stage: {stage}"));
        }
        if let Some(limit) = limit {
            rows.push(format!("Limit: {limit}"));
        }
    }
    let pair = &details["codeDiffResolution"];
    if let (Some(from), Some(to)) = (
        pair["from"]["commitSha"].as_str(),
        pair["to"]["commitSha"].as_str(),
    ) {
        rows.push(format!("Compared commits: {from} -> {to}"));
    }
    let timing = if error.code == "RATE_LIMITED" && error.retryable {
        details["retryAfterSeconds"].as_u64().or_else(|| {
            details["retryAfterMs"]
                .as_u64()
                .map(|delay| delay.div_ceil(1000))
        })
    } else {
        None
    };
    if let Some(seconds) = timing {
        let advice = match seconds {
            0 => "Try again now.".to_owned(),
            1 => "Try again in 1 second.".to_owned(),
            _ => format!("Try again in {seconds} seconds."),
        };
        if !rows[0].contains(&advice) {
            let message = rows[0]
                .strip_suffix("; retry after the limit resets.")
                .map_or_else(|| rows[0].clone(), |message| format!("{message}."));
            let punctuation = if message.ends_with(['.', '!', '?']) {
                ""
            } else {
                "."
            };
            rows[0] = format!("{message}{punctuation} {advice}");
        }
    }
    let already_advised = rows.iter().any(|row| {
        let lower = row.to_ascii_lowercase();
        lower.contains("try again")
            || lower
                .split(|ch: char| !ch.is_ascii_alphanumeric())
                .any(|word| word == "retry")
    });
    let mut output: Vec<_> = rows
        .iter()
        .flat_map(|line| {
            line.split('\n').map(|line| {
                if cli && !lookup {
                    sanitize(line)
                } else {
                    wrap(line, width, false)
                }
            })
        })
        .collect();
    if let Some(action) = action {
        if lookup || (!cli && !rows.iter().any(|line| line.contains(action))) {
            output.push(String::new());
            output.extend(action.split('\n').map(sanitize));
        }
    } else if !lookup && error.retryable && timing.is_none() && !already_advised {
        if cli {
            if let Some(advice) = match error.code {
                "TIMEOUT" => Some(" Try again."),
                "RATE_LIMITED" => Some(" Try again shortly."),
                _ => None,
            } {
                output[0].push_str(advice);
            }
        } else {
            output.extend([String::new(), "Try again.".into()]);
        }
    }
    if cli && !lookup {
        for (label, value) in [("side", side), ("stage", stage), ("limit", limit)] {
            if let Some(value) = value {
                output.push(format!("  {label}: {}", sanitize(value)));
            }
        }
        let published = strings(details, "publishedVersions");
        if !published.is_empty() {
            output.push(format!(
                "  published versions: {}",
                recovery_list(&published, 8, truncated)
            ));
        }
        if !versions.is_empty() {
            let available: Vec<_> = versions
                .iter()
                .filter_map(|entry| {
                    let reference = entry["ref"].as_str()?;
                    Some(entry["version"].as_str().map_or_else(
                        || format!("ref: {reference}"),
                        |version| format!("{version} (ref: {reference})"),
                    ))
                })
                .collect();
            output.push(format!(
                "  available versions: {}",
                recovery_list(&available, 8, false)
            ));
        }
        for (field, label) in [
            ("availableRefs", "available refs"),
            ("suggestedRefs", "suggested refs"),
        ] {
            let refs: Vec<_> = entries(details, field)
                .iter()
                .filter_map(|entry| entry["version"].as_str().or_else(|| entry["ref"].as_str()))
                .collect();
            if !refs.is_empty() {
                output.push(format!("  {label}: {}", recovery_list(&refs, 8, false)));
            }
        }
    }
    output.join("\n")
}

fn recovery_list(values: &[impl AsRef<str>], limit: usize, truncated: bool) -> String {
    let omitted = values.len().saturating_sub(limit);
    let suffix = match (truncated, omitted) {
        (true, 0) => " (+more)".into(),
        (true, omitted) => format!(" (+{omitted}+ more)"),
        (false, 0) => String::new(),
        (false, omitted) => format!(" (+{omitted} more)"),
    };
    let shown = values
        .iter()
        .take(limit)
        .map(|value| crate::format::sanitize(value.as_ref()))
        .collect::<Vec<_>>()
        .join(", ");
    format!("{shown}{suffix}")
}

use crate::{ApiError, Target, format};
use githits_api::PublicProblem;
use regex::Regex;
use serde::Serialize;
use serde_json::{Value, json};
use std::{fmt, sync::LazyLock};

/// The backend reports repository URL validation under its generic validation code.
pub(crate) fn repository_url_validation_action(message: &str) -> Option<&'static str> {
    let unsupported_url = matches!(
        message,
        "Repository target must be a supported public URL."
            | "Repository URL must be a supported public URL."
    ) || message.ends_with(": must be a credential-free supported repository root URL without query, fragment or unsafe path segments.");
    unsupported_url.then_some(
        "Check the repository's public HTTPS clone URL.\nIf it is correct, contact support@githits.com.",
    )
}

/// A tool failure shared by CLI and MCP adapters. Hosts supply local
/// authentication and command-specific recovery instructions.
#[derive(Clone, Debug, Serialize)]
pub struct ToolError {
    #[serde(rename = "error")]
    pub message: String,
    pub code: &'static str,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

impl ToolError {
    pub fn new(code: &'static str, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            message: message.into(),
            code,
            retryable,
            details: None,
        }
    }

    fn missing_sign_in(message: String, action: String) -> Self {
        Self {
            details: Some(json!({"authSource": "local", "action": action})),
            ..Self::new("AUTH_REQUIRED", message, false)
        }
    }

    fn refresh_protocol(message: String, action: String) -> Self {
        Self {
            details: Some(json!({"action": action})),
            ..Self::new("PROTOCOL_ERROR", message, false)
        }
    }

    fn retryable_timeout(message: String, timeout_ms: Option<u64>) -> Self {
        Self {
            details: timeout_ms.map(|ms| json!({"timeoutMs": ms})),
            ..Self::new("TIMEOUT", message, true)
        }
    }

    /// Keep the service-specific rate-limit message and optional retry window.
    pub fn rate_limited(message: impl Into<String>, retry_after_seconds: Option<u64>) -> Self {
        let mut details = json!({"status":429});
        if let Some(seconds) = retry_after_seconds {
            details["retryAfterSeconds"] = json!(seconds);
        }
        Self {
            details: Some(details),
            ..Self::new("RATE_LIMITED", message, true)
        }
    }

    pub fn json(&self) -> String {
        serde_json::to_string(self).expect("serializable tool error")
    }

    /// Does this failure belong to the requested package rather than to the whole call?
    pub fn is_lookup_error(&self) -> bool {
        matches!(self.code, "NOT_FOUND" | "VERSION_NOT_FOUND")
            || self.details.as_ref().is_some_and(|details| {
                matches!(
                    details["graphqlCode"].as_str(),
                    Some("NO_CURRENT_RELEASE" | "UPSTREAM_ERROR")
                )
            })
    }

    /// Add a host-formatted retry command for the first available release.
    pub fn with_version_retry(mut self, action: impl FnOnce(&str) -> String) -> Self {
        let replacement = self.details.as_ref().and_then(|details| {
            let package = details.get("package")?.as_str()?.trim();
            let requested = details.get("requestedVersion")?.as_str()?.trim();
            if self.code != "VERSION_NOT_FOUND" || package.is_empty() || requested.is_empty() {
                return None;
            }
            let latest = details
                .get("latestVersion")
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty() && !value.contains('\0'));
            let version = self
                .version_details()
                .and_then(|(_, _, versions)| versions.first().copied())
                .or(latest)?;
            Some(format!("{package}@{version}"))
        });
        if let (Some(replacement), Some(details)) = (replacement, &mut self.details)
            && details.get("action").is_none()
        {
            details["action"] = json!(action(&replacement));
        }
        self
    }

    /// Render shared terminal and MCP error text. A host may supply recovery
    /// instructions, kept on their own lines so commands can be copied.
    pub fn text(&self, width: usize, recovery: Option<&str>) -> String {
        self.render_text(width, recovery, None)
    }

    pub(crate) fn text_with_hint(&self, width: usize, hint: &str) -> String {
        self.render_text(width, None, Some(hint))
    }

    fn render_text(&self, width: usize, recovery: Option<&str>, hint: Option<&str>) -> String {
        let width = if width == 0 { 80 } else { width.min(80) };
        let retry_seconds = self
            .details
            .as_ref()
            .and_then(|details| details.get("retryAfterSeconds"))
            .and_then(Value::as_u64);
        // Host recovery is prose with standalone commands. Structured tool actions
        // can be complete shell invocations or MCP arguments and must stay intact.
        let host_recovery = recovery.is_some();
        let recovery = recovery.or_else(|| self.details.as_ref()?.get("action")?.as_str());
        let lookup = self
            .version_details()
            .map(|(package, requested, suggestions)| {
                (
                    format!("Version not found: {package}@{requested}."),
                    suggestions,
                )
            })
            .or_else(|| {
                let (repo, requested, suggestions) = self.ref_details()?;
                Some((
                    format!("Repository {repo} has no ref {requested}."),
                    suggestions,
                ))
            });
        let mut lines = if let Some((message, suggestions)) = lookup {
            let mut lines = vec![message];
            if suggestions.len() > 1 || recovery.is_none() {
                let shown = suggestions.len().min(5);
                let mut summary = suggestions[..shown].join(", ");
                if suggestions.len() > shown {
                    summary.push_str(&format!(" (+{} more)", suggestions.len() - shown));
                }
                lines.push(format!("Did you mean {summary}?"));
            }
            lines
        } else {
            vec![self.message.clone()]
        };
        if self.retryable
            && let Some(seconds) = retry_seconds
        {
            let timing = match seconds {
                0 => "Try again now.".into(),
                1 => "Try again in 1 second.".into(),
                _ => format!("Try again in {seconds} seconds."),
            };
            lines[0].push(' ');
            lines[0].push_str(&timing);
        }
        if let Some(hint) = hint
            && !hint.is_empty()
            && recovery != Some(hint)
            && !lines.join("\n").contains(hint)
        {
            lines.push(String::new());
            lines.extend(hint.lines().map(str::to_owned));
        }
        let mut text = lines
            .iter()
            .map(|line| format::wrap(line, width, false))
            .collect::<Vec<_>>()
            .join("\n");
        if let Some(recovery) =
            recovery.filter(|&action| !lines.iter().any(|line| line.contains(action)))
        {
            text.push_str("\n\n");
            if host_recovery {
                text.push_str(&format::wrap_terminal_prose(recovery, width));
            } else {
                text.push_str(
                    &recovery
                        .lines()
                        .map(format::sanitize)
                        .collect::<Vec<_>>()
                        .join("\n"),
                );
            }
        } else if recovery.is_none()
            && self.retryable
            && retry_seconds.is_none()
            && !lines.iter().any(|line| has_retry_guidance(line))
        {
            text.push_str("\n\nTry again.");
        }
        text
    }

    /// The caller can replay only an operand that identifies the failed repository and ref.
    pub fn corrected_ref_target(&self, operand: &str) -> Option<String> {
        let (repo, requested, suggestions) = self.ref_details()?;
        let operand = operand.trim();
        let (base, fragment) = operand.split_at(operand.find('#').unwrap_or(operand.len()));
        let parsed = crate::repository_target::parse_repository_target(base)?.ok()?;
        if parsed.url != repo
            || parsed.git_ref.as_deref() != Some(requested)
            || suggestions[0].contains('#')
        {
            return None;
        }
        Some(format!(
            "{}{}{fragment}",
            base.strip_suffix(requested)?,
            suggestions[0]
        ))
    }

    fn ref_details(&self) -> Option<(&str, &str, Vec<&str>)> {
        if self.code != "REF_NOT_FOUND" {
            return None;
        }
        let d = self.details.as_ref()?;
        if d["apiCode"] == "AMBIGUOUS_REF" {
            return None;
        }
        let repo = d["repoUrl"].as_str()?;
        let requested = d["requestedRef"].as_str()?;
        let refs = ["suggestedRefs", "availableRefs"]
            .into_iter()
            .filter_map(|key| d[key].as_array())
            .find(|items| !items.is_empty())?;
        let names = refs
            .iter()
            .filter_map(|entry| entry["ref"].as_str())
            .filter(|name| !name.is_empty() && !name.contains('\0'))
            .collect::<Vec<_>>();
        (!names.is_empty() && !repo.is_empty() && !requested.is_empty())
            .then_some((repo, requested, names))
    }

    fn version_details(&self) -> Option<(&str, &str, Vec<&str>)> {
        if self.code != "VERSION_NOT_FOUND" {
            return None;
        }
        let details = self.details.as_ref()?;
        let package = details.get("package")?.as_str()?.trim();
        let version = details.get("requestedVersion")?.as_str()?.trim();
        let suggestions: Vec<_> = details
            .get("availablePackageVersions")?
            .as_array()?
            .iter()
            .filter_map(Value::as_str)
            .filter(|value| !value.is_empty() && !value.contains('\0'))
            .collect();
        (!package.is_empty() && !version.is_empty() && !suggestions.is_empty()).then_some((
            package,
            version,
            suggestions,
        ))
    }

    pub(crate) fn argument(message: impl Into<String>) -> Self {
        Self::new("INVALID_ARGUMENT", message, false)
    }

    pub(crate) fn from_api(error: ApiError, target: &Target) -> Self {
        Self::map_api_error(error, Some(target))
    }

    pub fn from_batch_api(error: ApiError) -> Self {
        Self::map_api_error(error, None)
    }

    fn map_api_error(error: ApiError, target: Option<&Target>) -> Self {
        let message = error.to_string();
        match error {
            ApiError::MissingCredential | ApiError::InvalidCredential => Self {
                details: Some(json!({"authSource": "local"})),
                ..Self::new("AUTH_REQUIRED", message, false)
            },
            ApiError::Unauthenticated => Self {
                details: Some(json!({"authSource": "server"})),
                ..Self::new(
                    "AUTH_REQUIRED",
                    "GitHits could not accept the authentication token.",
                    false,
                )
            },
            ApiError::Forbidden => Self::new("ACCESS_DENIED", message, false),
            ApiError::TermsAcceptanceRequired(problem) => source_terms(&problem, false),
            ApiError::RegistryWithdrawn { detail } => Self {
                details: Some(json!({"reason":"registry_withdrawn"})),
                ..Self::new("NOT_FOUND", detail.unwrap_or(message), false)
            },
            ApiError::PackageNotFound => {
                let message = target.map_or(message, |target| {
                    format!(
                        "Package \"{}\" was not found in the {} registry. Verify the registry and the exact package name. If the package is published in a different registry, query that registry instead of retrying unchanged input.",
                        target.name, target.registry
                    )
                });
                Self::new("NOT_FOUND", message, false)
            }
            ApiError::VersionNotFound {
                available_versions,
                detail,
                ..
            } => match target {
                Some(target) => Self::version_not_found(target, available_versions, None),
                None => Self::new("VERSION_NOT_FOUND", detail.unwrap_or(message), false),
            },
            ApiError::NoReleasedVersions => Self::new("NOT_FOUND", message, false),
            ApiError::NoCurrentRelease => Self {
                details: Some(json!({"graphqlCode":"NO_CURRENT_RELEASE"})),
                ..Self::new("BACKEND_ERROR", message, false)
            },
            ApiError::InvalidRequest { code, detail } => Self {
                details: code.map(|code| json!({"apiCode": code})),
                ..Self::argument(match (target, detail.as_deref()) {
                    (Some(target), Some(reason))
                        if reason.starts_with("registry: is not supported by ") =>
                    {
                        format!(
                            "Registry '{}' {}",
                            target.registry,
                            &reason["registry: ".len()..]
                        )
                    }
                    _ => detail
                        .filter(|detail| !detail.trim().is_empty())
                        .unwrap_or(message),
                })
            },
            ApiError::InvalidConfiguration | ApiError::ClientBuild(_) => Self::argument(message),
            ApiError::AuthenticationRefreshRateLimited {
                retry_after_seconds,
                ..
            } => ToolError::rate_limited(message, retry_after_seconds),
            ApiError::RateLimited {
                retry_after_seconds,
            } => Self {
                details: retry_after_seconds.map(|seconds| json!({"retryAfterSeconds": seconds})),
                ..Self::new("RATE_LIMITED", message, true)
            },
            ApiError::Timeout => Self::new("TIMEOUT", message, true),
            ApiError::RequestDeadline(duration) => {
                Self::retryable_timeout(message, Some(duration.as_millis() as u64))
            }
            ApiError::MissingSignInDetails { action, .. } => {
                ToolError::missing_sign_in(message, action)
            }
            ApiError::AuthenticationRefreshProtocol { action, .. } => {
                ToolError::refresh_protocol(message, action)
            }
            ApiError::AuthenticationRefreshTimeout { timeout_ms, .. } => {
                Self::retryable_timeout(message, timeout_ms)
            }
            ApiError::KeychainReadTimeout { .. } => Self::new("KEYCHAIN_TIMEOUT", message, true),
            ApiError::CredentialStorage { .. } => Self::new("UNKNOWN", message, false),
            ApiError::Connect
            | ApiError::Network
            | ApiError::AuthenticationRefreshNetwork { .. } => Self::new("NETWORK", message, true),
            ApiError::UpstreamFailure { retryable } => {
                Self::new("BACKEND_ERROR", message, retryable)
            }
            ApiError::TargetUpstreamFailure { retryable } => Self {
                details: Some(json!({"graphqlCode":"UPSTREAM_ERROR"})),
                ..Self::new("BACKEND_ERROR", message, retryable)
            },
            ApiError::MalformedResponse => Self::new("PROTOCOL_ERROR", message, false),
        }
    }

    pub(crate) fn from_package_report(error: ApiError, target: &Target) -> Self {
        match error {
            ApiError::VersionNotFound {
                detail,
                available_versions,
                latest_version,
            } => {
                let mut error = Self::version_not_found(target, available_versions, detail);
                if let Some(latest) = latest_version {
                    error.details.as_mut().expect("version details")["latestVersion"] =
                        json!(latest);
                }
                error
            }
            error => Self::from_api(error, target),
        }
    }

    fn version_not_found(
        target: &Target,
        available_versions: Vec<String>,
        detail: Option<String>,
    ) -> Self {
        let package = format!("{}:{}", target.registry, target.name);
        let version = target.version.as_deref().unwrap_or_default();
        let message = detail.unwrap_or_else(|| {
            let mut message =
                format!("The package registry does not publish version {version} of {package}.");
            if !available_versions.is_empty() {
                message.push_str(&format!(" Did you mean {}?", available_versions.join(", ")));
            }
            message
        });
        Self {
            details: Some(with_version_details(&package, version, available_versions)),
            ..Self::new("VERSION_NOT_FOUND", message, false)
        }
    }
}

/// Whether a tool message already says to retry.
pub fn has_retry_guidance(message: &str) -> bool {
    static RETRY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i-u:\b(?:retry|try again)\b)").expect("valid retry guidance pattern")
    });
    RETRY.is_match(message)
}

fn with_version_details(package: &str, version: &str, available_versions: Vec<String>) -> Value {
    let mut details = json!({"package":package,"requestedVersion":version});
    if !available_versions.is_empty() {
        details["availablePackageVersions"] = json!(available_versions);
    }
    details
}

impl fmt::Display for ToolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ToolError {}

pub(crate) fn source_transport(error: ApiError, malformed: &str) -> ToolError {
    let message = error.to_string();
    match error {
        ApiError::MissingCredential | ApiError::InvalidCredential => source_auth(&message, "local"),
        ApiError::Unauthenticated => source_auth(
            "GitHits could not accept the authentication token.",
            "server",
        ),
        ApiError::Forbidden => ToolError::new("ACCESS_DENIED", message, false),
        ApiError::TermsAcceptanceRequired(problem) => source_terms(&problem, false),
        ApiError::Timeout => ToolError::new("TIMEOUT", message, true),
        ApiError::RequestDeadline(duration) => {
            ToolError::retryable_timeout(message, Some(duration.as_millis() as u64))
        }
        ApiError::MissingSignInDetails { action, .. } => {
            ToolError::missing_sign_in(message, action)
        }
        ApiError::AuthenticationRefreshProtocol { action, .. } => {
            ToolError::refresh_protocol(message, action)
        }
        ApiError::AuthenticationRefreshTimeout { timeout_ms, .. } => {
            ToolError::retryable_timeout(message, timeout_ms)
        }
        ApiError::KeychainReadTimeout { .. } => ToolError::new("KEYCHAIN_TIMEOUT", message, true),
        ApiError::CredentialStorage { .. } => ToolError::new("UNKNOWN", message, false),
        ApiError::Connect | ApiError::Network | ApiError::AuthenticationRefreshNetwork { .. } => {
            ToolError::new("NETWORK", message, true)
        }
        ApiError::MalformedResponse => ToolError::new("PROTOCOL_ERROR", malformed, false),
        ApiError::InvalidRequest { code, detail } => ToolError {
            details: code.map(|code| json!({"apiCode": code})),
            ..ToolError::argument(detail.unwrap_or(message))
        },
        ApiError::AuthenticationRefreshRateLimited {
            retry_after_seconds,
            ..
        } => ToolError::rate_limited(message, retry_after_seconds),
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

pub(crate) fn source_auth(message: &str, source: &str) -> ToolError {
    ToolError {
        details: Some(json!({"authSource":source})),
        ..ToolError::new("AUTH_REQUIRED", message, false)
    }
}

pub(crate) fn source_terms(problem: &PublicProblem, cli: bool) -> ToolError {
    let mut details = json!({
        "termsUrl": problem.terms_url.as_deref().unwrap_or("https://githits.com/legal/terms-of-service/"),
        "acceptanceUrl": problem.acceptance_url.as_deref().unwrap_or("https://app.githits.com/settings/privacy"),
    });
    if cli {
        details["action"] = json!("githits settings terms accept");
    }
    ToolError {
        details: Some(details),
        ..ToolError::new(
            "TERMS_ACCEPTANCE_REQUIRED",
            "Terms acceptance required.",
            false,
        )
    }
}

/// Preserve the server's ordered ref alternatives. Never invent a default branch.
pub(crate) fn repository_details(
    problem: &githits_api::RepositoryProblem,
    retry: impl FnOnce(&str) -> Option<String>,
) -> Value {
    let mut details = json!({});
    if let Some(repo) = &problem.repo_url {
        details["repoUrl"] = json!(repo);
    }
    if let Some(reference) = &problem.git_ref {
        details["requestedRef"] = json!(reference);
        if problem.common.code == "REPOSITORY_NOT_FOUND" {
            details["gitRef"] = json!(reference);
        }
    }
    if let Some(refs) = &problem.available_refs {
        details["availableRefs"] = json!(refs);
    }
    if let Some(refs) = &problem.suggested_refs {
        details["suggestedRefs"] = json!(refs);
    }
    if problem.common.code == "AMBIGUOUS_REF" {
        details["apiCode"] = json!("AMBIGUOUS_REF");
    }
    if problem.common.code == "REF_NOT_FOUND"
        && let Some(repo) = &problem.repo_url
        && let Some(reference) = problem
            .suggested_refs
            .iter()
            .chain(&problem.available_refs)
            .flatten()
            .next()
        && !reference.r#ref.contains('#')
        && let Some(action) = retry(&format!("{}@{}", repo.replace('@', "%40"), reference.r#ref))
    {
        details["action"] = json!(action);
    }
    details
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_deadlines_survive_batch_and_source_errors_but_gateways_have_no_duration() {
        for failure in [
            ToolError::from_batch_api(ApiError::RequestDeadline(std::time::Duration::from_millis(
                154321,
            ))),
            source_transport(
                ApiError::RequestDeadline(std::time::Duration::from_millis(154321)),
                "invalid response",
            ),
        ] {
            assert_eq!(failure.code, "TIMEOUT");
            assert!(failure.retryable);
            assert_eq!(failure.details, Some(json!({"timeoutMs":154321})));
        }
        assert!(
            ToolError::from_batch_api(ApiError::Timeout)
                .details
                .is_none()
        );
        assert!(
            source_transport(ApiError::Timeout, "invalid response")
                .details
                .is_none()
        );
    }

    #[test]
    fn only_local_refresh_deadlines_include_a_duration_in_both_tool_mappings() {
        for timeout_ms in [Some(120_000), None] {
            let timeout = || ApiError::AuthenticationRefreshTimeout {
                message: "Sign-in timed out.".into(),
                timeout_ms,
            };
            for error in [
                ToolError::from_batch_api(timeout()),
                source_transport(timeout(), "invalid response"),
            ] {
                assert_eq!(error.code, "TIMEOUT");
                assert!(error.retryable);
                assert_eq!(
                    error.details,
                    timeout_ms.map(|ms| serde_json::json!({"timeoutMs": ms}))
                );
            }
        }
    }

    #[test]
    fn research_transport_guidance_is_not_repeated_in_tool_text() {
        for message in [
            "Could not connect to GitHits. Check your connection and try again.",
            "Research timed out. Retry only if still needed.",
        ] {
            let error = ToolError::new("TIMEOUT", message, true);
            assert_eq!(error.text(80, None), message);
        }
        let error = ToolError::new("NETWORK", "Disconnect. Try again.", true);
        assert_eq!(error.text(15, None), "Disconnect. Try\nagain.");
        let error = ToolError::new("TIMEOUT", "Research timed out.", true);
        assert_eq!(error.text(80, None), "Research timed out.\n\nTry again.");
    }

    #[test]
    fn aggregate_errors_preserve_public_details_without_assigning_a_pair() {
        let invalid = ToolError::from_batch_api(ApiError::InvalidRequest {
            code: Some("VALIDATION_ERROR".into()),
            detail: Some("packages[1].target_version: required".into()),
        });
        assert_eq!(invalid.code, "INVALID_ARGUMENT");
        assert_eq!(invalid.message, "packages[1].target_version: required");
        assert_eq!(invalid.details, Some(json!({"apiCode":"VALIDATION_ERROR"})));

        let version = ToolError::from_batch_api(ApiError::VersionNotFound {
            available_versions: vec!["1.2.3".into()],
            latest_version: Some("1.2.3".into()),
            detail: Some("One of the requested versions is unavailable.".into()),
        });
        assert_eq!(version.code, "VERSION_NOT_FOUND");
        assert_eq!(
            version.message,
            "One of the requested versions is unavailable."
        );
        assert!(version.details.is_none());
    }
}

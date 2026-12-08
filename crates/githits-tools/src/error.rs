use crate::{ApiError, Target};
use serde::Serialize;
use serde_json::{Value, json};
use std::fmt;

/// A tool failure shared by CLI and MCP adapters. Hosts supply local
/// authentication and command-specific recovery instructions.
#[derive(Debug, Serialize)]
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

    pub fn json(&self) -> String {
        serde_json::to_string(self).expect("serializable tool error")
    }

    pub(crate) fn argument(message: impl Into<String>) -> Self {
        Self::new("INVALID_ARGUMENT", message, false)
    }

    pub(crate) fn from_api(error: ApiError, target: &Target) -> Self {
        let message = error.to_string();
        match error {
            ApiError::Unauthenticated => Self {
                details: Some(json!({"authSource": "server"})),
                ..Self::new(
                    "AUTH_REQUIRED",
                    "GitHits authentication was rejected.",
                    false,
                )
            },
            ApiError::Forbidden => Self::new("ACCESS_DENIED", message, false),
            ApiError::PackageNotFound => Self::new(
                "NOT_FOUND",
                format!(
                    "Package \"{}\" was not found in the {} registry. Verify the registry and the exact package name. If the package is published in a different registry, query that registry instead of retrying unchanged input.",
                    target.name, target.registry
                ),
                false,
            ),
            ApiError::VersionNotFound { available_versions } => {
                let package = format!("{}:{}", target.registry, target.name);
                let version = target.version.as_deref().unwrap_or_default();
                let mut message = format!(
                    "The package registry does not publish version {version} of {package}."
                );
                if !available_versions.is_empty() {
                    message.push_str(&format!(" Did you mean {}?", available_versions.join(", ")));
                }
                Self {
                    details: Some(with_version_details(&package, version, available_versions)),
                    ..Self::new("VERSION_NOT_FOUND", message, false)
                }
            }
            ApiError::NoReleasedVersions => Self::new("NOT_FOUND", message, false),
            ApiError::NoCurrentRelease => Self::new("NO_CURRENT_RELEASE", message, false),
            ApiError::InvalidRequest | ApiError::InvalidConfiguration => Self::argument(message),
            ApiError::RateLimited {
                retry_after_seconds,
            } => Self {
                details: retry_after_seconds.map(|seconds| json!({"retryAfterSeconds": seconds})),
                ..Self::new("RATE_LIMITED", message, true)
            },
            ApiError::Timeout => Self::new("TIMEOUT", message, true),
            ApiError::Network => Self::new("NETWORK", message, true),
            ApiError::UpstreamFailure => Self::new("BACKEND_ERROR", message, true),
        }
    }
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

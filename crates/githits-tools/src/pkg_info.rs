use crate::{ApiError, DataGroup, PackageApi, PackageInfo, PackageRequest};
use serde::Deserialize;
use std::fmt;

pub(crate) const REGISTRIES: &[&str] = &[
    "npm",
    "pypi",
    "hex",
    "crates",
    "nuget",
    "maven",
    "zig",
    "vcpkg",
    "packagist",
    "rubygems",
    "go",
    "swift",
    "pub",
];

const COMPACT_GROUPS: [DataGroup; 6] = [
    DataGroup::Package,
    DataGroup::SelectedVersion,
    DataGroup::Downloads,
    DataGroup::GithubRepository,
    DataGroup::Security,
    DataGroup::Lifecycle,
];

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    #[default]
    Text,
    Json,
}

#[derive(Debug, Deserialize)]
pub struct PkgInfoInput {
    pub target: String,
    #[serde(default)]
    pub verbose: bool,
    #[serde(default)]
    pub format: Format,
}

#[derive(Debug, Eq, PartialEq)]
pub struct Target {
    pub registry: &'static str,
    pub name: String,
    pub version: Option<String>,
}

#[derive(Debug)]
pub struct InvalidInput {
    pub code: &'static str,
    message: String,
}

impl InvalidInput {
    fn argument(message: impl Into<String>) -> Self {
        Self {
            code: "INVALID_ARGUMENT",
            message: message.into(),
        }
    }
}

impl fmt::Display for InvalidInput {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for InvalidInput {}

impl Target {
    /// Parse a registry-qualified package, preserving the leading @ of npm scopes.
    pub fn parse(spec: &str) -> Result<Self, InvalidInput> {
        let spec = spec.trim();
        if spec.is_empty() {
            return Err(InvalidInput::argument(
                "Package spec cannot be empty. Expected <registry>:<name>[@<version>].",
            ));
        }
        let (prefix, rest) = spec.split_once(':').ok_or_else(|| {
            InvalidInput::argument(format!(
                "Package spec \"{spec}\" is missing a registry prefix. Expected <registry>:<name>[@<version>]. Supported registries: {}.",
                REGISTRIES.join(", ")
            ))
        })?;
        let prefix = prefix.trim().to_ascii_lowercase();
        let registry = if prefix == "cargo" {
            "crates"
        } else {
            REGISTRIES
                .iter()
                .copied()
                .find(|&registry| registry == prefix)
                .ok_or_else(|| InvalidInput {
                    code: "UNSUPPORTED_REGISTRY",
                    message: format!(
                        "Unsupported registry \"{prefix}\". Supported: {}.",
                        REGISTRIES.join(", ")
                    ),
                })?
        };
        let (name, version) = match rest.rsplit_once('@') {
            Some((name, version)) if !name.is_empty() => {
                if version.is_empty() {
                    return Err(InvalidInput::argument(format!(
                        "Package spec \"{spec}\" has a trailing \"@\" with no version. Omit the \"@\" or add a version."
                    )));
                }
                (name.trim(), Some(version.trim()))
            }
            _ => (rest.trim(), None),
        };
        if rest.is_empty() {
            return Err(InvalidInput::argument(format!(
                "Package spec \"{spec}\" is missing a package name after the registry prefix."
            )));
        }
        if name.is_empty() {
            return Err(InvalidInput::argument("Package name is required."));
        }
        if name.len() > 255 || name.chars().any(char::is_control) || matches!(name, "." | "..") {
            return Err(InvalidInput::argument("Invalid package name."));
        }
        if version.is_some_and(|value| {
            value.is_empty() || value.len() > 100 || value.chars().any(char::is_control)
        }) {
            return Err(InvalidInput::argument("Invalid package version."));
        }
        Ok(Self {
            registry,
            name: name.into(),
            version: version.map(str::to_owned),
        })
    }

    /// Run the tool with the groups needed by the selected output mode.
    pub async fn run(
        &self,
        api: &impl PackageApi,
        format: Format,
        verbose: bool,
    ) -> Result<PackageResult, ApiError> {
        let mut groups = COMPACT_GROUPS.to_vec();
        if self.version.is_some() && (verbose || format == Format::Json) {
            groups.push(DataGroup::ChangelogBody);
        }
        let report = api
            .package_info(PackageRequest {
                registry: self.registry,
                name: &self.name,
                version: self.version.as_deref(),
                groups: &groups,
            })
            .await?;
        Ok(PackageResult { report, verbose })
    }
}

/// A successful result ready for the library's text and JSON formatters.
pub struct PackageResult {
    pub(crate) report: PackageInfo,
    pub(crate) verbose: bool,
}

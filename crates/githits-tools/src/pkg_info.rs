use crate::{DataGroup, PackageApi, PackageInfo, PackageRequest, ToolError};
use serde::Deserialize;

pub use githits_api::MAX_PKG_INFO_TARGETS;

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

const BASE_GROUPS: &[DataGroup] = &[
    DataGroup::Package,
    DataGroup::SelectedVersion,
    DataGroup::Downloads,
    DataGroup::GithubRepository,
    DataGroup::GithubAvailability,
    DataGroup::SecurityAssessment,
    DataGroup::SecuritySeverity,
    DataGroup::SecurityComponents,
    DataGroup::SecurityCoverageGaps,
    DataGroup::SecuritySourceChecks,
    DataGroup::RegistryRepository,
    DataGroup::RegistryLatestDifference,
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
    #[serde(default, deserialize_with = "present_target")]
    pub target: Option<String>,
    #[serde(default)]
    pub targets: Vec<String>,
    #[serde(default)]
    pub verbose: bool,
    #[serde(default)]
    pub format: Format,
}

// An omitted target is allowed. A supplied target must be a string.
fn present_target<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Option<String>, D::Error> {
    String::deserialize(value).map(Some)
}

impl PkgInfoInput {
    /// Validate the selection before parsing each package spec.
    pub fn specs(&self) -> Result<&[String], ToolError> {
        if self.targets.is_empty() {
            return self
                .target
                .as_ref()
                .map(std::slice::from_ref)
                .ok_or_else(|| ToolError::argument("Pass a target or a nonempty targets array."));
        }
        if self
            .target
            .as_ref()
            .is_some_and(|target| !target.trim().is_empty())
        {
            return Err(ToolError::argument(
                "Pass either target or targets, not both.",
            ));
        }
        if self.targets.len() > MAX_PKG_INFO_TARGETS {
            return Err(ToolError::argument(format!(
                "Package info batches accept 1 to {MAX_PKG_INFO_TARGETS} targets."
            )));
        }
        Ok(&self.targets)
    }
}

#[derive(Debug, Eq, PartialEq)]
pub struct Target {
    pub registry: &'static str,
    pub name: String,
    pub version: Option<String>,
}

impl Target {
    pub(crate) fn parse_report(spec: &str) -> Result<Self, ToolError> {
        Self::parse(spec)?.normalise_for_report()
    }

    pub(crate) fn normalise_for_report(mut self) -> Result<Self, ToolError> {
        if let Some(version) = &mut self.version {
            *version = normalise_report_version(self.registry, "version", version)?;
        }
        Ok(self)
    }

    /// Parse a registry-qualified package, preserving the leading @ of npm scopes.
    pub fn parse(spec: &str) -> Result<Self, ToolError> {
        let spec = spec.trim();
        if spec.is_empty() {
            return Err(ToolError::argument(
                "Package spec cannot be empty. Expected <registry>:<name>[@<version>].",
            ));
        }
        let (prefix, rest) = spec.split_once(':').ok_or_else(|| {
            ToolError::argument(format!(
                "Package spec \"{spec}\" is missing a registry prefix. Expected <registry>:<name>[@<version>]. Supported registries: {}.",
                REGISTRIES.join(", ")
            ))
        })?;
        let registry = parse_registry(prefix)?;
        let (name, version) = match rest.rsplit_once('@') {
            Some((name, version)) if !name.is_empty() => {
                if version.is_empty() {
                    return Err(ToolError::argument(format!(
                        "Package spec \"{spec}\" has a trailing \"@\" with no version. Omit the \"@\" or add a version."
                    )));
                }
                (name.trim(), Some(version.trim()))
            }
            _ => (rest.trim(), None),
        };
        if rest.is_empty() {
            return Err(ToolError::argument(format!(
                "Package spec \"{spec}\" is missing a package name after the registry prefix."
            )));
        }
        validate_package_name(name)?;
        if version.is_some_and(|value| {
            value.is_empty() || value.len() > 100 || value.chars().any(char::is_control)
        }) {
            return Err(ToolError::argument("Invalid package version."));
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
    ) -> Result<PackageResult, ToolError> {
        let groups = self.info_groups(format, verbose);
        let report = api
            .package_info(self.info_request(&groups))
            .await
            .map_err(|error| ToolError::from_package_report(error, self))?;
        Ok(PackageResult { report, verbose })
    }

    fn info_request<'a>(&'a self, groups: &'a [DataGroup]) -> PackageRequest<'a> {
        PackageRequest {
            registry: self.registry,
            name: &self.name,
            version: self.version.as_deref(),
            groups,
        }
    }

    fn info_groups(&self, format: Format, verbose: bool) -> Vec<DataGroup> {
        let mut groups = BASE_GROUPS.to_vec();
        let detailed = verbose || format == Format::Json;
        if detailed {
            groups.push(DataGroup::LicenseEvidence);
            groups.push(DataGroup::RecentAdvisories);
            groups.push(if self.version.is_some() {
                DataGroup::ChangelogBody
            } else {
                DataGroup::RecentChangelogBodies
            });
        } else {
            groups.push(DataGroup::LicenseInfo);
            groups.push(DataGroup::AdvisoryHistory);
        }
        if self.version.is_some() {
            groups.push(DataGroup::VersionRecovery);
        }
        // Archive selection can initiate acquisition of missing originals.
        if verbose {
            groups.push(DataGroup::LicenseArtifacts);
        }
        groups
    }

    /// Keep each target's selection and lookup error tied to its input position.
    pub async fn run_info_batch(
        targets: &[Self],
        api: &impl crate::PackageBatchApi,
        format: Format,
        verbose: bool,
    ) -> Result<Vec<Result<PackageResult, ToolError>>, ToolError> {
        let groups = targets
            .iter()
            .map(|target| target.info_groups(format, verbose))
            .collect::<Vec<_>>();
        let requests = targets
            .iter()
            .zip(&groups)
            .map(|(target, groups)| target.info_request(groups))
            .collect::<Vec<_>>();
        let results = api
            .package_info_batch(&requests)
            .await
            .map_err(ToolError::from_batch_api)?;
        Ok(results
            .into_iter()
            .zip(targets)
            .map(|(result, target)| {
                result
                    .map(|report| PackageResult { report, verbose })
                    .map_err(|e| ToolError::from_package_report(e, target))
            })
            .collect())
    }
}

pub fn parse_registry(prefix: &str) -> Result<&'static str, ToolError> {
    let prefix = prefix.trim().to_ascii_lowercase();
    if prefix == "cargo" {
        return Ok("crates");
    }
    REGISTRIES
        .iter()
        .copied()
        .find(|&registry| registry == prefix)
        .ok_or_else(|| {
            ToolError::argument(format!(
                "Unsupported registry \"{prefix}\". Supported: {}.",
                REGISTRIES.join(", ")
            ))
        })
}

pub(crate) fn validate_package_name(name: &str) -> Result<(), ToolError> {
    if name.is_empty() {
        return Err(ToolError::argument("Package name is required."));
    }
    if name.len() > 255 || name.chars().any(char::is_control) || matches!(name, "." | "..") {
        return Err(ToolError::argument("Invalid package name."));
    }
    Ok(())
}

pub(crate) fn normalise_report_version(
    registry: &str,
    field: &str,
    version: &str,
) -> Result<String, ToolError> {
    if version.len() > 100 || version.chars().any(char::is_control) {
        return Err(ToolError::argument("Invalid package version."));
    }
    if registry == "go" && version.starts_with(|ch: char| ch.is_ascii_digit()) {
        return Ok(format!("v{version}"));
    }
    if !matches!(registry, "swift" | "packagist")
        && let Some(numeric) = version.strip_prefix(['v', 'V'])
        && numeric.starts_with(|ch: char| ch.is_ascii_digit())
        && !(registry == "go" && version.starts_with('v'))
    {
        return Err(ToolError::argument(format!(
            "Invalid {field} '{version}': it looks like a git tag. Use the canonical package version without a leading 'v' (for example '{numeric}')."
        )));
    }
    Ok(version.to_owned())
}

/// A successful result ready for the library's text and JSON formatters.
pub struct PackageResult {
    pub(crate) report: PackageInfo,
    pub(crate) verbose: bool,
}

impl PackageResult {
    /// A throttled facet leaves the package usable but signals a partial CLI result.
    pub fn throttled(&self) -> bool {
        self.report
            .facet_errors
            .iter()
            .any(|e| e.code == "RATE_LIMITED")
    }
}

#[cfg(test)]
mod report_target_tests {
    use super::*;

    #[test]
    fn report_versions_follow_registry_tag_conventions() {
        for (spec, version) in [
            ("go:golang.org/x/text@0.14.0", "v0.14.0"),
            ("go:golang.org/x/text@v0.14.0", "v0.14.0"),
            ("swift:github.com/apple/swift-log@v1.6.1", "v1.6.1"),
            ("packagist:vendor/lib@v1.2.3", "v1.2.3"),
            ("packagist:vendor/lib@V1.2.3", "V1.2.3"),
        ] {
            let target = Target::parse_report(spec).unwrap();
            assert_eq!(target.version.as_deref(), Some(version));
        }
    }
}

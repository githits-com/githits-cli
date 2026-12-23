use crate::{ApiClient, ApiError};
use serde::{Deserialize, Serialize};
use std::future::Future;

/// Dependency inventory for one published release.
pub trait DependencyApi: Send + Sync {
    fn package_dependencies(
        &self,
        request: DependencyRequest<'_>,
    ) -> impl Future<Output = Result<DependencyReport, ApiError>> + Send;
}

#[derive(Clone, Copy, Debug)]
pub struct DependencyRequest<'a> {
    pub registry: &'a str,
    pub name: &'a str,
    pub version: Option<&'a str>,
    /// Omit for the public API defaults. A selection controls which groups are returned.
    pub groups: &'a [DependencyGroup],
    /// Applies to declaration groups only.
    pub lifecycles: &'a [DependencyLifecycle],
    pub max_depth: Option<u8>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DependencyGroup {
    RegistryRepository,
    Direct,
    Groups,
    Transitive,
    Importers,
    Issues,
    All,
}

impl DependencyGroup {
    fn selector(self) -> &'static str {
        match self {
            Self::RegistryRepository => "package.registry_repository",
            Self::Direct => "dependencies.direct",
            Self::Groups => "dependencies.groups",
            Self::Transitive => "dependencies.transitive",
            Self::Importers => "dependencies.importers",
            Self::Issues => "dependencies.issues",
            Self::All => "dependencies.*",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum DependencyLifecycle {
    Runtime,
    Development,
    Build,
    Peer,
    Optional,
    All,
}

impl DependencyLifecycle {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Runtime => "runtime",
            Self::Development => "development",
            Self::Build => "build",
            Self::Peer => "peer",
            Self::Optional => "optional",
            Self::All => "all",
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct DependencyReport {
    pub package: DependencyPackage,
    pub analysis: DependencyAnalysis,
    pub dependencies: DependencyEvidence,
}

#[derive(Debug, Deserialize)]
pub struct DependencyPackage {
    #[serde(flatten)]
    pub identity: DependencyIdentity,
    pub registry_repository: Option<crate::RegistryRepository>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyAnalysis {
    pub lifecycle: Vec<DependencyLifecycle>,
    pub max_depth: Option<u8>,
    pub traversal: DependencyTraversal,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum DependencyTraversal {
    None,
    Full,
    DepthLimited,
}

#[derive(Debug, Deserialize)]
pub struct DependencyEvidence {
    pub direct: Option<DirectDependencies>,
    pub groups: Option<DependencyGroups>,
    pub transitive: Option<TransitiveDependencies>,
    pub importers: Option<Vec<DependencyImporter>>,
    pub issues: Option<DependencyIssues>,
}

#[derive(Debug, Deserialize)]
pub struct DirectDependencies {
    pub count: u64,
    pub items: Vec<DirectDependency>,
}

#[derive(Debug, Deserialize)]
pub struct DirectDependency {
    pub name: String,
    pub constraint: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyGroups {
    pub primary_group: Option<String>,
    pub environment_markers: Option<Vec<DependencyEnvironmentMarker>>,
    pub items: Vec<DependencyDeclarationGroup>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyEnvironmentMarker {
    pub kind: Option<String>,
    pub value: Option<String>,
    pub raw: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyDeclarationGroup {
    pub name: String,
    pub lifecycle: String,
    pub condition_type: String,
    pub condition_value: Option<String>,
    pub selection_mode: String,
    pub exclusive_group: Option<String>,
    pub fallback_priority: Option<i32>,
    pub compatible_with: Option<Vec<String>>,
    pub default_enabled: Option<bool>,
    pub dependencies: Vec<DependencyDeclaration>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyDeclaration {
    pub name: String,
    pub constraint: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TransitiveDependencies {
    pub total_edges: Option<u64>,
    pub unique_packages_count: Option<u64>,
    pub graph: DependencyGraph,
    pub conflicts: Vec<DependencyConflict>,
    pub cycles: Option<Vec<DependencyCycle>>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyGraph {
    pub format_version: u32,
    pub nodes: Vec<DependencyIdentity>,
    pub edges: Vec<DependencyEdge>,
}

#[derive(Debug, Deserialize, Eq, PartialEq)]
pub struct DependencyIdentity {
    pub registry: String,
    pub name: String,
    pub version: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyEdge {
    pub from_index: Option<u32>,
    pub to_index: u32,
    pub constraint: Option<String>,
    pub dependency_type: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyImporter {
    pub importer: Option<DependencyIdentity>,
    pub target: DependencyIdentity,
    pub constraint: Option<String>,
    pub dependency_type: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyConflict {
    pub name: String,
    pub required_versions: Vec<String>,
    pub requirements: Vec<DependencyRequirement>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyRequirement {
    pub importer: Option<DependencyIdentity>,
    pub target: DependencyIdentity,
    pub constraint: String,
    pub dependency_type: String,
}

#[derive(Debug, Deserialize)]
pub struct DependencyCycle {
    pub circular_path: Vec<String>,
    pub cycle_start: String,
    pub display_chain: String,
}

#[derive(Debug, Deserialize)]
pub struct DependencyIssues {
    pub total_count: u64,
    pub deprecated_count: u64,
    pub outdated_count: u64,
    pub duplicate_count: u64,
    pub conflict_count: u64,
    pub deprecated: Vec<DeprecatedDependency>,
    pub outdated: Vec<OutdatedDependency>,
    pub duplicates: Vec<DuplicateDependency>,
    pub conflicts: Vec<DependencyIssueConflict>,
}

#[derive(Debug, Deserialize)]
pub struct DeprecatedDependency {
    pub registry: String,
    pub name: String,
    pub versions: Vec<String>,
    pub reasons: Vec<DependencyDeprecationReason>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyDeprecationReason {
    pub version: String,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct OutdatedDependency {
    pub registry: String,
    pub name: String,
    pub latest_version: Option<String>,
    pub severity: String,
    pub versions: Vec<OutdatedDependencyVersion>,
    pub repository_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct OutdatedDependencyVersion {
    pub version: String,
    pub severity: String,
}

#[derive(Debug, Deserialize)]
pub struct DuplicateDependency {
    pub registry: Option<String>,
    pub name: String,
    pub versions: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct DependencyIssueConflict {
    pub registry: Option<String>,
    pub name: String,
    pub versions: Vec<String>,
    pub required_versions: Vec<String>,
    pub requirements: Vec<DependencyRequirement>,
}

impl DependencyApi for ApiClient {
    async fn package_dependencies(
        &self,
        request: DependencyRequest<'_>,
    ) -> Result<DependencyReport, ApiError> {
        #[derive(Serialize)]
        struct Parameters<'a> {
            #[serde(skip_serializing_if = "Option::is_none")]
            version: Option<&'a str>,
            #[serde(skip_serializing_if = "Option::is_none")]
            fields: Option<String>,
            #[serde(skip_serializing_if = "Option::is_none")]
            lifecycle: Option<String>,
            #[serde(skip_serializing_if = "Option::is_none")]
            max_depth: Option<u8>,
        }

        let url = self.package_url(request.registry, request.name, Some("dependencies"))?;
        let parameters = Parameters {
            version: request.version,
            fields: (!request.groups.is_empty()).then(|| {
                request
                    .groups
                    .iter()
                    .map(|group| group.selector())
                    .collect::<Vec<_>>()
                    .join(",")
            }),
            lifecycle: (!request.lifecycles.is_empty()).then(|| {
                request
                    .lifecycles
                    .iter()
                    .map(|lifecycle| lifecycle.as_str())
                    .collect::<Vec<_>>()
                    .join(",")
            }),
            max_depth: request.max_depth,
        };
        let call = self.http.get(url.clone()).query(&parameters);
        let response = self.send(call, "GET", url.path()).await?;
        if response.status.is_success() {
            serde_json::from_slice(&response.bytes).map_err(|_| ApiError::MalformedResponse)
        } else {
            Err(response.into_api_error())
        }
    }
}

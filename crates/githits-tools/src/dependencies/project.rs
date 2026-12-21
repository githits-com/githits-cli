mod text;

use super::{DependencyOutcome, LIFECYCLES};
use githits_api::{
    DependencyDeclarationGroup, DependencyEdge, DependencyGraph, DependencyIdentity,
    DependencyIssues, DependencyLifecycle, DependencyRequirement, TransitiveDependencies,
};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
pub use text::DependencyTextOptions;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Payload<'a> {
    registry: String,
    name: &'a str,
    version: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    registry_repository: Option<&'a githits_api::RegistryRepository>,
    #[serde(skip_serializing_if = "Option::is_none")]
    requested_version: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    runtime: Option<Runtime<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    groups: Option<Groups<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transitive: Option<Transitive<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    issues: Option<Issues<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    filter: Option<Filter>,
}

#[derive(Serialize)]
struct Runtime<'a> {
    count: usize,
    items: Vec<Direct<'a>>,
}

#[derive(Serialize)]
struct Direct<'a> {
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    constraint: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Groups<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    primary_group: Option<&'a str>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    environment_markers: Vec<EnvironmentMarker<'a>>,
    items: Vec<Group<'a>>,
}

#[derive(Serialize)]
struct EnvironmentMarker<'a> {
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    kind: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Group<'a> {
    name: &'a str,
    lifecycle: &'a str,
    condition_type: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    condition_value: Option<&'a str>,
    selection_mode: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    exclusive_group: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fallback_priority: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    compatible_with: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_enabled: Option<bool>,
    items: Vec<Declaration<'a>>,
}

#[derive(Serialize)]
struct Declaration<'a> {
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    constraint: Option<&'a str>,
}

#[derive(Serialize)]
struct Filter {
    lifecycles: Vec<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Transitive<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    edges: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unique_packages: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    depth: Option<u8>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    packages: Vec<ResolvedDependency<'a>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    conflicts: Vec<Conflict<'a>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    circular_dependencies: Vec<Cycle<'a>>,
    #[serde(skip)]
    cycles_available: bool,
}

#[derive(Serialize)]
struct ResolvedDependency<'a> {
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    registry: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    importers: Vec<Importer<'a>>,
}

#[derive(Serialize)]
struct Importer<'a> {
    #[serde(flatten)]
    identity: Identity<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    constraint: Option<&'a str>,
}

#[derive(Serialize)]
struct Identity<'a> {
    registry: String,
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<&'a str>,
}

impl<'a> From<&'a DependencyIdentity> for Identity<'a> {
    fn from(identity: &'a DependencyIdentity) -> Self {
        Self {
            registry: identity.registry.to_ascii_lowercase(),
            name: &identity.name,
            version: nonempty(identity.version.as_deref()),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Conflict<'a> {
    name: &'a str,
    required_versions: Vec<&'a str>,
    requirements: Vec<Requirement<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Requirement<'a> {
    constraint: &'a str,
    dependency_type: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    importer: Option<Identity<'a>>,
    target: Identity<'a>,
}

#[derive(Serialize)]
struct Cycle<'a> {
    cycle: &'a [String],
}

#[derive(Serialize)]
struct Issues<'a> {
    total: u64,
    scope: IssueScope,
    deprecated: Category<Deprecated<'a>>,
    outdated: Category<Outdated<'a>>,
    duplicates: Category<Duplicate<'a>>,
    conflicts: Category<IssueConflict<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IssueScope {
    mode: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_depth: Option<u8>,
}

#[derive(Serialize)]
struct Category<T> {
    count: u64,
    items: Vec<T>,
}

#[derive(Serialize)]
struct Deprecated<'a> {
    registry: String,
    name: &'a str,
    versions: &'a [String],
    reasons: Vec<Deprecation<'a>>,
}

#[derive(Serialize)]
struct Deprecation<'a> {
    version: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Outdated<'a> {
    registry: String,
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_version: Option<&'a str>,
    severity: String,
    versions: Vec<OutdatedVersion<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    repository_url: Option<&'a str>,
}

#[derive(Serialize)]
struct OutdatedVersion<'a> {
    version: &'a str,
    severity: String,
}

#[derive(Serialize)]
struct Duplicate<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    registry: Option<String>,
    name: &'a str,
    versions: &'a [String],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IssueConflict<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    registry: Option<String>,
    name: &'a str,
    versions: &'a [String],
    required_versions: &'a [String],
    requirements: Vec<Requirement<'a>>,
}

impl DependencyOutcome {
    pub(super) fn project(&self, include_hidden_groups: bool) -> Payload<'_> {
        let package = &self.report.package.identity;
        let evidence = &self.report.dependencies;
        let query = &self.query;
        let version = package.version.as_deref();
        Payload {
            registry: package.registry.to_ascii_lowercase(),
            name: &package.name,
            version,
            registry_repository: self.report.package.registry_repository.as_ref(),
            requested_version: query
                .target
                .version
                .as_deref()
                .filter(|requested| Some(*requested) != version),
            runtime: evidence.direct.as_ref().map(|direct| Runtime {
                count: direct.items.len(),
                items: direct
                    .items
                    .iter()
                    .map(|item| Direct {
                        name: &item.name,
                        constraint: nonempty(item.constraint.as_deref()),
                        version: nonempty(item.version.as_deref()),
                    })
                    .collect(),
            }),
            groups: evidence
                .groups
                .as_ref()
                .filter(|_| query.show_groups() || include_hidden_groups)
                .map(|groups| {
                    let show_all = include_hidden_groups
                        || query.lifecycles.contains(&DependencyLifecycle::All);
                    let mut items: Vec<_> = groups
                        .items
                        .iter()
                        .filter(|group| {
                            show_all
                                || query
                                    .group_lifecycles()
                                    .any(|lifecycle| lifecycle.as_str() == group.lifecycle)
                        })
                        .map(project_group)
                        .collect();
                    items.sort_by(|left, right| {
                        group_sort_key(left)
                            .cmp(&group_sort_key(right))
                            .then_with(|| left.name.encode_utf16().cmp(right.name.encode_utf16()))
                    });
                    Groups {
                        primary_group: groups
                            .primary_group
                            .as_deref()
                            .filter(|name| items.iter().any(|group| group.name == *name)),
                        environment_markers: groups
                            .environment_markers
                            .as_deref()
                            .unwrap_or_default()
                            .iter()
                            .map(|marker| EnvironmentMarker {
                                kind: marker.kind.as_deref(),
                                raw: marker.raw.as_deref(),
                                value: marker.value.as_deref(),
                            })
                            .collect(),
                        items,
                    }
                }),
            transitive: evidence
                .transitive
                .as_ref()
                .filter(|_| query.include_transitive)
                .map(|transitive| {
                    project_transitive(
                        transitive,
                        package,
                        query.max_depth,
                        query.include_importers,
                    )
                }),
            issues: evidence
                .issues
                .as_ref()
                .filter(|_| query.include_issues)
                .map(|issues| project_issues(issues, query.max_depth)),
            filter: (!query.lifecycles.is_empty()).then(|| Filter {
                lifecycles: query
                    .lifecycles
                    .iter()
                    .map(|lifecycle| lifecycle.as_str())
                    .collect(),
            }),
        }
    }
}

fn nonempty(value: Option<&str>) -> Option<&str> {
    value.filter(|value| !value.is_empty())
}

fn project_group(group: &DependencyDeclarationGroup) -> Group<'_> {
    Group {
        name: &group.name,
        lifecycle: &group.lifecycle,
        condition_type: &group.condition_type,
        condition_value: nonempty(group.condition_value.as_deref()),
        selection_mode: &group.selection_mode,
        exclusive_group: nonempty(group.exclusive_group.as_deref()),
        fallback_priority: group.fallback_priority,
        compatible_with: group
            .compatible_with
            .as_deref()
            .filter(|items| !items.is_empty()),
        default_enabled: group.default_enabled,
        items: group
            .dependencies
            .iter()
            .map(|item| Declaration {
                name: &item.name,
                constraint: nonempty(item.constraint.as_deref()),
            })
            .collect(),
    }
}

fn group_sort_key(group: &Group<'_>) -> (usize, bool) {
    let order = LIFECYCLES
        .iter()
        .position(|lifecycle| lifecycle.as_str() == group.lifecycle)
        .unwrap_or(99);
    (
        order,
        group.lifecycle == "optional" && group.default_enabled != Some(true),
    )
}

fn project_transitive<'a>(
    transitive: &'a TransitiveDependencies,
    package: &DependencyIdentity,
    depth: Option<u8>,
    include_importers: bool,
) -> Transitive<'a> {
    Transitive {
        edges: transitive.total_edges,
        unique_packages: transitive.unique_packages_count,
        depth,
        packages: project_packages(&transitive.graph, package, include_importers),
        conflicts: transitive
            .conflicts
            .iter()
            .map(|conflict| {
                let mut required_versions: Vec<_> = conflict
                    .required_versions
                    .iter()
                    .map(String::as_str)
                    .collect();
                required_versions
                    .sort_by(|left, right| left.encode_utf16().cmp(right.encode_utf16()));
                Conflict {
                    name: &conflict.name,
                    required_versions,
                    requirements: project_requirements(&conflict.requirements),
                }
            })
            .collect(),
        circular_dependencies: transitive
            .cycles
            .as_deref()
            .unwrap_or_default()
            .iter()
            .map(|cycle| Cycle {
                cycle: &cycle.circular_path,
            })
            .collect(),
        cycles_available: transitive.cycles.is_some(),
    }
}

fn project_packages<'a>(
    graph: &'a DependencyGraph,
    package: &DependencyIdentity,
    include_importers: bool,
) -> Vec<ResolvedDependency<'a>> {
    let mut incoming = BTreeMap::<u32, Vec<&DependencyEdge>>::new();
    if include_importers {
        for edge in &graph.edges {
            incoming.entry(edge.to_index).or_default().push(edge);
        }
    }

    // Package inventory excludes the inspected registry/name at every version.
    // The legacy name/version rows carry provenance only for unique graph identities.
    let mut nodes = BTreeMap::new();
    for (index, node) in graph.nodes.iter().enumerate() {
        let is_dependency = node.registry != package.registry || node.name != package.name;
        let identity = (node.name.as_str(), nonempty(node.version.as_deref()));
        nodes
            .entry(identity)
            .and_modify(|existing: &mut (bool, Option<usize>)| {
                existing.0 |= is_dependency;
                existing.1 = None;
            })
            .or_insert((is_dependency, Some(index)));
    }

    let mut packages: Vec<_> = nodes
        .into_iter()
        .filter(|(_, (is_dependency, _))| *is_dependency)
        .map(|((name, version), (_, index))| {
            let registry = index.map(|index| graph.nodes[index].registry.to_ascii_lowercase());
            let importers = index
                .and_then(|index| incoming.get(&(index as u32)))
                .map(|edges| project_importers(graph, edges))
                .unwrap_or_default();
            ResolvedDependency {
                name,
                version,
                registry,
                importers,
            }
        })
        .collect();
    packages.sort_by_cached_key(|package| {
        let coordinate = match package.version {
            Some(version) => format!("{}@{version}", package.name),
            None => package.name.to_owned(),
        };
        coordinate.encode_utf16().collect::<Vec<_>>()
    });
    packages
}

fn project_importers<'a>(
    graph: &'a DependencyGraph,
    edges: &[&'a DependencyEdge],
) -> Vec<Importer<'a>> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for edge in edges {
        let Some(index) = edge.from_index else {
            continue;
        };
        let node = &graph.nodes[index as usize];
        let identity = Identity::from(node);
        let constraint = nonempty(edge.constraint.as_deref());
        if seen.insert((
            identity.name,
            identity.registry.clone(),
            identity.version,
            constraint,
        )) {
            result.push(Importer {
                identity,
                constraint,
            });
        }
    }
    result.sort_by(|left, right| {
        let compare = |left: &str, right: &str| left.encode_utf16().cmp(right.encode_utf16());
        compare(left.identity.name, right.identity.name)
            .then_with(|| compare(&left.identity.registry, &right.identity.registry))
            .then_with(|| {
                compare(
                    left.identity.version.unwrap_or_default(),
                    right.identity.version.unwrap_or_default(),
                )
            })
            .then_with(|| {
                compare(
                    left.constraint.unwrap_or_default(),
                    right.constraint.unwrap_or_default(),
                )
            })
    });
    result
}

fn project_requirements(requirements: &[DependencyRequirement]) -> Vec<Requirement<'_>> {
    requirements
        .iter()
        .map(|requirement| Requirement {
            constraint: &requirement.constraint,
            dependency_type: &requirement.dependency_type,
            // A null importer can also mean unknown, so it cannot identify the root.
            importer: requirement.importer.as_ref().map(Identity::from),
            target: Identity::from(&requirement.target),
        })
        .collect()
}

fn project_issues(issues: &DependencyIssues, depth: Option<u8>) -> Issues<'_> {
    Issues {
        total: issues.total_count,
        scope: IssueScope {
            mode: if depth.is_some() {
                "depth_limited"
            } else {
                "full"
            },
            max_depth: depth,
        },
        deprecated: Category {
            count: issues.deprecated_count,
            items: issues
                .deprecated
                .iter()
                .map(|issue| Deprecated {
                    registry: issue.registry.to_ascii_lowercase(),
                    name: &issue.name,
                    versions: &issue.versions,
                    reasons: issue
                        .reasons
                        .iter()
                        .map(|reason| Deprecation {
                            version: &reason.version,
                            reason: reason.reason.as_deref(),
                        })
                        .collect(),
                })
                .collect(),
        },
        outdated: Category {
            count: issues.outdated_count,
            items: issues
                .outdated
                .iter()
                .map(|issue| Outdated {
                    registry: issue.registry.to_ascii_lowercase(),
                    name: &issue.name,
                    latest_version: issue.latest_version.as_deref(),
                    severity: issue.severity.to_ascii_uppercase(),
                    versions: issue
                        .versions
                        .iter()
                        .map(|version| OutdatedVersion {
                            version: &version.version,
                            severity: version.severity.to_ascii_uppercase(),
                        })
                        .collect(),
                    repository_url: issue.repository_url.as_deref(),
                })
                .collect(),
        },
        duplicates: Category {
            count: issues.duplicate_count,
            items: issues
                .duplicates
                .iter()
                .map(|issue| Duplicate {
                    registry: issue.registry.as_deref().map(str::to_ascii_lowercase),
                    name: &issue.name,
                    versions: &issue.versions,
                })
                .collect(),
        },
        conflicts: Category {
            count: issues.conflict_count,
            items: issues
                .conflicts
                .iter()
                .map(|issue| IssueConflict {
                    registry: issue.registry.as_deref().map(str::to_ascii_lowercase),
                    name: &issue.name,
                    versions: &issue.versions,
                    required_versions: &issue.required_versions,
                    requirements: project_requirements(&issue.requirements),
                })
                .collect(),
        },
    }
}

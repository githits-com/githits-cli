mod project;
pub use project::DependencyTextOptions;

use crate::{ApiError, Format, Target, ToolError};
use githits_api::{
    DependencyApi, DependencyGroup, DependencyLifecycle, DependencyReport, DependencyRequest,
};
use serde::Deserialize;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum DependencySyntax {
    Cli,
    Mcp,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum DependencyLifecycleInput {
    One(String),
    Many(Vec<String>),
}

#[derive(Debug, Deserialize)]
pub struct DependencyInput {
    pub target: String,
    pub lifecycle: Option<DependencyLifecycleInput>,
    pub include_importers: Option<bool>,
    pub include_issues: Option<bool>,
    pub max_depth: Option<f64>,
    #[serde(default)]
    pub format: Format,
}

pub struct DependencyQuery {
    target: Target,
    lifecycles: Vec<DependencyLifecycle>,
    max_depth: Option<u8>,
    include_transitive: bool,
    include_importers: bool,
    include_issues: bool,
    format: Format,
}

pub struct DependencyOutcome {
    query: DependencyQuery,
    report: DependencyReport,
}

const LIFECYCLES: [DependencyLifecycle; 6] = [
    DependencyLifecycle::Runtime,
    DependencyLifecycle::Development,
    DependencyLifecycle::Build,
    DependencyLifecycle::Peer,
    DependencyLifecycle::Optional,
    DependencyLifecycle::All,
];

impl DependencyInput {
    pub fn prepare(self, syntax: DependencySyntax) -> Result<DependencyQuery, ToolError> {
        let target = Target::parse_report(&self.target)?;
        let lifecycles = canonical_lifecycles(self.lifecycle)?;
        let max_depth = self
            .max_depth
            .map(|depth| {
                if depth.fract() != 0.0 || !(1.0..=10.0).contains(&depth) {
                    return Err(ToolError::argument(format!(
                        "Transitive depth must be an integer between 1 and 10. Got {depth}."
                    )));
                }
                Ok(depth as u8)
            })
            .transpose()?;
        let include_importers = self.include_importers == Some(true);
        Ok(DependencyQuery {
            target,
            lifecycles,
            max_depth,
            include_transitive: max_depth.is_some()
                || (syntax == DependencySyntax::Mcp && include_importers),
            include_importers,
            include_issues: self.include_issues == Some(true),
            format: self.format,
        })
    }
}

fn canonical_lifecycles(
    input: Option<DependencyLifecycleInput>,
) -> Result<Vec<DependencyLifecycle>, ToolError> {
    let values = match input {
        None => return Ok(Vec::new()),
        Some(DependencyLifecycleInput::One(value)) => vec![value],
        Some(DependencyLifecycleInput::Many(values)) => values,
    };
    let mut selected = [false; LIFECYCLES.len()];
    for token in values
        .iter()
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .filter(|token| !token.is_empty())
    {
        let index = LIFECYCLES.iter().position(|lifecycle| token.eq_ignore_ascii_case(lifecycle.as_str())).ok_or_else(|| {
            ToolError::argument(format!(
                "Unknown lifecycle '{token}'. Expected one of: runtime, development, build, peer, optional, all."
            ))
        })?;
        selected[index] = true;
    }
    let lifecycles: Vec<_> = LIFECYCLES
        .into_iter()
        .zip(selected)
        .filter_map(|(lifecycle, selected)| selected.then_some(lifecycle))
        .collect();
    if lifecycles.len() > 1 && lifecycles.contains(&DependencyLifecycle::All) {
        return Err(ToolError::argument(
            "lifecycle=all cannot be combined with other lifecycle values.",
        ));
    }
    Ok(lifecycles)
}

impl DependencyQuery {
    pub async fn run(self, api: &impl DependencyApi) -> Result<DependencyOutcome, ToolError> {
        let mut groups = vec![DependencyGroup::Direct];
        if self.format == Format::Json && self.target.registry == "maven" {
            groups.push(DependencyGroup::RegistryRepository);
        }
        let hidden_groups = self.format == Format::Text && self.lifecycles.is_empty();
        if self.show_groups() || hidden_groups {
            groups.push(DependencyGroup::Groups);
        }
        if self.include_transitive {
            groups.push(DependencyGroup::Transitive);
        }
        if self.include_issues {
            groups.push(DependencyGroup::Issues);
        }

        let lifecycles = if hidden_groups {
            vec![DependencyLifecycle::All]
        } else {
            self.group_lifecycles().collect()
        };
        let report = api
            .package_dependencies(DependencyRequest {
                registry: self.target.registry,
                name: &self.target.name,
                version: self.target.version.as_deref(),
                groups: &groups,
                lifecycles: &lifecycles,
                max_depth: self.max_depth,
            })
            .await
            .map_err(|error| ToolError::from_package_report(error, &self.target))?;

        if let Some(transitive) = &report.dependencies.transitive {
            let graph = &transitive.graph;
            if graph.edges.iter().any(|edge| {
                edge.to_index as usize >= graph.nodes.len()
                    || edge
                        .from_index
                        .is_some_and(|index| index as usize >= graph.nodes.len())
            }) {
                return Err(ToolError::from_package_report(
                    ApiError::MalformedResponse,
                    &self.target,
                ));
            }
        }
        Ok(DependencyOutcome {
            query: self,
            report,
        })
    }

    fn show_groups(&self) -> bool {
        self.group_lifecycles().next().is_some()
    }

    fn group_lifecycles(&self) -> impl Iterator<Item = DependencyLifecycle> + '_ {
        // TypeScript keeps runtime in the filter echo but omits it from concrete group selectors.
        self.lifecycles
            .iter()
            .copied()
            .filter(|lifecycle| *lifecycle != DependencyLifecycle::Runtime)
    }
}

impl DependencyOutcome {
    pub fn json(&self) -> serde_json::Value {
        serde_json::to_value(self.project(false)).expect("serializable dependency evidence")
    }
}

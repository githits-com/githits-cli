//! Shared target selection for guidance detection, enrollment and removal.

use super::{Paths, Profile, Scope};
use crate::mcp_skill::{self, SkillRoots};
use serde::Deserialize;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

mod block;
mod links;
pub(super) mod mutation;
#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Guidance {
    marker: String,
    block: String,
    historical_block_hashes: Vec<String>,
    cli_block: String,
    historical_cli_block_hashes: Vec<String>,
    vscode_header: String,
    cli_vscode_header: String,
    historical: BTreeMap<String, SkillRoots>,
    instructions: BTreeMap<String, BTreeMap<String, String>>,
}

static GUIDANCE: LazyLock<Guidance> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../data/init-guidance.json"))
        .expect("checked-in guidance")
});
pub(super) fn marker() -> &'static str {
    &GUIDANCE.marker
}

static SKILLS: LazyLock<mcp_skill::SkillData> = LazyLock::new(mcp_skill::data);

// The catalog uses slash-separated names. Join each component so displayed
// paths use the host separator, including reference-only changes on Windows.
fn catalog_path(relative: &str) -> PathBuf {
    relative.split('/').collect()
}

pub(super) type Files = &'static [(&'static str, &'static str)];
macro_rules! skill {
    ($name:literal,$reference:literal) => {
        &[
            (
                "SKILL.md",
                include_str!(concat!("../../../../skills/", $name, "/SKILL.md")),
            ),
            (
                $reference,
                include_str!(concat!("../../../../skills/", $name, "/", $reference)),
            ),
        ]
    };
}
const MCP: &str = "githits-mcp";
const MCP_FILES: Files = &[("SKILL.md", mcp_skill::BUNDLED)];
pub(super) const CATALOG: &[(&str, Files)] = &[
    (
        "githits-code",
        skill!("githits-code", "references/code-and-docs.md"),
    ),
    (MCP, MCP_FILES),
    (
        "githits-onboarding",
        skill!("githits-onboarding", "references/troubleshooting.md"),
    ),
    (
        "githits-package",
        skill!("githits-package", "references/package.md"),
    ),
];

#[derive(Clone, Copy)]
enum Kind {
    Skill(&'static str, Files),
    /// `cli` selects the CLI-only block, which never replaces another block.
    Block {
        vscode: bool,
        cli: bool,
    },
}

struct Target {
    path: PathBuf,
    kind: Kind,
}

fn skill_matches(name: &str, installed: &str, content: &str) -> bool {
    if name == MCP {
        mcp_skill::inspect_managed(installed).is_some_and(|(_, body)| body == content)
    } else {
        installed == content
    }
}

impl Target {
    fn current(&self) -> bool {
        match self.kind {
            Kind::Skill(name, files) => files.iter().all(|(relative, content)| {
                let Ok(installed) =
                    fs::read_to_string(self.path.with_file_name(catalog_path(relative)))
                else {
                    return false;
                };
                skill_matches(name, &installed, content)
            }),
            Kind::Block { vscode, cli } => {
                fs::read_to_string(&self.path).is_ok_and(|text| block::current(&text, vscode, cli))
            }
        }
    }
}

fn roots<'a>(map: &'a BTreeMap<String, SkillRoots>, id: &str, scope: Scope) -> &'a [Vec<String>] {
    match map.get(id) {
        None => &[],
        Some(paths) if scope == Scope::User => &paths.user,
        Some(paths) => &paths.project,
    }
}

fn base(id: &str, scope: Scope, paths: &Paths<'_>) -> PathBuf {
    if scope == Scope::Project {
        paths.cwd.to_owned()
    } else if id == "gemini-cli" {
        paths.gemini_home()
    } else {
        paths.home.to_owned()
    }
}

fn instruction_path(id: &str, scope: Scope, paths: &Paths<'_>) -> Option<PathBuf> {
    let relative = GUIDANCE.instructions.get(id)?.get(scope.label())?;
    if scope == Scope::User && id == "codex-cli" {
        Some(super::join(&paths.codex_home(), "AGENTS.md"))
    } else if scope == Scope::User && id == "opencode" {
        Some(
            paths
                .xdg_agent_home(id, "OPENCODE_CONFIG_DIR")
                .join("AGENTS.md"),
        )
    } else if scope == Scope::User && id == "zed" {
        Some(super::join(&paths.zed_home(), "AGENTS.md"))
    } else {
        Some(base(id, scope, paths).join(catalog_path(relative)))
    }
}

/// Codex skips blank global instructions, but selects project files by name first.
pub(super) fn codex_override_notice(
    targets: &[(&str, Profile)],
    scope: Scope,
    paths: &Paths<'_>,
) -> Option<String> {
    if !targets.iter().any(|(id, _)| *id == "codex-cli") {
        return None;
    }
    let file = instruction_path("codex-cli", scope, paths)?.with_file_name("AGENTS.override.md");
    if !file.is_file()
        || (scope == Scope::User && fs::read_to_string(&file).ok()?.trim().is_empty())
    {
        return None;
    }
    Some(format!(
        "Codex reads {} instead of the adjacent AGENTS.md. Copy the GitHits block into the override file if you want Codex to use it.",
        paths.display(&file)
    ))
}

pub(super) struct Plan {
    active: Vec<Target>,
    historical: Vec<Target>,
}

pub(super) fn supports_skills(id: &str, scope: Scope) -> bool {
    !roots(&SKILLS.roots, id, scope).is_empty()
}

impl Plan {
    pub(super) fn current(&self) -> bool {
        self.active.iter().all(Target::current)
    }

    pub(super) fn skill_files(&self) -> impl Iterator<Item = PathBuf> + '_ {
        self.active.iter().flat_map(|target| {
            let files: Files = match target.kind {
                Kind::Skill(_, files) => files,
                Kind::Block { .. } => &[],
            };
            files
                .iter()
                .map(|(relative, _)| target.path.with_file_name(catalog_path(relative)))
        })
    }

    /// Instruction files that receive the managed GitHits block.
    pub(super) fn block_files(&self) -> impl Iterator<Item = &Path> + '_ {
        self.active
            .iter()
            .filter(|target| matches!(target.kind, Kind::Block { .. }))
            .map(|target| target.path.as_path())
    }

    pub(super) fn has_targets(&self) -> bool {
        !self.active.is_empty()
    }

    pub(super) fn new(
        agents: &[(&str, Profile)],
        scope: Scope,
        paths: &Paths<'_>,
        direct: bool,
    ) -> Self {
        let mut active = vec![];
        let mut blocks = vec![];
        let mut historical = vec![];
        let mut seen = HashSet::new();
        for &(id, profile) in agents {
            let base = base(id, scope, paths);
            for root in roots(&SKILLS.roots, id, scope) {
                let root = base.join(root.iter().collect::<PathBuf>());
                for &(name, files) in CATALOG {
                    let include = if direct {
                        matches!(name, "githits-code" | "githits-package")
                    } else {
                        profile == Profile::Local || name == MCP
                    };
                    if !include {
                        continue;
                    }
                    let path = root.join(name).join("SKILL.md");
                    if seen.insert(path.clone()) {
                        active.push(Target {
                            path,
                            kind: Kind::Skill(name, files),
                        });
                    }
                }
            }
            if let Some(path) = instruction_path(id, scope, paths)
                && seen.insert(path.clone())
            {
                blocks.push(Target {
                    path,
                    kind: Kind::Block {
                        vscode: matches!(id, "vscode" | "vscode-insiders") && scope == Scope::User,
                        cli: direct,
                    },
                });
            }
            if direct {
                continue;
            }
            for root in roots(&GUIDANCE.historical, id, scope) {
                let path = base
                    .join(root.iter().collect::<PathBuf>())
                    .join(MCP)
                    .join("SKILL.md");
                if seen.insert(path.clone()) {
                    historical.push(Target {
                        path,
                        kind: Kind::Skill(MCP, MCP_FILES),
                    });
                }
            }
        }
        active.extend(blocks);
        Self { active, historical }
    }
}

pub(super) fn status(id: &str, scope: Scope, profile: Profile, paths: &Paths<'_>) -> &'static str {
    let plan = Plan::new(&[(id, profile)], scope, paths, false);
    if !plan.has_targets() {
        "not_supported"
    } else if plan.current()
        && plan.historical.iter().all(|target| {
            !links::present(&target.path)
                || links::Protected::new(&plan.active)
                    .retained_by(target)
                    .is_some()
        })
    {
        "already_configured"
    } else {
        "needs_setup"
    }
}

/// Resolve labels from the same declared files and profiles used by installation.
pub(super) fn owners<'a>(
    agents: &[(&'a str, Profile)],
    scope: Scope,
    paths: &Paths<'_>,
) -> BTreeMap<PathBuf, Vec<&'a str>> {
    let mut owners = BTreeMap::<_, Vec<_>>::new();
    for &agent in agents {
        for target in Plan::new(&[agent], scope, paths, false).active {
            match target.kind {
                Kind::Skill(_, files) => {
                    for (name, _) in files {
                        owners
                            .entry(target.path.with_file_name(catalog_path(name)))
                            .or_default()
                            .push(agent.0);
                    }
                }
                Kind::Block { .. } => owners.entry(target.path).or_default().push(agent.0),
            }
        }
    }
    owners
}

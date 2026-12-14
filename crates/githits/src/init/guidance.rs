//! Read-only checks for the same packaged skills and instruction blocks as guided setup.

use super::{Profile, Scope};
use crate::mcp_skill::{self, SkillRoots};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::LazyLock;

#[derive(Deserialize)]
struct Guidance {
    marker: String,
    block: String,
    historical: BTreeMap<String, SkillRoots>,
    instructions: BTreeMap<String, BTreeMap<String, String>>,
}

static GUIDANCE: LazyLock<Guidance> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../data/init-guidance.json"))
        .expect("checked-in guidance")
});
static SKILLS: LazyLock<mcp_skill::SkillData> = LazyLock::new(mcp_skill::data);

macro_rules! skill_files {
    ($($path:literal),*) => {&[$(($path, include_bytes!(concat!("../../../../skills/", $path)).as_slice())),*]};
}
pub(super) const LOCAL_FILES: &[(&str, &[u8])] = skill_files!(
    "githits-code/SKILL.md",
    "githits-code/references/code-and-docs.md",
    "githits-onboarding/SKILL.md",
    "githits-onboarding/references/troubleshooting.md",
    "githits-package/SKILL.md",
    "githits-package/references/package.md"
);

fn skill_current(root: &Path, profile: Profile) -> bool {
    let Ok(installed) = fs::read(root.join("githits-mcp/SKILL.md")) else {
        return false;
    };
    mcp_skill::inspect_managed(&String::from_utf8_lossy(&installed))
        .is_some_and(|(_, body)| body == mcp_skill::BUNDLED)
        && (profile == Profile::Remote
            || LOCAL_FILES.iter().all(|(path, bytes)| {
                fs::read(root.join(path)).is_ok_and(|content| content == *bytes)
            }))
}

fn instruction_current(path: &Path) -> bool {
    let Ok(text) = fs::read(path) else {
        return false;
    };
    // User-authored bytes outside the managed block may use a legacy encoding.
    let text = String::from_utf8_lossy(&text);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let marker = &GUIDANCE.marker;
    let block = format!("{marker}\n{}\n{marker}", GUIDANCE.block.trim());
    // The first complete managed block is the one the installer would replace.
    for (offset, _) in text.match_indices(marker) {
        if offset > 0 && !text[..offset].ends_with('\n') {
            continue;
        }
        let rest = &text[offset + marker.len()..];
        if !rest.starts_with(['\r', '\n']) {
            continue;
        }
        return text[offset..].strip_prefix(&block).is_some_and(|tail| {
            tail.is_empty() || tail.starts_with('\n') || tail.starts_with("\r\n")
        });
    }
    false
}

fn roots<'a>(map: &'a BTreeMap<String, SkillRoots>, id: &str, scope: Scope) -> &'a [Vec<String>] {
    match map.get(id) {
        None => &[],
        Some(paths) if scope == Scope::User => &paths.user,
        Some(paths) => &paths.project,
    }
}

pub(super) fn status(id: &str, scope: Scope, profile: Profile, base: &Path) -> &'static str {
    let active = roots(&SKILLS.roots, id, scope);
    let instruction = GUIDANCE
        .instructions
        .get(id)
        .and_then(|paths| paths.get(scope.label()));
    if active.is_empty() && instruction.is_none() {
        return "not_supported";
    }
    if active.iter().all(|path| {
        skill_current(
            &base.join(path.iter().collect::<std::path::PathBuf>()),
            profile,
        )
    }) && instruction.is_none_or(|path| instruction_current(&base.join(path)))
        && roots(&GUIDANCE.historical, id, scope).iter().all(|path| {
            !base
                .join(path.iter().collect::<std::path::PathBuf>())
                .join("githits-mcp/SKILL.md")
                .exists()
        })
    {
        "already_configured"
    } else {
        "needs_setup"
    }
}

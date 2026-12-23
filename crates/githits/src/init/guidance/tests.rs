use super::mutation::{Effect, Failure, Outcome};
use super::*;
use crate::init::config::file::Error;
use Profile::{Local, Remote};
use Scope::{Project, User};
use serde_json::{Value, json};
use std::process::Command;

fn write(path: &Path, content: impl AsRef<[u8]>) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

fn paths(base: &Path) -> Paths<'_> {
    Paths {
        home: base,
        cwd: base,
        variable: &|_| None,
    }
}

fn link_dir(target: &Path, link: &Path) {
    fs::create_dir_all(link.parent().unwrap()).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    assert!(
        Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(link.components().collect::<PathBuf>())
            .arg(target.components().collect::<PathBuf>())
            .output()
            .unwrap()
            .status
            .success()
    );
}

fn success(out: Outcome) -> Vec<Effect> {
    assert!(out.failures.is_empty(), "{out:?}");
    out.changes
        .into_iter()
        .map(|change| change.effect)
        .collect()
}

#[test]
fn markers_preserve_surrounding_bytes() {
    let marker = &GUIDANCE.marker;
    let old = format!("{marker}\nstale\n{marker}");
    for eol in ["\n", "\r\n"] {
        for before in ["", "\u{feff}", "\u{feff}# Hello  \n\n\nBody  \n", "A\n\n"] {
            let before = before.replace('\n', eol);
            let orphan = format!("{before}{marker}{eol}My instructions  {eol}");
            let new = block::install(&orphan, false, false).unwrap();
            assert!(block::current(&new, false, false));
            assert_eq!(block::install(&new, false, false), None);
            assert_eq!(block::remove(&new, false), Some(orphan));
            let stale = format!("{before}{}{eol}Tail  {eol}\t", old.replace('\n', eol));
            let updated = block::install(&stale, false, false).unwrap();
            assert_eq!(
                updated,
                stale.replace("stale", &GUIDANCE.block.replace('\n', eol))
            );
            assert_eq!(
                block::remove(&updated, false).unwrap(),
                format!("{before}Tail  {eol}\t")
            );
        }
    }
    for (before, after, expected) in [
        ("A\n\n", "B\n", "A\n\nB\n"),
        ("A\n\n", "---\n", "A\n\n---\n"),
        ("A\n\n", "\nB\n", "A\n\nB\n"),
        ("A\n\n", "", "A\n"),
        ("A\n\n\n", "", "A\n\n"),
        ("\u{feff}", "", ""),
    ] {
        assert_eq!(
            block::remove(&format!("{before}{old}\n{after}"), false).unwrap(),
            expected
        );
    }
    let second = format!("{old}\n\n{old}\n");
    assert_eq!(block::remove(&second, false).unwrap(), format!("\n{old}\n"));
    let vscode = block::install("\u{feff}", true, false).unwrap();
    assert!(vscode.starts_with("\u{feff}---"));
    assert_eq!(block::remove(&vscode, true).unwrap(), "");
}

#[test]
fn cli_block_never_replaces_another_block() {
    let marker = &GUIDANCE.marker;
    let file = |body: &str| format!("Notes\n\n{marker}\n{body}\n{marker}\n");
    let previous_mcp = "Use GitHits for open-source dependency code navigation, research, documentation, package data, vulnerabilities, upgrade reviews, changelogs, code diffs between versions or refs, and package dependencies. You can also use it to inspect locally installed open-source dependencies more effectively. Use it for OSS examples and package questions too. Read the `githits-mcp` skill before external lookups; if absent, call GitHits `quick_start` once per session before other GitHits tools. Inspect workspace, private and modified code locally. If GitHits is unavailable or lacks the needed version or content, use another source and state the gap.";
    assert_eq!(
        block::install("Notes\n", false, true).unwrap(),
        file(&GUIDANCE.cli_block)
    );
    for kept in [&GUIDANCE.block[..], previous_mcp, "my own GitHits notes"] {
        assert_eq!(block::install(&file(kept), false, true), None);
        assert!(block::current(&file(kept), false, true));
    }
    assert_eq!(
        block::install(&file(&GUIDANCE.cli_block), false, true),
        None
    );
    for replaced in [&GUIDANCE.cli_block[..], previous_mcp] {
        assert_eq!(
            block::install(&file(replaced), false, false).unwrap(),
            file(&GUIDANCE.block)
        );
        assert!(!block::current(&file(replaced), false, false));
    }
    let cli_vscode = block::install("", true, true).unwrap();
    assert!(cli_vscode.starts_with(GUIDANCE.cli_vscode_header.trim()));
    assert_eq!(block::remove(&cli_vscode, true).unwrap(), "");
    // Whitespace edits make a CLI block the user's own.
    let edited = format!("    {}\n", GUIDANCE.cli_block);
    assert_eq!(block::install(&file(&edited), false, true), None);
    // Header-like text is only disposable in the VS Code user file.
    let headed = format!(
        "{}\n\n{marker}\n{}\n{marker}\n",
        GUIDANCE.cli_vscode_header, GUIDANCE.block
    );
    assert_eq!(
        block::remove(&headed, false).unwrap(),
        format!("{}\n", GUIDANCE.cli_vscode_header)
    );
}

#[test]
fn previous_block_after_orphan_upgrades_with_any_line_ending() {
    let marker = &GUIDANCE.marker;
    let previous = "Use GitHits for open-source dependency code navigation, research, documentation, package data, vulnerabilities, upgrade reviews, changelogs, code diffs between versions or refs, and package dependencies. You can also use it to inspect locally installed open-source dependencies more effectively. Use it for OSS examples and package questions too. Read the `githits-mcp` skill before external lookups; if absent, call GitHits `quick_start` once per session before other GitHits tools. Inspect workspace, private and modified code locally. If GitHits is unavailable or lacks the needed version or content, use another source and state the gap.";
    for eol in ["\n", "\r\n"] {
        for bom in ["", "\u{feff}"] {
            let original = format!("{bom}Intro{eol}{marker}{eol}User text{eol}");
            let prior = format!("{original}{eol}{marker}{eol}{previous}{eol}{marker}{eol}");
            let upgraded = block::install(&prior, false, false).unwrap();
            assert!(upgraded.contains(&format!("{eol}User text{eol}")));
            assert!(block::current(&upgraded, false, false));
            assert!(block::current(&upgraded, false, true));
            assert_eq!(block::install(&upgraded, false, false), None);
            assert_eq!(block::remove(&upgraded, false).unwrap(), original);
        }
    }
}

#[test]
fn block_change_swaps_only_an_exact_githits_header() {
    let marker = &GUIDANCE.marker;
    let with =
        |header: &str, body: &str| format!("{}\n\n{marker}\n{body}\n{marker}\n", header.trim());
    let (mcp, cli) = (&GUIDANCE.vscode_header, &GUIDANCE.cli_vscode_header);
    let mcp_file = with(mcp, &GUIDANCE.block);
    assert_eq!(
        block::install(&with(cli, &GUIDANCE.cli_block), true, false).unwrap(),
        mcp_file
    );
    assert_eq!(
        block::install(&with(cli, &GUIDANCE.block), true, false).unwrap(),
        mcp_file
    );
    assert!(block::current(&mcp_file, true, false));
    assert!(!block::current(&with(cli, &GUIDANCE.block), true, false));
    let custom = with("---\nname: Mine\n---", &GUIDANCE.cli_block);
    assert_eq!(
        block::install(&custom, true, false).unwrap(),
        with("---\nname: Mine\n---", &GUIDANCE.block)
    );
    assert_eq!(block::install(&mcp_file, true, true), None);
}

#[test]
fn direct_plan_installs_cli_block_and_keeps_mcp_block() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let marker = &GUIDANCE.marker;
    let plan = Plan::new(&[("claude-code", Local)], Project, &paths, true);
    assert_eq!(
        plan.block_files().collect::<Vec<_>>(),
        [base.join("CLAUDE.md").as_path()]
    );
    success(plan.install());
    assert_eq!(
        fs::read_to_string(base.join("CLAUDE.md")).unwrap(),
        format!("{marker}\n{}\n{marker}\n", GUIDANCE.cli_block)
    );
    let mcp = format!("{marker}\n{}\n{marker}\n", GUIDANCE.block);
    write(&base.join("CLAUDE.md"), &mcp);
    assert!(plan.current());
    success(plan.install());
    assert_eq!(fs::read_to_string(base.join("CLAUDE.md")).unwrap(), mcp);
}

#[test]
fn recover_orphan_after_older_setup() {
    let marker = &GUIDANCE.marker;
    let original = format!("Intro\n{marker}\nUser text\n");
    let historical = "GitHits is installed for public OSS/package evidence. Prefer the `githits-mcp` skill when available; otherwise call GitHits `quick_start` once before choosing tools.";
    for body in [&GUIDANCE.block[..], historical] {
        let prior = format!("{original}\n{marker}\n{body}\n{marker}\n");
        assert_eq!(block::remove(&prior, false).unwrap(), original);
        let new = block::install(&prior, false, false).unwrap_or(prior);
        assert!(block::current(&new, false, false));
        assert_eq!(block::remove(&new, false).unwrap(), original);
    }
}

#[test]
fn repair_and_cleanup_wait_for_verification() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let plan = Plan::new(&[("cline", Local), ("junie", Remote)], User, &paths, false);
    let stale = base.join(".junie/skills/githits-mcp/SKILL.md");
    let blocked = base.join(".cline/skills/githits-mcp/SKILL.md");
    write(&stale, "old");
    fs::create_dir_all(&blocked).unwrap();
    let mut out = Outcome::default();
    plan.finish(&mut out);
    assert!(matches!(out.failures.as_slice(), [Failure::Verification]));
    assert!(stale.exists());
    let out = plan.install();
    assert!(
        matches!(out.failures.as_slice(),[Failure::Cleanup(path,Error::Write(_),_)] if *path==blocked)
    );
    assert!(!stale.exists());
    fs::remove_dir(blocked).unwrap();
    let reference = base.join(".agents/skills/githits-code/references/code-and-docs.md");
    fs::remove_file(&reference).unwrap();
    assert_eq!(status("cline", User, Local, &paths), "needs_setup");
    let repair = plan.install();
    // Path equality treats mixed separators as equivalent on Windows.
    assert_eq!(
        repair.changes[0].path.as_os_str(),
        reference.components().collect::<PathBuf>().as_os_str()
    );
    assert_eq!(success(repair)[0], Effect::Created);
    assert_eq!(status("cline", User, Local, &paths), "already_configured");
    assert!(
        success(plan.install())
            .iter()
            .all(|effect| *effect == Effect::Unchanged)
    );
}

#[test]
fn retained_vscode_channel_protects_shared_instructions() {
    let dir = tempfile::tempdir().unwrap();
    let paths = paths(dir.path());
    let file = dir
        .path()
        .join(".copilot/instructions/githits.instructions.md");
    for (removed, retained) in [("vscode-insiders", "vscode"), ("vscode", "vscode-insiders")] {
        assert!(
            Plan::new(&[(removed, Local)], User, &paths, false)
                .install()
                .failures
                .is_empty()
        );
        let original = fs::read_to_string(&file).unwrap();
        assert!(original.starts_with(GUIDANCE.vscode_header.trim()));
        assert!(
            Plan::uninstall(&[removed], &[retained], User, &paths)
                .failures
                .is_empty()
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
    }
}

#[test]
fn nested_instruction_rows_use_native_separators() {
    let dir = tempfile::tempdir().unwrap();
    let paths = paths(dir.path());
    let plan = Plan::new(&[("vscode", Local)], User, &paths, false);
    let expected = dir
        .path()
        .join(".copilot")
        .join("instructions")
        .join("githits.instructions.md");
    for out in [
        plan.install(),
        Plan::uninstall(&["vscode"], &[], User, &paths),
    ] {
        assert!(out.failures.is_empty(), "{out:?}");
        assert!(
            out.changes
                .iter()
                .any(|row| row.path.as_os_str() == expected.as_os_str()),
            "{out:?}"
        );
    }
}

#[test]
fn failed_instruction_step_preserves_earlier_changes() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let plan = Plan::new(&[("cursor", Remote)], Project, &paths, false);
    let path = base.join("AGENTS.md");
    write(&path, b"\xff");
    let out = plan.install();
    assert_eq!(out.changes.len(), 1);
    assert!(matches!(out.failures.as_slice(),[Failure::Install(p,Error::InvalidUtf8)] if *p==path));
    assert_eq!(
        success(Plan::uninstall(&["cursor"], &[], Project, &paths)).last(),
        Some(&Effect::Unchanged)
    );
    let bytes = format!("x\n{}\n", block::install("", false, false).unwrap());
    let mut bytes = bytes.into_bytes();
    bytes[0] = 255;
    write(&path, &bytes);
    assert_eq!(status("cursor", Project, Remote, &paths), "needs_setup");
    let out = Plan::uninstall(&["cursor"], &[], Project, &paths);
    assert!(matches!(
        out.failures.as_slice(),
        [Failure::Cleanup(_, Error::InvalidUtf8, _)]
    ));
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn linked_skill_migration_and_protection() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let shared = base.join(".agents/skills/githits-mcp");
    let skill = shared.join("SKILL.md");
    write(&skill, "old");
    let historical = base.join(".junie/skills/githits-mcp");
    link_dir(&shared, &historical);
    link_dir(shared.parent().unwrap(), &base.join(".cline/skills"));
    let plan = Plan::new(&[("junie", Remote), ("cline", Remote)], User, &paths, false);
    success(plan.install());
    assert!(historical.symlink_metadata().is_err());
    assert!(skill.exists());
    assert_eq!(status("cline", User, Remote, &paths), "already_configured");
    let claude = base.join(".claude/skills/githits-mcp");
    link_dir(&shared, &claude);
    let out = Plan::uninstall(&["codex-cli"], &["claude-code"], User, &paths);
    assert_eq!(out.protected.len(), 1);
    assert!(skill.exists());
    success(Plan::uninstall(
        &["claude-code"],
        &["codex-cli"],
        User,
        &paths,
    ));
    assert!(claude.symlink_metadata().is_err());
    assert!(skill.exists());
}

#[test]
fn bulk_removal_unlinks_dangling_skill_directories() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let shared = base.join(".agents/skills/githits-mcp");
    let link = base.join(".kiro/skills/githits-mcp");
    write(&shared.join("SKILL.md"), "old");
    link_dir(&shared, &link);
    let out = Plan::uninstall(&["cursor", "kiro"], &[], User, &paths);
    assert!(
        out.changes
            .iter()
            .any(|change| change.path == link && change.effect == Effect::Removed)
    );
    success(out);
    assert!(link.symlink_metadata().is_err());
    success(Plan::new(&[("kiro", Remote)], User, &paths, false).install());
    assert!(link.join("SKILL.md").exists());
}

#[cfg(unix)]
#[test]
fn file_links_keep_targets_and_permissions() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let skill = base.join(".agents/skills/githits-mcp/SKILL.md");
    let block = base.join("AGENTS.md");
    let target = base.join("mine");
    let instruction = base.join("instructions");
    fs::create_dir_all(skill.parent().unwrap()).unwrap();
    symlink(&target, &skill).unwrap();
    symlink(&instruction, &block).unwrap();
    let plan = Plan::new(&[("cursor", Remote)], Project, &paths, false);
    assert!(matches!(
        plan.install().failures.as_slice(),
        [Failure::Install(path, Error::Dangling { .. })] if path == &skill
    ));
    write(&target, "old");
    fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
    write(&instruction, "");
    success(plan.install());
    assert!(skill.is_symlink() && block.is_symlink());
    assert_eq!(
        target.metadata().unwrap().permissions().mode() & 0o777,
        0o600
    );
    success(Plan::uninstall(&["cursor"], &[], Project, &paths));
    assert!(!skill.is_symlink() && target.exists());
    assert!(block.is_symlink() && fs::read(instruction).unwrap().is_empty());
}

fn snapshot(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut dirs = vec![root.to_owned()];
    while let Some(dir) = dirs.pop() {
        for file in fs::read_dir(dir).unwrap() {
            let path = file.unwrap().path();
            if path.is_dir() {
                dirs.push(path);
            } else {
                files.insert(
                    path.strip_prefix(root).unwrap().to_owned(),
                    fs::read(path).unwrap(),
                );
            }
        }
    }
    files
}

#[test]
#[ignore = "requires Bun and the TypeScript workspace"]
fn compare_init_hosts_guidance() {
    let bun = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|p| p.join(if cfg!(windows) { "bun.exe" } else { "bun" }))
        .find(|p| p.is_file())
        .unwrap();
    let script =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/compare-init-guidance.ts");
    for scope in [User, Project] {
        for (agents, mode) in [
            (
                vec![
                    ("cursor", Remote),
                    ("vscode", Local),
                    ("junie", Remote),
                    ("cline", Local),
                ],
                "install",
            ),
            (
                vec![
                    ("claude-code", Remote),
                    ("codex-cli", Remote),
                    ("gemini-cli", Remote),
                    ("google-antigravity", Remote),
                ],
                "install",
            ),
            (vec![("vscode-insiders", Remote)], "install"),
            (vec![("codex-cli", Local), ("vscode", Local)], "direct"),
        ] {
            let selection: Vec<_> = agents
                .iter()
                .map(|(id, profile)| (*id, if *profile == Local { "local" } else { "remote" }))
                .collect();
            let ids: Vec<_> = agents.iter().map(|(id, _)| *id).collect();
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path();
            let ts = root.join("oracle");
            let native = root.join("native");
            let project = root.join("cwd");
            fs::create_dir(&project).unwrap();
            let bin = root.join("bin");
            fs::create_dir(&bin).unwrap();
            for base in [&ts, &native] {
                fs::create_dir(base).unwrap();
                write(&base.join(".junie/skills/githits-mcp/SKILL.md"), "old");
                write(&base.join("AGENTS.md"), "User text\n");
                write(&base.join(".agents/skills/githits-code/notes"), "Keep me\n");
            }
            let (native_home, native_cwd) = if scope == User {
                (&native, &project)
            } else {
                (&project, &native)
            };
            let native_paths = Paths {
                home: native_home,
                cwd: native_cwd,
                variable: &|_| None,
            };
            let plan = Plan::new(&agents, scope, &native_paths, mode == "direct");
            for (attempt, action) in [mode, mode, mode, "remove", "remove"]
                .into_iter()
                .enumerate()
            {
                if attempt == 2 {
                    for base in [&native, &ts] {
                        let reference =
                            base.join(".agents/skills/githits-code/references/code-and-docs.md");
                        if reference.exists() {
                            fs::remove_file(&reference).unwrap();
                        }
                    }
                }
                let (home, cwd) = if scope == User {
                    (&ts, &project)
                } else {
                    (&project, &ts)
                };
                let mut cmd = Command::new(&bun);
                cmd.env_clear()
                    .env("HOME", home)
                    .env("USERPROFILE", home)
                    .env("PATH", &bin)
                    .env("INIT_FIXTURE", "guidance")
                    .env("BUN_RUNTIME_TRANSPILER_CACHE_PATH", "0")
                    .current_dir(cwd)
                    .arg(&script)
                    .arg(scope.label())
                    .arg(action)
                    .arg(serde_json::to_string(&selection).unwrap());
                #[cfg(windows)]
                cmd.env("SystemRoot", std::env::var_os("SystemRoot").unwrap())
                    .env("TEMP", root)
                    .env("TMP", root);
                let out = cmd.output().unwrap();
                assert!(
                    out.status.success(),
                    "{}",
                    String::from_utf8_lossy(&out.stderr)
                );
                let expected: Vec<Value> = serde_json::from_slice(&out.stdout).unwrap();
                let result = if action == "remove" {
                    Plan::uninstall(&ids, &[], scope, &native_paths)
                } else {
                    plan.install()
                };
                assert!(result.failures.is_empty(), "{result:?}");
                let rows: Vec<_> = result
                    .changes
                    .iter()
                    .map(|row| {
                        json!([
                            row.path.strip_prefix(&native).unwrap(),
                            if row.skill { "skill" } else { "managed-block" },
                            format!("{:?}", row.effect).to_lowercase()
                        ])
                    })
                    .collect();
                assert_eq!(rows, expected, "{selection:?} {action} {attempt}");
                let got = snapshot(&native);
                let want = snapshot(&ts);
                assert!(
                    got.keys().eq(want.keys()),
                    "{:?} vs {:?}",
                    got.keys(),
                    want.keys()
                );
                for (key, bytes) in want {
                    assert!(got[&key] == bytes, "{key:?} {action} {attempt}");
                }
            }
        }
    }
}

#[test]
fn utf16_markers_are_not_absence_and_blank_files_are_removed() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let file = base.join("AGENTS.md");
    let text = block::install("", false, false).unwrap();
    let utf16: Vec<_> = format!("\u{feff}{text}")
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    write(&file, &utf16);
    let uninstall = || Plan::uninstall(&["cursor"], &[], Project, &paths);
    assert!(matches!(
        uninstall().failures.as_slice(),
        [Failure::Cleanup(_, Error::InvalidUtf8, _)]
    ));
    assert_eq!(fs::read(&file).unwrap(), utf16);
    write(&file, format!("  \n{text}"));
    success(uninstall());
    assert!(!file.exists());
}

#[test]
fn empty_linked_historical_directory_is_not_an_installed_skill() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let plan = Plan::new(&[("junie", Remote)], User, &paths, false);
    success(plan.install());
    let link = base.join(".junie/skills/githits-mcp");
    let unrelated = base.join("other");
    write(&unrelated.join("notes"), "untouched");
    link_dir(&unrelated, &link);
    assert_eq!(status("junie", User, Remote, &paths), "already_configured");
    success(plan.install());
    assert!(link.is_symlink());
}

#[cfg(unix)]
#[test]
fn a_protected_file_can_depend_on_another_agents_directory_link() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let claude = base.join(".claude/skills/githits-mcp");
    let codex = base.join(".agents/skills/githits-mcp/SKILL.md");
    write(&base.join("dotfiles/SKILL.md"), "kept");
    link_dir(&base.join("dotfiles"), &claude);
    fs::create_dir_all(codex.parent().unwrap()).unwrap();
    symlink(claude.join("SKILL.md"), &codex).unwrap();
    success(Plan::uninstall(
        &["claude-code"],
        &["codex-cli"],
        User,
        &paths,
    ));
    assert_eq!(fs::read_to_string(codex).unwrap(), "kept");
}

#[cfg(unix)]
#[test]
fn linked_reference_directory_keeps_unrelated_files() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let refs = base.join("refs");
    write(&refs.join("notes"), "keep");
    link_dir(&refs, &base.join(".agents/skills/githits-code/references"));
    success(Plan::new(&[("cursor", Local)], User, &paths, false).install());
    assert!(refs.join("code-and-docs.md").exists());
    success(Plan::uninstall(&["cursor"], &[], User, &paths));
    assert!(!refs.join("code-and-docs.md").exists());
    assert!(refs.join("notes").exists());
}

#[cfg(unix)]
#[test]
fn dangling_reference_refuses_before_changing_entrypoint() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let skill = base.join(".agents/skills/githits-code");
    fs::create_dir_all(skill.join("references")).unwrap();
    symlink(
        base.join("missing"),
        skill.join("references/code-and-docs.md"),
    )
    .unwrap();
    let out = Plan::new(&[("cursor", Local)], User, &paths, false).install();
    assert!(matches!(
        out.failures.as_slice(),
        [Failure::Install(path, Error::Dangling { .. })] if path == &skill.join("references/code-and-docs.md")
    ));
    assert!(!skill.join("SKILL.md").exists());
    assert!(out.changes.is_empty());
}

#[test]
fn vscode_header_is_seeded_for_whitespace_only_files() {
    let source = "\u{feff} \r\n";
    let installed = block::install(source, true, false).unwrap();
    assert!(installed.starts_with("\u{feff}---\r\n"));
    assert!(installed.contains("applyTo:"));
    assert_eq!(block::remove(&installed, true).unwrap(), "");
}

#[test]
fn retain_reference_removal_when_entrypoint_cannot_be_removed() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let skill = base.join(".agents/skills/githits-code");
    let reference = skill.join("references/code-and-docs.md");
    write(&reference, "owned");
    fs::create_dir_all(skill.join("SKILL.md")).unwrap();
    let result = Plan::uninstall(&["cursor"], &[], User, &paths);
    assert!(!reference.exists());
    assert_eq!(result.failures.len(), 1);
    assert!(
        result
            .changes
            .iter()
            .any(|change| change.path == reference && change.effect == Effect::Removed)
    );
}

#[cfg(unix)]
#[test]
fn historical_cleanup_keeps_intermediate_links_needed_by_active_skill() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let historical = base.join(".junie/skills/githits-mcp");
    let active = base.join(".agents/skills/githits-mcp/SKILL.md");
    let intermediate = base.join("intermediate");
    write(&base.join("dotfiles/SKILL.md"), "old");
    link_dir(&base.join("dotfiles"), &historical);
    fs::create_dir_all(active.parent().unwrap()).unwrap();
    symlink(historical.join("SKILL.md"), &intermediate).unwrap();
    symlink(&intermediate, &active).unwrap();
    let plan = Plan::new(&[("junie", Remote)], User, &paths, false);
    success(plan.install());
    assert!(active.exists());
    assert_eq!(status("junie", User, Remote, &paths), "already_configured");
}

#[test]
fn parent_file_means_no_skill_to_remove() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    write(&base.join(".junie"), "unrelated");
    assert!(
        success(Plan::uninstall(&["junie"], &[], User, &paths))
            .iter()
            .all(|effect| *effect == Effect::Unchanged)
    );
    assert_eq!(
        fs::read_to_string(base.join(".junie")).unwrap(),
        "unrelated"
    );
}

#[cfg(unix)]
#[test]
fn parent_traversal_keeps_both_the_link_and_the_destination() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let active = base.join(".agents/skills/githits-mcp/SKILL.md");
    let old = base.join(".junie/skills/githits-mcp/SKILL.md");
    let alias = base.join(".claude/skills/githits-mcp");
    let nested = base.join(".junie/skills/nested");
    fs::create_dir_all(&nested).unwrap();
    write(&nested.join("SKILL.md"), "alias");
    link_dir(&nested, &alias);
    write(&old, "mine");
    fs::create_dir_all(active.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(
        "../../../.claude/skills/githits-mcp/../githits-mcp/SKILL.md",
        &active,
    )
    .unwrap();
    assert_eq!(fs::read(&active).unwrap(), b"mine");
    success(Plan::uninstall(
        &["junie", "claude-code"],
        &["codex-cli"],
        User,
        &paths,
    ));
    assert_eq!(fs::read(&active).unwrap(), b"mine");
}

#[cfg(unix)]
#[test]
fn case_variants_are_protected_only_when_they_resolve_to_the_same_entry() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let shared = base.join(".junie/skills/githits-mcp");
    let linked = base.join(".claude/skills/githits-mcp");
    let active = base.join(".agents/skills/githits-mcp/SKILL.md");
    write(&shared.join("SKILL.md"), "mine");
    link_dir(&shared, &linked);
    fs::create_dir_all(active.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(base.join(".claude/skills/GITHITS-MCP/skill.md"), &active).unwrap();
    let insensitive = active.exists();
    success(Plan::uninstall(
        &["junie", "claude-code"],
        &["codex-cli"],
        User,
        &paths,
    ));
    assert_eq!(linked.is_symlink(), insensitive);
    assert_eq!(shared.join("SKILL.md").exists(), insensitive);
}

#[test]
fn removal_identifies_the_only_remaining_reference() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    let reference = base.join(".agents/skills/githits-code/references/code-and-docs.md");
    write(&reference, "old");
    let out = Plan::uninstall(&["cursor"], &[], User, &paths);
    assert!(out.failures.is_empty());
    assert!(
        out.changes
            .iter()
            .any(|change| change.path == reference && change.effect == Effect::Removed)
    );
}

#[cfg(unix)]
#[test]
fn resolved_instruction_destinations_respect_volume_case_rules() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let disk = base.join("claude.md");
    let retained = Target {
        path: base.join("CLAUDE.md"),
        kind: Kind::Block {
            vscode: false,
            cli: false,
        },
    };
    let selected = Target {
        path: base.join("AGENTS.md"),
        kind: retained.kind,
    };
    write(&disk, "mine");
    std::os::unix::fs::symlink(&disk, &selected.path).unwrap();
    let insensitive = retained.path.exists();
    assert_eq!(
        links::Protected::new(&[retained])
            .retained_by(&selected)
            .is_some(),
        insensitive
    );
}

#[cfg(unix)]
#[test]
fn empty_instruction_target_survives_selected_or_unselected_alias() {
    for ids in [
        &["cursor", "claude-code"][..],
        &["claude-code", "cursor"],
        &["cursor"],
    ] {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path();
        let paths = paths(base);
        let target = base.join("AGENTS.md");
        let alias = base.join("CLAUDE.md");
        write(&target, block::install("", false, false).unwrap());
        std::os::unix::fs::symlink("AGENTS.md", &alias).unwrap();
        success(Plan::uninstall(ids, &[], Project, &paths));
        assert!(alias.is_symlink());
        assert_eq!(fs::read(&alias).unwrap(), b"");
        success(Plan::new(&[("claude-code", Remote)], Project, &paths, false).install());
        assert!(block::current(
            &fs::read_to_string(&target).unwrap(),
            false,
            false
        ));
    }
}

#[cfg(unix)]
#[test]
fn unreadable_historical_skill_requires_setup() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let paths = paths(base);
    success(Plan::new(&[("junie", Remote)], User, &paths, false).install());
    let old = base.join(".junie/skills/githits-mcp");
    let backing = base.join("dotfiles");
    for folder in [&old, &backing] {
        fs::create_dir_all(folder).unwrap();
        if folder == &backing {
            link_dir(folder, &old);
        }
        let path = old.join("SKILL.md");
        fs::set_permissions(folder, fs::Permissions::from_mode(0o000)).unwrap();
        let denied = path
            .symlink_metadata()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::PermissionDenied);
        let detected = status("junie", User, Remote, &paths);
        let result = Plan::uninstall(&["junie"], &["codex-cli"], User, &paths);
        fs::set_permissions(folder, fs::Permissions::from_mode(0o700)).unwrap();
        if denied {
            assert_eq!(detected, "needs_setup");
            assert!(!result.failures.is_empty());
            assert!(old.exists());
        }
        if folder == &old {
            fs::remove_dir(&old).unwrap();
        }
    }
}

#[test]
fn opencode_instructions_follow_the_config_directory_only_at_user_scope() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().join("project");
    let xdg = dir.path().join("custom");
    for override_dir in [None, Some("../profile")] {
        let paths = Paths {
            home: dir.path(),
            cwd: &cwd,
            variable: &|key| match key {
                "XDG_CONFIG_HOME" => Some(xdg.to_string_lossy().into_owned()),
                "OPENCODE_CONFIG_DIR" => override_dir.map(str::to_owned),
                _ => None,
            },
        };
        let expected = if override_dir.is_some() {
            dir.path().join("profile")
        } else {
            xdg.join("opencode")
        };
        assert_eq!(
            instruction_path("opencode", User, &paths),
            Some(expected.join("AGENTS.md"))
        );
        assert_eq!(
            instruction_path("opencode", Project, &paths),
            Some(cwd.join("AGENTS.md"))
        );
    }
}

#[test]
fn codex_user_instructions_follow_absolute_and_relative_codex_home() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let home = root.join("home");
    let cwd = root.join("work").join("project");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&cwd).unwrap();

    let abs_dir = root.join("custom-codex");
    let cases = [
        (
            abs_dir.to_string_lossy().into_owned(),
            abs_dir.join("AGENTS.md"),
        ),
        (
            "../relative-codex".to_owned(),
            root.join("work").join("relative-codex").join("AGENTS.md"),
        ),
    ];

    for (raw_codex_home, expected_instructions) in cases {
        let paths = Paths {
            home: &home,
            cwd: &cwd,
            variable: &|key| (key == "CODEX_HOME").then(|| raw_codex_home.clone()),
        };
        let default_instructions = home.join(".codex").join("AGENTS.md");
        write(&default_instructions, "default codex file\n");

        let plan = Plan::new(&[("codex-cli", Local)], User, &paths, false);
        assert_eq!(
            plan.block_files().collect::<Vec<_>>(),
            [expected_instructions.as_path()]
        );
        assert_eq!(
            owners(&[("codex-cli", Local)], User, &paths).get(&expected_instructions),
            Some(&vec!["codex-cli"])
        );
        assert!(!owners(&[("codex-cli", Local)], User, &paths).contains_key(&default_instructions));
        assert_eq!(status("codex-cli", User, Local, &paths), "needs_setup");

        success(plan.install());
        assert!(block::current(
            &fs::read_to_string(&expected_instructions).unwrap(),
            false,
            false
        ));
        assert!(home.join(".agents/skills/githits-mcp/SKILL.md").exists());
        assert!(
            !expected_instructions
                .parent()
                .unwrap()
                .join("skills")
                .exists()
        );
        assert_eq!(
            fs::read_to_string(&default_instructions).unwrap(),
            "default codex file\n"
        );
        assert_eq!(
            status("codex-cli", User, Local, &paths),
            "already_configured"
        );

        // Repair updates stale instructions under CODEX_HOME without touching default ~/.codex.
        write(
            &expected_instructions,
            format!(
                "User notes\n\n{}\nstale\n{}\n",
                GUIDANCE.marker, GUIDANCE.marker
            ),
        );
        assert_eq!(status("codex-cli", User, Local, &paths), "needs_setup");
        success(plan.install());
        let repaired = fs::read_to_string(&expected_instructions).unwrap();
        assert!(repaired.starts_with("User notes\n\n"));
        assert!(block::current(&repaired, false, false));
        assert_eq!(
            status("codex-cli", User, Local, &paths),
            "already_configured"
        );

        // Direct CLI skills plan targets CODEX_HOME/AGENTS.md too and preserves MCP block.
        let direct = Plan::new(&[("codex-cli", Local)], User, &paths, true);
        assert_eq!(
            direct.block_files().collect::<Vec<_>>(),
            [expected_instructions.as_path()]
        );
        success(direct.install());
        assert_eq!(
            fs::read_to_string(&expected_instructions).unwrap(),
            repaired
        );

        // Project scope stays at <cwd>/AGENTS.md and <cwd>/.agents/skills regardless of CODEX_HOME.
        let project_plan = Plan::new(&[("codex-cli", Remote)], Project, &paths, false);
        let project_agents = cwd.join("AGENTS.md");
        assert_eq!(
            project_plan.block_files().collect::<Vec<_>>(),
            [project_agents.as_path()]
        );
        success(project_plan.install());
        assert!(project_agents.exists());
        assert!(cwd.join(".agents/skills/githits-mcp/SKILL.md").exists());
        success(Plan::uninstall_project(&["codex-cli"], &paths));
        assert!(!project_agents.exists());
        assert!(expected_instructions.exists());

        // Uninstall removes the managed block from CODEX_HOME/AGENTS.md and keeps user notes & default file.
        assert!(Plan::has_removals(&["codex-cli"], User, &paths));
        success(Plan::uninstall(&["codex-cli"], &[], User, &paths));
        assert_eq!(
            fs::read_to_string(&expected_instructions).unwrap(),
            "User notes\n"
        );
        assert!(!home.join(".agents/skills/githits-mcp/SKILL.md").exists());
        assert_eq!(
            fs::read_to_string(&default_instructions).unwrap(),
            "default codex file\n"
        );
        assert!(!Plan::has_removals(&["codex-cli"], User, &paths));
    }
}

#[test]
fn gemini_home_moves_only_gemini_user_guidance() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let cwd = dir.path().join("project");
    let custom = dir.path().join("profile");
    let paths = Paths {
        home: &home,
        cwd: &cwd,
        variable: &|key| (key == "GEMINI_CLI_HOME").then(|| "../profile".into()),
    };
    let agents = [
        ("gemini-cli", Remote),
        ("google-antigravity", Remote),
        ("codex-cli", Remote),
    ];
    let plan = Plan::new(&agents, User, &paths, false);
    for root in [&home, &custom] {
        assert!(
            plan.skill_files()
                .any(|file| file == root.join(".agents/skills/githits-mcp/SKILL.md"))
        );
        assert!(
            plan.block_files()
                .any(|file| file == root.join(".gemini/GEMINI.md"))
        );
    }
    success(plan.install());
    success(Plan::uninstall(
        &["gemini-cli"],
        &["codex-cli", "google-antigravity"],
        User,
        &paths,
    ));
    for path in [".agents/skills/githits-mcp/SKILL.md", ".gemini/GEMINI.md"] {
        assert!(home.join(path).exists());
        assert!(!custom.join(path).exists());
    }
    let project = Plan::new(&agents[..1], Project, &paths, false);
    assert!(
        project
            .skill_files()
            .any(|file| file == cwd.join(".agents/skills/githits-mcp/SKILL.md"))
    );
    assert_eq!(
        project.block_files().collect::<Vec<_>>(),
        [cwd.join("GEMINI.md")]
    );
}

#[test]
fn empty_codex_home_uses_default_codex_instructions() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let cwd = dir.path().join("project");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&cwd).unwrap();

    for value in [None, Some("")] {
        let paths = Paths {
            home: &home,
            cwd: &cwd,
            variable: &|key| {
                (key == "CODEX_HOME")
                    .then_some(value)
                    .flatten()
                    .map(str::to_owned)
            },
        };
        let plan = Plan::new(&[("codex-cli", Remote)], User, &paths, false);
        assert_eq!(
            plan.block_files().collect::<Vec<_>>(),
            [home.join(".codex").join("AGENTS.md").as_path()]
        );
    }
}

#[cfg(unix)]
#[test]
fn codex_home_instruction_links_are_protected_during_uninstall() {
    use std::os::unix::fs::symlink;

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let home = root.join("home");
    let cwd = root.join("work").join("project");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&cwd).unwrap();

    let paths = Paths {
        home: &home,
        cwd: &cwd,
        variable: &|key| (key == "CODEX_HOME").then(|| "../custom-codex".to_owned()),
    };
    let codex_agents = root.join("work").join("custom-codex").join("AGENTS.md");
    let claude_md = home.join(".claude").join("CLAUDE.md");
    let project_agents = cwd.join("AGENTS.md");
    write(&codex_agents, block::install("", false, false).unwrap());
    fs::create_dir_all(claude_md.parent().unwrap()).unwrap();
    symlink(&codex_agents, &claude_md).unwrap();
    symlink(&codex_agents, &project_agents).unwrap();

    // Project uninstall keeps a link to CODEX_HOME/AGENTS.md.
    assert!(Plan::kept_only(&["codex-cli"], &paths).is_some_and(|kept| !kept.is_empty()));
    let project_out = Plan::uninstall_project(&["codex-cli"], &paths);
    assert!(project_out.failures.is_empty(), "{project_out:?}");
    assert!(!project_out.protected.is_empty());
    assert!(block::current(
        &fs::read_to_string(&codex_agents).unwrap(),
        false,
        false
    ));

    // User uninstall of codex-cli preserves the linked file instead of deleting it when emptied.
    success(Plan::uninstall(&["codex-cli"], &[], User, &paths));
    assert!(codex_agents.exists());
    assert_eq!(fs::read(&codex_agents).unwrap(), b"");
}

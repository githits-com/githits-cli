use super::*;
use std::path::PathBuf;

const HISTORY: &str = include_str!("../../../../src/services/fixtures/mcp-skill-history.json");
const MARKERS: &str = include_str!("../../../../src/services/fixtures/mcp-skill-markers.json");
const OLD: &str = "---\nname: fixture\n---\nPrevious guide\n";
const CURRENT: &str = "---\nname: fixture\n---\nCurrent guide\n";

#[derive(Deserialize)]
struct Legacy {
    content: String,
    sha256: String,
}

#[derive(Deserialize)]
struct MarkerFixture {
    name: String,
    installed: String,
    payload: Option<String>,
    version: Option<String>,
}

fn version() -> Version {
    Version::parse("0.43.0").unwrap()
}

#[test]
fn shared_hashes_match_exact_historical_payloads() {
    let history: Vec<Legacy> = serde_json::from_str(HISTORY).unwrap();
    let data = data();
    assert_eq!(data.legacy_hashes.len(), 25);
    assert_eq!(data.legacy_hashes.iter().collect::<HashSet<_>>().len(), 25);
    assert_eq!(
        history
            .iter()
            .map(|fixture| &fixture.sha256)
            .collect::<Vec<_>>(),
        data.legacy_hashes.iter().collect::<Vec<_>>()
    );
    for fixture in history {
        assert_eq!(hash(&fixture.content), fixture.sha256);
        assert_eq!(
            decide(&fixture.content, CURRENT, &version(), &data.legacy_hashes),
            Decision::Update
        );
        assert_eq!(
            decide(
                &format!("{} ", fixture.content),
                CURRENT,
                &version(),
                &data.legacy_hashes
            ),
            Decision::Preserve
        );
    }
}

#[test]
fn shared_markers_match_typescript_without_rewriting_payload_bytes() {
    let fixtures: Vec<MarkerFixture> = serde_json::from_str(MARKERS).unwrap();
    for fixture in fixtures {
        match (fixture.payload, fixture.version) {
            (Some(payload), Some(version)) => {
                assert_eq!(
                    inspect_managed(&fixture.installed),
                    Some((Version::parse(&version).unwrap(), payload.clone())),
                    "{}",
                    fixture.name,
                );
                assert_eq!(render_managed(&payload, &version), Some(fixture.installed));
            }
            (None, None) => assert!(
                inspect_managed(&fixture.installed).is_none(),
                "{}",
                fixture.name
            ),
            _ => panic!(
                "{} fixture must supply both managed fields or neither",
                fixture.name
            ),
        }
    }
}

#[test]
fn preserves_current_and_same_version_edits_and_warns_for_newer_guidance() {
    for version_text in ["0.42.0", "0.43.0", "0.44.0"] {
        let equal = render_managed(CURRENT, version_text).unwrap();
        assert_eq!(decide(&equal, CURRENT, &version(), &[]), Decision::Preserve);
    }
    let same_version = render_managed(OLD, "0.43.0").unwrap();
    assert_eq!(
        decide(&same_version, CURRENT, &version(), &[]),
        Decision::Preserve
    );
    let prerelease = render_managed(OLD, "0.43.0-rc.1").unwrap();
    assert_eq!(
        decide(&prerelease, CURRENT, &version(), &[]),
        Decision::Update
    );
    let newer = render_managed(OLD, "0.44.0").unwrap();
    assert_eq!(
        decide(&newer, CURRENT, &version(), &[]),
        Decision::Newer(Version::new(0, 44, 0))
    );
}

#[test]
fn policy_defaults_to_enabled_and_preserves_existing_opt_out() {
    for (contents, expected) in [
        ("", Some(true)),
        ("[auth]\nstorage = \"file\"", Some(true)),
        ("[skills]\nauto_update = false", Some(false)),
        ("[skills]\nauto_update = true", Some(true)),
        ("[skills]\nauto_update = \"false\"", None),
        ("skills = true", None),
        ("[broken", None),
    ] {
        assert_eq!(auto_update(Ok(contents.into())), expected, "{contents}");
    }
    assert_eq!(auto_update(Err(io::ErrorKind::NotFound.into())), Some(true));
    assert_eq!(
        auto_update(Err(io::ErrorKind::PermissionDenied.into())),
        None
    );
}

fn installed_skill(root: &Path) -> PathBuf {
    let dir = root.join("githits-mcp");
    fs::create_dir_all(&dir).unwrap();
    dir.join("SKILL.md")
}

#[test]
fn unavailable_cwd_warns_for_relative_but_not_absolute_gemini_home() {
    let dir = tempfile::tempdir().unwrap();
    let mut warnings = Vec::new();
    let data = data();
    for home in [dir.path().to_str().unwrap(), "private-relative-home"] {
        warnings.clear();
        maintain(
            Some(dir.path()),
            None,
            Some(home),
            &data,
            CURRENT,
            &version(),
            &mut |warning| warnings.push(warning.to_owned()),
        );
        let mut expected =
            vec!["GitHits MCP skill maintenance skipped an unreadable project skill scope."];
        if home == "private-relative-home" {
            expected.push("GitHits MCP skill maintenance skipped an unreadable Gemini home.");
        }
        assert_eq!(warnings, expected);
    }
}

#[test]
fn maintains_only_existing_known_skills_in_each_scope() {
    let sandbox = tempfile::tempdir().unwrap();
    let home = sandbox.path().join("home");
    let cwd = sandbox.path().join("cwd");
    let historical = installed_skill(&home.join(".agents/skills"));
    let custom = installed_skill(&sandbox.path().join("profile/.agents/skills"));
    fs::write(&custom, render_managed(OLD, "0.42.0").unwrap()).unwrap();
    let modified = installed_skill(&home.join(".claude/skills"));
    let managed = installed_skill(&cwd.join(".agents/skills"));
    let non_utf8 = installed_skill(&cwd.join(".claude/skills"));
    let historical_only = installed_skill(&home.join(".cline/skills"));
    let previous = serde_json::from_str::<Vec<Legacy>>(HISTORY)
        .unwrap()
        .remove(0)
        .content;
    let edited = format!("{previous}Edited by user\n");
    fs::write(&historical, &previous).unwrap();
    fs::write(&modified, &edited).unwrap();
    fs::write(&managed, render_managed(OLD, "0.42.0").unwrap()).unwrap();
    fs::write(&non_utf8, b"\xfflegacy bytes").unwrap();
    fs::write(&historical_only, &previous).unwrap();
    let mut warnings = Vec::new();
    maintain(
        Some(&home),
        Some(&cwd),
        Some("../profile"),
        &data(),
        CURRENT,
        &version(),
        &mut |warning| warnings.push(warning.to_owned()),
    );
    let replacement = render_managed(CURRENT, "0.43.0").unwrap();
    assert_eq!(fs::read_to_string(custom).unwrap(), replacement);
    assert_eq!(fs::read_to_string(historical).unwrap(), replacement);
    assert_eq!(fs::read_to_string(managed).unwrap(), replacement);
    assert_eq!(fs::read_to_string(modified).unwrap(), edited);
    assert_eq!(fs::read(non_utf8).unwrap(), b"\xfflegacy bytes");
    assert_eq!(fs::read_to_string(historical_only).unwrap(), previous);
    assert!(!home.join(".factory").exists());
    assert!(warnings.is_empty());
}

#[cfg(unix)]
#[test]
fn preserves_supported_aliases_and_mode_and_skips_escaping_aliases() {
    use std::os::unix::fs::{PermissionsExt, symlink};

    let sandbox = tempfile::tempdir().unwrap();
    let home = sandbox.path().join("home");
    let cwd = sandbox.path().join("cwd");
    let dotfiles = sandbox.path().join("owned-dotfiles");
    let installed = installed_skill(&dotfiles);
    let active_root = home.join(".agents");
    fs::create_dir_all(&active_root).unwrap();
    let root_alias = active_root.join("skills");
    symlink(&dotfiles, &root_alias).unwrap();
    let file_alias = installed_skill(&home.join(".claude/skills"));
    symlink(&installed, &file_alias).unwrap();
    let other = sandbox.path().join("other.md");
    let old = render_managed(OLD, "0.42.0").unwrap();
    fs::write(&other, &old).unwrap();
    let escaping_alias = installed_skill(&cwd.join(".claude/skills"));
    symlink(&other, &escaping_alias).unwrap();
    fs::write(&installed, &old).unwrap();
    fs::set_permissions(&installed, fs::Permissions::from_mode(0o640)).unwrap();
    let mut warnings = Vec::new();
    let mut run = || {
        maintain(
            Some(&home),
            Some(&cwd),
            None,
            &data(),
            CURRENT,
            &version(),
            &mut |warning| warnings.push(warning.to_owned()),
        )
    };

    run();
    let saved = fs::read_to_string(&installed).unwrap();
    assert_eq!(inspect_managed(&saved).unwrap().1, CURRENT);
    assert_eq!(
        fs::metadata(&installed).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert!(fs::symlink_metadata(&root_alias).unwrap().is_symlink());
    assert!(fs::symlink_metadata(&file_alias).unwrap().is_symlink());
    assert!(fs::symlink_metadata(&escaping_alias).unwrap().is_symlink());
    assert_eq!(fs::read_to_string(&other).unwrap(), old);

    let newer = render_managed(OLD, "0.44.0").unwrap();
    fs::write(&installed, &newer).unwrap();
    run();
    assert_eq!(fs::read_to_string(&installed).unwrap(), newer);
    assert_eq!(warnings.len(), 1);
    assert!(warnings[0].contains("preserving the newer shared skill"));
    assert!(!warnings[0].contains(&sandbox.path().display().to_string()));
}

#[test]
fn skips_changed_bytes_and_leaves_no_temporary_file() {
    let sandbox = tempfile::tempdir().unwrap();
    let file = sandbox.path().join("SKILL.md");
    fs::write(&file, b"changed").unwrap();
    replace_if_unchanged(&file, b"inspected", b"replacement").unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"changed");
    assert_eq!(fs::read_dir(sandbox.path()).unwrap().count(), 1);
}

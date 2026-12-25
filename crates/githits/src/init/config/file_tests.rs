use super::file::{Change, Error};
use super::*;
use crate::init::{
    Action::{Install, Remove},
    Catalog, Paths, Profile, Scope,
};
use std::fs;
use std::path::Path;
use std::process::Command;

fn execute(route: &Route<'_>, action: crate::init::Action) -> Result<Change, Error> {
    file::execute(route, action, Selection::Migrate)
}

#[test]
fn transaction_rechecks_the_current_server_names_before_writing() {
    let dir = tempfile::tempdir().unwrap();
    let route = fixture(&dir.path().join("mcp.json"));
    for (mode, first) in [
        (Selection::Preserve, "GitHits"),
        (Selection::Migrate, "githits"),
    ] {
        let text = r#"{"mcpServers":{"first":{},"githits":{}}}"#.replace("first", first);
        fs::write(&route.path, &text).unwrap();
        assert!(matches!(
            file::execute(&route, Install, mode),
            Err(Error::Duplicates(_))
        ));
        assert_eq!(fs::read_to_string(&route.path).unwrap(), text);
    }
}

#[derive(serde::Deserialize)]
struct Case {
    source: String,
    key: String,
    name: String,
    entry: Option<Value>,
    expected: String,
}

const JSON: &str = include_str!("../../../tests/data/init-json.jsonl");

#[test]
fn json_whole_files() {
    for (i, line) in JSON.lines().enumerate() {
        let c: Case = serde_json::from_str(line).unwrap();
        let actual = json::edit(&c.source, &c.key, &c.name, c.entry.as_ref());
        assert_eq!(actual.as_ref(), Some(&c.expected), "fixture {}", i + 1);
    }
}

#[test]
fn toml_whole_files() {
    for (i, line) in include_str!("../../../tests/data/init-toml.jsonl")
        .lines()
        .enumerate()
    {
        let c: Case = serde_json::from_str(line).unwrap();
        let actual = toml_edit::edit(&c.source, &c.key, &c.name, c.entry.as_ref());
        assert_eq!(actual.as_ref(), Some(&c.expected), "fixture {}", i + 1);
    }
}

#[test]
fn yaml_whole_files() {
    for (i, line) in include_str!("../../../tests/data/init-yaml.jsonl")
        .lines()
        .enumerate()
    {
        let c: Case = serde_json::from_str(line).unwrap();
        let actual = yaml_edit::edit(&c.source, &c.key, &c.name, c.entry.as_ref());
        assert_eq!(actual.as_ref(), Some(&c.expected), "fixture {}", i + 1);
    }
}

#[test]
fn hermes_migration_preserves_unicode_and_refuses_unsafe_edits() {
    let dir = tempfile::tempdir().unwrap();
    let route = Route {
        format: ConfigFormat::Yaml,
        key: "mcp_servers",
        shape: Shape::Oauth,
        ..fixture(&dir.path().join("config.yaml"))
    };
    let path = &route.path;
    let prefix = "\u{feff}# 設定 🐕\r\nmodel: 'kept'\r\nmcp_servers:\r\n";
    fs::write(
        path,
        format!("{prefix}    'GITHITS': # keep\r\n        command: old\r\n"),
    )
    .unwrap();
    assert_eq!(execute(&route, Install).unwrap(), Change::Updated);
    assert_eq!(
        fs::read_to_string(path).unwrap(),
        format!("{prefix}    GitHits: # keep\r\n        url: {URL}\r\n        auth: oauth\r\n")
    );
    assert_eq!(execute(&route, Install).unwrap(), Change::Unchanged);
    assert_eq!(execute(&route, Remove).unwrap(), Change::Updated);
    assert_eq!(
        fs::read_to_string(path).unwrap(),
        format!("{prefix}    {{}} # keep\r\n")
    );
    assert_eq!(execute(&route, Remove).unwrap(), Change::Unchanged);

    for source in [
        "# comment only\n",
        "null",
        "mcp_servers: [",
        "mcp_servers: []",
        "mcp_servers: { GitHits: &server { command: old } }\ncopy: *server\n",
    ] {
        fs::write(path, source).unwrap();
        for action in [Install, Remove] {
            assert!(matches!(
                execute(&route, action),
                Err(Error::InvalidConfig(_) | Error::Preservation)
            ));
            assert_eq!(fs::read_to_string(path).unwrap(), source);
        }
    }
}

#[test]
fn hermes_null_section_is_empty_only_for_file_edits() {
    let dir = tempfile::tempdir().unwrap();
    let route = Route {
        format: ConfigFormat::Yaml,
        key: "mcp_servers",
        shape: Shape::Oauth,
        ..fixture(&dir.path().join("config.yaml"))
    };
    fs::write(&route.path, b"# invalid comment \xff").unwrap();
    assert_eq!(execute(&route, Remove).unwrap(), Change::Unchanged);
    for source in ["mcp_servers:", "mcp_servers: null"] {
        assert_eq!(classify("hermes-agent", &route, source), Check::ProbeFailed);
        fs::write(&route.path, source).unwrap();
        assert_eq!(execute(&route, Remove).unwrap(), Change::Unchanged);
        assert_eq!(fs::read_to_string(&route.path).unwrap(), source);
        assert_eq!(execute(&route, Install).unwrap(), Change::Updated);
        assert_eq!(
            fs::read_to_string(&route.path).unwrap(),
            format!("mcp_servers: {{ GitHits: {{ url: {URL}, auth: oauth }} }}")
        );
    }
}

#[test]
fn hermes_key_repair_preserves_anchors_and_compact_quoted_keys() {
    let dir = tempfile::tempdir().unwrap();
    let route = Route {
        format: ConfigFormat::Yaml,
        key: "mcp_servers",
        shape: Shape::Oauth,
        http: true,
        ..fixture(&dir.path().join("config.yaml"))
    };
    for source in [
        "mcp_servers:\n  ? |-\n    githits\n  : {url: https://mcp.githits.com, auth: oauth}\n",
        "mcp_servers:\n  githits:\n    url: &shared https://mcp.githits.com # keep\n    auth: oauth\n  other: {url: *shared}\n",
        "\u{feff}mcp_servers: {\"githits\":{\"url\":\"https://mcp.githits.com\",\"auth\":\"oauth\"}}\r\n",
    ] {
        fs::write(&route.path, source).unwrap();
        assert_eq!(execute(&route, Install).unwrap(), Change::Updated);
        assert_eq!(
            fs::read_to_string(&route.path).unwrap(),
            source.replacen("githits", "GitHits", 1)
        );
    }
}

#[test]
fn hermes_compact_update() {
    let dir = tempfile::tempdir().unwrap();
    let route = Route {
        format: ConfigFormat::Yaml,
        key: "mcp_servers",
        shape: Shape::Oauth,
        ..fixture(&dir.path().join("config.yaml"))
    };
    fs::write(&route.path, r#"mcp_servers: {"GitHits":{"url":"old"}}"#).unwrap();
    assert_eq!(execute(&route, Install).unwrap(), Change::Updated);
    assert_eq!(
        fs::read_to_string(&route.path).unwrap(),
        format!("mcp_servers: {{GitHits: {{ url: {URL}, auth: oauth }}}}")
    );
    assert_eq!(execute(&route, Install).unwrap(), Change::Unchanged);
}

#[test]
fn hermes_keeps_comment_after_empty_nested_field() {
    let source = "mcp_servers:\n  GitHits:\n    key:\n  # keep\n  other: {}\n";
    assert_eq!(
        yaml_edit::edit(
            source,
            "mcp_servers",
            "GitHits",
            Some(&json!({"url":"fixture"}))
        )
        .unwrap(),
        "mcp_servers:\n  GitHits:\n    url: fixture\n  # keep\n  other: {}\n"
    );
    assert_eq!(
        yaml_edit::edit(source, "mcp_servers", "GitHits", None).unwrap(),
        "mcp_servers:\n  # keep\n  other: {}\n"
    );
}

#[test]
fn hermes_removal_cannot_turn_a_comment_into_another_servers_text() {
    let dir = tempfile::tempdir().unwrap();
    let route = Route {
        format: ConfigFormat::Yaml,
        key: "mcp_servers",
        shape: Shape::Oauth,
        ..fixture(&dir.path().join("config.yaml"))
    };
    let source = "mcp_servers:\n  other:\n    text: |\n      preserved\n  GitHits:\n    url: old\n      # comment\n";
    fs::write(&route.path, source).unwrap();
    assert_eq!(execute(&route, Remove).unwrap(), Change::Updated);
    assert_eq!(
        fs::read_to_string(&route.path).unwrap(),
        "mcp_servers:\n  other:\n    text: |\n      preserved\n"
    );
}

#[test]
fn toml_preserves_comments_between_inline_entries() {
    for source in [
        "mcp_servers={\n  other={url='x'}, # keep this server\n  githits={url='y'}\n}\n",
        "mcp_servers={other={url='x'},\r\n # keep this server\r\n GitHits={url='y'},githits={url='z'},}",
    ] {
        let result = toml_edit::edit(source, "mcp_servers", "githits", None).unwrap();
        assert!(result.contains("# keep this server"));
        assert_eq!(
            parse(ConfigFormat::Toml, &result),
            Some(json!({"mcp_servers":{"other":{"url":"x"}}}))
        );
    }
}

#[test]
fn codex_profile_migration_and_recovery() {
    let dir = tempfile::tempdir().unwrap();
    let route = Route {
        format: ConfigFormat::Toml,
        key: "mcp_servers",
        server_name: "githits",
        ..fixture(&dir.path().join(".codex/config.toml"))
    };
    let path = &route.path;
    assert_eq!(execute(&route, Install).unwrap(), Change::Created);
    assert_eq!(execute(&route, Install).unwrap(), Change::Unchanged);
    let local = Route {
        shape: Shape::Stdio,
        http: false,
        path: path.clone(),
        conflicting_path: None,
        ..route
    };
    assert_eq!(execute(&local, Install).unwrap(), Change::Updated);
    assert_eq!(
        fs::read_to_string(path).unwrap(),
        "[mcp_servers.githits]\ncommand = \"npx\"\nargs = [ \"-y\", \"githits@latest\", \"mcp\", \"start\" ]\n"
    );
    assert_eq!(execute(&route, Remove).unwrap(), Change::Updated);
    assert_eq!(fs::read_to_string(path).unwrap(), "[\"mcp_servers\"]\n");
    assert_eq!(execute(&route, Remove).unwrap(), Change::Unchanged);
    for source in [
        "[incomplete",
        "mcp_servers=1",
        "[mcp_servers.githits]\nenabled=false",
    ] {
        fs::write(path, source).unwrap();
        assert!(matches!(
            execute(&route, Install),
            Err(Error::InvalidConfig(_) | Error::Disabled)
        ));
        assert_eq!(fs::read_to_string(path).unwrap(), source);
    }
}

fn fixture(path: &Path) -> Route<'static> {
    Route {
        method: Method::ConfigFile,
        path: path.into(),
        format: ConfigFormat::Json,
        key: "mcpServers",
        server_name: "GitHits",
        shape: Shape::Url,
        http: true,
        directory_url: None,
        conflicting_path: None,
    }
}

#[test]
fn setup_rerun_migration_and_removal() {
    let dir = tempfile::tempdir().unwrap();
    let route = fixture(&dir.path().join("new/agent.json"));
    let path = &route.path;
    assert_eq!(execute(&route, Remove).unwrap(), Change::Unchanged);
    assert!(!path.parent().unwrap().exists());
    assert_eq!(execute(&route, Install).unwrap(), Change::Created);
    assert_eq!(execute(&route, Install).unwrap(), Change::Unchanged);
    let local = Route {
        shape: Shape::Stdio,
        http: false,
        ..fixture(path)
    };
    assert_eq!(execute(&local, Install).unwrap(), Change::Updated);
    assert_eq!(execute(&local, Remove).unwrap(), Change::Updated);
    assert_eq!(execute(&local, Remove).unwrap(), Change::Unchanged);
    assert_eq!(
        fs::read_to_string(path).unwrap(),
        "{\n  \"mcpServers\": {\n  }\n}\n"
    );
    fs::write(path, "\u{feff} \t").unwrap();
    assert_eq!(execute(&route, Install).unwrap(), Change::Updated);
    assert!(fs::read_to_string(path).unwrap().starts_with("\u{feff}{\n"));
}

#[test]
fn malformed_or_disabled_files_stay_intact() {
    let dir = tempfile::tempdir().unwrap();
    let route = fixture(&dir.path().join("settings"));
    let path = &route.path;
    for source in ["{", "[]", "{\"mcpServers\":null}"] {
        fs::write(path, source).unwrap();
        for action in [Install, Remove] {
            assert!(matches!(
                execute(&route, action),
                Err(Error::InvalidConfig(_))
            ));
            assert_eq!(fs::read_to_string(path).unwrap(), source);
        }
    }
    let source = r#"{"mcpServers":{"GitHits":{"enabled":false}}}"#;
    fs::write(path, source).unwrap();
    assert!(matches!(execute(&route, Install), Err(Error::Disabled)));
    assert_eq!(fs::read_to_string(path).unwrap(), source);
    assert_eq!(execute(&route, Remove).unwrap(), Change::Updated);
    assert_eq!(fs::read_to_string(path).unwrap(), r#"{"mcpServers":{}}"#);
}

#[test]
fn removal_checks_the_server_name_even_if_install_fields_are_invalid() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings");
    for (format, source, expected) in [
        (
            ConfigFormat::Json,
            r#"{"mcpServers":{"GitHits":{"args":3},"other":{}}}"#,
            r#"{"mcpServers":{"other":{}}}"#,
        ),
        (
            ConfigFormat::Toml,
            "[mcpServers.githits]\nurl=42\n[mcpServers.other]\nkeep=1\n",
            "[mcpServers.other]\nkeep=1\n",
        ),
    ] {
        let route = Route {
            format,
            ..fixture(&path)
        };
        fs::write(&path, source).unwrap();
        assert!(matches!(
            execute(&route, Install),
            Err(Error::InvalidConfig(_))
        ));
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        assert_eq!(execute(&route, Remove).unwrap(), Change::Updated);
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    }
}

#[test]
fn file_steps_cannot_replace_commands_or_install_directory_hosts() {
    let dir = tempfile::tempdir().unwrap();
    let mut route = fixture(&dir.path().join("settings"));
    route.method = Method::Cli;
    for action in [Install, Remove] {
        assert!(matches!(execute(&route, action), Err(Error::Unsupported)));
    }
    route.method = Method::ConfigFile;
    route.directory_url = Some("directory");
    assert!(matches!(execute(&route, Install), Err(Error::Unsupported)));
    assert!(!route.path.exists());
    fs::write(&route.path, r#"{"mcpServers":{"githits":{}}}"#).unwrap();
    assert_eq!(execute(&route, Remove).unwrap(), Change::Updated);
}

#[test]
fn removal_ignores_invalid_text_only_when_githits_is_absent() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings");
    for (format, absent, present) in [
        (
            ConfigFormat::Json,
            &b"{\"keep\":\"\xff\",\"mcpServers\":{\"other\":{}}}"[..],
            &b"{\"keep\":\"\xff\",\"mcpServers\":{\"githits\":{}}}"[..],
        ),
        (
            ConfigFormat::Toml,
            &b"# \xff\n[mcpServers.other]\n"[..],
            &b"# \xff\n[mcpServers.GitHits]\n"[..],
        ),
    ] {
        let route = Route {
            format,
            ..fixture(&path)
        };
        fs::write(&path, absent).unwrap();
        assert_eq!(execute(&route, Remove).unwrap(), Change::Unchanged);
        assert!(matches!(execute(&route, Install), Err(Error::InvalidUtf8)));
        assert_eq!(fs::read(&path).unwrap(), absent);
        for source in [present, &b"[invalid\xff"[..]] {
            fs::write(&path, source).unwrap();
            assert!(matches!(execute(&route, Remove), Err(Error::InvalidUtf8)));
            assert_eq!(fs::read(&path).unwrap(), source);
        }
    }
}

#[test]
fn invalid_bytes_are_never_rewritten() {
    let dir = tempfile::tempdir().unwrap();
    let route = fixture(&dir.path().join("settings"));
    let source = b"{\"keep\":\"\xff\",\"mcpServers\":{\"GitHits\":{}}}";
    fs::write(&route.path, source).unwrap();
    assert_eq!(
        crate::init::status::file("cursor", &route),
        Check::ProbeFailed
    );
    for action in [Install, Remove] {
        assert!(matches!(execute(&route, action), Err(Error::InvalidUtf8)));
        assert_eq!(fs::read(&route.path).unwrap(), source);
    }
}

#[cfg(unix)]
#[test]
fn atomic_replacement_preserves_modes_and_resolved_links() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("managed.json");
    let route = fixture(&dir.path().join("agent.json"));
    assert_eq!(
        execute(&fixture(&target), Install).unwrap(),
        Change::Created
    );
    let mode = || fs::metadata(&target).unwrap().mode() & 0o777;
    assert_eq!(mode(), 0o600);
    symlink("managed.json", &route.path).unwrap();
    for permissions in [0o664, 0o600] {
        fs::set_permissions(&target, fs::Permissions::from_mode(permissions)).unwrap();
        for action in [Remove, Install] {
            let old = fs::File::open(&target).unwrap();
            assert_eq!(execute(&route, action).unwrap(), Change::Updated);
            assert_eq!(mode(), permissions);
            assert!(route.path.is_symlink());
            let ino = fs::metadata(&target).unwrap().ino();
            assert_ne!(old.metadata().unwrap().ino(), ino);
            assert_eq!(execute(&route, action).unwrap(), Change::Unchanged);
            assert_eq!(fs::metadata(&target).unwrap().ino(), ino);
        }
    }
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[cfg(unix)]
#[test]
fn dangling_file_and_ancestor_links_are_not_overwritten() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let link = dir.path().join(".config");
    let missing = dir.path().join("missing");
    symlink("missing", dir.path().join("middle")).unwrap();
    symlink("middle", &link).unwrap();
    for path in [
        link.clone(),
        link.join("config.json"),
        link.join("zed/settings.json"),
    ] {
        let route = fixture(&path);
        assert!(
            matches!(execute(&route,Install),Err(Error::Dangling{link:found,target}) if found==link && target==missing)
        );
        assert_eq!(execute(&route, Remove).unwrap(), Change::Unchanged);
        assert!(link.is_symlink());
        assert!(!missing.exists());
    }
}

#[test]
fn failed_reads_and_writes_do_not_replace_existing_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("dir");
    fs::create_dir(&path).unwrap();
    assert!(
        matches!(execute(&fixture(&path),Install),Err(Error::Read(e)) if e.kind()!=std::io::ErrorKind::NotFound)
    );
    fs::write(path.join("keep"), "keep").unwrap();
    assert!(
        matches!(file::write(&path, "updated", true), Err(Error::Write(error)) if error.kind() != std::io::ErrorKind::NotFound)
    );
    assert_eq!(fs::read_to_string(path.join("keep")).unwrap(), "keep");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

// Keep the real TypeScript handlers as the oracle until cutover. The committed
// cases are the inputs and expected bytes from the TypeScript editor tests.
#[test]
#[ignore = "requires Bun and the TypeScript workspace"]
fn compare_init_hosts_files() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let paths = Paths {
        home,
        cwd: home,
        variable: &|_| None,
    };
    let catalog = Catalog::load();
    let mut cases = Vec::new();
    for (id, host) in &catalog.hosts {
        for (profile, mode) in [(Profile::Local, "local"), (Profile::Remote, "remote")] {
            for (scope, where_) in [(Scope::User, "user"), (Scope::Project, "project")] {
                let Some(mut route) = catalog.route(host, &paths, scope, profile) else {
                    continue;
                };
                if route.method == Method::Cli || route.directory_url.is_some() {
                    continue;
                }
                route.path = home.join("native-config");
                let mut results = Vec::new();
                let inputs = match route.format {
                    ConfigFormat::Json => [
                        None,
                        Some(""),
                        Some("// keep\r\n{\r\n\t\"other\": 1e3,\r\n}\r\n"),
                        Some("{\"other\":1.00}"),
                    ],
                    ConfigFormat::Toml => [
                        None,
                        Some(""),
                        Some(
                            "# 設定\r\nmodel = 'other'\r\n[mcp_servers.GitHits] # comment\r\ncommand='old'\r\n",
                        ),
                        Some("mcp_servers={other={url='fixture'},githits={command='old'}} # note"),
                    ],
                    ConfigFormat::Yaml => [
                        None,
                        Some(""),
                        Some(
                            "# 設定\r\nmodel: kept\r\nmcp_servers:\r\n    githits: # keep\r\n        command: old\r\n",
                        ),
                        Some("mcp_servers: { other: {}, GitHits: { url: old } } # tail"),
                    ],
                };
                for initial in inputs {
                    if let Some(text) = initial {
                        fs::write(&route.path, text).unwrap();
                    }
                    let mut steps = Vec::new();
                    for action in [Install, Install, Remove, Remove] {
                        let change = execute(&route, action).unwrap();
                        let tag = match change {
                            Change::Created => "created",
                            Change::Updated => "updated",
                            Change::Unchanged => "unchanged",
                        };
                        let status = match (action, change) {
                            (Install, Change::Unchanged) => "already_configured",
                            (Remove, Change::Unchanged) => "not_configured",
                            (Install, _) => "success",
                            (Remove, _) => "removed",
                        };
                        steps.push(json!([
                            action == Install,
                            status,
                            tag,
                            fs::read_to_string(&route.path).unwrap()
                        ]));
                    }
                    results.push(json!([initial, steps]));
                }
                fs::remove_file(&route.path).unwrap();
                cases.push(json!([id, mode, where_, results]));
            }
        }
    }
    let input = home.join("inputs.json");
    fs::write(&input, serde_json::to_string(&cases).unwrap()).unwrap();
    let repo = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    let bun = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|dir| dir.join(if cfg!(windows) { "bun.exe" } else { "bun" }))
        .find(|file| file.is_file())
        .unwrap();
    let mut command = Command::new(bun);
    command
        .current_dir(repo)
        .env_clear()
        .env("HOME", home)
        .env("USERPROFILE", home)
        .env("TEMP", home)
        .env("TMP", home)
        .env("TMPDIR", home)
        .env("PATH", home);
    #[cfg(windows)]
    command.env("SystemRoot", std::env::var_os("SystemRoot").unwrap());
    let output = command.arg("-e").arg(ORACLE).output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

const ORACLE: &str = r#"
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  getAgentSetupConfig,
  getInitAgentDefinitions,
} from "./src/commands/init/agent-definitions";
import {
  executeConfigFileSetup,
  executeConfigFileUninstall,
  mergeServerConfig,
  removeServerConfig,
} from "./src/commands/init/setup-handlers";
import { FileSystemServiceImpl } from "./src/services/filesystem-service";
const fs = new FileSystemServiceImpl();
const home = process.env.HOME;
for (const format of ["json", "toml", "yaml"]) {
  const fixture = readFileSync(`crates/githits/tests/data/init-${format}.jsonl`, "utf8");
  for (const line of fixture.trim().split("\n")) {
    const { source, key, name, entry, expected } = JSON.parse(line);
    const result = entry
      ? mergeServerConfig(source, key, name, entry, format)
      : removeServerConfig(source, key, name, format);
    assert.equal(result.content, expected);
  }
}
const path = join(home, "typescript-config");
for (const [id, profile, scope, rows] of JSON.parse(
  readFileSync(join(home, "inputs.json"), "utf8"),
)) {
  const definition = getInitAgentDefinitions(profile).find((a) => a.id === id);
  const setup = getAgentSetupConfig(definition, fs, scope);
  const file =
    setup.method === "composite"
      ? setup.steps.find((s) => s.method === "config-file")
      : setup;
  assert.equal(file.method, "config-file", id);
  const config = { ...file, configPath: path };
  for (const [initial, steps] of rows) {
    if (initial !== null) writeFileSync(path, initial);
    for (const [install, status, change, expected] of steps) {
      const run = install ? executeConfigFileSetup : executeConfigFileUninstall;
      const result = await run(config, fs);
      assert.equal(result.status, status, id);
      assert.equal(result.changes?.[0]?.change, change, id);
      assert.equal(readFileSync(path, "utf8"), expected);
    }
  }
  unlinkSync(path);
}
"#;

#[test]
fn post_write_check_preserves_the_change_and_safe_diagnostic() {
    let dir = tempfile::tempdir().unwrap();
    let route = fixture(&dir.path().join("mcp.json"));
    for bytes in [
        b"{private-sentinel".as_slice(),
        b"\xff",
        b"{}",
        br#"{"mcpServers":false}"#,
    ] {
        fs::write(&route.path, bytes).unwrap();
        let Err(Error::Verification(Change::Updated, observed, detail)) =
            file::verify(&route, Change::Updated, Check::Configured)
        else {
            panic!("expected failed verification")
        };
        match bytes {
            b"{private-sentinel" => assert!(
                matches!(detail, Some(file::Diagnostic::Syntax(reason)) if reason=="is not valid JSON or JSONC (line 1, column 2)")
            ),
            b"\xff" => assert!(matches!(detail, Some(file::Diagnostic::Encoding))),
            b"{}" => assert_eq!(observed, Check::NotConfigured),
            _ => assert_eq!(observed, Check::ProbeFailed),
        }
    }
}

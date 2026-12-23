use super::status::{Check, State};
use super::*;
use serde_json::{Value, json};
use std::fs;
use std::process::Command as Process;

#[test]
fn editor_help_distinguishes_desktop_from_remote_and_forks() {
    let banner = "Visual Studio Code 1.151.0";
    let desktop = format!("{banner}\r\n  --user-data-dir <dir>\r\n");
    assert!(is_vscode_desktop(&desktop, false));
    assert!(!is_vscode_desktop(&desktop, true));
    assert!(!is_vscode_desktop(
        &format!("{banner}\n  --folder-uri <uri>"),
        false
    ));
    assert!(!is_vscode_desktop(
        "Code - OSS 1.151.0\n  --user-data-dir <dir>",
        false
    ));
    assert!(is_vscode_desktop(
        "Visual Studio Code - Insiders 1.152.0-insider\n  --user-data-dir <dir>",
        true
    ));
}

#[test]
fn cline_and_editor_overrides_use_native_path_separators() {
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path();
    let paths = Paths {
        home: cwd,
        cwd,
        variable: &|key| match key {
            "CLINE_DIR" => Some("profile".into()),
            "CLINE_DATA_DIR" => Some(" data ".into()),
            "CLINE_MCP_SETTINGS_PATH" => Some("  ".into()),
            "VSCODE_CWD" => Some("launcher".into()),
            "VSCODE_APPDATA" => Some("editors".into()),
            "XDG_CONFIG_HOME" => Some("xdg".into()),
            _ => None,
        },
    };
    // Path equality alone tolerates mixed separators on Windows.
    assert_eq!(
        paths.cline_path(true).as_os_str(),
        cwd.join("data")
            .join("settings")
            .join("cline_mcp_settings.json")
            .as_os_str()
    );
    assert_eq!(
        paths.vscode_home(true),
        cwd.join("launcher").join("editors").join("Code - Insiders")
    );
    let defaults = Paths {
        variable: &|_| None,
        ..paths
    };
    assert_eq!(
        defaults.cline_path(true).as_os_str(),
        cwd.join(".cline")
            .join("data")
            .join("settings")
            .join("cline_mcp_settings.json")
            .as_os_str()
    );
}

#[test]
fn rejects_unknown_global_probe_fields() {
    let mut catalog: Value =
        serde_json::from_str(include_str!("../../data/init-hosts.json")).unwrap();
    catalog["globalBins"][0]["unexpected"] = json!(true);
    assert!(serde_json::from_value::<Catalog>(catalog).is_err());
}

#[test]
fn catalog_matches_the_skill_hosts_and_scopes() {
    let catalog = Catalog::load();
    let skills: Value =
        serde_json::from_str(include_str!("../../data/installed-mcp-skill.json")).unwrap();
    let roots = skills["roots"].as_object().unwrap();
    for (id, host) in &catalog.hosts {
        assert_eq!(host.project.is_some(), host.unsupported.is_none(), "{id}");
        assert_eq!(
            roots.contains_key(id),
            host.directory_url.is_none() && id != "amazon-q-cli",
            "{id}"
        );
    }
    assert!(roots.keys().all(|id| catalog.hosts.contains_key(id)));
    assert_eq!(
        (catalog.lookup_timeout_ms, catalog.global_timeout_ms),
        (2000, 3000)
    );
}

#[tokio::test]
async fn failed_and_timed_out_probes_are_unavailable() {
    assert!(
        run("test", "nonexistent-githits-test-command", &[], 2000)
            .await
            .is_none()
    );
    #[cfg(unix)]
    assert!(run("test", "/bin/sleep", &["5"], 10).await.is_none());
}

pub(super) fn stub(bin: &Path, name: &str, body: &str) {
    #[cfg(windows)]
    fs::write(
        bin.join(format!("{name}.cmd")),
        format!("@echo off\r\n{body}\r\n"),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = bin.join(name);
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

// CI installs Bun and the TypeScript workspace after the Rust unit tests.
// A child process gives both implementations exactly the same private environment.
#[test]
#[ignore = "requires Bun and installed workspace dependencies"]
fn compare_init_hosts() {
    let bun = env::split_paths(&env::var_os("PATH").unwrap())
        .map(|dir| dir.join(if cfg!(windows) { "bun.exe" } else { "bun" }))
        .find(|path| path.is_file())
        .unwrap();
    for variant in ["default", "overrides", "fallback"] {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        #[cfg(windows)]
        let root = PathBuf::from(root.to_str().unwrap().trim_start_matches(r"\\?\"));
        let home = root.join("agent home");
        let project = root.join("project");
        let bin = root.join("bin");
        let global = root.join("global & tools");
        for dir in [&home, &project, &bin, &global] {
            fs::create_dir(dir).unwrap();
        }
        fs::create_dir(home.join(".cursor")).unwrap();
        fs::create_dir(home.join(".zed")).unwrap();
        fs::write(home.join(".cline"), "").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("/usr/bin/which", bin.join("which")).unwrap();
        stub(&bin, "claude", "echo ok");
        stub(&bin, "gemini", "echo ok");
        let codex_result = if variant == "default" {
            r#"{"name":"githits","transport":{"type":"streamable_http"}}"#
        } else {
            r#"{"name":"githits","transport":{"type":"stdio"}}"#
        };
        let report = if cfg!(windows) {
            format!("echo {codex_result}")
        } else {
            format!("echo '{codex_result}'")
        };
        stub(
            &bin,
            "codex",
            if variant == "fallback" {
                "exit 1"
            } else {
                &report
            },
        );
        if variant == "default" {
            stub(&bin, "pi", "echo npm:pi-mcp-adapter@1.2.3");
            stub(&bin, "q", "echo ok");
        } else {
            stub(&bin, "qchat", "echo ok");
            let npm = variant == "overrides";
            let dir = if npm && !cfg!(windows) {
                global.join("bin")
            } else {
                global.clone()
            };
            fs::create_dir_all(&dir).unwrap();
            stub(&dir, "pi", "echo npm:pi-mcp-adapter");
            fs::write(project.join("global-dir.txt"), global.to_str().unwrap()).unwrap();
            let output = if cfg!(windows) {
                "type global-dir.txt"
            } else {
                "/bin/cat global-dir.txt"
            };
            stub(&bin, if npm { "npm" } else { "pnpm" }, output);
        }
        let mut child = Process::new(env::current_exe().unwrap());
        child
            .args([
                "--exact",
                "init::tests::isolated_factory_comparison",
                "--ignored",
            ])
            .env_clear()
            .current_dir(&project)
            .env("TMPDIR", &home)
            .env("TEMP", &home)
            .env("TMP", &home)
            .env("HOME", &home)
            .env("USERPROFILE", &home)
            .env("PATH", &bin)
            .env("TEST_BUN", &bun)
            .env("VARIANT", variant);
        #[cfg(windows)]
        {
            let system = PathBuf::from(env::var_os("SystemRoot").unwrap());
            child
                .env("SystemRoot", &system)
                .env("PATHEXT", ".EXE;.CMD")
                .env(
                    "PATH",
                    env::join_paths([bin, system.join("System32")]).unwrap(),
                );
        }
        if variant == "overrides" {
            child
                .env("CODEX_HOME", "../custom/codex")
                .env("GEMINI_CLI_HOME", "./custom/gemini")
                .env("PI_CODING_AGENT_DIR", " ~/custom/pi ")
                .env("HERMES_HOME", "~/custom/hermes");
            for key in [
                "CLAUDE_CONFIG_DIR",
                "APPDATA",
                "LOCALAPPDATA",
                "XDG_DATA_HOME",
            ] {
                child.env(key, home.join(key));
            }
        }
        let vars: std::collections::BTreeMap<_, _> = child
            .get_envs()
            .filter_map(|(key, value)| Some((key.to_str()?, value?.to_str()?)))
            .collect();
        let paths = Paths {
            home: &home,
            cwd: &project,
            variable: &|key| vars.get(key).map(|s| s.to_string()),
        };
        seed_scan(&Catalog::load(), &paths, variant, &root);
        assert!(child.status().unwrap().success(), "{variant}");
    }
}

#[tokio::test]
#[ignore = "child of compare_init_hosts"]
async fn isolated_factory_comparison() {
    let Ok(bun) = env::var("TEST_BUN") else {
        return;
    };
    let catalog = Catalog::load();
    let paths = Paths {
        home: &PathBuf::from(env::var_os("HOME").unwrap()),
        cwd: &env::current_dir().unwrap(),
        variable: &|key| env::var(key).ok(),
    };
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/compare-init-hosts.ts");
    let output = Process::new(bun).arg(script).output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    #[derive(Deserialize)]
    struct Setup {
        hosts: Vec<Value>,
        skills: Vec<String>,
    }
    let Setup {
        hosts: expected,
        skills,
    } = serde_json::from_slice(&output.stdout).unwrap();
    let mut embedded: Vec<_> = guidance::CATALOG
        .iter()
        .flat_map(|(name, files)| files.iter().map(move |(path, _)| format!("{name}/{path}")))
        .collect();
    embedded.sort_unstable();
    assert_eq!(embedded, skills, "packaged guidance files");
    assert_eq!(catalog.hosts.len(), expected.len());
    for ((id, host), oracle) in catalog.hosts.iter().zip(expected) {
        let available = catalog.availability(id, &paths).await;
        let mut routes = vec![];
        for profile in [Profile::Local, Profile::Remote] {
            for scope in [Scope::User, Scope::Project] {
                let Some(route) = catalog.route(host, &paths, scope, profile) else {
                    routes.push(Value::Null);
                    continue;
                };
                let method = match route.method {
                    Method::Cli => "cli",
                    Method::Composite => "composite",
                    Method::ConfigFile => "config-file",
                };
                let mut value = json!({"method":method,"path":route.path,"http":route.http});
                if route.method != Method::Cli {
                    value["server"] = json!(route.server_name);
                    value["key"] = json!(route.key);
                    value["shape"] = json!(format!("{:?}", route.shape));
                    value["format"] = json!(route.format);
                    value["entry"] = route.shape.entry();
                }
                routes.push(value);
            }
        }
        let command = available
            .as_ref()
            .and_then(|a| a.command.as_ref())
            .filter(|_| {
                matches!(host.probe, Some(Probe::Global))
                    || (host.paths.is_empty() && host.alternative.is_some())
            });
        let mut scans = vec![];
        for requested in [Some(Profile::Local), Some(Profile::Remote), None] {
            for scope in [Scope::User, Scope::Project] {
                let scan = catalog
                    .scan_host(id, &paths, scope, requested, Action::Install)
                    .await;
                let state = match scan.state {
                    State::NotDetected => "not_detected",
                    State::Unsupported => "unsupported",
                    State::Manual { .. } => "manual",
                    State::Checked(Check::NotConfigured) => "not_configured",
                    State::Checked(Check::Configured) => "configured",
                    State::Checked(Check::NonCanonical) => "non_canonical",
                    State::Checked(Check::Disabled) => "disabled",
                    State::Checked(Check::ProbeFailed) => "probe_failed",
                };
                let legacy = match scan.state {
                    State::Manual { legacy_configured } => Some(legacy_configured),
                    _ => None,
                };
                scans.push(json!([
                    if scan.profile == Profile::Remote {
                        "remote"
                    } else {
                        "local"
                    },
                    state,
                    legacy
                ]));
            }
        }
        let actual = json!({"id":id,"name":host.name,"paths":catalog.detection_paths(host,&paths),
            "directory":host.directory_url,"unsupported":host.unsupported,
            "detected":available.is_some(),"command":command,"routes":routes,"scans":scans});
        assert_eq!(actual, oracle, "{id}");
        let variant = env::var("VARIANT").unwrap();
        match id.as_str() {
            "claude-code" | "cursor" | "zed" | "pi" | "amazon-q-cli" => {
                assert!(available.is_some(), "{id}")
            }
            "codex-cli" => assert_eq!(available.is_some(), variant != "fallback"),
            "cline" => assert!(available.is_none()),
            _ => (),
        }
    }
}

fn seed_scan(catalog: &Catalog, paths: &Paths<'_>, variant: &str, root: &Path) {
    let profile = if variant == "overrides" {
        Profile::Local
    } else {
        Profile::Remote
    };
    for (id, host) in &catalog.hosts {
        if id == "cline" {
            continue;
        }
        for scope in [Scope::User, Scope::Project] {
            let Some(route) = catalog.route(host, paths, scope, profile) else {
                continue;
            };
            assert!(route.path.starts_with(root));
            fs::create_dir_all(route.path.parent().unwrap()).unwrap();
            if variant == "fallback" && id == "zed" {
                fs::create_dir(&route.path).unwrap();
                continue;
            }
            let mut entry = route.shape.entry();
            if variant == "fallback" {
                entry["disabled"] = json!(true);
            }
            let document = json!({(route.key):{(route.server_name):entry}});
            let content = match route.format {
                ConfigFormat::Toml => toml::to_string(&document).unwrap(),
                ConfigFormat::Yaml if variant == "overrides" =>
                    "base: &base {url: https://mcp.githits.com, auth: oauth}\nmcp_servers:\n  GitHits:\n    <<: *base\n".to_string(),
                ConfigFormat::Yaml if variant == "fallback" =>
                    "mcp_servers:\n  GitHits:\n    enabled: no\n".to_string(),
                ConfigFormat::Yaml => {
                    "mcp_servers:\n  GitHits:\n    url: https://mcp.githits.com\n    auth: oauth\n"
                        .to_string()
                }
                ConfigFormat::Json if variant == "fallback" && id == "cursor" => "{".to_owned(),
                ConfigFormat::Json if id == "kilo-code" => format!("// header\n{document}"),
                ConfigFormat::Json => document.to_string(),
            };
            let mut bytes = content.into_bytes();
            if variant == "default" && id == "cursor" {
                bytes.splice(1..1, b"\"other\":\"\xff\",".iter().copied());
            }
            fs::write(route.path, bytes).unwrap();
        }
    }
}

#[test]
fn claude_user_jsonc_and_disabled_entries() {
    let catalog = Catalog::load();
    let paths = Paths {
        home: Path::new("home"),
        cwd: Path::new("project"),
        variable: &|_| None,
    };
    for profile in [Profile::Local, Profile::Remote] {
        let route = catalog
            .route(&catalog.hosts["claude-code"], &paths, Scope::User, profile)
            .unwrap();
        for (fields, expected) in [
            (json!({}), Check::Configured),
            (json!({"disabled":true}), Check::Disabled),
            (json!({"enabled":false}), Check::Disabled),
            (json!({"enabled":null}), Check::ProbeFailed),
            (json!({"enabled":false,"args":42}), Check::ProbeFailed),
            (json!({"disabled":"true"}), Check::ProbeFailed),
        ] {
            let mut entry = route.shape.entry();
            entry
                .as_object_mut()
                .unwrap()
                .extend(fields.as_object().unwrap().clone());
            let text = format!("\u{feff}{{// user\n \"mcpServers\":{{\"githits\":{entry},}}}}");
            assert_eq!(config::classify("claude-code", &route, &text), expected);
        }
    }
}

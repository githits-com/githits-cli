use super::*;
use serde_json::{Value, json};
use std::fs;
use std::process::Command as Process;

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
        run("nonexistent-githits-test-command", &[], 2000)
            .await
            .is_none()
    );
    #[cfg(unix)]
    assert!(run("/bin/sleep", &["5"], 10).await.is_none());
}

fn stub(bin: &Path, name: &str, body: &str) {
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
        stub(
            &bin,
            "codex",
            if variant == "fallback" {
                "exit 1"
            } else {
                "echo ok"
            },
        );
        if variant == "default" {
            stub(&bin, "pi", "echo ok");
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
            stub(&dir, "pi", "echo ok");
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
        assert!(child.status().unwrap().success(), "{variant}");
    }
}

#[tokio::test]
#[ignore = "child of compare_init_hosts"]
async fn isolated_factory_comparison() {
    let Ok(bun) = env::var("TEST_BUN") else {
        return;
    };
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/compare-init-hosts.ts");
    let output = Process::new(bun).arg(script).output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let expected: Vec<Value> = serde_json::from_slice(&output.stdout).unwrap();
    let catalog = Catalog::load();
    let paths = Paths {
        home: &PathBuf::from(env::var_os("HOME").unwrap()),
        cwd: &env::current_dir().unwrap(),
        variable: |key| env::var(key).ok(),
    };
    assert_eq!(catalog.hosts.len(), expected.len());
    for ((id, host), oracle) in catalog.hosts.iter().zip(expected) {
        let available = catalog.availability(host, &paths).await;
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
                }
                routes.push(value);
            }
        }
        let command = available
            .as_ref()
            .and_then(|a| a.command.as_ref())
            .filter(|_| matches!(host.probe, Some(Probe::Global)) || host.alternative.is_some());
        let actual = json!({"id":id,"name":host.name,"paths":catalog.detection_paths(host,&paths),
            "directory":host.directory_url,"unsupported":host.unsupported,
            "detected":available.is_some(),"command":command,"routes":routes});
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

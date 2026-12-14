use super::executor::{Action, Outcome};
use super::status::{Check, Scan, State};
use super::*;
use serde_json::{Value, json};
use std::fs;
use std::process::Command as Process;

#[test]
#[ignore = "requires Bun and the TypeScript workspace"]
fn compare_init_hosts_commands() {
    let bun = env::split_paths(&env::var_os("PATH").unwrap())
        .map(|dir| dir.join(if cfg!(windows) { "bun.exe" } else { "bun" }))
        .find(|file| file.is_file())
        .unwrap();
    let catalog = Catalog::load();
    for (id, host) in &catalog.hosts {
        let root = tempfile::tempdir().unwrap();
        let paths = Paths {
            home: root.path(),
            cwd: root.path(),
            variable: &|_| None,
        };
        for profile in [Profile::Local, Profile::Remote] {
            for scope in [Scope::User, Scope::Project] {
                let Some(route) = catalog.route(host, &paths, scope, profile) else {
                    continue;
                };
                if route.method != Method::Cli {
                    continue;
                }
                assert!(scope == Scope::User);
                let binary = host.binary.as_deref().unwrap();
                for (action, scenario) in [
                    ("install", "fresh"),
                    ("install", "replace"),
                    ("install", "stale"),
                    ("install", "add-failure"),
                    ("remove", "replace"),
                    ("remove", "missing"),
                    ("remove", "stale"),
                ] {
                    compare(&bun, id, binary, profile, action, scenario);
                }
            }
        }
    }
    for (id, binary, action, case) in [
        ("claude-code", "claude", "install", "break-presence"),
        ("claude-code", "claude", "install", "vanished"),
        ("claude-code", "claude", "remove", "vanished"),
        ("claude-code", "claude", "install", "cleanup-failure"),
        ("claude-code", "claude", "install", "cleaned"),
        ("claude-code", "claude", "remove", "cleanup-failure"),
        ("claude-code", "claude", "remove", "remove-failure"),
        ("claude-code", "claude", "remove", "disabled"),
        ("gemini-cli", "gemini", "install", "disabled"),
        ("gemini-cli", "gemini", "install", "malformed"),
        ("gemini-cli", "gemini", "install", "unchanged"),
        ("gemini-cli", "gemini", "remove", "disabled"),
        ("gemini-cli", "gemini", "remove", "cleanup-failure"),
        ("codex-cli", "codex", "install", "unchanged"),
        ("amazon-q-cli", "qchat", "install", "fresh"),
        ("amazon-q-cli", "qchat", "remove", "replace"),
    ] {
        compare(&bun, id, binary, Profile::Local, action, case);
    }
}

fn compare(bun: &Path, id: &str, binary: &str, profile: Profile, action: &str, scenario: &str) {
    let scripts = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts");
    let mut results = vec![];
    for native in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let root_path = root.path().canonicalize().unwrap();
        #[cfg(windows)]
        let root_path = PathBuf::from(root_path.to_str().unwrap().trim_start_matches(r"\\?\"));
        let bin = root_path.join("agent & tools");
        let home = root_path.join("agent home");
        let project = root_path.join("project");
        for dir in [&bin, &home, &project] {
            fs::create_dir(dir).unwrap();
        }
        let catalog = Catalog::load();
        let paths = Paths {
            home: &home,
            cwd: &project,
            variable: &|_| None,
        };
        let target = catalog
            .route(&catalog.hosts[id], &paths, Scope::User, profile)
            .unwrap()
            .path;
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        if !matches!(scenario, "fresh" | "missing" | "cleaned" | "break-presence") {
            let contents = match scenario {
                "malformed" => "{",
                "disabled" => r#"{"mcpServers":{"githits":{"command":"old","disabled":true}}}"#,
                "stale" if id == "codex-cli" => {
                    r#"{"name":"githits","transport":{"type":"streamable_http"}}"#
                }
                _ if id == "codex-cli" => r#"{"name":"githits","transport":{"type":"stdio"}}"#,
                _ => r#"{"mcpServers":{"githits":{"command":"old"}}}"#,
            };
            fs::write(&target, contents).unwrap();
        }
        let stub = scripts.join("init-command-stub.ts");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::os::unix::fs::symlink("/usr/bin/which", bin.join("which")).unwrap();
            let shim = bin.join(binary);
            fs::write(
                &shim,
                format!("#!/bin/sh\nexec \"$TEST_BUN\" \"$TEST_STUB\" {binary} \"$@\"\n"),
            )
            .unwrap();
            fs::set_permissions(shim, fs::Permissions::from_mode(0o755)).unwrap();
        }
        #[cfg(windows)]
        fs::write(
            bin.join(format!("{binary}.cmd")),
            format!("@echo off\r\n\"%TEST_BUN%\" \"%TEST_STUB%\" {binary} %*\r\n"),
        )
        .unwrap();
        let mode = if profile == Profile::Remote {
            "remote"
        } else {
            "local"
        };
        let mut child = if native {
            let mut cmd = Process::new(env::current_exe().unwrap());
            cmd.args([
                "--exact",
                "init::executor_tests::isolated_commands",
                "--ignored",
            ]);
            cmd
        } else {
            let mut cmd = Process::new(bun);
            cmd.arg(scripts.join("compare-init-commands.ts"))
                .args([id, mode, action]);
            cmd
        };
        let calls = project.join("calls");
        fs::write(&calls, "").unwrap();
        child
            .env_clear()
            .current_dir(&project)
            .env("HOME", &home)
            .env("USERPROFILE", &home)
            .env("PATH", &bin)
            .env("TEMP", &home)
            .env("TMP", &home)
            .env("TMPDIR", &home)
            .env("TEST_BUN", bun)
            .env("TEST_STUB", stub)
            .env("INIT_FIXTURE", scenario)
            .env("INIT_TARGET", &target)
            .env("INIT_CALLS", &calls)
            .env("INIT_ID", id)
            .env("INIT_PROFILE", mode)
            .env("INIT_ACTION", action);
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
        let repeat = scenario == "fresh" || (scenario == "replace" && action == "remove");
        for attempt in 0..=usize::from(repeat) {
            let output = child.output().unwrap();
            assert!(
                output.status.success(),
                "{id} {action} {scenario} native={native}: {} {}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            let result: Value =
                serde_json::from_slice(&fs::read(project.join("result.json")).unwrap()).unwrap();
            if scenario == "vanished" {
                assert!(
                    result["error"]
                        .as_str()
                        .unwrap()
                        .contains("not found on PATH"),
                    "{result}"
                );
            }
            if scenario == "stale" {
                assert_eq!(result["outcome"], "verification_failed", "{id} {action}");
            }
            if repeat {
                let expected = match (action, attempt) {
                    ("remove", 0) => "removed",
                    ("remove", _) => "not_configured",
                    _ => "success",
                };
                assert_eq!(
                    result["outcome"], expected,
                    "{id} {action} {scenario} attempt {attempt}: {result}"
                );
            }
            results.push((
                result,
                fs::read_to_string(&calls).unwrap(),
                fs::read(&target).ok(),
            ));
        }
    }
    let (typescript, native) = results.split_at(results.len() / 2);
    assert_eq!(
        typescript, native,
        "{id} {binary} {profile:?} {action} {scenario}"
    );
}

#[tokio::test]
#[ignore = "child of compare_init_hosts_commands"]
async fn isolated_commands() {
    if env::var_os("INIT_FIXTURE").is_none() {
        return;
    }
    let catalog = Catalog::load();
    let id = env::var("INIT_ID").unwrap();
    let profile = if env::var("INIT_PROFILE").unwrap() == "remote" {
        Profile::Remote
    } else {
        Profile::Local
    };
    let action = if env::var("INIT_ACTION").unwrap() == "install" {
        Action::Install
    } else {
        Action::Remove
    };
    let paths = Paths {
        home: &PathBuf::from(env::var_os("HOME").unwrap()),
        cwd: &env::current_dir().unwrap(),
        variable: &|key| env::var(key).ok(),
    };
    let scan = catalog
        .scan_host(&id, &paths, Scope::User, Some(profile))
        .await;
    let result = if let Some(plan) = catalog.command_plan(&id, &paths, Scope::User, &scan, action) {
        if env::var("INIT_FIXTURE").unwrap() == "vanished" {
            fs::rename("../agent & tools", "../gone").unwrap();
        }
        let result = plan.execute().await;
        let (outcome, error) = match &result.outcome {
            Outcome::Success => ("success", None),
            Outcome::Unchanged => ("already_configured", None),
            Outcome::Removed => ("removed", None),
            Outcome::Absent => ("not_configured", None),
            Outcome::VerificationFailed(_) => ("verification_failed", None),
            Outcome::Failed(message) => ("failed", Some(message)),
        };
        let changes: Vec<_> = result
            .changes
            .iter()
            .map(|change| {
                let effect = if change.ran { "ran" } else { "unchanged" };
                json!({"kind":"command","command":change.command,"change":effect})
            })
            .collect();
        let verification = if let Outcome::VerificationFailed(state) = result.outcome {
            Some(match state {
                State::Checked(Check::Configured) => "configured",
                State::Checked(Check::NotConfigured) => "not_configured",
                State::Checked(Check::NonCanonical) => "non_canonical",
                State::Checked(Check::ProbeFailed) => "probe_failed",
                State::Checked(Check::Disabled) => "disabled",
                _ => panic!("unexpected scan state"),
            })
        } else {
            None
        };
        json!({
            "outcome":outcome,
            "error":error,
            "changes":changes,
            "warnings":result.warnings,
            "verification":verification,
            "windows":plan.windows_commands()
        })
    } else {
        Value::Null
    };
    fs::write("result.json", serde_json::to_vec(&result).unwrap()).unwrap();
}

#[test]
fn command_plans_only_cover_checked_cli_routes() {
    let catalog = Catalog::load();
    let temp = tempfile::tempdir().unwrap();
    let paths = Paths {
        home: temp.path(),
        cwd: temp.path(),
        variable: &|_| None,
    };
    for (id, host) in &catalog.hosts {
        for scope in [Scope::User, Scope::Project] {
            for profile in [Profile::Local, Profile::Remote] {
                let cli = catalog
                    .route(host, &paths, scope, profile)
                    .is_some_and(|route| route.method == Method::Cli);
                for check in [Check::NotConfigured, Check::Disabled, Check::ProbeFailed] {
                    let scan = Scan {
                        profile,
                        state: State::Checked(check),
                        available: Some(Available {
                            command: Some("stub".into()),
                        }),
                    };
                    for action in [Action::Remove, Action::Install] {
                        let eligible = cli
                            && match check {
                                Check::ProbeFailed => false,
                                Check::Disabled => action == Action::Remove,
                                _ => true,
                            };
                        assert_eq!(
                            catalog
                                .command_plan(id, &paths, scope, &scan, action)
                                .is_some(),
                            eligible,
                            "{id} {profile:?} {check:?}"
                        );
                    }
                }
            }
        }
    }
}

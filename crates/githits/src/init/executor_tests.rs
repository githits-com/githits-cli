use super::config::file;
use super::executor::{Change, Outcome, Preview};
use super::status::{Check, Scan, State};
use super::*;
use serde_json::{Value, json};
use std::fs;
use std::process::Command as Process;
use std::sync::atomic::{AtomicUsize, Ordering};

fn test_bun() -> PathBuf {
    env::split_paths(&env::var_os("PATH").unwrap())
        .map(|dir| dir.join(if cfg!(windows) { "bun.exe" } else { "bun" }))
        .find(|file| file.is_file())
        .unwrap()
}

#[test]
#[ignore = "requires Bun and the TypeScript workspace"]
fn compare_init_hosts_alias_removal() {
    let bun = test_bun();
    for (id, binary, scenario) in [
        ("claude-code", "claude", "alias-both"),
        ("gemini-cli", "gemini", "alias-both"),
        ("claude-code", "claude", "alias-only"),
    ] {
        compare(
            &bun,
            id,
            binary,
            Profile::Local,
            Scope::User,
            "remove",
            scenario,
        );
    }
}

#[test]
#[ignore = "requires Bun and the TypeScript workspace"]
fn compare_init_hosts_commands() {
    let bun = test_bun();
    let catalog = Catalog::load();
    let mut cases = Vec::new();
    for scenario in ["failed-inspection", "settings-warning", "project-adapter"] {
        cases.push(("pi", "pi", Profile::Local, Scope::User, "install", scenario));
    }
    cases.push((
        "pi",
        "pi",
        Profile::Local,
        Scope::Project,
        "install",
        "project-adapter",
    ));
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
                    cases.push((id, binary, profile, scope, action, scenario));
                }
            }
        }
    }
    for (id, binary, action, case) in [
        ("claude-code", "claude", "install", "vanished"),
        ("claude-code", "claude", "remove", "vanished"),
        ("claude-code", "claude", "remove", "remove-failure"),
        ("claude-code", "claude", "remove", "wrong-scope"),
        ("claude-code", "claude", "remove", "disabled"),
        ("gemini-cli", "gemini", "install", "disabled"),
        ("gemini-cli", "gemini", "install", "malformed"),
        ("gemini-cli", "gemini", "install", "unchanged"),
        ("gemini-cli", "gemini", "remove", "disabled"),
        ("gemini-cli", "gemini", "remove", "cleanup-failure"),
        ("codex-cli", "codex", "install", "unchanged"),
        ("codex-cli", "codex", "remove", "layered"),
        ("amazon-q-cli", "qchat", "install", "fresh"),
        ("amazon-q-cli", "qchat", "remove", "replace"),
    ] {
        cases.push((id, binary, Profile::Local, Scope::User, action, case));
    }
    cases.push(("pi", "pi", Profile::Local, Scope::User, "install", "global"));
    for profile in [Profile::Local, Profile::Remote] {
        for scope in [Scope::User, Scope::Project] {
            for scenario in [
                "fresh",
                "adapter-only",
                "file-only",
                "install-failure",
                "file-failure",
                "disabled",
                "malformed",
                "lost-probe",
                "native",
                "native-adapter",
            ] {
                cases.push(("pi", "pi", profile, scope, "install", scenario));
            }
            for scenario in ["both", "native"] {
                cases.push(("pi", "pi", profile, scope, "remove", scenario));
            }
        }
        for order in ["pi-first", "claude-first"] {
            cases.push(("pi", "pi", profile, Scope::Project, "install", order));
        }
        for (id, binary) in [
            ("claude-code", "claude"),
            ("codex-cli", "codex"),
            ("gemini-cli", "gemini"),
        ] {
            cases.push((id, binary, profile, Scope::Project, "install", "fresh"));
        }
    }
    for (id, binary) in [("amazon-q-cli", "qchat"), ("codex-cli", "codex")] {
        cases.push((id, binary, Profile::Remote, Scope::User, "install", "fresh"));
    }
    for scenario in [
        "adapter-only",
        "failed-inspection",
        "no-pi",
        "bad-entry",
        "lost-probe",
    ] {
        cases.push(("pi", "pi", Profile::Local, Scope::User, "remove", scenario));
    }
    // Each case has its own home and keeps two Bun processes busy: the CLI and
    // the stub it probes. One case per two cores stays within the 5 s probe limit.
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..std::thread::available_parallelism()
            .unwrap()
            .get()
            .div_ceil(2)
        {
            scope.spawn(|| {
                while let Some((id, binary, profile, scope, action, scenario)) =
                    cases.get(next.fetch_add(1, Ordering::Relaxed))
                {
                    compare(&bun, id, binary, *profile, *scope, action, scenario);
                }
            });
        }
    });
}

fn compare(
    bun: &Path,
    id: &str,
    binary: &str,
    profile: Profile,
    scope: Scope,
    action: &str,
    scenario: &str,
) {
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
            .scanned_route(
                &catalog.hosts[id],
                &paths,
                scope,
                profile,
                scenario == "native",
            )
            .unwrap()
            .path;
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        if id == "pi"
            && (action == "remove" || matches!(scenario, "adapter-only" | "native-adapter"))
        {
            fs::write(project.join("adapter"), "").unwrap();
        }
        if !matches!(scenario, "adapter-only" | "fresh" | "missing") {
            let contents = match scenario {
                "alias-both" => {
                    r#"{"mcpServers":{"githits":{"command":"abc"},"GitHits":{"type":"http","url":"https://mcp.githits.com"}}}"#
                }
                "alias-only" => {
                    r#"{"mcpServers":{"GitHits":{"type":"http","url":"https://mcp.githits.com"}}}"#
                }
                "malformed" => "{",
                "bad-entry" => r#"{"mcpServers":{"GitHits":"x"}}"#,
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
        std::os::unix::fs::symlink("/usr/bin/which", bin.join("which")).unwrap();
        let global = root_path.join("global & tools");
        let shim_dir = if scenario == "global" {
            fs::create_dir(&global).unwrap();
            fs::write(project.join("global-dir.txt"), global.to_str().unwrap()).unwrap();
            tests::stub(
                &bin,
                "pnpm",
                if cfg!(windows) {
                    "type global-dir.txt"
                } else {
                    "/bin/cat global-dir.txt"
                },
            );
            &global
        } else {
            &bin
        };
        let body = if cfg!(windows) {
            format!(r#""%TEST_BUN%" "%TEST_STUB%" {binary} %*"#)
        } else {
            format!(r#"exec "$TEST_BUN" "$TEST_STUB" {binary} "$@""#)
        };
        tests::stub(shim_dir, binary, &body);
        let shared = matches!(scenario, "pi-first" | "claude-first");
        if shared {
            tests::stub(&bin, "claude", "exit 1");
            fs::write(&target, r#"{"mcpServers":{"other":{"command":"keep"}}}"#).unwrap();
        }
        if scenario == "no-pi" || (scope == Scope::Project && action == "remove") {
            fs::rename(&bin, root_path.join("gone")).unwrap();
            fs::create_dir(&bin).unwrap();
        }
        let mode = if profile == Profile::Remote {
            "remote"
        } else {
            "local"
        };

        let sequence = match scenario {
            "pi-first" => vec![
                ("pi", "install"),
                ("claude-code", "install"),
                ("pi", "remove"),
            ],
            "claude-first" => vec![
                ("claude-code", "install"),
                ("pi", "install"),
                ("pi", "remove"),
            ],
            _ => vec![(id, action)],
        };
        let calls = project.join("calls");
        fs::write(&calls, "").unwrap();
        for (id, action) in sequence {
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
                .env("TEST_STUB", &stub)
                .env(
                    "INIT_SCOPE",
                    if scope == Scope::User {
                        "user"
                    } else {
                        "project"
                    },
                )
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
                        env::join_paths([bin.clone(), system.join("System32")]).unwrap(),
                    );
            }
            let repeat = scenario == "fresh" || (scenario == "replace" && action == "remove");
            let repair = usize::from(scenario == "fresh" && id == "pi");
            for attempt in 0..=usize::from(repeat || scenario == "file-failure") + repair {
                if attempt == 2 {
                    fs::remove_file(project.join("adapter")).unwrap();
                }
                let output = child.output().unwrap();
                assert!(
                    output.status.success(),
                    "{id} {action} {scenario} native={native}: {} {}",
                    String::from_utf8_lossy(&output.stdout),
                    String::from_utf8_lossy(&output.stderr)
                );
                let mut result: Value =
                    serde_json::from_slice(&fs::read(project.join("result.json")).unwrap())
                        .unwrap();
                if scenario == "global" {
                    assert_eq!(result["outcome"], "success", "{result}");
                    assert!(
                        result["changes"][0]["command"]
                            .as_str()
                            .unwrap()
                            .starts_with(global.to_str().unwrap())
                    );
                    {
                        let field = &mut result["changes"][0]["command"];
                        *field = json!(
                            field
                                .as_str()
                                .unwrap()
                                .replace(root_path.to_str().unwrap(), "ROOT")
                        );
                    }
                    result["windows"][0] = json!(
                        result["windows"][0]
                            .as_str()
                            .unwrap()
                            .replace(root_path.file_name().unwrap().to_str().unwrap(), "ROOT")
                    );
                }
                if let Some(changes) = result.get_mut("changes").and_then(Value::as_array_mut) {
                    for row in changes {
                        if row["kind"] == "config-file" {
                            assert_eq!(row["path"], target.to_str().unwrap());
                            row["path"] = json!("target");
                        }
                    }
                }
                if scenario == "file-failure" && attempt == 0 {
                    assert_eq!(result["outcome"], "failed");
                    assert!(project.join("adapter").exists());
                    assert_eq!(fs::read_to_string(&target).unwrap(), "{");
                    fs::remove_file(&target).unwrap();
                }
                if scenario == "lost-probe" && action == "install" {
                    assert_eq!(result["outcome"], "failed");
                    assert_eq!(result["changes"], json!([]));
                    assert!(result["error"].as_str().unwrap().contains("`pi list`"));
                }
                if id == "pi" && scenario.starts_with("native") && action == "install" {
                    assert_eq!(result["outcome"], "success", "{result}");
                    assert!(!fs::read_to_string(&calls).unwrap().contains("install"));
                    let direct = fs::read_to_string(&target).unwrap().contains("exposure");
                    assert_eq!(direct, scenario == "native");
                    if direct && scope == Scope::Project {
                        assert!(!project.join(".mcp.json").exists());
                    }
                }
                // Other MCP servers may use the adapter, so removal never runs Pi.
                if id == "pi" && action == "remove" {
                    assert!(project.join("adapter").exists());
                    assert!(shared || fs::read_to_string(&calls).unwrap().is_empty());
                    let expected = if scenario == "adapter-only" {
                        "not_configured"
                    } else {
                        "removed"
                    };
                    assert_eq!(result["outcome"], expected, "{result}");
                }
                if scenario == "vanished" {
                    assert!(
                        result["error"]
                            .as_str()
                            .unwrap()
                            .contains("not found on PATH"),
                        "{result}"
                    );
                }
                if matches!(scenario, "alias-both" | "alias-only") {
                    let value: Value = serde_json::from_slice(&fs::read(&target).unwrap()).unwrap();
                    assert!(value["mcpServers"].get("githits").is_none());
                    assert!(value["mcpServers"].get("GitHits").is_some());
                    // Removal never touches the hosted alias or Claude plugins.
                    assert_eq!(
                        result["outcome"],
                        match (id, scenario) {
                            ("gemini-cli", _) => "verification_failed",
                            (_, "alias-only") => "not_configured",
                            _ => "removed",
                        }
                    );
                }
                if scenario == "wrong-scope" {
                    assert_eq!(result["outcome"], "failed");
                }
                if matches!(scenario, "stale" | "layered") {
                    assert_eq!(result["outcome"], "verification_failed", "{id} {action}");
                }
                if repeat {
                    let expected = match (action, attempt) {
                        ("remove", 0) => "removed",
                        ("remove", _) => "not_configured",
                        ("install", 1)
                            if scope == Scope::Project
                                || id == "pi"
                                || (profile == Profile::Remote
                                    && matches!(id, "codex-cli" | "amazon-q-cli")) =>
                        {
                            "already_configured"
                        }
                        _ => "success",
                    };
                    assert_eq!(
                        result["outcome"], expected,
                        "{id} {action} {scenario} attempt {attempt}: {result}"
                    );
                }
                if shared && action == "remove" {
                    assert_eq!(
                        fs::read_to_string(&target).unwrap(),
                        r#"{"mcpServers":{"other":{"command":"keep"}}}"#
                    );
                }
                results.push((
                    result,
                    fs::read_to_string(&calls).unwrap(),
                    fs::read(&target).ok(),
                    project.join("adapter").exists(),
                ));
            }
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
    let scope = if env::var("INIT_SCOPE").unwrap() == "project" {
        Scope::Project
    } else {
        Scope::User
    };
    let scan;
    let plan = if scope == Scope::Project && action == Action::Remove {
        let target = PathBuf::from(env::var_os("INIT_TARGET").unwrap());
        catalog
            .project_removals(&paths)
            .into_iter()
            .find(|plan| matches!(plan.preview().next(),Some(Preview::File(path)) if path==target))
    } else {
        scan = catalog
            .scan_host(
                &id,
                &paths,
                scope,
                Some(if action == Action::Remove {
                    Profile::Local
                } else {
                    profile
                }),
                action,
            )
            .await;
        if matches!(
            env::var("INIT_FIXTURE").unwrap().as_str(),
            "lost-probe" | "vanished"
        ) {
            fs::rename("../agent & tools", "../gone").unwrap();
        }
        catalog.plan(&id, &paths, scope, &scan, action)
    };
    let result = if let Some(plan) = plan {
        let mut preview = plan.preview().map(|step| match step {
            Preview::File(path) => path.to_string_lossy().into_owned(),
            Preview::Command(command) => command,
        });
        let result = plan.execute(super::config::Selection::Migrate).await;
        let summary;
        let (outcome, error) = match &result.outcome {
            Outcome::Success => ("success", None),
            Outcome::Unchanged => ("already_configured", None),
            Outcome::Removed => ("removed", None),
            Outcome::Absent => ("not_configured", None),
            Outcome::VerificationFailed(_) | Outcome::CheckFailed { after: true, .. } => {
                ("verification_failed", None)
            }
            Outcome::CheckFailed {
                source,
                after: false,
            } => {
                summary = report::check_failure(&catalog.hosts[&id].name, &paths, source, None);
                ("failed", Some(summary.as_str()))
            }
            Outcome::RepairFailed { message, .. } | Outcome::Failed(message) => {
                ("failed", Some(message.as_str()))
            }
            Outcome::FileFailed(file::Error::InvalidConfig(_)) => {
                ("failed", Some("invalid_config"))
            }
            Outcome::FileFailed(error) => panic!("{error:?}"),
        };
        let changes: Vec<_> = result
            .changes
            .iter()
            .map(|change| match change {
                Change::Command { command, ran } => {
                    // Failed cleanup steps produce a warning instead of a change.
                    assert!(preview.any(|step| &step == command));
                    let effect = if *ran { "ran" } else { "unchanged" };
                    json!({"kind":"command","command":command,"change":effect})
                }
                Change::File { path, change } => {
                    assert_eq!(preview.next().unwrap(), path.to_string_lossy());
                    let effect = format!("{change:?}").to_lowercase();
                    json!({"kind":"config-file","path":path,"change":effect})
                }
            })
            .collect();
        let verification = if matches!(result.outcome, Outcome::CheckFailed { after: true, .. }) {
            Some("probe_failed")
        } else if let Outcome::VerificationFailed(state) = result.outcome {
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
fn plans_cover_supported_routes() {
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
                let route = catalog.route(host, &paths, scope, profile);
                for check in [Check::NotConfigured, Check::Disabled, Check::ProbeFailed] {
                    let scan = Scan {
                        command_alias: None,
                        local_alias: None,
                        failed_check: None,
                        file_error: None,
                        config_path: route.as_ref().map(|route| route.path.clone()),
                        profile,
                        state: if route.as_ref().is_some_and(|r| r.directory_url.is_some()) {
                            State::Manual {
                                legacy_configured: true,
                            }
                        } else {
                            State::Checked(check)
                        },
                        available: Some(Available {
                            command: Some("stub".into()),
                        }),
                        plugin: None,
                        pi_native: false,
                    };
                    for action in [Action::Remove, Action::Install] {
                        let eligible = route.as_ref().is_some_and(|r| match action {
                            Action::Install => {
                                r.directory_url.is_none() && check == Check::NotConfigured
                            }
                            Action::Remove if scope == Scope::Project => false,
                            Action::Remove => {
                                check != Check::ProbeFailed
                                    || catalog
                                        .route(host, &paths, scope, Profile::Local)
                                        .unwrap()
                                        .method
                                        != Method::Cli
                            }
                        });
                        let plan = catalog.plan(id, &paths, scope, &scan, action);
                        assert_eq!(plan.is_some(), eligible, "{id} {profile:?} {check:?}");
                        if id == "pi"
                            && action == Action::Remove
                            && let Some(plan) = plan
                        {
                            assert_eq!(plan.windows_commands(), Vec::<String>::new());
                        }
                    }
                }
            }
        }
    }
}

#[tokio::test]
async fn native_pi_setup_and_project_removal_only_edit_its_file() {
    let catalog = Catalog::load();
    let temp = tempfile::tempdir().unwrap();
    let paths = Paths {
        home: temp.path(),
        cwd: temp.path(),
        variable: &|_| None,
    };
    for (scope, file) in [
        (Scope::User, ".pi/agent/mcp.json"),
        (Scope::Project, ".pi/mcp.json"),
    ] {
        for profile in [Profile::Local, Profile::Remote] {
            let scan = Scan {
                command_alias: None,
                local_alias: None,
                failed_check: None,
                file_error: None,
                config_path: None,
                profile,
                state: State::Checked(Check::NotConfigured),
                available: Some(Available {
                    command: Some("pi".into()),
                }),
                plugin: None,
                pi_native: true,
            };
            assert_eq!(
                scan.sign_in().as_deref(),
                Some("Run `pi mcp login GitHits`.")
            );
            let plan = catalog
                .plan("pi", &paths, scope, &scan, Action::Install)
                .unwrap();
            assert_eq!(plan.windows_commands(), Vec::<String>::new());
            assert_eq!(plan.route.path, join(temp.path(), file));
            let entry = if profile == Profile::Remote {
                json!({"url":"https://mcp.githits.com","exposure":"direct"})
            } else {
                json!({"command":"npx","args":["-y","githits@latest","mcp","start"],"exposure":"direct"})
            };
            assert_eq!(plan.route.shape.entry(), entry);
        }
    }
    let project = temp.path().join(".pi/mcp.json");
    fs::create_dir_all(project.parent().unwrap()).unwrap();
    fs::write(&project, r#"{"mcpServers":{"GitHits":{},"other":{}}}"#).unwrap();
    let removals = catalog.project_removals(&paths);
    let removal = removals
        .iter()
        .find(|plan| plan.route.path == project)
        .unwrap();
    let result = removal.execute(super::config::Selection::Migrate).await;
    assert!(matches!(result.outcome, Outcome::Removed));
    assert_eq!(
        fs::read_to_string(project).unwrap(),
        r#"{"mcpServers":{"other":{}}}"#
    );
}

#[tokio::test]
async fn shared_project_entry_has_one_removal() {
    let catalog = Catalog::load();
    let temp = tempfile::tempdir().unwrap();
    let paths = Paths {
        home: temp.path(),
        cwd: temp.path(),
        variable: &|_| None,
    };
    let project = temp.path().join(".mcp.json");
    let removals = catalog.project_removals(&paths);
    let entries: Vec<_> = removals
        .iter()
        .filter(|plan| matches!(plan.preview().next(),Some(Preview::File(path)) if path==project))
        .collect();
    assert_eq!(entries.len(), 1);
    fs::write(&project, r#"{"mcpServers":{"GitHits":"x","other":{}}}"#).unwrap();
    assert!(matches!(
        entries[0]
            .execute(super::config::Selection::Migrate)
            .await
            .outcome,
        Outcome::Removed
    ));
    assert_eq!(
        fs::read_to_string(project).unwrap(),
        r#"{"mcpServers":{"other":{}}}"#
    );
}

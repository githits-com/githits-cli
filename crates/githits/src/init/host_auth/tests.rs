use super::*;
use std::fs;

#[test]
fn capabilities_require_the_advertised_subcommands() {
    assert!(!Family::Named.supported("opencode mcp auth [name]"));
    assert!(!Family::Named.supported("opencode mcp auth list"));
    assert!(Family::Named.supported("kilo mcp auth ls\n  kilo mcp auth [name]"));
    assert!(!Family::Codex.supported("  login"));
    assert!(Family::Codex.supported("list\n  login [name]"));
    assert!(Family::Claude.supported("  login"));
    assert!(Family::for_host("claude-code", Scope::User, || true).is_none());
    assert!(matches!(
        Family::for_host("claude-code", Scope::User, || false),
        Some(Family::Claude)
    ));
    assert!(
        Family::for_host("claude-code", Scope::Project, || panic!(
            "project route is manual"
        ))
        .is_none()
    );
    assert!(Family::for_host("cursor", Scope::User, || unreachable!()).is_none());
}

#[test]
fn scoped_context_preserves_host_files_and_relative_overrides() {
    let home = tempfile::tempdir().unwrap();
    let paths = Paths {
        home: home.path(),
        cwd: home.path(),
        variable: &|key| match key {
            "CODEX_HOME" => Some("one/../two".to_owned()),
            "OPENCODE_CONFIG_DIR" => Some("profiles/open".to_owned()),
            "KILO_CONFIG_DIR" => Some("profiles/kilo".to_owned()),
            "XDG_STATE_HOME" => Some(String::new()),
            _ => None,
        },
    };
    let project = Context::new(&paths, Scope::Project).unwrap();
    assert_eq!(project.cwd, paths.cwd);
    drop(project);
    assert!(paths.cwd.exists());
    let context = Context::new(&paths, Scope::User).unwrap();
    let dir = context.cwd.clone();
    assert_ne!(dir, paths.cwd);
    assert_eq!(
        context.overrides,
        [
            ("CODEX_HOME", paths.cwd.join("two")),
            ("OPENCODE_CONFIG_DIR", paths.cwd.join("profiles/open")),
            ("KILO_CONFIG_DIR", paths.cwd.join("profiles/kilo")),
        ]
    );
    drop(context);
    assert!(!dir.exists());
    let occupied = Context::new(&paths, Scope::User).unwrap();
    let marker = occupied.cwd.join("agent-owned");
    fs::write(&marker, "keep").unwrap();
    drop(occupied);
    assert_eq!(fs::read_to_string(&marker).unwrap(), "keep");
    fs::remove_file(&marker).unwrap();
    fs::remove_dir(marker.parent().unwrap()).unwrap();
}

#[tokio::test]
async fn manual_only_targets_skip_all_commands_and_prompts() {
    use crate::init::command::Options;
    let catalog = Catalog::load();
    let options = Options {
        scope: Scope::Project,
        profile: None,
        guidance: false,
        no_color: true,
    };
    let ui = Terminal::new(&catalog, options);
    let home = tempfile::tempdir().unwrap();
    let paths = Paths {
        home: home.path(),
        cwd: home.path(),
        variable: &|_| panic!("no command environment"),
    };
    let mut hosts = Hosted::default();
    for id in ["cursor", "claude-code"] {
        hosts.remaining.insert(id, &catalog.hosts[id]);
    }
    hosts
        .authenticate(&paths, Scope::Project, &IndexMap::new(), &ui, async |_| {
            panic!("unexpected prompt")
        })
        .await;
    assert_eq!(hosts.remaining.len(), 2);
    assert!(hosts.authenticated.is_empty() && !hosts.cancelled && hosts.claude_login.is_none());
}

#[cfg(unix)]
mod unix {
    use super::*;
    use crate::init::{
        Available, Profile,
        command::Options,
        install::{Agent, Auth, Status as Installed},
        status::{Check, State},
    };
    use nix::sys::signal::{SigSet, SigmaskHow, Signal};
    use nix::sys::termios::tcgetattr;
    use std::{env, os::unix::fs::PermissionsExt, process::Stdio};

    // Execute the real foreground runner in an isolated test process. Its input
    // is a PTY so stty changes cannot affect the developer's terminal.
    #[test]
    fn consent_and_terminal() {
        let mut interrupt = SigSet::empty();
        interrupt.add(Signal::SIGINT);
        if let Ok(case) = env::var("GITHITS_STUB_CASE") {
            if case == "handled" {
                interrupt.thread_unblock().unwrap();
            }
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(child(&case));
            return;
        }
        for case in [
            "success",
            "mixed",
            "unsupported",
            "unknown",
            "already",
            "skip",
            "decline",
            "cancel",
            "cancel-run",
            "failed",
            "stale",
            "interrupt",
            "signal",
            "handled",
            "recheck",
            "project",
        ] {
            let temp = tempfile::tempdir().unwrap();
            let home = temp.path().canonicalize().unwrap();
            let tty = nix::pty::openpty(None, None).unwrap();
            let before = tcgetattr(&tty.slave).unwrap();
            let mut child = std::process::Command::new(env::current_exe().unwrap());
            child
                .args([
                    "--exact",
                    "init::host_auth::tests::unix::consent_and_terminal",
                    "--nocapture",
                ])
                .current_dir(&home)
                .env_clear()
                .env("HOME", &home)
                .env("TMPDIR", &home)
                .env("PATH", &home)
                .env("GITHITS_STUB_CASE", case)
                .stdin(Stdio::from(tty.slave.try_clone().unwrap()))
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            // Unlike the CLI, libtest runs setup on a worker. Keep the harness
            // thread from receiving the stub's SIGINT after the worker has
            // started the recheck. Only the runtime thread unblocks it.
            let previous = (case == "handled")
                .then(|| interrupt.thread_swap_mask(SigmaskHow::SIG_BLOCK).unwrap());
            let spawned = child.spawn();
            if let Some(mask) = previous {
                mask.thread_set_mask().unwrap();
            }
            let output = spawned.unwrap().wait_with_output().unwrap();
            assert!(
                output.status.success(),
                "{case} {}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert_eq!(tcgetattr(&tty.slave).unwrap(), before, "{case}");
            let text = String::from_utf8(output.stdout).unwrap();
            assert!(
                !text.contains("PRIVATE")
                    && !String::from_utf8_lossy(&output.stderr).contains("PRIVATE")
            );
            let log = fs::read_to_string(home.join("calls")).unwrap();
            assert!(log.starts_with("codex mcp --help\n"), "{case}");
            let complete = matches!(case, "success" | "already" | "project");
            assert_eq!(
                text.contains("GitHits sign-in is complete for the checked tools."),
                complete,
                "{case}"
            );
            assert_eq!(text.contains("  Ready\n"), complete, "{case}");
            assert!(!text.contains("supporting guidance was repaired"));
            assert_eq!(
                text.contains("Sign-in cancelled."),
                matches!(
                    case,
                    "cancel" | "cancel-run" | "interrupt" | "signal" | "recheck"
                ),
                "{case}"
            );
            if case == "mixed" {
                assert!(text.contains("GitHits CLI (local integrations)"));
                assert!(text.contains("Grok Build (Cursor)"));
                assert!(text.contains("      npx -y githits@latest login\n"));
                assert!(!text.contains("Complete sign-in in each tool:\n\n  Codex"));
            }
            if matches!(case, "stale" | "failed" | "handled") {
                assert!(
                    text.contains("Codex CLI: Sign-in is not complete yet. See Next Steps below.")
                );
            }
            if case == "unsupported" {
                assert_eq!(log, "codex mcp --help\nkilo mcp auth --help\n");
            }
            if matches!(
                case,
                "already" | "unsupported" | "unknown" | "decline" | "cancel" | "cancel-run"
            ) {
                assert!(!log.contains("login") && !log.contains("auth GitHits"));
            }
            if matches!(
                case,
                "failed" | "handled" | "stale" | "success" | "project" | "mixed"
            ) {
                assert_eq!(
                    log,
                    "codex mcp --help\ncodex mcp list --json\nkilo mcp auth --help\nkilo mcp auth list\ncodex mcp login githits\ncodex mcp list --json\nkilo mcp auth GitHits\nkilo mcp auth list\n",
                    "{case}"
                );
            }
            if matches!(case, "interrupt" | "signal" | "recheck" | "skip") {
                assert!(!log.contains("kilo mcp auth GitHits"), "{case}");
            }
            if case == "skip" {
                assert!(!log.contains("login"));
            }
        }
    }

    async fn child(case: &str) {
        let home = env::current_dir().unwrap();
        let paths = Paths {
            home: &home,
            cwd: &home,
            variable: &|key| (key == "CODEX_HOME").then(|| "config".into()),
        };
        let catalog = Catalog::load();
        let options = Options {
            scope: if case == "project" {
                Scope::Project
            } else {
                Scope::User
            },
            profile: Some(Profile::Remote),
            guidance: false,
            no_color: true,
        };
        let ui = Terminal::new(&catalog, options);
        let mut scans = IndexMap::new();
        let mut agents = vec![];
        let mut ids = vec!["codex-cli", "kilo-code"];
        if case == "mixed" {
            ids.extend(["cursor", "cline"]);
        }
        for &id in &ids {
            let host = &catalog.hosts[id];
            if matches!(id, "codex-cli" | "kilo-code") {
                let script = home.join(host.binary.as_deref().unwrap());
                fs::write(&script, include_str!("stub.sh")).unwrap();
                fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
                scans.insert(
                    id,
                    Scan {
                        command_alias: None,
                        local_alias: None,
                        failed_check: None,
                        state: State::Checked(Check::Configured),
                        profile: Profile::Remote,
                        available: Some(Available {
                            command: Some(script),
                        }),
                        file_error: None,
                        config_path: None,
                        plugin: None,
                        pi_native: false,
                    },
                );
            }
            agents.push(Agent {
                id,
                name: &host.name,
                status: Installed::AlreadyConfigured,
                message: None,
                retry: None,
                changes: None,
                manual_action: None,
                blocks_guidance: false,
                hosted: id != "cline",
                requested: true,
                unconfirmed: false,
                checked: None,
                plugin: None,
                sign_in: None,
                reason: None,
            });
        }
        let install = Install {
            options,
            agents,
            guidance: None,
            auth: Auth::NotApplicable,
        };
        let selected = Selection {
            mcp: vec![],
            guidance: vec![("codex-cli", Profile::Remote)],
            unchanged: ids,
        };
        let mut hosts = Hosted::selected(&catalog, &install, &selected);
        let before = tcgetattr(std::io::stdin()).unwrap();
        hosts
            .authenticate(&paths, options.scope, &scans, &ui, async |prompt| {
                assert_eq!(tcgetattr(std::io::stdin()).unwrap(), before);
                match (case, prompt) {
                    ("unsupported" | "already" | "unknown", _) => panic!("unexpected consent"),
                    ("decline", Prompt::SignIn) | ("skip", Prompt::Run) => Choice::Skip,
                    ("cancel", Prompt::SignIn) | ("cancel-run", Prompt::Run) => Choice::Cancel,
                    _ => Choice::Yes,
                }
            })
            .await;
        assert_eq!(
            hosts.authenticated.len(),
            match case {
                "success" | "mixed" | "project" | "already" => 2,
                "failed" | "handled" | "stale" => 1,
                _ => 0,
            }
        );
        ui.complete(&install, hosts, None);
    }
}

#[cfg(windows)]
#[tokio::test]
async fn windows_shim_can_probe_and_decline_a_command() {
    use crate::init::{
        Available, Profile,
        command::Options,
        status::{Check, State},
    };
    let home = tempfile::Builder::new()
        .prefix("test host ")
        .tempdir()
        .unwrap();
    let script = home.path().join("codex.cmd");
    fs::write(&script,concat!(
        "@echo off\r\n",
        "if \"%~2\"==\"--help\" (echo login & echo list & exit /b 0)\r\n",
        "if not \"%~2\"==\"list\" exit /b 1\r\n",
        r#"echo [{"name":"githits","enabled":true,"transport":{"type":"streamable_http","url":"https://mcp.githits.com"},"auth_status":"not_logged_in"}]"#,
        "\r\n"
    )).unwrap();
    let catalog = Catalog::load();
    let options = Options {
        scope: Scope::User,
        profile: None,
        guidance: false,
        no_color: true,
    };
    let ui = Terminal::new(&catalog, options);
    let paths = Paths {
        home: home.path(),
        cwd: home.path(),
        variable: &|_| None,
    };
    let scans = IndexMap::from([(
        "codex-cli",
        Scan {
            command_alias: None,
            local_alias: None,
            failed_check: None,
            state: State::Checked(Check::Configured),
            profile: Profile::Remote,
            available: Some(Available {
                command: Some(script),
            }),
            file_error: None,
            config_path: None,
            plugin: None,
            pi_native: false,
        },
    )]);
    for action in [Choice::Skip, Choice::Cancel] {
        let mut hosts = Hosted::default();
        hosts
            .remaining
            .insert("codex-cli", &catalog.hosts["codex-cli"]);
        let mut prompts = vec![];
        hosts
            .authenticate(&paths, Scope::User, &scans, &ui, async |prompt| {
                prompts.push(prompt);
                if prompt == Prompt::SignIn {
                    Choice::Yes
                } else {
                    action
                }
            })
            .await;
        assert_eq!(prompts, [Prompt::SignIn, Prompt::Run]);
        assert_eq!(hosts.cancelled, action == Choice::Cancel);
        assert!(hosts.remaining.contains_key("codex-cli"));
    }
}

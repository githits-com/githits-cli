//! Terminal setup selects from the full scan. Unlike staged installation,
//! it checks local sign-in before making any changes to the agent files.
use super::command::{self, Entry, Options};
use super::install::{self, Auth, Install};
use super::report::Terminal;
use super::status::{Check, Scan, State};
use super::{Catalog, Paths, Profile, guidance, report};
use crate::auth::setup;
use indexmap::IndexMap;
use std::process::ExitCode;

pub(super) struct Selection<'a> {
    pub mcp: Vec<&'a str>,
    pub guidance: Vec<(&'a str, Profile)>,
    pub unchanged: Vec<&'a str>,
}

impl<'a> Selection<'a> {
    fn all(entries: &[Entry<'a>], scans: &IndexMap<&str, Scan>) -> Self {
        let mut selected = Self {
            mcp: Vec::new(),
            guidance: Vec::new(),
            unchanged: Vec::new(),
        };
        let report_all = !entries
            .iter()
            .any(|e| e.actionable() || e.needs_recovery() || e.status == "manual_action_required");
        for e in entries {
            if e.actionable() || e.needs_recovery() {
                if e.status != "already_configured" {
                    selected.mcp.push(e.id);
                }
                if !e.conflict && matches!(e.guidance_status, "needs_setup" | "already_configured")
                {
                    selected.guidance.push((e.id, scans[e.id].profile));
                }
            } else if report_all && e.status == "already_configured" {
                selected.unchanged.push(e.id);
            }
        }
        selected
    }

    pub fn no_actions(&self) -> bool {
        self.mcp.is_empty() && self.guidance.is_empty()
    }

    fn needs_login(&self, catalog: &Catalog, scans: &IndexMap<&str, Scan>) -> bool {
        self.mcp.iter().any(|&id| {
            let scan = &scans[id];
            !catalog.hosts[id].http(scan.profile)
                && scan.file_error.is_none()
                && matches!(
                    scan.state,
                    State::Checked(Check::NotConfigured | Check::NonCanonical)
                )
        })
    }
}

pub(super) async fn run(
    catalog: &Catalog,
    paths: &Paths<'_>,
    options: Options,
    skip_login: bool,
    no_browser: bool,
    port: Option<u16>,
) -> ExitCode {
    let ui = Terminal::new(catalog, options);
    ui.start();
    let scans = command::scan(catalog, paths, options, |name| ui.progress(name)).await;
    execute(
        catalog,
        paths,
        options,
        &ui,
        &scans,
        (!skip_login).then(|| login(&ui, no_browser, port)),
    )
    .await
}

async fn execute<'a>(
    catalog: &'a Catalog,
    paths: &Paths<'_>,
    options: Options,
    ui: &Terminal<'_>,
    scans: &IndexMap<&'a str, Scan>,
    sign_in: Option<impl Future<Output = Result<setup::Outcome, crate::Failure>>>,
) -> ExitCode {
    let entries: Vec<_> = scans
        .iter()
        .map(|(&id, scan)| command::entry(id, &catalog.hosts[id], scan, options, paths))
        .collect();
    if !ui.detected(&entries) {
        return ExitCode::SUCCESS;
    }
    let mut selection = Selection::all(&entries, scans);
    ui.chosen(&entries, &selection);
    if selection.no_actions() && selection.unchanged.is_empty() {
        return ExitCode::SUCCESS;
    }
    ui.review(&entries, &selection, scans);
    let auth = if selection.needs_login(catalog, scans) {
        ui.heading("Sign in");
        if let Some(sign_in) = sign_in {
            match sign_in.await {
                Err(error) => {
                    eprintln!(
                        "{}\n",
                        crate::error_text(&error, crate::terminal::stderr_width(80))
                    );
                    return ExitCode::FAILURE;
                }
                Ok(outcome) => {
                    ui.login_result(&outcome, selection.mcp.contains(&"cursor"));
                    Some(outcome)
                }
            }
        } else {
            println!("  Skipping authentication (--skip-login).\n");
            None
        }
    } else {
        None
    };
    ui.heading("Install and verify");
    let mut result = Install {
        options,
        agents: vec![],
        guidance: None,
        auth: Auth::NotApplicable,
    };
    for &id in selection.mcp.iter().chain(&selection.unchanged) {
        result.agents.push(
            install::install_agent(
                catalog,
                paths,
                options,
                id,
                &scans[id],
                selection.mcp.len() > 1,
                install::Output::Terminal,
            )
            .await,
        );
    }
    // The existing file editor can discover a new conflict after sign-in.
    selection
        .guidance
        .retain(|(id, _)| !result.agents.iter().any(|a| a.id == *id && a.conflict));
    if options.guidance && !selection.no_actions() {
        install::apply_guidance(&mut result, &selection.guidance, paths, scans, false);
    }
    report::sections(catalog, paths, &result, &selection.guidance);
    let shared = shared_guidance(&result, paths, &entries, scans);
    ui.summary(&result, shared);
    let hosts = super::host_auth::Hosted::selected(catalog, &result, &selection);
    ui.complete(&result, hosts, auth.as_ref());
    if result.failed() {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}

fn shared_guidance(
    result: &Install<'_>,
    paths: &Paths<'_>,
    entries: &[Entry<'_>],
    scans: &IndexMap<&str, Scan>,
) -> bool {
    if result.guidance.is_some() {
        return result.shared_skills(paths);
    }
    let base = result.base(paths);
    let shared = base.join(".agents/skills");
    let configured: Vec<_> = entries
        .iter()
        .filter(|e| e.guidance_status == "already_configured")
        .map(|e| (e.id, scans[e.id].profile))
        .collect();
    guidance::owners(&configured, result.options.scope, base)
        .keys()
        .any(|path| path.starts_with(&shared))
}

async fn login(
    ui: &Terminal<'_>,
    no_browser: bool,
    port: Option<u16>,
) -> Result<setup::Outcome, crate::Failure> {
    match setup::check().await? {
        setup::Check::Done(outcome) => Ok(outcome),
        setup::Check::Login(pending) => {
            ui.explain_login(no_browser);
            pending
                .sign_in(no_browser, port, |message| {
                    for line in message.strip_suffix('\n').unwrap_or(message).split('\n') {
                        if line.is_empty() {
                            println!();
                        } else {
                            println!("    {line}");
                        }
                    }
                })
                .await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::setup::Outcome;
    use crate::init::{Action, Scope};
    use std::fs;

    async fn cline_setup(
        guidance: bool,
        login: impl FnOnce(&std::path::Path) -> Result<Outcome, crate::Failure>,
    ) -> (tempfile::TempDir, ExitCode) {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path();
        let project = base.join("project");
        fs::create_dir(&project).unwrap();
        let paths = Paths {
            home: base,
            cwd: &project,
            variable: &|_| None,
        };
        let settings = base.join(".cline/data/settings");
        fs::create_dir_all(&settings).unwrap();
        let path = settings.join("cline_mcp_settings.json");
        let catalog = Catalog::load();
        let options = Options {
            scope: Scope::User,
            profile: None,
            guidance,
            no_color: true,
        };
        let ui = Terminal::new(&catalog, options);
        let scan = catalog
            .scan_host("cline", &paths, Scope::User, None, Action::Install)
            .await;
        let scans = IndexMap::from([("cline", scan)]);
        let mut called = false;
        let sign_in = async {
            assert!(!path.exists());
            called = true;
            login(&path)
        };
        let code = execute(&catalog, &paths, options, &ui, &scans, Some(sign_in)).await;
        assert!(called);
        (dir, code)
    }

    async fn with_login(outcome: Result<Outcome, crate::Failure>, succeeds: bool) {
        let (dir, code) = cline_setup(false, |_| outcome).await;
        assert_eq!(
            dir.path()
                .join(".cline/data/settings/cline_mcp_settings.json")
                .is_file(),
            succeeds
        );
        assert_eq!(
            code,
            if succeeds {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        );
    }

    #[tokio::test]
    async fn conflict_added_during_sign_in_prevents_guidance_writes() {
        let conflict = r#"{"mcpServers":{"GitHits":{},"githits":{}}}"#;
        let (dir, code) = cline_setup(true, |file| {
            fs::write(file, conflict).unwrap();
            Ok(Outcome::SignedIn)
        })
        .await;
        assert_eq!(code, ExitCode::FAILURE);
        assert_eq!(
            fs::read_to_string(
                dir.path()
                    .join(".cline/data/settings/cline_mcp_settings.json")
            )
            .unwrap(),
            conflict
        );
        assert!(!dir.path().join(".agents/skills").exists());
    }

    #[tokio::test]
    async fn fatal_checks_stop_before_agent_writes() {
        with_login(Err(crate::configuration("Invalid HTTPS_PROXY")), false).await;
        with_login(
            Err(crate::Failure::new(
                "KEYCHAIN_TIMEOUT",
                "test timeout",
                true,
            )),
            false,
        )
        .await;
    }

    #[tokio::test]
    async fn completed_and_recoverable_login_outcomes_install_after_the_check() {
        for outcome in [
            Outcome::SignedIn,
            Outcome::Failed(crate::Failure::new("NETWORK", "fixture offline", true)),
            Outcome::Failed(crate::configuration("Invalid storage")),
        ] {
            with_login(Ok(outcome), true).await;
        }
    }

    #[tokio::test]
    async fn unsaved_refresh_installs_without_a_second_exchange() {
        with_login(
            Ok(Outcome::Unsaved(
                crate::auth::StorageMode::Keychain.save_failure(),
            )),
            true,
        )
        .await;
    }

    #[tokio::test]
    async fn unsaved_browser_sign_in_keeps_installing() {
        with_login(Ok(setup::refused_final_save()), true).await;
    }

    #[tokio::test]
    async fn keychain_warning_keeps_installing() {
        with_login(Ok(setup::unavailable_keychain_fixture()), true).await;
    }

    #[tokio::test]
    async fn expired_callback_keeps_no_browser_and_port() {
        let outcome = setup::expired_callback_fixture(true, Some(49152));
        assert!(matches!(
            outcome,
            Outcome::CallbackExpired {
                no_browser: true,
                port: Some(49152)
            }
        ));
        with_login(Ok(outcome), true).await;
    }

    #[tokio::test]
    async fn expired_browser_callback_keeps_installing() {
        with_login(Ok(setup::expired_callback_fixture(false, None)), true).await;
    }

    #[tokio::test]
    async fn failed_save_preserves_the_lock_recovery_even_in_keychain_mode() {
        let outcome = setup::lock_timeout_fixture();
        assert!(
            matches!(&outcome, Outcome::LoginNotSaved(reason) if reason.contains("lock at ~") && reason.contains("remove this directory and retry."))
        );
        with_login(Ok(outcome), true).await;
    }

    #[tokio::test]
    async fn failed_file_save_reports_the_io_error() {
        let outcome = setup::failed_file_save_fixture();
        assert!(
            matches!(&outcome, Outcome::LoginNotSaved(reason) if reason.contains("No space left on device"))
        );
        with_login(Ok(outcome), true).await;
    }

    #[tokio::test]
    async fn invalid_override_installs_without_starting_login() {
        with_login(
            Ok(Outcome::InvalidOverride(
                "GITHITS_API_TOKEN is set but empty.",
            )),
            true,
        )
        .await;
    }
}

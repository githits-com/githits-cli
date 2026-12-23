//! Terminal setup selects from the full scan. Unlike staged installation,
//! it checks local sign-in before making any changes to the agent files.
mod questions;
mod skills;

#[derive(Clone, Copy, Default)]
pub(super) struct Flow {
    pub guided: bool,
    pub ask_guidance: bool,
    pub skip_login: bool,
    pub no_browser: bool,
    pub port: Option<u16>,
}

impl Flow {
    fn retry(self, options: Options) -> String {
        let mut retry = "npx -y githits@latest init".to_owned();
        if options.scope == super::Scope::Project {
            retry.push_str(" --project");
        }
        if options.profile.is_some() {
            retry.push_str(&format!(" --{}", options.mode()));
        }
        if !options.guidance {
            retry.push_str(" --no-guidance");
        }
        if self.skip_login {
            retry.push_str(" --skip-login");
        }
        if self.no_browser {
            retry.push_str(" --no-browser");
        }
        if let Some(port) = self.port {
            retry.push_str(&format!(" --port {port}"));
        }
        retry
    }
}

use super::command::{self, Entry, Options};
use super::install::{self, Auth, Install};
use super::report::Terminal;
use super::status::{Check, Scan, State};
use super::{Catalog, Paths, Profile, guidance, report};
use crate::auth::setup;
use indexmap::IndexMap;
use std::process::ExitCode;

#[derive(Clone, Copy)]
pub(super) enum LocalTarget {
    Mcp { cursor: bool },
    Skills,
}

pub(super) struct Selection<'a> {
    pub mcp: Vec<&'a str>,
    pub guidance: Vec<(&'a str, Profile)>,
    pub unchanged: Vec<&'a str>,
}

impl<'a> Selection<'a> {
    fn from_entries(
        entries: &[Entry<'a>],
        scans: &IndexMap<&str, Scan>,
        picked: Option<&[&str]>,
        guidance: bool,
    ) -> Self {
        let mut selected = Self {
            mcp: Vec::new(),
            guidance: Vec::new(),
            unchanged: Vec::new(),
        };
        let report_all = !entries
            .iter()
            .any(|e| e.actionable() || e.needs_recovery() || e.status == "manual_action_required");
        for e in entries {
            if picked.is_some_and(|ids| !ids.contains(&e.id)) {
                continue;
            }
            if e.actionable() || e.needs_recovery() {
                if e.status != "already_configured" {
                    selected.mcp.push(e.id);
                }
                if guidance
                    && !e.conflict
                    && matches!(e.guidance_status, "needs_setup" | "already_configured")
                {
                    selected.guidance.push((e.id, scans[e.id].profile));
                } else if e.status == "already_configured" {
                    selected.unchanged.push(e.id);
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
    flow: Flow,
) -> ExitCode {
    let mut ui = Terminal::new(catalog, options);
    ui.intro();
    if flow.guided {
        match questions::route(&mut ui.options).await {
            Err(exit) => return exit,
            Ok(true) => {
                return skills::run(catalog, paths, &ui, flow)
                    .await
                    .unwrap_or_else(|exit| exit);
            }
            Ok(false) => (),
        }
    }
    ui.start();
    let scans = command::scan(catalog, paths, ui.options, None, |name| ui.progress(name)).await;
    execute(catalog, paths, &mut ui, &scans, flow, async |ui, target| {
        login(ui, flow, target).await
    })
    .await
    .unwrap_or_else(|exit| exit)
}

async fn execute<'a>(
    catalog: &'a Catalog,
    paths: &Paths<'_>,
    ui: &mut Terminal<'_>,
    scans: &IndexMap<&'a str, Scan>,
    flow: Flow,
    sign_in: impl AsyncFnOnce(&Terminal<'_>, LocalTarget) -> Result<Option<setup::Outcome>, ExitCode>,
) -> Result<ExitCode, ExitCode> {
    let entries: Vec<_> = scans
        .iter()
        .map(|(&id, scan)| command::entry(id, &catalog.hosts[id], scan, ui.options, paths, false))
        .collect();
    if !ui.detected(&entries) {
        return Ok(ExitCode::SUCCESS);
    }
    ui.heading("Choose tools");
    let picked = if flow.guided
        && entries
            .iter()
            .any(|e| e.actionable() || e.needs_recovery() || e.status == "manual_action_required")
    {
        Some(questions::pick(ui, &entries, flow).await?)
    } else {
        None
    };
    let mut selection =
        Selection::from_entries(&entries, scans, picked.as_deref(), ui.options.guidance);
    ui.chosen(&entries, &selection, picked.as_deref());
    if selection.no_actions() && selection.unchanged.is_empty() {
        return Ok(ExitCode::SUCCESS);
    }
    if flow.ask_guidance
        && !selection.guidance.is_empty()
        && !questions::guidance(ui.options).await?
    {
        ui.options.guidance = false;
        selection = Selection::from_entries(&entries, scans, picked.as_deref(), false);
    }
    let options = ui.options;
    ui.review(&entries, &selection, scans, flow.guided);
    if flow.guided && !selection.no_actions() {
        questions::confirm("Continue with GitHits setup?", options.no_color).await?;
    }
    let auth = if selection.needs_login(catalog, scans) {
        ui.heading("Sign in");
        sign_in(
            ui,
            LocalTarget::Mcp {
                cursor: selection.mcp.contains(&"cursor"),
            },
        )
        .await?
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
    let shared = options.guidance && shared_guidance(&result, paths, &entries, scans);
    ui.summary(&result, shared);
    let mut hosts = super::host_auth::Hosted::selected(catalog, &result, &selection);
    // Guidance-only hosts are not install outcomes; take plugin identity from the scan.
    hosts.plugins = scans
        .iter()
        .filter(|(_, scan)| scan.plugin.is_some())
        .map(|(&id, _)| id)
        .collect();
    hosts.pi_sign_in = scans.get("pi").and_then(Scan::sign_in);
    let mut interrupted = false;
    if flow.guided && !flow.skip_login {
        hosts
            .authenticate(paths, options.scope, scans, ui, async |question| {
                let answer = questions::hosted(question, options.no_color).await;
                hosted_answer(answer, &mut interrupted)
            })
            .await;
    }
    ui.complete(&result, hosts, auth.as_ref());
    Ok(if interrupted {
        ExitCode::from(130)
    } else if result.failed() {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    })
}

// Prompt I/O failure leaves hosted sign-in manual. Only Ctrl-C overrides
// the status of the installation that has already finished.
fn hosted_answer(
    answer: std::io::Result<super::host_auth::Choice>,
    interrupted: &mut bool,
) -> super::host_auth::Choice {
    answer.unwrap_or_else(|error| {
        *interrupted = error.kind() == std::io::ErrorKind::Interrupted;
        super::host_auth::Choice::Cancel
    })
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
    guidance::owners(&configured, result.options.scope, paths)
        .keys()
        .any(|path| path.starts_with(&shared))
}

fn fatal(error: crate::Failure) -> ExitCode {
    eprintln!(
        "{}\n",
        crate::error_text(&error, crate::terminal::stderr_width(80))
    );
    ExitCode::FAILURE
}

async fn login(
    ui: &Terminal<'_>,
    flow: Flow,
    target: LocalTarget,
) -> Result<Option<setup::Outcome>, ExitCode> {
    use setup::Outcome;
    if flow.skip_login {
        println!("  Skipping authentication (--skip-login).\n");
        return Ok(None);
    }
    loop {
        let outcome = match setup::check(flow.no_browser, flow.port)
            .await
            .map_err(fatal)?
        {
            setup::Check::Done(outcome) => outcome,
            setup::Check::Login(pending) => {
                ui.explain_login(flow.no_browser);
                if flow.guided && !questions::local(ui, flow, None).await? {
                    ui.task(
                        "⚠",
                        "Sign-in skipped",
                        "sign in later with `npx -y githits@latest login`",
                    );
                    return Ok(None);
                }
                pending
                    .sign_in(flow.no_browser, flow.port, |message| {
                        for line in message.strip_suffix('\n').unwrap_or(message).split('\n') {
                            if line.is_empty() {
                                println!()
                            } else {
                                println!("    {line}")
                            }
                        }
                    })
                    .await
                    .map_err(fatal)?
            }
        };
        ui.login_result(&outcome, target, flow.guided);
        if flow.guided
            && matches!(
                outcome,
                Outcome::Failed(_)
                    | Outcome::LoginNotSaved(_)
                    | Outcome::KeychainUnavailable { .. }
                    | Outcome::CallbackExpired { .. }
            )
        {
            if questions::local(ui, flow, Some(&outcome)).await? {
                continue;
            }
            if matches!(outcome, Outcome::Failed(_)) {
                println!("    Continuing without authentication...\n");
            }
        }
        return Ok(Some(outcome));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::setup::Outcome;
    use crate::init::{Action, Scope};
    use std::fs;

    #[test]
    fn only_a_prompt_interrupt_overrides_the_install_status() {
        use std::io::ErrorKind;
        for kind in [ErrorKind::NotConnected, ErrorKind::Interrupted] {
            let mut interrupted = false;
            assert_eq!(
                hosted_answer(Err(kind.into()), &mut interrupted),
                crate::init::host_auth::Choice::Cancel
            );
            assert_eq!(interrupted, kind == ErrorKind::Interrupted);
        }
    }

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
        let mut ui = Terminal::new(&catalog, options);
        let scan = catalog
            .scan_host("cline", &paths, Scope::User, None, Action::Install)
            .await;
        let scans = IndexMap::from([("cline", scan)]);
        let mut called = false;
        let sign_in = async |ui: &Terminal<'_>, target| {
            assert!(!path.exists());
            called = true;
            let outcome = login(&path).map_err(fatal)?;
            ui.login_result(&outcome, target, false);
            Ok(Some(outcome))
        };
        let code = execute(&catalog, &paths, &mut ui, &scans, Flow::default(), sign_in)
            .await
            .unwrap_or_else(|exit| exit);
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

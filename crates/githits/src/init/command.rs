use super::status::{Check, Scan, State};
use super::{Catalog, Paths, Profile, Scope, guidance, report};
use crate::auth;
use clap::Args;
use futures_util::future::join_all;
use indexmap::IndexMap;
use serde::Serialize;
use serde_json::json;
use std::{env, process::ExitCode};

#[derive(clap::Subcommand)]
enum ActionCommand {
    /// Remove GitHits MCP configuration and supporting guidance.
    #[command(mut_args = |arg| match arg.get_id().as_str() {
        "yes"|"project"|"keep_guidance" => arg,
        _ => arg.hide(true),
    })]
    Uninstall {
        #[command(flatten)]
        removal: super::UninstallArgs,
        // Parse setup options after the alias solely to reject them, without
        // advertising them as valid removal options in --help.
        #[command(flatten)]
        setup: SetupFlags,
    },
}

#[derive(Args)]
#[command(
    args_override_self = true,
    disable_help_subcommand = true,
    after_help = "Choose hosted MCP, local MCP with opt-in experimental features, or direct CLI
use with supporting skills. MCP setup asks whether to install supporting
skills and instructions. Select your agents, review changes and follow their
sign-in steps. Claude Desktop connects through the GitHits directory."
)]
pub(crate) struct InitArgs {
    #[command(subcommand)]
    command: Option<ActionCommand>,
    #[arg(hide = true)]
    actions: Vec<String>,
    #[arg(long, hide = true)]
    no_color: bool,
    /// Skip prompts and configure all detected tools in a terminal.
    #[arg(short = 'y', long)]
    yes: bool,
    /// Set up GitHits for the current project.
    #[arg(long)]
    project: bool,
    #[command(flatten)]
    setup: SetupFlags,
}

#[derive(Args)]
struct SetupFlags {
    /// Skip authentication.
    #[arg(long)]
    skip_login: bool,
    /// Print the sign-in URL and callback forwarding instructions.
    #[arg(long)]
    no_browser: bool,
    /// Port for the local sign-in callback.
    #[arg(long,value_name="port",value_parser=auth::parse_port,allow_hyphen_values=true)]
    port: Option<u16>,
    /// Use hosted MCP.
    #[arg(long)]
    remote: bool,
    /// Use local MCP where supported, remote otherwise.
    #[arg(long)]
    local: bool,
    /// Install supporting GitHits skills and instructions.
    #[arg(long, overrides_with = "no_guidance")]
    guidance: bool,
    /// Install plain MCP without supporting guidance.
    #[arg(long, overrides_with = "guidance")]
    no_guidance: bool,
    /// Scan supported agents without installing.
    #[arg(long)]
    detect_agents: bool,
    /// Install MCP server for comma-separated agent IDs from --detect-agents.
    #[arg(long, value_name = "ids", allow_hyphen_values = true)]
    install_agents: Option<String>,
    /// Emit JSON for --detect-agents or --install-agents.
    #[arg(long)]
    json: bool,
}

pub(super) fn invalid(message: &str, json: bool) -> ExitCode {
    if json {
        let value = json!({"error":message,"code":"INVALID_ARGUMENT","retryable":false});
        eprintln!("{value}");
    } else {
        eprintln!("{message}");
    }
    ExitCode::FAILURE
}

impl Scope {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Project => "project",
        }
    }
}

impl Profile {
    fn label(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Remote => "remote",
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Options {
    pub scope: Scope,
    pub profile: Option<Profile>,
    pub guidance: bool,
    pub no_color: bool,
}

impl Options {
    pub fn mode(self) -> &'static str {
        self.profile.map_or("preserve", Profile::label)
    }
    pub fn command(self, ids: Option<&str>) -> String {
        let project = if self.scope == Scope::Project {
            "--project "
        } else {
            ""
        };
        let action = ids.map_or_else(
            || "--detect-agents".to_string(),
            |ids| format!("--install-agents {ids}"),
        );
        let profile = self
            .profile
            .map_or_else(String::new, |p| format!(" --{}", p.label()));
        let plain = if self.guidance { "" } else { " --no-guidance" };
        format!("npx -y githits@latest init {project}{action}{profile}{plain}")
    }
}

#[derive(Serialize)]
pub(super) struct Manual<'a> {
    pub url: &'a str,
    pub instructions: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub status: &'static str,
    #[serde(skip)]
    pub conflict: bool,
    /// An enabled host plugin provides GitHits and owns sign-in.
    #[serde(skip)]
    pub plugin: bool,
    /// Sign-in step that replaces the host's standard one.
    #[serde(skip)]
    pub sign_in: Option<String>,
    pub guidance_status: &'static str,
    pub setup_profile: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shared_config_notice: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_action: Option<Manual<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transport: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verification_instructions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl Entry<'_> {
    pub fn actionable(&self) -> bool {
        self.status == "needs_setup"
            || (self.status == "already_configured" && self.guidance_status == "needs_setup")
    }

    pub fn needs_recovery(&self) -> bool {
        matches!(self.status, "disabled" | "probe_failed")
    }
}

pub(super) async fn scan<'a>(
    catalog: &'a Catalog,
    paths: &Paths<'_>,
    options: Options,
    install_ids: Option<&str>,
    progress: impl Fn(&str),
) -> IndexMap<&'a str, Scan> {
    let started = std::time::Instant::now();
    let scope = options.scope.label();
    trace!("scan:start scope={scope} total={}", catalog.hosts.len());
    let progress = &progress;
    let checks = catalog.hosts.keys().map(|id| async move {
        let start = std::time::Instant::now();
        trace!("agent:start agent={id} scope={scope}");
        let scan = catalog
            .scan_host_with(
                id,
                paths,
                options.scope,
                options.profile,
                super::Action::Install,
                install_ids.is_none_or(|ids| ids.split(',').any(|item| item.trim() == id)),
            )
            .await;
        let status = status(&scan);
        trace!(
            "agent:end agent={id} status={} elapsedMs={}",
            status,
            start.elapsed().as_millis()
        );
        progress(&catalog.hosts[id].name);
        (id.as_str(), scan)
    });
    let mut scans: IndexMap<_, _> = join_all(checks).await.into_iter().collect();
    // A new .mcp.json overrides Copilot's committed definition. Preserve
    // its transport before setup chooses auth or writes the shared file.
    if options.scope == Scope::Project
        && options.profile.is_none()
        && scans.get("github-copilot-cli").is_some_and(|scan| {
            scan.profile == Profile::Remote
                && matches!(
                    scan.state,
                    State::Checked(Check::Configured | Check::NonCanonical)
                )
        })
    {
        for id in ["claude-code", "pi"] {
            if let Some(scan) = scans.get_mut(id)
                && !scan.pi_native
                && scan.file_error.is_none()
                && scan.state == State::Checked(Check::NotConfigured)
            {
                scan.profile = Profile::Remote;
            }
        }
    }
    trace!("scan:end elapsedMs={}", started.elapsed().as_millis());
    scans
}

fn status(scan: &Scan) -> &'static str {
    match scan.state {
        State::NotDetected => "not_detected",
        State::Unsupported => "unsupported_project_config",
        State::Manual { .. } => "manual_action_required",
        State::Checked(_) if scan.file_error.is_some() => "probe_failed",
        State::Checked(Check::Configured) => "already_configured",
        State::Checked(Check::Disabled) => "disabled",
        State::Checked(Check::ProbeFailed) => "probe_failed",
        State::Checked(_) => "needs_setup",
    }
}

pub(super) fn entry<'a>(
    id: &'a str,
    host: &'a super::Host,
    scan: &Scan,
    options: Options,
    paths: &Paths<'_>,
    detection: bool,
) -> Entry<'a> {
    let status = status(scan);
    let conflict = matches!(
        scan.file_error,
        Some(
            super::config::file::Error::Duplicates(_)
                | super::config::file::Error::NonExactAlias(_)
        )
    );
    let guidance_status = match scan.state {
        State::Checked(_) if options.guidance => {
            guidance::status(id, options.scope, scan.profile, paths)
        }
        State::Checked(_) => "not_requested",
        _ => "not_applicable",
    };
    let http = host.http(scan.profile);
    let manual_action = host.directory_url.as_deref().map(|url| {
        report::manual(
            url,
            &host.name,
            matches!(
                scan.state,
                State::Manual {
                    legacy_configured: true
                }
            ),
        )
    });
    let shared = options.scope == Scope::Project
        && (matches!(id, "claude-code" | "pi")
            || (id == "github-copilot-cli"
                && scan
                    .config_path
                    .as_ref()
                    .is_none_or(|path| path.ends_with(".mcp.json"))))
        && !scan.pi_native;
    const SHARED: &str = "Claude Code, GitHub Copilot and Pi with pi-mcp-adapter can share this project's .mcp.json GitHits entry. Changes affect every tool using it.";
    let sign_in = scan.sign_in();
    Entry {
        id,
        name: &host.name,
        status,
        conflict,
        plugin: scan.plugin.is_some(),
        guidance_status,
        setup_profile: scan.profile.label(),
        shared_config_notice: shared.then_some(SHARED),
        transport: manual_action
            .is_none()
            .then_some(if http { "http" } else { "stdio" }),
        verification_instructions: (manual_action.is_none()
            && http
            && !matches!(status, "disabled" | "probe_failed"))
        .then(|| report::verification(id, &host.name, scan.plugin.is_some(), sign_in.as_deref())),
        sign_in,
        manual_action,
        reason: match scan.state {
            State::Unsupported => host.unsupported.clone(),
            _ if scan.plugin.is_some() => scan
                .plugin
                .as_deref()
                .map(|plugin| report::plugin_reason(id, plugin)),
            State::Checked(_) if matches!(status, "disabled" | "probe_failed") => {
                let path = scan.config_path.as_deref().expect("checked route");
                let name = paths.display(path);
                let recovery = if let Some(issue) = scan
                    .file_error
                    .as_ref()
                    .and_then(|error| report::file_issue(path, error, paths, None))
                {
                    if !detection {
                        format!("{issue}.")
                    } else if conflict {
                        format!("{issue}, then run detection again.")
                    } else {
                        format!("{issue}. Rerun detection after resolving it.")
                    }
                } else {
                    let reason = if let Some(check) = &scan.failed_check {
                        format!("{}.", report::check_failure(&host.name, paths, check, None))
                    } else {
                        report::disabled(&name)
                    };
                    if detection {
                        format!("{reason} Rerun detection after resolving it.")
                    } else {
                        reason
                    }
                };
                Some(recovery)
            }
            _ => None,
        },
    }
}

impl SetupFlags {
    fn supplied(&self) -> Option<&'static str> {
        let flags = [
            (self.skip_login, "--skip-login"),
            (self.no_browser, "--no-browser"),
            (self.port.is_some(), "--port"),
            (self.remote, "--remote"),
            (self.local, "--local"),
            (self.guidance, "--guidance"),
            (self.no_guidance, "--no-guidance"),
            (self.detect_agents, "--detect-agents"),
            (self.install_agents.is_some(), "--install-agents"),
        ];
        flags
            .into_iter()
            .find_map(|(set, flag)| set.then_some(flag))
    }
}

impl InitArgs {
    pub(crate) async fn run(self, args: &[std::ffi::OsString]) -> ExitCode {
        let json = self.setup.json
            || matches!(&self.command,Some(ActionCommand::Uninstall{setup,..}) if setup.json);
        let count = self.actions.len() + usize::from(self.command.is_some());
        if count > 1 {
            return invalid(
                &format!(
                    "error: too many arguments for 'init'. Expected 1 argument but got {count}."
                ),
                args.iter().any(|arg| arg == "--json"),
            );
        }
        let reject = |mut reason: String, retry: String| {
            if !json {
                reason = githits_tools::wrap_terminal_prose(
                    &reason,
                    crate::terminal::stderr_width(80).max(40),
                );
            }
            invalid(&format!("{reason}\n  {retry}"), json)
        };
        if let Some(action) = self.actions.first() {
            return reject(
                format!("Unknown init action: {action}.\nTo remove GitHits from your tools, run:"),
                super::uninstall::command(self.project, false, false),
            );
        }
        if let Some(ActionCommand::Uninstall { mut removal, setup }) = self.command {
            if let Some(exit) = removal.operand_error(args) {
                return exit;
            }
            removal.yes |= self.yes;
            removal.project |= self.project;
            removal.no_color |= self.no_color;
            if let Some(flag) = self
                .setup
                .supplied()
                .or_else(|| setup.supplied())
                .or(json.then_some("--json"))
            {
                let next = if removal.project {
                    removal.project_instruction()
                } else {
                    "To choose which tools to remove GitHits from, run in a terminal:"
                };
                return reject(
                    format!("{flag} only applies to setup. No changes made.\n{next}"),
                    removal.command(false),
                );
            }
            return removal.run().await;
        }
        let staged = self.setup.install_agents.is_some() || self.setup.detect_agents;
        let error = if self.setup.remote && self.setup.local {
            Some("Use only one setup profile: --remote or --local.")
        } else if self.setup.detect_agents && self.setup.install_agents.is_some() {
            Some("Use only one staged init mode: --detect-agents or --install-agents.")
        } else if self.yes && staged {
            Some("--yes cannot be combined with --detect-agents or --install-agents.")
        } else if self.setup.json && !staged {
            Some("--json is only supported with --detect-agents or --install-agents.")
        } else {
            None
        };
        if let Some(message) = error {
            return invalid(message, self.setup.json);
        }
        let options = Options {
            scope: if self.project {
                Scope::Project
            } else {
                Scope::User
            },
            profile: if self.setup.remote {
                Some(Profile::Remote)
            } else if self.setup.local {
                Some(Profile::Local)
            } else {
                None
            },
            guidance: !self.setup.no_guidance,
            no_color: self.no_color,
        };
        let catalog = Catalog::load();
        if !staged {
            use std::io::IsTerminal;
            if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
                return report::plain(&catalog, options, self.yes);
            }
            if !self.yes && !crate::terminal::can_prompt() {
                return report::plain(&catalog, options, false);
            }
        }
        let fail = |message| {
            let error = crate::Failure::new("UNKNOWN", message, false);
            if self.setup.json {
                eprintln!("{}", error.json());
            } else {
                eprintln!("{error}");
            }
            ExitCode::FAILURE
        };
        let Some(home) = env::home_dir() else {
            return fail("Could not locate the home directory.");
        };
        let Ok(cwd) = env::current_dir() else {
            return fail("Could not locate the working directory.");
        };
        let paths = Paths {
            home: &home,
            cwd: &cwd,
            variable: &|key| env::var(key).ok(),
        };
        if !staged {
            return super::terminal::run(
                &catalog,
                &paths,
                options,
                super::terminal::Flow {
                    guided: !self.yes,
                    ask_guidance: !self.yes && !self.setup.guidance && !self.setup.no_guidance,
                    skip_login: self.setup.skip_login,
                    no_browser: self.setup.no_browser,
                    port: self.setup.port,
                },
            )
            .await;
        }
        let scans = scan(
            &catalog,
            &paths,
            options,
            self.setup.install_agents.as_deref(),
            |_| {},
        )
        .await;
        if let Some(ids) = self.setup.install_agents {
            return super::install::run(&catalog, &paths, options, &scans, &ids, self.setup.json)
                .await;
        }
        let entries: Vec<_> = scans
            .into_iter()
            .map(|(id, scan)| entry(id, &catalog.hosts[id], &scan, options, &paths, true))
            .collect();
        if self.setup.json {
            report::json(&entries, options);
        } else {
            report::text(&catalog, &entries, options);
        }
        ExitCode::SUCCESS
    }
}

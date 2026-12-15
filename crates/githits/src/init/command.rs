use super::config::file::Error as FileError;
use super::status::{Check, State};
use super::{Catalog, Paths, Profile, Scope, guidance, report};
use crate::auth;
use clap::Args;
use futures_util::future::join_all;
use serde::Serialize;
use serde_json::json;
use std::{env, process::ExitCode};

#[derive(Args)]
#[command(args_override_self = true)]
pub(crate) struct InitArgs {
    #[arg(hide = true)]
    actions: Vec<String>,
    #[arg(long, hide = true)]
    no_color: bool,
    #[arg(short = 'y', long, hide = true)]
    yes: bool,
    /// Skip authentication.
    #[arg(long)]
    skip_login: bool,
    #[arg(long, hide = true)]
    no_browser: bool,
    #[arg(long,value_name="port",value_parser=auth::parse_port,allow_hyphen_values=true,hide=true)]
    port: Option<u16>,
    /// Set up GitHits for the current project.
    #[arg(long)]
    project: bool,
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
    #[arg(long, value_name = "ids", hide = true, allow_hyphen_values = true)]
    install_agents: Option<String>,
    /// Emit JSON for agent detection.
    #[arg(long)]
    json: bool,
}

fn invalid(message: &str, json: bool, parser: bool) -> ExitCode {
    if json {
        let mut value = json!({"error":message,"code":"INVALID_ARGUMENT"});
        if parser {
            value["retryable"] = json!(false);
        }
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

async fn detect<'a>(catalog: &'a Catalog, paths: &Paths<'_>, options: Options) -> Vec<Entry<'a>> {
    let started = std::time::Instant::now();
    let scope = options.scope.label();
    trace!("scan:start scope={scope} total={}", catalog.hosts.len());
    let checks = catalog.hosts.iter().map(|(id, host)| async move {
        let start = std::time::Instant::now();
        trace!("agent:start agent={id} scope={scope}");
        let scan = catalog
            .scan_host(id, paths, options.scope, options.profile)
            .await;
        let result = entry(id, host, scan, options, paths);
        trace!(
            "agent:end agent={id} status={} elapsedMs={}",
            result.status,
            start.elapsed().as_millis()
        );
        result
    });
    let entries = join_all(checks).await;
    trace!("scan:end elapsedMs={}", started.elapsed().as_millis());
    entries
}

fn entry<'a>(
    id: &'a str,
    host: &'a super::Host,
    scan: super::status::Scan,
    options: Options,
    paths: &Paths<'_>,
) -> Entry<'a> {
    let base = if options.scope == Scope::Project {
        paths.cwd
    } else {
        paths.home
    };
    let status = match scan.state {
        State::NotDetected => "not_detected",
        State::Unsupported => "unsupported_project_config",
        State::Manual { .. } => "manual_action_required",
        State::Checked(_) if scan.file_error.is_some() => "probe_failed",
        State::Checked(Check::Configured) => "already_configured",
        State::Checked(Check::Disabled) => "disabled",
        State::Checked(Check::ProbeFailed) => "probe_failed",
        State::Checked(_) => "needs_setup",
    };
    let guidance_status = match scan.state {
        State::Checked(_) if options.guidance => {
            guidance::status(id, options.scope, scan.profile, base)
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
    let shared = options.scope == Scope::Project && matches!(id, "claude-code" | "pi");
    const SHARED: &str = "Claude Code and Pi share this project's .mcp.json GitHits entry; changing it affects both hosts.";
    Entry {
        id,
        name: &host.name,
        status,
        guidance_status,
        setup_profile: scan.profile.label(),
        shared_config_notice: shared.then_some(SHARED),
        transport: manual_action
            .is_none()
            .then_some(if http { "http" } else { "stdio" }),
        verification_instructions: (manual_action.is_none()
            && http
            && !matches!(status, "disabled" | "probe_failed"))
        .then(|| report::verification(id, &host.name)),
        manual_action,
        reason: match scan.state {
            State::Unsupported => host.unsupported.clone(),
            State::Checked(_) if matches!(status, "disabled" | "probe_failed") => {
                let path = scan.config_path.as_deref().expect("checked route");
                let name = paths.display(path);
                let recovery = match scan.file_error {
                    Some(FileError::InvalidUtf8) => {
                        format!("`{name}` is not valid UTF-8 text. Save it as UTF-8.")
                    }
                    Some(FileError::Dangling { link, target }) => {
                        let folder = link != path;
                        let link = paths.display(&link);
                        let target = paths.display(&target);
                        let context = if folder {
                            format!("Cannot check `{name}`. ")
                        } else {
                            String::new()
                        };
                        let restore = if folder {
                            format!("the `{target}` folder")
                        } else {
                            format!("`{target}`")
                        };
                        format!(
                            "{context}The link `{link}` points to `{target}`, which is missing. Restore {restore} or remove the link."
                        )
                    }
                    _ if status == "disabled" => {
                        format!("Re-enable or remove the disabled `githits` entry in `{name}`.")
                    }
                    _ if id == "pi" => {
                        let command = scan
                            .available
                            .as_ref()
                            .and_then(|a| a.command.as_deref())
                            .expect("Pi discovery resolves its command");
                        let executable = if command == std::path::Path::new("pi") {
                            String::new()
                        } else {
                            format!(" using `{}`", command.display())
                        };
                        format!(
                            "Could not read Pi's settings. Run `pi list`{executable} to see the error, then check permissions, syntax and the GitHits entry in `{name}`."
                        )
                    }
                    _ => format!(
                        "Could not read the {} settings. Check permissions, syntax and the GitHits entry in `{name}`.",
                        host.name
                    ),
                };
                Some(format!("{recovery} Rerun detection after resolving it."))
            }
            _ => None,
        },
    }
}

impl InitArgs {
    pub(crate) async fn run(self) -> ExitCode {
        if self.actions.len() > 1 {
            return invalid(
                &format!(
                    "error: too many arguments for 'init'. Expected 1 argument but got {}.",
                    self.actions.len()
                ),
                self.json,
                true,
            );
        }
        if let Some(action) = self.actions.first() {
            return invalid(
                &format!(
                    "Unknown init action: {action}. Use \"githits uninstall\" to remove GitHits MCP config."
                ),
                self.json,
                false,
            );
        }
        let staged = self.install_agents.is_some() || self.detect_agents;
        let error = if self.remote && self.local {
            Some("Use only one setup profile: --remote or --local.")
        } else if self.detect_agents && self.install_agents.is_some() {
            Some("Use only one staged init mode: --detect-agents or --install-agents.")
        } else if self.yes && staged {
            Some("--yes cannot be combined with --detect-agents or --install-agents.")
        } else if self.json && !staged {
            Some("--json is only supported with --detect-agents or --install-agents.")
        } else {
            None
        };
        if let Some(message) = error {
            return invalid(message, self.json, false);
        }
        if self.install_agents.is_some() {
            return invalid(
                "Agent installation is unavailable in this native build.",
                self.json,
                false,
            );
        }
        let options = Options {
            scope: if self.project {
                Scope::Project
            } else {
                Scope::User
            },
            profile: if self.remote {
                Some(Profile::Remote)
            } else if self.local {
                Some(Profile::Local)
            } else {
                None
            },
            guidance: !self.no_guidance,
            no_color: self.no_color,
        };
        let catalog = Catalog::load();
        if !self.detect_agents {
            use std::io::IsTerminal;
            if std::io::stdin().is_terminal() && std::io::stdout().is_terminal() {
                eprintln!(
                    "Interactive setup is unavailable in this native build. Run `githits init --detect-agents` to inspect installed tools."
                );
                return ExitCode::FAILURE;
            }
            return report::plain(&catalog, options, self.yes);
        }
        let fail = |message| {
            let error = crate::Failure::new("UNKNOWN", message, false);
            if self.json {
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
        let entries = detect(&catalog, &paths, options).await;
        if self.json {
            report::json(&entries, options);
        } else {
            report::text(&catalog, &entries, options);
        }
        ExitCode::SUCCESS
    }
}

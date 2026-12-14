//! User-scoped MCP command plans. File and composite routes have separate owners.

use super::config::INVOCATION;
use super::status::{self, Check, Scan, State};
use super::{Catalog, Method, Paths, Profile, Route, Scope};
use crate::auth::DEFAULT_MCP_URL;
use regex::Regex;
use std::io;
use std::process::Stdio;
use std::sync::LazyLock;
use tokio::process::Command;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Action {
    Install,
    Remove,
}

pub(super) enum Outcome {
    Success,
    Unchanged,
    Removed,
    Absent,
    Failed(String),
    VerificationFailed(State),
}

pub(super) struct Execution {
    pub outcome: Outcome,
    pub changes: Vec<Change>,
    pub warnings: Vec<String>,
}

pub(super) struct Change {
    pub command: String,
    pub ran: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Required,
    Cleanup,
    ClaudeRemoval,
}

struct Step {
    args: Vec<String>,
    kind: Kind,
}

impl Step {
    fn new(args: &[&str]) -> Self {
        Self {
            args: args.iter().map(|arg| (*arg).to_owned()).collect(),
            kind: Kind::Required,
        }
    }

    fn cleanup(args: &[&str]) -> Self {
        Self {
            kind: Kind::Cleanup,
            ..Self::new(args)
        }
    }
}

pub(super) struct Plan<'a> {
    catalog: &'a Catalog,
    paths: &'a Paths<'a>,
    id: &'a str,
    profile: Profile,
    route: Route<'a>,
    binary: &'a str,
    action: Action,
    steps: Vec<Step>,
}

impl Catalog {
    /// Resolve once for preview and execution. Blocked installs are reported by the caller.
    pub(super) fn command_plan<'a>(
        &'a self,
        id: &'a str,
        paths: &'a Paths<'a>,
        scope: Scope,
        scan: &'a Scan,
        action: Action,
    ) -> Option<Plan<'a>> {
        let State::Checked(check) = scan.state else {
            return None;
        };
        if check == Check::ProbeFailed || (check == Check::Disabled && action == Action::Install) {
            return None;
        }
        let host = &self.hosts[id];
        let route = self.route(host, paths, scope, scan.profile)?;
        if route.method != Method::Cli {
            return None;
        }
        let binary = scan.available.as_ref()?.command.as_deref()?.to_str()?;
        let name = route.server_name;
        let steps = match id {
            "claude-code" | "gemini-cli" => {
                let claude = id == "claude-code";
                let mut legacy = if claude {
                    vec![
                        Step::cleanup(&["plugin", "uninstall", "githits"]),
                        Step::cleanup(&["plugin", "marketplace", "remove", "githits-plugins"]),
                    ]
                } else {
                    vec![Step::cleanup(&["extensions", "uninstall", "githits"])]
                };
                let remove = if claude {
                    Step {
                        kind: Kind::ClaudeRemoval,
                        ..Step::new(&["mcp", "remove", name, "--scope", "user"])
                    }
                } else {
                    Step::cleanup(&["mcp", "remove", "--scope", "user", name])
                };
                if action == Action::Remove {
                    legacy.insert(0, remove);
                } else {
                    legacy.push(remove);
                    let transport = if route.http { "http" } else { "stdio" };
                    let mut add = vec![
                        "mcp",
                        "add",
                        "--transport",
                        transport,
                        "--scope",
                        "user",
                        name,
                    ];
                    if route.http {
                        add.push(DEFAULT_MCP_URL);
                    } else if claude {
                        add.push("--");
                        add.extend(INVOCATION);
                    } else {
                        add.extend([INVOCATION[0], "--"]);
                        add.extend_from_slice(&INVOCATION[1..]);
                    }
                    legacy.push(Step::new(&add));
                }
                legacy
            }
            "codex-cli" => vec![match action {
                Action::Install => {
                    let mut args = vec!["mcp", "add", name, "--"];
                    args.extend(INVOCATION);
                    Step::new(&args)
                }
                Action::Remove => Step::new(&["mcp", "remove", name]),
            }],
            "amazon-q-cli" => vec![match action {
                Action::Install => Step::new(&[
                    "mcp",
                    "add",
                    "--name",
                    name,
                    "--force",
                    "--command",
                    INVOCATION[0],
                    "--args",
                    &serde_json::to_string(&INVOCATION[1..]).unwrap(),
                ]),
                Action::Remove => Step::new(&["mcp", "remove", "--name", name]),
            }],
            _ => return None,
        };
        Some(Plan {
            catalog: self,
            paths,
            id,
            profile: scan.profile,
            route,
            binary,
            action,
            steps,
        })
    }
}

impl Plan<'_> {
    pub(super) fn commands(&self) -> impl Iterator<Item = String> + '_ {
        self.steps
            .iter()
            .map(|step| format!("{} {}", self.binary, step.args.join(" ")))
    }

    #[cfg(test)]
    pub(super) fn windows_commands(&self) -> Vec<String> {
        self.steps
            .iter()
            .map(|step| windows_line(self.binary, &step.args))
            .collect()
    }

    pub(super) async fn execute(&self) -> Execution {
        let mut result = Execution {
            outcome: if self.action == Action::Install {
                Outcome::Unchanged
            } else {
                Outcome::Absent
            },
            changes: Vec::new(),
            warnings: Vec::new(),
        };
        for (step, display) in self.steps.iter().zip(self.commands()) {
            match self.run(step).await {
                Ok(ran) => {
                    if ran {
                        result.outcome = if self.action == Action::Install {
                            Outcome::Success
                        } else {
                            Outcome::Removed
                        };
                    }
                    result.changes.push(Change {
                        command: display,
                        ran,
                    });
                }
                Err(message) if matches!(result.outcome, Outcome::Removed) => {
                    result.warnings.push(message)
                }
                Err(message) => {
                    result.outcome = Outcome::Failed(message);
                    return result;
                }
            }
        }
        if !matches!(result.outcome, Outcome::Absent) {
            let state = self
                .catalog
                .scan_host(self.id, self.paths, Scope::User, Some(self.profile))
                .await
                .state;
            let expected = if self.action == Action::Install {
                Check::Configured
            } else {
                Check::NotConfigured
            };
            if state != State::Checked(expected) {
                result.outcome = Outcome::VerificationFailed(state);
            }
        }
        result
    }

    async fn run(&self, step: &Step) -> Result<bool, String> {
        // The plugin cleanup itself may have changed the user entry.
        if step.kind == Kind::ClaudeRemoval {
            match status::file(self.id, &self.route) {
                Check::NotConfigured => return Ok(false),
                Check::ProbeFailed => {
                    return Err("Command skipped because its precondition check failed".into());
                }
                Check::Configured | Check::NonCanonical | Check::Disabled => (),
            }
        }
        let output = command(self.binary, &step.args)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output()
            .await
            .map_err(|error| {
                if error.kind() == io::ErrorKind::NotFound {
                    self.missing()
                } else {
                    format!("Failed to run command: {error}")
                }
            })?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        if cfg!(windows) && !output.status.success() && NOT_FOUND.is_match(&stderr) {
            return Err(self.missing());
        }
        let combined = format!("{stdout} {stderr}");
        if ((step.kind != Kind::Required || self.action == Action::Remove)
            && ABSENT.is_match(&combined))
            || (self.action == Action::Install && EXISTS.is_match(&combined))
        {
            return Ok(false);
        }
        if output.status.success() {
            return Ok(true);
        }
        let detail = if stderr.trim().is_empty() {
            stdout.trim()
        } else {
            stderr.trim()
        };
        let mut message = format!(
            "Command exited with code {}",
            output.status.code().unwrap_or(1)
        );
        if !detail.is_empty() {
            message.push_str(": ");
            message.push_str(detail);
        }
        Err(message)
    }

    fn missing(&self) -> String {
        let advice = match self.action {
            Action::Install => "Install it or configure manually.",
            Action::Remove => "Install it or remove GitHits manually.",
        };
        format!("\"{}\" not found on PATH. {advice}", self.binary)
    }
}

static NOT_FOUND: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*'[^']+' is not recognized as an internal or external command,").unwrap()
});
static EXISTS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)already (?:exists|configured|added)|extension\s+"githits"\s+is\s+already\s+installed"#).unwrap()
});
static ABSENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?i)(?:plugin|extension|server|mcp server)\s+["']?githits["']?\s+(?:was\s+)?not\s+found"#,
        r#"|["']?githits["']?\s+(?:plugin|extension|server)?\s*(?:does\s+not\s+exist|is\s+not\s+installed|not\s+installed)"#,
        r#"|(?:package\s+)?["']?pi-mcp-adapter["']?\s+(?:(?:is\s+)?not\s+installed|not\s+found)"#,
        r#"|unknown\s+(?:plugin|extension|server)\s+["']?githits["']?"#,
        r#"|marketplace\s+["']?githits-plugins["']?\s+(?:was\s+)?not\s+found"#,
    )).unwrap()
});

#[cfg(not(windows))]
fn command(binary: &str, args: &[String]) -> Command {
    let mut cmd = Command::new(binary);
    cmd.args(args);
    cmd
}

#[cfg(windows)]
fn command(binary: &str, args: &[String]) -> Command {
    // Match normalizeSpawnCommand for npm .cmd shims. The catalog supplies bare names.
    let mut cmd = Command::new(std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into()));
    cmd.args(["/d", "/s", "/c"])
        .raw_arg(windows_line(binary, args));
    cmd
}

#[cfg(any(test, windows))]
fn windows_line(binary: &str, args: &[String]) -> String {
    fn escape(text: &str, line: &mut String) {
        for c in text.chars() {
            if r#"()[]%!^"`<>&|;, *?"#.contains(c) {
                line.push('^');
            }
            line.push(c);
        }
    }
    let mut line = String::from("\"");
    escape(binary, &mut line);
    for arg in args {
        line.push(' ');
        // Quote for the child argv parser first, then escape for cmd.exe.
        let mut quoted = String::from("\"");
        let mut slashes = 0;
        for c in arg.chars() {
            if c == '\\' {
                slashes += 1;
                continue;
            }
            let count = if c == '"' { slashes * 2 + 1 } else { slashes };
            quoted.extend(std::iter::repeat_n('\\', count));
            quoted.push(c);
            slashes = 0;
        }
        quoted.extend(std::iter::repeat_n('\\', slashes * 2));
        quoted.push('"');
        escape(&quoted, &mut line);
    }
    line.push('"');
    line
}

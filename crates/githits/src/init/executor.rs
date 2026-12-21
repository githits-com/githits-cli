//! Ordered MCP mutations. The file transaction owns all format-specific changes.

use super::config::{self, CommandEntry, HostedAlias, INVOCATION, file};
use super::status::{self, Check, Scan, State};
use super::{Action, Catalog, Method, Paths, Profile, Route, Scope};
use crate::auth::DEFAULT_MCP_URL;
use regex::Regex;
use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use tokio::process::Command;

pub(super) enum Outcome {
    Success,
    Unchanged,
    Removed,
    Absent,
    Failed(String),
    RepairFailed {
        removed: bool,
        unconfirmed: bool,
        message: String,
        restore: Option<String>,
    },
    CheckFailed {
        source: status::FailedCheck,
        after: bool,
    },
    PiStillInstalled(String),
    PiUnchecked {
        binary: String,
        settings: Option<String>,
    },
    FileFailed(file::Error),
    VerificationFailed(State),
}

pub(super) struct Execution {
    pub outcome: Outcome,
    pub changes: Vec<Change>,
    pub warnings: Vec<String>,
}

pub(super) enum Change {
    Command { command: String, ran: bool },
    File { path: PathBuf, change: file::Change },
}

enum Step<'a> {
    File,
    FileWithoutAdapter(&'a str, status::PiListFailure),
    Command(&'a str, Invocation),
}

pub(super) enum Preview<'a> {
    File(&'a Path),
    Command(String),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Required,
    Cleanup,
    ClaudeRemoval,
}

struct Invocation {
    args: Vec<String>,
    kind: Kind,
}

impl Invocation {
    fn display(&self, binary: &str) -> String {
        format!("{} {}", binary, self.args.join(" "))
    }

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
    alias: Option<&'a HostedAlias>,
    catalog: &'a Catalog,
    paths: &'a Paths<'a>,
    pub(super) id: &'a str,
    profile: Profile,
    scope: Scope,
    pub(super) route: Route<'a>,
    pub(super) adapter_present: bool,
    action: Action,
    steps: Vec<Step<'a>>,
}

impl Catalog {
    /// Resolve once for preview and execution. Blocked installs are reported by the caller.
    pub(super) async fn plan<'a>(
        &'a self,
        id: &'a str,
        paths: &'a Paths<'a>,
        scope: Scope,
        scan: &'a Scan,
        action: Action,
    ) -> Option<Plan<'a>> {
        let removing = action == Action::Remove;
        if removing && scope == Scope::Project {
            return None; // Project removal uses project_removals without a scan.
        }
        let profile = if removing {
            Profile::Local
        } else {
            scan.profile
        };
        let mut route = self.route(&self.hosts[id], paths, scope, profile)?;
        if !removing && scan.local_alias.is_some() {
            route.method = Method::ConfigFile;
        }
        let checked = matches!(scan.state, State::Checked(check) if check != Check::ProbeFailed && (removing || check != Check::Disabled));
        if !checked && (!removing || route.method == Method::Cli) {
            return None;
        }
        let binary = scan.available.as_ref().and_then(|a| a.command.as_deref());
        let alias = if removing {
            None
        } else {
            scan.command_alias.as_ref()
        };
        let mut adapter_present = false;
        let steps = match route.method {
            Method::ConfigFile => vec![Step::File],
            Method::Cli => {
                let name = binary?.to_str()?;
                cli_commands(id, &route, action, alias)?
                    .into_iter()
                    .map(|cmd| Step::Command(name, cmd))
                    .collect()
            }
            Method::Composite if removing && scan.state == State::NotDetected => {
                vec![Step::File]
            }
            Method::Composite => {
                let binary = binary?;
                // The aggregate scan cannot distinguish a malformed entry from a failed adapter probe.
                let name = binary.to_str()?;
                let adapter = |verb: &str| {
                    let package = &self.pi_adapter.package;
                    let pinned = format!("{package}@{}", self.pi_adapter.version);
                    let source = if verb == "install" { &pinned } else { package };
                    Step::Command(name, Invocation::new(&[verb, source]))
                };
                if removing {
                    match status::inspect_pi(binary, scope).await {
                        Ok(check) => {
                            adapter_present = check == Check::Configured;
                            vec![Step::File, adapter("remove")]
                        }
                        Err(failure) => vec![Step::FileWithoutAdapter(name, failure)],
                    }
                } else {
                    vec![adapter("install"), Step::File]
                }
            }
        };
        Some(Plan {
            alias,
            catalog: self,
            paths,
            id,
            profile,
            scope,
            route,
            action,
            adapter_present,
            steps,
        })
    }

    /// Project uninstall walks the catalog without discovery. Claude and Pi share one entry.
    pub(super) fn project_removals<'a>(&'a self, paths: &'a Paths<'a>) -> Vec<Plan<'a>> {
        let mut seen = HashSet::new();
        self.hosts
            .iter()
            .filter_map(|(id, host)| {
                let route = self.route(host, paths, Scope::Project, Profile::Local)?;
                seen.insert((
                    route.path.clone(),
                    route.key,
                    route.server_name.to_ascii_lowercase(),
                ))
                .then(|| Plan {
                    alias: None,
                    catalog: self,
                    paths,
                    id,
                    profile: Profile::Local,
                    scope: Scope::Project,
                    route,
                    action: Action::Remove,
                    adapter_present: false,
                    steps: vec![Step::File],
                })
            })
            .collect()
    }
}

fn cli_commands(
    id: &str,
    route: &Route<'_>,
    action: Action,
    alias: Option<&HostedAlias>,
) -> Option<Vec<Invocation>> {
    let name = route.server_name;
    let steps = match id {
        "claude-code" | "gemini-cli" => {
            let claude = id == "claude-code";
            let mut legacy = if claude {
                vec![
                    Invocation::cleanup(&["plugin", "uninstall", "githits"]),
                    Invocation::cleanup(&["plugin", "marketplace", "remove", "githits-plugins"]),
                ]
            } else {
                vec![Invocation::cleanup(&["extensions", "uninstall", "githits"])]
            };
            let remove = if let Some(alias) = alias {
                if claude {
                    Invocation::new(&["mcp", "remove", &alias.key, "--scope", "user"])
                } else {
                    Invocation::new(&["mcp", "remove", "--scope", "user", &alias.key])
                }
            } else if claude {
                Invocation {
                    kind: Kind::ClaudeRemoval,
                    ..Invocation::new(&["mcp", "remove", name, "--scope", "user"])
                }
            } else {
                Invocation::cleanup(&["mcp", "remove", "--scope", "user", name])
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
                legacy.push(Invocation::new(&add));
            }
            legacy
        }
        "codex-cli" => vec![match action {
            Action::Install => {
                let mut args = vec!["mcp", "add", name, "--"];
                args.extend(INVOCATION);
                Invocation::new(&args)
            }
            Action::Remove => Invocation::new(&["mcp", "remove", name]),
        }],
        "amazon-q-cli" => vec![match action {
            Action::Install => {
                let mut args = vec![
                    "mcp",
                    "add",
                    "--name",
                    name,
                    "--force",
                    "--command",
                    INVOCATION[0],
                ];
                for arg in &INVOCATION[1..] {
                    args.extend(["--args", *arg]);
                }
                Invocation::new(&args)
            }
            Action::Remove => Invocation::new(&["mcp", "remove", "--name", name]),
        }],
        _ => return None,
    };
    Some(steps)
}

impl Plan<'_> {
    pub(super) fn unchecked_pi(&self) -> Option<(&str, Option<String>)> {
        let [Step::FileWithoutAdapter(binary, failure)] = self.steps.as_slice() else {
            return None;
        };
        let settings = matches!(failure, status::PiListFailure::Settings).then(|| {
            self.paths
                .display(&self.route.path.with_file_name("settings.json"))
        });
        Some((binary, settings))
    }

    pub(super) fn preview(&self) -> impl Iterator<Item = Preview<'_>> + '_ {
        self.steps.iter().map(|step| match step {
            Step::File | Step::FileWithoutAdapter(..) => Preview::File(&self.route.path),
            Step::Command(binary, cmd) => Preview::Command(cmd.display(binary)),
        })
    }

    #[cfg(test)]
    pub(super) fn windows_commands(&self) -> Vec<String> {
        self.steps
            .iter()
            .filter_map(|step| match step {
                Step::File | Step::FileWithoutAdapter(..) => None,
                Step::Command(binary, cmd) => Some(windows_line(binary, &cmd.args)),
            })
            .collect()
    }

    pub(super) async fn execute(&self, mode: super::config::Selection) -> Execution {
        let mut result = Execution {
            outcome: if self.action == Action::Install {
                Outcome::Unchanged
            } else {
                Outcome::Absent
            },
            changes: Vec::new(),
            warnings: Vec::new(),
        };
        for step in &self.steps {
            let changed = match step {
                Step::File | Step::FileWithoutAdapter(..) => {
                    let path = &self.route.path;
                    let change = match file::execute(&self.route, self.action, mode) {
                        Ok(change) => change,
                        Err(err) => {
                            let failure = |detail, after| Outcome::CheckFailed {
                                source: status::FailedCheck::File {
                                    path: path.to_owned(),
                                    detail,
                                },
                                after,
                            };
                            result.outcome = match err {
                                file::Error::Verification(change, observed, detail) => {
                                    result.changes.push(Change::File {
                                        path: path.to_owned(),
                                        change,
                                    });
                                    if observed == Check::ProbeFailed {
                                        failure(detail, true)
                                    } else {
                                        Outcome::VerificationFailed(State::Checked(observed))
                                    }
                                }
                                // Pi checks the file between steps. Its transaction already
                                // has the result of that read, including any parse location.
                                file::Error::InvalidConfig(detail)
                                    if self.action == Action::Install
                                        && self.route.method == Method::Composite =>
                                {
                                    failure(detail.map(file::Diagnostic::Syntax), false)
                                }
                                file::Error::Read(_)
                                    if self.action == Action::Install
                                        && self.route.method == Method::Composite =>
                                {
                                    failure(None, false)
                                }
                                err => Outcome::FileFailed(err),
                            };
                            return result;
                        }
                    };
                    let changed = change != file::Change::Unchanged;
                    result.changes.push(Change::File {
                        path: path.to_owned(),
                        change,
                    });
                    if let Some((binary, settings)) = self.unchecked_pi() {
                        result.outcome = Outcome::PiUnchecked {
                            binary: binary.to_owned(),
                            settings,
                        };
                        return result;
                    }
                    changed
                }
                Step::Command(binary, cmd) => {
                    if self.route.method == Method::Composite && self.action == Action::Install {
                        match status::pi_adapter(Path::new(binary), self.scope).await {
                            Check::Configured => {
                                result.changes.push(Change::Command {
                                    command: cmd.display(binary),
                                    ran: false,
                                });
                                continue;
                            }
                            Check::NotConfigured => (),
                            _ => {
                                result.outcome = Outcome::CheckFailed {
                                    source: status::FailedCheck::Pi(
                                        PathBuf::from(binary),
                                        self.scope,
                                    ),
                                    after: false,
                                };
                                return result;
                            }
                        }
                    }
                    let repair = self.alias.filter(|_| cmd.args[0] == "mcp");
                    let removing = cmd.args.get(1).is_some_and(|arg| arg == "remove");
                    if let Some(alias) = repair
                        && removing
                    {
                        let current = self.current_entry();
                        if !matches!(&current, CommandEntry::Alias(original) if original == alias) {
                            result.outcome =
                                self.repair_failure(alias, binary, current, removing, None);
                            return result;
                        }
                    }
                    let executed = self.run(binary, cmd).await;
                    if let Some(alias) = repair {
                        let current = self.current_entry();
                        let expected = if removing {
                            CommandEntry::Missing
                        } else {
                            CommandEntry::Canonical
                        };
                        if executed.is_err() || current != expected {
                            if matches!(executed, Ok(true)) {
                                result.changes.push(Change::Command {
                                    command: cmd.display(binary),
                                    ran: true,
                                });
                            }
                            result.outcome = self.repair_failure(
                                alias,
                                binary,
                                current,
                                removing,
                                Some(executed),
                            );
                            return result;
                        }
                    }
                    match executed {
                        Ok(ran) => {
                            result.changes.push(Change::Command {
                                command: cmd.display(binary),
                                ran,
                            });
                            ran
                        }
                        Err(message)
                            if self.route.method == Method::Cli
                                && matches!(result.outcome, Outcome::Removed) =>
                        {
                            result.warnings.push(message);
                            continue;
                        }
                        Err(message) => {
                            result.outcome = Outcome::Failed(message);
                            return result;
                        }
                    }
                }
            };
            if changed {
                result.outcome = if self.action == Action::Install {
                    Outcome::Success
                } else {
                    Outcome::Removed
                };
            }
        }
        // A tool can report absence while its effective configuration still
        // lists GitHits. Verify unchanged commands as well as successful ones.
        if self.route.method != Method::ConfigFile || self.action == Action::Install {
            let state = if self.action == Action::Remove && self.route.method != Method::Cli {
                // File steps verify their own writes. A missing entry alone would mask a stale adapter.
                let Some(Step::Command(binary, _)) = self.steps.last() else {
                    return result;
                };
                let check = status::pi_adapter(Path::new(binary), self.scope).await;
                if check == Check::ProbeFailed {
                    result.outcome = Outcome::CheckFailed {
                        source: status::FailedCheck::Pi(PathBuf::from(binary), self.scope),
                        after: true,
                    };
                    return result;
                }
                if check == Check::Configured {
                    result.outcome = Outcome::PiStillInstalled((*binary).to_owned());
                    return result;
                }
                // The package command runs after the file transaction and may
                // have restored the entry. Verify both parts of Pi removal.
                if check == Check::NotConfigured {
                    match file::has_entry(&self.route) {
                        Ok(false) => (),
                        Ok(true) => {
                            result.outcome =
                                Outcome::VerificationFailed(State::Checked(Check::Configured));
                            return result;
                        }
                        Err(error) => {
                            result.outcome = Outcome::FileFailed(error);
                            return result;
                        }
                    }
                }
                State::Checked(check)
            } else {
                let scan = self
                    .catalog
                    .scan_host(
                        self.id,
                        self.paths,
                        self.scope,
                        Some(self.profile),
                        self.action,
                    )
                    .await;
                if let Some(source) = scan.failed_check {
                    result.outcome = Outcome::CheckFailed {
                        source,
                        after: true,
                    };
                    return result;
                }
                scan.state
            };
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

    fn repair_failure(
        &self,
        alias: &HostedAlias,
        binary: &str,
        current: CommandEntry,
        removing: bool,
        executed: Option<Result<bool, String>>,
    ) -> Outcome {
        let key = &alias.key;
        let mut restore = None;
        let mut message = if current == CommandEntry::Missing {
            restore = Some(format!(
                "{binary} mcp add --transport http --scope user {key} {DEFAULT_MCP_URL}"
            ));
            if executed.is_none() {
                format!(
                    "The hosted `{key}` entry is no longer listed, and setup did not finish. To restore it:"
                )
            } else {
                format!(
                    "The hosted `{key}` entry was removed, but setup did not finish. To restore it:"
                )
            }
        } else if let CommandEntry::Syntax(reason) = &current {
            let path = self.paths.display(&self.route.path);
            format!("`{path}` {reason}. Fix the file, then run setup again:")
        } else if let CommandEntry::Issue(issue) = &current {
            format!("{issue}, then run setup again:")
        } else if current == CommandEntry::Unreadable {
            let path = self.paths.display(&self.route.path);
            format!(
                "Could not read `{path}`. Make sure the file is readable, then run setup again:"
            )
        } else if let CommandEntry::Competing(keys) = &current {
            let path = self.paths.display(&self.route.path);
            let names = keys
                .iter()
                .map(|name| format!("`{name}`"))
                .collect::<Vec<_>>()
                .join(", ");
            let action = if keys.len() == 2 {
                "Remove the extra one"
            } else {
                "Keep only one GitHits entry"
            };
            format!(
                "`{path}` now lists more than one GitHits entry ({names}). {action}, then run setup again:"
            )
        } else if executed.is_none() {
            format!(
                "The `{key}` entry changed while setup was running, so it was left as it is. Run setup again:"
            )
        } else if removing && matches!(&current, CommandEntry::Alias(original) if original == alias)
        {
            let name = &self.catalog.hosts[self.id].name;
            format!(
                "`{key}` is still listed after `{binary} mcp remove`. Remove it in {name} MCP settings, then run setup again:"
            )
        } else {
            "Could not confirm a single `githits` entry. Check the MCP settings, then run setup again:".into()
        };
        let unconfirmed = !removing && matches!(executed, Some(Ok(true)));
        if let Some(Err(detail)) = executed {
            message = format!("{detail}\n{message}");
        }
        Outcome::RepairFailed {
            removed: !removing || current == CommandEntry::Missing,
            message,
            restore,
            unconfirmed,
        }
    }

    fn current_entry(&self) -> CommandEntry {
        let path = &self.route.path;
        let error = match std::fs::read_to_string(path) {
            Ok(text) => return config::command_entry(&text, self.id == "gemini-cli"),
            Err(e) if e.kind() == io::ErrorKind::InvalidData => file::Error::InvalidUtf8,
            Err(e) if e.kind() == io::ErrorKind::NotFound => match file::destination(path) {
                Ok(_) => return CommandEntry::Missing,
                Err(error) => error,
            },
            Err(_) => return CommandEntry::Unreadable,
        };
        super::report::file_issue(path, &error, self.paths, None)
            .map_or(CommandEntry::Unreadable, CommandEntry::Issue)
    }

    async fn run(&self, binary: &str, step: &Invocation) -> Result<bool, String> {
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
        let mut cmd = if self.route.method == Method::Composite {
            let path = Path::new(binary);
            let mut cmd = status::pi_command(path);
            cmd.args(&step.args);
            cmd
        } else {
            command(binary, &step.args)
        };
        let output = cmd
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output()
            .await
            .map_err(|error| {
                if error.kind() == io::ErrorKind::NotFound {
                    self.missing(binary)
                } else {
                    format!("Failed to run command: {error}")
                }
            })?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        if cfg!(windows) && status::windows_command_missing(&output) {
            return Err(self.missing(binary));
        }
        let combined = format!("{stdout} {stderr}");
        let codex_absent = self.id == "codex-cli"
            && self.action == Action::Remove
            && output.status.success()
            && stdout.trim() == "No MCP server named 'githits' found.";
        if codex_absent
            || ((step.kind != Kind::Required || self.action == Action::Remove)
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
            "`{}` failed (exit code {})",
            step.display(binary),
            output.status.code().unwrap_or(1)
        );
        if !detail.is_empty() {
            message.push_str(": ");
            message.push_str(detail);
        }
        Err(message)
    }

    fn missing(&self, binary: &str) -> String {
        let advice = match self.action {
            Action::Install => "Install it or configure manually.",
            Action::Remove => "Install it or remove GitHits manually.",
        };
        format!("\"{}\" not found on PATH. {advice}", binary)
    }
}

static EXISTS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)already (?:exists|configured|added)|extension\s+"githits"\s+is\s+already\s+installed"#).unwrap()
});
static ABSENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?i)(?:plugin|extension|server|mcp server)\s+["']?githits["']?\s+(?:was\s+)?not\s+found"#,
        r#"|["']?githits["']?\s+(?:plugin|extension|server)?\s*(?:does\s+not\s+exist|is\s+not\s+installed|not\s+installed)"#,
        r#"|(?:package\s+)?["']?pi-mcp-adapter["']?\s+(?:(?:is\s+)?not\s+installed|not\s+found)"#,
        r#"|no matching package found for npm:pi-mcp-adapter\b"#,
        r#"|unknown\s+(?:plugin|extension|server)\s+["']?githits["']?"#,
        r#"|marketplace\s+["']?githits-plugins["']?\s+(?:was\s+)?not\s+found"#,
    )).unwrap()
});

#[cfg(not(windows))]
pub(super) fn command(binary: &str, args: &[String]) -> Command {
    let mut cmd = Command::new(binary);
    cmd.args(args);
    cmd
}

#[cfg(windows)]
pub(super) fn command(binary: &str, args: &[String]) -> Command {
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

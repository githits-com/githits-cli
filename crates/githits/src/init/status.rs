//! Read-only MCP probes and per-host transport selection.

use super::config::Inspection::{self, Status};
use super::config::Selection;
use super::config::file::Error as FileError;
use super::{
    Action, Available, Catalog, Host, Method, Paths, Profile, Route, Scope, Shape, config,
};
use regex::Regex;
use serde_json::Value;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Output;
use std::sync::LazyLock;
use tokio::process::Command;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Check {
    Configured,
    NotConfigured,
    NonCanonical,
    Disabled,
    ProbeFailed,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum State {
    NotDetected,
    Unsupported,
    Manual { legacy_configured: bool },
    Checked(Check),
}

#[derive(Debug)]
pub enum FailedCheck {
    Codex,
    CodexPluginTimeout {
        marketplace: String,
    },
    Pi(PathBuf, Scope),
    File {
        path: PathBuf,
        detail: Option<config::file::Diagnostic>,
    },
}

pub struct Scan {
    pub(super) command_alias: Option<config::HostedAlias>,
    pub local_alias: Option<String>,
    pub failed_check: Option<FailedCheck>,
    pub state: State,
    pub profile: Profile,
    pub available: Option<Available>,
    pub file_error: Option<FileError>,
    pub config_path: Option<std::path::PathBuf>,
    /// Enabled host plugin that already provides GitHits.
    pub plugin: Option<String>,
    /// Setup uses Pi's built-in MCP client instead of pi-mcp-adapter.
    pub pi_native: bool,
}

impl Scan {
    /// Keep discovery and transport, but take all diagnostics from the active file.
    pub(super) fn recheck_project_file(
        &self,
        id: &str,
        route: &Route<'_>,
        mode: Selection,
    ) -> Self {
        let result = inspect_file(id, route, Some(mode));
        Self {
            profile: self.profile,
            available: self.available.clone(),
            state: State::Checked(result.inspection.check()),
            failed_check: result.failure,
            file_error: result.issue,
            config_path: Some(route.path.clone()),
            local_alias: None,
            command_alias: None,
            plugin: None,
            pi_native: false,
        }
    }

    /// The sign-in step for Pi's built-in MCP client. Other setups use their
    /// host's standard step.
    pub(super) fn sign_in(&self) -> Option<String> {
        if !self.pi_native {
            return None;
        }
        let command = self.available.as_ref()?.command.as_ref()?;
        let pi = super::report::pi_executable(&command.to_string_lossy());
        Some(format!("Run `{pi} mcp login GitHits`."))
    }
}

struct ProbeResult {
    command_alias: Option<config::HostedAlias>,
    inspection: Inspection,
    issue: Option<FileError>,
    failure: Option<FailedCheck>,
}

impl Catalog {
    /// An omitted profile preserves canonical hosted entries and otherwise starts local.
    pub(super) async fn scan_host(
        &self,
        id: &str,
        paths: &Paths<'_>,
        scope: Scope,
        requested: Option<Profile>,
        action: Action,
    ) -> Scan {
        self.scan_host_with(id, paths, scope, requested, action, true)
            .await
    }

    /// `reuse_plugins` is off for post-setup verification, which checks the
    /// entry setup just wrote rather than a plugin that could mask a failed write.
    pub(super) async fn scan_host_with(
        &self,
        id: &str,
        paths: &Paths<'_>,
        scope: Scope,
        requested: Option<Profile>,
        action: Action,
        reuse_plugins: bool,
    ) -> Scan {
        let host = &self.hosts[id];
        let profile = requested.unwrap_or(Profile::Local);
        let available = self.availability(id, paths).await;
        let mut scan = Scan {
            command_alias: None,
            local_alias: None,
            failed_check: None,
            state: State::NotDetected,
            profile,
            available,
            file_error: None,
            config_path: None,
            plugin: None,
            pi_native: false,
        };
        let Some(available) = &scan.available else {
            return scan;
        };
        let Some(mut route) = self.route(host, paths, scope, profile) else {
            scan.state = State::Unsupported;
            return scan;
        };
        if let Some(other) = route.conflicting_path {
            scan.failed_check = Some(FailedCheck::File {
                path: route.path.clone(),
                detail: Some(config::file::Diagnostic::Locations(other.clone())),
            });
            scan.config_path = Some(route.path);
            scan.file_error = Some(FileError::Locations(other));
            scan.state = State::Checked(Check::ProbeFailed);
            return scan;
        }
        // Reuse an enabled GitHits plugin unless --local asks for direct stdio.
        // Removal never consults plugins, so uninstall checks only its own entry.
        let consult_plugins = reuse_plugins
            && scope == Scope::User
            && action == Action::Install
            && requested != Some(Profile::Local);
        if consult_plugins
            && id == "claude-code"
            && let Some(binary) = available
                .command
                .as_deref()
                .and_then(Path::to_str)
                .or(host.binary.as_deref())
            && let Some(plugin) = claude_plugin(binary).await
        {
            scan.plugin = Some(plugin);
            scan.profile = Profile::Remote;
            scan.state = State::Checked(Check::Configured);
            scan.config_path = Some(route.path);
            return scan;
        }
        // Pi's adapter is shared by both transports. A missing adapter
        // must not change the transport picked from a working MCP file.
        // Uninstall only edits the file, so it never runs Pi.
        let mut adapter = None;
        if action == Action::Install && route.method == Method::Composite {
            let command = available
                .command
                .as_deref()
                .expect("Pi discovery resolves its command");
            let check = pi_adapter(command, scope).await;
            // An installed adapter keeps its config. Without one, newer Pi needs
            // only a config entry; older versions still get the adapter.
            if check == Check::NotConfigured && self.pi_native.available(command).await {
                scan.pi_native = true;
                route = self
                    .scanned_route(host, paths, scope, profile, true)
                    .expect("same scope as adapter route");
            } else {
                adapter = Some(check);
            }
        }
        let mode = (action == Action::Install).then_some(if requested.is_none() {
            Selection::Preserve
        } else {
            Selection::Migrate
        });
        let mut result = probe(id, host, paths, &route, mode).await;
        let initial = result.inspection.check();
        // The checkout file shadows Copilot's committed entry for teammates,
        // even when the host isn't installed on this machine.
        if action == Action::Install
            && requested.is_none()
            && scope == Scope::Project
            && matches!(id, "claude-code" | "pi")
            && !scan.pi_native
            && initial == Check::NotConfigured
            && result.issue.is_none()
            && let Some(host) = self.hosts.get("github-copilot-cli")
            && let Some(copilot) = self.route(host, paths, scope, Profile::Remote)
            && matches!(
                inspect_file("github-copilot-cli", &copilot, mode).inspection,
                Status(Check::Configured)
                    | Inspection::Alias {
                        exact_hosted: true,
                        ..
                    }
            )
        {
            scan.profile = Profile::Remote;
        }
        if route.directory_url.is_some() {
            scan.state = State::Manual {
                legacy_configured: matches!(
                    initial,
                    Check::Configured | Check::NonCanonical | Check::Disabled
                ),
            };
            return scan;
        }
        if let Some(alias) = result.command_alias.take() {
            scan.command_alias = Some(alias);
            scan.state = State::Checked(Check::NonCanonical);
            scan.profile = requested.unwrap_or(Profile::Remote);
            scan.config_path = Some(route.path);
            return scan;
        }
        // An exact Codex lookup cannot see another spelling in TOML.
        // Check for duplicates and, on absence, a repairable hosted entry.
        let codex_lookup = id == "codex-cli"
            && scope == Scope::User
            && matches!(initial, Check::NotConfigured | Check::Configured);
        let codex_miss = codex_lookup && initial == Check::NotConfigured;
        if action == Action::Install
            && !route.http
            && (codex_miss
                || (requested.is_none() && (initial == Check::NonCanonical || codex_lookup)))
        {
            let remote = self
                .scanned_route(host, paths, scope, Profile::Remote, scan.pi_native)
                .expect("same scope as local route");
            let alternate = probe(id, host, paths, &remote, mode).await;
            if (requested.is_none()
                && initial != Check::Configured
                && matches!(
                    alternate.inspection,
                    Inspection::Alias {
                        exact_hosted: true,
                        ..
                    }
                ))
                || (!codex_lookup && alternate.inspection == Status(Check::Configured))
            {
                scan.profile = Profile::Remote;
                result = alternate;
            } else if id == "pi"
                && (scope == Scope::User || scan.pi_native)
                && alternate.inspection.check() == Check::NonCanonical
                && file(
                    id,
                    &Route {
                        shape: Shape::Url,
                        ..remote
                    },
                ) == Check::Configured
            {
                // The adapter and native forms add different options to a hosted entry.
                scan.profile = Profile::Remote;
                result = alternate;
            } else if (codex_miss
                && matches!(
                    alternate.inspection,
                    Inspection::Alias { .. } | Inspection::BlockedAlias(_)
                ))
                || matches!(alternate.issue, Some(FileError::Duplicates(_)))
                || !codex_lookup
                    && matches!(
                        alternate.inspection.check(),
                        Check::Disabled | Check::ProbeFailed
                    )
            {
                result = alternate;
            }
        }

        // A case-sensitive add would leave the old entry in place.
        if scan.profile == Profile::Local
            && route.method == Method::Cli
            && (codex_miss || id == "amazon-q-cli")
            && let Inspection::Alias { key, .. } = &result.inspection
        {
            scan.local_alias = Some(key.clone());
        }
        scan.failed_check = if adapter == Some(Check::ProbeFailed) {
            Some(FailedCheck::Pi(
                available.command.clone().expect("detected Pi command"),
                scope,
            ))
        } else {
            result.failure
        };
        scan.file_error = result.issue;
        scan.config_path = Some(route.path);
        scan.state = State::Checked(match (adapter, result.inspection.check()) {
            (Some(Check::ProbeFailed), _) => Check::ProbeFailed,
            (Some(Check::NotConfigured), Check::Configured) => Check::NotConfigured,
            (_, check) => check,
        });
        // A direct entry or diagnostic takes priority over the account plugin.
        if consult_plugins
            && id == "codex-cli"
            && scan.file_error.is_none()
            && scan.state == State::Checked(Check::NotConfigured)
        {
            match self.codex_plugin.enabled(host, paths).await {
                Ok(true) => {
                    scan.plugin = Some("GitHits".into());
                    scan.profile = Profile::Remote;
                    scan.state = State::Checked(Check::Configured);
                }
                Err(super::ProbeError::Timeout) => {
                    scan.failed_check = Some(FailedCheck::CodexPluginTimeout {
                        marketplace: self.codex_plugin.marketplace.clone(),
                    });
                    scan.state = State::Checked(Check::ProbeFailed);
                }
                // Older Codex versions may not support plugin inventory.
                Ok(false) | Err(super::ProbeError::Unavailable) => {}
            }
        }
        scan
    }
}

pub(super) fn file(id: &str, route: &Route<'_>) -> Check {
    inspect_file(id, route, None).inspection.check()
}

// A dangling link has no entry to remove, but setup cannot write through it.
fn inspect_file(id: &str, route: &Route<'_>, selection: Option<Selection>) -> ProbeResult {
    let start = std::time::Instant::now();
    trace!(
        "probe:start agent={id} phase=check path={}",
        serde_json::json!(route.path.to_string_lossy())
    );
    let mut detail = None;
    let mut command_alias = None;
    let (inspection, issue) = match std::fs::read_to_string(&route.path) {
        Ok(text) => {
            let command = route.method == Method::Cli && matches!(id, "claude-code" | "gemini-cli");
            // Only setup chooses a transport. Removal uses the ordinary exact-name probe.
            let entry = (command && selection.is_some())
                .then(|| config::command_entry(&text, id == "gemini-cli"));
            match entry {
                Some(config::CommandEntry::Competing(mut keys)) => {
                    keys.sort();
                    (Inspection::Duplicates(keys), None)
                }
                Some(config::CommandEntry::NonExact(key)) => (
                    Status(Check::ProbeFailed),
                    Some(FileError::NonExactAlias(key)),
                ),
                Some(config::CommandEntry::Alias(alias)) => {
                    command_alias = Some(alias);
                    (Status(Check::NonCanonical), None)
                }
                _ => (
                    config::inspect(
                        id == "claude-code" && command,
                        route,
                        &text,
                        selection.filter(|_| !command),
                    )
                    .unwrap_or_else(|error| {
                        detail = Some(config::file::Diagnostic::Syntax(error));
                        Status(Check::ProbeFailed)
                    }),
                    None,
                ),
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            match config::file::destination(&route.path) {
                Ok(_) => (Status(Check::NotConfigured), None),
                Err(e @ FileError::Dangling { .. }) => (Status(Check::NotConfigured), Some(e)),
                Err(_) => (Status(Check::ProbeFailed), None),
            }
        }
        Err(error) if error.kind() == io::ErrorKind::InvalidData => {
            detail = Some(config::file::Diagnostic::Encoding);
            (Status(Check::ProbeFailed), Some(FileError::InvalidUtf8))
        }
        Err(_) => (Status(Check::ProbeFailed), None),
    };
    let (inspection, issue) = match inspection {
        Inspection::Duplicates(keys) => (
            Status(Check::ProbeFailed),
            Some(FileError::Duplicates(keys)),
        ),
        other => (other, issue),
    };
    let result = inspection.check();
    trace!(
        "probe:end agent={id} phase=check elapsedMs={} result={}",
        start.elapsed().as_millis(),
        match result {
            Check::Configured => "configured",
            Check::NotConfigured => "not_configured",
            Check::Disabled => "disabled",
            Check::NonCanonical => "non_canonical",
            Check::ProbeFailed => "probe_failed",
        }
    );
    let failure = (result == Check::ProbeFailed).then(|| FailedCheck::File {
        path: route.path.clone(),
        detail,
    });
    ProbeResult {
        command_alias,
        inspection,
        issue,
        failure,
    }
}

async fn probe(
    id: &str,
    host: &Host,
    paths: &Paths<'_>,
    route: &Route<'_>,
    mode: Option<Selection>,
) -> ProbeResult {
    if id == "codex-cli" && route.method == Method::Cli {
        let check = codex(host, paths, route)
            .await
            .unwrap_or(Check::ProbeFailed);
        return ProbeResult {
            command_alias: None,
            inspection: Status(check),
            issue: None,
            failure: (check == Check::ProbeFailed).then_some(FailedCheck::Codex),
        };
    }

    let mut result = inspect_file(id, route, mode.filter(|_| route.directory_url.is_none()));
    // A lossy read can prove absence for removal, never authorize a write.
    // Use the command's own name matching (in particular Claude's exact key).
    if mode.is_none()
        && route.method == Method::Cli
        && matches!(result.issue, Some(FileError::InvalidUtf8))
        && let Ok(bytes) = std::fs::read(&route.path)
        && matches!(
            config::inspect(
                id == "claude-code",
                route,
                &String::from_utf8_lossy(&bytes),
                None
            ),
            Ok(Status(Check::NotConfigured))
        )
    {
        result.inspection = Status(Check::NotConfigured);
        result.issue = None;
        result.failure = None;
    }
    result
}

/// Bound for `claude plugin list --json`; a slow probe falls back to direct setup.
const CLAUDE_PLUGIN_PROBE_TIMEOUT_MS: u64 = 10_000;

pub(super) async fn claude_plugin(binary: &str) -> Option<String> {
    let mut cmd = super::probe_command(binary);
    cmd.args(["plugin", "list", "--json"]);
    let output =
        super::output("claude-code", "plugin", cmd, CLAUDE_PLUGIN_PROBE_TIMEOUT_MS).await?;
    output
        .status
        .success()
        .then(|| parse_claude_plugin(&String::from_utf8_lossy(&output.stdout)))
        .flatten()
}

/// The id of an enabled user-scope Claude Code plugin whose MCP server is the
/// hosted GitHits endpoint. Plugin names and marketplaces vary by install
/// source, so the match uses the declared server URL.
pub(super) fn parse_claude_plugin(stdout: &str) -> Option<String> {
    let value: Value = serde_json::from_str(stdout).ok()?;
    value.as_array()?.iter().find_map(|plugin| {
        let id = plugin["id"].as_str().filter(|id| !id.is_empty())?;
        if plugin["enabled"] != true || plugin["scope"] != "user" {
            return None;
        }
        plugin["mcpServers"]
            .as_object()?
            .values()
            .any(|server| server["url"].as_str().is_some_and(hosted_url))
            .then(|| id.to_owned())
    })
}

fn hosted_url(url: &str) -> bool {
    let expected = crate::auth::DEFAULT_MCP_URL.trim_end_matches('/');
    url.strip_prefix(expected)
        .is_some_and(|rest| rest.is_empty() || rest == "/")
}

async fn codex(host: &Host, paths: &Paths<'_>, route: &Route<'_>) -> Option<Check> {
    let args = ["mcp", "get", route.server_name, "--json"];
    Some(codex_status(
        &codex_probe(host, paths, &args, "check", 10_000)
            .await
            .ok()?,
    ))
}

impl super::CodexPlugin {
    async fn enabled(&self, host: &Host, paths: &Paths<'_>) -> Result<bool, super::ProbeError> {
        let args = [
            "plugin",
            "list",
            "--marketplace",
            &self.marketplace,
            "--json",
        ];
        let output = codex_probe(host, paths, &args, "plugin", 5_000).await?;
        Ok(output.status.success() && self.matches_inventory(&output.stdout))
    }

    fn matches_inventory(&self, stdout: &[u8]) -> bool {
        let Ok(value) = serde_json::from_slice::<Value>(stdout) else {
            return false;
        };
        value["installed"].as_array().is_some_and(|entries| {
            entries.iter().any(|entry| {
                entry["marketplaceName"] == self.marketplace
                    && entry["source"]["source"] == "remote"
                    && entry["source"]["id"] == self.source_id
                    && entry["installed"] == true
                    && entry["enabled"] == true
            })
        })
    }
}

async fn codex_probe(
    host: &Host,
    paths: &Paths<'_>,
    args: &[&str],
    phase: &str,
    timeout_ms: u64,
) -> Result<Output, super::ProbeError> {
    use super::ProbeError::Unavailable;
    let cwd = tempfile::Builder::new()
        .prefix("githits-init-probe-")
        .tempdir()
        .map_err(|_| Unavailable)?;
    let mut cmd = super::probe_command(host.binary.as_deref().ok_or(Unavailable)?);
    cmd.args(args).current_dir(cwd.path());
    if let Some(home) = (paths.variable)("CODEX_HOME").filter(|s| !s.is_empty()) {
        cmd.env(
            "CODEX_HOME",
            if Path::new(&home).is_absolute() {
                home.into()
            } else {
                super::join(paths.cwd, &home)
            },
        );
    }
    let output = super::probe_output("codex-cli", phase, codex_output(cmd), timeout_ms).await;
    // The host may have put files in its working directory. Remove only an empty directory.
    let _ = std::fs::remove_dir(cwd.keep());
    output
}

async fn codex_output(mut cmd: Command) -> io::Result<Output> {
    use std::process::Stdio;
    cmd.stdin(Stdio::null());
    #[cfg(windows)]
    {
        // Dropping cmd.exe alone leaves the shim's child holding the output
        // pipes open. Tokio waits for those blocking reads during shutdown.
        use process_wrap::tokio::{CommandWrap, JobObject, KillOnDrop};
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        let child = CommandWrap::from(cmd)
            .wrap(JobObject)
            .wrap(KillOnDrop)
            .spawn()?;
        Box::into_pin(child.wait_with_output()).await
    }
    #[cfg(not(windows))]
    cmd.kill_on_drop(true).output().await
}

fn codex_status(output: &Output) -> Check {
    static MISSING: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)^Error:\s*No MCP server named ['"]githits['"] found(?:\.|$)"#).unwrap()
    });
    if !output.status.success() {
        let missing = [&output.stdout, &output.stderr].iter().any(|bytes| {
            String::from_utf8_lossy(bytes)
                .lines()
                .any(|line| MISSING.is_match(line.trim()))
        });
        return if missing {
            Check::NotConfigured
        } else {
            Check::ProbeFailed
        };
    }
    let Ok(value) = serde_json::from_str::<Value>(&String::from_utf8_lossy(&output.stdout)) else {
        return Check::ProbeFailed;
    };
    if value["name"] != "githits" || value.get("enabled").is_some_and(|v| !v.is_boolean()) {
        return Check::ProbeFailed;
    }
    if value["enabled"] == false {
        return Check::Disabled;
    }
    match value["transport"].get("type") {
        None => Check::ProbeFailed,
        Some(kind) if kind == "stdio" => Check::Configured,
        Some(_) => Check::NonCanonical,
    }
}

pub(super) fn pi_command(command: &Path) -> Command {
    // Global discovery may return an absolute path containing shell metacharacters.
    // Only the catalog's bare name uses Windows shell lookup.
    if command.is_absolute() || command.components().count() > 1 {
        Command::new(command)
    } else {
        super::probe_command(command.to_str().expect("catalog command"))
    }
}

pub(super) async fn pi_adapter(command: &Path, scope: Scope) -> Check {
    let mut cmd = pi_command(command);
    cmd.arg("list");
    super::output("pi", "check", cmd, 5_000)
        .await
        .map_or(Check::ProbeFailed, |output| {
            pi_status(&output, cfg!(windows), scope)
        })
}

impl super::PiNative {
    /// Unknown versions report false, so setup keeps the adapter used for older Pi.
    async fn available(&self, command: &Path) -> bool {
        let mut cmd = pi_command(command);
        cmd.arg("--version");
        super::output("pi", "version", cmd, 5_000)
            .await
            .is_some_and(|output| {
                output.status.success()
                    && self.supports(&format!(
                        "{}\n{}",
                        String::from_utf8_lossy(&output.stdout),
                        String::from_utf8_lossy(&output.stderr)
                    ))
            })
    }

    /// Whether `pi --version` output names a release with built-in MCP support.
    fn supports(&self, output: &str) -> bool {
        static ESCAPE: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]").unwrap());
        static VERSION: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i)^(?:pi\s+)?v?([0-9]+)\.([0-9]+)\.[0-9]+(?:[-+]\S+)?$").unwrap()
        });
        ESCAPE
            .replace_all(output, "")
            .lines()
            .find_map(|line| VERSION.captures(line.trim()))
            .is_some_and(|version| {
                let part = |index: usize| version[index].parse::<u64>().unwrap_or(u64::MAX);
                (part(1), part(2)) >= self.since
            })
    }
}

pub(super) fn windows_command_missing(output: &Output) -> bool {
    static NOT_FOUND: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^\s*'[^']+'\s+is not recognized as an internal or external command,")
            .unwrap()
    });
    !output.status.success() && NOT_FOUND.is_match(&String::from_utf8_lossy(&output.stderr))
}

fn pi_status(output: &Output, windows: bool, scope: Scope) -> Check {
    if windows && windows_command_missing(output) {
        return Check::ProbeFailed;
    }
    static ADAPTER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?im)^[ \t]*(?:npm:)?pi-mcp-adapter(?:@\S+)?(?: \(filtered\))?[ \t]*\r?$")
            .unwrap()
    });
    static COLOR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*m").unwrap());
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = COLOR.replace_all(&stdout, "");
    // Match headings and package rows, never fragments of local paths.
    let listed = stdout
        .lines()
        .take_while(|line| scope == Scope::Project || *line != "Project packages:")
        .any(|line| ADAPTER.is_match(line));
    let global_error = stderr.contains("Warning (package command, global settings):");
    let project_error = stderr.contains("Warning (package command, project settings):");
    if listed {
        Check::Configured
    } else if global_error || (scope == Scope::Project && project_error) {
        Check::ProbeFailed
    } else if !project_error && ADAPTER.is_match(&stderr) {
        Check::Configured
    } else if output.status.success() {
        Check::NotConfigured
    } else {
        Check::ProbeFailed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Check::*;

    #[cfg(unix)]
    use std::os::unix::process::ExitStatusExt;
    #[cfg(windows)]
    use std::os::windows::process::ExitStatusExt;

    #[test]
    fn only_a_single_exact_hosted_alias_qualifies_for_command_repair() {
        use config::CommandEntry::*;
        use config::command_entry;
        let hosted = super::super::Shape::Http.entry();
        for entry in [
            format!(r#""GitHits":{hosted},"GitHits":{hosted}"#),
            format!(r#""GitHits":{hosted},"githits":{hosted}"#),
            r#""GitHits":{"type":"http","url":"https://mcp.githits.com","disabled":true}"#.into(),
            r#""GitHits":{"type":"http","url":"https://mcp.githits.com","timeout":5}"#.into(),
            r#""GitHits":42"#.into(),
        ] {
            let text = format!(r#"{{"mcpServers":{{{entry}}}}}"#);
            for gemini in [false, true] {
                assert!(matches!(
                    command_entry(&text, gemini),
                    NonExact(_) | Competing(_)
                ));
            }
        }
        let legacy = r#"{"mcpServers":{"GitHits":{"httpUrl":"https://mcp.githits.com"}}}"#;
        assert_eq!(command_entry(legacy, false), NonExact("GitHits".into()));
        assert!(matches!(command_entry(legacy, true), Alias(_)));
    }

    #[test]
    fn pi_matches_package_rows_and_headings_not_path_fragments() {
        let mut output = Output {
            status:std::process::ExitStatus::from_raw(0),
            stdout:b"User packages:\n  /home/me/Project packages: shared/tools\n  npm:pi-mcp-adapter@1.2.0 (filtered)\n".to_vec(),
            stderr:vec![],
        };
        assert_eq!(pi_status(&output, false, Scope::User), Configured);
        output.stdout=b"User packages:\n  /home/me/my pi-mcp-adapter\n\x1b[1mProject packages:\x1b[22m\n  npm:pi-mcp-adapter\n".to_vec();
        assert_eq!(pi_status(&output, false, Scope::User), NotConfigured);
        assert_eq!(pi_status(&output, false, Scope::Project), Configured);
    }

    #[test]
    fn native_pi_mcp_requires_a_known_release() {
        let native = Catalog::load().pi_native;
        for output in [
            "0.99.0",
            "pi 0.99.1\n",
            "v1.0.0",
            "\x1b[1m0.100.0\x1b[0m",
            "Update available\n0.99.0-beta.1",
        ] {
            assert!(native.supports(output), "{output}");
        }
        for output in [
            "",
            "0.98.9",
            "0.9.99",
            "node 22.1.0",
            "0.98.0\n1.0.0",
            "0.99",
        ] {
            assert!(!native.supports(output), "{output}");
        }
    }

    #[test]
    fn project_settings_error_does_not_hide_the_user_list() {
        let mut output = Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: b"No packages installed.".to_vec(),
            stderr: b"Warning (package command, project settings): bad npm:pi-mcp-adapter entry"
                .to_vec(),
        };
        assert_eq!(pi_status(&output, false, Scope::User), NotConfigured);
        assert_eq!(pi_status(&output, false, Scope::Project), ProbeFailed);
        output
            .stderr
            .extend_from_slice(b"\nWarning (package command, global settings): unreadable");
        assert_eq!(pi_status(&output, false, Scope::User), ProbeFailed);
    }

    #[test]
    fn windows_shell_lookup_failure_is_not_an_absent_pi_adapter() {
        let stderr = b"'pi' is not recognized as an internal or external command,\r\noperable program or batch file.";
        let mut output = Output {
            status: std::process::ExitStatus::from_raw(1),
            stdout: vec![],
            stderr: stderr.to_vec(),
        };
        assert_eq!(pi_status(&output, true, Scope::User), ProbeFailed);
        output.stderr = b"cannot list packages".to_vec();
        assert_eq!(pi_status(&output, false, Scope::User), ProbeFailed);
        output.stderr = b"'qchat'  is not recognized as an internal or external command,".to_vec();
        assert!(super::windows_command_missing(&output));
        output.stderr = b"npm:pi-mcp-adapter@1.2.3".to_vec();
        assert_eq!(pi_status(&output, true, Scope::User), Configured);
    }

    #[test]
    fn codex_requires_an_enabled_install_from_the_official_remote_source() {
        let plugin = Catalog::load().codex_plugin;
        let entry = serde_json::json!({
            "marketplaceName": "openai-curated-remote",
            "source": {"source":"remote","id":"plugin_asdk_app_6ae059be511481918e3573fb5885dbb8"},
            "installed": true, "enabled": true
        });
        let matches = |entry: &Value| {
            let list = serde_json::json!({"installed":[null,entry]});
            plugin.matches_inventory(list.to_string().as_bytes())
        };
        assert!(matches(&entry));
        for field in ["enabled", "installed", "marketplaceName", "source"] {
            let mut other = entry.clone();
            other[field] = Value::Bool(false);
            assert!(!matches(&other));
        }
        let mut other = entry;
        other["source"]["id"] = Value::String("githits".into());
        assert!(!matches(&other));
        assert!(!plugin.matches_inventory(b"invalid"));
    }

    #[test]
    fn codex_ignores_invalid_utf8_outside_checked_fields() {
        let output = Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: b"{\"name\":\"githits\",\"extra\":\"\xff\",\"transport\":{\"type\":\"stdio\"}}"
                .to_vec(),
            stderr: vec![],
        };
        assert_eq!(codex_status(&output), Configured);
    }

    #[test]
    fn codex_uses_the_named_server_and_distinguishes_absence_from_failure() {
        for (success, stdout, stderr, expected) in [
            (
                true,
                r#"{"name":"githits","transport":{"type":"stdio"}}"#,
                "",
                Configured,
            ),
            (
                true,
                r#"{"name":"githits","transport":{"type":"streamable_http"}}"#,
                "",
                NonCanonical,
            ),
            (
                true,
                r#"{"name":"other","transport":{"type":"stdio"}}"#,
                "",
                ProbeFailed,
            ),
            (true, r#"{"name":"githits","enabled":false}"#, "", Disabled),
            (
                true,
                r#"{"name":"githits","enabled":"false"}"#,
                "",
                ProbeFailed,
            ),
            (true, "invalid", "", ProbeFailed),
            (
                false,
                "",
                "Error: No MCP server named 'githits' found.",
                NotConfigured,
            ),
            (
                false,
                "Error: No MCP server named \"githits\" found",
                "",
                NotConfigured,
            ),
            (
                false,
                "",
                "Error: No MCP server named 'other' found.",
                ProbeFailed,
            ),
            (false, "", "permission denied", ProbeFailed),
        ] {
            let result = Output {
                status: std::process::ExitStatus::from_raw(if success { 0 } else { 1 }),
                stdout: stdout.as_bytes().to_vec(),
                stderr: stderr.as_bytes().to_vec(),
            };
            assert_eq!(codex_status(&result), expected);
        }
    }

    #[test]
    fn claude_plugin_requires_an_enabled_user_plugin_serving_hosted_githits() {
        let list = |entry: serde_json::Value| serde_json::json!([entry]).to_string();
        let plugin = |enabled: bool, scope: &str, url: &str| {
            serde_json::json!({
                "id": "githits@claude-plugins-official",
                "scope": scope,
                "enabled": enabled,
                "mcpServers": {"renamed": {"type": "http", "url": url}},
            })
        };
        for url in ["https://mcp.githits.com", "https://mcp.githits.com/"] {
            assert_eq!(
                parse_claude_plugin(&list(plugin(true, "user", url))).as_deref(),
                Some("githits@claude-plugins-official")
            );
        }
        for (enabled, scope, url) in [
            (false, "user", "https://mcp.githits.com"),
            (true, "project", "https://mcp.githits.com"),
            (true, "local", "https://mcp.githits.com"),
            (true, "user", "https://mcp-dev.githits.com"),
            (true, "user", "https://mcp.githits.com.example"),
            (true, "user", "https://mcp.githits.com/x"),
        ] {
            assert_eq!(
                parse_claude_plugin(&list(plugin(enabled, scope, url))),
                None
            );
        }
        let other = serde_json::json!([
            {"id": "agents-md@builtin", "scope": "user", "enabled": true},
            plugin(true, "user", "https://mcp.githits.com"),
        ]);
        assert!(parse_claude_plugin(&other.to_string()).is_some());
        for output in ["", "not json", "{}", "[1, null]"] {
            assert_eq!(parse_claude_plugin(output), None);
        }
    }
}

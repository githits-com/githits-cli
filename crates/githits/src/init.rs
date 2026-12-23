//! Host discovery and setup routes shared with the TypeScript init factories.

use indexmap::IndexMap;
use serde::Deserialize;
use std::env;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

macro_rules! trace {
    ($($arg:tt)*) => {
        if std::env::var("GITHITS_INIT_TRACE").as_deref() == Ok("1") {
            eprintln!("[githits:init] {}", format_args!($($arg)*));
        }
    };
}

mod command;
pub(crate) use command::InitArgs;
mod config;
#[cfg(test)]
mod config_tests;
mod executor;
#[cfg(test)]
mod executor_tests;
mod guidance;
mod host_auth;
mod install;
mod report;
mod status;
mod terminal;
mod uninstall;
pub(crate) use uninstall::UninstallArgs;
#[cfg(test)]
mod tests;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Action {
    Install,
    Remove,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Catalog {
    pub hosts: IndexMap<String, Host>,
    claude_user_config: String,
    codex_plugin: CodexPlugin,
    lookup_timeout_ms: u64,
    global_timeout_ms: u64,
    global_bins: Vec<GlobalBin>,
    windows_pi: Vec<String>,
    pi_adapter: PiAdapter,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CodexPlugin {
    marketplace: String,
    source_id: String,
}

/// The third-party Pi MCP adapter. Setup installs the pinned version; removal
/// matches by package name, as Pi does.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PiAdapter {
    package: String,
    version: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GlobalBin {
    command: String,
    args: Vec<String>,
    output: BinOutput,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum BinOutput {
    Prefix,
    BinDir,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Host {
    pub name: String,
    pub binary: Option<String>,
    alternative: Option<String>,
    probe: Option<Probe>,
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    windows_paths: Vec<String>,
    user: String,
    project: Option<String>,
    pub unsupported: Option<String>,
    pub directory_url: Option<String>,
    method: Option<Method>,
    remote_method: Option<Method>,
    key: Option<String>,
    server_name: Option<String>,
    user_server_name: Option<String>,
    #[serde(default)]
    format: ConfigFormat,
    local: Shape,
    remote: Shape,
    project_local: Option<Shape>,
    project_remote: Option<Shape>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Probe {
    Version,
    Global,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ConfigFormat {
    #[default]
    Json,
    Yaml,
    Toml,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Method {
    Cli,
    ConfigFile,
    Composite,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Shape {
    Stdio,
    Typed,
    Array,
    Zed,
    Pi,
    Url,
    Http,
    StreamableHttp,
    ServerUrl,
    HttpUrl,
    Remote,
    Oauth,
    PiHttp,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Scope {
    User,
    Project,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Profile {
    Local,
    Remote,
}

/// Directory hosts keep a legacy config for inspection and uninstall only.
pub struct Route<'a> {
    pub method: Method,
    pub path: PathBuf,
    pub format: ConfigFormat,
    pub key: &'a str,
    pub server_name: &'a str,
    pub shape: Shape,
    pub http: bool,
    pub directory_url: Option<&'a str>,
}

pub struct Paths<'a> {
    pub home: &'a Path,
    pub cwd: &'a Path,
    pub variable: &'a (dyn Fn(&str) -> Option<String> + Sync),
}

// Match node:path.join without following symlinks or requiring paths to exist.
fn join(base: &Path, tail: &str) -> PathBuf {
    let mut result = PathBuf::new();
    for component in base.join(tail).components() {
        match component {
            Component::CurDir => (),
            Component::ParentDir if result.file_name().is_some() => {
                result.pop();
            }
            Component::ParentDir if result.has_root() => (),
            _ => result.push(component),
        }
    }
    result
}

impl Paths<'_> {
    // Match formatConfigPath: prefer the longest directory prefix, cwd on ties.
    fn display(&self, path: &Path) -> String {
        let path = path.to_string_lossy();
        let mut roots = [
            (self.cwd.to_string_lossy(), "."),
            (self.home.to_string_lossy(), "~"),
        ];
        if roots[1].0.len() > roots[0].0.len() {
            roots.swap(0, 1);
        }
        for (root, label) in roots {
            let Some(prefix) = path.get(..root.len()) else {
                continue;
            };
            let suffix = &path[root.len()..];
            if (prefix == root || cfg!(windows) && prefix.eq_ignore_ascii_case(&root))
                && (suffix.is_empty() || suffix.starts_with(['/', '\\']))
            {
                return format!("{label}{suffix}");
            }
        }
        path.into_owned()
    }

    fn resolve(&self, template: &str, claude_user_config: &str) -> PathBuf {
        let (root, tail) = template.split_once('/').unwrap_or((template, ""));
        let home = self.home;
        let var = self.variable;
        let app = || match env::consts::OS {
            "windows" => {
                var("APPDATA").map_or_else(|| join(home, "AppData/Roaming"), PathBuf::from)
            }
            "macos" => join(home, "Library/Application Support"),
            _ => home.join(".config"),
        };
        let base = match root {
            "home" => home.into(),
            "app" => app(),
            "local" => {
                var("LOCALAPPDATA").map_or_else(|| join(home, "AppData/Local"), PathBuf::from)
            }
            "data" if cfg!(any(windows, target_os = "macos")) => app(),
            "data" => {
                var("XDG_DATA_HOME").map_or_else(|| join(home, ".local/share"), PathBuf::from)
            }
            "opencode" if cfg!(windows) => join(&app(), "opencode"),
            "opencode" => join(home, ".config/opencode"),
            "claude" => {
                let base = var("CLAUDE_CONFIG_DIR")
                    .filter(|s| !s.is_empty())
                    .map_or_else(|| home.to_owned(), PathBuf::from);
                return join(&base, claude_user_config);
            }
            "codex" | "gemini" => {
                let codex = root == "codex";
                match var(if codex {
                    "CODEX_HOME"
                } else {
                    "GEMINI_CLI_HOME"
                })
                .filter(|s| !s.is_empty())
                {
                    Some(value) => self.cwd.join(value),
                    None if codex => home.join(".codex"),
                    None => home.to_owned(),
                }
            }
            "pi" | "hermes" => {
                let pi = root == "pi";
                let value = var(if pi {
                    "PI_CODING_AGENT_DIR"
                } else {
                    "HERMES_HOME"
                });
                match value.as_deref().unwrap_or_default().trim() {
                    "" => join(home, if pi { ".pi/agent" } else { ".hermes" }),
                    "~" => home.to_owned(),
                    s if s.starts_with("~/") => join(home, &s[2..]),
                    s => PathBuf::from(s),
                }
            }
            _ => panic!("unknown init path root {root}"),
        };
        if tail.is_empty() {
            base
        } else {
            join(&base, tail)
        }
    }
}

impl Host {
    fn server_name(&self, scope: Scope) -> &str {
        match scope {
            Scope::User => self.user_server_name.as_deref(),
            Scope::Project => None,
        }
        .or(self.server_name.as_deref())
        .unwrap_or("GitHits")
    }

    fn http(&self, profile: Profile) -> bool {
        profile == Profile::Remote || self.local == Shape::Url
    }
}

impl Catalog {
    pub fn load() -> Self {
        serde_json::from_str(include_str!("../data/init-hosts.json"))
            .expect("checked-in init host catalog")
    }

    pub fn route<'a>(
        &self,
        host: &'a Host,
        paths: &Paths<'_>,
        scope: Scope,
        profile: Profile,
    ) -> Option<Route<'a>> {
        let project = scope == Scope::Project;
        let remote = profile == Profile::Remote;
        let method = host.method.unwrap_or(Method::ConfigFile);
        let (path, method, shape) = if project {
            (
                join(paths.cwd, host.project.as_deref()?),
                if method == Method::Composite {
                    method
                } else {
                    Method::ConfigFile
                },
                if remote {
                    host.project_remote
                } else {
                    host.project_local
                },
            )
        } else {
            (
                paths.resolve(&host.user, &self.claude_user_config),
                if remote {
                    host.remote_method.unwrap_or(method)
                } else {
                    method
                },
                None,
            )
        };
        Some(Route {
            path,
            method,
            key: host.key.as_deref().unwrap_or("mcpServers"),
            format: host.format,
            server_name: host.server_name(scope),
            shape: shape.unwrap_or(if remote { host.remote } else { host.local }),
            http: host.http(profile),
            directory_url: host.directory_url.as_deref(),
        })
    }

    pub fn detection_paths(&self, host: &Host, paths: &Paths<'_>) -> Vec<PathBuf> {
        host.paths
            .iter()
            .chain(host.windows_paths.iter().filter(|_| cfg!(windows)))
            .map(|path| paths.resolve(path, &self.claude_user_config))
            .collect()
    }

    pub async fn availability(&self, id: &str, paths: &Paths<'_>) -> Option<Available> {
        let host = &self.hosts[id];
        if let Some(binary) = host.binary.as_deref() {
            for name in std::iter::once(binary).chain(host.alternative.as_deref()) {
                let lookup = if cfg!(windows) { "where" } else { "which" };
                if run(id, lookup, &[name], self.lookup_timeout_ms)
                    .await
                    .is_some()
                {
                    if matches!(host.probe, Some(Probe::Version)) {
                        run(id, name, &["--version"], self.lookup_timeout_ms).await?;
                    }
                    return Some(Available {
                        command: Some(name.into()),
                    });
                }
            }
            if matches!(host.probe, Some(Probe::Global)) {
                return self.find_pi(binary).await.map(|command| Available {
                    command: Some(command),
                });
            }
        }
        self.detection_paths(host, paths)
            .iter()
            .any(|p| p.is_dir())
            .then_some(Available { command: None })
    }

    async fn find_pi(&self, binary: &str) -> Option<PathBuf> {
        for probe in &self.global_bins {
            let args: Vec<_> = probe.args.iter().map(String::as_str).collect();
            let Some(stdout) = run("pi", &probe.command, &args, self.global_timeout_ms).await
            else {
                continue;
            };
            let Some(line) = stdout.lines().map(str::trim).find(|s| !s.is_empty()) else {
                continue;
            };
            let mut dir = PathBuf::from(line);
            if matches!(probe.output, BinOutput::Prefix) && !cfg!(windows) {
                dir.push("bin");
            }
            if cfg!(windows) {
                if let Some(path) = self
                    .windows_pi
                    .iter()
                    .map(|name| join(&dir, name))
                    .find(|p| p.exists())
                {
                    return Some(path);
                }
            } else if join(&dir, binary).exists() {
                return Some(join(&dir, binary));
            }
        }
        None
    }
}

pub struct Available {
    pub command: Option<PathBuf>,
}

// Only checked-in probe names and arguments reach cmd.exe (for Windows shims).
fn probe_command(command: &str) -> Command {
    #[cfg(windows)]
    {
        let mut cmd = Command::new(env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into()));
        cmd.args(["/d", "/s", "/c", command]);
        cmd
    }
    #[cfg(not(windows))]
    Command::new(command)
}

async fn output(
    id: &str,
    phase: &str,
    mut cmd: Command,
    timeout_ms: u64,
) -> Option<std::process::Output> {
    let start = std::time::Instant::now();
    trace!("probe:start agent={id} phase={phase}");
    let output = cmd.kill_on_drop(true).stdin(Stdio::null()).output();
    let result = tokio::time::timeout(Duration::from_millis(timeout_ms), output).await;
    let status = match result {
        Err(_) => "timeout",
        Ok(Err(_)) => "error",
        Ok(Ok(_)) => "end",
    };
    let output = result.ok().and_then(Result::ok);
    trace!(
        "probe:{status} agent={id} phase={phase} elapsedMs={}{}",
        start.elapsed().as_millis(),
        output
            .as_ref()
            .and_then(|o| o.status.code())
            .map_or_else(String::new, |code| format!(" exitCode={code}"))
    );
    output
}

async fn run(id: &str, command: &str, args: &[&str], timeout_ms: u64) -> Option<String> {
    let mut cmd = probe_command(command);
    cmd.args(args).stderr(Stdio::null());
    let result = output(id, "binary", cmd, timeout_ms).await?;
    result
        .status
        .success()
        .then(|| String::from_utf8_lossy(&result.stdout).into_owned())
}

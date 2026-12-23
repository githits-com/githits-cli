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
    pi_native: PiNative,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CodexPlugin {
    marketplace: String,
    source_id: String,
}

/// The third-party Pi MCP adapter. Setup installs the pinned version for Pi
/// releases without built-in MCP. Uninstall leaves it: other servers may use it.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PiAdapter {
    package: String,
    version: String,
}

/// Pi's built-in MCP client, used when the adapter is not installed. The user
/// config path is the one the adapter reads.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PiNative {
    /// First `(major, minor)` release with MCP support.
    since: (u64, u64),
    project: String,
    local: Shape,
    remote: Shape,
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
    alternative_version_prefix: Option<String>,
    probe: Option<Probe>,
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    marker_files: Vec<String>,
    #[serde(default)]
    windows_paths: Vec<String>,
    user: String,
    #[serde(default)]
    user_alternatives: Vec<String>,
    #[serde(default)]
    windows_legacy: Vec<String>,
    #[serde(default)]
    project_alternatives: Vec<String>,
    project_layer: Option<ProjectLayer>,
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
enum ProjectLayer {
    Fallback,
    Override,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Probe {
    Version,
    Vscode,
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
    DevinHttp,
    ServerUrl,
    HttpUrl,
    Remote,
    Oauth,
    PiHttp,
    PiNative,
    PiNativeHttp,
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
#[derive(Clone)]
pub struct Route<'a> {
    pub method: Method,
    pub path: PathBuf,
    pub conflicting_path: Option<PathBuf>,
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

/// Gemini resolves its user settings and guidance relative to the same home.
pub(crate) fn gemini_override(cwd: Option<&Path>, value: Option<&str>) -> Option<PathBuf> {
    let value = value.filter(|s| !s.is_empty())?;
    if Path::new(value).is_absolute() {
        Some(join(Path::new(""), value))
    } else {
        Some(join(cwd?, value))
    }
}

impl Paths<'_> {
    fn gemini_home(&self) -> PathBuf {
        gemini_override(
            Some(self.cwd),
            (self.variable)("GEMINI_CLI_HOME").as_deref(),
        )
        .unwrap_or_else(|| self.home.to_owned())
    }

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

    fn codex_home(&self) -> PathBuf {
        (self.variable)("CODEX_HOME")
            .filter(|s| !s.is_empty())
            .map_or_else(|| self.home.join(".codex"), |value| self.cwd.join(value))
    }

    fn app_data(&self) -> PathBuf {
        let home = self.home;
        match env::consts::OS {
            "windows" => (self.variable)("APPDATA")
                .map_or_else(|| join(home, "AppData/Roaming"), PathBuf::from),
            "macos" => join(home, "Library/Application Support"),
            _ => home.join(".config"),
        }
    }

    fn xdg_agent_home(&self, agent: &str, override_key: &str) -> PathBuf {
        if let Some(dir) = (self.variable)(override_key).filter(|s| !s.is_empty()) {
            return join(self.cwd, &dir);
        }
        let root = (self.variable)("XDG_CONFIG_HOME")
            .filter(|s| !s.is_empty())
            .map_or_else(|| self.home.join(".config"), |dir| join(self.cwd, &dir));
        root.join(agent)
    }

    fn cline_path(&self, settings: bool) -> PathBuf {
        let custom = |key| {
            (self.variable)(key).and_then(|value| {
                let value = value.trim();
                (!value.is_empty()).then(|| join(self.cwd, value))
            })
        };
        let home = custom("CLINE_DIR").unwrap_or_else(|| self.home.join(".cline"));
        let data = custom("CLINE_DATA_DIR");
        if !settings {
            return data.unwrap_or(home);
        }
        custom("CLINE_MCP_SETTINGS_PATH").unwrap_or_else(|| {
            data.unwrap_or_else(|| home.join("data"))
                .join("settings")
                .join("cline_mcp_settings.json")
        })
    }

    fn vscode_home(&self, insiders: bool) -> PathBuf {
        let env = |key| (self.variable)(key).filter(|s| !s.is_empty());
        let cwd = env("VSCODE_CWD").map_or_else(|| self.cwd.to_owned(), |s| join(self.cwd, &s));
        if let Some(portable) = env("VSCODE_PORTABLE") {
            return join(&cwd, &portable).join("user-data");
        }
        let custom = env("VSCODE_APPDATA").or_else(|| {
            if cfg!(target_os = "linux") {
                env("XDG_CONFIG_HOME")
            } else {
                None
            }
        });
        custom
            .map_or_else(|| self.app_data(), |s| join(&cwd, &s))
            .join(if insiders { "Code - Insiders" } else { "Code" })
    }

    fn zed_home(&self) -> PathBuf {
        match env::consts::OS {
            "windows" => join(&self.app_data(), "Zed"),
            "macos" => join(self.home, ".config/zed"),
            _ => (self.variable)("XDG_CONFIG_HOME")
                .filter(|s| !s.is_empty())
                .map_or_else(
                    || join(self.home, ".config/zed"),
                    |xdg| join(self.cwd, &xdg).join("zed"),
                ),
        }
    }

    fn resolve(&self, template: &str, claude_user_config: &str) -> PathBuf {
        let (root, tail) = template.split_once('/').unwrap_or((template, ""));
        let home = self.home;
        let var = self.variable;
        let base = match root {
            "home" => home.into(),
            "app" => self.app_data(),
            "local" => {
                var("LOCALAPPDATA").map_or_else(|| join(home, "AppData/Local"), PathBuf::from)
            }
            "data" if cfg!(any(windows, target_os = "macos")) => self.app_data(),
            "data" => {
                var("XDG_DATA_HOME").map_or_else(|| join(home, ".local/share"), PathBuf::from)
            }
            "zed" => self.zed_home(),
            "devin" if cfg!(windows) => join(&self.app_data(), "devin"),
            "devin" => join(home, ".config/devin"),
            "copilot" => var("COPILOT_HOME")
                .filter(|s| !s.is_empty())
                .map_or_else(|| join(home, ".copilot"), |s| join(self.cwd, &s)),
            "cline" | "clineSettings" => self.cline_path(root == "clineSettings"),
            "vscode" | "vscodeInsiders" => self.vscode_home(root == "vscodeInsiders"),
            "opencode" => self.xdg_agent_home("opencode", "OPENCODE_CONFIG_DIR"),
            "kilo" => self.xdg_agent_home("kilo", "KILO_CONFIG_DIR"),
            "claude" => {
                let base = var("CLAUDE_CONFIG_DIR")
                    .filter(|s| !s.is_empty())
                    .map_or_else(|| home.to_owned(), PathBuf::from);
                return join(&base, claude_user_config);
            }
            "codex" => self.codex_home(),
            "gemini" => self.gemini_home(),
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
    fn project_config_paths(&self, paths: &Paths<'_>, primary: &Path) -> Vec<PathBuf> {
        let mut files: Vec<_> = self
            .project_alternatives
            .iter()
            .map(|name| join(paths.cwd, name))
            .collect();
        if matches!(self.project_layer, Some(ProjectLayer::Override)) {
            files.push(primary.to_owned());
        } else {
            files.insert(0, primary.to_owned());
        }
        files
    }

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

    // Shared-file protection must also consider files hidden by a conflict.
    fn user_config_paths(&self, host: &Host, paths: &Paths<'_>) -> indexmap::IndexSet<PathBuf> {
        std::iter::once(&host.user)
            .chain(&host.user_alternatives)
            .map(|name| paths.resolve(name, &self.claude_user_config))
            .collect()
    }

    fn user_removal_paths(&self, id: &str, paths: &Paths<'_>) -> indexmap::IndexSet<PathBuf> {
        let host = &self.hosts[id];
        let mut files = self.user_config_paths(host, paths);
        if cfg!(windows)
            && !(id == "opencode"
                && (paths.variable)("OPENCODE_CONFIG_DIR").is_some_and(|s| !s.is_empty()))
        {
            files.extend(
                host.windows_legacy
                    .iter()
                    .map(|name| paths.resolve(name, &self.claude_user_config)),
            );
        }
        files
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
        let mut route = Route {
            path,
            conflicting_path: None,
            method,
            key: host.key.as_deref().unwrap_or("mcpServers"),
            format: host.format,
            server_name: host.server_name(scope),
            shape: shape.unwrap_or(if remote { host.remote } else { host.local }),
            http: host.http(profile),
            directory_url: host.directory_url.as_deref(),
        };
        let candidates = if project && !host.project_alternatives.is_empty() {
            host.project_config_paths(paths, &route.path)
        } else if !project && !host.user_alternatives.is_empty() {
            self.user_config_paths(host, paths).into_iter().collect()
        } else {
            return Some(route);
        };
        let layer = host.project_layer.as_ref().filter(|_| project);
        let mut existing = Vec::new();
        for candidate in candidates {
            match std::fs::metadata(&candidate) {
                Ok(_) => {
                    // Copilot selects one file. Devin applies overrides per server.
                    if matches!(layer, Some(ProjectLayer::Fallback)) {
                        route.path = candidate;
                        return Some(route);
                    }
                    if layer.is_some() {
                        let current = Route {
                            path: candidate.clone(),
                            ..route.clone()
                        };
                        if !matches!(config::file::has_entry(&current), Ok(false)) {
                            return Some(current);
                        }
                    }
                    existing.push(candidate);
                }
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                    ) && std::fs::symlink_metadata(&candidate).is_err() => {}
                // Let the normal probe diagnose inaccessible files and dangling links.
                Err(_) => {
                    route.path = candidate;
                    return Some(route);
                }
            }
        }
        if let Some(first) = existing.first() {
            route.path.clone_from(first);
        }
        if layer.is_some() || existing.len() < 2 {
            return Some(route);
        }
        let mut found = None;
        for path in existing {
            let candidate = Route {
                path,
                ..route.clone()
            };
            match config::file::has_entry(&candidate) {
                Ok(false) => continue,
                Err(_) => return Some(candidate),
                Ok(true) if found.is_some() => {
                    route.conflicting_path = Some(candidate.path);
                    break;
                }
                Ok(true) => found = Some(candidate.path),
            }
        }
        if let Some(path) = found {
            route.path = path;
        }
        Some(route)
    }

    /// The route for a scanned host. `pi_native` selects Pi's built-in MCP client.
    fn scanned_route<'a>(
        &self,
        host: &'a Host,
        paths: &Paths<'_>,
        scope: Scope,
        profile: Profile,
        pi_native: bool,
    ) -> Option<Route<'a>> {
        let mut route = self.route(host, paths, scope, profile)?;
        if pi_native {
            route.method = Method::ConfigFile;
            route.shape = match profile {
                Profile::Local => self.pi_native.local,
                Profile::Remote => self.pi_native.remote,
            };
            if scope == Scope::Project {
                route.path = join(paths.cwd, &self.pi_native.project);
            }
        }
        Some(route)
    }

    pub fn detection_paths(&self, host: &Host, paths: &Paths<'_>) -> Vec<PathBuf> {
        // The portable directory is shared. Only a verified launcher identifies the edition.
        if matches!(host.probe, Some(Probe::Vscode))
            && (paths.variable)("VSCODE_PORTABLE").is_some_and(|s| !s.is_empty())
        {
            return vec![];
        }
        host.paths
            .iter()
            .chain(host.windows_paths.iter().filter(|_| cfg!(windows)))
            .map(|path| paths.resolve(path, &self.claude_user_config))
            .collect()
    }

    pub async fn availability(&self, id: &str, paths: &Paths<'_>) -> Option<Available> {
        let host = &self.hosts[id];
        if matches!(host.probe, Some(Probe::Vscode)) {
            if (paths.variable)("VSCODE_PORTABLE").is_some_and(|s| !s.is_empty())
                && !paths.vscode_home(false).parent()?.is_dir()
            {
                return None;
            }
            if self.detection_paths(host, paths).iter().any(|p| p.is_dir()) {
                return Some(Available { command: None });
            }
            // Under WSL even --help can start installing VS Code Server.
            if cfg!(target_os = "linux")
                && ["WSL_DISTRO_NAME", "WSL_INTEROP"]
                    .iter()
                    .any(|key| (paths.variable)(key).is_some_and(|s| !s.is_empty()))
            {
                return None;
            }
            // cmd.exe searches the current directory first. Probe outside the checkout.
            let binary = host.binary.as_deref()?;
            let mut cmd = probe_command(binary);
            let root = if cfg!(windows) {
                (paths.variable)("SystemRoot")
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| r"C:\Windows".into())
            } else {
                "/".into()
            };
            cmd.current_dir(root).arg("--help");
            let help = output(id, "binary", cmd, self.lookup_timeout_ms).await?;
            return (help.status.success()
                && is_vscode_desktop(
                    &String::from_utf8_lossy(&help.stdout),
                    binary == "code-insiders",
                ))
            .then_some(Available { command: None });
        }
        if let Some(binary) = host.binary.as_deref() {
            for name in std::iter::once(binary).chain(host.alternative.as_deref()) {
                if binary_on_path(id, name, self.lookup_timeout_ms).await {
                    if name != binary
                        && let Some(prefix) = &host.alternative_version_prefix
                        && !run(id, name, &["--version"], self.lookup_timeout_ms)
                            .await
                            .is_some_and(|text| text.lines().any(|line| line.starts_with(prefix)))
                    {
                        continue;
                    }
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
        if matches!(id, "cline" | "opencode")
            && self
                .user_config_paths(host, paths)
                .iter()
                .any(|path| path.exists())
        {
            return Some(Available { command: None });
        }
        self.detection_paths(host, paths)
            .iter()
            .any(|p| {
                p.is_dir()
                    && (host.marker_files.is_empty()
                        || host
                            .marker_files
                            .iter()
                            .any(|marker| p.join(marker).exists()))
            })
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

#[derive(Clone)]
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
    cmd: Command,
    timeout_ms: u64,
) -> Option<std::process::Output> {
    probe_output(id, phase, capture_probe(cmd), timeout_ms)
        .await
        .ok()
}

enum ProbeError {
    Timeout,
    Unavailable,
}

async fn capture_probe(mut cmd: Command) -> std::io::Result<std::process::Output> {
    cmd.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use process_wrap::tokio::{ChildWrapper, CommandWrap, JobObject};
        use tokio::io::AsyncReadExt;

        // Only terminate the job if the probe is interrupted. A successful
        // host may start a background helper with independent stdio.
        struct ProbeJob {
            child: Box<dyn ChildWrapper>,
            finished: bool,
        }

        impl Drop for ProbeJob {
            fn drop(&mut self) {
                if !self.finished {
                    let _ = self.child.start_kill();
                }
            }
        }

        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut job = ProbeJob {
            child: CommandWrap::from(cmd).wrap(JobObject).spawn()?,
            finished: false,
        };
        // JobObject.wait() waits for every descendant. Wait for the launcher
        // and both pipes instead, keeping the job alive until all three finish.
        let mut out = job.child.stdout().take().expect("piped probe stdout");
        let mut err = job.child.stderr().take().expect("piped probe stderr");
        let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
        let (status, _, _) = tokio::try_join!(
            job.child.inner_mut().wait(),
            out.read_to_end(&mut stdout),
            err.read_to_end(&mut stderr)
        )?;
        job.finished = true;
        Ok(std::process::Output {
            status,
            stdout,
            stderr,
        })
    }
    #[cfg(not(windows))]
    cmd.kill_on_drop(true).output().await
}

async fn probe_output(
    id: &str,
    phase: &str,
    output: impl Future<Output = std::io::Result<std::process::Output>>,
    timeout_ms: u64,
) -> Result<std::process::Output, ProbeError> {
    let start = std::time::Instant::now();
    trace!("probe:start agent={id} phase={phase}");
    let result = tokio::time::timeout(Duration::from_millis(timeout_ms), output).await;
    let status = match result {
        Err(_) => "timeout",
        Ok(Err(_)) => "error",
        Ok(Ok(_)) => "end",
    };
    let output = result
        .map_err(|_| ProbeError::Timeout)
        .and_then(|output| output.map_err(|_| ProbeError::Unavailable));
    trace!(
        "probe:{status} agent={id} phase={phase} elapsedMs={}{}",
        start.elapsed().as_millis(),
        output
            .as_ref()
            .ok()
            .and_then(|o| o.status.code())
            .map_or_else(String::new, |code| format!(" exitCode={code}"))
    );
    output
}

// The remote launcher has the same version output but omits --user-data-dir.
fn is_vscode_desktop(help: &str, insiders: bool) -> bool {
    static HEADER: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"^Visual Studio Code( - Insiders)? [0-9]+\.[0-9]+\.[0-9]+(-insider)?$")
            .unwrap()
    });
    let mut lines = help.lines();
    let Some(header) = lines.next().and_then(|line| HEADER.captures(line.trim())) else {
        return false;
    };
    header.get(1).is_some() == insiders
        && header.get(2).is_some() == insiders
        && lines.any(|line| line.split_whitespace().next() == Some("--user-data-dir"))
}

async fn binary_on_path(id: &str, name: &str, timeout_ms: u64) -> bool {
    #[cfg(windows)]
    {
        // where.exe only checks paths. Avoid starting a shell and creating
        // a job for every catalog entry before any host command runs.
        let root = env::var_os("SystemRoot")
            .map(PathBuf::from)
            .filter(|root| root.is_absolute())
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        let mut lookup = Command::new(root.join("System32").join("where.exe"));
        lookup.arg(name).stdin(Stdio::null()).kill_on_drop(true);
        probe_output(id, "binary", lookup.output(), timeout_ms)
            .await
            .is_ok_and(|result| result.status.success())
    }
    #[cfg(not(windows))]
    run(id, "which", &[name], timeout_ms).await.is_some()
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

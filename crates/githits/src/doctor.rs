//! Read-only support diagnostics. Auth owns storage inspection and redaction.

use crate::auth::{StorageMode, diagnostics as auth};
use crate::settings::default_accounts_url;
use crate::{Failure, configuration, service_url};
use clap::Args;
use serde::Serialize;
use serde_json::{Value, json};
use std::env;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use time::macros::format_description;
use time::{OffsetDateTime, format_description::FormatItem};

const ENVIRONMENT_ERROR: &str = "Invalid GITHITS_ENV: use prod or dev.";
const ISO_MILLIS: &[FormatItem<'static>] =
    format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");

#[derive(Args)]
#[command(
    about = "Print redacted diagnostics for GitHits runtime, environment, config, and auth storage."
)]
pub(crate) struct DoctorArgs {
    /// Output machine-readable diagnostics.
    #[arg(long)]
    json: bool,
}

impl DoctorArgs {
    pub(crate) async fn run(self) -> ExitCode {
        let report = tokio::task::spawn_blocking(Report::read)
            .await
            .unwrap_or_else(|_| {
                Err(Failure::new(
                    "UNKNOWN",
                    "Could not read the GitHits diagnostics.",
                    false,
                ))
            });
        match report {
            Ok(report) => {
                if self.json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&report).expect("serializable diagnostics")
                    );
                } else {
                    println!("{}", report.text());
                }
                ExitCode::SUCCESS
            }
            Err(error) => {
                if self.json {
                    eprintln!("{}", error.json());
                } else {
                    eprintln!("{error}");
                }
                ExitCode::FAILURE
            }
        }
    }
}

#[derive(Serialize)]
struct Probe {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<ProbeError>,
}

#[derive(Clone, Serialize)]
struct ProbeError {
    message: String,
}

impl Probe {
    fn new(status: &'static str, source: Option<&'static str>) -> Self {
        Self {
            status,
            value: None,
            source,
            error: None,
        }
    }

    fn present(value: impl Serialize, source: Option<&'static str>) -> Self {
        Self {
            value: Some(json!(value)),
            ..Self::new("present", source)
        }
    }

    fn error(status: &'static str, source: &'static str, message: impl Into<String>) -> Self {
        Self {
            error: Some(ProbeError {
                message: message.into(),
            }),
            ..Self::new(status, Some(source))
        }
    }

    fn env(value: Option<&str>) -> Self {
        match value.map(str::trim).filter(|value| !value.is_empty()) {
            Some(value) => Self::present(value, Some("env")),
            None => Self::new("missing", Some("env")),
        }
    }

    fn presence(present: bool) -> Self {
        Self::env(present.then_some("set"))
    }

    fn as_str(&self) -> Option<&str> {
        self.value.as_ref().and_then(Value::as_str)
    }

    fn text(&self) -> String {
        match (self.status, &self.error) {
            ("present", _) => self.as_str().unwrap_or("present").to_owned(),
            ("missing", _) => "unset/missing".into(),
            (status, Some(error)) => format!("{status}: {}", error.message),
            (status, None) => status.into(),
        }
    }

    fn time_text(&self) -> String {
        if let Some(fields) = self.value.as_ref().and_then(Value::as_object) {
            let description = fields
                .iter()
                .map(|(key, value)| format!("{key}={}", value.as_str().unwrap_or("null")))
                .collect::<Vec<_>>()
                .join(", ");
            format!("present ({description})")
        } else {
            self.text()
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    schema_version: u32,
    version: &'static str,
    current_time: String,
    platform: Platform,
    runtime: Runtime,
    environment: Environment,
    services: Services,
    config: Config,
    auth: Auth,
    recommendations: Vec<String>,
}

#[derive(Serialize)]
struct Platform {
    platform: &'static str,
    arch: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Runtime {
    kind: &'static str,
    exec_path: String,
    argv1: Probe,
    argv1_realpath: Probe,
    cwd: String,
    path_githits: Probe,
    npm_exec_path: Probe,
    npm_user_agent: Probe,
    bun_install: Probe,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Environment {
    backend_environment: Probe,
    home: Probe,
    user_profile: Probe,
    xdg_config_home: Probe,
    app_data: Probe,
    auth_storage_override: Probe,
    env_api_token: Probe,
    http_proxy: Probe,
    https_proxy: Probe,
    no_proxy: Probe,
    node_tls_reject_unauthorized: Probe,
    ssl_cert_file: Probe,
    ssl_cert_dir: Probe,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Services {
    mcp_url: ServiceProbe,
    api_url: ServiceProbe,
    accounts_url: ServiceProbe,
    code_navigation_url: ServiceProbe,
}

#[derive(Serialize)]
struct ServiceProbe {
    source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    environment: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<ProbeError>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    app_config_dir: String,
    config_path: String,
    config_file: Probe,
    auth_storage_mode: Probe,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Auth {
    storage_mode: Probe,
    active_file_storage_dir: String,
    files: Vec<AuthFile>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthFile {
    dir: String,
    source: &'static str,
    auth_file: Probe,
    client_file: Probe,
    metadata_file: Probe,
    token: Probe,
    client: Probe,
    metadata: Probe,
    last_clear: Probe,
    #[serde(skip)]
    clear_event: Option<auth::ClearEvent>,
    #[serde(skip)]
    session_seen: Option<OffsetDateTime>,
}

impl Report {
    fn read() -> Result<Self, Failure> {
        let snapshot = auth::read()?;
        let environment = Environment::read(&snapshot);
        let services = Services::read(&environment.backend_environment);
        let active = &snapshot
            .directories
            .first()
            .expect("snapshot has the canonical directory")
            .path;
        let config = Config::read(&snapshot.config, active);
        let auth = Auth {
            storage_mode: storage_mode(&snapshot.config),
            active_file_storage_dir: path(active),
            files: snapshot.directories.iter().map(AuthFile::read).collect(),
        };
        let recommendations = recommendations(&environment, &auth);
        Ok(Self {
            schema_version: 1,
            version: env!("CARGO_PKG_VERSION"),
            current_time: OffsetDateTime::now_utc()
                .format(ISO_MILLIS)
                .expect("UTC clock format"),
            platform: Platform::current(),
            runtime: Runtime::read()?,
            environment,
            services,
            config,
            auth,
            recommendations,
        })
    }

    fn text(&self) -> String {
        let Runtime {
            exec_path,
            argv1,
            argv1_realpath,
            cwd,
            path_githits,
            ..
        } = &self.runtime;
        let mut lines = vec![
            "GitHits Doctor".into(),
            String::new(),
            format!("Version: {}", self.version),
            format!("Current time: {}", self.current_time),
            format!(
                "Platform: {} {}",
                self.platform.platform, self.platform.arch
            ),
            String::new(),
            "Runtime:".into(),
            format!("  Runtime: {}", self.runtime.kind),
            format!("  Executable: {exec_path}"),
            format!("  CLI entrypoint: {}", argv1.text()),
            format!("  CLI entrypoint realpath: {}", argv1_realpath.text()),
            format!("  PATH githits: {}", path_githits.text()),
            format!("  Working directory: {cwd}"),
            String::new(),
            "Environment:".into(),
        ];
        let env = &self.environment;
        for (name, probe) in [
            ("GITHITS_ENV", &env.backend_environment),
            ("HOME", &env.home),
            ("USERPROFILE", &env.user_profile),
            ("XDG_CONFIG_HOME", &env.xdg_config_home),
            ("APPDATA", &env.app_data),
            ("GITHITS_AUTH_STORAGE", &env.auth_storage_override),
            ("GITHITS_API_TOKEN", &env.env_api_token),
            ("HTTP_PROXY", &env.http_proxy),
            ("HTTPS_PROXY", &env.https_proxy),
            ("NO_PROXY", &env.no_proxy),
            (
                "NODE_TLS_REJECT_UNAUTHORIZED",
                &env.node_tls_reject_unauthorized,
            ),
            ("SSL_CERT_FILE", &env.ssl_cert_file),
            ("SSL_CERT_DIR", &env.ssl_cert_dir),
        ] {
            lines.push(format!("  {name}: {}", probe.text()));
        }
        lines.extend([String::new(), "Services:".into()]);
        for (name, probe) in [
            ("MCP URL", &self.services.mcp_url),
            ("API URL", &self.services.api_url),
            ("Accounts URL", &self.services.accounts_url),
            (
                "Code navigation URL (TypeScript)",
                &self.services.code_navigation_url,
            ),
        ] {
            lines.push(format!("  {name}: {}", probe.text()));
        }
        lines.extend([
            String::new(),
            "Config:".into(),
            format!("  App config dir: {}", self.config.app_config_dir),
            format!("  Config file: {}", self.config.config_file.text()),
            format!(
                "  Auth storage mode: {}",
                self.config.auth_storage_mode.text()
            ),
            String::new(),
            "Auth:".into(),
            format!(
                "  Active file storage dir: {}",
                self.auth.active_file_storage_dir
            ),
        ]);
        for file in &self.auth.files {
            let file_probes = [
                ("auth.json", &file.auth_file),
                ("client.json", &file.client_file),
                ("metadata.json", &file.metadata_file),
            ];
            let entries = [
                ("token", &file.token),
                ("client", &file.client),
                ("metadata", &file.metadata),
                ("last clear", &file.last_clear),
            ];
            let legacy = file.source == "legacy";
            if legacy
                && file_probes
                    .iter()
                    .chain(&entries)
                    .all(|(_, probe)| probe.status == "missing")
            {
                continue;
            }
            let kind = if legacy { "Legacy" } else { "Active" };
            lines.push(format!("  {kind} auth dir: {}", file.dir));
            for (name, probe) in file_probes {
                lines.push(format!("    {name}: {}", probe.text()));
            }
            for (name, probe) in entries {
                lines.push(format!("    {name}: {}", probe.time_text()));
            }
        }
        if !self.recommendations.is_empty() {
            lines.extend([String::new(), "Recommendations:".into()]);
            let width = crate::terminal::stdout_width(80);
            lines.extend(
                self.recommendations
                    .iter()
                    .map(|entry| format_recommendation(entry, width)),
            );
        }
        lines.join("\n")
    }
}

impl Platform {
    fn current() -> Self {
        let platform = match env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            other => other,
        };
        let arch = match env::consts::ARCH {
            "x86_64" => "x64",
            "aarch64" => "arm64",
            "x86" => "ia32",
            other => other,
        };
        Self { platform, arch }
    }
}

impl Runtime {
    fn read() -> Result<Self, Failure> {
        let exe = env::current_exe()
            .map_err(|_| configuration("Could not locate the running GitHits executable."))?;
        let cwd = env::current_dir()
            .map_err(|_| configuration("Could not locate the working directory."))?;
        let entry = env::args_os().next().map(PathBuf::from);
        let argv1 = entry.as_deref().map_or_else(
            || Probe::new("missing", None),
            |entry| Probe::present(path(entry), None),
        );
        let argv1_realpath = match &entry {
            // PATH resolved a bare name before startup. A local namesake is unrelated.
            Some(entry) if entry.file_name() == Some(entry.as_os_str()) => {
                Probe::present(path(&exe), Some("runtime"))
            }
            Some(entry) => match entry.canonicalize() {
                Ok(realpath) => Probe::present(path(&realpath), Some("runtime")),
                Err(_) => Probe::error("error", "runtime", "Could not resolve the CLI entrypoint"),
            },
            None => Probe::new("missing", None),
        };
        Ok(Self {
            kind: "rust",
            exec_path: path(&exe),
            argv1,
            argv1_realpath,
            cwd: path(&cwd),
            path_githits: path_executable(),
            npm_exec_path: env_probe("npm_execpath"),
            npm_user_agent: env_probe("npm_config_user_agent"),
            bun_install: env_probe("BUN_INSTALL"),
        })
    }
}

fn path_executable() -> Probe {
    let mut names = vec!["githits".to_owned()];
    if cfg!(windows) {
        let extensions = env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
        for ext in extensions
            .split(';')
            .map(str::trim)
            .filter(|ext| !ext.is_empty())
        {
            names.push(format!("githits{ext}"));
            names.push(format!("githits{}", ext.to_lowercase()));
        }
    }
    let paths = env::var_os("PATH");
    let executable = paths
        .as_deref()
        .into_iter()
        .flat_map(env::split_paths)
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .find(|candidate| candidate.exists());
    executable.map_or_else(
        || Probe::new("missing", Some("env")),
        |candidate| Probe::present(path(&candidate), Some("env")),
    )
}

impl Environment {
    fn read(snapshot: &auth::AuthSnapshot) -> Self {
        let backend_environment = match env::var("GITHITS_ENV").as_deref() {
            Err(env::VarError::NotPresent) => Probe::present("prod", Some("default")),
            Ok(value) if value.trim().is_empty() => Probe::present("prod", Some("default")),
            Ok(value @ ("prod" | "dev")) => Probe::present(value, Some("env")),
            _ => Probe::error("invalid", "env", ENVIRONMENT_ERROR),
        };
        let auth_storage_override = if snapshot.config.source == auth::ModeSource::Environment
            && matches!(snapshot.config.mode, auth::Probe::Invalid(_))
        {
            storage_mode(&snapshot.config)
        } else {
            env_probe("GITHITS_AUTH_STORAGE")
        };
        let ssl_cert_dir = match env::var_os("SSL_CERT_DIR") {
            Some(paths) if env::split_paths(&paths).all(|path| path.as_os_str().is_empty()) => {
                Probe::new("ignored", Some("env"))
            }
            value => Probe::presence(value.is_some()),
        };
        Self {
            backend_environment,
            home: env_probe("HOME"),
            user_profile: env_probe("USERPROFILE"),
            xdg_config_home: env_probe("XDG_CONFIG_HOME"),
            app_data: env_probe("APPDATA"),
            auth_storage_override,
            env_api_token: Probe::presence(snapshot.env_token_present),
            http_proxy: presence_env("HTTP_PROXY", Some("http_proxy")),
            https_proxy: presence_env("HTTPS_PROXY", Some("https_proxy")),
            no_proxy: presence_env("NO_PROXY", Some("no_proxy")),
            node_tls_reject_unauthorized: presence_env("NODE_TLS_REJECT_UNAUTHORIZED", None),
            ssl_cert_file: Probe::presence(env::var_os("SSL_CERT_FILE").is_some()),
            ssl_cert_dir,
        }
    }
}

fn env_probe(name: &str) -> Probe {
    Probe::env(env::var(name).ok().as_deref())
}

fn presence_env(name: &str, fallback: Option<&str>) -> Probe {
    let value = env::var(name)
        .ok()
        .or_else(|| fallback.and_then(|name| env::var(name).ok()));
    Probe::presence(value.is_some_and(|value| !value.trim().is_empty()))
}

impl Services {
    fn read(backend: &Probe) -> Self {
        let dev = backend.as_str() == Some("dev");
        Self {
            mcp_url: ServiceProbe::read("GITHITS_MCP_URL", "https://mcp-dev.githits.com", backend),
            api_url: ServiceProbe::api(backend),
            accounts_url: ServiceProbe::resolve(
                service_url::accounts_override(),
                dev.then_some((default_accounts_url(dev), "dev")),
                backend,
            ),
            code_navigation_url: ServiceProbe::read(
                "GITHITS_CODE_NAV_URL",
                "https://oss-dev.githits.dev",
                backend,
            ),
        }
    }
}

impl ServiceProbe {
    fn read(name: &str, development_url: &str, backend: &Probe) -> Self {
        let configured = env::var(name).ok().map(|value| redact_url(&value, name));
        let default = (backend.as_str() == Some("dev")).then_some((development_url, "dev"));
        Self::resolve(configured, default, backend)
    }

    fn api(backend: &Probe) -> Self {
        let configured = env::var_os(service_url::PUBLIC_API_URL_ENV).map(|value| {
            // The API validator rejects userinfo, queries and fragments. Keep the
            // original spelling of a valid override, as for other service URLs.
            service_url::api_url(&value).map(|_| value.to_string_lossy().into_owned())
        });
        let default = match backend.as_str() {
            Some("dev") => Some((service_url::default_api_url(true), "dev")),
            Some("prod") => Some((service_url::default_api_url(false), "prod")),
            _ => None,
        };
        Self::resolve(configured, default, backend)
    }

    fn resolve(
        configured: Option<Result<String, String>>,
        default: Option<(&str, &'static str)>,
        backend: &Probe,
    ) -> Self {
        if let Some(configured) = configured {
            return match configured {
                Ok(value) => Self {
                    source: "env",
                    value: Some(value),
                    environment: None,
                    error: None,
                },
                Err(message) => Self {
                    source: "env",
                    value: None,
                    environment: None,
                    error: Some(ProbeError { message }),
                },
            };
        }
        Self {
            source: "default",
            value: default.map(|(url, _)| url.into()),
            environment: default.map(|(_, environment)| environment),
            error: backend.error.clone(),
        }
    }

    fn text(&self) -> String {
        let value = self.value.as_deref().unwrap_or_default();
        match (self.source, &self.error, self.environment) {
            ("env", Some(error), _) => error.message.clone(),
            (_, Some(error), _) => format!("invalid environment: {}", error.message),
            ("env", None, _) => format!("overridden: {value}"),
            (_, _, Some("dev")) => format!("default development: {value}"),
            (_, _, Some("prod")) => format!("default production: {value}"),
            _ => "default production".into(),
        }
    }
}

fn redact_url(value: &str, name: &str) -> Result<String, String> {
    let mut url = service_url::parse(value, name)?;
    let has_userinfo = !url.username().is_empty() || url.password().is_some();
    if name == "GITHITS_MCP_URL" && has_userinfo {
        return Err(format!("Invalid {name}: remove userinfo."));
    }
    if has_userinfo || url.query().is_some() || url.fragment().is_some() {
        // A parsed HTTP(S) URL supports userinfo removal. Never display the original on failure.
        url.set_password(None)
            .map_err(|_| service_url::invalid_url(name))?;
        url.set_username("")
            .map_err(|_| service_url::invalid_url(name))?;
        url.set_query(None);
        url.set_fragment(None);
        Ok(url.into())
    } else {
        Ok(value.into())
    }
}

impl Config {
    fn read(config: &auth::StorageConfig, active: &Path) -> Self {
        let source = match config.file_source {
            auth::FileSource::File => "file",
            auth::FileSource::Config => "config",
            auth::FileSource::Legacy => "legacy",
        };
        let file = match config.file {
            auth::Probe::Present(()) => Probe::present(path(&config.path), Some(source)),
            auth::Probe::Invalid(_) => Probe {
                value: Some(json!(path(&config.path))),
                ..Probe::new("invalid", Some(source))
            },
            _ => auth_probe(&config.file, source, |_| Value::Null),
        };
        Self {
            app_config_dir: path(active.parent().expect("auth directory has a config parent")),
            config_path: path(&config.path),
            config_file: file,
            auth_storage_mode: storage_mode(config),
        }
    }
}

fn storage_mode(config: &auth::StorageConfig) -> Probe {
    let source = match config.source {
        auth::ModeSource::Default => "default",
        auth::ModeSource::Environment => "env",
        auth::ModeSource::Config => "config",
        auth::ModeSource::Legacy => "legacy",
    };
    if matches!(config.mode, auth::Probe::Skipped) {
        let message = if source == "legacy" {
            "Legacy macOS config file could not be read"
        } else {
            "Config file could not be read"
        };
        return Probe::error("skipped", source, message);
    }
    auth_probe(&config.mode, source, |mode| {
        json!(match mode {
            StorageMode::File => "file",
            StorageMode::Keychain => "keychain",
        })
    })
}

impl AuthFile {
    fn read(dir: &auth::AuthDirectory) -> Self {
        let source = if dir.legacy { "legacy" } else { "file" };
        let (auth_file, token) = record_probes(
            &dir.path,
            source,
            "auth.json",
            &dir.auth,
            |token| json!({"createdAt": token.created_at.text, "expiresAt": token.expires_at.as_ref().map(|time| &time.text)}),
        );
        let (client_file, client) = record_probes(
            &dir.path,
            source,
            "client.json",
            &dir.client,
            |time| json!({"registeredAt":time.text}),
        );
        let (metadata_file, metadata) = record_probes(
            &dir.path,
            source,
            "metadata.json",
            &dir.metadata,
            |metadata| {
                json!({
                    "createdAt":metadata.token.created_at.text, "expiresAt":metadata.token.expires_at.as_ref().map(|time| &time.text), "updatedAt":metadata.updated_at.text,
                })
            },
        );
        let (_, last_clear) = record_probes(
            &dir.path,
            source,
            "diagnostics.json",
            &dir.diagnostics,
            |clear| json!({"reason":clear.reason, "at":clear.at.text}),
        );
        let clear_event = match &dir.diagnostics.record {
            auth::Probe::Present(clear) => Some(clear.clone()),
            _ => None,
        };
        let session_seen = match &dir.metadata.record {
            auth::Probe::Present(session) => Some(
                session
                    .token
                    .created_at
                    .parsed
                    .max(session.updated_at.parsed),
            ),
            _ => None,
        };
        Self {
            dir: path(&dir.path),
            source,
            auth_file,
            client_file,
            metadata_file,
            token,
            client,
            metadata,
            last_clear,
            clear_event,
            session_seen,
        }
    }
}

fn auth_probe<T>(
    probe: &auth::Probe<T>,
    source: &'static str,
    project: impl FnOnce(&T) -> Value,
) -> Probe {
    match probe {
        auth::Probe::Present(value) => Probe::present(project(value), Some(source)),
        auth::Probe::Missing => Probe::new("missing", Some(source)),
        auth::Probe::Invalid(reason) => Probe::error("invalid", source, reason.message()),
        auth::Probe::Unreadable => Probe::error("unreadable", source, "Permission denied"),
        auth::Probe::Unavailable => Probe::error("error", source, "Could not read the file"),
        auth::Probe::Skipped => Probe::new("skipped", Some(source)),
    }
}

fn record_probes<T>(
    dir: &Path,
    source: &'static str,
    name: &str,
    entry: &auth::AuthFile<T>,
    project: impl FnOnce(&T) -> Value,
) -> (Probe, Probe) {
    let mut file = auth_probe(&entry.file, source, |_| Value::Null);
    if file.status != "missing" {
        file.value = Some(json!(path(&dir.join(name))));
    }
    let mut record = auth_probe(&entry.record, "file", project);
    if record.status == "skipped" {
        record.error = file.error.clone().or_else(|| {
            Some(ProbeError {
                message: format!("{name} could not be read"),
            })
        });
    }
    (file, record)
}

// Doctor authors ASCII prose and timestamps. Keep each backticked command together.
fn format_recommendation(text: &str, width: usize) -> String {
    let mut lines = Vec::new();
    let mut line = String::from("  ");
    let mut in_command = false;
    let words = text.split(|ch| {
        if ch == '`' {
            in_command = !in_command;
        }
        ch == ' ' && !in_command
    });
    for mut word in words {
        if !line.ends_with(' ') {
            if line.len() + 1 + word.len() > width {
                lines.push(line);
                line = "    ".into();
            } else {
                line.push(' ');
            }
        }
        if line.len() + word.len() > width {
            if word.starts_with('`') {
                line.truncate(width.saturating_sub(word.len()));
            } else {
                line.truncate(width - 1);
                while word.len() > width - line.len() {
                    let (part, rest) = word.split_at(width - line.len());
                    lines.push(format!("{line}{part}"));
                    word = rest;
                    line = " ".repeat(4.min(width - 1));
                }
            }
        }
        line.push_str(word);
    }
    lines.push(line);
    lines.join("\n")
}

fn recommendations(environment: &Environment, auth: &Auth) -> Vec<String> {
    let mut recommendations = Vec::new();
    if environment.backend_environment.status == "invalid" {
        recommendations
            .push("Fix GITHITS_ENV before using network commands: use prod or dev.".into());
    }
    for (name, probe) in [
        ("XDG_CONFIG_HOME", &environment.xdg_config_home),
        ("APPDATA", &environment.app_data),
    ] {
        if probe.status == "present" {
            recommendations.push(format!("{name} is set. Compare `githits doctor --json` between the working and failing environments."));
        }
    }
    if let Some(active) = auth.files.first().filter(|file| {
        auth.storage_mode.as_str() == Some("keychain") || file.token.status == "missing"
    }) {
        if let Some(event) = &active.clear_event
            && active
                .session_seen
                .is_none_or(|session| session <= event.at.parsed)
        {
            let reason = serde_json::to_value(event.reason).expect("serializable clear reason");
            let when = format!(
                "(last clear: {} at {})",
                reason.as_str().expect("typed clear reason"),
                event.at.text
            );
            recommendations.push(match event.reason {
                auth::ClearReason::TerminalInvalidRefreshToken => format!("Auth was cleared after the server rejected the refresh credentials {when}. Run `githits login`."),
                auth::ClearReason::TerminalInvalidClient => format!("Auth was cleared after the OAuth client registration was rejected {when}. Run `githits login` to re-register."),
                auth::ClearReason::Logout => format!("Credentials were removed by `githits logout` {when}. Run `githits login` to sign back in."),
            });
        }
        if auth.storage_mode.as_str() == Some("file") {
            if active.client.status == "present" || active.metadata.status == "present" {
                recommendations.push("File auth token is missing but client/session metadata remains. Run `githits login` in this environment.".into());
            }
            if auth
                .files
                .iter()
                .skip(1)
                .any(|file| file.token.status == "present")
            {
                recommendations.push("The active file auth location has no token, but a legacy auth location has one.".into());
            }
        }
    }
    if auth.storage_mode.status == "invalid" {
        recommendations.push("Fix the auth storage configuration before logging in again.".into());
    }
    if environment.env_api_token.status == "present" {
        recommendations.push(
            "GITHITS_API_TOKEN is set and takes precedence over stored OAuth credentials.".into(),
        );
    }
    recommendations
}

fn path(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

use reqwest::{Client, Url};
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::ffi::OsString;
use std::future::Future;
use std::io::{self, IsTerminal, Write, stderr, stdin, stdout};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::{env, fs};
use time::OffsetDateTime;
use time::format_description::{FormatItem, well_known::Rfc3339};
use time::macros::format_description;
use tokio::sync::oneshot;
use tokio::time::{Duration, timeout};

#[cfg(test)]
mod tests;

const REGISTRY: &str = "https://registry.npmjs.org";
const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const REQUEST_TIMEOUT: Duration = Duration::from_secs(1);
const FLUSH_TIMEOUT: Duration = Duration::from_millis(50);
const CHECK_INTERVAL: time::Duration = time::Duration::days(1);
const NPM_UPDATE: &str = "npm i -g githits@latest";
const ISO_MILLIS: &[FormatItem<'static>] =
    format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Cache {
    #[serde(skip_serializing_if = "Option::is_none")]
    checked_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    current_version_status: Option<InstalledRelease>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstalledRelease {
    version: String,
    checked_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    deprecated_reason: Option<String>,
}

impl Cache {
    fn load(path: &Path) -> Self {
        fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .map(|value| Self::decode(&value))
            .unwrap_or_default()
    }

    fn decode(value: &Value) -> Self {
        let latest = value["checkedAt"]
            .as_str()
            .zip(value["latestVersion"].as_str());
        let installed = &value["currentVersionStatus"];
        let current_version_status = installed["version"]
            .as_str()
            .zip(installed["checkedAt"].as_str())
            .map(|(version, checked_at)| InstalledRelease {
                version: version.into(),
                checked_at: checked_at.into(),
                deprecated_reason: installed["deprecatedReason"]
                    .as_str()
                    .and_then(deprecation_reason),
            });
        Self {
            checked_at: latest.map(|(checked_at, _)| checked_at.into()),
            latest_version: latest.map(|(_, version)| version.into()),
            current_version_status,
        }
    }

    fn required_notice(&self, current: &str, update_command: &str, json: bool) -> Option<String> {
        let installed = self.current_version_status.as_ref()?;
        let reason = installed.deprecated_reason.as_deref()?;
        if installed.version != current {
            return None;
        }
        let latest = self
            .latest_version
            .as_deref()
            .filter(|value| npm_version(value).is_some());
        if json {
            let mut details = json!({"currentVersion": current});
            if let Some(latest) = latest {
                details["latestKnownVersion"] = json!(latest);
            }
            details["updateCommand"] = json!(update_command);
            details["reason"] = json!(reason);
            return Some(
                json!({
                    "error": format!("Update required: {reason}"),
                    "code": "UPDATE_REQUIRED", "retryable": false, "details": details
                })
                .to_string(),
            );
        }
        let latest = latest.map_or_else(String::new, |version| {
            format!("\nLatest known version: {version}")
        });
        Some(format!(
            "Update required: {reason}\n\nInstalled githits {current} is no longer supported.{latest}\nUpdate with:\n  {update_command}"
        ))
    }

    fn advisory_notice(&self, current: &str) -> Option<String> {
        let latest = self.latest_version.as_deref()?;
        if npm_version(latest)?
            .cmp_precedence(&npm_version(current)?)
            .is_gt()
        {
            Some(format!(
                "Update available: githits {current} -> {latest}\nRun: {NPM_UPDATE}"
            ))
        } else {
            None
        }
    }

    fn save(&self, path: &Path) -> io::Result<()> {
        let dir = path.parent().expect("cache file has a config directory");
        let mut directory = fs::DirBuilder::new();
        directory.recursive(true);
        let mut temporary = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
            directory.mode(0o700);
            let mode = fs::metadata(path)
                .map(|metadata| metadata.permissions().mode())
                .unwrap_or(0o600);
            temporary.permissions(fs::Permissions::from_mode(mode));
        }
        directory.create(dir)?;
        let mut temporary = temporary.prefix(".githits-update-").tempfile_in(dir)?;
        serde_json::to_writer_pretty(temporary.as_file_mut(), self).map_err(io::Error::other)?;
        writeln!(temporary)?;
        temporary.flush()?;
        temporary.persist(path).map_err(|error| error.error)?;
        Ok(())
    }
}

fn cache_path() -> Option<PathBuf> {
    env::var_os("XDG_CONFIG_HOME")
        .map(|value| value.to_string_lossy().trim().to_owned())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|directory| directory.join(".config")))
        .map(|directory| directory.join("githits/update-check.json"))
}

fn npm_version(value: &str) -> Option<Version> {
    Version::parse(value.trim().strip_prefix('v').unwrap_or(value.trim())).ok()
}

fn deprecation_reason(value: &str) -> Option<String> {
    let no_controls: String = value
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    let reason = no_controls
        .split(|ch: char| ch.is_whitespace() || ch == '\u{feff}')
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut width = 0;
    let end = reason.char_indices().find_map(|(index, ch)| {
        width += ch.len_utf16();
        (width > 200).then_some(index)
    });
    let reason = reason[..end.unwrap_or(reason.len())].trim_end();
    (!reason.is_empty()).then(|| reason.to_owned())
}

fn stale(checked_at: Option<&str>, now: OffsetDateTime) -> bool {
    checked_at
        .and_then(|value| OffsetDateTime::parse(value, &Rfc3339).ok())
        .is_none_or(|value| now - value >= CHECK_INTERVAL)
}

fn timestamp(now: OffsetDateTime) -> String {
    now.format(ISO_MILLIS)
        .expect("UTC timestamp fits npm cache format")
}

async fn get_json(client: &Client, registry: &Url, endpoint: &str) -> Option<Value> {
    let response = client
        .get(registry.join(endpoint).ok()?)
        .send()
        .await
        .ok()?;
    if response.status().is_success() {
        response.json().await.ok()
    } else {
        None
    }
}

async fn refresh(
    mut cache: Cache,
    path: &Path,
    registry: &Url,
    current: &str,
    installed_checked: Option<oneshot::Sender<()>>,
    make_client: impl FnOnce() -> Option<Client>,
    now: impl Fn() -> OffsetDateTime,
) -> Option<String> {
    let advisory = installed_checked.is_some();
    let check_time = now();
    let installed = cache
        .current_version_status
        .as_ref()
        .filter(|status| status.version == current);
    let status_due = stale(
        installed.map(|status| status.checked_at.as_str()),
        check_time,
    );
    let latest_due = advisory && stale(cache.checked_at.as_deref(), check_time);
    if !status_due && !latest_due {
        return advisory.then(|| cache.advisory_notice(current)).flatten();
    }
    let client = make_client();
    if status_due {
        let previous = cache.current_version_status.take();
        if let Some(client) = client.as_ref()
            && let Some(data) = get_json(client, registry, &format!("/githits/{current}")).await
            && (data.is_object() || data.is_array())
        {
            cache.current_version_status = Some(InstalledRelease {
                version: current.into(),
                checked_at: timestamp(now()),
                deprecated_reason: data["deprecated"].as_str().and_then(deprecation_reason),
            });
        } else {
            cache.current_version_status =
                previous.clone().filter(|status| status.version == current);
        }
        if cache.current_version_status != previous {
            let _ = cache.save(path);
        }
    }
    if let Some(checked) = installed_checked {
        let _ = checked.send(());
    }
    if let Some(client) = client.as_ref()
        && latest_due
        && let Some(data) = get_json(client, registry, "/-/package/githits/dist-tags").await
        && let Some(latest) = data["latest"]
            .as_str()
            .filter(|value| npm_version(value).is_some())
    {
        cache.latest_version = Some(latest.into());
        cache.checked_at = Some(timestamp(now()));
        let _ = cache.save(path);
    }
    advisory.then(|| cache.advisory_notice(current)).flatten()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Check {
    Disabled,
    Required,
    Advisory,
}

fn policy(
    args: &[OsString],
    read: impl Fn(&str) -> Option<String>,
    terminal: (bool, bool, bool),
) -> Check {
    let contains = |flag: &str| args.iter().any(|arg| arg == flag);
    let help_or_version = args.is_empty()
        || args[0] == "help"
        || ["--help", "-h", "--version", "-V"]
            .into_iter()
            .any(contains);
    let lifecycle = read("npm_lifecycle_event");
    let user_agent = read("npm_config_user_agent").unwrap_or_default();
    let ephemeral = matches!(lifecycle.as_deref(), Some("npx" | "bunx"))
        || (read("npm_command").as_deref() == Some("exec")
            && (user_agent.starts_with("npm/") || user_agent.starts_with("bun/")));
    if help_or_version || ephemeral {
        return Check::Disabled;
    }
    let (stdin_tty, stdout_tty, stderr_tty) = terminal;
    let mcp_stdio = args
        .iter()
        .find(|arg| !arg.to_string_lossy().starts_with('-'))
        .is_some_and(|arg| arg == "mcp")
        && (contains("start") || !stdin_tty || !stdout_tty);
    let set = |key| read(key).is_some_and(|value| !value.is_empty());
    if stderr_tty
        && !contains("--json")
        && !mcp_stdio
        && !set("CI")
        && !set("GITHITS_DISABLE_UPDATE_CHECK")
    {
        Check::Advisory
    } else {
        Check::Required
    }
}

fn update_command(user_agent: &str, exec_path: &str) -> &'static str {
    let signals = format!("{user_agent} {exec_path}").to_lowercase();
    if signals.contains("pnpm") {
        "pnpm add -g githits@latest"
    } else if signals.contains("yarn") {
        "yarn global add githits@latest"
    } else if signals.contains("bun") {
        "bun add -g githits@latest"
    } else {
        NPM_UPDATE
    }
}

pub(crate) async fn run(args: &[OsString], action: impl Future<Output = ExitCode>) -> ExitCode {
    // Standalone builds have no npm release or shared deprecation state.
    if crate::PREVIEW_VERSION.is_some() {
        return action.await;
    }
    let checked = policy(
        args,
        |name| env::var_os(name).map(|value| value.to_string_lossy().into_owned()),
        (
            stdin().is_terminal(),
            stdout().is_terminal(),
            stderr().is_terminal(),
        ),
    );
    if checked == Check::Disabled {
        return action.await;
    }
    let Some(path) = cache_path() else {
        return action.await;
    };
    let cache = Cache::load(&path);
    let command = update_command(
        &env::var("npm_config_user_agent").unwrap_or_default(),
        &env::var("npm_execpath").unwrap_or_default(),
    );
    let json = args.iter().any(|arg| arg == "--json");
    if let Some(notice) = cache.required_notice(CURRENT_VERSION, command, json) {
        eprintln!("{notice}");
        return ExitCode::FAILURE;
    }

    let registry = Url::parse(REGISTRY).expect("npm registry URL");
    let (installed_checked, installed_ready) = if checked == Check::Advisory {
        let (sender, receiver) = oneshot::channel();
        (Some(sender), Some(receiver))
    } else {
        (None, None)
    };
    let pending = tokio::spawn(async move {
        refresh(
            cache,
            &path,
            &registry,
            CURRENT_VERSION,
            installed_checked,
            || {
                crate::proxy::client_builder()
                    .ok()?
                    .timeout(REQUEST_TIMEOUT)
                    .build()
                    .ok()
            },
            OffsetDateTime::now_utc,
        )
        .await
    });
    let exit = action.await;
    if let Some(notice) = flush(installed_ready, pending).await {
        eprintln!("{notice}");
    }
    exit
}

async fn flush(
    installed_ready: Option<oneshot::Receiver<()>>,
    mut pending: tokio::task::JoinHandle<Option<String>>,
) -> Option<String> {
    if let Some(installed_ready) = installed_ready {
        let _ = timeout(FLUSH_TIMEOUT, installed_ready).await;
    }
    match timeout(FLUSH_TIMEOUT, &mut pending).await {
        Ok(result) => result.ok().flatten(),
        Err(_) => {
            pending.abort();
            None
        }
    }
}

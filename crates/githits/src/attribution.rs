use crate::{Failure, configuration};
use githits_tools::{ApiClient, ClientAttribution};
use sha2::{Digest, Sha256};
use std::{env, sync::LazyLock};
use uuid::Uuid;

// Keep the local TypeScript client's precedence. The explicit override is
// validated separately and preserved, while inferred identities are hashed.
const SESSION_ENV: &[&str] = &[
    "CLAUDE_CODE_SESSION_ID",
    "TERM_SESSION_ID",
    "ITERM_SESSION_ID",
    "WEZTERM_PANE",
    "KITTY_PID",
    "ALACRITTY_SOCKET",
    "WT_SESSION",
    "VSCODE_PID",
    "SUPERSET_PANE_ID",
    "SUPERSET_WORKSPACE_ID",
    "STARSHIP_SESSION_KEY",
    "SSH_CONNECTION",
];
const AGENT_ENV: &[(&str, &str)] = &[
    ("OPENCODE", "opencode"),
    ("CLAUDECODE", "claude-code"),
    ("CURSOR_TRACE_ID", "cursor"),
    ("WINDSURF_CONFIG_DIR", "windsurf"),
    ("ZED_TERM", "zed"),
    ("VSCODE_PID", "vscode"),
];
const INVALID_SESSION: &str = "Invalid GITHITS_SESSION_ID: expected [A-Za-z0-9_-]{1,64}.";

static LOCAL_SESSION: LazyLock<Result<String, &'static str>> =
    LazyLock::new(|| resolve_session(read_env, parent_id, || Uuid::new_v4().to_string()));

tokio::task_local! {
    pub(crate) static MCP_AGENT: Option<String>;
}

pub(crate) fn session_id() -> Result<&'static str, Failure> {
    LOCAL_SESSION
        .as_ref()
        .map(String::as_str)
        .map_err(|message| configuration(message))
}

pub(crate) fn validate_session_override() -> Result<(), Failure> {
    explicit_session(read_env("GITHITS_SESSION_ID"))
        .map(|_| ())
        .map_err(configuration)
}

pub(crate) fn attach(client: ApiClient) -> Result<ApiClient, Failure> {
    let (client_name, agent) = match MCP_AGENT.try_with(Clone::clone) {
        Ok(agent) => ("githits-cli/mcp", agent),
        Err(_) => ("githits-cli", None),
    };
    let agent = agent
        .or_else(|| env_agent(read_env))
        .and_then(sanitize_agent);
    client
        .with_attribution(ClientAttribution {
            client_name,
            client_version: env!("CARGO_PKG_VERSION"),
            session_id: session_id()?,
            agent: agent.as_deref(),
        })
        .map_err(|_| configuration("Invalid GitHits client attribution."))
}

pub(crate) fn agent_identity(name: &str, version: &str) -> Option<String> {
    let name = trim(name);
    let version = trim(version);
    if name.is_empty() {
        None
    } else if version.is_empty() {
        Some(name.to_owned())
    } else {
        Some(format!("{name}/{version}"))
    }
}

fn read_env(key: &str) -> Option<String> {
    env::var_os(key).map(|value| value.to_string_lossy().into_owned())
}

// Match JavaScript trim for the values that are hashed or sent over the wire.
fn trim(value: &str) -> &str {
    value.trim_matches(|ch: char| ch == '\u{feff}' || (ch.is_whitespace() && ch != '\u{0085}'))
}

fn resolve_session(
    read: impl Fn(&str) -> Option<String>,
    parent: impl FnOnce() -> u32,
    random_id: impl FnOnce() -> String,
) -> Result<String, &'static str> {
    if let Some(value) = explicit_session(read("GITHITS_SESSION_ID"))? {
        return Ok(value);
    }

    let raw = SESSION_ENV
        .iter()
        .filter_map(|key| read(key))
        .find_map(|value| {
            let value = trim(&value);
            (!value.is_empty()).then(|| value.to_owned())
        })
        .unwrap_or_else(|| {
            let parent = parent();
            if parent == 0 {
                random_id()
            } else {
                parent.to_string()
            }
        });
    let digest = Sha256::digest(raw.as_bytes());
    let prefix = u64::from_be_bytes(*digest.first_chunk().expect("SHA-256 prefix"));
    Ok(format!("{prefix:016x}"))
}

fn explicit_session(value: Option<String>) -> Result<Option<String>, &'static str> {
    if value.as_ref().is_some_and(|value| {
        !(1..=64).contains(&value.len())
            || !value
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'_' | b'-'))
    }) {
        Err(INVALID_SESSION)
    } else {
        Ok(value)
    }
}

fn env_agent(read: impl Fn(&str) -> Option<String>) -> Option<String> {
    if let Some(value) = read("GITHITS_AGENT") {
        let value = trim(&value);
        if !value.is_empty() {
            return match value.split_once('/') {
                Some(("", _)) => None,
                Some((name, "")) => Some(name.to_owned()),
                _ => Some(value.to_owned()),
            };
        }
    }
    AGENT_ENV
        .iter()
        .find(|(key, _)| read(key).is_some_and(|value| !trim(&value).is_empty()))
        .map(|(_, agent)| (*agent).to_owned())
}

fn sanitize_agent(value: String) -> Option<String> {
    let cleaned: String = value.chars().filter(|ch| !ch.is_control()).collect();
    let value = trim(&cleaned);
    (!value.is_empty() && value.len() <= 256).then(|| value.to_owned())
}

#[cfg(unix)]
fn parent_id() -> u32 {
    std::os::unix::process::parent_id()
}

#[cfg(windows)]
fn parent_id() -> u32 {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let pid = Pid::from_u32(std::process::id());
    let Ok(mut system) = System::new() else {
        return 0;
    };
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing(),
    );
    system
        .process(pid)
        .and_then(|process| process.parent())
        .map_or(0, Pid::as_u32)
}

#[cfg(not(any(unix, windows)))]
fn parent_id() -> u32 {
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_resolution_matches_typescript_precedence_and_hashes() {
        fn session(pairs: &[(&str, &str)], parent: u32) -> Result<String, &'static str> {
            resolve_session(
                |key| {
                    pairs
                        .iter()
                        .find(|(name, _)| *name == key)
                        .map(|(_, value)| (*value).to_owned())
                },
                || parent,
                || "local-random-id".to_owned(),
            )
        }
        let terminal = ("TERM_SESSION_ID", "terminal-fixture");
        let conversation = ("CLAUDE_CODE_SESSION_ID", "\u{feff} claude-fixture \n");
        assert_eq!(
            session(&[terminal, conversation], 42).unwrap(),
            "39f4cddb0617cfd6"
        );
        assert_eq!(
            session(&[("CLAUDE_CODE_SESSION_ID", " \t "), terminal], 42).unwrap(),
            "98dc287053033ff6"
        );
        assert_eq!(session(&[], 42).unwrap(), "73475cb40a568e8d");
        assert_eq!(session(&[], 0).unwrap(), "29d88c5b86ff486f");
        assert_eq!(
            session(
                &[
                    conversation,
                    terminal,
                    ("GITHITS_SESSION_ID", "explicit_fixture-1")
                ],
                42
            )
            .unwrap(),
            "explicit_fixture-1"
        );
        for invalid in [
            "",
            " fixture",
            "fixture/session",
            "fixture\n",
            &"x".repeat(65),
        ] {
            assert_eq!(
                session(&[("GITHITS_SESSION_ID", invalid), conversation], 42),
                Err(INVALID_SESSION)
            );
        }
    }

    #[test]
    fn agent_attribution_selects_and_sanitizes_identity() {
        assert_eq!(
            agent_identity(" local-agent ", " 1.0 ").as_deref(),
            Some("local-agent/1.0")
        );
        assert_eq!(
            agent_identity("local-agent", "  ").as_deref(),
            Some("local-agent")
        );
        assert_eq!(agent_identity("  ", "1.0"), None);
        assert_eq!(
            sanitize_agent("\u{7f} local\u{009f}-agent\n ".into()).as_deref(),
            Some("local-agent")
        );
        assert_eq!(sanitize_agent("é".repeat(129)), None);
        assert_eq!(
            env_agent(|key| match key {
                "GITHITS_AGENT" => Some(" explicit/2 ".to_owned()),
                "CLAUDECODE" => Some("1".to_owned()),
                _ => None,
            })
            .as_deref(),
            Some("explicit/2")
        );
    }
}

use crate::{Failure, configuration};
use githits_tools::{ApiClient, ClientAttribution};
use sha2::{Digest, Sha256};
use std::{env, sync::LazyLock};
use uuid::Uuid;

// Keep the local TypeScript client's precedence. The explicit override is
// validated separately and preserved, while inferred identities are hashed.
const SESSION_ENV: &[&str] = &[
    "TERM_SESSION_ID",
    "ITERM_SESSION_ID",
    "WEZTERM_PANE",
    "WT_SESSION",
    "SUPERSET_PANE_ID",
    "KITTY_PID",
    "ALACRITTY_SOCKET",
    "VSCODE_PID",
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

static LOCAL_SESSION: LazyLock<Result<String, &'static str>> = LazyLock::new(|| {
    resolve_session(read_env, terminal_session, parent_id, || {
        Uuid::new_v4().to_string()
    })
});

tokio::task_local! {
    pub(crate) static MCP_AGENT: Option<String>;
}

fn session_id() -> Result<&'static str, Failure> {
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
    terminal: impl FnOnce() -> Option<String>,
    parent: impl FnOnce() -> u32,
    random_id: impl FnOnce() -> String,
) -> Result<String, &'static str> {
    if let Some(value) = explicit_session(read("GITHITS_SESSION_ID"))? {
        return Ok(value);
    }

    let marker = |key| {
        read(key).and_then(|value| {
            let value = trim(&value);
            (!value.is_empty()).then(|| value.to_owned())
        })
    };
    let raw = marker("CLAUDE_CODE_SESSION_ID")
        .or_else(|| marker("CODEX_THREAD_ID").map(|thread| format!("codex:{thread}")))
        .or_else(terminal)
        .or_else(|| SESSION_ENV.iter().find_map(|key| marker(key)))
        .unwrap_or_else(|| {
            let parent = parent();
            if parent == 0 {
                random_id()
            } else {
                // Only skip our immediate npm launcher. Descendants inherit the
                // same environment but have a different direct parent.
                read("GITHITS_LAUNCHER_PIDS")
                    .and_then(|pair| {
                        let (launcher, caller) = pair.split_once(',')?;
                        if launcher.parse::<u32>().ok()? != parent {
                            return None;
                        }
                        caller.parse::<u32>().ok().filter(|pid| *pid != 0)
                    })
                    .unwrap_or(parent)
                    .to_string()
            }
        });
    let digest = Sha256::digest(raw.as_bytes());
    let prefix = u64::from_be_bytes(*digest.first_chunk().expect("SHA-256 prefix"));
    Ok(format!("{prefix:016x}"))
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
struct ProcessTerminal {
    parent: u32,
    terminal: Option<String>,
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn terminal_session() -> Option<String> {
    let current = process_terminal(std::process::id())?;
    // Gemini gives shell commands a private PTY or detaches them from its terminal.
    if env::var("GEMINI_CLI_IN_SHELL").as_deref() == Ok("1") {
        return outer_terminal(current, process_terminal);
    }
    current.terminal
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn outer_terminal(
    current: ProcessTerminal,
    probe: impl Fn(u32) -> Option<ProcessTerminal>,
) -> Option<String> {
    let mut parent = current.parent;
    while parent > 1 {
        let ancestor = probe(parent)?;
        if ancestor.terminal != current.terminal {
            return ancestor.terminal;
        }
        parent = ancestor.parent;
    }
    None
}

#[cfg(target_os = "linux")]
fn process_terminal(pid: u32) -> Option<ProcessTerminal> {
    linux_process_terminal(&std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?)
}

#[cfg(any(target_os = "linux", test))]
fn linux_process_terminal(stat: &str) -> Option<ProcessTerminal> {
    // The executable name can itself contain a closing parenthesis.
    let (_, fields) = stat.rsplit_once(')')?;
    let mut fields = fields.split_ascii_whitespace().skip(1);
    let parent = fields.next()?.parse().ok()?;
    fields.next()?;
    let session = fields.next()?.parse::<u32>().ok()?;
    let tty = fields.next()?.parse::<i32>().ok()?;
    let terminal = (session != 0 && tty != 0).then(|| format!("terminal:linux:{session}:{tty}"));
    Some(ProcessTerminal { parent, terminal })
}

#[cfg(target_os = "macos")]
fn process_terminal(pid: u32) -> Option<ProcessTerminal> {
    use std::os::unix::fs::MetadataExt;
    use std::process::{Command, Stdio};

    let output = Command::new("/bin/ps")
        .args(["-o", "ppid=", "-o", "tty=", "-p", &pid.to_string()])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_macos_process_terminal(std::str::from_utf8(&output.stdout).ok()?, |tty| {
        std::fs::metadata(format!("/dev/{tty}"))
            .ok()
            .map(|metadata| metadata.ino())
    })
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_process_terminal(
    output: &str,
    inode: impl FnOnce(&str) -> Option<u64>,
) -> Option<ProcessTerminal> {
    let mut fields = output.split_ascii_whitespace();
    let parent = fields.next()?.parse().ok()?;
    let tty = fields.next()?;
    let terminal = if tty
        .strip_prefix("ttys")
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|c| c.is_ascii_digit()))
    {
        Some(format!("terminal:darwin:{tty}:{}", inode(tty)?))
    } else {
        None
    };
    Some(ProcessTerminal { parent, terminal })
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn terminal_session() -> Option<String> {
    None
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
        fn session(
            pairs: &[(&str, &str)],
            terminal: Option<&str>,
            parent: u32,
        ) -> Result<String, &'static str> {
            resolve_session(
                |key| {
                    pairs
                        .iter()
                        .find(|(name, _)| *name == key)
                        .map(|(_, value)| (*value).to_owned())
                },
                || terminal.map(str::to_owned),
                || parent,
                || "local-random-id".to_owned(),
            )
        }
        let terminal = ("TERM_SESSION_ID", "terminal-fixture");
        let conversation = ("CLAUDE_CODE_SESSION_ID", "\u{feff} claude-fixture \n");
        let codex = ("CODEX_THREAD_ID", " thread-fixture ");
        assert_eq!(
            session(&[terminal, conversation, codex], Some("local-pty"), 42).unwrap(),
            "39f4cddb0617cfd6"
        );
        assert_eq!(
            session(&[terminal, codex], Some("local-pty"), 42).unwrap(),
            "7550eda45179162b"
        );
        assert_eq!(
            session(&[("CLAUDE_CODE_SESSION_ID", " \t "), terminal], None, 42).unwrap(),
            "98dc287053033ff6"
        );
        for (raw, expected) in [
            ("terminal:linux:42:34816", "9a8a5a2acb2a3ac7"),
            ("terminal:darwin:ttys089:15963", "e4b4541f108b4773"),
        ] {
            assert_eq!(
                session(&[("ITERM_SESSION_ID", "inherited")], Some(raw), 42).unwrap(),
                expected
            );
        }
        let launcher = ("GITHITS_LAUNCHER_PIDS", "77,42");
        assert_eq!(session(&[launcher], None, 77), session(&[], None, 42));
        assert_eq!(session(&[launcher], None, 88), session(&[], None, 88));
        assert_eq!(
            session(&[launcher], Some("pty"), 77),
            session(&[], Some("pty"), 42)
        );
        for value in ["77", "77,0", "77,1,2", "77,abc", "0,42"] {
            assert_eq!(
                session(&[("GITHITS_LAUNCHER_PIDS", value)], None, 77),
                session(&[], None, 77)
            );
        }
        assert_eq!(session(&[], None, 42).unwrap(), "73475cb40a568e8d");
        assert_eq!(session(&[], None, 0).unwrap(), "29d88c5b86ff486f");
        assert_eq!(
            session(
                &[
                    conversation,
                    terminal,
                    ("GITHITS_SESSION_ID", "explicit_fixture-1")
                ],
                Some("local-pty"),
                42,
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
                session(&[("GITHITS_SESSION_ID", invalid), conversation], None, 42),
                Err(INVALID_SESSION)
            );
        }
    }

    #[test]
    fn linux_terminal_session_requires_a_controlling_terminal() {
        let process = linux_process_terminal("52 (name ) with parens) S 51 9 42 34816 51").unwrap();
        assert_eq!(process.parent, 51);
        assert_eq!(process.terminal.as_deref(), Some("terminal:linux:42:34816"));
        for unusable in [
            "52 (node) S 51 9 42 0 51",
            "52 (partially read",
            "52 (node) S 51",
        ] {
            assert!(
                linux_process_terminal(unusable)
                    .and_then(|process| process.terminal)
                    .is_none()
            );
        }
    }

    #[test]
    fn macos_ps_uses_parent_tty_and_exact_inode() {
        let process = parse_macos_process_terminal("  1234 ttys007  \n", |tty| {
            assert_eq!(tty, "ttys007");
            Some(9_007_199_254_740_993)
        })
        .unwrap();
        assert_eq!(process.parent, 1234);
        assert_eq!(
            process.terminal.as_deref(),
            Some("terminal:darwin:ttys007:9007199254740993")
        );
        let reused = parse_macos_process_terminal("1234 ttys007", |_| Some(6)).unwrap();
        assert_eq!(
            reused.terminal.as_deref(),
            Some("terminal:darwin:ttys007:6")
        );
    }

    #[test]
    fn macos_ps_does_not_read_an_inode_without_a_valid_pty() {
        for tty in ["??", "console", "ttys", "ttys12x"] {
            let process = parse_macos_process_terminal(&format!("1 {tty}"), |_| {
                panic!("unexpected inode lookup")
            })
            .unwrap();
            assert_eq!(process.parent, 1);
            assert!(process.terminal.is_none());
        }
        for output in ["", "123", "parent ttys001"] {
            assert!(
                parse_macos_process_terminal(output, |_| panic!("unexpected inode lookup"))
                    .is_none()
            );
        }
        assert!(parse_macos_process_terminal("1234 ttys007", |_| None).is_none());
    }

    #[test]
    fn gemini_shell_uses_the_hosts_terminal() {
        for terminal in [Some("private-pty"), None] {
            for outer in [Some("gemini-host-pty"), None] {
                let current = ProcessTerminal {
                    parent: 4,
                    terminal: terminal.map(str::to_owned),
                };
                assert_eq!(
                    outer_terminal(current, |pid| match pid {
                        4 => Some(ProcessTerminal {
                            parent: 3,
                            terminal: terminal.map(str::to_owned),
                        }),
                        3 => Some(ProcessTerminal {
                            parent: 2,
                            terminal: outer.map(str::to_owned),
                        }),
                        _ => None,
                    })
                    .as_deref(),
                    outer
                );
            }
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

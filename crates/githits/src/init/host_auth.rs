//! Guided setup checks selected hosted connections. These commands use the
//! agent's own session and never access GitHits CLI credentials.
mod interactive;
mod status;
#[cfg(test)]
mod tests;

use super::{
    Catalog, Host, Paths, Scope, executor, install::Install, report::Terminal, status::Scan,
    terminal::Selection,
};
use indexmap::IndexMap;
use interactive::Interrupts;
use regex::Regex;
use status::Status;
use std::path::PathBuf;
use std::sync::LazyLock;
use tokio::process::Command;

#[derive(Default)]
pub(super) struct Hosted<'a> {
    pub remaining: IndexMap<&'a str, &'a Host>,
    pub authenticated: Vec<&'a str>,
    pub cancelled: bool,
    pub claude_login: Option<String>,
    /// Sign-in step for Pi's built-in MCP client.
    pub pi_sign_in: Option<String>,
    /// Hosts whose plugin owns sign-in.
    pub plugins: Vec<&'a str>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Prompt {
    SignIn,
    Run,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Choice {
    Yes,
    Skip,
    Cancel,
}

#[derive(Clone, Copy, PartialEq)]
enum Family {
    Claude,
    Codex,
    Named,
}

impl Family {
    fn for_host(id: &str, scope: Scope, managed: impl FnOnce() -> bool) -> Option<Self> {
        match id {
            "claude-code" if scope == Scope::User && !managed() => Some(Self::Claude),
            "codex-cli" => Some(Self::Codex),
            "kilo-code" | "opencode" => Some(Self::Named),
            _ => None,
        }
    }

    fn login(self) -> &'static [&'static str] {
        match self {
            Self::Named => &["mcp", "auth", "GitHits"],
            _ => &["mcp", "login", "githits"],
        }
    }

    fn supported(self, help: &str) -> bool {
        // Older versions can treat "list" as a server to authenticate.
        static LIST: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?m)^\s*(?:kilo|opencode) mcp auth (?:list|ls)\b").unwrap()
        });
        static AUTH: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?m)^\s*(?:kilo|opencode) mcp auth\s+\[name\]").unwrap());
        let advertises = |word| {
            help.lines()
                .any(|l| l.split_whitespace().next() == Some(word))
        };
        match self {
            Self::Named => LIST.is_match(help) && AUTH.is_match(help),
            Self::Claude => advertises("login"),
            Self::Codex => advertises("login") && advertises("list"),
        }
    }
}

fn managed_claude() -> bool {
    #[cfg(target_os = "macos")]
    let path = std::path::Path::new("/Library/Application Support/ClaudeCode/managed-mcp.json");
    #[cfg(windows)]
    let path = PathBuf::from(
        std::env::var_os("ProgramFiles").unwrap_or_else(|| r"C:\Program Files".into()),
    )
    .join("ClaudeCode/managed-mcp.json");
    #[cfg(not(any(windows, target_os = "macos")))]
    let path = std::path::Path::new("/etc/claude-code/managed-mcp.json");
    path.try_exists().unwrap_or(true)
}

struct Context {
    cwd: PathBuf,
    temporary: bool,
    overrides: Vec<(&'static str, PathBuf)>,
}

impl Context {
    fn new(paths: &Paths<'_>, scope: Scope) -> std::io::Result<Self> {
        let temporary = scope == Scope::User;
        let cwd = if temporary {
            tempfile::Builder::new()
                .prefix("githits-init-auth-")
                .tempdir()?
                .keep()
        } else {
            paths.cwd.to_owned()
        };
        let overrides = [
            "CODEX_HOME",
            "CLAUDE_CONFIG_DIR",
            "XDG_CONFIG_HOME",
            "XDG_DATA_HOME",
            "XDG_STATE_HOME",
            "XDG_CACHE_HOME",
            "OPENCODE_CONFIG",
            "OPENCODE_CONFIG_DIR",
            "KILO_CONFIG_DIR",
        ]
        .into_iter()
        .filter_map(|key| {
            let value = (paths.variable)(key).filter(|s| !s.is_empty())?;
            Some((key, super::join(paths.cwd, &value)))
        })
        .collect();
        Ok(Self {
            cwd,
            temporary,
            overrides,
        })
    }

    fn command(&self, binary: &str, args: &[&str]) -> Command {
        let mut command = executor::command(
            binary,
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
        );
        command
            .current_dir(&self.cwd)
            .envs(self.overrides.iter().map(|(key, value)| (*key, value)));
        command
    }
}

impl Drop for Context {
    fn drop(&mut self) {
        if self.temporary {
            // Keep any files created by the host.
            let _ = std::fs::remove_dir(&self.cwd);
        }
    }
}

struct Target<'a> {
    id: &'a str,
    name: &'a str,
    family: Family,
    binary: String,
}

impl Target<'_> {
    async fn supported(&self, context: &Context) -> bool {
        let args: &[&str] = if self.family == Family::Named {
            &["mcp", "auth", "--help"]
        } else {
            &["mcp", "--help"]
        };
        let Some(output) = super::output(
            self.id,
            "auth-help",
            context.command(&self.binary, args),
            5000,
        )
        .await
        else {
            return false;
        };
        output.status.success()
            && self.family.supported(&status::plain(&format!(
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )))
    }

    async fn probe(&self, context: &Context) -> Status {
        let args = match self.family {
            Family::Named => ["mcp", "auth", "list"],
            Family::Claude => ["mcp", "get", "githits"],
            Family::Codex => ["mcp", "list", "--json"],
        };
        let Some(output) = super::output(
            self.id,
            "auth-status",
            context.command(&self.binary, &args),
            10_000,
        )
        .await
        .filter(|o| o.status.success()) else {
            return Status::Unknown;
        };
        let raw = String::from_utf8_lossy(&output.stdout);
        let text = status::plain(&raw);
        match self.family {
            Family::Named => status::named(&text),
            Family::Claude => status::claude(&text),
            Family::Codex => status::codex(&text),
        }
    }

    fn preview(&self) -> String {
        let command =
            if self.binary.contains(['"', '\'']) || self.binary.contains(char::is_whitespace) {
                serde_json::to_string(&self.binary).unwrap()
            } else {
                self.binary.clone()
            };
        format!("{command} {}", self.family.login().join(" "))
    }
}

impl<'a> Hosted<'a> {
    pub fn selected(
        catalog: &'a Catalog,
        result: &'a Install<'a>,
        selected: &Selection<'a>,
    ) -> Self {
        let mut remaining: IndexMap<_, _> = result
            .remote()
            .map(|a| (a.id, &catalog.hosts[a.id]))
            .collect();
        for &(id, profile) in &selected.guidance {
            let host = &catalog.hosts[id];
            if !selected.mcp.contains(&id) && host.http(profile) {
                remaining.insert(id, host);
            }
        }
        Self {
            remaining,
            ..Default::default()
        }
    }

    fn confirm(&mut self, id: &'a str) {
        self.remaining.shift_remove(id);
        self.authenticated.push(id);
    }

    pub async fn authenticate(
        &mut self,
        paths: &Paths<'_>,
        scope: Scope,
        scans: &IndexMap<&str, Scan>,
        ui: &Terminal<'_>,
        mut choose: impl AsyncFnMut(Prompt) -> Choice,
    ) {
        let targets = self
            .remaining
            .iter()
            .filter_map(|(&id, &host)| {
                let family = Family::for_host(id, scope, managed_claude)?;
                let scan = scans.get(id)?;
                // Plugin connections do not use direct server login.
                if scan.plugin.is_some() {
                    return None;
                }
                let available = scan.available.as_ref()?;
                let binary = match &available.command {
                    Some(path) => path.to_str()?,
                    None => host.binary.as_deref()?,
                };
                Some(Target {
                    id,
                    name: &host.name,
                    family,
                    binary: binary.to_owned(),
                })
            })
            .collect::<Vec<_>>();
        if targets.is_empty() {
            return;
        }
        let Ok(context) = Context::new(paths, scope) else {
            return;
        };
        let mut checked = Vec::new();
        crate::interrupt::command_handles_interrupts();
        let mut interrupts = Interrupts::new();
        for target in targets {
            // Watch each command, not the whole loop, which could start the
            // next host's command before noticing Ctrl-C.
            match interrupts.watch(target.supported(&context)).await {
                None => return self.cancel(ui),
                Some(false) => continue,
                Some(true) => (),
            }
            if target.family == Family::Claude {
                self.claude_login = Some(target.preview());
            }
            let Some(status) = interrupts.watch(target.probe(&context)).await else {
                return self.cancel(ui);
            };
            if status == Status::Authenticated {
                self.confirm(target.id);
            }
            checked.push((target, status));
        }
        // The prompts below handle their own Ctrl-C.
        drop(interrupts);
        if checked.is_empty() {
            return;
        }
        ui.host_heading("Sign in to GitHits");
        println!();
        let mut required = Vec::new();
        for (target, status) in checked {
            let label = match status {
                Status::Authenticated => "Already signed in",
                Status::Required => "Sign-in required",
                Status::Unknown => "Sign-in status could not be checked",
            };
            ui.host_line(target.name, label);
            if status == Status::Required {
                required.push(target);
            }
        }
        println!();
        if required.is_empty() {
            return;
        }
        match choose(Prompt::SignIn).await {
            Choice::Cancel => self.cancel(ui),
            Choice::Skip => (),
            Choice::Yes => {
                for target in required {
                    ui.host_heading(target.name);
                    println!("    {}\n", target.preview());
                    match choose(Prompt::Run).await {
                        Choice::Cancel => return self.cancel(ui),
                        Choice::Skip => continue,
                        Choice::Yes => (),
                    }
                    let command = context.command(&target.binary, target.family.login());
                    let exit = interactive::run(command).await;
                    if exit
                        .as_ref()
                        .is_ok_and(|s| interactive::cancelled(s.code()))
                    {
                        return self.cancel(ui);
                    }
                    // Ctrl-C handled by the sign-in command must not cancel its recheck.
                    let mut interrupts = Interrupts::new();
                    let Some(status) = interrupts.watch(target.probe(&context)).await else {
                        return self.cancel(ui);
                    };
                    if exit.is_ok_and(|s| s.success()) && status == Status::Authenticated {
                        self.confirm(target.id);
                        ui.host_line(target.name, "Signed in.");
                    } else {
                        ui.host_line(
                            target.name,
                            "Sign-in is not complete yet. See Next Steps below.",
                        );
                    }
                }
            }
        }
    }

    fn cancel(&mut self, ui: &Terminal<'_>) {
        self.cancelled = true;
        ui.host_cancelled();
    }
}

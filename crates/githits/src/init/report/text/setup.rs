use super::*;
use crate::auth::setup::Outcome;
use crate::init::{
    host_auth::Hosted,
    status::{Check, Scan, State},
    terminal::{LocalTarget, Selection},
};
use indexmap::IndexMap;
use std::cell::Cell;
use std::io::Write;

const LOGIN: &str = "npx -y githits@latest login";
const FORCE: &str = "npx -y githits@latest login --force";

fn login_command(no_browser: bool, port: Option<u16>) -> String {
    let flag = if no_browser { " --no-browser" } else { "" };
    let port = port.map(|p| format!(" --port {p}")).unwrap_or_default();
    format!("{LOGIN}{flag}{port}")
}

pub(in crate::init) struct Terminal<'a> {
    catalog: &'a Catalog,
    pub options: Options,
    pub p: Printer,
    scanned: Cell<usize>,
}

fn plural(n: usize) -> &'static str {
    if n == 1 { "" } else { "s" }
}

impl<'a> Terminal<'a> {
    pub fn new(catalog: &'a Catalog, options: Options) -> Self {
        Self {
            catalog,
            options,
            p: Printer::new(catalog, options.no_color),
            scanned: Cell::new(0),
        }
    }

    pub fn heading(&self, title: &str) {
        println!(
            "\n  {}\n  {}",
            self.p.paint(title, 5, true),
            self.p.style(&"-".repeat(title.len()), 2)
        );
    }

    fn task_lines(&self, label: &str) -> Vec<String> {
        let mut lines = label.split('\n');
        let mut wrapped = self.p.wrap(&format!("      {}", lines.next().unwrap()));
        for line in lines {
            wrapped.extend(self.p.wrap(&format!("    {line}")));
        }
        wrapped
    }

    pub fn task(&self, glyph: &str, label: &str, detail: &str) {
        let p = &self.p;
        let lines = self.task_lines(label);
        let first = lines[0].trim_start();
        let below = lines.len() > 1
            || 8 + first.encode_utf16().count() + detail.encode_utf16().count() > p.width;
        let color = match glyph {
            "✓" => 32,
            "⚠" => 33,
            _ => 2,
        };
        print!("    {} {first}", p.style(glyph, color));
        if !below && !detail.is_empty() {
            print!("  {}", p.style(detail, 2));
        }
        println!();
        for line in &lines[1..] {
            println!("{line}");
        }
        if below && !detail.is_empty() {
            for line in p.wrap(&format!("      {detail}")) {
                println!("{}", p.style(&line, 2));
            }
        }
    }

    pub fn intro(&self) {
        self.p.intro();
    }

    pub fn start(&self) {
        if self.options.scope == Scope::Project {
            println!();
            for (i, line) in self
                .p
                .wrap("    Project-level config is available for some tools.")
                .iter()
                .enumerate()
            {
                if i == 0 {
                    println!("  {} {}", self.p.style("⚠", 33), line.trim_start());
                } else {
                    println!("{line}");
                }
            }
            self.p.prose(
                "  Tools without project-level config are shown below but won't be selected.",
            );
        }
        self.heading("Detect tools");
        println!("    Scanning for compatible AI coding tools...");
    }

    pub fn progress(&self, name: &str) {
        let total = self.catalog.hosts.len();
        let n = self.scanned.get() + 1;
        self.scanned.set(n);
        let longest = self
            .catalog
            .hosts
            .values()
            .map(|h| h.name.len())
            .max()
            .unwrap_or(0);
        let width = self
            .p
            .width
            .saturating_sub(format!("  Scanning tools [] {total}/{total} ").len() + longest)
            .min(20);
        let filled = (n * width + total / 2) / total;
        print!("\r\x1b[2K  Scanning ");
        if width > 0 {
            print!(
                "tools [{}{}] ",
                self.p.paint(&"#".repeat(filled), 5, false),
                "-".repeat(width - filled)
            );
        }
        print!("{n}/{total} {name}");
        let _ = std::io::stdout().flush();
    }

    pub fn detected(&self, entries: &[Entry<'_>]) -> bool {
        print!("\r\x1b[2K");
        let project = self.options.scope == Scope::Project;
        let mut supported = 0;
        for e in entries.iter().filter(|e| e.status == "already_configured") {
            self.task("✓", e.name, "already configured");
            supported += 1;
        }
        for e in entries
            .iter()
            .filter(|e| e.status == "needs_setup" || e.needs_recovery())
        {
            self.task(
                "⚠",
                e.name,
                match e.status {
                    "disabled" => "disabled",
                    _ if e.conflict => "conflict",
                    "probe_failed" => "unreadable",
                    _ => "needs setup",
                },
            );
            supported += 1;
        }
        for e in entries
            .iter()
            .filter(|e| e.status == "manual_action_required")
        {
            self.task("⚠", e.name, "connect through Claude directory");
            supported += 1;
        }
        for e in entries
            .iter()
            .filter(|e| e.status == "unsupported_project_config")
        {
            self.task("○", e.name, "no project-level config");
        }
        let missing: Vec<_> = entries
            .iter()
            .filter(|e| e.status == "not_detected")
            .map(|e| e.name)
            .collect();
        let n = entries.len() - missing.len();
        if !missing.is_empty() {
            self.task(
                "○",
                &format!(
                    "{} supported tool{} not found",
                    missing.len(),
                    plural(missing.len())
                ),
                &names(missing),
            );
        }
        if n > 0 {
            println!();
            if project {
                let s = if supported == 1 { "s" } else { "" };
                self.p.prose(&format!(
                    "    Found {n} tool{}. {supported} support{s} project-level config.",
                    plural(n)
                ));
            } else {
                self.p
                    .prose(&format!("    Found {n} supported tool{}.", plural(n)));
            }
        }
        if supported == 0 {
            if project {
                self.task(
                    "⚠",
                    "No project-configurable tools detected",
                    "choose user-level config or install a project-configurable tool",
                );
            } else {
                self.task(
                    "⚠",
                    "No supported AI coding tools detected",
                    "install a supported tool and run `githits init` again",
                );
            }
            println!();
        }
        supported != 0
    }

    pub fn chosen(
        &self,
        entries: &[Entry<'_>],
        selection: &Selection<'_>,
        picked: Option<&[&str]>,
    ) {
        let manual = entries
            .iter()
            .find(|e| {
                e.status == "manual_action_required" && picked.is_none_or(|ids| ids.contains(&e.id))
            })
            .and_then(|e| e.manual_action.as_ref());
        if picked.is_none() && selection.no_actions() {
            self.task(
                "✓",
                "No tool changes needed",
                if manual.is_some() {
                    "connect manual targets through the directory"
                } else {
                    "all detected tools are configured"
                },
            );
        } else if picked.is_none() {
            self.task("✓", "Selected tools needing setup", "--yes");
        }
        if let Some(action) = manual {
            println!("\n  External action required:");
            for line in &action.instructions {
                self.p.prose(&format!("  {line}"));
            }
            println!();
        }
    }

    pub fn review(
        &self,
        entries: &[Entry<'_>],
        selected: &Selection<'_>,
        scans: &IndexMap<&str, Scan>,
        guided: bool,
    ) {
        let p = &self.p;
        for notice in entries
            .iter()
            .filter(|e| selected.mcp.contains(&e.id))
            .filter_map(|e| e.shared_config_notice)
            .collect::<IndexSet<_>>()
        {
            p.prose(&format!("  {notice}"));
        }
        self.heading("Review and confirm");
        let scope = match self.options.scope {
            Scope::User => "User",
            Scope::Project => "Project",
        };
        println!("    Scope: {scope}");
        let name = |id: &str| self.catalog.hosts[id].name.as_str();
        let list = |ids: &[&str]| {
            if ids.is_empty() {
                "none".into()
            } else {
                ids.iter().map(|id| name(id)).collect::<Vec<_>>().join(", ")
            }
        };
        p.prose(&format!(
            "    MCP tools to configure: {}",
            list(&selected.mcp)
        ));
        if !selected.mcp.is_empty() {
            let (mut local, mut remote) = (Vec::new(), Vec::new());
            for &id in &selected.mcp {
                if self.catalog.hosts[id].http(scans[id].profile) {
                    remote.push(name(id));
                } else {
                    local.push(name(id));
                }
            }
            let mixed = !local.is_empty() && !remote.is_empty();
            p.prose(&format!(
                "    MCP transport: {}",
                install::transport(local, remote, mixed)
            ));
            let mut replace = Vec::new();
            for &id in &selected.mcp {
                match scans[id].state {
                    State::Checked(Check::Disabled) => p.prose(&format!(
                        "    {} is disabled. Setup will fail for this tool and leave its entry unchanged.",
                        name(id)
                    )),
                    State::Checked(Check::NonCanonical)=>replace.push(name(id)),
                    _=>{}
                }
            }
            if !replace.is_empty() {
                p.prose(&format!(
                    "    Replaces existing GitHits settings: {}. Custom settings on those entries will be removed; other servers are kept.",
                    replace.join(", ")
                ));
            }
        }
        p.prose(&format!(
            "    Skills and instructions: {}",
            list(&selected.guidance.iter().map(|g| g.0).collect::<Vec<_>>())
        ));
        if !selected.unchanged.is_empty() {
            p.prose(&format!(
                "    Already configured: {}",
                list(&selected.unchanged)
            ));
        }
        println!();
        for item in REVIEW {
            p.prose(&format!("    • {item}"));
        }
        println!();
        if selected.no_actions() {
            self.task("✓", "Nothing to change", "verification only");
        } else if !guided {
            self.task("✓", "Setup acknowledged", "--yes");
        }
    }
    pub fn explain_login(&self, no_browser: bool) {
        let p = &self.p;
        p.prose("    GitHits authentication is required before your agent can use GitHits tools.");
        println!();
        p.prose(if no_browser {
            "    We'll print a sign-in URL to open in your browser."
        } else {
            "    We'll open your browser to connect your account and print the sign-in URL in case the browser does not open."
        });
        p.prose("    Credentials are stored on this machine.");
        println!();
        p.prose("    Credentials are not added to your agent's configuration.");
        println!();
    }

    pub fn login_result(&self, outcome: &Outcome, target: LocalTarget, guided: bool) {
        let p = &self.p;
        match outcome {
            Outcome::SignedIn | Outcome::AlreadySignedIn => {
                let label = if matches!(outcome, Outcome::SignedIn) {
                    "Signed in successfully"
                } else {
                    "Already signed in"
                };
                let suffix = if matches!(target, LocalTarget::Mcp { cursor: true }) {
                    " (local CLI auth only)"
                } else {
                    ""
                };
                self.task("✓", &format!("{label}{suffix}"), "");
            }
            Outcome::CallbackExpired { .. } => self.task(
                "⚠",
                "Sign-in timed out after 5 minutes. The browser link has expired.",
                "",
            ),
            Outcome::KeychainUnavailable { during_login, .. } => self.task(
                "⚠",
                if *during_login {
                    "Could not use the system keychain for GitHits sign-in."
                } else {
                    "Could not read your saved GitHits sign-in: the system keychain is unavailable."
                },
                "",
            ),
            Outcome::InvalidStorage {
                error,
                no_browser,
                port,
                ..
            } => {
                self.task("⚠", &format!("Sign-in skipped: {}", error.message), "");
                p.prose(r#"      Set it to "keychain" or "file", then sign in:"#);
                println!(
                    "\n        {}",
                    p.command(&login_command(*no_browser, *port))
                );
            }
            Outcome::InvalidOverride(reason) => self.task("⚠", &invalid_override(reason), ""),
            Outcome::Unsaved(reason) => self.task(
                "⚠",
                &format!("Could not save your refreshed GitHits sign-in: {reason}."),
                "",
            ),
            Outcome::LoginNotSaved(reason) => self.task(
                "⚠",
                &format!("Sign-in completed, but GitHits could not save it. {reason}"),
                "",
            ),
            Outcome::Failed(error) if error.code == "RATE_LIMITED" => {
                self.task("⚠", &throttle_label(error), "");
            }
            Outcome::Failed(error) => {
                let message = &error.message;
                let warning = if message.starts_with("Could not start sign-in: ")
                    || message.starts_with("Could not finish sign-in: ")
                {
                    message.clone()
                } else {
                    format!("Login failed: {message}")
                };
                self.task("⚠", &warning, "");
                println!();
                if let Some(action) = error.details.as_ref().and_then(|d| d["action"].as_str()) {
                    p.prose(&format!("    {action}"));
                } else {
                    p.prose(match target{
                        LocalTarget::Mcp{..}=>"    You can still configure MCP, but GitHits tools will require auth.",
                        LocalTarget::Skills=>"    You can still install the CLI skills, but GitHits commands will require sign-in.",
                    });
                    p.prose("    Recovery steps:");
                    println!(
                        "      {}\n      {}",
                        p.command(CHECK_SIGN_IN),
                        p.command(FORCE)
                    );
                    p.prose("    For CI or locked-down machines, set GITHITS_API_TOKEN.");
                    p.prose("    If your system keychain is unavailable, set GITHITS_AUTH_STORAGE=file after accepting plaintext storage.");
                }
                if !guided {
                    println!("\n    Continuing without authentication...\n");
                }
            }
        }
    }

    pub fn host_heading(&self, label: &str) {
        println!("\n  {}", self.p.style(label, 1));
    }

    pub fn host_cancelled(&self) {
        println!();
        self.p
            .prose("  Sign-in cancelled. Your GitHits configuration is saved.");
    }

    pub fn host_line(&self, name: &str, message: &str) {
        self.p.prose(&format!("  {name}: {message}"));
    }

    pub fn summary(&self, result: &Install<'_>, shared: bool) {
        let p = &self.p;
        let count = |status| result.agents.iter().filter(|a| a.status == status).count();
        let configured = count(Status::Success);
        let already = count(Status::AlreadyConfigured);
        let failed_tools = count(Status::Failed);
        let failed = result.failed();
        if configured > 0 {
            println!("  {configured} tool{} configured.", plural(configured));
        }
        if already > 0 {
            println!("  {already} tool{} already configured.", plural(already));
        }
        let project = self.options.scope == Scope::Project;
        if shared {
            p.shared_skills(project);
        }
        if failed {
            if failed_tools > 0 {
                println!(
                    "  {failed_tools} tool{} failed to configure.",
                    plural(failed_tools)
                );
            }
            println!("  Setup completed with errors.");
        } else if !result.agents.is_empty() {
            install::summary(p, self.catalog, result, configured > 0);
        }
    }

    pub fn complete(&self, result: &Install<'_>, hosts: Hosted<'_>, auth: Option<&Outcome>) {
        let p = &self.p;
        let failed = result.failed();
        let project = self.options.scope == Scope::Project;
        let remote = hosts.remaining;
        let local = result.agents.iter().any(|a| !a.hosted);
        let hosted_ready = !hosts.authenticated.is_empty() && remote.is_empty() && !local;
        let ready =
            hosted_ready || matches!(auth, Some(Outcome::AlreadySignedIn | Outcome::SignedIn));
        let correction = auth.filter(|outcome| {
            matches!(
                outcome,
                Outcome::InvalidStorage { .. }
                    | Outcome::InvalidOverride(_)
                    | Outcome::Unsaved(_)
                    | Outcome::LoginNotSaved(_)
                    | Outcome::KeychainUnavailable { .. }
                    | Outcome::CallbackExpired { .. }
            )
        });
        if !failed || result.changed() || !remote.is_empty() || correction.is_some() {
            self.heading(if !failed && ready && remote.is_empty() {
                "Ready"
            } else {
                "Next Steps"
            });
        }
        if result.changed() {
            if project {
                p.prose("  Open a new coding agent session in this project so it loads the project config and any supporting instructions.");
            } else {
                p.prose(&format!("  {}", reload(self.options.scope)));
            }
            if remote.is_empty() && (!failed || correction.is_some()) {
                println!();
            }
        }
        let login_failed = matches!(auth, Some(Outcome::Failed(_)));
        let hosted = p.remote_with_login(
            remote.into_iter().map(|(id, h)| {
                let plugin = result
                    .agents
                    .iter()
                    .any(|a| a.id == id && a.plugin.is_some());
                (id, h.name.as_str(), plugin)
            }),
            hosts.claude_login.as_deref(),
        );
        if let Some(outcome) = correction {
            if hosted {
                println!("  {}", p.style("GitHits CLI (local integrations)", 1));
            }
            let indent = if hosted { "    " } else { "  " };
            let prefix = if failed || hosted {
                ""
            } else if project {
                "GitHits MCP is configured for this project. "
            } else {
                "GitHits MCP is configured. "
            };
            self.correction(outcome, indent, prefix);
            if hosted {
                println!();
            }
        }
        if hosted {
            if !failed && local && correction.is_none() {
                println!("  {}", p.style("GitHits CLI (local integrations)", 1));
                if ready {
                    p.prose("    Already signed in.");
                } else {
                    p.prose(if login_failed {
                        "    Sign-in is required. Run:"
                    } else {
                        "    Sign-in was not checked. If needed, run:"
                    });
                    println!("      {}", p.command(LOGIN));
                }
                println!();
            }
            p.troubleshooting();
        } else if !failed && correction.is_none() {
            let location = if project { " for this project" } else { "" };
            if hosted_ready {
                p.prose("  GitHits sign-in is complete for the checked tools.");
                p.troubleshooting();
            } else if !local {
                p.prose(&format!(
                    "  GitHits MCP was unchanged{location}; supporting guidance was repaired."
                ));
            } else if ready {
                self.ready();
            } else {
                let (detail, action) = if login_failed {
                    (
                        ", but sign-in is still needed.",
                        "Sign in when you're ready:",
                    )
                } else {
                    (
                        ". Sign-in was not checked.",
                        "If your agent asks you to sign in, run:",
                    )
                };
                p.prose(&format!("  GitHits MCP is configured{location}{detail}"));
                println!();
                p.prose(&format!("  {action}"));
                println!("    {}", p.command(LOGIN));
            }
        }
        println!();
    }

    fn correction(&self, outcome: &Outcome, indent: &str, prefix: &str) {
        let p = &self.p;
        match outcome {
            Outcome::KeychainUnavailable { settings: path, .. } => {
                self.keychain_options(indent, prefix, path.as_deref())
            }
            Outcome::CallbackExpired { no_browser, port } => {
                let login = |manual| p.command(&login_command(manual, *port));
                p.prose(&format!("{indent}{prefix}To get a new sign-in link, run:"));
                if !no_browser {
                    println!("\n{indent}  {}\n", login(false));
                    p.prose(&format!(
                        "{indent}If the browser did not open or you are using SSH, run:"
                    ));
                }
                println!("\n{indent}  {}", login(true));
            }
            Outcome::InvalidStorage {
                setting,
                no_browser,
                port,
                ..
            } => {
                p.prose(&format!(
                    r#"{indent}Set {setting} to "keychain" or "file", then sign in:"#
                ));
                println!(
                    "\n{indent}  {}",
                    p.command(&login_command(*no_browser, *port))
                );
            }
            Outcome::InvalidOverride(_) => {
                p.prose(&format!(
                    "{indent}{prefix}Fix GITHITS_API_TOKEN as shown above, then check your sign-in:"
                ));
                println!("\n{indent}  {}", p.command(CHECK_SIGN_IN));
            }
            _ => {
                p.prose(&format!(
                    "{indent}Once credential storage works, sign in again:"
                ));
                println!("\n{indent}  {}", p.command(FORCE));
            }
        }
    }

    pub fn skills_complete(
        &self,
        result: &Install<'_>,
        shared: bool,
        auth: Option<&Outcome>,
        skipped: bool,
    ) {
        let p = &self.p;
        if shared {
            p.shared_skills(self.options.scope == Scope::Project);
        }
        let reload = || p.prose("  Open a new coding agent session to load the CLI skills.");
        let correction = auth.filter(|o| {
            !matches!(
                o,
                Outcome::Failed(_) | Outcome::SignedIn | Outcome::AlreadySignedIn
            )
        });
        if result.failed() || correction.is_some() {
            if result.changed() || correction.is_some() {
                self.heading("Next Steps");
            }
            if result.changed() {
                reload();
                println!();
            }
            if let Some(outcome) = correction {
                self.correction(outcome, "  ", "");
            }
            return;
        }
        if matches!(auth, Some(Outcome::SignedIn | Outcome::AlreadySignedIn)) {
            self.task(
                "✓",
                "CLI skills installed. You are signed in to GitHits.",
                "",
            );
        } else {
            self.task(
                "⚠",
                if skipped {
                    "CLI skills installed; sign-in was not checked"
                } else {
                    "CLI skills installed; sign-in is still required"
                },
                "",
            );
            println!("\n      {}", p.command(LOGIN));
        }
        if result.changed() {
            println!();
            reload();
            println!();
        }
    }

    fn keychain_options(&self, indent: &str, prefix: &str, path: Option<&str>) {
        let p = &self.p;
        p.prose(&format!(
            "{indent}{prefix}GitHits can sign in once it can store your sign-in. Choose one:"
        ));
        println!();
        p.prose(&format!(
            "{indent}1. Unlock or fix your system keychain, then sign in:"
        ));
        println!(
            "\n{indent}     {}\n",
            p.command("npx -y githits@latest login")
        );
        p.prose(&format!(
            "{indent}2. For CI or automation, set GITHITS_API_TOKEN."
        ));
        println!();
        if let Some(path) = path {
            p.prose(&format!(
                "{indent}3. To store your sign-in unencrypted on disk, set `storage` in the `[auth]` section of `{path}` as shown below, then sign in. If the section already exists, update it."
            ));
            println!("\n{indent}     [auth]\n{indent}     storage = \"file\"\n");
        } else {
            p.prose(&format!("{indent}3. To store your sign-in unencrypted on disk, set GITHITS_AUTH_STORAGE=file in your shell, then sign in."));
            println!();
        }
        p.prose(&format!(
            "{indent}   File storage is plaintext; use it only where local file access is trusted."
        ));
    }

    fn ready(&self) {
        let p = &self.p;
        p.prose("  GitHits is now connected to your coding agents.");
        println!();
        p.prose("  Here are some examples of the new abilities that your agent just got:");
        for (topic, example) in [
            (
                "Find usage examples",
                "Find an example of using Azure Speech SDK TranscribeDefinition",
            ),
            (
                "Search public dependency source code and read exact lines",
                "How does Next.js implement route prefetching internally?",
            ),
            (
                "Inspect dependency versions, changelogs, and upgrade changes",
                "What changed between pydantic-ai 1.95 and 1.99?",
            ),
        ] {
            println!();
            p.prose(&format!("  • {topic}"));
            p.prose(&format!("      -> “{example}”"));
        }
        println!();
        p.prose(r#"  In your normal workflow, your agent will call GitHits automatically depending on the task, but you can prompt it to use GitHits explicitly by adding "use GitHits"."#);
        println!();
        p.prose("  See docs for more use cases and trigger guides: https://docs.githits.com");
    }
}

fn throttle_label(error: &crate::Failure) -> String {
    // The setup task owns wrapping, including its warning glyph and indentation.
    crate::error_text(error, 80)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn throttle_task_wraps_the_delay_once() {
        let catalog = Catalog::load();
        let mut ui = Terminal::new(
            &catalog,
            Options {
                scope: Scope::User,
                profile: None,
                guidance: false,
                no_color: true,
            },
        );
        ui.p.width = 80;
        let error = crate::Failure::rate_limited(
            "Could not start sign-in: Too many GitHits sign-in requests.",
            Some(17),
        );
        let lines = ui.task_lines(&throttle_label(&error));
        assert_eq!(lines.len(), 2);
        assert!(lines[1].ends_with("17 seconds."));
    }

    #[test]
    fn keychain_warning_preserves_numbered_options_and_toml_lines() {
        let catalog = Catalog::load();
        let options = Options {
            scope: Scope::User,
            profile: None,
            guidance: false,
            no_color: true,
        };
        let ui = Terminal::new(&catalog, options);
        let failure = crate::auth::setup::refused_keychain_write();
        let lines = ui.task_lines(&format!("Login failed: {}", failure.message));
        assert!(lines.iter().any(|line| line.starts_with("      1. Unlock")));
        assert!(
            lines
                .windows(2)
                .any(|pair| pair == ["         [auth]", "         storage = \"file\""])
        );
    }
}

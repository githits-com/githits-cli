use super::*;
use crate::terminal;
use regex::Regex;
use std::env;

pub(in crate::init) enum Recovery {
    Manual,
    Verify,
    Retry,
    InlineCheck,
    Check(String),
    Pi(String),
}

pub(in crate::init) struct Printer {
    width: usize,
    tokens: Regex,
    depth: u8,
}

impl Printer {
    pub(in crate::init) fn new(catalog: &Catalog, no_color: bool) -> Self {
        let names = catalog
            .hosts
            .values()
            .map(|h| format!(r"{}\S*", regex::escape(&h.name)))
            .collect::<Vec<_>>()
            .join("|");
        let term = env::var("TERM").unwrap_or_default();
        let depth = if no_color || !terminal::stdout_color() {
            0
        } else if matches!(env::var("COLORTERM").as_deref(), Ok("truecolor" | "24bit")) {
            24
        } else if term.contains("256color") {
            8
        } else if term.is_empty() || term == "dumb" {
            1
        } else {
            4
        };
        Self {
            width: terminal::stdout_width(80).max(40),
            tokens: Regex::new(&format!(r"`[^`]+`\S*|{names}|\S+")).unwrap(),
            depth,
        }
    }

    pub(in crate::init) fn prose(&self, text: &str) {
        for line in self.wrap(text) {
            println!("{line}");
        }
    }

    pub(in crate::init) fn problems(&self, problems: &[(String, Recovery)], retry: &str) -> String {
        let mut lines = Vec::new();
        for (reason, fix) in problems {
            let item = match fix {
                Recovery::Verify if problems.len() == 1 => {
                    format!("  - {reason} If it is still listed, run uninstall again:")
                }
                Recovery::InlineCheck if problems.len() == 1 => {
                    format!("  - {}, then run this again:", reason.trim_end_matches('.'))
                }
                Recovery::Retry if problems.len() == 1 => {
                    format!("  - {reason} Run this again:")
                }
                _ => format!("  - {reason}"),
            };
            lines.extend(self.wrap(&item));
            let check = match fix {
                Recovery::Manual | Recovery::Verify | Recovery::Retry | Recovery::InlineCheck => {
                    continue;
                }
                Recovery::Check(text) => text.clone(),
                Recovery::Pi(binary) => {
                    let pi = pi_executable(binary);
                    lines.push(format!(
                        "      {}",
                        self.command(&format!("{pi} remove npm:pi-mcp-adapter"))
                    ));
                    format!("Check that `{pi} list` no longer shows it under User packages")
                }
            };
            let end = if problems.len() == 1 {
                ", then run this again:"
            } else {
                "."
            };
            lines.extend(self.wrap(&format!("    {check}{end}")));
        }
        if problems
            .iter()
            .all(|(_, fix)| matches!(fix, Recovery::Manual))
        {
            return lines.join("\n");
        }
        if problems.len() == 1 {
            lines.push(format!("      {}", self.command(retry)));
        } else {
            lines.push("  Then run this again:".into());
            lines.push(format!("    {}", self.command(retry)));
        }
        lines.join("\n")
    }

    fn wrap(&self, text: &str) -> Vec<String> {
        let mut lines = Vec::new();
        let body = text.trim_start();
        let marker = ["• ", "- ", "1. ", "2. ", "3. ", "4. ", "5. ", "6. "]
            .into_iter()
            .find(|m| body.starts_with(m))
            .unwrap_or("");
        let prefix = &text[..text.len() - body.len() + marker.len()];
        let indent = " ".repeat(prefix.chars().count());
        let mut line = prefix.to_string();
        let mut started = false;
        for token in self.tokens.find_iter(&body[marker.len()..]) {
            let word = token.as_str();
            if started && line.chars().count() + 1 + word.chars().count() > self.width {
                lines.push(line);
                line = indent.clone();
            } else if started {
                line.push(' ');
            }
            line.push_str(word);
            started = true;
        }
        lines.push(line);
        lines
    }

    fn paint(&self, text: &str, color: usize, bold: bool) -> String {
        let (rgb, index, basic) = [
            ("255;79;174", 205, 35),
            ("255;93;142", 204, 35),
            ("255;107;111", 203, 31),
            ("255;121;79", 209, 31),
            ("255;135;47", 208, 33),
            ("255;114;190", 205, 35),
        ][color];
        let code = match self.depth {
            24 => format!("38;2;{rgb}"),
            8 => format!("38;5;{index}"),
            4 => basic.to_string(),
            _ => return text.into(),
        };
        let emphasis = if bold { "\x1b[1m" } else { "" };
        format!("{emphasis}\x1b[{code}m{text}\x1b[0m")
    }

    pub(in crate::init) fn command(&self, command: &str) -> String {
        self.paint(command, 4, true)
    }

    fn intro(&self) {
        println!();
        for row in [
            "   ____ _ _   _   _ _ _",
            "  / ___(_) |_| | | (_) |_ ___",
            " | |  _| | __| |_| | | __/ __|",
            r" | |_| | | |_|  _  | | |_\__ \",
            r"  \____|_|\__|_| |_|_|\__|___/",
        ] {
            let row = format!("{row:<30}");
            let mut start = 0;
            for (color, end) in [13, 19, 21, 25, 30].into_iter().enumerate() {
                print!("{}", self.paint(&row[start..end], color, false));
                start = end;
            }
            println!();
        }
        println!();
        self.prose(
            "  GitHits helps your agent explore the open-source dependencies your app uses.",
        );
        println!(
            "\n  {}",
            self.paint("With GitHits, your agent can:", 5, false)
        );
        self.prose("  • Find implementation examples from open-source code, issues, discussions, and pull requests");
        self.prose("  • Search public dependency source code and read exact lines");
        self.prose("  • Inspect dependency internals, versions, changelogs, and upgrade changes");
        self.prose("  • Access package documentation");
        println!();
        self.prose("  No cloning or local indexing required.");
        println!();
        self.prose(
            "  Works with Cursor, Claude Code, Codex, OpenCode, Pi, VS Code, Windsurf, and more.",
        );
        println!();
        self.prose("  More info: https://docs.githits.com");
        println!();
    }

    fn review(&self) {
        println!("  {}", self.paint("Install review", 5, false));
        for item in REVIEW {
            self.prose(&format!("    • {item}"));
        }
        println!();
    }

    /// Entries are `(id, name, plugin)`; plugins own sign-in.
    fn remote<'a>(&self, entries: impl Iterator<Item = (&'a str, &'a str, bool)>) -> bool {
        self.remote_with_login(entries, None, true)
    }

    fn remote_with_login<'a>(
        &self,
        entries: impl Iterator<Item = (&'a str, &'a str, bool)>,
        claude_login: Option<&str>,
        leading_blank: bool,
    ) -> bool {
        let entries: Vec<_> = entries
            .map(|(id, name, plugin)| {
                let target = if id == "codex-cli" && plugin {
                    "ChatGPT"
                } else {
                    name
                };
                (id, target, plugin)
            })
            .collect();
        let target = match entries.as_slice() {
            [] => return false,
            [(_, name, _)] => *name,
            _ => "each tool",
        };
        if leading_blank {
            println!();
        }
        self.prose(&format!("  Complete sign-in in {target}:"));
        println!();
        for &(id, name, plugin) in &entries {
            if entries.len() > 1 {
                if self.depth > 0 {
                    println!("  \x1b[1m{}\x1b[0m", name);
                } else {
                    println!("  {}", name);
                }
            }
            if plugin {
                self.prose(&format!("    {}", plugin_auth(id)));
            } else if id == "cursor" {
                self.prose(&format!("    {CURSOR_UI}"));
                self.prose("    Or, if you use Cursor CLI:");
                println!("      {}", self.command(CURSOR_LOGIN));
            } else if id == "claude-code"
                && let Some(cmd) = claude_login
            {
                println!("    {}", self.command(cmd));
            } else {
                let instruction = action(id, name);
                if let Some(cmd) = instruction
                    .strip_prefix("Run `")
                    .and_then(|s| s.strip_suffix("`."))
                {
                    println!("    {}", self.command(cmd));
                } else {
                    self.prose(&format!("    {instruction}"));
                }
            }
            println!();
        }
        true
    }

    fn shared_skills(&self, project: bool) {
        let root = if project { "" } else { "~/" };
        self.prose(&format!(
            "  GitHits skills in {root}.agents/skills/ are discovered by every compatible agent that reads that directory."
        ));
        println!();
    }

    fn troubleshooting(&self) {
        self.prose("  Troubleshooting: https://github.com/githits-com/githits-cli/blob/main/TROUBLESHOOTING.md");
    }
}

fn verify(options: Options) -> String {
    format!(
        "After a successful --install-agents run, verify with {} --json instead of running init again.",
        options.command(None)
    )
}

pub(in crate::init) fn plain(catalog: &Catalog, options: Options, yes: bool) -> ExitCode {
    let p = Printer::new(catalog, options.no_color);
    p.intro();
    let project = options.scope == Scope::Project;
    let scopes = if project {
        &[Scope::Project][..]
    } else {
        &[Scope::User, Scope::Project][..]
    };
    let scopes = || {
        scopes.iter().map(|scope| Options {
            scope: *scope,
            ..options
        })
    };
    if yes {
        eprintln!(
            "Non-interactive `githits init --yes` is not supported because it can configure tools without explicit per-tool approval.\n\nUse the agent-safe staged flow instead:"
        );
        for scope in scopes() {
            eprintln!("  {}", p.command(&scope.command(None)));
            eprintln!("  {}", p.command(&scope.command(Some("<ids>"))));
            eprintln!("  {}", verify(scope));
        }
        return ExitCode::FAILURE;
    }
    p.prose("  This setup is interactive. Because this session is non-interactive, no changes were made.");
    println!();
    p.prose("  If you are an AI coding agent helping a user install GitHits:");
    println!();
    if project {
        p.prose("  1. Use project-level config as requested.");
    } else {
        p.prose("  1. Ask the user whether GitHits should be installed for:");
        p.prose("     - this user account on this machine, or");
        p.prose("     - only this project/repo via project-local MCP files.");
    }
    println!();
    p.prose("  2. Detect tools for the chosen scope:");
    for scope in scopes() {
        if !project {
            p.prose(&format!(
                "     For {}-level install, run:",
                scope.scope.label()
            ));
        }
        println!("     {}", p.command(&scope.command(None)));
    }
    println!();
    p.prose("  3. Show the detected tools to the user.");
    println!();
    p.prose("  4. Show this install review to the user:");
    for item in REVIEW {
        p.prose(&format!("     - {item}"));
    }
    println!();
    p.prose("  5. Ask which tools should receive the GitHits MCP server.");
    println!();
    p.prose("     For project-level install, explain that config files are written into this repo and may be committed.");
    println!();
    p.prose("  6. Only after approval, run the matching install command:");
    for scope in scopes() {
        println!("     {}", p.command(&scope.command(Some("<ids>"))));
    }
    println!();
    p.prose(if options.guidance {
        "     Supporting GitHits skill and instruction guidance is installed by default; add --no-guidance only if the user asks for plain MCP."
    } else {"     Plain MCP was requested, so every staged command preserves --no-guidance."});
    println!("\n  {WARNING}");
    for scope in scopes() {
        println!("  {}", verify(scope));
    }
    println!();
    ExitCode::SUCCESS
}

pub(in crate::init) fn text(catalog: &Catalog, entries: &[Entry<'_>], options: Options) {
    let p = Printer::new(catalog, options.no_color);
    let project = options.scope == Scope::Project;
    let detected: Vec<_> = entries
        .iter()
        .filter(|e| e.status != "not_detected")
        .collect();
    let absent = entries
        .iter()
        .filter(|e| e.status == "not_detected")
        .map(|e| e.id)
        .collect::<Vec<_>>()
        .join(", ");
    let actionable: Vec<_> = entries.iter().filter(|e| e.actionable()).collect();
    println!(
        "Detected tools ({}-level install):\n",
        options.scope.label()
    );
    if project {
        p.prose("  Project-level install writes MCP config files into this repo. These files may be committed.");
        p.prose("  Tools without verified project config are shown as unsupported and cannot be installed with --project.");
        println!();
    }
    if detected.is_empty() {
        println!("  None detected.");
    } else {
        println!("  ID                 Tool                  MCP status          Guidance status");
        for entry in &detected {
            println!(
                "  {:18} {:21} {:19} {}",
                entry.id,
                entry.name,
                if entry.conflict {
                    "conflict".to_owned()
                } else if entry.status == "probe_failed" {
                    "unreadable".to_owned()
                } else {
                    entry.status.replace('_', " ")
                },
                entry.guidance_status.replace('_', " ")
            );
            if entry.status == "needs_setup"
                && let Some(message) = entry.shared_config_notice
            {
                p.prose(&format!("  {message}"));
            }
            if let Some(reason) = &entry.reason {
                if entry.needs_recovery() {
                    p.prose(&format!("  {reason}"));
                } else {
                    println!("  {:18} {:21} {reason}", "", "");
                }
            }
        }
    }
    for entry in &detected {
        if entry.status == "manual_action_required"
            && let Some(manual) = &entry.manual_action
        {
            for step in &manual.instructions {
                p.prose(&format!("  {step}"));
            }
        }
    }
    if p.remote(
        entries
            .iter()
            .filter(|e| e.status == "already_configured" && e.transport == Some("http"))
            .map(|e| (e.id, e.name, e.plugin)),
    ) {
        p.troubleshooting();
    }
    println!("\nNot detected:");
    p.prose(&format!(
        "  {}",
        if absent.is_empty() { "none" } else { &absent }
    ));
    println!();
    if detected.is_empty() {
        println!("No supported AI coding tools detected.\n\nNext step for agents:");
        p.prose(&format!("  {NO_TOOLS}"));
        return;
    }
    if actionable.is_empty() {
        let pending = pending(entries);
        let ready = detected.iter().any(|e| e.status == "already_configured");
        let unsupported = detected
            .iter()
            .any(|e| e.status == "unsupported_project_config");
        if pending && !ready && !unsupported {
            return;
        }
        if project && unsupported {
            p.prose(if pending {
                "Resolve the reported configuration problems before retrying project setup."
            } else {
                "No detected tools can be installed with project-level config."
            });
            println!();
            if ready {
                p.review();
            }
            println!("Next step for agents:");
            if ready {
                if pending {
                    p.prose(&format!("  {}", configured_tools(entries)));
                } else {
                    p.prose("  Tell the user GitHits is already configured for the detected project-configurable tools.");
                }
            }
            p.prose(if pending {
                "  Only tools marked unsupported project config lack verified project support."
            } else {
                "  Tell the user the other detected tools do not have verified project-level MCP support."
            });
            println!(
                "  Offer user-level install with {} if they want GitHits for those tools.",
                Options {
                    scope: Scope::User,
                    ..options
                }
                .command(None)
            );
        } else {
            p.review();
            if !pending {
                p.prose("No detected tools need MCP or guidance setup.");
            }
            println!("\nNext step for agents:");
            for instruction in configured(entries) {
                p.prose(&format!("  {instruction}"));
            }
        }
        println!("  {WARNING}");
        println!(
            "  Do not run init again as a verification step; use {} --json if verification is needed.",
            options.command(None)
        );
        return;
    }
    p.review();
    println!("Next step for agents:\n\n  Ask the user:");
    let names = actionable
        .iter()
        .map(|e| e.name)
        .collect::<Vec<_>>()
        .join(", ");
    let ids = actionable
        .iter()
        .map(|e| e.id)
        .collect::<Vec<_>>()
        .join(",");
    let (question, approval) = if actionable.len() == 1 {
        ("Should I configure it?", "If the user approves, run:")
    } else {
        (
            "Which should I configure?",
            "If the user approves all detected tools needing setup, run:",
        )
    };
    p.prose(&format!(
        "    \"GitHits setup is available for {names}. {question}\""
    ));
    println!("\n  {approval}");
    println!("    {}", p.command(&options.command(Some(&ids))));
    if project {
        println!();
        p.prose("  Before running it, tell the user this writes project-local MCP files into the current repo and only configures tools with verified project support.");
    }
    println!("\n  {WARNING}\n  {}", verify(options));
}

// Validation uses the default prose width, even on a TTY. Leave the retry command intact.
pub(in crate::init) fn wrap_validation(catalog: &Catalog, text: &str) -> String {
    let mut printer = Printer::new(catalog, true);
    printer.width = 80;
    printer.wrap(text).join("\n")
}

pub(in crate::init) fn pi_unchecked(binary: &str, settings: Option<&str>) -> (String, Recovery) {
    let command = pi_executable(binary);
    let (reason, recovery) = if let Some(path) = settings {
        (
            format!(
                "Pi could not read `{path}`. GitHits left the pi-mcp-adapter package unchanged."
            ),
            format!("Fix the file and run `{command} list` to check it"),
        )
    } else {
        (
            format!(
                "Pi: Could not check the pi-mcp-adapter package because `{command} list` failed. GitHits left the package unchanged."
            ),
            format!("Run `{command} list` to see the error"),
        )
    };
    (reason, Recovery::Check(recovery))
}

mod install;
mod setup;
pub(in crate::init) use install::{completion, sections};
pub(in crate::init) use setup::Terminal;

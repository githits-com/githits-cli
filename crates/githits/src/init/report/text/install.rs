use super::*;
use crate::init::{config::INVOCATION, install::Agent};

struct Row<'a> {
    label: String,
    verb: &'a str,
    detail: String,
    retry: Option<&'a str>,
}

impl Printer {
    pub(super) fn style(&self, text: &str, code: u8) -> String {
        if self.depth == 0 {
            text.into()
        } else {
            format!("\x1b[{code}m{text}\x1b[0m")
        }
    }

    fn section(&self, title: &str, rows: &[Row<'_>]) {
        let Some(width) = rows.iter().map(|r| r.label.chars().count()).max() else {
            return;
        };
        println!("  {}", self.style(title, 1));
        let offset = width + 19;
        let overflows = |row: &Row<'_>| offset + row.detail.encode_utf16().count() > self.width;
        let command = |row: &Row<'_>| matches!(row.verb, "ran" | "");
        let stack = rows.iter().any(|r| command(r) && overflows(r));
        for row in rows {
            if row.verb.is_empty() {
                println!(
                    "{}{}",
                    " ".repeat(if stack { 6 } else { offset }),
                    row.detail
                );
                continue;
            }
            let glyph = match row.verb {
                "failed" => self.style("✗", 31),
                "skipped" => self.style("⚠", 33),
                _ => self.style("✓", 32),
            };
            let verb = self.style(&format!("{:<9}", row.verb), 2);
            let heading = format!("    {glyph} {:width$}  {verb}", row.label);
            if if command(row) {
                stack
            } else {
                overflows(row) || row.retry.is_some()
            } {
                println!("{}", heading.trim_end());
                if matches!(row.verb, "failed" | "skipped") {
                    let detail = format!("      {}", row.detail);
                    for line in detail.split('\n') {
                        self.prose(line.trim_end_matches('\r'));
                    }
                } else {
                    println!("      {}", row.detail);
                }
                if let Some(command) = row.retry {
                    println!("\n        {command}");
                }
            } else {
                println!("{}", format!("{heading}  {}", row.detail).trim_end());
            }
        }
        println!();
    }
}

fn agent_rows<'a>(agent: &'a Agent<'_>, paths: &Paths<'_>) -> Vec<Row<'a>> {
    let mut rows = Vec::new();
    let changes = agent.changes.as_deref().unwrap_or_default();
    if agent.usable()
        && let Some(detail) = &agent.checked
        && !changes
            .iter()
            .any(|c| matches!(c, Change::Command { change: "ran", .. }))
    {
        rows.push(Row {
            retry: None,
            label: agent.name.into(),
            verb: "unchanged",
            detail: detail.clone(),
        });
    }
    let mut ran = false;
    for change in changes {
        match change {
            Change::File {
                path,
                change,
                replaced_key,
                ..
            } => rows.push(Row {
                retry: None,
                label: agent.name.into(),
                verb: change,
                detail: match replaced_key {
                    Some(key) => format!("{} (replaced `{key}`)", paths.display(path)),
                    None => paths.display(path),
                },
            }),
            Change::Command {
                command,
                change: "ran",
                ..
            } => {
                let (label, verb) = if ran { ("", "") } else { (agent.name, "ran") };
                rows.push(Row {
                    retry: None,
                    label: label.into(),
                    verb,
                    detail: command.clone(),
                });
                ran = true;
            }
            _ => {}
        }
    }
    if let Some(message) = &agent.message {
        rows.push(Row {
            retry: agent.retry.as_deref(),
            label: agent.name.into(),
            verb: "failed",
            detail: if agent.retry.is_some() {
                message.replace('\n', "\n      ")
            } else {
                message.clone()
            },
        });
    } else if rows.is_empty() {
        rows.push(Row {
            retry: None,
            label: agent.name.into(),
            verb: "configured",
            detail: agent.reason.clone().unwrap_or_default(),
        });
    }
    rows
}

pub(in crate::init) fn sections(
    catalog: &Catalog,
    paths: &Paths<'_>,
    result: &Install<'_>,
    targets: &[(&str, Profile)],
) {
    let p = Printer::new(catalog, result.options.no_color);
    let rows: Vec<_> = result
        .agents
        .iter()
        .filter(|a| a.manual_action.is_none())
        .flat_map(|a| agent_rows(a, paths))
        .collect();
    p.section("MCP", &rows);
    let Some(g) = &result.guidance else { return };
    let owners = guidance::owners(targets, result.options.scope, paths);
    let mut skills = Vec::new();
    let mut blocks = Vec::new();
    for change in g.changes.iter().flatten() {
        if let Change::File {
            kind, path, change, ..
        } = change
        {
            let skill = *kind == "skill";
            let label = match owners.get(path).map(Vec::as_slice) {
                Some([id]) => format!(
                    "{} {}",
                    catalog.hosts[*id].name,
                    if skill { "skill" } else { "guidance" }
                ),
                Some(_) if skill => "Shared Agent Skill".into(),
                Some(_) => "Shared agent guidance".into(),
                None => "GitHits guidance".into(),
            };
            let rows = if skill { &mut skills } else { &mut blocks };
            rows.push(Row {
                retry: None,
                label,
                verb: change,
                detail: paths.display(path),
            });
        }
    }
    p.section("Skills", &skills);
    p.section("Agent guidance files", &blocks);
    if let Some(notice) = &g.notice {
        p.prose(&format!("  {notice}"));
    }
    if matches!(g.status, Status::Skipped | Status::Failed) {
        p.section(
            "Guidance",
            &[Row {
                retry: g.retry.as_deref(),
                label: "GitHits guidance".into(),
                verb: if g.status == Status::Skipped {
                    "skipped"
                } else {
                    "failed"
                },
                detail: g.message.clone(),
            }],
        );
    }
}

pub(super) fn transport(local: Vec<&str>, remote: Vec<&str>, show_tools: bool) -> String {
    let tools = |group| {
        if show_tools {
            format!(" for {}", names(group))
        } else {
            String::new()
        }
    };
    let mut parts = Vec::new();
    if !local.is_empty() {
        parts.push(format!(
            "local stdio MCP command `{}`{}",
            INVOCATION.join(" "),
            tools(local)
        ));
    }
    if !remote.is_empty() {
        parts.push(format!("remote MCP at {DEFAULT_MCP_URL}{}", tools(remote)));
    }
    parts.join("; ")
}

pub(super) fn summary(p: &Printer, catalog: &Catalog, result: &Install<'_>, installed: bool) {
    let mut groups = indexmap::IndexMap::new();
    let requested = result.requested();
    for a in result
        .agents
        .iter()
        .filter(|a| a.usable() && a.requested == requested)
    {
        // The outcome already reports plugin enablement. Codex exposes no endpoint.
        if a.id == "codex-cli" && a.plugin.is_some() {
            continue;
        }
        // A plugin names its own server; describe it by the plugin instead.
        let key = match &a.plugin {
            Some(plugin) => format!("plugin:{plugin}"),
            None => catalog.hosts[a.id]
                .server_name(result.options.scope)
                .to_string(),
        };
        let (local, remote) = groups
            .entry(key)
            .or_insert_with(|| (Vec::new(), Vec::new()));
        if a.hosted {
            remote.push(a.name);
        } else {
            local.push(a.name);
        }
    }
    if groups.is_empty() {
        return;
    }
    for (key, (local, remote)) in groups {
        let verb = if let Some(plugin) = key.strip_prefix("plugin:") {
            format!("MCP server from the {plugin} plugin already configured")
        } else if installed {
            format!("Configured MCP server \"{key}\"")
        } else {
            format!("MCP server \"{key}\" already configured")
        };
        for (n, line) in p
            .wrap(&format!("    {verb}: {}", transport(local, remote, true)))
            .iter()
            .enumerate()
        {
            if n == 0 {
                println!("  {} {}", p.style("✓", 32), &line[4..]);
            } else {
                println!("{line}");
            }
        }
    }
}

pub(in crate::init) fn completion(catalog: &Catalog, paths: &Paths<'_>, result: &Install<'_>) {
    let p = Printer::new(catalog, result.options.no_color);
    for manual in result
        .agents
        .iter()
        .filter_map(|a| a.manual_action.as_ref())
    {
        if result.agents.len() > 1 {
            println!();
        }
        println!("  External action required:");
        for line in &manual.instructions {
            p.prose(&format!("  {line}"));
        }
        println!();
    }
    if result.agents.iter().all(|a| a.manual_action.is_some()) {
        return;
    }
    let mut usable = result.agents.iter().filter(|a| a.usable());
    let plugin_only = matches!((usable.next(), usable.next()),
        (Some(a), None) if a.id == "codex-cli" && a.plugin.is_some());
    println!();
    if result.failed() {
        println!("GitHits MCP installation completed with errors.");
    } else {
        let installed = result.agents.iter().any(|a| a.status == Status::Success);
        println!(
            "{}",
            if installed {
                "GitHits MCP installation complete."
            } else {
                "GitHits MCP was already configured."
            }
        );
        if !plugin_only {
            println!();
            summary(&p, catalog, result, installed);
        }
    }
    println!();
    let project = result.options.scope == Scope::Project;
    if let Some(notice) = result.copilot_notice() {
        p.prose(&format!("  {notice}"));
        println!();
    }
    if result.shared_skills(paths) {
        p.shared_skills(project);
    }
    if result.changed() {
        p.prose(&format!("  {}", reload(result.options.scope)));
        println!();
    }
    let advice = failed_sign_in_advice(result);
    if !advice.is_empty() {
        p.prose(&advice);
    }
    if result.requested() && result.auth == Auth::NotApplicable {
        p.remote(
            result
                .remote()
                .map(|a| (a.id, a.name, a.plugin.is_some(), a.sign_in.as_deref())),
        );
    } else {
        match &result.auth {
            Auth::Local(status @ (StagedStatus::Required | StagedStatus::Unsaved(_))) => {
                let (login, no_browser) = login_commands(status);
                p.prose("  Authentication is still required before agents can use GitHits.");
                println!("\n  Agent instruction:\n\n  Ask the user:");
                p.prose(&format!("    \"GitHits needs to open a browser sign-in page. The sign-in happens in your browser, not in this chat or terminal. I will not see or handle your credentials. Should I run `{login}` now?\""));
                println!("\n  If the user approves, run:\n    {}", p.command(login));
                println!(
                    "\n  If the browser cannot open, run:\n    {}",
                    p.command(no_browser)
                );
            }
            Auth::Local(StagedStatus::InvalidOverride(reason)) => {
                p.prose(&format!("  {}", invalid_override(reason)))
            }
            Auth::Local(StagedStatus::Configuration(reason)) => {
                p.prose(&format!("  {}", configuration_advice(reason)));
                println!("\n    {}\n", p.command(CHECK_SIGN_IN));
            }
            Auth::Local(StagedStatus::Unknown) => {
                p.prose("  GitHits MCP is installed. Sign-in status was not checked.");
                println!();
                p.prose("  If the user is not already signed in, ask before running:");
                println!("    {}", p.command(LOGIN));
            }
            Auth::Local(StagedStatus::Authenticated) => p.prose(&format!(
                "  GitHits MCP is installed{}. Local GitHits CLI authentication is active.",
                if project { " for this project" } else { "" }
            )),
            _ => {}
        }
        p.remote_with_login(
            result
                .remote()
                .map(|a| (a.id, a.name, a.plugin.is_some(), a.sign_in.as_deref())),
            None,
            !plugin_only,
        );
        if !result.requested() {
            p.prose(NO_CHANGES);
        }
        p.prose("  Verify the setup without running init again:");
        println!("    {} --json", result.options.command(None));
    }
    p.troubleshooting();
    println!();
}

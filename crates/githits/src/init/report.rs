//! Structured setup reporting and the corresponding agent-facing terminal output.

use super::command::{Entry, Manual, Options};
use super::{Catalog, Scope};
use crate::auth::DEFAULT_MCP_URL;
use indexmap::IndexSet;
use serde_json::json;
use std::process::ExitCode;

pub(super) mod text;
pub(super) use text::{plain, text};

const REVIEW: [&str; 3] = [
    "GitHits queries and public package, repository, and documentation targets are sent to GitHits services for processing.",
    "Setup does not upload your local workspace.",
    "After setup, open a new coding agent session to load any changes. You do not need to restart the terminal or machine.",
];
const WARNING: &str = "Do not run `githits init -y` or `githits init --yes` unless the user explicitly asks to configure every detected tool.";
const CURSOR_UI: &str =
    "In Cursor, open Customize > MCPs, select GitHits and follow the sign-in prompts.";
const CURSOR_LOGIN: &str = "agent mcp login GitHits";
const NO_TOOLS: &str =
    "Tell the user to install a supported coding tool, then run detection again.";

pub(super) fn manual<'a>(url: &'a str, name: &str, legacy: bool) -> Manual<'a> {
    let mut instructions=vec![
        format!("{name}: connect through the Claude directory: {url}"),
        "Open this page, choose Connect or Install, and complete sign-in in Claude. Then verify GitHits tools in a new Claude conversation.".into(),
    ];
    if legacy {
        instructions.push("Existing Claude Desktop local GitHits configuration was retained; legacy cleanup is available through githits uninstall.".into());
    }
    instructions.push("The connector needs action in Claude; do not retry CLI installation to activate it. Disconnect the connector in Claude's connector settings.".into());
    Manual { url, instructions }
}

fn action(id: &str, name: &str) -> String {
    match id {
        "claude-code" => "Open /mcp in Claude Code and authenticate githits.",
        "codex-cli" => "Run `codex mcp login githits`.",
        "gemini-cli" => "Run `/mcp auth githits` in Gemini CLI.",
        "pi" => "Run `/mcp-auth GitHits` in Pi.",
        "opencode" => "Run `opencode mcp auth GitHits`.",
        "kilo-code" => "Run `kilo mcp auth GitHits`.",
        _ => {
            return format!(
                "Open {name}'s MCP settings and use Authenticate/Authorize for GitHits."
            );
        }
    }
    .into()
}

pub(super) fn verification(id: &str, name: &str) -> Vec<String> {
    if id == "cursor" {
        return vec![
            format!("Cursor manages sign-in for hosted GitHits at {DEFAULT_MCP_URL}."),
            CURSOR_UI.into(),
            format!("If you use Cursor CLI, sign in with `{CURSOR_LOGIN}`."),
            "Verify with `agent mcp list` and `agent mcp list-tools GitHits`, then open a new Cursor Agent chat and check that GitHits tools are available.".into(),
        ];
    }
    vec![
        format!("{name} uses {DEFAULT_MCP_URL}; authentication is managed by the host."),
        action(id, name),
        "Open a new agent session and verify that GitHits tools are available.".into(),
    ]
}

fn pending(entries: &[Entry<'_>]) -> bool {
    entries
        .iter()
        .any(|e| e.needs_recovery() || e.status == "manual_action_required")
}

fn configured_tools(entries: &[Entry<'_>]) -> String {
    let names = entries
        .iter()
        .filter(|e| e.status == "already_configured")
        .map(|e| e.name)
        .collect::<Vec<_>>()
        .join(", ");
    format!("Tell the user that GitHits MCP is already configured for {names}.")
}

fn configured(entries: &[Entry<'_>]) -> Vec<String> {
    let mut result = vec![if pending(entries) {
        configured_tools(entries)
    } else {
        "Tell the user that GitHits MCP is already configured for detected tools.".into()
    }];
    for (status, message) in [
        (
            "not_requested",
            "Tell the user that supporting guidance was not requested.",
        ),
        (
            "already_configured",
            "Tell the user that requested supporting guidance is already configured for tools with verified guidance targets.",
        ),
        (
            "not_supported",
            "Tell the user that some detected tools do not have a verified supporting-guidance target.",
        ),
    ] {
        if entries
            .iter()
            .any(|e| e.status == "already_configured" && e.guidance_status == status)
        {
            result.push(message.into());
        }
    }
    result
}

fn instructions(entries: &[Entry<'_>], options: Options) -> Vec<String> {
    let has = |status: &str| entries.iter().any(|e| e.status == status);
    if entries.iter().all(|e| e.status == "not_detected") {
        return vec![
            "No supported AI coding tools were detected.".into(),
            NO_TOOLS.into(),
        ];
    }
    let actionable = entries.iter().any(Entry::actionable);
    if !actionable && !has("already_configured") && !has("unsupported_project_config") {
        return vec![]; // Added once below with the remaining per-host instructions.
    }
    let mut lines = vec!["Show detected tools to the user.".to_string()];
    if actionable {
        if options.scope == Scope::Project {
            lines.push("Explain that project-level install writes MCP config files into the current repo and those files may be committed.".into());
            lines.push("Do not offer agent IDs with unsupported_project_config status for project install.".into());
        }
        lines.push("Before asking for install approval, show the user this install review:".into());
        lines.extend(REVIEW.map(String::from));
        lines.push(
            "Ask which actionable tools should receive GitHits MCP setup or guidance repair."
                .into(),
        );
        lines.push("Only run --install-agents with user-approved IDs.".into());
    } else {
        let unsupported = has("unsupported_project_config");
        if !unsupported || has("already_configured") {
            lines.push("Before authentication, show the user this install review:".into());
            lines.extend(REVIEW.map(String::from));
        }
        if unsupported {
            if pending(entries) {
                if has("already_configured") {
                    lines.push(configured_tools(entries));
                }
            } else {
                lines.push(if has("already_configured") {
                    "Explain that GitHits is already configured for detected project-configurable tools."
                } else {"Explain that no detected tools have verified project-level MCP support."}.into());
            }
            lines.push("Explain that tools with unsupported_project_config status cannot be installed with --project.".into());
            lines.push("Do not ask the user to choose project install IDs.".into());
            let user = Options {
                scope: Scope::User,
                ..options
            };
            lines.push(format!("Offer user-level detection with {} if they want GitHits for unsupported project tools.",user.command(None)));
        } else {
            lines.extend(configured(entries));
            if let Some(cursor) = entries
                .iter()
                .find(|e| e.id == "cursor" && e.status == "already_configured")
            {
                lines.extend(cursor.verification_instructions.iter().flatten().cloned());
            }
            lines.push("Do not ask the user to choose actionable IDs.".into());
        }
    }
    lines.push(WARNING.into());
    lines.push(format!("Do not run init again after a successful --install-agents run; verify with {} --json instead.",options.command(None)));
    lines
}

pub(super) fn json(entries: &[Entry<'_>], options: Options) {
    let ids = |status: &str| {
        entries
            .iter()
            .filter(|e| e.status == status)
            .map(|e| e.id)
            .collect::<Vec<_>>()
    };
    let actionable = entries
        .iter()
        .filter(|e| e.actionable())
        .map(|e| e.id)
        .collect::<Vec<_>>();
    let suggested = (!actionable.is_empty())
        .then(|| format!("{} --json", options.command(Some(&actionable.join(",")))));
    let mut lines: IndexSet<String> = entries
        .iter()
        .filter(|e| e.status == "needs_setup")
        .filter_map(|e| e.shared_config_notice.map(String::from))
        .collect();
    for entry in entries {
        if entry.needs_recovery()
            && let Some(reason) = &entry.reason
        {
            lines.insert(format!("{}: {reason}", entry.name));
        }
    }
    lines.extend(instructions(entries, options));
    for entry in entries {
        if entry.status == "manual_action_required"
            && let Some(manual) = &entry.manual_action
        {
            lines.extend(manual.instructions.iter().cloned());
        } else if entry.status == "already_configured" {
            lines.extend(entry.verification_instructions.iter().flatten().cloned());
        }
    }
    let value = json!({
        "mode":"detect-agents","scope":options.scope.label(),"setupProfile":options.mode(),
        "manualActionIds":ids("manual_action_required"),"agents":entries,
        "installableIds":ids("needs_setup"),"actionableIds":actionable,"guidanceRequested":options.guidance,
        "suggestedCommand":suggested,"instructions":lines
    });
    println!("{value:#}");
}

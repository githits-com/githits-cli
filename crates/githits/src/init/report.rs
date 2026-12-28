//! Structured setup reporting and the corresponding agent-facing terminal output.

use super::command::{Entry, Manual, Options};
use super::{
    Catalog, Paths, Profile, Scope, guidance,
    install::{Auth, Change, Install, Status},
};
use crate::auth::{DEFAULT_MCP_URL, StagedStatus, invalid_override};
use indexmap::IndexSet;
use serde_json::json;
use std::process::ExitCode;

pub(super) mod text;
pub(super) use text::{Terminal, completion, plain, sections, text, wrap_validation};

pub(super) const REVIEW: [&str; 3] = [
    "GitHits queries and public package, repository, and documentation targets are sent to GitHits services for processing.",
    "Setup does not upload your local workspace.",
    "After setup, open a new coding agent session to load any changes. You do not need to restart the terminal or machine.",
];
const WARNING: &str = "Do not run `githits init -y` or `githits init --yes` unless the user explicitly asks to configure every detected tool.";
const CURSOR_UI: &str =
    "On desktop, open Customize > MCPs, select GitHits and follow the sign-in prompts.";
const GROK_TUI: &str = "For the TUI, run `grok inspect` in your shell. If GitHits comes from .cursor/mcp.json, open /mcps, select GitHits and press i to sign in.";
const CURSOR_LOGIN: &str = "agent mcp login GitHits";
const NO_TOOLS: &str =
    "Tell the user to install a supported coding tool, then run detection again.";

pub(super) fn manual<'a>(url: &'a str, name: &str, legacy: bool) -> Manual<'a> {
    let mut instructions=vec![
        format!("{name}: connect through the Claude directory: {url}"),
        "Open this page, choose Connect or Install, and complete sign-in in Claude. Then verify GitHits tools in a new Claude conversation.".into(),
    ];
    if legacy {
        instructions.push("Existing Claude Desktop local GitHits configuration was retained; legacy cleanup is available through npx -y githits@latest uninstall.".into());
    }
    instructions.push("The connector needs action in Claude; do not retry CLI installation to activate it. To remove GitHits later, disconnect it in Claude's connector settings.".into());
    Manual { url, instructions }
}

fn action(id: &str, name: &str) -> String {
    match id {
        "claude-code" => "Open /mcp in Claude Code and authenticate githits.",
        "cline" => "Run `cline mcp` and choose Authorize OAuth for GitHits, or authorize GitHits in the Cline extension under MCP Servers.",
        "devin" => "Run `devin mcp login GitHits` or sign in from Devin Local MCP settings.",
        "github-copilot-cli" => "Open `/mcp` in GitHub Copilot CLI and sign in to GitHits.",
        "codex-cli" => "Run `codex mcp login githits`.",
        "gemini-cli" => "Run `/mcp auth githits` in Gemini CLI.",
        "google-antigravity" => {
            "Open `/mcp` in agy or MCP settings in the Antigravity app and sign in to GitHits."
        }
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

/// Why init leaves a connection to an enabled host plugin.
pub(super) fn plugin_reason(id: &str, plugin: &str) -> String {
    if id == "codex-cli" {
        return "The GitHits plugin is enabled in Codex CLI.".into();
    }
    format!("The {plugin} Claude Code plugin provides the GitHits MCP server.")
}

/// Shown instead of native CLI sign-in when a plugin provides the server.
fn plugin_auth(id: &str) -> &'static str {
    if id == "codex-cli" {
        "Open the GitHits plugin in ChatGPT and choose Connect if prompted."
    } else {
        "Open /mcp in Claude Code and authenticate the GitHits plugin server."
    }
}

/// `sign_in` replaces the host's standard sign-in step.
pub(super) fn verification(
    id: &str,
    name: &str,
    plugin: bool,
    sign_in: Option<&str>,
) -> Vec<String> {
    if id == "cursor" {
        return vec![
            format!("Grok Build manages sign-in for hosted GitHits at {DEFAULT_MCP_URL}."),
            CURSOR_UI.into(),
            GROK_TUI.into(),
            format!(
                "For the legacy Cursor CLI, sign in with `{CURSOR_LOGIN}` and verify with `agent mcp list` and `agent mcp list-tools GitHits`."
            ),
            "Open a new agent session and verify that GitHits tools are available.".into(),
        ];
    }
    let mut steps = vec![];
    if !plugin || id != "codex-cli" {
        steps.push(format!(
            "{name} connects to {DEFAULT_MCP_URL} and handles GitHits sign-in itself."
        ));
    }
    steps.push(if plugin {
        plugin_auth(id).into()
    } else {
        sign_in.map_or_else(|| action(id, name), str::to_owned)
    });
    steps.push("Open a new agent session and verify that GitHits tools are available.".into());
    steps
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

const LOGIN: &str = "npx -y githits@latest login";
const NO_BROWSER: &str = "npx -y githits@latest login --no-browser";
fn names(agents: Vec<&str>) -> String {
    match agents.as_slice() {
        [name] => name.to_string(),
        [a, b] => format!("{a} and {b}"),
        [others @ .., last] => format!("{}, and {last}", others.join(", ")),
        [] => String::new(),
    }
}

fn failed_sign_in_advice(result: &Install<'_>) -> String {
    let mut uncertain = Vec::new();
    let mut blocked = Vec::new();
    for agent in result.agents.iter().filter(|a| a.status == Status::Failed) {
        if agent.unconfirmed {
            uncertain.push(agent.name);
        } else if result.auth == Auth::NotApplicable {
            blocked.push(agent.name);
        }
    }
    let mut advice = Vec::new();
    match blocked.as_slice() {
        [] => (),
        [name] => advice.push(format!(
            "{name} was not set up. Fix the error above and retry, then sign in."
        )),
        _ => advice.push(format!(
            "{} were not set up. Fix the errors above and retry, then sign in.",
            names(blocked)
        )),
    }
    if !uncertain.is_empty() {
        advice.push(format!(
            "Could not confirm setup in {}. Check the result above before signing in.",
            names(uncertain)
        ));
    }
    advice.join(" ")
}

fn login_commands(status: &StagedStatus) -> (&'static str, &'static str) {
    // An older session can still look valid to login after a refresh failed to save.
    if matches!(status, StagedStatus::Unsaved(_)) {
        (
            "npx -y githits@latest login --force",
            "npx -y githits@latest login --force --no-browser",
        )
    } else {
        (LOGIN, NO_BROWSER)
    }
}

const NO_CHANGES: &str = "No MCP changes were needed; sign-in was not checked.";

fn reload(scope: Scope) -> &'static str {
    if scope == Scope::Project {
        "Open a new coding agent session in this project so it reloads project MCP configuration and any supporting instructions."
    } else {
        "Open a new coding agent session so it reloads MCP configuration and any supporting instructions."
    }
}

pub(super) const PLUGIN_TIMEOUT_GUIDANCE: &str =
    "Guidance was skipped because the Codex plugin check timed out. Run setup again to install it.";
pub(super) const CONFLICT_GUIDANCE: &str =
    "Skipped until the GitHits entry above is fixed. Running setup again installs it.";

fn guidance_instruction(result: &Install<'_>) -> String {
    let Some(g) = &result.guidance else {
        return "Supporting instructions were intentionally not installed. If the user later asks for them, rerun staged install without --no-guidance.".into();
    };
    match g.status {
        Status::Success => "GitHits supporting instructions were installed or updated.".into(),
        Status::AlreadyConfigured => {
            "GitHits supporting instructions were already configured.".into()
        }
        Status::Skipped
            if g.message == CONFLICT_GUIDANCE || g.message == PLUGIN_TIMEOUT_GUIDANCE =>
        {
            g.message.clone()
        }
        Status::Skipped => format!(
            "No verified guidance target exists for the selected tools: {}. Rerunning the same command will not install supporting instructions.",
            g.message
        ),
        Status::Failed if g.retry.is_some() => {
            format!("Supporting instruction installation failed: {}", g.message)
        }
        Status::Failed => format!(
            "Supporting instruction installation failed: {}. Resolve the reported guidance failure before retrying.",
            g.message
        ),
        Status::ManualActionRequired => unreachable!(),
    }
}

const CHECK_SIGN_IN: &str = "npx -y githits@latest auth status";

fn configuration_advice(reason: &str) -> String {
    if let Some(fix) = reason.strip_suffix(", then run the command again.") {
        format!("{fix}, then check your sign-in:")
    } else {
        format!("{reason} After fixing it, check your sign-in:")
    }
}

pub(super) fn install_json(result: &Install<'_>) {
    let options = result.options;
    let requested = result.requested();
    let blocked = requested && result.auth == Auth::NotApplicable;
    let advice = failed_sign_in_advice(result);
    let auth = match &result.auth {
        Auth::Cursor => {
            json!({"required":null,"status":"managed_by_cursor","loginCommand":CURSOR_LOGIN,"verificationCommands":["agent mcp list","agent mcp list-tools GitHits"]})
        }
        Auth::Hosted => json!({"required":null,"status":"managed_by_host"}),
        Auth::Local(StagedStatus::Authenticated) => {
            json!({"required":false,"status":"authenticated"})
        }
        Auth::Local(status @ (StagedStatus::Required | StagedStatus::Unsaved(_))) => {
            let (login, no_browser) = login_commands(status);
            json!({"required":true,"status":"required","command":login,"noBrowserCommand":no_browser})
        }
        Auth::Local(StagedStatus::InvalidOverride(reason)) => {
            json!({"required":null,"status":"not_checked","reason":invalid_override(reason)})
        }
        Auth::Local(StagedStatus::Configuration(reason)) => {
            let reason = format!("{}\n{CHECK_SIGN_IN}", configuration_advice(reason));
            json!({"required":null,"status":"not_checked","reason":reason})
        }
        Auth::Local(StagedStatus::Unknown) => {
            json!({"required":null,"status":"not_checked","command":LOGIN,"noBrowserCommand":NO_BROWSER})
        }
        Auth::NotApplicable => {
            json!({"required":false,"status":"not_applicable","reason":if blocked {advice.as_str()} else {NO_CHANGES}})
        }
    };
    let verify = format!(
        "Do not run init again after a successful --install-agents run; verify with {} --json instead.",
        options.command(None)
    );
    let mut lines = IndexSet::new();
    if !blocked && !advice.is_empty() {
        lines.insert(advice.clone());
    }
    if let Some(notice) = result.copilot_notice() {
        lines.insert(notice.to_owned());
    }
    if let Some(notice) = result.guidance.as_ref().and_then(|g| g.notice.as_ref()) {
        lines.insert(notice.clone());
    }
    if result.changed() {
        lines.insert(reload(options.scope).to_owned());
    }
    let local = matches!(result.auth, Auth::Local(_));
    if local && result.remote().any(|a| a.id == "cursor") {
        lines.extend(verification("cursor", "Grok Build (Cursor)", false, None));
    }
    if let Auth::Local(status @ (StagedStatus::Required | StagedStatus::Unsaved(_))) = &result.auth
    {
        let (login, _) = login_commands(status);
        lines.insert(format!("Ask the user before running {login}."));
        lines.insert("Browser sign-in happens outside chat and terminal input.".into());
        lines.insert(
            "Do not ask the user to paste passwords, tokens, cookies, or GitHits sign-in codes into chat."
                .into(),
        );
    } else if let Auth::Local(StagedStatus::InvalidOverride(reason)) = &result.auth {
        lines.insert(invalid_override(reason));
    } else if let Auth::Local(StagedStatus::Configuration(reason)) = &result.auth {
        lines.insert(format!("{}\n{CHECK_SIGN_IN}", configuration_advice(reason)));
    } else if result.auth == Auth::Local(StagedStatus::Unknown) {
        lines.insert("Sign-in status was not checked.".into());
        lines.insert(format!(
            "If the user is not already signed in, ask before running {LOGIN}."
        ));
    }
    lines.insert(guidance_instruction(result));
    if blocked {
        lines.insert(advice);
    }
    if local {
        lines.insert(verify.clone());
    }
    let remote: Vec<_> = result
        .remote()
        .map(|a| {
            let instructions = verification(a.id, a.name, a.plugin.is_some(), a.sign_in.as_deref());
            lines.extend(instructions.iter().cloned());
            json!({"id":a.id,"instructions":instructions})
        })
        .collect();
    for manual in result
        .agents
        .iter()
        .filter_map(|a| a.manual_action.as_ref())
    {
        lines.extend(manual.instructions.iter().cloned());
    }
    if !blocked {
        lines.insert(verify);
    }
    let value = json!({"mode":"install-agents","scope":options.scope.label(),"setupProfile":options.mode(),"outcomes":result.agents,"guidance":result.guidance,"auth":auth,"remoteAuth":remote,"instructions":lines});
    println!("{value:#}");
}
pub(super) fn file_issue(
    path: &std::path::Path,
    error: &super::config::file::Error,
    paths: &Paths<'_>,
    unchanged: Option<&str>,
) -> Option<String> {
    use super::config::file;
    let name = paths.display(path);
    let action = if unchanged.is_some() {
        "configure"
    } else {
        "check"
    };
    let detail = unchanged.map(|msg| format!("{msg} ")).unwrap_or_default();
    Some(match error {
        file::Error::Locations(other) => format!(
            "Check the paths `{name}` and `{}`. {detail}Resolve the configuration conflict by keeping GitHits in one file",
            paths.display(other)
        ),
        file::Error::NonExactAlias(key) => format!(
            "`{name}` already contains an entry named `{key}`. {detail}Rename `{key}` to `githits` or remove it"
        ),
        file::Error::Duplicates(keys) => {
            if let [first, second] = keys.as_slice() {
                let conflict = if first == second {
                    format!("lists `{first}` twice")
                } else {
                    format!("contains both `{first}` and `{second}`")
                };
                format!("`{name}` {conflict}. {detail}Remove one GitHits entry")
            } else {
                let names = keys
                    .iter()
                    .map(|k| format!("`{k}`"))
                    .collect::<Vec<_>>()
                    .join(", ");
                format!(
                    "`{name}` lists multiple GitHits entries ({names}). {detail}Keep only one GitHits entry"
                )
            }
        }
        file::Error::InvalidUtf8 => {
            format!("`{name}` is not valid UTF-8 text. {detail}Save it as UTF-8")
        }
        file::Error::Dangling { link, target } => {
            let folder = link != path;
            let target = paths.display(target);
            let link = paths.display(link);
            let context = if folder {
                format!("Cannot {action} `{name}`. ")
            } else {
                String::new()
            };
            let restore = if folder {
                format!("the `{target}` folder")
            } else {
                format!("`{target}`")
            };
            format!(
                "{context}The link `{link}` points to `{target}`, which is missing. {detail}Restore {restore} or remove the link"
            )
        }
        _ => return None,
    })
}

pub(super) fn pi_executable(binary: &str) -> String {
    if binary == "pi" {
        binary.to_owned()
    } else if cfg!(windows) {
        format!("& '{}'", binary.replace('\'', "''"))
    } else {
        format!("'{}'", binary.replace('\'', "'\"'\"'"))
    }
}

pub(super) fn codex_check(paths: &Paths<'_>) -> String {
    codex_command(paths, "codex mcp get githits")
}

fn codex_command(paths: &Paths<'_>, command: &str) -> String {
    let location = (paths.variable)("CODEX_HOME")
        .filter(|home| !home.is_empty() && std::path::Path::new(home).is_relative())
        .map(|home| {
            format!(
                " with `CODEX_HOME` set to `{}`,",
                super::join(paths.cwd, &home).display()
            )
        })
        .unwrap_or_default();
    format!("From your home folder,{location} run `{command}`")
}

pub(super) fn check_failure(
    host: &str,
    paths: &Paths<'_>,
    check: &super::status::FailedCheck,
    after: Option<super::Action>,
) -> String {
    use super::{Action, status::FailedCheck};
    let lead = match after {
        Some(Action::Install) => format!("Could not confirm GitHits setup in {host}."),
        Some(Action::Remove) => format!("Could not confirm GitHits removal from {host}."),
        None => format!("Could not check {host}."),
    };
    let (action, purpose) = match check {
        FailedCheck::CodexPluginTimeout { marketplace } => {
            return format!(
                "The Codex plugin check timed out. {} and wait for it to finish",
                codex_command(
                    paths,
                    &format!("codex plugin list --marketplace {marketplace}")
                )
            );
        }
        FailedCheck::Codex => (codex_check(paths), "to check the GitHits entry"),
        FailedCheck::Pi(binary, scope) => (
            format!("Run `{} list`", pi_executable(&binary.to_string_lossy())),
            if *scope == Scope::User {
                "to check whether pi-mcp-adapter is listed under User packages"
            } else {
                "to check whether pi-mcp-adapter is listed"
            },
        ),
        FailedCheck::File { path, detail } => {
            use super::config::file::{Diagnostic, Error};
            let name = paths.display(path);
            return match detail {
                Some(Diagnostic::Locations(other)) => format!(
                    "{lead} {}",
                    file_issue(path, &Error::Locations(other.clone()), paths, None).unwrap()
                ),
                Some(Diagnostic::Encoding) => format!(
                    "{lead} {}",
                    file_issue(path, &Error::InvalidUtf8, paths, None).unwrap()
                ),
                Some(Diagnostic::Syntax(reason)) => {
                    format!("{lead} `{name}` {reason}. Fix the file")
                }
                None => {
                    format!("{lead} Check permissions, syntax and the GitHits entry in `{name}`")
                }
            };
        }
    };
    format!(
        "{lead} {action} {}",
        if after.is_some() {
            purpose
        } else {
            "to see the error"
        }
    )
}

pub(super) fn disabled(path: &str) -> String {
    format!("Re-enable or remove the disabled `githits` entry in `{path}`.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_timeout_retries_the_same_marketplace_and_profile() {
        let cwd = std::path::Path::new("workspace");
        let paths = Paths {
            home: cwd,
            cwd,
            variable: &|key| (key == "CODEX_HOME").then(|| "profile".to_owned()),
        };
        let check = super::super::status::FailedCheck::CodexPluginTimeout {
            marketplace: "example".into(),
        };
        let reason = check_failure("Codex CLI", &paths, &check, None);
        assert!(reason.contains("Codex plugin check timed out"));
        assert!(reason.contains("codex plugin list --marketplace example"));
        assert!(reason.contains(&cwd.join("profile").display().to_string()));
    }

    #[test]
    fn only_unsaved_sessions_need_forced_login() {
        assert_eq!(login_commands(&StagedStatus::Required), (LOGIN, NO_BROWSER));
        assert_eq!(
            login_commands(&StagedStatus::Unsaved(crate::auth::StorageMode::File)),
            (
                "npx -y githits@latest login --force",
                "npx -y githits@latest login --force --no-browser"
            )
        );
    }
}

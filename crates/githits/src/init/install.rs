//! Staged setup: validate the entire selection, then run each accepted host once.
use super::command::{Manual, Options};
use super::config::file;
use super::executor::{self, Outcome, Preview};
use super::guidance::{self, mutation};
use super::status::{Check, Scan, State};
use super::{Action, Catalog, Method, Paths, Profile, Scope, report};
use crate::auth::StagedStatus;
use indexmap::{IndexMap, IndexSet};
use serde::Serialize;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

type Scans<'a> = IndexMap<&'a str, Scan>;

fn validate<'a>(
    catalog: &Catalog,
    scans: &Scans<'_>,
    raw: &'a str,
    paths: &Paths<'_>,
    options: Options,
    json: bool,
) -> Result<Vec<&'a str>, ExitCode> {
    let ids: IndexSet<_> = raw
        .split(',')
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .collect();
    let mut detected = Vec::new();
    for group in 0..3 {
        for (&id, scan) in scans {
            let category = match scan.state {
                State::Checked(Check::Configured) => 1,
                State::Checked(_) => 0,
                State::Manual { .. } => 2,
                _ => continue,
            };
            if category == group {
                detected.push(id);
            }
        }
    }
    let reject = |mut message: String| {
        // A dangling directory can itself be the missing availability signal.
        for (&id, scan) in scans {
            if scan.state != State::NotDetected || !ids.contains(id) {
                continue;
            }
            let Some(route) = catalog.route(&catalog.hosts[id], paths, options.scope, scan.profile)
            else {
                continue;
            };
            if route.directory_url.is_some() || route.method == Method::Cli {
                continue;
            }
            if let Err(error @ file::Error::Dangling { .. }) = file::destination(&route.path) {
                let retry_ids = ids
                    .iter()
                    .copied()
                    .filter(|&item| item == id || detected.contains(&item))
                    .collect::<Vec<_>>()
                    .join(",");
                let retry = options.command(Some(&retry_ids));
                let issue =
                    report::file_issue(&route.path, &error, paths, Some("Nothing was changed."))
                        .expect("dangling link");
                let detail = format!("{issue}, then run setup again:");
                message.push('\n');
                if json {
                    message.push_str(&format!("{detail}\n{retry} --json"));
                } else {
                    message.push_str(&report::wrap_validation(catalog, &detail));
                    message.push_str(&format!("\n\n  {retry}"));
                }
            }
        }
        if json {
            eprintln!(
                "{}",
                json!({"error":message,"code":"INVALID_ARGUMENT","retryable":false,"detectedIds":detected})
            );
        } else {
            eprintln!("{message}");
        }
        Err(ExitCode::FAILURE)
    };
    if ids.is_empty() {
        let detail = if detected.is_empty() {
            "No supported agents are currently detected.".to_string()
        } else {
            format!("Detected IDs: {}.", detected.join(", "))
        };
        return reject(format!("Provide at least one agent ID. {detail}"));
    }
    let mut missing = Vec::new();
    let mut unknown = Vec::new();
    let mut unsupported = Vec::new();
    for &id in &ids {
        match scans.get(id).map(|scan| scan.state) {
            None => unknown.push(id),
            Some(State::NotDetected) => missing.push(id),
            Some(State::Unsupported) => unsupported.push(format!(
                "{id}: {}",
                catalog.hosts[id]
                    .unsupported
                    .as_deref()
                    .expect("project reason")
            )),
            _ => {}
        }
    }
    let plural = |count| if count == 1 { "" } else { "s" };
    if !unknown.is_empty() {
        return reject(format!(
            "Unsupported agent ID{}: {}.",
            plural(unknown.len()),
            unknown.join(", ")
        ));
    }
    if !unsupported.is_empty() {
        return reject(format!(
            "Agent ID{} cannot use project-level install: {}.",
            plural(unsupported.len()),
            unsupported.join("; ")
        ));
    }
    if !missing.is_empty() {
        let list = if detected.is_empty() {
            "none".into()
        } else {
            detected.join(", ")
        };
        return reject(format!(
            "Agent ID{} not detected: {}. Detected IDs: {list}.",
            plural(missing.len()),
            missing.join(", ")
        ));
    }
    Ok(ids.into_iter().collect())
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Status {
    Success,
    AlreadyConfigured,
    Failed,
    ManualActionRequired,
    Skipped,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum Change {
    File {
        #[serde(rename = "replacedKey", skip_serializing_if = "Option::is_none")]
        replaced_key: Option<String>,
        kind: &'static str,
        #[serde(serialize_with = "report_path")]
        path: PathBuf,
        change: &'static str,
    },
    Command {
        kind: &'static str,
        command: String,
        change: &'static str,
    },
}

// Filesystem paths need not be UTF-8. Match terminal display at the JSON
// boundary without changing the native path used to edit or compare files.
fn report_path<S: serde::Serializer>(path: &Path, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(&path.display())
}

impl Change {
    fn command(command: String, ran: bool) -> Self {
        Self::Command {
            kind: "command",
            command,
            change: if ran { "ran" } else { "unchanged" },
        }
    }
    fn config(path: PathBuf, change: file::Change, alias: Option<&str>) -> Self {
        Self::File {
            replaced_key: alias
                .filter(|_| change == file::Change::Updated)
                .map(str::to_owned),
            kind: "config-file",
            path,
            change: match change {
                file::Change::Created => "created",
                file::Change::Updated => "updated",
                file::Change::Unchanged => "unchanged",
            },
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Agent<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip)]
    pub retry: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changes: Option<Vec<Change>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_action: Option<Manual<'a>>,
    #[serde(skip)]
    pub blocks_guidance: bool,
    #[serde(skip)]
    pub hosted: bool,
    #[serde(skip)]
    pub requested: bool,
    #[serde(skip)]
    pub unconfirmed: bool,
    #[serde(skip)]
    pub checked: Option<String>,
    /// Host plugin that provides GitHits and owns sign-in.
    #[serde(skip)]
    pub plugin: Option<String>,
    /// Sign-in step that replaces the host's standard one.
    #[serde(skip)]
    pub sign_in: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl Agent<'_> {
    pub fn usable(&self) -> bool {
        matches!(self.status, Status::Success | Status::AlreadyConfigured)
    }
}

#[derive(Serialize)]
pub(super) struct Guidance {
    #[serde(skip)]
    pub notice: Option<String>,
    pub status: Status,
    pub message: String,
    #[serde(skip)]
    pub retry: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changes: Option<Vec<Change>>,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub(super) enum Auth {
    Cursor,
    Hosted,
    Local(StagedStatus),
    NotApplicable,
}

pub(super) struct Install<'a> {
    pub options: Options,
    pub agents: Vec<Agent<'a>>,
    pub guidance: Option<Guidance>,
    pub auth: Auth,
}

impl Install<'_> {
    pub fn copilot_notice(&self) -> Option<&'static str> {
        if self.options.scope == Scope::Project
            && self.agents.iter().flat_map(|agent| agent.changes.iter().flatten()).any(|change|
                matches!(change, Change::File { path, change: "created", .. }
                    if path.ends_with(".mcp.json") && path.with_file_name(".github").join("mcp.json").exists()))
        {
            return Some("Copilot CLI now reads .mcp.json instead of .github/mcp.json. Check the shared file for other servers you still need.");
        }
        None
    }

    pub fn requested(&self) -> bool {
        self.agents.iter().any(|a| a.requested)
    }
    pub fn failed(&self) -> bool {
        self.agents.iter().any(|a| a.status == Status::Failed)
            || self
                .guidance
                .as_ref()
                .is_some_and(|g| g.status == Status::Failed)
    }
    pub fn changed(&self) -> bool {
        // A failed verification can still leave changes to reload.
        let changed = |status: Status, changes: &Option<Vec<Change>>| {
            changes.as_ref().map_or(status == Status::Success, |items| {
                items.iter().any(|item| match item {
                    Change::File { change, .. } | Change::Command { change, .. } => {
                        *change != "unchanged"
                    }
                })
            })
        };
        self.agents.iter().any(|a| changed(a.status, &a.changes))
            || self
                .guidance
                .as_ref()
                .is_some_and(|g| changed(g.status, &g.changes))
    }
    pub fn remote(&self) -> impl Iterator<Item = &Agent<'_>> {
        self.agents.iter().filter(|a| a.usable() && a.hosted)
    }
    pub fn shared_skills(&self, paths: &Paths<'_>) -> bool {
        let shared = self.base(paths).join(".agents/skills");
        self.guidance.as_ref().is_some_and(|g| {
            g.status != Status::Failed && g.changes.iter().flatten().any(|change| {
                matches!(change, Change::File { kind: "skill", path, .. } if path.starts_with(&shared))
            })
        })
    }

    pub fn base<'a>(&self, paths: &'a Paths<'_>) -> &'a Path {
        if self.options.scope == Scope::Project {
            paths.cwd
        } else {
            paths.home
        }
    }

    // Failed local changes must not turn a hosted success into a CLI login prompt.
    async fn authentication(
        &self,
        check: impl Future<Output = Result<StagedStatus, crate::Failure>>,
    ) -> Result<Auth, crate::Failure> {
        let requested = self.requested();
        let mut hosted = None;
        for agent in self
            .agents
            .iter()
            .filter(|a| a.usable() && a.requested == requested)
        {
            if !agent.hosted {
                if !requested {
                    return Ok(Auth::NotApplicable);
                }
                return check.await.map(Auth::Local);
            }
            hosted = Some(if agent.id == "cursor" && hosted.is_none() {
                Auth::Cursor
            } else {
                Auth::Hosted
            });
        }
        Ok(hosted.unwrap_or(Auth::NotApplicable))
    }
}

fn verification(name: &str, state: State) -> String {
    let reason = match state {
        State::Checked(Check::Disabled) => {
            "the githits entry is disabled. Re-enable or remove it, then run init again."
        }
        State::Checked(Check::NonCanonical) => {
            "the githits entry is present but does not match the expected setup."
        }
        State::Checked(Check::NotConfigured) => "not configured after setup.",
        _ => "agent not detected after setup.",
    };
    format!("{name} verification failed: {reason}")
}

fn check_failure(
    agent: &mut Agent<'_>,
    paths: &Paths<'_>,
    check: &super::status::FailedCheck,
    after: bool,
    retry: String,
    json: bool,
) {
    use super::status::FailedCheck;
    if matches!(
        check,
        FailedCheck::CodexPluginTimeout { .. }
            | FailedCheck::File {
                detail: Some(file::Diagnostic::Locations(_)),
                ..
            }
    ) {
        agent.blocks_guidance = true;
    }
    let mut detail =
        report::check_failure(agent.name, paths, check, after.then_some(Action::Install));
    if after && !matches!(check, super::status::FailedCheck::File { .. }) {
        detail.push_str(". If it is missing, run setup again:");
    } else {
        detail.push_str(", then run setup again:");
    }
    if json {
        detail.push_str(&format!("\n{retry} --json"));
    } else {
        agent.retry = Some(retry);
    }
    agent.status = Status::Failed;
    agent.unconfirmed = after;
    agent.message = Some(detail);
}

fn file_failure(
    path: &Path,
    error: &file::Error,
    paths: &Paths<'_>,
    retry: String,
    unchanged: &str,
    json: bool,
) -> (String, Option<String>) {
    if let Some(issue) = report::file_issue(path, error, paths, Some(unchanged)) {
        let mut detail = format!("{issue}, then run setup again:");
        if json {
            detail.push_str(&format!("\n{retry} --json"));
        }
        return (detail, Some(retry));
    }
    let name = paths.display(path);
    let detail = match error {
        file::Error::Read(err) => format!("Cannot read {name}: {err}"),
        file::Error::Write(err) => format!("Failed to configure {name}: {err}"),
        file::Error::InvalidConfig(Some(detail)) => {
            format!("`{name}` {detail}. It was left unchanged. Fix the file, then run setup again.")
        }
        _ => format!("Cannot update {name}. File left unchanged."),
    };
    (detail, None)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Output {
    Terminal,
    StagedText,
    StagedJson,
}

async fn install_agent<'a>(
    catalog: &'a Catalog,
    paths: &Paths<'_>,
    options: Options,
    id: &'a str,
    scan: &Scan,
    multiple: bool,
    output: Output,
) -> Agent<'a> {
    let json = output == Output::StagedJson;
    let host = &catalog.hosts[id];
    let mut agent = Agent {
        id,
        name: &host.name,
        blocks_guidance: false,
        hosted: host.http(scan.profile),
        requested: false,
        unconfirmed: false,
        status: Status::AlreadyConfigured,
        message: None,
        retry: None,
        changes: None,
        manual_action: None,
        checked: None,
        plugin: scan.plugin.clone(),
        sign_in: scan.sign_in(),
        reason: None,
    };
    // The plugin owns the server: nothing to run, check or report as unchanged.
    if let Some(plugin) = &scan.plugin {
        agent.changes = Some(vec![]);
        agent.reason = Some(report::plugin_reason(id, plugin));
        return agent;
    }
    if let State::Manual { legacy_configured } = scan.state {
        agent.status = Status::ManualActionRequired;
        agent.manual_action = Some(report::manual(
            host.directory_url.as_deref().unwrap(),
            &host.name,
            legacy_configured,
        ));
        return agent;
    }
    let route = catalog
        .scanned_route(host, paths, options.scope, scan.profile, scan.pi_native)
        .expect("validated scope");
    agent.requested = scan.state != State::Checked(Check::Configured);
    let mode = if options.profile.is_none() {
        super::config::Selection::Preserve
    } else {
        super::config::Selection::Migrate
    };
    // Claude or adapter Pi may have created the higher-priority checkout entry.
    let refreshed = (options.scope == Scope::Project
        && id == "github-copilot-cli"
        && scan.config_path.as_ref() != Some(&route.path))
    .then(|| scan.recheck_project_file(id, &route, mode));
    let scan = refreshed.as_ref().unwrap_or(scan);
    let retry = options.command(Some(id));
    let path = paths.display(&route.path);
    let unchanged = |conflict: bool| {
        if (options.guidance && !conflict) || multiple {
            "The MCP configuration was left unchanged."
        } else {
            "Nothing was changed."
        }
    };
    // Confirmation may have outlived the original file selection.
    let conflict = route.conflicting_path.clone().map(file::Error::Locations);
    if let Some(error) = scan.file_error.as_ref().or(conflict.as_ref()) {
        agent.blocks_guidance = error.is_conflict();
        agent.status = Status::Failed;
        if conflict.is_some() || scan.state == State::Checked(Check::ProbeFailed) {
            agent.changes = Some(vec![]);
        }
        let (message, command) = file_failure(
            &route.path,
            error,
            paths,
            retry,
            unchanged(agent.blocks_guidance),
            json,
        );
        agent.message = Some(message);
        agent.retry = command;
        return agent;
    }
    if let Some(check) = &scan.failed_check {
        agent.changes = Some(vec![]);
        check_failure(&mut agent, paths, check, false, retry, json);
        return agent;
    }
    let Some(plan) = catalog.plan(id, paths, options.scope, scan, Action::Install) else {
        let problem = report::disabled(&path);
        let suffix = if json { " --json" } else { "" };
        agent.status = Status::Failed;
        agent.changes = Some(vec![]);
        agent.message = Some(if output == Output::Terminal {
            problem
        } else {
            format!("{problem} Retry with `{retry}{suffix}`.")
        });
        return agent;
    };
    if route.method != Method::ConfigFile && scan.local_alias.is_none() {
        let detail = match id {
            "codex-cli" => "codex mcp get githits --json".into(),
            "pi" => format!(
                "{} list",
                scan.available
                    .as_ref()
                    .unwrap()
                    .command
                    .as_ref()
                    .unwrap()
                    .display()
            ),
            _ => path,
        };
        agent.checked = Some(format!("checked via {detail}"));
    }
    if scan.state == State::Checked(Check::Configured) {
        agent.changes = Some(
            plan.preview()
                .map(|step| match step {
                    Preview::File(path) => {
                        Change::config(path.into(), file::Change::Unchanged, None)
                    }
                    Preview::Command(command) => Change::command(command, false),
                })
                .collect(),
        );
        return agent;
    }
    let result = plan.execute(mode).await;
    agent.changes = Some(
        result
            .changes
            .into_iter()
            .map(|change| match change {
                executor::Change::File { path, change } => {
                    Change::config(path, change, scan.local_alias.as_deref())
                }
                executor::Change::Command { command, ran } => Change::command(command, ran),
            })
            .collect(),
    );
    agent.message = match result.outcome {
        Outcome::Success => {
            agent.status = Status::Success;
            None
        }
        Outcome::Unchanged => None,
        Outcome::Failed(message) => Some(message),
        Outcome::RepairFailed {
            removed,
            message,
            restore,
            unconfirmed,
        } => {
            agent.unconfirmed = unconfirmed;
            let retry = if removed {
                Options {
                    profile: Some(scan.profile),
                    ..options
                }
                .command(Some(id))
            } else {
                retry
            };
            if json {
                let restore =
                    restore.map_or_else(String::new, |cmd| format!("{cmd}\nOr run setup again:\n"));
                Some(format!("{message}\n{restore}{retry} --json"))
            } else {
                agent.retry = Some(match restore {
                    Some(cmd) => format!("{cmd}\n\n      Or run setup again:\n\n        {retry}"),
                    None => retry,
                });
                Some(message)
            }
        }
        Outcome::CheckFailed { source, after } => {
            check_failure(&mut agent, paths, &source, after, retry, json);
            return agent;
        }
        Outcome::VerificationFailed(state) => Some(verification(agent.name, state)),
        Outcome::FileFailed(error) => {
            agent.blocks_guidance = error.is_conflict();
            if !agent.blocks_guidance
                && route.method == Method::ConfigFile
                && agent.changes.as_ref().is_some_and(Vec::is_empty)
            {
                agent.changes = None;
            }
            let unchanged = if agent
                .changes
                .iter()
                .flatten()
                .any(|change| matches!(change, Change::Command { change: "ran", .. }))
            {
                "The MCP configuration was left unchanged."
            } else {
                unchanged(agent.blocks_guidance)
            };
            let (message, command) =
                file_failure(&route.path, &error, paths, retry, unchanged, json);
            agent.retry = command;
            Some(message)
        }
        Outcome::Absent | Outcome::Removed => unreachable!("install"),
    };
    if agent.message.is_some() {
        agent.status = Status::Failed;
    }
    agent
}

pub(super) fn guidance(
    result: mutation::Outcome,
    paths: &Paths<'_>,
    notice: impl FnOnce() -> Option<String>,
    retry_command: impl FnOnce() -> String,
    verification_failure: &str,
    json: bool,
) -> Guidance {
    if result.changes.is_empty() && result.failures.is_empty() {
        return Guidance {
            notice: None,
            status: Status::Skipped,
            message: "no selected tools need guidance".into(),
            retry: None,
            changes: None,
        };
    }
    let changes: Vec<_> = result
        .changes
        .into_iter()
        .map(|item| Change::File {
            replaced_key: None,
            kind: if item.skill { "skill" } else { "managed-block" },
            path: item.path,
            change: match item.effect {
                mutation::Effect::Created => "created",
                mutation::Effect::Updated => "updated",
                mutation::Effect::Removed => "removed",
                mutation::Effect::Unchanged => "unchanged",
            },
        })
        .collect();
    let mut failures = result.failures.into_iter();
    let mut retry = None;
    let (status, message) = match failures.next() {
        Some(mutation::Failure::Install(path, err)) => {
            let (detail, command) = file_failure(
                &path,
                &err,
                paths,
                retry_command(),
                "This file was left unchanged.",
                json,
            );
            retry = command;
            (Status::Failed, detail)
        }
        Some(mutation::Failure::Verification) => (Status::Failed, verification_failure.into()),
        Some(first) => {
            let errors = std::iter::once(first)
                .chain(failures)
                .filter_map(|failure| match failure {
                    mutation::Failure::Cleanup(path, ..) => {
                        Some(format!("{}: guidance cleanup failed", path.display()))
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join(", ");
            (
                Status::Failed,
                format!("Active guidance is ready, but historical skill cleanup failed: {errors}"),
            )
        }
        None if changes.iter().any(|change| {
            !matches!(
                change,
                Change::File {
                    change: "unchanged",
                    ..
                }
            )
        }) =>
        {
            (Status::Success, "Guidance installed successfully".into())
        }
        None => (
            Status::AlreadyConfigured,
            "GitHits guidance already configured".into(),
        ),
    };
    Guidance {
        notice: if status == Status::Failed {
            None
        } else {
            notice()
        },
        retry,
        status,
        message,
        changes: Some(changes),
    }
}

pub(super) fn apply_guidance(
    result: &mut Install<'_>,
    targets: &[(&str, Profile)],
    paths: &Paths<'_>,
    scans: &Scans<'_>,
    json: bool,
) {
    let options = result.options;
    let plan = guidance::Plan::new(targets, options.scope, paths, false);
    let mut guidance = guidance(
        plan.install(),
        paths,
        || guidance::codex_override_notice(targets, options.scope, paths),
        || {
            let ids = targets
                .iter()
                .map(|(id, _)| *id)
                .collect::<Vec<_>>()
                .join(",");
            options.command(Some(&ids))
        },
        "Guidance verification failed; historical skill files were left unchanged.",
        json,
    );
    if guidance.status == Status::Skipped
        && result.agents.iter().any(|a| {
            a.blocks_guidance
                && guidance::Plan::new(&[(a.id, scans[a.id].profile)], options.scope, paths, false)
                    .has_targets()
        })
    {
        guidance.message = if result.agents.iter().any(|a| {
            matches!(
                scans[a.id].failed_check,
                Some(super::status::FailedCheck::CodexPluginTimeout { .. })
            )
        }) {
            report::PLUGIN_TIMEOUT_GUIDANCE
        } else {
            report::CONFLICT_GUIDANCE
        }
        .into();
    }
    result.guidance = Some(guidance);
}

/// Write the checkout entry before Copilot resolves its committed fallback.
/// Keep the requested order in reports, guidance and sign-in instructions.
pub(super) async fn install_agents<'a>(
    catalog: &'a Catalog,
    paths: &Paths<'_>,
    options: Options,
    scans: &Scans<'_>,
    automatic: &[&'a str],
    remaining: &[&'a str],
    output: Output,
) -> Vec<Agent<'a>> {
    let mut ids = automatic.to_vec();
    let mut moved = None;
    if options.scope == Scope::Project
        && let Some(copilot) = ids.iter().position(|&id| id == "github-copilot-cli")
        && let Some(writer) = ids
            .iter()
            .rposition(|&id| id == "claude-code" || (id == "pi" && !scans[id].pi_native))
        && copilot < writer
    {
        ids[copilot..=writer].rotate_left(1);
        moved = Some(copilot..=writer);
    }
    let mut agents = Vec::new();
    for id in ids.into_iter().chain(remaining.iter().copied()) {
        agents.push(
            install_agent(
                catalog,
                paths,
                options,
                id,
                &scans[id],
                automatic.len() > 1,
                output,
            )
            .await,
        );
    }
    if let Some(range) = moved {
        agents[range].rotate_right(1);
    }
    agents
}

pub(super) async fn run(
    catalog: &Catalog,
    paths: &Paths<'_>,
    options: Options,
    scans: &Scans<'_>,
    raw: &str,
    json: bool,
) -> ExitCode {
    let Ok(ids) = validate(catalog, scans, raw, paths, options, json) else {
        return ExitCode::FAILURE;
    };
    let mut result = Install {
        options,
        agents: Vec::new(),
        guidance: None,
        auth: Auth::NotApplicable,
    };
    let (automatic, manual): (Vec<_>, Vec<_>) = ids
        .into_iter()
        .partition(|id| !matches!(scans[id].state, State::Manual { .. }));
    if !json && !automatic.is_empty() {
        println!("Installing GitHits MCP:\n");
    }
    let output = if json {
        Output::StagedJson
    } else {
        Output::StagedText
    };
    result.agents =
        install_agents(catalog, paths, options, scans, &automatic, &manual, output).await;
    let targets: Vec<_> = result
        .agents
        .iter()
        .filter(|a| a.manual_action.is_none() && !a.blocks_guidance)
        .map(|a| (a.id, scans[a.id].profile))
        .collect();
    if options.guidance {
        apply_guidance(&mut result, &targets, paths, scans, json);
    }
    if !json {
        report::sections(catalog, paths, &result, &targets);
    }
    let auth = result.authentication(crate::auth::staged_status()).await;
    result.auth = auth
        .as_ref()
        .cloned()
        .unwrap_or(Auth::Local(StagedStatus::Unknown));
    if json {
        report::install_json(&result);
    } else {
        report::completion(catalog, paths, &result);
    }
    if let Err(error) = auth {
        if json {
            eprintln!("{}", error.json());
        } else {
            eprintln!(
                "{}",
                crate::error_text(&error, crate::terminal::stderr_width(80))
            );
        }
        return ExitCode::FAILURE;
    }
    if result.failed() {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn agent(id: &'static str, hosted: bool, status: Status) -> Agent<'static> {
        Agent {
            id,
            name: id,
            blocks_guidance: false,
            hosted,
            requested: status != Status::AlreadyConfigured,
            unconfirmed: false,
            status,
            message: None,
            retry: None,
            changes: None,
            manual_action: None,
            checked: None,
            plugin: None,
            sign_in: None,
            reason: None,
        }
    }

    fn result(agents: Vec<Agent<'static>>) -> Install<'static> {
        Install {
            options: Options {
                scope: Scope::User,
                profile: None,
                guidance: true,
                no_color: true,
            },
            agents,
            guidance: None,
            auth: Auth::NotApplicable,
        }
    }

    #[tokio::test]
    async fn only_usable_local_changes_check_cli_auth() {
        use Status::*;
        for (agents, auth) in [
            (vec![agent("cline", false, Failed)], Auth::NotApplicable),
            (
                vec![agent("cline", false, AlreadyConfigured)],
                Auth::NotApplicable,
            ),
            (
                vec![
                    agent("cursor", true, Success),
                    agent("cline", false, Failed),
                ],
                Auth::Cursor,
            ),
            (
                vec![agent("cursor", true, Success), agent("cline", true, Failed)],
                Auth::Cursor,
            ),
            (
                vec![
                    agent("cursor", true, Success),
                    agent("cline", false, AlreadyConfigured),
                ],
                Auth::Cursor,
            ),
            (vec![agent("kiro", true, Success)], Auth::Hosted),
            (vec![agent("cursor", true, AlreadyConfigured)], Auth::Cursor),
            (
                vec![agent("claude-desktop", false, ManualActionRequired)],
                Auth::NotApplicable,
            ),
        ] {
            let never = async { panic!("unexpected sign-in check") };
            assert_eq!(result(agents).authentication(never).await.unwrap(), auth);
        }
        for valid in [
            StagedStatus::Authenticated,
            StagedStatus::Required,
            StagedStatus::Unsaved(crate::auth::StorageMode::File),
            StagedStatus::Unknown,
            StagedStatus::InvalidOverride("invalid"),
        ] {
            let report = result(vec![
                agent("cursor", true, Success),
                agent("cline", false, Success),
            ]);
            assert_eq!(
                report
                    .authentication(async { Ok(valid.clone()) })
                    .await
                    .unwrap(),
                Auth::Local(valid)
            );
        }
    }
}

#[cfg(all(test, unix))]
#[test]
fn report_non_utf8_project_path_after_a_write() {
    use std::os::unix::ffi::OsStrExt;
    let path = Path::new(std::ffi::OsStr::from_bytes(b"project\xff/mcp.json"));
    let change = Change::config(path.to_owned(), file::Change::Created, None);
    assert_eq!(json!(change)["path"], "project\u{fffd}/mcp.json");
}

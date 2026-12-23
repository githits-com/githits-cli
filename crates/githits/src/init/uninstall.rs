//! Selection and consent are separate from the shared file and command transactions.
use super::config::{Selection, file};
use super::executor::{Change, Execution, Outcome, Plan};
use super::guidance::{self, mutation};
use super::report::{
    self,
    text::{Printer, Recovery},
};
use super::status::{Check, FailedCheck, Scan, State};
use super::{Action, Catalog, Method, Paths, Profile, Scope};
use crate::{
    prompt::{self, Choice},
    terminal,
};
use futures_util::future::join_all;
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::ExitCode,
};

#[derive(clap::Args)]
#[command(
    args_override_self = true,
    after_help = "Choose user or project settings. Interactive removal keeps guidance used
by other detected tools. With --yes, removal covers all tools in the chosen
scope. Project removal leaves user settings and guidance intact.
Cleanup covers all four skills even after hosted setup. Use --keep-guidance
to keep skills and instructions. Claude Code and Codex plugins stay installed.
Disconnect Claude connectors in Claude. Only legacy Desktop config is removed.
Stored credentials remain until you run
  githits logout"
)]
pub(crate) struct UninstallArgs {
    /// Remove GitHits from all configured tools without prompting.
    #[arg(short = 'y', long)]
    pub(super) yes: bool,
    /// Remove GitHits from the current project only.
    #[arg(long)]
    pub(super) project: bool,
    /// Keep GitHits skills and managed instructions.
    #[arg(long)]
    keep_guidance: bool,
    #[arg(long, hide = true)]
    pub(super) no_color: bool,
    // Let clap finish handling flags, including help, before counting operands.
    #[arg(hide = true)]
    extra: Vec<String>,
}

pub(super) fn command(project: bool, yes: bool, keep_guidance: bool) -> String {
    let scope = if project { " --project" } else { "" };
    let yes = if yes { " --yes" } else { "" };
    let keep = if keep_guidance {
        " --keep-guidance"
    } else {
        ""
    };
    format!("npx -y githits@latest uninstall{scope}{yes}{keep}")
}

fn cancelled(printer: &Printer, error: Option<io::Error>) -> ExitCode {
    if let Some(error) = error {
        if error.kind() != io::ErrorKind::Interrupted {
            printer.prose("  Could not read your answer. No changes made.");
            return ExitCode::FAILURE;
        }
        printer.prose("  Uninstall cancelled. No changes made.");
        #[cfg(unix)]
        let _ = nix::sys::signal::raise(nix::sys::signal::Signal::SIGINT);
        return ExitCode::from(130);
    }
    printer.prose("  Uninstall cancelled. No changes made.");
    ExitCode::SUCCESS
}

impl UninstallArgs {
    pub(crate) fn operand_error(&self, args: &[std::ffi::OsString]) -> Option<ExitCode> {
        let count = self.extra.len();
        (count > 0).then(|| {
            super::command::invalid(
                &format!("error: too many arguments for 'uninstall'. Expected 0 arguments but got {count}."),
                args.iter().any(|arg| arg == "--json"),
            )
        })
    }

    pub(super) fn command(&self, yes: bool) -> String {
        command(self.project, yes, self.keep_guidance)
    }
    pub(super) fn project_instruction(&self) -> &'static str {
        if self.keep_guidance {
            "To remove GitHits from this project's MCP files, run:"
        } else {
            "To remove GitHits from this project's MCP files and guidance, run:"
        }
    }

    pub(crate) async fn run(mut self) -> ExitCode {
        let mut catalog = Catalog::load();
        let printer = Printer::new(&catalog, self.no_color);
        let interactive = !self.yes && terminal::can_prompt();
        if !self.yes && !self.project && !interactive {
            printer.prose("  Uninstall needs confirmation. No changes made.");
            for (project, label) in [
                (false, "all configured tools for your user account"),
                (true, "the current project"),
            ] {
                printer.prose(&format!("  To remove GitHits from {label}, run:"));
                println!(
                    "    {}",
                    printer.command(&command(project, true, self.keep_guidance))
                );
            }
            return ExitCode::SUCCESS;
        }
        if interactive && !self.project {
            let choices =
                vec![
                Choice {
                    description: Some(if self.keep_guidance {
                        "Remove GitHits MCP config from your tools."
                    } else {
                        "Remove GitHits MCP config, skills and instructions from your tools."
                    }.into()),
                    ..Choice::new("User-level config")
                },
                Choice {
                    description: Some(if self.keep_guidance {
                        "Remove GitHits from this project's MCP files."
                    } else {
                        "Remove GitHits from this project's MCP files, skills and instructions."
                    }.into()),
                    ..Choice::new("Project-level config")
                },
            ];
            self.project = match prompt::select(
                "What should GitHits be removed from?",
                choices,
                0,
                self.no_color,
            )
            .await
            {
                Ok(Some(index)) => index == 1,
                other => return cancelled(&printer, other.err()),
            };
        }
        let Some(home) = env::home_dir() else {
            eprintln!("Could not locate the home directory.");
            return ExitCode::FAILURE;
        };
        let Ok(cwd) = env::current_dir() else {
            eprintln!("Could not locate the working directory.");
            return ExitCode::FAILURE;
        };
        let paths = Paths {
            home: &home,
            cwd: &cwd,
            variable: &|key| env::var(key).ok(),
        };
        // The two editions use one portable settings file and the same guidance.
        // Offer one removal even after the launcher has been removed.
        if !self.project && (paths.variable)("VSCODE_PORTABLE").is_some_and(|s| !s.is_empty()) {
            catalog.hosts.shift_remove("vscode-insiders");
            let editor = &mut catalog.hosts["vscode"];
            editor.name = "VS Code portable (shared profile)".into();
            editor.binary = None;
            editor.probe = None;
        }
        let mut removal = Removal {
            catalog: &catalog,
            paths: &paths,
            printer,
            retry: self.command(!interactive),
            problems: Vec::new(),
            reported: false,
        };
        if self.project {
            removal.project(&self, interactive).await
        } else {
            removal.user(&self).await
        }
    }
}

struct UserPlans<'a> {
    plans: Vec<Plan<'a>>,
    detected: Vec<&'a str>,
    incomplete: Vec<&'a str>,
    disabled: Vec<Choice>,
}

struct Removal<'a> {
    catalog: &'a Catalog,
    paths: &'a Paths<'a>,
    printer: Printer,
    retry: String,
    problems: Vec<(String, Recovery)>,
    reported: bool,
}

impl<'a> Removal<'a> {
    fn reject(&self, reason: &str, action: &str, retry: &str) -> ExitCode {
        self.printer.prose(&format!("  {reason}"));
        for line in action.lines() {
            self.printer.prose(&format!("  {line}"));
        }
        println!("    {}", self.printer.command(retry));
        self.printer.prose("  No changes made.");
        ExitCode::FAILURE
    }

    async fn project(&mut self, args: &UninstallArgs, interactive: bool) -> ExitCode {
        let paths = self.paths;
        let cwd = paths.cwd;
        let catalog = self.catalog;
        let ids: Vec<_> = catalog.hosts.keys().map(String::as_str).collect();
        let all = ids.as_slice();
        if cwd == paths.home
            || matches!(
                (fs::canonicalize(cwd), fs::canonicalize(paths.home)),
                (Ok(project), Ok(home)) if project == home
            )
        {
            return self.reject(
                "Your home folder is not a project: its config files are your user config.",
                "To remove GitHits from your tools, run in a terminal:",
                &command(false, false, args.keep_guidance),
            );
        }
        let marker = cwd.join(".githits/init/project-setup.json");
        let mut plans = Vec::new();
        for plan in catalog.project_removals(paths) {
            let entry = file::has_entry(&plan.route);
            if matches!(entry, Ok(false)) {
                continue;
            }
            if let Some(reason) = self.shared_entry(&plan, Scope::Project, &[]) {
                return self.reject(
                    &reason,
                    "Give the project its own config file, then run in a terminal:",
                    &args.command(false),
                );
            }
            match entry {
                Ok(_) => plans.push(plan),
                Err(error) => self.file_failure(&plan.route.path, &error),
            }
        }
        let legacy = match marker.try_exists() {
            Ok(found) => found,
            Err(_) => {
                self.fail(&format!(
                    "Could not check the old project setup marker at `{}`.",
                    paths.display(&marker)
                ));
                false
            }
        };
        if !legacy && plans.is_empty() {
            let kept = if args.keep_guidance {
                self.kept(all, Scope::Project);
                Some(Vec::new())
            } else {
                guidance::Plan::kept_only(all, paths)
            };
            if let Some(links) = kept {
                self.project_links(&links, cwd);
                if self.problems.is_empty() {
                    self.printer
                        .prose("  Nothing to uninstall in this project.");
                    return ExitCode::SUCCESS;
                }
                return self.finish();
            }
        }
        if !args.yes {
            for (reason, _) in &self.problems {
                self.printer.prose(&format!("  - {reason}"));
            }
            if !interactive {
                self.printer
                    .prose("  Project uninstall needs confirmation. No changes made.");
                self.printer
                    .prose(&format!("  {}", args.project_instruction()));
                println!("    {}", self.printer.command(&self.retry));
                return ExitCode::SUCCESS;
            }
            println!("  Project: {}", cwd.display());
            for plan in &plans {
                println!("  Config: {}", paths.display(&plan.route.path));
            }
            let question = if args.keep_guidance {
                "Remove GitHits MCP config from this project?"
            } else {
                "Remove GitHits MCP config and guidance from this project?"
            };
            match prompt::confirm(question, false, args.no_color).await {
                Ok(Some(true)) => (),
                Ok(Some(false)) => {
                    self.printer
                        .prose("  Project uninstall skipped. No changes made.");
                    return ExitCode::SUCCESS;
                }
                other => return cancelled(&self.printer, other.err()),
            }
        }
        for plan in plans {
            self.execute(&plan).await;
        }
        if legacy {
            match fs::remove_file(&marker) {
                Ok(()) => self.change("Removed old project setup marker", &marker),
                Err(_) => self.fail(&format!(
                    "Could not remove the old project setup marker at `{}`.",
                    paths.display(&marker)
                )),
            }
        }
        if args.keep_guidance {
            self.kept(all, Scope::Project);
        } else {
            self.guidance(all, None, Scope::Project, cwd);
        }

        self.finish()
    }

    async fn user(&mut self, args: &UninstallArgs) -> ExitCode {
        let catalog = self.catalog;
        let paths = self.paths;
        let all: Vec<_> = catalog.hosts.keys().map(String::as_str).collect();
        let mut scans = join_all(all.iter().map(|id| async {
            (
                *id,
                catalog
                    .scan_host(id, paths, Scope::User, Some(Profile::Local), Action::Remove)
                    .await,
            )
        }))
        .await;
        // Keep the same stable configured-first order as the setup scan.
        scans.sort_by_key(|(_, scan)| match scan.state {
            State::Checked(Check::Configured) => 0,
            State::NotDetected => 2,
            _ => 1,
        });
        let UserPlans {
            plans,
            detected,
            incomplete,
            disabled,
        } = self.user_plans(&scans);
        let selected = if args.yes || plans.is_empty() {
            None
        } else {
            let mut ids: Vec<_> = plans.iter().map(|plan| plan.id).collect();
            ids.dedup();
            let mut choices: Vec<_> = ids
                .iter()
                .map(|id| {
                    let name = &catalog.hosts[*id].name;
                    Choice {
                        checked: true,
                        short: Some(name.clone()),
                        ..Choice::new(format!("{name} (configured)"))
                    }
                })
                .collect();
            choices.extend(disabled);
            match prompt::multi_select(
                "Select which tools to remove GitHits from:",
                choices,
                args.no_color,
            )
            .await
            {
                Ok(Some(indices)) if indices.is_empty() && self.problems.is_empty() => {
                    self.printer
                        .prose("  Uninstall skipped. No tools selected.");
                    return ExitCode::SUCCESS;
                }
                Ok(Some(indices)) => Some(indices.into_iter().map(|i| ids[i]).collect::<Vec<_>>()),
                other => return cancelled(&self.printer, other.err()),
            }
        };
        if let Some(reason) = selected.as_ref().and_then(|ids| {
            plans
                .iter()
                .filter(|plan| ids.contains(&plan.id))
                .find_map(|plan| self.shared_entry(plan, Scope::User, ids))
        }) {
            return self.reject(&reason,
                "To remove GitHits from only one tool, give them separate config files.\nTo choose again, run:",
                &self.retry);
        }
        self.remove_selected(
            &plans,
            &detected,
            &incomplete,
            selected.as_deref(),
            args.keep_guidance,
        )
        .await;
        let code = self.finish();
        // Uninstall never removes plugins; say so when one still provides GitHits.
        if let Some(binary) = catalog.hosts["claude-code"].binary.as_deref()
            && let Some(plugin) = super::status::claude_plugin(binary).await
        {
            self.printer.prose(&format!(
                "  The {plugin} Claude Code plugin still provides GitHits. To remove it, use /plugin in Claude Code."
            ));
        }
        code
    }

    fn user_plans<'b>(&mut self, scans: &'b [(&'b str, Scan)]) -> UserPlans<'b>
    where
        'a: 'b,
    {
        let mut plans = Vec::new();
        let mut detected = Vec::new();
        let mut incomplete = Vec::new();
        let mut disabled = Vec::new();
        for (id, scan) in scans {
            let files = self.catalog.user_removal_paths(id, self.paths);
            if scan.state == State::NotDetected
                && !matches!(*id, "pi" | "codex-cli")
                && files.len() == 1
            {
                continue;
            }
            let previous = self.problems.len();
            let host_plans = if files.len() > 1 {
                self.inspect_files(id, files)
            } else {
                self.inspect(id, scan).into_iter().collect()
            };
            if self.problems.len() != previous {
                incomplete.push(*id);
            }
            // A missing executable only matters if its stale file
            // needs removal or could not be inspected.
            if scan.state != State::NotDetected
                || !host_plans.is_empty()
                || self.problems.len() != previous
            {
                detected.push(*id);
                if host_plans.is_empty() {
                    let reason = if self.problems.len() == previous {
                        "not configured"
                    } else {
                        "cannot inspect config"
                    };
                    disabled.push(Choice {
                        disabled: Some(reason.into()),
                        ..Choice::new(&self.catalog.hosts[*id].name)
                    });
                }
            }
            plans.extend(host_plans);
        }
        UserPlans {
            plans,
            detected,
            incomplete,
            disabled,
        }
    }

    // A tool missing from PATH or failing inspection can still share this entry.
    fn shared_entry(&self, plan: &Plan<'_>, scope: Scope, selected: &[&str]) -> Option<String> {
        let target = fs::canonicalize(&plan.route.path).ok()?;
        for (id, host) in &self.catalog.hosts {
            if selected.contains(&id.as_str()) {
                continue;
            }
            let Some(user) = self
                .catalog
                .route(host, self.paths, Scope::User, Profile::Local)
            else {
                continue;
            };
            if user.key == plan.route.key
                && user
                    .server_name
                    .eq_ignore_ascii_case(plan.route.server_name)
                && let Some(shared) = self
                    .catalog
                    .user_removal_paths(id, self.paths)
                    .into_iter()
                    .find(|candidate| fs::canonicalize(candidate).is_ok_and(|path| path == target))
            {
                let name = &self.catalog.hosts[plan.id].name;
                return Some(match scope {
                    Scope::Project => format!(
                        "This project's {name} config is the same file as your user {} config (`{}`), so removing GitHits here would remove it everywhere.",
                        host.name,
                        self.paths.display(&shared)
                    ),
                    Scope::User => format!(
                        "{name} and {} share the GitHits entry in `{}`.",
                        host.name,
                        self.paths.display(&target)
                    ),
                });
            }
        }
        None
    }

    // None means scope-wide consent. A checkbox selection authorizes only
    // those tools, and a failed removal still needs its guidance.
    async fn remove_selected(
        &mut self,
        plans: &[Plan<'_>],
        detected: &[&str],
        incomplete: &[&str],
        selected: Option<&[&str]>,
        keep_guidance: bool,
    ) {
        let mut removed = Vec::new();
        for group in plans.chunk_by(|a, b| a.id == b.id) {
            let id = group[0].id;
            if selected.is_some_and(|ids| !ids.contains(&id)) {
                continue;
            }
            let mut success = !incomplete.contains(&id);
            for plan in group {
                success &= self.execute(plan).await;
            }
            if success {
                removed.push(id);
            }
        }
        let home = self.paths.home;
        if keep_guidance || selected.is_none() || plans.is_empty() {
            let all: Vec<_> = self.catalog.hosts.keys().map(String::as_str).collect();
            if keep_guidance {
                self.kept(&all, Scope::User);
            } else {
                self.guidance(&all, None, Scope::User, home);
            }
        } else {
            let protected: Vec<_> = detected
                .iter()
                .copied()
                .filter(|id| !removed.contains(id))
                .collect();
            self.guidance(&removed, Some(&protected), Scope::User, home);
        }
    }

    fn inspect_files<'b>(
        &mut self,
        id: &'b str,
        files: indexmap::IndexSet<PathBuf>,
    ) -> Vec<Plan<'b>>
    where
        'a: 'b,
    {
        let catalog = self.catalog;
        let paths = self.paths;
        let route = catalog
            .route(&catalog.hosts[id], paths, Scope::User, Profile::Local)
            .expect("user route");
        let mut plans = Vec::new();
        for path in files {
            let candidate = super::Route {
                path,
                conflicting_path: None,
                ..route.clone()
            };
            match file::has_entry(&candidate) {
                Ok(true) => plans.push(catalog.file_removal(id, paths, Scope::User, candidate)),
                Ok(false) => (),
                Err(error) => {
                    self.file_failure(&candidate.path, &error);
                }
            }
        }
        plans
    }

    fn inspect<'b>(&mut self, id: &'b str, scan: &'b Scan) -> Option<Plan<'b>>
    where
        'a: 'b,
    {
        let name = &self.catalog.hosts[id].name;
        let Some(plan) = self
            .catalog
            .plan(id, self.paths, Scope::User, scan, Action::Remove)
        else {
            if let Some(source) = &scan.failed_check {
                self.check_failure(name, source, false);
            } else {
                self.fail(&format!("Could not check {name}."));
            }
            return None;
        };
        if plan.route.method == Method::Cli {
            return (scan.state != State::Checked(Check::NotConfigured)).then_some(plan);
        }
        match file::has_entry(&plan.route) {
            Ok(found) => found.then_some(plan),
            Err(error) => {
                self.file_failure(&plan.route.path, &error);
                None
            }
        }
    }

    async fn execute(&mut self, plan: &Plan<'_>) -> bool {
        let name = &self.catalog.hosts[plan.id].name;
        let Execution {
            outcome,
            changes,
            warnings,
        } = plan.execute(Selection::Preserve).await;
        for change in changes {
            match change {
                Change::File { path, change } if change != file::Change::Unchanged => {
                    self.change("Removed GitHits from", &path)
                }
                Change::Command { command, ran: true } => {
                    self.reported = true;
                    println!("  Ran: {command}");
                }
                _ => (),
            }
        }
        for warning in warnings {
            self.printer.prose(&format!("  Warning: {warning}"));
        }
        match outcome {
            Outcome::Absent if plan.id == "codex-cli" => {
                self.printer.prose(&format!("  {name} - not configured"));
                self.reported = true;
                return true;
            }
            Outcome::Removed | Outcome::Absent => return true,
            Outcome::FileFailed(error) => self.file_failure(&plan.route.path, &error),
            Outcome::CheckFailed { source, after } => self.check_failure(name, &source, after),
            Outcome::Failed(message) => self.problems.push((
                format!("{name}: {message}"),
                Recovery::Check("Run it yourself to see the error".into()),
            )),
            Outcome::VerificationFailed(State::Checked(_))
                if plan.route.method == Method::Cli || plan.id == "pi" =>
            {
                let check = match plan.id {
                    "codex-cli" => format!(
                        "{} to check the GitHits entry",
                        report::codex_check(self.paths)
                    ),
                    _ => format!(
                        "Check `{}` for the GitHits entry",
                        self.paths.display(&plan.route.path)
                    ),
                };
                self.problems.push((
                    format!("{name} still lists GitHits after removal."),
                    Recovery::Check(check),
                ));
            }
            Outcome::VerificationFailed(State::NotDetected) => self.fail(&format!(
                "Could not confirm removal because {name} was no longer detected."
            )),
            Outcome::VerificationFailed(_) => {
                self.fail(&format!("{name} still lists GitHits after removal."))
            }
            Outcome::Unchanged | Outcome::Success | Outcome::RepairFailed { .. } => {
                unreachable!("setup outcome in removal")
            }
        }
        false
    }

    fn kept(&mut self, ids: &[&str], scope: Scope) {
        if guidance::Plan::has_removals(ids, scope, self.paths) {
            self.printer
                .prose("  Kept GitHits guidance (--keep-guidance).");
            self.reported = true;
        }
    }

    fn project_links(&self, links: &[(PathBuf, PathBuf)], base: &Path) {
        // Several skills can be reached through a single linked folder.
        let mut shown = std::collections::BTreeSet::new();
        for (path, owner) in links {
            let link = path
                .ancestors()
                .take_while(|part| *part != base)
                .find(|part| part.is_symlink())
                .unwrap_or(path);
            if !shown.insert(link) {
                continue;
            }
            let name = self.paths.display(link);
            if link.is_symlink()
                && let Ok(target) = link.canonicalize()
            {
                let kind = if target.is_dir() { "folder" } else { "file" };
                self.printer.prose(&format!(
                    "  Kept `{name}`: it links to your user {kind} `{}`.",
                    self.paths.display(&target)
                ));
            } else {
                self.printer.prose(&format!(
                    "  Kept `{name}`: your user file `{}` links to it.",
                    self.paths.display(owner)
                ));
            }
        }
    }

    fn guidance(
        &mut self,
        ids: &[&str],
        selection_protections: Option<&[&str]>,
        scope: Scope,
        base: &Path,
    ) {
        let result = match scope {
            Scope::Project => guidance::Plan::uninstall_project(ids, self.paths),
            Scope::User => guidance::Plan::uninstall(
                ids,
                selection_protections.unwrap_or_default(),
                scope,
                self.paths,
            ),
        };
        let shared = base.join(".agents/skills");
        if self.reported
            && result.failures.is_empty()
            && result.protected.is_empty()
            && result
                .changes
                .iter()
                .all(|change| change.effect == mutation::Effect::Unchanged)
        {
            self.printer.prose("  GitHits guidance unchanged.");
        }
        let mut removed_shared = false;
        for change in result.changes {
            if change.effect == mutation::Effect::Removed {
                removed_shared |= change.skill
                    && change.path.starts_with(&shared)
                    && (change.path.ends_with("SKILL.md") || change.path.parent() == Some(&shared));
                self.change(
                    if change.skill {
                        "Removed skill file"
                    } else {
                        "Removed GitHits instructions from"
                    },
                    &change.path,
                );
            }
        }
        if !result.protected.is_empty() {
            if scope == Scope::Project {
                self.project_links(&result.protected, base);
            } else {
                let count = result.protected.len();
                self.printer.prose(&format!(
                    "  Kept GitHits guidance in {count} place{} other tools may still use.",
                    if count == 1 { "" } else { "s" }
                ));
            }
            self.reported = true;
        }
        if removed_shared {
            self.printer.prose(&format!(
                "  `{}` is shared, so other tools that read it no longer see these skills.",
                self.paths.display(&shared)
            ));
        }
        for failure in result.failures {
            let mutation::Failure::Cleanup(path, error, operation) = failure else {
                unreachable!("install failure during removal")
            };
            if selection_protections.is_some() {
                self.retry = command(false, false, true);
                // With no MCP entries left, another uninstall would clean all
                // guidance, including orphaned files outside this selection.
                let name = self.paths.display(&path);
                let detail = match operation {
                    mutation::Cleanup::Link => format!(
                        "Could not remove the link at `{name}`. Check file permissions, then remove only the link. Keep its destination."
                    ),
                    mutation::Cleanup::Folder => format!(
                        "Could not remove `{name}`. Check file permissions, then remove the folder only if it is empty."
                    ),
                    mutation::Cleanup::SkillFile(entrypoint) => {
                        let target = if path == entrypoint {
                            name
                        } else {
                            self.paths.display(entrypoint.parent().unwrap())
                        };
                        format!(
                            "Could not clean up GitHits guidance in `{target}`. Check file permissions and remove only the GitHits guidance manually."
                        )
                    }
                    mutation::Cleanup::Block => {
                        let cause = match error {
                            file::Error::InvalidUtf8 => {
                                format!("`{name}` is not valid UTF-8 text.")
                            }
                            file::Error::Read(_) => {
                                format!("Could not read `{name}`. Check file permissions.")
                            }
                            _ => format!("Could not update `{name}`. Check file permissions."),
                        };
                        format!(
                            "{cause} Remove only the GitHits block and the two `{}` lines around it. Keep all other text.",
                            guidance::marker()
                        )
                    }
                };
                self.problems.push((detail, Recovery::Manual));
            } else {
                self.file_failure(&path, &error);
            }
        }
    }

    fn change(&mut self, label: &str, path: &Path) {
        println!("  {label} {}", self.paths.display(path));
        self.reported = true;
    }
    fn check_failure(&mut self, name: &str, source: &FailedCheck, after: bool) {
        let detail =
            report::check_failure(name, self.paths, source, after.then_some(Action::Remove));
        self.problems.push((
            format!("{detail}."),
            if after && !matches!(source, FailedCheck::File { .. }) {
                Recovery::Verify
            } else {
                Recovery::InlineCheck
            },
        ));
    }
    fn file_failure(&mut self, path: &Path, error: &file::Error) {
        let name = self.paths.display(path);
        let detail = match error {
            file::Error::Locations(other) => format!(
                "Check the paths `{name}` and `{}`. Nothing was changed. Resolve the configuration conflict before retrying.",
                self.paths.display(other)
            ),
            file::Error::InvalidUtf8 => {
                format!("`{name}` is not valid UTF-8 text. Save it as UTF-8.")
            }
            file::Error::InvalidConfig(Some(detail)) => format!("`{name}` {detail}. Fix the file."),
            file::Error::Read(_) => format!("Could not read `{name}`. Check file permissions."),
            file::Error::Write(_) => format!("Could not update `{name}`. Check file permissions."),
            _ => format!(
                "Could not safely update `{name}`. Check the file and remove the GitHits entry manually."
            ),
        };
        self.problems.push((detail, Recovery::InlineCheck));
    }
    fn fail(&mut self, message: &str) {
        self.problems.push((message.into(), Recovery::Retry));
    }
    fn finish(&self) -> ExitCode {
        if !self.problems.is_empty() {
            println!("{}", self.printer.problems(&self.problems, &self.retry));
            self.printer.prose("  Uninstall completed with errors.");
            ExitCode::FAILURE
        } else {
            if !self.reported {
                self.printer.prose("  Nothing to uninstall.");
            }
            ExitCode::SUCCESS
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn selection_preserves_shared_guidance_for_retained_and_failed_tools() {
        let catalog = Catalog::load();
        for failure in [false, true] {
            let temp = tempfile::tempdir().unwrap();
            let home = temp.path();
            let paths = Paths {
                home,
                cwd: home,
                variable: &|_| None,
            };
            let scan = |state| Scan {
                state,
                profile: Profile::Local,
                available: None,
                command_alias: None,
                local_alias: None,
                failed_check: None,
                file_error: None,
                config_path: None,
                plugin: None,
                pi_native: false,
            };
            let scans = [
                ("cline", scan(State::Checked(Check::Configured))),
                ("cursor", scan(State::Checked(Check::Configured))),
                ("pi", scan(State::NotDetected)),
            ];
            for id in ["cline", "cursor"] {
                let route = catalog
                    .route(&catalog.hosts[id], &paths, Scope::User, Profile::Local)
                    .unwrap();
                fs::create_dir_all(route.path.parent().unwrap()).unwrap();
                fs::write(&route.path, r#"{"mcpServers":{"GitHits":{}}}"#).unwrap();
            }
            let shared = home.join(".agents/skills/githits-code/SKILL.md");
            let historical = home.join(".cline/skills/githits-mcp/SKILL.md");
            for path in [&shared, &historical] {
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, "old").unwrap();
            }
            let mut removal = Removal {
                catalog: &catalog,
                paths: &paths,
                printer: Printer::new(&catalog, true),
                retry: command(false, false, false),
                problems: Vec::new(),
                reported: false,
            };
            let UserPlans {
                plans, detected, ..
            } = removal.user_plans(&scans);
            assert_eq!(detected, ["cline", "cursor"]);
            let cursor = &plans[1].route.path;
            let selected: &[&str] = if failure {
                fs::write(cursor, "{").unwrap();
                &detected
            } else {
                &["cline"]
            };
            let original = fs::read(cursor).unwrap();
            removal
                .remove_selected(&plans, &detected, &[], Some(selected), false)
                .await;
            assert_eq!(!removal.problems.is_empty(), failure);
            assert!(!file::has_entry(&plans[0].route).unwrap());
            assert_eq!(fs::read(cursor).unwrap(), original);
            assert!(shared.exists());
            assert!(!historical.exists());
        }
    }
}

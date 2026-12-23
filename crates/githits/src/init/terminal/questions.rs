//! Guided setup owns the choices. The shared controls own key handling and cleanup.
use super::*;
use crate::init::{
    Scope,
    host_auth::{self, Prompt},
};
use crate::prompt::{self, Choice};
use std::io;

fn exit(error: io::Error) -> ExitCode {
    if error.kind() == io::ErrorKind::Interrupted {
        ExitCode::from(130)
    } else {
        eprintln!("Could not read your answer: {error}");
        ExitCode::FAILURE
    }
}

fn cancel(after_auth_check: bool) -> ExitCode {
    if after_auth_check {
        println!("\n  Setup cancelled. No changes made to your tools.\n");
    } else {
        println!("\n  Setup cancelled. No changes made.\n");
    }
    ExitCode::SUCCESS
}

fn answer<T>(result: io::Result<Option<T>>) -> Result<T, ExitCode> {
    reply(result, false)
}

fn reply<T>(result: io::Result<Option<T>>, after_auth_check: bool) -> Result<T, ExitCode> {
    result
        .map_err(|e| {
            if e.kind() == io::ErrorKind::Interrupted {
                let _ = cancel(after_auth_check);
            }
            exit(e)
        })?
        .ok_or_else(|| cancel(after_auth_check))
}

pub(super) async fn confirm(label: &str, plain: bool) -> Result<(), ExitCode> {
    if answer(prompt::confirm(label, true, plain).await)? {
        Ok(())
    } else {
        Err(cancel(false))
    }
}

fn choice(label: &str, short: &str, description: &str) -> Choice {
    Choice {
        short: (!short.is_empty()).then(|| short.into()),
        description: (!description.is_empty()).then(|| description.into()),
        ..Choice::new(label)
    }
}

pub(super) async fn route(options: &mut Options) -> Result<bool, ExitCode> {
    let mut skills = false;
    if options.profile.is_none() {
        let routes = vec![
            choice(
                "Connect via remote MCP (recommended)",
                "Remote MCP",
                "Use hosted GitHits. Sign in through your agent.",
            ),
            choice(
                "Run MCP locally (supports experimental features)",
                "Local MCP",
                "Local where supported, remote otherwise. Experiments are opt-in.",
            ),
            choice(
                "Use the CLI with supporting skills",
                "CLI with supporting skills",
                "Install CLI skills for your agents and sign in to GitHits.",
            ),
            choice("Exit", "", "Close setup."),
        ];
        options.profile = match answer(
            prompt::select(
                "How would you like to set up GitHits?",
                routes,
                0,
                options.no_color,
            )
            .await,
        )? {
            0 => Some(Profile::Remote),
            1 => Some(Profile::Local),
            2 if !options.guidance => {
                return Err(command::invalid(
                    "CLI setup requires supporting skills. Run init without --no-guidance.",
                    false,
                ));
            }
            2 => {
                skills = true;
                None
            }
            _ => {
                println!(
                    "\n  No changes made. Run `npx -y githits@latest init` whenever you're ready.\n"
                );
                return Err(ExitCode::SUCCESS);
            }
        };
    }
    if options.scope == Scope::User {
        let scopes = vec![
            choice(
                "User-level config",
                "",
                "Configure GitHits for your detected tools on this machine.",
            ),
            choice(
                "Project-level config",
                "",
                "Set up GitHits in this project where supported.",
            ),
        ];
        if answer(
            prompt::select(
                "Where should GitHits be configured?",
                scopes,
                0,
                options.no_color,
            )
            .await,
        )? == 1
        {
            options.scope = Scope::Project;
        }
    }
    Ok(skills)
}

fn row(entry: &Entry<'_>) -> Choice {
    let mut row = Choice::new(entry.name);
    match entry.status {
        "unsupported_project_config" => {
            row.disabled = entry
                .reason
                .clone()
                .or_else(|| Some("unsupported project configuration".into()))
        }
        "manual_action_required" => {
            row.checked = true;
            row.description = Some("Connect through the Claude directory.".into())
        }
        "needs_setup" => row.checked = true,
        "already_configured" if entry.actionable() => {
            row.checked = true;
            row.description = Some("Add missing skills and instructions.".into())
        }
        "already_configured" => row.disabled = Some("already configured".into()),
        _ => {
            let label = if let Some(blocker) = entry.blocker {
                blocker
            } else if entry.status == "disabled" {
                "disabled"
            } else {
                "settings unreadable"
            };
            row.label = format!("{} ({label})", entry.name);
            row.short = Some(entry.name.into());
            row.description = entry.reason.clone();
        }
    }
    row
}

pub(super) async fn pick<'a>(
    ui: &Terminal<'_>,
    entries: &[Entry<'a>],
    flow: Flow,
) -> Result<Vec<&'a str>, ExitCode> {
    let visible: Vec<_> = entries
        .iter()
        .filter(|e| e.status != "not_detected")
        .collect();
    let choices = visible.iter().map(|e| row(e)).collect();
    let ids: Vec<_> = answer(
        prompt::multi_select(
            "Select which tools should use GitHits:",
            choices,
            ui.options.no_color,
        )
        .await,
    )?
    .into_iter()
    .map(|i| visible[i].id)
    .collect();
    for e in visible {
        if e.needs_recovery()
            && !ids.contains(&e.id)
            && let Some(reason) = &e.reason
        {
            let detail = reason
                .strip_prefix(&format!("Could not check {}. ", e.name))
                .unwrap_or(reason)
                .trim_end_matches('.');
            ui.p.prose(&format!(
                "  Skipped {}: {detail}, then run setup again:",
                e.name
            ));
            println!("\n    {}\n", ui.p.command(&flow.retry(ui.options)));
        }
    }
    if ids.is_empty() {
        println!("  Nothing selected, no changes made.\n");
        return Err(ExitCode::SUCCESS);
    }
    Ok(ids)
}

pub(super) async fn guidance(options: Options) -> Result<bool, ExitCode> {
    let description = if options.scope == Scope::Project {
        "Help your agent use GitHits. Files may be committed."
    } else {
        "Help your agent know when and how to use GitHits."
    };
    let choices = vec![
        choice(
            "Install skills and instructions (recommended)",
            "Skills and instructions",
            description,
        ),
        choice(
            "Configure MCP only",
            "MCP only",
            "Connect without skills or instruction files.",
        ),
    ];
    Ok(answer(
        prompt::select(
            "Install supporting skills and instructions?",
            choices,
            0,
            options.no_color,
        )
        .await,
    )? == 0)
}

pub(super) async fn hosted(question: Prompt, plain: bool) -> io::Result<host_auth::Choice> {
    let (label, choices) = match question {
        Prompt::SignIn => (
            "Complete sign-in now?",
            vec![
                choice("Sign in now", "", "Review and run each sign-in command."),
                choice("Show instructions", "", "Finish sign-in yourself."),
            ],
        ),
        Prompt::Run => (
            "Run this command?",
            vec![Choice::new("Run command"), Choice::new("Skip this tool")],
        ),
    };
    Ok(match prompt::select(label, choices, 0, plain).await? {
        Some(0) => host_auth::Choice::Yes,
        Some(_) => host_auth::Choice::Skip,
        None => host_auth::Choice::Cancel,
    })
}

pub(super) async fn skills(choices: Vec<Choice>, plain: bool) -> Result<Vec<usize>, ExitCode> {
    answer(
        prompt::multi_select(
            "Select which agents should use the CLI skills:",
            choices,
            plain,
        )
        .await,
    )
}

pub(super) async fn local(
    ui: &Terminal<'_>,
    flow: Flow,
    failure: Option<&setup::Outcome>,
) -> Result<bool, ExitCode> {
    let later = "Sign in later with\n`npx -y githits@latest login`.";
    let (label, first, second, default) = match failure {
        None => (
            if flow.no_browser {
                "Continue with sign-in and print the URL?"
            } else {
                "Continue with browser sign-in?"
            },
            choice("Sign in now", "", "Connect this CLI to GitHits."),
            choice("Skip for now", "", later),
            0,
        ),
        Some(setup::Outcome::Failed(error)) => (
            "Authentication failed. What would you like to do?",
            Choice::new("Retry sign in"),
            choice("Continue setup without signing in", "", later),
            recovery_default(error),
        ),
        Some(_) => (
            "What would you like to do?",
            Choice::new("Retry sign in"),
            Choice::new("Continue setup without signing in"),
            0,
        ),
    };
    let choices = vec![first, second, Choice::new("Cancel setup")];
    match reply(
        prompt::select(label, choices, default, ui.options.no_color).await,
        true,
    )? {
        0 => Ok(true),
        1 => Ok(false),
        _ => Err(cancel(true)),
    }
}

fn recovery_default(error: &crate::Failure) -> usize {
    usize::from(
        error.code == "RATE_LIMITED"
            || !error.retryable
                && error
                    .details
                    .as_ref()
                    .is_some_and(|d| d.get("action").is_some()),
    )
}

#[test]
fn default_retries_transient_failures_but_respects_non_retryable_advice() {
    assert_eq!(
        recovery_default(&crate::Failure::rate_limited("Wait.", Some(17))),
        1
    );
    for retryable in [true, false] {
        let error = crate::Failure {
            details: Some(serde_json::json!({"action":"advice"})),
            ..crate::Failure::new("TIMEOUT", "fixture", retryable)
        };
        assert_eq!(recovery_default(&error), usize::from(!retryable));
    }
}

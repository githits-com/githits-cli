mod progress;

use crate::mcp::RequestProgress;
use crate::{AutoLogin, Environment, Failure, client};
use clap::Args;
use githits_tools::{
    ApiClient, Format, ResearchDisplay, ResearchFailure, ResearchInput, ResearchInterruption,
    ResearchRequest, ResearchSourceFormat, ResearchState, has_retry_guidance, interrupted_research,
    research_output, run_research, run_research_with_state, sanitize_research_text,
};
use serde_json::Value;
use std::{
    io::{IsTerminal, Write, stderr, stdout},
    process::ExitCode,
};

#[derive(Args)]
#[command(
    about = "Research a public repository or package to answer a question",
    override_usage = "githits research [options] [target] <question>\n       githits research --thread <UUID> <question>",
    long_about = "Answer a question about an open-source package or repository. Quote multi-word questions. Ask for missing information. Sources are included. Use and cite a sufficient answer directly. Open sources only for a specific missing detail, contradiction, or explicit source-inspection request. Prefer direct reads or package commands when sufficient. Supply a package or repository target or omit it for identification. Research covers package and repository targets, including their docs. Use direct lookup for site: targets.",
    after_help = "If Research returns candidates, retry with the one matching established context. Reuse --thread for follow-ups and name scope changes in the question. Respect retry delays and daily resets. After a failure, use a direct lookup for a specific gap."
)]
pub(crate) struct ResearchArgs {
    /// Question, or target when followed by a question.
    target_or_question: Option<String>,
    /// Question to answer from indexed public sources.
    question: Option<String>,
    /// Continue an existing Research thread.
    #[arg(long, value_name = "UUID")]
    thread: Option<String>,
    /// Source pointers as CLI read commands (default) or upstream URLs (choices: "cli", "url").
    #[arg(long, value_parser = ["cli", "url"], value_name = "format", hide_possible_values = true)]
    source_format: Option<String>,
    /// Output the response as JSON.
    #[arg(long)]
    json: bool,
}

impl ResearchArgs {
    fn input(self) -> Result<ResearchInput, Failure> {
        let (target, question) = match (self.target_or_question, self.question) {
            (target, Some(question)) => (target, question),
            (Some(question), None) => (None, question),
            (None, None) => {
                return Err(Failure::new(
                    "INVALID_ARGUMENT",
                    if self.thread.is_some() {
                        "Provide a question to continue the thread."
                    } else {
                        "Provide a question, optionally preceded by a target."
                    },
                    false,
                ));
            }
        };
        // Only plain argument diagnostics can reflow. Preparation errors can
        // contain a copyable repository ref whose whitespace must survive.
        if githits_tools::is_blank_argument(&question) {
            return Err(crate::configuration("Provide a non-empty question."));
        }
        // Shared preparation diagnoses a target combined with --thread first.
        if self.thread.is_none()
            && target
                .as_deref()
                .is_some_and(githits_tools::is_blank_argument)
        {
            return Err(crate::configuration(
                "Provide a non-empty target or omit it.",
            ));
        }
        Ok(ResearchInput {
            target,
            question,
            thread_id: self.thread,
            source_format: self
                .source_format
                .as_deref()
                .filter(|&value| value == "url")
                .map(|_| ResearchSourceFormat::Url),
            format: if self.json {
                Format::Json
            } else {
                Format::Text
            },
        })
    }

    pub(crate) async fn run(self, auto_login: Option<AutoLogin>) -> ExitCode {
        let json = self.json;
        let input = self.input();
        if let Err(error) = &input
            && !json
        {
            eprintln!(
                "{}",
                crate::error_text(error, crate::terminal::stderr_width(80))
            );
            return ExitCode::FAILURE;
        }
        let prepared = input.and_then(|input| {
            let format = input.format;
            input
                .prepare(ResearchSourceFormat::Cli)
                .map(|request| (request, format))
        });
        let mut failure_exit = ExitCode::FAILURE;
        let result = match prepared {
            Ok((request, format)) => {
                if let Some(auto_login) = auto_login
                    && let Err(exit) = auto_login.run().await
                {
                    return exit;
                }
                // The host protects a sent refresh. Credit warnings start only after submission.
                // Prefer a completed answer over an interrupt in the same poll.
                match authenticated_client().await {
                    Err(error) => Err(error.into()),
                    Ok(client) => {
                        crate::interrupt::command_handles_interrupts();
                        let mut state = ResearchState::Idle;
                        let display = tokio::select! {
                            biased;
                            result = execute_cli(&client, &request, format, &mut state) => result,
                            Ok(()) = tokio::signal::ctrl_c() => {
                                match interrupted_research(state, &request) {
                                    ResearchInterruption::Silent => return ExitCode::from(130),
                                    ResearchInterruption::Complete(result) => result,
                                    ResearchInterruption::Pending(error) => {
                                        failure_exit = ExitCode::from(130);
                                        Err(error)
                                    }
                                }
                            }
                        };
                        display.map(|answer| research_output(&answer, format, true))
                    }
                }
            }
            Err(error) => Err(error.into()),
        };
        match result {
            Ok(mut output) => {
                if json {
                    output.push('\n');
                }
                write_output(stdout(), output, ExitCode::SUCCESS).await
            }
            Err(mut failure) => {
                let output = if json {
                    crate::auth::add_terms_action(&mut failure.error);
                    failure.json()
                } else {
                    failure.text(true, cli_diagnostic)
                };
                write_output(stderr(), format!("{output}\n"), failure_exit).await
            }
        }
    }
}

async fn write_output(
    #[cfg(unix)] mut stream: impl Write + IsTerminal + std::os::fd::AsFd,
    #[cfg(not(unix))] mut stream: impl Write,
    output: String,
    status: ExitCode,
) -> ExitCode {
    // Diagnostic output is best effort. Preserve the original failure status.
    let finish = |written: bool| {
        if written || status != ExitCode::SUCCESS {
            status
        } else {
            ExitCode::FAILURE
        }
    };
    // Tokio keeps SIGINT installed. A blocked pipe must not keep the runtime
    // from handling Ctrl-C, or hold a standard stream lock during teardown.
    #[cfg(unix)]
    if !stream.is_terminal() {
        let Ok(fd) = stream.as_fd().try_clone_to_owned() else {
            return finish(false);
        };
        let (sender, receiver) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let _ = sender.send(std::fs::File::from(fd).write_all(output.as_bytes()));
        });
        return tokio::select! {
            result = receiver => finish(matches!(result, Ok(Ok(())))),
            Ok(()) = tokio::signal::ctrl_c() => ExitCode::from(130),
        };
    }
    finish(
        stream
            .write_all(output.as_bytes())
            .and_then(|()| stream.flush())
            .is_ok(),
    )
}

async fn execute_cli(
    client: &ApiClient,
    request: &ResearchRequest,
    format: Format,
    state: &mut ResearchState,
) -> Result<ResearchDisplay, ResearchFailure> {
    if format == Format::Text && stdout().is_terminal() && stderr().is_terminal() {
        let (on_progress, updates) = progress::updates();
        let result = run_research_with_state(client, request, on_progress, true, state);
        tokio::pin!(result);
        tokio::select! {
            biased;
            () = progress::terminal(request.target.as_deref(), updates) => result.await,
            result = &mut result => result,
        }
    } else {
        run_research_with_state(client, request, |_| {}, true, state).await
    }
}

async fn authenticated_client() -> Result<ApiClient, Failure> {
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    client(environment, credential)
}

pub(super) async fn execute(
    input: ResearchInput,
    progress: Option<&RequestProgress>,
) -> Result<String, ResearchFailure> {
    let format = input.format;
    let request = input.prepare(ResearchSourceFormat::Mcp)?;
    let display = execute_mcp(&request, progress).await?;
    Ok(research_output(&display, format, false))
}

async fn execute_mcp(
    request: &ResearchRequest,
    progress: Option<&RequestProgress>,
) -> Result<ResearchDisplay, ResearchFailure> {
    let client = authenticated_client();
    let Some(progress) = progress else {
        let client = client.await?;
        return run_research(&client, request, |_| {}, false).await;
    };
    let (on_progress, updates) = progress::updates();
    let display = async {
        let client = client.await?;
        run_research(&client, request, on_progress, false).await
    };
    tokio::pin!(display);
    tokio::select! {
        biased;
        () = progress::mcp(progress, request.target.as_deref(), updates) => display.await,
        result = &mut display => result,
    }
}

fn cli_diagnostic(error: &Failure) -> String {
    let width = crate::terminal::stderr_width(80).min(80);
    let auth = matches!(
        error.code,
        "AUTH_REQUIRED" | "REAUTH_REQUIRED" | "TERMS_ACCEPTANCE_REQUIRED"
    ) || (error.code == "PROTOCOL_ERROR"
        && error
            .details
            .as_ref()
            .is_some_and(|d| d["action"].is_string()));
    let mut text = if auth {
        crate::error_text(error, width)
    } else {
        sanitize_research_text(&error.message)
    };
    let detail = |name| error.details.as_ref().and_then(|details| details.get(name));
    match (error.code, error.retryable) {
        ("RATE_LIMITED" | "BACKEND_ERROR", true) => {
            if let Some(delay) = detail("retryAfterSeconds").and_then(Value::as_u64) {
                text.push_str(&format!(" {}", retry_advice(delay)));
            } else if error.code == "RATE_LIMITED" && !has_retry_guidance(&text) {
                text.push_str(" Try again shortly.");
            }
        }
        ("TIMEOUT" | "NETWORK", true) if !has_retry_guidance(&text) => text.push_str(" Try again."),
        _ => {}
    }
    // Add retry advice and check for duplicate hints before inserting line breaks.
    let hint = detail("hint")
        .and_then(Value::as_str)
        .map(sanitize_research_text)
        .filter(|hint| !text.contains(hint));
    if !auth {
        text = githits_tools::wrap_terminal_prose(&text, width);
    }
    if let Some(hint) = hint {
        let wrapped =
            githits_tools::wrap_terminal_prose(&format!("hint: {hint}"), width.saturating_sub(2));
        text.push_str(&format!("\n  {}", wrapped.replace('\n', "\n  ")));
    }
    if let Some(example) = detail("example").and_then(Value::as_str) {
        text.push_str(&format!("\nExample:\n{example}"));
    }
    text
}

fn retry_advice(seconds: u64) -> String {
    match seconds {
        0 => "Try again now.".into(),
        1 => "Try again in 1 second.".into(),
        _ => format!("Try again in {seconds} seconds."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn support_ids_use_the_host_labels_on_separate_indented_lines() {
        let request = ResearchRequest {
            target: None,
            thread_id: None,
            question: "Why?".into(),
            source_format: ResearchSourceFormat::Cli,
        };
        for (cli, expected) in [
            (true, "  Research run ID: run\n  Thread ID: thread"),
            (false, "  Thread: thread\n  Tool call: run"),
        ] {
            let state = ResearchState::Received {
                status: 200,
                retry_after_seconds: None,
                tool_call_id: Some("run".into()),
                thread_id: Some("thread".into()),
            };
            let ResearchInterruption::Pending(error) = interrupted_research(state, &request) else {
                panic!("expected pending request")
            };
            let text = error.text(cli, |error| error.message.clone());
            assert!(text.ends_with(&format!("include:\n\n{expected}")));
        }
    }

    #[test]
    fn interrupted_rejections_keep_known_facts_without_guessing_the_body() {
        let request = ResearchRequest {
            target: None,
            thread_id: Some("existing".into()),
            question: "Why?".into(),
            source_format: ResearchSourceFormat::Cli,
        };
        for status in [400, 401, 403] {
            let state = ResearchState::Received {
                status,
                retry_after_seconds: None,
                tool_call_id: None,
                thread_id: None,
            };
            let ResearchInterruption::Pending(error) = interrupted_research(state, &request) else {
                panic!("expected rejection");
            };
            assert_eq!(
                error.error.code,
                if status == 400 {
                    "INVALID_ARGUMENT"
                } else {
                    "ACCESS_DENIED"
                }
            );
            assert!(!error.error.message.contains("Agent sessions"));
            assert_eq!(
                error.error.message.contains("githits settings terms"),
                status == 403
            );
        }
        for known in [false, true] {
            let state = ResearchState::Received {
                status: 429,
                retry_after_seconds: Some(37),
                tool_call_id: known.then(|| "run".to_owned()),
                thread_id: None,
            };
            let ResearchInterruption::Pending(error) = interrupted_research(state, &request) else {
                panic!("expected rate limit")
            };
            let body: Value = serde_json::from_str(&error.json()).unwrap();
            assert_eq!(body["code"], "RATE_LIMITED");
            assert_eq!(body["retryable"], false);
            assert_eq!(body["thread_id"], "existing");
            assert_eq!(body.get("tool_call_id").is_some(), known);
            assert_eq!(body["details"]["retryAfterSeconds"], 37);
            let message = body["error"].as_str().unwrap();
            assert!(message.contains("Wait at least 37 seconds"));
            assert!(!message.contains("Agent sessions"));
            assert_eq!(
                message.ends_with("include tool_call_id and thread_id."),
                known
            );
            assert!(!message.contains("more credits"));
        }
        let fresh = ResearchRequest {
            thread_id: None,
            ..request
        };
        let ResearchInterruption::Pending(error) =
            interrupted_research(ResearchState::Dispatched, &fresh)
        else {
            panic!("expected pending request")
        };
        assert!(!error.json().contains("support@githits.com"));
    }

    #[test]
    fn refresh_network_failure_keeps_retry_advice() {
        let failure = Failure::new(
            "NETWORK",
            "Could not reach the GitHits sign-in service.",
            true,
        );
        assert!(cli_diagnostic(&failure).ends_with(" Try again."));
    }

    #[test]
    fn invalid_target_hint_is_shown_once() {
        let hint = "Choose a safe published version of this package and specify its exact version in the target.";
        let mut failure = crate::configuration(&format!("Could not resolve target. {hint}"));
        failure.details = Some(serde_json::json!({"hint":hint}));
        assert_eq!(cli_diagnostic(&failure).matches("Choose a safe").count(), 1);
    }
}

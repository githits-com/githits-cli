use crate::repository_target::{RepositoryTargetError, parse_repository_target};
use crate::{ApiClient, ApiError, Format, ToolError, error, format};
use githits_api::{IncompleteReason, ResearchError, ResearchProblem, normalize_research_id};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

pub use githits_api::{
    ResearchDisplay, ResearchProgress, ResearchRequest, ResearchSourceFormat, ResearchState,
};

const DAILY_LIMIT: &str = "Research daily request limit reached for this account or project. Try again after 00:00 UTC; do not retry before then. Reuse existing results or use a direct package/code/docs lookup for a specific remaining gap. Report required facts that remain unavailable. If this persists, contact support@githits.com.";
const REQUEST_LIMIT: &str = "Research request rate limit reached. Wait the returned delay, or pause briefly if none is given, before any Research call, including other targets, questions, or threads. Use direct lookups only for a specific missing fact.";
const PROVIDER_LIMIT: &str = "Research reached a repository provider rate limit. Respect any returned retry delay. Use a direct lookup for a specific missing fact.";
const MALFORMED_RESPONSE: &str = "GitHits returned an invalid Research response.";
const ACCESS_DENIED: &str = "Access to Research is denied. Confirm that your project has Research access. To check whether you need to accept the GitHits terms, use a personal token or sign in to the same GitHits account and run:\n\n  githits settings terms";
const GATEWAY_MESSAGE: &str = "Research failed.";
const TIMEOUT_MESSAGE: &str = "Research timed out.";
const CONNECTION_MESSAGE: &str =
    "Could not connect to GitHits. Check your connection and try again.";
const INTERRUPTION_MESSAGE: &str = "The Research response was interrupted.";

#[derive(Debug, Deserialize)]
pub struct ResearchInput {
    pub target: Option<String>,
    pub thread_id: Option<String>,
    pub question: String,
    pub source_format: Option<ResearchSourceFormat>,
    #[serde(default)]
    pub format: Format,
}

fn validate_operands(
    question: &str,
    target: Option<&str>,
    thread_id: Option<&str>,
    cli: bool,
) -> Result<Option<String>, ToolError> {
    if crate::is_blank_argument(question) {
        return Err(ToolError::argument("Provide a non-empty question."));
    }
    if target.is_some() && thread_id.is_some() {
        return Err(ToolError::argument(if cli {
            "Do not provide a target together with --thread."
        } else {
            "Provide at most one of target or thread_id."
        }));
    }
    if target.is_some_and(crate::is_blank_argument) {
        return Err(ToolError::argument(
            "Provide a non-empty target or omit it.",
        ));
    }
    if let Some(target) = target
        && let Some(Err(error @ RepositoryTargetError::LegacyRef { .. })) =
            parse_repository_target(target)
    {
        return Err(error.into());
    }
    thread_id
        .map(|thread| {
            normalize_research_id(thread).ok_or_else(|| {
                ToolError::argument(if cli {
                    "--thread must be one valid thread UUID."
                } else {
                    "thread_id must be one valid thread UUID."
                })
            })
        })
        .transpose()
}

impl ResearchInput {
    /// Validate local syntax before looking up credentials or starting progress.
    pub fn prepare(self, surface: ResearchSourceFormat) -> Result<ResearchRequest, ToolError> {
        let cli = surface == ResearchSourceFormat::Cli;
        let thread_id = validate_operands(
            &self.question,
            self.target.as_deref(),
            self.thread_id.as_deref(),
            cli,
        )?;
        Ok(ResearchRequest {
            target: self.target,
            thread_id,
            question: self.question,
            source_format: self.source_format.unwrap_or(surface),
        })
    }
}

/// Execute Research and retain server locators when mapping an HTTP or stream failure.
pub async fn run_research(
    client: &ApiClient,
    request: &ResearchRequest,
    on_progress: impl FnMut(ResearchProgress) + Send,
    cli: bool,
) -> Result<ResearchDisplay, ResearchFailure> {
    run_research_with_state(client, request, on_progress, cli, &mut ResearchState::Idle).await
}

/// Report progress and preserve the outcome if the host stops waiting.
pub async fn run_research_with_state(
    client: &ApiClient,
    request: &ResearchRequest,
    on_progress: impl FnMut(ResearchProgress) + Send,
    cli: bool,
    state: &mut ResearchState,
) -> Result<ResearchDisplay, ResearchFailure> {
    // Embedders may construct ResearchRequest without going through prepare.
    validate_operands(
        &request.question,
        request.target.as_deref(),
        request.thread_id.as_deref(),
        cli,
    )?;
    client
        .research_with_state(request, on_progress, state)
        .await
        .map_err(|error| map_failure(error, request, cli))
}

const SUPPORT: &str = " If you contact support@githits.com about this run, include";

fn map_failure(error: ResearchError, request: &ResearchRequest, cli: bool) -> ResearchFailure {
    let recover = |mut error: ToolError,
                   tool_call_id: Option<String>,
                   thread_id: Option<String>,
                   can_have_run: bool| {
        let uncertain = can_have_run
            && !error.retryable
            && matches!(
                error.code,
                "TIMEOUT" | "NETWORK" | "BACKEND_ERROR" | "PROTOCOL_ERROR"
            );
        let mut thread_id = thread_id;
        if uncertain {
            error.message.push_str(" The run may have completed, so it may still use credits. Running it again may use more credits.");
            thread_id = thread_id.or_else(|| request.thread_id.clone());
        }
        ResearchFailure {
            support: uncertain,
            error: Box::new(error),
            tool_call_id,
            thread_id,
        }
    };
    let problem = match error {
        ResearchError::Http(problem) | ResearchError::Stream(problem) => problem,
        ResearchError::Incomplete {
            reason,
            tool_call_id,
            thread_id,
        } => {
            let error = match reason {
                IncompleteReason::Timeout(duration) => ToolError {
                    details: duration.map(|d| json!({"timeoutMs":d.as_millis()})),
                    ..ToolError::new("TIMEOUT", TIMEOUT_MESSAGE, false)
                },
                IncompleteReason::RateLimited(delay) => {
                    return header_failure(Some(429), delay, tool_call_id, thread_id, request);
                }
                IncompleteReason::Interrupted => {
                    ToolError::new("NETWORK", INTERRUPTION_MESSAGE, false)
                }
                IncompleteReason::Malformed => {
                    ToolError::new("PROTOCOL_ERROR", MALFORMED_RESPONSE, false)
                }
                IncompleteReason::Gateway {
                    status,
                    retry_after_seconds,
                } => {
                    let mut error = match status {
                        503 => ToolError::new(
                            "BACKEND_ERROR",
                            "Research is temporarily unavailable.",
                            false,
                        ),
                        504 => ToolError::new("TIMEOUT", TIMEOUT_MESSAGE, false),
                        _ => ToolError::new("BACKEND_ERROR", GATEWAY_MESSAGE, false),
                    };
                    let mut details = json!({"status":status});
                    if let Some(delay) = retry_after_seconds {
                        details["retryAfterSeconds"] = json!(delay);
                    }
                    error.details = Some(details);
                    error
                }
            };
            return recover(error, tool_call_id, thread_id, true);
        }
        ResearchError::Api(ApiError::Network) => {
            return ToolError::new("NETWORK", CONNECTION_MESSAGE, true).into();
        }
        ResearchError::Api(ApiError::Forbidden) => {
            let mut error = ToolError::new("ACCESS_DENIED", ACCESS_DENIED, false);
            error.details = Some(json!({"status":403}));
            return error.into();
        }
        ResearchError::Api(error) => {
            return error::source_transport(error, MALFORMED_RESPONSE).into();
        }
    };
    recover(
        map_problem(&problem, request, cli),
        problem.tool_call_id,
        problem.thread_id,
        problem.common.status >= 500,
    )
}

/// The public display is already formatted for this surface.
pub fn research_output(display: &ResearchDisplay, format: Format, cli: bool) -> String {
    match format {
        Format::Json => serde_json::to_string(display).expect("serializable Research display"),
        Format::Text if cli => sanitize_research_text(&display.display_markdown),
        Format::Text => display.display_markdown.clone(),
    }
}

/// Strip terminal controls without reflowing authored Markdown or removing indentation.
pub fn sanitize_research_text(value: &str) -> String {
    value
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
        .map(|line| {
            line.split('\t')
                .map(format::sanitize)
                .collect::<Vec<_>>()
                .join("\t")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Shared machine-readable Research failure with optional public run locators.
#[derive(Debug, Serialize)]
pub struct ResearchFailure {
    #[serde(skip)]
    support: bool,
    #[serde(flatten)]
    pub error: Box<ToolError>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    thread_id: Option<String>,
}

impl From<ToolError> for ResearchFailure {
    fn from(error: ToolError) -> Self {
        Self {
            support: false,
            error: Box::new(error),
            tool_call_id: None,
            thread_id: None,
        }
    }
}

/// A complete event wins over cancellation. Only pending work needs recovery.
pub enum ResearchInterruption {
    Silent,
    Pending(ResearchFailure),
    Complete(Result<ResearchDisplay, ResearchFailure>),
}

/// Recover the latest outcome after dropping a CLI Research future.
pub fn interrupted_research(
    state: ResearchState,
    request: &ResearchRequest,
) -> ResearchInterruption {
    let (status, delay, tool_call_id, thread_id) = match state {
        ResearchState::Idle => return ResearchInterruption::Silent,
        ResearchState::Complete(result) => {
            return ResearchInterruption::Complete(
                result.map_err(|error| map_failure(error, request, true)),
            );
        }
        ResearchState::Dispatched => (None, None, None, None),
        ResearchState::Received {
            status,
            retry_after_seconds,
            tool_call_id,
            thread_id,
        } => (Some(status), retry_after_seconds, tool_call_id, thread_id),
    };
    ResearchInterruption::Pending(header_failure(
        status,
        delay,
        tool_call_id,
        thread_id,
        request,
    ))
}

// Only a complete problem can distinguish a daily quota from a short throttle.
fn header_failure(
    status: Option<u16>,
    delay: Option<u64>,
    tool_call_id: Option<String>,
    thread_id: Option<String>,
    request: &ResearchRequest,
) -> ResearchFailure {
    let known = tool_call_id.is_some() || thread_id.is_some();
    let thread_id = thread_id.or_else(|| request.thread_id.clone());
    let error = match status {
        Some(400 | 401 | 403) if !known => {
            let mut error = if status == Some(400) {
                ToolError::new(
                    "INVALID_ARGUMENT",
                    "GitHits rejected your Research request. Check the target and question.",
                    false,
                )
            } else if status == Some(403) {
                ToolError::new("ACCESS_DENIED", ACCESS_DENIED, false)
            } else {
                ToolError::new(
                    "ACCESS_DENIED",
                    "GitHits rejected your Research request before it ran.",
                    false,
                )
            };
            error.details = Some(json!({"status":status}));
            error
        }
        Some(429) => {
            // The body identifies the quota scope. Do not promise a short-term retry.
            let mut details = json!({"status":429});
            if let Some(seconds) = delay {
                details["retryAfterSeconds"] = json!(seconds);
            }
            let advice = match delay {
                Some(1) => "Wait at least 1 second before trying again.".into(),
                Some(seconds) if seconds > 1 => {
                    format!("Wait at least {seconds} seconds before trying again.")
                }
                _ => "Check your limits before trying again.".into(),
            };
            let message = if known {
                format!(
                    "GitHits received your Research request but hit the Research rate limit. {advice}"
                )
            } else {
                format!("Research rate limit reached. {advice}")
            };
            let mut error = ToolError::new("RATE_LIMITED", message, false);
            error.details = Some(details);
            error
        }
        _ => {
            let receipt = if known || matches!(status, Some(200..=299)) {
                "received"
            } else {
                "may have received"
            };
            ToolError::new(
                "CANCELLED",
                format!(
                    "Research stopped. GitHits {receipt} your request, so it may still use credits. Running it again may use more credits."
                ),
                false,
            )
        }
    };
    ResearchFailure {
        support: error.code == "CANCELLED" || (status == Some(429) && known),
        error: Box::new(error),
        tool_call_id,
        thread_id,
    }
}

impl ResearchFailure {
    pub fn json(mut self) -> String {
        if self.support {
            let fields = match (&self.tool_call_id, &self.thread_id) {
                (Some(_), Some(_)) => " tool_call_id and thread_id.",
                (Some(_), None) => " tool_call_id.",
                (None, Some(_)) => " thread_id.",
                (None, None) => "",
            };
            if !fields.is_empty() {
                self.error.message.push_str(SUPPORT);
                self.error.message.push_str(fields);
            }
        }
        serde_json::to_string(&self).expect("serializable Research failure")
    }

    /// Format the support prompt at the host's width before appending the IDs.
    pub fn text(mut self, cli: bool, render: impl FnOnce(&ToolError) -> String) -> String {
        if self.tool_call_id.is_none() && self.thread_id.is_none() {
            return render(&self.error);
        }
        if self.support {
            self.error.message.push_str(SUPPORT);
            self.error.message.push(':');
        }
        let mut diagnostic = render(&self.error);
        if self.support || !cli {
            diagnostic.push('\n');
        }
        let indent = if self.support { "  " } else { "" };
        let (first, second) = if cli {
            (
                ("Research run ID", &self.tool_call_id),
                ("Thread ID", &self.thread_id),
            )
        } else {
            (
                ("Thread", &self.thread_id),
                ("Tool call", &self.tool_call_id),
            )
        };
        for (label, id) in [first, second] {
            if let Some(id) = id {
                diagnostic.push_str(&format!("\n{indent}{label}: {id}"));
            }
        }
        diagnostic
    }
}

fn map_problem(problem: &ResearchProblem, request: &ResearchRequest, cli: bool) -> ToolError {
    let common = &problem.common;
    if common.code == "TERMS_ACCEPTANCE_REQUIRED" {
        return error::source_terms(common, cli);
    }
    let scope = problem.rate_limit_scope.as_deref();
    let (code, message, retryable) = match common.code.as_str() {
        "VALIDATION_ERROR" | "INVALID_SESSION_ID" => {
            ("INVALID_ARGUMENT", common.detail.as_str(), false)
        }
        "THREAD_CONFLICT" => (
            "INVALID_ARGUMENT",
            "This Research thread cannot accept another follow-up.",
            false,
        ),
        "THREAD_NOT_FOUND" => ("NOT_FOUND", "Research thread was not found.", false),
        "AUTHENTICATION_REQUIRED" => (
            "AUTH_REQUIRED",
            "GitHits could not accept the authentication token.",
            false,
        ),
        "REAUTH_REQUIRED" => ("REAUTH_REQUIRED", common.detail.as_str(), false),
        "FORBIDDEN" => ("ACCESS_DENIED", ACCESS_DENIED, false),
        "RATE_LIMITED" => (
            "RATE_LIMITED",
            match scope {
                Some("daily") => DAILY_LIMIT,
                Some("repository_provider") => PROVIDER_LIMIT,
                _ => REQUEST_LIMIT,
            },
            scope != Some("daily") && common.retryable.unwrap_or(true),
        ),
        "QUOTA_EXCEEDED" => ("RATE_LIMITED", common.detail.as_str(), false),
        "QUOTA_UNAVAILABLE" => ("BACKEND_ERROR", common.detail.as_str(), true),
        "TIMEOUT" if common.retryable == Some(true) => ("TIMEOUT", TIMEOUT_MESSAGE, true),
        "TIMEOUT" => ("TIMEOUT", TIMEOUT_MESSAGE, false),
        // The public API uses this for both admission refusals and failures
        // during execution. Neither a missing run ID nor Retry-After rules out a run.
        "UPSTREAM_UNAVAILABLE" => (
            "BACKEND_ERROR",
            "Research is temporarily unavailable.",
            common.retryable == Some(true),
        ),
        "UPSTREAM_ERROR" => ("BACKEND_ERROR", GATEWAY_MESSAGE, false),
        _ if common.status == 403 => ("ACCESS_DENIED", ACCESS_DENIED, false),
        _ if matches!(common.status, 400 | 422) => {
            ("INVALID_ARGUMENT", common.detail.as_str(), false)
        }
        _ if common.status == 502 => ("BACKEND_ERROR", GATEWAY_MESSAGE, false),
        _ if common.status == 504 => ("TIMEOUT", TIMEOUT_MESSAGE, false),
        _ => (
            "BACKEND_ERROR",
            common.detail.as_str(),
            common.retryable.unwrap_or(false),
        ),
    };
    let mut details = Map::new();
    details.insert("status".into(), json!(common.status));
    if matches!(
        common.code.as_str(),
        "VALIDATION_ERROR" | "INVALID_SESSION_ID"
    ) {
        details.insert("apiCode".into(), json!(common.code));
    }
    for (name, value) in [
        ("targetErrorCode", &problem.target_error_code),
        ("reason", &problem.target_resolution_reason),
        ("hint", &problem.hint),
        ("rateLimitScope", &problem.rate_limit_scope),
    ] {
        if let Some(value) = value {
            details.insert(name.into(), json!(value));
        }
    }
    if common.code == "QUOTA_EXCEEDED" {
        for (name, value) in [
            ("pool", json!(common.pool)),
            ("limit", json!(common.limit)),
            ("resetsAt", json!(common.resets_at)),
        ] {
            if !value.is_null() {
                details.insert(name.into(), value);
            }
        }
    }
    if let Some(delay) = common.retry_after_seconds {
        details.insert("retryAfterSeconds".into(), json!(delay));
    }
    match code {
        "AUTH_REQUIRED" => {
            details.insert("authSource".into(), json!("server"));
        }
        "REAUTH_REQUIRED" => {
            details.insert(
                "action".into(),
                json!("Sign in again in the GitHits app, then retry your request."),
            );
        }
        _ => {}
    }
    if cli
        && code == "RATE_LIMITED"
        && scope == Some("daily")
        && let Some(target) = request.target.as_deref()
        && crate::search::parse_search_target(target).is_ok()
    {
        let target = format::shell_quote(target);
        details.insert(
            "example".into(),
            json!(format!("githits search --in {target} -- 'your query'")),
        );
    }
    let message = problem
        .hint
        .as_deref()
        .filter(|hint| problem.target_error_code.is_some() && !message.contains(hint))
        .map_or_else(|| message.to_owned(), |hint| format!("{message} {hint}"));
    ToolError {
        details: Some(Value::Object(details)),
        ..ToolError::new(code, message, retryable)
    }
}

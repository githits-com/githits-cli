//! Public Research transport. Progress is advisory and never permits a replay.

use crate::{ApiClient, ApiError, BearerToken, PublicProblem, RequestDiagnostics, retry_after};
use reqwest::{Response, StatusCode, header};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use thiserror::Error;

/// Time budget for a Research response, including delivery after the server deadline.
pub const RESEARCH_TIMEOUT: Duration = crate::DEFAULT_REQUEST_TIMEOUT;
const MAX_FRAME: usize = 8 * 1024 * 1024;
const MAX_PROBLEM: usize = 64 * 1024;
const DISPLAY: &str = "application/vnd.githits.research-display+json";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ResearchSourceFormat {
    Cli,
    Mcp,
    Url,
}

#[derive(Debug, Serialize)]
pub struct ResearchRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    pub question: String,
    pub source_format: ResearchSourceFormat,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ResearchDisplay {
    pub display_markdown: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ResearchProgress {
    pub sequence: u32,
    pub stage: String,
    pub message: String,
}

#[derive(Debug, Deserialize, Error)]
#[error("{common}")]
pub struct ResearchProblem {
    #[serde(flatten)]
    pub common: PublicProblem,
    pub target_error_code: Option<String>,
    pub target_resolution_reason: Option<String>,
    pub hint: Option<String>,
    pub rate_limit_scope: Option<String>,
    pub tool_call_id: Option<String>,
    pub thread_id: Option<String>,
    #[serde(default, rename = "status")]
    wire_status: u16,
    #[serde(default)]
    retry_after: Option<String>,
}

#[derive(Debug, Error)]
pub enum ResearchError {
    #[error(transparent)]
    Api(#[from] ApiError),
    #[error(transparent)]
    Http(Box<ResearchProblem>),
    #[error(transparent)]
    Stream(Box<ResearchProblem>),
    #[error("The Research response was interrupted before completion")]
    Incomplete {
        reason: IncompleteReason,
        tool_call_id: Option<String>,
        thread_id: Option<String>,
    },
}

#[derive(Debug)]
pub enum IncompleteReason {
    Interrupted,
    Timeout(Option<Duration>),
    RateLimited(Option<u64>),
    Malformed,
    Gateway {
        status: u16,
        retry_after_seconds: Option<u64>,
    },
}

fn timeout_reason(start: Instant) -> IncompleteReason {
    IncompleteReason::Timeout((start.elapsed() >= RESEARCH_TIMEOUT).then_some(RESEARCH_TIMEOUT))
}

fn incomplete(reason: IncompleteReason, headers: Option<&header::HeaderMap>) -> ResearchError {
    ResearchError::Incomplete {
        reason,
        tool_call_id: headers.and_then(|h| header_id(h, "x-githits-tool-call-id")),
        thread_id: headers.and_then(|h| header_id(h, "x-githits-thread-id")),
    }
}

/// What a caller that stops waiting can still recover from the last HTTP attempt.
#[derive(Default)]
pub enum ResearchState {
    #[default]
    Idle,
    Dispatched,
    Received {
        status: u16,
        retry_after_seconds: Option<u64>,
        tool_call_id: Option<String>,
        thread_id: Option<String>,
    },
    Complete(Result<ResearchDisplay, ResearchError>),
}

impl ApiClient {
    /// Observe one Research operation. Only explicit route absence permits fallback.
    pub async fn research(
        &self,
        request: &ResearchRequest,
        on_progress: impl FnMut(ResearchProgress) + Send,
    ) -> Result<ResearchDisplay, ResearchError> {
        self.research_with_state(request, on_progress, &mut ResearchState::Idle)
            .await
    }

    /// Keep the last known outcome available when the caller drops this future.
    pub async fn research_with_state(
        &self,
        request: &ResearchRequest,
        mut on_progress: impl FnMut(ResearchProgress) + Send,
        state: &mut ResearchState,
    ) -> Result<ResearchDisplay, ResearchError> {
        *state = ResearchState::Idle;
        let mut token = (self.credentials)()?;
        let mut can_refresh = true;
        let mut stream = true;
        loop {
            let result = self
                .research_attempt(request, &token, stream, &mut on_progress, state)
                .await;
            let Err(ResearchError::Http(problem)) = &result else {
                return result;
            };
            match (problem.common.status, problem.common.code.as_str()) {
                (404, "ROUTE_NOT_FOUND") | (405, "METHOD_NOT_ALLOWED") if stream => {
                    stream = false;
                }
                (status, code) if can_refresh && crate::refreshable_rejection(status, code) => {
                    let Some(refresh) = &self.refresh_authentication else {
                        return result;
                    };
                    *state = ResearchState::Idle;
                    let Some(fresh_token) = refresh(token).await? else {
                        return result;
                    };
                    token = fresh_token;
                    can_refresh = false;
                }
                _ => return result,
            }
        }
    }

    async fn research_attempt(
        &self,
        request: &ResearchRequest,
        token: &BearerToken,
        stream: bool,
        on_progress: &mut (impl FnMut(ResearchProgress) + Send),
        state: &mut ResearchState,
    ) -> Result<ResearchDisplay, ResearchError> {
        let segments = ["v1", "experimental", "research"].into_iter();
        let url = self.url(segments.chain(stream.then_some("stream")))?;
        let builder = self
            .http
            .post(url.clone())
            .header(
                header::ACCEPT,
                if stream { "text/event-stream" } else { DISPLAY },
            )
            .json(request);
        let mut diagnostics = ResearchDiagnostics::new(self, url.path());
        *state = ResearchState::Dispatched;
        let mut response = self
            .authorized_request(builder, token)
            .send()
            .await
            .map_err(|error| {
                if error.is_connect() {
                    ApiError::Network.into()
                } else if error.is_timeout() {
                    incomplete(timeout_reason(diagnostics.start), None)
                } else {
                    incomplete(IncompleteReason::Interrupted, None)
                }
            })?;
        diagnostics.status = Some(response.status().as_u16());
        *state = ResearchState::Received {
            status: response.status().as_u16(),
            retry_after_seconds: response
                .headers()
                .get(header::RETRY_AFTER)
                .and_then(retry_after),
            tool_call_id: header_id(response.headers(), "x-githits-tool-call-id"),
            thread_id: header_id(response.headers(), "x-githits-thread-id"),
        };
        if !response.status().is_success() {
            return Err(read_problem(&mut response, &mut diagnostics).await);
        }
        let expected = if stream { "text/event-stream" } else { DISPLAY };
        if response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            != Some(expected)
        {
            return Err(incomplete(
                IncompleteReason::Malformed,
                Some(response.headers()),
            ));
        }
        let result = if stream {
            read_stream(&mut response, on_progress, &mut diagnostics, state).await
        } else {
            read_body(&mut response, MAX_FRAME, &mut diagnostics.bytes)
                .await
                .and_then(|body| display(&body))
                .map_err(Into::into)
        };
        result.map_err(|error| body_failure(error, response.headers(), diagnostics.start))
    }
}

fn body_failure(
    error: ResearchError,
    headers: &header::HeaderMap,
    start: Instant,
) -> ResearchError {
    match error {
        ResearchError::Api(ApiError::MalformedResponse) => {
            incomplete(IncompleteReason::Malformed, Some(headers))
        }
        ResearchError::Api(ApiError::Network) => {
            incomplete(IncompleteReason::Interrupted, Some(headers))
        }
        ResearchError::Api(ApiError::Timeout) => incomplete(timeout_reason(start), Some(headers)),
        other => other,
    }
}

struct ResearchDiagnostics<'a> {
    client: &'a ApiClient,
    path: &'a str,
    start: Instant,
    status: Option<u16>,
    bytes: usize,
    ignored_trailing_bytes: usize,
}

impl<'a> ResearchDiagnostics<'a> {
    fn new(client: &'a ApiClient, path: &'a str) -> Self {
        Self {
            client,
            path,
            start: Instant::now(),
            status: None,
            bytes: 0,
            ignored_trailing_bytes: 0,
        }
    }
}

impl Drop for ResearchDiagnostics<'_> {
    fn drop(&mut self) {
        (self.client.diagnostics)(RequestDiagnostics {
            method: "POST",
            path: self.path,
            status: self.status,
            duration: self.start.elapsed(),
            bytes: self.bytes,
            ignored_trailing_research_bytes: self.ignored_trailing_bytes,
        });
    }
}

async fn read_problem(
    response: &mut Response,
    diagnostics: &mut ResearchDiagnostics<'_>,
) -> ResearchError {
    let status = response.status();
    let body = read_body(response, MAX_PROBLEM, &mut diagnostics.bytes).await;
    let headers = response.headers();
    let retry = headers.get(header::RETRY_AFTER).and_then(retry_after);
    let bytes = match body {
        Ok(bytes) => bytes,
        Err(ApiError::MalformedResponse | ApiError::Network) => Vec::new(),
        Err(ApiError::Timeout) if matches!(status.as_u16(), 400 | 422 | 429) => Vec::new(),
        Err(error) => return body_failure(error.into(), headers, diagnostics.start),
    };
    let Ok(mut problem) = serde_json::from_slice::<ResearchProblem>(&bytes) else {
        return if status.as_u16() == 429 {
            incomplete(IncompleteReason::RateLimited(retry), Some(headers))
        } else if status.is_server_error() {
            incomplete(
                IncompleteReason::Gateway {
                    status: status.as_u16(),
                    retry_after_seconds: retry,
                },
                Some(headers),
            )
        } else {
            ApiError::from_response(status, &bytes, retry).into()
        };
    };
    problem.common.status = status.as_u16();
    problem.common.retry_after_seconds = retry;
    problem.thread_id = header_id(headers, "x-githits-thread-id");
    problem.tool_call_id = header_id(headers, "x-githits-tool-call-id");
    ResearchError::Http(Box::new(problem))
}

fn header_id(headers: &header::HeaderMap, name: &'static str) -> Option<String> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    if values.next().is_some() {
        return None;
    }
    normalize_research_id(value)
}

/// Normalize the UUIDv7 syntax shared by Research thread inputs and diagnostics.
pub fn normalize_research_id(value: &str) -> Option<String> {
    let value_bytes = value.as_bytes();
    if value_bytes.len() != 36
        || value_bytes[14] != b'7'
        || !matches!(value_bytes[19], b'8' | b'9' | b'a' | b'A' | b'b' | b'B')
        || !value_bytes.iter().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                *byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
    {
        return None;
    }
    Some(value.to_ascii_lowercase())
}

fn display(bytes: &[u8]) -> Result<ResearchDisplay, ApiError> {
    let result: ResearchDisplay =
        serde_json::from_slice(bytes).map_err(|_| ApiError::MalformedResponse)?;
    if result.display_markdown.trim().is_empty()
        || result.thread_id.is_some() && result.tool_call_id.is_none()
        || [&result.tool_call_id, &result.thread_id]
            .into_iter()
            .flatten()
            .any(|id| normalize_research_id(id).is_none())
    {
        return Err(ApiError::MalformedResponse);
    }
    Ok(result)
}

async fn read_body(
    response: &mut Response,
    limit: usize,
    seen: &mut usize,
) -> Result<Vec<u8>, ApiError> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(ApiError::MalformedResponse);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        *seen = seen.saturating_add(chunk.len());
        if bytes.len() + chunk.len() > limit {
            return Err(ApiError::MalformedResponse);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn network(error: reqwest::Error) -> ApiError {
    if error.is_timeout() {
        ApiError::Timeout
    } else {
        ApiError::Network
    }
}

async fn read_stream(
    response: &mut Response,
    on_progress: &mut impl FnMut(ResearchProgress),
    diagnostics: &mut ResearchDiagnostics<'_>,
    state: &mut ResearchState,
) -> Result<ResearchDisplay, ResearchError> {
    let mut parser = Sse::default();
    let mut line = Vec::new();
    loop {
        let chunk = match response.chunk().await {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(error) if error.is_timeout() => return Err(ApiError::Timeout.into()),
            Err(_) => return Err(ApiError::Network.into()),
        };
        diagnostics.bytes = diagnostics.bytes.saturating_add(chunk.len());
        let mut remaining = chunk.as_ref();
        while parser.terminal.is_none() && !remaining.is_empty() {
            let end = remaining
                .iter()
                .position(|byte| *byte == b'\n')
                .map_or(remaining.len(), |index| index + 1);
            let (part, rest) = remaining.split_at(end);
            remaining = rest;
            if parser.data.len() + line.len() + part.len() > MAX_FRAME {
                return Err(ApiError::MalformedResponse.into());
            }
            line.extend_from_slice(part);
            if let Some(full) = line.strip_suffix(b"\n") {
                parser.line(full.strip_suffix(b"\r").unwrap_or(full), on_progress)?;
                line.clear();
            }
        }
        let Some(mut terminal) = parser.terminal.take() else {
            continue;
        };
        // A terminal error can omit the recovery IDs already sent in headers.
        if let Err(ResearchError::Stream(problem)) = &mut terminal
            && let ResearchState::Received {
                tool_call_id,
                thread_id,
                ..
            } = state
        {
            problem.tool_call_id = problem.tool_call_id.take().or_else(|| tool_call_id.take());
            problem.thread_id = problem.thread_id.take().or_else(|| thread_id.take());
        }
        // Preserve the validated event across cancellation or transport loss while draining.
        *state = ResearchState::Complete(terminal);
        diagnostics.ignored_trailing_bytes = diagnostics
            .ignored_trailing_bytes
            .saturating_add(remaining.len());
        while let Ok(Some(chunk)) = response.chunk().await {
            diagnostics.bytes = diagnostics.bytes.saturating_add(chunk.len());
            diagnostics.ignored_trailing_bytes = diagnostics
                .ignored_trailing_bytes
                .saturating_add(chunk.len());
        }
        let ResearchState::Complete(result) = std::mem::take(state) else {
            unreachable!()
        };
        return result;
    }
    Err(ApiError::Network.into())
}

#[derive(Default)]
struct Sse {
    event: Option<Event>,
    data: Vec<u8>,
    last_sequence: u32,
    terminal: Option<Result<ResearchDisplay, ResearchError>>,
}

enum Event {
    Progress,
    Result,
    Error,
    Other,
}

impl Sse {
    fn line(
        &mut self,
        line: &[u8],
        on_progress: &mut impl FnMut(ResearchProgress),
    ) -> Result<(), ApiError> {
        if line.starts_with(b":") {
            return Ok(());
        }
        if line.is_empty() {
            return self.finish_frame(on_progress);
        }
        let (field, value) = line
            .iter()
            .position(|byte| *byte == b':')
            .map_or((line, &[][..]), |index| {
                (&line[..index], &line[index + 1..])
            });
        let value = value.strip_prefix(b" ").unwrap_or(value);
        match field {
            b"event" => {
                if self.event.is_some() {
                    return Err(ApiError::MalformedResponse);
                }
                self.event = Some(match value {
                    b"progress" => Event::Progress,
                    b"result" => Event::Result,
                    b"error" => Event::Error,
                    _ => Event::Other,
                });
            }
            b"data" => {
                self.data.extend_from_slice(value);
                self.data.push(b'\n');
            }
            // SSE metadata does not change this one-shot request.
            _ => {}
        }
        Ok(())
    }

    fn finish_frame(
        &mut self,
        on_progress: &mut impl FnMut(ResearchProgress),
    ) -> Result<(), ApiError> {
        let event = self.event.take();
        if event.is_none() && self.data.is_empty() {
            return Ok(());
        }
        let data = self.data.strip_suffix(b"\n").unwrap_or(&self.data);
        let event = event.unwrap_or(Event::Other);
        match event {
            Event::Progress => {
                // A complete terminal can still arrive after bad advisory progress.
                if let Ok(progress) = serde_json::from_slice::<ResearchProgress>(data)
                    && progress.sequence > self.last_sequence
                    && progress.sequence <= i32::MAX as u32
                {
                    self.last_sequence = progress.sequence;
                    on_progress(progress);
                }
            }
            Event::Result => self.terminal = Some(Ok(display(data)?)),
            Event::Error => {
                let mut problem: ResearchProblem =
                    serde_json::from_slice(data).map_err(|_| ApiError::MalformedResponse)?;
                if !matches!(StatusCode::from_u16(problem.wire_status), Ok(code) if code.is_client_error() || code.is_server_error())
                {
                    return Err(ApiError::MalformedResponse);
                }
                problem.common.status = problem.wire_status;
                problem.common.retry_after_seconds = problem
                    .retry_after
                    .as_deref()
                    .and_then(|value| header::HeaderValue::from_str(value).ok())
                    .as_ref()
                    .and_then(retry_after);
                problem.thread_id = problem.thread_id.as_deref().and_then(normalize_research_id);
                problem.tool_call_id = problem
                    .tool_call_id
                    .as_deref()
                    .and_then(normalize_research_id);
                self.terminal = Some(Err(ResearchError::Stream(Box::new(problem))));
            }
            Event::Other => {}
        }
        self.data.clear();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn research_stream_ignores_metadata_and_unrecognized_events() {
        let mut frames = Sse::default();
        for line in [
            "event: new_event",
            "data: future content",
            "",
            "event: result",
            "id: ignored",
            "retry: 1000",
            "data",
            r#"data: {"display_markdown":"Answer."}"#,
            "",
        ] {
            frames
                .line(line.as_bytes(), &mut |_| panic!("no progress event"))
                .unwrap();
        }
        let display = frames.terminal.unwrap().unwrap();
        assert_eq!(display.display_markdown, "Answer.");
    }

    #[test]
    fn research_stream_keeps_the_result_after_invalid_progress() {
        let mut frames = Sse::default();
        let mut sequences = Vec::new();
        let mut observe = |event: ResearchProgress| sequences.push(event.sequence);
        for payload in [
            r#"data: {"sequence":2,"stage":"new_stage","message":"First"}"#,
            r#"data: {"sequence":2,"stage":"new_stage","message":"Duplicate"}"#,
            r#"data: {"sequence":1,"stage":"new_stage","message":"Stale"}"#,
            r#"data: {"sequence":2147483648,"stage":"new_stage","message":"Out of range"}"#,
            "data: {",
            r#"data: {"sequence":3,"stage":"new_stage","message":"Last"}"#,
        ] {
            for line in ["event: progress", payload, ""] {
                frames.line(line.as_bytes(), &mut observe).unwrap();
            }
        }
        let tool_call_id = "01900000-0000-7000-8000-000000000002";
        let result =
            format!(r#"data: {{"display_markdown":"Answer.","tool_call_id":"{tool_call_id}"}}"#);
        for line in ["event: result", &result, ""] {
            frames.line(line.as_bytes(), &mut observe).unwrap();
        }

        assert_eq!(sequences, vec![2, 3]);
        let result = frames.terminal.unwrap().unwrap();
        assert_eq!(result.display_markdown, "Answer.");
        assert_eq!(result.tool_call_id.as_deref(), Some(tool_call_id));
    }
}

#[cfg(test)]
mod timeout_tests {
    use super::*;
    async fn stalled(connect: bool) -> ResearchError {
        let (api, server) = crate::tests::stalled_client(connect).await;
        run_stalled(api, server).await
    }
    async fn run_stalled(api: ApiClient, server: tokio::task::JoinHandle<()>) -> ResearchError {
        let error = api
            .research(
                &ResearchRequest {
                    target: None,
                    thread_id: None,
                    question: "Why?".into(),
                    source_format: ResearchSourceFormat::Cli,
                },
                |_| {},
            )
            .await
            .unwrap_err();
        server.await.unwrap();
        error
    }
    #[tokio::test]
    async fn research_connect_timeout_is_retryable() {
        let error = stalled(true).await;
        assert!(
            matches!(error, ResearchError::Api(ApiError::Network)),
            "{error:?}"
        );
    }
    #[tokio::test]
    async fn stalled_throttle_preserves_rejection_and_delay() {
        let (api, server) = crate::tests::stalled_response(
            false,
            b"HTTP/1.1 429 Rate Limited\r\nRetry-After: 17\r\nX-Githits-Tool-Call-Id: 01900000-0000-7000-8000-000000000002\r\nContent-Length: 40\r\n\r\n{",
        )
        .await;
        assert!(matches!(
            run_stalled(api, server).await,
            ResearchError::Incomplete {
                reason: IncompleteReason::RateLimited(Some(17)),
                tool_call_id: Some(id), ..
            } if id == "01900000-0000-7000-8000-000000000002"
        ));
    }
    #[tokio::test]
    async fn early_research_body_timeout_does_not_claim_the_full_deadline() {
        let error = stalled(false).await;
        assert!(
            matches!(
                error,
                ResearchError::Incomplete {
                    reason: IncompleteReason::Timeout(None),
                    ..
                }
            ),
            "{error:?}"
        );
    }
}

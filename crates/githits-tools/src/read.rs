mod action;
pub(crate) use action::action;
mod error;
mod output;

use crate::{Format, ToolError};
use githits_api::{MAX_READ_WAIT_TIMEOUT_MS, ReadApi, ReadRequest, ReadResponse};
use serde::Deserialize;

pub const MAX_READ_LINE: u32 = i32::MAX as u32;
pub const DEFAULT_READ_WAIT_MS: u32 = 30_000;
const DEFAULT_SPAN: u32 = 150;
pub(crate) const MAX_SPAN: u32 = 300;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ReadSyntax {
    Cli,
    Mcp,
}

#[derive(Clone, Copy)]
pub struct ReadTextOptions {
    pub syntax: ReadSyntax,
    pub verbose: bool,
    pub width: usize,
    pub color: bool,
}

#[derive(Debug, Deserialize)]
pub struct ReadInput {
    pub target: String,
    pub path: Option<String>,
    pub selector: Option<String>,
    pub start_line: Option<f64>,
    pub end_line: Option<f64>,
    pub wait_timeout_ms: Option<f64>,
    #[serde(default)]
    pub format: Format,
}

pub struct ReadQuery {
    request: ReadRequest,
    target: String,
    selector: Option<String>,
    format: Format,
    exact_file: bool,
    start: Option<u32>,
    end: Option<u32>,
    capped: bool,
}

/// Check the CLI's compact package or repository operand without rewriting locator bytes.
pub fn validate_read_file_target(target: &str) -> Result<(), ToolError> {
    if let Some(repository) = crate::repository_target::parse_repository_target(target) {
        repository?;
    } else {
        crate::Target::parse(target)?;
    }
    Ok(())
}

pub fn is_exact_file(target: &str, path: Option<&str>, selector: Option<&str>) -> bool {
    selector.is_none()
        && !target.contains('#')
        && !target.trim().starts_with("site:")
        && path.is_some_and(|path| !path.trim().is_empty())
}

pub fn format_read_indexing(error: &ToolError, target: &str, width: usize) -> String {
    crate::indexing::pending_error(error, target, width, "This content is not available yet.")
}

impl ReadQuery {
    pub fn target(&self) -> &str {
        &self.target
    }
}

impl ReadInput {
    /// Apply caller bounds and display caps without modifying locator bytes.
    pub fn prepare(self, syntax: ReadSyntax) -> Result<ReadQuery, ToolError> {
        if self.target.trim().is_empty() {
            return Err(ToolError::argument("A nonempty string target is required."));
        }
        let path = self.path.filter(|path| !path.trim().is_empty());
        let exact_file = is_exact_file(&self.target, path.as_deref(), self.selector.as_deref());
        if let Some(selector) = &self.selector {
            if selector.trim().is_empty() {
                let message = match syntax {
                    ReadSyntax::Cli => "--selector must be nonblank.",
                    ReadSyntax::Mcp => "selector must be a nonblank string.",
                };
                return Err(ToolError::argument(message));
            }
            if selector.chars().any(char::is_control) {
                return Err(ToolError::argument(
                    "Selector cannot contain control characters.",
                ));
            }
            if self.target.contains('#') {
                return Err(ToolError::argument(
                    "Provide selector or a target fragment, not both.",
                ));
            }
        }
        if exact_file && let Some(path) = path.as_deref().filter(|path| path.ends_with('/')) {
            let path_json = serde_json::json!([path]);
            let message = match syntax {
                ReadSyntax::Cli => format!(
                    "`<path>` must be an exact file path, not a directory prefix. Use `{}` to list files, then pass an emitted path to `githits read`.",
                    error::list_command(path),
                ),
                ReadSyntax::Mcp => format!(
                    "`path` must be an exact file path, not a directory prefix. Use `list` with `paths: {path_json}` to list files, then pass an emitted `path` to `read`."
                ),
            };
            return Err(ToolError::argument(message));
        }
        let start = line(self.start_line, "start_line")?;
        let end = line(self.end_line, "end_line")?;
        if let (Some(start), Some(end)) = (start, end)
            && start > end
        {
            let (start_name, end_name) = match syntax {
                ReadSyntax::Cli if exact_file => ("--start", "--end"),
                _ => ("start_line", "end_line"),
            };
            return Err(ToolError::argument(format!(
                "Line range is reversed: {start_name} ({start}) must be ≤ {end_name} ({end})."
            )));
        }
        let wait = self.wait_timeout_ms.unwrap_or(DEFAULT_READ_WAIT_MS.into());
        if wait.fract() != 0.0 || !(0.0..=MAX_READ_WAIT_TIMEOUT_MS.into()).contains(&wait) {
            return Err(ToolError::argument(format!(
                "`wait_timeout_ms` must be an integer between 0 and {MAX_READ_WAIT_TIMEOUT_MS}. Got {wait}."
            )));
        }
        let (start_line, end_line, capped) = if syntax == ReadSyntax::Mcp && exact_file {
            let start_line = start.unwrap_or(1);
            let ceiling = (start_line + span(end) - 1).min(MAX_READ_LINE);
            (
                Some(start_line),
                Some(end.unwrap_or(ceiling).min(ceiling)),
                end.is_none_or(|end| end > ceiling),
            )
        } else {
            (start, end, false)
        };
        Ok(ReadQuery {
            request: ReadRequest {
                // A code read can return retry choices and timing instead of a
                // file, even when plain CLI success prints only the file bytes.
                source_details: !self.target.trim().starts_with("site:")
                    && (path.is_some() || self.selector.is_some() || self.target.contains('#')),
                target: self.target.clone(),
                selector: self.selector.clone(),
                path,
                start_line,
                end_line,
                wait_timeout_ms: wait as u32,
            },
            target: self.target,
            selector: self.selector,
            format: self.format,
            exact_file,
            start,
            end,
            capped,
        })
    }
}

impl ReadQuery {
    pub async fn run(
        self,
        api: &impl ReadApi,
        options: ReadTextOptions,
    ) -> Result<String, ToolError> {
        let path = self.request.path.clone();
        let response = api
            .read(self.request)
            .await
            .map_err(|error| error::map(error, path.as_deref(), self.exact_file, options.syntax))?;
        match response {
            ReadResponse::Code(result) => Ok(output::code(
                *result,
                output::CodeOptions {
                    target: &self.target,
                    path: path.as_deref(),
                    exact_file: self.exact_file,
                    capped: self.capped,
                    start: self.start,
                    end: self.end,
                    format: self.format,
                    text: options,
                },
            )),
            ReadResponse::Documentation(result) if !self.exact_file => {
                output::documentation(*result, self.end, self.format, options)
            }
            ReadResponse::Documentation(_) => Err(error::malformed()),
            ReadResponse::SymbolResolution(result) => Ok(output::symbol_resolution(
                result,
                &self.target,
                self.selector.as_deref(),
                self.format,
                options.syntax,
            )),
        }
    }
}

fn line(value: Option<f64>, name: &str) -> Result<Option<u32>, ToolError> {
    if let Some(value) = value
        && (value.fract() != 0.0 || !(1.0..=MAX_READ_LINE.into()).contains(&value))
    {
        return Err(ToolError::argument(format!(
            "`{name}` must be a positive integer (lines are 1-indexed). Got {value}."
        )));
    }
    Ok(value.map(|value| value as u32))
}

fn span(end: Option<u32>) -> u32 {
    if end.is_some() {
        MAX_SPAN
    } else {
        DEFAULT_SPAN
    }
}

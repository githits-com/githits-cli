mod error;
mod output;

use crate::{Format, Target, ToolError, repository_target::parse_repository_target};
use githits_api::{MAX_READ_WAIT_TIMEOUT_MS, ReadApi, ReadRequest, ReadResponse};
use serde::Deserialize;

pub const MAX_READ_LINE: u32 = i32::MAX as u32;
pub const DEFAULT_READ_WAIT_MS: u32 = 30_000;
const DEFAULT_SPAN: u32 = 150;
const MAX_SPAN: u32 = 300;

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

pub fn is_exact_file(target: &str, path: Option<&str>, selector: Option<&str>) -> bool {
    selector.is_none()
        && !target.contains('#')
        && !target.trim().starts_with("site:")
        && path.is_some_and(|path| !path.trim().is_empty())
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
        let target = match self.selector.as_deref() {
            Some(selector) => symbol_target(&self.target, selector)?,
            None => self.target.clone(),
        };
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
                target,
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

fn symbol_target(target: &str, selector: &str) -> Result<String, ToolError> {
    // The resolver decodes the target fragment after the HTTP query is decoded.
    let selector = selector.replace('%', "%25").replace('#', "%23");
    if Target::parse(target).is_ok() {
        return Ok(format!("{target}#{selector}"));
    }
    if let Some(Ok(repo)) = parse_repository_target(target.trim()) {
        if !target.contains("://") {
            return Ok(format!("{target}#{selector}"));
        }
        // A scheme and fragment makes the public resolver treat a repository as
        // documentation. The bare GitHub locator also preserves slash-bearing refs.
        if let Some(path) = repo.url.strip_prefix("https://github.com/") {
            let reference = repo
                .git_ref
                .map_or_else(String::new, |reference| format!("@{reference}"));
            return Ok(format!("github.com/{path}{reference}#{selector}"));
        }
        return Err(ToolError::new(
            "UNRESOLVABLE",
            "Use a compact repository target if supported by this provider, or read an exact file path and line range.",
            false,
        ));
    }
    Err(ToolError::new(
        "UNRESOLVABLE",
        "The public API does not support explicit documentation heading selectors. Use a documentation URL with its returned heading fragment.",
        false,
    ))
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

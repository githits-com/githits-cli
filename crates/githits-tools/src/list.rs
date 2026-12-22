mod error;

mod output;

use crate::{Format, ToolError};
use githits_api::{ListApi, ListGroup, ListIntent, ListRequest, MAX_LIST_WAIT_TIMEOUT_MS};
use serde::Deserialize;

pub use error::format_list_error;

const DEFAULT_LIST_WAIT_MS: u32 = 30_000;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ListSyntax {
    Cli,
    Mcp,
}

#[derive(Clone, Copy)]
pub struct ListTextOptions {
    pub syntax: ListSyntax,
    pub silent: bool,
    pub width: usize,
    pub color: bool,
}

#[derive(Debug, Deserialize)]
pub struct ListInput {
    pub target: String,
    #[serde(default)]
    pub paths: Vec<String>,
    pub recursive: Option<bool>,
    #[serde(default)]
    pub file_types: Vec<String>,
    #[serde(default)]
    pub languages: Vec<String>,
    #[serde(default)]
    pub intents: Vec<String>,
    pub limit: Option<i64>,
    pub after: Option<String>,
    pub wait_timeout_ms: Option<i64>,
    #[serde(default)]
    pub format: Format,
}

pub struct ListQuery {
    request: ListRequest,
    format: Format,
}

impl ListInput {
    /// Validate public controls before the host opens a network connection.
    pub fn prepare(self, syntax: ListSyntax) -> Result<ListQuery, ToolError> {
        if self.target.trim().is_empty() {
            return Err(ToolError::argument(match syntax {
                ListSyntax::Cli => "<target> is required.",
                ListSyntax::Mcp => "`target` is required.",
            }));
        }
        let site = self.target.trim().starts_with("site:");
        let paths_label = match syntax {
            ListSyntax::Cli => "[paths...]",
            ListSyntax::Mcp => "paths",
        };
        if self.paths.len() > 1000 {
            return Err(ToolError::argument(format!(
                "{paths_label} may contain at most 1000 entries."
            )));
        }
        for path in &self.paths {
            if path.trim().is_empty() {
                let message = match syntax {
                    ListSyntax::Cli => "[paths...] entries cannot be blank.",
                    ListSyntax::Mcp => "`paths` entries cannot be blank.",
                };
                return Err(ToolError::argument(message));
            }
            if path.len() > 2048 {
                return Err(ToolError::argument(format!(
                    "{paths_label} entries must be at most 2048 UTF-8 bytes."
                )));
            }
        }
        if site && self.paths.len() > 1 && self.paths.iter().any(|path| path == "/") {
            return Err(ToolError::argument(format!(
                "`/` cannot be combined with other site {paths_label}."
            )));
        }
        let [
            types_label,
            languages_label,
            intents_label,
            limit_label,
            wait_label,
        ] = match syntax {
            ListSyntax::Cli => ["--file-type", "--language", "--intent", "--limit", "--wait"],
            ListSyntax::Mcp => [
                "file_types",
                "languages",
                "intents",
                "limit",
                "wait_timeout_ms",
            ],
        };
        let file_types = filter_labels(self.file_types, types_label)?;
        let languages = filter_labels(self.languages, languages_label)?;
        if self.intents.len() > 64 {
            return Err(ToolError::argument(format!(
                "{intents_label} may contain at most 64 entries."
            )));
        }
        let intents = self.intents
            .into_iter()
            .map(|value| {
                serde_json::from_value::<ListIntent>(value.trim().to_ascii_lowercase().into())
                    .map_err(|_| {
                        let label = if syntax == ListSyntax::Cli { intents_label.to_owned() } else { format!("`{intents_label}`") };
                        ToolError::argument(format!("{label} entries must be PRODUCTION, TEST, BENCHMARK, EXAMPLE, GENERATED, FIXTURE, BUILD, or VENDOR."))
                    })
            })
            .collect::<Result<Vec<_>, _>>()?;
        let limit = integer(self.limit, limit_label, 1, 500)?.map(|limit| limit as u16);
        let wait_timeout_ms = integer(
            self.wait_timeout_ms,
            wait_label,
            0,
            MAX_LIST_WAIT_TIMEOUT_MS.into(),
        )?
        .map(|wait| wait as u32)
        .unwrap_or(DEFAULT_LIST_WAIT_MS);
        if site {
            for (present, field) in [
                (!file_types.is_empty(), types_label),
                (!languages.is_empty(), languages_label),
                (!intents.is_empty(), intents_label),
            ] {
                if present {
                    return Err(ToolError::argument(format!(
                        "{field} cannot be used with a site target."
                    )));
                }
            }
        }
        Ok(ListQuery {
            request: ListRequest {
                fields: vec![],
                target: self.target,
                // The public API strips the site slash. Keep each original operand on the wire.
                paths: self.paths,
                recursive: self.recursive,
                file_types,
                languages,
                intents,
                limit,
                after: self.after.filter(|value| !value.trim().is_empty()),
                wait_timeout_ms,
            },
            format: self.format,
        })
    }
}

impl ListQuery {
    pub async fn run(
        mut self,
        api: &impl ListApi,
        options: ListTextOptions,
    ) -> Result<String, ToolError> {
        let json = matches!(self.format, Format::Json);
        if json || !options.silent {
            let site = self.request.target.trim().starts_with("site:");
            if json || (!site && !self.request.paths.is_empty()) {
                self.request.fields.push(ListGroup::Hint);
            }
            self.request.fields.push(ListGroup::IndexingEstimates);
            if !site {
                self.request.fields.push(ListGroup::ResolutionDetails);
            }
        }
        let response = api
            .list(&self.request)
            .await
            .map_err(|failure| error::map(failure, &self.request, self.format, options))?;
        Ok(match self.format {
            Format::Json => output::json(&response).to_string(),
            Format::Text => output::text(&response, self.request.after.is_some(), options),
        })
    }
}

fn integer(
    value: Option<i64>,
    field: &str,
    minimum: i64,
    maximum: i64,
) -> Result<Option<i64>, ToolError> {
    if value.is_some_and(|value| !(minimum..=maximum).contains(&value)) {
        return Err(ToolError::argument(format!(
            "{field} must be an integer from {minimum} to {maximum}."
        )));
    }
    Ok(value)
}

fn filter_labels(values: Vec<String>, field: &str) -> Result<Vec<String>, ToolError> {
    if values.len() > 64 {
        return Err(ToolError::argument(format!(
            "{field} may contain at most 64 entries."
        )));
    }
    values
        .into_iter()
        .map(|value| {
            let value = value.trim().to_lowercase();
            if value.is_empty() {
                return Err(ToolError::argument(format!(
                    "{field} entries cannot be blank."
                )));
            }
            Ok(value)
        })
        .collect()
}

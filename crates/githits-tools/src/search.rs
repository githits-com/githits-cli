mod error;
mod evidence;
mod input;
mod output;
mod source;
mod text;

use crate::{Format, ToolError};
use githits_api::{SearchApi, SearchGroup, SearchObservation, SearchRequest};
use serde_json::Value;

pub(crate) use input::parse_target as parse_search_target;
pub use input::{SearchInput, SearchStatusInput};
pub use text::SearchTextOptions;

const GROUPS: &[SearchGroup] = &[
    SearchGroup::ResultsWithHighlights,
    SearchGroup::RepositoryEvidence,
    SearchGroup::DocumentationPreview,
    SearchGroup::Read,
    SearchGroup::LocatorDetails,
    SearchGroup::IndexingStatus,
    SearchGroup::IndexingEstimates,
    SearchGroup::ResolutionDetails,
];

// Child selectors include results. Only colored titles and JSON use the
// separate highlight group. Matched lines carry their own highlight spans.
fn groups(format: Format, options: SearchTextOptions) -> &'static [SearchGroup] {
    if format == Format::Text && !options.color {
        &GROUPS[1..]
    } else {
        GROUPS
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SearchSyntax {
    Cli,
    Mcp,
}

pub struct SearchQuery {
    request: SearchRequest,
    raw_query: String,
}

pub struct SearchStatusQuery {
    search_ref: String,
    wait_timeout_ms: u32,
}

/// A search observation with the original request echo for an initial call.
pub struct SearchOutcome {
    initial: Option<SearchQuery>,
    observation: SearchObservation,
}

impl SearchQuery {
    /// Begin a single search with the evidence needed by the shared output.
    pub async fn run(
        self,
        api: &impl SearchApi,
        format: Format,
        options: SearchTextOptions,
    ) -> Result<SearchOutcome, ToolError> {
        let observation = api
            .search(&self.request, groups(format, options))
            .await
            .map_err(|error| error::map(error, false, options.syntax))?;
        build_outcome(Some(self), observation)
    }
}

impl SearchStatusQuery {
    /// Read one retained observation for the original search.
    pub async fn run(
        self,
        api: &impl SearchApi,
        format: Format,
        options: SearchTextOptions,
    ) -> Result<SearchOutcome, ToolError> {
        let observation = api
            .search_status(
                &self.search_ref,
                self.wait_timeout_ms,
                groups(format, options),
            )
            .await
            .map_err(|error| error::map(error, true, options.syntax))?;
        build_outcome(None, observation)
    }
}

impl SearchOutcome {
    pub fn json(&self) -> Value {
        output::project(self)
    }

    /// Format the lifecycle, source context and available result evidence for a host.
    pub fn text(&self, options: SearchTextOptions) -> String {
        text::render(self, options)
    }
}

fn build_outcome(
    initial: Option<SearchQuery>,
    observation: SearchObservation,
) -> Result<SearchOutcome, ToolError> {
    if observation.completed && observation.result.is_none() {
        return Err(protocol_error("a completed search has no result snapshot"));
    }
    if !observation.completed && observation.search_ref.as_ref().is_none_or(String::is_empty) {
        return Err(protocol_error(
            "an incomplete search has no retained reference",
        ));
    }
    Ok(SearchOutcome {
        initial,
        observation,
    })
}

fn protocol_error(reason: &str) -> ToolError {
    ToolError::new(
        "PROTOCOL_ERROR",
        format!("Malformed response from the search service: {reason}."),
        false,
    )
}

fn active(status: &str) -> bool {
    matches!(status, "pending" | "indexing" | "searching")
}

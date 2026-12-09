//! Transport-neutral GitHits tool definitions, execution and output.

mod catalog;
mod error;
mod format;
mod grep;
mod pkg_info;

pub use catalog::{
    ToolAnnotations, ToolDefinition, definitions, grep_definition, mcp_session_prerequisite,
    quick_start_guide, tool_definition,
};
pub use error::ToolError;
pub use format::{
    TextOptions, format_json, format_pkg_info_batch, format_pkg_info_json, format_text,
};
pub use githits_api::{
    ApiClient, ApiError, BearerToken, DataGroup, GrepApi, GrepError, GrepHit, GrepPathSelector,
    GrepPatternType, GrepRequest, GrepResponse, GrepSelectorKind, MAX_GREP_WAIT_TIMEOUT_MS,
    PackageApi, PackageInfo, PackageRequest, RequestDiagnostics, Url,
};
pub use grep::{
    GrepInput, GrepInputTarget, GrepSearch, GrepSyntax, GrepTextOptions, MAX_GREP_CONTEXT_INPUT,
    format_grep_error, is_site_grep_target,
};
pub use pkg_info::{Format, MAX_PKG_INFO_TARGETS, PackageResult, PkgInfoInput, Target};

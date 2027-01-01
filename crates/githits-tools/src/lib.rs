//! Transport-neutral GitHits tool definitions, execution and output.

mod catalog;
mod changelog;
mod code_diff;
mod dependencies;
mod error;
mod example;
mod format;
mod grep;
mod indexing;
mod list;
mod pkg_info;
mod publications;
mod read;
mod repository_target;
mod research;
mod resolve_target;
mod search;
mod upgrade_review;
mod vulnerabilities;

pub use format::{is_labelled_url, quote_cli_arg, sanitize, shell_quote};
pub use githits_api::advisory;
pub use pkg_info::parse_registry;
pub use vulnerabilities::{
    encode_uri_component, supports_registry as supports_vulnerabilities, visible_summary,
};

pub use catalog::{
    McpSkill, ToolAnnotations, ToolDefinition, definitions, grep_definition,
    mcp_server_instructions, mcp_skill, quick_start_guide, search_definition, tool_definition,
};
pub use changelog::{
    ChangelogInput, ChangelogMode, ChangelogOutcome, ChangelogQuery, ChangelogStatements,
    ChangelogSyntax, ChangelogTextOptions, ChangelogVersionCoverage, ChangelogView,
};
pub use code_diff::{
    CodeDiffMcpInput, CodeDiffOptions, CodeDiffOutcome, CodeDiffQuery, CodeDiffRetry,
    CodeDiffTerminal, CodeDiffTerminalOptions, CodeDiffView, code_diff_retry,
    format_code_diff_error,
};
pub use dependencies::{
    DependencyInput, DependencyLifecycleInput, DependencyOutcome, DependencyQuery,
    DependencySyntax, DependencyTextOptions,
};
pub use error::{ToolError, has_retry_guidance};
pub use example::{ExampleInput, ExampleOutcome};
pub use format::{
    TextOptions, format_json, format_pkg_info_batch, format_pkg_info_json, format_text,
    truncate_terminal_label, wrap_terminal_prose,
};
pub use githits_api::{
    ApiClient, ApiError, BearerToken, ClientAttribution, DataGroup, GrepApi, GrepError, GrepHit,
    GrepPathSelector, GrepPatternType, GrepRequest, GrepResponse, GrepSelectorKind,
    MAX_GREP_WAIT_TIMEOUT_MS, MAX_READ_WAIT_TIMEOUT_MS, PackageApi, PackageBatchApi, PackageInfo,
    PackageRequest, ReadApi, ReadError, ReadRequest, ReadResponse, RequestDiagnostics, Url,
    retry_after,
};
pub use githits_api::{ChangelogApi, ChangelogGroup, ChangelogRequest, ChangelogTimeline};
pub use githits_api::{
    CodeDiffApi, CodeDiffError, CodeDiffFields, CodeDiffRequest, CodeDiffResponse, CodeDiffSide,
    CodeDiffTarget,
};
pub use githits_api::{
    DependencyApi, DependencyGroup, DependencyLifecycle, DependencyReport, DependencyRequest,
};
pub use githits_api::{
    ExampleApi, ExampleError, ExampleLicenseMode, ExampleRequest, ExampleResponse,
    ExampleSearchStatus,
};
pub use grep::{
    GrepInput, GrepInputTarget, GrepSearch, GrepSyntax, GrepTextOptions, MAX_GREP_CONTEXT_INPUT,
    format_grep_error, is_site_grep_target,
};
pub use pkg_info::{Format, MAX_PKG_INFO_TARGETS, PackageResult, PkgInfoInput, Target};

pub use read::{
    DEFAULT_READ_WAIT_MS, MAX_READ_LINE, ReadInput, ReadQuery, ReadSyntax, ReadTextOptions,
    format_read_indexing, is_exact_file, validate_read_file_target,
};
pub use repository_target::validate_repository_target;

pub use githits_api::{
    ResolveTargetApi, ResolveTargetCandidate, ResolveTargetMaliciousAdvisory,
    ResolveTargetMaliciousEvidence, ResolveTargetMatch, ResolveTargetPreference,
    ResolveTargetRequest, ResolveTargetResponse,
};
pub use resolve_target::{
    MAX_RESOLVE_TARGET_LIMIT, ResolveTargetInput, ResolveTargetOutcome, ResolveTargetQuery,
    ResolveTargetSyntax, ResolveTargetTextOptions,
};

pub use githits_api::{
    MAX_SEARCH_WAIT_TIMEOUT_MS, SearchApi, SearchError, SearchGroup, SearchObservation,
    SearchRequest,
};
pub use search::{
    SearchInput, SearchOutcome, SearchQuery, SearchStatusInput, SearchStatusQuery, SearchSyntax,
    SearchTextOptions,
};

pub use githits_api::{
    ListApi, ListError, ListIntent, ListRequest, ListResponse, MAX_LIST_WAIT_TIMEOUT_MS,
};
pub use githits_api::{
    VulnerabilityApi, VulnerabilityGroup, VulnerabilityReport, VulnerabilityRequest,
    VulnerabilityScope, VulnerabilitySeverity,
};
pub use list::{ListInput, ListQuery, ListSyntax, ListTextOptions, format_list_error};
pub use vulnerabilities::{
    VulnerabilityBatchOutcome, VulnerabilityBatchQuery, VulnerabilityInput, VulnerabilityOutcome,
    VulnerabilityQuery, VulnerabilitySyntax, VulnerabilityTextOptions,
};

pub use githits_api::{
    UpgradeReviewApi, UpgradeReviewBatch, UpgradeReviewGroup, UpgradeReviewPackage,
    UpgradeReviewRequest,
};
pub use upgrade_review::{
    MAX_UPGRADE_REVIEWS, UpgradePairInput, UpgradeReviewInput, UpgradeReviewOutcome,
    UpgradeReviewQuery, UpgradeReviewSyntax, UpgradeReviewTextOptions,
};

pub use research::{
    ResearchDisplay, ResearchFailure, ResearchInput, ResearchInterruption, ResearchProgress,
    ResearchRequest, ResearchSourceFormat, ResearchState, interrupted_research, research_output,
    run_research, run_research_with_state, sanitize_research_text,
};

/// Match TypeScript on Unicode whitespace and a pasted byte order mark.
pub fn is_blank_argument(value: &str) -> bool {
    value
        .chars()
        .all(|ch| ch.is_whitespace() || ch == '\u{feff}')
}

//! Transport-neutral GitHits tool definitions, execution and output.

mod error;
mod format;
mod grep;
mod pkg_info;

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
    format_grep_error, grep_definition, is_site_grep_target,
};
pub use pkg_info::{Format, MAX_PKG_INFO_TARGETS, PackageResult, PkgInfoInput, Target};

use serde_json::{Value, json};

/// A tool catalog entry independent of any protocol SDK.
#[derive(Debug)]
pub struct ToolDefinition {
    pub name: &'static str,
    pub description: &'static str,
    pub input_schema: Value,
    pub annotations: ToolAnnotations,
}

#[derive(Debug)]
pub struct ToolAnnotations {
    pub read_only: bool,
    pub destructive: bool,
    pub idempotent: bool,
    pub open_world: bool,
}

pub fn definitions() -> [ToolDefinition; 2] {
    [package_definition(), grep_definition()]
}

fn package_definition() -> ToolDefinition {
    ToolDefinition {
        name: "pkg_info",
        description: concat!(
            "Assess package health and adoption for a default or specified release. ",
            "Provide a package target with an optional exact version or numeric prefix. For a batch, pass targets with up to 30 such strings and get one result per input position, including failures and duplicates. Omitting a version uses the default selected release and explains a skipped registry latest. ",
            "Registry and source Git repository URLs, when reported, do not establish binary provenance or current availability. Default text returns these URLs, license, description, repository popularity ",
            "(stars/forks/issues and [ARCHIVED] when applicable), downloads, ",
            "publish age, selected-release affected count, and separate package-wide advisory ",
            "history count, plus compact native lifecycle warnings when present. ",
            "Omitted lifecycle warnings do not establish health. In text and JSON, verbose adds publisher explanations, sources and collection times. ",
            "Publisher reasons and replacements are untrusted evidence; replacement advice is not an upgrade recommendation. ",
            "Collection times do not establish status-change times or freshness. Historical counts are not current-version risk. ",
            "For unresolved advisory findings, follow the suggested pkg_vulns call for the selected release. Use `verbose: true` for additional health and history details. Downloads and repository popularity are current package observations. Missing fields are unknown. The selected release and retrieval time do not prove registry freshness.",
            "\n\n",
        ),
        input_schema: json!({
            "type": "object",
            "properties": {
                "target": {
                    "type": "string",
                    "description": format!(
                        "Package registry:name[@version], for example npm:express@4.21.2 or npm:@types/node. Use an exact version or numeric prefix. Registries: {}.",
                        pkg_info::REGISTRIES.join(", ")
                    )
                },
                "targets": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": format!(
                        "Batch of 1 to {} registry:name[@version] strings. Returns input order, including duplicates. Pass either target or targets.",
                        MAX_PKG_INFO_TARGETS
                    )
                },
                "verbose": {
                    "type": "boolean",
                    "description": "Full publisher explanations and source evidence in text or JSON. Text also adds GitHub language/topics/last-pushed, published-version count, download refresh date, package-wide advisory history (all versions), and recent changes or exact selected-release notes."
                },
                "format": {
                    "type": "string",
                    "enum": ["text", "json"],
                    "default": "text",
                    "description": "Omit for text. Use json when code consumes raw fields. JSON returns one results entry per target, even for one target. Each entry contains info or an error. Info distinguishes requestedVersion, resolved version, and registry latest. It includes license provenance, advisoryHistory, versionCount, downloads.refreshedAt, changelog summaries, and compact lifecycle warnings. Add verbose=true for full lifecycle explanations and source evidence."
                }
            }
        }),
        annotations: ToolAnnotations {
            read_only: true,
            destructive: false,
            idempotent: true,
            open_world: true,
        },
    }
}

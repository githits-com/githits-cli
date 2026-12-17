mod error;
mod json_output;
mod text;

use crate::{Format, ToolError};
use githits_api::{
    GrepApi, GrepCorpus, GrepGroup, GrepHit, GrepHitEvidence, GrepPathSelector, GrepPatternType,
    GrepRequest, GrepResponse, GrepSelectorKind, GrepTarget, MAX_GREP_WAIT_TIMEOUT_MS,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub use error::format_grep_error;

pub use text::{GrepSyntax, GrepTextOptions};

const MAX_GREP_TARGETS: usize = 20;
const MAX_GREP_MATCHES: i64 = 1000;
const MAX_PATTERN_BYTES: usize = 200;
const MAX_CONTEXT: u8 = 10;
pub const MAX_GREP_CONTEXT_INPUT: i64 = 9_007_199_254_740_991;
pub const DEFAULT_WAIT_MS: u32 = 30_000;

#[derive(Debug, Deserialize)]
pub struct GrepInput {
    pub targets: Vec<GrepInputTarget>,
    pub pattern: String,
    #[serde(default, deserialize_with = "present")]
    pub pattern_type: Option<GrepPatternType>,
    #[serde(default)]
    pub ignore_case: bool,
    #[serde(default, deserialize_with = "present")]
    pub context_lines_before: Option<i64>,
    #[serde(default, deserialize_with = "present")]
    pub context_lines_after: Option<i64>,
    #[serde(default, deserialize_with = "present")]
    pub max_matches: Option<i64>,
    #[serde(default, deserialize_with = "present")]
    pub cursor: Option<String>,
    #[serde(default, deserialize_with = "present")]
    pub wait_timeout_ms: Option<i64>,
    #[serde(default)]
    pub format: Format,
}

#[derive(Debug, Deserialize)]
pub struct GrepInputTarget {
    pub target: String,
    #[serde(default, deserialize_with = "present")]
    pub corpus: Option<String>,
    #[serde(default)]
    pub path_selectors: Vec<GrepPathSelector>,
}

fn present<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

pub struct GrepSearch {
    request: GrepRequest,
    format: Format,
    context_clamping: Option<ContextClamping>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ContextClamping {
    requested_before: i64,
    requested_after: i64,
    effective_before: u8,
    effective_after: u8,
}

impl GrepInput {
    /// Apply the CLI/MCP validation and first-page defaults before any network call.
    pub fn prepare(self, syntax: GrepSyntax) -> Result<GrepSearch, ToolError> {
        if self.targets.is_empty() {
            return Err(invalid("`targets` must contain at least one target."));
        }
        if self.targets.len() > MAX_GREP_TARGETS {
            return Err(invalid(format!(
                "Targets may contain at most {MAX_GREP_TARGETS} entries."
            )));
        }
        if self.pattern.contains('\0') {
            return Err(invalid("`pattern` cannot contain NUL."));
        }
        if !(1..=MAX_PATTERN_BYTES).contains(&self.pattern.len()) {
            return Err(invalid(format!(
                "Pattern must be 1 to {MAX_PATTERN_BYTES} UTF-8 bytes."
            )));
        }
        let labels = match syntax {
            GrepSyntax::Cli => ["--before-context", "--after-context", "--limit", "--wait"],
            GrepSyntax::Mcp => [
                "contextLinesBefore",
                "contextLinesAfter",
                "maxMatches",
                "waitTimeoutMs",
            ],
        };
        let before = bounded(
            self.context_lines_before,
            labels[0],
            0,
            MAX_GREP_CONTEXT_INPUT,
        )?
        .unwrap_or(0);
        let after = bounded(
            self.context_lines_after,
            labels[1],
            0,
            MAX_GREP_CONTEXT_INPUT,
        )?
        .unwrap_or(0);
        let max_matches =
            bounded(self.max_matches, labels[2], 1, MAX_GREP_MATCHES)?.map(|value| value as u16);
        let wait_ms = bounded(
            self.wait_timeout_ms,
            labels[3],
            0,
            i64::from(MAX_GREP_WAIT_TIMEOUT_MS),
        )?
        .map_or(DEFAULT_WAIT_MS, |value| value as u32);
        let cursor = self.cursor.filter(|value| !value.trim().is_empty());
        let targets = self
            .targets
            .into_iter()
            .map(GrepInputTarget::prepare)
            .collect::<Result<Vec<_>, _>>()?;
        let mut fields = Vec::new();
        let package = |target: &GrepTarget| {
            !is_site_grep_target(&target.target)
                && crate::repository_target::parse_repository_target(&target.target).is_none()
        };
        // Only package release assessments appear in text. JSON also preserves
        // repository identities. Site-only searches have no logical source rows.
        if targets.iter().any(|t| {
            if self.format == Format::Json {
                !is_site_grep_target(&t.target)
            } else {
                package(t)
            }
        }) {
            fields.push(GrepGroup::ResolutionDetails);
        }
        if targets.iter().any(|t| {
            t.path_selectors
                .iter()
                .any(|s| matches!(s.kind, GrepSelectorKind::Exact | GrepSelectorKind::Prefix))
                && package(t)
        }) {
            fields.push(GrepGroup::PathWarnings);
        }
        // A ready scope can share a page with pending work, including on continuation.
        fields.push(GrepGroup::IndexingEstimates);
        let effective_before = before.min(i64::from(MAX_CONTEXT)) as u8;
        let effective_after = after.min(i64::from(MAX_CONTEXT)) as u8;
        let context_clamping = (before > i64::from(MAX_CONTEXT) || after > i64::from(MAX_CONTEXT))
            .then_some(ContextClamping {
                requested_before: before,
                requested_after: after,
                effective_before,
                effective_after,
            });
        Ok(GrepSearch {
            request: GrepRequest {
                fields,
                targets,
                pattern: self.pattern,
                pattern_type: self.pattern_type.unwrap_or(GrepPatternType::Regex),
                ignore_case: self.ignore_case,
                context_lines_before: effective_before,
                context_lines_after: effective_after,
                max_matches,
                wait_timeout_ms: Some(if cursor.is_some() { 0 } else { wait_ms }),
                cursor,
            },
            format: self.format,
            context_clamping,
        })
    }
}

impl GrepInputTarget {
    fn prepare(self) -> Result<GrepTarget, ToolError> {
        if self.target.trim().is_empty() {
            return Err(invalid("Target cannot be blank."));
        }
        if self.path_selectors.len() > 1000 {
            return Err(invalid("A target may contain at most 1000 path selectors."));
        }
        for selector in &self.path_selectors {
            if selector.value.trim().is_empty() {
                return Err(invalid("Selector values cannot be blank."));
            }
            if selector.value.contains('\0') {
                return Err(invalid("Selector values cannot contain NUL."));
            }
        }
        let corpus = if is_site_grep_target(&self.target) {
            if self.corpus.is_some() {
                return Err(invalid("Corpus cannot be used with a site target."));
            }
            if !self.path_selectors.is_empty() {
                return Err(invalid("Path selectors cannot be used with a site target."));
            }
            None
        } else {
            Some(
                match self
                    .corpus
                    .as_deref()
                    .map(str::to_ascii_lowercase)
                    .as_deref()
                {
                    None | Some("all") => GrepCorpus::All,
                    Some("source") => GrepCorpus::Source,
                    Some("documentation") => GrepCorpus::Documentation,
                    Some(_) => {
                        return Err(invalid(
                            "Corpus must be `source`, `documentation`, or `all`.",
                        ));
                    }
                },
            )
        };
        Ok(GrepTarget {
            target: self.target,
            corpus,
            path_selectors: self.path_selectors,
        })
    }
}

impl GrepSearch {
    pub fn text_notice(&self) -> Option<String> {
        (self.format == Format::Text)
            .then_some(self.context_clamping.as_ref())
            .flatten()
            .map(|adjustment| {
                format!(
                    "Context limited to {} lines before and {} after (requested {}/{}).",
                    adjustment.effective_before,
                    adjustment.effective_after,
                    adjustment.requested_before,
                    adjustment.requested_after
                )
            })
    }

    pub async fn run(
        self,
        api: &impl GrepApi,
        options: GrepTextOptions,
    ) -> Result<String, ToolError> {
        let notice = self.text_notice();
        let targets: Vec<_> = self
            .request
            .targets
            .iter()
            .map(|target| target.target.clone())
            .collect();
        let response = api
            .grep(self.request)
            .await
            .map_err(|error| error::map(error, options.syntax))?;
        validate_result(&response)?;
        let result = match self.format {
            Format::Json => {
                json_output::format(&response, self.context_clamping.as_ref()).to_string()
            }
            Format::Text => {
                let text = text::render(&response, &targets, options);
                match (options.syntax, notice) {
                    (GrepSyntax::Mcp, Some(notice)) => format!("{text}\n\n{notice}"),
                    _ => text,
                }
            }
        };
        Ok(result)
    }
}

fn evidence(hit: &GrepHit) -> &GrepHitEvidence {
    match hit {
        GrepHit::Repository { evidence, .. } | GrepHit::Site { evidence, .. } => evidence,
    }
}

fn validate_result(result: &GrepResponse) -> Result<(), ToolError> {
    let indices: HashSet<_> = result
        .targets
        .iter()
        .map(|target| target.target_index)
        .collect();
    if indices.len() != result.targets.len()
        || (result.traversal == "resumable_limit"
            && result.next_cursor.as_ref().is_none_or(String::is_empty))
        || result.hits.iter().any(|hit| {
            let item = evidence(hit);
            let line = &item.line_slice.content;
            !indices.contains(&item.target_index)
                || item.read.path.is_some() != matches!(hit, GrepHit::Repository { .. })
                || item.line == 0
                || item.match_start_byte > item.match_end_byte
                || item.match_end_byte > line.len() as u64
                || !line.is_char_boundary(item.match_start_byte as usize)
                || !line.is_char_boundary(item.match_end_byte as usize)
        })
    {
        return Err(ToolError::new(
            "PROTOCOL_ERROR",
            "Malformed grep response.",
            false,
        ));
    }
    Ok(())
}

pub fn is_site_grep_target(target: &str) -> bool {
    target
        .trim()
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("site:"))
}

fn bounded(value: Option<i64>, field: &str, min: i64, max: i64) -> Result<Option<i64>, ToolError> {
    if value.is_some_and(|value| !(min..=max).contains(&value)) {
        return Err(invalid(format!(
            "{field} must be a safe integer from {min} to {max}."
        )));
    }
    Ok(value)
}

fn invalid(message: impl Into<String>) -> ToolError {
    ToolError::new("INVALID_ARGUMENT", message, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::assert_input_contract;
    use githits_api::GrepSelectorKind;
    use serde_json::json;

    #[test]
    fn selects_evidence_by_input_and_format() {
        use GrepGroup::*;
        for (target, format, kind, resolution, warning) in [
            ("github:expressjs/express", "text", None, false, false),
            (
                "github:expressjs/express",
                "json",
                Some("prefix"),
                true,
                false,
            ),
            ("site:docs.example.test", "json", None, false, false),
            ("npm:express", "text", Some("glob"), true, false),
            ("npm:express@5.2.1", "text", Some("exact"), true, true),
            ("npm:express", "json", Some("prefix"), true, true),
        ] {
            let selectors = kind
                .map(|kind| json!({"kind":kind,"value":"src"}))
                .into_iter()
                .collect::<Vec<_>>();
            let input:GrepInput=serde_json::from_value(json!({"targets":[{"target":target,"path_selectors":selectors}],"pattern":"test","format":format,"cursor":"next"})).unwrap();
            let fields = input.prepare(GrepSyntax::Mcp).unwrap().request.fields;
            assert_eq!(fields.contains(&ResolutionDetails), resolution, "{target}");
            assert_eq!(fields.contains(&PathWarnings), warning, "{target}");
            assert!(fields.contains(&IndexingEstimates));
        }
    }

    #[test]
    fn grep_advertises_native_limits_and_defaults() {
        let descriptor = crate::grep_definition();
        assert!(
            descriptor
                .description
                .contains(&format!("capped at {MAX_CONTEXT} lines per side")),
            "grep must advertise a context cap of {MAX_CONTEXT} lines per side"
        );
        let properties = &descriptor.input_schema["properties"];
        let context = format!("(default 0; capped at {MAX_CONTEXT})");
        for (field, claim) in [
            ("pattern", format!("(1-{MAX_PATTERN_BYTES} UTF-8 bytes)")),
            ("wait_timeout_ms", format!("default {DEFAULT_WAIT_MS})")),
            ("context_lines_before", context.clone()),
            ("context_lines_after", context),
        ] {
            let description = properties[field]["description"].as_str().unwrap();
            assert!(
                description.contains(&claim),
                "{field} must advertise {claim}"
            );
        }
    }

    #[test]
    fn grep_schema_matches_native_input() {
        let context = json!({"type": "integer", "minimum": 0, "maximum": MAX_GREP_CONTEXT_INPUT});
        assert_input_contract(
            "grep",
            json!({
                "type": "object",
                "required": ["targets", "pattern"],
                "properties": {
                    "targets": {
                        "type": "array", "minItems": 1, "maxItems": MAX_GREP_TARGETS,
                        "items": {
                            "type": "object", "required": ["target"],
                            "properties": {
                                "target": {"type": "string"},
                                "corpus": {"type": "string", "enum": [GrepCorpus::Source, GrepCorpus::Documentation, GrepCorpus::All]},
                                "path_selectors": {"type": "array", "items": {
                                    "type": "object", "required": ["kind", "value"],
                                    "properties": {
                                        "kind": {"type": "string", "enum": [GrepSelectorKind::Exact, GrepSelectorKind::Prefix, GrepSelectorKind::Glob]},
                                        "value": {"type": "string"}
                                    }
                                }}
                            }
                        }
                    },
                    "pattern": {"type": "string"},
                    "pattern_type": {"type": "string", "enum": [GrepPatternType::Regex, GrepPatternType::Literal]},
                    "ignore_case": {"type": "boolean"},
                    "context_lines_before": context,
                    "context_lines_after": context,
                    "max_matches": {"type": "integer", "minimum": 1, "maximum": MAX_GREP_MATCHES},
                    "cursor": {"type": "string"},
                    "wait_timeout_ms": {"type": "integer", "minimum": 0, "maximum": MAX_GREP_WAIT_TIMEOUT_MS},
                    "format": {"type": "string", "enum": ["text", "json"], "default": "text"}
                }
            }),
        );
    }
}

#[cfg(test)]
mod selected_evidence {
    use super::*;
    use serde_json::{Value, json};

    fn render(page: &GrepResponse, syntax: GrepSyntax) -> String {
        text::render(
            page,
            &["github:git/git@v2.41.0-rc2".into()],
            GrepTextOptions {
                syntax,
                width: 160,
                color: false,
            },
        )
    }

    #[test]
    fn shared_preparation_groups_aliases_and_keeps_nested_advice_with_hits() {
        let explicit = "github:owner/repo@release";
        for (pending, aliases, expected) in [
            (
                vec!["npm:cold", "npm:cold"],
                vec!["npm:cold"],
                "Requested: npm:cold\n      Search hosted documentation instead: site:docs.example.test",
            ),
            (
                vec!["npm:cold", "npm:alias", "npm:cold"],
                vec!["npm:cold", "npm:alias"],
                "Requested: npm:cold\n      Search hosted documentation instead: site:docs.example.test\n    Requested: npm:alias",
            ),
            (
                vec![explicit],
                vec![explicit, "npm:alias"],
                "Requested: github:owner/repo@release\n    Requested: npm:alias",
            ),
        ] {
            let mut fixture: Value = serde_json::from_str(include_str!(
                "../../githits-api/tests/fixtures/grep-selected.json"
            ))
            .unwrap();
            let mut requested = vec!["npm:express".to_owned(), "site:expressjs.com".to_owned()];
            let mut inputs = Vec::new();
            for target in pending {
                inputs.push(json!({
                    "input_index":requested.len(), "target":target,"reason":"repository_indexing","retryable":true,
                    "progress_ref":"private-progress",
                    "suggested_site_targets":(target=="npm:cold" && !inputs.is_empty()).then_some(["site:docs.example.test"])
                }));
                requested.push(target.to_owned());
            }
            fixture["unavailable_targets"] = json!(inputs);
            fixture["indexing_estimates"] = json!([{
                "kind":"repository","targets":aliases,"repo_url":"https://github.com/owner/repo",
                "commit_sha":"b".repeat(40),"estimate":{"lower_seconds":100,"upper_seconds":120}
            }]);
            let page: GrepResponse = serde_json::from_value(fixture).unwrap();
            for syntax in [GrepSyntax::Mcp, GrepSyntax::Cli] {
                let text = text::render(
                    &page,
                    &requested,
                    GrepTextOptions {
                        syntax,
                        width: 160,
                        color: false,
                    },
                );
                assert!(text.contains(expected), "{text}");
                assert_eq!(text.matches("estimated total: 100-120s").count(), 1);
                assert_eq!(text.matches("Requested: ").count(), aliases.len());
                assert!(text.find("Preparing:").unwrap() < text.find("[1]").unwrap());
                assert!(!text.contains("private-progress"));
            }
        }
    }

    #[test]
    fn documentation_work_alongside_hits_offers_a_fresh_search_without_a_retryable_input() {
        let mut fixture: Value = serde_json::from_str(include_str!(
            "../../githits-api/tests/fixtures/grep-selected.json"
        ))
        .unwrap();
        fixture["indexing_estimates"] = json!([{"kind":"documentation","targets":["site:docs.example.test"],"unavailable_reason":"no_history"}]);
        fixture["next_cursor"] = Value::Null;
        fixture["traversal"] = json!("complete");
        let page: GrepResponse = serde_json::from_value(fixture).unwrap();
        let text = render(&page, GrepSyntax::Mcp);
        assert!(text.contains("site:docs.example.test (preparing documentation, no estimate yet)"));
        assert!(text.contains("To check for newer results, repeat this grep."));
        assert!(text.contains("Use wait_timeout_ms=30000; omit cursor."));
    }

    #[test]
    fn pending_work_retains_aliases_and_ref_only_alternatives() {
        // Recorded pending page with the selected groups transcribed from the
        // corresponding production tool response and opaque references replaced.
        let mut page: GrepResponse = serde_json::from_str(include_str!(
            "../../githits-api/tests/fixtures/grep-indexing.json"
        ))
        .unwrap();
        let data = json_output::format(&page, None);
        let resolution = &data["targetResolutions"][0]["targetResolution"];
        assert_eq!(resolution["availableRefs"][0], json!({"ref":"v2.43.0"}));
        assert_eq!(
            resolution["resolvedRequested"]["releaseCorrespondence"],
            Value::Null
        );
        assert!(resolution.get("served").is_none());
        assert_eq!(data["indexingEstimates"][0]["estimate"]["sampleCount"], 5);
        let text = render(&page, GrepSyntax::Cli);
        assert_eq!(text.matches("(indexing").count(), 1);
        assert!(text.contains("github:git/git@79bdd487 (indexing, estimated total: 5-15s)"));
        assert!(text.contains("Requested: github:git/git@v2.41.0-rc2"));
        page.indexing_estimates.as_mut().unwrap()[0]
            .estimate
            .as_mut()
            .unwrap()
            .upper_seconds = Some(42);
        assert!(render(&page, GrepSyntax::Mcp).contains("wait_timeout_ms=60000"));
        assert!(render(&page, GrepSyntax::Cli).contains("--wait 60000"));
    }

    #[test]
    fn unvisited_source_is_selected_not_searched() {
        let mut fixture: Value = serde_json::from_str(include_str!(
            "../../githits-api/tests/fixtures/grep-selected.json"
        ))
        .unwrap();
        fixture["target_resolutions"][0]["target_resolution"]["served"]["release_correspondence"] =
            json!("tag_inferred");
        let page: GrepResponse = serde_json::from_value(fixture.clone()).unwrap();
        let note = "github:expressjs/express@v5.2.1 (commit 0123456, version tag, match to express@5.2.1 unconfirmed)";
        assert!(render(&page, GrepSyntax::Cli).contains(&format!("Source: {note}")));
        fixture["hits"] = json!([]);
        fixture["targets"][0]["readiness"] = json!("unspecified");
        let page: GrepResponse = serde_json::from_value(fixture).unwrap();
        assert!(render(&page, GrepSyntax::Mcp).contains(&format!("Selected source: {note}")));
    }
}

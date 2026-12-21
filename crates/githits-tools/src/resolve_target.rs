mod text;

use crate::{
    Format, Target, ToolError,
    pkg_info::{REGISTRIES, parse_registry},
    repository_target::{RepositoryTargetError, parse_repository_target},
    search::parse_search_target,
};
use githits_api::{
    ResolveTargetApi, ResolveTargetCandidate, ResolveTargetPreference, ResolveTargetRequest,
    ResolveTargetResponse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

pub use text::ResolveTargetTextOptions;

const DEFAULT_LIMIT: u8 = 8;
pub const MAX_RESOLVE_TARGET_LIMIT: u8 = 20;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ResolveTargetSyntax {
    Cli,
    Mcp,
}

#[derive(Debug, Deserialize)]
pub struct ResolveTargetInput {
    pub name: String,
    pub query: Option<String>,
    #[serde(default)]
    pub registries: Vec<String>,
    pub preferred_kind: Option<String>,
    #[serde(default)]
    pub intent_hints: Vec<String>,
    pub limit: Option<f64>,
    #[serde(default)]
    pub verbose: bool,
    #[serde(default)]
    pub format: Format,
}

pub struct ResolveTargetQuery {
    request: ResolveTargetRequest,
}

pub struct ResolveTargetOutcome {
    name: String,
    query: Option<String>,
    response: ResolveTargetResponse,
}

impl ResolveTargetInput {
    pub fn prepare(self, syntax: ResolveTargetSyntax) -> Result<ResolveTargetQuery, ToolError> {
        let name = self.name.trim();
        if name.is_empty() {
            return Err(ToolError::argument("Target name is required."));
        }
        reject_canonical_target(name)?;
        let limit = self.limit.unwrap_or(DEFAULT_LIMIT.into());
        if limit.fract() != 0.0 || !(1.0..=MAX_RESOLVE_TARGET_LIMIT.into()).contains(&limit) {
            let (label, supplied) = match syntax {
                ResolveTargetSyntax::Cli => ("--limit", format!("'{limit}'")),
                ResolveTargetSyntax::Mcp => ("limit", limit.to_string()),
            };
            return Err(ToolError::argument(format!(
                "{label} expects an integer between 1 and {MAX_RESOLVE_TARGET_LIMIT}. Got {supplied}."
            )));
        }
        let registries = registries(&self.registries)?;
        let preferred_kind = preferred_kind(self.preferred_kind.as_deref(), syntax)?;
        let mut seen = HashSet::new();
        let intent_hints = self
            .intent_hints
            .iter()
            .map(|hint| hint.trim())
            .filter(|hint| !hint.is_empty() && seen.insert(hint.to_lowercase()))
            .map(str::to_owned)
            .collect();
        Ok(ResolveTargetQuery {
            request: ResolveTargetRequest {
                name: name.into(),
                query: self
                    .query
                    .as_deref()
                    .map(str::trim)
                    .filter(|query| !query.is_empty())
                    .map(str::to_owned),
                registries,
                preferred_kind,
                intent_hints,
                limit: limit as u8,
                include_ranking: self.verbose || self.format == Format::Json,
            },
        })
    }
}

fn registries(values: &[String]) -> Result<Vec<String>, ToolError> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for raw in values {
        let raw = raw.trim();
        if raw.is_empty() {
            continue;
        }
        let code = parse_registry(raw).map_err(|_| {
            ToolError::argument(format!(
                "Unsupported registry '{raw}'. Supported: {}.",
                REGISTRIES.join(", ")
            ))
        })?;
        if seen.insert(code) {
            result.push(code.to_owned());
        }
    }
    Ok(result)
}

fn preferred_kind(
    value: Option<&str>,
    syntax: ResolveTargetSyntax,
) -> Result<Option<ResolveTargetPreference>, ToolError> {
    match value
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "" => Ok(None),
        "package" => Ok(Some(ResolveTargetPreference::Package)),
        "repository" => Ok(Some(ResolveTargetPreference::Repository)),
        "site" => Ok(Some(ResolveTargetPreference::Site)),
        _ => {
            let label = match syntax {
                ResolveTargetSyntax::Cli => "`--prefer-kind`",
                ResolveTargetSyntax::Mcp => "Preferred kind",
            };
            Err(ToolError::argument(format!(
                "{label} expects package, repository, or site. Got '{}'.",
                value.unwrap_or_default()
            )))
        }
    }
}

fn reject_canonical_target(name: &str) -> Result<(), ToolError> {
    let canonical = match parse_repository_target(name) {
        Some(Ok(repository)) => repository.has_canonical_identity(),
        Some(Err(
            error @ RepositoryTargetError::LegacyRef {
                known_provider: true,
                ..
            },
        )) => return Err(error.into()),
        Some(Err(_)) => false,
        None => Target::parse(name).is_ok() || parse_search_target(name).is_ok(),
    };
    if canonical {
        return Err(ToolError::argument(format!(
            "Canonical target {} does not need resolution. Pass it directly to the next GitHits tool.",
            json!(name)
        )));
    }
    Ok(())
}

impl ResolveTargetQuery {
    pub async fn run(self, api: &impl ResolveTargetApi) -> Result<ResolveTargetOutcome, ToolError> {
        let response = api
            .resolve_target(&self.request)
            .await
            .map_err(ToolError::from_batch_api)?;
        Ok(ResolveTargetOutcome {
            name: self.request.name,
            query: self.request.query,
            response,
        })
    }
}

impl ResolveTargetOutcome {
    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn query(&self) -> Option<&str> {
        self.query.as_deref()
    }

    pub fn best(&self) -> Option<&str> {
        self.response.best.as_deref()
    }

    /// Offer a direct continuation only when the exact public target is replayable.
    pub fn next_target(&self) -> Option<&ResolveTargetCandidate> {
        if self.response.ambiguous {
            return None;
        }
        let target = self.best_candidate()?;
        if confident(target)
            && status_actionable(target)
            && parse_search_target(&target.target).is_ok()
        {
            return Some(target);
        }
        None
    }

    fn best_candidate(&self) -> Option<&ResolveTargetCandidate> {
        let best = self.best()?;
        self.response
            .targets
            .iter()
            .find(|row| row.target == best && row.r#match.is_some())
    }

    pub fn json(&self) -> Value {
        let mut seen = HashSet::new();
        let mut result = json!({
            "best": self.best(),
            "ambiguous": self.response.ambiguous,
            "ambiguousReason": self.response.ambiguous.then_some(&self.response.ambiguous_reason),
            "candidates": self.response.targets.iter().map(project_target).collect::<Vec<_>>(),
            "protectedMatches": self.response.protected_matches.iter().filter(|target| seen.insert(target.as_str())).collect::<Vec<_>>(),
            "targetsTruncated": self.response.related_targets_truncated,
        });
        omit_null_fields(&mut result);
        result
    }
}

fn confident(candidate: &ResolveTargetCandidate) -> bool {
    candidate
        .r#match
        .as_ref()
        .is_some_and(|evidence| matches!(evidence.confidence.as_str(), "exact" | "high"))
}

fn status_actionable(candidate: &ResolveTargetCandidate) -> bool {
    matches!(
        candidate.latest_version_malicious_status.as_str(),
        "clear" | "not_applicable"
    )
}

fn project_target(target: &ResolveTargetCandidate) -> Value {
    let ranking = target.r#match.as_ref();
    let malicious_evidence = target
        .latest_version_malicious_evidence
        .as_ref()
        .map(|evidence| {
            json!({
                "advisories": evidence.advisories.iter().map(|advisory| json!({
                    "osvId": advisory.osv_id,
                    "classificationReasons": advisory.classification_reasons,
                })).collect::<Vec<_>>(),
                "totalCount": evidence.total_count,
                "truncated": evidence.truncated,
            })
        });
    let mut value = json!({
        "target": target.target,
        "kind": target.kind,
        "direct": ranking.is_some(),
        "confidence": ranking.map(|evidence| &evidence.confidence),
        "groupKey": target.group_key,
        "name": target.display_name,
        "description": target.description,
        "registry": target.registry.as_deref().map(str::to_lowercase),
        "packageName": target.package_name,
        "latestVersion": target.latest_version,
        "latestVersionMaliciousStatus": target.latest_version_malicious_status,
        "latestVersionMaliciousEvidence": malicious_evidence,
        "repositoryUrl": target.repository_url,
        "repositoryOwner": target.repository_owner,
        "repositoryName": target.repository_name,
        "stars": target.stars,
        "downloadsLastMonth": target.downloads_last_month,
        "downloadsTotal": target.downloads_total,
        "documentationUrl": target.documentation_url,
        "matchedAliases": ranking.and_then(|evidence| evidence.matched_aliases.as_ref()),
        "docsAvailable": target.docs_available,
        "codeAvailable": target.code_available,
        "nameSimilarity": ranking.and_then(|evidence| evidence.name_similarity).map(crate::format::json_score),
        "docsPageCount": target.docs_page_count,
        "codeFileCount": target.code_file_count,
        "license": target.license,
        "matchTier": ranking.and_then(|evidence| evidence.match_tier),
        "score": ranking.and_then(|evidence| evidence.score).map(crate::format::json_score),
    });
    omit_null_fields(&mut value);
    value
}

fn omit_null_fields(value: &mut Value) {
    value
        .as_object_mut()
        .expect("constructed JSON object")
        .retain(|_, value| !value.is_null());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranking_is_selected_for_json_and_verbose_text_only() {
        for (format, verbose, expected) in [
            ("text", false, false),
            ("text", true, true),
            ("json", false, true),
        ] {
            let input: ResolveTargetInput = serde_json::from_value(
                json!({"name":"example", "format":format, "verbose":verbose}),
            )
            .unwrap();
            let query = input.prepare(ResolveTargetSyntax::Mcp).unwrap();
            assert_eq!(query.request.include_ranking, expected);
        }
    }

    #[test]
    fn forwards_unfamiliar_urls_to_the_resolver() {
        for name in [
            "https://docs.rs/tokio",
            "https://docs.rs/tokio#examples",
            "https://gitlab.gnome.org/GNOME/pygobject",
        ] {
            let input: ResolveTargetInput = serde_json::from_value(json!({"name": name})).unwrap();
            let query = input.prepare(ResolveTargetSyntax::Mcp).unwrap();
            assert_eq!(query.request.name, name);
        }
    }

    #[test]
    fn validates_fuzzy_inputs_before_the_request() {
        use ResolveTargetSyntax::{Cli, Mcp};
        for (value, syntax, expected) in [
            (json!({"name":" "}), Mcp, "Target name is required."),
            (
                json!({"name":"example", "registries":["unlisted"]}),
                Mcp,
                "Unsupported registry 'unlisted'.",
            ),
            (
                json!({"name":"example", "preferred_kind":"workspace"}),
                Cli,
                "`--prefer-kind` expects package",
            ),
            (
                json!({"name":"example", "preferred_kind":"workspace"}),
                Mcp,
                "Preferred kind expects package",
            ),
            (
                json!({"name":"example", "limit":0}),
                Mcp,
                "limit expects an integer between 1 and 20. Got 0.",
            ),
            (
                json!({"name":"example", "limit":1.5}),
                Mcp,
                "limit expects an integer between 1 and 20. Got 1.5.",
            ),
        ] {
            let input: ResolveTargetInput = serde_json::from_value(value).unwrap();
            let error = input.prepare(syntax).err().unwrap();
            assert!(error.message.starts_with(expected), "{}", error.message);
        }
    }
}

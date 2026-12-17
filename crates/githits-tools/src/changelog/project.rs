use super::{ChangelogMode, ChangelogOutcome, ChangelogView, EXACT_STATEMENTS_UNAVAILABLE};
use githits_api::{ChangelogClassification, ChangelogEntry, ChangelogStatement};
use serde::Serialize;
use serde_json::{Value, json};

const INCOMPLETE_CHANGELOG_ANALYSIS: &str = "GitHits hasn't checked all the release notes yet.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Filter<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    from_version: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to_version: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    limit: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    changes: Option<&'a str>,
}

impl ChangelogOutcome {
    /// Build the same compact evidence envelope for CLI and MCP.
    pub fn json(&self) -> Value {
        let mode = match self.query.mode() {
            ChangelogMode::Latest => "latest",
            ChangelogMode::Exact => "exact",
            ChangelogMode::Range => "range",
        };
        let entries: Vec<_> = self
            .entries
            .iter()
            .map(|entry| project_entry(entry, self.query.view, self.has_changelog))
            .collect();
        let mut result = json!({
            "registry": self.query.target.registry,
            "name": self.query.target.name,
            "mode": mode,
            "entries": {"count": entries.len(), "items": entries},
        });
        optional(&mut result, "source", self.source.as_deref());
        let filter = json!(Filter {
            from_version: self.query.from_version.as_deref(),
            to_version: self.query.to_version.as_deref(),
            limit: self.query.limit,
            version: self.query.target.version.as_deref(),
            changes: self.query.changes.map(|changes| changes.name()),
        });
        if filter.as_object().is_some_and(|fields| !fields.is_empty()) {
            result["filter"] = filter;
        }
        if let Some(statements) = &self.statements {
            result["statements"] = json!({
                "count": statements.items.len(),
                "totalCount": statements.total_count,
                "matchingCount": statements.matching_count,
                "items": statements.items.iter().map(project_statement).collect::<Vec<_>>(),
                "coverage": statements.coverage,
            });
        }
        let analysis = self.notices();
        if !analysis.is_empty() {
            result["analysis"] = json!(analysis);
        }
        result
    }

    pub(super) fn notices(&self) -> Vec<Notice<'_>> {
        if let Some(statements) = &self.statements {
            analysis_notices(
                &statements.coverage,
                self.query.target.registry,
                &self.query.target.name,
            )
        } else if self.query.mode() == ChangelogMode::Exact
            && self.query.view == ChangelogView::Statements
            && self.has_changelog != Some(false)
        {
            vec![Notice {
                version: self.entries[0]
                    .version
                    .as_deref()
                    .expect("exact resolved version"),
                kind: "exact_statements_unavailable",
                message: EXACT_STATEMENTS_UNAVAILABLE.into(),
                retry: None,
            }]
        } else {
            Vec::new()
        }
    }
}

#[derive(Serialize)]
pub(crate) struct Notice<'a> {
    pub(crate) version: &'a str,
    pub(crate) kind: &'static str,
    pub(crate) message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    retry: Option<Retry>,
}

impl Notice<'_> {
    pub(crate) fn retry_command(&self, syntax: super::ChangelogSyntax) -> Option<String> {
        self.retry.as_ref().map(|retry| match syntax {
            super::ChangelogSyntax::Cli => retry.cli.clone(),
            super::ChangelogSyntax::Mcp => format!("{} {}", retry.mcp.tool, retry.mcp.arguments),
        })
    }
}

#[derive(Serialize)]
struct Retry {
    cli: String,
    mcp: McpRetry,
}

#[derive(Serialize)]
struct McpRetry {
    tool: &'static str,
    arguments: Value,
}

fn project_entry(
    entry: &ChangelogEntry,
    view: ChangelogView,
    has_changelog: Option<bool>,
) -> Value {
    let mut result = json!({"version": entry.version});
    optional(
        &mut result,
        "normalizedVersion",
        entry.normalized_version.as_deref(),
    );
    optional(&mut result, "publishedAt", entry.published_at.as_deref());
    optional(&mut result, "htmlUrl", entry.html_url.as_deref());
    if view == ChangelogView::Verbatim {
        optional(&mut result, "body", entry.body.as_deref());
    }
    optional(&mut result, "hasChangelog", has_changelog);
    result
}

pub(crate) fn analysis_notices<'a>(
    coverage: &'a [super::ChangelogVersionCoverage],
    registry: &str,
    name: &str,
) -> Vec<Notice<'a>> {
    let mut notices = Vec::new();
    for release in coverage {
        let version = &release.version;
        if release.status == "not_assessed" || release.statements_not_assessed > 0 {
            notices.push(incomplete_notice(registry, name, version));
        }
        let Some(generation) = &release.generation else {
            continue;
        };
        match generation.status.as_str() {
            "pending" => notices.push(Notice {
                version,
                kind: "commit_analysis_incomplete",
                message: if generation.reason.as_deref() == Some("generating") {
                    "GitHits commit analysis is running."
                } else {
                    "GitHits didn't finish checking the commits."
                }
                .into(),
                retry: Some(retry(registry, name, version)),
            }),
            "not_generated" => {
                let reason = generation
                    .reason
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .map(|s| format!(" ({s})"))
                    .unwrap_or_default();
                notices.push(Notice {
                    version,
                    kind: "commit_analysis_unavailable",
                    message: format!("Commit-based changelog analysis was unavailable{reason}."),
                    retry: None,
                });
            }
            _ => {}
        }
    }
    notices
}

pub(crate) fn incomplete_notice<'a>(registry: &str, name: &str, version: &'a str) -> Notice<'a> {
    Notice {
        version,
        kind: "classification_incomplete",
        message: INCOMPLETE_CHANGELOG_ANALYSIS.into(),
        retry: Some(retry(registry, name, version)),
    }
}

fn retry(registry: &str, name: &str, version: &str) -> Retry {
    let target = format!("{registry}:{name}@{version}");
    let operand = if target
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"_:@/.-".contains(&byte))
    {
        target.clone()
    } else {
        crate::format::shell_quote(&target)
    };
    Retry {
        cli: format!("githits pkg changelog {operand}"),
        mcp: McpRetry {
            tool: "pkg_changelog",
            arguments: json!({"target": target}),
        },
    }
}

pub(crate) fn project_statement(item: &ChangelogStatement) -> Value {
    let mut result = json!({
        "version": item.version,
        "position": item.position,
        "sourceIndex": item.source_index,
        "sourcePosition": item.source_position,
        "text": item.text,
        "textTruncated": item.text_truncated,
        "classification": null,
    });
    optional(&mut result, "commits", item.commits.as_ref());
    optional(&mut result, "commitsOmitted", item.commits_omitted);
    optional(&mut result, "heading", item.heading.as_deref());
    optional(
        &mut result,
        "source",
        item.source.as_deref().map(str::to_ascii_lowercase),
    );
    optional(&mut result, "url", item.url.as_deref());
    optional(
        &mut result,
        "fullText",
        item.full_text
            .as_deref()
            .filter(|value| *value != item.text),
    );
    if let Some(context) = &item.context {
        let mut nested = json!({
            "text": context.text,
            "textTruncated": context.text_truncated,
        });
        optional(&mut nested, "heading", context.heading.as_deref());
        optional(
            &mut nested,
            "fullText",
            context
                .full_text
                .as_deref()
                .filter(|value| *value != context.text),
        );
        result["context"] = nested;
    }
    if let ChangelogClassification::Assessed(label) = &item.classification {
        let mut classification = json!({
            "tier": label.tier.as_str(),
            "ambiguous": label.ambiguous,
            "model": label.model,
            "formulation": label.formulation,
        });
        optional(
            &mut classification,
            "tierConfidence",
            label.tier_confidence.map(crate::format::json_score),
        );
        optional(
            &mut classification,
            "kind",
            label.kind.as_deref().map(str::to_ascii_lowercase),
        );
        optional(
            &mut classification,
            "kindConfidence",
            label.kind_confidence.map(crate::format::json_score),
        );
        result["classification"] = classification;
    } else {
        result["classificationStatus"] = json!("unclassified");
    }
    result
}

fn optional(value: &mut Value, key: &str, data: Option<impl Serialize>) {
    if let Some(data) = data {
        value[key] = json!(data);
    }
}

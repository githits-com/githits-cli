mod context;
mod hits;

use super::{SearchOutcome, SearchSyntax, active};
use crate::format::{sanitize, shell_control, shell_quote, wrap};
use githits_api::{SearchEvidence, SearchHit, SearchObservation, SearchSource};
use serde_json::json;
use std::sync::LazyLock;

#[derive(Clone, Copy)]
pub struct SearchTextOptions {
    pub syntax: SearchSyntax,
    pub width: usize,
    pub color: bool,
}

impl Default for SearchTextOptions {
    fn default() -> Self {
        Self {
            syntax: SearchSyntax::Mcp,
            width: 80,
            color: false,
        }
    }
}

pub(super) fn render(outcome: &SearchOutcome, mut options: SearchTextOptions) -> String {
    options.width = options.width.max(20);
    let observation = &outcome.observation;
    let snapshot = observation.result.as_ref();
    let hits = snapshot
        .map(|snapshot| snapshot.results.as_slice())
        .unwrap_or_default();
    let lifecycle = Lifecycle::from(observation);
    let context = context::project(observation, lifecycle);
    let has_more = snapshot.is_some_and(|snapshot| snapshot.page.has_more);
    let headline = outcome_line(hits, has_more, snapshot.is_some(), lifecycle);
    let code = match lifecycle {
        Lifecycle::Active(_) | Lifecycle::Terminal("deferred" | "timeout") => "\x1b[1m\x1b[33m",
        Lifecycle::Terminal("failed") => "\x1b[1m\x1b[31m",
        _ => "\x1b[1m",
    };
    let mut lines = prose(&headline, "", options.width)
        .into_iter()
        .map(|line| color(&line, code, options.color))
        .collect::<Vec<_>>();
    if let Some(notice) = notice(
        lifecycle,
        snapshot.is_some_and(|snapshot| snapshot.partial_results),
        context.explains_scope(),
    ) {
        lines.extend(prose(&notice, "", options.width));
    }
    context.render(&mut lines, options, observation);
    let warnings = snapshot.map_or(&observation.query_warnings, |snapshot| {
        &snapshot.query_warnings
    });
    if !warnings.is_empty() {
        lines.push(color("Warnings:", "\x1b[1m\x1b[33m", options.color));
        for warning in warnings {
            let safe = sanitize(warning);
            lines.push(format!("  - {}", color(&safe, "\x1b[33m", options.color)));
        }
    }
    if !hits.is_empty() {
        lines.push(String::new());
        let query = outcome
            .initial
            .as_ref()
            .map(|initial| initial.raw_query.as_str())
            .or_else(|| snapshot.map(|s| s.query.as_str()))
            .unwrap_or_default();
        hits::render(&mut lines, hits, query, options);
        if let Some(actions) = hits
            .iter()
            .find_map(|hit| super::evidence::read_footer(hit, options.syntax))
        {
            footer(
                &mut lines,
                "Read:",
                actions
                    .into_iter()
                    .map(|action| color(&action, "\x1b[2m", options.color))
                    .collect(),
                options.color,
            );
        }
    }
    if has_more && let Some(evidence) = snapshot {
        let next_offset = evidence.page.offset + evidence.page.returned;
        let next = match options.syntax {
            SearchSyntax::Cli => format!("--offset {next_offset}"),
            SearchSyntax::Mcp => format!("offset={next_offset}"),
        };
        let mut more = vec![
            "Continue with:".into(),
            color(&next, "\x1b[2m", options.color),
        ];
        if matches!(lifecycle, Lifecycle::Active(_)) {
            more.extend(prose(
                "Results may change while this search is running.",
                "",
                options.width - 2,
            ));
        }
        footer(&mut lines, "More results:", more, options.color);
    }
    footer(
        &mut lines,
        "Follow-up:",
        follow_up(outcome, lifecycle, &context, options),
        options.color,
    );
    lines.join("\n")
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Lifecycle<'a> {
    Completed,
    Active(&'a str),
    Terminal(&'a str),
    Unknown,
}

impl<'a> From<&'a SearchObservation> for Lifecycle<'a> {
    fn from(observation: &'a SearchObservation) -> Self {
        if observation.completed {
            return Self::Completed;
        }
        match observation.status.as_deref() {
            Some(status) if active(status) => Self::Active(status),
            Some(status @ ("deferred" | "timeout" | "failed")) => Self::Terminal(status),
            _ => Self::Unknown,
        }
    }
}

fn outcome_line(
    hits: &[SearchHit],
    has_more: bool,
    has_snapshot: bool,
    lifecycle: Lifecycle<'_>,
) -> String {
    if hits.is_empty() {
        return if has_more {
            "No results on this page."
        } else if matches!(lifecycle, Lifecycle::Active(_)) {
            "No results available yet."
        } else if has_snapshot {
            "No results found."
        } else {
            "No results available."
        }
        .into();
    }
    let mut types = Vec::<(&str, usize)>::new();
    for hit in hits {
        let label = match hit.result_type.as_str() {
            "repository_code" => "code result",
            "documentation_page" => "documentation result",
            "repository_doc" => "repository documentation result",
            "repository_symbol" => "symbol result",
            _ => "result",
        };
        if let Some((_, count)) = types.iter_mut().find(|(kind, _)| *kind == label) {
            *count += 1;
        } else {
            types.push((label, 1));
        }
    }
    let mut counts = types
        .into_iter()
        .map(|(kind, count)| format!("{count} {kind}{}", if count == 1 { "" } else { "s" }))
        .collect::<Vec<_>>();
    if counts.len() == 1 {
        return format!("Found {}.", counts[0]);
    }
    let last = counts.pop().unwrap();
    format!("Found {} and {last}.", counts.join(", "))
}

fn notice(lifecycle: Lifecycle<'_>, partial: bool, has_scope: bool) -> Option<String> {
    let incomplete = partial && !has_scope;
    let state = match lifecycle {
        Lifecycle::Terminal("failed") => Some("Search failed"),
        Lifecycle::Terminal("timeout") => Some("Search timed out"),
        Lifecycle::Terminal(_) => Some("Search was deferred"),
        Lifecycle::Unknown => Some("Search status is unknown"),
        Lifecycle::Active(kind) if !has_scope && !incomplete => Some(match kind {
            "indexing" => "Requested sources are still indexing",
            "pending" => "Search is preparing requested sources",
            _ => "Search is still running",
        }),
        _ => None,
    };
    if let Some(state) = state {
        return Some(format!(
            "{state}{}.",
            if incomplete {
                "; these results do not cover the full request"
            } else {
                ""
            }
        ));
    }
    incomplete.then(|| "These results do not cover the full request.".into())
}

fn follow_up(
    outcome: &SearchOutcome,
    lifecycle: Lifecycle<'_>,
    context: &context::Context,
    options: SearchTextOptions,
) -> Vec<String> {
    let observation = &outcome.observation;
    let snapshot = observation.result.as_ref();
    let use_results = snapshot.is_some_and(|snapshot| !snapshot.results.is_empty());
    let mut lines = Vec::new();
    let wrapped = |value: &str| prose(value, "", options.width - 2);
    let entries = observation
        .progress
        .as_ref()
        .map_or(&[][..], |progress| progress.indexing_estimates.as_slice());
    let wait = crate::indexing::wait(entries, None);
    let has_read = snapshot.is_some_and(|s| s.results.iter().any(|hit| hit.read.is_some()));
    if matches!(lifecycle, Lifecycle::Active(_)) {
        if use_results {
            if !has_read {
                lines.extend(wrapped("Use the results above."));
            }
            lines.extend(wrapped("For newer results (order may change):"));
        }
        if let Some(reference) = observation
            .search_ref
            .as_deref()
            .filter(|reference| !reference.chars().any(shell_control))
        {
            let action = match options.syntax {
                SearchSyntax::Cli => {
                    if reference
                        .bytes()
                        .all(|ch| ch.is_ascii_alphanumeric() || b"-._".contains(&ch))
                        && !reference.starts_with('-')
                    {
                        format!("githits search-status {reference} --wait {wait}")
                    } else {
                        format!(
                            "githits search-status --wait {wait} -- {}",
                            shell_quote(reference)
                        )
                    }
                }
                SearchSyntax::Mcp => format!(
                    "search_status search_ref={} wait_timeout_ms={wait}",
                    json!(reference)
                ),
            };
            lines.push(color(&action, "\x1b[2m", options.color));
        }
        return lines;
    }
    if context.preparing() {
        if use_results && !has_read {
            lines.extend(wrapped("Use the results above."));
        }
        let wait = match options.syntax {
            SearchSyntax::Cli => format!("--wait {wait}"),
            SearchSyntax::Mcp => format!("wait_timeout_ms={wait}"),
        };
        lines.extend(wrapped(&format!(
            "Repeat the search for targets still preparing, with {wait}."
        )));
        return lines;
    }
    if lifecycle != Lifecycle::Completed && context.has_recovery() {
        return lines;
    }
    if lifecycle != Lifecycle::Completed
        || snapshot.is_some_and(|snapshot| snapshot.evidence_notice.is_some())
    {
        if use_results {
            if !has_read {
                lines.extend(wrapped("Use the results above."));
            }
            lines.extend(wrapped("For updated results, search again."));
        } else {
            lines.extend(wrapped("Search again later."));
        }
    } else if !use_results
        && !context.has_recovery()
        && let Some(snapshot) = snapshot
    {
        if context.has_limited_scope() && !context.has_mixed_recovery() {
            lines.extend(wrapped("Search again later."));
        } else {
            lines.extend(wrapped(&query_rewrite(
                outcome,
                snapshot,
                context.only_sites(),
                options.syntax,
            )));
        }
    }
    lines
}

fn query_rewrite(
    outcome: &SearchOutcome,
    snapshot: &SearchEvidence,
    only_sites: bool,
    syntax: SearchSyntax,
) -> String {
    if only_sites {
        return "Try: shorten or broaden site query.".into();
    }
    static QUALIFIER: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?i)(?:^|\s)(?:kind|category|path|lang|name|intent):")
            .expect("valid search query qualifier pattern")
    });
    let raw = outcome
        .initial
        .as_ref()
        .map(|query| query.raw_query.as_str())
        .unwrap_or(&snapshot.query);
    let filters = outcome
        .initial
        .as_ref()
        .and_then(|query| query.request.filters.as_ref());
    let has_filters = QUALIFIER.is_match(raw)
        || filters.is_some_and(|filters| {
            filters.kind.is_some()
                || filters.category.is_some()
                || filters.path_prefix.is_some()
                || filters.file_intent.is_some()
                || filters.public_only == Some(true)
        });
    let symbol_source = outcome
        .initial
        .as_ref()
        .and_then(|query| query.request.sources.as_ref())
        .map_or_else(
            || {
                snapshot
                    .sources
                    .iter()
                    .any(|source| source.eq_ignore_ascii_case("symbol"))
            },
            |sources| sources.contains(&SearchSource::Symbol),
        );
    let mut revisions = vec!["shorten or broaden query"];
    if has_filters {
        revisions.push("remove restrictive filters");
    }
    if !symbol_source {
        revisions.push(match syntax {
            SearchSyntax::Cli => "use --source symbol",
            SearchSyntax::Mcp => r#"use source="symbol""#,
        });
    }
    revisions.push(match syntax {
        SearchSyntax::Cli => "use githits grep",
        SearchSyntax::Mcp => "use grep",
    });
    format!("Try: {}.", revisions.join("; "))
}

fn prose(value: &str, prefix: &str, width: usize) -> Vec<String> {
    wrap(value, width - prefix.len(), false)
        .lines()
        .map(|line| format!("{prefix}{line}"))
        .collect()
}

fn color(value: &str, style: &str, enabled: bool) -> String {
    if enabled {
        format!("{style}{value}\x1b[0m")
    } else {
        value.into()
    }
}

fn footer(lines: &mut Vec<String>, label: &str, body: Vec<String>, enabled: bool) {
    if !body.is_empty() {
        lines.push(String::new());
        lines.push(color(label, "\x1b[1m", enabled));
        lines.extend(body.into_iter().map(|line| format!("  {line}")));
    }
}

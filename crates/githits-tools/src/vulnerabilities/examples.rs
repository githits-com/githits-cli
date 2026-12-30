//! What a clean report ruled out: a few advisories that do not affect the
//! version, and how recent the advisory data is.
use super::project::{citation_json, omit_nulls, some_items};
use crate::format::{date, sanitize, wrap_terminal_prose};
use crate::publications::{Links, primary, publication_json, publisher, publisher_name};
use githits_api::{
    VulnerabilityNonAffectingExample as Example, VulnerabilityNonAffectingExamples as Examples,
};
use serde_json::{Map, Value, json};

/// The example a compact report shows. A fix in the inspected release itself
/// explains the exclusion best.
fn chosen<'a>(examples: &'a Examples, version: Option<&str>) -> Option<(&'a Example, bool)> {
    let rows = &examples.entries;
    let fixed = rows.iter().find(|row| {
        row.fixed_in_versions
            .iter()
            .any(|fix| Some(fix.as_str()) == version)
    });
    let cited = || {
        rows.iter()
            .find(|row| primary(&row.osv_id, &row.advisory_publications).is_some())
    };
    let row = fixed.or_else(cited).or(rows.first())?;
    Some((row, fixed.is_some()))
}

/// The publishers of all examples, each once.
fn publishers(examples: &Examples) -> Vec<&str> {
    let mut sources = Vec::new();
    for row in examples
        .entries
        .iter()
        .flat_map(|row| &row.advisory_publications)
    {
        if !sources.contains(&row.source.as_str()) {
            sources.push(&row.source);
        }
    }
    sources
}

pub(super) fn add_json(
    summary: &mut Map<String, Value>,
    examples: &Examples,
    version: Option<&str>,
    compact: bool,
) {
    if let Some(edited) = &examples.latest_advisory_modified_at {
        summary.insert("latestAdvisoryModifiedAt".into(), json!(edited));
    }
    let Some((row, fixed)) = chosen(examples, version) else {
        return;
    };
    let sources: Vec<_> = publishers(examples).into_iter().map(publisher).collect();
    if !sources.is_empty() {
        summary.insert("samplePublishers".into(), json!(sources));
    }
    let rows = if compact {
        let mut row_json = json!({"id":row.osv_id});
        citation_json(&mut row_json, &row.osv_id, &row.advisory_publications);
        if fixed {
            row_json["matchingFix"] = json!(version);
        }
        vec![row_json]
    } else {
        let full = |row: &Example| {
            let publications = row.advisory_publications.iter();
            let publications: Vec<_> = publications
                .map(|own| publication_json(Some(&row.osv_id), own))
                .collect();
            omit_nulls(json!({
                "id":row.osv_id,
                "fixedIn":some_items(&row.fixed_in_versions),
                "advisoryPublications":publications,
            }))
        };
        examples.entries.iter().map(full).collect()
    };
    summary.insert("nonAffectingExamples".into(), json!(rows));
}

pub(super) fn lines(
    examples: &Examples,
    version: Option<&str>,
    verbose: bool,
    width: usize,
    links: &mut Links,
) -> Vec<String> {
    let mut lines = Vec::new();
    let mut shown = None;
    if verbose && !examples.entries.is_empty() {
        lines.push("Non-affecting examples:".into());
        for row in &examples.entries {
            let references = links.references(row.advisory_publications.iter(), usize::MAX);
            let fixes = if row.fixed_in_versions.is_empty() {
                String::new()
            } else {
                format!(
                    " | Source-reported fixes: {}",
                    row.fixed_in_versions.join(", ")
                )
            };
            let text = format!("{}{references}{fixes}", row.osv_id);
            let text = wrap_terminal_prose(&sanitize(&text), width.saturating_sub(4));
            let indents = std::iter::once("  ").chain(std::iter::repeat("    "));
            lines.extend(
                text.lines()
                    .zip(indents)
                    .map(|(line, indent)| format!("{indent}{line}")),
            );
        }
    } else if let Some((row, fixed)) = chosen(examples, version) {
        let source = primary(&row.osv_id, &row.advisory_publications);
        shown = source.map(|own| own.source.as_str());
        let named = source.map_or_else(String::new, |own| {
            let id = if own.advisory_id == row.osv_id {
                String::new()
            } else {
                format!(" {}", own.advisory_id)
            };
            format!(" ({}{id})", publisher_name(&own.source))
        });
        lines.push(wrap_terminal_prose(
            &format!("Non-affecting example: {}{named}", row.osv_id),
            width,
        ));
        if let Some(version) = version.filter(|_| fixed) {
            lines.push(wrap_terminal_prose(
                &format!("Source-reported fix: {version}"),
                width,
            ));
        }
        let mut cited = json!({});
        citation_json(&mut cited, &row.osv_id, &row.advisory_publications);
        lines.extend(cited["advisoryUrl"].as_str().map(str::to_owned));
    }
    // The example already names its publisher.
    let sources = publishers(examples);
    if sources.iter().any(|source| Some(*source) != shown) {
        let names: Vec<_> = sources.into_iter().map(publisher_name).collect();
        lines.push(wrap_terminal_prose(
            &format!("Publishers of non-affecting examples: {}", names.join(", ")),
            width,
        ));
    }
    if let Some(edited) = examples.latest_advisory_modified_at.as_deref() {
        let day = date(Some(edited)).filter(|_| !verbose);
        lines.push(wrap_terminal_prose(
            &format!("Latest advisory edit: {}", day.as_deref().unwrap_or(edited)),
            width,
        ));
    }
    lines
}

//! Current OSV reports are independent of the package verdict.
use super::{
    VulnerabilityOutcome, VulnerabilityScope,
    text::{severity_label, wrap_words},
};
use crate::{ToolError, sanitize};
use githits_api::advisory::{AdvisoryApi, AdvisoryError, AdvisoryRequest, SourceAdvisory};
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Sources {
    direct: Vec<(String, String)>,
    bundled: Vec<(String, String)>,
    related: Vec<(String, String)>,
    reports: HashMap<String, Result<Option<SourceAdvisory>, ToolError>>,
}

impl Sources {
    pub(super) async fn load(
        api: &impl AdvisoryApi,
        outcome: &VulnerabilityOutcome,
    ) -> Result<Self, ToolError> {
        let mut sources = Self::default();
        for row in &outcome.advisories {
            let status = match row.assessment_status.as_str() {
                "affected" => "affects this version",
                "non_affecting" => "non-affecting",
                other => other,
            };
            sources.direct.push((
                row.osv_id.clone(),
                format!("{}; {status}", severity_label(row)),
            ));
        }
        if matches!(
            outcome.query.scope,
            None | Some(VulnerabilityScope::All | VulnerabilityScope::Affected)
        ) {
            let mut seen = std::collections::HashSet::new();
            for id in outcome.bundled.iter().flat_map(|group| &group.advisory_ids) {
                if seen.insert(id) {
                    sources
                        .bundled
                        .push((id.clone(), "Potentially applicable bundled advisory".into()));
                }
            }
        }
        if let Some(related) = &outcome.related {
            for row in &related.entries {
                sources.related.push((
                    row.osv_id.clone(),
                    "Related; package applicability unproved".into(),
                ));
            }
        }
        for (id, _) in sources
            .direct
            .iter()
            .chain(&sources.bundled)
            .chain(&sources.related)
        {
            if sources.reports.contains_key(id) {
                continue;
            }
            let request = AdvisoryRequest::source(id).map_err(|_| super::malformed())?;
            let report = match api.advisory(request).await {
                Ok(report) => Ok(report.advisory),
                Err(AdvisoryError::Transport(e)) => {
                    Err(ToolError::from_api(e, &outcome.query.target))
                }
                Err(AdvisoryError::Problem(p)) => Err(ToolError::new(
                    "SOURCE_ERROR",
                    p.common.detail,
                    p.common.retryable.unwrap_or(false),
                )),
                Err(e @ AdvisoryError::Http { status, .. }) => Err(ToolError::new(
                    "SOURCE_ERROR",
                    e.to_string(),
                    status == 429 || status >= 500,
                )),
            };
            sources.reports.insert(id.clone(), report);
        }
        Ok(sources)
    }

    pub(super) fn project(&self, result: &mut Value) {
        let rows = |entries: &[(String, String)]| {
            Value::Array(entries.iter().map(|(id,_)|{
            let mut row=json!({"advisoryId":id,"source":null});
            match &self.reports[id]{
                Ok(Some(s))=>{
                    let m=s.source_metadata.as_ref().expect("selected source metadata");
                    row["source"]=json!({"osvId":s.osv_id,"aliases":s.aliases,"sourceUrl":s.source_url,
                        "summary":s.summary,"details":s.details,"publishedAt":s.published_at,"modifiedAt":s.modified_at,
                        "withdrawnAt":s.withdrawn_at,"severity":s.severity,"references":s.references,
                        "contentSafety":s.content_safety,"schemaVersion":m.schema_version,"relatedIds":m.related_ids,
                        "upstreamIds":m.upstream_ids,"credits":m.credits});
                }
                Ok(None)=>{}
                Err(e)=>row["error"]=json!({"message":e.message,"code":e.code,"retryable":e.retryable})
            }
            row
        }).collect())
        };
        if !self.direct.is_empty() {
            result["sourceDetails"] = rows(&self.direct);
        }
        if !self.bundled.is_empty() {
            result["bundledSourceDetails"] = rows(&self.bundled);
        }
        if !self.related.is_empty() {
            result["related"]["sourceDetails"] = rows(&self.related);
        }
    }

    pub(super) fn append_direct(&self, blocks: &mut Vec<String>, width: usize) {
        self.append(blocks, &self.direct, width);
    }
    pub(super) fn append_related(&self, blocks: &mut Vec<String>, width: usize) {
        self.append(blocks, &self.related, width);
    }
    pub(super) fn append_bundled(&self, blocks: &mut Vec<String>, width: usize) {
        self.append(blocks, &self.bundled, width);
    }
    fn append(&self, blocks: &mut Vec<String>, entries: &[(String, String)], width: usize) {
        if entries.is_empty() {
            return;
        }
        let mut sections = vec![wrap_words(
            "Current advisory reports from OSV (assessment above is not recomputed):",
            width,
            "",
            "  ",
        )];
        for (i, (id, label)) in entries.iter().enumerate() {
            let report = &self.reports[id];
            let source = report.as_ref().ok().and_then(Option::as_ref);
            let name = source.map_or(id, |s| &s.osv_id);
            let withdrawn = if source.is_some_and(|s| s.withdrawn_at.is_some()) {
                " [WITHDRAWN]"
            } else {
                ""
            };
            let mut lines = vec![wrap_words(
                &format!(
                    "[{}/{}] {name} | Assessment: {label}{withdrawn}",
                    i + 1,
                    entries.len()
                ),
                width,
                "",
                "  ",
            )];
            match report {
                Ok(Some(s)) => render(&mut lines, s, width),
                Ok(None) => lines.push("  Current OSV source unavailable.".into()),
                Err(e) => lines.push(wrap_words(
                    &format!(
                        "{} {}",
                        e.message,
                        if e.retryable {
                            "Retryable."
                        } else {
                            "Not retryable."
                        }
                    ),
                    width,
                    "  ",
                    "  ",
                )),
            }
            sections.push(lines.join("\n"));
        }
        blocks.push(sections.join("\n\n"));
    }
}

fn render(lines: &mut Vec<String>, s: &SourceAdvisory, width: usize) {
    let line = |value: &str, indent: &str| {
        wrap_words(
            &value.replace(['\n', '\r', '\t'], " "),
            width,
            indent,
            indent,
        )
    };
    let mut add = |value: &str| lines.push(line(value, "  "));
    add(&s.source_url);
    if let Some(summary) = &s.summary {
        add(summary);
    }
    if let Some(date) = &s.published_at {
        add(&format!("Published: {date}"));
    }
    add(&format!("Modified: {}", s.modified_at));
    if let Some(date) = &s.withdrawn_at {
        add(&format!("Withdrawn: {date}"));
    }
    if !s.aliases.is_empty() {
        add(&format!("Aliases: {}", s.aliases.join(", ")));
    }
    if let Some(m) = &s.source_metadata {
        add(&format!("OSV schema: {}", m.schema_version));
        for (label, ids) in [("Related", &m.related_ids), ("Upstream", &m.upstream_ids)] {
            if !ids.is_empty() {
                add(&format!("{label} IDs: {}", ids.join(", ")));
            }
        }
        if !m.credits.is_empty() {
            add("Credits:");
        }
        for credit in &m.credits {
            let kind = credit
                .r#type
                .as_ref()
                .map(|t| format!(" [{t}]"))
                .unwrap_or_default();
            lines.push(line(&format!("{}{kind}", credit.name), "    "));
            for contact in &credit.contact {
                lines.push(line(contact, "      "));
            }
        }
    }
    if let Some(body) = s.details.as_deref().filter(|s| !s.is_empty()) {
        lines.push("  Advisory text:".into());
        for raw in body.split('\n') {
            let clean = sanitize(&raw.replace('\t', "    "));
            lines.push(if clean.is_empty() {
                String::new()
            } else {
                format!("  {clean}")
            });
        }
    } else {
        lines.push("  No advisory text supplied by source.".into());
    }
    for score in &s.severity {
        let source = score
            .source
            .as_ref()
            .map(|v| format!(" ({v})"))
            .unwrap_or_default();
        lines.push(line(
            &format!("Source severity {}: {}{source}", score.r#type, score.score),
            "  ",
        ));
    }
    if !s.references.is_empty() {
        lines.push("  References:".into());
    }
    for reference in &s.references {
        lines.push(line(
            &format!(
                "{}: {}",
                reference.r#type,
                reference.url.as_deref().unwrap_or("URL unavailable")
            ),
            "    ",
        ));
    }
    let safety = &s.content_safety;
    if safety.filtered || !safety.modifications.is_empty() {
        let status = if safety.filtered {
            "modified"
        } else {
            "unchanged"
        };
        let changes = if safety.modifications.is_empty() {
            String::new()
        } else {
            format!(" ({})", safety.modifications.join(", "))
        };
        lines.push(line(
            &format!("Content normalization: {status}{changes}"),
            "  ",
        ));
    }
}

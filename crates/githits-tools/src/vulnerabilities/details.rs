//! Current OSV reports are independent of the package verdict.
use super::{
    RelatedAdvisories, VulnerabilityAdvisory, VulnerabilityOutcome,
    text::{severity_label, wrap_words},
};
use crate::{ApiError, ToolError, sanitize};
use futures_util::{StreamExt, stream::FuturesUnordered};
use githits_api::advisory::{AdvisoryApi, AdvisoryError, AdvisoryRequest, SourceAdvisory};
use serde_json::{Value, json};
use std::collections::HashMap;

impl VulnerabilityOutcome {
    pub fn source_failed(&self) -> bool {
        self.sources.reports.values().any(Result::is_err)
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceError {
    code: String,
    message: String,
    retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    retry_after_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timeout_ms: Option<u128>,
}

type SourceResult = Result<Option<SourceAdvisory>, SourceError>;

fn unavailable(code: &str, retryable: bool, retry_after_seconds: Option<u64>) -> SourceResult {
    if code == "NOT_FOUND" {
        return Ok(None);
    }
    Err(SourceError {
        code: code.into(),
        message: format!("Current OSV source unavailable ({code})."),
        retryable,
        retry_after_seconds,
        timeout_ms: None,
    })
}

fn source_result(
    id: &str,
    response: Result<githits_api::advisory::AdvisoryReport, AdvisoryError>,
) -> Result<SourceResult, ToolError> {
    let fatal = |e| crate::error::source_transport(e, "Invalid advisory source response.");
    Ok(match response {
        Ok(report) => {
            if let Some(record) = report.advisory {
                if record.osv_id != id || record.source_metadata.is_none() {
                    return Err(super::malformed());
                }
                Ok(Some(record))
            } else if let Some(d) = report.diagnostics.iter().find(|d| d.section == "advisory") {
                unavailable(&d.code, d.retryable, None)
            } else {
                Ok(None)
            }
        }
        Err(AdvisoryError::Transport(ApiError::Connect | ApiError::Network)) => {
            unavailable("UPSTREAM_ERROR", true, None)
        }
        Err(AdvisoryError::Transport(ApiError::RequestDeadline(duration))) => {
            unavailable("TIMEOUT", true, None).map_err(|error| SourceError {
                timeout_ms: Some(duration.as_millis()),
                ..error
            })
        }
        Err(AdvisoryError::Transport(ApiError::Timeout)) => unavailable("TIMEOUT", true, None),
        Err(AdvisoryError::Transport(e)) => return Err(fatal(e)),
        Err(AdvisoryError::Problem(problem)) => {
            let p = problem.common;
            match p.status {
                401 => return Err(fatal(ApiError::Unauthenticated)),
                403 if p.code == "TERMS_ACCEPTANCE_REQUIRED" => {
                    return Err(fatal(ApiError::TermsAcceptanceRequired(Box::new(p))));
                }
                403 => return Err(fatal(ApiError::Forbidden)),
                _ => unavailable(
                    &p.code,
                    p.retryable.unwrap_or(p.status == 429 || p.status >= 500),
                    p.retry_after_seconds,
                ),
            }
        }
        Err(AdvisoryError::Http {
            status,
            retry_after_seconds,
        }) => {
            let code = match status {
                404 => "NOT_FOUND",
                429 => "RATE_LIMITED",
                _ => "UPSTREAM_ERROR",
            };
            unavailable(code, status == 429 || status >= 500, retry_after_seconds)
        }
    })
}

#[derive(Default)]
pub(super) struct Sources {
    direct: Vec<(String, String)>,
    bundled: Vec<(String, String)>,
    related: Vec<(String, String)>,
    /// The report has a related list, which can be empty.
    has_related: bool,
    reports: HashMap<String, SourceResult>,
}

impl Sources {
    pub(super) async fn load(
        api: &impl AdvisoryApi,
        direct: &[VulnerabilityAdvisory],
        bundled: &[VulnerabilityAdvisory],
        related: Option<&RelatedAdvisories>,
    ) -> Result<Self, ToolError> {
        let mut sources = Self::default();
        for row in direct {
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
        for row in bundled {
            sources
                .bundled
                .push((row.osv_id.clone(), "Affects bundled components".into()));
        }
        if let Some(related) = related {
            sources.has_related = true;
            for row in &related.entries {
                sources.related.push((
                    row.osv_id.clone(),
                    "Related; package applicability unproved".into(),
                ));
            }
        }
        let mut seen = std::collections::HashSet::new();
        let requests = sources
            .direct
            .iter()
            .chain(&sources.bundled)
            .chain(&sources.related)
            .filter(|(id, _)| seen.insert(id.as_str()))
            .map(|(id, _)| AdvisoryRequest::source(id).map_err(|_| super::malformed()))
            .collect::<Result<Vec<_>, _>>()?;
        // A short group bounds in-flight reads. All futures live inside the
        // request, so a fatal response cancels the rest on return.
        let mut requests = requests.into_iter();
        while !requests.as_slice().is_empty() {
            let mut pending = requests
                .by_ref()
                .take(4)
                .map(|request| async move { (request.id(), api.advisory(request).await) })
                .collect::<FuturesUnordered<_>>();
            while let Some((id, response)) = pending.next().await {
                sources
                    .reports
                    .insert(id.to_owned(), source_result(id, response)?);
            }
        }
        Ok(sources)
    }

    pub(super) fn project(&self, result: &mut Value) {
        let rows = |entries: &[(String, String)]| {
            entries
                .iter()
                .map(|(id, _)| self.source_json(id))
                .collect::<Value>()
        };
        if !self.direct.is_empty() {
            result["sourceDetails"] = rows(&self.direct);
        }
        if !self.bundled.is_empty() {
            result["bundledSourceDetails"] = rows(&self.bundled);
        }
        if self.has_related {
            result["related"]["sourceDetails"] = rows(&self.related);
        }
    }

    fn source_json(&self, id: &str) -> Value {
        let mut row = json!({"advisoryId":id,"source":null});
        match &self.reports[id] {
            Ok(Some(s)) => {
                let m = s
                    .source_metadata
                    .as_ref()
                    .expect("selected source metadata");
                row["source"] = json!({
                    "osvId":s.osv_id,"aliases":s.aliases,"sourceUrl":s.source_url,
                    "summary":s.summary,"details":s.details,"publishedAt":s.published_at,"modifiedAt":s.modified_at,
                    "withdrawnAt":s.withdrawn_at,"severity":s.severity,"references":s.references,
                    "contentSafety":s.content_safety,"schemaVersion":m.schema_version,"relatedIds":m.related_ids,
                    "upstreamIds":m.upstream_ids,"credits":m.credits
                });
            }
            Ok(None) => {}
            Err(e) => row["error"] = json!(e),
        }
        row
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
                        "{} {}{}",
                        e.message,
                        if e.retryable {
                            "Retryable."
                        } else {
                            "Not retryable."
                        },
                        e.retry_after_seconds
                            .map(|s| format!(" Retry after {s}s."))
                            .unwrap_or_default()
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
            for contact in credit.contact.iter().filter(|v| !v.is_empty()) {
                lines.push(line(contact, "      "));
            }
        }
    }
    if let Some(body) = s.details.as_deref().filter(|s| !s.is_empty()) {
        lines.push("  Advisory text:".into());
        for raw in body.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optional_source_timeout_keeps_the_package_verdict() {
        for (error, expected) in [
            (
                ApiError::RequestDeadline(std::time::Duration::from_secs(250)),
                Some(250000),
            ),
            (ApiError::Timeout, None),
        ] {
            let result = source_result("fixture", Err(AdvisoryError::Transport(error))).unwrap();
            let Err(error) = result else {
                panic!("missing diagnostic");
            };
            let value = json!(error);
            assert_eq!(value["code"], "TIMEOUT");
            assert_eq!(value["retryable"], true);
            assert_eq!(value.get("timeoutMs").and_then(Value::as_u64), expected);
        }
    }
}

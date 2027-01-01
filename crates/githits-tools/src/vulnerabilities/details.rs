//! Current source reports are independent of the package verdict.
use super::{
    RelatedAdvisories, VulnerabilityAdvisory, VulnerabilityOutcome,
    text::{severity_label, wrap_words},
};
use crate::publications::{publisher, publisher_name};
use crate::{ApiError, ToolError, sanitize};
use futures_util::future::try_join_all;
use githits_api::advisory::{
    AdvisoryError, AdvisoryReportId, AdvisoryReportProblem, AdvisoryReportResult,
    AdvisoryReportsApi, MAX_ADVISORY_REPORTS, OriginalReport,
};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};

impl VulnerabilityOutcome {
    pub fn source_failed(&self) -> bool {
        self.sources.reports.values().any(Result::is_err)
    }
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceError {
    code: String,
    message: String,
    retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retry_after_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resets_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timeout_ms: Option<u128>,
}

impl SourceError {
    fn new(code: &str, retryable: bool) -> Self {
        Self {
            code: code.into(),
            message: format!("Current source record unavailable ({code})."),
            retryable,
            reason: None,
            retry_after_seconds: None,
            resets_at: None,
            timeout_ms: None,
        }
    }
}

impl From<AdvisoryReportProblem> for SourceError {
    fn from(problem: AdvisoryReportProblem) -> Self {
        Self {
            message: problem.detail,
            reason: problem.reason,
            resets_at: problem.resets_at,
            ..Self::new(&problem.code, can_retry(problem.retryable, problem.status))
        }
    }
}

/// The service can leave out whether a retry may help.
fn can_retry(stated: Option<bool>, status: u16) -> bool {
    stated.unwrap_or(status == 429 || status >= 500)
}

type SourceResult = Result<OriginalReport, Box<SourceError>>;

struct Entry {
    id: String,
    /// The source that the finding names.
    source: String,
    label: String,
}

/// The name of a source in text. GitHub also publishes reviewed advisories,
/// which those of a project are not.
fn source_name(source: &str) -> &str {
    match source {
        "github_project" => "GitHub project",
        other => publisher_name(other),
    }
}

/// JSON keys that reports of a source never fill, so that an empty list would
/// be a claim.
fn unavailable_fields(source: &str) -> &'static [&'static str] {
    match source {
        "osv" => &[],
        "cve_list" => &["aliases", "relatedIds", "upstreamIds"],
        "packagist" => &["relatedIds", "upstreamIds", "severity", "credits"],
        _ => &["relatedIds", "upstreamIds"],
    }
}

/// What the reports of these sources never say.
fn source_limits(sources: &BTreeSet<&str>) -> String {
    let mut limits = Vec::new();
    if sources.iter().any(|source| *source != "osv") {
        limits.push("Only OSV reports list related and upstream IDs.");
    }
    if sources.contains("cve_list") {
        limits.push("CVE List reports do not list aliases.");
    }
    if sources.contains("packagist") {
        limits.push("Packagist reports have no severity or credits.");
    }
    limits.join(" ")
}

/// The report that a finding cites. OSV can answer with that of an alias.
fn cited(id: AdvisoryReportId<'_>, result: AdvisoryReportResult) -> SourceResult {
    let report = result.map_err(|problem| Box::new((*problem).into()))?;
    if report.id == id.advisory_id {
        return Ok(report);
    }
    Err(Box::new(SourceError {
        message: format!(
            "{} has no report with this ID, only {}.",
            source_name(id.source),
            report.id
        ),
        ..SourceError::new("NOT_FOUND", false)
    }))
}

/// Why a whole request failed. Only access errors also fail the assessment.
fn request_error(error: AdvisoryError) -> Result<SourceError, ToolError> {
    let fatal = |e| crate::error::source_transport(e, "Invalid advisory source response.");
    Ok(match error {
        AdvisoryError::Transport(ApiError::Connect | ApiError::Network) => {
            SourceError::new("UPSTREAM_ERROR", true)
        }
        AdvisoryError::Transport(ApiError::RequestDeadline(duration)) => SourceError {
            timeout_ms: Some(duration.as_millis()),
            ..SourceError::new("TIMEOUT", true)
        },
        AdvisoryError::Transport(ApiError::Timeout) => SourceError::new("TIMEOUT", true),
        AdvisoryError::Transport(ApiError::MalformedResponse) => {
            SourceError::new("UPSTREAM_ERROR", false)
        }
        AdvisoryError::Transport(e) => return Err(fatal(e)),
        AdvisoryError::Problem(problem) => {
            let p = problem.common;
            match p.status {
                401 => return Err(fatal(ApiError::Unauthenticated)),
                403 if p.code == "TERMS_ACCEPTANCE_REQUIRED" => {
                    return Err(fatal(ApiError::TermsAcceptanceRequired(Box::new(p))));
                }
                403 => return Err(fatal(ApiError::Forbidden)),
                _ => SourceError {
                    retry_after_seconds: p.retry_after_seconds,
                    resets_at: p.resets_at,
                    ..SourceError::new(&p.code, can_retry(p.retryable, p.status))
                },
            }
        }
        AdvisoryError::Http {
            status,
            retry_after_seconds,
        } => SourceError {
            retry_after_seconds,
            ..SourceError::new(
                if status == 429 {
                    "RATE_LIMITED"
                } else {
                    "UPSTREAM_ERROR"
                },
                can_retry(None, status),
            )
        },
    })
}

/// The results of one request, in the order of `ids`.
async fn read(
    api: &impl AdvisoryReportsApi,
    ids: &[AdvisoryReportId<'_>],
) -> Result<Vec<SourceResult>, ToolError> {
    match api.advisory_reports(ids).await {
        Ok(results) => Ok(ids
            .iter()
            .zip(results)
            .map(|(id, result)| cited(*id, result))
            .collect()),
        Err(error) => {
            let error = Box::new(request_error(error)?);
            Ok(ids.iter().map(|_| Err(error.clone())).collect())
        }
    }
}

#[derive(Default)]
pub(super) struct Sources {
    direct: Vec<Entry>,
    bundled: Vec<Entry>,
    related: Vec<Entry>,
    /// The report has a related list, which can be empty.
    has_related: bool,
    /// By advisory ID and source.
    reports: HashMap<(String, String), SourceResult>,
}

impl Sources {
    pub(super) async fn load(
        api: &impl AdvisoryReportsApi,
        direct: &[VulnerabilityAdvisory],
        bundled: Vec<(&String, &String)>,
        related: Option<&RelatedAdvisories>,
    ) -> Result<Self, ToolError> {
        let entry = |id: &String, source: &String, label: String| Entry {
            id: id.clone(),
            source: source.clone(),
            label,
        };
        let mut sources = Self {
            direct: direct
                .iter()
                .map(|row| {
                    let status = match row.assessment_status.as_str() {
                        "affected" => "affects this version",
                        "non_affecting" => "non-affecting",
                        other => other,
                    };
                    let label = format!("{}; {status}", severity_label(row));
                    entry(&row.osv_id, &row.advisory_source, label)
                })
                .collect(),
            bundled: bundled
                .into_iter()
                .map(|(id, source)| entry(id, source, "Affects bundled components".into()))
                .collect(),
            related: related
                .iter()
                .flat_map(|related| &related.entries)
                .map(|row| {
                    let label = "Related; package applicability unproved".into();
                    entry(&row.osv_id, &row.advisory_source, label)
                })
                .collect(),
            has_related: related.is_some(),
            reports: HashMap::new(),
        };
        // A report that several findings cite is read once.
        let mut seen = HashSet::new();
        let wanted: Vec<_> = sources
            .direct
            .iter()
            .chain(&sources.bundled)
            .chain(&sources.related)
            .map(|entry| AdvisoryReportId {
                advisory_id: &entry.id,
                source: &entry.source,
            })
            .filter(|id| seen.insert(*id))
            .collect();
        // Most reports take one request. A fatal error drops the others at once.
        let requests = wanted.chunks(MAX_ADVISORY_REPORTS);
        let read = try_join_all(requests.map(|ids| read(api, ids))).await?;
        sources.reports = wanted
            .iter()
            .map(|id| (id.advisory_id.to_owned(), id.source.to_owned()))
            .zip(read.into_iter().flatten())
            .collect();
        Ok(sources)
    }

    pub(super) fn project(&self, result: &mut Value) {
        let rows = |entries: &[Entry]| {
            entries
                .iter()
                .map(|entry| self.source_json(entry))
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

    fn report(&self, entry: &Entry) -> &SourceResult {
        &self.reports[&(entry.id.clone(), entry.source.clone())]
    }

    fn source_json(&self, entry: &Entry) -> Value {
        let mut row = json!({
            "advisoryId":entry.id,"advisorySource":publisher(&entry.source),"source":null,
        });
        match self.report(entry) {
            Ok(s) => {
                let mut source = json!({
                    "osvId":s.id,"aliases":s.aliases,"sourceUrl":s.url,
                    "summary":s.summary,"details":s.details,"publishedAt":s.published_at,"modifiedAt":s.modified_at,
                    "withdrawnAt":s.withdrawn_at,"relatedIds":s.related_ids,"upstreamIds":s.upstream_ids,
                    "credits":s.credits,"severity":s.severity,"references":s.references,
                    "contentSafety":s.content_safety,
                });
                let unavailable = unavailable_fields(&entry.source);
                if !unavailable.is_empty() {
                    for key in unavailable {
                        source.as_object_mut().unwrap().remove(*key);
                    }
                    source["unavailableFields"] = json!(unavailable);
                }
                row["source"] = source;
            }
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
    fn append(&self, blocks: &mut Vec<String>, entries: &[Entry], width: usize) {
        if entries.is_empty() {
            return;
        }
        let mut sections = vec![wrap_words(
            "Current advisory reports (assessment above is not recomputed):",
            width,
            "",
            "  ",
        )];
        // Once for the section: a report can have dozens of these records.
        let limits = source_limits(
            &entries
                .iter()
                .filter(|entry| self.report(entry).is_ok())
                .map(|entry| entry.source.as_str())
                .collect(),
        );
        if !limits.is_empty() {
            sections.push(wrap_words(&limits, width, "", "  "));
        }
        for (i, entry) in entries.iter().enumerate() {
            let label = &entry.label;
            let report = self.report(entry);
            let withdrawn = match report {
                Ok(s) if s.withdrawn_at.is_some() => " [WITHDRAWN]",
                _ => "",
            };
            let mut lines = vec![wrap_words(
                &format!(
                    "[{}/{}] {} | {} | Assessment: {label}{withdrawn}",
                    i + 1,
                    entries.len(),
                    entry.id,
                    source_name(&entry.source)
                ),
                width,
                "",
                "  ",
            )];
            match report {
                Ok(s) => render(&mut lines, s, width),
                Err(e) => lines.push(wrap_words(
                    &format!(
                        "{} {}{}{}",
                        e.message,
                        if e.retryable {
                            "Retryable."
                        } else {
                            "Not retryable."
                        },
                        e.retry_after_seconds
                            .map(|s| format!(" Retry after {s}s."))
                            .unwrap_or_default(),
                        e.resets_at
                            .as_ref()
                            .map(|time| format!(" Resets at {time}."))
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

fn render(lines: &mut Vec<String>, s: &OriginalReport, width: usize) {
    let line = |value: &str, indent: &str| {
        wrap_words(
            &value.replace(['\n', '\r', '\t'], " "),
            width,
            indent,
            indent,
        )
    };
    let mut add = |value: &str| lines.push(line(value, "  "));
    add(&s.url);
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
    for (label, ids) in [("Related", &s.related_ids), ("Upstream", &s.upstream_ids)] {
        if !ids.is_empty() {
            add(&format!("{label} IDs: {}", ids.join(", ")));
        }
    }
    if !s.credits.is_empty() {
        add("Credits:");
    }
    for credit in &s.credits {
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
            let error = request_error(AdvisoryError::Transport(error)).unwrap();
            let value = json!(error);
            assert_eq!(value["code"], "TIMEOUT");
            assert_eq!(value["retryable"], true);
            assert_eq!(value.get("timeoutMs").and_then(Value::as_u64), expected);
        }
    }
}

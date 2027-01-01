//! Current source reports are independent of the package verdict.
use super::{
    RelatedAdvisories, VulnerabilityAdvisory, VulnerabilityOutcome,
    text::{severity_label, wrap_words},
};
use crate::publications::publisher_name;
use crate::{ApiError, ToolError, sanitize};
use futures_util::{StreamExt, stream::FuturesUnordered};
use githits_api::VulnerabilityPublication;
use githits_api::advisory::{
    AdvisoryApi, AdvisoryError, AdvisoryReport, AdvisoryRequest, ContentSafety, Reference,
    Severity, SourceAdvisory, SourceMetadata,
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
    retry_after_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timeout_ms: Option<u128>,
}

type SourceResult = Result<Option<SourceReport>, SourceError>;

/// The record a finding cites. The API returns OSV records in full. Of another
/// publisher's record it does not send the credits, schema version or content
/// normalization, so those are unknown here, not empty.
struct SourceReport {
    id: String,
    aliases: Vec<String>,
    aliases_truncated: bool,
    url: String,
    summary: Option<String>,
    details: Option<String>,
    details_truncated: bool,
    published_at: Option<String>,
    modified_at: Option<String>,
    withdrawn_at: Option<String>,
    /// Upper-case state of a record that is no longer active.
    inactive: Option<String>,
    severity: Vec<Severity>,
    severity_truncated: bool,
    references: Vec<Reference>,
    references_truncated: bool,
    metadata: Option<SourceMetadata>,
    content_safety: Option<ContentSafety>,
    /// The publisher of a record that the API does not send in full, as text
    /// names it.
    partial: Option<String>,
}

impl From<SourceAdvisory> for SourceReport {
    fn from(s: SourceAdvisory) -> Self {
        Self {
            id: s.osv_id,
            aliases: s.aliases,
            aliases_truncated: false,
            url: s.source_url,
            summary: s.summary,
            details: s.details,
            details_truncated: false,
            published_at: s.published_at,
            modified_at: Some(s.modified_at),
            inactive: s.withdrawn_at.is_some().then(|| "WITHDRAWN".into()),
            withdrawn_at: s.withdrawn_at,
            severity: s.severity,
            severity_truncated: false,
            references: s.references,
            references_truncated: false,
            metadata: s.source_metadata,
            content_safety: Some(s.content_safety),
            partial: None,
        }
    }
}

const CVE_LIST: &str = "cve_list";
/// JSON keys of an OSV report that the API does not send for other publishers.
const PARTIAL_UNAVAILABLE: [&str; 5] = [
    "schemaVersion",
    "relatedIds",
    "upstreamIds",
    "credits",
    "contentSafety",
];

/// Which record of an advisory ID a finding cites. Findings of one report can
/// share an ID and cite different records.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Cited {
    Osv,
    CveList,
}

struct Entry {
    id: String,
    label: String,
    cited: Cited,
}

impl Cited {
    /// The CVE List only when a finding names no other source. The OSV record
    /// of the ID, if there is one, is then not the evidence of the finding and
    /// can contradict it, for example on severity.
    fn by(publications: &[VulnerabilityPublication]) -> Self {
        let only_cve_list = !publications.is_empty()
            && publications
                .iter()
                .all(|p| p.source.eq_ignore_ascii_case(CVE_LIST));
        if only_cve_list {
            Self::CveList
        } else {
            Self::Osv
        }
    }
}

/// The record of `id` in the combined advisory of a response, from `publisher`
/// if given. The text and dates are those of the representative record, so no
/// other record can be shown with them.
fn combined_report(
    id: &str,
    response: &AdvisoryReport,
    publisher: Option<&str>,
) -> Option<SourceReport> {
    let advisory = response.advisory_result.as_ref()?.advisory.as_ref()?;
    let record = advisory.advisory_publications.entries.iter().find(|p| {
        p.representative
            && p.original_id == id
            && publisher.is_none_or(|name| p.source_publisher == name)
    })?;
    Some(SourceReport {
        id: record.original_id.clone(),
        aliases: advisory.aliases.clone(),
        aliases_truncated: advisory.aliases_truncated,
        url: record.url.clone(),
        // The API repeats the text as the summary of a record without a title.
        summary: advisory
            .summary
            .clone()
            .filter(|summary| advisory.details.as_ref() != Some(summary)),
        details: advisory.details.clone(),
        details_truncated: advisory.details_truncated,
        published_at: advisory.published_at.clone(),
        modified_at: advisory.modified_at.clone(),
        withdrawn_at: None,
        inactive: (record.state != "active").then(|| record.state.to_ascii_uppercase()),
        severity: record
            .severity
            .iter()
            .map(|s| Severity {
                r#type: s.r#type.clone(),
                score: s.score.clone(),
                source: s.source.clone(),
            })
            .collect(),
        severity_truncated: record.severity_truncated,
        references: record.references.clone(),
        references_truncated: record.references_truncated,
        metadata: None,
        content_safety: None,
        partial: Some(match record.source_publisher.as_str() {
            // GitHub also publishes reviewed advisories, which these are not.
            "github_project" => "GitHub project".to_owned(),
            code => publisher_name(code).to_owned(),
        }),
    })
}

fn unavailable(code: &str, retryable: bool, retry_after_seconds: Option<u64>) -> SourceResult {
    if code == "NOT_FOUND" {
        return Ok(None);
    }
    Err(SourceError {
        code: code.into(),
        message: format!("Current source record unavailable ({code})."),
        retryable,
        retry_after_seconds,
        timeout_ms: None,
    })
}

/// The cited records of one ID, all from the same response.
fn source_results(
    id: &str,
    cited: &[Cited],
    response: Result<AdvisoryReport, AdvisoryError>,
) -> Result<Vec<SourceResult>, ToolError> {
    let fatal = |e| crate::error::source_transport(e, "Invalid advisory source response.");
    let failure = match response {
        Ok(mut report) => {
            return cited
                .iter()
                .map(|cited| {
                    let failed = report.diagnostics.iter().find(|d| d.section == "advisory");
                    let record = match cited {
                        Cited::CveList => combined_report(id, &report, Some(CVE_LIST)),
                        Cited::Osv => match report.advisory.take() {
                            Some(record) if record.osv_id == id => Some(record.into()),
                            // OSV has no record of this ID, only of an alias at
                            // most, so the finding rests on another original.
                            // After a failed read it can still rest on OSV.
                            _ if failed.is_none_or(|d| d.code == "NOT_FOUND") => {
                                combined_report(id, &report, None)
                            }
                            _ => None,
                        },
                    };
                    Ok(match (record, failed) {
                        (None, Some(d)) => unavailable(&d.code, d.retryable, None),
                        (record, _) => Ok(record),
                    })
                })
                .collect();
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
        // One unreadable record says nothing about the other findings.
        Err(AdvisoryError::Transport(ApiError::MalformedResponse)) => {
            unavailable("UPSTREAM_ERROR", false, None)
        }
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
    };
    Ok(cited
        .iter()
        .map(|_| match &failure {
            Err(error) => Err(error.clone()),
            Ok(_) => Ok(None),
        })
        .collect())
}

#[derive(Default)]
pub(super) struct Sources {
    direct: Vec<Entry>,
    bundled: Vec<Entry>,
    related: Vec<Entry>,
    /// The report has a related list, which can be empty.
    has_related: bool,
    reports: HashMap<(String, Cited), SourceResult>,
}

impl Sources {
    pub(super) async fn load(
        api: &impl AdvisoryApi,
        direct: &[VulnerabilityAdvisory],
        bundled: Vec<(&String, &[VulnerabilityPublication])>,
        related: Option<&RelatedAdvisories>,
    ) -> Result<Self, ToolError> {
        let mut sources = Self::default();
        for row in direct {
            let status = match row.assessment_status.as_str() {
                "affected" => "affects this version",
                "non_affecting" => "non-affecting",
                other => other,
            };
            sources.direct.push(Entry {
                id: row.osv_id.clone(),
                label: format!("{}; {status}", severity_label(row)),
                cited: Cited::by(&row.advisory_publications),
            });
        }
        for (id, publications) in bundled {
            sources.bundled.push(Entry {
                id: id.clone(),
                label: "Affects bundled components".into(),
                cited: Cited::by(publications),
            });
        }
        if let Some(related) = related {
            sources.has_related = true;
            for row in &related.entries {
                sources.related.push(Entry {
                    id: row.osv_id.clone(),
                    label: "Related; package applicability unproved".into(),
                    cited: Cited::by(&row.advisory_publications),
                });
            }
        }
        // Each ID is read once, whatever its findings cite.
        let mut seen = HashSet::new();
        let mut cited: HashMap<&str, Vec<Cited>> = HashMap::new();
        let mut requests = Vec::new();
        for entry in sources
            .direct
            .iter()
            .chain(&sources.bundled)
            .chain(&sources.related)
        {
            if !seen.insert((entry.id.as_str(), entry.cited)) {
                continue;
            }
            let records = cited.entry(&entry.id).or_default();
            if records.is_empty() {
                requests.push(AdvisoryRequest::source(&entry.id).map_err(|_| super::malformed())?);
            }
            records.push(entry.cited);
        }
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
                let records = &cited[id];
                let results = source_results(id, records, response)?;
                for (cited, result) in records.iter().zip(results) {
                    sources.reports.insert((id.to_owned(), *cited), result);
                }
            }
        }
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
        &self.reports[&(entry.id.clone(), entry.cited)]
    }

    fn source_json(&self, entry: &Entry) -> Value {
        let mut row = json!({"advisoryId":entry.id,"source":null});
        match self.report(entry) {
            Ok(Some(s)) => {
                let mut source = json!({
                    "osvId":s.id,"aliases":s.aliases,"sourceUrl":s.url,
                    "summary":s.summary,"details":s.details,"publishedAt":s.published_at,"modifiedAt":s.modified_at,
                    "withdrawnAt":s.withdrawn_at,"severity":s.severity,"references":s.references,
                });
                if let Some(safety) = &s.content_safety {
                    source["contentSafety"] = json!(safety);
                }
                if let Some(m) = &s.metadata {
                    source["schemaVersion"] = json!(m.schema_version);
                    source["relatedIds"] = json!(m.related_ids);
                    source["upstreamIds"] = json!(m.upstream_ids);
                    source["credits"] = json!(m.credits);
                }
                if s.partial.is_some() {
                    source["unavailableFields"] = json!(PARTIAL_UNAVAILABLE);
                }
                if s.withdrawn_at.is_none()
                    && let Some(state) = &s.inactive
                {
                    source["state"] = json!(state);
                }
                for (key, cut) in [
                    ("aliasesTruncated", s.aliases_truncated),
                    ("detailsTruncated", s.details_truncated),
                    ("severityTruncated", s.severity_truncated),
                    ("referencesTruncated", s.references_truncated),
                ] {
                    if cut {
                        source[key] = json!(true);
                    }
                }
                row["source"] = source;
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
        let partial: BTreeSet<_> = entries
            .iter()
            .filter_map(|e| self.report(e).as_ref().ok()?.as_ref()?.partial.as_deref())
            .collect();
        if !partial.is_empty() {
            let mut publishers = Vec::from_iter(partial);
            let last = publishers.pop().unwrap_or_default();
            let publishers = match publishers.as_slice() {
                [] => last.to_owned(),
                others => format!("{} and {last}", others.join(", ")),
            };
            sections.push(wrap_words(
                &format!("Related and upstream IDs and credits are not available for {publishers} records."),
                width,
                "",
                "  ",
            ));
        }
        for (i, entry) in entries.iter().enumerate() {
            let label = &entry.label;
            let report = self.report(entry);
            let source = report.as_ref().ok().and_then(Option::as_ref);
            let name = source.map_or(&entry.id, |s| &s.id);
            let inactive = source
                .and_then(|s| s.inactive.as_ref())
                .map(|state| format!(" [{state}]"))
                .unwrap_or_default();
            let mut lines = vec![wrap_words(
                &format!(
                    "[{}/{}] {name} | Assessment: {label}{inactive}",
                    i + 1,
                    entries.len()
                ),
                width,
                "",
                "  ",
            )];
            match report {
                Ok(Some(s)) => render(&mut lines, s, width),
                Ok(None) => lines.push("  Current source record unavailable.".into()),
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

fn render(lines: &mut Vec<String>, s: &SourceReport, width: usize) {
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
    if let Some(date) = &s.modified_at {
        add(&format!("Modified: {date}"));
    }
    if let Some(date) = &s.withdrawn_at {
        add(&format!("Withdrawn: {date}"));
    }
    if !s.aliases.is_empty() {
        add(&format!("Aliases: {}", s.aliases.join(", ")));
    }
    if s.aliases_truncated {
        add("The advisory has more aliases.");
    }
    if let Some(m) = &s.metadata {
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
        if s.details_truncated {
            lines.push("  The text continues in the source record.".into());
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
    if s.severity_truncated {
        lines.push("  The source record has more severity entries.".into());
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
    if s.references_truncated {
        lines.push("    The source record has more references.".into());
    }
    if let Some(safety) = &s.content_safety
        && (safety.filtered || !safety.modifications.is_empty())
    {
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
            let mut results = source_results(
                "fixture",
                &[Cited::Osv],
                Err(AdvisoryError::Transport(error)),
            )
            .unwrap();
            let Some(Err(error)) = results.pop() else {
                panic!("missing diagnostic");
            };
            let value = json!(error);
            assert_eq!(value["code"], "TIMEOUT");
            assert_eq!(value["retryable"], true);
            assert_eq!(value.get("timeoutMs").and_then(Value::as_u64), expected);
        }
    }
}

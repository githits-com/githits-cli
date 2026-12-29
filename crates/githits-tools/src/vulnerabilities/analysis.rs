//! Why the backend reached its conclusion on one finding. The backend decides
//! what the evidence means. This module chooses how much of that each view
//! shows, and names every source it repeats.
use super::malformed;
use super::text::plural;
use crate::ToolError;
use crate::format::{sanitize, wrap_terminal_prose};
use crate::publications::{is_publication_url, publisher, publisher_name};
use githits_api::{
    PackageFacetError, VulnerabilityChangeCheck, VulnerabilityClaim, VulnerabilityClaimConflict,
    VulnerabilityFindingAnalysis as Analysis, VulnerabilityPublication,
};
use serde_json::{Value, json};
use std::collections::HashSet;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

/// Mark the package findings whose analysis the backend could not read. The
/// error does not name them, so this is each one without an analysis.
pub(super) fn settle<'a>(
    findings: impl IntoIterator<Item = (&'a Option<Analysis>, &'a mut Option<PackageFacetError>)>,
    errors: &[PackageFacetError],
) -> Result<(), ToolError> {
    let failed = errors
        .iter()
        .find(|error| error.facet == "vulnerabilities.analysis");
    for (analysis, error) in findings {
        let Some(analysis) = analysis else {
            *error = failed.cloned();
            continue;
        };
        check(analysis)?;
    }
    Ok(())
}

/// Reject a conflict that names a claim the response does not have.
pub(super) fn check(analysis: &Analysis) -> Result<(), ToolError> {
    let ids: HashSet<_> = analysis.claims.iter().map(|claim| &claim.id).collect();
    let mut named = analysis.conflicts.iter().flat_map(|conflict| {
        conflict
            .claim_ids
            .iter()
            .chain(&conflict.decided_by_claim_id)
    });
    if named.all(|id| ids.contains(id)) {
        Ok(())
    } else {
        Err(malformed())
    }
}

pub(super) fn json(analysis: &Analysis, compact: bool) -> Value {
    let claim = |claim: &VulnerabilityClaim| {
        json!({
            "id": claim.id,
            "sourcePublisher": publisher(&claim.source_publisher),
            "sourceId": claim.source_id,
            "sourceUrl": claim.source_url,
            "origin": claim.origin.to_ascii_uppercase(),
            "kind": claim.kind.to_ascii_uppercase(),
            "statement": claim.statement,
            "versionRange": claim.version_range,
            "commitSha": claim.commit_sha,
            "commitUrl": claim.commit_url,
            "implies": claim.implies.to_ascii_uppercase(),
            "fixCheck": claim.fix_check.as_ref().map(|check| check.to_ascii_uppercase()),
            "containedInSource": claim.contained_in_source,
            "containedCommitSha": claim.contained_commit_sha,
            "containedCommitUrl": claim.contained_commit_url,
            "backportUrl": claim.backport_url,
        })
    };
    let conflicts: Vec<_> = analysis
        .conflicts
        .iter()
        .map(|conflict| {
            json!({
                "kind": conflict.kind.to_ascii_uppercase(),
                "decidedByClaimId": conflict.decided_by_claim_id,
                "reason": conflict.reason,
                "claims": claims_of(conflict, analysis).map(claim).collect::<Vec<_>>(),
            })
        })
        .collect();
    let checks: Vec<_> = analysis
        .open_checks
        .iter()
        .map(|check| {
            let sources = check.sources.as_ref().map(|sources| {
                sources
                    .iter()
                    .map(|source| {
                        json!({
                            "sourceId": source.source_id,
                            "sourcePublisher": publisher(&source.source_publisher),
                        })
                    })
                    .collect::<Vec<_>>()
            });
            json!({
                "code": check.code.to_ascii_uppercase(),
                "retryAt": check.retry_at,
                "sourceId": check.source_id,
                "sourcePublisher": publisher(&check.source_publisher),
                "referenceUrl": check.reference_url,
                "linkedCommitSha": check.linked_commit_sha,
                "sources": sources,
            })
        })
        .collect();
    let mut result = json!({
        "conclusion": analysis.conclusion.to_ascii_uppercase(),
        "reasonCode": analysis.reason_code.to_ascii_uppercase(),
        "reason": analysis.reason,
        "conflicts": conflicts,
        "openChecks": checks,
    });
    if compact {
        drop_empty(&mut result);
    } else {
        result["packageVersion"] = json!(analysis.package_version);
        result["sourceCommitSha"] = json!(analysis.source_commit_sha);
        result["sourceCommitUrl"] = json!(analysis.source_commit_url);
        result["claims"] = analysis.claims.iter().map(claim).collect();
    }
    result
}

pub(super) fn error_json(error: &PackageFacetError) -> Value {
    json!({
        "message": error.detail,
        "code": error.code.to_ascii_uppercase(),
        "retryable": error.retryable,
    })
}

/// Compact JSON leaves out null fields and empty lists.
fn drop_empty(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            fields.retain(|_, value| {
                !value.is_null() && !value.as_array().is_some_and(|items| items.is_empty())
            });
            fields.values_mut().for_each(drop_empty);
        }
        Value::Array(items) => items.iter_mut().for_each(drop_empty),
        _ => {}
    }
}

/// The claims of a conflict, in the order of the backend.
fn claims_of<'a>(
    conflict: &'a VulnerabilityClaimConflict,
    analysis: &'a Analysis,
) -> impl Iterator<Item = &'a VulnerabilityClaim> {
    conflict
        .claim_ids
        .iter()
        .filter_map(|id| analysis.claims.iter().find(|claim| claim.id == *id))
}

/// One labelled detail row. The items hang under it as a list.
struct Row {
    label: &'static str,
    text: String,
    urls: Vec<String>,
    items: Vec<(String, Vec<String>)>,
}

impl Row {
    fn new(label: &'static str, text: String) -> Self {
        Self {
            label,
            text,
            urls: Vec::new(),
            items: Vec::new(),
        }
    }
}

/// What a finding says about its own analysis.
#[derive(Clone, Copy)]
pub(super) struct Explained<'a> {
    pub analysis: Option<&'a Analysis>,
    /// The backend could not read the analysis.
    pub unavailable: bool,
    /// Their links are listed with the finding already.
    pub publications: &'a [VulnerabilityPublication],
}

impl Explained<'_> {
    /// Detail rows of the finding. `prefix` writes a label, and the text, links
    /// and items hang under the value column.
    pub fn lines(
        &self,
        verbose: bool,
        prefix: impl Fn(&str) -> String,
        width: usize,
    ) -> Vec<String> {
        let mut lines = Vec::new();
        for row in self.rows(verbose) {
            let head = prefix(row.label);
            let hang = " ".repeat(head.len());
            let own = width.saturating_sub(hang.len());
            let text = wrap_terminal_prose(&row.text, own);
            let mut text = text.lines();
            let first = text.next().unwrap_or_default();
            lines.push(format!("{head}{first}").trim_end().to_owned());
            lines.extend(text.map(|line| format!("{hang}{line}")));
            lines.extend(row.urls.iter().map(|url| format!("{hang}{url}")));
            for (text, urls) in row.items {
                for (at, line) in wrap_terminal_prose(&text, own.saturating_sub(2))
                    .lines()
                    .enumerate()
                {
                    let bullet = if at == 0 { "- " } else { "  " };
                    lines.push(format!("{hang}{bullet}{line}"));
                }
                lines.extend(urls.iter().map(|url| format!("{hang}  {url}")));
            }
        }
        lines
    }

    /// Compact text shows the analysis only where it changes what the reader
    /// does: a conclusion that the version ranges alone would not give, a
    /// contained fix, a conflict nobody settled, and open checks, which the
    /// backend limits to those that can change the result. Verbose text shows
    /// every reason that says more than the verdict, each conflict with its
    /// claims, and each open check.
    fn rows(&self, verbose: bool) -> Vec<Row> {
        let Some(analysis) = self.analysis else {
            // The verdict stands without its explanation.
            return if verbose && self.unavailable {
                let text = "Unavailable for this finding; read the report again later.";
                vec![Row::new("analysis", text.into())]
            } else {
                Vec::new()
            };
        };
        // These sentences only restate the verdict.
        let plain = matches!(
            analysis.reason_code.as_str(),
            "sources_agree" | "evidence_incomplete"
        );
        let reason = || Row::new("analysis", sentence(&analysis.reason));
        let mut rows = Vec::new();
        if verbose {
            let listed = self.publications.iter().map(|own| own.advisory_url.clone());
            let mut printed: HashSet<_> = listed.collect();
            if !plain {
                rows.push(reason());
            }
            for conflict in &analysis.conflicts {
                rows.push(verbose_conflict(conflict, analysis, &mut printed));
            }
            for check in &analysis.open_checks {
                rows.push(verbose_check(check, analysis, &mut printed));
            }
            return rows;
        }
        let unsettled = analysis
            .conflicts
            .iter()
            .any(|conflict| conflict.decided_by_claim_id.is_none());
        if unsettled
            || analysis.reason_code == "fix_commit_contained"
            || (analysis.conclusion != "affected" && !plain)
        {
            rows.push(reason());
            for conflict in &analysis.conflicts {
                rows.push(compact_conflict(conflict, analysis));
            }
        }
        if !analysis.open_checks.is_empty() {
            rows.push(Row::new("check", compact_checks(analysis)));
        }
        rows
    }
}

fn clean(value: &str) -> String {
    let words: Vec<_> = value.split_whitespace().collect();
    sanitize(&words.join(" ")).trim().to_owned()
}

fn short(sha: &str) -> String {
    clean(&sha.chars().take(8).collect::<String>())
}

fn sentence(value: &str) -> String {
    let text = clean(value);
    if text.is_empty() || text.ends_with(['.', '!', '?']) {
        text
    } else {
        format!("{text}.")
    }
}

fn capitalised(mut text: String) -> String {
    if let Some(first) = text.get_mut(..1) {
        first.make_ascii_uppercase();
    }
    text
}

/// What was inspected, such as `package version 7.5.1 at source commit 64728e88`.
fn subject(analysis: &Analysis) -> String {
    let version = analysis.package_version.as_ref().map_or_else(
        || "this package version".into(),
        |version| format!("package version {}", clean(version)),
    );
    match &analysis.source_commit_sha {
        Some(sha) => format!("{version} at source commit {}", short(sha)),
        None => version,
    }
}

/// The backend's statement, then what the check of its commit found.
fn claim_text(claim: &VulnerabilityClaim, analysis: &Analysis) -> String {
    let source = analysis.source_commit_sha.as_ref().map_or_else(
        || "the package version's source".into(),
        |sha| format!("source commit {}", short(sha)),
    );
    // An unverified check stays quiet: a fact is missing, not contradicted.
    let check = match claim.fix_check.as_deref() {
        Some("consistent") => Some("Consistent with the fix boundary".to_owned()),
        Some("ruled_out") => Some("Ruled out as the fix".to_owned()),
        _ => None,
    };
    let contained = claim.contained_in_source.map(|contained| {
        let picked = claim
            .contained_commit_sha
            .as_ref()
            .filter(|sha| Some(*sha) != claim.commit_sha.as_ref());
        match (contained, picked) {
            (true, Some(sha)) => format!("in {source} as cherry-pick {}", short(sha)),
            (true, None) => format!("in {source}"),
            (false, _) => format!("not in {source}"),
        }
    });
    let statement = sentence(&claim.statement);
    let facts: Vec<_> = check.into_iter().chain(contained).collect();
    if facts.is_empty() {
        statement
    } else {
        format!("{statement} {}.", capitalised(facts.join(", ")))
    }
}

/// Who says what. Compact text marks only a derived claim.
fn claim_head(claim: &VulnerabilityClaim, verbose: bool) -> String {
    let origin = match claim.origin.as_str() {
        "derived" => ", derived",
        "published" if verbose => ", published",
        _ => "",
    };
    let verdict = match claim.implies.as_str() {
        "affected" => " says affected",
        "non_affecting" => " says not affected",
        _ => "",
    };
    let publisher = publisher_name(&claim.source_publisher);
    format!("{} ({publisher}{origin}){verdict}", clean(&claim.source_id))
}

/// Whether `text` already says `phrase` as whole words.
fn repeats(text: &str, phrase: &str) -> bool {
    let phrase = clean(phrase);
    let said = phrase.trim_end_matches(['.', '!', '?']);
    let text = clean(text);
    let word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    said.is_empty()
        || text.match_indices(said).any(|(at, _)| {
            !word(text[..at].chars().next_back()) && !word(text[at + said.len()..].chars().next())
        })
}

/// How the conflict was handled, unless the reason of the finding says it.
fn decision(conflict: &VulnerabilityClaimConflict, analysis: &Analysis) -> String {
    let reason = if repeats(&analysis.reason, &conflict.reason) {
        String::new()
    } else {
        sentence(&conflict.reason)
    };
    match (&conflict.decided_by_claim_id, reason.is_empty()) {
        (Some(_), _) => reason,
        (None, true) => "Not settled.".into(),
        (None, false) => format!("Not settled. {reason}"),
    }
}

const DECIDED: &str = " [decided]";

/// Each source once with its verdict, then the decision. The reason of the
/// finding already says what the sources of a decided conflict claim.
fn compact_conflict(conflict: &VulnerabilityClaimConflict, analysis: &Analysis) -> Row {
    let decided = conflict.decided_by_claim_id.is_some();
    let mut sources = Vec::<(String, Vec<String>)>::new();
    for claim in claims_of(conflict, analysis) {
        let mut head = claim_head(claim, false);
        if conflict.decided_by_claim_id.as_ref() == Some(&claim.id) {
            head.push_str(DECIDED);
        }
        let at = sources.iter().position(|(known, _)| *known == head);
        let at = at.unwrap_or_else(|| {
            sources.push((head, Vec::new()));
            sources.len() - 1
        });
        let text = claim_text(claim, analysis);
        if !decided && !sources[at].1.contains(&text) {
            sources[at].1.push(text);
        }
    }
    let claims: Vec<_> = sources
        .into_iter()
        .map(|(head, said)| {
            if said.is_empty() {
                head
            } else {
                format!("{head}: {}", said.join(" "))
            }
        })
        .collect();
    let claims = if decided {
        format!("{}.", claims.join("; "))
    } else {
        claims.join(" ")
    };
    let text = format!("{claims} {}", decision(conflict, analysis));
    Row::new("conflict", text.trim_end().into())
}

/// A link that the finding has not printed.
fn link(url: Option<&String>, printed: &mut HashSet<String>) -> Option<String> {
    url.filter(|url| is_publication_url(url) && printed.insert((*url).clone()))
        .cloned()
}

fn verbose_conflict(
    conflict: &VulnerabilityClaimConflict,
    analysis: &Analysis,
    printed: &mut HashSet<String>,
) -> Row {
    let mut row = Row::new("conflict", decision(conflict, analysis));
    for claim in claims_of(conflict, analysis) {
        let decided = if conflict.decided_by_claim_id.as_ref() == Some(&claim.id) {
            DECIDED
        } else {
            ""
        };
        let text = format!(
            "{}: {}{decided}",
            claim_head(claim, true),
            claim_text(claim, analysis)
        );
        let urls = [
            claim.commit_url.as_ref(),
            claim.contained_commit_url.as_ref(),
            claim.backport_url.as_ref(),
            Some(&claim.source_url),
        ];
        let urls = urls.into_iter().filter_map(|url| link(url, printed));
        row.items.push((text, urls.collect()));
    }
    row
}

fn is_pending(check: &VulnerabilityChangeCheck) -> bool {
    check.retry_at.is_some()
        || matches!(
            check.code.as_str(),
            "source_changed" | "merge_pending" | "ancestry_pending" | "backport_pending"
        )
}

/// What a reader can check instead.
fn manual_action(code: &str) -> &'static str {
    match code {
        "release_commit_unknown" => "which commit the package version was built from",
        "repository_changed" => "the repository address and owner",
        "linked_change_unreadable" => "the linked pull request",
        "merge_unverified" => "the pull request's access, merge status and destination",
        "ancestry_unchecked" => "the linked commit against the source commit",
        "provider_unsupported" => "the linked commit against the source commit locally",
        "backport_unchecked" => "the maintenance history for a backport",
        "release_line_unknown" => "the release tag and the previous stable tag",
        "first_release" => "the release history",
        "history_timeout" | "backport_limit_reached" => "the release history for a backport",
        "ambiguous_match" => "the candidate changes in the release history",
        _ => "the linked change in the release history",
    }
}

/// When the last of the checks runs again.
fn latest<'a>(checks: impl Iterator<Item = &'a VulnerabilityChangeCheck>) -> String {
    checks
        .filter_map(|check| check.retry_at.as_deref())
        .max_by_key(|retry| OffsetDateTime::parse(retry, &Rfc3339).ok())
        .map_or_else(|| "the check finishes".into(), clean)
}

/// One open check, with every original that links the change.
fn verbose_check(
    check: &VulnerabilityChangeCheck,
    analysis: &Analysis,
    printed: &mut HashSet<String>,
) -> Row {
    let about = subject(analysis);
    let what = match (&check.linked_commit_sha, &check.reference_url) {
        (Some(sha), _) => format!("linked commit {}", short(sha)),
        (None, Some(url)) if is_pull_request(url) => "the linked pull request".into(),
        _ => "the linked change".into(),
    };
    // Two publishers can have the same advisory ID.
    let mut sources = Vec::new();
    for source in check.sources.iter().flatten() {
        let publisher = publisher_name(&source.source_publisher);
        let name = format!("{} ({publisher})", clean(&source.source_id));
        if !sources.contains(&name) {
            sources.push(name);
        }
    }
    let by = if sources.is_empty() {
        String::new()
    } else {
        let last = sources.pop().unwrap_or_default();
        let others = sources.join(", ");
        let and = if others.is_empty() { "" } else { " and " };
        format!(", cited by {others}{and}{last}")
    };
    let text = if check.code == "pull_not_merged" {
        let comma = if by.is_empty() { "" } else { "," };
        format!(
            "{}{by}{comma} was closed without merging. Look for the replacement change in the advisory's other references.",
            capitalised(what)
        )
    } else if is_pending(check) {
        let retry = latest(std::iter::once(check));
        format!("Still checking whether {about} contains {what}{by}. Read again after {retry}.")
    } else if check.code == "check_not_requested" {
        format!(
            "Not checked whether {about} contains {what}{by}. Request this package version on its own to start the check."
        )
    } else {
        let action = manual_action(&check.code);
        format!("Not verified whether {about} contains {what}{by}. Check {action}.")
    };
    let mut row = Row::new("check", text);
    row.urls.extend(link(check.reference_url.as_ref(), printed));
    row
}

fn is_pull_request(url: &str) -> bool {
    let numbered = |rest: &str| rest.starts_with(|c: char| c.is_ascii_digit());
    ["/pull/", "/pulls/"]
        .iter()
        .any(|part| url.split(part).skip(1).any(numbered))
}

/// What is unknown and what to do, per kind of open check. An unmerged pull
/// request is not a question of containment, so it is described on its own.
fn compact_checks(analysis: &Analysis) -> String {
    let (mut pending, mut unmerged, mut unrequested, mut manual) = (Vec::new(), 0, 0, 0);
    for check in &analysis.open_checks {
        match check.code.as_str() {
            _ if is_pending(check) => pending.push(check),
            "pull_not_merged" => unmerged += 1,
            "check_not_requested" => unrequested += 1,
            _ => manual += 1,
        }
    }
    let changes = |count: u64| match count {
        1 => "a linked change".into(),
        count => format!("{count} linked changes"),
    };
    let more = |count: u64, one: &str, many: &str| {
        let (noun, verb) = if count == 1 {
            ("change", one)
        } else {
            ("changes", many)
        };
        format!("{count} more linked {noun} {verb}")
    };
    let about = subject(analysis);
    let mut named = false;
    let mut parts = Vec::new();
    if !pending.is_empty() {
        named = true;
        parts.push(format!(
            "Still checking whether {about} contains {}. Read again after {}.",
            changes(pending.len() as u64),
            latest(pending.iter().copied())
        ));
    }
    if manual > 0 {
        parts.push(if named {
            format!("{} a manual check.", more(manual, "needs", "need"))
        } else {
            format!("Not verified whether {about} contains {}.", changes(manual))
        });
        named = true;
    }
    if unrequested > 0 {
        let what = if named {
            format!("{} not checked", more(unrequested, "was", "were"))
        } else {
            format!(
                "Not checked whether {about} contains {}",
                changes(unrequested)
            )
        };
        parts.push(format!(
            "{what}; request this package version on its own to start the check."
        ));
    }
    if unmerged > 0 {
        let what = match unmerged {
            1 => "A linked pull request".into(),
            count => format!("{count} linked pull requests"),
        };
        parts.push(format!(
            "{what} {} closed without merging and no replacement change has been found; the fix may have landed another way.",
            plural(unmerged, "was", "were")
        ));
    }
    if manual > 0 || unmerged > 0 {
        parts.push("Verbose output lists the checks.".into());
    }
    parts.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA: &str = "5330eb04bc43014f216e5c271b40d5c00d45224d";

    fn claim(id: &str, publisher: &str, implies: &str, more: Value) -> Value {
        let mut claim = json!({
            "id":id,"source_publisher":publisher,"source_id":"GHSA-1",
            "source_url":"https://e.test/GHSA-1","origin":"published","kind":"affected_versions",
            "statement":format!("Statement of {id}."),"implies":implies
        });
        for (key, value) in more.as_object().unwrap() {
            claim[key] = value.clone();
        }
        claim
    }

    fn analysis(reason_code: &str, decided: Option<&str>, checks: Value) -> Analysis {
        let picked = json!({
            "origin":"derived","kind":"fix_commit","fix_check":"consistent",
            "commit_sha":SHA,"commit_url":format!("https://e.test/commit/{SHA}"),
            "contained_in_source":true,"contained_commit_sha":"64728e88cb5805faa78264204d520eb741ce4b6f"
        });
        serde_json::from_value(json!({
            "package_version":"1.2","conclusion":"not_affected","reason_code":reason_code,
            "reason":"The source contains the fix.",
            "claims":[
                claim("a","osv","affected",json!({})),
                claim("b","github_project","non_affecting",picked),
                claim("c","cve_list","unknown",json!({})),
            ],
            "conflicts":[{
                "kind":"version_ranges_disagree","claim_ids":["a","b"],
                "decided_by_claim_id":decided,"reason":"Sources disagree on 1.2."
            }],
            "open_checks":checks
        }))
        .unwrap()
    }

    fn lines(analysis: &Analysis, verbose: bool) -> Vec<String> {
        let explained = Explained {
            analysis: Some(analysis),
            unavailable: false,
            publications: &[],
        };
        explained.lines(verbose, |label| format!("  {label:<9}"), 600)
    }

    #[test]
    fn compact_rows_name_each_source_and_leave_an_open_conflict_open() {
        assert_eq!(
            lines(
                &analysis("fix_commit_contained", Some("b"), json!([])),
                false
            ),
            [
                "  analysis The source contains the fix.",
                "  conflict GHSA-1 (OSV) says affected; GHSA-1 (GitHub, derived) says not affected [decided]. Sources disagree on 1.2.",
            ]
        );
        assert_eq!(
            lines(&analysis("sources_disagree", None, json!([])), false)[1],
            "  conflict GHSA-1 (OSV) says affected: Statement of a. GHSA-1 (GitHub, derived) says not affected: Statement of b. Consistent with the fix boundary, in the package version's source as cherry-pick 64728e88. Not settled. Sources disagree on 1.2."
        );
    }

    #[test]
    fn verbose_rows_give_every_claim_of_a_conflict_and_each_link_once() {
        assert_eq!(
            lines(
                &analysis("fix_commit_contained", Some("b"), json!([])),
                true
            ),
            [
                "  analysis The source contains the fix.",
                "  conflict Sources disagree on 1.2.",
                "           - GHSA-1 (OSV, published) says affected: Statement of a.",
                "             https://e.test/GHSA-1",
                "           - GHSA-1 (GitHub, derived) says not affected: Statement of b. Consistent with the fix boundary, in the package version's source as cherry-pick 64728e88. [decided]",
                "             https://e.test/commit/5330eb04bc43014f216e5c271b40d5c00d45224d",
            ]
        );
    }

    #[test]
    fn open_checks_are_counted_in_compact_text_and_listed_in_verbose_text() {
        let check = |code: &str, retry: Value| {
            json!({
                "code":code,"retry_at":retry,"source_id":"GHSA-1","source_publisher":"osv",
                "linked_commit_sha":SHA,
                "sources":[
                    {"source_id":"GHSA-1","source_publisher":"osv"},
                    {"source_id":"GHSA-1","source_publisher":"github_project"},
                ]
            })
        };
        let checks = json!([
            check("ancestry_pending", json!("2026-12-30T10:00:00Z")),
            check("backport_unchecked", json!(null)),
            check("check_not_requested", json!(null)),
            check("pull_not_merged", json!(null)),
        ]);
        let own = analysis("evidence_incomplete", Some("b"), checks);
        assert_eq!(
            lines(&own, false).last().unwrap(),
            "  check    Still checking whether package version 1.2 contains a linked change. Read again after 2026-12-30T10:00:00Z. 1 more linked change needs a manual check. 1 more linked change was not checked; request this package version on its own to start the check. A linked pull request was closed without merging and no replacement change has been found; the fix may have landed another way. Verbose output lists the checks."
        );
        let verbose = lines(&own, true);
        let checks: Vec<_> = verbose
            .iter()
            .filter(|line| line.starts_with("  check"))
            .collect();
        assert_eq!(checks.len(), 4);
        for (line, words) in checks.iter().zip([
            "Read again after 2026-12-30T10:00:00Z.",
            "Check the maintenance history for a backport.",
            "Request this package version on its own",
            "was closed without merging.",
        ]) {
            assert!(line.contains(words), "{line}");
            assert_eq!(
                line.matches("cited by GHSA-1 (OSV) and GHSA-1 (GitHub)")
                    .count(),
                1,
                "{line}"
            );
        }
    }

    #[test]
    fn compact_json_leaves_out_empty_fields_and_unnamed_claims() {
        let own = analysis("sources_disagree", None, json!([]));
        let compact = json(&own, true);
        assert!(compact.get("claims").is_none() && compact.get("openChecks").is_none());
        assert!(compact["conflicts"][0].get("decidedByClaimId").is_none());
        assert_eq!(
            compact["conflicts"][0]["claims"].as_array().unwrap().len(),
            2
        );
        let full = json(&own, false);
        assert_eq!(full["claims"].as_array().unwrap().len(), 3);
        assert_eq!(full["openChecks"], json!([]));
        assert_eq!(full["conflicts"][0]["decidedByClaimId"], json!(null));
    }
}

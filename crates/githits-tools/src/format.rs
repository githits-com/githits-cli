mod license;
pub(crate) mod lifecycle;
mod overview;
mod security;
pub(crate) mod source;
mod text;

pub use text::{TextOptions, format_text, is_labelled_url, sanitize, wrap_terminal_prose};
pub(crate) use text::{compact_number, wrap, wrap_words};

use crate::{Format, PackageResult, ToolError};
use githits_api::{Changelog, LifecycleFinding, LifecycleWarning, Url};
use serde_json::{Value, json};
use std::{borrow::Cow, fmt::Write as _};
use time::format_description::well_known::Rfc3339;
use time::macros::format_description;
use time::{Date, OffsetDateTime, UtcOffset};

/// Match JavaScript integer spelling without rounding fractional scores.
pub(crate) fn json_score(value: f64) -> Value {
    // Only convert integers that are safe in both Rust and JavaScript.
    if value.fract() == 0.0 && value.abs() < 2_f64.powi(53) {
        json!(value as i64)
    } else {
        json!(value)
    }
}

/// Fit a plain, single-line label into terminal cells without cutting a grapheme.
pub fn truncate_terminal_label(label: &str, width: usize) -> String {
    use unicode_segmentation::UnicodeSegmentation;
    use unicode_width::UnicodeWidthStr;

    if width == 0 {
        return String::new();
    }
    if label.width() <= width {
        return label.to_owned();
    }
    let dots = &"..."[..width.min(3)];
    let mut remaining = width - dots.len();
    let mut prefix = String::new();
    for grapheme in label.graphemes(true) {
        let Some(rest) = remaining.checked_sub(grapheme.width()) else {
            break;
        };
        remaining = rest;
        prefix.push_str(grapheme);
    }
    prefix.push_str(dots);
    prefix
}

/// Render the single-target result envelope or an error that applies to the whole call.
pub fn format_pkg_info_json(target: &str, result: Result<&PackageResult, &ToolError>) -> Value {
    if let Err(error) = result
        && !error.is_lookup_error()
    {
        return json!(error);
    }
    json!({"results": [pkg_info_item(target, result)]})
}

fn pkg_info_item(target: &str, result: Result<&PackageResult, &ToolError>) -> Value {
    match result {
        Ok(report) => json!({"target": target, "info": format_json(report)}),
        Err(error) => {
            let mut item = json!(error);
            item.as_object_mut()
                .expect("tool error serializes as an object")
                .shift_insert(0, "target".into(), json!(target));
            item
        }
    }
}

/// Render ordered batch items. The host handles failures that apply to the whole call.
pub fn format_pkg_info_batch(
    items: &[(&str, Result<PackageResult, ToolError>)],
    format: Format,
    options: TextOptions,
) -> String {
    if format == Format::Json {
        let results: Vec<_> = items
            .iter()
            .map(|(target, result)| pkg_info_item(target, result.as_ref()))
            .collect();
        return json!({"results": results}).to_string();
    }

    let resolved = items.iter().filter(|(_, result)| result.is_ok()).count();
    let mut sections = vec![format!("Package info: {resolved}/{} resolved", items.len())];
    for (index, (target, result)) in items.iter().enumerate() {
        let position = index + 1;
        sections.push(match result {
            Ok(report) => text::format_package_text(report, options, Some(position))
                .trim_end()
                .to_owned(),
            Err(error) => format!(
                "[{position}] {}\n{}",
                sanitize(target),
                error.text(options.width, None),
            ),
        });
    }
    sections.join("\n\n")
}

/// Project the public API report onto the JSON overview inside a successful result.
pub fn format_json(result: &PackageResult) -> Value {
    let report = &result.report;
    let package = &report.package;
    let release = &report.selected_version;
    let explicit = release.requested_version.is_some();
    let recent = overview::advisories(report);
    let mut vulnerabilities = report
        .security
        .as_ref()
        .map(|security| overview::assessment_json(security, release, result.verbose));
    if !explicit
        && !recent.is_empty()
        && let Some(data) = &mut vulnerabilities
    {
        data["recent"] = json!(recent);
    }
    let advisory_history = report.advisory_history.as_ref().map(|history| {
        without_nulls(
            json!({"total": history.total, "recent": (!recent.is_empty()).then_some(recent)}),
        )
    });
    let downloads = package.downloads.as_ref().and_then(|data| {
        nonempty_object(json!({
            "lastMonth": data.last_month,
            "total": data.total,
            "refreshedAt": date(data.refreshed_at.as_deref()),
        }))
    });
    let github = package.github_repository.as_ref().and_then(|data| {
        nonempty_object(json!({
            "stars": data.stars,
            "forks": data.forks,
            "openIssues": data.open_issues,
            "archived": data.archived,
            "language": data.language.as_deref().filter(|value| !value.is_empty()),
            "topics": data.topics.as_ref().filter(|topics| !topics.is_empty()),
            "lastPushedAt": date(data.pushed_at.as_deref()),
            "observedAt": data.observed_at,
            "availability": data.availability.as_ref().map(|value| value.to_ascii_uppercase()),
            "availabilityCheckedAt": data.availability_checked_at,
        }))
    });
    let changelog = release
        .changelog
        .as_ref()
        .filter(|_| explicit)
        .map(|notes| {
            json!({
                "hasChangelog": notes.has_changelog,
                "entry": changelog_entry(notes, &release.resolved_version)
            })
        });
    let lifecycle = lifecycle_json(release.lifecycle.as_ref(), result.verbose);

    let mut data = without_nulls(json!({
        "registry": package.registry,
        "name": package.name,
        "requestedVersion": release.requested_version,
        "version": release.resolved_version,
        "latestVersion": package.latest_version,
        "latestVersionPublishedAt": date(package.latest_version_published_at.as_deref()),
        "versionCount": package.version_count,
        "description": package.description,
        "license": overview::license(release),
        "licenseInfo": release.license_info.as_ref().map(license::project),
        "recentChanges": overview::changes(release),
        "homepage": package.homepage,
        "repository": package.repository_url,
        "registryRepository": release.registry_repository,
        "registryLatestDifference": release.registry_latest_difference.as_ref().map(|diff| json!({
            "version": diff.version, "reason": diff.reason.to_ascii_uppercase(),
        })),
        "publishedAt": date(release.published_at.as_deref()),
        "downloads": downloads,
        "github": github,
        "advisoryHistory": advisory_history,
        "vulnerabilities": vulnerabilities,
        "lifecycle": lifecycle,
        "selectedChangelog": changelog,
    }));
    for failure in &report.facet_errors {
        let field = match failure.facet.as_str() {
            "package.github_repository" => "githubError",
            "selected_version.registry_repository" => "provenanceError",
            "security" => "securityError",
            "advisory_history" => "advisoryHistoryError",
            "selected_version.changelog" | "selected_version.recent_changelogs" => "changelogError",
            other => other,
        };
        let error = without_nulls(
            json!({"code":failure.code,"message":failure.detail,"retryable":failure.retryable}),
        );
        if field == failure.facet {
            data["facetErrors"][field] = error;
        } else {
            data[field] = error;
        }
    }
    data
}

pub(crate) fn lifecycle_json(raw: Option<&githits_api::Lifecycle>, verbose: bool) -> Option<Value> {
    let data = raw?;
    if data.upstream_support.is_none() && !lifecycle::has_notice(data) {
        return None;
    }
    let findings = data
        .findings
        .iter()
        .map(|finding| finding_json(finding, verbose))
        .collect::<Vec<_>>();
    let warnings = data
        .retained_warnings
        .iter()
        .map(|warning| warning_json(warning, verbose))
        .collect::<Vec<_>>();
    nonempty_object(json!({
        "upstreamSupport": data.upstream_support.as_ref().map(|support|lifecycle::support_json(support,verbose)),
        "findings": (!findings.is_empty()).then_some(findings),
        "retainedWarnings": (!warnings.is_empty()).then_some(warnings),
        "contentSafety": data.content_safety.filtered.then(|| json!({"filtered": true})),
    }))
}

fn finding_json(finding: &LifecycleFinding, verbose: bool) -> Value {
    let (reason, truncated) = publisher_reason(finding.reason.as_deref(), verbose);
    let replacement = publisher_replacement(reason.as_deref(), finding.replacement.as_deref());
    without_nulls(json!({
        "kind": finding.kind.to_ascii_uppercase(),
        "scope": (finding.scope != "release").then(|| finding.scope.to_ascii_uppercase()),
        "reason": reason,
        "reasonTruncated": truncated.then_some(true),
        "replacement": replacement,
        "source": (verbose && !finding.source.is_empty()).then_some(&finding.source),
        "sourceVersion": finding.source_version.as_deref().filter(|value| verbose && !value.is_empty()),
        "observedAt": finding.observed_at.as_deref().filter(|value| verbose && !value.is_empty()),
        "reasonCodes": (verbose && !finding.reason_codes.is_empty()).then_some(&finding.reason_codes),
    }))
}

fn warning_json(warning: &LifecycleWarning, verbose: bool) -> Value {
    let (reason, truncated) = publisher_reason(warning.reason.as_deref(), verbose);
    without_nulls(json!({
        "classification": warning.classification.to_ascii_uppercase(),
        "reason": reason,
        "reasonTruncated": truncated.then_some(true),
    }))
}

fn changelog_entry(notes: &Changelog, resolved_version: &str) -> Value {
    without_nulls(json!({
        "version": resolved_version,
        "date": date(notes.entry.published_at.as_deref()),
        "summary": changelog_summary(notes.entry.body.as_deref())
    }))
}

fn without_nulls(mut object: Value) -> Value {
    object
        .as_object_mut()
        .expect("formatter builds an object")
        .retain(|_, value| !value.is_null());
    object
}

fn nonempty_object(object: Value) -> Option<Value> {
    let object = without_nulls(object);
    (!object.as_object()?.is_empty()).then_some(object)
}

fn timestamp(value: Option<&str>) -> Option<OffsetDateTime> {
    let value = value?;
    if let Ok(timestamp) = OffsetDateTime::parse(value, &Rfc3339) {
        return Some(timestamp.to_offset(UtcOffset::UTC));
    }
    Some(
        Date::parse(value, format_description!("[year]-[month]-[day]"))
            .ok()?
            .midnight()
            .assume_utc(),
    )
}

pub(crate) fn date(value: Option<&str>) -> Option<String> {
    Some(timestamp(value)?.date().to_string())
}

fn changelog_summary(body: Option<&str>) -> Option<String> {
    let first = body?
        .lines()
        .map(str::trim)
        .map(|line| {
            let suffix = line.trim_start_matches('#');
            let heading = (1..=6).contains(&(line.len() - suffix.len()));
            if heading && suffix.starts_with(char::is_whitespace) {
                suffix.trim_start()
            } else {
                line
            }
        })
        .find(|line| !line.is_empty())?;
    // The existing summary limit is expressed in UTF-16 code units.
    if first.encode_utf16().count() > 120 {
        let mut length = 0;
        let shortened: String = first
            .chars()
            .take_while(|character| {
                length += character.len_utf16();
                length <= 117
            })
            .collect();
        return Some(format!("{}...", shortened.trim_end()));
    }
    Some(first.into())
}

fn publisher_reason(reason: Option<&str>, verbose: bool) -> (Option<Cow<'_, str>>, bool) {
    let Some(reason) = reason.filter(|reason| !reason.trim().is_empty()) else {
        return (None, false);
    };
    if verbose {
        return (Some(Cow::Borrowed(reason)), false);
    }
    let normalized = reason.split_whitespace().collect::<Vec<_>>().join(" ");
    match shorten_reason(&normalized) {
        Some(shortened) => (Some(shortened.into()), true),
        None => (Some(normalized.into()), false),
    }
}

/// Compact output keeps a publisher reason of up to about four wrapped lines
/// whole. Most registry deprecation reasons are shorter; npm's longest common
/// ones (tar, glob) are about 240 characters.
const FULL_REASON_LIMIT: usize = 320;
/// A longer reason is cut to about three lines, so the cut always saves more
/// than the pointer to verbose output costs.
const CUT_REASON_LIMIT: usize = 240;

/// Cuts a long reason at its last sentence end within `CUT_REASON_LIMIT`, or
/// else at its last word boundary with `...`. `None` when the reason is short
/// enough or has no boundary to cut at.
fn shorten_reason(normalized: &str) -> Option<String> {
    let characters: Vec<char> = normalized.chars().collect();
    if characters.len() <= FULL_REASON_LIMIT {
        return None;
    }
    // A boundary is a space; the character before it may end a sentence.
    let boundaries = (1..=CUT_REASON_LIMIT).filter(|&index| characters.get(index) == Some(&' '));
    let (mut sentence, mut word) = (None, None);
    for index in boundaries {
        word = Some(index);
        if ends_sentence(&characters[..index]) {
            sentence = Some(index);
        }
    }
    if let Some(end) = sentence {
        return Some(characters[..end].iter().collect());
    }
    let head: String = characters[..word?].iter().collect();
    let head = head.trim_end_matches([' ', ',', ';', ':', '-']);
    Some(format!("{head}..."))
}

/// Abbreviations whose final period does not end a sentence.
const ABBREVIATIONS: [&str; 5] = ["e.g.", "i.e.", "etc.", "vs.", "cf."];

/// Whether `head`, the text before a space, ends a sentence.
fn ends_sentence(head: &[char]) -> bool {
    if !matches!(head.last(), Some('.' | '!' | '?')) {
        return false;
    }
    let start = head
        .iter()
        .rposition(|&c| c == ' ')
        .map_or(0, |space| space + 1);
    let word: String = head[start..]
        .iter()
        .skip_while(|c| !c.is_alphabetic())
        .flat_map(|c| c.to_lowercase())
        .collect();
    !ABBREVIATIONS.contains(&word.as_str())
}

fn publisher_replacement<'a>(
    reason: Option<&str>,
    replacement: Option<&'a str>,
) -> Option<&'a str> {
    let replacement = replacement?.trim();
    let package_char =
        |character: char| character.is_alphanumeric() || "@._/~+-".contains(character);
    if replacement.is_empty() {
        return None;
    }
    let reason = reason.unwrap_or_default();
    let already_mentioned = reason.match_indices(replacement).any(|(start, _)| {
        let before = reason[..start].chars().next_back();
        let after = &reason[start + replacement.len()..];
        before.is_none_or(|character| !package_char(character))
            && (after
                .chars()
                .next()
                .is_none_or(|character| !package_char(character))
                || after
                    .strip_prefix('.')
                    .is_some_and(|suffix| suffix.chars().next().is_none_or(char::is_whitespace)))
    });
    (!already_mentioned).then_some(replacement)
}

pub(crate) fn repository_name(repo: &str) -> String {
    Url::parse(repo)
        .ok()
        .and_then(|url| {
            if url.query().is_some()
                || url.fragment().is_some()
                || url.port().is_some()
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return None;
            }
            let path = url.path().strip_prefix('/')?.trim_end_matches('/');
            let segments = path.split('/').count();
            let prefix = match (url.host_str()?, url.scheme(), segments) {
                ("github.com", "https" | "http", 2) => "github",
                ("gitlab.com", "https", 2..) if !path.contains("/-/") => "gitlab",
                ("codeberg.org", "https", 2) => "codeberg",
                ("git.launchpad.net" | "code.launchpad.net", "https", 3 | 4 | 6)
                    if path.starts_with('~') && !path.ends_with(".git") =>
                {
                    "launchpad"
                }
                _ if url.scheme() == "https" => return Some(repo.replace('@', "%40")),
                _ => return None,
            };
            Some(format!("{prefix}:{}", path.replace('@', "%40")))
        })
        .unwrap_or_else(|| repo.into())
}

/// Escape controls and backslashes while keeping ordinary path text literal.
pub(crate) fn escape_line_value(value: &str) -> String {
    let mut out = String::new();
    for character in value.chars() {
        match character {
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}' => {
                write!(out, "\\u{:04x}", character as u32).unwrap();
            }
            _ => out.push(character),
        }
    }
    out
}

/// JSON operands must retain DEL and C1 characters through terminal sanitization.
pub(crate) fn quote_operand(value: &str) -> String {
    format!("\"{}\"", escape_line_value(value).replace('"', "\\\""))
}

pub(crate) fn shell_control(character: char) -> bool {
    matches!(character, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}')
}

pub fn quote_cli_arg(argument: &str) -> String {
    if !argument.is_empty()
        && argument
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_:@%+=,./-".contains(&byte))
    {
        argument.to_owned()
    } else {
        shell_quote(argument)
    }
}

pub fn shell_quote(value: &str) -> String {
    if !value.chars().any(shell_control) {
        return format!("'{}'", value.replace('\'', "'\"'\"'"));
    }
    let mut quoted = String::from("$'");
    for character in value.chars() {
        if shell_control(character) {
            for byte in character.encode_utf8(&mut [0; 4]).as_bytes() {
                write!(quoted, "\\x{byte:02x}").unwrap();
            }
        } else {
            if matches!(character, '\\' | '\'') {
                quoted.push('\\');
            }
            quoted.push(character);
        }
    }
    quoted.push('\'');
    quoted
}

#[test]
fn json_scores_use_integer_spelling_only_for_safe_whole_numbers() {
    assert_eq!(json_score(0.92), json!(0.92));
    assert_eq!(
        json_score(9_007_199_254_740_991.0),
        json!(9_007_199_254_740_991_i64)
    );
    assert_eq!(json_score(-11.0), json!(-11));
    assert!(json_score(9_007_199_254_740_992.0).is_f64());
}

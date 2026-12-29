use super::{changelog_summary, date, publisher_reason, publisher_replacement, timestamp};
use crate::PackageResult;
use githits_api::{Lifecycle, PackageInfo};
use regex::Regex;
use std::borrow::Cow;
use std::sync::LazyLock;
use std::time::SystemTime;
use time::OffsetDateTime;
use time::macros::format_description;
use unicode_width::UnicodeWidthStr;

#[derive(Clone, Copy)]
pub struct TextOptions {
    pub width: usize,
    pub color: bool,
    /// Set only when the host can open a single-release advisory report.
    pub vulnerability_syntax: Option<crate::VulnerabilitySyntax>,
    pub now: SystemTime,
    /// Syntax for license file actions and full publisher statement hints.
    pub read_syntax: crate::ReadSyntax,
    /// Host-formatted command for a release with unresolved advisories.
    pub unresolved_advisory_action: Option<fn(&str) -> String>,
}

impl Default for TextOptions {
    fn default() -> Self {
        Self {
            width: 80,
            color: false,
            vulnerability_syntax: None,
            now: SystemTime::now(),
            read_syntax: crate::ReadSyntax::Cli,
            unresolved_advisory_action: None,
        }
    }
}

/// Render the CLI text, including its terminating newline.
pub fn format_text(result: &PackageResult, options: TextOptions) -> String {
    format_package_text(result, options, None)
}

pub(super) fn format_package_text(
    result: &PackageResult,
    options: TextOptions,
    position: Option<usize>,
) -> String {
    let report = &result.report;
    let package = &report.package;
    let release = &report.selected_version;
    let width = if options.width == 0 {
        80
    } else {
        options.width.min(80)
    };
    let color = |text: &str, code: &str| {
        let safe = sanitize(text);
        if options.color {
            format!("\x1b[{code}m{safe}\x1b[0m")
        } else {
            safe
        }
    };

    let identity =
        position.map(|position| format!("[{position}] {}:{}", package.registry, package.name));
    let name = color(identity.as_deref().unwrap_or(&package.name), "1");
    let version = sanitize(&release.resolved_version);
    let mut header = format!("{name} @ {version}");
    let compact_selected_batch =
        position.is_some() && release.requested_version.is_some() && !result.verbose;
    if !compact_selected_batch
        && let Some(license) = super::overview::license(release).filter(|value| !value.is_empty())
    {
        header.push_str(&format!(" | {}", sanitize(license)));
    }
    let mut sections = vec![header];
    if let Some(difference) = &release.registry_latest_difference {
        let reason = match difference.reason.as_str() {
            "deprecated" => "is deprecated",
            "retracted" => "is retracted",
            "yanked" => "is yanked",
            "no_files" => "has no files",
            "unlisted" => "is unlisted",
            "prerelease_excluded" => "is a prerelease",
            "not_in_catalog" => "is missing from the release catalog",
            "native_ordering" => "is lower in the registry's release ordering",
            other => other,
        };
        let latest = &difference.version;
        let mut line = format!("latest {latest} {reason}");
        if latest == &release.resolved_version {
            line.push_str("; no default release");
            if difference.reason == "prerelease_excluded" {
                line.push_str("; installing it requires an explicit version");
            }
        } else {
            line.push_str(&format!("; showing {version}"));
            if package.registry == "npm" && difference.reason == "deprecated" {
                line.push_str(" (what npm installs)");
            }
        }
        sections.push(wrap(&line, width, true));
    }
    let has_support = release
        .lifecycle
        .as_ref()
        .is_some_and(|l| l.upstream_support.is_some());
    let mut notice = super::lifecycle::release_sections(
        release.lifecycle.as_ref(),
        &release.resolved_version,
        width,
        result.verbose,
        true,
        match options.read_syntax {
            crate::ReadSyntax::Cli => "--verbose",
            crate::ReadSyntax::Mcp => "verbose=true",
        },
    );
    if has_support {
        sections.append(&mut notice);
    }
    if let Some(description) = package
        .description
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        sections.push(wrap(description, width, true));
    }

    let mut fields = Vec::new();
    if let Some(requested) = &release.requested_version
        && requested != &release.resolved_version
    {
        fields.push(("Requested", requested.clone()));
    }
    if (position.is_some() || release.requested_version.is_some())
        && let Some(latest) = &package.latest_version
    {
        let latest = if position.is_none() && release.is_latest {
            "This release"
        } else {
            latest
        };
        fields.push(("Registry latest", latest.into()));
    }
    if release.requested_version.is_some()
        && (compact_selected_batch || super::overview::license(release).is_none())
        && let Some(value) = release
            .license_info
            .as_ref()
            .and_then(|info| info.display_value.as_deref())
            .filter(|v| !v.is_empty())
    {
        fields.push(("License context", sanitize(value)));
    }
    let mut popularity = Vec::new();
    if let Some(github) = &package.github_repository {
        if github.archived == Some(true) {
            popularity.push("[ARCHIVED]".into());
        }
        for (count, label) in [
            (github.stars, "stars"),
            (github.forks, "forks"),
            (github.open_issues, "issues"),
        ] {
            if let Some(count) = count {
                popularity.push(format!("{} {label}", compact_number(count)));
            }
        }
    }
    let popularity = popularity.join(", ");
    if let Some(repository) = package
        .repository_url
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        let mut repository = color(repository, "36");
        if !popularity.is_empty() {
            repository.push_str(&format!(" ({popularity})"));
        }
        fields.push(("Repository", repository));
    } else if !popularity.is_empty() {
        fields.push(("GitHub", popularity));
    }
    if let Some(registry) = &release.registry_repository {
        fields.push((
            "Package registry",
            format!(
                "{} ({})",
                sanitize(&registry.name),
                color(&registry.url, "36")
            ),
        ));
    }
    if let Some(homepage) = package
        .homepage
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        fields.push(("Homepage", color(homepage, "36")));
    }
    if let Some(published) = relative_date(release.published_at.as_deref(), options.now.into()) {
        fields.push(("Published", published));
    }
    if result.verbose
        && let Some(count) = package.version_count
    {
        fields.push(("Versions", format!("{} published", compact_number(count))));
    }
    if let Some(downloads) = &package.downloads {
        let count = downloads
            .last_month
            .map(|count| (count, "/ month"))
            .or_else(|| downloads.total.map(|count| (count, "total")));
        if let Some((count, unit)) = count {
            let mut value = format!("{} {unit}", compact_number(count));
            if result.verbose
                && let Some(refreshed) = date(downloads.refreshed_at.as_deref())
            {
                value.push_str(&format!("; refreshed {refreshed}"));
            }
            fields.push(("Downloads", value));
        }
    }
    fields.push((
        "Vulnerabilities",
        vulnerability_status(report, options.vulnerability_syntax),
    ));

    let label_width = fields
        .iter()
        .map(|(label, _)| label.len())
        .max()
        .unwrap_or(10);
    let indent = " ".repeat(label_width + 2);
    let value_width = width.saturating_sub(indent.len()).max(1);
    let lines = fields
        .into_iter()
        .map(|(label, value)| {
            let value = match label {
                "Requested" | "Registry latest" | "License context" | "Vulnerabilities" => value
                    .lines()
                    .map(|line| {
                        // A command pastes as one line.
                        if line.starts_with(FINDINGS_LABEL) {
                            sanitize(line)
                        } else {
                            wrap(line, value_width, true)
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
                    .replace('\n', &format!("\n{indent}")),
                _ => value,
            };
            format!("{label:label_width$}  {value}")
        })
        .collect::<Vec<_>>();
    sections.push(lines.join("\n"));

    let mut coverage =
        advisory_coverage(report, result.verbose, width, options.vulnerability_syntax);
    if let Some(action) = options.unresolved_advisory_action
        && crate::vulnerabilities::supports_registry(&package.registry)
        && report
            .security
            .as_ref()
            .is_some_and(|security| security.unknown_vulnerability_count > 0)
    {
        let target = sanitize(&format!(
            "{}:{}@{}",
            package.registry, package.name, release.resolved_version
        ));
        coverage.push(format!(
            "Inspect unresolved advisories: {}",
            sanitize(&action(&target))
        ));
    }

    if !coverage.is_empty() {
        sections.push(coverage.join("\n"));
    }
    if !has_support {
        sections.extend(notice);
    }
    let mut throttled = Vec::new();
    let mut retryable = false;
    let mut retry_guidance = false;
    for failure in &report.facet_errors {
        retryable |= failure.retryable == Some(true);
        let label = match failure.facet.as_str() {
            "package.github_repository" => "GitHub metadata",
            "selected_version.registry_repository" => "Registry provenance",
            "security" => "Selected-release vulnerability assessment",
            "advisory_history" => "Native advisory history",
            "selected_version.changelog" => "Selected-release changelog",
            "selected_version.recent_changelogs" => "Recent changelogs",
            other => other,
        };
        if failure.code == "RATE_LIMITED" {
            throttled.push(label);
        } else {
            retry_guidance |= crate::has_retry_guidance(&failure.detail);
            sections.push(wrap(
                &format!("{label} ({}): {}", failure.code, failure.detail),
                width,
                false,
            ));
        }
    }
    if !throttled.is_empty() {
        sections.push(wrap(
            &format!(
                "{} temporarily unavailable (RATE_LIMITED).",
                throttled.join(", ")
            ),
            width,
            false,
        ));
    }
    if retryable && !retry_guidance {
        sections.push("Try again.".into());
    }
    if result.verbose {
        if let Some(info) = &release.license_info {
            sections.push(super::license::text(info, width, options.read_syntax));
        }
        if let Some(github) = &package.github_repository {
            let mut fields = Vec::new();
            if let Some(language) = github.language.as_deref().filter(|value| !value.is_empty()) {
                fields.push(("Language", sanitize(language)));
            }
            if let Some(last_pushed) = date(github.pushed_at.as_deref()) {
                fields.push(("Last pushed", last_pushed));
            }
            if let Some(topics) = github.topics.as_ref().filter(|topics| !topics.is_empty()) {
                fields.push(("Topics", sanitize(&topics.join(", "))));
            }
            if !fields.is_empty() {
                let padding = fields
                    .iter()
                    .map(|(label, _)| label.len())
                    .max()
                    .unwrap_or(10)
                    .max(10);
                let mut lines = vec![color("GitHub", "1;36")];
                lines.extend(
                    fields
                        .into_iter()
                        .map(|(label, value)| format!("  {label:padding$}  {value}")),
                );
                sections.push(lines.join("\n"));
            }
        }
        sections.extend(super::overview::history_text(report, width, |title| {
            color(title, "1;36")
        }));
        if let Some(notes) = release
            .changelog
            .as_ref()
            .filter(|_| release.requested_version.is_some())
        {
            let heading = color("Selected-release changelog", "1;36");
            let line = if notes.has_changelog {
                let mut fields = vec![sanitize(&release.resolved_version)];
                fields.extend(date(notes.entry.published_at.as_deref()));
                fields.extend(
                    changelog_summary(notes.entry.body.as_deref()).map(|value| sanitize(&value)),
                );
                fields.join("  ")
            } else {
                "No notes for this release.".into()
            };
            sections.push(format!("{heading}\n  {line}"));
        }
    }
    format!("{}\n", sections.join("\n\n"))
}

fn advisory_coverage(
    report: &PackageInfo,
    verbose: bool,
    width: usize,
    syntax: Option<crate::VulnerabilitySyntax>,
) -> Vec<String> {
    let Some(security) = &report.security else {
        return Vec::new();
    };
    let gaps = security.coverage_gaps.as_deref().unwrap_or_default();
    let cli = syntax == Some(crate::VulnerabilitySyntax::Cli);
    let mut lines = crate::vulnerabilities::source_checks::lines(
        &security.source_checks,
        verbose,
        width,
        !gaps.is_empty(),
    );
    if let Some(notice) = crate::vulnerabilities::reviewed_fix_notice(
        security.assessment_reasons.as_deref().unwrap_or_default(),
    ) {
        if let Some(syntax) = syntax {
            let target = format!(
                "{}:{}@{}",
                report.package.registry,
                report.package.name,
                report.selected_version.resolved_version
            );
            lines.push(crate::vulnerabilities::reviewed_fix_pointer(
                &target, syntax, width,
            ));
        } else {
            lines.push(wrap_terminal_prose(notice, width));
        }
    }
    if !verbose
        && gaps
            .iter()
            .any(|gap| gap.advisory_id.is_some() || gap.retry_at.is_none())
    {
        lines.extend(
            crate::vulnerabilities::compact_coverage_gaps(gaps, cli)
                .iter()
                // Overview rows are flush left, as wrap leaves them.
                .map(|line| {
                    crate::vulnerabilities::keep_lookup_whole(line.trim_start(), |line| {
                        wrap(line, width, true)
                    })
                }),
        );
        return lines;
    }
    for gap in gaps {
        let mut explanation = format!(
            "{} {}",
            crate::vulnerabilities::advisory_gap_message(gap),
            gap.next_step
        );
        if let Some(retry) = &gap.retry_at {
            explanation.push_str(&format!(" Scheduled retry: {retry}."));
        }
        let line = wrap(&explanation, width, true);
        if !lines.contains(&line) {
            lines.push(line);
        }
    }
    // CLI readers can open each unresolved advisory; MCP has no lookup tool.
    let mut ids: Vec<&str> = Vec::new();
    for id in gaps.iter().filter_map(|gap| gap.advisory_id.as_deref()) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    if cli && !ids.is_empty() {
        lines.push(format!(
            "Details: {}",
            crate::vulnerabilities::advisory_lookup_command(&ids)
        ));
    }
    if gaps.is_empty() && security.assessment_complete == Some(false) {
        let unsupported = security.assessment_status == "unsupported";
        let reasons = security
            .assessment_reasons
            .iter()
            .flatten()
            .filter(|reason| {
                !unsupported || !reason.eq_ignore_ascii_case("unsupported_native_corpus")
            })
            .filter_map(|reason| crate::vulnerabilities::assessment_reason(reason))
            .collect::<Vec<_>>();
        if !reasons.is_empty() {
            lines.push(wrap(&format!("{}.", reasons.join("; ")), width, true));
        } else if !unsupported
            && (security.unknown_vulnerability_count == 0
                || security
                    .assessment_reasons
                    .as_ref()
                    .is_some_and(|r| !r.is_empty()))
        {
            lines.push(wrap(
                "Some advisory results could not be determined.",
                width,
                true,
            ));
        }
    }
    lines
}

const FINDINGS_LABEL: &str = "Advisories and fixes: ";

fn vulnerability_status(
    report: &PackageInfo,
    syntax: Option<crate::VulnerabilitySyntax>,
) -> String {
    let security = report.security.as_ref();
    let mut lines = Vec::new();
    if let Some(security) = security {
        let total = security.affected_vulnerability_count;
        let unknown = security.unknown_vulnerability_count;
        let status = if total > 0 {
            let verb = if total == 1 { "affects" } else { "affect" };
            format!("{total} {verb} this version")
        } else {
            match security.assessment_status.as_str() {
                "unsupported" => "Advisory checks are not supported for this registry".into(),
                "not_assessed" => "This version was not checked".into(),
                "unknown" => "None confirmed to affect this version".into(),
                "affected" | "non_affecting"
                    if unknown > 0 || security.assessment_complete == Some(false) =>
                {
                    "None confirmed to affect this version".into()
                }
                "affected" | "non_affecting" => "None known to affect this version".into(),
                status => status.to_ascii_uppercase(),
            }
        };
        lines.push(status);
        if total > 0
            && let Some(syntax) = syntax
            && crate::vulnerabilities::supports_registry(&report.package.registry)
        {
            let target = format!(
                "{}:{}@{}",
                report.package.registry,
                report.package.name,
                report.selected_version.resolved_version
            );
            lines.push(format!(
                "{FINDINGS_LABEL}{}",
                crate::vulnerabilities::report_call(&target, syntax)
            ));
        }
        if unknown > 0 {
            let noun = if unknown == 1 {
                "advisory"
            } else {
                "advisories"
            };
            lines.push(format!(
                "{unknown} {noun} could not be evaluated for this version."
            ));
        }
    } else {
        lines.push("Not available".into());
    }
    let history = match report
        .advisory_history
        .as_ref()
        .map(|history| history.total)
    {
        Some(0) => "no known advisories for the package itself".into(),
        Some(1) => "1 known advisory for the package itself".into(),
        Some(total) => format!("{total} known advisories for the package itself"),
        None => "not available".into(),
    };
    lines.push(format!("All versions: {history}"));
    lines.join("\n")
}

/// `verbose_flag` is the surface's spelling of verbose output, such as
/// `--verbose` or `verbose=true`, for the pointer after a shortened reason.
pub(crate) fn format_lifecycle(
    lifecycle: &Lifecycle,
    verbose: bool,
    version: &str,
    width: usize,
    heading: bool,
    verbose_flag: &str,
) -> String {
    let mut lines = Vec::new();
    let pointer = |text: String, truncated: bool| {
        if !truncated {
            return text;
        }
        let end = if text.ends_with(['.', '!', '?']) {
            ""
        } else {
            "."
        };
        format!("{text}{end} Full reason: {verbose_flag}.")
    };
    if verbose && heading {
        lines.push("Lifecycle".into());
    }
    let mut append = |text: &str, indent: usize| {
        let prefix = " ".repeat(indent.min(width - 1));
        let continuation = " ".repeat((indent + 2).min(width - 1));
        let wrapped = wrap(text, width - continuation.len(), !text.contains("://"))
            .replace('\n', &format!("\n{continuation}"));
        lines.push(format!("{prefix}{wrapped}"));
    };
    for finding in &lifecycle.findings {
        let (reason, shortened) = publisher_reason(finding.reason.as_deref(), verbose);
        let replacement = publisher_replacement(reason.as_deref(), finding.replacement.as_deref());
        let kind = match finding.kind.as_str() {
            "deprecated" => Some("Deprecated"),
            "retired" => Some("Retired"),
            "abandoned" => Some("Abandoned"),
            "discontinued" => Some("Discontinued"),
            "yanked" => Some("Yanked"),
            "partially_yanked" => Some("Partially yanked"),
            "retracted" => Some("Retracted"),
            "unlisted" => Some("Unlisted"),
            _ => None,
        }
        .map(Cow::Borrowed)
        .unwrap_or_else(|| Cow::Owned(finding.kind.to_ascii_uppercase()));
        let label = match finding.scope.as_str() {
            "package" => format!("{kind} (package-wide)"),
            "files" => format!("{kind} (files)"),
            "release" => kind.into_owned(),
            scope => format!("{kind} ({})", scope.to_ascii_uppercase()),
        };
        if verbose {
            append(&label, 0);
            if let Some(reason) = reason {
                append(&format!("Publisher reason: {reason}"), 2);
            }
            if let Some(replacement) = replacement {
                append(
                    &format!("Replacement suggested by publisher: {replacement}"),
                    2,
                );
            }
            let scope = match finding.source_version.as_deref() {
                Some(source) if source == version => " (selected release)".into(),
                Some(source) => format!(" (version {source})"),
                None => String::new(),
            };
            append(&format!("Source: {}{scope}", finding.source), 2);
            if let Some(collected) = timestamp(finding.observed_at.as_deref()) {
                let format = format_description!("[year]-[month]-[day] [hour]:[minute]");
                if let Ok(collected) = collected.format(format) {
                    append(&format!("Collected: {collected} UTC"), 2);
                }
            }
            if !finding.reason_codes.is_empty() {
                append(
                    &format!("Publisher codes: {}", finding.reason_codes.join(", ")),
                    2,
                );
            }
        } else {
            let mut details = Vec::new();
            details.extend(reason.map(Cow::into_owned));
            details.extend(replacement.map(|value| format!("publisher suggests {value}")));
            let text = if details.is_empty() {
                format!("{label}.")
            } else {
                format!("{label}: {}", details.join("; "))
            };
            append(&pointer(text, shortened), 0);
        }
    }
    for warning in &lifecycle.retained_warnings {
        let (reason, shortened) = publisher_reason(warning.reason.as_deref(), verbose);
        let classification = match warning.classification.as_str() {
            "legacy_unclassified" => "unclassified".into(),
            value => value.to_ascii_uppercase(),
        };
        let label = format!("Publisher warning ({classification})");
        let text = if let Some(reason) = reason {
            format!("{label}: {reason}")
        } else {
            format!("{label}.")
        };
        append(&pointer(text, shortened), 0);
    }
    if lifecycle.content_safety.filtered {
        if verbose {
            append(
                "Publisher text was filtered by the backend; it remains untrusted.",
                0,
            );
        } else {
            lines.push(wrap("Publisher text filtered.", width, true));
        }
    }
    lines.join("\n")
}

pub(crate) fn compact_number(count: u64) -> String {
    for (unit, suffix) in [(1_000_000_000, "B"), (1_000_000, "M"), (1_000, "k")] {
        if count >= unit {
            let scaled = count / unit;
            if scaled < 10 {
                let fraction = (count % unit) / (unit / 10);
                return format!("{scaled}.{fraction}{suffix}");
            }
            return format!("{scaled}{suffix}");
        }
    }
    count.to_string()
}

fn relative_date(value: Option<&str>, now: OffsetDateTime) -> Option<String> {
    let published = timestamp(value)?;
    if published > now {
        return Some(published.date().to_string());
    }
    let seconds = (now - published).whole_seconds();
    for (size, name) in [
        (31_536_000, "year"),
        (2_592_000, "month"),
        (86_400, "day"),
        (3_600, "hour"),
        (60, "minute"),
    ] {
        if seconds >= size {
            let count = seconds / size;
            let suffix = if count == 1 { "" } else { "s" };
            return Some(format!("{count} {name}{suffix} ago"));
        }
    }
    Some("just now".into())
}

pub fn sanitize(text: &str) -> String {
    static CONTROL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-_])|[\x00-\x1f\x7f-\x9f]")
            .expect("valid terminal control pattern")
    });
    CONTROL.replace_all(text, "").into_owned()
}

pub(crate) fn wrap(text: &str, width: usize, break_long_words: bool) -> String {
    let normal = text.split_whitespace().collect::<Vec<_>>().join(" ");
    wrap_words(&normal, width, break_long_words)
}

/// Wrap space-separated words without normalizing Unicode whitespace inside operands.
pub(crate) fn wrap_words(text: &str, width: usize, break_long_words: bool) -> String {
    wrap_tokens(
        sanitize(text).split_ascii_whitespace(),
        width,
        break_long_words,
    )
}

/// Wrap diagnostic prose while keeping quoted operands and commands intact.
pub fn wrap_terminal_prose(text: &str, width: usize) -> String {
    static WORD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"`[^`]+`[^ ]*|"(?:[^"\\]|\\.)*"[^ ]*|[^ ]+"#)
            .expect("quoted diagnostic operands")
    });
    text.split('\n')
        .map(|line| {
            let clean = sanitize(&line.replace('\t', " "));
            let (indent, content) = clean.split_at(clean.len() - clean.trim_start().len());
            if content.starts_with("githits ") || content.starts_with("npx githits@") {
                return clean;
            }
            let words = WORD.find_iter(content).map(|token| token.as_str());
            wrap_tokens(words, width.saturating_sub(indent.len()), false)
                .lines()
                .map(|line| format!("{indent}{line}"))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn wrap_tokens<'a>(
    words: impl Iterator<Item = &'a str>,
    width: usize,
    break_long_words: bool,
) -> String {
    let mut current = String::new();
    let mut lines = Vec::new();
    for word in words {
        if break_long_words && word.width() > width {
            if !current.is_empty() {
                lines.push(std::mem::take(&mut current));
            }
            for character in word.chars() {
                let had_content = !current.is_empty();
                current.push(character);
                if had_content && current.width() > width {
                    current.pop();
                    lines.push(std::mem::take(&mut current));
                    current.push(character);
                }
                if current.width() >= width {
                    lines.push(std::mem::take(&mut current));
                }
            }
        } else if current.is_empty() {
            current.push_str(word);
        } else if current.width() + 1 + word.width() > width {
            lines.push(std::mem::take(&mut current));
            current.push_str(word);
        } else {
            current.push(' ');
            current.push_str(word);
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// npm's deprecation reason for tar 7.5.1 (242 characters).
    const TAR_REASON: &str = "Old versions of tar are not supported, and contain widely publicized security vulnerabilities, which have been fixed in the current version. Please update. Support for old versions may be purchased (at exorbitant rates) by contacting i@izs.me";

    /// Compact lifecycle text for one deprecation, unwrapped to one line.
    fn compact_lifecycle(reason: &str, flag: &str, filtered: bool) -> String {
        let lifecycle: Lifecycle = serde_json::from_value(serde_json::json!({
            "upstream_support": null, "retained_warnings": [],
            "content_safety": {"filtered": filtered},
            "findings": [{"kind": "deprecated", "scope": "release", "source": "npm.deprecated",
                "source_version": null, "observed_at": null, "reason": reason,
                "reason_codes": [], "replacement": null}]
        }))
        .unwrap();
        format_lifecycle(&lifecycle, false, "7.5.1", 80, false, flag)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// Mirrors the TypeScript boundary cases for shortened publisher reasons.
    #[test]
    fn publisher_reason_cuts_only_at_real_sentence_ends_and_whole_words() {
        let cut = |reason: &str| {
            let (text, truncated) = publisher_reason(Some(reason), false);
            (text.unwrap().into_owned(), truncated)
        };
        let words = "word ".repeat(50);
        let abbreviations = format!(
            "Use maintained alternatives, e.g. alpha or beta (i.e. the forks), Etc. and CF. gamma vs. delta {}",
            words.trim()
        );
        let (fallback, truncated) = cut(&abbreviations);
        assert!(truncated && fallback.ends_with("word..."), "{fallback}");
        assert!(fallback.chars().count() <= 243);
        // A whole word ending in an abbreviation's letters still ends a sentence.
        assert_eq!(
            cut(&format!("Ask the devs. {abbreviations}")).0,
            "Ask the devs."
        );
        // A letter number is alphabetic, so "Ⅰe.g." is a word, not an abbreviation.
        assert_eq!(
            cut(&format!("Ⅰe.g. {}", "word ".repeat(70).trim())),
            ("Ⅰe.g.".to_owned(), true)
        );

        let (dotted, _) = cut(&format!(
            "Upgrade to uuid@11.1.1 or v2.0.0, see https://example.com/a.b/c.html for notes {}",
            "word ".repeat(60).trim()
        ));
        assert!(dotted.ends_with("word...") && dotted.contains("https://example.com/a.b/c.html"));

        let limit = format!("{}words", "word ".repeat(63));
        assert_eq!(limit.chars().count(), 320);
        assert_eq!(cut(&limit), (limit.clone(), false));
        assert_eq!(
            cut(&format!("{limit}s")),
            (format!("{}...", "word ".repeat(48).trim()), true)
        );

        let token = "a".repeat(400);
        assert_eq!(cut(&token), (token.clone(), false));

        // Limits count characters, not bytes or UTF-16 units.
        let emoji = "😀 ".repeat(200);
        assert_eq!(
            cut(emoji.trim()),
            (format!("{}...", "😀 ".repeat(120).trim()), true)
        );
        let emoji_limit = "😀".repeat(318) + " 😀";
        assert_eq!(cut(&emoji_limit), (emoji_limit.clone(), false));
    }

    /// Mirrors the TypeScript compact lifecycle reason tests.
    #[test]
    fn compact_lifecycle_cuts_only_long_reasons_at_a_boundary_with_an_inline_pointer() {
        assert_eq!(
            compact_lifecycle("Use ky instead.", "--verbose", false),
            "Deprecated: Use ky instead."
        );
        assert_eq!(
            compact_lifecycle(TAR_REASON, "--verbose", false),
            format!("Deprecated: {TAR_REASON}")
        );
        let sentences = format!(
            "{TAR_REASON}. {}",
            "More context follows here. ".repeat(4).trim()
        );
        assert!(sentences.chars().count() > 320);
        assert_eq!(
            compact_lifecycle(&sentences, "--verbose", false),
            "Deprecated: Old versions of tar are not supported, and contain widely publicized security vulnerabilities, which have been fixed in the current version. Please update. Full reason: --verbose."
        );
        let words = "word ".repeat(100);
        assert_eq!(
            compact_lifecycle(words.trim(), "--verbose", false),
            format!(
                "Deprecated: {}... Full reason: --verbose.",
                "word ".repeat(48).trim()
            )
        );
        let mcp = compact_lifecycle(words.trim(), "verbose=true", true);
        assert!(
            mcp.ends_with("word... Full reason: verbose=true. Publisher text filtered."),
            "{mcp}"
        );
    }

    #[test]
    fn diagnostic_prose_preserves_quoted_operands_and_standalone_commands() {
        let target = "\"github:org/repo@release  candidate\u{a0}1\"";
        assert_eq!(
            wrap_terminal_prose(&format!("Use {target} instead."), 24),
            format!("Use\n{target}\ninstead.")
        );
        let search = r#"  githits search "<topic>" --source docs --in <repo>"#;
        assert_eq!(wrap_terminal_prose(search, 40), search);
        let command = "githits settings terms accept";
        let login = "npx githits@latest login";
        assert_eq!(
            wrap_terminal_prose(
                &format!("  Authenticate again:\n  {command}\n\n  {login}"),
                24
            ),
            format!("  Authenticate again:\n  {command}\n\n  {login}")
        );
        assert_eq!(
            wrap_terminal_prose("  githits login", 24),
            "  githits login"
        );
    }
}

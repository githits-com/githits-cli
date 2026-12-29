//! What `pkg info` text says about the advisories of one release: the counts in
//! its Vulnerabilities field, and the checks of the whole release below.
use super::text::{wrap, wrap_terminal_prose};
use crate::VulnerabilitySyntax;
use crate::vulnerabilities::{
    self, FINDINGS_LABEL, REASONS_AND_IDS, is_release_check, release_check_lines, severity_split,
    source_checks, undecided_sentence,
};
use githits_api::{PackageInfo, Security};

/// The release a vulnerability report can be requested for, if any.
fn target(report: &PackageInfo) -> Option<String> {
    vulnerabilities::supports_registry(&report.package.registry).then(|| {
        format!(
            "{}:{}@{}",
            report.package.registry, report.package.name, report.selected_version.resolved_version
        )
    })
}

/// The Vulnerabilities field, one statement or command per line.
pub(super) fn status(report: &PackageInfo, syntax: Option<VulnerabilitySyntax>) -> String {
    let mut lines = Vec::new();
    if let Some(security) = &report.security {
        let mut status = release_status(security);
        // A check of the whole release can still raise the count.
        if security.coverage_gaps.iter().flatten().any(|gap| {
            is_release_check(gap)
                && gap
                    .progress
                    .as_deref()
                    .is_some_and(|progress| progress.eq_ignore_ascii_case("continuing"))
        }) {
            status.push_str("; GitHits is still checking");
        }
        lines.push(status);
        let call = target(report).zip(syntax);
        if security.affected_vulnerability_count > 0
            && let Some((target, syntax)) = &call
        {
            let call = vulnerabilities::report_call(target, *syntax);
            lines.push(format!("{FINDINGS_LABEL}{call}"));
        }
        lines.extend(undecided(security, call));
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

fn release_status(security: &Security) -> String {
    let total = security.affected_vulnerability_count;
    if total > 0 {
        let verb = if total == 1 { "affects" } else { "affect" };
        let split = security
            .affected_severity
            .as_ref()
            .map(|severity| {
                severity_split(
                    severity,
                    security.affected_malware_count.unwrap_or_default(),
                )
            })
            .unwrap_or_default();
        return format!("{total} {verb} this version{split}");
    }
    match security.assessment_status.as_str() {
        "unsupported" => "Advisory checks are not supported for this registry".into(),
        "not_assessed" => "This version was not checked".into(),
        "unknown" => "None confirmed to affect this version".into(),
        "affected" | "non_affecting"
            if security.unknown_vulnerability_count > 0
                || security.assessment_complete == Some(false) =>
        {
            "None confirmed to affect this version".into()
        }
        "affected" | "non_affecting" => "None known to affect this version".into(),
        status => status.to_ascii_uppercase(),
    }
}

/// What GitHits could not determine, with the call that gives the IDs and
/// reasons. Checks outside the bundled components (of the package itself, or of
/// files GitHits could not identify) have a count of their own. The component
/// rows can hold affected advisories too, so their counts are left to the
/// verbose report.
fn undecided(security: &Security, call: Option<(String, VulnerabilitySyntax)>) -> Vec<String> {
    let affected = security.affected_vulnerability_count > 0;
    let bundled = security
        .undecided_bundled_advisory_count
        .unwrap_or_default();
    let possible = security
        .version_matched_bundled_advisory_count
        .unwrap_or_default();
    let outside = security
        .undecided_outside_components_count
        .unwrap_or_default();
    let mut lines = Vec::new();
    if possible > 0 {
        let more = if affected { " more" } else { "" };
        let verb = if possible == 1 { "affects" } else { "affect" };
        let split = security
            .version_matched_bundled_severity
            .as_ref()
            .map(|severity| severity_split(severity, 0))
            .unwrap_or_default();
        lines.push(format!(
            "{possible}{more} possibly {verb} bundled components{split}."
        ));
    }
    let mut rest = Vec::new();
    // With nothing affected, only the call below stands for the rest.
    let other = bundled.saturating_sub(possible);
    if affected && other > 0 {
        let kind = if possible > 0 { " other" } else { " more" };
        rest.push(undecided_sentence(other, kind, "", ""));
    }
    if security
        .component_coverage
        .iter()
        .flatten()
        .any(|row| row.continuing_advisory_count > 0)
    {
        rest.push("Some bundled checks are still running; read again later.".into());
    }
    if !rest.is_empty() {
        lines.push(rest.join(" "));
    }
    if outside > 0 {
        let applies = if outside == 1 {
            "advisory applies"
        } else {
            "advisories apply"
        };
        lines.push(format!(
            "GitHits could not determine whether {outside} {applies} to the package or to bundled files it could not identify."
        ));
    }
    // The default report gives the reasons of the package's own advisories, and
    // its call is already there when advisories affect the release.
    if let Some((target, syntax)) = call
        && (bundled > 0 || (!affected && !lines.is_empty()))
    {
        let call = vulnerabilities::report_call(&target, syntax);
        let flag = if bundled > 0 {
            format!(" {}", vulnerabilities::verbose_flag(syntax))
        } else {
            String::new()
        };
        lines.push(format!("{REASONS_AND_IDS}{call}{flag}"));
    }
    lines
}

/// Which sources were checked, and the open checks of the whole release. The
/// Vulnerabilities field counts the checks about advisories.
pub(super) fn coverage(
    report: &PackageInfo,
    verbose: bool,
    width: usize,
    syntax: Option<VulnerabilitySyntax>,
) -> Vec<String> {
    let Some(security) = &report.security else {
        return Vec::new();
    };
    let gaps = security.coverage_gaps.as_deref().unwrap_or_default();
    let mut lines = source_checks::lines(&security.source_checks, verbose, width, !gaps.is_empty());
    if let Some(notice) = vulnerabilities::reviewed_fix_notice(
        security.assessment_reasons.as_deref().unwrap_or_default(),
    ) {
        lines.push(match target(report).zip(syntax) {
            Some((target, syntax)) => vulnerabilities::reviewed_fix_pointer(&target, syntax, width),
            None => wrap_terminal_prose(notice, width),
        });
    }
    if gaps.is_empty() && security.assessment_complete == Some(false) {
        lines.extend(incomplete(security).map(|text| wrap(&text, width, true)));
    }
    let checks = release_check_lines(
        gaps,
        // Without that count, a component's check is only here.
        if security
            .undecided_bundled_advisory_count
            .is_some_and(|count| count > 0)
        {
            security.component_coverage.as_deref().unwrap_or_default()
        } else {
            &[]
        },
        verbose,
    );
    if !checks.is_empty() && !lines.is_empty() {
        lines.push(String::new());
    }
    lines.extend(checks.iter().map(|line| wrap_terminal_prose(line, width)));
    lines
}

/// Why an assessment without open checks is incomplete.
fn incomplete(security: &Security) -> Option<String> {
    let unsupported = security.assessment_status == "unsupported";
    let given = security.assessment_reasons.as_deref().unwrap_or_default();
    let reasons: Vec<_> = given
        .iter()
        .filter(|reason| !unsupported || !reason.eq_ignore_ascii_case("unsupported_native_corpus"))
        .filter_map(|reason| vulnerabilities::assessment_reason(reason))
        .collect();
    if !reasons.is_empty() {
        return Some(format!("{}.", reasons.join("; ")));
    }
    (!unsupported && (security.unknown_vulnerability_count == 0 || !given.is_empty()))
        .then(|| "Some advisory results could not be determined.".into())
}

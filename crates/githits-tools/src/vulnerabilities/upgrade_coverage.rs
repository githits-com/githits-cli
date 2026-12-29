//! Verbose text of the checks behind each suggested upgrade's results. What an
//! upgrade has in common with the installed release or with another upgrade
//! prints once. Single reports and batches share it.
use super::coverage::{
    advisory_id, checks_of, coverage_gaps, is_release_check, release_checks, undecided_statement,
    with_affected,
};
use super::coverage_text::{Components, Release, Unlisted, Upgrade, is_explained, is_in_rows};
use super::platforms::{checked_platforms, id_line, platform_names};
use super::text::{plural, prose};
use super::upgrades::{ComparedOn, Installed, compared, distinct, group_by};
use crate::sanitize;
use githits_api::{
    VulnerabilityComponentCoverage as Coverage, VulnerabilityCoverageGap as Gap,
    VulnerabilityUpgradeGuidance as Guidance, VulnerabilityUpgradeReason as Reason,
};
use std::collections::HashSet;

/// A block for each upgrade: the advisories it adds, why results are open, and
/// what GitHits could not decide about its components. Then one for each set of
/// upgrades with checks in common.
pub(super) fn blocks(
    name: &str,
    groups: &[Installed<'_>],
    guidance: &Guidance,
    installed: &Release<'_>,
    lookup: bool,
) -> Vec<Vec<String>> {
    let compared = compared(groups, guidance);
    let evidence: Vec<_> = compared
        .upgrades
        .iter()
        .map(|(_, results)| Evidence::new(results))
        .collect();
    let mut shared: Vec<(Vec<usize>, Vec<String>)> = Vec::new();
    let mut share = |indexes: Vec<usize>, lines: Vec<String>| match shared
        .iter_mut()
        .find(|(known, _)| *known == indexes)
    {
        Some((_, own)) => own.extend(lines),
        None => shared.push((indexes, lines)),
    };
    let unlisted = evidence
        .iter()
        .enumerate()
        .flat_map(|(index, own)| own.unlisted.iter().map(move |rest| (index, rest)));
    let repeated: Vec<_> = group_by(unlisted, |(_, rest)| (*rest).clone())
        .into_iter()
        .filter(|(_, uses)| uses.len() > 1)
        .collect();
    for (rest, uses) in &repeated {
        share(uses.iter().map(|(index, _)| *index).collect(), rest.lines());
    }
    let mut own: Vec<_> = compared
        .upgrades
        .iter()
        .zip(&evidence)
        .map(|((_, results), evidence)| {
            let unlisted = evidence.unlisted.iter();
            let unlisted =
                unlisted.filter(|rest| !repeated.iter().any(|(known, _)| known == *rest));
            let mut lines = new_advisories(results);
            lines.extend(open_results(results));
            lines.extend(evidence.lines(results, unlisted.collect(), installed));
            lines
        })
        .collect();

    // A check about the same platforms of the same upgrades shares their label.
    let checks = evidence.iter().enumerate().flat_map(|(index, own)| {
        let checks = own.checks.iter();
        checks.map(move |(gap, platform)| (gap, (index, platform.as_str())))
    });
    let checks = group_by(checks, |(gap, _)| {
        (
            (&gap.message, &gap.next_step, &gap.progress, &gap.retry_at),
            (
                &gap.advisory_id,
                gap.advisory_count,
                &gap.undecided_advisory_ids,
            ),
            (
                &gap.component,
                &gap.component_version,
                &gap.distribution_origins,
            ),
        )
    });
    let checks = checks.into_iter().map(|(_, uses)| {
        let places = distinct(uses.iter().map(|(_, place)| *place));
        (uses[0].0, places)
    });
    for (places, same) in group_by(checks, |(_, places)| places.clone()) {
        let gaps: Vec<_> = same.into_iter().map(|(gap, _)| gap).collect();
        let by_upgrade: Vec<_> = group_by(places, |(index, _)| *index)
            .into_iter()
            .map(|(index, own)| {
                let own: Vec<_> = own.into_iter().map(|(_, platform)| platform).collect();
                let names =
                    platform_names(own.iter().copied(), &platforms(&compared.upgrades[index].1));
                (index, own, names)
            })
            .collect();
        let label = if by_upgrade
            .iter()
            .all(|(_, _, names)| *names == by_upgrade[0].2)
        {
            by_upgrade[0].2.clone()
        } else {
            let label = by_upgrade.iter().map(|(index, own, _)| {
                format!(
                    "{} ({})",
                    sanitize(compared.upgrades[*index].0),
                    own.join(", ")
                )
            });
            label.collect::<Vec<_>>().join("; ")
        };
        let lines = labelled(&label, check_lines(&gaps, lookup));
        match by_upgrade.as_slice() {
            [(index, _, _)] => own[*index].extend(lines),
            _ => share(
                by_upgrade.into_iter().map(|(index, _, _)| index).collect(),
                lines,
            ),
        }
    }

    let name = sanitize(name);
    let scope = if compared.scope.is_empty() {
        String::new()
    } else {
        format!(" ({})", compared.scope)
    };
    let version = |index: usize| sanitize(compared.upgrades[index].0);
    let own = own.into_iter().enumerate().map(|(index, lines)| {
        (
            format!("Upgrade to {name} {}{scope}", version(index)),
            lines,
        )
    });
    let shared = shared.into_iter().map(|(indexes, lines)| {
        let versions: Vec<_> = indexes.into_iter().map(version).collect();
        (
            format!("Upgrades to {name} {}{scope}", versions.join(", ")),
            lines,
        )
    });
    own.chain(shared)
        .filter(|(_, lines)| !lines.is_empty())
        .map(|(heading, lines)| {
            let indented = |line: String| {
                if line.is_empty() {
                    line
                } else {
                    format!("  {line}")
                }
            };
            std::iter::once(heading)
                .chain(lines.into_iter().map(indented))
                .collect()
        })
        .collect()
}

/// The names of the platforms compared apart.
fn platforms<'a>(results: &'a [ComparedOn<'_>]) -> Vec<&'a str> {
    distinct(
        results
            .iter()
            .filter_map(|result| result.platform.as_deref()),
    )
}

/// The advisories an upgrade adds, each once with the platforms it is new on.
fn new_advisories(results: &[ComparedOn<'_>]) -> Vec<String> {
    let added = results.iter().flat_map(|result| {
        let platform = result.platform.as_deref().unwrap_or_default();
        result.added.iter().map(move |id| (*id, platform))
    });
    let added = group_by(added, |(id, _)| *id).into_iter().map(|(id, own)| {
        let own = own.into_iter().map(|(_, platform)| platform);
        (id, platform_names(own, &platforms(results)))
    });
    group_by(added, |(_, names)| names.clone())
        .into_iter()
        .flat_map(|(names, own)| {
            let ids: Vec<_> = own.into_iter().map(|(id, _)| id).collect();
            let noun = plural(ids.len() as u64, "advisory", "advisories");
            [
                format!("{} new {noun}{}", ids.len(), in_brackets(&names)),
                id_line(&ids, "  "),
            ]
        })
        .collect()
}

/// Why results are open, each reason once with its platforms. What the component
/// rows of a platform say in the same words, or as the cause of each advisory, is
/// left to them. They do not have its retry time.
fn open_results(results: &[ComparedOn<'_>]) -> Vec<String> {
    let open = results.iter().filter_map(|result| {
        let reason = result.reason?;
        let own = result.coverage.iter();
        let same: Vec<_> = own
            .filter(|row| row.unresolved_advisory_count > 0)
            .flat_map(|row| &row.reasons)
            .filter(|row| row.next_step == reason.next_step)
            .collect();
        // The backend empties the message of a check that the rows explain.
        let detailed = || {
            result.gaps.iter().any(|gap| {
                is_explained(gap)
                    && gap.reason.eq_ignore_ascii_case(&reason.code)
                    && gap.next_step == reason.next_step
            })
        };
        let summary = !same.is_empty()
            && (same.iter().any(|row| row.summary == reason.summary) || detailed());
        let text = [
            (!summary).then(|| prose(&reason.summary)),
            same.is_empty().then(|| prose(&reason.next_step)),
            reason
                .retry_at
                .as_ref()
                .map(|at| format!("Read again after {}.", sanitize(at))),
        ];
        let text: Vec<_> = text
            .into_iter()
            .flatten()
            .filter(|text| !text.is_empty())
            .collect();
        let platform = result.platform.as_deref().unwrap_or_default();
        (!text.is_empty()).then(|| (text.join(" "), platform))
    });
    group_by(open, |(text, _)| text.clone())
        .into_iter()
        .map(|(text, own)| {
            let own = own.into_iter().map(|(_, platform)| platform);
            let names = platform_names(own, &platforms(results));
            format!("Undecided{}: {text}", in_brackets(&names))
        })
        .collect()
}

fn in_brackets(names: &str) -> String {
    if names.is_empty() {
        String::new()
    } else {
        format!(" ({names})")
    }
}

/// One upgrade's component rows, and the checks that belong to none.
struct Evidence<'a> {
    rows: Vec<Coverage>,
    /// Checks of the rows' advisories, and of their components as a whole.
    gaps: Vec<Gap>,
    component_checks: Vec<Gap>,
    /// Every other check with the platform it is about.
    checks: Vec<(Gap, String)>,
    unlisted: Vec<Unlisted<'a>>,
    statement: Option<String>,
}

impl<'a> Evidence<'a> {
    fn new(results: &[ComparedOn<'a>]) -> Self {
        let mut evidence = Self {
            rows: Vec::new(),
            gaps: Vec::new(),
            component_checks: Vec::new(),
            checks: Vec::new(),
            unlisted: Vec::new(),
            statement: None,
        };
        let mut unlisted = Vec::new();
        for result in results {
            let platform = result.platform.as_deref();
            // The upgrade's wheel can have another tag than the installed one,
            // whose name the report uses.
            let mut rows: Vec<_> = result
                .coverage
                .iter()
                .filter(|row| row.unresolved_advisory_count > 0)
                .cloned()
                .collect();
            if let Some(platform) = platform {
                for row in &mut rows {
                    row.platform = platform.into();
                }
            }
            let own: Vec<_> = result
                .components
                .iter()
                .filter_map(|component| {
                    let named = |id: &&str| {
                        rows.iter().any(|row| {
                            row.component.eq_ignore_ascii_case(component.name)
                                && row.advisory_ids.iter().any(|own| own == id)
                        })
                    };
                    let ids = component.unresolved.iter().copied();
                    let ids: Vec<_> = ids.filter(|id| !named(id)).collect();
                    (!ids.is_empty()).then_some((component.name, ids))
                })
                .collect();
            let gaps: Vec<_> = open_gaps(result)
                .filter(|gap| {
                    // The statement and rows give this count with the IDs.
                    !(gap
                        .reason
                        .eq_ignore_ascii_case("upgrade_candidate_advisories_unresolved")
                        && !(rows.is_empty() && own.is_empty()))
                })
                .map(|gap| Gap {
                    platform: match platform.filter(|_| gap.component.is_some()) {
                        Some(name) => Some(name.into()),
                        None => gap.platform.clone(),
                    },
                    ..gap.clone()
                })
                .collect();
            let (about, others): (Vec<_>, Vec<_>) = gaps
                .iter()
                .partition(|gap| gap.component.is_some() && is_release_check(gap));
            let placed = checks_of(&about, rows.iter(), |_| true);
            let label = platform.unwrap_or_default();
            for gap in others {
                if !is_in_rows(gap, &rows) {
                    evidence.checks.push((gap.clone(), label.into()));
                } else if !result.reason.is_some_and(|reason| says(reason, gap)) {
                    evidence.gaps.push(gap.clone());
                }
            }
            for gap in about {
                if placed.iter().any(|own| std::ptr::eq(*own, gap)) {
                    evidence.component_checks.push(gap.clone());
                } else {
                    let mut gap = gap.clone();
                    if platform.is_some() {
                        // Its label has the platform.
                        gap.platform = None;
                    }
                    evidence.checks.push((gap, label.into()));
                }
            }
            unlisted.extend(own.into_iter().map(|own| (own, label)));
            evidence.rows.extend(rows);
        }
        evidence.unlisted = group_by(unlisted, |(own, _)| own.clone())
            .into_iter()
            .map(|((component, ids), own)| Unlisted {
                component,
                ids,
                platforms: (results.len() > 1).then(|| {
                    let names: Vec<_> = own.into_iter().map(|(_, name)| name).collect();
                    names.join(", ")
                }),
            })
            .collect();
        evidence.statement = evidence.statement(results);
        evidence
    }

    fn statement(&self, results: &[ComparedOn<'_>]) -> Option<String> {
        let unlisted: Vec<_> = self
            .unlisted
            .iter()
            .flat_map(|rest| rest.ids.clone())
            .collect();
        let confirmed: HashSet<_> = results
            .iter()
            .flat_map(|result| &result.components)
            .flat_map(|component| component.confirmed.iter().copied())
            .collect();
        // The advisories of the upgrade's own package are not known by name.
        let named = !results.iter().any(|result| result.package_affected);
        let kind = if named && !confirmed.is_empty() {
            " more"
        } else {
            ""
        };
        let mut checked = platforms(results);
        checked.extend(checked_platforms(&[], &self.rows));
        let checked = distinct(checked);
        let counted = |id: &str| !confirmed.contains(id);
        let statement = undecided_statement(&self.rows, &unlisted, &checked, kind, counted);
        let ids = self.rows.iter().flat_map(|row| &row.advisory_ids);
        let ids = ids.map(String::as_str).chain(unlisted.iter().copied());
        with_affected(statement, ids, &confirmed)
    }

    fn lines<'b>(
        &'b self,
        results: &'b [ComparedOn<'_>],
        unlisted: Vec<&'b Unlisted<'b>>,
        installed: &'b Release<'b>,
    ) -> Vec<String> {
        Components {
            rows: &self.rows,
            gaps: &self.gaps,
            checks: &self.component_checks.iter().collect::<Vec<_>>(),
            statement: self.statement.clone(),
            gap_origins: HashSet::new(),
            possible_listed: false,
            patches_stated: &|_| false,
            origins_stated: &std::collections::HashSet::new(),
            upgrade: Some(Upgrade {
                unlisted,
                checked: platforms(results),
                installed,
            }),
        }
        .lines()
    }
}

/// The checks behind a result's open part. One on an advisory that the comparison
/// confirms, and leaves undecided nowhere, is settled.
fn open_gaps<'g>(result: &ComparedOn<'g>) -> impl Iterator<Item = &'g Gap> {
    let mut settled: HashSet<&str> = HashSet::new();
    for component in &result.components {
        settled.extend(&component.confirmed);
    }
    for component in &result.components {
        for id in &component.unresolved {
            settled.remove(id);
        }
    }
    result.gaps.iter().filter(move |gap| {
        !is_explained(gap) && !advisory_id(gap).is_some_and(|id| settled.contains(id))
    })
}

/// Whether the platform's reason, which stands above the rows, has the same text
/// as a check. Any other check goes with its row.
fn says(reason: &Reason, gap: &Gap) -> bool {
    let (own, own_step) = (prose(&gap.message), prose(&gap.next_step));
    let (summary, step) = (prose(&reason.summary), prose(&reason.next_step));
    gap.distribution_origins.is_empty()
        && (own == summary || own == format!("{summary} {step}"))
        && (own_step.is_empty() || own_step == step)
        && (gap.retry_at.is_none() || gap.retry_at == reason.retry_at)
}

/// Lines under the name of what they are about; as they are without one.
fn labelled(name: &str, lines: Vec<String>) -> Vec<String> {
    if name.is_empty() {
        return lines;
    }
    match lines.as_slice() {
        [line] => vec![format!("{name}: {line}")],
        lines => std::iter::once(format!("{name}:"))
            .chain(lines.iter().map(|line| format!("  {line}")))
            .collect(),
    }
}

/// Checks of the comparison as a whole, then of advisories, then of components.
fn check_lines(gaps: &[&Gap], lookup: bool) -> Vec<String> {
    let (whole, advisories): (Vec<&Gap>, Vec<_>) =
        gaps.iter().copied().partition(|gap| is_release_check(gap));
    let (components, whole): (Vec<&Gap>, Vec<_>) =
        whole.into_iter().partition(|gap| gap.component.is_some());
    let mut lines: Vec<_> = whole
        .into_iter()
        .flat_map(|gap| coverage_gaps(std::iter::once(gap), lookup, &[], true))
        .collect();
    // Guidance groups by its text, which need not name the component.
    for (component, own) in group_by(advisories, |gap| {
        gap.component.as_ref().map(|name| {
            let version = gap.component_version.as_ref();
            let version =
                version.map_or_else(String::new, |version| format!(" {}", sanitize(version)));
            format!("{}{version}", prose(name))
        })
    }) {
        let own = coverage_gaps(own.into_iter(), lookup, &[], true);
        lines.extend(labelled(&component.unwrap_or_default(), own));
    }
    lines.extend(release_checks(&components, true));
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use githits_api::VulnerabilityPlatformGroup;
    use serde_json::{Value, json};

    const X64: &str = "manylinux_2_17_x86_64";
    const ARM: &str = "manylinux_2_17_aarch64";
    const STEP: &str = "Check the publisher's affected releases.";

    fn group(platform: &str, profile: &str) -> Value {
        json!({
            "component": "curl", "component_version": "8.0", "platform": platform,
            "uncertainty_flags": [], "advisory_count": 1, "advisory_ids": ["CVE-1"],
            "component_severity": {"highest_score": null, "scores": []},
            "replacement_check": {
                "status": "unverified", "verified_versions": [], "verified_profiles": [],
                "unverified_profiles": [profile], "message": null
            }
        })
    }

    fn row(version: &str, platform: &str, ids: &[&str], summary: &str) -> Value {
        json!({
            "component": "curl", "component_version": version, "platform": platform,
            "unresolved_advisory_count": ids.len(), "continuing_advisory_count": 0,
            "member_count": 1, "unchecked_vendor_patch_member_count": 1,
            "advisory_ids": ids, "version_matched_advisory_ids": [],
            "version_matched_severity": {
                "highest_score": null, "critical": 0, "high": 0, "medium": 0, "low": 0,
                "unscored": 0
            },
            "reasons": [{
                "reason_code": "code", "summary": summary, "next_step": STEP,
                "progress": "stopped", "advisory_count": ids.len(), "advisory_ids": ids
            }]
        })
    }

    fn gap(reason: &str, message: &str, id: Option<&str>, component: Option<&str>) -> Value {
        json!({
            "check": "bundled_upgrade", "reason": reason, "message": message, "next_step": STEP,
            "retry_at": null, "advisory_id": id, "advisory_count": null,
            "sample_advisory_ids": null, "component": component, "progress": "stopped"
        })
    }

    /// One platform's result, whose undecided advisories are `open`.
    fn profile(name: &str, open: &[&str], new: &[&str]) -> Value {
        json!({
            "profile": name, "status": "partial", "platform": "manylinux_2_28_any",
            "artifact_path": null, "artifact_digest": null, "required_glibc_version": null,
            "required_musl_version": null, "reason": null,
            "components": [{
                "component": "curl", "installed_versions": ["8.0"], "candidate_versions": ["8.1"],
                "cleared_advisory_count": 1, "remaining_advisory_ids": [],
                "unresolved_advisory_ids": [], "introduced_advisory_ids": new,
                "unresolved_candidate_advisory_ids": open
            }],
            "component_coverage": [], "coverage_gaps": []
        })
    }

    fn candidate(version: &str, profiles: &[Value]) -> Value {
        json!({
            "version": version, "status": "partial", "package_check": "non_affecting",
            "artifact_path": null, "artifact_digest": null, "required_glibc_version": null,
            "components": [], "coverage_gaps": [], "profiles": profiles
        })
    }

    fn text(candidates: &[Value], installed: &[Value], lookup: bool) -> Vec<Vec<String>> {
        let groups: Vec<VulnerabilityPlatformGroup> =
            serde_json::from_value(json!([group(X64, "linux-x64"), group(ARM, "linux-arm64")]))
                .unwrap();
        let groups: Vec<_> = groups.iter().map(Installed::from).collect();
        let guidance: Guidance = serde_json::from_value(json!({
            "status": "partial", "coverage_gaps": [], "upstream_releases": [],
            "candidates": candidates
        }))
        .unwrap();
        let rows: Vec<Coverage> = serde_json::from_value(json!(installed)).unwrap();
        let release = Release {
            name: "demo 1.0".into(),
            position: "above",
            rows: &rows,
            gaps: &[],
        };
        blocks("demo", &groups, &guidance, &release, lookup)
    }

    #[test]
    fn new_advisories_name_their_platforms_only_where_these_differ() {
        let own = candidate(
            "2.0",
            &[
                profile("linux-x64", &[], &["CVE-7", "CVE-8"]),
                profile("linux-arm64", &[], &["CVE-7"]),
            ],
        );
        assert_eq!(
            text(&[own], &[], false),
            [[
                "Upgrade to demo 2.0",
                "  1 new advisory",
                "    IDs: CVE-7",
                "  1 new advisory (manylinux_2_17_x86_64)",
                "    IDs: CVE-8",
            ]]
        );
        let none = candidate("2.0", &[profile("linux-x64", &[], &[])]);
        assert!(text(&[none], &[], false).is_empty());
    }

    #[test]
    fn a_row_points_to_the_installed_release_for_the_same_reasons() {
        let upgrade = |ids: &[&str], summary: &str| {
            let mut own = profile("linux-x64", ids, &[]);
            // The upgrade's wheel has another tag than the installed one.
            own["component_coverage"] = json!([row("8.0", "manylinux_2_28_x86_64", ids, summary)]);
            candidate("2.0", &[own])
        };
        let installed = [row("8.0", X64, &["CVE-2", "CVE-3"], "No tag matches.")];
        let lines = |ids: &[&str], summary| {
            text(&[upgrade(ids, summary)], &installed, false)[0][2..].to_vec()
        };
        assert_eq!(
            lines(&["CVE-2", "CVE-3"], "No tag matches."),
            [
                "    curl 8.0: 2 advisories",
                "      The same advisories, for the same reasons, as in demo 1.0; they are listed above.",
            ]
        );
        assert_eq!(
            lines(&["CVE-2", "CVE-3", "CVE-4"], "No tag matches.")[1..],
            [
                "      The 2 advisories listed above for demo 1.0, for the same reasons, and 1 more:",
                "      Check the publisher's affected releases.",
                "        1: No tag matches.",
                "          IDs: CVE-4",
            ]
        );
        assert_eq!(
            lines(&["CVE-3"], "No tag matches.")[1..],
            [
                "      1 for the same reason as in demo 1.0, listed above.",
                "        IDs: CVE-3",
            ]
        );
        // Another reason is no match, so the row keeps its own.
        assert_eq!(
            lines(&["CVE-2"], "The range is unusable.")[1..],
            [
                "      Check the publisher's affected releases.",
                "        1: The range is unusable.",
                "          IDs: CVE-2",
            ]
        );
    }

    #[test]
    fn what_several_upgrades_share_prints_once() {
        let own = |version, other: &str| {
            let mut x64 = profile("linux-x64", &["CVE-2"], &[]);
            x64["coverage_gaps"] = json!([
                gap(
                    "inventory",
                    "The installed inventory is incomplete.",
                    None,
                    None
                ),
                gap("range", other, Some("CVE-9"), Some("curl")),
            ]);
            candidate(version, &[x64, profile("linux-arm64", &[], &[])])
        };
        let blocks = text(&[own("2.0", "First."), own("1.5", "Second.")], &[], true);
        let headings: Vec<_> = blocks.iter().map(|block| block[0].as_str()).collect();
        assert_eq!(
            headings,
            [
                "Upgrade to demo 2.0",
                "Upgrade to demo 1.5",
                "Upgrades to demo 2.0, 1.5"
            ]
        );
        assert_eq!(
            blocks[2][1..],
            [
                "  curl (manylinux_2_17_x86_64): 1 advisory without a per-advisory check",
                "    IDs: CVE-2",
                "  manylinux_2_17_x86_64: The installed inventory is incomplete. Check the publisher's affected releases.",
            ]
        );
        let first = blocks[0].join("\n");
        assert!(first.contains("First."), "{first}");
        assert!(first.contains("Details: githits vulns CVE-9"), "{first}");
        assert!(!first.contains("inventory"), "{first}");
    }

    #[test]
    fn a_reason_that_the_rows_give_is_left_to_them() {
        let own = |summary: &str, retry_at: Value| {
            let mut own = profile("linux-x64", &["CVE-2"], &[]);
            own["reason"] = json!({
                "code": "code", "summary": summary, "next_step": STEP, "retry_at": retry_at
            });
            own["component_coverage"] = json!([row("8.1", X64, &["CVE-2"], "No tag matches.")]);
            text(&[candidate("2.0", &[own])], &[], false)[0][1].clone()
        };
        let statement = "  GitHits could not determine whether 1 bundled advisory applies.";
        assert_eq!(own("No tag matches.", Value::Null), statement);
        // Only the platform's reason has the time.
        assert_eq!(
            own("No tag matches.", json!("2026-12-30T10:00:00Z")),
            "  Undecided: Read again after 2026-12-30T10:00:00Z."
        );
        assert_eq!(
            own("The build is unknown.", Value::Null),
            "  Undecided: The build is unknown."
        );
    }

    #[test]
    fn a_settled_check_and_a_bare_count_print_nothing() {
        let mut own = profile("linux-x64", &["CVE-2"], &["CVE-7"]);
        own["coverage_gaps"] = json!([
            gap("range", "The range is unusable.", Some("CVE-7"), None),
            gap(
                "upgrade_candidate_advisories_unresolved",
                "1 is unresolved.",
                None,
                None
            ),
        ]);
        let block = text(&[candidate("2.0", &[own])], &[], false)[0].join("\n");
        assert!(
            block.contains("whether 1 more bundled advisory applies"),
            "{block}"
        );
        assert!(
            block.contains("curl: 1 advisory without a per-advisory check"),
            "{block}"
        );
        assert!(!block.contains("unusable"), "{block}");
        assert!(!block.contains("is unresolved"), "{block}");
    }

    /// A report without a comparison per platform names what it compared.
    #[test]
    fn one_comparison_for_all_platforms_names_its_scope() {
        let mut own = candidate("2.0", &[]);
        own["profiles"] = Value::Null;
        own["coverage_gaps"] = json!([gap("range", "The range is unusable.", Some("CVE-2"), None)]);
        assert_eq!(
            text(&[own], &[], false),
            [[
                "Upgrade to demo 2.0 (manylinux_2_17_x86_64)",
                "  1 undecided advisory",
                "    CVE-2: The range is unusable. Check the publisher's affected releases.",
            ]]
        );
    }
}

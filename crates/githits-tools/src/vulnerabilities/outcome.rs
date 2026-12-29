//! The opening verdict of a report or batch target. Both name the package
//! itself and its bundled components in the same words.
use super::project::{bundled_scores, severity_band, severity_counts};
use crate::sanitize;
use githits_api::{VulnerabilityAdvisory, VulnerabilityBundledGroup};
use std::collections::HashMap;

pub(super) const AFFECTED_VERSION: &str = "This version is affected.";
pub(super) const NONE_KNOWN: &str = "No known advisories affect this version.";
pub(super) const NONE_CONFIRMED: &str = "No advisories are confirmed to affect this version.";

/// Why the package itself has no verdict. Its bundled components can have one.
pub(super) fn unchecked_package(unsupported: bool, bundled: bool) -> String {
    if unsupported {
        let scope = if bundled {
            " of the package itself"
        } else {
            ""
        };
        format!("Advisory checks{scope} are not supported for this registry.")
    } else {
        let subject = if bundled {
            "the package itself"
        } else {
            "this version"
        };
        format!("GitHits could not check {subject} for advisories.")
    }
}

/// The affected bundled components of one release.
pub(super) enum Bundled {
    None,
    /// Distinct advisories across components, with their severity counts.
    Counted(u64, String),
    /// Affected, but the response cannot say how many distinct advisories, or
    /// whether they also affect the package itself.
    Uncounted,
}

/// What is affected and how severe it is, or `None` with nothing affected.
/// `direct` is `None` when the package itself was not assessed, or only partly
/// selected, so that nothing claims it has no advisories.
pub(super) fn affected_outcome(
    direct: Option<u64>,
    direct_spread: &str,
    bundled: Bundled,
) -> Option<String> {
    let spread = |text: &str| {
        if text.is_empty() {
            String::new()
        } else {
            format!(" ({text})")
        }
    };
    let verb = |count| if count == 1 { "affects" } else { "affect" };
    let advisories = |count| {
        let noun = if count == 1 { "advisory" } else { "advisories" };
        format!("{count} {noun} {}", verb(count))
    };
    let mut affected = Vec::new();
    if let Some(count) = direct.filter(|count| *count > 0) {
        let subject = if matches!(bundled, Bundled::None) {
            "this version"
        } else {
            "the package itself"
        };
        affected.push(format!(
            "{} {subject}{}",
            advisories(count),
            spread(direct_spread)
        ));
    }
    match &bundled {
        Bundled::None => {}
        Bundled::Counted(count, bands) => {
            let count = if affected.is_empty() {
                advisories(*count)
            } else {
                format!("{count} {}", verb(*count))
            };
            affected.push(format!("{count} bundled components{}", spread(bands)));
        }
        Bundled::Uncounted if affected.is_empty() => {
            affected.push("Advisories affect bundled components".into());
        }
        Bundled::Uncounted => affected.push("advisories also affect bundled components".into()),
    }
    if direct == Some(0) && !matches!(bundled, Bundled::None) {
        affected.push("none are known to affect the package itself".into());
    }
    (!affected.is_empty()).then(|| format!("{}.", affected.join("; ")))
}

/// Severity counts of a package's own advisories, such as `1 critical, 2 high`.
pub(super) fn package_spread<'a>(
    rows: impl IntoIterator<Item = &'a VulnerabilityAdvisory>,
) -> String {
    spread_text(
        ["malware", "critical", "high", "medium", "low", "unrated"]
            .into_iter()
            .zip(severity_counts(rows)),
    )
}

/// Count each bundled advisory once at its highest severity. Artifact groups
/// and platforms can repeat an advisory.
pub(super) fn bundled_total(groups: &[VulnerabilityBundledGroup]) -> Bundled {
    if groups.is_empty() {
        return Bundled::None;
    }
    let mut bands = vec!["critical", "high", "medium", "low", "unrated"];
    let mut ranks: HashMap<&str, usize> = HashMap::new();
    for group in groups {
        let scores: HashMap<_, _> = bundled_scores(group).collect();
        for id in &group.advisory_ids {
            let band =
                scores
                    .get(id.as_str())
                    .map_or("unrated", |score| match score.band.as_str() {
                        "" => severity_band(score.score).unwrap_or("unrated"),
                        "unscored" => "unrated",
                        band => band,
                    });
            let rank = bands
                .iter()
                .position(|known| *known == band)
                .unwrap_or_else(|| {
                    bands.push(band);
                    bands.len() - 1
                });
            ranks
                .entry(id)
                .and_modify(|best| *best = rank.min(*best))
                .or_insert(rank);
        }
    }
    let mut counts = vec![0; bands.len()];
    for rank in ranks.values() {
        counts[*rank] += 1;
    }
    Bundled::Counted(
        ranks.len() as u64,
        spread_text(bands.into_iter().zip(counts)),
    )
}

fn spread_text<'a>(counts: impl Iterator<Item = (&'a str, usize)>) -> String {
    counts
        .filter(|(_, count)| *count > 0)
        .map(|(band, count)| format!("{count} {}", sanitize(band)))
        .collect::<Vec<_>>()
        .join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn states_each_combination_in_the_typescript_words() {
        let counted = |count, spread: &str| Bundled::Counted(count, spread.into());
        for (direct, spread, bundled, expected) in [
            (
                Some(2),
                "1 medium, 1 low",
                counted(159, "13 critical, 1 unrated"),
                Some(
                    "2 advisories affect the package itself (1 medium, 1 low); 159 affect bundled components (13 critical, 1 unrated).",
                ),
            ),
            (
                Some(1),
                "1 high",
                Bundled::None,
                Some("1 advisory affects this version (1 high)."),
            ),
            (
                Some(0),
                "",
                counted(1, "1 low"),
                Some(
                    "1 advisory affects bundled components (1 low); none are known to affect the package itself.",
                ),
            ),
            (
                None,
                "",
                counted(3, ""),
                Some("3 advisories affect bundled components."),
            ),
            (
                Some(2),
                "",
                Bundled::Uncounted,
                Some(
                    "2 advisories affect the package itself; advisories also affect bundled components.",
                ),
            ),
            (
                Some(0),
                "",
                Bundled::Uncounted,
                Some(
                    "Advisories affect bundled components; none are known to affect the package itself.",
                ),
            ),
            (Some(0), "", Bundled::None, None),
        ] {
            assert_eq!(
                affected_outcome(direct, spread, bundled).as_deref(),
                expected
            );
        }
    }
}

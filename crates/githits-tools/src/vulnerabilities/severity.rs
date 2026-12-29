//! The severity of bundled advisories. Several groups and platforms can repeat
//! an advisory, so reports rank each one once, at its highest severity.
use super::project::{bundled_scores, severity_band};
use super::upgrades::Installed;
use crate::sanitize;
use githits_api::VulnerabilityBundledGroup;
use std::cmp::Ordering;
use std::collections::HashMap;

pub(super) const BANDS: [&str; 5] = ["critical", "high", "medium", "low", "unrated"];

#[derive(Clone, Copy)]
pub(super) struct Rated<'a> {
    pub id: &'a str,
    band: &'a str,
    pub score: Option<f64>,
}

impl<'a> Rated<'a> {
    /// A row of which only the most severe advisory is known, for ordering.
    pub fn of(band: &'a str, score: Option<f64>) -> Self {
        Self {
            id: "",
            band,
            score,
        }
    }
}

/// The most severe band first, then the highest score. A band without a name
/// here comes last.
fn compare_severity(a: (&str, Option<f64>), b: (&str, Option<f64>)) -> Ordering {
    let rank = |band: &str| {
        // The backend's name for advisories without a rating.
        let band = if band == "unscored" { "unrated" } else { band };
        BANDS
            .iter()
            .position(|known| *known == band)
            .unwrap_or(BANDS.len())
    };
    rank(a.0)
        .cmp(&rank(b.0))
        .then_with(|| b.1.unwrap_or(-1.).total_cmp(&a.1.unwrap_or(-1.)))
}

fn compare(a: &Rated<'_>, b: &Rated<'_>) -> Ordering {
    compare_severity((a.band, a.score), (b.band, b.score))
}

/// A group's advisories, most severe first, then those the backend sent no
/// severity for.
pub(super) fn ranked_ids(group: &VulnerabilityBundledGroup) -> Vec<&String> {
    let scores: HashMap<_, _> = bundled_scores(&group.component_severity).collect();
    let mut ids: Vec<_> = group.advisory_ids.iter().collect();
    ids.sort_by(|a, b| {
        match (scores.get(a.as_str()), scores.get(b.as_str())) {
            (Some(a), Some(b)) => compare_severity((&a.band, a.score), (&b.band, b.score)),
            (a, b) => b.is_some().cmp(&a.is_some()),
        }
        .then_with(|| a.cmp(b))
    });
    ids
}

fn rated<'a>(group: &Installed<'a>) -> Vec<Rated<'a>> {
    let scores: HashMap<_, _> = bundled_scores(group.severity).collect();
    group
        .ids
        .iter()
        .map(|id| {
            let row = scores.get(id.as_str());
            let score = row.and_then(|row| row.score);
            let band = match row.map(|row| row.band.as_str()) {
                Some("") => severity_band(score).unwrap_or("unrated"),
                None | Some("unscored") => "unrated",
                Some(band) => band,
            };
            Rated { id, band, score }
        })
        .collect()
}

/// The distinct advisories of these groups, most severe first.
pub(super) fn ranked<'a, 'g>(groups: impl IntoIterator<Item = &'g Installed<'a>>) -> Vec<Rated<'a>>
where
    'a: 'g,
{
    let mut best: HashMap<&str, Rated<'a>> = HashMap::new();
    for row in groups.into_iter().flat_map(rated) {
        best.entry(row.id)
            .and_modify(|known| {
                if compare(&row, known).is_lt() {
                    *known = row;
                }
            })
            .or_insert(row);
    }
    let mut rows: Vec<_> = best.into_values().collect();
    rows.sort_by(|a, b| compare(a, b).then_with(|| a.id.cmp(b.id)));
    rows
}

/// The library with the most severe advisory first, then the one with the most.
pub(super) fn compare_libraries(a: &[Rated<'_>], b: &[Rated<'_>]) -> Ordering {
    a.first()
        .zip(b.first())
        .map_or(Ordering::Equal, |(a, b)| compare(a, b))
        .then_with(|| b.len().cmp(&a.len()))
}

/// Such as `3 critical, 30 high`, for ranked advisories.
pub(super) fn spread(rows: &[Rated<'_>]) -> String {
    rows.chunk_by(|a, b| a.band == b.band)
        .map(|own| (own[0].band, own.len() as u64))
        .map(|(band, count)| format!("{count} {}", sanitize(band)))
        .collect::<Vec<_>>()
        .join(", ")
}

pub(super) fn highest(rows: &[Rated<'_>]) -> Option<f64> {
    rows.iter()
        .filter_map(|row| row.score)
        .max_by(f64::total_cmp)
}

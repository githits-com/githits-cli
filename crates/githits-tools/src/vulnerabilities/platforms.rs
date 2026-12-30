//! How text combines the results of one bundled component on several platforms.
//! A release can ship a wheel per platform, each with its own libraries, so a
//! row names several platforms only when its count is true for each of them.
use super::text::{plural, prose};
use super::upgrades::{Installed, distinct, group_by, platform_name};
use crate::sanitize;
use githits_api::VulnerabilityComponentCoverage as Coverage;
use std::collections::BTreeMap;

/// Where a result belongs: a bundled component, its version and a platform.
pub(super) trait At {
    fn component(&self) -> &str;
    fn version(&self) -> &str;
    fn platform(&self) -> &str;

    fn same_place(&self, other: &impl At) -> bool {
        self.component() == other.component()
            && self.version() == other.version()
            && self.platform() == other.platform()
    }
}

impl At for Installed<'_> {
    fn component(&self) -> &str {
        self.component
    }
    fn version(&self) -> &str {
        self.version
    }
    fn platform(&self) -> &str {
        self.platform
    }
}

impl At for githits_api::PackageComponentCoverage {
    fn component(&self) -> &str {
        &self.component
    }
    fn version(&self) -> &str {
        &self.component_version
    }
    fn platform(&self) -> &str {
        &self.platform
    }
}

impl At for Coverage {
    fn component(&self) -> &str {
        &self.component
    }
    fn version(&self) -> &str {
        &self.component_version
    }
    fn platform(&self) -> &str {
        &self.platform
    }
}

/// Names the platforms of a row; empty when it covers every `checked` one.
pub(super) fn platform_names<'a>(
    own: impl IntoIterator<Item = &'a str>,
    checked: &[&str],
) -> String {
    let own = distinct(own);
    if checked.iter().all(|platform| own.contains(platform)) {
        String::new()
    } else {
        own.into_iter()
            .map(platform_name)
            .collect::<Vec<_>>()
            .join(", ")
    }
}

const EVERY_PLATFORM: &str = "  A row without platforms covers every checked platform.";

/// Explains the rows without platforms in a section where others name theirs,
/// once per report: `above` is the section before.
pub(super) fn every_platform_line(names: &[String], above: &[String]) -> Option<String> {
    (names.iter().any(|name| name.is_empty())
        && names.iter().any(|name| !name.is_empty())
        && !above.iter().any(|line| line == EVERY_PLATFORM))
    .then(|| EVERY_PLATFORM.into())
}

/// A section's heading, with the platform when all of its rows have one.
pub(super) fn heading(label: &str, platforms: &[&str]) -> String {
    match platforms {
        [platform] if *platform != "any" => format!("{label} ({})", platform_name(platform)),
        _ => label.into(),
    }
}

/// The first line of a component's row. Affected and possibly affected rows
/// share it, so that a reader can compare them.
pub(super) struct ComponentRow<'a> {
    pub component: &'a str,
    pub version: &'a str,
    /// The row's platforms, when it does not cover every checked one.
    pub platforms: String,
    pub count: usize,
    /// What the count includes, such as `of any severity`.
    pub qualifier: &'a str,
    pub spread: String,
    pub highest: Option<f64>,
}

impl ComponentRow<'_> {
    pub fn line(&self) -> String {
        let mut line = format!("  {} {}", prose(self.component), sanitize(self.version));
        if !self.platforms.is_empty() {
            line.push_str(&format!(" ({})", self.platforms));
        }
        let noun = plural(self.count as u64, "advisory", "advisories");
        line.push_str(&format!(": {} {noun}{}", self.count, self.qualifier));
        if !self.spread.is_empty() {
            line.push_str(&format!(", {}", self.spread));
        }
        line + &highest_note(self.highest)
    }
}

fn highest_note(score: Option<f64>) -> String {
    score.map_or_else(String::new, |score| format!(" (highest {score})"))
}

/// The line of platforms under a larger row that has all of their advisories.
/// `missing` are the ones only the larger row has.
pub(super) fn folded_line<'a>(
    platforms: impl IntoIterator<Item = &'a str>,
    count: usize,
    highest: Option<f64>,
    missing: &[&str],
) -> String {
    let missing = if missing.is_empty() {
        String::new()
    } else {
        let ids: Vec<_> = missing.iter().map(|id| sanitize(id)).collect();
        format!(", all but {}", ids.join(", "))
    };
    format!(
        "    {}: {count} of these advisories{}{missing}",
        platform_names(platforms, &[""]),
        highest_note(highest)
    )
}

/// The entries of each component version, split into rows: platforms share one
/// only when `result` of all their entries is the same.
pub(super) fn merge_platforms<'a, T: At, K: PartialEq>(
    entries: impl IntoIterator<Item = &'a T>,
    result: impl Fn(&[&'a T]) -> K,
) -> Vec<Vec<&'a T>> {
    let scopes = group_by(entries, |entry| {
        (entry.component(), entry.version(), entry.platform())
    });
    group_by(scopes, |((component, version, _), own)| {
        (*component, *version, result(own))
    })
    .into_iter()
    .map(|(_, rows)| rows.into_iter().flat_map(|(_, own)| own).collect())
    .collect()
}

/// A row and the smaller ones that print under it.
pub(super) type Folded<T> = (T, Vec<T>);

/// Put a row under a larger one of the same version that lists all of its
/// advisories with the same flags, when naming the ones it lacks is shorter than
/// repeating the rest. Of several larger rows, the one with the fewest others
/// to name is used. Rows keep their order, also under a larger one.
pub(super) fn fold_rows<'a, T: At>(
    rows: Vec<Vec<&'a T>>,
    result: impl Fn(&[&'a T]) -> BTreeMap<&'a str, String>,
) -> Vec<Folded<Vec<&'a T>>> {
    let results: Vec<_> = rows.iter().map(|row| result(row)).collect();
    let version = |index: usize| {
        rows[index]
            .first()
            .map(|row| (row.component(), row.version()))
    };
    let mut order: Vec<_> = (0..rows.len()).collect();
    order.sort_by_key(|&index| std::cmp::Reverse(results[index].len()));
    // The row each one prints under; itself when it stands alone.
    let mut under: Vec<_> = (0..rows.len()).map(|_| None).collect();
    for index in order {
        let own = &results[index];
        let whole = (0..rows.len())
            .filter(|&other| {
                let larger = &results[other];
                under[other] == Some(other)
                    && version(other) == version(index)
                    && larger.len() > own.len()
                    && larger.len() - own.len() < own.len()
                    && own.iter().all(|(id, flags)| larger.get(id) == Some(flags))
            })
            .min_by_key(|&other| results[other].len());
        under[index] = Some(whole.unwrap_or(index));
    }
    let mut folded: Vec<Vec<_>> = rows.iter().map(|_| Vec::new()).collect();
    let mut whole = Vec::new();
    for (index, row) in rows.into_iter().enumerate() {
        match under[index] {
            Some(other) if other != index => folded[other].push(row),
            _ => whole.push((index, row)),
        }
    }
    whole
        .into_iter()
        .map(|(index, row)| (row, std::mem::take(&mut folded[index])))
        .collect()
}

/// Every platform with a result, affected or not.
pub(super) fn checked_platforms<'a>(
    installed: &[Installed<'a>],
    rows: &'a [Coverage],
) -> Vec<&'a str> {
    distinct(
        installed
            .iter()
            .map(|group| group.platform)
            .chain(rows.iter().map(|row| row.platform.as_str())),
    )
}

/// Every advisory ID on one row, which wraps as a list.
pub(super) fn id_line(ids: &[&str], indent: &str) -> String {
    let ids: Vec<_> = ids.iter().map(|id| sanitize(id)).collect();
    format!("{indent}IDs: {}", ids.join(", "))
}

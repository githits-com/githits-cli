//! Where a bundled file came from. An origin states evidence, never a verdict:
//! text does not compare releases or read a fix into a build.
use super::platforms::{At, platform_names};
use super::upgrades::{Installed, distinct, group_by};
use crate::format::escape_line_value;
use crate::sanitize;
use std::collections::{HashMap, HashSet};

use githits_api::{
    VulnerabilityComponentCoverage as Coverage, VulnerabilityDistributionOrigin as Origin,
};

fn publisher(origin: &Origin) -> &str {
    origin.stream.as_deref().unwrap_or(&origin.distribution)
}

fn label(origin: &Origin, architectures: &[Option<&str>], releases: &[&str]) -> String {
    let package = format!(
        "{} {} {}",
        publisher(origin),
        origin.package_name,
        releases.join(", ")
    );
    let names: Vec<_> = architectures.iter().flatten().copied().collect();
    let architecture = if names.is_empty() {
        String::new()
    } else {
        format!(" ({})", names.join(", "))
    };
    sanitize(&match origin.evidence_kind.as_str() {
        "verified_build" => {
            let builds = if releases.len() > 1 {
                "builds"
            } else {
                "build"
            };
            format!("Verified distribution {builds}: {package}{architecture}")
        }
        "declared_sbom" => format!(
            "The SBOM declares a member from {} package {} {}. GitHits has not checked whether that package includes the fix.",
            publisher(origin),
            origin.package_name,
            origin.release
        ),
        kind => format!(
            "Distribution origin ({}): {package}{architecture}",
            kind.replace('_', " ")
        ),
    })
}

struct Release<'a> {
    origin: &'a Origin,
    /// Where it is, when that is not every platform of the row.
    platforms: String,
    architectures: Vec<Option<&'a str>>,
}

/// The origins of one component row, from the coverage rows of its groups. The
/// same release on several platforms is one label with all of its architectures,
/// and verified builds of one package share one with all of their releases.
pub(super) fn row_labels(groups: &[&Installed<'_>], coverage: &[Coverage]) -> Vec<String> {
    let checked = distinct(groups.iter().map(|group| group.platform));
    let placed = coverage
        .iter()
        .filter(|row| groups.iter().any(|group| group.same_place(*row)))
        .flat_map(|row| {
            row.distribution_origins
                .iter()
                .map(|origin| (row.platform.as_str(), origin))
        });
    release_labels(placed, &checked)
}

/// A label for each release, with its platforms unless it is on all `checked`.
fn release_labels<'a>(
    placed: impl IntoIterator<Item = (&'a str, &'a Origin)>,
    checked: &[&str],
) -> Vec<String> {
    let releases = group_by(placed, |(_, origin)| label(origin, &[], &[&origin.release]))
        .into_iter()
        .map(|(_, same)| Release {
            origin: same[0].1,
            platforms: platform_names(same.iter().map(|(platform, _)| *platform), checked),
            architectures: distinct(
                same.iter()
                    .map(|(_, origin)| origin.architecture.as_deref()),
            ),
        });
    group_by(releases, |release| {
        let mut architectures = release.architectures.clone();
        architectures.sort_unstable();
        let origin = release.origin;
        (
            release.platforms.clone(),
            architectures,
            origin.evidence_kind.as_str(),
            publisher(origin),
            origin.package_name.as_str(),
            (origin.evidence_kind != "verified_build").then_some(origin.release.as_str()),
        )
    })
    .into_iter()
    .map(|(_, builds)| {
        let first = &builds[0];
        let releases: Vec<_> = builds
            .iter()
            .map(|build| build.origin.release.as_str())
            .collect();
        let text = label(first.origin, &first.architectures, &releases);
        if first.platforms.is_empty() {
            text
        } else {
            format!("{}: {text}", first.platforms)
        }
    })
    .collect()
}

/// What an origin says besides its release and files.
fn facts(origin: &Origin) -> impl Iterator<Item = String> {
    [
        ("Source package", &origin.source_package),
        ("Package URL", &origin.purl),
        ("Declared in", &origin.declaration_path),
        ("Original path", &origin.original_path),
    ]
    .into_iter()
    .filter_map(|(label, value)| {
        let value = value.as_ref().filter(|value| !value.is_empty())?;
        Some(format!("{label}: {}", sanitize(value)))
    })
}

/// What the text says about each file it lists, by platform and path.
pub(super) type FileNotes<'a> = HashMap<(&'a str, &'a str), Vec<String>>;

fn package(origin: &Origin) -> impl PartialEq + '_ {
    (
        origin.evidence_kind.as_str(),
        publisher(origin),
        origin.package_name.as_str(),
        origin.source_package.as_deref(),
    )
}

/// The files, by platform and path, that only one package has.
pub(super) fn files_of_one_package<'a>(
    placed: &[(&'a str, &'a Origin)],
) -> HashSet<(&'a str, &'a str)> {
    let files = placed.iter().flat_map(|&(platform, origin)| {
        let paths = origin.member_paths.iter();
        paths.map(move |path| ((platform, path.as_str()), origin))
    });
    group_by(files, |(file, _)| *file)
        .into_iter()
        .filter(|(_, having)| {
            having
                .iter()
                .all(|(_, origin)| package(origin) == package(having[0].1))
        })
        .map(|(file, _)| file)
        .collect()
}

/// The origins of a row's `platforms` in full, each fact once: the releases of a
/// package, then its files and declaration details. A file or detail names its
/// platforms or releases only when it is not in all of them. `notes` has what else
/// the text says about the files it lists: a file that one package has carries
/// that here, and one that several have is left to the list.
pub(super) fn merged_lines<'a>(
    placed: &[(&'a str, &'a Origin)],
    platforms: &[&str],
    indent: &str,
    notes: &FileNotes<'_>,
) -> Vec<String> {
    let packages = group_by(placed.iter().copied(), |(_, origin)| package(origin));
    let single = files_of_one_package(placed);
    let mut lines = Vec::new();
    for (_, own) in packages {
        lines.extend(
            release_labels(own.iter().copied(), platforms)
                .into_iter()
                .map(|label| format!("{indent}{label}")),
        );
        let checked = distinct(own.iter().map(|(platform, _)| *platform));
        let files = own.iter().flat_map(|&(platform, origin)| {
            origin.member_paths.iter().filter_map({
                let single = &single;
                move |path| {
                    let more = notes.get(&(platform, path.as_str()));
                    if more.is_some() && !single.contains(&(platform, path)) {
                        return None;
                    }
                    let text = format!("File: {}", escape_line_value(path));
                    let more = more.map_or(&[][..], Vec::as_slice);
                    Some(((text, more), platform, origin))
                }
            })
        });
        let details = own.iter().flat_map(|&(platform, origin)| {
            facts(origin).map(move |fact| ((fact, &[][..]), platform, origin))
        });
        for ((text, more), having) in group_by(files.chain(details), |(text, _, _)| text.clone()) {
            let on = distinct(having.iter().map(|(_, platform, _)| *platform));
            let releases = distinct(having.iter().map(|(_, _, origin)| origin.release.as_str()));
            let partial = own.iter().any(|(platform, origin)| {
                on.contains(platform) && !releases.contains(&origin.release.as_str())
            });
            let mut only = vec![platform_names(on, &checked)];
            if partial {
                only.push(sanitize(&releases.join(", ")));
            }
            only.extend(more.iter().cloned());
            only.retain(|text| !text.is_empty());
            let only = if only.is_empty() {
                String::new()
            } else {
                format!(" ({})", only.join("; "))
            };
            lines.push(format!("{indent}  {text}{only}"));
        }
    }
    lines
}

fn gap_label(origin: &Origin) -> String {
    let architecture = origin
        .architecture
        .as_ref()
        .map_or_else(String::new, |name| format!(" ({name})"));
    sanitize(&format!(
        "Origin: {} {} {}{architecture}",
        publisher(origin),
        origin.package_name,
        origin.release
    ))
}

fn details(origin: &Origin) -> impl Iterator<Item = String> {
    distinct(&origin.member_paths)
        .into_iter()
        .map(|path| format!("File: {}", escape_line_value(path)))
        .chain(facts(origin))
}

/// The origins of a check. Its message already states a single one, so that adds
/// only its details, and several are told apart by name.
pub(super) fn gap_lines(origins: &[Origin], indent: &str) -> Vec<String> {
    let origins = distinct(origins);
    let headed = origins.len() > 1;
    let mut lines = Vec::new();
    for origin in origins {
        if headed {
            lines.push(format!("{indent}{}", gap_label(origin)));
        }
        let inner = if headed { "  " } else { "" };
        lines.extend(details(origin).map(|line| format!("{indent}{inner}{line}")));
    }
    lines
}

/// The origins of a check whose row has others (`row`). Each is named, since the
/// message need not say which it is about. Its details follow unless the row
/// lists them under a name of their own.
pub(super) fn gap_labels(origins: &[Origin], row: &[Origin]) -> Vec<String> {
    let mut lines = Vec::new();
    for origin in origins {
        let label = gap_label(origin);
        let same: Vec<_> = row.iter().filter(|own| gap_label(own) == label).collect();
        lines.push(label);
        if same != [origin] {
            lines.extend(details(origin).map(|line| format!("  {line}")));
        }
    }
    lines
}

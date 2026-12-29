//! Where a bundled file came from. An origin states evidence, never a verdict:
//! text does not compare releases or read a fix into a build.
use super::platforms::{At, platform_names};
use super::upgrades::{Installed, distinct, group_by};
use crate::sanitize;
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
    let releases = group_by(placed, |(_, origin)| label(origin, &[], &[&origin.release]))
        .into_iter()
        .map(|(_, same)| Release {
            origin: same[0].1,
            platforms: platform_names(same.iter().map(|(platform, _)| *platform), &checked),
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

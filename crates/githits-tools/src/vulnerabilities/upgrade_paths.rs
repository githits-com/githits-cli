//! What the versions verified for the package do for its advisories.
use super::text::plural;
use super::upgrades::distinct;
use crate::sanitize;
use githits_api::VulnerabilityUpgradePathDetail as PathDetail;

fn listed(versions: &[&str], conjunction: &str) -> String {
    let names: Vec<_> = versions.iter().map(|version| sanitize(version)).collect();
    match names.split_last() {
        Some((last, [])) => last.clone(),
        Some((last, rest)) => format!("{} {conjunction} {last}", rest.join(", ")),
        None => String::new(),
    }
}

/// What the opening calls a verified version.
#[derive(Clone, Copy, PartialEq)]
enum PathKind {
    Newer,
    Prerelease,
    Unclassified,
    Older,
    Version,
}

impl PathKind {
    fn of(detail: Option<&PathDetail>) -> Self {
        match detail.map(|path| (path.direction.as_str(), path.prerelease)) {
            Some(("downgrade", _)) => Self::Older,
            Some(("upgrade", Some(true))) => Self::Prerelease,
            Some(("upgrade", Some(false))) => Self::Newer,
            Some(("upgrade", None)) => Self::Unclassified,
            _ => Self::Version,
        }
    }
}

/// The verified versions of one release with their evidence.
pub(super) struct Paths<'a> {
    pub versions: &'a [String],
    pub details: &'a [PathDetail],
}

impl<'a> Paths<'a> {
    fn detail(&self, version: &str) -> Option<&'a PathDetail> {
        self.details.iter().find(|path| path.version == version)
    }

    /// The version an upgrade review compares: the first one the report names.
    pub fn review_target(&self, stated: &[&'a str]) -> Option<&'a str> {
        let has = |version: &&&str| self.versions.iter().any(|path| path == **version);
        stated
            .iter()
            .find(has)
            .copied()
            .or_else(|| self.versions.first().map(String::as_str))
    }

    /// What the verified versions do for the package. Each is unaffected by any
    /// known advisory of the package or a reported bundled one, so it fixes all
    /// of them. None means that no version was verified, not that no fix
    /// exists. `stated` versions are already in the bundled sentence; one that
    /// is not known to be newer and stable, or is another build of the release
    /// an advisory names, is named again with what is known about it.
    pub fn sentence(&self, stated: &[&str], direct: u64, bundled: bool) -> Option<String> {
        if direct == 0 && !bundled {
            return None;
        }
        if self.versions.is_empty() {
            // The bundled sentence says what an upgrade does for those.
            let them = if direct == 1 { "it" } else { "them" };
            return (!bundled).then(|| format!("No upgrade is confirmed to fix {them}."));
        }
        let kind = |version: &str| PathKind::of(self.detail(version));
        let named = |version: &str| {
            self.detail(version)
                .and_then(|path| path.source_named_version.as_deref())
        };
        // Only neighbours share a phrase, which keeps the backend's order.
        let mut groups: Vec<(PathKind, Vec<&str>)> = Vec::new();
        for version in self.versions.iter().map(String::as_str) {
            let kind = kind(version);
            if stated.contains(&version)
                && matches!(kind, PathKind::Newer | PathKind::Version)
                && named(version).is_none()
            {
                continue;
            }
            match groups.last_mut() {
                Some((last, group)) if *last == kind => group.push(version),
                _ => groups.push((kind, vec![version])),
            }
        }
        let shown: Vec<_> = groups
            .iter()
            .flat_map(|(_, group)| group)
            .copied()
            .collect();
        if shown.is_empty() {
            return None;
        }
        let all = match (bundled, direct) {
            (true, _) => "all of these advisories".into(),
            (_, 1) => "it".into(),
            (_, 2) => "both advisories".into(),
            _ => format!("all {direct} advisories"),
        };
        let them = if !bundled && direct == 1 {
            "it"
        } else {
            "them"
        };
        let mut clauses: Vec<_> = groups
            .iter()
            .enumerate()
            .map(|(index, (kind, group))| {
                let clause = self.clause(*kind, group);
                if index == 0 {
                    return format!("{clause} {all}");
                }
                let (first, rest) = clause.split_at(1);
                format!("{}{rest} {them} too", first.to_ascii_lowercase())
            })
            .collect();
        clauses.extend(self.build_clause(&shown, direct == 1 && !bundled));
        let unclassified: Vec<_> = shown
            .iter()
            .copied()
            .filter(|version| {
                self.detail(version)
                    .is_some_and(|path| path.prerelease.is_none())
            })
            .collect();
        // Versions the bundled sentence names are left out above but still verified.
        let has = |wanted: &[PathKind]| self.versions.iter().any(|v| wanted.contains(&kind(v)));
        if !unclassified.is_empty() {
            clauses.push(format!(
                "GitHits could not tell whether {} is a prerelease",
                listed(&unclassified, "or")
            ));
        } else if !has(&[PathKind::Newer, PathKind::Version]) {
            clauses.push(if has(&[PathKind::Older]) {
                "no newer stable release is verified".into()
            } else {
                "no stable release is verified".into()
            });
        }
        Some(format!("{}.", clauses.join("; ")))
    }

    fn clause(&self, kind: PathKind, group: &[&str]) -> String {
        let noun = match kind {
            PathKind::Newer => return format!("Upgrade to {} fixes", listed(group, "or")),
            PathKind::Older => {
                let versions: Vec<_> = group
                    .iter()
                    .map(|version| match self.detail(version) {
                        Some(path) if path.prerelease == Some(true) => {
                            format!("{version} (prerelease)")
                        }
                        _ => (*version).to_owned(),
                    })
                    .collect();
                let versions: Vec<_> = versions.iter().map(String::as_str).collect();
                return format!("Downgrade to {} fixes", listed(&versions, "or"));
            }
            PathKind::Prerelease => "Prerelease",
            PathKind::Unclassified => "Newer version",
            PathKind::Version => "Version",
        };
        let names = listed(group, "and");
        if group.len() == 1 {
            format!("{noun} {names} fixes")
        } else {
            format!("{noun}s {names} fix")
        }
    }

    /// Which releases an advisory names, when these versions are other builds of them.
    fn build_clause(&self, shown: &[&str], single: bool) -> Option<String> {
        let builds: Vec<_> = shown
            .iter()
            .filter_map(|version| {
                Some((
                    *version,
                    self.detail(version)?.source_named_version.as_deref()?,
                ))
            })
            .collect();
        let releases = distinct(builds.iter().map(|(_, release)| *release));
        if releases.is_empty() {
            return None;
        }
        let several = releases.len() > 1;
        let mut siblings = if several {
            "other builds of the same releases".to_owned()
        } else {
            "another build of the same release".to_owned()
        };
        // Beside versions the advisories do name, say which ones are meant.
        if builds.len() < shown.len() {
            let versions: Vec<_> = builds.iter().map(|(version, _)| *version).collect();
            siblings.push_str(&format!(" as {}", listed(&versions, "and")));
        }
        let names = listed(&releases, "and");
        // The backend does not say which of several advisories names a release.
        Some(if single {
            format!("the advisory names {names}, {siblings}")
        } else if several {
            format!("{names}, {siblings}, are each named by an advisory")
        } else {
            format!("an advisory names {names}, {siblings}")
        })
    }

    /// Verified versions whose registry check did not finish. A retry reads
    /// that answer once it is stored.
    pub fn unpublished(&self) -> Option<String> {
        let open: Vec<_> = self
            .versions
            .iter()
            .map(String::as_str)
            .filter(|version| {
                self.detail(version)
                    .is_some_and(|path| path.publication == "not_checked")
            })
            .collect();
        (!open.is_empty()).then(|| {
            format!(
                "GitHits has not finished checking whether {} {} published. Try again shortly.",
                listed(&open, "and"),
                plural(open.len() as u64, "is", "are")
            )
        })
    }
}

/// The TypeScript cases, so that both clients say the same.
#[cfg(test)]
mod tests {
    use super::*;

    fn detail(version: &str) -> PathDetail {
        serde_json::from_value(serde_json::json!({
            "version": version, "direction": "upgrade", "prerelease": false,
            "publication": "published", "source_named_version": null
        }))
        .unwrap()
    }

    fn older(version: &str) -> PathDetail {
        PathDetail {
            direction: "downgrade".into(),
            ..detail(version)
        }
    }

    fn release(prerelease: Option<bool>, path: PathDetail) -> PathDetail {
        PathDetail { prerelease, ..path }
    }

    fn build(version: &str, named: &str) -> PathDetail {
        PathDetail {
            source_named_version: Some(named.into()),
            ..detail(version)
        }
    }

    fn versions(details: &[PathDetail]) -> Vec<String> {
        details.iter().map(|path| path.version.clone()).collect()
    }

    fn sentence(
        details: &[PathDetail],
        stated: &[&str],
        direct: u64,
        bundled: bool,
    ) -> Option<String> {
        let versions = versions(details);
        Paths {
            versions: &versions,
            details,
        }
        .sentence(stated, direct, bundled)
    }

    #[test]
    fn says_what_is_known_about_each_verified_version() {
        let rc = |version| release(Some(true), detail(version));
        let open = |version| release(None, detail(version));
        for (paths, expected) in [
            (
                vec![detail("4.1.0")],
                "Upgrade to 4.1.0 fixes all 4 advisories.",
            ),
            (
                vec![detail("4.1.0"), detail("5.0.0"), detail("6.0.0")],
                "Upgrade to 4.1.0, 5.0.0 or 6.0.0 fixes all 4 advisories.",
            ),
            (
                vec![rc("5.0.0-rc.1"), rc("5.0.0-rc.2")],
                "Prereleases 5.0.0-rc.1 and 5.0.0-rc.2 fix all 4 advisories; no stable release is verified.",
            ),
            (
                vec![older("3.9.0"), release(Some(true), older("3.8.0-rc.1"))],
                "Downgrade to 3.9.0 or 3.8.0-rc.1 (prerelease) fixes all 4 advisories; no newer stable release is verified.",
            ),
            (
                vec![rc("5.0.0-rc.1"), older("3.1.0")],
                "Prerelease 5.0.0-rc.1 fixes all 4 advisories; downgrade to 3.1.0 fixes them too; no newer stable release is verified.",
            ),
            (vec![], "No upgrade is confirmed to fix them."),
            // An unclassified version is never presented as stable, and kinds
            // that alternate keep the backend's order.
            (
                vec![rc("5.0.0-rc.1"), open("5.0.x"), rc("5.1.0-rc.1")],
                "Prerelease 5.0.0-rc.1 fixes all 4 advisories; newer version 5.0.x fixes them too; prerelease 5.1.0-rc.1 fixes them too; GitHits could not tell whether 5.0.x is a prerelease.",
            ),
            (
                vec![release(None, older("3.x"))],
                "Downgrade to 3.x fixes all 4 advisories; GitHits could not tell whether 3.x is a prerelease.",
            ),
        ] {
            assert_eq!(sentence(&paths, &[], 4, false).as_deref(), Some(expected));
        }
        assert_eq!(
            sentence(&[detail("4.1.0")], &[], 1, false).unwrap(),
            "Upgrade to 4.1.0 fixes it."
        );
        assert_eq!(
            sentence(&[detail("4.1.0")], &[], 2, false).unwrap(),
            "Upgrade to 4.1.0 fixes both advisories."
        );
        assert_eq!(
            sentence(&[], &[], 1, false).unwrap(),
            "No upgrade is confirmed to fix it."
        );
        assert_eq!(sentence(&[detail("4.1.0")], &[], 0, false), None);
    }

    #[test]
    fn names_the_release_an_advisory_gives_for_another_build() {
        let jre8 = || build("12.10.2.jre8", "12.10.2.jre11");
        for (paths, direct, expected) in [
            (
                vec![jre8()],
                1,
                "Upgrade to 12.10.2.jre8 fixes it; the advisory names 12.10.2.jre11, another build of the same release.",
            ),
            (
                vec![jre8(), detail("13.2.1.jre8")],
                4,
                "Upgrade to 12.10.2.jre8 or 13.2.1.jre8 fixes all 4 advisories; an advisory names 12.10.2.jre11, another build of the same release as 12.10.2.jre8.",
            ),
            (
                vec![jre8(), build("13.2.1.jre8", "13.2.1.jre11")],
                1,
                "Upgrade to 12.10.2.jre8 or 13.2.1.jre8 fixes it; the advisory names 12.10.2.jre11 and 13.2.1.jre11, other builds of the same releases.",
            ),
            (
                vec![
                    detail("4.1.0"),
                    build("5.0.0.a", "5.0.0.b"),
                    build("6.0.0.a", "6.0.0.b"),
                ],
                4,
                "Upgrade to 4.1.0, 5.0.0.a or 6.0.0.a fixes all 4 advisories; 5.0.0.b and 6.0.0.b, other builds of the same releases as 5.0.0.a and 6.0.0.a, are each named by an advisory.",
            ),
            (
                vec![release(Some(true), jre8())],
                1,
                "Prerelease 12.10.2.jre8 fixes it; the advisory names 12.10.2.jre11, another build of the same release; no stable release is verified.",
            ),
        ] {
            assert_eq!(
                sentence(&paths, &[], direct, false).as_deref(),
                Some(expected)
            );
        }
    }

    #[test]
    fn repeats_a_stated_version_only_to_add_what_is_known_about_it() {
        assert_eq!(sentence(&[], &[], 1, true), None);
        assert_eq!(sentence(&[detail("4.1.0")], &["4.1.0"], 1, true), None);
        for (paths, expected) in [
            (
                [detail("4.1.0"), release(None, detail("5.x"))],
                "Newer version 5.x fixes all of these advisories; GitHits could not tell whether 5.x is a prerelease.",
            ),
            (
                [detail("4.1.0"), build("5.x", "5.y")],
                "Upgrade to 5.x fixes all of these advisories; an advisory names 5.y, another build of the same release.",
            ),
            // A stable version it named still counts as verified.
            (
                [detail("4.1.0"), release(Some(true), detail("5.x"))],
                "Prerelease 5.x fixes all of these advisories.",
            ),
        ] {
            assert_eq!(
                sentence(&paths, &["4.1.0", "5.x"], 1, true).as_deref(),
                Some(expected)
            );
        }
    }

    #[test]
    fn claims_no_direction_without_evidence() {
        let versions = ["3.1.0".to_owned(), "4.1.0".to_owned()];
        let paths = Paths {
            versions: &versions,
            details: &[],
        };
        assert_eq!(
            paths.sentence(&[], 4, false).unwrap(),
            "Versions 3.1.0 and 4.1.0 fix all 4 advisories."
        );
        assert_eq!(paths.unpublished(), None);
    }

    #[test]
    fn asks_for_a_retry_when_the_registry_check_did_not_finish() {
        let open = |version| PathDetail {
            publication: "not_checked".into(),
            ..detail(version)
        };
        let details = [open("4.1.0"), detail("4.2.0"), open("5.0.0")];
        let versions = versions(&details);
        let paths = Paths {
            versions: &versions,
            details: &details,
        };
        assert_eq!(
            paths.unpublished().unwrap(),
            "GitHits has not finished checking whether 4.1.0 and 5.0.0 are published. Try again shortly."
        );
    }

    #[test]
    fn reviews_the_version_the_report_names_first() {
        let versions = ["4.20.0".to_owned(), "5.0.0".to_owned()];
        let paths = Paths {
            versions: &versions,
            details: &[],
        };
        assert_eq!(paths.review_target(&[]), Some("4.20.0"));
        assert_eq!(paths.review_target(&["5.0.0"]), Some("5.0.0"));
        assert_eq!(paths.review_target(&["6.0.0"]), Some("4.20.0"));
    }
}

mod project;
mod statements;
mod text;

pub use githits_api::ChangelogVersionCoverage;
pub(crate) use project::{Notice, analysis_notices, incomplete_notice, project_statement};
pub use statements::ChangelogStatements;
pub use text::{ChangelogSyntax, ChangelogTextOptions};
pub(crate) use text::{date_label, render_notice, render_statements};

use crate::{ApiError, Format, PackageApi, PackageRequest, Target, ToolError};
use githits_api::{
    ChangelogApi, ChangelogEntry, ChangelogGroup, ChangelogRequest, ChangelogTier,
    ChangelogTimeline, ChangelogTimelineMode, DataGroup,
};
use serde::Deserialize;

const EXACT_STATEMENTS_UNAVAILABLE: &str =
    "Exact-version statements aren't available from the public changelog API for this release.";

#[derive(Debug, Deserialize)]
pub struct ChangelogInput {
    pub target: String,
    #[serde(skip_deserializing)]
    pub from_version: Option<String>,
    #[serde(skip_deserializing)]
    pub to_version: Option<String>,
    pub limit: Option<f64>,
    pub omit_bodies: Option<bool>,
    pub verbatim: Option<bool>,
    pub verbose: Option<bool>,
    pub body_lines: Option<f64>,
    pub changes: Option<String>,
    #[serde(default)]
    pub format: Format,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChangelogView {
    Statements,
    Timeline,
    Verbatim,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChangelogMode {
    Latest,
    Exact,
    Range,
}

#[derive(Debug)]
pub struct ChangelogQuery {
    target: Target,
    from_version: Option<String>,
    to_version: Option<String>,
    limit: Option<u8>,
    changes: Option<Changes>,
    view: ChangelogView,
    format: Format,
    body_preview_lines: Option<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Changes {
    Actionable,
    Important,
    All,
}

impl Changes {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Actionable => "actionable",
            Self::Important => "important",
            Self::All => "all",
        }
    }

    fn tiers(self) -> &'static [ChangelogTier] {
        use ChangelogTier::{MustAct, ShouldKnow};
        match self {
            Self::Actionable => &[MustAct],
            Self::Important => &[MustAct, ShouldKnow],
            Self::All => &[],
        }
    }
}

pub(crate) fn parse_changes(raw: Option<&str>) -> Result<Option<Changes>, ToolError> {
    let value = raw.and_then(nonblank).map(str::to_ascii_lowercase);
    match value.as_deref() {
        Some("actionable") => Ok(Some(Changes::Actionable)),
        Some("important") => Ok(Some(Changes::Important)),
        Some("all") => Ok(Some(Changes::All)),
        Some(_) => Err(ToolError::argument(
            "changes must be actionable, important (actionable + should know), or all.",
        )),
        None => Ok(None),
    }
}

impl ChangelogInput {
    pub fn prepare(self) -> Result<ChangelogQuery, ToolError> {
        let target = self.target.trim();
        if target.is_empty() {
            return Err(ToolError::argument(
                "`pkg changelog` requires a package spec (e.g. `npm:express`).",
            ));
        }
        if crate::repository_target::parse_repository_target(target).is_some()
            || ["site:", "http:", "https:"]
                .iter()
                .any(|prefix| target.to_ascii_lowercase().starts_with(prefix))
        {
            return Err(ToolError::argument(
                "`pkg_changelog` is package-only. Use a `registry:name` target such as `npm:express`, not a repository or site coordinate.",
            ));
        }

        let full_notes = self.verbatim == Some(true) || self.verbose == Some(true);
        let timeline = self.omit_bodies == Some(true);
        if full_notes && timeline {
            return Err(ToolError::argument(
                "--no-body / omit_bodies cannot be combined with --verbatim / verbatim or its --verbose / verbose alias.",
            ));
        }
        let body_preview_lines = if full_notes || timeline || self.format == Format::Json {
            None
        } else {
            bounded(self.body_lines, "body_lines")?
        };
        let view = if timeline {
            ChangelogView::Timeline
        } else if full_notes || body_preview_lines.is_some() {
            ChangelogView::Verbatim
        } else {
            ChangelogView::Statements
        };
        let changes = if view == ChangelogView::Statements {
            parse_changes(self.changes.as_deref())?
        } else {
            None
        };

        // Split an interval before invoking the package parser so each endpoint
        // has its own version length limit. A leading npm scope is part of the name.
        let interval = target.rsplit_once('@').filter(|(package, suffix)| {
            suffix.contains("..")
                && package
                    .split_once(':')
                    .is_some_and(|(_, name)| !name.trim().is_empty())
        });
        let (mut target, inline_from, inline_to) = if let Some((package, suffix)) = interval {
            let (from, to) = interval_bounds(suffix)?;
            (Target::parse(package)?, from, to)
        } else {
            (Target::parse(target)?, None, None)
        };
        let registry = target.registry;
        let from = bound(self.from_version.as_deref(), registry, "--from")?;
        let to = bound(self.to_version.as_deref(), registry, "--to")?;
        let limit = bounded(self.limit, "`limit`")?;
        if target.version.is_some() {
            reject_exact_conflicts(from.is_some(), to.is_some(), limit.is_some())?;
        }
        target.version = bound(target.version.as_deref(), registry, "version")?;
        let inline_from = bound(inline_from, registry, "from version")?;
        let inline_to = bound(inline_to, registry, "to version")?;
        if inline_from.is_some() && from.is_some() {
            return Err(ToolError::argument(
                "Positional range already contains a from version. Drop `--from`, or use a bare package target with `--from`.",
            ));
        }
        if inline_to.is_some() && to.is_some() {
            return Err(ToolError::argument(
                "Positional target already contains a to version. Drop `--to`, or use a bare package target with `--to`.",
            ));
        }
        let from_version = inline_from.or(from);
        if from_version.is_some() && limit.is_some() {
            return Err(ToolError::argument(
                "`--limit` / `limit` is a latest-mode input; drop `--limit` for range mode, or drop `--from` / the from bound to cap by count instead.",
            ));
        }
        Ok(ChangelogQuery {
            target,
            from_version,
            to_version: inline_to.or(to),
            limit,
            changes,
            view,
            format: self.format,
            body_preview_lines,
        })
    }
}

fn bounded(value: Option<f64>, name: &str) -> Result<Option<u8>, ToolError> {
    value
        .map(|value| {
            if value.fract() == 0.0 && (1.0..=50.0).contains(&value) {
                Ok(value as u8)
            } else {
                Err(ToolError::argument(format!(
                    "{name} must be an integer between 1 and 50. Got {value}."
                )))
            }
        })
        .transpose()
}

fn interval_bounds(value: &str) -> Result<(Option<&str>, Option<&str>), ToolError> {
    if value.contains("...") {
        return Err(ToolError::argument(format!(
            "Invalid changelog interval '{value}'. Use '..' between endpoints; '...' is not supported."
        )));
    }
    let (from, to) = value.split_once("..").expect("checked range delimiter");
    if to.contains("..") {
        return Err(ToolError::argument(format!(
            "Invalid changelog interval '{value}'. Expected at most one '..' between endpoints."
        )));
    }
    let (from, to) = (nonblank(from), nonblank(to));
    if from.is_none() && to.is_none() {
        return Err(ToolError::argument(
            "Empty changelog interval '@..' is not supported. Provide a from bound, a to bound, or both.",
        ));
    }
    Ok((from, to))
}

fn nonblank(value: &str) -> Option<&str> {
    let value = value.trim();
    (!value.is_empty()).then_some(value)
}

fn bound(raw: Option<&str>, registry: &str, field: &str) -> Result<Option<String>, ToolError> {
    let Some(value) = raw.and_then(nonblank) else {
        return Ok(None);
    };
    crate::pkg_info::normalise_report_version(registry, field, value).map(Some)
}

fn reject_exact_conflicts(from: bool, to: bool, limit: bool) -> Result<(), ToolError> {
    let flags: Vec<_> = [(from, "`--from`"), (to, "`--to`"), (limit, "`limit`")]
        .into_iter()
        .filter_map(|(present, label)| present.then_some(label))
        .collect();
    let joined = match flags.as_slice() {
        [] => return Ok(()),
        [only] => (*only).into(),
        [a, b] => format!("{a} and {b}"),
        [a, b, c] => format!("{a}, {b}, and {c}"),
        _ => unreachable!("three supported options"),
    };
    Err(ToolError::argument(format!(
        "Inline single-release target already selects one release; drop {joined}."
    )))
}

#[derive(Debug)]
pub struct ChangelogOutcome {
    query: ChangelogQuery,
    source: Option<String>,
    entries: Vec<ChangelogEntry>,
    has_changelog: Option<bool>,
    statements: Option<ChangelogStatements>,
}

impl ChangelogQuery {
    pub fn mode(&self) -> ChangelogMode {
        if self.target.version.is_some() {
            ChangelogMode::Exact
        } else if self.from_version.is_some() {
            ChangelogMode::Range
        } else {
            ChangelogMode::Latest
        }
    }

    pub fn body_preview_lines(&self) -> Option<u8> {
        self.body_preview_lines
    }

    /// Keep exact release metadata from package inspection. Only use timeline
    /// statements when the public responses identify the very same note.
    pub async fn run(
        self,
        api: &(impl ChangelogApi + PackageApi),
    ) -> Result<ChangelogOutcome, ToolError> {
        if self.target.version.is_some() {
            return self.exact(api).await;
        }
        let groups = self.timeline_groups();
        let request = self.request(&groups);
        let mut timeline = self.fetch(api, request).await?;
        let expected = if self.from_version.is_some() {
            ChangelogTimelineMode::Range
        } else {
            ChangelogTimelineMode::Latest
        };
        if timeline.mode != expected {
            return Err(malformed());
        }
        let entries = timeline.entries.take().ok_or_else(malformed)?;
        let statements = if self.view == ChangelogView::Statements {
            Some(statements::collect(&self, api, request, &mut timeline, &entries).await?)
        } else {
            None
        };
        Ok(ChangelogOutcome {
            query: self,
            source: timeline.source.and_then(clean_source),
            entries,
            has_changelog: None,
            statements,
        })
    }

    async fn exact(
        self,
        api: &(impl ChangelogApi + PackageApi),
    ) -> Result<ChangelogOutcome, ToolError> {
        let allow_composition =
            self.view == ChangelogView::Statements && self.target.registry != "pub";
        let group = if self.view == ChangelogView::Verbatim || allow_composition {
            DataGroup::ChangelogBody
        } else {
            DataGroup::ChangelogMetadata
        };
        let mut groups = vec![group, DataGroup::VersionRecovery];
        if allow_composition {
            groups.push(DataGroup::RecentChangelogs);
        }
        let report = api
            .package_info(PackageRequest {
                registry: self.target.registry,
                name: &self.target.name,
                version: self.target.version.as_deref(),
                groups: &groups,
            })
            .await
            .map_err(|error| ToolError::from_package_report(error, &self.target))?;
        let resolved_version = report.selected_version.resolved_version;
        let exact = report.selected_version.changelog;
        let source = exact
            .as_ref()
            .and_then(|value| value.detail_source.clone())
            .and_then(clean_source);
        let has_changelog = exact.as_ref().map(|value| value.has_changelog);
        let mut entry = exact.map_or_else(empty_entry, |value| value.entry);
        let mut statements = None;
        let github_url = entry.html_url.as_deref().and_then(github_note_url);
        let release_notes = source.as_deref() == Some("releases")
            && entry.body.as_deref().and_then(nonblank).is_some()
            && github_url.as_ref().is_some_and(github_release_url);
        let immutable_notes = source.as_deref() == Some("changelog_file")
            && github_url.as_ref().is_some_and(immutable_note_url);
        if allow_composition
            && has_changelog == Some(true)
            && entry.version.as_deref() == Some(resolved_version.as_str())
            && (release_notes || immutable_notes)
            && report
                .selected_version
                .recent_changelogs
                .as_ref()
                .is_some_and(|recent| recent.iter().any(|candidate| same_note(&entry, candidate)))
        {
            let mut groups = self.timeline_groups();
            if release_notes {
                groups[0] = ChangelogGroup::EntryBodies;
            }
            let request = ChangelogRequest {
                to_version: Some(&resolved_version),
                limit: Some(1),
                ..self.request(&groups)
            };
            let mut timeline = self.fetch(api, request).await?;
            let candidates = timeline.entries.take().ok_or_else(malformed)?;
            if timeline.mode == ChangelogTimelineMode::Latest
                && timeline.package.registry == report.package.registry
                && timeline.package.name == report.package.name
                && timeline
                    .source
                    .as_deref()
                    .and_then(nonblank)
                    .is_some_and(|value| {
                        source
                            .as_deref()
                            .is_some_and(|expected| value.eq_ignore_ascii_case(expected))
                    })
                && matches!(candidates.as_slice(), [candidate]
                    if same_note(&entry, candidate) && (!release_notes || candidate.body == entry.body))
            {
                statements = Some(
                    statements::collect(&self, api, request, &mut timeline, &candidates).await?,
                );
            }
        }

        entry.version = Some(resolved_version);
        Ok(ChangelogOutcome {
            query: self,
            source,
            entries: vec![entry],
            has_changelog,
            statements,
        })
    }

    fn timeline_groups(&self) -> Vec<ChangelogGroup> {
        if self.view == ChangelogView::Verbatim {
            return vec![ChangelogGroup::EntryBodies];
        }
        let mut groups = vec![ChangelogGroup::Entries];
        if self.view == ChangelogView::Statements {
            groups.extend([
                ChangelogGroup::Statements,
                ChangelogGroup::StatementClassifications,
                ChangelogGroup::StatementCoverage,
            ]);
            if self.format == Format::Json {
                groups.push(ChangelogGroup::StatementFullText);
            }
        }
        groups
    }

    fn request<'a>(&'a self, fields: &'a [ChangelogGroup]) -> ChangelogRequest<'a> {
        ChangelogRequest {
            registry: self.target.registry,
            name: &self.target.name,
            from_version: self.from_version.as_deref(),
            to_version: self.to_version.as_deref(),
            limit: self.limit,
            fields,
            statements_offset: None,
            statements_tiers: self.changes.unwrap_or(Changes::All).tiers(),
        }
    }

    async fn fetch(
        &self,
        api: &impl ChangelogApi,
        request: ChangelogRequest<'_>,
    ) -> Result<ChangelogTimeline, ToolError> {
        api.package_changelog(request).await.map_err(|error| {
            if request.statements_offset.is_some()
                && matches!(&error, ApiError::InvalidRequest { code: Some(code), .. } if code == "VALIDATION_ERROR")
            {
                return changed();
            }
            ToolError::from_package_report(error, &self.target)
        })
    }
}

fn same_note(exact: &ChangelogEntry, candidate: &ChangelogEntry) -> bool {
    exact.version == candidate.version
        && exact.normalized_version.is_some()
        && exact.normalized_version == candidate.normalized_version
        && exact.html_url == candidate.html_url
}

fn github_note_url(value: &str) -> Option<crate::Url> {
    let url = crate::Url::parse(value).ok()?;
    (url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

fn github_release_url(url: &crate::Url) -> bool {
    url.path_segments().is_some_and(|mut parts| {
        parts.nth(2) == Some("releases")
            && parts.next() == Some("tag")
            && parts.next().is_some_and(|tag| !tag.is_empty())
    })
}

// Public GitHub blob links pinned to full object IDs identify immutable notes.
fn immutable_note_url(url: &crate::Url) -> bool {
    url.path_segments().is_some_and(|mut parts| {
        parts.nth(2) == Some("blob")
            && parts.next().is_some_and(|sha| {
                sha.len() == 40 && sha.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
            && parts.next().is_some_and(|name| !name.is_empty())
    })
}

fn empty_entry() -> ChangelogEntry {
    ChangelogEntry {
        version: None,
        normalized_version: None,
        published_at: None,
        html_url: None,
        body: None,
    }
}

fn clean_source(value: String) -> Option<String> {
    nonblank(&value).map(str::to_ascii_lowercase)
}

fn malformed() -> ToolError {
    ToolError::new("PROTOCOL_ERROR", "Malformed changelog evidence.", false)
}

fn changed() -> ToolError {
    ToolError::new(
        "BACKEND_ERROR",
        "Changelog evidence changed during retrieval; classification or note generation may still be in progress. Rerun to retrieve the current view.",
        true,
    )
}

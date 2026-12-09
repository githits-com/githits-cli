use super::{Lifecycle, SearchTextOptions, color, prose};
use crate::Target;
use crate::format::{repository_name, sanitize, source::source_bullet};
use crate::search::source::label;
use githits_api::{
    SearchAlternative, SearchContributor, SearchCoverage, SearchEvidence, SearchIdentity,
    SearchObservation, SearchResolution, SearchSourceStatus, SearchTargetDetails,
};
use std::collections::HashSet;

pub(super) struct Context<'a> {
    records: Vec<Provenance>,
    groups: Vec<Group<'a>>,
    lifecycle: Lifecycle<'a>,
}

#[derive(PartialEq, Eq, Hash)]
struct Provenance {
    // Deduplicate on full identity before rendering shortened revision labels.
    repository: Option<(String, String)>,
    label: String,
    qualifiers: Vec<String>,
}

struct Group<'a> {
    target: String,
    sources_shown: bool,
    lanes: Vec<Lane>,
    resolution: Option<&'a SearchResolution>,
    progress: Option<&'a SearchTargetDetails>,
    constraints: Vec<String>,
    site_suggestions: Vec<&'a str>,
    more_sites: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Searched,
    Waiting,
    Unavailable,
    Ready,
}

struct Lane {
    kind: u8,
    label: String,
    state: State,
    terminal: Option<String>,
    limited: bool,
}

impl<'a> Group<'a> {
    fn new(target: String) -> Self {
        Self {
            target,
            sources_shown: false,
            lanes: Vec::new(),
            resolution: None,
            progress: None,
            constraints: Vec::new(),
            site_suggestions: Vec::new(),
            more_sites: false,
        }
    }

    fn is_preparing(&self) -> bool {
        self.lanes.iter().any(|lane| lane.state == State::Waiting)
            || self
                .progress
                .and_then(|target| target.progress.freshness.as_deref())
                .is_some_and(|state| matches!(state, "pending" | "indexing"))
    }

    fn has_terminal(&self) -> bool {
        self.lanes.iter().any(|lane| lane.terminal.is_some())
    }

    fn mixed(&self) -> bool {
        self.lanes
            .iter()
            .any(|lane| matches!(lane.state, State::Searched | State::Waiting))
    }
}

impl Context<'_> {
    pub(super) fn preparing(&self) -> bool {
        self.groups.iter().any(Group::is_preparing)
    }

    pub(super) fn has_recovery(&self) -> bool {
        self.groups
            .iter()
            .any(|group| group.has_terminal() && !group.mixed())
    }

    pub(super) fn has_mixed_recovery(&self) -> bool {
        self.groups
            .iter()
            .any(|group| group.has_terminal() && group.mixed())
    }

    pub(super) fn has_limited_scope(&self) -> bool {
        self.groups
            .iter()
            .flat_map(|group| &group.lanes)
            .any(|lane| lane.limited || lane.state == State::Unavailable)
    }

    pub(super) fn only_sites(&self) -> bool {
        !self.groups.is_empty()
            && self
                .groups
                .iter()
                .all(|group| group.target.starts_with("site:"))
    }

    pub(super) fn explains_scope(&self) -> bool {
        self.preparing()
            || self.has_limited_scope()
            || self
                .groups
                .iter()
                .flat_map(|group| &group.lanes)
                .any(|lane| lane.state == State::Ready)
    }

    pub(super) fn render(&self, lines: &mut Vec<String>, options: SearchTextOptions) {
        if !self.records.is_empty() {
            lines.push(String::new());
            lines.push("Sources:".into());
            for record in &self.records {
                let details = if record.qualifiers.is_empty() {
                    String::new()
                } else {
                    format!(" ({})", record.qualifiers.join(", "))
                };
                lines.push(source_bullet(
                    &format!("{}{details}", record.label),
                    options.width,
                ));
            }
        }
        let historical = !matches!(self.lifecycle, Lifecycle::Active(_));
        let mut notes = HashSet::new();
        for group in &self.groups {
            if let Some(resolution) = group.resolution {
                for note in preparation_notes(resolution, historical) {
                    if notes.insert(note.clone()) {
                        lines.extend(prose(&note, "  ", options.width));
                    }
                }
            }
        }
        for group in &self.groups {
            render_group(lines, group, options, historical);
        }
    }
}

pub(super) fn project<'a>(obs: &'a SearchObservation, lifecycle: Lifecycle<'a>) -> Context<'a> {
    let mut groups = Vec::new();
    let snapshot = obs.result.as_ref();
    let mut records = Vec::new();
    if let Some(progress) = &obs.progress {
        for details in &progress.targets {
            let progress = &details.progress;
            let target = group_for(
                &mut groups,
                target_label(&progress.requested, progress.target_resolution.as_ref()),
            );
            target.progress = Some(details);
            target.resolution = progress.target_resolution.as_ref();
        }
    }
    if let Some(snapshot) = snapshot {
        let sources = obs.sources.as_ref();
        if let Some(sources) = sources.filter(|sources| !sources.source_status.is_empty()) {
            for extra in &sources.source_status {
                let group = add_row(
                    &mut groups,
                    &mut records,
                    &extra.status,
                    snapshot,
                    &extra.contributors,
                );
                group
                    .site_suggestions
                    .extend(extra.suggested_site_targets.iter().map(String::as_str));
                group.more_sites |= extra.suggested_site_targets_truncated;
            }
        } else {
            for row in &snapshot.source_status {
                add_row(&mut groups, &mut records, row, snapshot, &[]);
            }
        }
    }
    let mut seen = HashSet::new();
    records.retain(|record| {
        seen.insert((
            record.repository.clone(),
            record.label.clone(),
            record.qualifiers.clone(),
        ))
    });
    Context {
        records,
        groups,
        lifecycle,
    }
}

fn group_for<'a, 'b>(groups: &'b mut Vec<Group<'a>>, label: String) -> &'b mut Group<'a> {
    let position = groups
        .iter()
        .position(|group| group.target == label)
        .unwrap_or_else(|| {
            groups.push(Group::new(label));
            groups.len() - 1
        });
    &mut groups[position]
}

fn add_row<'a, 'b>(
    groups: &'b mut Vec<Group<'a>>,
    records: &mut Vec<Provenance>,
    row: &'a SearchSourceStatus,
    snapshot: &SearchEvidence,
    contributors: &[SearchContributor],
) -> &'b mut Group<'a> {
    let requested = row
        .requested_target_label
        .as_deref()
        .unwrap_or(&row.target_label);
    let resolution = row.target_resolution.as_ref();
    let target = target_label(requested, resolution);
    let group = group_for(groups, target);
    group.resolution = resolution.or(group.resolution);
    let first = records.len();
    if contributors.is_empty() {
        let lane = source_lane(row, &group.target);
        if lane.state == State::Searched
            && row.result_count != Some(0)
            && !snapshot.results.is_empty()
        {
            provenance(records, snapshot, row, &group.target);
        }
        group.lanes.push(lane);
    } else {
        let served = resolution.and_then(|resolution| resolution.served.as_ref());
        for contributor in contributors {
            let lane = contributor_lane(contributor, &group.target);
            if lane.state == State::Searched
                && contributor.result_count > 0
                && !snapshot.results.is_empty()
            {
                records.push(contributor_source(contributor, served, &group.target));
            }
            group.lanes.push(lane);
        }
    }
    group.sources_shown |= records.len() > first;
    for (name, values) in [
        (
            "incompatible query features",
            &row.incompatible_query_features,
        ),
        ("ignored query features", &row.ignored_query_features),
        ("incompatible filters", &row.incompatible_filters),
        ("ignored filters", &row.ignored_filters),
    ] {
        if !values.is_empty() {
            group
                .constraints
                .push(format!("{name} ({}): {}", row.source, values.join(", ")));
        }
    }
    group
}

fn target_label(raw: &str, resolution: Option<&SearchResolution>) -> String {
    label(
        raw,
        resolution
            .and_then(|resolution| resolution.requested.as_ref())
            .and_then(|identity| identity.repo_url.as_deref()),
    )
}

fn source_lane(row: &SearchSourceStatus, target: &str) -> Lane {
    let status = row.code_index_state.as_deref();
    let state = match status {
        None | Some("current" | "indexed" | "provisional" | "stale") => State::Searched,
        Some("indexing" | "pending") => State::Waiting,
        _ => State::Unavailable,
    };
    let (kind, label) = match row.source.as_str() {
        "code" => (0, "code".into()),
        "symbol" => (1, "symbols".into()),
        "docs" if target.starts_with("site:") => (3, format!("{target} docs")),
        "docs" => (4, "docs".into()),
        source => (4, source.into()),
    };
    let coverage = coverage(row.coverage.as_ref());
    let provisional = status == Some("provisional");
    let limited = coverage.is_some()
        || !row.incompatible_filters.is_empty()
        || !row.incompatible_query_features.is_empty()
        || matches!(status, Some("stale" | "provisional"));
    Lane {
        kind,
        label: qualify(label, coverage, provisional),
        state,
        limited,
        terminal: status
            .filter(|status| matches!(*status, "not_found" | "unresolvable"))
            .map(str::to_owned),
    }
}

fn contributor_lane(contributor: &SearchContributor, target: &str) -> Lane {
    let repository = contributor.kind == "repository_docs";
    let state = match contributor.state.as_str() {
        "searched" => State::Searched,
        "pending" => State::Waiting,
        "ready" => State::Ready,
        _ => State::Unavailable,
    };
    let label = if repository {
        "repository docs".into()
    } else {
        format!("{} docs", site_name(contributor, target))
    };
    let coverage = coverage(contributor.coverage.as_ref());
    let provisional = contributor.freshness.as_deref() == Some("provisional");
    Lane {
        kind: if repository { 2 } else { 3 },
        state,
        limited: coverage.is_some()
            || matches!(
                contributor.freshness.as_deref(),
                Some("stale" | "provisional")
            ),
        label: qualify(label, coverage, provisional),
        terminal: None,
    }
}

fn qualify(label: String, coverage: Option<String>, provisional: bool) -> String {
    let mut qualifiers = coverage.into_iter().collect::<Vec<_>>();
    if provisional {
        qualifiers.push("provisional".into());
    }
    if qualifiers.is_empty() {
        label
    } else {
        format!("{label} ({})", qualifiers.join("; "))
    }
}

fn coverage(coverage: Option<&SearchCoverage>) -> Option<String> {
    coverage
        .filter(|coverage| matches!(coverage.coverage_state.as_str(), "partial" | "capped"))
        .map(|coverage| {
            format!(
                "{} pages; {}",
                coverage.pages_crawled, coverage.coverage_state
            )
        })
}

fn site_name(value: &SearchContributor, fallback: &str) -> String {
    value
        .site_url
        .as_deref()
        .map(|url| {
            let path = url.split_once("://").map_or(url, |(_, path)| path);
            format!("site:{}", path.trim_end_matches('/'))
        })
        .or_else(|| {
            value.site_key.as_deref().map(|key| {
                if key.starts_with("site:") {
                    key.into()
                } else {
                    format!("site:{key}")
                }
            })
        })
        .unwrap_or_else(|| fallback.into())
}

fn provenance(
    records: &mut Vec<Provenance>,
    snapshot: &SearchEvidence,
    row: &SearchSourceStatus,
    target: &str,
) {
    let resolution = row.target_resolution.as_ref();
    let served = resolution.and_then(|resolution| resolution.served.as_ref());
    let observed = served.and_then(repository_identity);
    let hits = snapshot.results.iter().filter(|hit| {
        let lane_matches = match row.source.as_str() {
            "code" => hit.result_type == "repository_code",
            "symbol" => hit.result_type == "repository_symbol",
            "docs" => hit.result_type == "repository_doc",
            _ => false,
        };
        let hit_target = hit
            .requested_target_label
            .as_deref()
            .unwrap_or(&hit.target_label);
        lane_matches && target_label(hit_target, resolution) == target
    });
    let mut emitted = false;
    for hit in hits {
        let locator = &hit.locator;
        if let (Some(repo), Some(commit)) =
            (locator.repo_url.as_deref(), locator.commit_sha.as_deref())
        {
            let known = observed.is_some_and(|identity| identity == (repo, commit));
            if observed.is_none() || known {
                let git_ref = served
                    .filter(|_| known)
                    .and_then(|identity| identity.git_ref.as_deref());
                records.push(repository_source(
                    repo,
                    commit,
                    git_ref,
                    target,
                    row.code_index_state.as_deref(),
                    row.coverage.as_ref(),
                ));
                emitted = true;
            }
        }
    }
    if !emitted && observed.is_none() {
        let fallback = row.served_target_label.as_deref().unwrap_or(target);
        records.push(Provenance {
            repository: None,
            label: served.and_then(identity_label).unwrap_or_else(|| {
                if target.starts_with("site:") {
                    target.into()
                } else {
                    fallback.into()
                }
            }),
            qualifiers: qualifiers(
                None,
                (fallback != target).then_some(target),
                row.code_index_state.as_deref(),
                row.coverage.as_ref(),
            ),
        });
    }
}

fn contributor_source(
    contributor: &SearchContributor,
    served: Option<&SearchIdentity>,
    target: &str,
) -> Provenance {
    let freshness = contributor.freshness.as_deref();
    let coverage = contributor.coverage.as_ref();
    if contributor.kind == "repository_docs"
        && let (Some(repo), Some(commit)) = (
            contributor.repository_url.as_deref(),
            contributor.commit_sha.as_deref(),
        )
    {
        let git_ref = served
            .filter(|identity| repository_identity(identity) == Some((repo, commit)))
            .and_then(|identity| identity.git_ref.as_deref());
        return repository_source(repo, commit, git_ref, target, freshness, coverage);
    }
    let site = site_name(contributor, target);
    Provenance {
        repository: None,
        qualifiers: qualifiers(
            None,
            (site != target).then_some(target),
            freshness,
            coverage,
        ),
        label: site,
    }
}

fn repository_source(
    repo: &str,
    commit: &str,
    git_ref: Option<&str>,
    target: &str,
    freshness: Option<&str>,
    coverage: Option<&SearchCoverage>,
) -> Provenance {
    let label = format!(
        "{}@{}",
        repository_name(repo),
        commit.chars().take(8).collect::<String>()
    );
    let git_ref = git_ref.filter(|value| {
        !(7..=40).contains(&value.len()) || !value.bytes().all(|byte| byte.is_ascii_hexdigit())
    });
    Provenance {
        repository: Some((repo.into(), commit.into())),
        label,
        qualifiers: qualifiers(
            git_ref,
            (Target::parse(target).is_ok()
                || target
                    .rsplit_once('@')
                    .is_some_and(|(_, reference)| reference != "HEAD"))
            .then_some(target),
            freshness,
            coverage,
        ),
    }
}

fn qualifiers(
    git_ref: Option<&str>,
    requested: Option<&str>,
    freshness: Option<&str>,
    coverage: Option<&SearchCoverage>,
) -> Vec<String> {
    let mut qualifiers = Vec::new();
    if let Some(git_ref) = git_ref {
        qualifiers.push(format!("indexed from ref {git_ref}"));
    }
    if let Some(requested) = requested {
        qualifiers.push(format!("requested: {requested}"));
    }
    match freshness {
        Some("stale" | "fallback_recent") => qualifiers.push("older snapshot".into()),
        Some("provisional") => qualifiers.push("provisional".into()),
        _ => {}
    }
    if let Some(coverage) =
        coverage.filter(|coverage| matches!(coverage.coverage_state.as_str(), "partial" | "capped"))
    {
        qualifiers.push(format!(
            "{} pages, {}",
            coverage.pages_crawled, coverage.coverage_state
        ));
    }
    qualifiers
}

fn repository_identity(identity: &SearchIdentity) -> Option<(&str, &str)> {
    Some((
        identity.repo_url.as_deref()?,
        identity.commit_sha.as_deref()?,
    ))
}

fn identity_label(identity: &SearchIdentity) -> Option<String> {
    if let Some(repo) = identity.repo_url.as_deref() {
        let target = repository_name(repo);
        if let Some(sha) = identity.commit_sha.as_deref() {
            return Some(format!(
                "{target}@{}",
                sha.chars().take(8).collect::<String>()
            ));
        }
        return Some(
            identity
                .git_ref
                .as_deref()
                .map_or(target.clone(), |git_ref| format!("{target}@{git_ref}")),
        );
    }
    let registry = identity.registry.as_deref()?;
    let name = identity.package_name.as_deref()?;
    Some(identity.version.as_deref().map_or_else(
        || format!("{registry}:{name}"),
        |version| format!("{registry}:{name}@{version}"),
    ))
}

fn preparation_notes(resolution: &SearchResolution, historical: bool) -> Vec<String> {
    if resolution.freshness.as_deref() == Some("current") {
        return Vec::new();
    }
    let mut notes = Vec::new();
    if let Some(requested) = resolution
        .resolved_requested
        .as_ref()
        .or(resolution.requested.as_ref())
        && repository_identity(requested).is_some()
        && repository_identity(requested)
            != resolution.served.as_ref().and_then(repository_identity)
        && let Some(requested) = identity_label(requested)
    {
        let observed = resolution
            .requested
            .as_ref()
            .and_then(|identity| identity.kind.as_deref())
            .is_some_and(|kind| matches!(kind, "repo_head" | "repo_default_branch"));
        notes.push(format!(
            "Requested: {requested}{}",
            if observed { " (observed HEAD)" } else { "" }
        ));
    }
    let reason = resolution.freshness_reason.as_deref();
    if matches!(
        reason,
        Some("requested_ref_indexing" | "no_current_fallback")
    ) {
        let indexing = if historical {
            "was being indexed when observed"
        } else {
            "is being indexed"
        };
        if reason == Some("no_current_fallback") && resolution.served.is_none() {
            let availability = if historical {
                "was available then"
            } else {
                "is available yet"
            };
            notes.push(format!(
                "Requested target {indexing}; no current snapshot {availability}."
            ));
        } else {
            notes.push(format!("Requested ref {indexing}."));
        }
    }
    notes
}

fn render_group(
    lines: &mut Vec<String>,
    group: &Group<'_>,
    options: SearchTextOptions,
    historical: bool,
) {
    let mut details = Vec::new();
    let mut lanes = group.lanes.iter().collect::<Vec<_>>();
    lanes.sort_by_key(|lane| lane.kind);
    let by_state = |state| {
        lanes
            .iter()
            .filter(move |lane| lane.state == state)
            .map(|lane| lane.label.as_str())
    };
    let searched = if group.sources_shown {
        Vec::new()
    } else {
        unique(by_state(State::Searched))
    };
    let waiting = unique(by_state(State::Waiting));
    if !searched.is_empty() {
        details.push(format!("searched: {}", searched.join(", ")));
    }
    if !waiting.is_empty() {
        let state = if historical {
            "indexing at last check"
        } else {
            "indexing"
        };
        details.push(format!("{state}: {}", waiting.join(", ")));
    }
    let mixed = group.mixed();
    for lane in lanes.iter().filter(|lane| lane.state == State::Unavailable) {
        let title = match lane.terminal.as_deref() {
            Some("not_found") if mixed => "not found".into(),
            Some("unresolvable") if mixed => "unresolved".into(),
            Some("not_found") => format!("{} not found", family(&group.target)),
            Some("unresolvable") => unresolved(&group.target),
            _ => "unavailable".into(),
        };
        details.push(format!("{title}: {}", lane.label));
    }
    let recovery = group.has_terminal() && !mixed;
    let ready = unique(
        by_state(State::Ready).chain(group.site_suggestions.iter().copied().filter(|_| !recovery)),
    );
    if !ready.is_empty() {
        details.push(format!(
            "available: {}{}",
            ready.join(", "),
            if group.more_sites { ", +more" } else { "" }
        ));
    }
    if let Some(progress) = group.progress {
        let known = [
            ("versions", &progress.available_versions),
            ("refs", &progress.available_refs),
            ("suggested refs", &progress.suggested_refs),
        ];
        let alternatives = known
            .into_iter()
            .filter_map(|(name, values)| format_alternatives(name, values))
            .collect::<Vec<_>>();
        if !alternatives.is_empty() && !recovery {
            details.push(format!("indexed: {}", alternatives.join(", ")));
        }
        if !group.sources_shown
            && details.is_empty()
            && let Some(freshness) = progress.progress.freshness.as_deref()
        {
            details.push(
                match freshness {
                    "current" => "ready",
                    "stale" => "older snapshot",
                    freshness => freshness,
                }
                .into(),
            );
        }
    }
    details.extend(group.constraints.iter().cloned());
    if !details.is_empty() || recovery || !group.sources_shown {
        lines.push(String::new());
        lines.push(color(
            &format!("- {}", sanitize(&group.target)),
            "\x1b[1m",
            options.color,
        ));
    }
    if !details.is_empty() {
        lines.extend(prose(
            &unique(details.iter().map(String::as_str)).join("; "),
            "  ",
            options.width,
        ));
    }
    if recovery {
        let action = if let Some(site) = group.site_suggestions.first() {
            format!("Try: {site}")
        } else {
            match family(&group.target) {
                "package" => "Fix: verify registry coordinate/version; use its public repository for repo-wide search.",
                "repository" => "Fix: verify public repository/ref.",
                "site" => "Fix: verify site host/path.",
                _ => "Fix: verify or replace target.",
            }.into()
        };
        lines.extend(
            prose(&action, "  ", options.width)
                .into_iter()
                .map(|line| color(&line, "\x1b[33m", options.color)),
        );
    }
}

fn family(target: &str) -> &'static str {
    if target.starts_with("site:") {
        "site"
    } else if Target::parse(target).is_ok() {
        "package"
    } else if ["github:", "gitlab:", "codeberg:", "launchpad:", "https://"]
        .iter()
        .any(|prefix| target.starts_with(prefix))
    {
        "repository"
    } else {
        "target"
    }
}

fn unresolved(target: &str) -> String {
    let family = family(target);
    match (family, target.rsplit_once('@')) {
        ("package", Some((name, _))) if !name.ends_with(':') => "version unavailable".into(),
        ("repository", Some(_)) => "repository ref unresolved".into(),
        _ => format!("{family} unresolved"),
    }
}

fn format_alternatives(kind: &str, values: &[SearchAlternative]) -> Option<String> {
    let values = unique(values.iter().map(|alternative| {
        if kind == "versions" {
            alternative.version.as_deref().unwrap_or(&alternative.r#ref)
        } else {
            &alternative.r#ref
        }
    }));
    (!values.is_empty()).then(|| {
        let extra = values.len().saturating_sub(3);
        format!(
            "{kind} {}{}",
            values[..values.len().min(3)].join(", "),
            if extra > 0 {
                format!(" (+{extra} more)")
            } else {
                String::new()
            }
        )
    })
}

fn unique<'a>(values: impl IntoIterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    values
        .into_iter()
        .filter(|value| seen.insert(*value))
        .collect()
}

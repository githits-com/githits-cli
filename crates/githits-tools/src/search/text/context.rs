use super::{Lifecycle, SearchSyntax, SearchTextOptions, color, prose};
use crate::Target;
use crate::format::{repository_name, sanitize, shell_quote, source::source_bullet, wrap_words};
use crate::search::{
    input::parse_target,
    source::{self, label, qualified},
};
use githits_api::{
    SearchContributor, SearchCoverage, SearchEvidence, SearchIdentity, SearchObservation,
    SearchResolution, SearchSourceStatus, SearchTarget, SearchTargetDetails,
};
use std::collections::HashSet;

pub(super) struct Context<'a> {
    records: Vec<Provenance>,
    groups: Vec<Group<'a>>,
    lifecycle: Lifecycle<'a>,
    empty_snapshot: bool,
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
    fresh: Option<String>,
    served: Option<String>,
    fallback: bool,
    lanes: Vec<Lane>,
    resolutions: Vec<&'a SearchResolution>,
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

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum LaneKind {
    Code,
    Symbols,
    RepositoryDocs,
    SiteDocs,
    Docs,
}

struct Lane {
    kind: LaneKind,
    label: String,
    state: State,
    terminal: Option<String>,
    limited: bool,
    result_count: Option<u32>,
    stale: bool,
}

impl<'a> Group<'a> {
    fn new(target: String) -> Self {
        Self {
            target,
            sources_shown: false,
            fresh: None,
            served: None,
            fallback: false,
            lanes: Vec::new(),
            resolutions: Vec::new(),
            progress: None,
            constraints: Vec::new(),
            site_suggestions: Vec::new(),
            more_sites: false,
        }
    }

    fn freshness(&mut self, fresh: Option<String>, served: Option<String>, state: Option<&str>) {
        if self.fallback {
            return;
        }
        if state.is_some_and(source::trust_relevant)
            && served.is_some()
            && fresh.as_deref().unwrap_or(&self.target) != served.as_deref().unwrap_or_default()
        {
            self.fresh = fresh;
            self.served = served;
            self.fallback = true;
        } else {
            self.fresh = self.fresh.take().or(fresh);
            self.served = self.served.take().or(served);
        }
    }

    fn identity(&self) -> String {
        if !self.sources_shown
            && !self.fallback
            && let Some(resolved) = self
                .fresh
                .as_ref()
                .or(self.served.as_ref())
                .filter(|resolved| *resolved != &self.target)
        {
            return format!(
                "{} -> {}",
                self.target,
                related_target(&self.target, resolved)
            );
        }
        self.target.clone()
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

    fn recovery(&self, lifecycle: Lifecycle<'_>, empty_snapshot: bool) -> Option<Recovery> {
        let terminal = self.has_terminal();
        if terminal && self.mixed() {
            return None;
        }
        let alternatives_allowed = terminal
            || matches!(lifecycle, Lifecycle::Terminal(_) | Lifecycle::Unknown)
            || (lifecycle == Lifecycle::Completed
                && empty_snapshot
                && (self.is_preparing() || !self.site_suggestions.is_empty()));
        if alternatives_allowed && let Some(candidate) = recovery_action(self) {
            return Some(candidate);
        }
        terminal.then(|| match family(&self.target) {
            "package" => Recovery::Other("Fix: verify registry coordinate/version; use its public repository for repo-wide search.".into()),
            "repository" => Recovery::RepositoryFix,
            "site" => Recovery::Other("Fix: verify site host/path.".into()),
            _ => Recovery::Other("Fix: verify or replace target.".into()),
        })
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
        self.groups.iter().any(|group| {
            group
                .recovery(self.lifecycle, self.empty_snapshot)
                .is_some()
        })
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

    pub(super) fn render(
        &self,
        lines: &mut Vec<String>,
        options: SearchTextOptions,
        observation: &SearchObservation,
    ) {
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
        let estimates = observation
            .progress
            .as_ref()
            .map_or(&[][..], |p| p.indexing_estimates.as_slice());
        if !estimates.is_empty() {
            lines.push(String::new());
            lines.push("Preparing:".into());
            for entry in estimates {
                crate::indexing::preparation(
                    lines,
                    entry,
                    options.width,
                    historical,
                    self.groups
                        .iter()
                        .flat_map(|g| &g.resolutions)
                        .map(|r| (r.requested.as_ref(), r.resolved_requested.as_ref())),
                );
                for group in &self.groups {
                    if let Some(target) = group.progress
                        && entry.targets.contains(&target.progress.requested)
                        && group
                            .recovery(self.lifecycle, self.empty_snapshot)
                            .is_none()
                        && let Some(summary) = indexed_summary(target, &RefChoices::new(target))
                    {
                        let suffix = if entry.targets.len() > 1 {
                            format!(" for {}", sanitize(&target.progress.requested))
                        } else {
                            String::new()
                        };
                        lines.extend(prose(
                            &format!("Indexed alternatives{suffix}: {summary}"),
                            "    ",
                            options.width,
                        ));
                    }
                }
            }
        }
        let covered = |group: &Group<'_>| {
            group.lanes.is_empty()
                && group
                    .recovery(self.lifecycle, self.empty_snapshot)
                    .is_none()
                && group.progress.is_some_and(|p| {
                    matches!(
                        p.progress.freshness.as_deref(),
                        Some("indexing" | "pending")
                    ) && p.suggested_refs.is_empty()
                        && estimates.iter().any(|e| {
                            e.targets.contains(&p.progress.requested)
                                && p.progress
                                    .target_resolution
                                    .as_ref()
                                    .and_then(|scope| scope.resolved_requested.as_ref())
                                    .and_then(repository_identity)
                                    .is_none_or(|(repo, sha)| {
                                        e.repo_url.as_deref() == Some(repo)
                                            && e.commit_sha.as_deref() == Some(sha)
                                    })
                        })
                })
        };
        let mut notes = HashSet::new();
        for group in self.groups.iter().filter(|group| !covered(group)) {
            for resolution in &group.resolutions {
                for note in preparation_notes(resolution, historical, estimates) {
                    if notes.insert(note.clone()) {
                        let wrapped = wrap_words(&note, options.width, false);
                        if let Some((first, rest)) = wrapped.split_once('\n') {
                            lines.push(first.into());
                            lines.extend(
                                wrap_words(&rest.replace('\n', " "), options.width - 2, false)
                                    .lines()
                                    .map(|line| format!("  {line}")),
                            );
                        } else {
                            lines.push(wrapped);
                        }
                    }
                }
            }
        }
        for group in self.groups.iter().filter(|group| !covered(group)) {
            render_group(
                lines,
                group,
                options,
                historical,
                group.recovery(self.lifecycle, self.empty_snapshot),
            );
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
                false,
            );
            target.progress = Some(details);
            let labels = source::progress_labels(details);
            target.freshness(labels.fresh, labels.served, progress.freshness.as_deref());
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
        for hit in &snapshot.results {
            let repo = hit.locator.repo_url.as_deref();
            let fresh = qualified(hit.fresh_target_label.as_deref(), repo);
            let served = qualified(hit.served_target_label.as_deref(), repo);
            if hit.freshness.as_deref().is_some_and(source::trust_relevant)
                && source::diverges(fresh.as_deref(), served.as_deref())
            {
                let requested = hit
                    .requested_target_label
                    .as_deref()
                    .unwrap_or(&hit.target_label);
                group_for(
                    &mut groups,
                    label(requested, repo),
                    hit.requested_target_label.is_none(),
                )
                .freshness(fresh, served, hit.freshness.as_deref());
            }
        }
    }
    for group in &mut groups {
        if group.resolutions.is_empty()
            && let Some(details) = group.progress
        {
            group
                .resolutions
                .extend(details.progress.target_resolution.as_ref());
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
        empty_snapshot: snapshot.is_some_and(|snapshot| snapshot.results.is_empty()),
    }
}

fn group_for<'a, 'b>(
    groups: &'b mut Vec<Group<'a>>,
    label: String,
    try_alias: bool,
) -> &'b mut Group<'a> {
    let direct = groups.iter().position(|group| group.target == label);
    let alias = || {
        if !try_alias {
            return None;
        }
        let mut matches = groups.iter().enumerate().filter(|(_, group)| {
            group.fresh.as_ref() == Some(&label) || group.served.as_ref() == Some(&label)
        });
        let (index, _) = matches.next()?;
        matches.next().is_none().then_some(index)
    };
    let position = direct.or_else(alias).unwrap_or_else(|| {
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
    let group = group_for(groups, target, row.requested_target_label.is_none());
    group.resolutions.extend(resolution);
    let requested_repo = resolution
        .and_then(|scope| scope.requested.as_ref())
        .and_then(|identity| identity.repo_url.as_deref());
    let fresh_repo = resolution
        .and_then(|scope| scope.resolved_requested.as_ref())
        .and_then(|identity| identity.repo_url.as_deref())
        .or(requested_repo);
    let served_repo = resolution
        .and_then(|scope| scope.served.as_ref())
        .and_then(|identity| identity.repo_url.as_deref())
        .or(requested_repo);
    group.freshness(
        qualified(row.fresh_target_label.as_deref(), fresh_repo),
        qualified(row.served_target_label.as_deref(), served_repo),
        row.code_index_state.as_deref(),
    );
    let first = records.len();
    if contributors.is_empty() {
        let lane = source_lane(row, &group.target);
        if (lane.state == State::Searched || row.result_count.is_some_and(|count| count > 0))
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
    if let Some(served) = resolution.and_then(|scope| scope.served.as_ref())
        && let Some(identity) = repository_identity(served)
    {
        for record in &mut records[first..] {
            if record
                .repository
                .as_ref()
                .is_some_and(|(repo, sha)| (repo.as_str(), sha.as_str()) == identity)
            {
                if let Some(date) = served.committed_at.as_deref().and_then(|v| v.get(..10)) {
                    record.qualifiers.insert(0, format!("committed {date}"));
                }
                if let Some(release) = &served.release_correspondence {
                    record
                        .qualifiers
                        .push(crate::format::source::release_label(release));
                }
            }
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
    let status = row
        .indexing_status
        .as_deref()
        .filter(|state| *state != "indexed")
        .or(row.code_index_state.as_deref());
    let state = match status {
        None | Some("current" | "indexed" | "provisional" | "stale") => State::Searched,
        Some("indexing" | "pending") => State::Waiting,
        _ => State::Unavailable,
    };
    let (kind, label) = match row.source.as_str() {
        "code" => (LaneKind::Code, "code".into()),
        "symbol" => (LaneKind::Symbols, "symbols".into()),
        "docs" if target.starts_with("site:") => (
            LaneKind::SiteDocs,
            format!("{} docs", &target["site:".len()..]),
        ),
        "docs" => (LaneKind::Docs, "docs".into()),
        source => (LaneKind::Docs, source.into()),
    };
    let coverage = coverage(row.coverage.as_ref());
    let provisional = row.code_index_state.as_deref() == Some("provisional");
    let limited = coverage.is_some()
        || !row.incompatible_filters.is_empty()
        || !row.incompatible_query_features.is_empty()
        || matches!(
            row.code_index_state.as_deref(),
            Some("stale" | "provisional")
        );
    Lane {
        kind,
        label: qualify(label, coverage, provisional),
        state,
        limited,
        result_count: row.result_count,
        stale: row.code_index_state.as_deref() == Some("stale"),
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
        let site = site_name(contributor, target);
        let identity = if contributor.site_url.is_some() {
            site.strip_prefix("site:").unwrap_or(&site)
        } else {
            contributor.site_key.as_deref().unwrap_or(&site)
        };
        format!("{identity} docs")
    };
    let coverage = coverage(contributor.coverage.as_ref());
    let provisional = contributor.freshness.as_deref() == Some("provisional");
    Lane {
        kind: if repository {
            LaneKind::RepositoryDocs
        } else {
            LaneKind::SiteDocs
        },
        state,
        limited: coverage.is_some()
            || matches!(
                contributor.freshness.as_deref(),
                Some("stale" | "provisional")
            ),
        label: qualify(label, coverage, provisional),
        result_count: Some(contributor.result_count),
        stale: contributor.freshness.as_deref() == Some("stale"),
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

fn preparation_notes(
    resolution: &SearchResolution,
    historical: bool,
    estimates: &[githits_api::IndexingWorkEstimate],
) -> Vec<String> {
    if resolution.freshness.as_deref() == Some("current") {
        return Vec::new();
    }
    let requested = resolution
        .resolved_requested
        .as_ref()
        .or(resolution.requested.as_ref());
    let alias = resolution.requested.as_ref().and_then(identity_label);
    if estimates.iter().any(|entry| {
        if let Some((repo, sha)) = requested.and_then(repository_identity) {
            entry.kind == "repository"
                && entry.repo_url.as_deref() == Some(repo)
                && entry.commit_sha.as_deref() == Some(sha)
        } else {
            requested.is_none_or(|id| id.commit_sha.is_none())
                && alias
                    .as_ref()
                    .is_some_and(|label| entry.targets.contains(label))
        }
    }) {
        return Vec::new();
    }
    let mut notes = Vec::new();
    if let Some(requested) = requested
        && !repository_identity(requested).is_some_and(|identity| {
            resolution.served.as_ref().is_some_and(|served| {
                repository_identity(served) == Some(identity)
                    && (requested.committed_at.is_none() || served.committed_at.is_some())
            })
        })
        && let Some(label) = identity_label(requested)
    {
        let observed = resolution
            .requested
            .as_ref()
            .and_then(|identity| identity.kind.as_deref())
            .is_some_and(|kind| matches!(kind, "repo_head" | "repo_default_branch"));
        let mut details = Vec::new();
        if requested.commit_sha.is_some()
            && let Some(date) = requested.committed_at.as_deref().and_then(|v| v.get(..10))
        {
            details.push(format!("committed {date}"));
        }
        if observed && requested.commit_sha.is_some() {
            details.push("observed HEAD".into());
        }
        notes.push(if details.is_empty() {
            format!("Requested: {label}")
        } else {
            format!("Requested: {label} ({})", details.join(", "))
        });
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

fn indexed_summary(progress: &SearchTargetDetails, refs: &RefChoices<'_>) -> Option<String> {
    let versions = unique(
        progress
            .available_versions
            .iter()
            .filter_map(|v| v.version.as_deref()),
    );
    let mut indexed = Vec::new();
    if !versions.is_empty() {
        indexed.push(format!("versions {}", limited(&versions, 3)));
    }
    if !refs.indexed.is_empty() {
        indexed.push(format!("refs {}", limited(&refs.indexed, 3)));
    }
    (!indexed.is_empty()).then(|| indexed.join(", "))
}

fn render_group(
    lines: &mut Vec<String>,
    group: &Group<'_>,
    options: SearchTextOptions,
    historical: bool,
    recovery: Option<Recovery>,
) {
    let mut details = Vec::new();
    if !group.sources_shown
        && group.fallback
        && let Some(served) = &group.served
    {
        let served = related_target(&group.target, served);
        let detail = group.fresh.as_ref().map_or_else(
            || format!("{served} (older snapshot)"),
            |fresh| {
                format!(
                    "{served} while {} indexes",
                    related_target(&group.target, fresh)
                )
            },
        );
        details.push(format!("using: {detail}"));
    }
    let mut lanes = group.lanes.iter().collect::<Vec<_>>();
    lanes.sort_by_key(|lane| lane.kind);
    let by_state = |state| {
        lanes
            .iter()
            .filter(move |lane| lane.state == state)
            .map(|lane| lane.label.as_str())
    };
    let searched_labels = lanes
        .iter()
        .filter(|lane| {
            lane.state == State::Searched
                && (!group.sources_shown
                    || (lane.kind == LaneKind::SiteDocs
                        && lane.result_count == Some(0)
                        && lane.limited))
        })
        .map(|lane| {
            if group.sources_shown && lane.stale {
                with_stale_label(&lane.label)
            } else {
                lane.label.clone()
            }
        })
        .collect::<Vec<_>>();
    let searched = unique(searched_labels.iter().map(String::as_str));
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
    let ready = unique(
        by_state(State::Ready).chain(
            group
                .site_suggestions
                .iter()
                .copied()
                .filter(|_| recovery.is_none()),
        ),
    );
    if !ready.is_empty() {
        details.push(format!(
            "available: {}{}",
            ready.join(", "),
            if group.more_sites { ", +more" } else { "" }
        ));
    }
    if let Some(progress) = group.progress {
        let refs = RefChoices::new(progress);
        if matches!(
            recovery,
            None | Some(
                Recovery::RepositoryFix
                    | Recovery::Ref {
                        suggested: true,
                        ..
                    }
            )
        ) && let Some(summary) = indexed_summary(progress, &refs)
        {
            details.push(format!("indexed: {summary}"));
        }
        if matches!(
            recovery,
            None | Some(
                Recovery::RepositoryFix
                    | Recovery::Ref {
                        suggested: false,
                        ..
                    }
            )
        ) && !refs.suggested.is_empty()
        {
            details.push(format!(
                "suggested refs (may need indexing): {}",
                limited(&refs.suggested, 3)
            ));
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
    if !details.is_empty() || recovery.is_some() || !group.sources_shown {
        lines.push(String::new());
        lines.push(color(
            &format!("- {}", sanitize(&group.identity())),
            "\x1b[1m",
            options.color,
        ));
    }
    if !details.is_empty() {
        let detail = unique(details.iter().map(String::as_str)).join("; ");
        lines.extend(
            wrap_words(&detail, options.width - 2, false)
                .lines()
                .map(|line| format!("  {line}")),
        );
    }
    if let Some(recovery) = recovery {
        let action = match recovery {
            Recovery::RepositoryFix => "Fix: verify public repository/ref.".into(),
            Recovery::Other(text) => text,
            Recovery::Ref {
                target,
                suggested,
                others,
            } => {
                let operand = if matches!(options.syntax, SearchSyntax::Cli)
                    && !target
                        .chars()
                        .all(|c| c.is_alphanumeric() || ":/@._+-".contains(c))
                {
                    shell_quote(&target)
                } else {
                    target
                };
                let mut text = format!("Try: {operand}");
                if suggested {
                    text.push_str(" (may need indexing)");
                    if !others.is_empty() {
                        text.push_str(&format!(". Also suggested: {others}"));
                    }
                } else if !others.is_empty() {
                    text.push_str(&format!(" (also indexed: {others})"));
                }
                text
            }
        };
        lines.extend(
            wrap_words(&action, options.width - 2, false)
                .lines()
                .map(|line| color(&format!("  {line}"), "\x1b[33m", options.color)),
        );
    }
}

fn with_stale_label(label: &str) -> String {
    if let Some(label) = label.strip_suffix(')') {
        format!("{label}; older snapshot)")
    } else {
        format!("{label} (older snapshot)")
    }
}

fn related_target<'a>(base: &str, value: &'a str) -> &'a str {
    let base = base.strip_suffix(" latest").unwrap_or(base);
    if let Some((name, reference)) = value.rsplit_once('@')
        && !name.ends_with(':')
        && (base == name
            || base
                .strip_prefix(name)
                .is_some_and(|suffix| suffix.starts_with('@')))
    {
        reference
    } else {
        value
    }
}

enum Recovery {
    RepositoryFix,
    Other(String),
    Ref {
        target: String,
        suggested: bool,
        others: String,
    },
}

struct RefChoices<'a> {
    indexed: Vec<&'a str>,
    suggested: Vec<&'a str>,
}

impl<'a> RefChoices<'a> {
    fn new(progress: &'a SearchTargetDetails) -> Self {
        let mut seen = HashSet::new();
        let indexed = progress
            .available_refs
            .iter()
            .chain(
                progress
                    .available_versions
                    .iter()
                    .filter(|v| v.version.is_none()),
            )
            .map(|v| v.r#ref.as_str())
            .filter(|value| seen.insert(*value))
            .collect();
        let suggested = progress
            .suggested_refs
            .iter()
            .map(|v| v.r#ref.as_str())
            .filter(|value| seen.insert(*value))
            .collect();
        Self { indexed, suggested }
    }

    fn retry(self, target: &str, repo_url: &str) -> Option<Recovery> {
        // Pick a replayable ref before trimming the evidence to the display limit.
        for (mut refs, suggested) in [(self.indexed, false), (self.suggested, true)] {
            let Some(index) = refs.iter().position(|reference| {
                !reference.chars().any(char::is_control)
                    && matches!(parse_target(&format!("{target}@{reference}")),
                    Ok(SearchTarget::Repository { repo_url: url, git_ref: Some(parsed) })
                    if url == repo_url && parsed == *reference)
            }) else {
                continue;
            };
            return Some(Recovery::Ref {
                target: format!("{target}@{}", refs.remove(index)),
                suggested,
                others: limited(&refs, 2),
            });
        }
        None
    }
}

fn recovery_action(group: &Group<'_>) -> Option<Recovery> {
    let (targets, description, truncated) = if !group.site_suggestions.is_empty() {
        (
            group
                .site_suggestions
                .iter()
                .map(|value| value.to_string())
                .collect::<Vec<_>>(),
            "also suggested",
            group.more_sites,
        )
    } else {
        let progress = group.progress?;
        let candidates: Vec<_> = match parse_target(
            group
                .target
                .strip_suffix(" latest")
                .unwrap_or(&group.target),
        )
        .ok()?
        {
            SearchTarget::Package { registry, name, .. } => progress
                .available_versions
                .iter()
                .filter_map(|alternative| {
                    Some(format!(
                        "{registry}:{name}@{}",
                        alternative.version.as_deref()?
                    ))
                })
                .collect(),
            SearchTarget::Repository { repo_url, .. } => {
                let target = repository_name(&repo_url);
                if repo_url.starts_with("https://git.launchpad.net/")
                    && !target.starts_with("launchpad:")
                {
                    return None;
                }
                return RefChoices::new(progress).retry(&target, &repo_url);
            }
            SearchTarget::Site { .. } => return None,
        };
        (candidates, "also indexed", false)
    };
    let candidates = unique(targets.iter().map(String::as_str));
    let first = candidates.first()?;
    let mut additional = candidates
        .iter()
        .skip(1)
        .take(2)
        .map(|value| related_target(&group.target, value).to_owned())
        .collect::<Vec<_>>();
    if candidates.len() > 3 {
        additional.push(format!("+{}", candidates.len() - 3));
    } else if truncated {
        additional.push("+more".into());
    }
    Some(Recovery::Other(if additional.is_empty() {
        format!("Try: {first}")
    } else {
        format!("Try: {first} ({description}: {})", additional.join(", "))
    }))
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

fn limited(values: &[&str], limit: usize) -> String {
    let mut text = values[..values.len().min(limit)].join(", ");
    if text.chars().any(char::is_control) {
        let mut escaped = String::new();
        for c in text.chars() {
            if c.is_control() {
                escaped.extend(c.escape_unicode());
            } else {
                escaped.push(c);
            }
        }
        text = escaped;
    }
    if values.len() > limit {
        text.push_str(&format!(" (+{} more)", values.len() - limit));
    }
    text
}

fn unique<'a>(values: impl IntoIterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    values
        .into_iter()
        .filter(|value| seen.insert(*value))
        .collect()
}

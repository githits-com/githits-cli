use super::output::{compact, nonempty, upper};
use crate::{Url, format::repository_name, pkg_info::parse_registry};
use githits_api::{
    SearchAlternative, SearchContributor, SearchCoverage, SearchIdentity, SearchObservation,
    SearchResolution, SearchSourceDetails, SearchSourceStatus, SearchTargetDetails,
};
use serde_json::{Value, json};

pub(super) struct SourceRow {
    pub payload: Value,
    pub warning: Option<String>,
}

/// Selected `sources` includes all base status fields plus contributor and
/// suggestion evidence. Some observations have only a result snapshot.
pub(super) fn project(obs: &SearchObservation, empty: bool) -> Vec<SourceRow> {
    if let Some(sources) = &obs.sources {
        return sources
            .source_status
            .iter()
            .filter_map(|row| row_payload(&row.status, Some(row), obs.completed, empty))
            .collect();
    }
    obs.result
        .iter()
        .flat_map(|result| &result.source_status)
        .filter_map(|row| row_payload(row, None, obs.completed, empty))
        .collect()
}

fn row_payload(
    row: &SearchSourceStatus,
    extra: Option<&SearchSourceDetails>,
    completed: bool,
    empty: bool,
) -> Option<SourceRow> {
    let provenance = row.target_resolution.as_ref();
    let req_identity = provenance.and_then(|scope| scope.requested.as_ref());
    let fresh_identity = provenance.and_then(|scope| scope.resolved_requested.as_ref());
    let served_identity = provenance.and_then(|scope| scope.served.as_ref());
    let req_repo = req_identity.and_then(|identity| identity.repo_url.as_deref());
    let fresh_repo = fresh_identity
        .and_then(|identity| identity.repo_url.as_deref())
        .or(req_repo);
    let served_repo = served_identity
        .and_then(|identity| identity.repo_url.as_deref())
        .or(req_repo);
    let target = label(&row.target_label, req_repo);
    let requested = qualified(row.requested_target_label.as_deref(), req_repo);
    let fresh = qualified(row.fresh_target_label.as_deref(), fresh_repo);
    let served = qualified(row.served_target_label.as_deref(), served_repo);
    let stale = row.code_index_state.as_deref() == Some("stale")
        && diverges(fresh.as_deref(), served.as_deref());
    let unusual_state = row.code_index_state.as_deref().is_some_and(|state| {
        state != "current" && (state != "stale" || stale) && (!completed || !preparing(state))
    });
    let indexing = row.indexing_status.as_deref().filter(|state| {
        (empty && extra.is_none_or(|e| e.contributors.is_empty()))
            || (*state != "indexed" && !(completed && preparing(state)))
    });
    let release = [req_identity, fresh_identity, served_identity]
        .into_iter()
        .flatten()
        .any(|id| id.release_correspondence.is_some());
    let contributors = extra.and_then(|extra| nonempty(&extra.contributors));
    let coverage = contributors
        .is_none()
        .then(|| lean_coverage(row.coverage.as_ref()))
        .flatten();
    let notes = provenance
        .map(|p| {
            if completed && p.freshness.as_deref() == Some("indexing") {
                Vec::new()
            } else {
                resolution_notes(p, None)
            }
        })
        .unwrap_or_default();
    let suggested_sites = extra.filter(|extra| {
        !extra.suggested_site_targets.is_empty() || extra.suggested_site_targets_truncated
    });
    let issues = [
        (
            "incompatible query features",
            &row.incompatible_query_features,
        ),
        ("ignored query features", &row.ignored_query_features),
        ("incompatible filters", &row.incompatible_filters),
        ("ignored filters", &row.ignored_filters),
    ];
    let note = row.note.as_deref().filter(|note| {
        !(contributors.is_some()
            && row.source == "docs"
            && *note == "Documentation indexing in progress")
    });
    if !(empty
        || contributors.is_some()
        || !notes.is_empty()
        || unusual_state
        || indexing.is_some()
        || release
        || coverage.is_some()
        || suggested_sites.is_some()
        || issues.iter().any(|(_, values)| !values.is_empty())
        || note.is_some())
    {
        return None;
    }
    let chosen = served.as_deref().unwrap_or(&target);
    let display_requested = requested
        .as_ref()
        .filter(|requested| stale || (empty && canonical(requested) != canonical(chosen)));
    let display_fresh = fresh
        .as_ref()
        .filter(|fresh| stale || (empty && canonical(fresh) != canonical(chosen)));
    let display_served = served.as_ref().filter(|served| {
        stale
            || (empty
                && (contributors.is_none()
                    || canonical(served) != canonical(&target)
                    || display_requested.is_some()
                    || display_fresh.is_some()))
    });
    let payload = compact(json!({
        "source": row.source, "targetLabel": target,
        "requestedTarget": display_requested, "freshTarget": display_fresh, "servedTarget": display_served,
        "indexingStatus":upper(indexing), "targetResolution": provenance.filter(|p| release || contributors.is_none() || !resolution_notes(p, None).is_empty()).map(|scope| resolution(scope, None)),
        "codeIndexState": if unusual_state || (empty && contributors.is_none()) { upper(row.code_index_state.as_deref()) } else { None },
        "resultCount": row.result_count.filter(|count| contributors.is_none() && (empty || *count > 0)),
        "ignoredFilters": nonempty(&row.ignored_filters), "incompatibleFilters": nonempty(&row.incompatible_filters),
        "ignoredQueryFeatures": nonempty(&row.ignored_query_features), "incompatibleQueryFeatures": nonempty(&row.incompatible_query_features),
        "suggestedSiteTargets": suggested_sites.map(|extra| &extra.suggested_site_targets),
        "suggestedSiteTargetsTruncated": suggested_sites.map(|extra| extra.suggested_site_targets_truncated),
        "note": note, "coverage": coverage,
        "contributors": contributors.map(|contributors| contributors.iter().map(contributor).collect::<Vec<_>>()),
    }));
    let warning = freshness_warning(
        row.code_index_state.as_deref(),
        display_requested.map(String::as_str),
        display_fresh.map(String::as_str),
        display_served.map(String::as_str),
    )
    .or_else(|| {
        let terminal = row.code_index_state.as_deref().filter(|state| {
            !matches!(*state, "current" | "indexed" | "stale" | "provisional") && !preparing(state)
        });
        let mut reasons = if let Some(state) = terminal {
            let state = state.to_ascii_uppercase();
            vec![note.map_or_else(
                || format!("status {state}"),
                |note| format!("{note} ({state})"),
            )]
        } else if notes.is_empty() {
            Vec::new()
        } else {
            vec![notes.join(" ")]
        };
        if contributors.is_none()
            && let Some(reason) = coverage_warning(row.coverage.as_ref())
        {
            reasons.push(reason);
        }
        if let Some(state) = indexing.filter(|state| {
            !matches!(*state, "indexed" | "stale")
                && Some(*state) != row.code_index_state.as_deref()
        }) {
            reasons.push(format!("indexing status {}", state.to_ascii_uppercase()));
        }
        for (kind, values) in issues {
            if !values.is_empty() {
                reasons.push(format!("{kind} [{}]", values.join(", ")));
            }
        }
        if reasons.is_empty()
            && unusual_state
            && let Some(state) = row.code_index_state.as_deref()
            && !matches!(state, "current" | "indexed" | "stale")
        {
            reasons.push(if state == "provisional" {
                "code index state provisional (still indexing)".into()
            } else {
                format!("code index state {}", state.to_ascii_uppercase())
            });
        }
        let reason = if reasons.is_empty() {
            note?.to_owned()
        } else {
            reasons.join("; ")
        };
        let target = identity_label(req_identity).unwrap_or(target);
        Some(format!("Source '{}' for {target}: {reason}", row.source))
    });
    Some(SourceRow { payload, warning })
}

fn contributor(value: &SearchContributor) -> Value {
    let repo = value.kind == "repository_docs";
    compact(json!({
        "kind": value.kind.to_ascii_uppercase(), "state": value.state.to_ascii_uppercase(),
        "freshness": upper(value.freshness.as_deref()), "resultCount": value.result_count,
        "repositoryUrl": repo.then_some(value.repository_url.as_deref()).flatten(),
        "commitSha": repo.then_some(value.commit_sha.as_deref()).flatten(),
        "siteKey": (!repo).then_some(value.site_key.as_deref()).flatten(),
        "siteUrl": (!repo).then_some(value.site_url.as_deref()).flatten(),
        "coverage": if repo { None } else { value.coverage.as_ref().map(contributor_coverage) },
    }))
}

fn contributor_coverage(coverage: &SearchCoverage) -> Value {
    let mut value = compact(json!({
        "coverageState": coverage.coverage_state.to_ascii_uppercase(),
        "coverageReason": coverage.coverage_reason, "pagesCrawled": coverage.pages_crawled,
        "artifactOverflowPageCount": coverage.artifact_overflow_page_count,
        "estimatedTotalPages": coverage.estimated_total_pages, "note": coverage.note,
    }));
    value["frontierRemaining"] = json!(coverage.frontier_remaining);
    value
}

pub(super) fn lean_coverage(coverage: Option<&SearchCoverage>) -> Option<Value> {
    let coverage = coverage
        .filter(|coverage| matches!(coverage.coverage_state.as_str(), "partial" | "capped"))?;
    Some(compact(json!({
        "coverageState": coverage.coverage_state.to_ascii_uppercase(), "coverageReason": coverage.coverage_reason,
        "pagesCrawled": coverage.pages_crawled, "frontierRemaining": coverage.frontier_remaining,
        "estimatedTotalPages": coverage.estimated_total_pages, "note": coverage.note,
    })))
}

fn coverage_warning(coverage: Option<&SearchCoverage>) -> Option<String> {
    let coverage = coverage
        .filter(|coverage| matches!(coverage.coverage_state.as_str(), "partial" | "capped"))?;
    let mut scale = vec![format!("{} published pages", coverage.pages_crawled)];
    if let Some(frontier) = coverage.frontier_remaining {
        scale.push(format!("{frontier} discovered pages outside this snapshot"));
    } else if let Some(estimated) = coverage.estimated_total_pages {
        scale.push(format!("~{estimated} pages estimated"));
    }
    let description = match (coverage.coverage_state.as_str(), &coverage.note) {
        ("partial", _) => "published docs coverage is partial; evidence may be incomplete".into(),
        (_, Some(note)) => note.clone(),
        _ => {
            let reason = coverage
                .coverage_reason
                .as_deref()
                .map_or_else(String::new, |reason| format!(" ({reason})"));
            format!("published docs coverage is capped{reason}; evidence may be incomplete")
        }
    };
    Some(format!("{description} [{}]", scale.join(", ")))
}

pub(super) fn resolution(scope: &SearchResolution, target: Option<&SearchTargetDetails>) -> Value {
    compact(json!({
        "requested": scope.requested.as_ref().map(identity),
        "resolvedRequested": scope.resolved_requested.as_ref().map(identity),
        "served": scope.served.as_ref().map(identity),
        "freshness": scope.freshness, "freshnessReason": scope.freshness_reason, "indexingRef": scope.indexing_ref,
        "availableVersions": alternatives(target.map_or(&[][..], |target| &target.available_versions)),
        "availableRefs": alternatives(target.map_or(&[][..], |target| &target.available_refs)),
        "suggestedRefs": alternatives(target.map_or(&[][..], |target| &target.suggested_refs)),
    }))
}

fn identity(value: &SearchIdentity) -> Value {
    let mut result = compact(crate::format::source::identity_json(value));
    result["releaseCorrespondence"] = json!(value.release_correspondence);
    result
}

pub(super) fn alternatives(values: &[SearchAlternative]) -> Vec<Value> {
    values
        .iter()
        .map(|value| compact(json!({"ref": value.r#ref, "version": value.version})))
        .collect()
}

fn resolution_notes(scope: &SearchResolution, target: Option<&SearchTargetDetails>) -> Vec<String> {
    let freshness = scope.freshness.as_deref();
    let mut reason = match scope.freshness_reason.as_deref() {
        None | Some("exact_current" | "exact_provisional") => None,
        Some("no_current_fallback") if freshness == Some("fallback_recent") => {
            Some("Serving an older indexed snapshot; current target is still being indexed".into())
        }
        Some("no_current_fallback") => {
            Some("Fresh target is being indexed; no current snapshot is available yet".into())
        }
        Some("ref_resolution_deferred") => {
            Some("Using recent indexed snapshot while branch resolution is deferred".into())
        }
        Some("requested_ref_indexing") => Some("Requested ref is being indexed".into()),
        Some(reason) => Some(format!("freshnessReason={reason}")),
    };
    let request = identity_label(scope.requested.as_ref());
    let fresh = identity_label(scope.resolved_requested.as_ref());
    let served = identity_label(scope.served.as_ref());
    let differs = |value: &str| Some(value) != served.as_deref();
    let mut parts = Vec::new();
    match freshness {
        Some("current") => return Vec::new(),
        Some("fallback_recent" | "indexing" | "unavailable") => {
            parts.push(reason.take().unwrap_or_else(|| {
                match freshness {
                    Some("fallback_recent") => "Using recent indexed snapshot",
                    Some("indexing") => "Fresh target is being indexed",
                    _ => "Target unavailable",
                }
                .into()
            }))
        }
        Some("provisional") => {
            parts.push("provisional (still indexing)".into());
            parts.extend(reason.take());
        }
        _ if freshness.is_some()
            || request.as_deref().is_some_and(differs)
            || fresh.as_deref().is_some_and(differs) =>
        {
            parts.push(format!(
                "target resolution: {}",
                freshness.unwrap_or("unknown")
            ));
        }
        _ => {}
    }
    if !parts.is_empty() {
        for (field, value) in [
            (
                "served",
                served
                    .as_deref()
                    .filter(|_| freshness != Some("unavailable")),
            ),
            (
                "requested",
                request
                    .as_deref()
                    .filter(|_| !matches!(freshness, Some("fallback_recent" | "provisional"))),
            ),
            (
                "fresh",
                fresh.as_deref().filter(|fresh| match freshness {
                    Some("unavailable" | "provisional") => false,
                    Some("fallback_recent" | "indexing") => {
                        Some(strip_short_commit(fresh)) != served.as_deref().map(strip_short_commit)
                    }
                    _ => differs(fresh),
                }),
            ),
            (
                "indexingRef",
                scope
                    .indexing_ref
                    .as_deref()
                    .filter(|_| matches!(freshness, Some("indexing" | "provisional"))),
            ),
        ] {
            if let Some(value) = value {
                parts.push(format!("{field}={value}"));
            }
        }
    }
    let mut notes = Vec::new();
    if !parts.is_empty() {
        parts.extend(reason);
        notes.push(parts.join(" | "));
    }
    if let Some(target) = target {
        notes.extend(retry_notes(target));
    }
    notes
}

fn retry_notes(target: &SearchTargetDetails) -> Vec<String> {
    let labels = |values: &[SearchAlternative]| {
        values
            .iter()
            .map(|value| match &value.version {
                Some(version) => format!("{version}@{}", value.r#ref),
                None => value.r#ref.clone(),
            })
            .collect::<Vec<_>>()
            .join(",")
    };
    let candidates: Vec<_> = [
        ("versions", &target.available_versions),
        ("refs", &target.available_refs),
    ]
    .into_iter()
    .filter(|(_, values)| !values.is_empty())
    .map(|(field, values)| format!("{field}={}", labels(values)))
    .collect();
    let mut notes = Vec::new();
    if !candidates.is_empty() {
        notes.push(format!("queryable now: {}", candidates.join(" | ")));
    }
    if !target.suggested_refs.is_empty() {
        notes.push(format!(
            "suggested refs (may need indexing): {}",
            labels(&target.suggested_refs)
        ));
    }
    notes
}

pub(super) fn progress_resolution_warning(target: &SearchTargetDetails) -> Option<String> {
    let mut notes = target.progress.target_resolution.as_ref().map_or_else(
        || retry_notes(target),
        |scope| resolution_notes(scope, Some(target)),
    );
    notes.extend(coverage_warning(target.progress.coverage.as_ref()));
    (!notes.is_empty()).then(|| notes.join(" "))
}

pub(super) struct ProgressLabels {
    pub requested: String,
    pub fresh: Option<String>,
    pub served: Option<String>,
}

pub(super) fn progress_labels(target: &SearchTargetDetails) -> ProgressLabels {
    let progress = &target.progress;
    let resolution = progress.target_resolution.as_ref();
    fn repo(identity: Option<&SearchIdentity>) -> Option<&str> {
        identity.and_then(|identity| identity.repo_url.as_deref())
    }
    ProgressLabels {
        requested: label(
            &progress.requested,
            repo(resolution.and_then(|value| value.requested.as_ref())),
        ),
        fresh: qualified(
            progress.resolved_requested.as_deref(),
            repo(resolution.and_then(|value| value.resolved_requested.as_ref())),
        ),
        served: qualified(
            progress.served.as_deref(),
            repo(resolution.and_then(|value| value.served.as_ref())),
        ),
    }
}

pub(super) fn progress_freshness_warning(target: &SearchTargetDetails) -> Option<String> {
    let labels = progress_labels(target);
    freshness_warning(
        target.progress.freshness.as_deref(),
        Some(labels.requested.as_str()),
        labels.fresh.as_deref(),
        labels.served.as_deref(),
    )
}

fn strip_short_commit(value: &str) -> &str {
    let suffix = value.rsplit_once(" (commit ").and_then(|(label, suffix)| {
        let sha = suffix.strip_suffix(')')?;
        (sha.len() == 7 && sha.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(label)
    });
    suffix.unwrap_or(value)
}

pub(super) fn trust_relevant(freshness: &str) -> bool {
    freshness == "stale" || preparing(freshness)
}

fn preparing(status: &str) -> bool {
    matches!(status, "indexing" | "pending")
}

pub(super) fn freshness_warning(
    freshness: Option<&str>,
    requested: Option<&str>,
    fresh: Option<&str>,
    served: Option<&str>,
) -> Option<String> {
    if !freshness.is_some_and(trust_relevant) || !diverges(fresh, served) {
        return None;
    }
    Some(format!(
        "requested {}; served older snapshot {} while {} indexes.",
        requested.unwrap_or("requested target"),
        served?,
        fresh?
    ))
}

pub(super) fn diverges(fresh: Option<&str>, served: Option<&str>) -> bool {
    fresh
        .zip(served)
        .is_some_and(|(fresh, served)| canonical(fresh) != canonical(served))
}

fn canonical(value: &str) -> String {
    if let Some((package, version)) = value.rsplit_once('@')
        && let Some((registry, name)) = package.split_once(':')
        && parse_registry(registry).is_ok()
        && !name.is_empty()
        && !version.is_empty()
    {
        let version = version
            .strip_prefix(['v', 'V'])
            .filter(|version| version.starts_with(|ch: char| ch.is_ascii_digit()))
            .unwrap_or(version);
        return format!("{}:{name}@{version}", registry.to_ascii_lowercase());
    }
    label(value, None)
}

pub(super) fn qualified(value: Option<&str>, repo: Option<&str>) -> Option<String> {
    value.map(|value| label(value, repo))
}

pub(super) fn label(value: &str, repo: Option<&str>) -> String {
    if value.starts_with("https://") || value.starts_with("http://") {
        let (url, reference) = value
            .split_once('@')
            .map_or((value, None), |(url, reference)| (url, Some(reference)));
        return repository_label(url, reference);
    }
    if let Some(repo) = repo
        && let Ok(url) = Url::parse(repo)
    {
        let path = url.path().trim_matches('/');
        if value == path {
            return repository_label(repo, None);
        }
        if let Some(reference) = value
            .strip_prefix(path)
            .and_then(|value| value.strip_prefix('@'))
        {
            return repository_label(repo, Some(reference));
        }
    }
    value.to_owned()
}

fn repository_label(repo: &str, reference: Option<&str>) -> String {
    let repo = repository_name(repo);
    reference.map_or_else(|| repo.clone(), |reference| format!("{repo}@{reference}"))
}

fn identity_label(identity: Option<&SearchIdentity>) -> Option<String> {
    let identity = identity?;
    let git_ref = identity.git_ref.as_deref();
    let sha = identity.commit_sha.as_deref();
    let short = |sha: &str| {
        if sha.len() >= 12 && sha.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            sha[..7].to_owned()
        } else {
            sha.to_owned()
        }
    };
    let target = if let (Some(registry), Some(name)) = (&identity.registry, &identity.package_name)
    {
        let version = identity
            .version
            .as_deref()
            .map_or_else(String::new, |version| format!("@{version}"));
        format!("{}:{name}{version}", registry.to_ascii_lowercase())
    } else if let Some(repo) = &identity.repo_url {
        if git_ref.is_none() {
            return Some(repository_label(repo, sha.map(short).as_deref()));
        }
        repository_label(repo, git_ref)
    } else {
        return git_ref
            .or(identity.version.as_deref())
            .or(sha)
            .or(identity.kind.as_deref())
            .map(str::to_owned);
    };
    Some(
        sha.filter(|sha| identity.package_name.is_some() || Some(*sha) != git_ref)
            .map_or_else(
                || target.clone(),
                |sha| format!("{target} (commit {})", short(sha)),
            ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kernel_org_hit_label_replays_the_full_origin_and_ref() {
        let repo = "https://git.kernel.org/pub/scm/git/git.git";
        let target = format!("{repo}@feature/a@b");
        let rendered = label(&target, Some(repo));
        assert_eq!(rendered, target);
        assert_eq!(
            super::super::input::parse_target(&rendered).unwrap(),
            githits_api::SearchTarget::Repository {
                repo_url: repo.into(),
                git_ref: Some("feature/a@b".into()),
            }
        );
    }

    #[test]
    fn progress_warnings_share_copyable_repository_labels_with_the_payload() {
        let repo = "https://github.com/example/project";
        let target = serde_json::from_value(json!({
            "requested":"example/project@main","resolved_requested":"example/project@new","served":"example/project@old","freshness":"indexing",
            "target_resolution":{"requested":{"repo_url":repo},"resolved_requested":{"repo_url":repo},"served":{"repo_url":repo}},
            "available_versions":[],"available_refs":[],"suggested_refs":[]
        })).unwrap();
        let labels = progress_labels(&target);
        assert_eq!(labels.requested, "github:example/project@main");
        assert_eq!(labels.fresh.as_deref(), Some("github:example/project@new"));
        assert_eq!(labels.served.as_deref(), Some("github:example/project@old"));
        assert_eq!(
            progress_freshness_warning(&target).as_deref(),
            Some(
                "requested github:example/project@main; served older snapshot github:example/project@old while github:example/project@new indexes."
            )
        );
    }

    #[test]
    fn healthy_empty_source_rows_keep_status_without_a_warning() {
        for state in ["indexed", "current"] {
            let row = serde_json::from_value(json!({
                "source":"code","target_label":"npm:example@1","result_count":0,"code_index_state":state,
                "ignored_filters":[],"incompatible_filters":[],"ignored_query_features":[],"incompatible_query_features":[]
            })).unwrap();
            let result = row_payload(&row, None, true, true).unwrap();
            assert_eq!(result.payload["codeIndexState"], state.to_ascii_uppercase());
            assert!(result.warning.is_none());
        }
    }

    #[test]
    fn version_normalization_preserves_repository_tags() {
        assert!(!diverges(
            Some("NPM:@example/router@v1.0"),
            Some("npm:@example/router@1.0")
        ));
        assert!(diverges(
            Some("example/router@v1.0"),
            Some("example/router@1.0")
        ));
        assert!(diverges(
            Some("github:example/router@v1.0"),
            Some("github:example/router@1.0")
        ));
        assert!(diverges(
            Some("npm:example@vnext"),
            Some("npm:example@next")
        ));
    }

    #[test]
    fn stale_source_row_retains_the_fresh_and_served_repository_tags() {
        let fresh = "github:example/router@v1.0";
        let served = "github:example/router@1.0";
        let row = serde_json::from_value(json!({
            "source": "code", "target_label": fresh, "requested_target_label": fresh,
            "fresh_target_label": fresh, "served_target_label": served, "code_index_state": "stale",
            "ignored_filters": [], "incompatible_filters": [],
            "ignored_query_features": [], "incompatible_query_features": []
        }))
        .unwrap();
        let result = row_payload(&row, None, true, false).unwrap();
        assert_eq!(result.payload["codeIndexState"], "STALE");
        assert_eq!(result.payload["requestedTarget"], fresh);
        assert_eq!(result.payload["freshTarget"], fresh);
        assert_eq!(result.payload["servedTarget"], served);
        assert_eq!(
            result.warning.unwrap(),
            format!("requested {fresh}; served older snapshot {served} while {fresh} indexes.")
        );
    }

    #[test]
    fn resolution_notes_distinguish_missing_and_differing_identities() {
        let repo = "https://github.com/example/project";
        let served = json!({"repo_url":repo,"git_ref":"main","commit_sha":"abadcaf0123456789"});
        let fresh = json!({"repo_url":repo,"git_ref":"main"});
        let observed = serde_json::from_value(json!({"served":served})).unwrap();
        assert!(resolution_notes(&observed, None).is_empty());
        let known = serde_json::from_value(
            json!({"freshness":"fallback_recent","served":served,"resolved_requested":fresh}),
        )
        .unwrap();
        assert_eq!(
            resolution_notes(&known, None),
            ["Using recent indexed snapshot | served=github:example/project@main (commit abadcaf)"]
        );
        let unknown = serde_json::from_value(json!({"freshness":"unknown","freshness_reason":"new_reason","served":served,"resolved_requested":fresh})).unwrap();
        assert_eq!(
            resolution_notes(&unknown, None),
            [
                "target resolution: unknown | served=github:example/project@main (commit abadcaf) | fresh=github:example/project@main | freshnessReason=new_reason"
            ]
        );
    }
}

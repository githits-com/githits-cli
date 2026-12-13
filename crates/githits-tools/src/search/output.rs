use super::{
    SearchOutcome, SearchQuery, SearchSyntax, active, evidence,
    input::{DEFAULT_LIMIT, DEFAULT_WAIT_MS},
    source,
};
use githits_api::{
    SearchEvidence, SearchFilters, SearchHit, SearchObservation, SearchRequestedTarget,
    SearchSource, SearchTargetDetails,
};
use serde_json::{Value, json};

pub(super) fn project(outcome: &SearchOutcome) -> Value {
    let obs = &outcome.observation;
    let snapshot = obs.result.as_ref();
    let warnings = snapshot.map_or(&obs.query_warnings, |result| &result.query_warnings);
    let hits = snapshot
        .map(|result| result.results.as_slice())
        .unwrap_or_default();
    let source_rows = source::project(obs, obs.completed && hits.is_empty());
    let mut execution_warnings = warnings.clone();
    let mut progress_warnings = Vec::new();
    if !obs.completed
        && let Some(progress) = &obs.progress
    {
        progress_warnings.extend(
            progress
                .targets
                .iter()
                .filter_map(source::progress_freshness_warning),
        );
        progress_warnings.extend(
            progress
                .targets
                .iter()
                .filter_map(source::progress_resolution_warning),
        );
    }
    if outcome.initial.is_some() {
        execution_warnings.extend(hits.iter().filter_map(hits_warning));
        execution_warnings.extend(progress_warnings.iter().cloned());
    }
    execution_warnings.extend(source_rows.iter().filter_map(|row| row.warning.clone()));
    dedup(&mut execution_warnings);
    let page = snapshot.map(|result| &result.page);
    let query = outcome
        .initial
        .as_ref()
        .map(|initial| query(initial, warnings))
        .or_else(|| snapshot.map(status_query));
    let mut result = compact(json!({
        "query": query,
        "partialResults": snapshot.map(|result| result.partial_results),
        "hasMore": page.is_some_and(|page| page.has_more),
        "nextOffset": page.filter(|page| page.has_more).map(|page| page.offset + page.returned),
        "results": hits.iter().map(hit).collect::<Vec<_>>(),
        "warnings": nonempty(&execution_warnings),
        "sourceStatus": (!source_rows.is_empty()).then(|| source_rows.into_iter().map(|row| row.payload).collect::<Vec<_>>()),
        "evidenceNotice": snapshot.and_then(|result| result.evidence_notice.as_deref()),
    }));
    if outcome.initial.is_some() {
        result["completed"] = json!(obs.completed);
        if let Some(search_ref) = &obs.search_ref {
            result["searchRef"] = json!(search_ref);
        }
        if !obs.completed
            && let Some(progress) = progress(obs)
        {
            result["progress"] = progress;
        }
        result
    } else {
        if let Some(snapshot) = snapshot
            && let Some(sources) = nonempty(&snapshot.sources)
        {
            result["sources"] = json!(sources);
        }
        compact(json!({
            "completed": obs.completed, "searchRef": obs.search_ref,
            "progress": if obs.completed { None } else { progress(obs) },
            "result": snapshot.map(|_| result),
            "warnings": nonempty(&progress_warnings),
        }))
    }
}

fn status_query(result: &SearchEvidence) -> Value {
    compact(json!({
        "raw": result.query, "warnings": nonempty(&result.query_warnings), "sources": nonempty(&result.sources),
    }))
}

fn dedup(entries: &mut Vec<String>) {
    let mut seen = std::collections::HashSet::new();
    entries.retain(|entry| seen.insert(entry.clone()));
}

fn query(initial: &SearchQuery, warnings: &[String]) -> Value {
    let request = &initial.request;
    compact(json!({
        "raw": initial.raw_query,
        "compiled": (request.query != initial.raw_query).then_some(&request.query),
        "warnings": nonempty(warnings),
        "sources": request.sources.as_ref().map(|sources| sources.iter().map(|source| match source {
            SearchSource::Docs => "docs", SearchSource::Code => "code", SearchSource::Symbol => "symbol",
        }).collect::<Vec<_>>()),
        "filters": request.filters.as_ref().and_then(filters),
        "allowPartialResults": (!request.allow_partial_results).then_some(false),
        "limit": (request.limit != DEFAULT_LIMIT).then_some(request.limit),
        "offset": (request.offset != 0).then_some(request.offset),
        "waitTimeoutMs": (request.wait_timeout_ms != DEFAULT_WAIT_MS).then_some(request.wait_timeout_ms),
    }))
}

fn filters(filters: &SearchFilters) -> Option<Value> {
    let value = compact(json!({
        "kind": filters.kind.as_deref().map(str::to_ascii_lowercase),
        "category": filters.category.as_deref().map(str::to_ascii_lowercase),
        "pathPrefix": filters.path_prefix,
        "fileIntent": filters.file_intent.as_deref().map(str::to_ascii_lowercase),
        "publicOnly": filters.public_only,
    }));
    (value != json!({})).then_some(value)
}

fn hit(hit: &SearchHit) -> Value {
    let loc = &hit.locator;
    let repo = loc.repo_url.as_deref();
    let freshness = hit.freshness.as_deref();
    let show_freshness = source::diverges(
        hit.fresh_target_label.as_deref(),
        hit.served_target_label.as_deref(),
    ) && freshness.is_some_and(source::trust_relevant);
    let mut result = compact(json!({
        "followUp":hit.read.as_ref().map(|read|evidence::action(read,SearchSyntax::Mcp)),
        "type": hit.result_type,
        "target": source::label(&hit.target_label, repo),
        "requestedTarget": show_freshness.then(|| source::qualified(hit.requested_target_label.as_deref(), repo)).flatten(),
        "freshTarget": show_freshness.then(|| source::qualified(hit.fresh_target_label.as_deref(), repo)).flatten(),
        "servedTarget": show_freshness.then(|| source::qualified(hit.served_target_label.as_deref(), repo)).flatten(),
        "freshness": show_freshness.then(|| upper(freshness)).flatten(),
        "title": hit.title.as_deref().filter(|title| !title.is_empty()),
        "highlights": hit.highlights.as_ref().and_then(|highlights| highlights.title.as_deref()).and_then(nonempty).map(|title| json!({"title":title})),
        "locator": compact(json!({
            "registry": loc.registry, "packageName": loc.package_name, "version": loc.version,
            "pageId": loc.page_id, "docsReadTarget": loc.docs_read_target,
            "sourceKind": upper(loc.source_kind.as_deref()), "sourceUrl": loc.source_url, "repoUrl": loc.repo_url,
            "gitRef": loc.git_ref, "commitSha": loc.commit_sha, "requestedRef": loc.requested_ref,
            "filePath": loc.file_path, "repositoryFilePath": loc.repository_file_path,
            "startLine": loc.start_line, "endLine": loc.end_line,
            "indexedRange": loc.indexed_range.as_ref().map(|range| json!({
                "startLine": range.start_line, "endLine": range.end_line,
            })),
            "symbolContext": loc.symbol_context.as_ref().map(|symbol| compact(json!({
                "name": symbol.name, "qualifiedPath": symbol.qualified_path,
                "relation": symbol.relation, "kind": symbol.kind,
                "definitionRange": symbol.definition_range.as_ref().map(|range| json!({
                    "filePath": range.file_path, "repositoryFilePath": range.repository_file_path,
                    "startLine": range.start_line, "endLine": range.end_line,
                })),
            }))),
            "qualifiedPath": loc.qualified_path.as_ref().filter(|name| Some(*name) != hit.title.as_ref()),
            "kind": loc.kind, "category": loc.category, "language": loc.language,
            "evidenceRange": loc.evidence_range.as_ref().map(|range| compact(json!({
                "startLine": range.start_line, "endLine": range.end_line, "matchLine": range.match_line,
                "rangeKind": range.range_kind, "matchSpansTruncated": range.match_spans_truncated,
            }))),
        })),
    }));
    result["repositoryEvidence"] = json!(
        hit.repository_evidence
            .as_ref()
            .map(|e| evidence::repository(hit, e))
    );
    result["documentationPreview"] = json!(
        hit.documentation_preview
            .as_ref()
            .map(|p| json!({"text":p.text,"highlights":p.highlights}))
    );
    result
}

fn hits_warning(hit: &SearchHit) -> Option<String> {
    let repo = hit.locator.repo_url.as_deref();
    source::freshness_warning(
        hit.freshness.as_deref(),
        source::qualified(hit.requested_target_label.as_deref(), repo).as_deref(),
        source::qualified(hit.fresh_target_label.as_deref(), repo).as_deref(),
        source::qualified(hit.served_target_label.as_deref(), repo).as_deref(),
    )
}

fn progress(obs: &SearchObservation) -> Option<Value> {
    let progress = obs.progress.as_ref()?;
    let status = obs.status.as_deref();
    let wait = crate::indexing::wait(&progress.indexing_estimates, None);
    let next = status.map(|status| {
        if active(status) {
            format!(
                "search_status search_ref={} wait_timeout_ms={wait}",
                json!(obs.search_ref),
            )
        } else {
            "rerun search".into()
        }
    });
    Some(compact(json!({
        "status": upper(status),
        "indexingEstimates":crate::indexing::estimates(&progress.indexing_estimates),
        "targetsReady": progress.targets_ready, "targetsTotal": progress.targets_total,
        "elapsedMs": progress.elapsed_ms, "query": progress.query,
        "requestedSources": nonempty(&progress.requested_sources),
        "targetMode": upper(progress.target_mode.as_deref()),
        "requestedTargets": nonempty(&progress.requested_targets).map(|targets| targets.iter().map(requested_target).collect::<Vec<_>>()),
        "filters": filters(&progress.filters), "limit": progress.limit, "offset": progress.offset,
        "targets": nonempty(&progress.targets).map(|targets| targets.iter().map(progress_target).collect::<Vec<_>>()),
        "expiresAt": obs.expires_at,
        "next": next,
    })))
}

fn requested_target(target: &SearchRequestedTarget) -> Value {
    compact(json!({
        "registry": upper(target.registry.as_deref()), "name": target.name, "version": target.version,
        "repoUrl": target.repo_url, "gitRef": target.git_ref, "site": target.site,
    }))
}

fn progress_target(target: &SearchTargetDetails) -> Value {
    let progress = &target.progress;
    let resolution = progress.target_resolution.as_ref();
    let labels = source::progress_labels(target);
    compact(json!({
        "requested": labels.requested, "resolvedRequested": labels.fresh, "served": labels.served,
        "freshness": upper(progress.freshness.as_deref()), "indexingRef": progress.indexing_ref,
        "requestedRefKind": upper(target.requested_ref_kind.as_deref()),
        "targetResolution": resolution.map(|resolution| source::resolution(resolution, Some(target))),
        "availableVersions": nonempty(&target.available_versions).map(source::alternatives),
        "availableRefs": nonempty(&target.available_refs).map(source::alternatives),
        "suggestedRefs": nonempty(&target.suggested_refs).map(source::alternatives),
        "coverage": source::lean_coverage(progress.coverage.as_ref()),
    }))
}

pub(super) fn compact(mut value: Value) -> Value {
    if let Some(object) = value.as_object_mut() {
        object.retain(|_, value| !value.is_null());
    }
    value
}

pub(super) fn nonempty<T>(values: &[T]) -> Option<&[T]> {
    (!values.is_empty()).then_some(values)
}

pub(super) fn upper(value: Option<&str>) -> Option<String> {
    value.map(str::to_ascii_uppercase)
}

use githits_api::{
    ApiError, ChangelogApi, ChangelogGroup, ChangelogRequest, ChangelogTier, ChangelogTimeline,
    DataGroup, PackageApi, PackageInfo, PackageRequest,
};
use githits_tools::{ChangelogInput, ChangelogSyntax, ChangelogTextOptions, Format};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::Mutex;

const NOTES: &str = "https://github.com/example/project/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/CHANGES.md#L1-L5";

#[derive(Debug)]
enum Call {
    Package {
        version: Option<String>,
        groups: Vec<DataGroup>,
    },
    Timeline {
        registry: String,
        version: Option<String>,
        name: String,
        from: Option<String>,
        to: Option<String>,
        limit: Option<u8>,
        groups: Vec<ChangelogGroup>,
        offset: Option<u32>,
        tiers: Vec<ChangelogTier>,
    },
}

struct Fixture {
    calls: Mutex<Vec<Call>>,
    responses: Mutex<VecDeque<Result<Value, ApiError>>>,
}

impl Fixture {
    fn new(responses: impl IntoIterator<Item = Result<Value, ApiError>>) -> Self {
        Self {
            calls: Mutex::default(),
            responses: Mutex::new(responses.into_iter().collect()),
        }
    }

    fn next<T: serde::de::DeserializeOwned>(&self) -> Result<T, ApiError> {
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected request")
            .map(|wire| serde_json::from_value(wire).unwrap())
    }
}

impl PackageApi for Fixture {
    async fn package_info(&self, request: PackageRequest<'_>) -> Result<PackageInfo, ApiError> {
        self.calls.lock().unwrap().push(Call::Package {
            version: request.version.map(str::to_owned),
            groups: request.groups.to_vec(),
        });
        self.next()
    }
}

impl ChangelogApi for Fixture {
    async fn package_changelog(
        &self,
        request: ChangelogRequest<'_>,
    ) -> Result<ChangelogTimeline, ApiError> {
        self.calls.lock().unwrap().push(Call::Timeline {
            registry: request.registry.to_owned(),
            version: request.version.map(str::to_owned),
            name: request.name.to_owned(),
            from: request.from_version.map(str::to_owned),
            to: request.to_version.map(str::to_owned),
            limit: request.limit,
            groups: request.fields.to_vec(),
            offset: request.statements_offset,
            tiers: request.statements_tiers.to_vec(),
        });
        self.next()
    }
}

fn input(target: &str, format: Format) -> ChangelogInput {
    let format = if format == Format::Json {
        "json"
    } else {
        "text"
    };
    serde_json::from_value(json!({"target":target,"format":format})).unwrap()
}

fn entry(date: &str) -> Value {
    json!({
        "version":"2.0.0","normalized_version":"2.0.0",
        "published_at":date,"html_url":NOTES,
    })
}

fn package() -> Value {
    let exact = entry("2025-03-01T00:00:00Z");
    let recent = entry("2025-03-01T12:34:56Z");
    json!({
        "package":{"registry":"npm","name":"@fixture/example"},
        "selected_version":{
            "resolved_version":"2.0.0","is_latest":false,
            "changelog":{"detail_source":"changelog_file","has_changelog":true,"entry":exact},
            "recent_changelogs":[recent],
        },
    })
}

fn statement(position: u32) -> Value {
    json!({
        "version":"2.0.0","position":position,"source_index":0,"source_position":position,
        "text":"Version change","text_truncated":false,"full_text":"Version change","context":null,
        "classification":{"tier":"should_know","ambiguous":false,"model":"test","formulation":"test"},
    })
}

fn timeline(items: Vec<Value>, total: u32, remaining: u32, next: Option<u32>) -> Value {
    json!({
        "mode":"latest","package":{"registry":"npm","name":"@fixture/example","limit":1,"to_version":"2.0.0"},
        "source":"changelog_file","entries":[entry("2025-03-01T12:34:56Z")],
        "statements":{
            "items":items, "total_count":total,"matching_count":total,
            "remaining_count":remaining,"has_more":next.is_some(),"next_offset":next,
            "coverage":[{"version":"2.0.0","status":"classified","statements_total":total}],
        },
    })
}

fn exact_timeline(items: Vec<Value>, total: u32, remaining: u32, next: Option<u32>) -> Value {
    let mut result = timeline(items, total, remaining, next);
    result["mode"] = json!("exact");
    result["package"].as_object_mut().unwrap().remove("limit");
    result
}

#[tokio::test]
async fn renders_statement_context_and_host_specific_recovery() {
    let mut classified = statement(0);
    classified["heading"] = json!("Breaking changes");
    classified["source"] = json!("CHANGELOG_FILE");
    classified["url"] = json!(NOTES);
    classified["classification"]["tier"] = json!("must_act");
    classified["classification"]["kind"] = json!("CHANGES_BEHAVIOR_OR_DEFAULT");
    classified["classification"]["ambiguous"] = json!(true);
    classified["text"] = json!(
        "- Change the default.\n  - Keep the existing override.\n\n    ```text\n    cfg = old\n    ```"
    );
    classified["text_truncated"] = json!(true);
    classified["context"] = json!({
        "heading":"Configuration",
        "text":"Check the current setting first.",
        "text_truncated":true,
    });
    let mut unclassified = statement(1);
    unclassified["classification"] = Value::Null;
    let api = Fixture::new([Ok(timeline(vec![classified, unclassified], 2, 0, None))]);
    let report = input("npm:@fixture/example", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    for (syntax, hint, recovery) in [
        (
            ChangelogSyntax::Cli,
            "use --json for full text",
            "githits pkg changelog npm:@fixture/example@2.0.0",
        ),
        (
            ChangelogSyntax::Mcp,
            "pass format=\"json\" for full text",
            r#"pkg_changelog {"target":"npm:@fixture/example@2.0.0"}"#,
        ),
    ] {
        let text = report.text(ChangelogTextOptions {
            syntax,
            width: 120,
            color: false,
        });
        assert!(text.contains(&format!("  Changelog: {NOTES}\n")));
        assert!(text.contains("Context for next statement - Configuration\n"));
        assert!(text.contains("    * [!behavior] (uncertain) Change the default.\n"));
        assert!(text.contains(" - Keep the existing override.\n"));
        assert!(text.contains("          ```text\n          cfg = old\n          ```\n"));
        assert!(text.contains(&format!("Context truncated; {hint}.")));
        assert!(text.contains(&format!("Statement truncated; {hint}.")));
        assert!(
            text.lines()
                .any(|line| line == format!("  Please retry later with {recovery}"))
        );
    }
}

#[tokio::test]
async fn exact_statements_keep_package_metadata_and_commit_citations() {
    let mut item = statement(0);
    item["classification"]["tier_confidence"] = json!(1.0);
    item["classification"]["kind_confidence"] = json!(0.875);
    item["source"] = json!("generated");
    item["commits"] = json!(["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]);
    item["commits_omitted"] = json!(4);
    let mut exact = exact_timeline(vec![item], 1, 0, None);
    exact["source"] = json!("package_version");
    exact["statements"]["coverage"][0]["generation"] = json!({"status":"generated"});
    exact["entries"][0]
        .as_object_mut()
        .unwrap()
        .remove("html_url");
    let api = Fixture::new([Ok(package()), Ok(exact)]);
    let response = input("npm:@fixture/example@2", Format::Json)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .json();
    assert_eq!(response["mode"], "exact");
    assert_eq!(response["filter"], json!({"version":"2"}));
    assert_eq!(
        response["entries"]["items"][0]["publishedAt"],
        "2025-03-01T00:00:00Z"
    );
    assert_eq!(response["source"], "changelog_file");
    assert_eq!(response["entries"]["items"][0]["htmlUrl"], NOTES);
    assert_eq!(response["entries"]["items"][0]["hasChangelog"], true);
    assert_eq!(response["statements"]["count"], 1);
    assert_eq!(
        response["statements"]["coverage"][0]["generation"],
        json!({"status":"generated"})
    );
    let classification = &response["statements"]["items"][0]["classification"];
    assert_eq!(classification["tierConfidence"].to_string(), "1");
    assert_eq!(classification["kindConfidence"], 0.875);
    assert_eq!(
        response["statements"]["items"][0]["classification"]["tier"],
        "should_know"
    );
    assert!(response["statements"]["items"][0].get("fullText").is_none());
    assert_eq!(
        response["statements"]["items"][0]["commits"],
        json!(["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"])
    );
    assert_eq!(response["statements"]["items"][0]["commitsOmitted"], 4);
    let calls = api.calls.lock().unwrap();
    assert!(matches!(&calls[..], [
        Call::Package {version: requested, groups: package_groups},
        Call::Timeline {version, from: None, to: None, limit: None, groups, ..}
    ] if requested.as_deref() == Some("2")
        && package_groups == &[DataGroup::ChangelogMetadata, DataGroup::VersionRecovery]
        && version.as_deref() == Some("2.0.0")
        && groups.contains(&ChangelogGroup::StatementFullText)
        && !groups.contains(&ChangelogGroup::EntryBodies)));
}

#[tokio::test]
async fn exact_statement_pages_keep_the_same_release_and_generation_evidence() {
    let mut first = exact_timeline(vec![statement(0)], 2, 1, Some(1));
    first["statements"]["coverage"][0]["generation"] =
        json!({"status":"pending","reason":"generating"});
    let mut next = first.clone();
    next["statements"]["items"] = json!([statement(1)]);
    next["statements"]["next_offset"] = json!(null);
    next["statements"]["has_more"] = json!(false);
    next["statements"]["remaining_count"] = json!(0);
    for changed in [false, true] {
        let mut next = next.clone();
        if changed {
            next["statements"]["coverage"][0]["generation"] = json!({"status":"generated"});
        }
        let api = Fixture::new([Ok(package()), Ok(first.clone()), Ok(next)]);
        let result = input("npm:@fixture/example@2.0.0", Format::Json)
            .prepare()
            .unwrap()
            .run(&api)
            .await;
        assert!(matches!(&api.calls.lock().unwrap()[2],
            Call::Timeline { version, groups, offset: Some(1), .. }
            if version.as_deref() == Some("2.0.0") && !groups.contains(&ChangelogGroup::Entries)));
        if changed {
            assert!(result.unwrap_err().retryable);
        } else {
            assert_eq!(result.unwrap().json()["statements"]["count"], 2);
        }
    }
}

#[tokio::test]
async fn exact_statements_reject_a_different_release() {
    for mismatch in ["entry", "package"] {
        let mut wrong = exact_timeline(vec![statement(0)], 1, 0, None);
        if mismatch == "entry" {
            wrong["entries"][0]["version"] = json!("2.1.0");
        } else {
            wrong["package"]["to_version"] = json!("2.1.0");
        }
        let api = Fixture::new([Ok(package()), Ok(wrong)]);
        let error = input("npm:@fixture/example@2.0.0", Format::Json)
            .prepare()
            .unwrap()
            .run(&api)
            .await
            .unwrap_err();
        assert_eq!(error.code, "PROTOCOL_ERROR");
    }
}

#[tokio::test]
async fn timeline_and_verbatim_avoid_statement_requests() {
    let mut result = package();
    result["selected_version"]["changelog"]["entry"]["body"] = json!("## Notes");
    let api = Fixture::new([Ok(result)]);
    let mut args = input("npm:@fixture/example@2.0.0", Format::Json);
    args.verbatim = Some(true);
    args.changes = Some("ignored".into());
    let response = args.prepare().unwrap().run(&api).await.unwrap().json();
    assert_eq!(response["entries"]["items"][0]["body"], "## Notes");
    assert_eq!(response["filter"], json!({"version":"2.0.0"}));
    assert!(response.get("statements").is_none());
    {
        let calls = api.calls.lock().unwrap();
        assert!(matches!(&calls[..], [Call::Package { groups, .. }]
        if groups == &[DataGroup::ChangelogBody, DataGroup::VersionRecovery]));
    }

    let api = Fixture::new([Ok(timeline(vec![], 0, 0, None))]);
    let mut args = input("npm:@fixture/example@..2.0.0", Format::Text);
    args.omit_bodies = Some(true);
    args.body_lines = Some(-1.0);
    args.limit = Some(1.0);
    let response = args.prepare().unwrap().run(&api).await.unwrap().json();
    assert_eq!(response["filter"], json!({"limit":1,"toVersion":"2.0.0"}));
    assert!(response.get("statements").is_none());
    assert!(matches!(&api.calls.lock().unwrap()[..],
        [Call::Timeline { name, groups, tiers, offset: None, .. }]
        if name == "@fixture/example" && groups == &[ChangelogGroup::Entries] && tiers.is_empty()));
}

#[tokio::test]
async fn range_pages_keep_order_and_derive_collective_assessment() {
    let mut second_row = statement(1);
    second_row["classification"] = json!(null);
    let mut first = timeline(vec![statement(0)], 2, 1, Some(1));
    first["mode"] = json!("range");
    first["package"] = json!({"registry":"npm","name":"@fixture/example","from_version":"1.0.0","to_version":"2.0.0"});
    let mut second = first.clone();
    second["statements"]["items"] = json!([second_row]);
    second["statements"]["next_offset"] = json!(null);
    second["statements"]["has_more"] = json!(false);
    second["statements"]["remaining_count"] = json!(0);
    let api = Fixture::new([Ok(first), Ok(second)]);
    let response = input("npm:@fixture/example@1.0.0..2.0.0", Format::Json)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .json();
    assert_eq!(response["mode"], "range");
    assert_eq!(
        response["statements"]["items"][1]["classificationStatus"],
        "unclassified"
    );
    assert_eq!(
        response["statements"]["coverage"][0]["statementsNotAssessed"],
        1
    );
    assert_eq!(
        response["statements"]["coverage"][0]["status"],
        "not_assessed"
    );
    assert_eq!(
        response["analysis"][0]["retry"]["mcp"]["arguments"]["target"],
        "npm:@fixture/example@2.0.0"
    );
    let calls = api.calls.lock().unwrap();
    assert!(
        matches!(&calls[1], Call::Timeline { from, to, limit: None, groups, offset: Some(1), .. }
        if from.as_deref() == Some("1.0.0") && to.as_deref() == Some("2.0.0")
        && !groups.contains(&ChangelogGroup::Entries))
    );
}

#[tokio::test]
async fn distinguishes_changed_coverage_from_a_nonadvancing_page() {
    for changed in [true, false] {
        let first = timeline(vec![statement(0)], 2, 1, Some(1));
        let mut next = first.clone();
        if changed {
            next["statements"]["total_count"] = json!(3);
        }
        let api = Fixture::new([Ok(first), Ok(next)]);
        let error = input("npm:@fixture/example", Format::Text)
            .prepare()
            .unwrap()
            .run(&api)
            .await
            .unwrap_err();
        assert_eq!(
            error.code,
            if changed {
                "BACKEND_ERROR"
            } else {
                "PROTOCOL_ERROR"
            }
        );
        assert_eq!(error.retryable, changed);
        assert_eq!(api.calls.lock().unwrap().len(), 2);
    }
}

#[tokio::test]
async fn pub_uses_the_same_exact_and_timeline_statement_requests() {
    for version in [Some("2.0.0"), None] {
        let mut page = if version.is_some() {
            exact_timeline(vec![statement(0)], 1, 0, None)
        } else {
            timeline(vec![statement(0)], 1, 0, None)
        };
        page["package"]["registry"] = json!("pub");
        page["package"]["name"] = json!("collection");
        let mut responses = Vec::new();
        if version.is_some() {
            let mut exact = package();
            exact["package"] = json!({"registry":"pub","name":"collection"});
            responses.push(Ok(exact));
        }
        responses.push(Ok(page));
        let api = Fixture::new(responses);
        let target = if version.is_some() {
            "pub:collection@2.0.0"
        } else {
            "pub:collection"
        };
        let report = input(target, Format::Json)
            .prepare()
            .unwrap()
            .run(&api)
            .await
            .unwrap();
        let data = report.json();
        assert_eq!(data["registry"], "pub");
        assert_eq!(data["statements"]["count"], 1);
        assert!(data.get("analysis").is_none());
        assert!(
            matches!(api.calls.lock().unwrap().last(),Some(Call::Timeline{registry,version:requested,groups,..}) if registry=="pub" && requested.as_deref()==version && groups.contains(&ChangelogGroup::Statements))
        );
        for syntax in [ChangelogSyntax::Cli, ChangelogSyntax::Mcp] {
            let text = report.text(ChangelogTextOptions {
                syntax,
                width: 100,
                color: false,
            });
            assert!(text.contains("Version change"), "{text}");
        }
    }
}

#[tokio::test]
async fn recovery_prefers_the_first_suggestion_and_preserves_the_typed_latest_version() {
    let api = Fixture::new([Err(ApiError::VersionNotFound {
        detail: Some("Release not found.".into()),
        available_versions: vec!["2.0.0".into(), "2.1.0".into()],
        latest_version: Some("2.1.0".into()),
    })]);
    let error = input("npm:@fixture/example@9", Format::Json)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap_err()
        .with_version_retry(|target| format!("Retry {target}"));
    let details = error.details.unwrap();
    assert_eq!(details["latestVersion"], "2.1.0");
    assert_eq!(
        details["availablePackageVersions"],
        json!(["2.0.0", "2.1.0"])
    );
    assert_eq!(details["action"], "Retry npm:@fixture/example@2.0.0");
}

#[tokio::test]
async fn exact_release_without_notes_explains_pending_analysis_and_keeps_retry_intact() {
    let mut exact = package();
    let changelog = &mut exact["selected_version"]["changelog"];
    changelog["has_changelog"] = json!(false);
    changelog["detail_source"] = Value::Null;
    changelog["entry"]["html_url"] = Value::Null;
    let mut evidence = exact_timeline(vec![], 0, 0, None);
    evidence["source"] = json!("package_version");
    evidence["statements"]["coverage"][0]["status"] = json!("without_notes");
    evidence["statements"]["coverage"][0]["generation"] =
        json!({"status":"pending","reason":"budget"});
    let api = Fixture::new([Ok(exact), Ok(evidence)]);
    let report = input("npm:@fixture/example@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    let output = report.json();
    assert_eq!(output["entries"]["items"][0]["hasChangelog"], false);
    assert_eq!(output["analysis"][0]["reason"], "budget");
    assert_eq!(output["analysis"][0]["kind"], "commit_analysis_incomplete");
    for (syntax, retry) in [
        (
            ChangelogSyntax::Cli,
            "githits pkg changelog npm:@fixture/example@2.0.0",
        ),
        (
            ChangelogSyntax::Mcp,
            r#"pkg_changelog {"target":"npm:@fixture/example@2.0.0"}"#,
        ),
    ] {
        let text = report.text(ChangelogTextOptions {
            syntax,
            width: 40,
            color: false,
        });
        assert!(
            text.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .contains("GitHits couldn't queue or confirm commit analysis.")
        );
        assert!(
            text.lines()
                .any(|line| line == format!("  Please retry later with {retry}"))
        );
        assert_eq!(text.matches("Upstream release notes").count(), 1);
        assert!(!text.contains("budget"));
    }
}

#[tokio::test]
async fn empty_generated_changelog_explains_that_commit_analysis_finished() {
    let mut wire = timeline(vec![], 0, 0, None);
    wire["statements"]["coverage"][0]["status"] = json!("without_notes");
    wire["statements"]["coverage"][0]["generation"] = json!({"status":"generated"});
    let report = input("npm:@fixture/example", Format::Text)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(wire)]))
        .await
        .unwrap();
    for syntax in [ChangelogSyntax::Cli, ChangelogSyntax::Mcp] {
        let text = report.text(ChangelogTextOptions {
            syntax,
            width: 40,
            color: false,
        });
        let prose = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(
            prose.contains("No actionable statements (generated from commits)."),
            "{text}"
        );
        assert!(
            !prose.contains("No statements match this filter."),
            "{text}"
        );
    }
}

#[tokio::test]
async fn generation_reasons_use_the_same_phrases_as_typescript() {
    for (status, reason, message) in [
        (
            "not_generated",
            "no_repository",
            "Commit-based changelog analysis was unavailable (no linked source repository).",
        ),
        (
            "not_generated",
            "unsupported_host",
            "Commit-based changelog analysis was unavailable (unsupported source repository).",
        ),
        (
            "not_generated",
            "no_step",
            "Commit-based changelog analysis was unavailable (no dated release pair to compare).",
        ),
        (
            "not_generated",
            "version_not_found",
            "Commit-based changelog analysis was unavailable (release not found in the repository, rechecked on request after a day).",
        ),
        (
            "not_generated",
            "repository_mismatch",
            "Commit-based changelog analysis was unavailable (linked repository doesn't match the release source, rechecked on request after a day).",
        ),
        (
            "not_generated",
            "failed",
            "Commit-based changelog analysis was unavailable (analysis failed and can be retried after six hours).",
        ),
        (
            "not_generated",
            "no_change",
            "Commit-based changelog analysis was unavailable (both releases point to the same commit).",
        ),
        (
            "not_generated",
            "tree_truncated",
            "Commit-based changelog analysis was unavailable (repository file list was incomplete).",
        ),
        (
            "not_generated",
            "no_authority",
            "Commit-based changelog analysis was unavailable (no unique source directory could be verified for the package).",
        ),
        (
            "not_generated",
            "directory_unverified",
            "Commit-based changelog analysis was unavailable (couldn't verify the package's source directory).",
        ),
        (
            "not_generated",
            "directory_names_other",
            "Commit-based changelog analysis was unavailable (the source directory belongs to another package).",
        ),
        (
            "not_generated",
            "cargo_directory_unverified",
            "Commit-based changelog analysis was unavailable (the crate archive didn't confirm the source directory).",
        ),
        (
            "not_generated",
            "manifest_scope_unverified",
            "Commit-based changelog analysis was unavailable (the package manifest didn't confirm the source directory).",
        ),
        (
            "not_generated",
            "directories_differ",
            "Commit-based changelog analysis was unavailable (the releases use different source directories).",
        ),
        (
            "not_generated",
            "no_scoped_changes",
            "Commit-based changelog analysis was unavailable (no changes found in the package's source).",
        ),
        (
            "not_generated",
            "diff_incomplete",
            "Commit-based changelog analysis was unavailable (the commit comparison was incomplete).",
        ),
        (
            "pending",
            "generating",
            "GitHits commit analysis is queued or running.",
        ),
        (
            "pending",
            "budget",
            "GitHits couldn't queue or confirm commit analysis.",
        ),
        (
            "not_generated",
            "future_exclusion",
            "Commit-based changelog analysis was unavailable.",
        ),
        (
            "pending",
            "future_pending",
            "GitHits didn't finish checking the commits.",
        ),
    ] {
        let mut wire = timeline(vec![], 0, 0, None);
        wire["statements"]["coverage"][0]["generation"] = json!({"status":status,"reason":reason});
        let report = input("npm:@fixture/example", Format::Text)
            .prepare()
            .unwrap()
            .run(&Fixture::new([Ok(wire)]))
            .await
            .unwrap();
        let notice = &report.json()["analysis"][0];
        assert_eq!(notice["reason"], reason);
        assert_eq!(notice["message"], message);
        assert_eq!(notice.get("retry").is_some(), status == "pending");
        for syntax in [ChangelogSyntax::Cli, ChangelogSyntax::Mcp] {
            let text = report.text(ChangelogTextOptions {
                syntax,
                width: 40,
                color: false,
            });
            let prose = text.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(prose.contains(message), "{reason}: {text}");
            assert!(!text.contains(&format!("({reason})")), "{text}");
        }
    }
}

#[tokio::test]
async fn filtered_timeline_preserves_full_release_coverage_across_pages() {
    let mut first = timeline(vec![statement(1), statement(3)], 5, 1, Some(2));
    first["statements"]["matching_count"] = json!(3);
    first["statements"]["coverage"][0] = json!({
        "version":"2.0.0","status":"not_assessed","statements_total":5,
        "statements_assessed":4,"statements_not_assessed":1,
        "statements_no_impact":1,"statements_unclassified":0,
    });
    let mut next = first.clone();
    next.as_object_mut().unwrap().remove("entries");
    next["statements"]["items"] = json!([statement(4)]);
    next["statements"]["remaining_count"] = json!(0);
    next["statements"]["has_more"] = json!(false);
    next["statements"]["next_offset"] = Value::Null;
    let api = Fixture::new([Ok(first), Ok(next)]);
    let mut args = input("npm:@fixture/example", Format::Json);
    args.changes = Some(" IMPORTANT ".into());
    let json = args.prepare().unwrap().run(&api).await.unwrap().json();
    assert_eq!(json["filter"]["changes"], "important");
    assert_eq!(json["statements"]["matchingCount"], 3);
    assert_eq!(json["statements"]["totalCount"], 5);
    assert_eq!(json["statements"]["coverage"][0]["statementsNoImpact"], 1);
    let positions: Vec<_> = json["statements"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["position"].as_u64().unwrap())
        .collect();
    assert_eq!(positions, [1, 3, 4]);
    let tiers = [ChangelogTier::MustAct, ChangelogTier::ShouldKnow];
    assert!(matches!(&api.calls.lock().unwrap()[..],
        [Call::Timeline { tiers: first_tiers, offset: None, .. },
         Call::Timeline { tiers: next_tiers, offset: Some(2), .. }]
        if first_tiers == &tiers && next_tiers == &tiers));
}

#[test]
fn rejects_conflicting_views_and_bounds() {
    let mut args = input("npm:@fixture/example@1.0.0..2.0.0", Format::Json);
    args.limit = Some(2.0);
    assert!(args.prepare().unwrap_err().message.contains("latest-mode"));

    let mut args = input("npm:@fixture/example@2.0.0", Format::Json);
    args.omit_bodies = Some(true);
    args.verbatim = Some(true);
    assert!(
        args.prepare()
            .unwrap_err()
            .message
            .contains("cannot be combined")
    );

    let args = input("npm:@fixture/example@1.0.0...2.0.0", Format::Json);
    assert!(
        args.prepare()
            .unwrap_err()
            .message
            .contains("'...' is not supported")
    );
}

#[derive(PartialEq)]
enum Pages {
    Full,
    Short,
    Changed,
}

struct PagedApi {
    scenario: Pages,
    offsets: Mutex<Vec<u32>>,
}

impl PackageApi for PagedApi {
    async fn package_info(&self, _: PackageRequest<'_>) -> Result<PackageInfo, ApiError> {
        panic!("unexpected package inspection")
    }
}

impl ChangelogApi for PagedApi {
    async fn package_changelog(
        &self,
        request: ChangelogRequest<'_>,
    ) -> Result<ChangelogTimeline, ApiError> {
        let offset = request.statements_offset.unwrap_or_default();
        self.offsets.lock().unwrap().push(offset);
        let mut end = (offset + 100).min(435);
        if offset == 100 {
            // Let the later reads finish first. A fourth must not start yet.
            tokio::task::yield_now().await;
            assert_eq!(*self.offsets.lock().unwrap(), [0, 100, 200, 300]);
            if self.scenario == Pages::Short {
                end = 150;
            }
        }
        let mut page = timeline(
            (offset..end).map(statement).collect(),
            435,
            435 - end,
            (end < 435).then_some(end),
        );
        if self.scenario == Pages::Changed {
            match offset {
                100 => page["package"]["to_version"] = json!("3.0.0"),
                200 => page["statements"]["next_offset"] = json!(999),
                // This read can only be cancelled, never completed.
                300 => std::future::pending().await,
                _ => {}
            }
        }
        Ok(serde_json::from_value(page).unwrap())
    }
}

#[tokio::test]
async fn bounds_parallel_pages_and_restarts_serially_after_a_short_page() {
    for (scenario, expected) in [
        (Pages::Full, vec![0, 100, 200, 300, 400]),
        (Pages::Short, vec![0, 100, 200, 300, 150, 250, 350]),
    ] {
        let api = PagedApi {
            scenario,
            offsets: Mutex::default(),
        };
        let report = input("npm:@fixture/example", Format::Json)
            .prepare()
            .unwrap()
            .run(&api)
            .await
            .unwrap()
            .json();
        assert_eq!(report["statements"]["items"].as_array().unwrap().len(), 435);
        assert_eq!(*api.offsets.lock().unwrap(), expected);
    }
}

#[tokio::test]
async fn first_in_order_failure_wins_and_cancels_outstanding_reads() {
    let api = PagedApi {
        scenario: Pages::Changed,
        offsets: Mutex::default(),
    };
    let error = input("npm:@fixture/example", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap_err();
    assert_eq!(error.code, "BACKEND_ERROR");
    assert!(error.retryable);
    assert_eq!(*api.offsets.lock().unwrap(), [0, 100, 200, 300]);
}

use githits_tools::{
    ApiError, ResolveTargetApi, ResolveTargetInput, ResolveTargetPreference, ResolveTargetRequest,
    ResolveTargetResponse, ResolveTargetSyntax, ResolveTargetTextOptions,
};
use serde_json::{Value, json};

struct Fixture(Value);

impl ResolveTargetApi for Fixture {
    async fn resolve_target(
        &self,
        request: &ResolveTargetRequest,
    ) -> Result<ResolveTargetResponse, ApiError> {
        assert_eq!(request.name, "example");
        assert_eq!(request.query.as_deref(), Some("lookup"));
        assert_eq!(request.registries, ["crates", "go"]);
        assert_eq!(
            request.preferred_kind,
            Some(ResolveTargetPreference::Package)
        );
        assert_eq!(request.intent_hints, ["Exact Match", "CLI"]);
        assert_eq!(request.limit, 1);
        assert!(request.include_ranking);
        serde_json::from_value(self.0.clone()).map_err(|_| ApiError::MalformedResponse)
    }
}

fn input(value: Value) -> ResolveTargetInput {
    serde_json::from_value(value).unwrap()
}

fn prepared() -> githits_tools::ResolveTargetQuery {
    input(
        json!({"name":" example ","query":" lookup ","registries":[" CARGO ","crates","go", " "],
        "preferred_kind":" Package ","intent_hints":[" Exact Match ","exact match"," ","CLI"],
        "limit":1,"format":"json"}),
    )
    .prepare(ResolveTargetSyntax::Mcp)
    .unwrap()
}

fn outcome_fixture(target: &str, status: &str, confidence: &str, ambiguous: bool) -> Fixture {
    Fixture(json!({
        "best":target,"protected_matches":[target,target],
        "ambiguous":ambiguous,"ambiguous_reason":if ambiguous { "close_candidates" } else { "not_ambiguous" },
        "related_targets_truncated":true,
        "targets":[{
            "target":target,"kind":"repository","repository_url":"https://go.googlesource.com/time",
            "group_key":null,"code_available":true,"docs_available":false,"code_file_count":0,
            "display_name":"Example","latest_version_malicious_status":status,
            "match":{"confidence":confidence,"protected":true,"matched_aliases":[],"match_tier":0,"name_similarity":0.4,"score":1.0},
            "latest_version_malicious_evidence":{"advisories":[{"osv_id":"MAL-FIXTURE-1","classification_reasons":["invalid_affected_range"]}],"total_count":2,"truncated":true}
        }]
    }))
}

#[test]
fn canonical_validation_keeps_fuzzy_names_and_mutable_defaults() {
    for name in [
        "npm:@types/node",
        "pub:http",
        "github:owner/repo@main",
        "site:example.test/guide",
        "lp:~owner/+git/repo",
    ] {
        let error = input(json!({"name":name}))
            .prepare(ResolveTargetSyntax::Mcp)
            .err()
            .unwrap();
        assert!(error.message.starts_with("Canonical target"), "{name}");
    }
    for name in [
        "@scope/package",
        "react-native",
        "lp:project",
        "https://github.com/owner/repo/tree/main#readme",
        "https://docs.rs/tokio",
    ] {
        assert!(
            input(json!({"name":name}))
                .prepare(ResolveTargetSyntax::Mcp)
                .is_ok(),
            "{name}"
        );
    }
    let legacy = input(json!({"name":"github:owner/repo#main"}))
        .prepare(ResolveTargetSyntax::Mcp)
        .err()
        .unwrap();
    assert!(legacy.message.contains("Use \"github:owner/repo@main\""));
}

#[tokio::test]
async fn projects_resolver_evidence_without_replacing_the_canonical_coordinate() {
    let target = "googlesource:go.googlesource.com/time";
    let report = prepared()
        .run(&outcome_fixture(target, "unknown", "exact", false))
        .await
        .unwrap();
    assert_eq!(report.name(), "example");
    assert_eq!(report.best(), Some(target));
    assert!(report.next_target().is_none());
    assert_eq!(
        report.json(),
        json!({
            "best":target,"ambiguous":false,"protectedMatches":[target],"targetsTruncated":true,
            "candidates":[{"target":target,"kind":"repository","direct":true,"confidence":"exact","name":"Example",
                "latestVersionMaliciousStatus":"unknown","latestVersionMaliciousEvidence":{"advisories":[{"osvId":"MAL-FIXTURE-1","classificationReasons":["invalid_affected_range"]}],"totalCount":2,"truncated":true},
                "repositoryUrl":"https://go.googlesource.com/time","docsAvailable":false,"codeAvailable":true,
                "matchedAliases":[],"matchTier":0,"nameSimilarity":0.4,"score":1,"codeFileCount":0}]
        })
    );
}

#[test]
fn names_the_host_limit_argument_in_validation_errors() {
    for (syntax, message) in [
        (
            ResolveTargetSyntax::Cli,
            "--limit expects an integer between 1 and 20. Got '21'.",
        ),
        (
            ResolveTargetSyntax::Mcp,
            "limit expects an integer between 1 and 20. Got 21.",
        ),
    ] {
        let error = input(json!({"name":"example","limit":21}))
            .prepare(syntax)
            .err()
            .unwrap();
        assert_eq!(error.message, message);
    }
}

#[tokio::test]
async fn continuation_uses_confidence_ambiguity_safety_and_the_native_target_parser() {
    for (target, status, confidence, ambiguous, expected) in [
        ("github:owner/repo", "not_applicable", "high", false, true),
        ("github:owner/repo", "clear", "high", true, false),
        ("github:owner/repo", "clear", "medium", false, false),
        ("github:owner/repo", "future_decision", "high", false, false),
        (
            "googlesource:go.googlesource.com/time",
            "clear",
            "high",
            false,
            false,
        ),
    ] {
        let report = prepared()
            .run(&outcome_fixture(target, status, confidence, ambiguous))
            .await
            .unwrap();
        assert_eq!(
            report.next_target().is_some(),
            expected,
            "{target} / {status}"
        );
    }
}

#[tokio::test]
async fn preserves_empty_answers_and_unjoined_reference_coordinates() {
    for best in [None, Some("npm:example")] {
        let report = prepared().run(&Fixture(json!({"best":best,"protected_matches":[], "targets":[],
            "ambiguous":false,"ambiguous_reason":"not_ambiguous","related_targets_truncated":false}))).await.unwrap();
        assert_eq!(report.best(), best);
        assert_eq!(report.json().get("best").and_then(Value::as_str), best);
        assert!(report.next_target().is_none());
        assert_eq!(report.json()["candidates"], json!([]));
    }
}

#[tokio::test]
async fn projects_all_optional_evidence_and_the_ambiguity_reason() {
    let target = "npm:example";
    let mut fixture = outcome_fixture(target, "unknown", "medium", true);
    let row = fixture.0["targets"][0].as_object_mut().unwrap();
    for (field, value) in json!({
        "kind":"package","registry":"npm","package_name":"example","latest_version":"1.0.0",
        "description":"Example description","license":"MIT","stars":123,"downloads_last_month":45,
        "downloads_total":678,"documentation_url":"https://example.test/guide",
        "repository_owner":"owner","repository_name":"project","docs_page_count":12,"group_key":"project:1"
    }).as_object().unwrap() {
        row.insert(field.clone(), value.clone());
    }
    let report = prepared().run(&fixture).await.unwrap();
    assert_eq!(
        report.json(),
        json!({
            "best":target,"ambiguous":true,"ambiguousReason":"close_candidates",
            "protectedMatches":[target],"targetsTruncated":true,
            "candidates":[{"target":target,"kind":"package","direct":true,"confidence":"medium","name":"Example",
                "registry":"npm","packageName":"example","latestVersion":"1.0.0","description":"Example description","license":"MIT",
                "stars":123,"downloadsLastMonth":45,"downloadsTotal":678,"documentationUrl":"https://example.test/guide",
                "repositoryOwner":"owner","repositoryName":"project","docsPageCount":12,"groupKey":"project:1",
                "latestVersionMaliciousStatus":"unknown","latestVersionMaliciousEvidence":{"advisories":[{"osvId":"MAL-FIXTURE-1","classificationReasons":["invalid_affected_range"]}],"totalCount":2,"truncated":true},
                "repositoryUrl":"https://go.googlesource.com/time","docsAvailable":false,"codeAvailable":true,
                "matchedAliases":[],"matchTier":0,"nameSimilarity":0.4,"score":1,"codeFileCount":0}]
        })
    );
}

#[tokio::test]
async fn rendered_actions_require_a_supported_address() {
    let target = "googlesource:go.googlesource.com/time";
    let unsupported = prepared()
        .run(&outcome_fixture(target, "clear", "exact", false))
        .await
        .unwrap();
    let unknown = prepared()
        .run(&outcome_fixture(
            "github:owner/repo",
            "unknown",
            "exact",
            false,
        ))
        .await
        .unwrap();
    let mut fixture = outcome_fixture("site:example.test/guide", "not_applicable", "high", false);
    fixture.0["targets"][0]["kind"] = json!("site");
    let documentation = prepared().run(&fixture).await.unwrap();
    for (syntax, docs_action) in [
        (
            ResolveTargetSyntax::Cli,
            "Next: githits search 'lookup' --in 'site:example.test/guide' --source docs",
        ),
        (
            ResolveTargetSyntax::Mcp,
            "Next: call search with target \"site:example.test/guide\" and source \"docs\", then call read for relevant results.",
        ),
    ] {
        let options = ResolveTargetTextOptions {
            syntax,
            color: false,
            verbose: true,
            width: 54,
        };
        let text = unsupported.text(options);
        assert!(text.contains(target));
        assert!(
            text.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .contains("Native search does not support this target address.")
        );
        assert!(!text.contains("Next:"));
        let text = unknown.text(options);
        assert!(text.contains("Malicious-content status is uncertain"));
        assert!(text.contains("MAL-FIXTURE-1 (affected range invalid):"));
        assert!(text.contains("https://osv.dev/vulnerability/MAL-FIXTURE-1"));
        assert!(
            text.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .contains("+1 more")
        );
        assert!(!text.contains("Next:"));
        let text = documentation.text(options);
        assert!(
            text.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .contains(docs_action)
        );
        assert!(text.contains("40% name similarity"));
        assert!(!text.contains('\x1b'));
    }
}

#[tokio::test]
async fn wraps_narrow_resolver_prose_with_whole_citations_and_commands() {
    let target = "site:example.test/guide/a-very-long-existing-documentation-collection";
    let mut fixture = outcome_fixture(target, "not_applicable", "high", false);
    fixture.0["targets"][0]["kind"] = json!("site");
    fixture.0["targets"][0]["description"] = json!(
        "First line of public docs.\nSecond line has enough words to wrap cleanly at a narrow width."
    );
    let advisory = "MAL-2026-1234-that-is-long-enough-for-a-narrow-terminal";
    let mut warning =
        outcome_fixture("npm:example", "unknown", "medium", false).0["targets"][0].take();
    warning["latest_version_malicious_evidence"]["advisories"][0]["osv_id"] = json!(advisory);
    fixture.0["targets"].as_array_mut().unwrap().push(warning);
    let report = prepared().run(&fixture).await.unwrap();
    for syntax in [ResolveTargetSyntax::Cli, ResolveTargetSyntax::Mcp] {
        let output = report.text(ResolveTargetTextOptions {
            syntax,
            color: false,
            verbose: false,
            width: 54,
        });
        let lines = output.lines().collect::<Vec<_>>();
        let start = lines
            .iter()
            .position(|line| line.starts_with("     First line"))
            .unwrap();
        assert!(lines[start + 1].starts_with("     "));
        let description = &lines[start..start + 2];
        assert!(description.iter().all(|line| line.len() <= 54));
        assert!(description.join(" ").contains("docs. Second line"));
        assert!(
            lines
                .iter()
                .any(|line| line.contains(&format!("https://osv.dev/vulnerability/{advisory}")))
        );
        match syntax {
            ResolveTargetSyntax::Cli => assert!(lines.contains(
                &format!("  githits search 'lookup' --in '{target}' --source docs").as_str()
            )),
            ResolveTargetSyntax::Mcp => assert!(
                lines
                    .iter()
                    .any(|line| line.contains(&format!("\"{target}\"")))
            ),
        }
    }
}

#[tokio::test]
async fn affected_direct_candidates_block_general_continuation_guidance() {
    for (ambiguity, confidence) in [(true, "high"), (false, "medium"), (false, "low")] {
        let mut fixture =
            outcome_fixture("github:owner/repo", "not_applicable", confidence, ambiguity);
        let mut affected =
            outcome_fixture("npm:example", "affected", "high", false).0["targets"][0].take();
        affected["kind"] = json!("package");
        fixture.0["targets"].as_array_mut().unwrap().push(affected);
        let report = prepared().run(&fixture).await.unwrap();
        for syntax in [ResolveTargetSyntax::Cli, ResolveTargetSyntax::Mcp] {
            let text = report.text(ResolveTargetTextOptions {
                syntax,
                color: false,
                verbose: false,
                width: 54,
            });
            let prose = text.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(prose.contains(
                "Warning: Some candidates are not actionable. Narrow the result before continuing."
            ));
            assert!(!text.contains("Next"));
        }
    }
}

#[tokio::test]
async fn wraps_warnings_without_leaking_controls_or_adding_unsafe_guidance() {
    let identity = "github:owner/project\u{1b}[31m";
    for (status, warning) in [
        (
            "affected",
            "Malicious content affects the latest version. Do not use the latest version.",
        ),
        (
            "future_decision",
            "Unrecognized malicious-content status: future_decision. Do not use this target.",
        ),
    ] {
        let mut fixture = outcome_fixture(identity, status, "exact", false);
        fixture.0["targets"][0]["latest_version_malicious_evidence"] = Value::Null;
        fixture.0["targets"][0]["description"] = json!("First line\nSecond\u{1b}[31m line");
        fixture.0["targets"][0]["license"] = json!("M\u{1b}[31mIT");
        let report = prepared().run(&fixture).await.unwrap();
        for syntax in [ResolveTargetSyntax::Cli, ResolveTargetSyntax::Mcp] {
            let output = report.text(ResolveTargetTextOptions {
                syntax,
                color: false,
                verbose: false,
                width: 54,
            });
            let prose = output.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(prose.contains("First line Second line"));
            assert!(prose.contains("license MIT"));
            assert!(prose.contains(warning));
            assert!(!output.contains('\x1b'));
            assert!(!output.contains("Next:"));
        }
    }
}

#[tokio::test]
async fn candidate_registry_is_lowercase_and_fractional_ranking_is_preserved() {
    for (registry, lowercase) in [("PUB", "pub"), ("ÉCO", "éco")] {
        let mut fixture = outcome_fixture("pub:example", "clear", "high", false);
        let candidate = &mut fixture.0["targets"][0];
        candidate["kind"] = json!("package");
        candidate["registry"] = json!(registry);
        candidate["match"]["score"] = json!(0.92);
        candidate["match"]["name_similarity"] = json!(1.0);
        let report = prepared().run(&fixture).await.unwrap().json();
        assert_eq!(report["candidates"][0]["registry"], lowercase);
        assert_eq!(report["candidates"][0]["score"], 0.92);
        assert_eq!(report["candidates"][0]["nameSimilarity"], 1);
    }
}

#[tokio::test]
async fn pub_and_repository_replay_addresses_survive_every_reference() {
    for (address, kind) in [
        ("pub:http", "package"),
        ("https://go.googlesource.com/time", "repository"),
    ] {
        let mut fixture = outcome_fixture(address, "clear", "exact", false);
        fixture.0["targets"][0]["kind"] = json!(kind);
        let result = prepared().run(&fixture).await.unwrap();
        assert_eq!(result.next_target().unwrap().target, address);
        let data = result.json();
        assert_eq!(data["best"], address);
        assert_eq!(data["protectedMatches"], json!([address]));
        assert_eq!(data["candidates"][0]["target"], address);
        assert!(data["candidates"][0].get("canonicalKey").is_none());
    }
}

#[tokio::test]
async fn shared_address_does_not_promote_a_related_row() {
    let target = "site:example.test/guide";
    let mut fixture = outcome_fixture(target, "not_applicable", "exact", false);
    fixture.0["targets"][0]["kind"] = json!("site");
    let mut related = fixture.0["targets"][0].clone();
    related["match"] = Value::Null;
    fixture.0["targets"]
        .as_array_mut()
        .unwrap()
        .insert(0, related);
    let result = prepared().run(&fixture).await.unwrap();
    assert_eq!(result.next_target().unwrap().target, target);
    let text = result.text(ResolveTargetTextOptions {
        syntax: ResolveTargetSyntax::Mcp,
        verbose: false,
        color: false,
        width: 160,
    });
    assert_eq!(text.matches("protected exact-name match").count(), 1);
    assert!(text.contains("Next:"));
}

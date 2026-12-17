use githits_tools::{
    GrepApi, GrepError, GrepInput, GrepRequest, GrepResponse, GrepSyntax, GrepTextOptions,
    MAX_GREP_WAIT_TIMEOUT_MS, format_grep_error, grep_definition,
};
use serde_json::{Value, json};

const MIXED: &str = include_str!("../../githits-api/tests/fixtures/grep-mixed.json");
const PARTIAL: &str = r#"{
    "hits": [], "targets": [], "traversal": "non_resumable_partial",
    "next_cursor": null, "total_matches": 0,
    "unavailable_targets": [{
        "input_index": 0, "target": "npm:example@1.2.3", "reason": "repository_indexing",
        "retryable": true, "progress_ref": "fixture-progress",
        "repo_url": "https://github.com/example/example"
    }]
}"#;
const PREPARATION: &str = include_str!("../../githits-api/tests/fixtures/grep-preparation.json");

struct MockApi<'a> {
    result: Result<&'a str, (u16, &'a str)>,
    wait: u32,
    cursor: Option<&'static str>,
}

impl GrepApi for MockApi<'_> {
    async fn grep(&self, request: GrepRequest) -> Result<GrepResponse, GrepError> {
        assert_eq!(request.wait_timeout_ms, Some(self.wait));
        assert_eq!(request.cursor.as_deref(), self.cursor);
        assert_eq!(request.targets[0].target, "npm:example@1.2.3");
        assert_eq!(request.pattern, "pattern");
        match self.result {
            Ok(fixture) => Ok(serde_json::from_str(fixture).unwrap()),
            Err((status, fixture)) => {
                let mut problem: githits_api::GrepProblem = serde_json::from_str(fixture).unwrap();
                problem.repository.common.status = status;
                Err(Box::new(problem).into())
            }
        }
    }
}

fn input(patch: Value) -> GrepInput {
    let mut args = json!({"targets":[{"target":"npm:example@1.2.3"}],"pattern":"pattern"});
    args.as_object_mut()
        .unwrap()
        .extend(patch.as_object().unwrap().clone());
    serde_json::from_value(args).unwrap()
}

fn options(syntax: GrepSyntax) -> GrepTextOptions {
    GrepTextOptions {
        syntax,
        width: 80,
        color: false,
    }
}

#[test]
fn grep_descriptor_leads_with_the_selection_sentence() {
    let grep = grep_definition();
    let (sentence, _) = grep.description.split_once('.').unwrap();
    assert_eq!(
        sentence,
        "Find regex or literal matches across source and documentation"
    );
    assert_eq!(
        grep.description.chars().take(80).collect::<String>(),
        "Find regex or literal matches across source and documentation. Search ordered pa"
    );
    assert_eq!(
        grep.input_schema["properties"]["wait_timeout_ms"]["maximum"],
        210000
    );
    assert!(
        grep.annotations.read_only && grep.annotations.idempotent && grep.annotations.open_world
    );
    assert!(!grep.annotations.destructive);
}

#[tokio::test]
async fn host_produces_typed_hit_json_with_no_synthetic_public_gap_fields() {
    let output = input(json!({"format":"json","wait_timeout_ms":210000,"context_lines_before":12}))
        .prepare(GrepSyntax::Mcp)
        .unwrap()
        .run(
            &MockApi {
                result: Ok(MIXED),
                wait: MAX_GREP_WAIT_TIMEOUT_MS,
                cursor: None,
            },
            options(GrepSyntax::Mcp),
        )
        .await
        .unwrap();
    let result: Value = serde_json::from_str(&output).unwrap();
    assert_eq!(result["traversal"], "RESUMABLE_LIMIT");
    assert_eq!(
        result["contextClamping"],
        json!({
            "requestedBefore":12,"requestedAfter":0,"effectiveBefore":10,"effectiveAfter":0
        })
    );
    assert_eq!(result["hits"][0]["__typename"], "GrepRepositoryHit");
    assert_eq!(
        result["hits"][0]["read"]["path"],
        "packages/example/src/café.ts"
    );
    assert_eq!(result["hits"][0]["matchStartByte"], 6);
    assert_eq!(result["hits"][1]["__typename"], "GrepSiteHit");
    assert_eq!(result["hits"][1]["read"]["path"], Value::Null);
    for gap in ["targetResolutions", "pathWarnings", "indexingEstimates"] {
        assert_eq!(result[gap], json!([]));
    }
}

#[tokio::test]
async fn a_continuation_keeps_exact_cursor_and_does_not_wait() {
    let cursor = " opaque cursor/+ ";
    let output = input(json!({"cursor":cursor,"wait_timeout_ms":210000}))
        .prepare(GrepSyntax::Mcp)
        .unwrap()
        .run(
            &MockApi {
                result: Ok(MIXED),
                wait: 0,
                cursor: Some(cursor),
            },
            options(GrepSyntax::Mcp),
        )
        .await
        .unwrap();
    assert!(output.starts_with("Found 2 matches on 2 lines in 2 files/pages."));
    assert!(output.contains("6: café pattern"));
    assert!(
        output.contains("Files: read target=$target path=$path start_line=$start end_line=$end")
    );
    assert!(output.contains("Pages: read target=$url start_line=$start end_line=$end"));
    assert!(output.contains("cursor=\"opaque test cursor\""));
}

#[test]
fn validates_wait_before_applying_the_continuation_rule() {
    let failure = input(json!({"cursor":"opaque","wait_timeout_ms":210001}))
        .prepare(GrepSyntax::Cli)
        .err()
        .unwrap();
    assert_eq!(failure.code, "INVALID_ARGUMENT");
    assert_eq!(
        failure.message,
        "--wait must be a safe integer from 0 to 210000."
    );
}

#[tokio::test]
async fn preparation_errors_keep_actionable_source_evidence_without_fake_estimates() {
    let options = options(GrepSyntax::Cli);
    let error = input(json!({}))
        .prepare(GrepSyntax::Cli)
        .unwrap()
        .run(
            &MockApi {
                result: Err((409, PREPARATION)),
                wait: 30_000,
                cursor: None,
            },
            options,
        )
        .await
        .unwrap_err();
    assert_eq!(error.code, "INDEXING");
    assert!(error.retryable);
    let details = error.details.as_ref().unwrap();
    assert_eq!(
        details["targetIssues"][0]["progress_ref"],
        "source-progress-fixture"
    );
    assert_eq!(details["action"], "Retry this grep with --wait 30000.");
    assert!(details.get("indexingEstimate").is_none());
    let text = format_grep_error(&error, Some("npm:example@1.2.3"), options);
    assert!(text.contains("Preparing:\n  - npm:example@1.2.3 (indexing, no estimate available)"));
}

#[tokio::test]
async fn maps_a_typed_public_auth_problem_for_the_tool_host() {
    let output = input(json!({}))
        .prepare(GrepSyntax::Mcp)
        .unwrap()
        .run(
            &MockApi {
                result: Err((
                    401,
                    r#"{"code":"AUTHENTICATION_REQUIRED","detail":"Authentication required."}"#,
                )),
                wait: 30_000,
                cursor: None,
            },
            options(GrepSyntax::Mcp),
        )
        .await
        .unwrap_err();
    assert_eq!(output.code, "AUTH_REQUIRED");
    assert_eq!(output.details.unwrap()["authSource"], "server");
}

#[tokio::test]
async fn partial_result_keeps_only_the_typescript_unavailable_target_fields() {
    let output = input(json!({"format":"json"}))
        .prepare(GrepSyntax::Mcp)
        .unwrap()
        .run(
            &MockApi {
                result: Ok(PARTIAL),
                wait: 30_000,
                cursor: None,
            },
            options(GrepSyntax::Mcp),
        )
        .await
        .unwrap();
    let result: Value = serde_json::from_str(&output).unwrap();
    assert_eq!(result["traversal"], "NON_RESUMABLE_PARTIAL");
    assert_eq!(
        result["unavailableTargets"][0],
        json!({
            "inputIndex":0,"target":"npm:example@1.2.3","reason":"repository_indexing",
            "retryable":true,"progressRef":"fixture-progress","suggestedSiteTargets":null,
            "message":null,"requestedVersion":null,"suggestedRefs":null,"availableRefs":null,"availableVersions":null
        })
    );
}

async fn run_fixture(
    fixture: Result<&str, (u16, &str)>,
    options: GrepTextOptions,
) -> Result<String, githits_tools::ToolError> {
    input(json!({}))
        .prepare(options.syntax)
        .unwrap()
        .run(
            &MockApi {
                result: fixture,
                wait: 30_000,
                cursor: None,
            },
            options,
        )
        .await
}

#[test]
fn rejects_invalid_controls_and_target_constraints() {
    let repeated = vec![json!({"target":"npm:example"}); 21];
    let selectors = vec![json!({"kind":"exact","value":"README.md"}); 1001];
    let cases = [
        (json!({"targets":[]}), "at least one target"),
        (json!({"targets":repeated}), "at most 20 entries"),
        (json!({"pattern":""}), "1 to 200 UTF-8 bytes"),
        (json!({"pattern":"é".repeat(101)}), "1 to 200 UTF-8 bytes"),
        (json!({"pattern":"x\u{0}"}), "cannot contain NUL"),
        (
            json!({"targets":[{"target":" "}]}),
            "Target cannot be blank",
        ),
        (
            json!({"targets":[{"target":"site:docs.example.test","corpus":"all"}]}),
            "Corpus cannot be used with a site target",
        ),
        (
            json!({"targets":[{"target":"site:docs.example.test","path_selectors":[{"kind":"exact","value":"a"}]}]}),
            "Path selectors cannot be used with a site target",
        ),
        (
            json!({"targets":[{"target":"npm:example","corpus":"docs"}]}),
            "Corpus must be",
        ),
        (
            json!({"targets":[{"target":"npm:example","path_selectors":selectors}]}),
            "at most 1000 path selectors",
        ),
        (
            json!({"targets":[{"target":"npm:example","path_selectors":[{"kind":"exact","value":" "}]}]}),
            "Selector values cannot be blank",
        ),
        (
            json!({"targets":[{"target":"npm:example","path_selectors":[{"kind":"exact","value":"x\u{0}"}]}]}),
            "Selector values cannot contain NUL",
        ),
        (
            json!({"context_lines_before":-1}),
            "contextLinesBefore must be",
        ),
        (json!({"max_matches":1001}), "maxMatches must be"),
        (
            json!({"wait_timeout_ms":210001}),
            "waitTimeoutMs must be a safe integer from 0 to 210000",
        ),
    ];
    for (patch, expected) in cases {
        let error = input(patch).prepare(GrepSyntax::Mcp).err().unwrap();
        assert_eq!(error.code, "INVALID_ARGUMENT");
        assert!(error.message.contains(expected), "{}", error.message);
    }
}

#[tokio::test]
async fn rejects_malformed_results_before_rendering_byte_spans() {
    let cases = [
        ("/targets/1/target_index", json!(0)),
        ("/next_cursor", json!(null)),
        ("/next_cursor", json!("")),
        ("/hits/0/target_index", json!(9)),
        ("/hits/0/line", json!(0)),
        ("/hits/0/read/path", json!(null)),
        ("/hits/1/read/path", json!("not-a-site-path")),
        ("/hits/0/match_start_byte", json!(4)), // Inside é.
        ("/hits/0/match_end_byte", json!(4)),
        ("/hits/0/match_end_byte", json!(5)),
        ("/hits/0/match_end_byte", json!(14)),
    ];
    for (pointer, value) in cases {
        let mut fixture: Value = serde_json::from_str(MIXED).unwrap();
        *fixture.pointer_mut(pointer).unwrap() = value;
        let error = run_fixture(
            Ok(&fixture.to_string()),
            GrepTextOptions {
                color: true,
                ..options(GrepSyntax::Cli)
            },
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "PROTOCOL_ERROR", "{pointer}");
        assert!(!error.retryable, "{pointer}");
    }
}

#[tokio::test]
async fn terminal_preparation_hints_translate_unknown_reasons_and_omit_echoes() {
    let fixture = json!({
        "code": "GREP_TARGET_PREPARATION_REQUIRED",
        "detail": "Cannot resolve the repository. Site has no searchable pages.",
        "retryable": false,
        "target_issues": [
            {"reason":"repository_not_found", "retryable":false},
            {"input_index":1, "reason":"future_reason", "retryable":false},
            {"target":"site:docs.example.test", "reason":"site_ambiguous", "retryable":false,
             "message":"Site has no searchable pages."},
            {"input_index":3, "target":"npm:example", "reason":"package_source_not_found",
             "retryable":false, "message":"Source is unavailable. Reason: package_source_not_found."}
        ]
    });
    let cli = options(GrepSyntax::Cli);
    let mut error = run_fixture(Err((409, &fixture.to_string())), cli)
        .await
        .unwrap_err();
    assert_eq!(error.code, "NOT_FOUND");
    assert!(!error.retryable);
    let details = error.details.as_ref().unwrap();
    assert_eq!(
        details["hint"],
        "Target 2: target is unavailable\nnpm:example: package source was not found"
    );
    assert_eq!(
        details["targetIssues"][0],
        json!({"reason":"repository_not_found", "retryable":false})
    );
    assert_eq!(
        details["targetIssues"][2]["message"],
        "Site has no searchable pages."
    );
    let rendered = format_grep_error(&error, None, cli);
    assert_eq!(rendered.matches("Site has no searchable pages.").count(), 1);
    assert!(rendered.ends_with(
        "  hint: Target 2: target is unavailable\n    npm:example: package source was not found"
    ));

    let mcp = options(GrepSyntax::Mcp);
    error.retryable = true;
    assert_eq!(
        format_grep_error(&error, None, mcp),
        concat!(
            "Cannot resolve the repository. Site has no searchable pages.\n\n",
            "Target 2: target is unavailable\n",
            "npm:example: package source was not found\n\n",
            "Try again."
        )
    );
    let narrow = GrepTextOptions { width: 30, ..mcp };
    assert!(format_grep_error(&error, None, narrow).ends_with(concat!(
        "Target 2: target is\nunavailable\n",
        "npm:example: package source\nwas not found\n\n",
        "Try again."
    )));

    let details = error.details.as_mut().unwrap();
    details["action"] = details["hint"].clone();
    assert_eq!(
        format_grep_error(&error, None, mcp)
            .matches("Target 2:")
            .count(),
        1
    );
}

#[tokio::test]
async fn retryability_defaults_follow_the_failure_kind() {
    for (api_code, retryable, expected_code, expected_retry) in [
        ("BACKEND_FAILURE", None, "BACKEND_ERROR", true),
        ("BACKEND_FAILURE", Some(false), "BACKEND_ERROR", false),
        ("GREP_BACKEND_PROTOCOL_ERROR", None, "PROTOCOL_ERROR", false),
    ] {
        let mut problem = json!({"code":api_code, "detail":"Search failed."});
        if let Some(retryable) = retryable {
            problem["retryable"] = json!(retryable);
        }
        let error = run_fixture(Err((503, &problem.to_string())), options(GrepSyntax::Mcp))
            .await
            .unwrap_err();
        assert_eq!(error.code, expected_code);
        assert_eq!(error.retryable, expected_retry);
    }
}

#[tokio::test]
async fn terminal_cursor_and_terms_problems_keep_the_host_recovery_action() {
    for syntax in [GrepSyntax::Cli, GrepSyntax::Mcp] {
        let options = options(syntax);
        let cursor = run_fixture(
            Err((
                400,
                r#"{"code":"GREP_CURSOR_INVALID","detail":"Cursor expired."}"#,
            )),
            options,
        )
        .await
        .unwrap_err();
        assert_eq!(cursor.code, "INVALID_ARGUMENT");
        assert!(format_grep_error(&cursor, None, options).contains(
            "Restart explicitly without the cursor, using the same targets and controls."
        ));
        let terms = run_fixture(
            Err((
                403,
                r#"{"code":"TERMS_ACCEPTANCE_REQUIRED","detail":"Terms required."}"#,
            )),
            options,
        )
        .await
        .unwrap_err();
        assert_eq!(terms.code, "TERMS_ACCEPTANCE_REQUIRED");
        let text = format_grep_error(&terms, None, options);
        assert!(text.contains("Terms acceptance required."));
        assert_eq!(
            text.contains("githits settings terms accept"),
            syntax == GrepSyntax::Cli
        );
    }
}

#[tokio::test]
async fn empty_headlines_distinguish_covered_pending_failed_and_expired_searches() {
    let mut empty: Value = serde_json::from_str(MIXED).unwrap();
    empty["hits"] = json!([]);
    empty["total_matches"] = json!(0);
    empty["targets"][1]["traversal"] = json!("complete");
    for (traversal, cursor, headline, source_flag) in [
        ("complete", None, "No matches found.", "no results"),
        (
            "resumable_limit",
            Some("next"),
            "No matches on this page.",
            "no matches returned",
        ),
        (
            "cursor_expired",
            None,
            "No matches returned; some requested content could not be",
            "hosted documentation",
        ),
    ] {
        empty["traversal"] = json!(traversal);
        empty["next_cursor"] = json!(cursor);
        let output = run_fixture(Ok(&empty.to_string()), options(GrepSyntax::Cli))
            .await
            .unwrap();
        assert!(output.starts_with(headline), "{output}");
        assert!(output.contains(source_flag), "{output}");
        if traversal == "cursor_expired" {
            assert!(output.contains("Cursor expired; the search could not continue."));
            assert!(output.contains("omit --cursor."));
        }
    }

    let mut failed = empty.clone();
    failed["targets"][0]["files_scanned"] = json!(0);
    failed["targets"][0]["readiness"] = json!("read_failed");
    failed["targets"][0]["traversal"] = json!("failed");
    failed["targets"][1] = failed["targets"][0].clone();
    failed["targets"][1]["target_index"] = json!(1);
    failed["traversal"] = json!("failed");
    let output = run_fixture(Ok(&failed.to_string()), options(GrepSyntax::Cli))
        .await
        .unwrap();
    assert!(
        output.starts_with("None of the requested content could be searched."),
        "{output}"
    );
    assert!(output.contains("search failed"));
    assert!(output.contains("No further failure details were provided."));

    let pending = run_fixture(Ok(PARTIAL), options(GrepSyntax::Mcp))
        .await
        .unwrap();
    assert!(
        pending.starts_with("No matches available yet; requested content is still being prepared.")
    );
    assert!(pending.contains("Preparing:"));
    assert!(pending.contains("Use wait_timeout_ms=30000; omit cursor."));
}

#[tokio::test]
async fn unavailable_sources_keep_nearby_refs_and_hosted_documentation_alternatives() {
    let mut fixture: Value = serde_json::from_str(PARTIAL).unwrap();
    fixture["unavailable_targets"] = json!([
        {"input_index":0, "target":"npm:example@1.2.3", "reason":"package_source_ref_not_found",
         "retryable":false, "message":"No matching ref.", "suggested_refs":[
           {"ref":"v1.2.2"},{"ref":"v1.2.1"},{"ref":"v1.2.0"},{"ref":"v1.1.0"}
         ], "suggested_site_targets":["site:docs.example.test"]},
        {"input_index":1, "target":"npm:empty", "reason":"no_grep_scopes", "retryable":false}
    ]);
    let output = run_fixture(Ok(&fixture.to_string()), options(GrepSyntax::Mcp))
        .await
        .unwrap();
    assert!(
        output.contains("Not searched:\n  - npm:example@1.2.3: published, but source not searched")
    );
    assert!(output.contains("Nearby refs: v1.2.2, v1.2.1, v1.2.0."));
    assert!(!output.contains("v1.1.0"));
    assert!(output.contains("Search hosted documentation instead: site:docs.example.test"));
    assert!(output.contains("choose a different package, repository or site target"));
}

#[tokio::test]
async fn coverage_reports_stale_refs_and_loss_of_searchable_content() {
    let mut fixture: Value = serde_json::from_str(MIXED).unwrap();
    let scope = &mut fixture["targets"][0];
    scope["readiness"] = json!("stale");
    scope["files_in_scope"] = json!(17);
    scope["binary_files_skipped"] = json!(2);
    scope["files_too_large_skipped"] = json!(1);
    scope["file_issues_omitted"] = json!(3);
    scope["file_issues"] = json!([{
        "file_path":"src/large.ts","line":3,"line_bytes":999,"code":"LINE_TOO_LARGE",
        "content_safety":{"filtered":true,"modifications":[]}
    }]);
    let output = run_fixture(Ok(&fixture.to_string()), options(GrepSyntax::Mcp))
        .await
        .unwrap();
    for phrase in [
        "stale snapshot",
        "Requested ref: v1.2.3.",
        "Searched 1 of 17 files.",
        "Skipped 2 binary files.",
        "Skipped 1 oversized file.",
        "File issue src/large.ts:3; LINE_TOO_LARGE; safety normalization applied.",
        "3 additional file issue(s) omitted.",
    ] {
        assert!(output.contains(phrase), "{phrase}: {output}");
    }
}

#[tokio::test]
async fn shared_physical_sources_are_listed_once_with_requested_source_identity() {
    let mut fixture: Value = serde_json::from_str(MIXED).unwrap();
    let mut second = fixture["targets"][0].clone();
    second["target_index"] = json!(2);
    let request = "github:example/example@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    second["target"] = json!(request);
    second["requested_ref"] = json!("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    fixture["targets"].as_array_mut().unwrap().push(second);
    fixture["targets"][1]["readiness"] = json!("unspecified");
    fixture["targets"][1]["canonical_site"] = json!("https://docs.example.test/");
    fixture["hits"].as_array_mut().unwrap().truncate(1);
    fixture["total_matches"] = json!(1);

    let output = run_fixture(Ok(&fixture.to_string()), options(GrepSyntax::Cli))
        .await
        .unwrap();
    let sources = output
        .split("\n\n")
        .find(|section| section.starts_with("Sources:"))
        .unwrap();
    assert_eq!(
        sources
            .lines()
            .filter(|line| line.starts_with("  -"))
            .count(),
        2
    );
    assert!(
        sources
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .contains(&format!("requested: {request}"))
    );
    assert!(sources.contains("not reached on this page"));
    assert!(sources.contains("hosted documentation"));
}

#[tokio::test]
async fn merges_unicode_highlight_spans_and_quotes_exact_read_locators() {
    let mut fixture: Value = serde_json::from_str(MIXED).unwrap();
    let mut second = fixture["hits"][0].clone();
    second["match_start_byte"] = json!(3);
    fixture["hits"][0]["match_start_byte"] = json!(0);
    fixture["hits"][0]["match_end_byte"] = json!(5);
    for hit in [&mut fixture["hits"][0], &mut second] {
        hit["read"]["path"] = json!("dir/a'\t$test.ts");
    }
    fixture["hits"][1] = second;
    let cli = run_fixture(
        Ok(&fixture.to_string()),
        GrepTextOptions {
            color: true,
            width: 33,
            syntax: GrepSyntax::Cli,
        },
    )
    .await
    .unwrap();
    assert!(
        cli.contains("6: \u{1b}[1m\u{1b}[33mcafé pattern\u{1b}[0m"),
        "{cli}"
    );
    assert!(cli.contains(r"$'dir/a\'\x09$test.ts'"), "{cli}");
    assert!(!cli.contains('\t'));
    let headline = cli.split("\n\n").next().unwrap();
    assert_eq!(headline.lines().count(), 2);

    let mcp = run_fixture(Ok(&fixture.to_string()), options(GrepSyntax::Mcp))
        .await
        .unwrap();
    assert!(mcp.contains(r#""dir/a'\t$test.ts""#), "{mcp}");
    assert!(!mcp.contains('\t'));
    assert!(!mcp.contains('\u{1b}'));
    assert!(mcp.contains(r#"cursor="opaque test cursor""#));
}

#[test]
fn site_read_locator_must_include_an_explicit_null_path() {
    let mut fixture: Value = serde_json::from_str(MIXED).unwrap();
    fixture["hits"][1]["read"]
        .as_object_mut()
        .unwrap()
        .remove("path");
    let error = serde_json::from_value::<GrepResponse>(fixture).unwrap_err();
    assert_eq!(error.to_string(), "missing field \x60path\x60");
}

#[tokio::test]
async fn repository_labels_preserve_names_and_non_repository_urls() {
    for (url, label) in [
        (
            "https://github.com/example/example.git",
            "github:example/example.git",
        ),
        (
            "https://github.com/example/example/tree/main",
            "https://github.com/example/example/tree/main",
        ),
        (
            "https://github.com/example/example?view=1",
            "https://github.com/example/example?view=1",
        ),
        (
            "https://code.launchpad.net/~owner/+git/repo",
            "launchpad:~owner/+git/repo",
        ),
        (
            "https://example.googlesource.com/repo",
            "https://example.googlesource.com/repo",
        ),
    ] {
        let mut fixture: Value = serde_json::from_str(MIXED).unwrap();
        fixture["targets"][0]["repo_url"] = json!(url);
        let text = run_fixture(
            Ok(&fixture.to_string()),
            GrepTextOptions {
                width: 120,
                ..options(GrepSyntax::Mcp)
            },
        )
        .await
        .unwrap();
        assert!(text.contains(&format!("  - {label}@01234567")), "{text}");
    }
}

#[tokio::test]
async fn top_level_ref_failure_keeps_ordered_alternatives_and_original_message() {
    let fixture = r#"{"code":"REF_NOT_FOUND","detail":"Original message.","repo_url":"https://github.com/x/y","git_ref":"bad","suggested_refs":[],"available_refs":[{"ref":"main"},{"ref":"v2"}]}"#;
    let error = input(json!({}))
        .prepare(GrepSyntax::Mcp)
        .unwrap()
        .run(
            &MockApi {
                result: Err((404, fixture)),
                wait: 30000,
                cursor: None,
            },
            options(GrepSyntax::Mcp),
        )
        .await
        .unwrap_err();
    assert_eq!(error.code, "REF_NOT_FOUND");
    assert_eq!(error.message, "Original message.");
    assert_eq!(
        error.details.as_ref().unwrap()["availableRefs"],
        json!([{"ref":"main","version":null},{"ref":"v2","version":null}])
    );
    assert_eq!(
        error.text(80, None),
        "Repository https://github.com/x/y has no ref bad.\nDid you mean main, v2?"
    );
}

#[tokio::test]
async fn grep_ref_evidence_handles_ambiguity_and_partial_metadata() {
    for fixture in [
        r#"{"code":"REF_NOT_FOUND","repo_url":42,"git_ref":"bad","detail":"Original message.","available_refs":[{"ref":"main"}]}"#,
        r#"{"code":"AMBIGUOUS_REF","repo_url":"https://github.com/x/y","git_ref":"bad","detail":"Original message.","available_refs":[{"ref":"main"}]}"#,
    ] {
        let error =
            input(json!({"targets":[{"target":"npm:example@1.2.3"},{"target":"github:x/y@bad"}]}))
                .prepare(GrepSyntax::Mcp)
                .unwrap()
                .run(
                    &MockApi {
                        result: Err((404, fixture)),
                        wait: 30000,
                        cursor: None,
                    },
                    options(GrepSyntax::Mcp),
                )
                .await
                .unwrap_err();
        assert_eq!(error.code, "REF_NOT_FOUND");
        assert_eq!(error.corrected_ref_target("github:x/y@bad"), None);
        assert_eq!(error.text(80, None), "Original message.");
    }
}

#[tokio::test]
async fn path_warnings_use_matching_suggestions_once_in_both_formats() {
    let mut page: Value = serde_json::from_str(MIXED).unwrap();
    let warning = json!({"target":"npm:example@1.2.3","path":"packages/example/src/","repository_subpath":"packages/example","requested_input_indices":[0],"message":"Package root repeated","suggestions":[
        {"target":"github:example/example","path":"ignore"},
        {"target":"npm:example@1.2.3","path":"src/"}
    ]});
    page["path_warnings"] = json!([warning, warning]);
    let body = page.to_string();
    let expected = r#"Path is prefixed with package path "packages/example". Did you mean "src/"?"#;
    for format in ["text", "json"] {
        let output=input(json!({"format":format,"wait_timeout_ms":0,"targets":[{"target":"npm:example@1.2.3","path_selectors":[{"kind":"prefix","value":"packages/example/src/"}]}]}))
            .prepare(GrepSyntax::Mcp).unwrap()
            .run(&MockApi{result:Ok(&body),wait:0,cursor:None},options(GrepSyntax::Mcp)).await.unwrap();
        if format == "text" {
            assert_eq!(output.matches(&format!("Warning: {expected}")).count(), 1);
        } else {
            assert_eq!(
                serde_json::from_str::<Value>(&output).unwrap()["pathWarnings"],
                json!([expected])
            );
        }
    }
}

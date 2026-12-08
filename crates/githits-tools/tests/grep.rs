use githits_tools::{
    GrepApi, GrepError, GrepInput, GrepRequest, GrepResponse, GrepSyntax, GrepTextOptions,
    MAX_GREP_WAIT_TIMEOUT_MS, definitions, format_grep_error,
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

struct MockApi {
    result: Result<&'static str, (u16, &'static str)>,
    wait: u32,
    cursor: Option<&'static str>,
}

impl GrepApi for MockApi {
    async fn grep(&self, request: GrepRequest) -> Result<GrepResponse, GrepError> {
        assert_eq!(request.wait_timeout_ms, Some(self.wait));
        assert_eq!(request.cursor.as_deref(), self.cursor);
        assert_eq!(request.targets[0].target, "npm:example@1.2.3");
        assert_eq!(request.pattern, "pattern");
        match self.result {
            Ok(fixture) => Ok(serde_json::from_str(fixture).unwrap()),
            Err((status, fixture)) => {
                let mut problem: githits_api::GrepProblem = serde_json::from_str(fixture).unwrap();
                problem.status = status;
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
    let grep = definitions()
        .into_iter()
        .find(|tool| tool.name == "grep")
        .unwrap();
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
        assert!(result.get(gap).is_none());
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

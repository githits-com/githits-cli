mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, GrepApi, GrepCorpus, GrepError, GrepHit, GrepPathSelector,
    GrepPatternType, GrepRequest, GrepSelectorKind, GrepTarget, MAX_GREP_WAIT_TIMEOUT_MS,
};
use serde_json::{Value, json};

const MIXED: &str = include_str!("fixtures/grep-mixed.json");
const PREPARATION: &str = include_str!("fixtures/grep-preparation.json");

fn request(wait_timeout_ms: u32) -> GrepRequest {
    GrepRequest {
        fields: vec![],
        targets: vec![
            GrepTarget {
                target: "npm:example@1.2.3".into(),
                corpus: Some(GrepCorpus::Source),
                path_selectors: vec![GrepPathSelector {
                    kind: GrepSelectorKind::Exact,
                    value: "src/café.ts".into(),
                }],
            },
            GrepTarget {
                target: "github:example/example".into(),
                corpus: None,
                path_selectors: vec![],
            },
            GrepTarget {
                target: "site:docs.example.test".into(),
                corpus: None,
                path_selectors: vec![],
            },
        ],
        pattern: "pattern".into(),
        pattern_type: GrepPatternType::Literal,
        ignore_case: true,
        context_lines_before: 1,
        context_lines_after: 0,
        max_matches: Some(2),
        cursor: None,
        wait_timeout_ms: Some(wait_timeout_ms),
    }
}

fn body(wire: &str) -> Value {
    let (headers, data) = wire.split_once("\r\n\r\n").unwrap();
    assert!(headers.starts_with("POST /v1/grep HTTP/1.1\r\n"));
    assert!(headers.contains(&format!("authorization: Bearer {LOCAL_TOKEN}")));
    assert!(headers.contains("content-type: application/json"));
    serde_json::from_str(data).unwrap()
}

#[tokio::test]
async fn posts_ordered_targets_and_decodes_repository_and_site_evidence() {
    let (url, wire) = server(200, MIXED).await;
    let client = ApiClient::new(
        url,
        || BearerToken::new(LOCAL_TOKEN),
        |request| {
            assert_eq!(request.method, "POST");
            assert_eq!(request.path, "/v1/grep");
            assert_eq!(request.status, Some(200));
            assert_eq!(request.bytes, MIXED.len());
        },
    )
    .unwrap();
    let result = client
        .grep(request(MAX_GREP_WAIT_TIMEOUT_MS))
        .await
        .unwrap();
    assert_eq!(
        body(&wire.await.unwrap()),
        json!({
            "targets": [
                {"target": "npm:example@1.2.3", "corpus": "source", "path_selectors": [
                    {"kind": "exact", "value": "src/café.ts"}
                ]},
                {"target": "github:example/example"},
                {"target": "site:docs.example.test"}
            ],
            "pattern": "pattern",
            "pattern_type": "literal",
            "ignore_case": true,
            "context_lines_before": 1,
            "context_lines_after": 0,
            "max_matches": 2,
            "wait_timeout_ms": 210000
        })
    );

    assert_eq!(result.total_matches, 2);
    assert_eq!(result.traversal, "resumable_limit");
    assert_eq!(result.next_cursor.as_deref(), Some("opaque test cursor"));
    assert_eq!(result.targets[0].requested_input_indices, [0, 1]);
    assert_eq!(result.targets[1].requested_input_indices, [0, 2]);
    assert!(result.unavailable_targets.is_empty());

    let GrepHit::Repository {
        evidence,
        file_path,
        repository_file_path,
        ..
    } = &result.hits[0]
    else {
        panic!("expected repository hit");
    };
    assert_eq!(file_path, "src/café.ts");
    assert_eq!(repository_file_path, "packages/example/src/café.ts");
    assert_eq!(
        evidence.read.path.as_deref(),
        Some(repository_file_path.as_str())
    );
    assert_eq!(evidence.target_index, 0);
    assert_eq!(evidence.match_start_byte, 6);
    assert_eq!(evidence.source_match_end_byte, 13);
    assert_eq!(evidence.context_before_slices[0].content, "// Before");

    let GrepHit::Site { evidence, page_url } = &result.hits[1] else {
        panic!("expected site hit");
    };
    assert_eq!(&evidence.read.target, page_url);
    assert!(evidence.read.path.is_none());
    assert_eq!(evidence.target_index, 1);
    assert_eq!(
        evidence.content_safety.modifications,
        ["future_normalization"]
    );
}

#[tokio::test]
async fn preserves_preparation_reasons_and_recovery_metadata() {
    let (url, wire) = server(409, PREPARATION).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let GrepError::Problem(problem) = client.grep(request(0)).await.unwrap_err() else {
        panic!("expected typed preparation problem");
    };

    assert_eq!(body(&wire.await.unwrap())["wait_timeout_ms"], 0);
    assert_eq!(problem.repository.common.status, 409);
    assert_eq!(
        problem.repository.common.code,
        "GREP_TARGET_PREPARATION_REQUIRED"
    );
    assert_eq!(
        problem.repository.common.instance.as_deref(),
        Some("urn:request:fixture")
    );
    assert_eq!(
        problem.repository.common.detail,
        "Some targets could not be searched."
    );
    assert_eq!(problem.repository.common.retryable, Some(true));

    let issue = &problem.target_issues[0];
    assert_eq!(issue.input_index, Some(0));
    assert_eq!(issue.target.as_deref(), Some("npm:example@1.2.3"));
    assert_eq!(issue.details.reason, "repository_indexing");
    assert_eq!(
        issue.details.progress_ref.as_deref(),
        Some("source-progress-fixture")
    );
    let candidate = &issue.details.suggested_refs.as_ref().unwrap()[0];
    assert_eq!(candidate.r#ref, "refs/heads/main");
    assert_eq!(candidate.version, None);
    assert_eq!(problem.target_issues[1].input_index, None);
    assert_eq!(
        problem.target_issues[1]
            .details
            .suggested_site_targets
            .as_ref()
            .unwrap(),
        &["site:docs.example.test/reference"]
    );
}

#[tokio::test]
async fn distinguishes_wait_expiry_from_a_preparation_problem() {
    const EXPIRY: &str =
        r#"{"code":"GREP_TIMEOUT","detail":"The grep deadline expired.","retryable":true}"#;
    let (url, wire) = server(504, EXPIRY).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let GrepError::Problem(problem) = client.grep(request(30_000)).await.unwrap_err() else {
        panic!("expected typed deadline problem");
    };

    assert_eq!(body(&wire.await.unwrap())["wait_timeout_ms"], 30_000);
    assert_eq!(problem.repository.common.status, 504);
    assert_eq!(problem.repository.common.code, "GREP_TIMEOUT");
    assert_eq!(problem.repository.common.retryable, Some(true));
    assert!(problem.target_issues.is_empty());
}

#[tokio::test]
async fn repeats_the_controls_and_exact_cursor_without_requesting_wait() {
    let (url, wire) = server(200, MIXED).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let mut next = request(0);
    next.cursor = Some(" opaque test cursor/+ ".into());
    let result = client.grep(next).await.unwrap();
    let captured = body(&wire.await.unwrap());

    assert_eq!(captured["cursor"], " opaque test cursor/+ ");
    assert_eq!(captured["wait_timeout_ms"], 0);
    assert_eq!(captured["pattern"], "pattern");
    assert_eq!(captured["targets"][0]["target"], "npm:example@1.2.3");
    assert_eq!(captured["max_matches"], 2);
    assert_eq!(result.total_matches, 2);
}

#[tokio::test]
async fn retains_public_admission_failures_and_rate_limit_information() {
    for (status, fixture, code, retry_after) in [
        (
            400,
            r#"{"code":"VALIDATION_ERROR","detail":"wait_timeout_ms: must be 0 through 210000."}"#,
            "VALIDATION_ERROR",
            None,
        ),
        (
            429,
            r#"{"code":"QUOTA_EXCEEDED","detail":"Request allowance exceeded.","pool":"requests","limit":200,"resets_at":"2030-01-01T00:00:00Z"}"#,
            "QUOTA_EXCEEDED",
            Some(12),
        ),
    ] {
        let (url, wire) = server(status, fixture).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        let mut input = request(MAX_GREP_WAIT_TIMEOUT_MS + 1);
        input.cursor = Some("opaque cursor".into());
        let GrepError::Problem(problem) = client.grep(input).await.unwrap_err() else {
            panic!("expected typed public problem");
        };
        assert_eq!(problem.repository.common.status, status);
        assert_eq!(problem.repository.common.code, code);
        assert_eq!(problem.repository.common.retry_after_seconds, retry_after);
        if status == 429 {
            assert_eq!(problem.repository.common.pool.as_deref(), Some("requests"));
            assert_eq!(problem.repository.common.limit, Some(200));
            assert_eq!(
                problem.repository.common.resets_at.as_deref(),
                Some("2030-01-01T00:00:00Z")
            );
        }
        assert_eq!(body(&wire.await.unwrap())["wait_timeout_ms"], 210001);
    }
}

#[tokio::test]
async fn retains_public_terms_recovery_links() {
    const TERMS: &str = r#"{
        "code": "TERMS_ACCEPTANCE_REQUIRED",
        "detail": "Accept the terms to continue.",
        "terms_url": "https://example.test/terms",
        "acceptance_url": "https://example.test/settings"
    }"#;
    let (url, wire) = server(403, TERMS).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let GrepError::Problem(problem) = client.grep(request(0)).await.unwrap_err() else {
        panic!("expected typed terms problem");
    };
    assert_eq!(problem.repository.common.status, 403);
    assert_eq!(problem.repository.common.code, "TERMS_ACCEPTANCE_REQUIRED");
    assert_eq!(
        problem.repository.common.terms_url.as_deref(),
        Some("https://example.test/terms")
    );
    assert_eq!(
        problem.repository.common.acceptance_url.as_deref(),
        Some("https://example.test/settings")
    );
    wire.await.unwrap();
}

#[tokio::test]
async fn reports_a_malformed_success_response() {
    let (url, wire) = server(200, r#"{"unexpected":true}"#).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    assert!(matches!(
        client.grep(request(0)).await,
        Err(GrepError::Transport(ApiError::MalformedResponse))
    ));
    wire.await.unwrap();
}

// Recorded public contract example, with the opaque cursor replaced.
#[tokio::test]
async fn selects_grep_evidence_in_the_query_even_on_continuation() {
    use githits_api::GrepGroup::*;
    let (url, capture) = server(200, include_str!("fixtures/grep-selected.json")).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let mut query = request(0);
    query.fields = vec![ResolutionDetails, PathWarnings, IndexingEstimates];
    query.cursor = Some("previous".to_owned());
    let page = client.grep(query).await.unwrap();
    let wire = capture.await.unwrap();
    assert!(wire.starts_with(
        "POST /v1/grep?fields=resolution_details%2Cpath_warnings%2Cindexing_estimates HTTP/1.1"
    ));
    let payload: Value = serde_json::from_str(wire.split_once("\r\n\r\n").unwrap().1).unwrap();
    assert!(payload.get("fields").is_none());
    assert_eq!(payload["cursor"], "previous");
    let rows = page.target_resolutions.unwrap();
    assert_eq!(
        rows[0]
            .target_resolution
            .served
            .as_ref()
            .unwrap()
            .version
            .as_deref(),
        Some("5.2.1")
    );
    assert!(page.path_warnings.unwrap().is_empty());
    assert!(page.indexing_estimates.unwrap().is_empty());
}

#[tokio::test]
async fn missing_selected_evidence_is_not_an_empty_array() {
    use githits_api::GrepGroup::*;
    for field in [ResolutionDetails, PathWarnings, IndexingEstimates] {
        let (url, capture) = server(200, MIXED).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        let mut query = request(0);
        query.fields = vec![field];
        assert!(matches!(
            client.grep(query).await,
            Err(GrepError::Transport(ApiError::MalformedResponse))
        ));
        capture.await.unwrap();
    }
}

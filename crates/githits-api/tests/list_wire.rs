mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, ListApi, ListError, ListIntent, ListRequest,
    MAX_LIST_WAIT_TIMEOUT_MS,
};
use serde_json::{Value, json};

const SOURCE: &str = include_str!("fixtures/list-source.json");
const SITE: &str = include_str!("fixtures/list-site.json");

fn request(target: &str) -> ListRequest {
    ListRequest {
        target: target.into(),
        fields: vec![],
        paths: Vec::new(),
        recursive: None,
        file_types: Vec::new(),
        languages: Vec::new(),
        intents: Vec::new(),
        limit: None,
        after: None,
        wait_timeout_ms: 0,
    }
}

fn wire_body(wire: &str) -> Value {
    let (headers, body) = wire.split_once("\r\n\r\n").unwrap();
    assert!(headers.starts_with("POST /v1/list HTTP/1.1\r\n"));
    assert!(headers.contains(&format!("authorization: Bearer {LOCAL_TOKEN}")));
    assert!(headers.contains("content-type: application/json"));
    serde_json::from_str(body).unwrap()
}

#[tokio::test]
async fn preserves_ordered_filters_and_cursor_on_a_waiting_page() {
    let (url, capture) = server(200, SOURCE).await;
    let client = ApiClient::new(
        url,
        || BearerToken::new(LOCAL_TOKEN),
        |request| {
            assert_eq!(request.method, "POST");
            assert_eq!(request.path, "/v1/list");
            assert_eq!(request.status, Some(200));
            assert_eq!(request.bytes, SOURCE.len());
        },
    )
    .unwrap();
    let result = client
        .list(&ListRequest {
            paths: vec!["src/**".into(), "src/café + helper.ts".into()],
            recursive: Some(true),
            file_types: vec!["source".into()],
            languages: vec!["typescript".into()],
            intents: vec![ListIntent::Production],
            limit: Some(2),
            after: Some(" prev fixture +/% ".into()),
            wait_timeout_ms: MAX_LIST_WAIT_TIMEOUT_MS,
            ..request("npm:@example/demo@1.2.3")
        })
        .await
        .unwrap();
    assert_eq!(
        wire_body(&capture.await.unwrap()),
        json!({
            "target":"npm:@example/demo@1.2.3", "paths":["src/**","src/café + helper.ts"],
            "recursive":true, "file_types":["source"], "languages":["typescript"],
            "intents":["production"], "limit":2, "after":" prev fixture +/% ", "wait_timeout_ms":210000
        })
    );

    assert_eq!(result.inventory_kind, "source");
    assert!(result.has_more);
    assert_eq!(result.next_cursor.as_deref(), Some("next fixture +/%"));
    let file = &result.entries[0];
    assert_eq!(file.path, "src/café + helper.ts");
    assert_eq!(file.line_count, Some(3));
    assert_eq!(file.content_hash.as_deref(), Some("example-file-hash"));
    assert_eq!(
        file.read.as_ref().unwrap().path.as_deref(),
        Some("packages/demo/src/café + helper.ts")
    );
    assert!(file.browse.is_none());
    let dir = &result.entries[1];
    assert!(dir.read.is_none());
    assert_eq!(
        dir.browse.as_ref().unwrap().paths.as_deref().unwrap(),
        ["src/folder/"]
    );
    let provenance = result.target_resolution.unwrap();
    assert!(provenance.resolved_requested.is_none());
    assert_eq!(provenance.suggested_refs[0].r#ref, "main");
    assert_eq!(provenance.suggested_refs[0].version, None);
    assert_eq!(result.indexing_estimate.unwrap().upper_seconds, Some(40));
}

#[tokio::test]
async fn keeps_site_paths_and_both_wait_results() {
    let (url, capture) = server(200, SITE).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let result = client
        .list(&ListRequest {
            paths: vec!["//getting-started/".into()],
            ..request("site:docs.example.test/en")
        })
        .await
        .unwrap();
    assert_eq!(
        wire_body(&capture.await.unwrap()),
        json!({
            "target":"site:docs.example.test/en", "paths":["//getting-started/"], "wait_timeout_ms":0
        })
    );
    assert_eq!(result.inventory_kind, "site");
    assert!(result.next_cursor.is_none());
    assert!(result.resolution.is_none());
    assert_eq!(result.coverage_state.as_deref(), Some("partial"));
    assert_eq!(
        result.entries[0].read.as_ref().unwrap().path.as_deref(),
        Some("getting-started")
    );
    let preparation = result.preparation.unwrap();
    assert_eq!(preparation.enqueued, 1);
    assert_eq!(preparation.active_jobs[0].state, "RUNNING");
    assert_eq!(preparation.awaited[0].outcome, "discarded");
    assert_eq!(preparation.awaited[0].status, "failed");
    assert_eq!(preparation.awaited[1].outcome, "cancelled");
    assert_eq!(preparation.awaited[1].status, "superseded");
    assert_eq!(preparation.awaited[2].status, "timeout");
}

#[tokio::test]
async fn retains_preparation_and_opt_in_repository_recovery_evidence() {
    for (body, code) in [
        (
            r#"{"code":"PACKAGE_INDEXING","detail":"Preparing the requested inventory.","indexing_ref":"fixture-progress","retryable":true}"#,
            "PACKAGE_INDEXING",
        ),
        (
            r#"{"code":"SOURCE_INVENTORY_SCOPE_UNAVAILABLE","detail":"Package inventory unavailable.","repo_url":"https://github.com/example/demo","commit_sha":"0123456789abcdef0123456789abcdef01234567"}"#,
            "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
        ),
    ] {
        let (url, capture) = server(409, body).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        let failure = client.list(&request("npm:@example/demo@1.2.3")).await;
        capture.await.unwrap();
        let ListError::Problem(problem) = failure.unwrap_err() else {
            panic!("expected list problem");
        };
        assert_eq!(problem.common.status, 409);
        assert_eq!(problem.common.code, code);
        if code == "PACKAGE_INDEXING" {
            assert_eq!(problem.indexing_ref.as_deref(), Some("fixture-progress"));
            assert_eq!(problem.common.retryable, Some(true));
            assert!(problem.repo_url.is_none());
        } else {
            assert_eq!(
                problem.repo_url.as_deref(),
                Some("https://github.com/example/demo")
            );
            assert_eq!(
                problem.commit_sha.as_deref(),
                Some("0123456789abcdef0123456789abcdef01234567")
            );
            assert!(problem.indexing_ref.is_none());
        }
    }
}

#[tokio::test]
async fn reports_malformed_success_without_inventing_a_page() {
    let (url, capture) = server(200, r#"{"inventory_kind":"source"}"#).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let failure = client.list(&request("npm:@example/demo@1.2.3")).await;
    capture.await.unwrap();
    assert!(matches!(
        failure,
        Err(ListError::Transport(ApiError::MalformedResponse))
    ));
}

#[tokio::test]
async fn rejects_a_page_that_cannot_be_continued() {
    for body in [
        r#"{"inventory_kind":"source","requested_target":"npm:demo","entries":[],"has_more":true}"#,
        r#"{"inventory_kind":"source","requested_target":"npm:demo","entries":[],"has_more":true,"next_cursor":null}"#,
        r#"{"inventory_kind":"source","requested_target":"npm:demo","entries":[],"has_more":true,"next_cursor":""}"#,
        r#"{"inventory_kind":"source","requested_target":"npm:demo","entries":[],"has_more":true,"next_cursor":" \t "}"#,
    ] {
        let (url, capture) = server(200, body).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        let failure = client.list(&request("npm:demo")).await;
        capture.await.unwrap();
        assert!(matches!(
            failure,
            Err(ListError::Transport(ApiError::MalformedResponse))
        ));
    }
}

#[tokio::test]
async fn optional_inventory_groups_belong_only_in_the_query() {
    use githits_api::ListGroup::*;
    for (fields, query) in [
        (
            vec![Hint, IndexingEstimates, ResolutionDetails],
            "hint%2Cindexing_estimates%2Cresolution_details",
        ),
        (
            vec![IndexingEstimates, ResolutionDetails],
            "indexing_estimates%2Cresolution_details",
        ),
        (vec![Hint, IndexingEstimates], "hint%2Cindexing_estimates"),
        (vec![IndexingEstimates], "indexing_estimates"),
    ] {
        let (url, capture) = server(200, SOURCE).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        client
            .list(&ListRequest {
                fields,
                ..request("npm:demo")
            })
            .await
            .unwrap();
        let wire = capture.await.unwrap();
        assert!(wire.starts_with(&format!("POST /v1/list?fields={query} HTTP/1.1")));
        assert_eq!(
            serde_json::from_str::<Value>(wire.split_once("\r\n\r\n").unwrap().1).unwrap(),
            json!({"target":"npm:demo","wait_timeout_ms":0})
        );
    }
}

#[tokio::test]
async fn decodes_structured_indexing_without_requiring_a_progress_ref() {
    let (url, capture) = server(409, include_str!("fixtures/list-indexing.json")).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let Err(ListError::Problem(problem)) = client.list(&request("npm:express")).await else {
        panic!("expected a structured problem")
    };
    capture.await.unwrap();
    assert_eq!(problem.package.as_deref(), Some("npm:express"));
    assert!(problem.indexing_ref.is_none());
    assert_eq!(problem.indexing_estimate.unwrap().upper_seconds, Some(42));
    assert_eq!(problem.available_versions.unwrap()[0].r#ref, "v5.2.1");
    assert!(problem.hint.is_some());
}

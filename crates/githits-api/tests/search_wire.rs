mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, MAX_SEARCH_WAIT_TIMEOUT_MS, SearchApi, SearchError,
    SearchFilters, SearchGroup, SearchRequest, SearchSource, SearchTarget, Url,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

const INTERIM: &str = include_str!("fixtures/search-interim.json");
const GROUPS: &[SearchGroup] = &[
    SearchGroup::ResultsWithHighlights,
    SearchGroup::RepositoryEvidence,
    SearchGroup::DocumentationPreview,
    SearchGroup::Read,
    SearchGroup::LocatorDetails,
    SearchGroup::IndexingStatus,
    SearchGroup::IndexingEstimates,
    SearchGroup::ResolutionDetails,
];

fn request() -> SearchRequest {
    SearchRequest {
        query: r#"name:"my guide" OR routing"#.into(),
        targets: vec![
            SearchTarget::Package {
                registry: "npm".into(),
                name: "@example/demo".into(),
                version: None,
            },
            SearchTarget::Repository {
                repo_url: "https://github.com/example/project".into(),
                git_ref: Some("feature/topic".into()),
            },
            SearchTarget::Site {
                site: "docs.example.test/en".into(),
            },
        ],
        sources: Some(vec![SearchSource::Docs, SearchSource::Code]),
        filters: Some(SearchFilters {
            path_prefix: Some("sources/".into()),
            public_only: Some(false),
            ..SearchFilters::default()
        }),
        allow_partial_results: true,
        limit: 2,
        offset: 4,
        wait_timeout_ms: MAX_SEARCH_WAIT_TIMEOUT_MS,
    }
}

#[tokio::test]
async fn sends_ordered_scope_and_reads_interim_results_with_all_evidence() {
    let (url, capture) = server(200, INTERIM).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let observation = client.search(&request(), GROUPS).await.unwrap();
    let wire = capture.await.unwrap();
    let (headers, body) = wire.split_once("\r\n\r\n").unwrap();
    assert!(
        headers.starts_with("POST /v1/searches?fields=results.highlights%2Cresults.repository_evidence%2Cresults.documentation_preview%2Cresults.read%2Cresults.locator_details%2Csources.indexing_status%2Cprogress.indexing_estimates%2Cresolution_details HTTP/1.1\r\n")
    );
    let request: Value = serde_json::from_str(body).unwrap();
    assert_eq!(
        request,
        json!({
            "query":r#"name:"my guide" OR routing"#,
            "targets":[
                {"registry":"npm","name":"@example/demo"},
                {"repo_url":"https://github.com/example/project","git_ref":"feature/topic"},
                {"site":"docs.example.test/en"}
            ],
            "sources":["docs","code"], "filters":{"path_prefix":"sources/","public_only":false},
            "allow_partial_results":true,"limit":2,"offset":4,"wait_timeout_ms":210000
        })
    );
    assert!(!observation.completed);
    assert_eq!(observation.status.as_deref(), Some("indexing"));
    assert_eq!(
        observation.search_ref.as_deref(),
        Some("fixture/ref%2Fwith space?#")
    );
    let result = observation.result.unwrap();
    assert!(result.partial_results);
    assert!(result.page.has_more);
    assert_eq!((result.page.offset, result.page.returned), (4, 1));
    let hit = &result.results[0];
    assert_eq!(
        hit.locator.docs_read_target.as_deref(),
        Some("https://docs.example.test/en/guide/")
    );
    assert_eq!(
        hit.highlights.as_ref().unwrap().title.as_deref(),
        Some(&[[0, 5]][..])
    );
    let source = &observation.sources.unwrap().source_status[0];
    assert_eq!(source.status.target_label, "site:docs.example.test/en");
    let coverage = source.contributors[0].coverage.as_ref().unwrap();
    assert_eq!(coverage.frontier_remaining, None);
    assert_eq!(coverage.artifact_overflow_page_count, Some(1));
    let progress = observation.progress.unwrap();
    assert_eq!((progress.targets_ready, progress.targets_total), (1, 2));
    assert_eq!(progress.targets[0].available_refs[0].r#ref, "v1");
    assert_eq!(progress.targets[0].progress.served, None);
}

#[tokio::test]
async fn polls_the_opaque_ref_once_without_exposing_it_in_diagnostics() {
    let (url, capture) = server(200, r#"{"completed":false,"selected_fields":["results"],"status":"deferred","search_ref":"fixture/ref%2Fwith space?#","query_warnings":[],"result":null,"targets":null,"expires_at":null}"#).await;
    let paths = Arc::new(Mutex::new(Vec::new()));
    let recorded = paths.clone();
    let client = ApiClient::new(
        url,
        || BearerToken::new(LOCAL_TOKEN),
        move |event| {
            recorded
                .lock()
                .unwrap()
                .push((event.method, event.path.to_owned()));
        },
    )
    .unwrap();
    let observation = client
        .search_status(
            "fixture/ref%2Fwith space?#",
            MAX_SEARCH_WAIT_TIMEOUT_MS,
            GROUPS,
        )
        .await
        .unwrap();
    let wire = capture.await.unwrap();
    assert!(wire.starts_with(
        "GET /v1/searches/fixture%2Fref%252Fwith%20space%3F%23?wait_timeout_ms=210000&fields=results.highlights%2Cresults.repository_evidence%2Cresults.documentation_preview%2Cresults.read%2Cresults.locator_details%2Csources.indexing_status%2Cprogress.indexing_estimates%2Cresolution_details HTTP/1.1\r\n"
    ));
    assert!(!observation.completed);
    assert_eq!(observation.status.as_deref(), Some("deferred"));
    assert!(observation.result.is_none());
    assert!(observation.progress.is_none());
    assert_eq!(
        *paths.lock().unwrap(),
        [("GET", "/v1/searches/{search_ref}".to_owned())]
    );
}

#[tokio::test]
async fn accepts_immediate_results_without_a_session_ref() {
    let (url, capture) = server(200, r#"{"completed":true,"selected_fields":["results"],"status":null,"search_ref":null,"expires_at":null,"query_warnings":[],"targets":null,"result":{"query":"routing","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},"partial_results":false,"source_status":[],"evidence_notice":null}}"#).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let observation = client
        .search(&request(), &[SearchGroup::Results])
        .await
        .unwrap();
    assert!(
        capture
            .await
            .unwrap()
            .starts_with("POST /v1/searches?fields=results HTTP/1.1\r\n")
    );
    assert!(observation.completed);
    assert_eq!(observation.search_ref, None);
    assert!(observation.result.unwrap().results.is_empty());
}

#[tokio::test]
async fn preserves_status_problems_and_reports_a_malformed_success() {
    for (status, body) in [
        (
            404,
            r#"{"code":"NOT_FOUND","detail":"The requested search session was not found.","retryable":false}"#,
        ),
        (
            429,
            r#"{"code":"RATE_LIMITED","detail":"Try again later.","retryable":true}"#,
        ),
        (200, r#"{"completed":false}"#),
    ] {
        let (url, capture) = server(status, body).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        let error = client
            .search_status("fixture-ref", 0, &[SearchGroup::Progress])
            .await
            .unwrap_err();
        assert!(capture.await.unwrap().starts_with(
            "GET /v1/searches/fixture-ref?wait_timeout_ms=0&fields=progress HTTP/1.1\r\n"
        ));
        match (status, error) {
            (404, SearchError::Problem(problem)) => {
                assert_eq!(problem.common.status, 404);
                assert_eq!(problem.common.code, "NOT_FOUND");
                assert_eq!(problem.common.retryable, Some(false));
            }
            (429, SearchError::Problem(problem)) => {
                assert_eq!(problem.common.status, 429);
                assert_eq!(problem.common.code, "RATE_LIMITED");
                assert_eq!(problem.common.retry_after_seconds, Some(12));
            }
            (200, SearchError::Transport(ApiError::MalformedResponse)) => {}
            (_, error) => panic!("Unexpected search result: {error}"),
        }
    }
}

#[tokio::test]
async fn rejects_waits_over_the_public_limit_before_requesting_credentials() {
    let client = validation_client();
    let mut request = request();
    request.wait_timeout_ms = MAX_SEARCH_WAIT_TIMEOUT_MS + 1;
    for result in [
        client.search(&request, &[]).await,
        client
            .search_status("fixture-ref", request.wait_timeout_ms, &[])
            .await,
    ] {
        let Err(SearchError::Transport(ApiError::InvalidRequest { code, detail })) = result else {
            panic!("Expected a public wait validation error");
        };
        assert_eq!(code.as_deref(), Some("VALIDATION_ERROR"));
        assert_eq!(
            detail.as_deref(),
            Some("wait_timeout_ms exceeds the public API limit of 210000 ms.")
        );
    }
}

#[tokio::test]
async fn rejects_empty_and_dot_segment_search_references_before_transport() {
    let client = validation_client();
    for search_ref in ["", ".", ".."] {
        let error = client.search_status(search_ref, 0, &[]).await.unwrap_err();
        assert!(matches!(
            error,
            SearchError::Transport(ApiError::InvalidRequest { code: Some(code), .. })
                if code == "VALIDATION_ERROR"
        ));
    }
}

fn validation_client() -> ApiClient {
    ApiClient::new(
        Url::parse("http://127.0.0.1:1").unwrap(),
        || panic!("must validate first"),
        |_| panic!("must not send a request"),
    )
    .unwrap()
}

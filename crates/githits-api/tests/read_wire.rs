mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, MAX_READ_WAIT_TIMEOUT_MS, ReadApi, ReadError, ReadRequest,
    ReadResponse, Url,
};
use std::collections::BTreeMap;

const CODE: &str = r#"{
  "kind": "code",
  "path": "src/café a+b.ts:7",
  "repository_file_path": "packages/example/src/café a+b.ts:7",
  "is_binary": false,
  "code_index_state": "ready",
  "indexing_ref": null,
  "target_resolution": {
    "requested": {
      "kind": "package", "registry": "npm", "name": "@scope/example", "version": "1.2.3",
      "repo_url": null, "git_ref": null, "commit_sha": null
    },
    "resolved_requested": {
      "kind": null, "registry": "npm", "name": "@scope/example", "version": "1.2.3",
      "repo_url": "https://github.com/example/example", "git_ref": "v1.2.3", "commit_sha": null
    },
    "served": {
      "kind": null, "registry": "npm", "name": "@scope/example", "version": "1.2.3",
      "repo_url": "https://github.com/example/example", "git_ref": "v1.2.3", "commit_sha": "abc",
      "committed_at": "2022-10-08T20:11:42Z"
    },
    "freshness": "future_freshness",
    "freshness_reason": null
  },
  "metadata": {"language": "TypeScript", "total_lines": 12},
  "content": {"start_line": 4, "end_line": 5, "body": "alpha\nbeta\n"}
}"#;

const DOCS: &str = r##"{
  "kind": "documentation",
  "id": "docs:fixture",
  "docs_read_target": "https://docs.example.test/guide",
  "source": {"kind": "crawled", "url": "https://docs.example.test/guide"},
  "metadata": {
    "owner": null, "title": "Guide", "content_format": "markdown",
    "breadcrumbs": ["Docs", "Guide"], "last_updated_at": null, "source_label": null,
    "requested_ref": null, "base_url": null
  },
  "content": {"start_line": 9, "end_line": 10, "total_lines": 12, "body": "# Paths\n", "anchor": "paths"}
}"##;

const PREPARING: &str = r#"{
  "type": "about:blank",
  "title": "Code indexing",
  "status": 503,
  "instance": "urn:request:fixture",
  "code": "PACKAGE_INDEXING",
  "detail": "Code evidence is not ready; retry the request later.",
  "retryable": true
}"#;

fn request(target: &str) -> ReadRequest {
    ReadRequest {
        source_details: false,
        target: target.into(),
        selector: None,
        path: None,
        start_line: None,
        end_line: None,
        wait_timeout_ms: 0,
    }
}

fn query(wire: &str) -> BTreeMap<String, String> {
    let mut lines = wire.lines();
    let first = lines.next().unwrap();
    let url = first
        .strip_prefix("GET ")
        .unwrap()
        .strip_suffix(" HTTP/1.1")
        .unwrap();
    let url = Url::parse(&format!("https://example.test{url}")).unwrap();
    assert_eq!(url.path(), "/v1/read");
    assert!(lines.any(|header| header == format!("authorization: Bearer {LOCAL_TOKEN}")));
    url.query_pairs().into_owned().collect()
}

#[tokio::test]
async fn sends_an_exact_package_path_and_inclusive_range() {
    let (url, wire) = server(200, CODE).await;
    let client = ApiClient::new(
        url,
        || BearerToken::new(LOCAL_TOKEN),
        |request| {
            assert_eq!(request.method, "GET");
            assert_eq!(request.path, "/v1/read");
            assert_eq!(request.status, Some(200));
            assert_eq!(request.bytes, CODE.len());
        },
    )
    .unwrap();
    let result = client
        .read(ReadRequest {
            path: Some("src/café a+b.ts:7".into()),
            start_line: Some(4),
            end_line: Some(5),
            wait_timeout_ms: MAX_READ_WAIT_TIMEOUT_MS,
            ..request("npm:@scope/example@1.2.3")
        })
        .await
        .unwrap();
    assert_eq!(
        query(&wire.await.unwrap()),
        BTreeMap::from([
            ("target".into(), "npm:@scope/example@1.2.3".into()),
            ("path".into(), "src/café a+b.ts:7".into()),
            ("start_line".into(), "4".into()),
            ("end_line".into(), "5".into()),
            ("wait_timeout_ms".into(), "210000".into()),
        ])
    );
    let ReadResponse::Code(result) = result else {
        panic!("expected code");
    };
    assert_eq!(result.path, "src/café a+b.ts:7");
    assert_eq!(
        result.repository_file_path,
        "packages/example/src/café a+b.ts:7"
    );
    assert_eq!(result.content.body.as_deref(), Some("alpha\nbeta\n"));
    assert_eq!(result.content.end_line, Some(5));
    assert_eq!(result.metadata.total_lines, Some(12));
    assert_eq!(
        result.target_resolution.served.commit_sha.as_deref(),
        Some("abc")
    );
    assert_eq!(
        result.target_resolution.served.committed_at.as_deref(),
        Some("2022-10-08T20:11:42Z")
    );
    assert!(result.target_resolution.requested.committed_at.is_none());
    assert_eq!(
        result.target_resolution.freshness.as_deref(),
        Some("future_freshness")
    );
}

#[tokio::test]
async fn sends_symbol_fragment_as_target_and_decodes_the_resolution_outcome() {
    let (url, wire) = server(
        200,
        r#"{
          "kind":"symbol_resolution","status":"AMBIGUOUS","has_more":true,
          "repo_url":"https://github.com/lodash/lodash",
          "git_ref":"c6e281b878b315c7a10d90f9c2af4cdb112d9625","code_index_state":"current",
          "candidates":[{"name":"map","qualified_path":"runInContext.map","kind":"function",
            "arity":2,"file_path":"lodash.js","start_line":9620,"end_line":9623}]
        }"#,
    )
    .await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let target = "github:lodash/lodash@c6e281b878b315c7a10d90f9c2af4cdb112d9625#map";
    let result = client.read(request(target)).await.unwrap();
    let ReadResponse::SymbolResolution(result) = result else {
        panic!("expected symbol resolution");
    };
    assert_eq!(query(&wire.await.unwrap())["target"], target);
    assert!(result.target_resolution.is_none());
    assert_eq!(result.status, "AMBIGUOUS");
    assert!(result.has_more);
    assert_eq!(
        result.candidates[0].qualified_path.as_deref(),
        Some("runInContext.map")
    );
    assert_eq!(result.candidates[0].end_line, Some(9623));
}

#[test]
fn symbol_lookup_decodes_the_same_package_identities_as_a_file() {
    let file: serde_json::Value = serde_json::from_str(CODE).unwrap();
    let result: ReadResponse = serde_json::from_value(serde_json::json!({
        "kind":"symbol_resolution", "status":"NOT_FOUND", "has_more":false,
        "repo_url":"https://github.com/example/example", "git_ref":"v1.2.3",
        "code_index_state":"current", "candidates":[], "suggestions":[],
        "target_resolution":file["target_resolution"]
    }))
    .unwrap();
    let ReadResponse::SymbolResolution(result) = result else {
        panic!("expected symbol resolution");
    };
    let resolution = result.target_resolution.unwrap();
    for identity in [
        resolution.requested,
        resolution.resolved_requested,
        resolution.served,
    ] {
        assert_eq!(identity.name.as_deref(), Some("@scope/example"));
    }
}

#[tokio::test]
async fn preserves_a_docs_fragment_and_omits_unspecified_arguments() {
    let (url, wire) = server(200, DOCS).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let target = "https://docs.example.test/guide?tag=a%2Bb#paths";
    let result = client
        .read(ReadRequest {
            path: Some(" ".into()),
            ..request(target)
        })
        .await
        .unwrap();
    assert_eq!(
        query(&wire.await.unwrap()),
        BTreeMap::from([
            ("target".into(), target.into()),
            ("wait_timeout_ms".into(), "0".into()),
        ])
    );
    let ReadResponse::Documentation(result) = result else {
        panic!("expected documentation");
    };
    assert_eq!(result.id, "docs:fixture");
    assert_eq!(result.docs_read_target, "https://docs.example.test/guide");
    assert_eq!(result.source.kind, "crawled");
    assert!(result.metadata.owner.is_none());
    assert_eq!(result.content.anchor.as_deref(), Some("paths"));
    assert_eq!(result.content.start_line, Some(9));
    assert_eq!(result.content.total_lines, 12);
}

#[test]
fn distinguishes_binary_from_empty_text() {
    let mut fixture: serde_json::Value = serde_json::from_str(CODE).unwrap();
    fixture["is_binary"] = true.into();
    fixture["content"] = serde_json::json!({"body": null, "start_line": null, "end_line": null});
    fixture["metadata"]["total_lines"] = serde_json::Value::Null;
    let ReadResponse::Code(binary) = serde_json::from_value(fixture.clone()).unwrap() else {
        panic!("expected binary code");
    };
    assert!(binary.is_binary);
    assert!(binary.content.body.is_none());
    assert!(binary.metadata.total_lines.is_none());

    fixture["is_binary"] = false.into();
    fixture["content"] = serde_json::json!({"body": "", "start_line": 0, "end_line": 0});
    fixture["metadata"]["total_lines"] = 0.into();
    let ReadResponse::Code(empty) = serde_json::from_value(fixture).unwrap() else {
        panic!("expected empty code");
    };
    assert!(!empty.is_binary);
    assert_eq!(empty.content.body.as_deref(), Some(""));
    assert_eq!(empty.content.start_line, Some(0));
    assert_eq!(empty.metadata.total_lines, Some(0));
}

#[test]
fn decodes_an_empty_document_with_default_metadata() {
    let mut fixture: serde_json::Value = serde_json::from_str(DOCS).unwrap();
    fixture["content"] = serde_json::json!({
        "body": "", "total_lines": 0, "start_line": null, "end_line": null, "anchor": null
    });
    let ReadResponse::Documentation(empty) = serde_json::from_value(fixture).unwrap() else {
        panic!("expected empty documentation");
    };
    assert_eq!(empty.metadata.title, "Guide");
    assert_eq!(empty.content.total_lines, 0);
    assert!(empty.content.start_line.is_none());
    assert!(empty.content.end_line.is_none());
    assert!(empty.content.body.is_empty());
}

#[tokio::test]
async fn exposes_public_problem_facts_and_http_retry_after() {
    for (status, body, code, retry_after) in [
        (503, PREPARING, "PACKAGE_INDEXING", None),
        (
            404,
            r#"{"code":"REF_NOT_FOUND","detail":"Unknown ref."}"#,
            "REF_NOT_FOUND",
            None,
        ),
        (
            429,
            r#"{"code":"RATE_LIMITED","detail":"Slow down."}"#,
            "RATE_LIMITED",
            Some(12),
        ),
    ] {
        let (url, wire) = server(status, body).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        let result = client.read(request("github:example/example@unknown")).await;
        wire.await.unwrap();
        let ReadError::Problem(problem) = result.unwrap_err() else {
            panic!("expected public read problem");
        };
        assert_eq!(problem.common.status, status);
        assert_eq!(problem.common.code, code);
        assert_eq!(problem.common.retry_after_seconds, retry_after);
        if status == 503 {
            assert_eq!(problem.common.retryable, Some(true));
            assert_eq!(
                problem.common.instance.as_deref(),
                Some("urn:request:fixture")
            );
        }
    }
}

#[tokio::test]
async fn treats_an_unknown_success_variant_as_a_protocol_failure() {
    let (url, wire) = server(200, r#"{"kind":"future"}"#).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let result = client.read(request("github:example/example")).await;
    wire.await.unwrap();
    assert!(matches!(
        result,
        Err(ReadError::Transport(ApiError::MalformedResponse))
    ));
}

#[tokio::test]
async fn sends_selector_as_one_exact_query_value_with_site_path_and_bounds() {
    let (url, wire) = server(200, DOCS).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let selector = " C++ #a%20b &/? ";
    client
        .read(ReadRequest {
            selector: Some(selector.into()),
            path: Some("guide".into()),
            start_line: Some(1),
            end_line: Some(8),
            ..request("site:docs.example.test")
        })
        .await
        .unwrap();
    assert_eq!(
        query(&wire.await.unwrap()),
        BTreeMap::from([
            ("target".into(), "site:docs.example.test".into()),
            ("path".into(), "guide".into()),
            ("selector".into(), selector.into()),
            ("start_line".into(), "1".into()),
            ("end_line".into(), "8".into()),
            ("wait_timeout_ms".into(), "0".into())
        ])
    );
}

#[tokio::test]
async fn source_groups_preserve_content_and_metadata_and_include_timing() {
    let (url, capture) = server(200, include_str!("fixtures/read-selected.json")).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let result = client
        .read(ReadRequest {
            source_details: true,
            path: Some("package.json".into()),
            ..request("npm:express")
        })
        .await
        .unwrap();
    assert_eq!(
        query(&capture.await.unwrap())["fields"],
        "metadata,content,resolution_details,indexing_estimates"
    );
    let ReadResponse::Code(code) = result else {
        panic!("expected code")
    };
    assert_eq!(
        code.target_resolution.served.release_correspondence,
        Some(None)
    );
    assert_eq!(
        code.indexing_estimates.unwrap()[0]
            .estimate
            .as_ref()
            .unwrap()
            .upper_seconds,
        Some(31)
    );
}

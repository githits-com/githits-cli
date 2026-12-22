mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, CodeDiffApi, CodeDiffError, CodeDiffFields, CodeDiffRequest,
    CodeDiffSide, CodeDiffTarget,
};
use serde_json::{Value, json};

const PATCH: &str = include_str!("fixtures/code-diff.json");
const INVENTORY: &str = r#"{
  "package":null,
  "from_resolution":{"requested":"main","ref":"refs/heads/main","commit_sha":"0123456789abcdef0123456789abcdef01234567","ref_kind":"branch","resolved_version":null,"version_source":null},
  "to_resolution":{"requested":"release/next","ref":"refs/heads/release/next","commit_sha":"abcdef0123456789abcdef0123456789abcdef01","ref_kind":"branch","resolved_version":null,"version_source":null},
  "summary":{"files_changed":1,"added":0,"deleted":0,"modified":1,"mode_changed":0,"type_changed":0,"inventory_complete":true,"unprojectable_files":0},
  "scope":{"status":"repository","from_subpath":null,"to_subpath":null,"path_prefix":null,"path_glob":null},
  "content_coverage":"not_requested","content_failure":null,
  "files":[{"path":"lib/example.rs","path_encoding":"utf8","status":"modified","mode_changed":false,"type_changed":false,"content_status":"not_requested","content_safety":{"filtered":false,"modifications":[]}}],
  "has_more_files":false
}"#;

fn repository(fields: CodeDiffFields) -> CodeDiffRequest<'static> {
    CodeDiffRequest {
        target: CodeDiffTarget::Repository {
            repo_url: "https://github.com/fixture/example",
            from_ref: "main",
            to_ref: "release/next",
        },
        resolution_details: false,
        fields,
        max_files: None,
        max_patch_bytes: None,
        path_prefix: None,
        path_glob: None,
    }
}

#[tokio::test]
async fn sends_flat_package_target_and_decodes_partial_patch_success() {
    let (url, capture) = server(200, PATCH).await;
    let client = ApiClient::new(
        url,
        || BearerToken::new(LOCAL_TOKEN),
        |event| {
            assert_eq!(event.method, "POST");
            assert_eq!(event.path, "/v1/code/diff");
            assert_eq!(event.status, Some(200));
            assert_eq!(event.bytes, PATCH.len());
        },
    )
    .unwrap();
    let result = client
        .code_diff(&CodeDiffRequest {
            target: CodeDiffTarget::Package {
                registry: "npm",
                name: "@fixture/example",
                from_version: "1.0",
                to_version: "2.0.0",
            },
            resolution_details: true,
            fields: CodeDiffFields::Patch,
            max_files: Some(2),
            max_patch_bytes: Some(1024),
            path_prefix: None,
            path_glob: Some("lib/**"),
        })
        .await
        .unwrap();
    let wire = capture.await.unwrap();
    let (headers, body) = wire.split_once("\r\n\r\n").unwrap();
    assert!(
        headers
            .starts_with("POST /v1/code/diff?fields=files.patch%2Cresolution_details HTTP/1.1\r\n")
    );
    assert_eq!(
        serde_json::from_str::<Value>(body).unwrap(),
        json!({"registry":"npm","name":"@fixture/example","from_version":"1.0","to_version":"2.0.0",
            "max_files":2,"max_patch_bytes":1024,"path_glob":"lib/**"})
    );
    assert_eq!(result.package.unwrap().name, "@fixture/example");
    assert_eq!(
        result.from_resolution.resolved_version.as_deref(),
        Some("1.0.2")
    );
    assert_eq!(result.scope.status, "repository");
    assert_eq!(result.scope.path_glob.as_deref(), Some("lib/**"));
    assert!(result.has_more_files && result.summary.inventory_complete);
    assert_eq!(result.content_coverage, "failed");
    let failure = result.content_failure.unwrap();
    assert_eq!(failure.retry_after_ms, Some(2500));
    assert_eq!(result.files[0].additions, Some(1));
    assert_eq!(
        result.files[0].patch.as_deref(),
        Some("@@ -1 +1 @@\n-old\n+new\n")
    );
    assert_eq!(result.files[1].path_encoding, "byte_escaped");
    assert_eq!(result.files[1].path, r"lib/opaque\377");
    assert!(result.files[1].content_safety.filtered);
}

#[tokio::test]
async fn selects_inventory_or_stats_and_omits_unused_controls() {
    for (fields, selector) in [
        (CodeDiffFields::Inventory, "files"),
        (CodeDiffFields::Stats, "files.stats"),
    ] {
        let (url, capture) = server(200, INVENTORY).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        let result = client.code_diff(&repository(fields)).await.unwrap();
        let wire = capture.await.unwrap();
        let (headers, body) = wire.split_once("\r\n\r\n").unwrap();
        assert!(headers.starts_with(&format!(
            "POST /v1/code/diff?fields={selector} HTTP/1.1\r\n"
        )));
        assert_eq!(
            serde_json::from_str::<Value>(body).unwrap(),
            json!({"repo_url":"https://github.com/fixture/example","from_ref":"main","to_ref":"release/next"})
        );
        assert!(result.package.is_none());
        assert!(result.content_failure.is_none());
        assert!(result.files[0].additions.is_none());
        assert!(result.files[0].patch.is_none());
    }
}

#[tokio::test]
async fn retains_typed_lookup_recovery_and_its_side() {
    for (body, code, side) in [
        (
            r#"{"code":"VERSION_NOT_FOUND","detail":"The version does not exist.","side":"to","registry":"npm","available_versions":[{"ref":"refs/tags/2","version":"2.0.0"},{"ref":"main","version":null}],"published_versions":["2.0.0","1.0.0"],"published_versions_truncated":true}"#,
            "VERSION_NOT_FOUND",
            CodeDiffSide::To,
        ),
        (
            r#"{"code":"REF_NOT_FOUND","detail":"The ref does not exist.","side":"from","repo_url":"https://github.com/fixture/example","git_ref":"bad-ref","available_refs":[],"suggested_refs":[{"ref":"main","version":null}]}"#,
            "REF_NOT_FOUND",
            CodeDiffSide::From,
        ),
        (
            r#"{"code":"REPOSITORY_NOT_FOUND","detail":"The repository does not exist.","side":"from","repo_url":"https://github.com/fixture/example"}"#,
            "REPOSITORY_NOT_FOUND",
            CodeDiffSide::From,
        ),
    ] {
        let (url, capture) = server(404, body).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        let error = client
            .code_diff(&repository(CodeDiffFields::Inventory))
            .await
            .unwrap_err();
        let CodeDiffError::Problem(problem) = error else {
            panic!("expected a structured lookup problem");
        };
        assert_eq!(problem.common.code, code);
        assert_eq!(problem.common.status, 404);
        assert_eq!(problem.side, Some(side));
        match code {
            "VERSION_NOT_FOUND" => {
                let alternatives = problem.available_versions.unwrap();
                assert_eq!(alternatives[0].version.as_deref(), Some("2.0.0"));
                assert_eq!(alternatives[1].r#ref, "main");
                assert!(alternatives[1].version.is_none());
                assert_eq!(problem.published_versions.unwrap(), ["2.0.0", "1.0.0"]);
                assert_eq!(problem.published_versions_truncated, Some(true));
            }
            "REF_NOT_FOUND" => {
                assert_eq!(problem.git_ref.as_deref(), Some("bad-ref"));
                assert!(problem.available_refs.unwrap().is_empty());
                assert_eq!(problem.suggested_refs.unwrap()[0].r#ref, "main");
            }
            _ => {
                assert_eq!(
                    problem.repo_url.as_deref(),
                    Some("https://github.com/fixture/example")
                );
                assert!(problem.suggested_refs.is_none());
            }
        }
        capture.await.unwrap();
    }
}

#[tokio::test]
async fn retains_both_retry_delay_sources_and_rejects_malformed_success() {
    let (url, capture) = server(429, r#"{"code":"RATE_LIMITED","detail":"Wait.","retryable":true,"retry_after_ms":2700,"stage":"content","limit_kind":"output_bytes"}"#).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let error = client
        .code_diff(&repository(CodeDiffFields::Patch))
        .await
        .unwrap_err();
    let CodeDiffError::Problem(problem) = error else {
        panic!("expected a structured rate-limit problem");
    };
    assert_eq!(problem.common.retry_after_seconds, Some(12));
    assert_eq!(problem.retry_after_ms, Some(2700));
    assert_eq!(problem.stage.as_deref(), Some("content"));
    assert_eq!(problem.limit_kind.as_deref(), Some("output_bytes"));
    capture.await.unwrap();

    let (url, capture) = server(200, r#"{"files":[]}"#).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let error = client
        .code_diff(&repository(CodeDiffFields::Inventory))
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        CodeDiffError::Transport(ApiError::MalformedResponse)
    ));
    capture.await.unwrap();
}

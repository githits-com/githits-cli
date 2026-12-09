mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, BearerToken, ExampleApi, ExampleError, ExampleLicenseMode, ExampleRequest,
    ExampleSearchStatus,
};
use serde_json::{Value, json};

fn request() -> ExampleRequest {
    ExampleRequest {
        query: "  Read a file \u{1f4d6}\n".to_owned(),
        language: None,
        license_mode: None,
    }
}

#[tokio::test]
async fn posts_only_the_generation_inputs_and_preserves_saved_result() {
    let body = r#"{"result":"Markdown\n\n","solution_id":"01900000-0000-7000-8000-000000000012","search_status":"degraded"}"#;
    for with_options in [false, true] {
        let (base, captured) = server(200, body).await;
        let client = ApiClient::new(
            base,
            || BearerToken::new(LOCAL_TOKEN),
            |event| {
                assert_eq!(event.path, "/v1/examples/search");
                assert_eq!(event.method, "POST");
                assert_eq!(event.status, Some(200));
                assert_eq!(event.bytes, body.len());
            },
        )
        .unwrap();
        let mut input = request();
        let mut expected = json!({"query":input.query});
        if with_options {
            input.language = Some("Rust".into());
            input.license_mode = Some(ExampleLicenseMode::Custom);
            expected["language"] = json!("Rust");
            expected["license_mode"] = json!("custom");
        }
        let response = client.generate_example(&input).await.unwrap();
        assert_eq!(response.result, "Markdown\n\n");
        assert_eq!(response.solution_id, "01900000-0000-7000-8000-000000000012");
        assert_eq!(response.search_status, ExampleSearchStatus::Degraded);
        let wire = captured.await.unwrap();
        let (header, body) = wire.split_once("\r\n\r\n").unwrap();
        assert!(header.starts_with("POST /v1/examples/search HTTP/1.1\r\n"));
        assert_eq!(serde_json::from_str::<Value>(body).unwrap(), expected);
    }
}

#[tokio::test]
async fn carries_http_status_problem_details_and_retry_after() {
    let (base, captured) = server(
        429,
        r#"{"status":400,"code":"RATE_LIMITED","detail":"The request was rate limited."}"#,
    )
    .await;
    let client = ApiClient::new(base, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let Err(ExampleError::Problem(problem)) = client.generate_example(&request()).await else {
        panic!("expected a public quota problem");
    };
    assert_eq!(problem.code, "RATE_LIMITED");
    assert_eq!(problem.status, 429);
    assert_eq!(problem.retry_after_seconds, Some(12));
    assert!(
        captured
            .await
            .unwrap()
            .starts_with("POST /v1/examples/search")
    );
}

mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, ResolveTargetApi, ResolveTargetPreference,
    ResolveTargetRequest,
};
use serde_json::{Value, json};

const EMPTY: &str = r#"{"best":null,"protected_matches":[],"targets":[],"ambiguous":false,"ambiguous_reason":"not_ambiguous","related_targets_truncated":false}"#;

fn request() -> ResolveTargetRequest {
    ResolveTargetRequest {
        name: "express".into(),
        query: None,
        registries: vec![],
        preferred_kind: None,
        intent_hints: vec![],
        limit: 8,
        include_ranking: false,
    }
}

#[tokio::test]
async fn selects_ranking_only_for_requested_detail() {
    for ranking in [false, true] {
        let (base, capture) = server(200, EMPTY).await;
        let client = ApiClient::new(
            base,
            || BearerToken::new(LOCAL_TOKEN),
            |event| {
                assert_eq!(event.path, "/v1/experimental/targets/resolve");
                assert_eq!(event.method, "POST");
                assert_eq!(event.status, Some(200));
                assert_eq!(event.bytes, EMPTY.len());
            },
        )
        .unwrap();
        let mut input = request();
        input.include_ranking = ranking;
        let expected = if ranking {
            input.query = Some("JavaScript framework".into());
            input.registries = vec!["npm".into(), "pypi".into()];
            input.preferred_kind = Some(ResolveTargetPreference::Package);
            input.intent_hints = vec!["routing".into()];
            json!({"name":"express","query":"JavaScript framework",
                "registries":["npm","pypi"],"preferred_kind":"package","intent_hints":["routing"],"limit":8})
        } else {
            json!({"name":"express","limit":8})
        };
        let response = client.resolve_target(&input).await.unwrap();
        assert!(response.best.is_none());
        assert!(response.targets.is_empty());
        let wire = capture.await.unwrap();
        let (header, body) = wire.split_once("\r\n\r\n").unwrap();
        let ranking = if ranking { "%2Cranking" } else { "" };
        assert!(header.starts_with(&format!(
            "POST /v1/experimental/targets/resolve?fields=details%2Cavailability{ranking} HTTP/1.1\r\n"
        )));
        assert_eq!(serde_json::from_str::<Value>(body).unwrap(), expected);
    }
}

#[tokio::test]
async fn preserves_rejected_registry_problem_without_retrying() {
    let (base, capture) = server(400, r#"{"code":"VALIDATION_ERROR","detail":"registries: must contain only documented lowercase registries."}"#).await;
    let client = ApiClient::new(base, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let mut input = request();
    input.registries = vec!["pub".into()];
    let error = client.resolve_target(&input).await.unwrap_err();
    assert!(
        matches!(error, ApiError::InvalidRequest { code: Some(code), detail: Some(detail) }
        if code == "VALIDATION_ERROR" && detail.starts_with("registries:"))
    );
    let captured = capture.await.unwrap();
    let (_, body) = captured.split_once("\r\n\r\n").unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(body).unwrap()["registries"],
        json!(["pub"])
    );
}

#[tokio::test]
async fn ranking_just_below_one_stays_fractional() {
    let (base, capture) = server(
        200,
        r#"{
        "protected_matches":[],"ambiguous":false,"ambiguous_reason":"not_ambiguous",
        "related_targets_truncated":false,"targets":[{
            "target":"npm:express","kind":"package","latest_version_malicious_status":"clear",
            "match":{"confidence":"high","protected":false,"score":0.9999999999999999}
        }]
    }"#,
    )
    .await;
    let client = ApiClient::new(base, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let mut input = request();
    input.include_ranking = true;
    let response = client.resolve_target(&input).await.unwrap();
    capture.await.unwrap();
    assert_eq!(
        response.targets[0].r#match.as_ref().unwrap().score,
        Some(0.9999999999999999)
    );
}

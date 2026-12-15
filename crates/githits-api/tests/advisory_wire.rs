mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, Url,
    advisory::{AdvisoryApi, AdvisoryError, AdvisoryReport, AdvisoryRequest},
};

const REPORT: &str = r#"{
  "requested_id":"GHSA-α/part?x#1%2F",
  "advisory":{
    "osv_id":"GHSA-source","aliases":["CVE-2025-0001"],"summary":"Example","details":"Details",
    "source_url":"https://example.test/record","published_at":null,"modified_at":"2025-01-02T03:04:05.001Z",
    "withdrawn_at":"2025-02-02T03:04:05Z",
    "severity":[{"type":"CVSS_V3","score":"CVSS:3.1/AV:N","source":null}],
    "references":[{"type":"WEB","url":null}],
    "affected":[{"package":null,"severity":[],"versions":[],"ranges":[
      {"type":"GIT","repo":"https://example.test/repo","events":[{"introduced":"0","fixed":null,"limit":null,"last_affected":null},{"introduced":null,"last_affected":"abcd","fixed":null,"limit":null}]}]}],
    "content_safety":{"filtered":false,"modifications":[]}
  },
  "affected_packages":{
    "entries":[{"package":{"name":"lib","registry":"npm","ecosystem":"npm"},
      "source_evidence":{"osv_id":"GHSA-source","source_url":"https://example.test/source","modified_at":"2025-01-01",
        "withdrawn_at":null,"affected":[],"affected_version_ranges":null,"fixed_in_versions":[],"affected_version_display":null,
        "content_safety":{"filtered":false,"modifications":[]}},
      "advisories":[{"osv_id":"GHSA-local","source_url":"https://example.test/local",
        "registry":null,"package_name":null,"summary":null,"severity_type":null,"is_malicious":null,
        "published_at":null,"modified_at":null,"withdrawn_at":null,
        "aliases":[],"severity_score":7.5,"affected_version_ranges":[],"fixed_in_versions":["1.1"],
        "affected_version_display":{"ranges":["<1.1"],"total_count":11,"truncated":true},
        "content_safety":{"filtered":true,"modifications":["FUTURE"]}}]}],
    "page_info":{"total_count":8,"has_next_page":true,"end_cursor":"c+/="},
    "coverage":{"source_status":"available","imported_status":"FUTURE"}
  },
  "diagnostics":[{"section":"affected_packages","code":"UPSTREAM_ERROR","message":"Display failed",
    "retryable":true,"candidate_ids":null,"candidate_ids_truncated":null,"path":"/affected_packages/entries/0/source_evidence/affected_version_display"}]
}"#;

fn client(url: Url) -> ApiClient {
    ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap()
}

#[tokio::test]
async fn fetches_one_whole_page_and_preserves_independent_evidence() {
    let (url, wire) = server(200, REPORT).await;
    let request = AdvisoryRequest::new("  GHSA-α/part?x#1%2F\n").unwrap();
    let report = client(url).advisory(request).await.unwrap();
    let received = wire.await.unwrap();
    assert_eq!(
        received.lines().next().unwrap(),
        "GET /v1/vulnerabilities/GHSA-%CE%B1%2Fpart%3Fx%231%252F HTTP/1.1"
    );
    assert!(received.contains(&format!("authorization: Bearer {LOCAL_TOKEN}")));
    let original = report.advisory.unwrap();
    assert_eq!(original.osv_id, "GHSA-source");
    assert!(original.withdrawn_at.is_some());
    assert!(original.affected[0].package.is_none());
    assert_eq!(
        original.affected[0].ranges[0].events[1]
            .last_affected
            .as_deref(),
        Some("abcd")
    );
    let connection = report.affected_packages.unwrap();
    assert_eq!(connection.coverage.imported_status, "FUTURE");
    assert_eq!(connection.page_info.end_cursor.as_deref(), Some("c+/="));
    let group = &connection.entries[0];
    assert!(
        group
            .source_evidence
            .as_ref()
            .unwrap()
            .affected_version_ranges
            .is_none()
    );
    let local = &group.advisories[0];
    assert_eq!(local.affected_version_ranges.as_deref(), Some(&[][..]));
    assert!(local.affected_version_display.as_ref().unwrap().truncated);
    assert_eq!(local.content_safety.modifications, ["FUTURE"]);
    assert_eq!(
        report.diagnostics[0].path.as_deref(),
        Some("/affected_packages/entries/0/source_evidence/affected_version_display")
    );
}

#[test]
fn rejects_unsafe_or_unroutable_ids_before_credentials() {
    for id in [
        "",
        ".",
        " .. ",
        "a b",
        "a\0b",
        "a\u{200d}b",
        &"é".repeat(257),
    ] {
        assert!(AdvisoryRequest::new(id).is_err(), "{id:?}");
    }
    assert!(AdvisoryRequest::new(&"é".repeat(256)).is_ok());
    assert!(
        matches!(AdvisoryRequest::new(".."), Err(ApiError::InvalidRequest {detail: Some(reason), ..}) if reason.contains(".."))
    );
}

#[tokio::test]
async fn validates_page_parameters_before_loading_credentials() {
    let api = ApiClient::new(
        Url::parse("http://127.0.0.1:1").unwrap(),
        || panic!("unexpected credential read"),
        |_| {},
    )
    .unwrap();
    for (limit, after) in [(Some(0), None), (Some(9), None), (None, Some("  "))] {
        let mut request = AdvisoryRequest::new("alias").unwrap();
        request.limit = limit;
        request.after = after;
        let Err(AdvisoryError::Transport(ApiError::InvalidRequest { code, detail })) =
            api.advisory(request).await
        else {
            panic!()
        };
        assert_eq!(code.as_deref(), Some("VALIDATION_ERROR"));
        let detail = detail.unwrap();
        if limit.is_some() {
            assert!(detail.contains("limit") && detail.contains("1-8"));
        } else {
            assert!(detail.contains("after") && detail.contains("nonblank"));
        }
    }
}

#[tokio::test]
async fn continuation_diagnostics_and_opaque_cursor_survive_a_stale_page() {
    let (url, wire) = server(400, r#"{"code":"VALIDATION_ERROR","detail":"Stale page","retryable":false,"diagnostics":[{"section":"affected_packages","code":"STALE","message":"Restart","retryable":false,"candidate_ids":null,"candidate_ids_truncated":null,"path":null}]}"#).await;
    let mut request = AdvisoryRequest::new("id").unwrap();
    request.after = Some(" +/=?& ");
    request.limit = Some(8);
    let Err(AdvisoryError::Problem(problem)) = client(url).advisory(request).await else {
        panic!()
    };
    assert_eq!(problem.common.status, 400);
    assert_eq!(problem.diagnostics[0].code, "STALE");
    let received = wire.await.unwrap();
    let target = received.split_whitespace().nth(1).unwrap();
    let url = Url::parse(&format!("http://localhost{target}")).unwrap();
    assert_eq!(
        url.query_pairs().collect::<Vec<_>>(),
        [
            ("limit".into(), "8".into()),
            ("after".into(), " +/=?& ".into())
        ]
    );
}

#[tokio::test]
async fn retains_ambiguity_candidates_and_retry_headers() {
    for (status, body) in [
        (
            422,
            r#"{"code":"AMBIGUOUS_VULNERABILITY_ID","detail":"Choose","candidate_ids":["A","B"],"candidate_ids_truncated":true}"#,
        ),
        (
            429,
            r#"{"code":"RATE_LIMITED","detail":"Wait","retryable":true}"#,
        ),
    ] {
        let (url, wire) = server(status, body).await;
        let Err(AdvisoryError::Problem(problem)) = client(url)
            .advisory(AdvisoryRequest::new("alias").unwrap())
            .await
        else {
            panic!()
        };
        wire.await.unwrap();
        if status == 422 {
            assert_eq!(problem.candidate_ids.unwrap(), ["A", "B"]);
            assert_eq!(problem.candidate_ids_truncated, Some(true));
        } else {
            assert_eq!(problem.common.retry_after_seconds, Some(12));
        }
    }
}

#[tokio::test]
async fn refuses_malformed_or_misattributed_success() {
    for body in ["{}", REPORT] {
        let (url, wire) = server(200, body).await;
        let err = client(url)
            .advisory(AdvisoryRequest::new("other").unwrap())
            .await
            .unwrap_err();
        wire.await.unwrap();
        assert!(matches!(
            err,
            AdvisoryError::Transport(ApiError::MalformedResponse)
        ));
    }
}

#[test]
fn explicit_nulls_are_distinct_from_missing_evidence() {
    let report: serde_json::Value = serde_json::from_str(REPORT).unwrap();
    for (pointer, key) in [
        ("", "affected_packages"),
        ("/advisory", "withdrawn_at"),
        ("/affected_packages/entries/0/advisories/0", "withdrawn_at"),
    ] {
        let mut body = report.clone();
        let fields = body.pointer_mut(pointer).unwrap().as_object_mut().unwrap();
        fields.insert(key.into(), serde_json::Value::Null);
        assert!(serde_json::from_value::<AdvisoryReport>(body.clone()).is_ok());
        body.pointer_mut(pointer)
            .unwrap()
            .as_object_mut()
            .unwrap()
            .remove(key);
        assert!(
            serde_json::from_value::<AdvisoryReport>(body).is_err(),
            "{pointer}/{key}"
        );
    }
}

mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, Url,
    advisory::{
        AdvisoryApi, AdvisoryError, AdvisoryReport, AdvisoryReportId, AdvisoryReportsApi,
        AdvisoryRequest,
    },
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
  "github_project_records":[],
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

// Public API canonical advisory contract fixture.
const UNIFIED: &str = include_str!("fixtures/unified-advisory.json");

#[tokio::test]
async fn decodes_additive_canonical_public_contract_without_losing_source_claims() {
    let (url, wire) = server(200, UNIFIED).await;
    let report = client(url)
        .advisory(AdvisoryRequest::new("CVE-2026-26996").unwrap())
        .await
        .unwrap();
    assert!(
        wire.await
            .unwrap()
            .starts_with("GET /v1/vulnerabilities/CVE-2026-26996 HTTP/1.1")
    );
    let result = report.advisory_result.unwrap();
    assert_eq!(result.status, "found");
    let advisory = result.advisory.unwrap();
    assert_eq!(advisory.id, "CVE-2026-26996");
    let publication = &advisory.advisory_publications.entries[0];
    assert_eq!(publication.source_publisher, "osv");
    assert_eq!(publication.state, "active");
    assert_eq!(
        publication.affected[0].ranges[0].events[1]
            .last_affected
            .as_deref(),
        Some("abc")
    );
    assert_eq!(report.affected_packages.unwrap().entries.len(), 1);
}

#[test]
fn rejects_malformed_canonical_fields_but_accepts_predeployment_wire() {
    let mut value: serde_json::Value = serde_json::from_str(UNIFIED).unwrap();
    value["advisory_result"]["advisory"]["advisory_publications"]["entries"][0]["affected"][0]["version_rules"] = serde_json::json!([{"version":"1", "version_type":"semver", "status":"affected", "less_than":"2", "less_than_or_equal":null, "changes":[{"at":"1.5","status":"unaffected"}]}]);
    let report: AdvisoryReport = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(
        report
            .advisory_result
            .unwrap()
            .advisory
            .unwrap()
            .advisory_publications
            .entries[0]
            .affected[0]
            .version_rules[0]
            .changes[0]
            .at
            .as_deref(),
        Some("1.5")
    );
    for path in [
        "/advisory_result/status",
        "/advisory_result/advisory/aliases_truncated",
        "/advisory_result/advisory/advisory_publications/entries/0/representative",
    ] {
        let mut malformed = value.clone();
        *malformed.pointer_mut(path).unwrap() = serde_json::json!(42);
        assert!(
            serde_json::from_value::<AdvisoryReport>(malformed).is_err(),
            "{path}"
        );
    }
    value.as_object_mut().unwrap().remove("advisory_result");
    assert!(
        serde_json::from_value::<AdvisoryReport>(value)
            .unwrap()
            .advisory_result
            .is_none()
    );
}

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
        "GET /v1/vulnerabilities/GHSA-%CE%B1%2Fpart%3Fx%231%252F?fields=github_project_records HTTP/1.1"
    );
    assert!(received.contains(&format!("authorization: Bearer {LOCAL_TOKEN}")));
    let original = report.advisory.unwrap();
    assert!(report.github_project_records.unwrap().is_empty());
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
    let mut request = AdvisoryRequest::new("GHSA-id").unwrap();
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
            r#"{"code":"AMBIGUOUS_VULNERABILITY_ID","detail":"Choose","candidate_ids":["A","B"],"candidate_ids_truncated":true,"affected_packages":{"entries":[],"page_info":{"total_count":0,"has_next_page":false,"end_cursor":null},"coverage":{"source_status":"ambiguous","imported_status":"available"}}}"#,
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
            let connection = problem.affected_packages.unwrap();
            assert_eq!(connection.page_info.total_count, 0);
            assert_eq!(connection.coverage.source_status, "ambiguous");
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

#[tokio::test]
async fn selected_projects_limit_the_first_page_before_credentials() {
    let api = ApiClient::new(
        Url::parse("http://127.0.0.1:1").unwrap(),
        || panic!("unexpected credential read"),
        |_| {},
    )
    .unwrap();
    let mut request = AdvisoryRequest::new("GHSA-example").unwrap();
    request.limit = Some(8);
    assert!(matches!(api.advisory(request).await,
        Err(AdvisoryError::Transport(ApiError::InvalidRequest {detail: Some(reason), ..})) if reason.contains("1-7")));
}

#[tokio::test]
async fn verbose_first_page_preserves_metadata_and_project_evidence() {
    let (url, wire) = server(200,r#"{
      "requested_id":"GHSA-example","affected_packages":null,"diagnostics":[],
      "advisory":{"osv_id":"GHSA-example","aliases":[],"summary":null,"details":null,
        "source_url":"https://example.test/source","published_at":null,"modified_at":"2025-01-02","withdrawn_at":null,
        "severity":[],"references":[],"affected":[],"content_safety":{"filtered":false,"modifications":[]},
        "source_metadata":{"schema_version":"1.7.0","related_ids":["B","A"],"upstream_ids":["Z"],
        "credits":[{"name":"Author","contact":["https://example.test/contact"],"type":null}]}},
      "github_project_records":[{"osv_id":"GHSA-example","source_url":"https://example.test/project",
        "summary":null,"withdrawn_at":null,"affected":[{"package":{"ecosystem":"npm","name":"lib"},
        "vulnerable_version_range":"< 2","patched_versions":""},{"package":null,"vulnerable_version_range":null,"patched_versions":null}]}]
    }"#).await;
    let mut request = AdvisoryRequest::new("GHSA-example").unwrap();
    request.detailed = true;
    request.limit = Some(7);
    let response = client(url).advisory(request).await.unwrap();
    assert_eq!(
        wire.await.unwrap().lines().next().unwrap(),
        "GET /v1/vulnerabilities/GHSA-example?fields=advisory.source_metadata%2Cgithub_project_records&limit=7 HTTP/1.1"
    );
    let metadata = response.advisory.unwrap().source_metadata.unwrap();
    assert_eq!(metadata.schema_version, "1.7.0");
    assert_eq!(metadata.related_ids, ["B", "A"]);
    assert_eq!(metadata.upstream_ids, ["Z"]);
    assert_eq!(
        metadata.credits[0].contact,
        ["https://example.test/contact"]
    );
    let project = &response.github_project_records.unwrap()[0];
    assert_eq!(project.affected[0].patched_versions.as_deref(), Some(""));
    assert_eq!(project.affected[0].package.as_ref().unwrap().name, "lib");
    assert!(project.affected[1].patched_versions.is_none());
}

#[tokio::test]
async fn first_page_fields_depend_on_id_and_detail_and_are_never_repeated() {
    for (id, detailed, after, suffix) in [
        ("CVE-id", false, None, ""),
        ("ghsa-id", true, None, "?fields=advisory.source_metadata"),
        ("GHSA-id", true, Some("cursor"), "?after=cursor"),
    ] {
        let (url, wire) = server(404, r#"{"code":"NOT_FOUND","detail":"unknown"}"#).await;
        let mut request = AdvisoryRequest::new(id).unwrap();
        request.detailed = detailed;
        request.after = after;
        assert!(matches!(
            client(url).advisory(request).await,
            Err(AdvisoryError::Problem(_))
        ));
        assert_eq!(
            wire.await.unwrap().lines().next().unwrap(),
            format!("GET /v1/vulnerabilities/{id}{suffix} HTTP/1.1")
        );
    }
}

#[tokio::test]
async fn preserves_project_only_results_and_diagnosed_failures() {
    let (url, wire) = server(200, r#"{"requested_id":"GHSA-id","advisory":null,"affected_packages":null,"diagnostics":[],
        "github_project_records":[{"osv_id":"GHSA-id","source_url":"https://example.test/project","summary":null,"withdrawn_at":null,"affected":[]}]}"#).await;
    let report = client(url)
        .advisory(AdvisoryRequest::new("GHSA-id").unwrap())
        .await
        .unwrap();
    wire.await.unwrap();
    assert_eq!(report.github_project_records.unwrap()[0].osv_id, "GHSA-id");
    let (url, wire) = server(200, r#"{"requested_id":"GHSA-id","advisory":null,"affected_packages":{"entries":[],"coverage":{"source_status":"not_found","imported_status":"available"},"page_info":{"total_count":0,"end_cursor":null,"has_next_page":false}},
      "github_project_records":null,"diagnostics":[{"section":"github_project","code":"UPSTREAM_ERROR","message":"Unavailable","retryable":true,"candidate_ids":null,"candidate_ids_truncated":null,"path":"/github_project_records"}]}"#).await;
    let report = client(url)
        .advisory(AdvisoryRequest::new("GHSA-id").unwrap())
        .await
        .unwrap();
    wire.await.unwrap();
    assert!(report.github_project_records.is_none());
    assert_eq!(report.diagnostics[0].section, "github_project");
    assert_eq!(report.affected_packages.unwrap().page_info.total_count, 0);
}

#[tokio::test]
async fn missing_selected_evidence_is_not_a_valid_success() {
    for (id, detailed, body) in [
        (
            "GHSA-id",
            false,
            r#"{"requested_id":"GHSA-id","advisory":null,"affected_packages":null,"diagnostics":[]}"#,
        ),
        ("GHSA-α/part?x#1%2F", true, REPORT),
    ] {
        let (url, wire) = server(200, body).await;
        let mut request = AdvisoryRequest::new(id).unwrap();
        request.detailed = detailed;
        assert!(matches!(
            client(url).advisory(request).await,
            Err(AdvisoryError::Transport(ApiError::MalformedResponse))
        ));
        wire.await.unwrap();
    }
}

#[tokio::test]
async fn rejects_project_evidence_for_a_different_id_even_when_the_request_id_matches() {
    let (url, wire) = server(
        200,
        r#"{"requested_id":"GHSA-A","advisory":null,"affected_packages":null,"diagnostics":[],
            "github_project_records":[{"osv_id":"GHSA-a","source_url":"https://example.test/other",
            "summary":null,"withdrawn_at":null,"affected":[]}]}"#,
    )
    .await;
    let result = client(url)
        .advisory(AdvisoryRequest::new("GHSA-A").unwrap())
        .await;
    wire.await.unwrap();
    assert!(matches!(
        result,
        Err(AdvisoryError::Transport(ApiError::MalformedResponse))
    ));
}

fn original(id: &str) -> serde_json::Value {
    serde_json::json!({
        "id":id,"url":format!("https://example.test/{id}"),"aliases":[],"related_ids":[],
        "upstream_ids":[],"summary":null,"details":null,"published_at":null,
        "modified_at":"2026-01-01T00:00:00Z","withdrawn_at":null,"severity":[],"references":[],
        "credits":[],"content_safety":{"filtered":false,"modifications":[]}
    })
}

#[tokio::test]
async fn one_post_reads_the_reports_that_findings_name() {
    let problem = serde_json::json!({
        "type":"about:blank","title":"Not found","status":404,"code":"NOT_FOUND",
        "detail":"OSV has no report for this advisory ID.","instance":"id","retryable":false,
        "reason":"fixture"
    });
    let body = serde_json::json!({"results":[
        {"index":0,"report":original("CVE-1")},{"index":1,"error":problem}
    ]});
    let (url, wire) = server(200, body.to_string().leak()).await;
    let ids =
        [("CVE-1", "cve_list"), ("GHSA-1", "osv")].map(|(advisory_id, source)| AdvisoryReportId {
            advisory_id,
            source,
        });
    let results = client(url).advisory_reports(&ids).await.unwrap();
    assert_eq!(results[0].as_ref().unwrap().id, "CVE-1");
    let error = results[1].as_ref().unwrap_err();
    assert_eq!(error.code, "NOT_FOUND");
    assert_eq!((error.status, error.retryable), (404, Some(false)));
    assert_eq!(error.reason.as_deref(), Some("fixture"));
    let request = wire.await.unwrap();
    assert!(request.starts_with("POST /v1/vulnerabilities/reports/batch HTTP/1.1"));
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(request.split_once("\r\n\r\n").unwrap().1)
            .unwrap(),
        serde_json::json!({"reports":[
            {"advisory_id":"CVE-1","source":"cve_list"},{"advisory_id":"GHSA-1","source":"osv"}
        ]})
    );
}

#[tokio::test]
async fn report_batches_reject_missing_moved_and_incomplete_results() {
    let mut incomplete = original("A");
    incomplete.as_object_mut().unwrap().remove("withdrawn_at");
    for results in [
        serde_json::json!([]),
        serde_json::json!([{"index":1,"report":original("A")}]),
        serde_json::json!([{"index":0}]),
        serde_json::json!([{"index":0,"report":incomplete}]),
    ] {
        let (url, wire) = server(
            200,
            serde_json::json!({"results":results}).to_string().leak(),
        )
        .await;
        let ids = [AdvisoryReportId {
            advisory_id: "A",
            source: "osv",
        }];
        let result = client(url).advisory_reports(&ids).await;
        wire.await.unwrap();
        assert!(matches!(
            result,
            Err(AdvisoryError::Transport(ApiError::MalformedResponse))
        ));
    }
}

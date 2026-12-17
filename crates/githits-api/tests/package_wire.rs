use githits_api::{
    ApiClient, ApiError, BearerToken, DataGroup, PackageApi, PackageBatchApi, PackageRequest, Url,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;

mod common;

use common::{LOCAL_TOKEN, server};

const EXPRESS: &str = include_str!("fixtures/express-4.21.2.json");
const VERSION_NOT_FOUND: &str = include_str!("fixtures/version-not-found.json");
const VALIDATION_ERROR: &str = include_str!("fixtures/validation-error.json");

#[test]
fn undated_support_wire() {
    let mut response: Value = serde_json::from_str(EXPRESS).unwrap();
    response["selected_version"]["lifecycle"]["upstream_support"] = json!({
        "product": "Struts",
        "line": "2.2",
        "version": "2.2.3.1",
        "scope": "Security",
        "status": "end_of_life",
        "ends_on": null,
        "stale": false,
        "security_evidence": [],
        "status_evidence": [{
            "source": "https://struts.apache.org/struts2-eol-announcement.html",
            "observed_at": "2026-12-15T05:17:00Z",
            "status": "end_of_life",
            "authority": "publisher",
            "method": "manual"
        }],
        "gaps": [{
            "source": "https://struts.apache.org/struts2-eol-announcement.html",
            "reason": "security_date_unknown"
        }]
    });

    let report: githits_api::PackageInfo = serde_json::from_value(response.clone()).unwrap();
    let support = report
        .selected_version
        .lifecycle
        .unwrap()
        .upstream_support
        .unwrap();
    assert_eq!(support.ends_on, None);
    let claim = support.status_evidence.unwrap().pop().unwrap();
    assert_eq!(
        claim.source,
        "https://struts.apache.org/struts2-eol-announcement.html"
    );
    assert_eq!(claim.observed_at, "2026-12-15T05:17:00Z");
    assert_eq!(claim.status, "end_of_life");
    assert_eq!(claim.authority, "publisher");
    assert_eq!(claim.method, "manual");

    response["selected_version"]["lifecycle"]["upstream_support"]["status_evidence"] = json!([]);
    let report: githits_api::PackageInfo = serde_json::from_value(response.clone()).unwrap();
    assert!(
        report
            .selected_version
            .lifecycle
            .unwrap()
            .upstream_support
            .unwrap()
            .status_evidence
            .unwrap()
            .is_empty()
    );

    response["selected_version"]["lifecycle"]["upstream_support"]
        .as_object_mut()
        .unwrap()
        .remove("status_evidence");
    let report: githits_api::PackageInfo = serde_json::from_value(response).unwrap();
    assert!(
        report
            .selected_version
            .lifecycle
            .unwrap()
            .upstream_support
            .unwrap()
            .status_evidence
            .is_none()
    );
}

#[test]
fn rejects_plain_http_beyond_loopback() {
    let remote = Url::parse("http://example.test/").unwrap();
    assert!(matches!(
        ApiClient::new(remote, || BearerToken::new(LOCAL_TOKEN), |_| {}),
        Err(ApiError::InvalidConfiguration)
    ));
}

#[tokio::test]
async fn encodes_a_scoped_package_and_reports_success_diagnostics() {
    let (url, wire) = server(200, EXPRESS).await;
    let diagnostics = Arc::new(Mutex::new(Vec::new()));
    let observed = Arc::clone(&diagnostics);
    let client = ApiClient::new(
        url.clone(),
        || BearerToken::new(LOCAL_TOKEN),
        move |request| {
            observed.lock().unwrap().push((
                request.method,
                request.path.to_owned(),
                request.status,
                request.bytes,
            ));
        },
    )
    .unwrap();
    let report = client
        .package_info(PackageRequest {
            registry: "npm",
            name: "@scope/name",
            version: Some("4.21.2+fixture"),
            groups: &[
                DataGroup::SelectedVersion,
                DataGroup::ChangelogBody,
                DataGroup::Lifecycle,
                DataGroup::AdvisoryHistory,
            ],
        })
        .await
        .unwrap();
    assert_eq!(report.selected_version.resolved_version, "4.21.2");
    let wire = wire.await.unwrap();
    assert!(wire.contains(&format!("authorization: Bearer {LOCAL_TOKEN}\r\n")));
    let target = wire.split_whitespace().nth(1).unwrap();
    let requested = url.join(target).unwrap();
    assert_eq!(requested.path(), "/v1/packages/npm/@scope%2Fname");
    assert_eq!(
        requested.query_pairs().collect::<BTreeMap<_, _>>(),
        BTreeMap::from([
            (
                "fields".into(),
                "selected_version,selected_version.changelog.body,selected_version.lifecycle,advisory_history".into()
            ),
            ("version".into(), "4.21.2+fixture".into()),
        ])
    );
    assert_eq!(
        *diagnostics.lock().unwrap(),
        [("GET", requested.path().to_owned(), Some(200), EXPRESS.len())]
    );
    assert!(!format!("{:?}", BearerToken::new(LOCAL_TOKEN).unwrap()).contains(LOCAL_TOKEN));
}

#[tokio::test]
async fn maps_public_problem_responses() {
    for (status, body) in [
        (401, r#"{"code":"AUTHENTICATION_REQUIRED"}"#),
        (404, r#"{"code":"PACKAGE_NOT_FOUND"}"#),
        (404, VERSION_NOT_FOUND),
        (404, r#"{"code":"NO_CURRENT_RELEASE"}"#),
        (400, VALIDATION_ERROR),
        (422, ""),
        (429, r#"{"code":"RATE_LIMITED"}"#),
        (502, r#"{"code":"UPSTREAM_ERROR"}"#),
        (502, ""),
        (500, ""),
        (200, r#"{"invalid":true}"#),
        (504, r#"{"code":"TIMEOUT"}"#),
    ] {
        let (url, wire) = server(status, body).await;
        let client = ApiClient::new(
            url,
            || BearerToken::new(LOCAL_TOKEN),
            move |request| {
                assert_eq!(request.status, Some(status));
                assert_eq!(request.bytes, body.len());
            },
        )
        .unwrap();
        let result = client
            .package_info(PackageRequest {
                registry: "npm",
                name: "express",
                version: None,
                groups: &[],
            })
            .await
            .unwrap_err();
        assert!(
            wire.await
                .unwrap()
                .starts_with("GET /v1/packages/npm/express HTTP/1.1")
        );
        match result {
            ApiError::Unauthenticated => assert_eq!(status, 401),
            ApiError::PackageNotFound => assert!(body.contains("PACKAGE_NOT_FOUND")),
            ApiError::VersionNotFound {
                available_versions, ..
            } => {
                assert_eq!(body, VERSION_NOT_FOUND);
                assert_eq!(available_versions.first().unwrap(), "5.3.0");
            }
            ApiError::NoCurrentRelease => assert!(body.contains("NO_CURRENT_RELEASE")),
            ApiError::InvalidRequest { code, detail } => match status {
                400 => {
                    assert_eq!(code.as_deref(), Some("VALIDATION_ERROR"));
                    assert_eq!(
                        detail.as_deref(),
                        Some("registry: must be a supported registry.")
                    );
                }
                422 => assert_eq!((code, detail), (None, None)),
                other => panic!("unexpected status {other}"),
            },
            ApiError::RateLimited {
                retry_after_seconds,
            } => {
                assert_eq!(status, 429);
                assert_eq!(retry_after_seconds, Some(12));
            }
            ApiError::UpstreamFailure { retryable } => {
                assert!(matches!(status, 500 | 502));
                assert_eq!(retryable, status == 502);
                assert!(body.is_empty());
            }
            ApiError::TargetUpstreamFailure { retryable } => {
                assert_eq!(status, 502);
                assert!(retryable);
                assert!(body.contains("UPSTREAM_ERROR"));
            }
            ApiError::MalformedResponse => assert_eq!(status, 200),
            ApiError::Timeout => assert_eq!(status, 504),
            other => panic!("unexpected error {other:?}"),
        }
    }
}

#[tokio::test]
async fn refuses_path_segments_the_url_library_would_drop() {
    let url = Url::parse("http://127.0.0.1:1").unwrap();
    let client = ApiClient::new(
        url,
        || panic!("invalid paths must never retrieve a credential"),
        |_| panic!("invalid paths must never send an HTTP request"),
    )
    .unwrap();
    let valid = PackageRequest {
        registry: "npm",
        name: "express",
        version: None,
        groups: &[],
    };
    for requests in [vec![], vec![valid; 31]] {
        assert!(matches!(
            client.package_info_batch(&requests).await,
            Err(ApiError::InvalidRequest { .. })
        ));
    }
    for (registry, name) in [("", "express"), ("npm", "."), ("npm", ".."), ("npm", "")] {
        let invalid = PackageRequest {
            registry,
            name,
            ..valid
        };
        assert!(matches!(
            client.package_info_batch(&[valid, invalid]).await,
            Err(ApiError::InvalidRequest { .. })
        ));
        let error = client
            .package_info(PackageRequest {
                registry,
                name,
                version: None,
                groups: &[],
            })
            .await;
        assert!(matches!(
            error,
            Err(ApiError::InvalidRequest {
                code: None,
                detail: None
            })
        ));
    }
}

#[tokio::test]
async fn reports_a_network_failure_without_response_data() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        drop(stream);
    });
    let client = ApiClient::new(
        url,
        || BearerToken::new(LOCAL_TOKEN),
        |request| {
            assert_eq!(request.status, None);
            assert_eq!(request.bytes, 0);
        },
    )
    .unwrap();
    let result = client
        .package_info(PackageRequest {
            registry: "npm",
            name: "express",
            version: None,
            groups: &[],
        })
        .await;
    server.await.unwrap();
    assert!(matches!(result, Err(ApiError::Network)));
}

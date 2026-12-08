use githits_api::{ApiClient, ApiError, BearerToken, DataGroup, PackageApi, PackageRequest, Url};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const EXPRESS: &str = include_str!("fixtures/express-4.21.2.json");
const VERSION_NOT_FOUND: &str = include_str!("fixtures/version-not-found.json");
const VALIDATION_ERROR: &str = include_str!("fixtures/validation-error.json");
const LOCAL_TOKEN: &str = "local-wire-test-token";

#[test]
fn rejects_plain_http_beyond_loopback() {
    let remote = Url::parse("http://example.test/").unwrap();
    assert!(matches!(
        ApiClient::new(remote, || BearerToken::new(LOCAL_TOKEN), |_| {}),
        Err(ApiError::InvalidConfiguration)
    ));
}

async fn server(status: u16, body: &'static str) -> (Url, tokio::task::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    let task = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            let mut chunk = [0; 1024];
            let count = stream.read(&mut chunk).await.unwrap();
            assert_ne!(count, 0);
            request.extend_from_slice(&chunk[..count]);
        }
        let retry = if status == 429 {
            "Retry-After: 12\r\n"
        } else {
            ""
        };
        let response = format!(
            "HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{retry}Connection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(response.as_bytes()).await.unwrap();
        String::from_utf8(request).unwrap()
    });
    (url, task)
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
            groups: &[DataGroup::SelectedVersion, DataGroup::ChangelogBody],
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
                "selected_version,selected_version.changelog.body".into()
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
            ApiError::VersionNotFound { available_versions } => {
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
    for (registry, name) in [("", "express"), ("npm", "."), ("npm", ".."), ("npm", "")] {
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

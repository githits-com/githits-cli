mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, DependencyApi, DependencyGroup, DependencyLifecycle,
    DependencyRequest, DependencyTraversal,
};

const EXPANDED: &str = include_str!("fixtures/dependencies.json");
const COMPACT: &str = r#"{"package":{"registry":"npm","name":"fixture","version":"1.0.0"},"analysis":{"lifecycle":["runtime"],"max_depth":null,"traversal":"none"},"dependencies":{"direct":{"count":0,"items":[]},"groups":null}}"#;

fn request(name: &str) -> DependencyRequest<'_> {
    DependencyRequest {
        registry: "npm",
        name,
        version: None,
        groups: &[],
        lifecycles: &[],
        max_depth: None,
    }
}

#[tokio::test]
async fn sends_one_encoded_package_segment_and_only_selected_groups() {
    let (url, capture) = server(200, EXPANDED).await;
    let client = ApiClient::new(
        url,
        || BearerToken::new(LOCAL_TOKEN),
        |event| {
            assert_eq!(event.method, "GET");
            assert_eq!(
                event.path,
                "/v1/packages/npm/@fixture%2Fexample/dependencies"
            );
            assert_eq!(event.status, Some(200));
            assert_eq!(event.bytes, EXPANDED.len());
        },
    )
    .unwrap();
    let result = client
        .package_dependencies(DependencyRequest {
            version: Some("1.2"),
            groups: &[
                DependencyGroup::Direct,
                DependencyGroup::Groups,
                DependencyGroup::Importers,
                DependencyGroup::Issues,
            ],
            lifecycles: &[
                DependencyLifecycle::Runtime,
                DependencyLifecycle::Development,
            ],
            max_depth: Some(2),
            ..request("@fixture/example")
        })
        .await
        .unwrap();
    let wire = capture.await.unwrap();
    assert!(wire.starts_with(concat!(
        "GET /v1/packages/npm/@fixture%2Fexample/dependencies?version=1.2",
        "&fields=dependencies.direct%2Cdependencies.groups%2Cdependencies.importers%2Cdependencies.issues",
        "&lifecycle=runtime%2Cdevelopment&max_depth=2 HTTP/1.1\r\n"
    )));
    assert_eq!(result.package.identity.version.as_deref(), Some("1.2.3"));
    assert_eq!(result.analysis.traversal, DependencyTraversal::DepthLimited);
    let evidence = result.dependencies;
    assert_eq!(
        evidence.direct.unwrap().items[0].version.as_deref(),
        Some("2.0.0")
    );
    let groups = evidence.groups.unwrap();
    assert_eq!(groups.primary_group.as_deref(), Some("runtime"));
    assert_eq!(groups.items[0].default_enabled, Some(true));
    let transitive = evidence.transitive.unwrap();
    assert_eq!(transitive.graph.edges[0].from_index, Some(1));
    assert_eq!(transitive.graph.nodes[1].name, "@fixture/example");
    assert!(transitive.cycles.is_none());
    assert_eq!(evidence.importers.unwrap()[0].target.name, "fixture-child");
    assert_eq!(evidence.issues.unwrap().outdated[0].severity, "major");
}

#[tokio::test]
async fn omits_empty_query_values_and_keeps_unavailable_groups_absent() {
    for (groups, query) in [
        (&[][..], ""),
        (
            &[DependencyGroup::RegistryRepository][..],
            "?fields=package.registry_repository",
        ),
        (
            &[DependencyGroup::Direct][..],
            "?fields=dependencies.direct",
        ),
    ] {
        let (url, capture) = server(200, COMPACT).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        let report = client
            .package_dependencies(DependencyRequest {
                groups,
                ..request("fixture")
            })
            .await
            .unwrap();
        assert!(capture.await.unwrap().starts_with(&format!(
            "GET /v1/packages/npm/fixture/dependencies{query} HTTP/1.1\r\n"
        )));
        assert_eq!(report.dependencies.direct.unwrap().count, 0);
        assert!(report.dependencies.groups.is_none());
        assert!(report.dependencies.transitive.is_none());
        assert!(report.dependencies.issues.is_none());
    }
}

#[tokio::test]
async fn keeps_version_suggestions_separate_from_problem_prose() {
    const DETAIL: &str = "The package registry does not publish that version. Did you mean 3.0.0?";
    for (body, expected_versions) in [
        (
            r#"{"code":"VERSION_NOT_FOUND","detail":"The package registry does not publish that version. Did you mean 3.0.0?"}"#,
            &[][..],
        ),
        (
            r#"{"code":"VERSION_NOT_FOUND","detail":"The package registry does not publish that version. Did you mean 3.0.0?","available_package_versions":["3.0.0","2.0.0"]}"#,
            &["3.0.0", "2.0.0"][..],
        ),
    ] {
        let (url, capture) = server(404, body).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        let result = client
            .package_dependencies(DependencyRequest {
                version: Some("9999.0.0"),
                ..request("fixture")
            })
            .await;
        let Err(ApiError::VersionNotFound {
            detail,
            available_versions,
            ..
        }) = result
        else {
            panic!("expected a missing package version");
        };
        assert_eq!(detail.as_deref(), Some(DETAIL));
        assert_eq!(available_versions.as_slice(), expected_versions);
        assert!(capture.await.unwrap().starts_with(
            "GET /v1/packages/npm/fixture/dependencies?version=9999.0.0 HTTP/1.1\r\n"
        ));
    }
}

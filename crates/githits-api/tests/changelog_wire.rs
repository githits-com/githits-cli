mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, ChangelogApi, ChangelogGroup, ChangelogRequest,
    ChangelogTier, ChangelogTimelineMode, DataGroup, PackageApi, PackageRequest, Url,
};

#[tokio::test]
async fn encodes_changelog_bounds_and_statement_selection_in_one_request() {
    let (url, capture) = server(
        200,
        r#"{"mode":"range","package":{"registry":"npm","name":"@fixture/example","from_version":"1.0.0+build","to_version":"2.0.0"},"entries":[]}"#,
    )
    .await;
    let client = ApiClient::new(
        url,
        || BearerToken::new(LOCAL_TOKEN),
        |event| {
            assert_eq!(event.method, "GET");
            assert_eq!(event.path, "/v1/changelog");
            assert_eq!(event.status, Some(200));
        },
    )
    .unwrap();
    let result = client
        .package_changelog(ChangelogRequest {
            registry: "npm",
            name: "@fixture/example",
            version: None,
            from_version: Some("1.0.0+build"),
            to_version: Some("2.0.0"),
            limit: None,
            fields: &[
                ChangelogGroup::Statements,
                ChangelogGroup::StatementClassifications,
                ChangelogGroup::StatementFullText,
                ChangelogGroup::StatementCoverage,
            ],
            statements_offset: Some(100),
            statements_tiers: &[ChangelogTier::MustAct, ChangelogTier::ShouldKnow],
        })
        .await
        .unwrap();
    assert_eq!(result.package.name, "@fixture/example");
    let captured = capture.await.unwrap();
    let path = captured.split_whitespace().nth(1).unwrap();
    let url = Url::parse(&format!("https://example.test{path}")).unwrap();
    assert_eq!(url.path(), "/v1/changelog");
    let parameters = url
        .query_pairs()
        .collect::<std::collections::BTreeMap<_, _>>();
    for (key, value) in [
        ("registry", "npm"),
        ("name", "@fixture/example"),
        ("from_version", "1.0.0+build"),
        ("to_version", "2.0.0"),
        (
            "fields",
            "statements,statements.classification,statements.full_text,statements.coverage",
        ),
        ("statements_offset", "100"),
        ("statements_tiers", "must_act,should_know"),
    ] {
        assert_eq!(parameters.get(key).map(|value| value.as_ref()), Some(value));
    }
    assert_eq!(parameters.len(), 7);
}

#[tokio::test]
async fn exact_changelog_reads_generation_evidence_for_a_release_without_notes() {
    let (url, capture) = server(
        200,
        r#"{"mode":"exact","source":"package_version","package":{"registry":"npm","name":"@fixture/example","to_version":"2.0.0"},"entries":[{"version":"2.0.0"}],"statements":{"total_count":0,"matching_count":0,"remaining_count":0,"has_more":false,"items":[],"coverage":[{"version":"2.0.0","status":"without_notes","statements_total":0,"generation":{"status":"pending","reason":"budget"}}]}}"#,
    )
    .await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let result = client
        .package_changelog(ChangelogRequest {
            registry: "npm",
            name: "@fixture/example",
            version: Some("2.0.0"),
            from_version: None,
            to_version: None,
            limit: None,
            fields: &[ChangelogGroup::Statements],
            statements_offset: None,
            statements_tiers: &[],
        })
        .await
        .unwrap();
    assert_eq!(result.mode, ChangelogTimelineMode::Exact);
    let statements = result.statements.unwrap();
    let generation = statements.coverage[0].generation.as_ref().unwrap();
    assert_eq!(generation.status, "pending");
    assert_eq!(generation.reason.as_deref(), Some("budget"));
    let captured = capture.await.unwrap();
    assert!(
        captured.starts_with(
            "GET /v1/changelog?registry=npm&name=%40fixture%2Fexample&version=2.0.0&fields=statements "
        ),
        "{captured}"
    );
}

#[tokio::test]
async fn exact_package_recovery_preserves_the_typed_latest_version() {
    let (url, capture) = server(
        404,
        r#"{"code":"VERSION_NOT_FOUND","detail":"Release not found.","latest_version":"2.1.0","available_package_versions":["2.0.0","2.1.0"]}"#,
    )
    .await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let error = client
        .package_info(PackageRequest {
            registry: "npm",
            name: "@fixture/example",
            version: Some("9.0.0"),
            groups: &[DataGroup::ChangelogMetadata, DataGroup::VersionRecovery],
        })
        .await
        .unwrap_err();
    let ApiError::VersionNotFound {
        latest_version,
        available_versions,
        detail,
    } = error
    else {
        panic!("expected typed version recovery")
    };
    assert_eq!(latest_version.as_deref(), Some("2.1.0"));
    assert_eq!(available_versions, ["2.0.0", "2.1.0"]);
    assert_eq!(detail.as_deref(), Some("Release not found."));
    let captured = capture.await.unwrap();
    let path = captured.split_whitespace().nth(1).unwrap();
    let url = Url::parse(&format!("https://example.test{path}")).unwrap();
    assert_eq!(url.path(), "/v1/packages/npm/@fixture%2Fexample");
    assert_eq!(
        url.query_pairs()
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect::<Vec<_>>(),
        [
            (
                "fields".into(),
                "selected_version.changelog,version_recovery".into()
            ),
            ("version".into(), "9.0.0".into()),
        ],
    );
}

#[tokio::test]
async fn exact_statement_page_sends_only_the_pinned_version_and_page_selection() {
    let (url, capture) = server(200,r#"{"mode":"exact","package":{"registry":"npm","name":"example","to_version":"1.0.0+build"},"entries":[{"version":"1.0.0+build"}]}"#).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    client
        .package_changelog(ChangelogRequest {
            registry: "npm",
            name: "example",
            version: Some("1.0.0+build"),
            from_version: None,
            to_version: None,
            limit: None,
            fields: &[ChangelogGroup::Statements],
            statements_offset: Some(100),
            statements_tiers: &[],
        })
        .await
        .unwrap();
    let captured = capture.await.unwrap();
    assert_eq!(
        captured.split_whitespace().nth(1),
        Some(
            "/v1/changelog?registry=npm&name=example&version=1.0.0%2Bbuild&fields=statements&statements_offset=100"
        )
    );
}

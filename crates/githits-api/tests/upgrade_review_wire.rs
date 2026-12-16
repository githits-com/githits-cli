mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, UpgradeReviewApi, UpgradeReviewGroup, UpgradeReviewPackage,
    UpgradeReviewRequest, VulnerabilitySeverity,
};
use serde_json::{Value, json};

const PAIR: UpgradeReviewPackage<'_> = UpgradeReviewPackage {
    registry: "npm",
    name: "@fixture/example",
    current_version: "1.0.0",
    target_version: "2.0.0",
};

const BATCH: &str = r#"{
    "total":2,
    "reviews":[
        {
            "registry":"npm","name":"@fixture/example","current_version":"1.0.0","target_version":"2.0.0",
            "version_delta":"major","unknown_details":[],
            "security":{"introduced":[],"fixed":[],"unchanged":[]},
            "changelog":{"source":null,"fallback":"package_versions","entries":[
                {"version":"2.0.0","detail_source":null,"published_at":null,"html_url":null,
                 "body":"Original notes","body_preview":null,"headline":null}],
                "total_entries":1,"total_entries_with_bodies":1,"truncated":false,"has_release_note_bodies":true}
        },
        {
            "registry":"npm","name":"@fixture/example","current_version":"1.0.0","target_version":"2.0.0",
            "version_delta":"major","unknown_details":[
                {"section":"target_vulnerabilities","code":"vulnerability_checks_incomplete",
                 "message":"Some checks are still running.","retryable":true}],
            "security":{"introduced":[],"fixed":[],"unchanged":[]},
            "changelog":null
        }
    ]
}"#;

#[tokio::test]
async fn posts_one_ordered_batch_with_explicit_evidence_selectors() {
    let (base, capture) = server(200, BATCH).await;
    let client = ApiClient::new(
        base,
        || BearerToken::new(LOCAL_TOKEN),
        |event| {
            assert_eq!(event.method, "POST");
            assert_eq!(event.path, "/v1/package-upgrade-reviews");
            assert_eq!(event.status, Some(200));
            assert_eq!(event.bytes, BATCH.len());
        },
    )
    .unwrap();
    let result = client
        .review_package_upgrades(UpgradeReviewRequest {
            packages: &[PAIR, PAIR],
            min_severity: Some(VulnerabilitySeverity::High),
            changes: Some("all"),
            fields: &[
                UpgradeReviewGroup::DirectSecurityAllPublications,
                UpgradeReviewGroup::Lifecycle,
                UpgradeReviewGroup::TransitiveSecurityPublications,
                UpgradeReviewGroup::ChangelogBody,
                UpgradeReviewGroup::StatementClassification,
                UpgradeReviewGroup::StatementFullText,
                UpgradeReviewGroup::RiskCoverage,
                UpgradeReviewGroup::MigrationGuides,
            ],
        })
        .await
        .unwrap();
    let wire = capture.await.unwrap();
    let (headers, body) = wire.split_once("\r\n\r\n").unwrap();
    assert!(headers.starts_with(
        "POST /v1/package-upgrade-reviews?fields=security.direct.all_publications%2Clifecycle%2Csecurity.transitive.publications%2Cchangelog.body%2Cchangelog.statements.classification%2Cchangelog.statements.full_text%2Crisk_coverage%2Cmigration_guides&changes=all HTTP/1.1\r\n"
    ));
    let pair = json!({"registry":"npm","name":"@fixture/example","current_version":"1.0.0","target_version":"2.0.0"});
    assert_eq!(
        serde_json::from_str::<Value>(body).unwrap(),
        json!({"packages":[pair,pair],"min_severity":"high"})
    );
    assert_eq!(result.total, 2);
    assert_eq!(result.reviews[0].name, "@fixture/example");
    assert_eq!(
        result.reviews[0].changelog.as_ref().unwrap().entries[0]
            .body
            .as_deref(),
        Some("Original notes")
    );
    assert!(result.reviews[1].changelog.is_none());
    assert_eq!(result.reviews[1].unknown_details[0].retryable, Some(true));
}

#[tokio::test]
async fn omits_an_unfiltered_threshold_and_preserves_a_public_problem() {
    let (base, capture) = server(
        400,
        r#"{"code":"VALIDATION_ERROR","detail":"packages[0].current_version: canonical version required."}"#,
    )
    .await;
    let client = ApiClient::new(base, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let error = client
        .review_package_upgrades(UpgradeReviewRequest {
            packages: &[PAIR],
            min_severity: None,
            changes: None,
            fields: &[],
        })
        .await
        .unwrap_err();
    assert!(
        matches!(error, ApiError::InvalidRequest { code: Some(code), detail: Some(detail) }
        if code == "VALIDATION_ERROR" && detail.contains("current_version"))
    );
    let wire = capture.await.unwrap();
    let (headers, body) = wire.split_once("\r\n\r\n").unwrap();
    assert!(headers.starts_with("POST /v1/package-upgrade-reviews HTTP/1.1\r\n"));
    assert!(
        serde_json::from_str::<Value>(body)
            .unwrap()
            .get("min_severity")
            .is_none()
    );
}

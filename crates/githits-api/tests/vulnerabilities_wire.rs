mod common;

use common::{LOCAL_TOKEN, server};
use githits_api::{
    ApiClient, ApiError, BearerToken, Url, VulnerabilityApi, VulnerabilityGroup,
    VulnerabilityRequest, VulnerabilityScope, VulnerabilitySeverity,
};
use std::collections::BTreeMap;

const PAGE: &str = r#"{
  "package":{"registry":"npm","name":"@fixture/example","version":"2.0.0"},
  "filters":{"advisory_scope":"all","min_severity":"high","include_withdrawn":true,"include_bundled_only_findings":false},
  "vulnerabilities":{"advisories":{"entries":[],"page_info":{"total_count":0,"has_next_page":false,"end_cursor":null}}}
}"#;

fn request() -> VulnerabilityRequest<'static> {
    VulnerabilityRequest {
        registry: "npm",
        name: "@fixture/example",
        version: None,
        fields: &[],
        scope: None,
        min_severity: None,
        include_withdrawn: None,
        include_bundled_only_findings: None,
        disputed_only: None,
        limit: None,
        transitive_advisory_limit: None,
        after: None,
    }
}

#[tokio::test]
async fn sends_regular_filter_and_opaque_cursor_as_query_parameters() {
    let (url, capture) = server(200, PAGE).await;
    let client = ApiClient::new(
        url,
        || BearerToken::new(LOCAL_TOKEN),
        |event| {
            assert_eq!(event.method, "GET");
            assert_eq!(event.status, Some(200));
            assert!(!event.path.contains('?'));
        },
    )
    .unwrap();
    let report = client
        .package_vulnerabilities(VulnerabilityRequest {
            version: Some("2.0.0"),
            fields: &[VulnerabilityGroup::Advisories, VulnerabilityGroup::Bundled],
            scope: Some(VulnerabilityScope::All),
            min_severity: Some(VulnerabilitySeverity::High),
            include_withdrawn: Some(true),
            include_bundled_only_findings: Some(false),
            limit: Some(1),
            after: Some("opaque+cursor/=="),
            ..request()
        })
        .await
        .unwrap();
    assert_eq!(report.filters.include_bundled_only_findings, Some(false));
    assert_eq!(report.package.version.as_deref(), Some("2.0.0"));
    let capture = capture.await.unwrap();
    let path = capture
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap();
    let url = Url::parse(&format!("https://example.test{path}")).unwrap();
    assert_eq!(
        url.path(),
        "/v1/packages/npm/@fixture%2Fexample/vulnerabilities"
    );
    let pairs: BTreeMap<_, _> = url
        .query_pairs()
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    let expected = BTreeMap::from(
        [
            ("version", "2.0.0"),
            (
                "fields",
                "vulnerabilities.advisories,vulnerabilities.bundled",
            ),
            ("advisory_scope", "all"),
            ("min_severity", "high"),
            ("include_withdrawn", "true"),
            ("include_bundled_only_findings", "false"),
            ("limit", "1"),
            ("after", "opaque+cursor/=="),
        ]
        .map(|(key, value)| (key.to_owned(), value.to_owned())),
    );
    assert_eq!(pairs, expected);
}

#[tokio::test]
async fn omits_unset_filters_and_retains_typed_version_recovery() {
    let (url, capture) = server(404, r#"{"code":"VERSION_NOT_FOUND","detail":"No matching release.","available_package_versions":["2.1.0","2.0.0"]}"#).await;
    let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
    let error = client
        .package_vulnerabilities(VulnerabilityRequest {
            version: Some("9.0.0"),
            ..request()
        })
        .await
        .unwrap_err();
    let ApiError::VersionNotFound {
        detail,
        available_versions,
        ..
    } = error
    else {
        panic!("expected a version lookup error")
    };
    assert_eq!(detail.as_deref(), Some("No matching release."));
    assert_eq!(available_versions, ["2.1.0", "2.0.0"]);
    let wire = capture.await.unwrap();
    assert!(wire.starts_with(
        "GET /v1/packages/npm/@fixture%2Fexample/vulnerabilities?version=9.0.0 HTTP/1.1\r\n"
    ));
}

#[tokio::test]
async fn dependency_counts_and_limited_findings_use_distinct_selectors() {
    use VulnerabilityGroup::{
        Evidence, Transitive, TransitiveAdvisories, TransitiveAdvisoryRanges,
    };
    for (fields, limit, query) in [
        (&[Transitive][..], None, "fields=vulnerabilities.transitive"),
        (
            &[TransitiveAdvisories, Evidence][..],
            Some(5),
            "fields=vulnerabilities.transitive.advisories%2Cvulnerabilities.evidence&transitive_advisory_limit=5",
        ),
        (
            &[TransitiveAdvisoryRanges],
            None,
            "fields=vulnerabilities.transitive.advisories.ranges",
        ),
    ] {
        let (url, capture) = server(200, PAGE).await;
        let client = ApiClient::new(url, || BearerToken::new(LOCAL_TOKEN), |_| {}).unwrap();
        client
            .package_vulnerabilities(VulnerabilityRequest {
                fields,
                transitive_advisory_limit: limit,
                ..request()
            })
            .await
            .unwrap();
        let request = capture.await.unwrap();
        assert_eq!(
            request
                .split_whitespace()
                .nth(1)
                .unwrap()
                .split_once('?')
                .unwrap()
                .1,
            query
        );
    }
}

#[test]
fn required_fix_arrays_distinguish_empty_evidence_from_missing_fields() {
    use githits_api::{VulnerabilityFinding, VulnerabilityTransitiveAdvisory};
    use serde_json::{Value, from_value, json};

    let mut batch = json!({
        "advisory_source":"osv","osv_id":"GHSA-example", "source_url":"https://example.org/advisory",
        "aliases":[], "is_malicious":false, "assessment_status":"unknown",
        "assessment_complete":false, "advisory_publications":[]
    });
    let mut dependency = json!({
        "registry":"npm","name":"example","version":"1.0.0","advisory_source":"osv","osv_id":"GHSA-example",
        "severity_score":null,"assessment_status":"unknown","assessment_reasons":[],
        "matched_affected_version_ranges":[]
    });
    for missing in [None, Some(Value::Null)] {
        if let Some(value) = missing {
            batch["fixed_in_versions"] = value.clone();
            dependency["higher_fixed_versions"] = value;
        }
        assert!(from_value::<VulnerabilityFinding>(batch.clone()).is_err());
        assert!(from_value::<VulnerabilityTransitiveAdvisory>(dependency.clone()).is_err());
    }
    batch["fixed_in_versions"] = json!([]);
    dependency["higher_fixed_versions"] = json!([]);
    assert!(
        from_value::<VulnerabilityFinding>(batch)
            .unwrap()
            .fixed_in_versions
            .is_empty()
    );
    let row = from_value::<VulnerabilityTransitiveAdvisory>(dependency).unwrap();
    assert!(row.higher_fixed_versions.is_empty());
    assert!(row.fixed_in_versions.is_none());
}

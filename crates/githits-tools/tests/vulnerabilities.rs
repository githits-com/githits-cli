use githits_tools::{
    ApiError, Format, VulnerabilityApi, VulnerabilityGroup, VulnerabilityInput,
    VulnerabilityReport, VulnerabilityRequest, VulnerabilityScope, VulnerabilitySeverity,
};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::Mutex;

use VulnerabilityGroup::{Advisories, Bundled, Coverage, Lifecycle, Related, UpgradePaths};

#[derive(Debug, PartialEq)]
struct Call {
    version: Option<String>,
    scope: Option<VulnerabilityScope>,
    min_severity: Option<VulnerabilitySeverity>,
    bundled_only: Option<bool>,
    disputed_only: Option<bool>,
    fields: Vec<VulnerabilityGroup>,
    transitive_limit: Option<u16>,
    after: Option<String>,
}

struct Fixture {
    responses: Mutex<VecDeque<Result<Value, ApiError>>>,
    calls: Mutex<Vec<Call>>,
}

impl Fixture {
    fn new(responses: impl IntoIterator<Item = Result<Value, ApiError>>) -> Self {
        Self {
            responses: Mutex::new(responses.into_iter().collect()),
            calls: Mutex::default(),
        }
    }
}

use githits_tools::advisory::{AdvisoryApi, AdvisoryError, AdvisoryReport, AdvisoryRequest};
impl AdvisoryApi for Fixture {
    async fn advisory(
        &self,
        request: AdvisoryRequest<'_>,
    ) -> Result<AdvisoryReport, AdvisoryError> {
        assert!(request.detailed);
        assert_eq!(request.limit, Some(1));
        let response = self
            .responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected source request")?;
        assert_eq!(response["requested_id"], request.id());
        Ok(serde_json::from_value(response).unwrap())
    }
}
impl VulnerabilityApi for Fixture {
    async fn package_vulnerabilities(
        &self,
        request: VulnerabilityRequest<'_>,
    ) -> Result<VulnerabilityReport, ApiError> {
        self.calls.lock().unwrap().push(Call {
            version: request.version.map(str::to_owned),
            scope: request.scope,
            min_severity: request.min_severity,
            bundled_only: request.include_bundled_only_findings,
            disputed_only: request.disputed_only,
            fields: request.fields.to_vec(),
            transitive_limit: request.transitive_advisory_limit,
            after: request.after.map(str::to_owned),
        });
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected advisory request")
            .map(|value| serde_json::from_value(value).unwrap())
    }
}

fn input(target: &str, format: Format) -> VulnerabilityInput {
    VulnerabilityInput {
        target: target.into(),
        format,
        min_severity: None,
        advisory_scope: None,
        include_withdrawn: None,
        include_transitive: None,
        details: None,
        verbose: None,
    }
}

fn row(id: &str) -> Value {
    json!({
        "osv_id": id, "summary": "Finding summary", "severity_score": 7.5,
        "aliases": ["legacy-alias"], "duplicate_ids":[], "withdrawn_at":null,
        "affects_inspected_version":true, "assessment_status":"affected", "assessment_reasons":[],
        "matched_affected_version_ranges":["<2.1.0"],"fixed_in_versions":["2.1.0"],
        "affected_version_display":{"ranges":["<2.1.0"],"total_count":1,"truncated":false},
        "published_at":"2025-03-01T04:30:00+05:00", "modified_at":"2025-02-28T23:40:00Z"
    })
}

fn page(entries: &[Value], total: u64, cursor: Option<&str>, combined: bool) -> Value {
    json!({
        "package":{"registry":"npm","name":"fixture","version":"2.0.0"},
        "filters":{"advisory_scope":"affected","min_severity":null,"include_withdrawn":false,"include_bundled_only_findings":combined},
        "vulnerabilities":{"advisories":{"entries":entries,"page_info":{"total_count":total,"has_next_page":cursor.is_some(),"end_cursor":cursor}}}
    })
}

fn summary(value: &mut Value, regular: u64, bundled: &[&str]) {
    let rows = &mut value["vulnerabilities"];
    let affected = if bundled.is_empty() {
        regular
    } else {
        bundled.len() as u64
    };
    rows["summary"] = json!({
        "affected_vulnerability_count":affected,"regular_affected_vulnerability_count":regular,
        "bundled_group_count":u64::from(!bundled.is_empty()),"bundled_advisory_count":bundled.len(),
        "non_affecting_vulnerability_count":0,"all_vulnerability_count":affected,"unknown_vulnerability_count":0,
        "assessment_status":"affected","assessment_reasons":[],"current_version_affected": true,
    });
    let groups = if bundled.is_empty() {
        vec![]
    } else {
        vec![json!({
            "component":"Go standard library","component_version":"1.22.10","platform":"linux-x64",
            "artifact_path":"/fixture.tgz","member_paths":["package/bin/fixture"],
            "advisory_count":bundled.len(),"advisory_ids":bundled,
            "component_severity":{
                "highest_score":null,
                "scores":[{"band":"unscored","score":null,"score_type":null,"advisory_ids":bundled}],
            },
        })]
    };
    let matches = bundled.iter().map(|id| {
        json!({"osv_id":id,"summary":"Finding summary","advisory_publications":[],"matches":{"entries":[{
            "group_index":0,"advisory_id":"original","source":"osv","members":[{"member_index":0}],
            "verified_replacement_version":null,"complete":true
        }]}})
    });
    rows["bundled"] = json!({"groups":groups,"advisories":{"entries":matches.collect::<Vec<_>>(),"next_cursor":null}});
    rows["upgrade_paths"] = json!(["2.10.0", "2.1.0", "2.1.0-rc1", "2.1.0"]);
}

#[tokio::test]
async fn direct_text_sources_follow_ranked_findings() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut regular = page(&[row("B"), row("A")], 2, None, false);
    summary(&mut regular, 2, &[]);
    let missing = |id: &str| json!({"requested_id":id,"advisory":null,"affected_packages":null,"diagnostics":[]});
    let api = Fixture::new([Ok(regular), Ok(missing("A")), Ok(missing("B"))]);
    let mut args = input("npm:fixture@2", Format::Text);
    args.details = Some(true);
    let result = args.prepare().unwrap().run(&api).await.unwrap();
    let text = result.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: false,
        width: 80,
        color: false,
    });
    assert!(text.contains("[1/2] A | Assessment:"));
    assert!(text.contains("[2/2] B | Assessment:"));
}

#[tokio::test]
async fn source_reports_follow_advisory_page_order_and_keep_group_order_separate() {
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &["first", "second"]);
    let combined = page(&[row("second"), row("other"), row("first")], 3, None, true);
    let missing = |id: &str| json!({"requested_id":id,"advisory":null,"affected_packages":null,"diagnostics":[]});
    for format in [Format::Json, Format::Text] {
        // Text takes the reports from the matches, so it does not read the records.
        let json = matches!(format, Format::Json);
        let order = if json {
            ["second", "first"]
        } else {
            ["first", "second"]
        };
        let mut responses = vec![Ok(regular.clone())];
        responses.extend(json.then(|| Ok(combined.clone())));
        responses.extend(order.map(|id| Ok(missing(id))));
        let api = Fixture::new(responses);
        let mut args = input("npm:fixture@2", format);
        args.details = Some(true);
        let outcome = args.prepare().unwrap().run(&api).await.unwrap();
        let data = outcome.json();
        for (index, id) in order.iter().enumerate() {
            assert_eq!(data["bundledSourceDetails"][index]["advisoryId"], *id);
        }
        let calls = api.calls.lock().unwrap();
        assert_eq!(calls.len(), if json { 2 } else { 1 });
        assert!(
            calls[0]
                .fields
                .contains(&VulnerabilityGroup::BundledDetails)
        );
        // JSON does not print the original checks of a bundled advisory.
        assert!(
            calls
                .iter()
                .skip(1)
                .all(|call| !call.fields.contains(&VulnerabilityGroup::Evidence))
        );
    }
}

#[tokio::test]
async fn whole_advisory_scores_are_integers_in_both_json_views() {
    let mut direct = row("direct");
    direct["severity_score"] = json!(11.0);
    let mut regular = page(&[direct], 1, None, false);
    summary(&mut regular, 1, &["bundled"]);
    regular["vulnerabilities"]["bundled"]["groups"][0]["component_severity"] = json!({
        "highest_score":8.0, "scores":[{"band":"high","score":8.0,"score_type":"CVSS_V3","advisory_ids":["bundled"]}]
    });
    let combined = page(&[row("bundled")], 1, None, true);
    for verbose in [false, true] {
        let api = Fixture::new([Ok(regular.clone()), Ok(combined.clone())]);
        let mut args = input("npm:fixture@2", Format::Json);
        args.verbose = Some(verbose);
        let data = args.prepare().unwrap().run(&api).await.unwrap().json();
        assert_eq!(data["advisories"][0]["severity"].as_u64(), Some(11));
        let group = &data["bundledAdvisoryGroups"][0];
        let (highest, score) = if verbose {
            (
                &group["componentSeveritySummary"]["highestScore"],
                &group["advisories"][0]["severityScore"],
            )
        } else {
            (
                &group["componentSeverity"]["highestScore"],
                &group["componentSeverity"]["scores"][0]["score"],
            )
        };
        assert_eq!(highest.as_u64(), Some(8));
        assert_eq!(score.as_u64(), Some(8));
    }
}

#[tokio::test]
async fn separates_regular_and_bundled_rows_and_joins_only_group_ids() {
    let mut regular = page(&[row("shared")], 1, None, false);
    summary(&mut regular, 1, &["bundled", "shared"]);
    let combined = page(
        &[row("shared"), row("extra"), row("bundled")],
        3,
        None,
        true,
    );
    let api = Fixture::new([Ok(regular.clone()), Ok(combined.clone())]);
    let mut expanded = input("npm:fixture@2", Format::Json);
    expanded.verbose = Some(true);
    let report = expanded.prepare().unwrap().run(&api).await.unwrap().json();
    assert_eq!(report["requestedVersion"], "2");
    assert_eq!(report["summary"]["total"], 2);
    assert_eq!(report["summary"]["regularAffectedVulnerabilityCount"], 1);
    assert_eq!(report["summary"]["bySeverity"], json!({"high":1}));
    assert!(
        !report["summary"]
            .as_object()
            .unwrap()
            .contains_key("assessmentComplete")
    );
    assert_eq!(report["advisories"].as_array().unwrap().len(), 1);
    assert_eq!(report["advisories"][0]["id"], "shared");
    assert_eq!(report["advisories"][0]["publishedAt"], "2025-02-28");
    assert!(report["advisories"][0].get("modifiedAt").is_none());
    let group = &report["bundledAdvisoryGroups"][0];
    assert_eq!(group.get("upstreamCommit"), Some(&Value::Null));
    assert_eq!(group["advisoryCount"], 2);
    assert_eq!(group["memberPaths"], json!(["package/bin/fixture"]));
    let matches = json!([{
        "sourceId":"original","sourcePublisher":"OSV","members":[{"path":"package/bin/fixture"}]
    }]);
    assert_eq!(
        group["advisories"],
        json!([
            {"id":"bundled","summary":"Finding summary","publishedAt":"2025-02-28","aliases":["legacy-alias"],"severityScore":null,"severityType":null,"severityBand":"UNSCORED","matches":matches},
            {"id":"shared","summary":"Finding summary","publishedAt":"2025-02-28","aliases":["legacy-alias"],"severityScore":null,"severityType":null,"severityBand":"UNSCORED","matches":matches}
        ])
    );
    assert!(group.get("artifactDigest").is_none());
    assert_eq!(
        report["upgradePaths"],
        json!(["2.10.0", "2.1.0", "2.1.0-rc1", "2.1.0"])
    );
    {
        let calls = api.calls.lock().unwrap();
        assert_eq!(
            calls[0].fields,
            [
                Coverage,
                VulnerabilityGroup::SourceChecks,
                Advisories,
                UpgradePaths,
                VulnerabilityGroup::UpgradePathDetails,
                Bundled,
                Related,
                Lifecycle,
                VulnerabilityGroup::UpgradeGuidance,
                VulnerabilityGroup::UpgradeCoverage,
                VulnerabilityGroup::Components,
                VulnerabilityGroup::ComponentDetails,
                VulnerabilityGroup::BundledDetails,
                VulnerabilityGroup::EvidenceReferences,
                VulnerabilityGroup::AnalysisClaims,
                VulnerabilityGroup::NonAffectingExamples
            ]
        );
        assert_eq!(calls[0].bundled_only, Some(false));
        // Original checks would cut the page size, and JSON prints none here.
        assert_eq!(
            calls[1].fields,
            [Advisories, VulnerabilityGroup::AnalysisClaims]
        );
        assert_eq!(calls[1].bundled_only, Some(true));
        assert_eq!(calls[1].version.as_deref(), Some("2.0.0"));
    }
    // The first response has all that text prints.
    let api = Fixture::new([Ok(regular.clone())]);
    let mut text = input("npm:fixture@2", Format::Text);
    text.verbose = Some(true);
    let text = text.prepare().unwrap().run(&api).await.unwrap().text(
        githits_tools::VulnerabilityTextOptions {
            syntax: githits_tools::VulnerabilitySyntax::Cli,
            verbose: true,
            color: false,
            width: 80,
        },
    );
    // Bundled advisory titles take their own row, like direct findings.
    assert!(
        text.contains("    bundled | unrated\n      Finding summary\n"),
        "{text}"
    );

    let compact = Fixture::new([Ok(regular)]);
    let report = input("npm:fixture@2", Format::Json)
        .prepare()
        .unwrap()
        .run(&compact)
        .await
        .unwrap()
        .json();
    let group = &report["bundledAdvisoryGroups"][0];
    assert!(group.get("upstreamCommit").is_none());
    assert!(group.get("advisories").is_none());
    assert_eq!(
        group["componentSeverity"],
        json!({
            "highestScore":null,
            "scores":[{"band":"unscored","score":null,"scoreType":null,"advisoryIds":["bundled","shared"]}],
        })
    );
    assert_eq!(
        report["advisories"][0]["advisoryUrl"],
        "https://osv.dev/vulnerability/shared"
    );
    assert_eq!(compact.calls.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn json_keeps_coverage_and_paginates_related_independently() {
    let mut regular = page(&[row("CVE-2026-10001")], 1, None, false);
    summary(&mut regular, 1, &[]);
    regular["vulnerabilities"]["summary"]["assessment_complete"] = json!(false);
    let mut related = row("GHSA-related-first");
    related["verified_source_fix"] = json!({"version":"2.1.0"});
    let mut first_related = page(&[related], 2, Some("related-next"), false);
    regular["vulnerabilities"]["related"] = first_related["vulnerabilities"]["advisories"].take();
    let mut continuation = page(&[row("GHSA-related-next")], 2, None, false);
    continuation["filters"]
        .as_object_mut()
        .unwrap()
        .remove("include_bundled_only_findings");
    continuation["vulnerabilities"]["related"] =
        continuation["vulnerabilities"]["advisories"].take();
    for verbose in [false, true] {
        let api = Fixture::new([Ok(regular.clone()), Ok(continuation.clone())]);
        let mut args = input("npm:fixture@2", Format::Json);
        args.verbose = Some(verbose);
        let report = args.prepare().unwrap().run(&api).await.unwrap().json();
        assert_eq!(report["summary"]["assessmentComplete"], false);
        assert_eq!(report["summary"]["total"], 1);
        if !verbose {
            assert_eq!(
                report["advisories"][0]["advisoryUrl"],
                "https://www.cve.org/CVERecord?id=CVE-2026-10001"
            );
        }
        assert_eq!(report["related"]["totalCount"], 2);
        assert_eq!(
            report["related"]["advisories"][0]["relationship"],
            "RELATED"
        );
        assert_eq!(
            report["related"]["advisories"][0]["verifiedSourceFix"],
            json!({"version":"2.1.0"})
        );
        assert_eq!(
            report["related"]["advisories"][1]["id"],
            "GHSA-related-next"
        );
        assert_eq!(
            report["related"]["advisories"][0]
                .get("advisoryUrl")
                .is_some(),
            !verbose
        );
        let calls = api.calls.lock().unwrap();
        let mut fields = vec![
            Coverage,
            VulnerabilityGroup::SourceChecks,
            Advisories,
            UpgradePaths,
            VulnerabilityGroup::UpgradePathDetails,
            Bundled,
            Related,
            Lifecycle,
            VulnerabilityGroup::UpgradeGuidance,
            VulnerabilityGroup::UpgradeCoverage,
            VulnerabilityGroup::Components,
            VulnerabilityGroup::ComponentDetails,
        ];
        let evidence = if verbose {
            fields.push(VulnerabilityGroup::BundledDetails);
            VulnerabilityGroup::EvidenceReferences
        } else {
            VulnerabilityGroup::Evidence
        };
        fields.push(evidence);
        fields.push(if verbose {
            VulnerabilityGroup::AnalysisClaims
        } else {
            VulnerabilityGroup::Analysis
        });
        fields.push(VulnerabilityGroup::NonAffectingExamples);
        assert_eq!(calls[0].fields, fields);
        assert_eq!(calls[1].fields, [Related, evidence]);
        assert_eq!(calls[1].version.as_deref(), Some("2.0.0"));
        assert_eq!(calls[1].after.as_deref(), Some("related-next"));
        assert_eq!(calls[1].scope, None);
        assert_eq!(calls[1].bundled_only, None);
    }
}

#[tokio::test]
async fn continues_regular_pages_with_resolved_identity_and_filters() {
    let mut first = page(&[row("second")], 2, Some("opaque/cursor"), false);
    let mut second = page(&[row("first")], 2, None, false);
    summary(&mut first, 2, &[]);
    for response in [&mut first, &mut second] {
        response["filters"]["min_severity"] = json!("high");
        response["filters"]["advisory_scope"] = json!("all");
    }
    let api = Fixture::new([Ok(first), Ok(second)]);
    let mut input = input("npm:fixture@2", Format::Json);
    input.min_severity = Some(" HIGH ".into());
    input.advisory_scope = Some("ALL".into());
    let report = input.prepare().unwrap().run(&api).await.unwrap().json();
    assert_eq!(
        report["filter"],
        json!({"minSeverity":"high","advisoryScope":"all"})
    );
    assert_eq!(report["advisories"][0]["id"], "first");
    assert_eq!(report["advisories"][1]["id"], "second");
    assert!(report.get("bundledAdvisoryGroups").is_none());
    let calls = api.calls.lock().unwrap();
    assert_eq!(
        calls[1],
        Call {
            version: Some("2.0.0".into()),
            scope: Some(VulnerabilityScope::All),
            min_severity: Some(VulnerabilitySeverity::High),
            disputed_only: None,
            bundled_only: Some(false),
            fields: vec![
                Advisories,
                VulnerabilityGroup::Evidence,
                Coverage,
                VulnerabilityGroup::Analysis,
            ],
            transitive_limit: None,
            after: Some("opaque/cursor".into()),
        }
    );
}

#[tokio::test]
async fn follows_valid_cursors_on_empty_regular_and_related_pages() {
    fn related_page(mut response: Value) -> Value {
        response["filters"]
            .as_object_mut()
            .unwrap()
            .remove("include_bundled_only_findings");
        response["vulnerabilities"]["related"] = response["vulnerabilities"]["advisories"].take();
        response
    }

    let mut first = page(&[], 1, Some("regular-next"), false);
    summary(&mut first, 1, &[]);
    first["vulnerabilities"]["related"] =
        related_page(page(&[], 1, Some("related-next"), false))["vulnerabilities"]["related"]
            .take();
    let api = Fixture::new([
        Ok(first),
        Ok(page(&[row("regular")], 1, Some("regular-end"), false)),
        Ok(page(&[], 1, None, false)),
        Ok(related_page(page(&[row("related")], 1, None, false))),
    ]);

    let report = input("npm:fixture@2", Format::Json)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .json();
    assert_eq!(report["advisories"][0]["id"], "regular");
    assert_eq!(report["related"]["advisories"][0]["id"], "related");
    let calls = api.calls.lock().unwrap();
    assert_eq!(calls.len(), 4);
    assert_eq!(calls[1].after.as_deref(), Some("regular-next"));
    assert_eq!(calls[2].after.as_deref(), Some("regular-end"));
    assert_eq!(calls[3].after.as_deref(), Some("related-next"));
}

#[tokio::test]
async fn follows_history_cursor_without_a_resolved_release() {
    let mut first = page(&[], 1, Some("history-next"), false);
    summary(&mut first, 0, &[]);
    let mut next = page(&[row("history-advisory")], 1, None, false);
    for response in [&mut first, &mut next] {
        response["package"]["version"] = Value::Null;
        response["filters"]["advisory_scope"] = json!("all");
    }
    let api = Fixture::new([Ok(first), Ok(next)]);
    let mut args = input("npm:fixture", Format::Json);
    args.advisory_scope = Some("all".into());

    let report = args.prepare().unwrap().run(&api).await.unwrap().json();
    assert_eq!(report["advisories"][0]["id"], "history-advisory");
    let calls = api.calls.lock().unwrap();
    assert_eq!(calls[1].version, None);
    assert_eq!(calls[1].after.as_deref(), Some("history-next"));
}

#[tokio::test]
async fn rejects_combined_rows_and_repeated_cursors_in_regular_collection() {
    let mut wrong_filter = page(&[row("combined")], 1, None, true);
    summary(&mut wrong_filter, 1, &[]);
    let mut first = page(&[row("first")], 3, Some("same"), false);
    summary(&mut first, 3, &[]);
    let second = page(&[row("second")], 3, Some("same"), false);
    for responses in [vec![Ok(wrong_filter)], vec![Ok(first), Ok(second)]] {
        let api = Fixture::new(responses);
        let error = input("npm:fixture@2", Format::Text)
            .prepare()
            .unwrap()
            .run(&api)
            .await
            .err()
            .unwrap();
        assert_eq!(error.code, "PROTOCOL_ERROR");
    }
}

#[tokio::test]
async fn keeps_typed_missing_version_alternatives() {
    let api = Fixture::new([Err(ApiError::VersionNotFound {
        latest_version: None,
        available_versions: vec!["2.1.0".into(), "2.0.0".into()],
        detail: Some("Release not found.".into()),
    })]);
    let error = input("npm:fixture@9", Format::Json)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .err()
        .unwrap();
    assert_eq!(error.code, "VERSION_NOT_FOUND");
    assert_eq!(error.message, "Release not found.");
    assert_eq!(
        error.details.unwrap()["availablePackageVersions"],
        json!(["2.1.0", "2.0.0"])
    );
}

#[tokio::test]
async fn pub_findings_offer_upgrade_reviews_on_both_hosts() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut first = page(&[row("finding")], 1, None, false);
    summary(&mut first, 1, &[]);
    first["package"] = json!({"registry":"pub","name":"http","version":"2.0.0"});
    let api = Fixture::new([Ok(first)]);
    let report = input("pub:http@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    for (syntax, action) in [
        (
            VulnerabilitySyntax::Cli,
            "githits pkg upgrade-review 'pub:http@2.0.0'",
        ),
        (
            VulnerabilitySyntax::Mcp,
            r#"pkg_upgrade_review registry="pub" package_name="http""#,
        ),
    ] {
        assert!(
            report
                .text(VulnerabilityTextOptions {
                    syntax,
                    verbose: false,
                    color: false,
                    width: 120
                })
                .contains(action)
        );
    }
}

#[tokio::test]
async fn empty_bundle_projection_keeps_the_regular_report_across_registries() {
    for (registry, version) in [("pypi", "2.0.0"), ("pub", "2.0.0"), ("vcpkg", "2.0.0#2")] {
        let mut first = page(&[row("finding")], 1, None, false);
        summary(&mut first, 1, &[]);
        first["package"] = json!({"registry":registry,"name":"fixture","version":version});
        let api = Fixture::new([Ok(first)]);
        let output = input(&format!("{registry}:fixture@{version}"), Format::Json)
            .prepare()
            .unwrap()
            .run(&api)
            .await
            .unwrap()
            .json();
        assert_eq!(output["advisories"].as_array().unwrap().len(), 1);
        assert!(output.get("bundledAdvisoryGroups").is_none());
        let calls = api.calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].version.as_deref(), Some(version));
        let mut fields = vec![
            Coverage,
            VulnerabilityGroup::SourceChecks,
            Advisories,
            UpgradePaths,
            VulnerabilityGroup::UpgradePathDetails,
            Bundled,
            Related,
            Lifecycle,
            VulnerabilityGroup::UpgradeGuidance,
            VulnerabilityGroup::UpgradeCoverage,
            VulnerabilityGroup::Components,
            VulnerabilityGroup::ComponentDetails,
            VulnerabilityGroup::Evidence,
            VulnerabilityGroup::Analysis,
        ];
        if registry == "vcpkg" {
            fields.push(VulnerabilityGroup::UpstreamAdvisories);
        }
        fields.push(VulnerabilityGroup::NonAffectingExamples);
        assert_eq!(calls[0].fields, fields);
        assert_eq!(calls[0].bundled_only, Some(false));
    }
}

#[tokio::test]
async fn bundled_details_validate_terminal_count_before_accepting_all_group_ids() {
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &["bundled"]);
    let incomplete = page(&[row("bundled")], 2, None, true);
    let api = Fixture::new([Ok(regular), Ok(incomplete)]);
    let mut args = input("npm:fixture@2", Format::Json);
    args.details = Some(true);
    let error = args.prepare().unwrap().run(&api).await.err().unwrap();
    assert_eq!(error.code, "PROTOCOL_ERROR");
}

/// Matches come in pages of their own. An advisory that the package lists too has
/// its title and links there.
#[tokio::test]
async fn bundled_matches_continue_with_only_their_own_selector() {
    let mut listed = row("shared");
    listed["summary"] = json!("Listed title");
    let mut first = page(&[listed], 1, None, false);
    summary(&mut first, 1, &["bundled", "shared"]);
    first["filters"]["min_severity"] = json!("low");
    let matches = first["vulnerabilities"]["bundled"]["advisories"].take();
    let split = |index: usize, cursor: Option<&str>| json!({"entries":[matches["entries"][index]],"next_cursor":cursor});
    first["vulnerabilities"]["bundled"]["advisories"] = split(0, Some("matches-next"));
    let mut second = first.clone();
    let filters = second["filters"].as_object_mut().unwrap();
    filters.remove("include_bundled_only_findings");
    let mut bundled = second["vulnerabilities"]["bundled"].take();
    bundled["advisories"] = split(1, None);
    let shared = bundled["advisories"]["entries"][0].as_object_mut().unwrap();
    shared.remove("summary");
    shared.remove("advisory_publications");
    second["vulnerabilities"] = json!({"bundled":bundled});

    // Full JSON also asks for the references of later matches.
    {
        let mut more = second.clone();
        let entries = &mut more["vulnerabilities"]["bundled"]["advisories"]["entries"];
        entries[0]["matches"]["entries"][0]["supporting_references"] =
            json!(["https://e.test/fix"]);
        let mut records = page(&[row("bundled"), row("shared")], 2, None, false);
        records["filters"]["include_bundled_only_findings"] = json!(true);
        records["filters"]["min_severity"] = json!("low");
        // The API sends the links of a record only with its original checks.
        for record in records["vulnerabilities"]["advisories"]["entries"]
            .as_array_mut()
            .unwrap()
        {
            record
                .as_object_mut()
                .unwrap()
                .remove("advisory_publications");
        }
        let mut first = first.clone();
        let parts = &mut first["vulnerabilities"];
        for (own, id) in [
            ("/bundled/advisories/entries", "CVE-bundled"),
            ("/advisories/entries", "CVE-shared"),
        ] {
            parts.pointer_mut(own).unwrap()[0]["advisory_publications"] = json!([{
                "advisory_id":id,"source":"osv","advisory_url":format!("https://e.test/{id}")
            }]);
        }
        let api = Fixture::new([Ok(first), Ok(more), Ok(records)]);
        let mut args = input("npm:fixture@2", Format::Json);
        args.verbose = Some(true);
        args.min_severity = Some("low".into());
        let report = args.prepare().unwrap().run(&api).await.unwrap().json();
        let own = report["bundledAdvisoryGroups"][0]["advisories"]
            .as_array()
            .unwrap();
        for advisory in own {
            assert_eq!(
                advisory["advisoryPublications"][0]["originalId"],
                format!("CVE-{}", advisory["id"].as_str().unwrap()),
                "{advisory}"
            );
        }
        let shared = own.iter().find(|row| row["id"] == "shared").unwrap();
        assert_eq!(
            shared["matches"][0]["supportingReferences"],
            json!(["https://e.test/fix"])
        );
        let calls = api.calls.lock().unwrap();
        let next = calls.iter().find(|call| call.after.is_some()).unwrap();
        assert_eq!(
            next.fields,
            [
                VulnerabilityGroup::BundledDetails,
                VulnerabilityGroup::EvidenceReferences
            ]
        );
    }

    let run = async |second: Value| {
        let api = Fixture::new([Ok(first.clone()), Ok(second)]);
        let mut args = input("npm:fixture@2", Format::Text);
        args.verbose = Some(true);
        args.min_severity = Some("low".into());
        let result = args.prepare().unwrap().run(&api).await;
        (result, api)
    };
    let (report, api) = run(second.clone()).await;
    {
        let calls = api.calls.lock().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(
            calls[1].fields,
            [
                VulnerabilityGroup::BundledDetails,
                VulnerabilityGroup::Analysis
            ]
        );
        assert_eq!(calls[1].after.as_deref(), Some("matches-next"));
        assert_eq!(calls[1].version.as_deref(), Some("2.0.0"));
        assert_eq!(calls[1].min_severity, calls[0].min_severity);
        // The API rejects the filters of the package list here.
        assert_eq!((calls[1].scope, calls[1].bundled_only), (None, None));
    }
    let text = report
        .unwrap()
        .text(githits_tools::VulnerabilityTextOptions {
            syntax: githits_tools::VulnerabilitySyntax::Cli,
            verbose: true,
            color: false,
            width: 80,
        });
    assert!(
        text.contains("    bundled | unrated\n      Finding summary\n"),
        "{text}"
    );
    assert_eq!(text.matches("Listed title").count(), 1, "{text}");

    let mut short = second.clone();
    short["vulnerabilities"]["bundled"]["advisories"] = split(0, None);
    short["vulnerabilities"]["bundled"]["advisories"]["entries"] = json!([]);
    let error = run(short).await.0.err().unwrap();
    assert!(
        error.retryable,
        "an advisory without matches is a changed report"
    );
    let mut other = second.clone();
    other["vulnerabilities"]["bundled"]["groups"][0]["component_version"] = json!("1.23.0");
    let error = run(other).await.0.err().unwrap();
    assert!(
        error.retryable,
        "matches point into the groups of their response"
    );
    second["vulnerabilities"]["bundled"]["advisories"]["entries"][0]["matches"]["entries"][0]["members"] =
        json!([{"member_index":7}]);
    let error = run(second).await.0.err().unwrap();
    assert_eq!(error.code, "PROTOCOL_ERROR");
}

/// The scopes that hide affected components do not ask what these match.
#[tokio::test]
async fn hidden_components_are_not_matched_to_files() {
    for scope in ["unknown", "non_affecting"] {
        let mut report = page(&[], 0, None, false);
        summary(&mut report, 0, &["bundled"]);
        report["filters"]["advisory_scope"] = json!(scope);
        let api = Fixture::new([Ok(report)]);
        let mut args = input("npm:fixture@2", Format::Text);
        args.verbose = Some(true);
        args.advisory_scope = Some(scope.into());
        args.prepare().unwrap().run(&api).await.unwrap();
        let calls = api.calls.lock().unwrap();
        assert!(
            !calls[0]
                .fields
                .contains(&VulnerabilityGroup::BundledDetails)
        );
        assert!(
            calls[0]
                .fields
                .contains(&VulnerabilityGroup::EvidenceReferences)
        );
    }
}

/// References of a source record are in verbose text and JSON, and an open match
/// marks its advisory.
#[tokio::test]
async fn verbose_reports_give_supporting_references_and_open_matches() {
    let reference =
        "https://example.test/a/very/long/path/that/is/not/to/be/broken/over/lines/record";
    let mut finding = row("CVE-listed");
    finding["evidence"] = json!({"truncated":false,"entries":[{
        "kind":"package_version","relationship":"package","advisory_id":"CVE-listed","source":"osv",
        "assessment_status":"affected","complete":true,"reasons":[],
        "supporting_references":[reference]
    }]});
    let mut first = page(&[finding], 1, None, false);
    summary(&mut first, 1, &["bundled"]);
    let found = &mut first["vulnerabilities"]["bundled"]["advisories"]["entries"][0]["matches"]["entries"]
        [0];
    found["complete"] = json!(false);
    found["supporting_references"] = json!([reference]);
    let combined = page(&[row("bundled")], 1, None, true);
    let mut args = input("npm:fixture@2", Format::Json);
    args.verbose = Some(true);
    let api = Fixture::new([Ok(first.clone()), Ok(combined)]);
    let data = args.prepare().unwrap().run(&api).await.unwrap().json();
    assert_eq!(
        data["advisories"][0]["evidence"][0]["supportingReferences"],
        json!([reference])
    );
    let bundled = &data["bundledAdvisoryGroups"][0]["advisories"][0];
    assert_eq!(bundled["assessmentComplete"], false);
    assert_eq!(
        bundled["matches"][0]["supportingReferences"],
        json!([reference])
    );

    let mut args = input("npm:fixture@2", Format::Text);
    args.verbose = Some(true);
    let api = Fixture::new([Ok(first)]);
    let report = args.prepare().unwrap().run(&api).await.unwrap();
    let text = report.text(githits_tools::VulnerabilityTextOptions {
        syntax: githits_tools::VulnerabilitySyntax::Cli,
        verbose: true,
        color: false,
        width: 60,
    });
    assert!(
        text.contains(&format!("      Reference: {reference}\n")),
        "{text}"
    );
    assert!(text.contains("      Check incomplete.\n"), "{text}");
}

#[tokio::test]
async fn bundled_enrichment_stops_when_all_group_ids_have_been_seen() {
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &["bundled-a", "bundled-b"]);
    let bundled_first = page(&[row("bundled-a")], 3, Some("next"), true);
    let bundled_second = page(&[row("bundled-b")], 3, Some("unused"), true);
    let api = Fixture::new([Ok(regular.clone()), Ok(bundled_first), Ok(bundled_second)]);
    let mut expanded = input("npm:fixture@2", Format::Json);
    expanded.verbose = Some(true);
    let outcome = expanded.prepare().unwrap().run(&api).await.unwrap().json();
    assert_eq!(
        outcome["bundledAdvisoryGroups"][0]["advisories"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    {
        let calls = api.calls.lock().unwrap();
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[2].after.as_deref(), Some("next"));
        assert_eq!(calls[2].bundled_only, Some(true));
    }
    let shortened = page(&[row("bundled-a")], 1, None, true);
    let api = Fixture::new([Ok(regular), Ok(shortened)]);
    let mut expanded = input("npm:fixture@2", Format::Json);
    expanded.verbose = Some(true);
    let error = expanded.prepare().unwrap().run(&api).await.err().unwrap();
    assert_eq!(error.code, "BACKEND_ERROR");
    assert!(error.retryable);
}

#[tokio::test]
async fn stale_internal_cursor_reports_a_retryable_change() {
    let mut first = page(&[row("one")], 2, Some("stale"), false);
    summary(&mut first, 2, &[]);
    let api = Fixture::new([
        Ok(first),
        Err(ApiError::InvalidRequest {
            code: Some("VALIDATION_ERROR".into()),
            detail: Some("Invalid cursor.".into()),
        }),
    ]);
    let error = input("npm:fixture@2", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .err()
        .unwrap();
    assert_eq!(
        error.message,
        "Vulnerability results changed during pagination."
    );
    assert!(error.retryable);
}

#[tokio::test]
async fn normalizes_scope_and_blank_severity_without_requesting_unselected_evidence() {
    let mut first = page(&[], 0, None, false);
    summary(&mut first, 0, &[]);
    first["filters"]["advisory_scope"] = json!("non_affecting");
    let api = Fixture::new([Ok(first)]);
    let mut input = input("npm:fixture@2", Format::Text);
    input.advisory_scope = Some(" NON-AFFECTING ".into());
    input.min_severity = Some(" ".into());
    input.verbose = Some(true);
    let outcome = input.prepare().unwrap().run(&api).await.unwrap().json();
    assert_eq!(outcome["filter"], json!({"advisoryScope":"non_affecting"}));
    let calls = api.calls.lock().unwrap();
    assert_eq!(calls[0].min_severity, None);
    assert_eq!(calls[0].scope, Some(VulnerabilityScope::NonAffecting));
    // Not even verbose text has upgrades to explain in this scope.
    for upgrades in [
        VulnerabilityGroup::UpgradeGuidance,
        VulnerabilityGroup::UpgradeCoverage,
    ] {
        assert!(!calls[0].fields.contains(&upgrades));
    }
}

#[test]
fn rejects_unknown_filters_and_unsupported_transitive_analysis() {
    let zig = input("zig:fixture", Format::Text).prepare().err().unwrap();
    let expected: Value = serde_json::from_str(include_str!(
        "../../githits-api/tests/fixtures/unsupported-zig-vulnerability.json"
    ))
    .unwrap();
    assert_eq!(zig.code, expected["code"]);
    assert_eq!(zig.message, expected["error"]);
    assert_eq!(zig.retryable, expected["retryable"]);
    let mut base = input("npm:fixture", Format::Text);
    base.min_severity = Some("urgent".into());
    assert!(
        base.prepare()
            .err()
            .unwrap()
            .message
            .contains("Unsupported severity")
    );
    let mut base = input("npm:fixture", Format::Text);
    base.advisory_scope = Some("related".into());
    assert!(
        base.prepare()
            .err()
            .unwrap()
            .message
            .contains("Unsupported advisory scope")
    );
    let mut base = input("npm:fixture", Format::Text);
    base.advisory_scope = Some("disputed".into());
    base.include_transitive = Some(true);
    assert_eq!(
        base.prepare().err().unwrap().message,
        "The disputed scope lists direct package advisories. Request it without transitive analysis."
    );
    let mut base = input("vcpkg:openssl", Format::Text);
    base.include_transitive = Some(true);
    assert!(
        base.prepare()
            .err()
            .unwrap()
            .message
            .contains("unavailable for vcpkg")
    );
}

#[tokio::test]
async fn compact_text_separates_bundled_advisories_from_regular_findings() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};

    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &["bundled"]);
    regular["vulnerabilities"]["upgrade_paths"] = json!([]);
    let api = Fixture::new([Ok(regular)]);
    let report = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    let options = VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: false,
        color: false,
        width: 80,
    };
    assert_eq!(
        report.text(options),
        concat!(
            "fixture @ 2.0.0 | npm\n",
            "1 advisory affects bundled components (1 unrated); none are known to affect the\n",
            "package itself.\n\n",
            "Affected bundled components (Linux x64)\n",
            "  Go standard library 1.22.10: 1 advisory, 1 unrated\n",
            "    IDs: bundled\n\n",
            "Use --verbose for files and evidence.\n",
        )
    );
    assert!(
        report
            .text(VulnerabilityTextOptions {
                syntax: VulnerabilitySyntax::Mcp,
                ..options
            })
            .ends_with("Use verbose=true for files and evidence.\n")
    );
}

#[tokio::test]
async fn narrow_detail_rows_hang_under_the_value_column() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut wide = row("GHSA-wide");
    wide["fixed_in_versions"] = json!(["4.18.2", "5.0.0-beta.1", "5.0.1"]);
    wide["aliases"] = json!(["CVE-2024-4242", "CVE-2024-4243", "CVE-2024-4244"]);
    let mut regular = page(&[wide], 1, None, false);
    summary(&mut regular, 1, &[]);
    let report = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(regular)]))
        .await
        .unwrap();
    let text = |verbose| {
        report.text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose,
            color: false,
            width: 40,
        })
    };
    let compact = text(false);
    assert!(
        compact
            .contains("    fixed in 4.18.2, 5.0.0-beta.1\n             5.0.1 (source-reported)\n"),
        "{compact}"
    );
    let verbose = text(true);
    assert!(
        verbose.contains(
            "    fixed in     4.18.2, 5.0.0-beta.1\n                 5.0.1 (source-reported)\n"
        ),
        "{verbose}"
    );
    assert!(
        verbose.contains(
            "    aliases      CVE-2024-4242\n                 CVE-2024-4243\n                 CVE-2024-4244\n"
        ),
        "{verbose}"
    );
    // Styling must not change where a row wraps: the coloured range hint
    // measures by its visible width.
    let mut ranged = row("GHSA-ranges");
    let ranges = json!(["<1", "<2", "<3", "<4", "<5", "<6"]);
    ranged["matched_affected_version_ranges"] = ranges.clone();
    ranged["affected_version_display"] = json!({"ranges":ranges,"total_count":6,"truncated":false});
    let mut regular = page(&[ranged], 1, None, false);
    summary(&mut regular, 1, &[]);
    let report = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(regular)]))
        .await
        .unwrap();
    let styled = |color| {
        report.text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose: false,
            color,
            width: 50,
        })
    };
    let plain = styled(false);
    assert!(
        plain.contains("    matched  <1, <2, <3, <4, ... (+2 more; use -v)\n"),
        "{plain}"
    );
    assert_eq!(strip_styles(&styled(true)), plain);
}

/// Remove SGR sequences so coloured and plain renders compare by content.
fn strip_styles(text: &str) -> String {
    let mut plain = String::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            chars.by_ref().find(char::is_ascii_alphabetic);
        } else {
            plain.push(c);
        }
    }
    plain
}

#[tokio::test]
async fn verbose_paths_stay_whole_and_large_groups_keep_all_paths_in_json() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let path = "package/native libraries/_sqlite3.cpython-311-x86_64-linux-gnu.so";
    let paths = json!([path, "package/bind\ting.so"]);
    let more = json!(["lib/one.so", "lib/two.so", "lib/three.so"]);
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &["bundled"]);
    let data = &mut regular["vulnerabilities"];
    data["summary"]["bundled_group_count"] = json!(2);
    let groups = data["bundled"]["groups"].as_array_mut().unwrap();
    groups[0]["member_paths"] = paths.clone();
    let mut other = groups[0].clone();
    other["member_paths"] = more.clone();
    other["uncertainty_flags"] = json!(["optional_feature_applicability"]);
    groups.push(other);
    let report = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(regular)]))
        .await
        .unwrap();
    let output = report.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: false,
        color: false,
        width: 40,
    });
    assert!(!output.contains("File:"));
    assert!(!output.contains("lib/one.so"));
    let verbose = report.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: true,
        color: false,
        width: 40,
    });
    assert!(verbose.contains(&format!(
        "    File: {path}\n    File: package/bind\\ting.so"
    )));
    assert!(verbose.contains("    File: lib/one.so\n    File: lib/two.so\n    File: lib/three.so"));
    let json = report.json();
    assert_eq!(json["bundledAdvisoryGroups"][0]["memberPaths"], paths);
    assert_eq!(json["bundledAdvisoryGroups"][1]["memberPaths"], more);
}

#[tokio::test]
async fn compact_text_ranks_bundled_advisories_by_score_then_identity() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};

    let ranking: Value = serde_json::from_str(include_str!(
        "../../githits-api/tests/fixtures/bundled-component-ranking.json"
    ))
    .unwrap();
    let ids = ranking["component_severity"]["scores"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|bucket| bucket["advisory_ids"].as_array().unwrap())
        .map(|id| id.as_str().unwrap())
        .collect::<Vec<_>>();
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &ids);
    regular["vulnerabilities"]["upgrade_paths"] = json!([]);
    let group = &mut regular["vulnerabilities"]["bundled"]["groups"][0];
    group["component_severity"] = ranking["component_severity"].clone();
    let report = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(regular)]))
        .await
        .unwrap();
    let output = report.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: false,
        color: false,
        width: 80,
    });
    assert!(
        output
            .lines()
            .any(|line| { line == ranking["expected_ranked_line"].as_str().unwrap() })
    );
    assert!(
        output
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .contains("6 advisories, 1 critical, 3 high, 1 low, 1 unrated (highest 9.8)")
    );
    let json = report.json();
    let group = &json["bundledAdvisoryGroups"][0];
    assert!(group.get("componentSeveritySummary").is_none());
    assert!(group.get("advisories").is_none());
    let scores = ranking["component_severity"]["scores"].as_array().unwrap().iter().map(|bucket| {
        json!({"band":bucket["band"],"score":bucket["score"],"scoreType":bucket["score_type"],"advisoryIds":bucket["advisory_ids"]})
    }).collect::<Vec<_>>();
    assert_eq!(
        group["componentSeverity"],
        json!({
            "highestScore":9.8,
            "scores":scores,
        })
    );
}

#[tokio::test]
async fn compact_text_lists_every_finding_as_a_row_on_both_surfaces() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};

    let report = |count: usize| {
        let mut rows: Vec<_> = (0..count)
            .map(|i| row(&format!("advisory-{i:03}")))
            .collect();
        rows[0]["fixed_in_versions"] = json!([]);
        let mut regular = page(&rows, count as u64, None, false);
        summary(&mut regular, count as u64, &[]);
        regular["vulnerabilities"]["upgrade_paths"] = json!([]);
        Fixture::new([Ok(regular)])
    };
    let api = report(12);
    let report12 = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    let options = VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Mcp,
        verbose: false,
        color: false,
        width: 80,
    };
    let mcp = report12.text(options);
    assert!(mcp.contains("12 advisories affect this version (12 high)."));
    // Each row: headline with its fix, or without one the matched range and
    // the missing fix, then the title; other ranges stay in verbose output.
    assert!(mcp.contains(
        "  high  advisory-000  legacy-alias  affected <2.1.0, no fix reported\n    Finding summary\n  high  advisory-001"
    ));
    assert!(mcp.contains("  high  advisory-001  legacy-alias  fixed in 2.1.0\n"));
    // Without room on the headline, the range and the missing fix get rows.
    let narrow = report12.text(VulnerabilityTextOptions {
        width: 60,
        ..options
    });
    assert!(
        narrow.contains(
            "  high  advisory-000  legacy-alias\n    Finding summary\n    affected <2.1.0\n    fix      none reported (upper bound only)\n"
        ),
        "{narrow}"
    );
    assert!(!mcp.contains("matched") && !mcp.contains("(source-reported)"));
    assert_eq!(mcp.matches("no fix reported").count(), 1);
    assert!(!mcp.contains("Range bounds do not verify a fix or target"));
    assert_eq!(
        report12.json()["advisories"][0]["fixEvidence"],
        "not_reported"
    );
    assert!(mcp.contains("advisory-011") && !mcp.contains("not shown"));
    // The upgrade review leads the findings.
    assert!(mcp.find("pkg_upgrade_review") < mcp.find("advisory-000"));
    let cli = report12.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        ..options
    });
    assert!(cli.contains("advisory-011") && !cli.contains("not shown"));
    assert!(cli.contains("githits pkg upgrade-review 'npm:fixture@2.0.0' --to TARGET"));
    let narrow = report12.text(VulnerabilityTextOptions {
        width: 40,
        ..options
    });
    assert!(narrow.lines().any(|line| line ==
        r#"pkg_upgrade_review registry="npm" package_name="fixture" current_version="2.0.0" target_version="TARGET""#
    ));
    assert!(!cli.contains("githits vulns"));
    let verbose = report12.text(VulnerabilityTextOptions {
        verbose: true,
        ..options
    });
    assert!(verbose.contains("advisory-011") && !verbose.contains("not shown"));

    // Every affecting finding is listed, however many there are.
    for count in [39, 258] {
        let api = report(count);
        let outcome = input("npm:fixture@2.0.0", Format::Text)
            .prepare()
            .unwrap()
            .run(&api)
            .await
            .unwrap();
        for syntax in [VulnerabilitySyntax::Cli, VulnerabilitySyntax::Mcp] {
            let text = outcome.text(VulnerabilityTextOptions { syntax, ..options });
            let rows = text
                .lines()
                .filter(|line| line.starts_with("  high  advisory-"))
                .count();
            assert_eq!(rows, count, "{text}");
            assert!(!text.contains("not shown") && !text.contains(" lists all "));
        }
    }

    // Up to three findings keep their full blocks.
    let api = report(3);
    let few = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .text(options);
    assert!(few.contains("none reported (upper bound only)"));
    assert!(few.contains("2.1.0 (source-reported)"));
    assert!(!few.contains("not shown"));
}

#[tokio::test]
async fn report_orders_active_malware_severity_dates_and_withdrawal() {
    let mut withdrawn = row("withdrawn");
    withdrawn["severity_score"] = json!(9.8);
    withdrawn["withdrawn_at"] = json!("2025-03-03T00:00:00Z");
    let mut unrated = row("unrated");
    unrated["severity_score"] = Value::Null;
    let mut newer = row("newer");
    newer["published_at"] = json!("2025-03-02T00:00:00Z");
    let mut malware = row("malware");
    malware["is_malicious"] = json!(true);
    malware["severity_score"] = json!(2.0);
    let mut first = page(
        &[withdrawn, unrated, row("older"), newer, malware],
        5,
        None,
        false,
    );
    summary(&mut first, 5, &[]);
    first["filters"]["include_withdrawn"] = json!(true);
    first["vulnerabilities"]["upgrade_paths"] =
        json!(["v2.1.0", "2.10.0", "2.1", "2.1.0-rc1", "v2.1.0"]);
    let api = Fixture::new([Ok(first)]);
    let mut input = input("npm:fixture@2.0.0", Format::Json);
    input.include_withdrawn = Some(true);
    let report = input.prepare().unwrap().run(&api).await.unwrap().json();
    let ids: Vec<_> = report["advisories"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    assert_eq!(report["summary"]["scope"], "direct_package");
    assert_eq!(report["advisories"][0]["fixEvidence"], "source_reported");
    assert_eq!(report["upgradePathsStatus"], "candidates_only");
    assert_eq!(ids, ["malware", "newer", "older", "unrated", "withdrawn"]);
    assert_eq!(
        report["summary"]["bySeverity"],
        json!({"malware":1,"critical":1,"high":2,"unrated":1})
    );
    assert_eq!(
        report["upgradePaths"],
        json!(["v2.1.0", "2.10.0", "2.1", "2.1.0-rc1", "v2.1.0"])
    );
}

#[tokio::test]
async fn text_keeps_reported_assessment_reasons_without_inferring_completeness() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};

    let options = VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: false,
        color: false,
        width: 80,
    };
    let mut clear = page(&[], 0, None, false);
    summary(&mut clear, 0, &[]);
    let status = &mut clear["vulnerabilities"]["summary"];
    status["assessment_status"] = json!("non_affecting");
    status["current_version_affected"] = json!(false);
    status["assessment_reasons"] = json!(["RELATED_APPLICABILITY_UNPROVED"]);

    let mut advisory = row("unknown-advisory");
    advisory["assessment_status"] = json!("unknown");
    advisory["affects_inspected_version"] = json!(false);
    advisory["assessment_reasons"] = json!(["INVALID_RANGE"]);
    let mut unknown = page(&[advisory], 1, None, false);
    summary(&mut unknown, 0, &[]);
    unknown["filters"]["advisory_scope"] = json!("unknown");
    let status = &mut unknown["vulnerabilities"]["summary"];
    status["assessment_status"] = json!("unknown");
    status["current_version_affected"] = Value::Null;
    status["unknown_vulnerability_count"] = json!(1);
    status["all_vulnerability_count"] = json!(1);

    let mut future = unknown.clone();
    future["vulnerabilities"]["advisories"]["entries"][0]["assessment_reasons"] =
        json!(["FUTURE_REASON"]);
    let api = Fixture::new([Ok(clear), Ok(unknown), Ok(future)]);
    let text = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .text(options);
    assert!(text.contains("No known advisories affect this version."));
    assert!(text.contains("Related findings are not established as affecting this package."));

    let mut query = input("npm:fixture@2.0.0", Format::Text);
    query.advisory_scope = Some("unknown".into());
    let text = query
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .text(options);
    assert!(text.contains("No advisories are confirmed to affect this version."));
    assert!(text.contains("1 advisory undecided (1 in total). The reasons are below."));
    assert!(text.contains("[unknown]"));
    assert!(text.contains("Advisory range could not be evaluated"));
    let mut query = input("npm:fixture@2.0.0", Format::Text);
    query.advisory_scope = Some("unknown".into());
    let text = query
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .text(options);
    assert!(text.contains("Some advisory results could not be determined."));
    assert!(!text.contains("FUTURE_REASON"));
}

#[tokio::test]
async fn compact_text_wraps_pypi_advisory_summaries_and_identifies_withdrawn_rows() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};

    let description =
        "Requests has Insecure Temp File Reuse in its extract_zipped_paths() utility function";
    let mut withdrawn = row("GHSA-gc5v-m9x4-r6x2");
    withdrawn["summary"] = json!(description);
    withdrawn["withdrawn_at"] = json!("2026-03-26");
    let mut active = row("GHSA-active");
    active["summary"] = json!("Short summary");
    let mut first = page(&[withdrawn, active], 2, None, false);
    summary(&mut first, 2, &[]);
    first["package"] = json!({"registry":"pypi","name":"requests","version":"2.31.0"});
    let api = Fixture::new([Ok(first)]);
    let report = input("pypi:requests@2.31.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();

    for syntax in [VulnerabilitySyntax::Cli, VulnerabilitySyntax::Mcp] {
        let options = VulnerabilityTextOptions {
            syntax,
            verbose: false,
            color: false,
            width: 80,
        };
        let text = report.text(options);
        let lines: Vec<_> = text.lines().collect();
        let header = lines
            .iter()
            .position(|line| line.contains("GHSA-gc5v"))
            .unwrap();
        assert!(lines[header].contains("[withdrawn]"));
        // Short titles still take their own row, like wrapped ones.
        let active = lines
            .iter()
            .position(|line| line.contains("GHSA-active"))
            .unwrap();
        assert!(!lines[active].contains("[withdrawn]"));
        assert!(
            !lines[active].contains("Short summary"),
            "{}",
            lines[active]
        );
        assert_eq!(lines[active + 1], "    Short summary");
        assert_eq!(
            lines[header + 1..header + 3]
                .iter()
                .map(|line| line.trim())
                .collect::<Vec<_>>()
                .join(" "),
            description,
        );
        assert!(
            lines[header..header + 3]
                .iter()
                .all(|line| line.len() <= 80)
        );
        let wide = report.text(VulnerabilityTextOptions {
            color: true,
            width: 180,
            ..options
        });
        let wide: Vec<_> = wide.lines().collect();
        let wide_header = wide
            .iter()
            .position(|line| line.contains("GHSA-gc5v"))
            .unwrap();
        assert!(!wide[wide_header].contains(description));
        assert_eq!(wide[wide_header + 1], format!("    {description}"));
    }
}

#[tokio::test]
async fn support_precedes_the_findings_and_open_checks_follow_them() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut report = page(&[row("GHSA-example")], 1, None, false);
    summary(&mut report, 1, &[]);
    report["lifecycle"] = json!({"findings":[],"retained_warnings":[],"content_safety":{"filtered":false},
        "upstream_support":{"product":"Fixture","line":"2","version":"2.0.0","scope":"Security",
            "status":"conflicting","ends_on":null,"stale":false,"gaps":[],"security_evidence":[]}
    });
    report["vulnerabilities"]["summary"]["coverage_gaps"] = json!([{
        "advisory_count":null,"sample_advisory_ids":null,"check":"repository","reason":"pending","message":"Pending.","next_step":"Try again.","advisory_id":"CVE-other","retry_at":null
    }]);
    let direct = input("npm:fixture@2.0.0", Format::Text);
    let mut scoped = input("npm:fixture@2.0.0", Format::Text);
    scoped.advisory_scope = Some("all".into());
    scoped.min_severity = Some("medium".into());
    let mut filtered = report.clone();
    filtered["lifecycle"] = Value::Null;
    filtered["filters"]["advisory_scope"] = json!("all");
    filtered["filters"]["min_severity"] = json!("medium");

    for (query, response, heading) in [
        (direct, report.clone(), "security support is disputed"),
        (
            input("npm:fixture@2.0.0", Format::Text),
            {
                let support = &mut report["lifecycle"]["upstream_support"];
                support["status"] = json!("end_of_life");
                support["status_evidence"] = json!([{"status":"end_of_life","source":"https://example.org/a","observed_at":"2026-01-02","authority":"publisher","method":"manual"}]);
                report
            },
            "security support ended. Upstream security fixes",
        ),
        (scoped, filtered, "severity >= medium"),
    ] {
        let api = Fixture::new([Ok(response)]);
        let outcome = query.prepare().unwrap().run(&api).await.unwrap();
        for syntax in [VulnerabilitySyntax::Cli, VulnerabilitySyntax::Mcp] {
            let text = outcome.text(VulnerabilityTextOptions {
                syntax,
                verbose: false,
                color: false,
                width: 80,
            });
            let gap = text.find("CVE-other").unwrap();
            let finding = text.find("GHSA-example").unwrap();
            assert!(text.find(heading).unwrap() < finding);
            assert!(finding < gap);
        }
    }
}

#[tokio::test]
async fn older_gateway_identifies_only_the_date_gap_source() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut report = page(&[], 0, None, false);
    summary(&mut report, 0, &[]);
    report["lifecycle"] = json!({"findings":[],"retained_warnings":[],"content_safety":{"filtered":false},
        "upstream_support":{"product":"Fixture","line":"2","version":"2.0.0","scope":"Security",
            "status":"end_of_life","ends_on":null,"stale":false,"security_evidence":[],
            "gaps":[{"source":"https://example.org/a","reason":"security_date_unknown"}]}
    });
    let api = Fixture::new([Ok(report)]);
    let outcome = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    let text = outcome.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: false,
        color: false,
        width: 40,
    });
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(
        words.contains("WARNING: Fixture 2 security support ended. Upstream security fixes"),
        "{words}"
    );
    assert!(words.contains("End date unavailable from example.org"));
    assert!(!words.contains("Source:"));
}

#[tokio::test]
async fn incomplete_negative_keeps_one_recovery_action_and_a_qualified_verdict() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut clear = page(&[], 0, None, false);
    summary(&mut clear, 0, &[]);
    let status = &mut clear["vulnerabilities"]["summary"];
    status["assessment_status"] = json!("non_affecting");
    status["assessment_complete"] = json!(false);
    status["current_version_affected"] = json!(false);
    let gap = json!({"advisory_count":null,"sample_advisory_ids":null,"check":"repository","reason":"pending","message":"Pending.","next_step":"Try again.","retry_at":"2026-12-10T00:15:00Z","advisory_id":null});
    status["coverage_gaps"] = json!([gap, gap]);
    let api = Fixture::new([Ok(clear)]);
    let report = input("npm:fixture@2.0.0", Format::Json)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    assert_eq!(
        report.json()["summary"]["coverageNextSteps"],
        json!([{"nextStep":"Try again.","retryAt":"2026-12-10T00:15:00Z"}])
    );
    for syntax in [VulnerabilitySyntax::Cli, VulnerabilitySyntax::Mcp] {
        let text = report.text(VulnerabilityTextOptions {
            syntax,
            verbose: false,
            color: false,
            width: 80,
        });
        assert!(text.contains("No advisories are confirmed to affect this version."));
        assert_eq!(text.matches("Try again").count(), 1);
    }
}

#[tokio::test]
async fn compact_mcp_loads_and_lists_every_related_advisory_across_pages() {
    use githits_tools::{VulnerabilitySyntax::Mcp, VulnerabilityTextOptions};
    let ids: Vec<_> = (1..=6)
        .map(|index| format!("GHSA-related-{index}"))
        .collect();
    let related = |range: std::ops::Range<usize>, cursor| {
        let rows: Vec<_> = ids[range].iter().map(|id| row(id)).collect();
        page(&rows, 6, cursor, false)["vulnerabilities"]["advisories"].take()
    };
    let mut first = page(&[row("root")], 1, None, false);
    summary(&mut first, 1, &[]);
    first["vulnerabilities"]["related"] = related(0..5, Some("more"));
    let mut second = page(&[], 1, None, false);
    second["filters"]["include_bundled_only_findings"] = Value::Null;
    second["vulnerabilities"]["related"] = related(5..6, None);
    let api = Fixture::new([Ok(first), Ok(second)]);
    let outcome = input("npm:fixture", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    // Compact MCP follows the Related continuation instead of stopping at five.
    let calls = api.calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[1].fields, [Related, VulnerabilityGroup::Evidence]);
    let text = outcome.text(VulnerabilityTextOptions {
        syntax: Mcp,
        verbose: false,
        color: false,
        width: 80,
    });
    for id in &ids {
        assert!(text.contains(id.as_str()), "{text}");
    }
    assert!(!text.contains("Related advisories. Use"), "{text}");
    let report = outcome.json();
    assert_eq!(report["related"]["totalCount"], 6);
    assert_eq!(report["related"]["advisories"].as_array().unwrap().len(), 6);
}

#[tokio::test]
async fn dependency_findings_keep_full_scope_counts_and_only_load_on_the_first_page() {
    use VulnerabilityGroup::{TransitiveAdvisories, TransitiveAdvisoryRanges};
    use githits_tools::{
        VulnerabilitySyntax::{Cli, Mcp},
        VulnerabilityTextOptions,
    };
    let mut first = page(&[row("root")], 1, None, false);
    summary(&mut first, 1, &[]);
    first["vulnerabilities"]["transitive"] = json!({
        "resolved_version_count":49,"affected_package_count":6,"affected_finding_count":13,
        "non_affecting_finding_count":24,"unknown_finding_count":0,
        "advisories":{"total_count":13,"package_count":6,"truncated":true,
            "by_severity":{"malware":0,"critical":0,"high":5,"medium":4,"low":4,"unrated":0},
            "entries":(0..5).map(|id|json!({
                "registry":"npm","name":"dep","version":"1.0.0","osv_id":format!("GHSA-{id}"),
                "summary":"Dependency title","severity_score":if id==0 {7.5} else {7.0},"severity_type":"CVSS_V3","assessment_status":"affected",
                "assessment_reasons":["future_Reason"],"matched_affected_version_ranges":["<1.2.0"],
                "fixed_in_versions":["1.20.3"],"nearest_fixed_version":"1.20.3",
                "higher_fixed_versions":if id==0 {json!(["1.20.3","2.4.0"])}else{json!(["1.20.3"])},
                "advisory_publications":[{"source":"osv","advisory_id":"original","advisory_url":"https://example.org/advisory"}]
            })).collect::<Vec<_>>()}
    });
    let mut related = row("related");
    related["verified_source_fix"] = json!({"version":"2.2.0"});
    first["vulnerabilities"]["related"] =
        page(&[related], 2, Some("more"), false)["vulnerabilities"]["advisories"].take();
    let mut second = page(&[row("other")], 2, None, false);
    second["filters"]["include_bundled_only_findings"] = Value::Null;
    second["vulnerabilities"]["related"] = second["vulnerabilities"]["advisories"].take();
    for (syntax, format, verbose) in [
        (Mcp, Format::Text, false),
        (Mcp, Format::Text, true),
        (Cli, Format::Text, false),
        (Cli, Format::Json, false),
        (Mcp, Format::Json, false),
    ] {
        let api = Fixture::new([Ok(first.clone()), Ok(second.clone())]);
        let mut args = input("npm:fixture", format);
        args.include_transitive = Some(true);
        args.verbose = Some(verbose);
        let outcome = args.prepare().unwrap().run(&api).await.unwrap();
        let calls = api.calls.lock().unwrap();
        let mut fields = vec![
            Coverage,
            VulnerabilityGroup::SourceChecks,
            Advisories,
            UpgradePaths,
            VulnerabilityGroup::UpgradePathDetails,
            Bundled,
            Related,
            Lifecycle,
            VulnerabilityGroup::UpgradeGuidance,
        ];
        // Text groups the open checks by component. Verbose text and JSON have
        // their reasons, and the checks of each upgrade.
        if format == Format::Json || verbose {
            fields.push(VulnerabilityGroup::UpgradeCoverage);
        }
        fields.push(VulnerabilityGroup::Components);
        if format == Format::Json || verbose {
            fields.push(VulnerabilityGroup::ComponentDetails);
        }
        // Text of affected findings shows only the matched ranges.
        fields.push(if format == Format::Json {
            TransitiveAdvisoryRanges
        } else {
            TransitiveAdvisories
        });
        let evidence = if verbose {
            fields.push(VulnerabilityGroup::BundledDetails);
            VulnerabilityGroup::EvidenceReferences
        } else {
            VulnerabilityGroup::Evidence
        };
        fields.push(evidence);
        fields.push(if verbose && format == Format::Json {
            VulnerabilityGroup::AnalysisClaims
        } else {
            VulnerabilityGroup::Analysis
        });
        assert_eq!(calls[0].fields, fields);
        // Every surface asks for every transitive row and loads every Related page.
        assert_eq!(calls[0].transitive_limit, None);
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[1].fields, [Related, evidence]);
        assert_eq!(calls[1].transitive_limit, None);
        let report = outcome.json();
        assert_eq!(report["summary"]["total"], 1);
        let graph = &report["transitive"];
        assert_eq!(graph["summary"]["occurrenceCount"], 13);
        assert_eq!(graph["summary"]["totalCount"], 37);
        assert_eq!(graph["summary"]["bySeverity"]["low"], 4);
        assert_eq!(graph["summary"]["packageCount"], 6);
        assert_eq!(graph["truncated"], true);
        let dep = &graph["packages"][0];
        assert!(dep.get("occurrenceCount").is_none());
        let affected = &dep["occurrences"][0];
        assert!(affected.get("assessmentStatus").is_none());
        assert_eq!(affected["assessmentReasons"], json!(["future_Reason"]));
        assert_eq!(
            dep["occurrences"][0]["advisoryPublications"][0]["url"],
            "https://example.org/advisory"
        );
        let text = outcome.text(VulnerabilityTextOptions {
            syntax,
            verbose,
            color: false,
            width: 56,
        });
        assert!(text.contains("Related vulnerabilities"));
        assert!(text.contains("Upstream fix verified in vcpkg source: 2.2.0"));
        assert!(!text.contains("future_Reason"));
        assert!(text.contains("other"), "{text}");
        assert!(!text.contains("Related advisories. Use"));
        // Only the service's dependency-list cap can leave rows out.
        assert!(text.contains("Showing 5 of 13"), "{text}");
        assert!(!text.contains("more; use verbose=true or format=json"));
        // Compact rows carry the fix on the headline; verbose keeps the full rows.
        assert_eq!(text.contains("matched         <1.2.0"), verbose, "{text}");
        assert_eq!(text.contains("nearest fix     1.20.3"), verbose, "{text}");
        assert_eq!(text.contains("  fix 1.20.3\n"), !verbose, "{text}");
        // Dependency titles take their own row under the coordinate.
        let lines: Vec<_> = text.lines().collect();
        let headline = lines
            .iter()
            .position(|line| line.contains("dep@1.0.0") && line.contains("GHSA-0"))
            .unwrap();
        assert!(!lines[headline].contains("Dependency title"));
        assert_eq!(lines[headline + 1], "            Dependency title");
        assert_eq!(affected["fixedIn"], json!(["1.20.3"]));
        assert_eq!(
            affected["fixVersionsAboveResolved"],
            json!(["1.20.3", "2.4.0"])
        );
        assert_eq!(affected["severity"], json!(7.5));
        assert_eq!(dep["occurrences"][1]["severity"].as_u64(), Some(7));
        assert!(!text.contains("reported fixes"));
        assert_eq!(text.matches("other fixes").count(), usize::from(verbose));
        assert_eq!(text.contains("other fixes     2.4.0"), verbose);
        assert!(text.contains("dep@1.0.0"));
        if verbose {
            let narrow = outcome.text(VulnerabilityTextOptions {
                syntax,
                verbose,
                color: false,
                width: 38,
            });
            assert!(narrow.contains("other fixes     2.4.0"));
            assert!(!narrow.contains("other fixes     1.20.3"));
        }
    }
}

#[tokio::test]
async fn unaffected_dependency_rows_show_the_ranges_of_their_advisory() {
    use githits_tools::{
        VulnerabilitySyntax::{Cli, Mcp},
        VulnerabilityTextOptions,
    };
    let entry = |id: &str, status: &str, ranges: Value| {
        json!({"registry":"npm","name":"dep","version":"2.6.9","osv_id":id,
            "severity_score":7.5,"assessment_status":status,"assessment_reasons":[],
            "matched_affected_version_ranges":if status == "affected" {vec!["<3.0.0"]} else {vec![]},
            "nearest_fixed_version":(status == "affected").then_some("3.0.0"),
            "higher_fixed_versions":if status == "affected" {vec!["3.0.0"]} else {vec![]},
            "advisory_publications":[],"affected_version_display":ranges})
    };
    let shown = |ranges: &[&str], total: usize| json!({"ranges":ranges,"total_count":total,"truncated":total > ranges.len()});
    let many: Vec<_> = (0..10).map(|n| format!(">={n}.0.0 <{n}.1.0")).collect();
    let many: Vec<_> = many.iter().map(String::as_str).collect();
    let mut first = page(&[], 0, None, false);
    summary(&mut first, 0, &[]);
    first["filters"]["advisory_scope"] = json!("all");
    first["vulnerabilities"]["transitive"] = json!({
        "resolved_version_count":1,"affected_package_count":1,"affected_finding_count":1,
        "non_affecting_finding_count":2,"unknown_finding_count":1,
        "advisories":{"total_count":4,"package_count":1,"truncated":false,
            "by_severity":{"malware":0,"critical":0,"high":4,"medium":0,"low":0,"unrated":0},
            "entries":[
                entry("GHSA-few", "non_affecting", shown(&["<2.6.9", ">=3.0.0 <3.1.0"], 2)),
                entry("GHSA-many", "non_affecting", shown(&many, 11)),
                entry("GHSA-hit", "affected", shown(&["<3.0.0", ">=40.0.0 <41.0.0"], 2)),
                entry("GHSA-none", "unknown", Value::Null),
            ]}
    });
    for (syntax, verbose) in [(Cli, false), (Cli, true), (Mcp, false), (Mcp, true)] {
        let api = Fixture::new([Ok(first.clone())]);
        let mut args = input("npm:fixture", Format::Text);
        args.include_transitive = Some(true);
        args.advisory_scope = Some("all".into());
        args.verbose = Some(verbose);
        let outcome = args.prepare().unwrap().run(&api).await.unwrap();
        let fields = &api.calls.lock().unwrap()[0].fields;
        assert!(fields.contains(&VulnerabilityGroup::TransitiveAdvisoryRanges));
        assert!(!fields.contains(&VulnerabilityGroup::TransitiveAdvisories));
        let text = outcome.text(VulnerabilityTextOptions {
            syntax,
            verbose,
            color: false,
            width: 80,
        });
        assert!(
            text.contains("            affected        <2.6.9, >=3.0.0 <3.1.0\n"),
            "{text}"
        );
        // Every served range shows at any detail level, and the rest are counted.
        for range in &many {
            assert!(text.contains(range), "{text}");
        }
        assert!(text.contains("(+1 range omitted by service)"), "{text}");
        assert!(!text.contains("more; use"), "{text}");
        // An affected row keeps its fix, and an unavailable display adds no row.
        assert!(!text.contains(">=40.0.0 <41.0.0"), "{text}");
        assert_eq!(text.matches("  affected        ").count(), 2, "{text}");
        assert!(text.lines().all(|line| line.len() <= 80), "{text}");
        let narrow = outcome.text(VulnerabilityTextOptions {
            syntax,
            verbose,
            color: false,
            width: 56,
        });
        let (_, graph) = narrow.split_once("Resolved dependencies").unwrap();
        let rows = graph.split("\n\n").nth(1).unwrap();
        assert!(rows.contains("... (+1 range omitted by\n"), "{rows}");
        assert!(rows.lines().all(|line| line.len() <= 56), "{rows}");
    }
    let api = Fixture::new([Ok(first)]);
    let mut args = input("npm:fixture", Format::Json);
    args.include_transitive = Some(true);
    args.advisory_scope = Some("all".into());
    let report = args.prepare().unwrap().run(&api).await.unwrap().json();
    let rows = &report["transitive"]["packages"][0]["occurrences"];
    assert_eq!(
        rows[0]["affectedRanges"],
        json!(["<2.6.9", ">=3.0.0 <3.1.0"])
    );
    assert!(rows[0].get("affectedVersionRangesCount").is_none());
    assert_eq!(rows[1]["affectedRanges"], json!(many));
    assert_eq!(rows[1]["affectedVersionRangesCount"], 11);
    assert_eq!(rows[1]["affectedVersionRangesTruncated"], true);
    assert_eq!(
        rows[2]["affectedRanges"],
        json!(["<3.0.0", ">=40.0.0 <41.0.0"])
    );
    assert!(rows[3].get("affectedRanges").is_none());
}

#[tokio::test]
async fn compact_mcp_lists_every_transitive_row() {
    use githits_tools::{VulnerabilitySyntax::Mcp, VulnerabilityTextOptions};
    let mut first = page(&[], 0, None, false);
    summary(&mut first, 0, &[]);
    let ids: Vec<_> = (0..7).map(|id| format!("GHSA-dep-{id}")).collect();
    first["vulnerabilities"]["transitive"] = json!({
        "resolved_version_count":9,"affected_package_count":1,"affected_finding_count":7,
        "non_affecting_finding_count":0,"unknown_finding_count":0,
        "advisories":{"total_count":7,"package_count":1,"truncated":false,
            "by_severity":{"malware":0,"critical":0,"high":7,"medium":0,"low":0,"unrated":0},
            "entries":ids.iter().map(|id|json!({
                "registry":"npm","name":"dep","version":"1.0.0","osv_id":id,
                "summary":"Dependency title","severity_score":7.5,"severity_type":"CVSS_V3",
                "assessment_status":"affected","assessment_reasons":[],
                "matched_affected_version_ranges":["<1.2.0"],"fixed_in_versions":["1.2.0"],
                "nearest_fixed_version":"1.2.0","higher_fixed_versions":["1.2.0"],
                "advisory_publications":[]
            })).collect::<Vec<_>>()}
    });
    for details in [false, true] {
        let api = Fixture::new([Ok(first.clone())]);
        let mut args = input("npm:fixture", Format::Text);
        args.include_transitive = Some(true);
        args.details = Some(details);
        let outcome = args.prepare().unwrap().run(&api).await.unwrap();
        // The request asks for every row; no display cap hides the sixth and seventh.
        assert_eq!(api.calls.lock().unwrap()[0].transitive_limit, None);
        if details {
            continue;
        }
        let text = outcome.text(VulnerabilityTextOptions {
            syntax: Mcp,
            verbose: false,
            color: false,
            width: 80,
        });
        for id in &ids {
            assert!(text.contains(id.as_str()), "{text}");
        }
        assert!(
            !text.contains("more; use verbose=true or format=json"),
            "{text}"
        );
    }
}

#[tokio::test]
async fn compact_transitive_rows_carry_the_fix_or_unfixed_range_on_the_headline() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut first = page(&[], 0, None, false);
    summary(&mut first, 0, &[]);
    let entry = |id: &str, nearest: Option<&str>| {
        json!({
            "registry":"npm","name":"dep","version":"1.0.0","osv_id":id,
            "summary":"Dependency title","severity_score":7.5,"severity_type":"CVSS_V3",
            "assessment_status":"affected","assessment_reasons":[],
            "matched_affected_version_ranges":["<1.2.0"],"fixed_in_versions":[],
            "nearest_fixed_version":nearest,
            "higher_fixed_versions":nearest.map_or_else(Vec::new, |fix| vec![fix]),
            "advisory_publications":[]
        })
    };
    first["vulnerabilities"]["transitive"] = json!({
        "resolved_version_count":2,"affected_package_count":1,"affected_finding_count":2,
        "non_affecting_finding_count":0,"unknown_finding_count":0,
        "advisories":{"total_count":2,"package_count":1,"truncated":false,
            "by_severity":{"malware":0,"critical":0,"high":2,"medium":0,"low":0,"unrated":0},
            "entries":[entry("GHSA-fixed", Some("1.2.0")), entry("GHSA-open", None)]}
    });
    let api = Fixture::new([Ok(first)]);
    let mut args = input("npm:fixture", Format::Text);
    args.include_transitive = Some(true);
    let outcome = args.prepare().unwrap().run(&api).await.unwrap();
    let render = |syntax, verbose, width| {
        outcome.text(VulnerabilityTextOptions {
            syntax,
            verbose,
            color: false,
            width,
        })
    };
    for syntax in [VulnerabilitySyntax::Cli, VulnerabilitySyntax::Mcp] {
        let text = render(syntax, false, 80);
        assert!(
            text.contains(concat!(
                "  high      dep@1.0.0  GHSA-fixed  fix 1.2.0\n",
                "            Dependency title\n",
                "  high      dep@1.0.0  GHSA-open  affected <1.2.0, no fix reported\n",
                "            Dependency title"
            )),
            "{text}"
        );
        assert!(
            !text.contains("matched") && !text.contains("nearest fix"),
            "{text}"
        );
    }
    // Without room, the matched and nearest fix rows stay.
    let narrow = render(VulnerabilitySyntax::Cli, false, 60);
    assert!(
        narrow.contains(concat!(
            "  high      dep@1.0.0  GHSA-open\n",
            "            Dependency title\n",
            "            matched         <1.2.0\n",
            "            nearest fix     no higher fix reported"
        )),
        "{narrow}"
    );
    // Verbose keeps the full rows.
    let verbose = render(VulnerabilitySyntax::Cli, true, 80);
    assert!(
        verbose.contains("  high      dep@1.0.0  GHSA-fixed\n"),
        "{verbose}"
    );
    assert!(verbose.contains("nearest fix     1.2.0"), "{verbose}");
}

#[tokio::test]
async fn verbose_dependency_rows_that_do_not_affect_the_version_list_advisory_fixes() {
    use VulnerabilitySyntax::{Cli, Mcp};
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let entry = |id: &str, status: &str, fixes: Value| {
        let affected = status == "affected";
        let checked = if affected { vec!["1.4.1"] } else { vec![] };
        json!({
            "registry":"npm","name":"dep","version":"1.0.0","osv_id":id,
            "aliases":[format!("CVE-{id}")],"summary":"Dependency title",
            "severity_score":7.5,"severity_type":"CVSS_V3",
            "assessment_status":status,"assessment_reasons":[],
            "matched_affected_version_ranges":if affected {vec!["<1.4.1"]} else {vec![]},
            "fixed_in_versions":fixes,"nearest_fixed_version":checked.first(),
            "higher_fixed_versions":checked,"advisory_publications":[]
        })
    };
    let mut first = page(&[], 0, None, false);
    summary(&mut first, 0, &[]);
    first["filters"]["advisory_scope"] = json!("all");
    first["vulnerabilities"]["transitive"] = json!({
        "resolved_version_count":1,"affected_package_count":1,"affected_finding_count":1,
        "non_affecting_finding_count":3,"unknown_finding_count":1,
        "advisories":{"total_count":5,"package_count":1,"truncated":false,
            "by_severity":{"malware":0,"critical":0,"high":5,"medium":0,"low":0,"unrated":0},
            "entries":[
                entry("GHSA-affected", "affected", json!(["0.9.9", "1.4.1"])),
                entry("GHSA-past", "non_affecting", json!(["1.4.1", "2.0.3"])),
                entry("GHSA-empty", "non_affecting", json!([])),
                entry("GHSA-absent", "non_affecting", Value::Null),
                entry("GHSA-unknown", "unknown", json!(["1.4.1", "2.0.3"])),
            ]}
    });
    let api = Fixture::new([Ok(first)]);
    let mut args = input("npm:fixture", Format::Text);
    args.advisory_scope = Some("all".into());
    args.include_transitive = Some(true);
    let outcome = args.prepare().unwrap().run(&api).await.unwrap();
    let rows = |syntax, verbose, width| {
        let text = outcome.text(VulnerabilityTextOptions {
            syntax,
            verbose,
            color: false,
            width,
        });
        let start = text.find("  high      dep@1.0.0").unwrap();
        text[start..].split("\n\n").next().unwrap().to_owned()
    };
    for syntax in [Cli, Mcp] {
        assert_eq!(
            rows(syntax, true, 80),
            concat!(
                "  high      dep@1.0.0  GHSA-affected\n",
                "            Dependency title\n",
                "            matched         <1.4.1\n",
                "            nearest fix     1.4.1\n",
                "            aliases         CVE-GHSA-affected\n",
                "  high      dep@1.0.0 [non-affecting]  GHSA-past\n",
                "            Dependency title\n",
                "            advisory fixes  1.4.1, 2.0.3\n",
                "            aliases         CVE-GHSA-past\n",
                "  high      dep@1.0.0 [non-affecting]  GHSA-empty\n",
                "            Dependency title\n",
                "            aliases         CVE-GHSA-empty\n",
                "  high      dep@1.0.0 [non-affecting]  GHSA-absent\n",
                "            Dependency title\n",
                "            aliases         CVE-GHSA-absent\n",
                "  high      dep@1.0.0 [unknown]  GHSA-unknown\n",
                "            Dependency title\n",
                "            advisory fixes  1.4.1, 2.0.3\n",
                "            aliases         CVE-GHSA-unknown",
            )
        );
        // Versions stay whole and align under the first one.
        assert!(
            rows(syntax, true, 38).contains(concat!(
                "            advisory fixes  1.4.1\n",
                "                            2.0.3\n",
            )),
            "{}",
            rows(syntax, true, 38)
        );
        assert!(!rows(syntax, false, 80).contains("advisory fixes"));
    }
    let report = outcome.json();
    let occurrences = &report["transitive"]["packages"][0]["occurrences"];
    assert_eq!(occurrences[0]["fixedIn"], json!(["0.9.9", "1.4.1"]));
    assert_eq!(occurrences[1]["fixedIn"], json!(["1.4.1", "2.0.3"]));
    assert!(occurrences[2].get("fixedIn").is_none());
    assert!(occurrences[3].get("fixedIn").is_none());
    assert_eq!(occurrences[4]["fixedIn"], json!(["1.4.1", "2.0.3"]));
}

#[tokio::test]
async fn compact_transitive_headline_fits_at_exactly_the_width() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    // Wide characters count by display width (two columns each).
    struct Case {
        name: &'static str,
        title: &'static str,
        ranges: &'static [&'static str],
        nearest: Option<&'static str>,
        tail: &'static str,
        fallback: [&'static str; 2],
    }
    let fixed = Case {
        name: "dep",
        title: "Dependency title",
        ranges: &["<1.2.0"],
        nearest: Some("1.2.0"),
        tail: "fix 1.2.0",
        fallback: ["matched         <1.2.0", "nearest fix     1.2.0"],
    };
    // Wide characters count by display width (two columns each).
    let wide = Case {
        name: "パッケージ",
        title: "解析の問題 Überlauf",
        ..fixed
    };
    let unfixed = Case {
        name: "dep",
        title: "Dependency title",
        ranges: &[">=1.0.0 <1.2.0", ">=2.0.0 <2.3.0"],
        nearest: None,
        tail: "affected >=1.0.0 <1.2.0, >=2.0.0 <2.3.0, no fix reported",
        fallback: [
            "matched         >=1.0.0 <1.2.0, >=2.0.0 <2.3.0",
            "nearest fix     no higher fix reported",
        ],
    };
    for Case {
        name,
        title,
        ranges,
        nearest,
        tail,
        fallback,
    } in [fixed, wide, unfixed]
    {
        let mut first = page(&[], 0, None, false);
        summary(&mut first, 0, &[]);
        first["vulnerabilities"]["transitive"] = json!({
            "resolved_version_count":1,"affected_package_count":1,"affected_finding_count":1,
            "non_affecting_finding_count":0,"unknown_finding_count":0,
            "advisories":{"total_count":1,"package_count":1,"truncated":false,
                "by_severity":{"malware":0,"critical":0,"high":1,"medium":0,"low":0,"unrated":0},
                "entries":[{
                    "registry":"npm","name":name,"version":"1.0.0","osv_id":"GHSA-edge",
                    "summary":title,"severity_score":7.5,"severity_type":"CVSS_V3",
                    "assessment_status":"affected","assessment_reasons":[],
                    "matched_affected_version_ranges":ranges,"fixed_in_versions":[],
                    "nearest_fixed_version":nearest,
                    "higher_fixed_versions":nearest.map_or_else(Vec::new, |fix| vec![fix]),
                    "advisory_publications":[]
                }]}
        });
        let api = Fixture::new([Ok(first)]);
        let mut args = input("npm:fixture", Format::Text);
        args.include_transitive = Some(true);
        let outcome = args.prepare().unwrap().run(&api).await.unwrap();
        let headline = format!("  high      {name}@1.0.0  GHSA-edge  {tail}");
        let width = unicode_width::UnicodeWidthStr::width(headline.as_str());
        let section = |width| {
            let text = outcome.text(VulnerabilityTextOptions {
                syntax: VulnerabilitySyntax::Mcp,
                verbose: false,
                color: false,
                width,
            });
            let lines: Vec<String> = text.lines().map(str::to_owned).collect();
            let row = lines
                .iter()
                .position(|line| line.contains("GHSA-edge"))
                .unwrap();
            lines[row..(row + 4).min(lines.len())].to_vec()
        };
        let fits = section(width);
        assert_eq!(
            fits[..2],
            [headline.clone(), format!("            {title}")],
            "{fits:?}"
        );
        let mut expected = vec![
            format!("  high      {name}@1.0.0  GHSA-edge"),
            format!("            {title}"),
        ];
        expected.extend(fallback.iter().map(|row| format!("            {row}")));
        assert_eq!(section(width - 1), expected);
    }
}

#[tokio::test]
async fn unavailable_graph_is_distinct_from_unrequested_or_zero_findings() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut first = page(&[], 0, None, false);
    summary(&mut first, 0, &[]);
    for enabled in [true, false] {
        let api = Fixture::new([Ok(first.clone())]);
        let mut args = input("npm:fixture", Format::Text);
        args.include_transitive = Some(enabled);
        let outcome = args.prepare().unwrap().run(&api).await.unwrap();
        assert_eq!(
            outcome.json().get("transitive"),
            enabled.then_some(&Value::Null)
        );
        assert_eq!(
            outcome
                .text(VulnerabilityTextOptions {
                    syntax: VulnerabilitySyntax::Cli,
                    verbose: false,
                    color: false,
                    width: 80
                })
                .contains("dependency assessment unavailable"),
            enabled
        );
        let calls = api.calls.lock().unwrap();
        assert_eq!(
            calls[0]
                .fields
                .contains(&VulnerabilityGroup::TransitiveAdvisories),
            enabled
        );
        assert!(calls[0].fields.contains(&VulnerabilityGroup::Evidence));
    }
}

#[tokio::test]
async fn rejects_inconsistent_checked_dependency_fixes() {
    for (status, nearest, higher) in [
        ("affected", None, vec!["1.20.3"]),
        ("affected", Some("1.20.3"), vec![]),
        ("affected", Some("1.20.3"), vec!["2.4.0"]),
        ("non_affecting", Some("1.20.3"), vec!["1.20.3"]),
    ] {
        let mut first = page(&[], 0, None, false);
        summary(&mut first, 0, &[]);
        first["filters"]["advisory_scope"] = json!("all");
        let affected = status == "affected";
        first["vulnerabilities"]["transitive"] = json!({
            "resolved_version_count":1,"affected_package_count":u64::from(affected),
            "affected_finding_count":u64::from(affected),"non_affecting_finding_count":u64::from(!affected),
            "unknown_finding_count":0,"advisories":{"total_count":1,"package_count":1,"truncated":false,
            "by_severity":{"malware":0,"critical":0,"high":1,"medium":0,"low":0,"unrated":0},
            "entries":[{"registry":"npm","name":"body-parser","version":"1.19.0","osv_id":"GHSA-qwcr-r2fm-qrc7",
                "severity_score":7.5,"assessment_status":status,"assessment_reasons":[],
                "matched_affected_version_ranges":if affected {vec!["<1.20.3"]} else {vec![]},
                "fixed_in_versions":["1.20.3"],"higher_fixed_versions":higher,"nearest_fixed_version":nearest}]}
        });
        let api = Fixture::new([Ok(first)]);
        let mut args = input("npm:fixture", Format::Json);
        args.advisory_scope = Some("all".into());
        args.include_transitive = Some(true);
        let error = args.prepare().unwrap().run(&api).await.err().unwrap();
        assert_eq!(error.code, "PROTOCOL_ERROR");
    }
}

#[tokio::test]
async fn dependency_uncertainty_is_actionable_and_future_evidence_is_lossless() {
    use githits_tools::{
        VulnerabilitySyntax::{Cli, Mcp},
        VulnerabilityTextOptions,
    };
    for (scope, status) in [
        ("affected", "affected"),
        ("non_affecting", "non_affecting"),
        ("unknown", "unknown"),
        ("all", "pending_Review"),
    ] {
        let mut first = page(&[], 0, None, false);
        summary(&mut first, 0, &[]);
        first["filters"]["advisory_scope"] = json!(scope);
        let unknown = matches!(scope, "unknown" | "all");
        first["vulnerabilities"]["transitive"] = json!({
            "resolved_version_count":2,"affected_package_count":u64::from(scope=="affected"),
            "affected_finding_count":u64::from(scope=="affected"),"non_affecting_finding_count":u64::from(scope=="non_affecting"),
            "unknown_finding_count":1,"advisories":{"total_count":1,"package_count":1,"truncated":false,
            "by_severity":{"malware":0,"critical":0,"high":1,"medium":0,"low":0,"unrated":0},
            "entries":[{"registry":"npm","name":"dep","version":"1.0.0","osv_id":"GHSA-27r3-jxmh-p828",
            "severity_score":match scope {"unknown"=>Value::Null,"all"=>json!(0.0),_=>json!(7.5)},
            "severity_type":"CVSS_V3","is_malicious":scope=="affected","assessment_status":status,
            "assessment_reasons":if unknown {vec!["future_Reason"]}else if scope=="affected" {vec!["reviewed_fix_disagreement"]}else{vec![]},
            "higher_fixed_versions":[],"fixed_in_versions":[],"summary":"No summary available",
            "matched_affected_version_ranges":if scope=="affected" {vec!["<2"]}else{vec![]}}]}
        });
        let api = Fixture::new([Ok(first)]);
        let mut args = input("npm:fixture", Format::Json);
        args.advisory_scope = Some(scope.into());
        args.include_transitive = Some(true);
        let result = args.prepare().unwrap().run(&api).await.unwrap();
        let occurrence = &result.json()["transitive"]["packages"][0]["occurrences"][0];
        assert!(occurrence.get("severityType").is_none());
        assert_eq!(occurrence["fixVersionsAboveResolved"], json!([]));
        assert!(occurrence.get("fixedIn").is_none());
        assert!(occurrence.get("summary").is_none());
        assert_eq!(
            occurrence.get("isMalicious"),
            (scope == "affected").then_some(&json!(true))
        );
        assert_eq!(
            occurrence.get("severity"),
            (!unknown).then_some(&json!(7.5))
        );
        if unknown {
            assert_eq!(
                occurrence["assessmentStatus"],
                if scope == "unknown" {
                    "UNKNOWN"
                } else {
                    status
                }
            );
            assert_eq!(occurrence["assessmentReasons"], json!(["future_Reason"]));
        } else {
            assert!(occurrence.get("assessmentStatus").is_none());
            if scope == "affected" {
                assert_eq!(
                    occurrence["assessmentReasons"],
                    json!(["reviewed_fix_disagreement"])
                );
                for syntax in [Cli, Mcp] {
                    for width in [40, 80] {
                        let text = result.text(VulnerabilityTextOptions {
                            syntax,
                            width,
                            color: false,
                            verbose: false,
                        });
                        assert_eq!(text.split_whitespace().collect::<Vec<_>>().join(" ").matches("GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.").count(),1,"{text}");
                    }
                }
            } else {
                assert!(occurrence.get("assessmentReasons").is_none());
            }
        }
        for syntax in [Cli, Mcp] {
            let text = result.text(VulnerabilityTextOptions {
                syntax,
                verbose: false,
                color: false,
                width: 80,
            });
            assert!(!text.contains("No summary available"));
            assert_eq!(text.contains("--scope unknown"), !unknown && syntax == Cli);
            assert_eq!(
                text.contains("advisory_scope=\"unknown\""),
                !unknown && syntax == Mcp
            );
            assert_eq!(text.contains("reasons below"), scope == "unknown");
            assert!(!text.contains("future_Reason"));
            if scope == "unknown" {
                assert!(
                    text.split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .contains("Some advisory results could not be determined.")
                );
            }
            if scope == "all" {
                assert!(text.contains("0 non-affecting | 1 unknown"));
            }
            assert!(text.contains(if syntax == Cli {
                "Full dependency advisory report:\ngithits vulns --verbose --json -- 'GHSA-27r3-jxmh-p828'"
            } else {
                "For dependency advisory reports,"
            }));
        }
    }
}

#[tokio::test]
async fn compact_related_validates_the_entire_first_page_before_truncating() {
    let mut duplicates = (0..5)
        .map(|id| row(&format!("related-{id}")))
        .collect::<Vec<_>>();
    duplicates.push(row("related-0"));
    for (entries, total, cursor) in [
        (duplicates, 7, Some("next")),
        (vec![row("one"), row("two")], 1, Some("next")),
        (vec![row("one")], 2, None),
    ] {
        let mut first = page(&[], 0, None, false);
        summary(&mut first, 0, &[]);
        first["vulnerabilities"]["related"] =
            page(&entries, total, cursor, false)["vulnerabilities"]["advisories"].take();
        for format in [Format::Text, Format::Json] {
            let api = Fixture::new([Ok(first.clone())]);
            let error = input("npm:fixture", format)
                .prepare()
                .unwrap()
                .run(&api)
                .await
                .err()
                .unwrap();
            assert_eq!(error.code, "PROTOCOL_ERROR");
        }
    }
}

#[tokio::test]
async fn unknown_dependency_rows_only_promise_reasons_when_present() {
    use githits_tools::{
        VulnerabilitySyntax::{Cli, Mcp},
        VulnerabilityTextOptions,
    };
    for with_reason in [false, true] {
        let mut first = page(&[], 0, None, false);
        summary(&mut first, 0, &[]);
        first["filters"]["advisory_scope"] = json!("unknown");
        let mut entries = vec![json!({
            "registry":"npm","name":"dep","version":"1.0.0","osv_id":"GHSA-one",
            "severity_score":7.5,"assessment_status":"unknown","assessment_reasons":[],
            "matched_affected_version_ranges":[],"higher_fixed_versions":[]
        })];
        if with_reason {
            let mut other = entries[0].clone();
            other["osv_id"] = json!("GHSA-two");
            other["assessment_reasons"] = json!(["lookup_failed"]);
            entries.push(other);
        }
        let count = entries.len();
        first["vulnerabilities"]["transitive"] = json!({
            "resolved_version_count":1,"affected_package_count":0,"affected_finding_count":0,
            "non_affecting_finding_count":0,"unknown_finding_count":count,
            "advisories":{"total_count":count,"package_count":1,"truncated":false,
                "by_severity":{"malware":0,"critical":0,"high":count,"medium":0,"low":0,"unrated":0},
                "entries":entries}
        });
        for syntax in [Cli, Mcp] {
            let api = Fixture::new([Ok(first.clone())]);
            let mut args = input("npm:fixture", Format::Text);
            args.advisory_scope = Some("unknown".into());
            args.include_transitive = Some(true);
            let result = args.prepare().unwrap().run(&api).await.unwrap();
            let text = result.text(VulnerabilityTextOptions {
                syntax,
                verbose: false,
                color: false,
                width: 80,
            });
            assert_eq!(text.contains("reasons below"), with_reason);
            assert_eq!(text.contains("Advisory lookup failed"), with_reason);
            assert_eq!(
                text.matches("This finding could not be evaluated.").count(),
                1
            );
        }
    }
}

#[tokio::test]
async fn upgrade_review_prefills_the_first_verified_version() {
    use githits_tools::{
        VulnerabilitySyntax::{Cli, Mcp},
        VulnerabilityTextOptions,
    };

    for (paths, cli, mcp) in [
        (json!(["3.3.10"]), "'3.3.10'", r#""3.3.10""#),
        (json!(["3.3.10", "4.0.0"]), "'3.3.10'", r#""3.3.10""#),
        (json!([]), "TARGET", r#""TARGET""#),
        (json!(["2.1.0"]), "'2.1.0'", r#""2.1.0""#),
        (json!([r#"3'rc"1"#]), r#"'3'"'"'rc"1'"#, r#""3'rc\"1""#),
    ] {
        let mut regular = page(&[row("affected")], 1, None, false);
        summary(&mut regular, 1, &[]);
        regular["vulnerabilities"]["upgrade_paths"] = paths;
        let api = Fixture::new([Ok(regular)]);
        let report = input("npm:fixture@2.0.0", Format::Text)
            .prepare()
            .unwrap()
            .run(&api)
            .await
            .unwrap();
        for (syntax, action) in [
            (
                Cli,
                format!("githits pkg upgrade-review 'npm:fixture@2.0.0' --to {cli}"),
            ),
            (Mcp, format!("target_version={mcp}")),
        ] {
            let text = report.text(VulnerabilityTextOptions {
                syntax,
                verbose: false,
                color: false,
                width: 50,
            });
            assert!(text.contains(&action), "{text}");
        }
    }
}

#[tokio::test]
async fn compact_text_offers_full_source_reports_with_the_surface_option() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut regular = page(&[row("affected")], 1, None, false);
    summary(&mut regular, 1, &[]);
    regular["vulnerabilities"]["upgrade_paths"] = json!(["3.3.10"]);
    let api = Fixture::new([Ok(regular)]);
    let report = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    for (syntax, option) in [
        (VulnerabilitySyntax::Cli, "--details"),
        (VulnerabilitySyntax::Mcp, "details=true"),
    ] {
        let text = report.text(VulnerabilityTextOptions {
            syntax,
            verbose: false,
            color: false,
            width: 100,
        });
        let lines: Vec<_> = text.lines().collect();
        assert_eq!(
            *lines.last().unwrap(),
            format!("Use {option} for full advisory texts.")
        );
        assert!(
            text.contains("affects this version (1 high).\nVersion 3.3.10 fixes it.\n"),
            "{text}"
        );
    }
}

fn guidance_report() -> Value {
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &["A", "B", "C", "D"]);
    let report = &mut regular["vulnerabilities"];
    report["upgrade_paths"] = json!([]);
    report["bundled"]["groups"][0]["component"] = json!("SQLite");
    report["upgrade_guidance"] = json!({
        "status":"no_verified_replacement","coverage_gaps":[],
        "upstream_releases":[{"component":"SQLite","advisory_ids":["A","B","C"],"fixed_release":"3.10","newest_release":"3.11","checked_at":"2026-12-15T00:00:00Z"}],
        "candidates":[{"status":"partial","version":"2.1","package_check":"non_affecting","coverage_gaps":[],
        "components":[{"component":"SQLite","installed_versions":["1.0"],"candidate_versions":["3.10"],"cleared_advisory_count":3,"remaining_advisory_ids":["D"],"unresolved_advisory_ids":[],"introduced_advisory_ids":["E"],"unresolved_candidate_advisory_ids":[]}]}]
    });
    regular
}

async fn compact_guidance(report: Value) -> String {
    let api = Fixture::new([Ok(report)]);
    let result = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    assert!(
        api.calls.lock().unwrap()[0]
            .fields
            .contains(&VulnerabilityGroup::UpgradeGuidance)
    );
    let text = result.text(githits_tools::VulnerabilityTextOptions {
        syntax: githits_tools::VulnerabilitySyntax::Cli,
        verbose: false,
        color: false,
        width: 40,
    });
    assert!(!text.contains("+1\n"));
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[tokio::test]
async fn package_decisions_deduplicate_across_components_and_preserve_pending_checks() {
    let mut regular = guidance_report();
    let report = &mut regular["vulnerabilities"];
    let mut second = report["bundled"]["groups"][0].clone();
    second["component"] = json!("Other");
    second["platform"] = json!("macOS");
    second["uncertainty_flags"] = json!(["downstream_patch_state"]);
    second["advisory_ids"] = json!(["B", "D"]);
    second["advisory_count"] = json!(2);
    second["component_severity"]["scores"][0]["advisory_ids"] = json!(["B", "D"]);
    report["bundled"]["groups"]
        .as_array_mut()
        .unwrap()
        .push(second);
    report["summary"]["bundled_group_count"] = json!(2);
    let candidates = report["upgrade_guidance"]["candidates"]
        .as_array_mut()
        .unwrap();
    candidates[0]["components"].as_array_mut().unwrap().push(json!({
        "component":"Other","installed_versions":["1.0"],"candidate_versions":["2"],"cleared_advisory_count":1,"remaining_advisory_ids":["D"],
        "unresolved_advisory_ids":[],"introduced_advisory_ids":["E"],"unresolved_candidate_advisory_ids":["A","F"]
    }));
    candidates.push(json!({"status":"checks_in_progress","version":"3","package_check":"unknown","components":[],"coverage_gaps":[]}));
    let text = compact_guidance(regular).await;
    // A copy still undecided in the other component leaves the advisory open.
    assert!(
        text.contains("Upgrade to 2.1 fixes 2 of 4 bundled advisories and adds 1 (outcome unknown for 1 of the 4); 3 is still being checked."),
        "{text}"
    );
    assert!(text.contains("SQLite 1.22.10 (Linux x64): 4 advisories"));
    assert!(text.contains("Other 1.22.10 (macOS): 2 advisories"));
    assert!(text.contains("Vendor patches not checked for Other."));
    assert!(text.contains("IDs: A, B, C, D"));
}

#[tokio::test]
async fn sampled_gaps_qualify_release_counts_and_no_fix_requires_a_shared_boundary() {
    let mut regular = guidance_report();
    let guidance = &mut regular["vulnerabilities"]["upgrade_guidance"];
    guidance["candidates"] = json!([]);
    guidance["coverage_gaps"] = json!([{"check":"release","reason":"future","advisory_id":null,"advisory_count":3,"sample_advisory_ids":["A"],"retry_at":null,"message":"Pending","next_step":"Check again."}]);
    assert!(
        compact_guidance(regular.clone())
            .await
            .contains("Upstream: 3 fixed in 3.10, 1 unknown (incomplete check)")
    );
    let guidance = &mut regular["vulnerabilities"]["upgrade_guidance"];
    guidance["coverage_gaps"] = json!([]);
    guidance["upstream_releases"][0]["fixed_release"] = Value::Null;
    assert!(
        !compact_guidance(regular.clone())
            .await
            .contains("No fix yet")
    );
    regular["vulnerabilities"]["upgrade_guidance"]["upstream_releases"][0]["advisory_ids"] =
        json!(["A", "B", "C", "D"]);
    let text = compact_guidance(regular).await;
    assert!(text.contains("No fix yet: SQLite has none through 3.11"));
    assert!(!text.contains("Upstream:"));
}

#[tokio::test]
async fn verified_conditional_incomplete_and_unknown_verdicts_stay_distinct() {
    let mut regular = guidance_report();
    let candidate = &mut regular["vulnerabilities"]["upgrade_guidance"]["candidates"][0];
    candidate["components"][0]["remaining_advisory_ids"] = json!([]);
    candidate["components"][0]["introduced_advisory_ids"] = json!([]);
    candidate["components"][0]["cleared_advisory_count"] = json!(4);
    candidate["status"] = json!("verified");
    regular["vulnerabilities"]["upgrade_paths"] = json!(["2.1"]);
    let text = compact_guidance(regular.clone()).await;
    assert!(
        text.contains("Upgrade to 2.1 (SQLite 3.10) fixes all 4 bundled advisories (verified)."),
        "{text}"
    );
    // The bundled sentence names the verified version once.
    assert!(!text.contains("Version 2.1"), "{text}");
    assert!(!text.contains("Upstream:"));
    regular["vulnerabilities"]["upgrade_paths"] = json!([]);
    for (status, check, expected) in [
        (
            "conditional_platform",
            "non_affecting",
            "platform requirements apply",
        ),
        ("partial", "affected", "package itself affected"),
        ("partial", "unknown", "package check incomplete"),
        (
            "partial",
            "non_affecting",
            "other checks failed or incomplete",
        ),
        ("unverified", "unknown", "2.1 is unverified"),
        ("future", "unknown", "2.1 has an unknown verdict"),
    ] {
        let candidate = &mut regular["vulnerabilities"]["upgrade_guidance"]["candidates"][0];
        candidate["status"] = json!(status);
        candidate["package_check"] = json!(check);
        let text = compact_guidance(regular.clone()).await;
        assert!(text.contains(expected), "{text}");
        assert!(text.contains("Upstream:"));
    }
}

#[tokio::test]
async fn review_target_prefers_package_paths_then_a_single_helpful_bundled_candidate() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut regular = guidance_report();
    assert!(
        compact_guidance(regular.clone())
            .await
            .contains("--to '2.1'")
    );
    let report = &mut regular["vulnerabilities"];
    report["advisories"] =
        page(&[row("package")], 1, None, false)["vulnerabilities"]["advisories"].clone();
    report["summary"]["regular_affected_vulnerability_count"] = json!(1);
    let first = report["upgrade_guidance"]["candidates"][0].clone();
    let mut another = first.clone();
    another["version"] = json!("2.2");
    let mut blocked = first.clone();
    blocked["package_check"] = json!("affected");
    for (candidates, paths, cli, mcp) in [
        (
            json!([first]),
            json!([]),
            "--to '2.1'",
            "target_version=\"2.1\"",
        ),
        (
            json!([first, another]),
            json!([]),
            "--to TARGET",
            "target_version=\"TARGET\"",
        ),
        (
            json!([blocked]),
            json!([]),
            "--to TARGET",
            "target_version=\"TARGET\"",
        ),
        (
            json!([first]),
            json!(["3"]),
            "--to '3'",
            "target_version=\"3\"",
        ),
    ] {
        let mut data = regular.clone();
        data["vulnerabilities"]["upgrade_guidance"]["candidates"] = candidates;
        data["vulnerabilities"]["upgrade_paths"] = paths.clone();
        let outcome = input("npm:fixture@2.0.0", Format::Text)
            .prepare()
            .unwrap()
            .run(&Fixture::new([Ok(data)]))
            .await
            .unwrap();
        for (syntax, expected) in [
            (VulnerabilitySyntax::Cli, cli),
            (VulnerabilitySyntax::Mcp, mcp),
        ] {
            let text = outcome.text(VulnerabilityTextOptions {
                syntax,
                verbose: false,
                color: false,
                width: 80,
            });
            assert!(text.contains(expected), "{text}");
        }
        if paths == json!([]) {
            assert!(outcome.json().get("upgradePaths").is_none());
        }
    }
}

#[tokio::test]
async fn verbose_guidance_distinguishes_unchecked_ids_and_pending_packages() {
    let mut regular = guidance_report();
    let guidance = &mut regular["vulnerabilities"]["upgrade_guidance"];
    guidance["status"] = json!("checks_in_progress");
    guidance["candidates"] = json!([]);
    let render = async |data: Value| {
        let outcome = input("npm:fixture@2.0.0", Format::Text)
            .prepare()
            .unwrap()
            .run(&Fixture::new([Ok(data)]))
            .await
            .unwrap();
        outcome.text(githits_tools::VulnerabilityTextOptions {
            syntax: githits_tools::VulnerabilitySyntax::Cli,
            verbose: true,
            color: false,
            width: 80,
        })
    };
    let text = render(regular.clone()).await;
    assert!(text.contains("No release result: D"));
    assert!(text.contains("GitHits has not finished checking newer package releases"));
    let guidance = &mut regular["vulnerabilities"]["upgrade_guidance"];
    guidance["coverage_gaps"] = json!([{"check":"release","reason":"unavailable","advisory_id":"A","advisory_count":null,"sample_advisory_ids":null,"retry_at":null,"message":"Tags unavailable.","next_step":"Retry."}]);
    guidance["upstream_releases"] = json!([]);
    let text = render(regular.clone()).await;
    assert!(text.contains("No release result: B, C, D"), "{text}");
    assert!(text.contains("Not determined: A. Tags unavailable. Retry."));
    let release = |ids: Vec<&str>| json!({"component":"SQLite","advisory_ids":ids,"fixed_release":"3.10","newest_release":"3.11","checked_at":"2026-12-15T00:00:00Z"});
    regular["vulnerabilities"]["upgrade_guidance"]["upstream_releases"] =
        json!([release(vec!["A"]), release(vec!["B", "C"])]);
    let text = render(regular.clone()).await;
    assert!(text.contains("Fixed in 3.10: A, B, C"));
    assert!(text.contains("Incomplete check: A. Tags unavailable. Retry."));
    // The hint follows the releases, before a check about no listed component.
    regular["vulnerabilities"]["upgrade_guidance"]["coverage_gaps"][0]["advisory_id"] =
        json!("OTHER");
    let text = render(regular.clone()).await;
    let hint = text.find("    An upstream fix helps only once").unwrap();
    assert!(
        text.find("Fixed in 3.10: A, B, C").unwrap() < hint,
        "{text}"
    );
    assert!(
        hint < text.find("Incomplete check: OTHER.").unwrap(),
        "{text}"
    );
    // The opening already says that there is no newer release.
    regular["vulnerabilities"]["upgrade_guidance"]["status"] = json!("no_newer_stable_release");
    let text = render(regular).await;
    assert!(text.contains("Fixed in 3.10: A, B, C"), "{text}");
    assert!(!text.contains("An upstream fix helps only once"), "{text}");
}

#[tokio::test]
async fn upstream_fix_hint_stays_for_a_library_that_no_upgrade_was_compared_with() {
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &["CVE-liba", "CVE-libb"]);
    let report = &mut regular["vulnerabilities"];
    report["upgrade_paths"] = json!([]);
    let first = report["bundled"]["groups"][0].clone();
    let group = |component: &str, platform: &str, profile: &str, score: f64| {
        let ids = [format!("CVE-{component}")];
        let mut own = first.clone();
        own["component"] = json!(component);
        own["platform"] = json!(platform);
        own["advisory_count"] = json!(1);
        own["advisory_ids"] = json!(ids);
        own["component_severity"] = json!({"highest_score":score,"scores":[
            {"band":"medium","score":score,"score_type":"CVSS_V3","advisory_ids":ids}
        ]});
        own["replacement_check"] = json!({
            "verified_versions":[],"verified_profiles":[],"unverified_profiles":[profile],"message":null
        });
        own
    };
    // Only x86-64 was compared, so liba has no upgrade row.
    report["summary"]["bundled_group_count"] = json!(2);
    report["bundled"]["groups"] = json!([
        group("liba", "manylinux_2_28_aarch64", "linux-arm64", 6.0),
        group("libb", "manylinux_2_28_x86_64", "linux-x64", 5.0),
    ]);
    let release = |component: &str| {
        json!({
            "component":component,"advisory_ids":[format!("CVE-{component}")],"fixed_release":"1.2",
            "newest_release":"1.3","checked_at":"2026-12-15T00:00:00Z"
        })
    };
    report["upgrade_guidance"] = json!({
        "status":"no_verified_replacement","coverage_gaps":[],
        "upstream_releases":[release("liba"), release("libb")],
        "candidates":[{
            "status":"partial","version":"9.0","package_check":"non_affecting","coverage_gaps":[],
            "components":[{
                "component":"libb","installed_versions":["1"],"candidate_versions":["1.2"],
                "cleared_advisory_count":1,"remaining_advisory_ids":[],"unresolved_advisory_ids":[],
                "introduced_advisory_ids":["CVE-new"],"unresolved_candidate_advisory_ids":[]
            }]
        }]
    });
    let outcome = input("pypi:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(regular)]))
        .await
        .unwrap();
    let text = outcome.text(githits_tools::VulnerabilityTextOptions {
        syntax: githits_tools::VulnerabilitySyntax::Cli,
        verbose: true,
        color: false,
        width: 200,
    });
    let hint = "    An upstream fix helps only once this package ships a build that includes it.";
    let lines: Vec<_> = text.lines().collect();
    let hints: Vec<_> = (0..lines.len()).filter(|at| lines[*at] == hint).collect();
    let [at] = hints[..] else { panic!("{text}") };
    assert_eq!(lines[at - 1], "    Fixed in 1.2: CVE-liba", "{text}");
    assert!(lines[at + 1].starts_with("  libb "), "{text}");
    let upgrades = lines.iter().filter(|line| line.starts_with("    Upgrade"));
    assert_eq!(upgrades.count(), 1, "{text}");
}

#[tokio::test]
async fn guidance_json_retains_unfamiliar_status_spelling() {
    let mut regular = guidance_report();
    let guidance = &mut regular["vulnerabilities"]["upgrade_guidance"];
    guidance["status"] = json!("future_Status");
    guidance["candidates"][0]["status"] = json!("newVerdict");
    guidance["candidates"][0]["package_check"] = json!("other_check");
    let report = input("npm:fixture@2.0.0", Format::Json)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(regular)]))
        .await
        .unwrap()
        .json();
    let projected = &report["bundledUpgradeGuidance"];
    assert_eq!(projected["status"], "future_Status");
    assert_eq!(projected["candidates"][0]["status"], "newVerdict");
    assert_eq!(projected["candidates"][0]["packageCheck"], "other_check");
}

#[tokio::test]
async fn single_report_keeps_a_publication_url_without_an_original_id() {
    let mut finding = row("GHSA-x");
    finding["advisory_publications"] = json!([
        {"advisory_id":"","source":"github_project","advisory_url":"https://example.test/project"}
    ]);
    let mut regular = page(&[finding], 1, None, false);
    summary(&mut regular, 1, &[]);
    let api = Fixture::new([Ok(regular)]);
    let data = input("npm:fixture@2", Format::Json)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .json();
    assert_eq!(
        data["advisories"][0]["advisoryUrl"],
        "https://example.test/project"
    );
}

#[tokio::test]
async fn cli_offers_a_direct_report_without_publications() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut regular = page(&[row("GHSA-direct")], 1, None, false);
    summary(&mut regular, 1, &[]);
    let api = Fixture::new([Ok(regular)]);
    let mut args = input("npm:fixture@2.0.0", Format::Text);
    args.verbose = Some(true);
    let report = args.prepare().unwrap().run(&api).await.unwrap();
    let options = VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: true,
        color: false,
        width: 80,
    };
    assert!(
        report
            .text(options)
            .contains("Use --details for full advisory texts.")
    );
    assert!(
        !report
            .text(VulnerabilityTextOptions {
                syntax: VulnerabilitySyntax::Mcp,
                ..options
            })
            .contains("githits vulns")
    );
}

#[tokio::test]
async fn related_only_reports_offer_the_cli_action_and_keep_verbose_fix_commits() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &[]);
    regular["package"] = json!({"registry":"vcpkg","name":"curl","version":"8.19.0#0"});
    let mut related = row("CVE-related");
    related["advisory_publications"] = json!([{"advisory_id":"CVE-related","source":"osv","advisory_url":"https://example.test/related"}]);
    let source = "b".repeat(40);
    let fix = "c".repeat(40);
    related["verified_source_fix"] =
        json!({"version":"8.20.0#0","candidate_source_sha":source,"fix_sha":fix});
    regular["vulnerabilities"]["related"] =
        page(&[related], 1, None, false)["vulnerabilities"]["advisories"].take();
    let mut scoped = regular.clone();
    scoped["filters"]["min_severity"] = json!("high");
    scoped["vulnerabilities"]["summary"]["assessment_status"] = json!("non_affecting");
    scoped["vulnerabilities"]["summary"]["current_version_affected"] = json!(false);
    let mut args = input("vcpkg:curl@8.19.0#0", Format::Text);
    args.min_severity = Some("high".into());
    let outcome = args
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(scoped)]))
        .await
        .unwrap();
    let text = outcome.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        width: 80,
        color: false,
        verbose: false,
    });
    assert!(
        text.contains("No affected finding matches the severity filter."),
        "{text}"
    );
    for verbose in [false, true] {
        for syntax in [VulnerabilitySyntax::Cli, VulnerabilitySyntax::Mcp] {
            let api = Fixture::new([Ok(regular.clone())]);
            let mut args = input("vcpkg:curl@8.19.0#0", Format::Text);
            args.verbose = Some(verbose);
            let report = args.prepare().unwrap().run(&api).await.unwrap();
            let text = report.text(VulnerabilityTextOptions {
                syntax,
                verbose,
                color: false,
                width: 80,
            });
            if syntax == VulnerabilitySyntax::Cli {
                assert!(text.contains("Use --details for full advisory texts."));
            } else {
                assert!(text.contains("Use details=true for full advisory texts."));
                assert!(!text.contains("githits vulns"));
            }
            assert!(text.contains("Upstream fix verified in vcpkg source: 8.20.0#0"));
            assert_eq!(
                text.contains(&format!(
                    "    source SHA   {source}\n    fix SHA      {fix}"
                )),
                verbose
            );
            let proof = &report.json()["related"]["advisories"][0]["verifiedSourceFix"];
            assert_eq!(
                *proof,
                if verbose {
                    json!({"version":"8.20.0#0","candidateSourceSha":source,"fixSha":fix})
                } else {
                    json!({"version":"8.20.0#0"})
                }
            );
        }
    }
}

#[tokio::test]
async fn package_and_related_links_prefer_originals_and_share_numbered_references() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut finding = row("GHSA-x");
    finding["assessment_complete"] = json!(false);
    finding["advisory_publications"] = json!([
        {"advisory_id":"CVE-x","source":"osv","advisory_url":"https://example.test/alias"},
        {"advisory_id":"GHSA-x","source":"osv","advisory_url":"https://example.test/project"},
        {"advisory_id":"GHSA-x","source":"github_project","advisory_url":"https://example.test/project"},
        {"advisory_id":"GHSA-x","source":"github_project","advisory_url":"file:///unsafe"}
    ]);
    finding["evidence"] = json!({"truncated":true,"entries":[{"kind":"repository_commit","relationship":"package","advisory_id":"CVE-x","source":"osv","assessment_status":"affected","complete":false,"reasons":["standalone_npm_root_verified"],"commit_sha":"0123456789abcdef","proof_kind":"release","checked_at":"2026-01-10","evaluated_at":"2026-01-09","source_stale":false,"source_content_changed":true}]});
    let mut regular = page(&[finding.clone()], 1, None, false);
    summary(&mut regular, 1, &[]);
    finding["osv_id"] = json!("related");
    regular["vulnerabilities"]["related"] =
        page(&[finding], 1, None, false)["vulnerabilities"]["advisories"].take();
    for syntax in [VulnerabilitySyntax::Cli, VulnerabilitySyntax::Mcp] {
        for verbose in [false, true] {
            let api = Fixture::new([Ok(regular.clone())]);
            let mut args = input("npm:fixture@2", Format::Text);
            args.verbose = Some(verbose);
            let report = args.prepare().unwrap().run(&api).await.unwrap();
            let text = report.text(VulnerabilityTextOptions {
                syntax,
                verbose,
                color: false,
                width: 80,
            });
            assert!(!text.contains("githits vulns"));
            assert!(text.contains("related [1,2]"));
            assert!(!text.contains("file:///"));
            assert!(text.contains(if syntax == VulnerabilitySyntax::Cli {
                "--details"
            } else {
                "details=true"
            }));
            let data = report.json();
            let first = &data["advisories"][0];
            if verbose {
                assert!(text.contains("GHSA-x [1,2]"));
                assert!(text.contains("Repository: @0123456789ab (release)"));
                assert!(text.contains("Checked: 2026-01-10; source current."));
                assert!(text.contains("Some advisory results could not be determined."));
                assert!(text.contains("Source content changed"));
                assert_eq!(text.matches("https://example.test/project").count(), 1);
                assert_eq!(first["assessmentComplete"], false);
                assert_eq!(first["evidenceTruncated"], true);
                assert_eq!(first["evidence"][0]["commitSha"], "0123456789abcdef");
                assert_eq!(first["advisoryPublications"][0]["originalId"], "CVE-x");
            } else {
                assert!(text.contains("GitHub  https://example.test/project"));
                assert_eq!(first["sourcePublisher"], "GITHUB_PROJECT");
                assert_eq!(data["related"]["advisories"][0]["sourceId"], "CVE-x");
                assert!(first.get("evidence").is_none());
            }
        }
    }
}

#[tokio::test]
async fn packagist_publications_have_a_readable_name_and_an_uppercase_code() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    const URL: &str = "https://packagist.org/security-advisories/PKSA-x";
    let mut finding = row("GHSA-x");
    finding["advisory_publications"] =
        json!([{"advisory_id":"PKSA-x","source":"packagist","advisory_url":URL}]);
    let mut regular = page(&[finding], 1, None, false);
    summary(&mut regular, 1, &[]);
    for (verbose, label) in [(false, "Packagist"), (true, "[1] Packagist: ")] {
        let mut args = input("packagist:vendor/fixture@2", Format::Text);
        args.verbose = Some(verbose);
        let report = args
            .prepare()
            .unwrap()
            .run(&Fixture::new([Ok(regular.clone())]))
            .await
            .unwrap();
        let text = report.text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose,
            color: false,
            width: 120,
        });
        let line = text.lines().find(|line| line.contains(URL)).unwrap();
        assert!(line.contains(label), "{text}");
        let data = report.json();
        let first = &data["advisories"][0];
        let cited = if verbose {
            &first["advisoryPublications"][0]
        } else {
            first
        };
        assert_eq!(cited["sourcePublisher"], "PACKAGIST");
    }
}

#[tokio::test]
async fn details_keep_current_osv_source_separate_from_package_assessment() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut regular = page(&[row("GHSA-x")], 1, None, false);
    summary(&mut regular, 1, &[]);
    regular["vulnerabilities"]["related"] =
        page(&[row("related")], 1, None, false)["vulnerabilities"]["advisories"].take();
    let source = json!({"requested_id":"GHSA-x","advisory":{
        "osv_id":"GHSA-x","summary":"current","details":"first\r  second\u{001b}[31m","source_url":"https://example.test/source","aliases":[],"affected":[],"published_at":null,"modified_at":"2026-01-01","withdrawn_at":null,
        "source_metadata":{"schema_version":"1.9","related_ids":[],"upstream_ids":[],"credits":[]},
        "content_safety":{"filtered":false,"modifications":[]},"severity":[],"references":[{"type":"WEB","url":null}]
    },"affected_packages":null,"diagnostics":[]});
    let missing =
        json!({"requested_id":"related","advisory":null,"affected_packages":null,"diagnostics":[]});
    let api = Fixture::new([Ok(regular), Ok(source), Ok(missing)]);
    let mut args = input("npm:fixture@2", Format::Json);
    args.details = Some(true);
    let report = args.prepare().unwrap().run(&api).await.unwrap();
    let data = report.json();
    assert_eq!(data["sourceDetails"][0]["source"]["schemaVersion"], "1.9");
    assert_eq!(
        data["related"]["sourceDetails"][0],
        json!({"advisoryId":"related","source":null})
    );
    assert_eq!(data["advisories"][0]["summary"], "Finding summary");
    let text = report.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Mcp,
        verbose: false,
        color: false,
        width: 40,
    });
    assert!(text.contains("  first\n    second"));
    assert!(text.contains("Current source record unavailable."));
    assert!(!text.contains('\u{1b}'));
    assert!(!text.contains("details=true"));
}

/// The OSV record of the same ID can state another severity than the CVE List
/// record that the finding rests on.
#[tokio::test]
async fn details_show_the_cve_list_record_of_a_finding_that_cites_only_it() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let cited = |sources: &[&str]| {
        sources
            .iter()
            .map(|source| {
                json!({"advisory_id":"CVE-x","original_id":"CVE-x","source":source,
                    "advisory_url":format!("https://{source}.example.test/CVE-x")})
            })
            .collect::<Value>()
    };
    let source = |state: &str| {
        let publication = |publisher: &str, representative: bool, score: &str| {
            json!({"original_id":"CVE-x","source_publisher":publisher,
                "url":format!("https://{publisher}.example.test/CVE-x"),"state":state,
                "representative":representative,
                "severity":[{"type":"CVSS_V3","score":score,"source":null,"provider":"ADP"}],
                "references":[{"type":"WEB","url":"https://example.test/fix"}],"affected":[],
                "severity_truncated":true,"references_truncated":true,"affected_truncated":false})
        };
        json!({"requested_id":"CVE-x","advisory":{
            "osv_id":"CVE-x","summary":null,"details":"OSV text","source_url":"https://osv.example.test/CVE-x","aliases":[],"affected":[],"published_at":null,"modified_at":"2026-01-01","withdrawn_at":null,
            "source_metadata":{"schema_version":"1.9","related_ids":[],"upstream_ids":[],"credits":[]},
            "content_safety":{"filtered":false,"modifications":[]},"severity":[{"type":"CVSS_V3","score":"osv-vector","source":null}],"references":[]
        },"advisory_result":{"status":"found","advisory":{
            "id":"CVE-x","aliases":["GHSA-x"],"aliases_truncated":true,"summary":"CVE List text","details":"CVE List text","details_truncated":true,"published_at":"2026-02-01","modified_at":"2026-02-02",
            "advisory_publications":{"entries":[publication("osv",false,"osv-vector"),publication("cve_list",true,"cve-vector")],"truncated":false}
        }},"affected_packages":null,"diagnostics":[]})
    };
    let read_format = async |bundled: bool, sources: &[&str], state: &str, format: Format| {
        let mut finding = row("CVE-x");
        let mut responses = Vec::new();
        if bundled {
            // Only the matches of a bundled advisory name its sources.
            finding
                .as_object_mut()
                .unwrap()
                .remove("advisory_publications");
            let mut first = page(&[], 0, None, false);
            summary(&mut first, 0, &["CVE-x"]);
            first["vulnerabilities"]["bundled"]["advisories"]["entries"][0]["advisory_publications"] =
                cited(sources);
            responses.push(Ok(first));
            if matches!(format, Format::Json) {
                responses.push(Ok(page(&[finding], 1, None, true)));
            }
        } else {
            finding["advisory_publications"] = cited(sources);
            let mut first = page(&[finding], 1, None, false);
            summary(&mut first, 1, &[]);
            responses.push(Ok(first));
        }
        responses.push(Ok(source(state)));
        let api = Fixture::new(responses);
        let mut args = input("npm:fixture@2", format);
        args.details = Some(true);
        let report = args.prepare().unwrap().run(&api).await.unwrap();
        let key = if bundled {
            "bundledSourceDetails"
        } else {
            "sourceDetails"
        };
        let text = report.text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Mcp,
            verbose: false,
            color: false,
            width: 80,
        });
        (report.json()[key][0]["source"].clone(), text)
    };
    let read = async |bundled: bool, sources: &[&str], state: &str| {
        let (record, _) = read_format(bundled, sources, state, Format::Json).await;
        let (_, text) = read_format(bundled, sources, state, Format::Text).await;
        (record, text)
    };
    let unavailable = json!([
        "schemaVersion",
        "relatedIds",
        "upstreamIds",
        "credits",
        "contentSafety"
    ]);
    for bundled in [false, true] {
        let (record, text) = read(bundled, &["cve_list"], "active").await;
        assert_eq!(record["sourceUrl"], "https://cve_list.example.test/CVE-x");
        assert_eq!(record["severity"][0]["score"], "cve-vector");
        assert_eq!(record["modifiedAt"], "2026-02-02");
        assert_eq!(record["summary"], Value::Null);
        for part in ["aliases", "details", "severity", "references"] {
            assert_eq!(record[format!("{part}Truncated")], true, "{part}");
        }
        // The API does not send these, so an empty value would be a claim.
        for key in ["credits", "schemaVersion", "contentSafety", "state"] {
            assert!(record.get(key).is_none(), "{key}");
        }
        assert_eq!(record["unavailableFields"], unavailable);
        assert!(text.contains("Source severity CVSS_V3: cve-vector"));
        assert_eq!(text.matches("CVE List text").count(), 1);
        assert!(text.contains("The text continues in the source record."));
        assert!(text.contains("The source record has more references."));
        assert!(text.contains("The source record has more severity entries."));
        assert!(text.contains("The advisory has more aliases."));
        assert_eq!(
            text.matches("not available for CVE List records.").count(),
            1
        );
        assert!(!text.contains("osv-vector"));
        for sources in [&["cve_list", "osv"][..], &["osv"], &[]] {
            let (record, text) = read(bundled, sources, "active").await;
            assert_eq!(record["sourceUrl"], "https://osv.example.test/CVE-x");
            assert_eq!(record["schemaVersion"], "1.9");
            assert!(!text.contains("cve-vector"));
            assert!(!text.contains("CVE List records"));
            assert!(record.get("unavailableFields").is_none());
        }
        let (record, text) = read(bundled, &["cve_list"], "rejected").await;
        assert_eq!(record["state"], "REJECTED");
        assert!(text.contains("[REJECTED]"));
    }

    // The combined text is that of the representative record, so it is not
    // shown as the text of a CVE List record that is not representative.
    let mut finding = row("CVE-x");
    finding["advisory_publications"] = cited(&["cve_list"]);
    let mut first = page(&[finding], 1, None, false);
    summary(&mut first, 1, &[]);
    let mut response = source("active");
    let entries = &mut response["advisory_result"]["advisory"]["advisory_publications"]["entries"];
    entries[0]["representative"] = json!(true);
    entries[1]["representative"] = json!(false);
    let mut args = input("npm:fixture@2", Format::Json);
    args.details = Some(true);
    let api = Fixture::new([Ok(first), Ok(response)]);
    let report = args.prepare().unwrap().run(&api).await.unwrap();
    assert_eq!(
        report.json()["sourceDetails"][0],
        json!({"advisoryId":"CVE-x","source":null})
    );

    // Package, bundled and related findings can share an ID and cite different
    // records. All come from the one response that the fixture has for the ID.
    let shared = async |findings: [Option<&[&str]>; 3], format: Format| {
        let json = matches!(format, Format::Json);
        let [package, bundled, related] = findings;
        let own = |sources: &[&str]| {
            let mut finding = row("CVE-x");
            finding["advisory_publications"] = cited(sources);
            finding
        };
        let direct: Vec<_> = package.map(own).into_iter().collect();
        let count = direct.len() as u64;
        let mut first = page(&direct, count, None, false);
        summary(&mut first, count, bundled.map_or(&[][..], |_| &["CVE-x"]));
        if let Some(sources) = bundled {
            first["vulnerabilities"]["bundled"]["advisories"]["entries"][0]["advisory_publications"] =
                cited(sources);
        }
        if let Some(sources) = related {
            first["vulnerabilities"]["related"] =
                page(&[own(sources)], 1, None, false)["vulnerabilities"]["advisories"].take();
        }
        let mut responses = vec![Ok(first)];
        if json && bundled.is_some() {
            responses.push(Ok(page(&[row("CVE-x")], 1, None, true)));
        }
        responses.push(Ok(source("active")));
        let mut args = input("npm:fixture@2", format);
        args.details = Some(true);
        let fixture = Fixture::new(responses);
        let report = args.prepare().unwrap().run(&fixture).await.unwrap();
        assert!(fixture.responses.lock().unwrap().is_empty());
        let data = report.json();
        let text = report.text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Mcp,
            verbose: false,
            color: false,
            width: 80,
        });
        let sections: Vec<_> = text.split("Current advisory reports").skip(1).collect();
        assert_eq!(sections.len(), findings.iter().flatten().count());
        [
            (&data["sourceDetails"], "affects this version"),
            (&data["bundledSourceDetails"], "Affects bundled components"),
            (&data["related"]["sourceDetails"], "Related; package"),
        ]
        .into_iter()
        .zip(findings)
        .filter(|(_, finding)| finding.is_some())
        .map(|((rows, label), _)| {
            if json {
                return rows[0]["source"]["severity"][0]["score"].clone();
            }
            let section = sections.iter().find(|s| s.contains(label)).unwrap();
            let line = section
                .lines()
                .find_map(|line| line.trim().strip_prefix("Source severity CVSS_V3: "));
            json!(line.unwrap())
        })
        .collect::<Vec<_>>()
    };
    let cve = Some(&["cve_list"][..]);
    let both = Some(&["cve_list", "osv"][..]);
    for format in [Format::Json, Format::Text] {
        for (findings, expected) in [
            ([cve, both, None], ["cve-vector", "osv-vector"]),
            ([both, cve, None], ["osv-vector", "cve-vector"]),
            ([cve, None, both], ["cve-vector", "osv-vector"]),
            ([both, None, cve], ["osv-vector", "cve-vector"]),
            ([None, cve, both], ["cve-vector", "osv-vector"]),
            ([None, both, cve], ["osv-vector", "cve-vector"]),
        ] {
            assert_eq!(shared(findings, format).await, expected, "{findings:?}");
        }
    }

    // One section with both kinds says once what CVE List records lack.
    let named = |value: Value, id: &str| -> Value {
        serde_json::from_str(&value.to_string().replace("CVE-x", id)).unwrap()
    };
    let mixed = [
        ("CVE-a", &["osv"][..]),
        ("CVE-b", &["cve_list"]),
        ("CVE-c", &["cve_list"]),
    ];
    for format in [Format::Json, Format::Text] {
        let findings = mixed.map(|(id, sources)| {
            let mut finding = row(id);
            finding["advisory_publications"] = named(cited(sources), id);
            finding
        });
        let mut first = page(&findings, 3, None, false);
        summary(&mut first, 3, &[]);
        let mut responses = vec![Ok(first)];
        responses.extend(mixed.map(|(id, _)| Ok(named(source("active"), id))));
        let mut args = input("npm:fixture@2", format);
        args.details = Some(true);
        let api = Fixture::new(responses);
        let report = args.prepare().unwrap().run(&api).await.unwrap();
        let data = report.json();
        let records = data["sourceDetails"].as_array().unwrap();
        assert_eq!(records.len(), 3);
        assert_eq!(records[0]["source"]["schemaVersion"], "1.9");
        assert!(records[0]["source"].get("unavailableFields").is_none());
        for record in &records[1..] {
            assert_eq!(record["source"]["unavailableFields"], unavailable);
        }
        let text = report.text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Mcp,
            verbose: false,
            color: false,
            width: 400,
        });
        assert_eq!(text.matches("cve-vector").count(), 2);
        assert_eq!(text.matches("osv-vector").count(), 1);
        assert_eq!(
            text.matches(
                "Related and upstream IDs and credits are not available for CVE List records."
            )
            .count(),
            1
        );
        // JSON keeps the schema version, which says nothing to a reader.
        assert!(!text.contains("schema"));
    }
}

/// OSV can have a CVE but not the GHSA that the finding rests on. The API then
/// serves the CVE as `advisory` and keeps the GHSA in the combined advisory.
#[tokio::test]
async fn details_show_the_original_of_a_finding_when_osv_only_has_an_alias() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    const ID: &str = "GHSA-jj4m-pcr9-qjrm";
    const ALIAS: &str = "CVE-2026-133749";
    const URL: &str = "https://github.com/symfony/symfony/security/advisories/GHSA-jj4m-pcr9-qjrm";
    let publication = |id: &str, publisher: &str, url: &str, representative: bool| {
        json!({"original_id":id,"source_publisher":publisher,"url":url,"state":"active",
            "representative":representative,
            "severity":[{"type":"CVSS_V4","score":format!("{publisher}-vector"),"source":null,"provider":null}],
            "references":[{"type":"ADVISORY","url":URL}],"affected":[],
            "severity_truncated":false,"references_truncated":false,"affected_truncated":false})
    };
    let served = json!({"requested_id":ID,
        "advisory":{
            "osv_id":ALIAS,"summary":"Alias summary","details":"Alias text","source_url":"https://osv.dev/vulnerability/CVE-2026-133749","aliases":[ID],"affected":[],
            "published_at":"2026-11-25T10:00:00Z","modified_at":"2026-11-26T10:00:00Z","withdrawn_at":null,
            "source_metadata":{"schema_version":"1.9.3","related_ids":[],"upstream_ids":[],"credits":[]},
            "content_safety":{"filtered":false,"modifications":[]},"severity":[],"references":[]
        },
        "advisory_result":{"status":"found","advisory":{
            "id":ID,"aliases":[ALIAS],"aliases_truncated":false,
            "summary":"Programmatic Logins With Guard Skip the checkPostAuth() Method of User Checkers",
            "details":"### Description\n\nProject text","details_truncated":false,
            "published_at":"2026-11-25T09:36:07Z","modified_at":"2026-11-25T09:36:07Z",
            "advisory_publications":{"entries":[
                publication(ID, "github_project", URL, true),
                publication(ALIAS, "cve_list", "https://www.cve.org/CVERecord?id=CVE-2026-133749", false),
                publication(ALIAS, "osv", "https://nvd.nist.gov/vuln/detail/CVE-2026-133749", false)
            ],"truncated":false}
        }},
        "affected_packages":null,"diagnostics":[]});
    let read = async |served: &Value| {
        let mut first = page(&[row(ID)], 1, None, false);
        summary(&mut first, 1, &[]);
        let mut args = input("npm:fixture@2", Format::Json);
        args.details = Some(true);
        let report = args
            .prepare()
            .unwrap()
            .run(&Fixture::new([Ok(first), Ok(served.clone())]))
            .await
            .unwrap();
        assert!(!report.source_failed());
        let text = report.text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose: false,
            color: false,
            width: 400,
        });
        assert!(!text.contains("Alias text"));
        (report.json()["sourceDetails"][0]["source"].clone(), text)
    };

    let (source, text) = read(&served).await;
    assert_eq!(source["osvId"], ID);
    assert_eq!(source["sourceUrl"], URL);
    assert_eq!(source["details"], "### Description\n\nProject text");
    assert_eq!(source["severity"][0]["score"], "github_project-vector");
    assert_eq!(source["modifiedAt"], "2026-11-25T09:36:07Z");
    // The API does not send these, so an empty value would be a claim.
    assert!(source.get("credits").is_none());
    assert_eq!(source["unavailableFields"].as_array().unwrap().len(), 5);
    assert!(text.contains("  Project text"));
    let note = "Related and upstream IDs and credits are not available for";
    assert!(text.contains(&format!("{note} GitHub project records.")));

    // One note names every publisher of the section.
    const CVE: &str = "CVE-2026-1";
    let mut cited = row(CVE);
    cited["advisory_publications"] = json!([{"advisory_id":CVE,"original_id":CVE,"source":"cve_list","advisory_url":"https://www.cve.org/CVERecord?id=CVE-2026-1"}]);
    let mut first = page(&[row(ID), cited], 2, None, false);
    summary(&mut first, 2, &[]);
    let mut listed = served.clone();
    listed["requested_id"] = json!(CVE);
    listed["advisory"] = Value::Null;
    listed["advisory_result"]["advisory"]["advisory_publications"]["entries"] =
        json!([publication(
            CVE,
            "cve_list",
            "https://www.cve.org/CVERecord?id=CVE-2026-1",
            true
        )]);
    let mut args = input("npm:fixture@2", Format::Text);
    args.details = Some(true);
    let api = Fixture::new([Ok(first), Ok(listed), Ok(served.clone())]);
    let report = args.prepare().unwrap().run(&api).await.unwrap();
    let text = report.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: false,
        color: false,
        width: 400,
    });
    assert_eq!(text.matches(note).count(), 1);
    assert!(text.contains(&format!("{note} CVE List and GitHub project records.")));

    // The same when OSV has neither ID.
    let mut without_osv = served.clone();
    without_osv["advisory"] = Value::Null;
    without_osv["diagnostics"] = json!([{"section":"advisory","code":"NOT_FOUND","message":"missing","retryable":false,"candidate_ids":null,"candidate_ids_truncated":null,"path":null}]);
    assert_eq!(read(&without_osv).await.0["sourceUrl"], URL);

    // If the OSV read failed, the finding can still rest on the OSV record.
    without_osv["diagnostics"][0]["code"] = json!("TIMEOUT");
    without_osv["diagnostics"][0]["retryable"] = json!(true);
    let mut first = page(&[row(ID)], 1, None, false);
    summary(&mut first, 1, &[]);
    let mut args = input("npm:fixture@2", Format::Json);
    args.details = Some(true);
    let api = Fixture::new([Ok(first), Ok(without_osv)]);
    let report = args.prepare().unwrap().run(&api).await.unwrap();
    assert!(report.source_failed());
    let record = &report.json()["sourceDetails"][0];
    assert!(record["source"].is_null());
    assert_eq!(record["error"]["code"], "TIMEOUT");
    assert_eq!(record["error"]["retryable"], true);

    // The combined text is that of the representative record. If this is an
    // alias, the response has no text of the finding's own record.
    let mut alias_text = served;
    let entries =
        &mut alias_text["advisory_result"]["advisory"]["advisory_publications"]["entries"];
    entries[0]["representative"] = json!(false);
    entries[1]["representative"] = json!(true);
    let (source, text) = read(&alias_text).await;
    assert!(source.is_null());
    assert!(text.contains("Current source record unavailable."));
}

#[tokio::test]
async fn one_unreadable_record_keeps_the_report_and_the_other_records() {
    let mut first = page(&[row("GHSA-x"), row("GHSA-y")], 2, None, false);
    summary(&mut first, 2, &[]);
    let readable = json!({"requested_id":"GHSA-y","advisory":{
        "osv_id":"GHSA-y","summary":null,"details":"Readable","source_url":"https://example.test/y","aliases":[],"affected":[],"published_at":null,"modified_at":"2026-01-01","withdrawn_at":null,
        "source_metadata":{"schema_version":"1.9","related_ids":[],"upstream_ids":[],"credits":[]},
        "content_safety":{"filtered":false,"modifications":[]},"severity":[],"references":[]
    },"affected_packages":null,"diagnostics":[]});
    let mut args = input("npm:fixture@2", Format::Json);
    args.details = Some(true);
    let api = Fixture::new([Ok(first), Err(ApiError::MalformedResponse), Ok(readable)]);
    let report = args.prepare().unwrap().run(&api).await.unwrap();
    assert!(report.source_failed());
    let data = report.json();
    assert_eq!(data["advisories"].as_array().unwrap().len(), 2);
    let records = &data["sourceDetails"];
    assert!(records[0]["source"].is_null());
    assert_eq!(records[0]["error"]["code"], "UPSTREAM_ERROR");
    assert_eq!(records[0]["error"]["retryable"], false);
    assert_eq!(records[1]["source"]["details"], "Readable");
}

#[tokio::test]
async fn source_failures_are_distinct_from_missing_records_and_access_errors() {
    let mut regular = page(&[row("GHSA-x")], 1, None, false);
    summary(&mut regular, 1, &[]);
    let mut args = input("npm:fixture@2", Format::Json);
    args.details = Some(true);
    let query = || input("npm:fixture@2", Format::Json);
    for failure in [ApiError::Unauthenticated, ApiError::Forbidden] {
        let mut arg = query();
        arg.details = Some(true);
        let fixture = Fixture::new([Ok(regular.clone()), Err(failure)]);
        assert!(arg.prepare().unwrap().run(&fixture).await.is_err());
    }
    let partial = json!({"requested_id":"GHSA-x","advisory":null,"affected_packages":null,"diagnostics":[{
        "section":"advisory","code":"TIMEOUT","message":"not shown","retryable":true,"candidate_ids":null,"candidate_ids_truncated":null,"path":null
    }]});
    let fixture = Fixture::new([Ok(regular), Ok(partial)]);
    let result = args.prepare().unwrap().run(&fixture).await.unwrap();
    assert_eq!(
        result.json()["sourceDetails"][0]["error"]["code"],
        "TIMEOUT"
    );
    assert!(result.source_failed());
}

#[tokio::test]
async fn source_misses_and_dropped_connections_preserve_assessment_and_coverage() {
    let mut regular = page(&[row("GHSA-x")], 1, None, false);
    summary(&mut regular, 1, &[]);
    regular["vulnerabilities"]["summary"]["coverage_gaps"] = json!([{"advisory_count":null,"sample_advisory_ids":null,"check":"release","reason":"unavailable","advisory_id":"GHSA-x","message":"Tags unavailable.","next_step":"Retry.","retry_at":null}]);
    for response in [
        Ok(
            json!({"requested_id":"GHSA-x","advisory":null,"affected_packages":null,"diagnostics":[{"section":"advisory","code":"NOT_FOUND","message":"missing","retryable":false,"candidate_ids":null,"candidate_ids_truncated":null,"path":null}]}),
        ),
        Err(ApiError::Connect),
        Err(ApiError::Network),
    ] {
        let failed = response.is_err();
        let fixture = Fixture::new([Ok(regular.clone()), response]);
        let mut args = input("npm:fixture@2", Format::Json);
        args.details = Some(true);
        let report = args.prepare().unwrap().run(&fixture).await.unwrap();
        assert_eq!(report.source_failed(), failed);
        let data = report.json();
        assert_eq!(
            data["summary"]["coverageGaps"][0]["message"],
            "Tags unavailable."
        );
        let source = &data["sourceDetails"][0];
        assert!(source["source"].is_null());
        if failed {
            assert_eq!(source["error"]["retryable"], true);
        } else {
            assert!(source.get("error").is_none());
        }
    }
}

#[tokio::test]
async fn source_reads_overlap_within_four_and_keep_report_order() {
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    struct Concurrent {
        assessment: Fixture,
        active: AtomicUsize,
        peak: AtomicUsize,
    }
    impl VulnerabilityApi for Concurrent {
        async fn package_vulnerabilities(
            &self,
            request: VulnerabilityRequest<'_>,
        ) -> Result<VulnerabilityReport, ApiError> {
            self.assessment.package_vulnerabilities(request).await
        }
    }
    impl AdvisoryApi for Concurrent {
        async fn advisory(
            &self,
            request: AdvisoryRequest<'_>,
        ) -> Result<AdvisoryReport, AdvisoryError> {
            let current = self.active.fetch_add(1, SeqCst) + 1;
            self.peak.fetch_max(current, SeqCst);
            tokio::task::yield_now().await;
            if request.id() == "A" {
                tokio::task::yield_now().await;
            }
            self.active.fetch_sub(1, SeqCst);
            Ok(serde_json::from_value(json!({"requested_id":request.id(),"advisory":null,"affected_packages":null,"diagnostics":[]})).unwrap())
        }
    }
    let ids = ["B", "A", "C", "D", "E"];
    let mut regular = page(&ids.map(row), 5, None, false);
    summary(&mut regular, 5, &[]);
    let api = Concurrent {
        assessment: Fixture::new([Ok(regular)]),
        active: AtomicUsize::new(0),
        peak: AtomicUsize::new(0),
    };
    let mut args = input("npm:fixture@2", Format::Json);
    args.details = Some(true);
    let result = args.prepare().unwrap().run(&api).await.unwrap().json();
    assert_eq!(api.peak.load(SeqCst), 4);
    assert_eq!(
        result["sourceDetails"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["advisoryId"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ids
    );
}

#[tokio::test]
async fn fatal_source_error_stops_before_the_next_group() {
    let ids = ["A", "B", "C", "D", "E"];
    let mut regular = page(&ids.map(row), 5, None, false);
    summary(&mut regular, 5, &[]);
    let mut replies = vec![Ok(regular)];
    for id in &ids[..3] {
        replies.push(Ok(
            json!({"requested_id":id,"advisory":null,"affected_packages":null,"diagnostics":[]}),
        ));
    }
    replies.push(Err(ApiError::Unauthenticated));
    let api = Fixture::new(replies);
    let mut args = input("npm:fixture@2", Format::Json);
    args.details = Some(true);
    let error = args.prepare().unwrap().run(&api).await.err().unwrap();
    assert_eq!(error.code, "AUTH_REQUIRED");
}

#[tokio::test]
async fn source_checks_keep_empty_and_partial_independent_of_findings() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &[]);
    let counts = &mut regular["vulnerabilities"]["summary"];
    counts["assessment_status"] = json!("non_affecting");
    counts["current_version_affected"] = json!(false);
    counts["source_checks"] = json!([
        {"source":"cve_list_packages","status":"empty","refresh":"partial","last_success_at":"2026-01-02T00:00:00Z"},
        {"source":"osv_repository","status":"partial","refresh":null}
    ]);
    for verbose in [false, true] {
        let api = Fixture::new([Ok(regular.clone())]);
        let mut args = input("npm:fixture@2", Format::Json);
        args.verbose = Some(verbose);
        let report = args.prepare().unwrap().run(&api).await.unwrap();
        assert!(api.calls.lock().unwrap()[0].fields.contains(&Coverage));
        let data = report.json();
        let summary = &data["summary"];
        assert!(summary.get("sourceCoverage").is_none());
        assert!(summary.get("feedFreshness").is_none());
        let text = report.text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose,
            width: 40,
            color: false,
        });
        assert!(!text.contains("feed freshness unavailable"));
        assert!(text.contains("Check current maintainer advisories"));
        if verbose {
            assert_eq!(
                summary["corpusChecks"],
                json!([
                    {"corpus":"CVE_LIST_PACKAGES","state":"EMPTY","acquisitionStatus":"PARTIAL",
                        "lastSuccessAt":"2026-01-02T00:00:00Z","lastFullSuccessAt":null},
                    {"corpus":"OSV_REPOSITORY","state":"PARTIAL","acquisitionStatus":null,
                        "lastSuccessAt":null,"lastFullSuccessAt":null}
                ])
            );
            assert!(text.contains("CVE List: no records (last update\n  incomplete); last updated 2026-01-02\n  00:00Z\nOSV repository data: only partly read"),"{text}");
        } else {
            assert_eq!(
                summary["corpusChecks"],
                json!({
                    "CVE_LIST_PACKAGES":{"state":"EMPTY","refresh":"PARTIAL"},
                    "OSV_REPOSITORY":{"state":"PARTIAL"}
                })
            );
            assert!(
                text.contains("Advisory sources: no records in CVE List\n  (last update incomplete); only partly\n  read: OSV repository data."),
                "{text}"
            );
        }
    }
}

#[tokio::test]
async fn disagreement_follows_the_disputed_row_in_short_and_long_lists() {
    use githits_tools::{
        VulnerabilitySyntax::{Cli, Mcp},
        VulnerabilityTextOptions,
    };
    let sentence = "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.";
    let reasons = json!(["REVIEWED_FIX_DISAGREEMENT", "FUTURE_REASON"]);
    for (long, mixed) in [(false, false), (true, false), (true, true)] {
        let id = if long {
            "GHSA-42h9-826w-cgv3"
        } else {
            "GHSA-3g3m-2fjr-6pw4"
        };
        let mut rows: Vec<_> = (0..if long { 10 } else { 0 })
            .map(|i| row(&format!("EXAMPLE-{i}")))
            .collect();
        if mixed {
            rows[0]["assessment_reasons"] = reasons.clone();
        }
        let mut last = row(id);
        last["severity_score"] = json!(0.1);
        last["assessment_reasons"] = reasons.clone();
        last["assessment_complete"] = json!(true);
        rows.push(last);
        let mut report = page(&rows, rows.len() as u64, None, false);
        summary(&mut report, rows.len() as u64, &[]);
        for gap in [false, true] {
            let security = &mut report["vulnerabilities"]["summary"];
            security["assessment_reasons"] = reasons.clone();
            security["assessment_complete"] = json!(!gap);
            if gap {
                security["coverage_gaps"] = json!([{"advisory_count":null,"sample_advisory_ids":null,"check":"release","reason":"unavailable","advisory_id":"GHSA-other","message":"Tags unavailable.","next_step":"Retry.","retry_at":null}]);
            }
            for syntax in [Cli, Mcp] {
                let api = Fixture::new([Ok(report.clone())]);
                let outcome = input("npm:fixture@2.0.0", Format::Text)
                    .prepare()
                    .unwrap()
                    .run(&api)
                    .await
                    .unwrap();
                let json = outcome.json();
                assert_eq!(json["summary"]["assessmentReasons"], reasons);
                assert_eq!(json["summary"]["assessmentStatus"], "AFFECTED");
                assert_eq!(json["summary"]["assessmentComplete"], !gap);
                for width in [40, 80] {
                    let text = outcome.text(VulnerabilityTextOptions {
                        syntax,
                        width,
                        color: false,
                        verbose: false,
                    });
                    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
                    assert_eq!(
                        text.matches(sentence).count(),
                        if mixed { 2 } else { 1 },
                        "{text}"
                    );
                    assert!(
                        !text.contains("FUTURE_REASON")
                            && !text.contains("incomplete")
                            && !text.contains("could not be determined")
                    );
                    assert_eq!(text.contains("Tags unavailable."), gap, "{text}");
                    assert!(text.rfind(sentence) > text.find(id), "{text}");
                }
            }
        }
    }
}

#[tokio::test]
async fn filtered_zero_distinguishes_affected_from_no_matches() {
    use githits_tools::{
        VulnerabilitySyntax::{Cli, Mcp},
        VulnerabilityTextOptions,
    };
    for (status, projected, headline) in [
        (
            "affected",
            Some("AFFECTED"),
            "This version is affected, but no finding matches the severity filter.",
        ),
        (
            "non_affecting",
            None,
            "No finding matches the severity filter.",
        ),
        (
            "unknown",
            Some("UNKNOWN"),
            "No affected finding matches the severity filter.",
        ),
    ] {
        let mut report = page(&[], 0, None, false);
        summary(&mut report, 0, &[]);
        report["filters"]["min_severity"] = json!("critical");
        let s = &mut report["vulnerabilities"]["summary"];
        s["source_checks"] = json!([{"source":"osv_repository","status":"partial","refresh":null}]);
        s["assessment_status"] = json!(status);
        s["current_version_affected"] = json!(false);
        if status == "unknown" {
            s["unknown_vulnerability_count"] = json!(1);
            s["all_vulnerability_count"] = json!(1);
        }
        report["vulnerabilities"]["transitive"] = json!({
            "resolved_version_count":49,"affected_package_count":0,"affected_finding_count":0,
            "non_affecting_finding_count":1,"unknown_finding_count":0,
            "advisories":{"total_count":0,"package_count":0,"truncated":false,
            "by_severity":{"malware":0,"critical":0,"high":0,"medium":0,"low":0,"unrated":0},"entries":[]}
        });
        let mut args = input("npm:fixture@2.0.0", Format::Text);
        args.min_severity = Some("critical".into());
        args.include_transitive = Some(true);
        let outcome = args
            .prepare()
            .unwrap()
            .run(&Fixture::new([Ok(report)]))
            .await
            .unwrap();
        let data = outcome.json();
        assert_eq!(
            data["summary"]["affected"].as_bool(),
            (status == "affected").then_some(true)
        );
        assert_eq!(data["summary"]["assessmentStatus"].as_str(), projected);
        assert_eq!(data["summary"]["total"], 0);
        assert_eq!(
            data["summary"]["corpusChecks"]["OSV_REPOSITORY"]["state"],
            "PARTIAL"
        );
        assert_eq!(data["filter"]["minSeverity"], "critical");
        for (syntax, flag) in [(Cli, "--severity"), (Mcp, "min_severity")] {
            for width in [40, 80] {
                let text = outcome.text(VulnerabilityTextOptions {
                    syntax,
                    width,
                    color: false,
                    verbose: false,
                });
                let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
                assert!(
                    text.contains("only partly read: OSV repository data."),
                    "{text}"
                );
                assert!(text.contains(headline), "{text}");
                assert!(
                    text.contains("No affected dependency finding matches the severity filter."),
                    "{text}"
                );
                assert!(text.contains("49 resolved package versions checked."));
                assert!(text.contains(&format!(
                    "Lower {flag} to see lower ratings, or omit it to include unrated findings."
                )));
                assert!(
                    !text.contains("affect this version")
                        && !text.contains("0 affected")
                        && !text.contains("0 all; affected")
                );
            }
        }
    }
}

#[tokio::test]
async fn disagreement_names_only_filters_excluding_affected_rows() {
    use githits_tools::{
        VulnerabilitySyntax::{Cli, Mcp},
        VulnerabilityTextOptions,
    };
    let mut report = page(&[], 0, None, false);
    summary(&mut report, 0, &[]);
    report["vulnerabilities"]["summary"]["assessment_reasons"] =
        json!(["REVIEWED_FIX_DISAGREEMENT"]);
    for syntax in [Cli, Mcp] {
        for scope in ["unknown", "non_affecting", "affected", "all"] {
            for severity in [None, Some("critical")] {
                let mut request = input("npm:fixture@2.0.0", Format::Text);
                request.min_severity = severity.map(str::to_owned);
                request.advisory_scope = Some(scope.into());
                request.include_withdrawn = Some(true);
                report["filters"]["advisory_scope"] = json!(scope);
                report["filters"]["min_severity"] = json!(severity);
                report["filters"]["include_withdrawn"] = json!(true);
                let outcome = request
                    .prepare()
                    .unwrap()
                    .run(&Fixture::new([Ok(report.clone())]))
                    .await
                    .unwrap();
                let mut flags = Vec::new();
                if severity.is_some() {
                    flags.push(if syntax == Cli {
                        "--severity"
                    } else {
                        "min_severity"
                    });
                }
                if matches!(scope, "non_affecting" | "unknown") {
                    flags.push(if syntax == Cli {
                        "--scope"
                    } else {
                        "advisory_scope"
                    });
                }
                for width in [40, 80] {
                    let output = outcome.text(VulnerabilityTextOptions {
                        syntax,
                        width,
                        color: false,
                        verbose: false,
                    });
                    let words = output.split_whitespace().collect::<Vec<_>>().join(" ");
                    assert!(words.contains("This version is affected"), "{words}");
                    assert_eq!(words.matches("GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.").count(),1,"{words}");
                    if flags.is_empty() {
                        assert!(!words.contains("See which:"), "{words}");
                    } else {
                        assert!(
                            words.contains(&format!("Omit {} to see it.", flags.join(" and "))),
                            "{words}"
                        );
                    }
                }
            }
        }
    }
}

#[tokio::test]
async fn lists_every_grouped_advisory() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut report = page(&[], 0, None, false);
    summary(&mut report, 0, &[]);
    let ids = std::iter::once("-GHSA-dash".to_owned())
        .chain((1..=9).map(|index| format!("CVE-2026-10000{index}")))
        .collect::<Vec<_>>();
    let gaps: Vec<_> = ids
        .iter()
        .map(|id| {
            json!({"advisory_count":null,"sample_advisory_ids":null,"check":"shipped_components","reason":"invalid_range",
                "message":format!("{id} — The range is invalid."),
                "next_step":"Check the publisher's ranges.",
                "advisory_id":id,"retry_at":null})
        })
        .collect();
    report["vulnerabilities"]["summary"]["coverage_gaps"] = json!(gaps);
    let api = Fixture::new([Ok(report)]);
    let outcome = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    let text = outcome.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: false,
        color: false,
        width: 80,
    });
    let lines: Vec<_> = text.lines().collect();
    let row = lines
        .iter()
        .position(|line| *line == "10 undecided advisories")
        .unwrap_or_else(|| panic!("{text}"));
    assert_eq!(
        lines[row + 1],
        "  The range is invalid. Check the publisher's ranges."
    );
    let listed = lines[row + 2..]
        .iter()
        .map(|line| line.trim())
        .collect::<Vec<_>>()
        .join(" ");
    assert_eq!(
        listed,
        format!(
            "IDs: {}  Use --verbose for complete evidence.",
            ids.join(", ")
        )
    );
    assert!(!text.contains("not shown"));
}

#[tokio::test]
async fn verbose_text_prints_each_evidence_row_and_shared_repository_check_once() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let package = json!({"kind":"package_version","relationship":"package","advisory_id":"GHSA-x","source":"osv","assessment_status":"non_affecting","complete":true,"reasons":[]});
    let commit = |id: &str, evaluated: &str, repository: &str| json!({"kind":"repository_commit","relationship":"related","advisory_id":id,"source":"osv","assessment_status":"affected","complete":true,"reasons":[],"repository_url":repository,"commit_sha":"0123456789abcdef","proof_kind":"release","checked_at":"2026-12-23T12:18:01Z","evaluated_at":evaluated,"source_stale":false});
    let mut finding = row("GHSA-x");
    finding["advisory_publications"] = json!([
        {"advisory_id":"GHSA-x","source":"github_project","advisory_url":"https://example.test/GHSA-x"},
        {"advisory_id":"GHSA-x","source":"osv","advisory_url":"https://example.test/GHSA-x"}
    ]);
    let mut unevaluated = commit("CVE-four", "", "https://github.com/example/mono");
    unevaluated.as_object_mut().unwrap().remove("evaluated_at");
    // Two source records of one advisory differ only in fields text does not print.
    finding["evidence"] = json!({"truncated":false,"entries":[
        package.clone(), package,
        commit("CVE-one", "2026-12-22T14:33:12.997226Z", "https://github.com/example/mono"),
        commit("CVE-two", "2026-12-16T19:33:35.004382Z", "https://github.com/example/mono"),
        commit("CVE-three", "2026-12-16T19:33:35Z", "https://github.com/example/other"),
        // Prints like CVE-two once the shared check is hoisted, but is distinct.
        json!({"kind":"repository_commit","relationship":"related","advisory_id":"CVE-two","source":"osv","assessment_status":"affected","complete":true,"reasons":[],"evaluated_at":"2026-12-16T19:33:35Z"}),
        unevaluated,
    ]});
    let mut regular = page(&[finding], 1, None, false);
    summary(&mut regular, 1, &[]);
    let api = Fixture::new([Ok(regular)]);
    let mut args = input("npm:fixture@2.0.0", Format::Text);
    args.verbose = Some(true);
    let text = args
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose: true,
            color: false,
            width: 100,
        });
    assert_eq!(
        text.matches("Evidence: package version | package | GHSA-x | non-affecting")
            .count(),
        1,
        "{text}"
    );
    assert!(text.contains(
        "Repository check referenced below:\n  Repository: https://github.com/example/mono @0123456789ab (release)\n  Checked: 2026-12-23 12:18Z; source current.\n  Evaluated: 2026-12-22 14:33Z\n"
    ));
    assert_eq!(text.matches("github.com/example/mono").count(), 1, "{text}");
    // The usual time is stated once with the check.
    assert_eq!(text.matches("2026-12-22 14:33Z").count(), 1, "{text}");
    assert!(text.contains("| CVE-one | affected | repository check above\n"));
    // Only rows that share the hoisted check point back to it.
    assert!(text.contains(
        "| CVE-two | affected | repository check above\n      Evaluated: 2026-12-16 19:33Z\n"
    ));
    assert!(text.contains("| CVE-two | affected\n      Evaluated: 2026-12-16 19:33Z\n"));
    assert!(text.contains("| CVE-four | affected | repository check above\n"));
    assert!(text.contains(
        "      Repository: https://github.com/example/other @0123456789ab (release)\n      Checked: 2026-12-23 12:18Z; source current.\n      Evaluated: 2026-12-16 19:33Z"
    ), "{text}");
    assert!(!text.contains(":01Z") && !text.contains(".997226"));
    // The headline carries the publication date; no separate row repeats it.
    assert!(!text.contains("    published"));
    // Each original ID appears once in the sources list, with its publishers.
    assert!(text.contains("GitHub, OSV: https://example.test/GHSA-x"));
}

/// Text ranks findings by score inside a severity band. JSON keeps the newest first.
#[tokio::test]
async fn text_orders_findings_by_score_and_json_by_date() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let finding = |id: &str, score: f64, published: &str| {
        let mut finding = row(id);
        finding["severity_score"] = json!(score);
        finding["published_at"] = json!(published);
        finding
    };
    let mut report = page(
        &[
            finding("GHSA-b", 7.5, "2026-03-03T00:00:00Z"),
            finding("GHSA-a", 7.5, "2025-03-03T00:00:00Z"),
            finding("GHSA-c", 8.1, "2024-03-03T00:00:00Z"),
        ],
        3,
        None,
        false,
    );
    summary(&mut report, 3, &[]);
    let json = input("npm:fixture@2.0.0", Format::Json)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(report.clone())]))
        .await
        .unwrap()
        .json();
    let ids: Vec<_> = json["advisories"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["GHSA-b", "GHSA-a", "GHSA-c"]);
    let text = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(report)]))
        .await
        .unwrap()
        .text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose: false,
            color: false,
            width: 80,
        });
    let at = |id: &str| text.find(id).unwrap();
    assert!(
        at("GHSA-c") < at("GHSA-a") && at("GHSA-a") < at("GHSA-b"),
        "{text}"
    );
}

#[tokio::test]
async fn details_json_keeps_an_empty_related_source_list() {
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &[]);
    regular["vulnerabilities"]["related"] =
        page(&[], 0, None, false)["vulnerabilities"]["advisories"].take();
    for details in [true, false] {
        let mut args = input("npm:fixture@2", Format::Json);
        args.details = Some(details);
        let data = args
            .prepare()
            .unwrap()
            .run(&Fixture::new([Ok(regular.clone())]))
            .await
            .unwrap()
            .json();
        assert_eq!(
            data["related"].get("sourceDetails"),
            details.then_some(&json!([]))
        );
    }
}

#[tokio::test]
async fn json_keeps_installed_versions_and_grouped_gap_counts() {
    let mut regular = guidance_report();
    regular["vulnerabilities"]["summary"]["coverage_gaps"] = json!([{
        "check":"shipped_components","reason":"release_line_not_assessed","message":"Not assessed.",
        "next_step":"Check the notice.","retry_at":null,"advisory_id":null,
        "advisory_count":78,"sample_advisory_ids":["CVE-1","CVE-2"]
    }]);
    let mut args = input("npm:fixture@2.0.0", Format::Json);
    args.verbose = Some(true);
    let bundled = page(&[row("A"), row("B"), row("C"), row("D")], 4, None, true);
    let data = args
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(regular), Ok(bundled)]))
        .await
        .unwrap()
        .json();
    let gap = &data["summary"]["coverageGaps"][0];
    assert_eq!(gap["advisoryCount"], 78);
    assert_eq!(gap["sampleAdvisoryIds"], json!(["CVE-1", "CVE-2"]));
    assert_eq!(
        data["bundledUpgradeGuidance"]["candidates"][0]["components"][0]["installedVersions"],
        json!(["1.0"])
    );
}

/// Several components can share an advisory, and each counts once at its
/// highest severity. The sentence is the TypeScript opening for opencv-python.
#[tokio::test]
async fn headline_counts_each_bundled_advisory_once() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &["A", "B"]);
    let groups = regular["vulnerabilities"]["bundled"]["groups"]
        .as_array_mut()
        .unwrap();
    let mut second = groups[0].clone();
    second["component"] = json!("FFmpeg");
    second["advisory_ids"] = json!(["B", "C"]);
    second["component_severity"] = json!({"highest_score":9.8,"scores":[
        {"band":"critical","score":9.8,"score_type":"CVSS_V3","advisory_ids":["B"]},
        {"band":"low","score":2.0,"score_type":"CVSS_V3","advisory_ids":["C"]}
    ]});
    groups.push(second);
    regular["vulnerabilities"]["summary"]["bundled_group_count"] = json!(2);
    regular["vulnerabilities"]["summary"]["bundled_advisory_count"] = json!(3);
    let text = input("npm:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(regular)]))
        .await
        .unwrap()
        .text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose: false,
            color: false,
            width: 80,
        });
    assert!(
        text.starts_with(concat!(
            "fixture @ 2.0.0 | npm\n",
            "3 advisories affect bundled components (1 critical, 1 low, 1 unrated); none are\n",
            "known to affect the package itself.\n",
        )),
        "{text}"
    );
}

/// Advisories without a rating rank as one band, however the backend names it
/// and also when it sends no severity for one.
#[tokio::test]
async fn verbose_text_ranks_unrated_advisories_as_one_band() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let ids = ["Z", "M", "A", "HIGH"];
    let mut regular = page(&[], 0, None, false);
    summary(&mut regular, 0, &ids);
    regular["vulnerabilities"]["upgrade_paths"] = json!([]);
    regular["vulnerabilities"]["bundled"]["groups"][0]["component_severity"] = json!({"highest_score":7.5,"scores":[
        {"band":"unscored","score":null,"score_type":null,"advisory_ids":["Z"]},
        {"band":"unrated","score":null,"score_type":null,"advisory_ids":["A"]},
        {"band":"high","score":7.5,"score_type":"CVSS_V3","advisory_ids":["HIGH"]}
    ]});
    let mut args = input("npm:fixture@2.0.0", Format::Text);
    args.verbose = Some(true);
    let report = args
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(regular)]))
        .await
        .unwrap();
    let text = report.text(VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Cli,
        verbose: true,
        color: false,
        width: 80,
    });
    let order: Vec<_> = text
        .lines()
        .filter_map(|line| line.strip_prefix("    "))
        .filter_map(|line| line.split([' ', '[']).next())
        .filter(|id| ids.contains(id))
        .collect();
    assert_eq!(order, ["HIGH", "A", "M", "Z"], "{text}");
}

/// One component affects five of six platforms, so its row names them. One of
/// the five has fewer advisories.
#[tokio::test]
async fn rows_of_many_platforms_wrap_within_the_width() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let ids: Vec<_> = (1..=9).map(|n| format!("CVE-2026-1000{n}")).collect();
    let mut regular = page(&[], 0, None, false);
    let all: Vec<_> = ids.iter().map(String::as_str).collect();
    summary(&mut regular, 0, &all);
    regular["vulnerabilities"]["upgrade_paths"] = json!([]);
    let base = regular["vulnerabilities"]["bundled"]["groups"][0].clone();
    let group = |component: &str, platform: &str, ids: &[&str]| {
        let mut group = base.clone();
        group["component"] = json!(component);
        group["platform"] = json!(platform);
        group["advisory_count"] = json!(ids.len());
        group["advisory_ids"] = json!(ids);
        group["component_severity"] = json!({"highest_score":7.5,"scores":[
            {"band":"high","score":7.5,"score_type":"CVSS_V3","advisory_ids":ids}
        ]});
        group
    };
    let mut groups: Vec<_> = [
        "manylinux_2_28_x86_64",
        "manylinux_2_28_aarch64",
        "musllinux_1_2_x86_64",
        "macosx_11_0_arm64",
    ]
    .iter()
    .map(|platform| group("OpenSSL", platform, &all))
    .collect();
    groups.push(group("OpenSSL", "win_arm64", &all[..7]));
    groups.push(group("zlib", "win_amd64", &all[..1]));
    regular["vulnerabilities"]["bundled"]["groups"] = json!(groups);
    regular["vulnerabilities"]["summary"]["bundled_group_count"] = json!(groups.len());
    let report = input("pypi:fixture@2.0.0", Format::Text)
        .prepare()
        .unwrap()
        .run(&Fixture::new([Ok(regular)]))
        .await
        .unwrap();
    let text = |width| {
        report.text(VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose: false,
            color: false,
            width,
        })
    };
    let narrow = text(60);
    assert!(
        narrow.lines().all(|line| line.chars().count() <= 60),
        "{narrow}"
    );
    assert!(
        narrow.contains(concat!(
            "  OpenSSL 1.22.10 (manylinux_2_28_x86_64,\n",
            "  manylinux_2_28_aarch64, musllinux_1_2_x86_64,\n",
            "  macosx_11_0_arm64): 9 advisories, 9 high (highest 7.5)\n",
            "    IDs: CVE-2026-10001, CVE-2026-10002, CVE-2026-10003,\n",
            "    CVE-2026-10004, CVE-2026-10005, CVE-2026-10006,\n",
            "    CVE-2026-10007, CVE-2026-10008, CVE-2026-10009\n",
            "    win_arm64: 7 of these advisories (highest 7.5), all but\n",
            "    CVE-2026-10008, CVE-2026-10009\n",
            "  zlib 1.22.10 (win_amd64): 1 advisory, 1 high (highest 7.5)\n",
        )),
        "{narrow}"
    );
    // Wrapping only moves words to other lines.
    let words = |text: &str| {
        text.split_whitespace()
            .map(String::from)
            .collect::<Vec<_>>()
    };
    assert_eq!(words(&narrow), words(&text(1000)));
}

/// Only PyPI releases ship several wheels, and compact JSON has no comparison per platform.
#[tokio::test]
async fn requests_upgrades_per_platform_only_where_the_layout_shows_them() {
    for (registry, format, verbose, details, expected) in [
        ("pypi", Format::Text, false, false, true),
        ("pypi", Format::Text, true, false, true),
        ("pypi", Format::Json, false, false, false),
        ("pypi", Format::Json, true, false, true),
        ("pypi", Format::Json, false, true, true),
        ("npm", Format::Text, true, false, false),
        ("npm", Format::Json, true, false, false),
    ] {
        let mut report = page(&[], 0, None, false);
        summary(&mut report, 0, &[]);
        report["package"]["registry"] = json!(registry);
        let api = Fixture::new([Ok(report)]);
        let mut args = input(&format!("{registry}:fixture@2.0.0"), format);
        args.verbose = Some(verbose);
        args.details = Some(details);
        args.prepare().unwrap().run(&api).await.unwrap();
        let calls = api.calls.lock().unwrap();
        assert!(
            calls[0]
                .fields
                .contains(&VulnerabilityGroup::UpgradePathDetails)
        );
        assert_eq!(
            calls[0]
                .fields
                .contains(&VulnerabilityGroup::UpgradeProfiles),
            expected,
            "{registry} {format:?} verbose={verbose} details={details}"
        );
    }
}

/// The unknown scope answers its own question: nothing is undecided only when
/// the backend says so.
#[tokio::test]
async fn unknown_scope_says_when_nothing_is_undecided() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let settled = "No advisories are undecided for this version.";
    let filtered = "No undecided advisories match the severity filter.";
    let clean = "No known advisories affect this version, and none are undecided.";
    for kept in [false, true] {
        for (affected, outside, severity, expected) in [
            (1, json!(0), None, Some(settled)),
            (1, json!(null), None, None),
            (1, json!(0), Some("high"), Some(filtered)),
            (1, json!(null), Some("high"), None),
            (0, json!(0), None, Some(clean)),
            (0, json!(null), None, None),
        ] {
            let mut report = page(&[], 0, None, false);
            summary(&mut report, affected, &[]);
            report["filters"]["advisory_scope"] = json!("unknown");
            report["filters"]["min_severity"] = json!(severity);
            let evidence = &mut report["vulnerabilities"];
            evidence["summary"]["assessment_complete"] = json!(true);
            if affected == 0 {
                evidence["summary"]["assessment_status"] = json!("non_affecting");
                evidence["summary"]["current_version_affected"] = json!(false);
            }
            evidence["upgrade_paths"] = json!([]);
            evidence["component_coverage"] = json!([]);
            evidence["undecided_outside_components_count"] = outside.clone();
            // The backend keeps a check after its advisories are all decided.
            if kept {
                evidence["summary"]["coverage_gaps"] = json!([{
                    "check":"shipped_components","reason":"invalid_range",
                    "message":"The range is unusable.","next_step":"Check it.","retry_at":null,
                    "advisory_id":null,"advisory_count":1,"sample_advisory_ids":["A"],
                    "undecided_advisory_ids":[]
                }]);
            }
            let mut query = input("npm:fixture@2.0.0", Format::Text);
            query.advisory_scope = Some("unknown".into());
            query.min_severity = severity.map(Into::into);
            let text = query
                .prepare()
                .unwrap()
                .run(&Fixture::new([Ok(report)]))
                .await
                .unwrap()
                .text(VulnerabilityTextOptions {
                    syntax: VulnerabilitySyntax::Cli,
                    verbose: false,
                    color: false,
                    width: 300,
                });
            for answer in [settled, filtered, clean] {
                assert_eq!(
                    text.contains(answer),
                    expected == Some(answer),
                    "{affected} {outside} {severity:?}: {answer}\n{text}"
                );
            }
        }
    }
}

/// The undecided list names the bundled components that alone leave a finding
/// open, after the package's own, and prints no general reason under them.
#[tokio::test]
async fn undecided_scope_says_what_is_only_about_bundled_components() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let ids = ["A", "B", "C"];
    let undecided = ids.map(|id| {
        let mut finding = row(id);
        finding["assessment_status"] = json!("unknown");
        finding["assessment_complete"] = json!(false);
        finding
    });
    let mut report = page(&undecided, 3, None, false);
    summary(&mut report, 1, &[]);
    report["filters"]["advisory_scope"] = json!("unknown");
    let evidence = &mut report["vulnerabilities"];
    evidence["upgrade_paths"] = json!([]);
    evidence["summary"]["unknown_vulnerability_count"] = json!(3);
    evidence["undecided_outside_components_count"] = json!(1);
    evidence["component_coverage"] = json!([{
        "component":"krb5","component_version":"1.21","platform":"linux-x64",
        "unresolved_advisory_count":2,"continuing_advisory_count":0,
        "member_count":1,"unchecked_vendor_patch_member_count":0,
        "advisory_ids":["A","C"],"version_matched_advisory_ids":[],
        "version_matched_severity":{
            "highest_score":null,"critical":0,"high":0,"medium":0,"low":0,"unscored":0
        },
        "distribution_origins":[]
    }]);
    for verbose in [false, true] {
        let mut query = input("npm:fixture@2.0.0", Format::Text);
        query.advisory_scope = Some("unknown".into());
        query.verbose = Some(verbose);
        let text = query
            .prepare()
            .unwrap()
            .run(&Fixture::new([Ok(report.clone())]))
            .await
            .unwrap()
            .text(VulnerabilityTextOptions {
                syntax: VulnerabilitySyntax::Cli,
                verbose,
                color: false,
                width: 300,
            });
        assert!(
            text.contains("Showing 3 undecided advisories, 2 of them only for bundled components."),
            "{text}"
        );
        let heading = text
            .find("Undecided for bundled krb5 1.21 (Linux x64):")
            .unwrap_or_else(|| panic!("{text}"));
        let at = |id: &str| {
            text.find(&format!("  {id}  "))
                .unwrap_or_else(|| panic!("{text}"))
        };
        assert!(
            at("B") < heading && heading < at("A") && heading < at("C"),
            "{text}"
        );
        assert_eq!(
            text.matches("Some advisory results could not be determined")
                .count(),
            1,
            "{text}"
        );
    }
}

/// A release where one bundled advisory possibly applies and others are open.
#[tokio::test]
async fn compact_text_separates_possibly_affected_from_undecided_components() {
    use githits_tools::{VulnerabilitySyntax, VulnerabilityTextOptions};
    let mut report = page(&[], 0, None, false);
    summary(&mut report, 0, &[]);
    let evidence = &mut report["vulnerabilities"];
    evidence["summary"]["assessment_status"] = json!("unknown");
    evidence["summary"]["current_version_affected"] = json!(null);
    evidence["upgrade_paths"] = json!([]);
    evidence["component_coverage"] = json!([{
        "component":"krb5","component_version":"1.21","platform":"linux-x64",
        "unresolved_advisory_count":3,"continuing_advisory_count":0,
        "member_count":1,"unchecked_vendor_patch_member_count":0,
        "advisory_ids":["A","B","C"],"version_matched_advisory_ids":["A"],
        "version_matched_severity":{
            "highest_score":7.5,"critical":0,"high":1,"medium":0,"low":0,"unscored":0
        },
        "distribution_origins":[]
    }]);
    evidence["undecided_outside_components_count"] = json!(2);
    let options = VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Mcp,
        verbose: false,
        color: false,
        width: 300,
    };
    for scope in [None, Some("unknown")] {
        let mut query = input("npm:fixture@2.0.0", Format::Text);
        query.advisory_scope = scope.map(Into::into);
        let mut response = report.clone();
        response["filters"]["advisory_scope"] = json!(scope.unwrap_or("affected"));
        let api = Fixture::new([Ok(response)]);
        let text = query
            .prepare()
            .unwrap()
            .run(&api)
            .await
            .unwrap()
            .text(options);
        let shown = scope.is_none();
        // Only a scope that shows bundled components has a section for them;
        // otherwise the advisory stays in the undecided count.
        assert_eq!(
            text.contains("Possibly affected bundled components (Linux x64)"),
            shown,
            "{text}"
        );
        assert_eq!(
            text.contains("krb5 1.21: 1 advisory, 1 high (highest 7.5)"),
            shown,
            "{text}"
        );
        let undecided = if shown { "2 other" } else { "3" };
        assert!(
            text.contains(&format!("whether {undecided} bundled advisories apply")),
            "{text}"
        );
        assert!(!text.contains("No known advisories"), "{text}");
    }
}

/// One finding whose sources disagree, as the disputed scope returns it.
fn disputed_page() -> Value {
    let mut finding = row("GHSA-1");
    finding["affects_inspected_version"] = json!(false);
    finding["assessment_status"] = json!("non_affecting");
    finding["matched_affected_version_ranges"] = json!([]);
    let claim = |id: &str, publisher: &str, implies: &str| {
        json!({
            "id":id,"source_publisher":publisher,"source_id":"GHSA-1",
            "source_url":"https://e.test/GHSA-1","origin":"published","kind":"affected_versions",
            "statement":format!("Statement of {id}."),"implies":implies
        })
    };
    finding["analysis"] = json!({
        "conclusion":"not_affected","reason_code":"explicit_version_claim",
        "reason":"The project excludes 2.0.0.","open_checks":[],
        "claims":[claim("a","osv","affected"),claim("b","github_project","non_affecting")],
        "conflicts":[{
            "kind":"version_ranges_disagree","claim_ids":["a","b"],
            "decided_by_claim_id":"b","reason":"GitHits follows the project."
        }]
    });
    let mut page = page(&[finding], 1, None, false);
    summary(&mut page, 0, &[]);
    page["filters"]["advisory_scope"] = json!("non_affecting");
    page["filters"]["disputed_only"] = json!(true);
    let summary = &mut page["vulnerabilities"]["summary"];
    summary["non_affecting_vulnerability_count"] = json!(3);
    summary["non_affecting_disagreement_count"] = json!(1);
    summary["assessment_status"] = json!("non_affecting");
    summary["current_version_affected"] = json!(false);
    page
}

fn text_options(
    syntax: githits_tools::VulnerabilitySyntax,
) -> githits_tools::VulnerabilityTextOptions {
    githits_tools::VulnerabilityTextOptions {
        syntax,
        verbose: false,
        color: false,
        width: 80,
    }
}

#[tokio::test]
async fn the_disputed_scope_lists_exclusions_with_the_reason() {
    use githits_tools::VulnerabilitySyntax::Cli;
    for (format, verbose, selector) in [
        (Format::Text, false, VulnerabilityGroup::Analysis),
        (Format::Text, true, VulnerabilityGroup::Analysis),
        (Format::Json, false, VulnerabilityGroup::Analysis),
        (Format::Json, true, VulnerabilityGroup::AnalysisClaims),
    ] {
        let api = Fixture::new([Ok(disputed_page())]);
        let mut args = input("npm:fixture@2", format);
        args.advisory_scope = Some("Disputed".into());
        args.verbose = Some(verbose);
        let report = args.prepare().unwrap().run(&api).await.unwrap();
        {
            let calls = api.calls.lock().unwrap();
            assert_eq!(calls.len(), 1);
            assert_eq!(calls[0].scope, Some(VulnerabilityScope::NonAffecting));
            assert_eq!(calls[0].disputed_only, Some(true));
            let analysis = [
                VulnerabilityGroup::Analysis,
                VulnerabilityGroup::AnalysisClaims,
            ];
            let own: Vec<_> = calls[0]
                .fields
                .iter()
                .filter(|field| analysis.contains(field))
                .collect();
            assert_eq!(own, [&selector]);
        }
        if format == Format::Json {
            let json = report.json();
            assert_eq!(json["filter"]["advisoryScope"], "disputed");
            let analysis = &json["advisories"][0]["analysis"];
            assert_eq!(
                analysis["conflicts"][0]["claims"][1]["sourcePublisher"],
                "GITHUB_PROJECT"
            );
            assert_eq!(analysis["claims"].is_array(), verbose);
        } else {
            let text = report.text(text_options(Cli));
            assert_eq!(
                text.matches("GitHits follows the project.").count(),
                1,
                "{text}"
            );
            assert!(
                text.contains("Scope   non-affecting advisories a package source disputes\n"),
                "{text}"
            );
            assert!(!text.contains("--scope disputed"), "{text}");
        }
    }
}

#[tokio::test]
async fn an_affected_report_points_to_its_disputed_exclusions() {
    use githits_tools::VulnerabilitySyntax::{Cli, Mcp};
    let mut first = page(&[], 0, None, false);
    summary(&mut first, 0, &[]);
    first["vulnerabilities"]["summary"]["non_affecting_disagreement_count"] = json!(2);
    let api = Fixture::new([Ok(first)]);
    let query = input("npm:fixture@2", Format::Text).prepare().unwrap();
    let report = query.run(&api).await.unwrap();
    assert_eq!(api.calls.lock().unwrap()[0].disputed_only, None);
    for (syntax, option) in [
        (Cli, "--scope disputed"),
        (Mcp, "advisory_scope=\"disputed\""),
    ] {
        let text = report.text(text_options(syntax));
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(words.contains("2 non-affecting advisories are disputed: a package source says they affect package version 2.0.0."), "{text}");
        assert_eq!(words.matches(option).count(), 1, "{text}");
    }
    assert_eq!(report.json()["summary"]["nonAffectingDisagreementCount"], 2);
}

/// A failed read names no finding, and a bundled advisory can have no analysis
/// without one, so only the report says that some could not be read.
fn unread() -> Value {
    json!([{
        "facet":"vulnerabilities.analysis","code":"BACKEND_UNAVAILABLE",
        "detail":"Could not read it.","retryable":true
    }])
}

fn unread_json() -> Value {
    json!({"message":"Could not read it.","code":"UPSTREAM_ERROR","retryable":true})
}

/// JSON takes the analysis of a bundled advisory from its record. Its matches
/// say what it affects, with `--details` alone too.
#[tokio::test]
async fn json_explains_bundled_advisories_from_their_records() {
    let analysis =
        disputed_page()["vulnerabilities"]["advisories"]["entries"][0]["analysis"].take();
    let ids = ["explained", "failed", "without"];
    for verbose in [false, true] {
        for failed in [false, true] {
            let mut first = page(&[], 0, None, false);
            summary(&mut first, 0, &ids);
            let open = &mut first["vulnerabilities"]["bundled"]["advisories"]["entries"][2];
            assert_eq!(open["osv_id"], "without");
            open["matches"]["entries"][0]["complete"] = json!(false);
            let mut rows = ids.map(row);
            rows[0]["analysis"] = analysis.clone();
            let mut records = page(&rows, 3, None, true);
            if failed {
                records["facet_errors"] = unread();
            }
            let source = |id: &str| {
                Ok(
                    json!({"requested_id":id,"advisory":null,"affected_packages":null,"diagnostics":[]}),
                )
            };
            let api = Fixture::new([
                Ok(first),
                Ok(records),
                source("explained"),
                source("failed"),
                source("without"),
            ]);
            let mut args = input("npm:fixture@2", Format::Json);
            args.details = Some(true);
            args.verbose = Some(verbose);
            let report = args.prepare().unwrap().run(&api).await.unwrap().json();
            let own = report["bundledAdvisoryGroups"][0]["advisories"]
                .as_array()
                .unwrap();
            assert_eq!(own.len(), 3);
            assert_eq!(own[0]["analysis"]["claims"].as_array().unwrap().len(), 2);
            assert_eq!(own[0]["analysis"]["conflicts"].as_array().unwrap().len(), 1);
            for row in own {
                assert!(row.get("analysisError").is_none(), "{row}");
                assert_eq!(row["matches"].as_array().unwrap().len(), 1, "{row}");
            }
            for row in &own[1..] {
                assert!(row.get("analysis").is_none(), "{row}");
            }
            assert!(own[0].get("assessmentComplete").is_none());
            assert_eq!(own[2]["assessmentComplete"], false);
            let expected = failed.then(unread_json);
            assert_eq!(report.get("analysisError"), expected.as_ref());
            let calls = api.calls.lock().unwrap();
            for field in [
                VulnerabilityGroup::BundledDetails,
                VulnerabilityGroup::EvidenceReferences,
            ] {
                assert!(calls[0].fields.contains(&field));
            }
            assert!(
                calls[1]
                    .fields
                    .contains(&VulnerabilityGroup::AnalysisClaims)
            );
        }
    }
}

/// The verdict stands when only its explanation could not be read.
#[tokio::test]
async fn a_failed_analysis_read_is_reported_once() {
    let mut first = disputed_page();
    let explained = first["vulnerabilities"]["advisories"]["entries"][0].clone();
    let mut other = explained.clone();
    other["osv_id"] = json!("CVE-other");
    other["analysis"] = json!(null);
    first["vulnerabilities"]["advisories"]["entries"] = json!([explained, other]);
    first["vulnerabilities"]["advisories"]["page_info"]["total_count"] = json!(2);
    first["facet_errors"] = unread();
    let run = async |first: Value, format, verbose| {
        let mut args = input("npm:fixture@2", format);
        args.advisory_scope = Some("disputed".into());
        args.verbose = Some(verbose);
        args.prepare()
            .unwrap()
            .run(&Fixture::new([Ok(first)]))
            .await
    };
    for verbose in [false, true] {
        let report = run(first.clone(), Format::Json, verbose).await.unwrap();
        let json = report.json();
        assert_eq!(json["analysisError"], unread_json());
        for row in json["advisories"].as_array().unwrap() {
            assert!(row.get("analysisError").is_none(), "{row}");
        }
        let report = run(first.clone(), Format::Text, verbose).await.unwrap();
        let text = report.text(githits_tools::VulnerabilityTextOptions {
            verbose,
            ..text_options(githits_tools::VulnerabilitySyntax::Cli)
        });
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        let said = "The analysis of some findings could not be read (UPSTREAM_ERROR); read the report again later.";
        assert_eq!(words.matches(said).count(), usize::from(verbose), "{text}");
    }

    let mut unknown = disputed_page();
    unknown["vulnerabilities"]["advisories"]["entries"][0]["analysis"]["conflicts"][0]["claim_ids"] =
        json!(["a", "missing"]);
    let error = run(unknown, Format::Text, false).await.err().unwrap();
    assert_eq!(error.code, "PROTOCOL_ERROR");
}

fn clean_page() -> Value {
    let publication = |id: &str, source: &str| json!({"advisory_id":id,"source":source,"advisory_url":format!("https://e.test/{id}")});
    let mut page = page(&[], 0, None, false);
    summary(&mut page, 0, &[]);
    let rows = &mut page["vulnerabilities"];
    rows["summary"]["assessment_status"] = json!("non_affecting");
    rows["summary"]["assessment_complete"] = json!(true);
    rows["summary"]["current_version_affected"] = json!(false);
    rows["summary"]["non_affecting_vulnerability_count"] = json!(4);
    rows["non_affecting_examples"] = json!({
        "latest_advisory_modified_at":"2026-09-10T03:50:18Z",
        "entries":[
            {"osv_id":"GHSA-1","fixed_in_versions":["1.5.0"],"advisory_publications":[publication("GHSA-1","github_project")]},
            {"osv_id":"GHSA-2","fixed_in_versions":["1.9.0","2.0.0"],"advisory_publications":[publication("CVE-2","osv")]},
            {"osv_id":"GHSA-3","advisory_publications":[]},
        ]
    });
    page
}

/// A compact report shows the exclusion that a fix in this release explains.
#[tokio::test]
async fn a_clean_report_shows_what_it_ruled_out() {
    use githits_tools::VulnerabilitySyntax::Cli;
    let run = async |page: Value, format, verbose| {
        let mut args = input("npm:fixture@2.0.0", format);
        args.verbose = Some(verbose);
        args.prepare()
            .unwrap()
            .run(&Fixture::new([Ok(page)]))
            .await
            .unwrap()
    };
    let text = run(clean_page(), Format::Text, false)
        .await
        .text(text_options(Cli));
    let end = "\nNon-affecting example: GHSA-2 (OSV CVE-2)\nSource-reported fix: 2.0.0\nhttps://e.test/CVE-2\nPublishers of non-affecting examples: GitHub, OSV\nLatest advisory edit: 2026-09-10\n";
    assert!(text.ends_with(end), "{text}");
    let report = run(clean_page(), Format::Text, true).await;
    let text = report.text(githits_tools::VulnerabilityTextOptions {
        verbose: true,
        ..text_options(Cli)
    });
    for line in [
        "  GHSA-1 [1] | Source-reported fixes: 1.5.0",
        "  GHSA-2 [2] | Source-reported fixes: 1.9.0, 2.0.0",
        "  GHSA-3",
        "Latest advisory edit: 2026-09-10T03:50:18Z",
    ] {
        assert_eq!(
            text.lines().filter(|row| *row == line).count(),
            1,
            "{line}: {text}"
        );
    }

    let compact = &run(clean_page(), Format::Json, false).await.json()["summary"];
    assert_eq!(
        compact["samplePublishers"],
        json!(["GITHUB_PROJECT", "OSV"])
    );
    assert_eq!(
        compact["nonAffectingExamples"],
        json!([{
            "id":"GHSA-2","advisoryUrl":"https://e.test/CVE-2","sourcePublisher":"OSV",
            "sourceId":"CVE-2","matchingFix":"2.0.0"
        }])
    );
    let full = &run(clean_page(), Format::Json, true).await.json()["summary"];
    assert_eq!(full["nonAffectingExamples"].as_array().unwrap().len(), 3);
    assert_eq!(
        full["nonAffectingExamples"][1]["fixedIn"],
        json!(["1.9.0", "2.0.0"])
    );

    // An affected release has findings to show instead.
    let mut affected = clean_page();
    summary(&mut affected, 1, &[]);
    affected["vulnerabilities"]["advisories"] =
        page(&[row("GHSA-9")], 1, None, false)["vulnerabilities"]["advisories"].take();
    let report = run(affected, Format::Text, false).await;
    assert!(
        !report
            .text(text_options(Cli))
            .contains("on-affecting example")
    );
    assert!(
        report.json()["summary"]
            .get("nonAffectingExamples")
            .is_none()
    );
}

#[tokio::test]
async fn only_an_unfiltered_check_of_a_release_asks_for_examples() {
    type Change = fn(&mut VulnerabilityInput);
    let changes: [(&str, Change); 6] = [
        ("npm:fixture@2.0.0", |_| ()),
        ("npm:fixture", |_| ()),
        ("npm:fixture@2.0.0", |own| {
            own.min_severity = Some("low".into())
        }),
        ("npm:fixture@2.0.0", |own| {
            own.include_withdrawn = Some(true)
        }),
        ("npm:fixture@2.0.0", |own| {
            own.advisory_scope = Some("all".into())
        }),
        ("npm:fixture@2.0.0", |own| {
            own.include_transitive = Some(true)
        }),
    ];
    for (index, (target, change)) in changes.into_iter().enumerate() {
        for (format, verbose, details) in MODES {
            let api = Fixture::new([Err(ApiError::InvalidConfiguration)]);
            let mut args = input(target, format);
            args.verbose = Some(verbose);
            args.details = Some(details);
            change(&mut args);
            let _ = args.prepare().unwrap().run(&api).await;
            let calls = api.calls.lock().unwrap();
            let asked = calls[0]
                .fields
                .contains(&VulnerabilityGroup::NonAffectingExamples);
            let case = format!("case {index}, verbose {verbose}, details {details}");
            assert_eq!(asked, index == 0, "{case}");
            assert!(
                !calls[0]
                    .fields
                    .contains(&VulnerabilityGroup::UpstreamAdvisories),
                "{case}"
            );
        }
    }
}

/// Format, verbose and details of each view.
const MODES: [(Format, bool, bool); 8] = [
    (Format::Text, false, false),
    (Format::Text, true, false),
    (Format::Text, false, true),
    (Format::Text, true, true),
    (Format::Json, false, false),
    (Format::Json, true, false),
    (Format::Json, false, true),
    (Format::Json, true, true),
];

/// Without an example the report still says how recent its data is.
#[tokio::test]
async fn a_clean_report_without_examples_keeps_the_latest_edit() {
    use githits_tools::VulnerabilitySyntax::Cli;
    let mut empty = clean_page();
    empty["vulnerabilities"]["non_affecting_examples"]["entries"] = json!([]);
    for verbose in [false, true] {
        let mut args = input("npm:fixture@2.0.0", Format::Text);
        args.verbose = Some(verbose);
        let api = Fixture::new([Ok(empty.clone())]);
        let report = args.prepare().unwrap().run(&api).await.unwrap();
        let text = report.text(githits_tools::VulnerabilityTextOptions {
            verbose,
            ..text_options(Cli)
        });
        assert_eq!(text.matches("Latest advisory edit: 2026-09-10").count(), 1);
        assert!(!text.to_lowercase().contains("example"), "{text}");
        assert!(!text.contains("Source-reported"), "{text}");
        let mut args = input("npm:fixture@2.0.0", Format::Json);
        args.verbose = Some(verbose);
        let api = Fixture::new([Ok(empty.clone())]);
        let report = args.prepare().unwrap().run(&api).await.unwrap();
        let summary = &report.json()["summary"];
        assert_eq!(summary["latestAdvisoryModifiedAt"], "2026-09-10T03:50:18Z");
        for absent in ["nonAffectingExamples", "samplePublishers"] {
            assert!(summary.get(absent).is_none(), "{summary}");
        }
    }
}

/// The request failed, so the caller gets its code and whether to retry. A null
/// page without an error is only unavailable evidence.
#[tokio::test]
async fn a_port_whose_upstream_could_not_be_read_fails() {
    for (code, retryable, expected, retry) in [
        ("TIMEOUT", json!(true), "TIMEOUT", true),
        ("RATE_LIMITED", json!(true), "RATE_LIMITED", true),
        ("UPSTREAM_ERROR", json!(true), "BACKEND_ERROR", true),
        ("UPSTREAM_ERROR", json!(false), "BACKEND_ERROR", false),
        ("TIMEOUT", json!(null), "TIMEOUT", true),
        ("RATE_LIMITED", json!(null), "RATE_LIMITED", true),
        ("UPSTREAM_ERROR", json!(null), "BACKEND_ERROR", true),
        ("UPSTREAM_ERROR", json!("absent"), "BACKEND_ERROR", true),
        ("NOT_FOUND", json!(null), "BACKEND_ERROR", false),
        ("NOT_FOUND", json!("absent"), "BACKEND_ERROR", false),
    ] {
        for (format, verbose, details) in MODES {
            let mut page = port_page(json!(null));
            page["facet_errors"] = json!([{"facet":"vulnerabilities.upstream_advisories",
                "code":code,"detail":"Use the rest.","retryable":retryable}]);
            if retryable == "absent" {
                let error = page["facet_errors"][0].as_object_mut().unwrap();
                error.remove("retryable");
            }
            let api = Fixture::new([Ok(page)]);
            let mut args = input("vcpkg:fixture@2.0.0", format);
            args.verbose = Some(verbose);
            args.details = Some(details);
            let error = args.prepare().unwrap().run(&api).await.err().unwrap();
            assert_eq!((error.code, error.retryable), (expected, retry), "{code}");
            assert_eq!(
                error.message,
                "The upstream advisories of this port could not be read."
            );
            let calls = api.calls.lock().unwrap();
            assert!(
                calls[0]
                    .fields
                    .contains(&VulnerabilityGroup::UpstreamAdvisories)
            );
        }
    }
}

fn port_page(upstream: Value) -> Value {
    let mut page = page(&[], 0, None, false);
    summary(&mut page, 0, &[]);
    page["package"]["registry"] = json!("vcpkg");
    let rows = &mut page["vulnerabilities"];
    rows["summary"]["assessment_status"] = json!("unknown");
    rows["summary"]["assessment_complete"] = json!(false);
    rows["summary"]["current_version_affected"] = json!(null);
    rows["upstream_advisories"] = upstream;
    page
}

fn upstream_advisories() -> Value {
    json!({"truncated":true,"entries":[{
        "osv_id":"CVE-1","ghsa_id":"GHSA-1","source_url":"https://e.test/GHSA-1","summary":"Bad\nread",
        "description_excerpt":"First line.\n\n  Second line.","description_truncated":true,
        "repository_url":"https://e.test/repo","commit_sha":"abc","commit_status":"non_affecting","complete":false,
        "components":[
            {"ecosystem":"c/c++","name":"lib","vulnerable_version_range":"< 2","patched_versions":"2.1"},
            {}
        ]
    }]})
}

/// Upstream evidence stays apart from the verdict on the port.
#[tokio::test]
async fn a_port_lists_the_advisories_of_its_upstream() {
    use githits_tools::VulnerabilitySyntax::Cli;
    let run = async |page: Value, format, severity: Option<&str>| {
        let api = Fixture::new([Ok(page)]);
        let mut args = input("vcpkg:fixture@2.0.0", format);
        args.min_severity = severity.map(str::to_owned);
        let report = args.prepare().unwrap().run(&api).await.unwrap();
        assert!(
            api.calls.lock().unwrap()[0]
                .fields
                .contains(&VulnerabilityGroup::UpstreamAdvisories)
        );
        report
    };
    let warning = "Port assessment incomplete. Check upstream evidence against your build.";
    let text = run(port_page(upstream_advisories()), Format::Text, None)
        .await
        .text(text_options(Cli));
    let block = [
        "",
        "Upstream only. Check local build settings and patches for exposure.",
        "CVE-1 / GHSA-1 | Bad read",
        "Git commit: non-affecting (incomplete) | https://e.test/repo @ abc",
        "c/c++:lib | affected: < 2 | source patches: 2.1",
        "Component unknown | affected: unknown | source patches: not reported",
        "Advisory excerpt (partial)",
        "  First line.",
        "  Second line.",
        "https://e.test/GHSA-1",
        "Upstream advisory list truncated.",
        "",
    ];
    assert_eq!(text.matches(&block.join("\n")).count(), 1, "{text}");
    assert_eq!(text.lines().nth(1), Some(warning), "{text}");
    let json = run(port_page(upstream_advisories()), Format::Json, None)
        .await
        .json();
    let entry = &json["upstreamAdvisories"]["entries"][0];
    assert_eq!(entry["commitStatus"], "NON_AFFECTING");
    assert_eq!(entry["components"][1]["patchedVersions"], json!(null));

    let mut filtered = port_page(upstream_advisories());
    filtered["filters"]["min_severity"] = json!("low");
    let text = run(filtered, Format::Text, Some("low"))
        .await
        .text(text_options(Cli));
    assert_eq!(text.matches(warning).count(), 1, "{text}");

    let failed = run(port_page(json!(null)), Format::Json, None).await;
    assert_eq!(failed.json().get("upstreamAdvisories"), Some(&json!(null)));
    let text = failed.text(text_options(Cli));
    assert!(
        text.contains("\nUpstream advisory evidence unavailable.\n"),
        "{text}"
    );
    assert!(!text.contains(warning), "{text}");
}

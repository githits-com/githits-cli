use githits_tools::{
    UpgradeReviewApi, UpgradeReviewBatch, UpgradeReviewGroup, UpgradeReviewInput,
    UpgradeReviewRequest, UpgradeReviewSyntax, UpgradeReviewTextOptions, VulnerabilitySeverity,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};

use UpgradeReviewGroup::{
    Changelog, ChangelogBody, Compatibility, DependencyIssues, DirectDependencies,
    DirectSecurityAllPublications, DirectSecurityAssessment, DirectSecurityPublications, Lifecycle,
    MigrationGuides, ResolvedVersions, RiskCoverage, StatementClassification, StatementCoverage,
    StatementFullText, TransitiveDependencies, TransitiveSecurity, TransitiveSecurityPublications,
};

struct Fixture {
    calls: AtomicUsize,
    response: Value,
    expected_pairs: Vec<(&'static str, &'static str, &'static str, &'static str)>,
    expected_changes: &'static str,
    expected_fields: &'static [UpgradeReviewGroup],
    expected_severity: Option<VulnerabilitySeverity>,
}

impl UpgradeReviewApi for Fixture {
    async fn review_package_upgrades(
        &self,
        request: UpgradeReviewRequest<'_>,
    ) -> Result<UpgradeReviewBatch, githits_tools::ApiError> {
        assert_eq!(self.calls.fetch_add(1, Ordering::Relaxed), 0);
        let pairs = request
            .packages
            .iter()
            .map(|pair| {
                (
                    pair.registry,
                    pair.name,
                    pair.current_version,
                    pair.target_version,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(pairs, self.expected_pairs);
        assert_eq!(request.changes, Some(self.expected_changes));
        assert_eq!(request.fields, self.expected_fields);
        assert_eq!(request.min_severity, self.expected_severity);
        Ok(serde_json::from_value(self.response.clone()).unwrap())
    }
}

fn input(value: Value) -> UpgradeReviewInput {
    serde_json::from_value(value).unwrap()
}

fn review(registry: &str, name: &str, from: &str, to: &str) -> Value {
    json!({
        "registry":registry,"name":name,"current_version":from,"target_version":to,
        "version_delta":"major",
        "unknown_details":[],
        "changelog_statements":{"total_count":0,"matching_count":0,"coverage":[],"items":[]},
        "risk_coverage":{"versions_classified":0,"versions_not_assessed":0,"versions_without_notes":0,
            "versions_unparseable":0,"items_no_impact":0,"items_must_act_confident":0,
            "items_must_act_ambiguous":0,"items_should_know_confident":0,
            "items_should_know_ambiguous":0,"items_unclassified":0},
        "migration_guides":[],
        "security":{"introduced":[],"fixed":[],"unchanged":[]},
        "changelog":{"source":"changelog_file","fallback":null,"entries":[],
            "total_entries":0,"total_entries_with_bodies":0,"truncated":false,
            "has_release_note_bodies":false}
    })
}

#[tokio::test]
async fn projects_security_and_complete_range_evidence_in_backend_order() {
    let pair = json!({"registry":" NPM ", "package_name":" @fixture/example ",
        "current_version":"1.0.0","target_version":"2.0.0"});
    let go = json!({"registry":"go","package_name":"example.org/project",
        "current_version":"1.0.0","target_version":"v2.0.0"});
    let blank = json!({"registry":" ","package_name":"","current_version":"","target_version":""});
    let mut npm = review("npm", "@fixture/example", "1.0.0", "2.0.0");
    npm["latest_version"] = json!("3.0.0");
    let advisory = json!({
        "advisory_source":"osv","id":"FIXTURE-1","aliases":["ALIAS-1"],"summary":"Example advisory","severity":7.5,
        "severity_label":"high","fixed_in":[],"is_malicious":false,
        "advisory_publications":[
            {"advisory_id":"ORIGINAL","source":"osv","advisory_url":"https://example.org/advisory/1"},
            {"advisory_id":"ALIAS","source":"cve_list","advisory_url":"https://example.org/2"}]
    });
    let package = json!({
        "id":"npm:工具箱","registry":"npm","name":"工具箱","versions":["3.0.0"],
        "affected_count":2,"max_severity_score":8.0,"max_severity_label":"high",
        "advisory_ids":["FIXTURE-1","OTHER"],
        "advisories":[
            {"advisory_id":"ALIAS","advisory_source":"cve_list"},
            {"advisory_id":"OTHER","advisory_source":"future_source"}],
        "advisory_publications":[
            {"finding_id":"OTHER","advisory_id":"THIRD","source":"custom","advisory_url":"https://example.org/advisory/1"},
            {"finding_id":"FIXTURE-1","advisory_id":"ALIAS","source":"cve_list","advisory_url":"https://example.org/2"},
            {"finding_id":"HIDDEN","advisory_id":"HIDDEN","source":"custom","advisory_url":"https://example.org/3"}]
    });
    npm["security"]["target"] = json!({
        "version":"2.0.0","assessment_status":"affected","affected_count":1,"unknown_count":0,
        "non_affecting_count":0,"all_count":1,"advisories":[advisory]
    });
    npm["security"]["introduced"] = json!([advisory]);
    let assessed = &mut npm["security"]["target"]["advisories"][0];
    assessed["assessment_status"] = json!("unknown");
    assessed["assessment_reasons"] = json!([
        "reviewed_fix_disagreement",
        "future_reason",
        "invalid_range"
    ]);
    npm["security"]["fixed"] =
        json!([{"advisory_source":"osv","id":"FIXED-1","aliases":[],"fixed_in":["2.0.0"]}]);
    npm["security"]["current"] = json!({
        "version":"1.0.0","published_at":null,"deprecated":false,"deprecation_reason":null,
        "assessment_status":"unknown","affected_count":1,"unknown_count":1,
        "non_affecting_count":0,"all_count":2,"advisories":[
            {"advisory_source":"osv","id":"FIXED-1","aliases":[],"fixed_in":["2.0.0"],
                "assessment_status":"affected","assessment_reasons":["reviewed_fix_disagreement"]},
            {"advisory_source":"osv","id":"FIXED-2","aliases":[],"fixed_in":[],
                "assessment_status":"affected","assessment_reasons":[]}
        ]
    });
    npm["security"]["transitive"] = json!({
        "current_affected":0,"target_affected":3,"introduced_packages":["npm:工具箱"],
        "fixed_packages":[],
        "introduced_package_details":{"entries":[package],"total_count":3,"truncated":true},
        "fixed_package_details":{"entries":[],"total_count":0,"truncated":false},
        "still_affected_package_details":{"entries":[],"total_count":0,"truncated":false}
    });
    npm["dependency_changes"] = json!({
        "direct":{"added":[{"name":"new","registry":null,"version":"^2",
            "from_versions":[],"to_versions":["^2"],"constraint":"^2","type":"runtime"}],
            "removed":[],"changed":[]},
        "transitive":{"added":[],"removed":[],"changed":[]}
    });
    npm["dependency_issues"] = json!({
        "current_total":1,"target_total":2,"introduced_deprecated":[],
        "introduced_duplicates":["npm:indirect@1,2"],"introduced_conflicts":[],"introduced_outdated":[]
    });
    npm["compatibility"] = json!({"peer_dependency_changes":["An example peer"],"notes":[]});
    npm["changelog"]["entries"] = json!([
        {"version":null,"detail_source":"changelog_file","published_at":null,"html_url":null,
         "body":"Original notes","body_preview":null,"headline":"Notes"}
    ]);
    npm["changelog"]["total_entries"] = json!(1);
    npm["changelog"]["total_entries_with_bodies"] = json!(1);
    npm["changelog"]["has_release_note_bodies"] = json!(true);
    npm["unknown_details"] = json!([{
        "section":"current_vulnerabilities","code":"vulnerability_checks_incomplete",
        "message":"Some checks are still running.","retryable":true
    }]);
    npm["risk_coverage"] = risk(1, 2);
    npm["migration_guides"] = json!([{"label":"Moving to v2","url":"https://example.org/v2"}]);
    npm["changelog_statements"] = json!({
        "matching_count":1,"total_count":8,
        "coverage":[{"version":"1.5","status":"not_assessed","generation":{"status":"generated"},"statements_total":8,
            "statements_assessed":7,"statements_not_assessed":1,"statements_no_impact":4,
            "statements_unclassified":0}],
        "items":[{"version":"1.5","commits":["abc"],"commits_omitted":1,"position":2,"source_index":0,"source_position":2,
            "source":"github_release","url":"https://example.org/1.5","heading":"Breaking",
            "text":"Remove old","text_truncated":true,"full_text":"Remove old interface.",
            "context":{"text":"Before","text_truncated":true,"full_text":"Before upgrading"},
            "classification":{"tier":"must_act","kind":"removes_or_renames_api","tier_confidence":0.95,
                "model":"fixture","formulation":"v1","ambiguous":false}}]
    });
    npm["risk_coverage"]["versions_not_assessed"] = json!(1);
    let mut go_response = review("go", "example.org/project", "v1.0.0", "v2.0.0");
    go_response["security"] = Value::Null;
    let api = Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total":3,"reviews":[npm,go_response,npm]}),
        expected_pairs: vec![
            ("npm", "@fixture/example", "1.0.0", "2.0.0"),
            ("go", "example.org/project", "v1.0.0", "v2.0.0"),
            ("npm", "@fixture/example", "1.0.0", "2.0.0"),
        ],
        expected_fields: &[
            DirectSecurityAllPublications,
            Lifecycle,
            DirectDependencies,
            TransitiveDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            ChangelogBody,
            StatementClassification,
            StatementFullText,
            RiskCoverage,
            MigrationGuides,
            TransitiveSecurityPublications,
            DependencyIssues,
        ],
        expected_changes: "important",
        expected_severity: Some(VulnerabilitySeverity::High),
    };
    let outcome = input(
        json!({"packages":[pair,blank,go,pair],"format":"json","verbose":true,
        "changes":" IMPORTANT ","min_severity":" HIGH ","include_dependency_issues":true}),
    )
    .prepare()
    .unwrap()
    .run(&api)
    .await
    .unwrap();
    let rendered = outcome.json();
    assert_eq!(
        rendered.as_object().unwrap().keys().collect::<Vec<_>>(),
        ["summary", "reviews", "filter"]
    );
    assert_eq!(api.calls.load(Ordering::Relaxed), 1);
    assert_eq!(
        rendered["filter"],
        json!({"changes":"important","minSeverity":"high"})
    );
    assert_eq!(
        rendered["summary"],
        json!({"total":3,"withUnknowns":2,"withAddedAdvisories":2,
            "withDirectDependencyChanges":2,"withTransitiveVulnerabilityAdditions":2})
    );
    let reviews = rendered["reviews"].as_array().unwrap();
    assert_eq!(reviews[0], reviews[2]);
    assert_eq!(reviews[1]["registry"], "go");
    let supported = &reviews[0];
    assert_eq!(
        supported["security"]["added"][0]["advisoryPublications"][0],
        json!({
            "advisoryId":"FIXTURE-1","originalId":"ORIGINAL","sourcePublisher":"OSV","url":"https://example.org/advisory/1"
        })
    );
    let assessed = |side: &str, index: usize| {
        let row = &supported["security"][side]["advisories"][index];
        (
            row["assessmentStatus"].clone(),
            row["assessmentReasons"].clone(),
        )
    };
    assert_eq!(
        assessed("target", 0),
        (
            json!("UNKNOWN"),
            json!([
                "REVIEWED_FIX_DISAGREEMENT",
                "FUTURE_REASON",
                "INVALID_RANGE"
            ])
        )
    );
    // A confirmed advisory without open checks says neither.
    assert_eq!(
        assessed("current", 0),
        (Value::Null, json!(["REVIEWED_FIX_DISAGREEMENT"]))
    );
    assert_eq!(assessed("current", 1), (Value::Null, Value::Null));
    assert_eq!(supported["security"]["added"][0]["advisorySource"], "OSV");
    assert_eq!(
        supported["security"]["transitive"]["introducedPackageDetails"][0]["advisories"],
        json!([
            {"advisoryId":"ALIAS","advisorySource":"CVE_LIST"},
            {"advisoryId":"OTHER","advisorySource":"future_source"}
        ])
    );
    let links =
        &supported["security"]["transitive"]["introducedPackageDetails"][0]["advisoryPublications"];
    assert_eq!(
        supported["security"]["transitive"]["introducedPackageDetails"][0]["maxSeverityScore"]
            .to_string(),
        "8"
    );
    assert_eq!(supported["security"]["added"][0]["severity"], 7.5);
    assert_eq!(links[0]["advisoryId"], "OTHER");
    assert_eq!(links[2]["originalId"], "HIDDEN");
    assert_eq!(
        supported["unknowns"],
        json!(["Some checks are still running."])
    );
    assert_eq!(
        supported["unknownDetails"][0]["section"],
        "CURRENT_VULNERABILITIES"
    );
    assert_eq!(
        supported["security"]["added"],
        supported["security"]["introduced"]
    );
    assert_eq!(
        supported["security"]["current"]["assessmentStatus"],
        "UNKNOWN"
    );
    assert_eq!(
        supported["security"]["current"]["unknownVulnerabilityCount"],
        1
    );
    assert_eq!(
        supported["security"]["transitive"]["introducedPackageDetailsTotalCount"],
        3
    );
    assert_eq!(
        supported["security"]["transitive"]["introducedPackageDetailsTruncated"],
        true
    );
    assert_eq!(
        supported["security"]["transitive"]["introducedPackageDetails"][0]["id"],
        "npm:工具箱"
    );
    assert_eq!(
        supported["dependencyIssues"]["introducedDuplicates"],
        json!(["npm:indirect@1,2"])
    );
    assert_eq!(
        supported["dependencyChanges"]["direct"]["added"][0]["toVersions"],
        json!(["^2"])
    );
    assert_eq!(
        supported["compatibility"]["peerDependencyChanges"],
        json!(["An example peer"])
    );
    assert_eq!(
        supported["changelog"]["entries"][0],
        json!({"version":null,"detailSource":"changelog_file","body":"Original notes","headline":"Notes"})
    );
    let log = &supported["changelog"];
    assert_eq!(log["riskCoverage"]["unitsNoImpact"], 4);
    assert_eq!(log["statements"]["selection"], "important");
    assert_eq!(log["statements"]["coverage"][0]["statementsNotAssessed"], 1);
    let item = &log["statements"]["items"][0];
    assert_eq!(item["fullText"], "Remove old interface.");
    assert_eq!(item["classification"]["tierConfidence"], 0.95);
    assert_eq!(item["context"]["fullText"], "Before upgrading");
    assert_eq!(
        log["statements"]["coverage"][0]["generation"]["status"],
        "generated"
    );
    assert_eq!(log["statements"]["items"][0]["commits"], json!(["abc"]));
    assert_eq!(log["statements"]["items"][0]["commitsOmitted"], 1);
    assert_eq!(log["analysis"][0]["version"], "1.5");
    assert_eq!(supported["migrationGuides"][0]["label"], "Moving to v2");
    assert_eq!(supported["latestVersion"], "3.0.0");
    assert!(reviews[1].get("latestVersion").is_none());
    for (syntax, advisory_action, changelog_action) in [
        (
            UpgradeReviewSyntax::Cli,
            "githits pkg vulns npm:@fixture/example@1.0.0 --scope unknown",
            "githits pkg changelog npm:@fixture/example@1.5",
        ),
        (
            UpgradeReviewSyntax::Mcp,
            r#"pkg_vulns target="npm:@fixture/example@1.0.0" advisory_scope="unknown""#,
            r#"pkg_changelog {"target":"npm:@fixture/example@1.5"}"#,
        ),
    ] {
        for width in [40, 80] {
            let text = outcome.text(UpgradeReviewTextOptions {
                syntax,
                width,
                color: false,
                verbose: true,
            });
            let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
            let sentence = "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.";
            for version in ["1.0.0", "2.0.0"] {
                assert_eq!(
                    words.matches(&format!("{version}: {sentence}")).count(),
                    2,
                    "{text}"
                );
            }
            assert!(
                words.contains("FIXED-1: 1.0.0: GitHub's reviewed advisory"),
                "{words}"
            );
            assert!(!words.contains("future_reason"));
            // What is open about an advisory comes before its title.
            assert!(
                words.contains(&format!(
                    "assessment incomplete | 2.0.0: {sentence} | Advisory range could not be evaluated"
                )),
                "{words}"
            );
            assert!(
                words.contains("direct matches:") && words.contains("transitive matches:"),
                "{words}"
            );
            assert!(
                words.contains("Filter severity >= high Security assessment unavailable"),
                "{words}"
            );
        }
        let text = outcome.text(UpgradeReviewTextOptions {
            syntax,
            width: 54,
            color: false,
            verbose: true,
        });
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(text.starts_with("Upgrade review - 3 packages\n"));
        assert!(!text.contains('\x1b'));
        assert!(words.contains("FIXTURE-1 high(7.5) [1,2]"));
        assert!(words.contains("Advisories: FIXTURE-1 [2], OTHER [1]"));
        assert_eq!(text.matches("https://example.org/advisory/1").count(), 1);
        assert!(words.contains("ORIGINAL (OSV), THIRD (custom)"));
        assert!(words.contains("HIDDEN [3]"));
        assert_eq!(text.matches("https://example.org/3").count(), 1);
        assert!(words.contains("1 require action (+2 uncertain)"));
        assert!(words.contains("[!removal] Remove old"));
        assert!(
            words.contains("Migration guide available at https://example.org/v2 (Moving to v2)")
        );
        let detail = text
            .rsplit("npm:@fixture/example 1.0.0 -> 2.0.0 (major)")
            .next()
            .unwrap();
        assert!(
            detail.find("Unknown evidence").unwrap()
                < detail.find("Migration guide available").unwrap()
        );
        assert!(
            text.lines()
                .any(|line| line == format!("    Try: {advisory_action}"))
        );
        assert!(
            text.lines()
                .any(|line| line == format!("    Please retry later with {changelog_action}"))
        );
        assert!(words.contains("current vulnerabilities: Some checks are still running."));
        assert!(!text.contains("vulnerability_checks_incomplete"));
        assert!(words.contains("Selection: important | 1 matching statements of 8 parsed."));
        assert!(!words.contains("Use verbose for full per-package quotes and evidence."));
        let compact = outcome.text(UpgradeReviewTextOptions {
            syntax,
            width: 54,
            color: false,
            verbose: false,
        });
        let compact_words = compact.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(compact_words.contains("Full evidence:"));
        assert!(!compact.contains("Remove old"));
        assert!(compact_words.contains(advisory_action));
        assert!(compact_words.contains("GitHits hasn't checked"));
        assert!(compact_words.contains("Migration guide available"));
        assert!(compact_words.contains("1 of 8 match important"));
        assert!(text.contains("    - npm:工具箱@3.0.0 | 2 affected, highest 8 high\n"));
        let narrow = outcome.text(UpgradeReviewTextOptions {
            syntax,
            width: 48,
            color: false,
            verbose: true,
        });
        assert!(narrow.contains("    - npm:工具箱@3.0.0\n      2 affected, highest 8 high\n"));
        assert!(text.contains("    - ... +2 more not returned by backend page"));
        assert_eq!(
            text.matches("npm:@fixture/example 1.0.0 -> 2.0.0 (major)")
                .count(),
            4
        );
        assert!(
            text.find("npm:@fixture/example 1.0.0 -> 2.0.0").unwrap()
                < text
                    .find("go:example.org/project v1.0.0 -> v2.0.0")
                    .unwrap()
        );
    }
}

fn risk(confident: u32, uncertain: u32) -> Value {
    json!({"versions_classified":1,"versions_not_assessed":0,"versions_without_notes":0,
        "versions_unparseable":0,"items_no_impact":4,"items_must_act_confident":confident,
        "items_must_act_ambiguous":uncertain,"items_should_know_confident":0,
        "items_should_know_ambiguous":0,"items_unclassified":0})
}

#[tokio::test]
async fn compact_text_ranks_confirmed_target_advisories_and_keeps_coverage() {
    let mut confirmed = review("pypi", "sample", "1", "2");
    confirmed["latest_version"] = json!("3.0.0");
    confirmed["unknown_details"] = json!([{"section":"transitive_security","code":"transitive_dependencies_unresolved","message":"Dependency graph incomplete."}]);
    let empty = json!({"entries":[],"total_count":0,"truncated":false});
    confirmed["security"]["transitive"] = json!({
        "current_affected":0,"target_affected":0,"introduced_packages":[],"fixed_packages":[],
        "introduced_package_details":empty,"fixed_package_details":empty,"still_affected_package_details":empty
    });
    confirmed["security"]["target"] = json!({
        "version": "2", "assessment_status": "affected", "affected_count": 3,
        "unknown_count": 0, "non_affecting_count": 0, "all_count": 3,
        "advisories": [
            {"advisory_source":"osv","id": "MEDIUM-ON-TARGET", "aliases": [], "severity": 6.9, "severity_label": "medium", "fixed_in": []},
            {"advisory_source":"osv","id": "HIGH-ON-TARGET", "assessment_reasons":["reviewed_fix_disagreement"], "aliases": [], "severity":null, "severity_label": "high", "fixed_in": []},
            {"advisory_source":"osv","id": "MALICIOUS-ON-TARGET", "summary":"🐛".repeat(141), "aliases": [], "is_malicious": true, "fixed_in": []}
        ]
    });
    confirmed["security"]["unchanged"] = json!([{"advisory_source":"osv","id": "UNVERIFIED-ON-TARGET", "aliases": [], "severity": 10, "fixed_in": []}]);
    let mut partial = review("pypi", "sample", "1", "3");
    partial["latest_version"] = Value::Null;
    partial["unknown_details"] = json!([{"section":"target_vulnerabilities","code":"vulnerability_checks_incomplete","message":"Check CVE-2022-24999."}]);
    partial["security"]["target"] = json!({
        "version": "3", "assessment_status": "unknown", "affected_count": 0,
        "unknown_count": 0, "non_affecting_count": 0, "all_count": 0, "advisories": []
    });
    partial["lifecycle"] = json!({"current":null,"target":{
        "upstream_support":{"product":"Sample","line":"3","version":"3","scope":"Security",
        "status":"unknown","ends_on":null,"stale":false,"security_evidence":[],
        "gaps":[{"source":"https://example.org/support","reason":"schedule_unavailable"}]},
        "findings":[],"retained_warnings":[],"content_safety":{"filtered":false}
    }});
    let reason = "The publisher recommends ".repeat(8);
    for side in ["current", "target"] {
        confirmed["lifecycle"][side] = json!({
            "findings":[], "content_safety":{"filtered":false},
            "retained_warnings":[{"classification":"legacy_unclassified","reason":format!("{reason}{side}")}]
        });
    }
    confirmed["risk_coverage"] = risk(0, 5);
    partial["risk_coverage"] = risk(1, 0);
    partial["risk_coverage"]["versions_without_notes"] = json!(1);
    partial["migration_guides"] =
        json!([{"url":"https://example.org/guide","label":"Migration guide"}]);
    for row in [&mut confirmed, &mut partial] {
        row["changelog_statements"] = json!({"total_count":9,"matching_count":5,"coverage":[
            {"version":"2","status":"classified","statements_total":9,"statements_assessed":9,
            "statements_not_assessed":0,"statements_no_impact":4,"statements_unclassified":0}]});
    }
    partial["changelog_statements"]["coverage"]=json!((1..=9).rev().map(|n|json!({"version":n.to_string(),"status":"not_assessed","statements_total":1,"statements_assessed":0,"statements_not_assessed":1,"statements_no_impact":0,"statements_unclassified":0})).collect::<Vec<_>>());
    for index in [0, 6] {
        partial["changelog_statements"]["coverage"][index]["generation"] =
            json!({"status":"pending","reason":"budget"});
    }
    partial["changelog_statements"]["coverage"][8]["generation"] =
        json!({"status":"not_generated","reason":"unavailable"});
    let api = Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total": 2, "reviews": [confirmed, partial]}),
        expected_pairs: vec![("pypi", "sample", "1", "2"), ("pypi", "sample", "1", "3")],
        expected_fields: &[
            DirectSecurityPublications,
            Lifecycle,
            DirectDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            StatementCoverage,
            RiskCoverage,
            MigrationGuides,
            TransitiveSecurity,
        ],
        expected_changes: "focused",
        expected_severity: None,
    };
    let outcome = input(json!({"packages": [
        {"registry": "pypi", "package_name": "sample", "current_version": "1", "target_version": "2"},
        {"registry": "pypi", "package_name": "sample", "current_version": "1", "target_version": "3"}
    ]})).prepare().unwrap().run(&api).await.unwrap();
    let options = UpgradeReviewTextOptions {
        syntax: UpgradeReviewSyntax::Mcp,
        width: 72,
        color: false,
        verbose: false,
    };
    let text = outcome.text(options);
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(words.contains(&format!(
        "Open on target: MALICIOUS-ON-TARGET malicious {}... HIGH-ON-TARGET high GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected. +1 more confirmed",
        "🐛".repeat(137)
    )));
    assert!(words.find("sample 1 -> 3").unwrap() < words.find("sample 1 -> 2").unwrap());
    assert!(words.contains("Migration guide available at https://example.org/guide"));
    assert!(words.contains("0 require action (+5 uncertain)"));
    assert!(words.contains("1 without notes"));
    assert!(words.contains("1 not confirmed fixed"));
    assert!(text.contains("Target coverage incomplete"));
    assert!(text.contains("Check CVE-2022-24999."));
    assert!(!text.contains("vulnerability_checks_incomplete"));
    assert!(text.contains("Target coverage incomplete\n    assessment incomplete"));
    assert!(words.contains(
        "Current: unconfirmed Target: Sample 3 schedule unavailable Source: example.org"
    ));
    assert!(!words.contains("deprecation unknown"));
    let payload = outcome.json();
    assert_eq!(payload["reviews"][0]["latestVersion"], "3.0.0");
    assert!(payload["reviews"][1].get("latestVersion").is_none());
    assert_eq!(
        payload["reviews"][0]["security"]["targetExamples"][0]["summary"],
        format!("{}...", "🐛".repeat(137))
    );
    assert!(words.contains("Transitive: incomplete | 0 -> 0 confirmed affected packages"));
    assert_eq!(
        payload["reviews"][0]["security"]["transitive"]["coverageIncomplete"],
        true
    );
    assert_eq!(
        payload["reviews"][1]["security"]["target"]["coverageIncomplete"],
        true
    );
    let analysis = &payload["reviews"][1]["changelog"]["analysis"];
    assert_eq!(analysis.as_array().unwrap().len(), 3);
    assert_eq!(analysis[1]["count"], 2);
    assert_eq!(
        analysis[1]["retry"]["mcp"]["arguments"]["target"],
        "pypi:sample@3"
    );
    assert_eq!(analysis[2]["reason"], "unavailable");
    assert!(analysis[2].get("retry").is_none());
    assert!(words.contains("GitHits couldn't queue or confirm commit analysis."));
    assert!(words.contains("Commit-based changelog analysis was unavailable."));
    assert!(!words.contains("(unavailable)"));
    assert_eq!(analysis[0]["count"], 9);
    assert_eq!(analysis[0]["lastVersion"], "1");
    assert_eq!(
        analysis[0]["retry"]["mcp"]["arguments"]["target"],
        "pypi:sample@3"
    );
    assert!(words.contains("9 releases"));
    assert!(words.contains("Releases:"));

    assert!(text.contains("Current registry notice"));
    assert!(text.contains("Target registry notice"));
    assert!(!text.contains("Registry notice for both releases"));
    let pair = &payload["reviews"][1]["lifecycle"];
    assert!(pair.get("current").is_none());
    assert_eq!(pair["target"]["upstreamSupport"]["endsOn"], Value::Null);
    assert_eq!(
        pair["target"]["upstreamSupport"]["gaps"][0]["reason"],
        "SCHEDULE_UNAVAILABLE"
    );
    assert_eq!(text.matches("Open on target:").count(), 1);
    assert!(!text.contains("MEDIUM-ON-TARGET"));
    assert!(!text.contains("UNVERIFIED-ON-TARGET"));
    assert!(
        !outcome
            .text(UpgradeReviewTextOptions {
                verbose: true,
                ..options
            })
            .contains("Open on target:")
    );
}

#[tokio::test]
async fn compact_rack_batch_links_only_confirmed_target_advisories() {
    const ID: &str = "GHSA-58mf-c3jj-277p";
    const URL: &str = "https://github.com/rack/rack/security/advisories/GHSA-58mf-c3jj-277p";
    let mut affected = review("rubygems", "rack", "3.1.22", "3.1.23");
    affected["security"]["target"] = json!({
        "version": "3.1.23", "assessment_status": "affected", "affected_count": 3,
        "unknown_count": 0, "non_affecting_count": 0, "all_count": 3, "deprecated": false,
        "advisories": [
            {"advisory_source":"osv","id": "THIRD-ON-TARGET", "summary":"Hidden title", "aliases": [], "severity_label": "low", "fixed_in": [],
             "advisory_publications": [
                {"advisory_id": "THIRD-ON-TARGET", "source": "osv", "advisory_url": "https://example.test/hidden"}
             ]},
            {"advisory_source":"osv","id": ID, "summary":" Multipart\nparser \x1b[31mDoS\x1b[0m ", "aliases": [], "severity_label": "high", "fixed_in": [],
             "advisory_publications": [
                {"advisory_id": ID, "source": "osv", "advisory_url": "https://fixture@example.test/invalid"},
                {"advisory_id": ID, "source": "github_project", "advisory_url": URL},
                {"advisory_id": ID, "source": "osv", "advisory_url": URL},
                {"advisory_id": ID, "source": "osv", "advisory_url": "https://example.test/alternate"}
             ]},
            {"advisory_source":"osv","id": "SECOND-ON-TARGET", "summary":"No summary available", "aliases": [], "severity": 6.9, "severity_label": "medium", "fixed_in": [],
             "advisory_publications": [{"advisory_id": "SECOND-ORIGINAL", "source": "custom", "advisory_url": URL}]}
        ]
    });
    let mut unaffected = review("rubygems", "rack", "3.1.22", "3.1.24");
    unaffected["security"]["target"] = json!({
        "version": "3.1.24", "assessment_status": "non_affecting", "affected_count": 0,
        "unknown_count": 0, "non_affecting_count": 0, "all_count": 0, "deprecated": false,
        "advisories": []
    });
    let api = Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total": 2, "reviews": [affected, unaffected]}),
        expected_pairs: vec![
            ("rubygems", "rack", "3.1.22", "3.1.23"),
            ("rubygems", "rack", "3.1.22", "3.1.24"),
        ],
        expected_fields: &[
            DirectSecurityPublications,
            Lifecycle,
            DirectDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            StatementCoverage,
            RiskCoverage,
            MigrationGuides,
        ],
        expected_changes: "focused",
        expected_severity: None,
    };
    let mut batch = json!({"skip_transitive_security": true, "packages": [
        {"registry": "rubygems", "package_name": "rack", "current_version": "3.1.22", "target_version": "3.1.23"},
        {"registry": "rubygems", "package_name": "rack", "current_version": "3.1.22", "target_version": "3.1.24"}
    ]});
    let outcome = input(batch.clone())
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
    let payload = outcome.json();
    let examples = &payload["reviews"][0]["security"]["targetExamples"];
    assert_eq!(examples[0]["summary"], "Multipart parser DoS");
    assert_eq!(examples[0]["severityLabel"], "high");
    assert!(examples[0].get("severity").is_none());
    assert!(examples[1].get("summary").is_none());
    assert_eq!(examples.as_array().unwrap().len(), 2);
    for syntax in [UpgradeReviewSyntax::Cli, UpgradeReviewSyntax::Mcp] {
        let text = outcome.text(UpgradeReviewTextOptions {
            syntax,
            width: 72,
            color: false,
            verbose: false,
        });
        let (body, footer) = text.split_once("Advisory sources\n").unwrap();
        let (first, second) = body.split_once("rubygems:rack 3.1.22 -> 3.1.24").unwrap();
        let preview = first.split_once("Open on target:").unwrap().1;
        let preview = preview.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(preview.starts_with(&format!(
            "{ID} high [1] Multipart parser DoS SECOND-ON-TARGET medium(6.9) [1] +1 more confirmed"
        )));
        assert!(!text.contains("Hidden title"));
        assert!(!text.contains("No summary available"));
        assert!(!second.contains("Open on target:"));
        assert_eq!(text.matches(URL).count(), 1);
        assert_eq!(
            footer
                .split("Full evidence:")
                .next()
                .unwrap()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
            format!("[1] {ID} (GitHub), SECOND-ORIGINAL (custom) - {URL}"),
        );
        assert!(
            footer.lines().any(|l| l.ends_with(&format!(" - {URL}"))),
            "{footer}"
        );
    }

    batch["verbose"] = json!(true);
    let verbose_api = Fixture {
        calls: AtomicUsize::new(0),
        expected_fields: &[
            DirectSecurityAllPublications,
            Lifecycle,
            DirectDependencies,
            TransitiveDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            Changelog,
            StatementClassification,
            RiskCoverage,
            MigrationGuides,
        ],
        ..api
    };
    input(batch)
        .prepare()
        .unwrap()
        .run(&verbose_api)
        .await
        .unwrap();
}

#[tokio::test]
async fn pub_uses_the_standard_upgrade_review_selection() {
    let mut row = review("pub", "http", "1.2.0", "1.2.1");
    row["version_delta"] = json!("patch");
    let api = Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total":1,"reviews":[row]}),
        expected_pairs: vec![("pub", "http", "1.2.0", "1.2.1")],
        expected_fields: &[
            DirectSecurityPublications,
            Lifecycle,
            DirectDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            Changelog,
            StatementClassification,
            RiskCoverage,
            MigrationGuides,
        ],
        expected_changes: "focused",
        expected_severity: None,
    };
    let report = input(
        json!({"registry":"pub","package_name":"http","current_version":"1.2.0",
        "target_version":"1.2.1","skip_transitive_security":true}),
    )
    .prepare()
    .unwrap()
    .run(&api)
    .await
    .unwrap();
    assert_eq!(report.json()["reviews"][0]["registry"], "pub");
    for syntax in [UpgradeReviewSyntax::Mcp, UpgradeReviewSyntax::Cli] {
        assert!(
            report
                .text(UpgradeReviewTextOptions {
                    syntax,
                    width: 80,
                    color: false,
                    verbose: false
                })
                .contains("pub:http 1.2.0 -> 1.2.1 (patch)")
        );
    }
}

#[tokio::test]
async fn text_mode_omits_bodies_and_respects_optional_groups() {
    let mut row = review("crates", "sample", "1", "2");
    let notice = json!({"findings":[{"kind":"yanked","scope":"release","source":"registry","reason_codes":[],"reason":"Publisher warning"}],
        "retained_warnings":[],"content_safety":{"filtered":true}});
    row["lifecycle"] = json!({"current":notice,"target":notice});
    row["security"]["target"] = json!({"version":"2","deprecated":true,"assessment_status":"unknown","affected_count":0,"unknown_count":0,"non_affecting_count":0,"all_count":0,"advisories":[]});
    let api = Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total":1,"reviews":[row]}),
        expected_pairs: vec![("crates", "sample", "1", "2")],
        expected_fields: &[
            DirectSecurityPublications,
            Lifecycle,
            DirectDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            Changelog,
            StatementClassification,
            RiskCoverage,
            MigrationGuides,
        ],
        expected_changes: "focused",
        expected_severity: None,
    };
    let projected = input(
        json!({"registry":"cargo","package_name":"sample","current_version":"1",
        "target_version":"2","skip_transitive_security":true,"min_severity":"low","changes":" "}),
    )
    .prepare()
    .unwrap()
    .run(&api)
    .await
    .unwrap();
    let text = projected.text(UpgradeReviewTextOptions {
        syntax: UpgradeReviewSyntax::Mcp,
        width: 54,
        color: false,
        verbose: false,
    });
    assert!(text.contains("Registry notice for both releases"));
    assert_eq!(text.matches("Yanked: Publisher warning").count(), 1);
    assert!(text.contains("Publisher text filtered."));
    assert!(!text.contains("Deprecation"));
    assert!(text.contains("Direct: unknown -> 0 affected"));
    assert!(text.contains("No release coverage available"));
    assert!(!text.contains("pkg_changelog"));
    let projected = projected.json();
    assert!(projected.get("filter").is_none());
    assert!(
        projected["reviews"][0]["security"]
            .get("transitive")
            .is_none()
    );
}

#[tokio::test]
async fn verbose_review_explains_filtered_generated_statements() {
    let mut row = review("npm", "sample", "1", "3");
    row["risk_coverage"]["versions_without_notes"] = json!(1);
    row["risk_coverage"]["versions_unparseable"] = json!(1);
    row["risk_coverage"]["items_no_impact"] = json!(2);
    row["changelog_statements"] = json!({
        "total_count":2,"matching_count":0,"items":[],
        "coverage":[
            {"version":"3","status":"without_notes","generation":{"status":"generated"},
                "statements_total":1,"statements_assessed":1,"statements_not_assessed":0,
                "statements_no_impact":1,"statements_unclassified":0},
            {"version":"2","status":"unparseable","generation":{"status":"generated"},
                "statements_total":1,"statements_assessed":1,"statements_not_assessed":0,
                "statements_no_impact":1,"statements_unclassified":0}
        ]
    });
    let api = Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total":1,"reviews":[row]}),
        expected_pairs: vec![("npm", "sample", "1", "3")],
        expected_fields: &[
            DirectSecurityAllPublications,
            Lifecycle,
            DirectDependencies,
            TransitiveDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            Changelog,
            StatementClassification,
            RiskCoverage,
            MigrationGuides,
        ],
        expected_changes: "actionable",
        expected_severity: None,
    };
    let report = input(json!({
        "registry":"npm","package_name":"sample","current_version":"1","target_version":"3",
        "skip_transitive_security":true,"verbose":true,"changes":"actionable"
    }))
    .prepare()
    .unwrap()
    .run(&api)
    .await
    .unwrap();
    for syntax in [UpgradeReviewSyntax::Cli, UpgradeReviewSyntax::Mcp] {
        let text = report.text(UpgradeReviewTextOptions {
            syntax,
            width: 54,
            color: false,
            verbose: true,
        });
        assert_eq!(
            text.matches("No statements match this filter.").count(),
            2,
            "{text}"
        );
    }
}

#[tokio::test]
async fn verifies_selected_items_and_excerpts_only_non_action_quotes() {
    let quote = "界".repeat(241);
    let mut row = review("npm", "sample", "1", "2");
    row["risk_coverage"] = risk(1, 0);
    row["risk_coverage"]["items_no_impact"] = json!(0);
    row["risk_coverage"]["items_should_know_confident"] = json!(1);
    row["changelog_statements"] = json!({"total_count":2,"matching_count":2,"coverage":[
        {"version":"2","status":"classified","statements_total":2,"statements_assessed":2,
        "statements_not_assessed":0,"statements_no_impact":0,"statements_unclassified":0}],
        "items":[]});
    let request = json!({"registry":"npm","package_name":"sample","current_version":"1",
        "target_version":"2","skip_transitive_security":true,"changes":"all"});
    let fixture = |row: &Value| Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total":1,"reviews":[row]}),
        expected_pairs: vec![("npm", "sample", "1", "2")],
        expected_fields: &[
            DirectSecurityPublications,
            Lifecycle,
            DirectDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            Changelog,
            StatementClassification,
            RiskCoverage,
            MigrationGuides,
        ],
        expected_changes: "all",
        expected_severity: None,
    };
    for (position, tier) in ["must_act", "should_know"].iter().enumerate() {
        let item = json!({"version":"2","source":"changelog_file","url":"https://example.test/notes","position":position,"source_index":0,"source_position":position,
            "heading":"Storage","context":{"heading":"Connections","text":"Upgrade first","text_truncated":false},
            "text":quote,"text_truncated":true,"classification":{"tier":tier,"ambiguous":true,
                "model":"fixture","formulation":"v1"}});
        row["changelog_statements"]["items"]
            .as_array_mut()
            .unwrap()
            .push(item);
    }
    let report = input(request.clone())
        .prepare()
        .unwrap()
        .run(&fixture(&row))
        .await
        .unwrap();
    let options = UpgradeReviewTextOptions {
        syntax: UpgradeReviewSyntax::Cli,
        width: 80,
        color: false,
        verbose: false,
    };
    let text = report.text(options);
    assert!(
        text.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .contains("Storage Connections Upgrade first")
    );
    // The TypeScript rendering of a statement that contains a list and code.
    let mut fenced = row.clone();
    let items = &mut fenced["changelog_statements"]["items"];
    items[1]["context"]["text"] = json!("Routes changed:\n");
    items[1]["text"] = json!(
        "\n* Wildcards need a name\n  ```js\n  app.get('/*splat', handler)\n    next()\n  ```"
    );
    let fenced = input(request.clone())
        .prepare()
        .unwrap()
        .run(&fixture(&fenced))
        .await
        .unwrap()
        .text(options);
    assert!(
        fenced.contains(concat!(
            "Storage Connections Routes changed:\n",
            "  * Wildcards need a name\n",
            "    ```js\n",
            "    app.get('/*splat', handler)\n",
            "      next()\n",
            "    ```...\n",
        )),
        "{fenced}"
    );
    for syntax in [UpgradeReviewSyntax::Cli, UpgradeReviewSyntax::Mcp] {
        let nested = report.text(UpgradeReviewTextOptions {
            syntax,
            width: 40,
            verbose: true,
            ..options
        });
        assert!(
            nested.contains("\n    Changelog:\n    https://example.test/notes\n      Storage\n")
                && nested.contains("\n      * "),
            "{nested}"
        );
    }

    assert_eq!(text.matches(&quote).count(), 1);
    assert!(text.contains(&format!("{}...", "界".repeat(240))));
    assert!(text.contains("Excerpt. Use verbose for the full bounded quote."));
    assert!(text.contains("--verbose --json"));
    assert_eq!(
        report
            .text(UpgradeReviewTextOptions {
                verbose: true,
                ..options
            })
            .matches(&quote)
            .count(),
        2
    );
    let mut narrow = row.clone();
    narrow["changelog_statements"]["items"][0]["classification"] =
        json!({"tier":"no_impact","ambiguous":false,"model":"fixture","formulation":"v1"});
    narrow["changelog_statements"]["items"][0]["text"] = json!("Authentication changed.");
    let narrow = input(request.clone())
        .prepare()
        .unwrap()
        .run(&fixture(&narrow))
        .await
        .unwrap();
    let smallest = narrow.text(UpgradeReviewTextOptions {
        width: 20,
        verbose: true,
        ..options
    });
    assert!(smallest.contains("    * Authentication\n"), "{smallest}");
    let mut long = row.clone();
    long["risk_coverage"]["items_should_know_confident"] = json!(6);
    let block = &mut long["changelog_statements"];
    for field in ["total_count", "matching_count"] {
        block[field] = json!(7);
    }
    for field in ["statements_total", "statements_assessed"] {
        block["coverage"][0][field] = json!(7);
    }
    block["items"] = Value::Array(
        (0..7)
            .map(|pos| {
                let mut item = row["changelog_statements"]["items"][usize::from(pos != 6)].clone();
                item["position"] = json!(pos);
                item["source_position"] = json!(pos);
                item["text"] = json!(format!("Evidence {pos}"));
                item
            })
            .collect(),
    );
    let larger = input(request.clone())
        .prepare()
        .unwrap()
        .run(&fixture(&long))
        .await
        .unwrap();
    let preview = larger.text(options);
    assert!(preview.contains("+5 more matching changes"));
    assert!(preview.contains("Evidence 6"));
    assert!(!preview.contains("Evidence 5"));
    assert_eq!(preview.matches("Evidence ").count(), 2);
    assert!(
        larger
            .text(UpgradeReviewTextOptions {
                verbose: true,
                ..options
            })
            .contains("Evidence 5")
    );
    row["changelog_statements"]["items"][1]["classification"]["tier"] = json!("unknown");
    let unknown = input(request.clone())
        .prepare()
        .unwrap()
        .run(&fixture(&row))
        .await
        .unwrap();
    assert!(unknown.text(options).contains("[unknown, uncertain]"));
    assert_eq!(
        unknown.json()["reviews"][0]["changelog"]["statements"]["changeExamples"][1]["classification"]
            ["tier"],
        "unknown"
    );
    for invalid in [
        json!(null),
        json!([]),
        json!([
            row["changelog_statements"]["items"][0],
            row["changelog_statements"]["items"][0]
        ]),
    ] {
        row["changelog_statements"]["items"] = invalid;
        let error = input(request.clone())
            .prepare()
            .unwrap()
            .run(&fixture(&row))
            .await
            .err()
            .unwrap();
        assert_eq!(error.code, "PROTOCOL_ERROR");
    }
}

#[tokio::test]
async fn rejects_an_inconsistent_batch_count() {
    let api = Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total":2,"reviews":[review("npm","sample","1","2")]}),
        expected_pairs: vec![("npm", "sample", "1", "2")],
        expected_fields: &[
            DirectSecurityPublications,
            Lifecycle,
            DirectDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            Changelog,
            StatementClassification,
            RiskCoverage,
            MigrationGuides,
            TransitiveSecurity,
        ],
        expected_changes: "focused",
        expected_severity: None,
    };
    let outcome = input(
        json!({"registry":"npm","package_name":"sample","current_version":"1",
        "target_version":"2"}),
    )
    .prepare()
    .unwrap()
    .run(&api)
    .await;
    let Err(error) = outcome else {
        panic!("expected a protocol error")
    };
    assert_eq!(error.code, "PROTOCOL_ERROR");
}

#[test]
fn rejects_invalid_addressing_before_request() {
    let row = json!({"registry":"npm","package_name":"@fixture/example","current_version":"1","target_version":"2"});
    let mut mixed = row.clone();
    mixed["packages"] = json!([row]);
    let override_row = |key: &str, value: &str| {
        let mut input = row.clone();
        input[key] = json!(value);
        input
    };
    for (value, message) in [
        (
            json!({}),
            "Package upgrade review requires target (with from and to, or a range such as npm:zod@4.3.6..4.4.3); registry, package_name, current_version and target_version; or packages[].",
        ),
        (
            override_row("registry", " FOO "),
            "Unsupported registry \"foo\". Supported: npm, pypi, hex, crates, nuget, maven, zig, vcpkg, packagist, rubygems, go, swift, pub.",
        ),
        (
            override_row("min_severity", "bad"),
            "Unsupported min_severity 'bad'. Expected one of: low, medium, high, critical.",
        ),
        (
            override_row("changes", "focused"),
            "changes must be actionable, important (actionable + should know), or all.",
        ),
        (
            mixed,
            "Pass either packages[] or registry/package_name/current_version/target_version, not both.",
        ),
        (
            json!({"packages":vec![row.clone();31]}),
            "packages[] must contain at most 30 upgrades.",
        ),
        (
            json!({"registry":"npm","package_name":"example","current_version":"1","target_version":"v2"}),
            "Invalid target_version 'v2': it looks like a git tag. Use the canonical package version without a leading 'v' (for example '2').",
        ),
        (
            override_row("current_version", "npm:@fixture/example@1"),
            "Invalid current_version. Pass a bare version, for example '1.2.3'.",
        ),
        (
            override_row("target_version", "npm:@fixture/example"),
            "Invalid target_version. Pass a bare version, for example '1.2.3'.",
        ),
        (
            json!({"packages":[override_row("target_version","npm:@fixture/example@2")]}),
            "Invalid target_version. Pass a bare version, for example '1.2.3'.",
        ),
        (
            json!({"registry":"pub","package_name":"http","current_version":"1.1.0","target_version":"v1.2.0"}),
            "Invalid target_version 'v1.2.0': it looks like a git tag. Use the canonical package version without a leading 'v' (for example '1.2.0').",
        ),
    ] {
        let Err(error) = input(value).prepare() else {
            panic!("expected rejection")
        };
        assert_eq!(error.code, "INVALID_ARGUMENT");
        assert_eq!(error.message, message);
    }
}

#[tokio::test]
async fn upgrade_support_ignores_terminal_controls_during_layout() {
    let mut row = review("crates", "sample", "1", "2");
    let product = "\x1b[31mSample\x1b[0m";
    row["lifecycle"]["current"] = json!({
        "findings":[],"retained_warnings":[],"content_safety":{"filtered":false},
        "upstream_support":{"product":product,"line":"1","version":"1","scope":"Security",
            "status":"end_of_life","ends_on":"2025-01-01","stale":false,"gaps":[],"security_evidence":[]}
    });
    row["lifecycle"]["target"] = json!({
        "findings":[],"retained_warnings":[],"content_safety":{"filtered":false},
        "upstream_support":{"product":"Sample","line":"2","version":"2","scope":"Security",
        "status":"supported","ends_on":null,"stale":false,"gaps":[],"security_evidence":[],
        "status_evidence":[{"status":"supported","source":"https://example.org/info","observed_at":"2026-12-16","authority":"publisher","method":"manual"}]}
    });
    let api = Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total":1,"reviews":[row]}),
        expected_pairs: vec![("crates", "sample", "1", "2")],
        expected_changes: "focused",
        expected_severity: None,
        expected_fields: &[
            DirectSecurityPublications,
            Lifecycle,
            DirectDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            Changelog,
            StatementClassification,
            RiskCoverage,
            MigrationGuides,
            TransitiveSecurity,
        ],
    };
    let report=input(json!({"registry":"crates","package_name":"sample","current_version":"1","target_version":"2"}))
        .prepare().unwrap().run(&api).await.unwrap();
    let text = report.text(UpgradeReviewTextOptions {
        syntax: UpgradeReviewSyntax::Cli,
        width: 40,
        color: false,
        verbose: false,
    });
    assert_eq!(
        report.json()["reviews"][0]["lifecycle"]["current"]["upstreamSupport"]["product"],
        product
    );
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(words.contains("Target: Sample 2 supported"), "{words}");
    assert!(words.contains("Source: example.org"));
    assert!(!words.contains("observed 2026-12-16"));
    assert!(!words.contains("date unknown"));
    assert!(words.contains("for the current release."));
    assert!(text.contains("  Current: Sample 1 ended 2025-01-01\n"));
}

#[tokio::test]
async fn bundled_software_uses_direct_security_and_keeps_unknowns() {
    let pair = json!({"registry":"pypi","package_name":"sample","current_version":"1","target_version":"2"});
    let mut row = review("pypi", "sample", "1", "2");
    row["security"]["bundled_components"] = json!([
        {"component":"OpenSSL","current_versions":["3.3.1"],"target_versions":["3.5.10"],"fixed_count":22,"unchanged_count":0,"introduced_count":0,"target_affected_count":0},
        {"component":"Other","current_versions":["1"],"target_versions":null,"fixed_count":0,"unchanged_count":11,"introduced_count":0,"target_affected_count":null},
        {"component":"Mixed","current_versions":["1"],"target_versions":["2"],"fixed_count":0,"unchanged_count":1,"introduced_count":1,"target_affected_count":1},
        {"component":"New","current_versions":[],"target_versions":["2","3"],"fixed_count":0,"unchanged_count":0,"introduced_count":1,"target_affected_count":12},
        {"component":"Removed","current_versions":["1"],"target_versions":[],"fixed_count":0,"unchanged_count":1,"introduced_count":0,"target_affected_count":0}
    ]);
    let mut other = review("npm", "other", "1", "2");
    for verbose in [false, true] {
        other["security"]["bundled_components"] = if verbose { json!([]) } else { Value::Null };
        let api = Fixture {
            calls: AtomicUsize::new(0),
            response: json!({"total":2,"reviews":[row,other]}),
            expected_pairs: vec![("pypi", "sample", "1", "2"), ("npm", "other", "1", "2")],
            expected_fields: if verbose {
                &[
                    DirectSecurityAllPublications,
                    Lifecycle,
                    DirectDependencies,
                    TransitiveDependencies,
                    Compatibility,
                    ResolvedVersions,
                    DirectSecurityAssessment,
                    Changelog,
                    StatementClassification,
                    RiskCoverage,
                    MigrationGuides,
                ]
            } else {
                &[
                    DirectSecurityPublications,
                    Lifecycle,
                    DirectDependencies,
                    Compatibility,
                    ResolvedVersions,
                    DirectSecurityAssessment,
                    StatementCoverage,
                    RiskCoverage,
                    MigrationGuides,
                ]
            },
            expected_changes: "focused",
            expected_severity: None,
        };
        let outcome=input(json!({"packages":[pair,{"registry":"npm","package_name":"other","current_version":"1","target_version":"2"}],"skip_transitive_security":true,"verbose":verbose})).prepare().unwrap().run(&api).await.unwrap();
        let data = outcome.json();
        let rows = &data["reviews"][0]["security"]["bundledComponents"];
        assert_eq!(
            rows[1],
            json!({"component":"Other","currentVersions":["1"],"targetVersions":null,"fixedCount":0,"notAddressedCount":11,"introducedCount":0,"targetAffectedCount":null})
        );
        assert_eq!(rows[3]["targetAffectedCount"], 12);
        let other_security = &data["reviews"][1]["security"];
        if verbose {
            assert_eq!(other_security["bundledComponents"], json!([]));
        } else {
            assert!(other_security.get("bundledComponents").is_none());
        }
        for syntax in [UpgradeReviewSyntax::Cli, UpgradeReviewSyntax::Mcp] {
            let text = outcome.text(UpgradeReviewTextOptions {
                syntax,
                width: 100,
                color: false,
                verbose,
            });
            assert_eq!(text.matches("Bundled:").count(), 5);
            assert!(text.contains("Bundled: OpenSSL 3.3.1 -> 3.5.10: 0 affected | 22 fixed"));
            assert!(text.contains("New none found -> 2, 3: 12 affected | 1 added"));
            assert!(text.contains("Removed 1 -> none found: 0 affected | 1 not confirmed fixed"));
            assert!(
                text.contains(
                    "Other 1 -> unknown: affected count unknown | 11 not confirmed fixed"
                )
            );
            assert!(text.contains("Mixed 1 -> 2: 1 affected | 1 added | 1 not confirmed fixed"));
            assert!(!text.contains("0 introduced"));
        }
    }
}

#[tokio::test]
async fn filtered_upgrade_qualifies_direct_and_dependency_counts() {
    let mut row = review("npm", "ws", "8.20.0", "8.20.1");
    row["unknown_details"] = json!([{"section":"transitive_security","code":"transitive_dependencies_unresolved","message":"Dependency graph incomplete."}]);
    for (side, version, status) in [
        ("current", "8.20.0", "affected"),
        ("target", "8.20.1", "non_affecting"),
    ] {
        row["security"][side] = json!({"version":version,"assessment_status":status,"affected_count":0,
          "unknown_count":0,"non_affecting_count":0,"all_count":0,"advisories":[]});
    }
    let empty = json!({"entries":[],"total_count":0,"truncated":false});
    row["security"]["target"]["all_count"] = json!(1);
    row["security"]["target"]["non_affecting_count"] = json!(1);
    row["security"]["transitive"] = json!({"current_affected":0,"target_affected":0,"introduced_packages":[],"fixed_packages":[],
        "introduced_package_details":empty,"fixed_package_details":empty,"still_affected_package_details":empty});
    for verbose in [false, true] {
        let api = Fixture {
            calls: AtomicUsize::new(0),
            response: json!({"total":1,"reviews":[row]}),
            expected_pairs: vec![("npm", "ws", "8.20.0", "8.20.1")],
            expected_fields: if verbose {
                &[
                    DirectSecurityAllPublications,
                    Lifecycle,
                    DirectDependencies,
                    TransitiveDependencies,
                    Compatibility,
                    ResolvedVersions,
                    DirectSecurityAssessment,
                    Changelog,
                    StatementClassification,
                    RiskCoverage,
                    MigrationGuides,
                    TransitiveSecurityPublications,
                ]
            } else {
                &[
                    DirectSecurityPublications,
                    Lifecycle,
                    DirectDependencies,
                    Compatibility,
                    ResolvedVersions,
                    DirectSecurityAssessment,
                    Changelog,
                    StatementClassification,
                    RiskCoverage,
                    MigrationGuides,
                    TransitiveSecurity,
                ]
            },
            expected_changes: "focused",
            expected_severity: Some(VulnerabilitySeverity::Critical),
        };
        let outcome = input(json!({"registry":"npm","package_name":"ws","current_version":"8.20.0","target_version":"8.20.1","min_severity":"critical","verbose":verbose})).prepare().unwrap().run(&api).await.unwrap();
        let data = outcome.json();
        assert_eq!(
            data[if verbose { "filter" } else { "checks" }]["minSeverity"],
            "critical"
        );
        let security = &data["reviews"][0]["security"];
        assert_eq!(security["current"]["assessmentStatus"], "AFFECTED");
        assert!(security["target"].get("assessmentStatus").is_none());
        for (syntax, flag) in [
            (UpgradeReviewSyntax::Cli, "--min-severity"),
            (UpgradeReviewSyntax::Mcp, "min_severity"),
        ] {
            for width in [40, 80] {
                let text = outcome.text(UpgradeReviewTextOptions {
                    syntax,
                    width,
                    verbose,
                    color: false,
                });
                let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
                assert!(text.contains("Current: This version is affected, but no finding matches the severity filter."),"{text}");
                assert!(
                    text.contains("Target: No affected finding matches the severity filter."),
                    "{text}"
                );
                assert!(
                    text.contains("Dependency check incomplete. No confirmed dependency finding matches the severity filter."),
                    "{text}"
                );
                assert!(text.contains(&format!(
                    "Lower {flag} to see lower ratings, or omit it to include unrated findings."
                )));
                assert!(
                    !text.contains("0 affected")
                        && !text.contains("0 confirmed affected")
                        && !text.contains("Current: AFFECTED")
                        && !text.contains("0 still affected"),
                    "{text}"
                );
            }
        }
    }
}

#[tokio::test]
async fn accepts_the_code_diff_style_target_form() {
    let api = Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total":1,"reviews":[review("pub", "http", "1.2.0", "1.2.1")]}),
        expected_pairs: vec![("pub", "http", "1.2.0", "1.2.1")],
        expected_fields: &[
            DirectSecurityPublications,
            Lifecycle,
            DirectDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            Changelog,
            StatementClassification,
            RiskCoverage,
            MigrationGuides,
        ],
        expected_changes: "focused",
        expected_severity: None,
    };
    input(json!({
        "target":"pub:http","from":"1.2.0","to":"1.2.1","skip_transitive_security":true,
        "packages":[{"registry":"","package_name":"","current_version":"","target_version":""}]
    }))
    .prepare()
    .unwrap()
    .run(&api)
    .await
    .unwrap();
}

#[tokio::test]
async fn accepts_the_pkg_changelog_style_range_target() {
    let api = Fixture {
        calls: AtomicUsize::new(0),
        response: json!({"total":1,"reviews":[review("pub", "http", "1.2.0", "1.2.1")]}),
        expected_pairs: vec![("pub", "http", "1.2.0", "1.2.1")],
        expected_fields: &[
            DirectSecurityPublications,
            Lifecycle,
            DirectDependencies,
            Compatibility,
            ResolvedVersions,
            DirectSecurityAssessment,
            Changelog,
            StatementClassification,
            RiskCoverage,
            MigrationGuides,
        ],
        expected_changes: "focused",
        expected_severity: None,
    };
    input(json!({"target":"pub:http@1.2.0..1.2.1","skip_transitive_security":true}))
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap();
}

#[test]
fn rejects_invalid_target_forms_with_the_shared_messages() {
    for (value, message) in [
        (
            json!({"target":"npm:zod","from":"4.3.6","to":"4.4.3","registry":"npm"}),
            "Pass one form: target, registry/package_name/current_version/target_version, or packages[].",
        ),
        (
            json!({"target":"npm:zod@4.3.6","from":"4.3.6","to":"4.4.3"}),
            "target must be a package such as npm:zod with from and to, or a range such as npm:zod@4.3.6..4.4.3.",
        ),
        (
            json!({"target":"zod","from":"4.3.6","to":"4.4.3"}),
            "target must be a package such as npm:zod with from and to, or a range such as npm:zod@4.3.6..4.4.3.",
        ),
        (
            json!({"target":"npm:zod@4.3.6..4.4.3","from":"4.3.6"}),
            "target must be a package such as npm:zod with from and to, or a range such as npm:zod@4.3.6..4.4.3.",
        ),
        (
            json!({"target":"npm:zod@1...2"}),
            "target must be a package such as npm:zod with from and to, or a range such as npm:zod@4.3.6..4.4.3.",
        ),
        (
            json!({"target":"npm:zod@1@2..3"}),
            "target must be a package such as npm:zod with from and to, or a range such as npm:zod@4.3.6..4.4.3.",
        ),
        (
            json!({"target":"npm:zod@4.4.3"}),
            "target must be a package such as npm:zod with from and to, or a range such as npm:zod@4.3.6..4.4.3.",
        ),
        (
            json!({"target":"npm:zod","from":"4.3.6"}),
            "to is required.",
        ),
    ] {
        let Err(error) = input(value).prepare() else {
            panic!("expected an argument error for {message}");
        };
        assert_eq!(error.message, message);
    }
}

fn resolved_row(from: &str, to: &str, current: Value, target: Value) -> Value {
    let mut row = review("npm", "sample", from, to);
    row["current_resolved_version"] = current;
    row["target_resolved_version"] = target;
    row
}

#[tokio::test]
async fn names_resolved_releases_and_explains_unreviewed_entries() {
    let resolved = resolved_row("4.x", "latest", json!("4.22.3"), json!("5.3.0"));
    let mut exact = resolved_row("4.22.3", "5.3.0", json!("4.22.3"), json!("5.3.0"));
    exact["name"] = json!("exact");
    let mut failed = review("npm", "missing", "1.0.0", "77");
    failed["version_delta"] = json!("unknown");
    failed["unknown_details"] = json!([
        {"section":"package_metadata","code":"version_not_found",
            "message":"No published release matches \"77\". Did you mean 5.3.0?"},
        {"section":"changelog","code":"changelog_unavailable","message":"No range."}
    ]);
    for verbose in [false, true] {
        let options = text_options(verbose);
        let outcome = run_rows(
            vec![resolved.clone(), failed.clone(), exact.clone()],
            verbose,
        )
        .await;
        let text = outcome.text(options);
        assert!(
            text.contains(
                "npm:sample 4.22.3 (requested 4.x) -> 5.3.0 (requested latest) (major)\n"
            )
        );
        assert!(text.contains("npm:exact 4.22.3 -> 5.3.0 (major)\n"));
        assert!(text.contains(
            "npm:missing 1.0.0 -> 77 (unknown)\n  Not reviewed:\n    No published release matches \"77\". Did you mean 5.3.0?\n    changelog: No range.\n"
        ), "{text}");
        assert_eq!(text.contains("| not reviewed\n"), verbose);
        assert_eq!(text.contains("Across packages: 1 not reviewed | "), verbose);
        let json = outcome.json();
        assert_eq!(json["reviews"][0]["currentVersion"], "4.x");
        assert_eq!(json["reviews"][0]["currentResolvedVersion"], "4.22.3");
        assert_eq!(json["reviews"][0]["targetVersion"], "latest");
        assert_eq!(json["reviews"][0]["targetResolvedVersion"], "5.3.0");
        assert!(json["reviews"][1].get("targetResolvedVersion").is_none());

        let mut single = failed.clone();
        single["unknown_details"].as_array_mut().unwrap().pop();
        let alone = run_rows(vec![single], verbose).await.text(options);
        assert!(
            alone.ends_with(
                "npm:missing 1.0.0 -> 77 (unknown)\n  Not reviewed: No published release matches \"77\". Did you mean 5.3.0?\n"
            ),
            "{alone}"
        );
    }
}

#[tokio::test]
async fn partial_evidence_is_never_labelled_unreviewed() {
    let mut base = review("npm", "sample", "1", "2");
    base["unknown_details"] = json!([{"section":"package_metadata","code":"unavailable",
        "message":"Metadata unavailable."}]);
    let mut bundled = base.clone();
    bundled["security"]["bundled_components"] = json!([{"component":"OpenSSL",
        "current_versions":["3.3.1"],"target_versions":null,"fixed_count":0,
        "unchanged_count":11,"introduced_count":0,"target_affected_count":null}]);
    let mut issues = base.clone();
    issues["dependency_issues"] = json!({"current_total":1,"target_total":2,
        "introduced_deprecated":["npm:old@1.0.0"],"introduced_duplicates":[],
        "introduced_conflicts":[],"introduced_outdated":[]});
    let mut guides = base.clone();
    guides["migration_guides"] = json!([{"url":"https://example.org/guide","label":"Guide"}]);
    for (row, shown) in [
        (bundled, "OpenSSL"),
        (issues, "Dependency issues"),
        (guides, "https://example.org/guide"),
    ] {
        for verbose in [false, true] {
            for size in [1, 2] {
                let text = run_rows(vec![row.clone(); size], verbose)
                    .await
                    .text(text_options(verbose));
                assert!(text.contains(shown), "{text}");
                assert!(text.contains("Metadata unavailable."), "{text}");
                assert!(!text.to_lowercase().contains("not reviewed"), "{text}");
            }
        }
    }
}

#[tokio::test]
async fn names_each_resolved_release_and_the_request_for_the_other() {
    for (current, target, heading) in [
        (
            json!("1.9.0"),
            Value::Null,
            "npm:sample 1.9.0 (requested 1.x) -> latest (major)\n",
        ),
        (
            Value::Null,
            json!("2.3.0"),
            "npm:sample 1.x -> 2.3.0 (requested latest) (major)\n",
        ),
        (
            Value::Null,
            Value::Null,
            "npm:sample 1.x -> latest (major)\n",
        ),
    ] {
        let row = resolved_row("1.x", "latest", current.clone(), target.clone());
        for verbose in [false, true] {
            let outcome = run_rows(vec![row.clone()], verbose).await;
            let text = outcome.text(text_options(verbose));
            assert!(text.contains(heading), "{text}");
            let json = &outcome.json()["reviews"][0];
            assert_eq!(json["currentVersion"], "1.x");
            assert_eq!(json["targetVersion"], "latest");
            for (key, value) in [
                ("currentResolvedVersion", &current),
                ("targetResolvedVersion", &target),
            ] {
                assert_eq!(json.get(key), (!value.is_null()).then_some(value));
            }
        }
    }
}

fn text_options(verbose: bool) -> UpgradeReviewTextOptions {
    UpgradeReviewTextOptions {
        syntax: UpgradeReviewSyntax::Cli,
        width: 80,
        color: false,
        verbose,
    }
}

async fn run_rows(rows: Vec<Value>, verbose: bool) -> githits_tools::UpgradeReviewOutcome {
    let packages: Vec<_> = rows
        .iter()
        .map(|row| {
            json!({"registry":row["registry"],"package_name":row["name"],
                "current_version":row["current_version"],"target_version":row["target_version"]})
        })
        .collect();
    input(json!({"packages":packages,"verbose":verbose}))
        .prepare()
        .unwrap()
        .run(&AnyRequest(json!({"total":rows.len(),"reviews":rows})))
        .await
        .unwrap()
}

struct AnyRequest(Value);

impl UpgradeReviewApi for AnyRequest {
    async fn review_package_upgrades(
        &self,
        _: UpgradeReviewRequest<'_>,
    ) -> Result<UpgradeReviewBatch, githits_tools::ApiError> {
        Ok(serde_json::from_value(self.0.clone()).unwrap())
    }
}

/// A notice can already say what a reason explains.
#[tokio::test]
async fn verbose_text_states_each_reason_of_an_advisory_once() {
    let disagreement = "GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.";
    let conflict = "Independent sources disagree about whether this release is affected. Check the sources before choosing a fix";
    for (reasons, prose) in [
        (json!(["source_conflict"]), format!("2.0.0: {conflict}.")),
        (
            json!(["source_conflict", "invalid_range"]),
            format!("2.0.0: {conflict}. | Advisory range could not be evaluated"),
        ),
        (
            json!(["reviewed_fix_disagreement", "source_conflict"]),
            format!("2.0.0: {disagreement} {conflict}."),
        ),
        (
            json!(["package_review_unproved", "PACKAGE_REVIEW_UNPROVED"]),
            "The reviewed advisory could not be verified against the maintainer's repository and revision".to_owned(),
        ),
        (
            json!(["package_patch_spelling_unproved"]),
            "The advisory's prerelease fix version could not be matched to a published version, so it is not recommended yet".to_owned(),
        ),
    ] {
        let row = json!({"advisory_source":"osv","id":"OPEN-1","aliases":[],"summary":"Title","fixed_in":["3.0.0"]});
        let mut own = row.clone();
        own["assessment_status"] = json!("affected");
        own["assessment_reasons"] = reasons;
        let mut response = review("npm", "example", "1.0.0", "2.0.0");
        response["security"]["introduced"] = json!([row]);
        response["security"]["target"] = json!({
            "version":"2.0.0","assessment_status":"affected","affected_count":1,"unknown_count":0,
            "non_affecting_count":0,"all_count":1,"advisories":[own]
        });
        let api = Fixture {
            calls: AtomicUsize::new(0),
            response: json!({"total":1,"reviews":[response]}),
            expected_pairs: vec![("npm", "example", "1.0.0", "2.0.0")],
            expected_fields: &[
                DirectSecurityAllPublications,
                Lifecycle,
                DirectDependencies,
                TransitiveDependencies,
                Compatibility,
                ResolvedVersions,
                DirectSecurityAssessment,
                Changelog,
                StatementClassification,
                RiskCoverage,
                MigrationGuides,
            ],
            expected_changes: "focused",
            expected_severity: None,
        };
        let text = input(json!({"registry":"npm","package_name":"example",
            "current_version":"1.0.0","target_version":"2.0.0","verbose":true,"skip_transitive_security":true}))
        .prepare()
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .text(UpgradeReviewTextOptions {
            syntax: UpgradeReviewSyntax::Cli,
            width: 80,
            color: false,
            verbose: true,
        });
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(
            words.contains(&format!("OPEN-1: {prose} | Title | fixed in 3.0.0")),
            "{text}"
        );
        for sentence in [disagreement, conflict] {
            assert!(words.matches(sentence).count() <= 1, "{text}");
        }
    }
}

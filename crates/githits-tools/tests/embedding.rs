use githits_tools::{
    ApiError, DataGroup, Format, PackageApi, PackageInfo, PackageRequest, PkgInfoInput, Target,
    TextOptions, ToolDefinition, ToolError, VulnerabilitySyntax, definitions, format_json,
    format_pkg_info_batch, format_pkg_info_json, format_text,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::time::{Duration, UNIX_EPOCH};

struct TestHost {
    registry: BTreeMap<&'static str, ToolDefinition>,
    api: TestApi<'static>,
}

impl TestHost {
    async fn call(&self, tool: &str, args: Value) -> Value {
        assert!(self.registry.contains_key(tool));
        let input: PkgInfoInput = serde_json::from_value(args).unwrap();
        let spec = &input.specs().unwrap()[0];
        let target = Target::parse(spec).unwrap();
        let result = target
            .run(&self.api, input.format, input.verbose)
            .await
            .unwrap();
        match input.format {
            Format::Text => json!(format_text(&result, TextOptions::default())),
            Format::Json => format_pkg_info_json(spec, Ok(&result)),
        }
    }
}

struct TestApi<'a> {
    groups: &'a [DataGroup],
    fixture: &'a str,
}

impl PackageApi for TestApi<'_> {
    async fn package_info(&self, request: PackageRequest<'_>) -> Result<PackageInfo, ApiError> {
        assert_eq!(request.groups, self.groups);
        Ok(serde_json::from_str(self.fixture).unwrap())
    }
}

const COMPACT: &[DataGroup] = &[
    DataGroup::Package,
    DataGroup::SelectedVersion,
    DataGroup::Downloads,
    DataGroup::GithubRepository,
    DataGroup::GithubAvailability,
    DataGroup::SecurityAssessment,
    DataGroup::SecuritySeverity,
    DataGroup::SecurityComponents,
    DataGroup::SecurityCoverageGaps,
    DataGroup::SecuritySourceChecks,
    DataGroup::RegistryRepository,
    DataGroup::RegistryLatestDifference,
    DataGroup::Lifecycle,
    DataGroup::LicenseInfo,
    DataGroup::AdvisoryHistory,
];
const SELECTED: &[DataGroup] = &[
    DataGroup::Package,
    DataGroup::SelectedVersion,
    DataGroup::Downloads,
    DataGroup::GithubRepository,
    DataGroup::GithubAvailability,
    DataGroup::SecurityAssessment,
    DataGroup::SecuritySeverity,
    DataGroup::SecurityComponents,
    DataGroup::SecurityCoverageGaps,
    DataGroup::SecuritySourceChecks,
    DataGroup::RegistryRepository,
    DataGroup::RegistryLatestDifference,
    DataGroup::Lifecycle,
    DataGroup::LicenseInfo,
    DataGroup::AdvisoryHistory,
    DataGroup::VersionRecovery,
];
const DETAILED: &[DataGroup] = &[
    DataGroup::Package,
    DataGroup::SelectedVersion,
    DataGroup::Downloads,
    DataGroup::GithubRepository,
    DataGroup::GithubAvailability,
    DataGroup::SecurityAssessment,
    DataGroup::SecuritySeverity,
    DataGroup::SecurityComponents,
    DataGroup::SecurityCoverageGaps,
    DataGroup::SecuritySourceChecks,
    DataGroup::RegistryRepository,
    DataGroup::RegistryLatestDifference,
    DataGroup::Lifecycle,
    DataGroup::LicenseEvidence,
    DataGroup::RecentAdvisories,
    DataGroup::ChangelogBody,
    DataGroup::VersionRecovery,
];
const LATEST: &[DataGroup] = &[
    DataGroup::Package,
    DataGroup::SelectedVersion,
    DataGroup::Downloads,
    DataGroup::GithubRepository,
    DataGroup::GithubAvailability,
    DataGroup::SecurityAssessment,
    DataGroup::SecuritySeverity,
    DataGroup::SecurityComponents,
    DataGroup::SecurityCoverageGaps,
    DataGroup::SecuritySourceChecks,
    DataGroup::RegistryRepository,
    DataGroup::RegistryLatestDifference,
    DataGroup::Lifecycle,
    DataGroup::LicenseEvidence,
    DataGroup::RecentAdvisories,
    DataGroup::RecentChangelogBodies,
];
fn with_artifacts(fields: &[DataGroup]) -> Vec<DataGroup> {
    let mut groups = fields.to_vec();
    groups.push(DataGroup::LicenseArtifacts);
    groups
}

const EXPRESS: &str = include_str!("../../githits-api/tests/fixtures/express-4.21.2.json");
const CORE_JS: &str = include_str!("core-js-2.6.12.json");
const MINIMAL: &str = r#"{
    "package": {"registry":"npm","name":"tiny","latest_version":"1.0.0"},
    "selected_version":{"requested_version":null,"resolved_version":"1.0.0","is_latest":true}
}"#;

#[test]
fn package_support_descriptors_preserve_their_first_sentences_and_prefixes() {
    let tools = definitions();
    for (name, sentence) in [
        (
            "pkg_info",
            "Assess package health, adoption and upstream security support for each release.",
        ),
        (
            "pkg_upgrade_review",
            "Compare package releases for advisories, breaking changes and upstream support.",
        ),
    ] {
        let tool = tools.iter().find(|tool| tool.name == name).unwrap();
        assert_eq!(tool.description.split_inclusive('.').next(), Some(sentence));
        assert!(sentence.len() <= 79);
        assert_eq!(
            tool.description.chars().take(80).collect::<String>(),
            format!("{sentence} ")
        );
    }
}

#[test]
fn pkg_info_accepts_one_input_form_and_caps_batches_at_thirty() {
    let input = |args| serde_json::from_value::<PkgInfoInput>(args).unwrap();
    let specs = vec!["npm:express"; 30];
    let batch = input(json!({"target":" ", "targets": specs}));
    assert_eq!(batch.specs().unwrap(), specs);
    let single = input(json!({"target":"npm:express", "targets":[]}));
    assert_eq!(single.specs().unwrap(), ["npm:express"]);
    for (args, message) in [
        (json!({}), "Pass a target or a nonempty targets array."),
        (
            json!({"target":"npm:react", "targets":["npm:express"]}),
            "Pass either target or targets, not both.",
        ),
        (
            json!({"targets": vec!["npm:express";31]}),
            "Package info batches accept 1 to 30 targets.",
        ),
    ] {
        assert_eq!(input(args).specs().unwrap_err().message, message);
    }
    assert!(serde_json::from_value::<PkgInfoInput>(json!({"target":null})).is_err());
}

#[tokio::test]
async fn a_host_registers_runs_and_formats_a_tool_through_the_library() {
    let host = TestHost {
        registry: definitions()
            .into_iter()
            .map(|tool| (tool.name, tool))
            .collect(),
        api: TestApi {
            groups: DETAILED,
            fixture: EXPRESS,
        },
    };
    let definition = &host.registry["pkg_info"];
    assert!(definition.input_schema.get("required").is_none());
    assert_eq!(
        definition.input_schema["properties"]["targets"]["items"]["type"],
        "string"
    );
    assert_eq!(
        definition.input_schema["properties"]["format"]["default"],
        "text"
    );
    assert!(definition.annotations.read_only);
    assert!(definition.annotations.open_world);
    assert!(definition.annotations.idempotent);
    assert!(!definition.annotations.destructive);
    let response = host
        .call(
            "pkg_info",
            json!({"target":"npm:express@4.21.2","format":"json"}),
        )
        .await;
    assert_eq!(response["results"].as_array().unwrap().len(), 1);
    assert_eq!(response["results"][0]["target"], "npm:express@4.21.2");
    let json = &response["results"][0]["info"];
    assert_eq!(json["registry"], "npm");
    assert!(json.to_string().starts_with(
        r#"{"registry":"npm","name":"express","requestedVersion":"4.21.2","version":"4.21.2","#
    ));
    assert_eq!(json["requestedVersion"], "4.21.2");
    assert_eq!(json["version"], "4.21.2");
    assert_eq!(json["downloads"]["refreshedAt"], "2026-12-07");
    assert_eq!(json["github"]["openIssues"], 269);
    assert_eq!(
        json["vulnerabilities"],
        json!({
            "total":0,"affectsSelectedVersion":false,"assessmentStatus":"NON_AFFECTING","unknownVulnerabilityCount":0
        })
    );
    assert_eq!(json["advisoryHistory"]["total"], 5);
    assert_eq!(
        json["selectedChangelog"]["entry"]["summary"],
        "* deps: path-to-regexp@0.1.12"
    );
    assert!(!json.as_object().unwrap().contains_key("licenseInfo"));
}

#[tokio::test]
async fn missing_facets_render_as_absent_and_unavailable() {
    let mut host = TestHost {
        registry: definitions()
            .into_iter()
            .map(|tool| (tool.name, tool))
            .collect(),
        api: TestApi {
            groups: COMPACT,
            fixture: MINIMAL,
        },
    };
    assert_eq!(
        host.call("pkg_info", json!({"target":"npm:tiny"})).await,
        "tiny @ 1.0.0\n\nVulnerabilities  Not available\n                 All versions: not available\n"
    );
    host.api.groups = LATEST;
    assert_eq!(
        host.call("pkg_info", json!({"target":"npm:tiny","format":"json"}))
            .await,
        json!({"results":[{"target":"npm:tiny","info":{"registry":"npm","name":"tiny","version":"1.0.0","latestVersion":"1.0.0"}}]})
    );
}

fn express(security: Value) -> Value {
    let mut fixture: Value = serde_json::from_str(EXPRESS).unwrap();
    for (field, value) in security.as_object().unwrap() {
        fixture["security"][field] = value.clone();
    }
    fixture
}

fn severity(high: u64, unscored: u64) -> Value {
    json!({"highest_score": if high > 0 { json!(7.5) } else { json!(null) },
        "critical":0,"high":high,"medium":0,"low":0,"unscored":unscored})
}

async fn overview(fixture: &Value, format: Format, verbose: bool) -> githits_tools::PackageResult {
    let groups = match (format, verbose) {
        (Format::Text, false) => SELECTED.to_vec(),
        (_, false) => DETAILED.to_vec(),
        (_, true) => with_artifacts(DETAILED),
    };
    Target::parse("npm:express@4.21")
        .unwrap()
        .run(
            &TestApi {
                groups: &groups,
                fixture: &fixture.to_string(),
            },
            format,
            verbose,
        )
        .await
        .unwrap()
}

fn overview_text(result: &githits_tools::PackageResult, syntax: VulnerabilitySyntax) -> String {
    format_text(
        result,
        TextOptions {
            width: 80,
            vulnerability_syntax: Some(syntax),
            ..TextOptions::default()
        },
    )
}

/// The lines of the Vulnerabilities field, unwrapped.
fn vulnerabilities(text: &str) -> String {
    let (_, field) = text.split_once("Vulnerabilities  ").unwrap();
    let field = field.split("\n\n").next().unwrap();
    field.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// One count for each part, most severe first, and one call for the rest.
#[tokio::test]
async fn the_vulnerabilities_field_counts_what_is_known_and_what_is_open() {
    let affected = json!({
        "affected_vulnerability_count":4,"selected_version_affected":true,
        "assessment_status":"affected","unknown_vulnerability_count":9,
        "affected_severity":severity(2, 1),"affected_malware_count":1,
        "undecided_bundled_advisory_count":5,"version_matched_bundled_advisory_count":3,
        "version_matched_bundled_severity":severity(3, 0),
        "component_coverage":[],"undecided_outside_components_count":1,
    });
    let clean = json!({
        "affected_vulnerability_count":0,"selected_version_affected":false,
        "assessment_status":"unknown","unknown_vulnerability_count":1,
        "affected_severity":severity(0, 0),"affected_malware_count":0,
        "undecided_bundled_advisory_count":0,"version_matched_bundled_advisory_count":0,
        "version_matched_bundled_severity":severity(0, 0),
        "component_coverage":[],"undecided_outside_components_count":1,
    });
    let with = |base: &Value, changes: Value| {
        let mut changed = base.clone();
        for (field, value) in changes.as_object().unwrap() {
            changed[field] = value.clone();
        }
        changed
    };
    let running = json!([{"component":"zlib","component_version":"1.2","platform":"any",
        "unresolved_advisory_count":2,"continuing_advisory_count":1}]);
    let report = "githits pkg vulns 'npm:express@4.21.2'";
    let all = "All versions: 5 known advisories for the package itself";
    for (security, expected) in [
        (
            affected.clone(),
            format!(
                "4 affect this version (1 malware, 2 high, 1 unrated) Advisories and fixes: {report} 3 more possibly affect bundled components (3 high). GitHits could not determine whether 2 other bundled advisories apply. GitHits could not determine whether 1 advisory applies to the package or to bundled files it could not identify. Reasons and IDs: {report} --verbose {all}"
            ),
        ),
        // Without possible matches the rest is "more", and running checks say so.
        (
            with(
                &affected,
                json!({"undecided_bundled_advisory_count":1,
                "version_matched_bundled_advisory_count":0,"undecided_outside_components_count":0,
                "component_coverage":running}),
            ),
            format!(
                "4 affect this version (1 malware, 2 high, 1 unrated) Advisories and fixes: {report} GitHits could not determine whether 1 more bundled advisory applies. Some bundled checks are still running; read again later. Reasons and IDs: {report} --verbose {all}"
            ),
        ),
        // With nothing affected, the call stands for the bundled remainder.
        (
            with(
                &clean,
                json!({"undecided_bundled_advisory_count":2,
                "version_matched_bundled_advisory_count":1,"undecided_outside_components_count":0,
                "version_matched_bundled_severity":severity(1, 0)}),
            ),
            format!(
                "None confirmed to affect this version 1 possibly affects bundled components (1 high). Reasons and IDs: {report} --verbose {all}"
            ),
        ),
        // The default report explains the package's own advisories.
        (
            clean.clone(),
            format!(
                "None confirmed to affect this version GitHits could not determine whether 1 advisory applies to the package or to bundled files it could not identify. Reasons and IDs: {report} {all}"
            ),
        ),
        (
            with(
                &clean,
                json!({"unknown_vulnerability_count":0,"assessment_status":"non_affecting",
                "undecided_outside_components_count":0}),
            ),
            format!("None known to affect this version {all}"),
        ),
    ] {
        let result = overview(&express(security), Format::Text, false).await;
        let text = overview_text(&result, VulnerabilitySyntax::Cli);
        assert_eq!(vulnerabilities(&text), expected);
        for line in text
            .lines()
            .filter(|line| line.contains("githits pkg vulns"))
        {
            assert!(line.contains(report), "a call stays on one line: {line}");
        }
    }
    let result = overview(&express(affected), Format::Text, false).await;
    let text = vulnerabilities(&overview_text(&result, VulnerabilitySyntax::Mcp));
    assert!(
        text.contains("Reasons and IDs: pkg_vulns target=\"npm:express@4.21.2\" verbose=true"),
        "{text}"
    );
}

/// A registry without vulnerability reports gets the count and no call.
#[tokio::test]
async fn zig_overview_counts_undecided_advisories_without_a_dead_end_call() {
    let mut fixture = express(json!({
        "assessment_status":"unsupported","unknown_vulnerability_count":1,
        "undecided_bundled_advisory_count":0,"undecided_outside_components_count":1,
    }));
    fixture["package"]["registry"] = json!("ZIG");
    let result = Target::parse("zig:gh/fixture/demo")
        .unwrap()
        .run(
            &TestApi {
                groups: COMPACT,
                fixture: &fixture.to_string(),
            },
            Format::Text,
            false,
        )
        .await
        .unwrap();
    let text = overview_text(&result, VulnerabilitySyntax::Cli);
    assert!(vulnerabilities(&text).contains("could not determine whether 1 advisory applies"));
    assert!(!text.contains("pkg vulns"), "{text}");
}

/// Only checks of the whole release print below the field. The count stands for
/// a bundled component's check, except in verbose text.
#[tokio::test]
async fn overview_checks_name_the_release_and_leave_advisories_to_the_report() {
    let gap = |message: &str, extra: Value| {
        let mut gap = json!({"check":"shipped_components","reason":"pending","message":message,
            "next_step":"Look again.","retry_at":null,"advisory_id":null,"advisory_count":null,
            "sample_advisory_ids":null,"progress":"stopped"});
        for (field, value) in extra.as_object().unwrap() {
            gap[field] = value.clone();
        }
        gap
    };
    let security = |bundled: u64| {
        json!({
            "assessment_status":"unknown","assessment_complete":false,
            "undecided_bundled_advisory_count":bundled,"undecided_outside_components_count":0,
            "component_coverage":[{"component":"zlib","component_version":"1.2","platform":"any",
                "unresolved_advisory_count":2,"continuing_advisory_count":0}],
            "coverage_gaps":[
                gap("One advisory is open.", json!({"advisory_id":"CVE-1"})),
                gap("Several advisories are open.", json!({"advisory_count":3})),
                gap("The archive is still read.", json!({"progress":"continuing"})),
                gap("The library was not read.", json!({"component":"zlib",
                    "component_version":"1.2","platform":"any"})),
            ],
        })
    };
    for (bundled, verbose, component) in [(2, false, 0), (0, false, 1), (2, true, 1)] {
        let result = overview(&express(security(bundled)), Format::Text, verbose).await;
        let text = overview_text(&result, VulnerabilitySyntax::Cli);
        assert!(!text.contains("advisory is open"), "{text}");
        assert!(!text.contains("advisories are open"), "{text}");
        let release =
            "\nIncomplete checks for this release\n  The archive is still read. Look again.";
        assert_eq!(text.matches(release).count(), 1, "{text}");
        assert_eq!(
            text.matches("The library was not read.").count(),
            component,
            "{text}"
        );
        assert!(vulnerabilities(&text).contains("; GitHits is still checking"));
    }
}

#[tokio::test]
async fn overview_json_has_the_counts_and_the_repository_state() {
    let mut fixture = express(json!({
        "affected_severity":severity(0, 0),"affected_malware_count":0,
        "undecided_bundled_advisory_count":5,"version_matched_bundled_advisory_count":3,
        "version_matched_bundled_severity":severity(3, 0),
        "coverage_gaps":[{"check":"release_metadata","reason":"pending","message":"Open.",
            "next_step":"Wait.","retry_at":null,"advisory_id":null,"advisory_count":null,
            "sample_advisory_ids":null,"progress":"request_again"}],
    }));
    fixture["package"]["github_repository"]["availability"] = json!("not_found");
    fixture["package"]["github_repository"]["availability_checked_at"] =
        json!("2026-12-02T03:04:05Z");
    fixture["package"]["github_repository"]["observed_at"] = json!("2026-11-01T03:04:05Z");
    let result = overview(&fixture, Format::Json, false).await;
    let json = format_pkg_info_json("npm:express@4.21", Ok(&result));
    let info = &json["results"][0]["info"];
    let own = &info["vulnerabilities"];
    assert_eq!(
        own["affectedSeveritySummary"],
        json!({"highestScore":null,"critical":0,"high":0,"medium":0,"low":0,"unscored":0})
    );
    assert_eq!(own["affectedMalwareCount"], 0);
    assert_eq!(own["undecidedBundledAdvisoryCount"], 5);
    assert_eq!(own["versionMatchedBundledAdvisoryCount"], 3);
    assert_eq!(own["versionMatchedBundledSeveritySummary"]["high"], 3);
    assert_eq!(own["coverageGaps"][0]["progress"], "REQUEST_AGAIN");
    assert_eq!(info["github"]["availability"], "NOT_FOUND");
    assert_eq!(
        info["github"]["availabilityCheckedAt"],
        "2026-12-02T03:04:05Z"
    );
    assert_eq!(info["github"]["observedAt"], "2026-11-01T03:04:05Z");
}

#[tokio::test]
async fn overview_text_explains_a_missing_or_replaced_repository() {
    for (state, address, expected) in [
        (
            "not_found",
            true,
            Some(
                "Not found on GitHub as of 2026-12-02 (made private or removed). Repository facts last read 2026-11-01.",
            ),
        ),
        (
            "not_found",
            false,
            Some(
                "Not found on GitHub as of 2026-12-02 (made private or removed). Repository facts last read 2026-11-01.",
            ),
        ),
        (
            "replaced",
            true,
            Some(
                "Another project uses this address as of 2026-12-02. Repository facts describe the original project, last read 2026-11-01.",
            ),
        ),
        ("available", true, None),
        ("later_value", true, None),
    ] {
        let mut fixture = express(json!({}));
        if !address {
            fixture["package"]["repository_url"] = json!(null);
        }
        let github = &mut fixture["package"]["github_repository"];
        github["availability"] = json!(state);
        github["availability_checked_at"] = json!("2026-12-02T03:04:05Z");
        github["observed_at"] = json!("2026-11-01T03:04:05Z");
        let result = overview(&fixture, Format::Text, false).await;
        let text = overview_text(&result, VulnerabilitySyntax::Cli);
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        match expected {
            Some(note) => assert_eq!(words.matches(note).count(), 1, "{text}"),
            None => assert!(!words.contains("as of 2026-12-02"), "{text}"),
        }
    }
}

#[tokio::test]
async fn a_batch_numbers_each_overview_and_keeps_its_errors() {
    let result = overview(&express(json!({})), Format::Text, false).await;
    let batch_text = format_pkg_info_batch(
        &[
            ("npm:express@4.21", Ok(result)),
            (
                "npm:missing-fixture",
                Err(ToolError::new("NOT_FOUND", "Package not found.", false)),
            ),
        ],
        Format::Text,
        TextOptions::default(),
    );
    assert!(batch_text.starts_with("Package info: 1/2 resolved\n\n[1] npm:express @ 4.21.2\n"));
    assert!(batch_text.ends_with("\n\n[2] npm:missing-fixture\nPackage not found."));
}

#[tokio::test]
async fn compact_and_verbose_share_lifecycle_projection_and_use_distinct_groups() {
    let target = Target::parse("npm:core-js@2.6.12").unwrap();
    let compact = target
        .run(
            &TestApi {
                groups: SELECTED,
                fixture: CORE_JS,
            },
            Format::Text,
            false,
        )
        .await
        .unwrap();
    let verbose = target
        .run(
            &TestApi {
                groups: &with_artifacts(DETAILED),
                fixture: CORE_JS,
            },
            Format::Text,
            true,
        )
        .await
        .unwrap();
    let options = || TextOptions {
        width: 80,
        now: UNIX_EPOCH + Duration::from_secs(1_800_000_000),
        ..TextOptions::default()
    };
    let text = format_text(&compact, options());
    assert_eq!(
        text,
        format_text(
            &compact,
            TextOptions {
                width: 0,
                ..options()
            }
        )
    );
    assert!(text.starts_with("core-js @ 2.6.12 | MIT\n"));
    assert!(text.contains("Deprecated: core-js@<3.23.3"));
    // The real 350-character reason is cut at its last sentence end within the limit.
    let prose = text.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(prose.contains("even if nothing is polyfilled. Full reason: --verbose."));
    assert!(!prose.contains("Some versions have"));
    let lifecycle = &format_json(&compact)["lifecycle"]["findings"][0];
    assert_eq!(lifecycle["kind"], "DEPRECATED");
    assert_eq!(lifecycle["reasonTruncated"], true);
    assert!(!lifecycle.as_object().unwrap().contains_key("source"));

    let text = format_text(&verbose, options());
    assert!(text.contains("Source: npm.deprecated (selected release)"));
    assert!(text.contains("Selected-release changelog"));
    assert!(text.contains("Published        6 years ago"));
    let lifecycle = &format_json(&verbose)["lifecycle"]["findings"][0];
    assert_eq!(lifecycle["source"], "npm.deprecated");
    assert!(
        !lifecycle
            .as_object()
            .unwrap()
            .contains_key("reasonTruncated")
    );
}

#[tokio::test]
async fn overview_preserves_support_and_registry_evidence_independently() {
    let mut fixture: Value = serde_json::from_str(CORE_JS).unwrap();
    let target = Target::parse("npm:core-js@2.6.12").unwrap();
    for (status, stale, end, expected) in [
        (
            "end_of_life",
            true,
            Some("2026-03-01"),
            "is unconfirmed. Stale evidence",
        ),
        ("supported", false, Some("2028-03-01"), "ends 2028-03-01."),
        ("conflicting", false, None, "is disputed."),
        (
            "end_of_life",
            false,
            None,
            "security support ended. Upstream security fixes",
        ),
        ("end_of_life", true, None, "is unconfirmed. Stale evidence"),
        ("supported", false, None, "is active."),
        ("supported", true, None, "is unconfirmed."),
        ("future_status", false, None, "is unconfirmed."),
    ] {
        fixture["selected_version"]["lifecycle"]["upstream_support"] = json!({
            "product":"Fixture","line":"2","version":"2.6.12","scope":"Security",
            "status":status,"ends_on":end,"stale":stale,
            "security_evidence":[{"source":"https://example.org/a","observed_at":"2026-01-02T03:04:05Z",
                "ends_on":"2026-03-01","authority":"publisher","method":"manual"}],
            "gaps":[{"source":"https://other.example.org","reason":"lookup_failed"}]
        });
        if end.is_none() {
            let support = &mut fixture["selected_version"]["lifecycle"]["upstream_support"];
            support["security_evidence"] = json!([]);
            support["status_evidence"] = json!([{"source":"https://example.org/a","observed_at":"2026-01-02T03:04:05Z","authority":"publisher","method":"manual","status":status}]);
        }
        let result = target
            .run(
                &TestApi {
                    groups: DETAILED,
                    fixture: &fixture.to_string(),
                },
                Format::Json,
                false,
            )
            .await
            .unwrap();
        let data = format_json(&result);
        let support = &data["lifecycle"]["upstreamSupport"];
        assert_eq!(support["endsOn"], json!(end));
        if end.is_none() {
            assert_eq!(
                support["statusEvidence"][0],
                json!({"source":"https://example.org/a","observedAt":"2026-01-02T03:04:05Z","status":status.to_ascii_uppercase()})
            );
        } else {
            assert!(support.get("statusEvidence").is_none());
        }
        assert_eq!(support["stale"], stale);
        assert_eq!(support["gaps"][0]["reason"], "LOOKUP_FAILED");
        let text = format_text(
            &result,
            TextOptions {
                width: 40,
                ..Default::default()
            },
        );
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(words.contains(expected), "{words}");
        assert_eq!(words.contains("stale, observed 2026-01-02"), stale);
        assert_eq!(text.matches("Deprecated:").count(), 1);
        assert!(!words.contains("ended 2026-03-01"));
    }
}

#[tokio::test]
async fn embedding_host_gets_the_same_mapped_error_envelope() {
    struct Limited;
    impl PackageApi for Limited {
        async fn package_info(&self, _: PackageRequest<'_>) -> Result<PackageInfo, ApiError> {
            Err(ApiError::RateLimited {
                retry_after_seconds: Some(12),
            })
        }
    }
    let target = Target::parse("npm:express").unwrap();
    let Err(error) = target.run(&Limited, Format::Json, false).await else {
        panic!("expected rate-limited tool error");
    };
    assert_eq!(
        serde_json::from_str::<Value>(&error.json()).unwrap(),
        json!({
            "error":"The public API rate limited the request.","code":"RATE_LIMITED","retryable":true,
            "details":{"retryAfterSeconds":12}
        })
    );
    assert!(error.text(80, None).contains("Try again in 12 seconds."));
}

#[tokio::test]
async fn pub_target_exposes_the_public_api_validation_reason() {
    struct Rejected(Option<&'static str>);
    impl PackageApi for Rejected {
        async fn package_info(&self, request: PackageRequest<'_>) -> Result<PackageInfo, ApiError> {
            assert_eq!(request.registry, "pub");
            Err(ApiError::InvalidRequest {
                code: Some("VALIDATION_ERROR".into()),
                detail: self.0.map(str::to_owned),
            })
        }
    }

    let target = Target::parse("pub:http").unwrap();
    let reason = "registry: must be a supported registry.";
    let fallback = "The public API rejected the request.";
    for (detail, message) in [
        (Some(reason), reason),
        (
            Some("registry: is not supported by dependency analysis."),
            "Registry 'pub' is not supported by dependency analysis.",
        ),
        (
            Some("registry: pub is not supported by dependency analysis."),
            "registry: pub is not supported by dependency analysis.",
        ),
        (Some(" \t"), fallback),
        (None, fallback),
    ] {
        let Err(error) = target.run(&Rejected(detail), Format::Json, false).await else {
            panic!("expected invalid request tool error");
        };
        assert_eq!(
            serde_json::from_str::<Value>(&error.json()).unwrap(),
            json!({
                "error":message,
                "code":"INVALID_ARGUMENT",
                "retryable":false,
                "details":{"apiCode":"VALIDATION_ERROR"}
            })
        );
        assert_eq!(error.text(80, None), message);
    }
}

#[tokio::test]
async fn distinguishes_a_missing_credential_from_api_authentication_rejection() {
    use githits_tools::{ApiClient, Url};
    let api = ApiClient::new(
        Url::parse("http://127.0.0.1:1").unwrap(),
        || Err(ApiError::MissingCredential),
        |_| panic!("missing local credentials must prevent an HTTP request"),
    )
    .unwrap();
    let target = Target::parse("npm:express").unwrap();
    let Err(error) = target.run(&api, Format::Text, false).await else {
        panic!("expected local authentication error");
    };
    assert_eq!(error.code, "AUTH_REQUIRED");
    assert_eq!(error.details, Some(json!({"authSource": "local"})));
    assert_eq!(
        error.text(80, Some("Run githits login.")),
        "No local GitHits authentication token found.\n\nRun githits login."
    );
}

#[tokio::test]
async fn renders_version_recovery_with_the_host_action() {
    struct Unpublished;
    impl PackageApi for Unpublished {
        async fn package_info(&self, _: PackageRequest<'_>) -> Result<PackageInfo, ApiError> {
            Err(ApiError::VersionNotFound {
                latest_version: None,
                detail: None,
                available_versions: (1..=6)
                    .rev()
                    .map(|number| format!("{number}.0.0"))
                    .collect(),
            })
        }
    }
    let target = Target::parse("npm:express@99.0.0").unwrap();
    let Err(error) = target.run(&Unpublished, Format::Text, false).await else {
        panic!("expected version not found");
    };
    let error = error.with_version_retry(|target| format!("Try: git-test pkg info {target}"));
    let text = error.text(80, None);
    assert!(text.starts_with("Version not found: npm:express@99.0.0.\n"));
    assert!(error.text(18, None).contains("\nnpm:express@99.0.0.\n"));
    assert!(text.contains("Did you mean 6.0.0, 5.0.0, 4.0.0, 3.0.0, 2.0.0 (+1 more)?"));
    assert!(text.ends_with("Try: git-test pkg info npm:express@6.0.0"));
    let json: Value = serde_json::from_str(&error.json()).unwrap();
    assert_eq!(
        json["details"]["action"],
        "Try: git-test pkg info npm:express@6.0.0"
    );
    assert_eq!(
        json["details"]["availablePackageVersions"]
            .as_array()
            .unwrap()
            .len(),
        6
    );
}

#[tokio::test]
async fn changelog_identity_is_the_resolved_release_even_when_the_source_tag_differs() {
    let target = Target::parse("npm:express@4.21.2").unwrap();
    for version in [Value::Null, json!("v4.21.2")] {
        let mut fixture: Value = serde_json::from_str(EXPRESS).unwrap();
        fixture["selected_version"]["changelog"]["entry"]["version"] = version;
        let fixture = fixture.to_string();
        let api = TestApi {
            groups: &with_artifacts(DETAILED),
            fixture: &fixture,
        };
        let output = target.run(&api, Format::Json, true).await.unwrap();
        assert_eq!(
            format_json(&output)["selectedChangelog"]["entry"]["version"],
            "4.21.2"
        );
        assert!(format_text(&output, TextOptions::default()).contains("\n  4.21.2  2024-12-05"));
    }
}

#[test]
fn validates_registry_qualified_specs_and_normalizes_the_cargo_alias() {
    let target = Target::parse("npm:@types/node@22.0.0").unwrap();
    assert_eq!(target.name, "@types/node");
    assert_eq!(target.version.as_deref(), Some("22.0.0"));
    assert_eq!(Target::parse("cargo:serde").unwrap().registry, "crates");
    assert_eq!(Target::parse("npm:@types/node").unwrap().version, None);
    assert_eq!(
        Target::parse("other:thing").unwrap_err().code,
        "INVALID_ARGUMENT"
    );
    for spec in ["", "express", "npm:", "npm:express@", "npm: .."] {
        assert_eq!(Target::parse(spec).unwrap_err().code, "INVALID_ARGUMENT");
    }
}

#[tokio::test]
async fn blank_research_never_resolves_embedding_credentials() {
    use githits_tools::{ApiClient, ResearchRequest, ResearchSourceFormat, Url, run_research};
    let client = ApiClient::new(
        Url::parse("http://127.0.0.1:1").unwrap(),
        || panic!("invalid input should not resolve credentials"),
        |_| panic!("invalid input should not submit"),
    )
    .unwrap();
    for (question, target, thread_id) in [
        ("\u{feff}", None, None),
        ("why", Some("\u{85}".to_owned()), None),
        ("why", None, Some(" ".to_owned())),
    ] {
        let request = ResearchRequest {
            question: question.to_owned(),
            target,
            thread_id,
            source_format: ResearchSourceFormat::Mcp,
        };
        let failure = run_research(&client, &request, |_| {}, false)
            .await
            .err()
            .unwrap();
        assert_eq!(failure.error.code, "INVALID_ARGUMENT");
    }
}

#[tokio::test]
async fn detailed_overview_projects_license_and_history_without_claiming_release_matches() {
    let mut fixture: Value = serde_json::from_str(MINIMAL).unwrap();
    fixture["security"] = json!({"selected_version_affected":false,"affected_vulnerability_count":0,"assessment_status":"non_affecting","unknown_vulnerability_count":0});
    fixture["advisory_history"] = json!({"total":4,"recent":[
        {"advisory_source":"osv","osv_id":"GHSA-one","severity_score":9.0,"published_at":"2026-01-03T02:03:04Z","summary":"a\u{1b}[31m"},
        {"severity_score":0,"summary":"no score"},{}
    ]});
    let release = &mut fixture["selected_version"];
    release["license_info"] = json!({"identified_expression":null,"display_value":"MIT","release_value":null,"kind":"context","scope":"repository","status":"classified","explanation":"Repository only","limitations":[{"code":"relationship_unresolved","source":"repository","message":"No release match was established for the package with the supplied repository data and license expression."}],"policy_evidence":{"basis":"provider_detection","terms":["MIT"],"references":[{"label":"source"}]}});
    release["recent_changelogs"] = json!([{"version":"1.0.0","body":"\n## Changes to the route parser\nmore","published_at":"2026-01-03T00:00:00Z"},{"version":null,"normalized_version":"0.9.0"},{"version":null}]);
    let target = Target::parse("npm:tiny").unwrap();
    let result = target
        .run(
            &TestApi {
                groups: &with_artifacts(LATEST),
                fixture: &fixture.to_string(),
            },
            Format::Text,
            true,
        )
        .await
        .unwrap();
    let data = format_json(&result);
    assert_eq!(
        data["licenseInfo"].get("identifiedExpression"),
        Some(&Value::Null)
    );
    assert!(data["licenseInfo"].get("releaseValue").is_none());
    assert_eq!(data["license"], "MIT");
    assert_eq!(
        data["licenseInfo"]["limitations"][0]["code"],
        "RELATIONSHIP_UNRESOLVED"
    );
    assert_eq!(
        data["licenseInfo"]["policyEvidence"]["references"][0],
        json!({"label":"source"})
    );
    assert_eq!(
        data["advisoryHistory"]["recent"],
        data["vulnerabilities"]["recent"]
    );
    assert_eq!(
        data["advisoryHistory"]["recent"][0]["severityLabel"],
        "critical"
    );
    assert_eq!(
        data["advisoryHistory"]["recent"][1],
        json!({"summary":"no score","severity":0.0})
    );
    assert_eq!(
        data["advisoryHistory"]["recent"].as_array().unwrap().len(),
        2
    );
    assert_eq!(
        data["recentChanges"],
        json!([{"version":"1.0.0","summary":"Changes to the route parser","date":"2026-01-03"},{"version":"0.9.0"}])
    );
    let text = format_text(
        &result,
        TextOptions {
            width: 40,
            ..Default::default()
        },
    );
    assert!(text.contains("Identified expression: unresolved"));
    assert!(
        text.split_once("License evidence")
            .unwrap()
            .1
            .split_once("dvisories for the package itself (")
            .unwrap()
            .0
            .lines()
            .all(|line| line.len() <= 40)
    );
    assert!(text.contains("  critical  GHSA-one  2026-01-03\n    "));
    assert!(text.contains(
        "Recent changes\n  1.0.0  2026-01-03  Changes to the\n                     route parser"
    ));
    assert!(!text.contains('\u{1b}'));
    fixture["selected_version"]["requested_version"] = json!("1.0.0");
    fixture["selected_version"]["license"] = json!("MIT");
    let target = Target::parse("npm:tiny@1.0.0").unwrap();
    let result = target
        .run(
            &TestApi {
                groups: DETAILED,
                fixture: &fixture.to_string(),
            },
            Format::Json,
            false,
        )
        .await
        .unwrap();
    let data = format_json(&result);
    assert!(data.get("license").is_none());
    assert!(data.get("recentChanges").is_none());
    assert!(data["vulnerabilities"].get("recent").is_none());
    assert_eq!(data["advisoryHistory"]["total"], 4);
    let text = format_pkg_info_batch(
        &[("npm:tiny@1.0.0", Ok(result))],
        Format::Text,
        TextOptions::default(),
    );
    assert!(text.contains("License context  MIT"));
    assert!(!text.contains("License evidence"));
}

#[tokio::test]
async fn facet_retry_guidance_follows_the_reported_flag_and_existing_message() {
    for (retryable, detail, expected) in [
        (Some(true), "Lookup timed out.", 1),
        (Some(true), "Lookup timed out. Try again.", 1),
        (Some(true), "Retry after refresh.", 0),
        (Some(false), "Lookup failed.", 0),
        (None, "Lookup failed.", 0),
    ] {
        let mut fixture: Value = serde_json::from_str(MINIMAL).unwrap();
        fixture["facet_errors"] = json!([{
            "facet":"security","code":"UPSTREAM_ERROR","detail":detail,"retryable":retryable
        }]);
        let result = Target::parse("npm:tiny")
            .unwrap()
            .run(
                &TestApi {
                    groups: COMPACT,
                    fixture: &fixture.to_string(),
                },
                Format::Text,
                false,
            )
            .await
            .unwrap();
        let text = format_text(
            &result,
            TextOptions {
                width: 40,
                ..Default::default()
            },
        );
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(words.contains(detail));
        assert_eq!(words.matches("Try again.").count(), expected, "{text}");
    }
}

#[tokio::test]
async fn overview_distinguishes_registry_provenance_and_an_incomplete_assessment() {
    let mut fixture: Value = serde_json::from_str(MINIMAL).unwrap();
    fixture["selected_version"]["registry_repository"] = json!({
        "id":"maven:central","name":"Maven Central","url":"https://repo1.maven.org/maven2"
    });
    fixture["package"]["registry"] = json!("maven");
    fixture["security"] = json!({
        "selected_version_affected":false,"affected_vulnerability_count":0,
        "assessment_status":"non_affecting","unknown_vulnerability_count":0,
        "assessment_complete":false,"assessment_reasons":["invalid_range"]
    });
    let target = Target::parse("maven:tiny").unwrap();
    let wire = fixture.to_string();
    let report = target
        .run(
            &TestApi {
                groups: COMPACT,
                fixture: &wire,
            },
            Format::Text,
            false,
        )
        .await
        .unwrap();
    let text = format_text(&report, TextOptions::default());
    assert!(text.contains("Package registry  Maven Central (https://repo1.maven.org/maven2)"));
    assert!(text.contains("Vulnerabilities   None confirmed to affect this version"));
    assert!(text.contains("Advisory range could not be evaluated."));
    let report = target
        .run(
            &TestApi {
                groups: LATEST,
                fixture: &wire,
            },
            Format::Json,
            false,
        )
        .await
        .unwrap();
    let info = format_json(&report);
    assert_eq!(
        info["registryRepository"],
        fixture["selected_version"]["registry_repository"]
    );
    assert_eq!(info["vulnerabilities"]["assessmentComplete"], false);
    assert_eq!(
        info["vulnerabilities"]["assessmentReasons"],
        json!(["INVALID_RANGE"])
    );
    assert!(info["vulnerabilities"].get("coverageGaps").is_none());
    fixture["security"]["assessment_complete"] = json!(true);
    fixture["security"]["assessment_reasons"] = json!([]);
    let wire = fixture.to_string();
    let report = target
        .run(
            &TestApi {
                groups: LATEST,
                fixture: &wire,
            },
            Format::Json,
            false,
        )
        .await
        .unwrap();
    assert_eq!(
        format_json(&report)["vulnerabilities"]["assessmentReasons"],
        json!([])
    );
}

#[tokio::test]
async fn default_selection_explains_registry_latest_without_reselecting_a_version() {
    let target = Target::parse("npm:tiny").unwrap();
    for (reason, latest, explanation) in [
        (
            "deprecated",
            "2.0.0",
            "latest 2.0.0 is deprecated; showing 1.0.0 (what npm installs)",
        ),
        (
            "prerelease_excluded",
            "1.0.0",
            "latest 1.0.0 is a prerelease; no default release; installing it requires an explicit version",
        ),
        (
            "yanked",
            "1.0.0",
            "latest 1.0.0 is yanked; no default release",
        ),
    ] {
        let mut fixture: Value = serde_json::from_str(MINIMAL).unwrap();
        fixture["security"] = json!({
            "selected_version_affected":false,"affected_vulnerability_count":0,
            "assessment_status":"non_affecting","unknown_vulnerability_count":0
        });
        fixture["selected_version"]["registry_latest_difference"] =
            json!({"version":latest,"reason":reason});
        let wire = fixture.to_string();
        let report = target
            .run(
                &TestApi {
                    groups: COMPACT,
                    fixture: &wire,
                },
                Format::Text,
                false,
            )
            .await
            .unwrap();
        let text = format_text(
            &report,
            TextOptions {
                width: 40,
                ..Default::default()
            },
        );
        assert!(
            text.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .contains(explanation),
            "{text}"
        );
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(words.contains("Vulnerabilities None known to affect this version"));
        let info = format_json(&report);
        assert!(info["vulnerabilities"].get("affectsLatest").is_none());
        assert_eq!(info["vulnerabilities"]["affectsSelectedVersion"], false);
        assert_eq!(
            info["registryLatestDifference"],
            json!({"version":latest,"reason":reason.to_ascii_uppercase()})
        );
        assert_eq!(info["version"], "1.0.0");
    }
}

#[tokio::test]
async fn overview_text_leaves_advisory_checks_to_the_report_and_json_keeps_them() {
    let mut fixture: Value = serde_json::from_str(MINIMAL).unwrap();
    let gaps: Vec<_> = ["A","B","C","D"].into_iter().map(|id| json!({
        "advisory_count":null,"sample_advisory_ids":null,"check":"package_version_ranges","reason":"invalid_range","advisory_id":id,
        "message":format!("{id} — Invalid range."),"next_step":"Check the release.","retry_at":null
    })).collect();
    fixture["security"] = json!({
        "selected_version_affected":true,"affected_vulnerability_count":39,
        "assessment_status":"affected","unknown_vulnerability_count":0,
        "assessment_complete":false,"assessment_reasons":["invalid_range"],"coverage_gaps":gaps,
        "source_checks":[{"source":"osv_packages","status":"found","refresh":"partial",
            "last_success_at":"2026-01-02T00:00:00Z","last_full_success_at":"2026-01-01T00:00:00Z"}]
    });
    let wire = fixture.to_string();
    let target = Target::parse("npm:tiny").unwrap();
    let compact = target
        .run(
            &TestApi {
                groups: COMPACT,
                fixture: &wire,
            },
            Format::Text,
            false,
        )
        .await
        .unwrap();
    let detailed = target
        .run(
            &TestApi {
                groups: &with_artifacts(LATEST),
                fixture: &wire,
            },
            Format::Json,
            true,
        )
        .await
        .unwrap();
    assert_eq!(
        format_json(&compact)["vulnerabilities"]["corpusChecks"],
        json!({
            "OSV_PACKAGES":{"state":"READ","refresh":"PARTIAL"}
        })
    );
    let single = format_text(&compact, TextOptions::default());
    assert!(
        single.contains("Advisory sources: records found in OSV (last update incomplete)."),
        "{single}"
    );
    assert!(!single.contains("Invalid range."), "{single}");
    let text = format_pkg_info_batch(
        &[("npm:tiny", Ok(compact))],
        Format::Text,
        TextOptions::default(),
    );
    assert!(!text.contains("Invalid range."), "{text}");
    let verbose = format_text(&detailed, TextOptions::default());
    assert!(!verbose.contains("Invalid range."), "{verbose}");
    let data = format_json(&detailed);
    assert!(verbose.contains("OSV: records found (last update incomplete); last updated 2026-01-02 00:00Z,\n  last full import 2026-01-01 00:00Z"), "{verbose}");
    assert_eq!(
        data["vulnerabilities"]["corpusChecks"],
        json!([{
            "corpus":"OSV_PACKAGES","state":"READ","acquisitionStatus":"PARTIAL",
            "lastSuccessAt":"2026-01-02T00:00:00Z","lastFullSuccessAt":"2026-01-01T00:00:00Z"
        }])
    );
    let gaps = data["vulnerabilities"]["coverageGaps"].as_array().unwrap();
    assert_eq!(gaps.len(), 4);
    assert_eq!(
        gaps[3],
        json!({"check":"package_version_ranges","reason":"invalid_range","message":"D — Invalid range.","nextStep":"Check the release."})
    );
}

#[tokio::test]
async fn explicit_latest_keeps_registry_ordering_evidence() {
    let wire = json!({
        "package":{"registry":"go","name":"github.com/coreos/etcd"},
        "selected_version":{"requested_version":"latest","resolved_version":"v3.3.27+incompatible",
          "is_latest":false,"registry_latest_difference":{"version":"v2.3.8+incompatible","reason":"native_ordering"}}
    }).to_string();
    let report = Target::parse("go:github.com/coreos/etcd@latest")
        .unwrap()
        .run(
            &TestApi {
                groups: SELECTED,
                fixture: &wire,
            },
            Format::Text,
            false,
        )
        .await
        .unwrap();
    let text = format_text(&report, TextOptions::default());
    assert!(
        text.contains("latest v2.3.8+incompatible is lower in the registry's release ordering")
    );
    assert_eq!(
        format_json(&report)["registryLatestDifference"]["reason"],
        "NATIVE_ORDERING"
    );
}

#[tokio::test]
async fn incomplete_overviews_show_retry_guidance_once_and_avoid_generic_duplicates() {
    let retry = json!({"advisory_count":null,"sample_advisory_ids":null,"check":"release_metadata","reason":"pending","message":"Waiting.",
        "next_step":"Check later.","retry_at":"2026-12-17T14:30:00Z","advisory_id":null});
    let target = Target::parse("npm:tiny").unwrap();
    for (status, reasons, gaps, unknown, expected) in [
        (
            "non_affecting",
            json!([]),
            json!([retry, retry]),
            0,
            Some("Waiting. Check later (retry after 2026-12-17 14:30 UTC)."),
        ),
        (
            "unknown",
            json!([]),
            json!([]),
            0,
            Some("Some advisory results could not be determined."),
        ),
        (
            "unsupported",
            json!(["unsupported_native_corpus"]),
            json!([]),
            0,
            None,
        ),
        ("unknown", json!([]), json!([]), 1, None),
    ] {
        let mut fixture: Value = serde_json::from_str(MINIMAL).unwrap();
        fixture["security"] = json!({
            "selected_version_affected":false,"affected_vulnerability_count":0,
            "assessment_status":status,"unknown_vulnerability_count":unknown,
            "assessment_complete":false,"assessment_reasons":reasons,"coverage_gaps":gaps
        });
        let wire = fixture.to_string();
        let report = target
            .run(
                &TestApi {
                    groups: COMPACT,
                    fixture: &wire,
                },
                Format::Text,
                false,
            )
            .await
            .unwrap();
        let text = format_text(&report, TextOptions::default());
        if let Some(expected) = expected {
            assert_eq!(text.matches(expected).count(), 1, "{text}");
        } else {
            assert!(!text.contains("Some advisory results"));
            assert!(!text.contains("Advisory corpus coverage"));
        }
    }
}

#[tokio::test]
async fn license_observations_keep_repository_paths_and_archive_coordinates_exact() {
    use githits_tools::ReadSyntax;
    let mut fixture: Value = serde_json::from_str(MINIMAL).unwrap();
    let sha = "0123456789abcdef0123456789abcdef01234567";
    let target = format!("github:example/project@{sha}");
    let long = "🦀".repeat(205);
    let url = format!("https://example.org/{}", "u".repeat(210));
    fixture["selected_version"]["license_info"] = json!({
        "identified_expression":null, "kind":"context", "status":"classified", "limitations":[], "explanation":"No expression",
        "publisher":[
            {"field":"license","scope":"FUTURE_SCOPE","statements":["License text","https://example.org/license"]},
            {"field":"licenses","scope":"repository_manifest","statements":[]},
            {"field":"license","scope":"release","statements":[long,url]}
        ],
        "inspection":{"status":"future_state","causes":["http_error","404"]},
        "repository":{"repository_url":"https://github.com/example/project","commit_sha":sha,"status":"future_status",
            "blockers":["LICENSES","block\u{7f}er"],"files":[{"target":target,"path":"licenses/  NOTICE"},{"target":target,"path":"-file:12"},{"target":target,"path":null},{"target":target,"path":"a\u{85}\"b"}]},
        "artifacts":[{"archive_url":"https://example.org/pkg.zip","archive_sha256":"a".repeat(64),"files":[
            {"available":true,"path":"./License  Terms.txt"},
            {"available":false,"path":null},
            {"available":false,"path":"x\u{85}y"}
        ]},{"archive_url":"https://example.org/unknown.zip","archive_sha256":null,
            "files":[{"available":false,"path":null}]}]
    });
    let package = Target::parse("npm:tiny").unwrap();
    let result = package
        .run(
            &TestApi {
                groups: &with_artifacts(LATEST),
                fixture: &fixture.to_string(),
            },
            Format::Json,
            true,
        )
        .await
        .unwrap();
    let data = format_json(&result);
    let info = &data["licenseInfo"];
    let rows = &info["publisherEvidence"]["observations"];
    assert_eq!(
        rows[1]["observation"],
        json!({"field":"licenses","scope":"REPOSITORY_MANIFEST","statements":[]})
    );
    assert_eq!(rows[2]["observation"]["statements"][0], long);
    assert_eq!(
        info["repositoryInspectionAttempt"],
        json!({"state":"future_state","cause":["http_error","404"]})
    );
    let repo = &info["repositoryEvidence"];
    assert_eq!(repo["fileSelection"]["blockers"][0]["path"], "LICENSES");
    assert_eq!(
        repo["files"][0]["readTarget"],
        json!({"target":target,"path":"licenses/  NOTICE"})
    );
    assert_eq!(
        repo["files"][2]["readTarget"].get("path"),
        Some(&Value::Null)
    );
    assert_eq!(
        info["publishedArtifacts"][1]["files"][0]["retrieval"].get("archiveSha256"),
        Some(&Value::Null)
    );
    let archive = &info["publishedArtifacts"][0];
    assert_eq!(archive["archiveUrl"], "https://example.org/pkg.zip");
    assert_eq!(
        archive["files"][1],
        json!({
            "originalAvailable":false, "retrieval":{"path":null,"archiveSha256":"a".repeat(64)}
        })
    );
    let file = &archive["files"][0];
    assert_eq!(
        file,
        &json!({"originalAvailable":true,"retrieval":{"path":"./License  Terms.txt","archiveSha256":"a".repeat(64)}})
    );
    for (syntax, hint, action) in [
        (
            ReadSyntax::Cli,
            "--json",
            format!("githits read '{target}' 'licenses/  NOTICE'"),
        ),
        (
            ReadSyntax::Mcp,
            r#"format="json""#,
            format!(r#"read target="{target}" path="licenses/  NOTICE""#),
        ),
    ] {
        let text = format_text(
            &result,
            TextOptions {
                read_syntax: syntax,
                ..Default::default()
            },
        );
        assert!(text.contains("Publisher license (FUTURE_SCOPE): License text"));
        assert!(text.contains(&url));
        assert!(text.contains(&"🦀".repeat(160)));
        assert!(!text.contains(&long));
        assert!(text.contains(hint));
        assert!(text.contains(&action));
        if syntax == ReadSyntax::Cli {
            assert!(text.contains("--literal-path -- '-file:12'"));
        }
        assert!(text.contains(r#"Repository file: "a\u0085\"b""#));
        assert_eq!(
            text.matches("read target=").count() + text.matches("githits read ").count(),
            2
        );
        assert!(text.contains(r#"Blocking path: "block\u007fer""#));
        assert!(text.contains(r#"Member: "x\u0085y""#));
        assert!(text.contains(r#"Member: "./License  Terms.txt" (original available)"#));
        assert!(text.contains("Member: path unavailable (original unavailable)"));
        assert!(text.contains("Recorded checkout: future_state / http_error / 404"));
        assert!(text.contains("Archive SHA-256: unavailable"));
        assert!(!text.contains("reader revision"));
    }
    let license = &mut fixture["selected_version"]["license_info"];
    license["publisher"] = json!([]);
    license["inspection"] = Value::Null;
    license["repository"] = Value::Null;
    license.as_object_mut().unwrap().remove("artifacts");
    let result = package
        .run(
            &TestApi {
                groups: LATEST,
                fixture: &fixture.to_string(),
            },
            Format::Json,
            false,
        )
        .await
        .unwrap();
    let info = &format_json(&result)["licenseInfo"];
    assert_eq!(info["publisherEvidence"], json!({"observations":[]}));
    assert_eq!(info.get("repositoryInspectionAttempt"), Some(&Value::Null));
    assert_eq!(info.get("repositoryEvidence"), Some(&Value::Null));
    assert!(info.get("publishedArtifacts").is_none());
}

#[tokio::test]
async fn overview_disagreement_does_not_change_completeness() {
    let mut fixture: Value = serde_json::from_str(MINIMAL).unwrap();
    fixture["package"]["name"] = json!("@scope/a-package-name-longer-than-forty-columns");
    fixture["security"] = json!({"selected_version_affected":true,"affected_vulnerability_count":1,"assessment_status":"affected","unknown_vulnerability_count":0,"assessment_complete":true,"assessment_reasons":["reviewed_fix_disagreement","future_reason"]});
    fixture["security"]["source_checks"] =
        json!([{"source":"osv_packages","status":"found","refresh":null}]);
    let report = Target::parse("npm:@scope/a-package-name-longer-than-forty-columns")
        .unwrap()
        .run(
            &TestApi {
                groups: COMPACT,
                fixture: &fixture.to_string(),
            },
            Format::Text,
            false,
        )
        .await
        .unwrap();
    let embedded = format_text(&report, TextOptions::default());
    assert!(!embedded.contains("githits pkg vulns") && !embedded.contains("pkg_vulns"));
    assert_eq!(embedded.matches("GitHub's reviewed advisory").count(), 1);
    use githits_tools::VulnerabilitySyntax::{Cli, Mcp};
    for syntax in [Cli, Mcp] {
        for width in [40, 80] {
            let text = format_text(
                &report,
                TextOptions {
                    width,
                    vulnerability_syntax: Some(syntax),
                    ..Default::default()
                },
            );
            let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(
                words.contains(
                    "Advisory sources: records found in OSV. GitHub and the project disagree"
                ),
                "{text}"
            );
            assert_eq!(
                words
                    .matches("GitHub and the project disagree about fixes in this version.")
                    .count(),
                1,
                "{text}"
            );
            assert!(
                text.contains(if syntax == Cli {
                    "githits pkg vulns npm:@scope/a-package-name-longer-than-forty-columns@1.0.0"
                } else {
                    r#"pkg_vulns target="npm:@scope/a-package-name-longer-than-forty-columns@1.0.0""#
                }),
                "{words}"
            );
            assert!(!words.contains("incomplete") && !words.contains("future_reason"));
        }
    }
}

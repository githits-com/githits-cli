use githits_tools::{
    Format, SearchApi, SearchError, SearchGroup, SearchInput, SearchObservation, SearchOutcome,
    SearchRequest, SearchStatusInput, SearchSyntax, SearchTextOptions,
};
use serde_json::{Value, json};

struct Api(Value, bool);

impl Api {
    fn check_groups(&self, groups: &[SearchGroup]) {
        assert_eq!(groups.contains(&SearchGroup::ResultsWithHighlights), self.1);
        assert!(groups.contains(&SearchGroup::DocumentationPreview));
        assert!(groups.contains(&SearchGroup::Read));
        assert!(groups.contains(&SearchGroup::LocatorDetails));
    }
}

impl SearchApi for Api {
    async fn search(
        &self,
        _request: &SearchRequest,
        groups: &[SearchGroup],
    ) -> Result<SearchObservation, SearchError> {
        self.check_groups(groups);
        Ok(serde_json::from_value(self.0.clone()).unwrap())
    }

    async fn search_status(
        &self,
        _search_ref: &str,
        _wait_timeout_ms: u32,
        groups: &[SearchGroup],
    ) -> Result<SearchObservation, SearchError> {
        self.check_groups(groups);
        Ok(serde_json::from_value(self.0.clone()).unwrap())
    }
}

async fn start(observation: Value, target: &str, lane: &str) -> SearchOutcome {
    let input: SearchInput =
        serde_json::from_value(json!({"query":"router","target":target,"source":lane})).unwrap();
    input
        .prepare(SearchSyntax::Mcp)
        .unwrap()
        .run(
            &Api(observation, false),
            Format::Text,
            SearchTextOptions::default(),
        )
        .await
        .unwrap()
}

async fn status(observation: Value) -> SearchOutcome {
    let input = SearchStatusInput {
        search_ref: "fixture/with space".into(),
        wait_timeout_ms: None,
    };
    input
        .prepare(SearchSyntax::Mcp)
        .unwrap()
        .run(
            &Api(observation, false),
            Format::Text,
            SearchTextOptions::default(),
        )
        .await
        .unwrap()
}

fn row(source: &str, target: &str, status: &str, count: u32) -> Value {
    json!({
        "source":source,"target_label":target,"requested_target_label":target,"code_index_state":status,
        "result_count":count,"ignored_filters":[],"incompatible_filters":[],"ignored_query_features":[],"incompatible_query_features":[],
        "applied_filters":[],"applied_query_features":[],"suggested_site_targets":[],"suggested_site_targets_truncated":false,"contributors":[]
    })
}

#[tokio::test]
async fn empty_search_tells_the_caller_what_was_searched_and_how_to_rewrite() {
    let outcome = start(json!({
        "completed":true,"selected_fields":["results","sources"],"query_warnings":[],
        "result":{"query":"router","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},
        "partial_results":false,"source_status":[row("code", "npm:example@1", "current", 0)]}
    }), "npm:example@1", "code").await;
    let plain = outcome.text(SearchTextOptions {
        syntax: SearchSyntax::Cli,
        ..SearchTextOptions::default()
    });
    assert_eq!(
        plain,
        "No results found.\n\n- npm:example@1\n  searched: code\n\nFollow-up:\n  Try: shorten or broaden query; use --source symbol; use githits grep."
    );
    let mcp = outcome.text(SearchTextOptions::default());
    assert!(mcp.ends_with(r#"Try: shorten or broaden query; use source="symbol"; use grep."#));
}

#[tokio::test]
async fn active_and_terminal_observations_produce_distinct_recovery() {
    let mut observation = json!({
        "completed":false,"status":"indexing","search_ref":"fixture/with space","selected_fields":["results","progress"],"query_warnings":[],
        "progress":{"targets_ready":0,"targets_total":1,"elapsed_ms":20,"query":"router","sources":["code"],"requested_sources":["code"],
        "requested_targets":[],"filters":{},"targets":[{
            "requested":"npm:example@1","freshness":"pending","available_versions":[],"available_refs":[],"suggested_refs":[],
            "target_resolution":{"freshness":"indexing","freshness_reason":"no_current_fallback"}
        }]}
    });
    let active = status(observation.clone()).await;
    let mcp = active.text(SearchTextOptions::default());
    assert!(mcp.starts_with("No results available yet.\nRequested target is being indexed; no current snapshot is available yet."));
    assert!(
        mcp.ends_with(r#"search_status search_ref="fixture/with space" wait_timeout_ms=30000"#)
    );
    assert!(
        active
            .text(SearchTextOptions {
                syntax: SearchSyntax::Cli,
                ..SearchTextOptions::default()
            })
            .ends_with("githits search-status --wait 30000 -- 'fixture/with space'")
    );
    assert!(!mcp.contains("estimated"));
    observation["status"] = json!("timeout");
    let terminal = status(observation).await.text(SearchTextOptions::default());
    assert!(terminal.starts_with("No results available.\nSearch timed out."));
    assert!(terminal.contains("Requested target was being indexed when observed;"));
    assert!(
        terminal
            .contains("Repeat the search for targets still preparing, with wait_timeout_ms=30000.")
    );
    assert!(!terminal.contains("search_status"));
}

#[tokio::test]
async fn provenance_and_pagination_use_only_available_evidence() {
    let sha = "d591bfa00123456789abcdef0123456789abcdef0";
    let repository = "https://github.com/example/project";
    let mut source = row("code", "npm:example@1", "current", 1);
    source["target_resolution"] = json!({"served":{"repo_url":repository,"commit_sha":sha,"git_ref":"main"},"freshness":"current"});
    let outcome = start(json!({
        "completed":true,"selected_fields":["results","sources"],"query_warnings":[],
        "result":{"query":"router","query_warnings":[],"sources":["code"],"page":{"offset":2,"limit":10,"returned":1,"has_more":true},
        "partial_results":false,"source_status":[],"results":[{
            "id":"hit","result_type":"repository_code","target_label":"npm:example@1","title":"r\u{001b}[8mouter",
            "summary":"A public summary is not the producer's matched source.",
            "locator":{"repo_url":repository,"commit_sha":sha,"file_path":"lib/router.js","start_line":9,"end_line":11}
        }]},
        "sources":{"sources":["code"],"source_status":[source.clone(), source],"partial_results":false}
    }), "npm:example@1", "code").await;
    let mcp = outcome.text(SearchTextOptions::default());
    assert!(mcp.starts_with("Found 1 code result.\n\nSources:\n  - github:example/project@d591bfa0 (indexed from ref main, requested:"));
    assert_eq!(mcp.matches("github:example/project@d591bfa0").count(), 1);
    assert!(mcp.contains("[1] npm:example@1 lib/router.js:9-11 [repo code] - router"));
    assert!(mcp.ends_with("More results:\n  Continue with:\n  offset=3"));
    assert!(!mcp.contains("\x1b"));
    assert!(!mcp.contains("Read:"));
    assert!(!mcp.contains("public summary"));
}

#[tokio::test]
async fn empty_fallback_reports_which_release_served_the_search() {
    let mut source = row("code", "npm:example@2", "stale", 0);
    source["fresh_target_label"] = json!("npm:example@2");
    source["served_target_label"] = json!("npm:example@1");
    let outcome = start(json!({
        "completed":true,"selected_fields":["results","sources"],"query_warnings":[],
        "result":{"query":"router","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},
        "partial_results":false,"source_status":[source]}
    }), "npm:example@2", "code").await;
    assert!(
        outcome
            .text(SearchTextOptions::default())
            .contains("- npm:example@2\n  using: 1 while 2 indexes; searched: code")
    );
}

#[tokio::test]
async fn terminal_search_distinguishes_indexed_and_suggested_retries() {
    for (target, version, indexed, refs, expected, detail) in [
        (
            "npm:example@2",
            json!([{"version":"1","ref":"v1"},{"version":"3","ref":"v3"}]),
            json!([]),
            json!([]),
            "Try: npm:example@1 (also indexed: 3)",
            None,
        ),
        (
            "github:example/project@old",
            json!([{"ref":"main","version":null}]),
            json!([]),
            json!([{"ref":"next"}]),
            "Try: github:example/project@main",
            Some("suggested refs (may need indexing): next"),
        ),
        (
            "github:example/project@old",
            json!([]),
            json!([]),
            json!([{"ref":"refs/heads/main"},{"ref":"next"},{"ref":"next"},{"ref":"dev"},{"ref":"test"}]),
            "Try: github:example/project@refs/heads/main (may need indexing). Also suggested: next, dev (+1 more)",
            None,
        ),
        (
            "github:example/project@old",
            json!([]),
            json!([{"ref":"main"},{"ref":"stable"},{"ref":"one"},{"ref":"two"}]),
            json!([{"ref":"two"},{"ref":"next"},{"ref":"next"},{"ref":"dev"}]),
            "Try: github:example/project@main (also indexed: stable, one (+1 more))",
            Some("suggested refs (may need indexing): next, dev"),
        ),
        (
            "github:example/project@old",
            json!([]),
            json!([{"ref":"release#3"}]),
            json!([{"ref":"feature/a@b"}]),
            "Try: github:example/project@feature/a@b (may need indexing)",
            Some("indexed: refs release#3"),
        ),
        (
            "github:example/project@old",
            json!([]),
            json!([{"ref":"a#1"},{"ref":"a#2"},{"ref":"a#3"},{"ref":"main"}]),
            json!([]),
            "Try: github:example/project@main (also indexed: a#1, a#2 (+1 more))",
            None,
        ),
    ] {
        let source = row("code", target, "unresolvable", 0);
        let outcome = status(json!({
            "completed":false,"status":"failed","search_ref":"fixture/with space","selected_fields":["results","sources","progress"],"query_warnings":[],
            "result":{"query":"router","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},
            "partial_results":false,"source_status":[source]},
            "progress":{"targets_ready":0,"targets_total":1,"elapsed_ms":1,"query":"router","sources":["code"],"requested_sources":["code"],
                "requested_targets":[],"filters":{},"targets":[{
                    "requested":target,"available_versions":version,"available_refs":indexed,"suggested_refs":refs
                }]}
        })).await;
        let rendered = outcome.text(SearchTextOptions::default());
        let flat = rendered.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(flat.contains(expected), "{rendered}");
        if let Some(detail) = detail {
            assert!(flat.contains(detail), "{rendered}");
        }
        assert!(!rendered.contains("Fix:"));
        assert!(!rendered.contains("search_status"));
    }
}

#[tokio::test]
async fn repository_retries_preserve_cli_and_mcp_operands() {
    let target = "github:example/project@old";
    for reference in [
        "release$USER",
        "tag\u{a0}one",
        "release-日本語",
        "release\u{85}v2",
    ] {
        let outcome = start(json!({
            "completed":true,"selected_fields":["results","sources","progress"],"query_warnings":[],
            "result":{"query":"router","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},
                "partial_results":false,"source_status":[row("code",target,"unresolvable",0)]},
            "progress":{"targets_ready":0,"targets_total":1,"elapsed_ms":1,"query":"router","sources":["code"],"requested_sources":["code"],
                "requested_targets":[],"filters":{},"targets":[{
                    "requested":target,"available_versions":[],"available_refs":[{"ref":"release#1"},{"ref":reference}],
                    "suggested_refs":[{"ref":"tag\u{a0}next"}]
                }]}
        }),target,"code").await;
        for syntax in [SearchSyntax::Cli, SearchSyntax::Mcp] {
            let text = outcome.text(SearchTextOptions {
                syntax,
                width: 54,
                ..SearchTextOptions::default()
            });
            let expected = match (syntax, reference) {
                (SearchSyntax::Cli, "release\u{85}v2") => {
                    "Try: 'github:example/project@tag\u{a0}next'".to_owned()
                }
                (SearchSyntax::Mcp, "release\u{85}v2") => {
                    "Try: github:example/project@tag\u{a0}next".to_owned()
                }
                (_, "release-日本語") | (SearchSyntax::Mcp, _) => {
                    format!("Try: github:example/project@{reference}")
                }
                (SearchSyntax::Cli, _) => format!("Try: 'github:example/project@{reference}'"),
            };
            assert!(text.contains(&expected), "{text}");
            assert!(text.contains("tag\u{a0}next"), "{text}");
            if reference.contains('\u{85}') {
                assert!(text.contains(r"release\u{85}v2"), "{text}");
            }
        }
    }
}

#[tokio::test]
async fn search_keeps_raw_evidence_when_no_ref_can_be_replayed() {
    let target = "github:example/project@old";
    for state in ["current", "unresolvable"] {
        let outcome = start(json!({
            "completed":true,"selected_fields":["results","sources","progress"],"query_warnings":[],
            "result":{"query":"router","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},
                "partial_results":false,"source_status":[row("code",target,state,0)]},
            "progress":{"targets_ready":0,"targets_total":1,"elapsed_ms":1,"query":"router","sources":["code"],"requested_sources":["code"],
                "requested_targets":[],"filters":{},"targets":[{
                    "requested":target,"available_versions":[],"available_refs":[{"ref":"release#1"}],
                    "suggested_refs":[{"ref":"release#1"},{"ref":"release#2"}]
                }]}
        }),target,"code").await;
        for syntax in [SearchSyntax::Cli, SearchSyntax::Mcp] {
            let text = outcome.text(SearchTextOptions {
                syntax,
                width: 54,
                ..SearchTextOptions::default()
            });
            let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(
                flat.contains(
                    "indexed: refs release#1; suggested refs (may need indexing): release#2"
                ),
                "{text}"
            );
            assert!(!flat.contains("Try: github:"), "{text}");
            assert_eq!(
                flat.contains("Fix: verify public repository/ref."),
                state == "unresolvable"
            );
        }
    }
}

#[tokio::test]
async fn unresolved_package_keeps_requested_repository_alongside_hosted_docs() {
    let target = "npm:example@999.0.0";
    let mut source = row("code", target, "unresolvable", 0);
    source["target_resolution"] = json!({
        "requested":{"registry":"npm","package_name":"example","version":"999.0.0"},
        "resolved_requested":{"repo_url":"https://github.com/x/y","version":"999.0.0"},
        "freshness":"unavailable"
    });
    let mut docs = row("docs", target, "current", 1);
    docs["target_resolution"] = json!({"freshness":"current"});
    let outcome = start(json!({
        "completed":true,"selected_fields":["results","sources"],"query_warnings":[],
        "result":{"query":"router","query_warnings":[],"sources":["code","docs"],"page":{"offset":0,"limit":10,"returned":1,"has_more":false},
        "partial_results":true,"source_status":[source,docs],"results":[{
            "id":"hit","result_type":"documentation","target_label":target,"locator":{"source_url":"https://example.test/guide"}
        }]}
    }),target,"code").await;
    let text = outcome.text(SearchTextOptions::default());
    assert!(text.contains("\nRequested: github:x/y\n"), "{text}");
    assert!(text.contains("unresolved: code"), "{text}");
}

#[tokio::test]
async fn partial_hosted_coverage_stays_visible_beside_repository_provenance() {
    let repo = "https://github.com/example/project";
    let sha = "d591bfa00123456789abcdef0123456789abcdef0";
    let mut source = row("docs", "npm:example@2", "current", 1);
    source["contributors"] = json!([
        {"kind":"repository_docs","state":"searched","result_count":1,"repository_url":repo,"commit_sha":sha},
        {"kind":"docpack","state":"searched","result_count":0,"site_url":"https://docs.example.test","coverage":{"coverage_state":"partial","pages_crawled":10}}
    ]);
    let outcome = start(json!({
        "completed":true,"selected_fields":["results","sources"],"query_warnings":[],
        "result":{"query":"router","query_warnings":[],"sources":["docs"],"page":{"offset":0,"limit":10,"returned":1,"has_more":false},
        "partial_results":false,"source_status":[],"results":[{
            "id":"hit","result_type":"repository_doc","target_label":"npm:example@2","locator":{"repo_url":repo,"commit_sha":sha,"file_path":"README.md"}
        }]},
        "sources":{"sources":["docs"],"source_status":[source],"partial_results":false}
    }), "npm:example@2", "docs").await;
    let rendered = outcome.text(SearchTextOptions::default());
    assert!(rendered.contains("Sources:\n  - github:example/project@d591bfa0"));
    assert!(rendered.contains("searched: docs.example.test docs (10 pages; partial)"));
}

#[tokio::test]
async fn selects_available_target_recovery_from_session_state_without_a_source_error() {
    let base = json!({
        "completed":true,"selected_fields":["results","sources","progress"],"query_warnings":[],
        "result":{"query":"router","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},
        "partial_results":false,"source_status":[]},
        "progress":{"targets_ready":0,"targets_total":1,"elapsed_ms":1,"query":"router","sources":["code"],"requested_sources":["code"],
            "requested_targets":[],"filters":{},"targets":[{
                "requested":"npm:example latest","freshness":"pending","available_versions":[{"ref":"v1","version":"1"},{"ref":"v2","version":"2"}],
                "available_refs":[],"suggested_refs":[]
            }]}
    });
    let completed = start(base.clone(), "npm:example", "code").await;
    assert!(
        completed
            .text(SearchTextOptions::default())
            .contains("Try: npm:example@1 (also indexed: 2)")
    );
    let mut closed = base;
    closed["completed"] = json!(false);
    closed["status"] = json!("timeout");
    closed["search_ref"] = json!("fixture/with space");
    closed["progress"]["targets"][0]["freshness"] = json!("unknown");
    let terminal = status(closed).await.text(SearchTextOptions::default());
    assert!(terminal.contains("Try: npm:example@1 (also indexed: 2)"));
    assert!(!terminal.contains("Search again later."));
}

#[tokio::test]
async fn empty_search_keeps_the_requested_and_resolved_identities_in_one_group() {
    for requested in [Some("npm:example"), None] {
        let mut source = row("code", "npm:example@2.1.0", "current", 0);
        source["requested_target_label"] = json!(requested);
        source["fresh_target_label"] = json!("npm:example@2.1.0");
        let outcome = start(json!({
            "completed":true,"selected_fields":["results","sources","progress"],"query_warnings":[],
            "result":{"query":"router","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},
            "partial_results":false,"source_status":[source]},
            "progress":{"targets_ready":1,"targets_total":1,"elapsed_ms":1,"query":"router","sources":["code"],"requested_sources":["code"],
                "requested_targets":[],"filters":{},"targets":[{
                    "requested":"npm:example","resolved_requested":"npm:example@2.1.0","served":"npm:example@2.1.0",
                    "freshness":"current","available_versions":[],"available_refs":[],"suggested_refs":[]
                }]}
        }), "npm:example", "code").await;
        let text = outcome.text(SearchTextOptions::default());
        assert!(
            text.contains("- npm:example -> 2.1.0\n  searched: code"),
            "{text}"
        );
        assert_eq!(text.matches("\n- npm:example").count(), 1, "{text}");
    }
}

#[tokio::test]
async fn unversioned_scoped_package_keeps_its_registry_and_scope_in_the_resolved_target() {
    let mut source = row("code", "npm:@example/router latest", "current", 0);
    source["fresh_target_label"] = json!("npm:@example/router");
    let outcome = start(json!({
        "completed":true,"selected_fields":["results","sources"],"query_warnings":[],
        "result":{"query":"router","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},
        "partial_results":false,"source_status":[source]}
    }), "npm:@example/router", "code").await;
    assert!(
        outcome
            .text(SearchTextOptions::default())
            .contains("- npm:@example/router latest -> npm:@example/router\n  searched: code")
    );
}

#[tokio::test]
async fn partial_snapshot_keeps_numbered_source_and_exact_producer_action() {
    let evidence = json!({
        "matched_fields":["file_path"],
        "matched_source":{"start_line":4,"end_line":6,"match_line":5,"range_kind":"syntax_context","match_spans_truncated":true,"lines_omitted_before":true,"lines_omitted_after":true,
            "lines":[{"line_number":5,"text":"e\u{301}👩‍💻x","highlights":[[1,2]],"prefix_truncated":true,"suffix_truncated":true}]},
        "semantic_context":{"scopes":[{"name":"router","qualified_path":"Demo.router","kind":"function","start_line":1,"end_line":9,"parameter_names":[],"symbol_ref":"opaque"}],
            "scope_chain_truncated":true,"preferred_location":{"file_path":"file.rs","start_line":1,"end_line":9}}
    });
    let observation = json!({
       "completed":false,"status":"indexing","search_ref":"fixture/with space","selected_fields":[],"query_warnings":[],
       "progress":{"targets_ready":1,"targets_total":2,"elapsed_ms":1,"query":"router","sources":["code"],"requested_sources":[],"filters":{},"requested_targets":[],"targets":[],
           "indexing_estimates":[{"kind":"repository","targets":["npm:other"],"estimate":{"lower_seconds":20,"upper_seconds":45}}]},
       "result":{"query":"router","query_warnings":[],"sources":["code"],"page":{"offset":0,"limit":1,"returned":1,"has_more":false},
           "partial_results":true,"source_status":[],"results":[{
           "id":"a","result_type":"repository_code","target_label":"npm:demo","title":"router",
           "locator":{"file_path":"file.rs","indexed_range":{"start_line":1,"end_line":9},"language":"rust","qualified_path":"Demo.router"},
           "read":{"target":"github:example/demo@abc","path":"-file:7","selector":"a'#%","start_line":2,"end_line":8},
           "repository_evidence":evidence
       }]}
    });
    let outcome = status(observation).await;
    let json = outcome.json();
    let hit = &json["result"]["results"][0];
    assert_eq!(hit["locator"]["indexedRange"]["endLine"], 9);
    assert_eq!(
        hit["repositoryEvidence"]["matchedSource"]["lines"][0]["highlights"],
        json!([[1, 2]])
    );
    assert_eq!(
        hit["repositoryEvidence"]["semanticContext"]["preferredRead"]["startLine"],
        1
    );
    assert_eq!(
        hit["followUp"],
        r#"read target="github:example/demo@abc" path="-file:7" selector="a'#%" start_line=2 end_line=8"#
    );
    let cli = outcome.text(SearchTextOptions {
        syntax: SearchSyntax::Cli,
        width: 42,
        color: false,
    });
    for fact in [
        "outer scopes omitted",
        "function Demo.router | lines 1-9",
        "lines omitted before",
        "> 5 | ...e\u{301}👩‍💻x...",
        "lines omitted after",
        "Some matches are not highlighted",
        "--literal-path",
        "--lines 2-8 -- '-file:7'",
        "--wait 60000",
    ] {
        assert!(cli.contains(fact), "{fact} missing from {cli}");
    }
    let mcp = outcome.text(SearchTextOptions {
        color: true,
        ..SearchTextOptions::default()
    });
    assert!(mcp.contains("e\u{301}\x1b[1m\x1b[33m👩‍💻\x1b[0mx"));
    assert!(mcp.contains(hit["followUp"].as_str().unwrap()));
    assert!(!mcp.contains("Use the results above."));
}

#[tokio::test]
async fn indexing_requested_ref_does_not_hide_stale_source_or_tab_matches() {
    let mut source = row("code", "npm:demo@2", "stale", 1);
    source["indexing_status"] = json!("indexing");
    source["target_resolution"] = json!({"served":{"repo_url":"https://github.com/x/y","commit_sha":"123456789","committed_at":"2026-04-04T00:00:00Z","release_correspondence":"tag_inferred"}});
    let hit = json!({"id":"a","result_type":"repository_code","target_label":"npm:demo@2","locator":{"file_path":"file.rs","repo_url":"https://github.com/x/y","commit_sha":"123456789"},
 "repository_evidence":{"matched_source":{"start_line":7,"end_line":7,"lines_omitted_before":false,"lines_omitted_after":false,"match_spans_truncated":false,
 "lines":[{"line_number":7,"text":"\tfn\trouter","highlights":[[4,10]],"prefix_truncated":false,"suffix_truncated":false}]}}});
    let result=status(json!({"completed":false,"status":"indexing","search_ref":"fixture/with space","selected_fields":[],"query_warnings":[],
 "progress":{"targets_ready":0,"targets_total":1,"elapsed_ms":20,"query":"router","sources":["code"],"requested_sources":["code"],
 "requested_targets":[],"filters":{},"targets":[{"requested":"npm:demo@2","freshness":"pending","available_versions":[],"available_refs":[],"suggested_refs":[],
 "target_resolution":{"freshness":"indexing","freshness_reason":"no_current_fallback"}}]},
 "result":{"query":"router","query_warnings":[],"sources":["code"],"page":{"offset":0,"limit":1,"returned":1,"has_more":false},"results":[hit],"partial_results":true,"source_status":[source]}})).await;
    let text = result.text(SearchTextOptions {
        color: true,
        ..SearchTextOptions::default()
    });
    assert!(!text.contains("no current snapshot"), "{text}");
    assert!(
        text.contains("github:x/y@12345678")
            && text.contains("committed 2026-04-04")
            && text.contains("release: tag inferred"),
        "{text}"
    );
    assert!(
        text.contains("\tfn\t\x1b[1m\x1b[33mrouter\x1b[0m"),
        "{text}"
    );
    assert_eq!(
        result.json()["result"]["sourceStatus"][0]["indexingStatus"],
        "INDEXING"
    );
}

#[tokio::test]
async fn path_candidate_keeps_title_but_uses_only_indexed_path_terms_and_preserves_read_bounds() {
    let hit = json!({"id":"a","result_type":"repository_code","target_label":"npm:demo","title":"send",
 "read":{"target":"npm:demo","path":"client.ts","start_line":100,"end_line":1000},
 "locator":{"file_path":"transport.ts"},
 "repository_evidence":{"matched_fields":["file_path"],"semantic_context":{"scopes":[],"scope_chain_truncated":false,
 "preferred_location":{"file_path":"client.ts","start_line":60,"end_line":80}}}});
    let result=status(json!({"completed":true,"selected_fields":[],"query_warnings":[],
 "result":{"query":"clientTransport","query_warnings":[],"sources":["code"],"page":{"offset":0,"limit":1,"returned":1,"has_more":false},"results":[hit],"partial_results":false,"source_status":[]}})).await;
    let text = result.text(SearchTextOptions {
        syntax: SearchSyntax::Mcp,
        ..SearchTextOptions::default()
    });
    assert!(text.contains(" - send"), "{text}");
    assert!(
        text.contains("client.ts:60-80 [repo code, candidate; indexed: path]"),
        "{text}"
    );
    assert!(
        text.contains("Continue: start_line=400 end_line=1000"),
        "{text}"
    );
}

#[tokio::test]
async fn candidate_shows_unverified_window_and_large_json_action_keeps_the_match() {
    let hit = json!({"id":"a","result_type":"repository_code","target_label":"npm:demo","title":"router",
 "read":{"target":"npm:demo","path":"src:12abc","start_line":1,"end_line":900},
 "locator":{"file_path":"src:12abc","start_line":2,"end_line":5,
 "symbol_context":{"name":"router","kind":"function","qualified_path":"Demo.router","relation":"encloses_match",
 "definition_range":{"file_path":"src:12abc","repository_file_path":"src:12abc","start_line":1,"end_line":900}}},
 "repository_evidence":{"matched_fields":["symbol_name"],"semantic_context":{"scopes":[],"scope_chain_truncated":false,
 "preferred_location":{"file_path":"src:12abc","start_line":60,"end_line":80}}}});
    let result=status(json!({"completed":true,"selected_fields":[],"query_warnings":[],
 "result":{"query":"router","query_warnings":[],"sources":["code"],"page":{"offset":0,"limit":1,"returned":1,"has_more":false},"results":[hit],"partial_results":false,"source_status":[]}})).await;
    let text = result.text(SearchTextOptions {
        syntax: SearchSyntax::Cli,
        ..SearchTextOptions::default()
    });
    assert!(
        text.contains(
            "src:12abc:60-80 [repo code, candidate; visible terms: router] - function Demo.router"
        ),
        "{text}"
    );
    assert!(!text.contains("--literal-path"));
    assert!(text.contains("--lines 1-900"));
    assert!(
        result.json()["result"]["results"][0]["followUp"]
            .as_str()
            .unwrap()
            .ends_with("start_line=1 end_line=300")
    );
}

#[tokio::test]
async fn terminal_search_keeps_matching_head_date_and_estimated_repeat_wait() {
    let observation = json!({
    "completed":false,"status":"timeout","search_ref":"fixture/with space","selected_fields":[],"query_warnings":[],
    "progress":{"targets_ready":0,"targets_total":1,"elapsed_ms":20,"query":"router","sources":["code"],"requested_sources":["code"],
    "indexing_estimates":[{"kind":"repository","targets":["github:x/y"],"repo_url":"https://github.com/x/y","commit_sha":"0123456789","estimate":{"lower_seconds":23,"upper_seconds":33}}],
    "requested_targets":[],"filters":{},"targets":[{
    "requested":"github:x/y","freshness":"pending","available_versions":[],"available_refs":[],"suggested_refs":[],
    "target_resolution":{"freshness":"indexing","freshness_reason":"no_current_fallback","requested":{"kind":"repo_head"},
    "resolved_requested":{"repo_url":"https://github.com/x/y","commit_sha":"0123456789","committed_at":"2026-03-01T10:00:00Z"}}
    }]}
    });
    let text = status(observation).await.text(SearchTextOptions {
        width: 128,
        ..SearchTextOptions::default()
    });
    assert!(text.contains("github:x/y@01234567 (indexing at last check, estimated total: 23-33s, committed 2026-03-01, observed HEAD)"),"{text}");
    assert!(
        !text.contains("Requested:")
            && !text.contains("search_status")
            && text.contains("wait_timeout_ms=50000"),
        "{text}"
    );
}

#[tokio::test]
async fn coalesced_estimate_cannot_hide_a_distinct_requested_commit_or_retry() {
    let observation = json!({
    "completed":false,"status":"timeout","search_ref":"fixture/with space","selected_fields":[],"query_warnings":[],
    "progress":{"targets_ready":0,"targets_total":2,"elapsed_ms":20,"query":"router","sources":["code"],"requested_sources":["code"],
    "indexing_estimates":[{"kind":"repository","targets":["github:x/y","npm:demo@2"],"repo_url":"https://github.com/x/y","commit_sha":"0123456789","estimate":{"lower_seconds":23,"upper_seconds":33}}],
    "requested_targets":[],"filters":{},"targets":[{
    "requested":"github:x/y","freshness":"pending","available_versions":[],"available_refs":[],"suggested_refs":[],
    "target_resolution":{"freshness":"indexing","requested":{"kind":"repo_head"},
    "resolved_requested":{"repo_url":"https://github.com/x/y","commit_sha":"0123456780","committed_at":"2026-03-01T10:00:00Z"}}
    },{"requested":"npm:demo@2","freshness":"pending","available_versions":[{"version":"1","ref":"v1"}],"available_refs":[],"suggested_refs":[]}]}
    });
    let outcome = status(observation).await;
    let narrow = outcome.text(SearchTextOptions {
        width: 22,
        ..SearchTextOptions::default()
    });
    assert!(
        narrow
            .split_ascii_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .contains("Requested: github:x/y@01234567 (committed 2026-03-01, observed HEAD)"),
        "{narrow}"
    );
    let text = outcome.text(SearchTextOptions {
        width: 128,
        ..SearchTextOptions::default()
    });
    assert!(
        text.contains("Requested: github:x/y@01234567 (committed 2026-03-01, observed HEAD)"),
        "{text}"
    );
    assert!(
        text.contains("Try: npm:demo@1") && !text.contains("Indexed alternatives"),
        "{text}"
    );
}

#[tokio::test]
async fn missing_read_actions_explain_the_missing_fact_without_a_read_footer() {
    let hits = json!([
    {"id":"1","target_label":"github:x/y","result_type":"repository_code","locator":{"repo_url":"https://github.com/x/y","file_path":"a.rs"}},
    {"id":"2","target_label":"npm:demo","result_type":"repository_symbol","locator":{"registry":"npm","package_name":"demo","repo_url":"https://github.com/x/y"}},
    {"id":"3","target_label":"npm:demo","result_type":"repository_doc","title":"hidden docs title","locator":{
    "file_path":"README.md","start_line":1,"end_line":2,"symbol_context":{"name":"x","kind":"function","qualified_path":"hidden.label","relation":"encloses_match","definition_range":{"file_path":"README.md","repository_file_path":"README.md","start_line":1,"end_line":4}}},
    "repository_evidence":{"matched_fields":["file_path"]}}
    ]);
    let result=status(json!({"completed":true,"selected_fields":[],"query_warnings":[],
 "result":{"query":"readme","query_warnings":[],"sources":["code"],"page":{"offset":0,"limit":3,"returned":3,"has_more":false},"results":hits,"partial_results":false,"source_status":[]}})).await;
    let text = result.text(SearchTextOptions::default());
    assert_eq!(text.matches("Source not shown.").count(), 1);
    assert!(!text.contains("hidden") && !text.contains("Read:"));
    for (index, reason) in ["exact revision", "filePath", "read target"]
        .iter()
        .enumerate()
    {
        assert_eq!(
            result.json()["result"]["results"][index]["followUp"],
            format!("follow-up unavailable: missing {reason}")
        );
    }
}

#[tokio::test]
async fn preview_removes_matching_markdown_headings_only() {
    for (title, preview, expected) in [
        ("# Heading", "  ## Heading\n  == \n\nBody", "  Body"),
        ("Heading", "#Heading\nText", "  #Heading\n  Text"),
        ("Heading", "Heading\n--", ""),
        ("Heading", "Heading\n    ", ""),
    ] {
        let result=status(json!({"completed":true,"selected_fields":[],"query_warnings":[],
 "result":{"query":"readme","query_warnings":[],"sources":["docs"],"page":{"offset":0,"limit":1,"returned":1,"has_more":false},"results":[
 {"id":"1","target_label":"site:example.test","result_type":"documentation_page","title":title,"locator":{"docs_read_target":"https://example.test","source_url":"https://example.test"},"documentation_preview":{"text":preview,"highlights":[]}}
 ],"partial_results":false,"source_status":[]}})).await;
        let text = result.text(SearchTextOptions {
            width: 128,
            ..SearchTextOptions::default()
        });
        let (_, body) = text.split_once(&format!(" - {title}")).unwrap();
        assert_eq!(body.trim_start_matches('\n'), expected);
    }
}

#[tokio::test]
async fn requested_ref_preserves_unicode_and_wraps_only_continuations() {
    let mut source = row("code", "github:x/y", "unresolvable", 0);
    source["target_resolution"] = json!({"freshness":"unavailable","resolved_requested":{"repo_url":"https://github.com/x/y","git_ref":"release candidate"}});
    let observation = json!({
        "completed":true,"selected_fields":[],"query_warnings":[],
        "result":{"query":"q","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},"partial_results":false,"source_status":[source]}
    });
    let text = status(observation).await.text(SearchTextOptions {
        width: 24,
        ..SearchTextOptions::default()
    });
    assert!(
        text.contains("\nRequested:\n  github:x/y@release candidate"),
        "{text}"
    );
}

#[tokio::test]
async fn preparing_alias_replaces_sha_less_tag_for_a_source_lane() {
    let mut source = row("code", "npm:demo@1", "indexing", 0);
    source["target_resolution"] = json!({"freshness":"indexing","requested":{"registry":"npm","package_name":"demo","version":"1"},"resolved_requested":{"repo_url":"https://github.com/x/y","git_ref":"v1"}});
    let observation = json!({
        "completed":false,"status":"indexing","search_ref":"fixture","selected_fields":[],"query_warnings":[],
        "progress":{"targets_ready":0,"targets_total":1,"elapsed_ms":20,"query":"q","sources":["code"],"requested_sources":["code"],"requested_targets":[],"filters":{},"targets":[],
        "indexing_estimates":[{"kind":"repository","targets":["npm:demo@1"],"repo_url":"https://github.com/x/y","commit_sha":"0123456789"}]},
        "result":{"query":"q","query_warnings":[],"sources":["code"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},"partial_results":true,"source_status":[source]}
    });
    let text = status(observation).await.text(SearchTextOptions::default());
    assert!(text.contains("Requested: npm:demo@1"), "{text}");
    assert_eq!(text.matches("Requested:").count(), 1, "{text}");
}

#[tokio::test]
async fn start_and_status_request_title_highlights_only_for_color_or_json() {
    for (format, syntax, color, highlights) in [
        (Format::Text, SearchSyntax::Mcp, false, false),
        (Format::Text, SearchSyntax::Cli, false, false),
        (Format::Text, SearchSyntax::Cli, true, true),
        (Format::Json, SearchSyntax::Mcp, false, true),
        (Format::Json, SearchSyntax::Cli, false, true),
    ] {
        let options = SearchTextOptions {
            syntax,
            color,
            ..Default::default()
        };
        let api = Api(
            json!({"completed":false, "search_ref":"fixture", "status":"searching",
            "query_warnings":[], "selected_fields":[]}),
            highlights,
        );
        let input: SearchInput =
            serde_json::from_value(json!({"query":"router","target":"npm:express"})).unwrap();
        input
            .prepare(syntax)
            .unwrap()
            .run(&api, format, options)
            .await
            .unwrap();
        SearchStatusInput {
            search_ref: "fixture".into(),
            wait_timeout_ms: None,
        }
        .prepare(syntax)
        .unwrap()
        .run(&api, format, options)
        .await
        .unwrap();
    }
}

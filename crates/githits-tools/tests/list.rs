use githits_api::{ListError, ListProblem, ListRequest, ListResponse};
use githits_tools::{
    ListApi, ListInput, ListSyntax, ListTextOptions, format_list_error, tool_definition,
};
use serde_json::{Value, json};

struct Inventory {
    expected: Value,
    response: Result<Value, Value>,
}

impl ListApi for Inventory {
    async fn list(&self, request: &ListRequest) -> Result<ListResponse, ListError> {
        assert_eq!(serde_json::to_value(request).unwrap(), self.expected);
        match &self.response {
            Ok(value) => Ok(serde_json::from_value(value.clone()).unwrap()),
            Err(value) => {
                let mut problem: ListProblem = serde_json::from_value(value.clone()).unwrap();
                problem.common.status = value["status"].as_u64().unwrap() as u16;
                Err(Box::new(problem).into())
            }
        }
    }
}

fn options(syntax: ListSyntax, silent: bool) -> ListTextOptions {
    ListTextOptions {
        syntax,
        silent,
        width: 0,
        color: false,
    }
}

fn input(value: Value) -> ListInput {
    serde_json::from_value(value).unwrap()
}

#[test]
fn list_descriptor_leads_with_the_selection_sentence() {
    let descriptor = tool_definition("list").unwrap();
    let sentence = "List files and documentation paths in a known package, repository, or site.";
    assert_eq!(
        descriptor.description.split_once('.').unwrap().0.len(),
        sentence.len() - 1
    );
    assert!(descriptor.description.starts_with(sentence));
    assert_eq!(
        descriptor.description.chars().take(80).collect::<String>(),
        format!("{sentence} Use ")
    );
}

#[test]
fn validates_wait_and_rejects_source_filters_and_a_mixed_root_on_site_targets() {
    for (syntax, value, message) in [
        (
            ListSyntax::Mcp,
            json!({"target":"npm:demo","wait_timeout_ms":210001}),
            "wait_timeout_ms must be an integer from 0 to 210000.",
        ),
        (
            ListSyntax::Cli,
            json!({"target":"npm:demo","wait_timeout_ms":210001}),
            "--wait must be an integer from 0 to 210000.",
        ),
        (
            ListSyntax::Mcp,
            json!({"target":"site:docs.example.test","languages":[" TypeScript "]}),
            "languages cannot be used with a site target.",
        ),
        (
            ListSyntax::Cli,
            json!({"target":"site:docs.example.test","paths":["/","/examples"]}),
            "`/` cannot be combined with other site [paths...].",
        ),
    ] {
        assert_eq!(input(value).prepare(syntax).err().unwrap().message, message);
    }
    assert!(
        input(json!({"target":"npm:demo", "wait_timeout_ms":210000}))
            .prepare(ListSyntax::Mcp)
            .is_ok()
    );
}

#[tokio::test]
async fn site_paths_and_page_actions_keep_their_own_exact_operands() {
    let api = Inventory {
        expected: json!({"target":"site:docs.example.test", "paths":["/guide/"], "wait_timeout_ms":30000, "after":" next +/% "}),
        response: Ok(json!({
            "inventory_kind":"site","requested_target":"site:docs.example.test",
            "entries":[{"kind":"page","path":"guide/","title":"A guide", "read":{"target":"site:docs.example.test", "path":"guide"}}],
            "has_more":false,
            "preparation":{"selected":2,"enqueued":0,"repair_limit_reached":1,"active_jobs":[],"awaited":[
                {"mode":"full","status":"failed","outcome":"discarded"},
                {"mode":"incremental","status":"superseded","outcome":"cancelled"},
                {"mode":null,"status":"timeout","outcome":"timeout"}
            ]}
        })),
    };
    let args = json!({"target":"site:docs.example.test", "paths":["/guide/"], "after":" next +/% ", "format":"json"});
    let text = input(args)
        .prepare(ListSyntax::Mcp)
        .unwrap()
        .run(&api, options(ListSyntax::Mcp, false))
        .await
        .unwrap();
    let payload: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(payload["entries"][0]["path"], "guide/");
    assert_eq!(
        payload["entries"][0]["read"],
        json!({"target":"site:docs.example.test", "path":"guide"})
    );
    assert_eq!(
        payload["preparation"]["awaited"],
        json!([
            {"mode":"full","outcome":"FAILED"}, {"mode":"incremental","outcome":"SUPERSEDED"}, {"mode":null,"outcome":"TIMEOUT"},
        ])
    );
    assert_eq!(payload.get("hint"), Some(&Value::Null));
    assert_eq!(payload["indexingEstimates"], json!([]));
    assert!(payload["preparation"].get("repairLimitReached").is_none());
}

#[tokio::test]
async fn source_silent_output_keeps_only_terminal_safe_paths() {
    let api = Inventory {
        expected: json!({"target":"npm:demo","recursive":true,"file_types":["source"],"languages":["typescript"],"intents":["production"],"limit":2,"wait_timeout_ms":210000}),
        response: Ok(
            json!({"inventory_kind":"source","requested_target":"npm:demo","has_more":true,"next_cursor":"next +/%", "entries":[
                {"kind":"directory","path":"src"}, {"kind":"file","path":"src/café\t.ts"}
            ]}),
        ),
    };
    let text = input(json!({"target":"npm:demo","after":"  ","recursive":true,"file_types":[" SOURCE "],"languages":["TypeScript"],"intents":["production"],"limit":2,"wait_timeout_ms":210000}))
        .prepare(ListSyntax::Cli).unwrap().run(&api, options(ListSyntax::Cli, true)).await.unwrap();
    assert_eq!(text, "src/\nsrc/café\\t.ts");
}

#[tokio::test]
async fn reports_preparation_and_expiry_without_synthetic_evidence() {
    let args =
        json!({"target":"npm:demo@1.2.3", "wait_timeout_ms":0, "after":"fixture", "format":"json"});
    for (status, api_code, code) in [
        (409, "PACKAGE_INDEXING", "INDEXING"),
        (504, "GATEWAY_TIMEOUT", "TIMEOUT"),
    ] {
        let api = Inventory {
            expected: json!({"target":"npm:demo@1.2.3", "wait_timeout_ms":0, "after":"fixture"}),
            response: Err(
                json!({"status":status,"code":api_code,"detail":"Public problem", "indexing_ref":(status == 409).then_some("known-ref")}),
            ),
        };
        let error = input(args.clone())
            .prepare(ListSyntax::Mcp)
            .unwrap()
            .run(&api, options(ListSyntax::Mcp, false))
            .await
            .unwrap_err();
        assert_eq!(error.code, code);
        assert!(error.retryable);
        assert_eq!(error.message, "Public problem");
        let details = error.details.as_ref().unwrap();
        assert_eq!(details["graphqlCode"], api_code);
        if status == 409 {
            assert_eq!(details["indexingRef"], "known-ref");
            assert_eq!(
                details["action"],
                "Retry this list with wait_timeout_ms=30000. Omit after."
            );
            assert!(details.get("indexingEstimate").is_none());
            let formatted = format_list_error(&error, "npm:demo@1.2.3", 72);
            assert!(formatted.contains("npm:demo@1.2.3 (indexing, no estimate available)"));
            assert!(formatted.starts_with("No files available yet.\n\nPreparing:"));
        } else {
            assert!(details.get("action").is_none());
        }
    }
}

#[tokio::test]
async fn scope_retry_pins_public_repository_and_keeps_selection_without_the_cursor() {
    let request = json!({"target":"npm:demo", "paths":["lib with space/"], "after":"fixture", "wait_timeout_ms":0, "file_types":["js"], "limit":2});
    let api = Inventory {
        expected: request.clone(),
        response: Err(
            json!({"status":409,"code":"SOURCE_INVENTORY_SCOPE_UNAVAILABLE","detail":"No package scope", "repo_url":"https://github.com/example/demo", "commit_sha":"fixture-sha"}),
        ),
    };
    let error = input(request)
        .prepare(ListSyntax::Mcp)
        .unwrap()
        .run(&api, options(ListSyntax::Mcp, false))
        .await
        .unwrap_err();
    let details = error.details.unwrap();
    let arguments = details["action"]
        .as_str()
        .unwrap()
        .strip_prefix("list ")
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(arguments).unwrap(),
        json!({
            "target": "github:example/demo@fixture-sha", "paths":["lib with space/"], "wait_timeout_ms":0, "file_types":["js"], "limit":2
        })
    );

    let request = json!({
        "target":"npm:demo", "paths":["lib with a 'quote' and\ttab/"], "after":"fixture",
        "wait_timeout_ms":0, "file_types":["source"], "intents":["PRODUCTION"], "limit":2
    });
    let mut expected = request.clone();
    expected["intents"] = json!(["production"]);
    let cli = Inventory {
        expected,
        response: api.response,
    };
    let error = input(request)
        .prepare(ListSyntax::Cli)
        .unwrap()
        .run(&cli, options(ListSyntax::Cli, true))
        .await
        .unwrap_err();
    assert_eq!(
        error.details.unwrap()["action"],
        r"githits list --file-type 'source' --intent 'PRODUCTION' --limit 2 --wait 0 --silent -- 'github:example/demo@fixture-sha' $'lib with a \'quote\' and\x09tab/'",
    );
}

#[tokio::test]
async fn requested_tag_only_labels_its_current_commit_and_keeps_the_read_pin() {
    let repo = "https://github.com/example/demo";
    let target = "github:example/demo@v1.18.15";
    let sha = "0123456789abcdef0123456789abcdef01234567";
    let pin = format!("github:example/demo@{sha}");
    for (freshness, resolved_repo, resolved_sha, indexed_ref, show) in [
        ("current", repo, sha, sha, true),
        ("current", repo, sha, "main", true),
        ("current", repo, sha, "v1.18.15", false),
        ("fallback_recent", repo, sha, sha, false),
        ("provisional", repo, sha, sha, false),
        ("current", repo, &sha[..8], sha, false),
        ("current", "https://github.com/other/demo", sha, sha, false),
    ] {
        let api = Inventory {
            expected: json!({"target":target,"wait_timeout_ms":30000}),
            response: Ok(json!({
                "inventory_kind":"source","requested_target":target,"canonical_target":pin,
                "entries":[{"kind":"file","path":"src/index.js"}],"has_more":false,
                "target_resolution":{
                    "requested":{"kind":"repo_tag","repo_url":repo,"git_ref":"v1.18.15"},
                    "resolved_requested":{"repo_url":resolved_repo,"git_ref":"v1.18.15","commit_sha":resolved_sha},
                    "served":{"repo_url":repo,"commit_sha":sha,"git_ref":indexed_ref,"committed_at":"2026-08-07T06:49:41Z"},
                    "freshness":freshness,"available_versions":[],"available_refs":[],"suggested_refs":[]
                }
            })),
        };
        for syntax in [ListSyntax::Cli, ListSyntax::Mcp] {
            let text = input(json!({"target":target}))
                .prepare(syntax)
                .unwrap()
                .run(&api, options(syntax, false))
                .await
                .unwrap();
            let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
            assert_eq!(text.contains("requested v1.18.15"), show, "{text}");
            assert!(text.contains("github:example/demo@01234567"));
            assert!(text.contains("committed 2026-08-07"));
            assert!(text.contains(&pin));
            if indexed_ref != sha {
                assert!(text.contains(&format!("indexed from ref {indexed_ref}")));
                assert_eq!(text.matches("v1.18.15").count(), 1);
            }
        }
    }
}

#[tokio::test]
async fn annotated_source_inventory_renders_quoted_locators_and_preparation() {
    let target = "npm:demo@2.0.0";
    let cursor = "next 'marker'";
    let mut response = json!({
        "inventory_kind":"source", "requested_target":target, "code_index_state":"indexing",
        "canonical_target":"github:example/demo@feature/maintainer's-fix",
        "entries":[{"kind":"file","path":"src/name'with-space.js"}],
        "has_more":true,"next_cursor":cursor,
        "target_resolution":{
            "requested":{"kind":"package_exact_version","registry":"npm","package_name":"demo","version":"2.0.0"},
            "served":{"repo_url":"https://github.com/example/demo","commit_sha":"0123456789abcdef","git_ref":"v1"},
            "freshness":"fallback_recent","freshness_reason":"requested_ref_indexing",
            "available_versions":[{"version":"1.0.0","ref":"v1"}],"available_refs":[],"suggested_refs":[{"ref":"main"}]
        }
    });
    let cli = Inventory {
        expected: json!({"target":target,"after":"previous","wait_timeout_ms":30000}),
        response: Ok(response.clone()),
    };
    let args = json!({"target":target,"after":"previous"});
    let text = input(args)
        .prepare(ListSyntax::Cli)
        .unwrap()
        .run(&cli, options(ListSyntax::Cli, false))
        .await
        .unwrap();
    for line in [
        "  - github:example/demo@01234567 (indexed from ref v1, older snapshot)",
        r#"Read files: githits read --literal-path -- 'github:example/demo@feature/maintainer'"'"'s-fix' "$path""#,
        "src/name'with-space.js",
        "Preparing:",
        "  - npm:demo@2.0.0 (indexing, no estimate available)",
        "Requested: npm:demo@2.0.0",
        "Requested ref is being indexed.",
        "queryable now: versions=1.0.0@v1",
        "suggested refs (may need indexing): main",
        "More results:",
        r#"  --after 'next '"'"'marker'"'"''"#,
        "To check for newer results, retry list with --wait 30000. Omit --after.",
    ] {
        assert!(
            text.lines().any(|actual| actual == line),
            "missing {line:?} in:\n{text}"
        );
    }

    response["entries"] = json!([]);
    response["has_more"] = json!(false);
    response["next_cursor"] = Value::Null;
    response["target_resolution"]["served"] = Value::Null;
    response["target_resolution"]["freshness"] = json!("indexing");
    response["target_resolution"]["freshness_reason"] = json!("no_current_fallback");
    let mcp = Inventory {
        expected: json!({"target":target,"wait_timeout_ms":30000}),
        response: Ok(response),
    };
    let text = input(json!({"target":target}))
        .prepare(ListSyntax::Mcp)
        .unwrap()
        .run(&mcp, options(ListSyntax::Mcp, false))
        .await
        .unwrap();
    assert!(text.starts_with("No files available yet.\n\nPreparing:"));
    assert!(
        text.contains("Requested target is being indexed; no current snapshot is available yet.")
    );
    assert!(text.ends_with("Retry this list with wait_timeout_ms=30000."));
}

#[tokio::test]
async fn annotated_site_inventory_only_recommends_a_shared_page_target() {
    for (second_target, has_guidance) in [
        ("site:docs.example.test", true),
        ("site:docs.example.test/en", false),
    ] {
        let api = Inventory {
            expected: json!({"target":"site:docs.example.test","wait_timeout_ms":30000}),
            response: Ok(json!({
                "inventory_kind":"site","requested_target":"site:docs.example.test","has_more":false,
                "entries":[
                    {"kind":"page","path":"setup/","read":{"target":"site:docs.example.test","path":"setup"}},
                    {"kind":"page","path":"upgrade/","read":{"target":second_target,"path":"upgrade"}},
                    {"kind":"page","path":"about/","read":{"target":"https://docs.example.test/about/","path":null}}
                ]
            })),
        };
        let text = input(json!({"target":"site:docs.example.test"}))
            .prepare(ListSyntax::Mcp)
            .unwrap()
            .run(&api, options(ListSyntax::Mcp, false))
            .await
            .unwrap();
        assert_eq!(
            text.contains(r#"Read pages: read target="site:docs.example.test" path=$path"#),
            has_guidance
        );
        assert!(text.starts_with("Sources:\n  - site:docs.example.test (hosted documentation)"));
        assert!(text.ends_with("setup\nupgrade\nhttps://docs.example.test/about/"));
    }
}

#[tokio::test]
async fn source_inventory_json_preserves_metadata_provenance_and_timing() {
    let target = "npm:demo@1.2.3";
    let pinned = "github:example/demo@0123456789abcdef";
    let api = Inventory {
        expected: json!({"target":target,"wait_timeout_ms":30000}),
        response: Ok(json!({
            "inventory_kind":"source", "requested_target":target, "canonical_target":target,
            "entries":[
                {"kind":"file","path":"src/main.ts","language":"typescript","file_type":"source",
                 "intent":"PRODUCTION","byte_size":120,"line_count":6,"content_hash":"fixture-hash",
                 "read":{"target":pinned,"path":"packages/demo/src/main.ts"}},
                {"kind":"directory","path":"src/internal","browse":{"target":target,"paths":["src/internal/"]}}
            ],
            "has_more":true,"next_cursor":"next +/%","indexed_version":"1.2.3",
            "code_index_state":"indexing","indexing_status":"indexing","indexing_ref":"fixture-indexing",
            "resolution":{"requested_version":"1.2.3","resolved_ref":"v1.2.3","commit_sha":"0123456789abcdef"},
            "target_resolution":{
                "requested":{"kind":"package_exact_version","registry":"npm","package_name":"demo","version":"1.2.3"},
                "served":{"repo_url":"https://github.com/example/demo","git_ref":"v1.2.3","commit_sha":"0123456789abcdef"},
                "freshness":"fallback_recent","freshness_reason":"requested_ref_indexing","indexing_ref":"fixture-indexing",
                "available_versions":[{"ref":"v1.2.3","version":"1.2.3"}],"available_refs":[],"suggested_refs":[{"ref":"main"}]
            },
            "available_versions":[{"ref":"v1.2.3","version":"1.2.3"}],
            "indexing_estimate":{"lower_seconds":15,"upper_seconds":35,"elapsed_seconds":3,"sample_count":10,"source":"fixture"}
        })),
    };
    let output = input(json!({"target":target,"format":"json"}))
        .prepare(ListSyntax::Mcp)
        .unwrap()
        .run(&api, options(ListSyntax::Mcp, false))
        .await
        .unwrap();
    let payload: Value = serde_json::from_str(&output).unwrap();
    assert_eq!(
        payload,
        json!({
            "hint":null,"indexingEstimates":[],"inventoryKind":"SOURCE","requestedTarget":target,"canonicalTarget":target,
            "entries":[
                {"kind":"FILE","path":"src/main.ts","title":null,"language":"typescript","fileType":"source",
                 "intent":"PRODUCTION","byteSize":120,"lineCount":6,"contentHash":"fixture-hash",
                 "read":{"target":pinned,"path":"packages/demo/src/main.ts"},"browse":null},
                {"kind":"DIRECTORY","path":"src/internal","title":null,"language":null,"fileType":null,
                 "intent":null,"byteSize":null,"lineCount":null,"contentHash":null,
                 "read":null,"browse":{"target":target,"paths":["src/internal/"]}}
            ],
            "hasMore":true,"nextCursor":"next +/%","indexedVersion":"1.2.3",
            "codeIndexState":"INDEXING","indexingStatus":"INDEXING","indexingRef":"fixture-indexing",
            "resolution":{"requestedVersion":"1.2.3","requestedRef":null,"resolvedRef":"v1.2.3","commitSha":"0123456789abcdef"},
            "targetResolution":{
                "requested":{"kind":"package_exact_version","registry":"npm","packageName":"demo","version":"1.2.3",
                             "repoUrl":null,"gitRef":null,"commitSha":null,"releaseCorrespondence":null},
                "resolvedRequested":null,
                "served":{"kind":null,"registry":null,"packageName":null,"version":null,
                          "repoUrl":"https://github.com/example/demo","gitRef":"v1.2.3","commitSha":"0123456789abcdef","releaseCorrespondence":null},
                "freshness":"fallback_recent","freshnessReason":"requested_ref_indexing","indexingRef":"fixture-indexing",
                "availableVersions":[{"ref":"v1.2.3","version":"1.2.3"}],"availableRefs":[],"suggestedRefs":[{"ref":"main","version":null}]
            },
            "availableVersions":[{"ref":"v1.2.3","version":"1.2.3"}],
            "indexingEstimate":{"lowerSeconds":15,"upperSeconds":35,"elapsedSeconds":3,"sampleCount":10,"source":"fixture"},
            "inventoryState":null,"crawlStatus":null,"coverageState":null,"coverageReason":null,"preparation":null
        })
    );
}

#[tokio::test]
async fn ref_recovery_keeps_the_requested_paths_and_drops_the_cursor() {
    let target = "github:example/demo@absent";
    for syntax in [ListSyntax::Mcp, ListSyntax::Cli] {
        let api = Inventory {
            expected: json!({"target":target,"paths":["src/"],"wait_timeout_ms":30000,"after":"old"}),
            response: Err(
                json!({"status":404,"code":"REF_NOT_FOUND","detail":"Missing ref.","repo_url":"https://github.com/example/demo","git_ref":"absent","available_refs":[],"suggested_refs":[{"ref":"branch/new","version":null}]}),
            ),
        };
        let error = input(json!({"target":target,"paths":["src/"],"after":"old"}))
            .prepare(syntax)
            .unwrap()
            .run(&api, options(syntax, false))
            .await
            .unwrap_err();
        let details = error.details.unwrap();
        assert_eq!(details["availableRefs"], json!([]));
        assert_eq!(details["requestedRef"], "absent");
        let action = details["action"].as_str().unwrap();
        assert!(
            action.contains("https://github.com/example/demo@branch/new")
                && action.contains("src/")
                && !action.contains("old")
        );
    }
}

#[tokio::test]
async fn selects_only_the_inventory_groups_consumed_by_the_output() {
    use githits_api::ListGroup::{self, *};
    struct Fields(Vec<ListGroup>);
    impl ListApi for Fields {
        async fn list(&self, request: &ListRequest) -> Result<ListResponse, ListError> {
            assert_eq!(request.fields, self.0);
            Ok(serde_json::from_value(json!({
                "inventory_kind":"source","requested_target":request.target,"has_more":false,"entries":[]
            })).unwrap())
        }
    }
    for (target, paths, format, silent, groups) in [
        ("npm:demo", vec!["src/"], "text", true, vec![]),
        (
            "npm:demo",
            vec![],
            "json",
            true,
            vec![Hint, IndexingEstimates, ResolutionDetails],
        ),
        (
            "npm:demo",
            vec![],
            "text",
            false,
            vec![IndexingEstimates, ResolutionDetails],
        ),
        (
            "npm:demo",
            vec!["a/"],
            "text",
            false,
            vec![Hint, IndexingEstimates, ResolutionDetails],
        ),
        (
            "site:docs.example.test",
            vec!["guide"],
            "text",
            false,
            vec![IndexingEstimates],
        ),
        (
            "site:docs.example.test",
            vec![],
            "json",
            false,
            vec![Hint, IndexingEstimates],
        ),
    ] {
        let output = input(json!({"target":target,"paths":paths,"format":format}))
            .prepare(ListSyntax::Cli)
            .unwrap()
            .run(&Fields(groups), options(ListSyntax::Cli, silent))
            .await
            .unwrap();
        if format == "json" {
            assert_eq!(
                serde_json::from_str::<Value>(&output).unwrap().get("hint"),
                Some(&Value::Null)
            );
        }
    }
}

#[tokio::test]
async fn aggregate_timing_supersedes_singular_and_distinguishes_requested_from_served() {
    let target = "npm:demo@2";
    let mut page = json!({
       "inventory_kind":"source","requested_target":target,"has_more":false,"entries":[],
       "code_index_state":"indexing","indexing_estimate":{"lower_seconds":20,"upper_seconds":65},
       "indexing_estimates":[{"kind":"repository","targets":[target],"estimate":{"lower_seconds":5,"upper_seconds":9}}],
       "target_resolution":{
           "freshness":"fallback_recent","available_refs":[],"suggested_refs":[],"available_versions":[],
           "resolved_requested":{"repo_url":"https://github.com/x/y","commit_sha":"123456789","committed_at":"2026-03-01T10:00:00Z","release_correspondence":"tag_inferred"},
           "served":{"repo_url":"https://github.com/x/y","commit_sha":"987654321","committed_at":"2025-03-01T10:00:00Z","release_correspondence":"unverified"}
       }
    });
    for (timing, wait) in [("5-9s", 20000), ("20-65s", 80000)] {
        let api = Inventory {
            expected: json!({"target":target,"wait_timeout_ms":30000}),
            response: Ok(page.clone()),
        };
        let text = input(json!({"target":target}))
            .prepare(ListSyntax::Cli)
            .unwrap()
            .run(&api, options(ListSyntax::Cli, false))
            .await
            .unwrap();
        for fact in [
            timing,
            &format!("--wait {wait}"),
            "98765432 (committed 2025-03-01, release: unverified",
            "12345678 (committed 2026-03-01, release: tag inferred",
        ] {
            assert!(text.contains(fact), "{fact} missing in {text}");
        }
        page["indexing_estimates"] = json!([]);
    }
}

#[tokio::test]
async fn aggregate_only_preparation_and_multiline_hints_are_mutually_exclusive() {
    let hint = "No indexed files.\nTry this:\ngithits list 'github:org/repo' 'some  folder/a\\b'";
    for (target, kind, entries, pending) in [
        ("npm:demo", "source", json!([]), false),
        (
            "npm:demo",
            "source",
            json!([{"path":"file","kind":"file"}]),
            false,
        ),
        ("npm:demo", "source", json!([]), true),
        ("site:docs.example.test", "site", json!([]), true),
    ] {
        let estimates = if pending {
            json!([{"kind":"documentation","targets":[target],"unavailable_reason":"unsupported_work"}])
        } else {
            json!([])
        };
        let api = Inventory {
            expected: json!({"target":target,"paths":["guide"],"wait_timeout_ms":30000,"after":"prev"}),
            response: Ok(json!({
                "inventory_kind":kind,"requested_target":target,"has_more":false,"entries":entries,"hint":hint,"indexing_estimates":estimates
            })),
        };
        let text = input(json!({"target":target,"paths":["guide"],"after":"prev"}))
            .prepare(ListSyntax::Cli)
            .unwrap()
            .run(
                &api,
                ListTextOptions {
                    width: 26,
                    ..options(ListSyntax::Cli, false)
                },
            )
            .await
            .unwrap();
        if pending {
            assert!(
                text.contains("available yet.")
                    && text.contains("Omit --after.")
                    && text.contains("--wait 30000"),
                "{text}"
            );
        }
        if !pending && entries == json!([]) {
            assert!(text.contains(hint), "{text}");
        } else {
            assert!(!text.contains("Try this"), "{text}");
        }
    }
}

#[tokio::test]
async fn preparation_suppresses_unrelated_dates_and_shows_only_supplied_timing() {
    let target = "npm:demo";
    let page = json!({"inventory_kind":"source","requested_target":target,"has_more":false,"entries":[],
    "indexing_estimates":[{"kind":"repository","targets":[target],"repo_url":"https://github.com/x/y","commit_sha":"new","estimate":{"elapsed_seconds":12}}],
    "target_resolution":{"available_versions":[],"available_refs":[],"suggested_refs":[],
    "resolved_requested":{"repo_url":"https://github.com/x/y","commit_sha":"old","committed_at":"2025-03-01T00:00:00Z"},"freshness":"current"}
    });
    let api = Inventory {
        expected: json!({"target":target,"wait_timeout_ms":30000}),
        response: Ok(page),
    };
    let text = input(json!({"target":target}))
        .prepare(ListSyntax::Cli)
        .unwrap()
        .run(&api, options(ListSyntax::Cli, false))
        .await
        .unwrap();
    assert!(
        text.contains("github:x/y@new (indexing, elapsed: 12s)") && !text.contains("2025-03-01"),
        "{text}"
    );
}

#[tokio::test]
async fn list_indexing_uses_structured_duration_and_alternatives() {
    let args = json!({"target":"npm:express","wait_timeout_ms":0});
    let api = Inventory {
        expected: args.clone(),
        response: Err(serde_json::from_str(include_str!(
            "../../githits-api/tests/fixtures/list-indexing.json"
        ))
        .unwrap()),
    };
    for (syntax, wait) in [
        (ListSyntax::Mcp, "wait_timeout_ms=60000"),
        (ListSyntax::Cli, "--wait 60000"),
    ] {
        let error = input(args.clone())
            .prepare(syntax)
            .unwrap()
            .run(&api, options(syntax, false))
            .await
            .unwrap_err();
        let details = error.details.as_ref().unwrap();
        assert_eq!(details["indexingEstimate"]["sampleCount"], 6);
        assert_eq!(details["package"], "npm:express");
        assert!(details.get("indexingRef").is_none());
        let text = format_list_error(&error, "npm:express", 100);
        for expected in [
            "estimated total: 7-42s, elapsed: 4s",
            "Indexed alternatives: versions/refs 5.2.1",
            "Choose an indexed package version for immediate results.",
            wait,
        ] {
            assert!(text.contains(expected), "{text}");
        }
    }
}

/// The public API problem has no structured reason for a rejected repository
/// URL; it appends its own guidance, which the client must not repeat.
#[tokio::test]
async fn validation_keeps_the_api_guidance_and_adds_only_the_cursor_retry() {
    const GUIDANCE: &str =
        "Use the HTTPS URL of the repository root or a public mirror on a supported host.";
    for (detail, after) in [
        (
            format!("git.example.org is not a supported repository host. {GUIDANCE}"),
            None,
        ),
        (
            format!("Repository target must be a supported public URL. {GUIDANCE}"),
            None,
        ),
        (
            "Repository target must include a public repository root.".to_owned(),
            None,
        ),
        ("limit: must be at most 1000.".to_owned(), Some("fixture")),
    ] {
        let target = "https://git.example.org/a/b";
        let api = Inventory {
            expected: match after {
                Some(after) => json!({"target":target, "after":after, "wait_timeout_ms":0}),
                None => json!({"target":target, "wait_timeout_ms":0}),
            },
            response: Err(json!({"status":400,"code":"VALIDATION_ERROR","detail":detail})),
        };
        let args = match after {
            Some(after) => json!({"target":target, "after":after, "wait_timeout_ms":0}),
            None => json!({"target":target, "wait_timeout_ms":0}),
        };
        let error = input(args)
            .prepare(ListSyntax::Cli)
            .unwrap()
            .run(&api, options(ListSyntax::Cli, false))
            .await
            .unwrap_err();
        assert_eq!(error.code, "INVALID_ARGUMENT");
        assert!(!error.retryable);
        assert!(!error.message.contains("Correct the request and try again."));
        if after.is_some() {
            assert_eq!(
                error.message,
                format!(
                    "{detail} Retry once without `after`; if validation still fails, correct the request."
                )
            );
        } else {
            assert_eq!(error.message, detail);
        }
        let details = error.details.as_ref().unwrap();
        assert_eq!(details["graphqlCode"], "VALIDATION_ERROR");
        assert!(details.get("action").is_none());
    }
}

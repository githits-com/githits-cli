use githits_tools::{
    ReadApi, ReadError, ReadInput, ReadRequest, ReadResponse, ReadSyntax, ReadTextOptions,
    tool_definition,
};
use serde_json::{Value, json};

struct Source {
    result: Value,
    expected_target: &'static str,
    expected_path: Option<&'static str>,
    expected_range: (Option<u32>, Option<u32>),
    expected_wait: u32,
}

impl ReadApi for Source {
    async fn read(&self, request: ReadRequest) -> Result<ReadResponse, ReadError> {
        if self.expected_target.starts_with("site:") {
            assert!(!request.source_details);
        } else if self.result["kind"] == "code" || self.result["kind"] == "symbol_resolution" {
            assert!(request.source_details);
        }
        assert_eq!(request.target, self.expected_target);
        assert_eq!(request.path.as_deref(), self.expected_path);
        assert_eq!((request.start_line, request.end_line), self.expected_range);
        assert_eq!(request.wait_timeout_ms, self.expected_wait);
        Ok(serde_json::from_value(self.result.clone()).unwrap())
    }
}

fn options(syntax: ReadSyntax) -> ReadTextOptions {
    ReadTextOptions {
        syntax,
        verbose: true,
        width: 0,
        color: false,
    }
}

#[test]
fn the_read_catalog_keeps_the_first_sentence_within_discovery_limits() {
    let descriptor = tool_definition("read").unwrap();
    let sentence = "Read an indexed source file, code symbol, or documentation section.";
    assert_eq!(
        descriptor.description.split_once('.').unwrap().0.len(),
        sentence.len() - 1
    );
    assert!(descriptor.description.starts_with(sentence));
    assert_eq!(
        descriptor.description.chars().take(80).collect::<String>(),
        "Read an indexed source file, code symbol, or documentation section. Pass target "
    );
}

#[tokio::test]
async fn caps_code_before_requesting_it_and_keeps_source_gaps_visible() {
    let input: ReadInput = serde_json::from_value(json!({
        "target":"npm:@scope/demo@1.2.3",
        "path": "src/café a+b.ts:7",
        "start_line": 4,
        "wait_timeout_ms": 210000,
        "format": "json"
    }))
    .unwrap();
    let api = Source {
        expected_target: "npm:@scope/demo@1.2.3",
        expected_path: Some("src/café a+b.ts:7"),
        expected_range: (Some(4), Some(153)),
        expected_wait: 210_000,
        result: json!({
            "kind":"code", "path":"src/café a+b.ts:7", "repository_file_path":"packages/demo/src/café a+b.ts:7",
            "is_binary":false, "code_index_state":"current", "indexing_ref":null,
            "target_resolution":{
                "requested":{"kind":"package_exact_version","registry":"npm","name":"@scope/demo","version":"1.2.3"},
                "resolved_requested":{"commit_sha":"0123456789","committed_at":"2021-02-20T15:26:06Z"},
                "served":{"commit_sha":"0123456789","committed_at":"2021-02-20T15:26:06Z"}, "freshness":"current"
            },
            "metadata":{"language":"typescript","total_lines":500},
            "content":{"body":vec!["line";150].join("\n"),"start_line":4,"end_line":153}
        }),
    };
    let text = input
        .prepare(ReadSyntax::Mcp)
        .unwrap()
        .run(&api, options(ReadSyntax::Mcp))
        .await
        .unwrap();
    let result: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(result["path"], "src/café a+b.ts:7");
    assert_eq!(result["registry"], "npm");
    assert_eq!(result["endLine"], 153);
    assert_eq!(
        result["targetResolution"]["served"]["commitSha"],
        "0123456789"
    );
    assert_eq!(
        result["targetResolution"]["served"]["committedAt"],
        "2021-02-20T15:26:06Z"
    );
    assert_eq!(
        result["targetResolution"]["resolvedRequested"]["committedAt"],
        "2021-02-20T15:26:06Z"
    );
    assert!(
        result["targetResolution"]["requested"]
            .get("committedAt")
            .is_none()
    );
    assert!(
        !result
            .as_object()
            .unwrap()
            .contains_key("indexingEstimates")
    );
    assert!(
        result["hint"]
            .as_str()
            .unwrap()
            .contains("retry with start_line=154.")
    );
}

#[tokio::test]
async fn code_text_keeps_served_and_requested_commit_dates_separate() {
    let api = Source {
        expected_target: "github:example/repo",
        expected_path: Some("src/main.rs"),
        expected_range: (Some(1), Some(1)),
        expected_wait: 0,
        result: json!({
            "kind":"code","path":"src/main.rs","repository_file_path":"src/main.rs",
            "is_binary":false,"code_index_state":"stale","target_resolution":{
                "requested":{"kind":"repo_head","repo_url":"https://github.com/example/repo"},
                "resolved_requested":{"repo_url":"https://github.com/example/repo",
                    "commit_sha":"9999999999","committed_at":"2026-03-19T00:00:00Z"},
                "served":{"repo_url":"https://github.com/example/repo",
                    "commit_sha":"0123456789","committed_at":"2026-03-11T00:00:00Z"},
                "freshness":"fallback_recent"
            },
            "metadata":{"language":"rust","total_lines":10},
            "content":{"body":"body","start_line":1,"end_line":1},
        }),
    };
    for syntax in [ReadSyntax::Cli, ReadSyntax::Mcp] {
        let input: ReadInput = serde_json::from_value(json!({
            "target":"github:example/repo","path":"src/main.rs",
            "start_line":1,"end_line":1,"wait_timeout_ms":0,
        }))
        .unwrap();
        let text = input
            .prepare(syntax)
            .unwrap()
            .run(&api, options(syntax))
            .await
            .unwrap();
        assert!(
            text.contains("github:example/repo@01234567 (committed 2026-03-11, older snapshot)")
        );
        assert!(text.contains(
            "Requested: github:example/repo@99999999 (committed 2026-03-19, observed HEAD)"
        ));
    }
}

#[tokio::test]
async fn renders_symbol_candidates_for_fragment_and_explicit_selector() {
    let mut api = Source {
        expected_target: "github:lodash/lodash@c6e281b#map",
        expected_path: None,
        expected_range: (None, None),
        expected_wait: 30_000,
        result: json!({
            "kind":"symbol_resolution","status":"AMBIGUOUS","has_more":true,
            "repo_url":"https://github.com/lodash/lodash","git_ref":"c6e281b",
            "code_index_state":"current","candidates":[
                {"name":"map","qualified_path":"runInContext.map","kind":"function",
                    "arity":2,"file_path":"lodash.js","start_line":9620,"end_line":9623},
                {"name":null,"qualified_path":null,"kind":null,"arity":null,
                    "file_path":null,"start_line":null,"end_line":null}
            ],
        }),
    };
    for (syntax, target, selector, instruction) in [
        (
            ReadSyntax::Cli,
            "github:lodash/lodash@c6e281b#map",
            None,
            "More matches exist; narrow with an exact path.",
        ),
        (
            ReadSyntax::Mcp,
            "github:lodash/lodash@c6e281b",
            Some("map"),
            "More matches exist; narrow with an exact path or qualified selector.",
        ),
    ] {
        api.expected_target = target;
        for format in ["text", "json"] {
            let input: ReadInput = serde_json::from_value(json!({
                "target":target,"selector":selector,"format":format,
            }))
            .unwrap();
            let output = input
                .prepare(syntax)
                .unwrap()
                .run(&api, options(syntax))
                .await
                .unwrap();
            if format == "json" {
                let result: Value = serde_json::from_str(&output).unwrap();
                assert_eq!(result["hasMore"], true);
                assert_eq!(result["target"], target);
                assert_eq!(result["selector"], "map");
                assert_eq!(result["repoUrl"], "https://github.com/lodash/lodash");
                assert_eq!(result["gitRef"], "c6e281b");
                assert_eq!(result["codeIndexState"], "CURRENT");
                assert_eq!(result["candidates"][0]["qualifiedPath"], "runInContext.map");
                assert_eq!(result["candidates"][0]["filePath"], "lodash.js");
                assert_eq!(result["candidates"][1]["startLine"], Value::Null);
                assert!(result.get("suggestions").is_none());
            } else {
                assert!(output.starts_with(
                    "AMBIGUOUS: map\nPaths are relative to github:lodash/lodash@c6e281b.\n"
                ));
                assert!(output.contains("Candidate: runInContext.map | lodash.js:9620-9623\n"));
                assert!(output.contains("Candidate: map | ?:?-?\n"));
                assert!(output.ends_with(&format!("{instruction}\n")));
            }
        }
    }
}

#[tokio::test]
async fn full_github_url_symbol_read_preserves_the_slash_ref_and_caller_locator() {
    let target = "https://github.com/lodash/lodash@refs/tags/4.17.21";
    let api = Source {
        expected_target: target,
        expected_path: None,
        expected_range: (None, None),
        expected_wait: 0,
        result: json!({
            "kind":"symbol_resolution","status":"NOT_FOUND","has_more":false,
            "repo_url":"https://github.com/lodash/lodash","git_ref":"c6e281b",
            "code_index_state":"current","candidates":[],
        }),
    };
    for syntax in [ReadSyntax::Cli, ReadSyntax::Mcp] {
        let input: ReadInput = serde_json::from_value(json!({
            "target":target,"selector":"missing","format":"json","wait_timeout_ms":0,
        }))
        .unwrap();
        let output = input
            .prepare(syntax)
            .unwrap()
            .run(&api, options(syntax))
            .await
            .unwrap();
        let result: Value = serde_json::from_str(&output).unwrap();
        assert_eq!(result["target"], target);
        assert!(result["action"].as_str().unwrap().contains(target));
    }
}

#[test]
fn accepts_full_urls_and_site_paths_but_rejects_conflicting_or_invalid_selectors() {
    for target in [
        "https://gitlab.com/group/repo@main",
        "https://docs.example.test/guide",
        "site:docs.example.test",
    ] {
        for selector in ["title", " ", "a\nb"] {
            let input: ReadInput =
                serde_json::from_value(json!({"target":target,"path":"guide","selector":selector}))
                    .unwrap();
            assert_eq!(input.prepare(ReadSyntax::Mcp).is_ok(), selector == "title");
        }
    }
    let input: ReadInput =
        serde_json::from_value(json!({"target":"npm:demo#a","selector":"b"})).unwrap();
    assert!(input.prepare(ReadSyntax::Cli).is_err());
}

#[tokio::test]
async fn keeps_literal_selector_bytes_without_changing_the_target() {
    for selector in ["a#b", "a%20b"] {
        let expected_target = "npm:demo@1.2.3";
        let api = Source {
            expected_target,
            expected_path: None,
            expected_range: (None, None),
            expected_wait: 0,
            result: json!({
                "kind":"symbol_resolution","status":"NOT_FOUND","has_more":false,
                "repo_url":"https://github.com/example/demo","git_ref":"0123456789",
                "code_index_state":"current","candidates":[],
            }),
        };
        let input: ReadInput = serde_json::from_value(json!({
            "target":"npm:demo@1.2.3","selector":selector,"format":"json","wait_timeout_ms":0,
        }))
        .unwrap();
        let output = input
            .prepare(ReadSyntax::Mcp)
            .unwrap()
            .run(&api, options(ReadSyntax::Mcp))
            .await
            .unwrap();
        let result: Value = serde_json::from_str(&output).unwrap();
        assert_eq!(result["selector"], selector);
        assert!(result["action"].as_str().unwrap().contains(selector));
    }
}

#[tokio::test]
async fn unsupported_symbol_snapshot_suggests_search_then_an_exact_read() {
    let api = Source {
        expected_target: "npm:demo@1.2.3#map",
        expected_path: None,
        expected_range: (None, None),
        expected_wait: 0,
        result: json!({
            "kind":"symbol_resolution","status":"SNAPSHOT_UNSUPPORTED","has_more":false,
            "repo_url":"https://github.com/example/demo","git_ref":"0123456789",
            "code_index_state":"provisional","candidates":[],
        }),
    };
    for (syntax, action) in [
        (
            ReadSyntax::Cli,
            "Use githits search --in 'npm:demo@1.2.3' --source symbol -- 'map', then githits read <target> <path> --start N --end M with the returned file and range.",
        ),
        (
            ReadSyntax::Mcp,
            r#"Use search({"query":"map","target":"npm:demo@1.2.3","source":"symbol"}), then read the returned exact path with start_line and end_line."#,
        ),
    ] {
        let input: ReadInput = serde_json::from_value(json!({
            "target":"npm:demo@1.2.3#map","format":"json","wait_timeout_ms":0,
        }))
        .unwrap();
        let output = input
            .prepare(syntax)
            .unwrap()
            .run(&api, options(syntax))
            .await
            .unwrap();
        let result: Value = serde_json::from_str(&output).unwrap();
        assert_eq!(result["status"], "SNAPSHOT_UNSUPPORTED");
        assert_eq!(result["codeIndexState"], "PROVISIONAL");
        assert_eq!(result["action"], action);
    }
}

#[tokio::test]
async fn missing_symbol_search_replays_the_base_target_and_selector() {
    let api = Source {
        expected_target: "npm:demo@1.2.3",
        expected_path: None,
        expected_range: (None, None),
        expected_wait: 30_000,
        result: json!({
            "kind":"symbol_resolution","status":"NOT_FOUND","has_more":false,
            "repo_url":"https://github.com/example/demo","git_ref":"0123456789",
            "code_index_state":"current","candidates":[],
        }),
    };
    for (syntax, command) in [
        (
            ReadSyntax::Cli,
            r#"githits search --in 'npm:demo@1.2.3' --source symbol -- 'non'"'"'existent'"#,
        ),
        (
            ReadSyntax::Mcp,
            r#"search({"query":"non'existent","target":"npm:demo@1.2.3","source":"symbol"})"#,
        ),
    ] {
        let input: ReadInput = serde_json::from_value(json!({
            "target":"npm:demo@1.2.3","selector":"non'existent","format":"json",
        }))
        .unwrap();
        let output = input
            .prepare(syntax)
            .unwrap()
            .run(&api, options(syntax))
            .await
            .unwrap();
        let parsed: Value = serde_json::from_str(&output).unwrap();
        assert_eq!(parsed["status"], "NOT_FOUND");
        assert_eq!(parsed["candidates"], json!([]));
        assert_eq!(
            parsed["action"],
            format!("Search related names with {command} or inspect the indexed files.")
        );
    }
}

#[tokio::test]
async fn limits_only_mcp_docs_text_and_keeps_the_exact_continuation_target() {
    let api = Source {
        expected_target: "https://docs.example.test/old-path#large",
        expected_path: None,
        expected_range: (None, None),
        expected_wait: 30_000,
        result: json!({
            "kind":"documentation", "id":"docs:fixture",
            "docs_read_target":"https://docs.example.test/page",
            "source":{"kind":"crawled","url":"https://docs.example.test/page"},
            "metadata":{"title":"Guide","content_format":"markdown","breadcrumbs":[],"last_updated_at":"2026-12-09T01:00:00+02:00"},
            "content":{"start_line":20,"end_line":170,"total_lines":200,
                "body":vec!["body";151].join("\n"),"anchor":"large"}
        }),
    };
    let args = json!({"target": "https://docs.example.test/old-path#large"});
    let input: ReadInput = serde_json::from_value(args.clone()).unwrap();
    let text = input
        .prepare(ReadSyntax::Mcp)
        .unwrap()
        .run(&api, options(ReadSyntax::Mcp))
        .await
        .unwrap();
    assert!(
        text.starts_with("read | https://docs.example.test/page | Guide | lines 20-169/200\n\n")
    );
    assert!(text.ends_with("hint: Continue with read target=\"https://docs.example.test/page\" start_line=170 end_line=170."));
    let input: ReadInput =
        serde_json::from_value(json!({"target": args["target"], "format":"json"})).unwrap();
    let result = input
        .prepare(ReadSyntax::Mcp)
        .unwrap()
        .run(&api, options(ReadSyntax::Mcp))
        .await
        .unwrap();
    let payload: Value = serde_json::from_str(&result).unwrap();
    assert_eq!(payload["endLine"], 170);
    assert_eq!(payload["lastUpdatedAt"], "2026-12-08");
    assert_eq!(payload["anchor"], "large");
    assert!(payload.get("hint").is_none());
}

struct Problems {
    status: u16,
    code: &'static str,
    detail: &'static str,
}

impl ReadApi for Problems {
    async fn read(&self, _: ReadRequest) -> Result<ReadResponse, ReadError> {
        let mut problem: githits_api::RepositoryProblem =
            serde_json::from_value(json!({"code": self.code, "detail": self.detail})).unwrap();
        problem.common.status = self.status;
        Err(ReadError::Problem(Box::new(problem)))
    }
}

#[tokio::test]
async fn read_recovery_keeps_public_facts_and_uses_native_retry_syntax() {
    for syntax in [ReadSyntax::Cli, ReadSyntax::Mcp] {
        let input: ReadInput = serde_json::from_value(json!({
            "target":"github:example/demo@ref",
            "path": "src/index.js"
        }))
        .unwrap();
        let error = input
            .prepare(syntax)
            .unwrap()
            .run(
                &Problems {
                    status: 503,
                    code: "PACKAGE_INDEXING",
                    detail: "Code evidence is not ready.",
                },
                options(syntax),
            )
            .await
            .unwrap_err();
        assert_eq!(error.code, "INDEXING");
        assert!(error.retryable);
        let action = if syntax == ReadSyntax::Cli {
            "Retry this read with --wait 30000."
        } else {
            "Retry this read with wait_timeout_ms=30000."
        };
        assert_eq!(error.details, Some(json!({"action":action})));
    }
    let input: ReadInput = serde_json::from_value(
        json!({"target":"github:example/demo@missing","path":"src/index.js"}),
    )
    .unwrap();
    let error = input
        .prepare(ReadSyntax::Cli)
        .unwrap()
        .run(
            &Problems {
                status: 404,
                code: "REF_NOT_FOUND",
                detail: "The requested repository ref was not found.",
            },
            options(ReadSyntax::Cli),
        )
        .await
        .unwrap_err();
    assert_eq!(error.code, "REF_NOT_FOUND");
    assert_eq!(error.message, "The requested repository ref was not found.");
    assert!(error.details.is_none());
}

#[tokio::test]
async fn missing_file_guidance_preserves_the_exact_containing_prefix() {
    let input: ReadInput =
        serde_json::from_value(json!({"target":"npm:example","path":"-dir/café+ file.ts"}))
            .unwrap();
    let error = input
        .prepare(ReadSyntax::Cli)
        .unwrap()
        .run(
            &Problems {
                status: 404,
                code: "FILE_NOT_FOUND",
                detail: "File not found.",
            },
            options(ReadSyntax::Cli),
        )
        .await
        .unwrap_err();
    assert_eq!(error.code, "FILE_NOT_FOUND");
    assert_eq!(
        error.details,
        Some(json!({
            "filePath":"-dir/café+ file.ts",
            "action":"Use `githits list <target> -- '-dir/'`, then `githits read` a returned file path."
        }))
    );
}

fn code_source(target: &'static str, path: Option<&'static str>) -> Source {
    Source {
        expected_target: target,
        expected_path: path,
        expected_range: (None, None),
        expected_wait: 30_000,
        result: json!({
            "kind":"code", "path":path.unwrap_or("src/demo.ts"), "repository_file_path":path.unwrap_or("src/demo.ts"),
            "is_binary":false, "code_index_state":"current", "indexing_ref":null,
            "target_resolution":{
                "requested":{"kind":"repo_commit","repo_url":"https://github.com/example/demo","git_ref":"requested"},
                "resolved_requested":{"repo_url":"https://github.com/example/demo","commit_sha":"0123456789"},
                "served":{"repo_url":"https://github.com/example/demo","commit_sha":"0123456789"},
                "freshness":"current"
            },
            "metadata":{"language":"typescript","total_lines":1},
            "content":{"body":"line\n","start_line":1,"end_line":1}
        }),
    }
}

async fn read_fixture(api: &Source, syntax: ReadSyntax, format: &str) -> String {
    let input: ReadInput = serde_json::from_value(json!({
        "target": api.expected_target,
        "path": api.expected_path,
        "format": format,
    }))
    .unwrap();
    input
        .prepare(syntax)
        .unwrap()
        .run(api, options(syntax))
        .await
        .unwrap()
}

#[tokio::test]
async fn read_cli_snapshot_page_ids_keep_served_sha_when_path_contains_at_sign() {
    let api = code_source(
        "github:example/demo@0123456789abcdef0123456789abcdef01234567/packages/@scope/demo.ts",
        Some("packages/@scope/demo.ts"),
    );
    let response: Value =
        serde_json::from_str(&read_fixture(&api, ReadSyntax::Cli, "json").await).unwrap();
    assert_eq!(response["path"], "packages/@scope/demo.ts");
    assert_eq!(response["gitRef"], "0123456789");
    let text = read_fixture(&api, ReadSyntax::Cli, "text").await;
    assert_eq!(
        text,
        "packages/@scope/demo.ts · typescript · lines 1-1 of 1\nSources:\n  - github:example/demo@01234567\n\n1  line\n"
    );
}

#[tokio::test]
async fn read_formats_binary_empty_and_general_code_caps_separately() {
    let mut api = code_source("npm:demo#symbol", None);
    api.result["is_binary"] = true.into();
    api.result["content"] = json!({"body":null,"start_line":null,"end_line":null});
    api.result["metadata"]["total_lines"] = Value::Null;
    let payload: Value =
        serde_json::from_str(&read_fixture(&api, ReadSyntax::Cli, "json").await).unwrap();
    assert_eq!(payload["isBinary"], true);
    assert!(payload.get("content").is_none());
    assert!(
        read_fixture(&api, ReadSyntax::Mcp, "text")
            .await
            .ends_with("Binary file - cannot display as text.")
    );

    api.result["is_binary"] = false.into();
    api.result["content"] = json!({"body":"","start_line":0,"end_line":0});
    api.result["metadata"]["total_lines"] = 0.into();
    let payload: Value =
        serde_json::from_str(&read_fixture(&api, ReadSyntax::Cli, "json").await).unwrap();
    assert_eq!(payload["content"], "");
    assert!(payload.get("isBinary").is_none());
    assert!(
        read_fixture(&api, ReadSyntax::Mcp, "text")
            .await
            .ends_with("(no content returned)")
    );

    api.result["content"] =
        json!({"body":vec!["line";151].join("\n"),"start_line":20,"end_line":170});
    api.result["metadata"]["total_lines"] = 200.into();
    api.result["target_resolution"]["freshness"] = "fallback_recent".into();
    api.result["target_resolution"]["freshness_reason"] = "requested_ref_indexing".into();
    api.result["target_resolution"]["resolved_requested"]["commit_sha"] = "fedcba9812".into();
    let payload: Value =
        serde_json::from_str(&read_fixture(&api, ReadSyntax::Mcp, "json").await).unwrap();
    assert_eq!(payload["endLine"], 169);
    assert!(
        payload.get("hint").is_none(),
        "no exact continuation action on the wire"
    );
    let text = read_fixture(&api, ReadSyntax::Mcp, "text").await;
    assert!(text.contains("github:example/demo@01234567 (older snapshot)"));
    assert!(
        text.ends_with("Requested: github:example/demo@fedcba98\nRequested ref is being indexed.")
    );
}

#[tokio::test]
async fn empty_repo_docs_keep_the_locator_and_render_an_empty_range() {
    let mut api = Source {
        expected_target: "docs:opaque",
        expected_path: None,
        expected_range: (None, None),
        expected_wait: 30_000,
        result: json!({
            "kind":"documentation",
            "id":"docs:opaque",
            "docs_read_target":"docs:served",
            "source":{
                "kind":"repository","url":"https://github.com/example/demo",
                "repo_url":"https://github.com/example/demo","git_ref":"abc","file_path":"docs/a.md"
            },
            "metadata":{
                "owner":null,"title":"Empty","content_format":"markdown","breadcrumbs":[],
                "requested_ref":"v1"
            },
            "content":{"start_line":null,"end_line":null,"total_lines":0,"body":"","anchor":null}
        }),
    };
    let text = read_fixture(&api, ReadSyntax::Cli, "text").await;
    assert_eq!(
        text,
        "documentation [repo] - Empty\ndocsReadTarget: docs:served\npageId: docs:opaque\nsource: https://github.com/example/demo\nfile: docs/a.md @ v1\nrange: empty/0\n\n"
    );
    api.result["source"]
        .as_object_mut()
        .unwrap()
        .remove("file_path");
    let input: ReadInput = serde_json::from_value(json!({"target":"docs:opaque"})).unwrap();
    let error = input
        .prepare(ReadSyntax::Cli)
        .unwrap()
        .run(&api, options(ReadSyntax::Cli))
        .await
        .unwrap_err();
    assert_eq!(error.code, "PROTOCOL_ERROR");
}

#[tokio::test]
async fn selected_read_retains_nullable_release_evidence_timing_and_actions() {
    let mut api = code_source("npm:express", Some("package.json"));
    api.result = serde_json::from_str(include_str!(
        "../../githits-api/tests/fixtures/read-selected.json"
    ))
    .unwrap();
    let source = &mut api.result["target_resolution"];
    source["served"]["release_correspondence"] = json!("unverified");
    source["served"]["name"] = json!("express");
    source["served"]["registry"] = json!("npm");
    source["freshness"] = json!("fallback_recent");
    source["available_versions"] = json!([{"version":"4.0","ref":"v4.0"}]);
    source["available_refs"] = json!([{"ref":"main","version":null}]);
    source["suggested_refs"] = json!([{"ref":"dev","version":null}]);
    for syntax in [ReadSyntax::Mcp, ReadSyntax::Cli] {
        api.expected_range = if syntax == ReadSyntax::Mcp {
            (Some(1), Some(150))
        } else {
            (None, None)
        };
        let data: Value = serde_json::from_str(&read_fixture(&api, syntax, "json").await).unwrap();
        assert_eq!(
            data["targetResolution"]["requested"].get("releaseCorrespondence"),
            Some(&Value::Null)
        );
        assert_eq!(
            data["targetResolution"]["served"]["releaseCorrespondence"],
            "unverified"
        );
        assert_eq!(
            data["targetResolution"]["availableRefs"],
            json!([{"ref":"main"}])
        );
        assert_eq!(
            data["indexingEstimates"][0]["estimate"],
            json!({"lowerSeconds":12,"upperSeconds":31})
        );
        let text = read_fixture(&api, syntax, "text")
            .await
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        for phrase in [
            "queryable now: versions=4.0@v4.0 | refs=main",
            "suggested refs (may need indexing): dev",
            "match to express unconfirmed",
            "estimated total: 12-31s",
            "retry read with",
            "50000",
        ] {
            assert!(text.contains(phrase), "{text}");
        }
    }
}

#[tokio::test]
async fn symbol_suggestions_replace_the_generic_search_action() {
    let mut api = code_source("npm:demo#fun", None);
    api.result = json!({"kind":"symbol_resolution","status":"NOT_FOUND","message":"Choose a nearby definition.",
        "repo_url":"https://github.com/example/demo","git_ref":"main","code_index_state":"current","has_more":false,
        "candidates":[],"suggestions":[{"name":"run","qualified_path":"Demo.run","arity":2,"file_path":"src/demo.ts","reason":"similar name"}]});
    let baseline = Source {
        result: api.result.clone(),
        ..api
    };
    api.result["target_resolution"] = json!({
        "requested":{"kind":"package","registry":"npm","name":"demo"},
        "resolved_requested":{"registry":"npm","name":"demo","repo_url":"https://github.com/example/demo","git_ref":"main"},
        "served":{"registry":"npm","name":"demo","repo_url":"https://github.com/example/demo","git_ref":"main"},
        "freshness":"current","freshness_reason":"exact_current"
    });
    for syntax in [ReadSyntax::Cli, ReadSyntax::Mcp] {
        for format in ["text", "json"] {
            assert_eq!(
                read_fixture(&api, syntax, format).await,
                read_fixture(&baseline, syntax, format).await
            );
        }
    }
    let data: Value =
        serde_json::from_str(&read_fixture(&api, ReadSyntax::Mcp, "json").await).unwrap();
    assert_eq!(data["suggestions"][0]["arity"], 2);
    assert_eq!(data["message"], "Choose a nearby definition.");
    assert!(data.get("action").is_none());
    let text = read_fixture(&api, ReadSyntax::Cli, "text").await;
    assert!(text.contains(
        "Choose a nearby definition.\nSuggestion: Demo.run | src/demo.ts | similar name"
    ));
}

#[tokio::test]
async fn stale_read_keeps_requested_facts_unless_preparation_shows_the_same_commit() {
    let mut api = code_source("github:example/demo#sym", None);
    let source = &mut api.result["target_resolution"];
    source["requested"]["kind"] = json!("repo_head");
    source["freshness"] = json!("fallback_recent");
    source["freshness_reason"] = json!("requested_ref_indexing");
    source["resolved_requested"]["commit_sha"] = json!("f".repeat(40));
    source["resolved_requested"]["committed_at"] = json!("2026-01-01T00:00:00Z");
    api.result["indexing_estimates"] = json!([{"kind":"repository","targets":["github:example/demo"],"repo_url":"https://github.com/example/demo","commit_sha":"f".repeat(40)}]);
    for matching in [true, false] {
        let text = read_fixture(&api, ReadSyntax::Mcp, "text")
            .await
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(text.matches("observed HEAD").count(), 1, "{text}");
        assert_eq!(text.matches("committed 2026-01-01").count(), 1, "{text}");
        assert_eq!(
            text.contains("Requested: github:example/demo@ffffffff"),
            !matching,
            "{text}"
        );
        assert_eq!(
            text.contains("Requested ref is being indexed."),
            !matching,
            "{text}"
        );
        api.result["indexing_estimates"][0]["commit_sha"] = json!("e".repeat(40));
    }
}

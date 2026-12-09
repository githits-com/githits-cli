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
}

impl ReadApi for Source {
    async fn read(&self, request: ReadRequest) -> Result<ReadResponse, ReadError> {
        assert_eq!(request.target, self.expected_target);
        assert_eq!(request.path.as_deref(), self.expected_path);
        assert_eq!((request.start_line, request.end_line), self.expected_range);
        assert_eq!(request.wait_timeout_ms, 30_000);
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
        "format": "json"
    }))
    .unwrap();
    let api = Source {
        expected_target: "npm:@scope/demo@1.2.3",
        expected_path: Some("src/café a+b.ts:7"),
        expected_range: (Some(4), Some(153)),
        result: json!({
            "kind":"code", "path":"src/café a+b.ts:7", "repository_file_path":"packages/demo/src/café a+b.ts:7",
            "is_binary":false, "code_index_state":"current", "indexing_ref":null,
            "target_resolution":{
                "requested":{"kind":"package_exact_version","registry":"npm","name":"@scope/demo","version":"1.2.3"},
                "resolved_requested":{"commit_sha":"0123456789"},
                "served":{"commit_sha":"0123456789"}, "freshness":"current"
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
async fn limits_only_mcp_docs_text_and_keeps_the_exact_continuation_target() {
    let api = Source {
        expected_target: "https://docs.example.test/old-path#large",
        expected_path: None,
        expected_range: (None, None),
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
        let mut problem: githits_api::PublicProblem =
            serde_json::from_value(json!({"code": self.code, "detail": self.detail})).unwrap();
        problem.status = self.status;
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

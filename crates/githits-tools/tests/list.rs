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
            "`/` cannot be combined with other site paths.",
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
    assert!(payload.get("hint").is_none());
    assert!(payload.get("indexingEstimates").is_none());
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
}

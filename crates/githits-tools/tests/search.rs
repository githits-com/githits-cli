use githits_tools::{
    SearchApi, SearchError, SearchGroup, SearchInput, SearchObservation, SearchRequest,
    SearchStatusInput, SearchSyntax,
};
use serde_json::{Value, json};

const GROUPS: &[SearchGroup] = &[
    SearchGroup::ResultsWithHighlights,
    SearchGroup::Sources,
    SearchGroup::Progress,
];

struct Api {
    request: Option<Value>,
    observation: Value,
}

impl SearchApi for Api {
    async fn search(
        &self,
        request: &SearchRequest,
        groups: &[SearchGroup],
    ) -> Result<SearchObservation, SearchError> {
        assert_eq!(groups, GROUPS);
        assert_eq!(
            serde_json::to_value(request).unwrap(),
            *self.request.as_ref().unwrap()
        );
        Ok(serde_json::from_value(self.observation.clone()).unwrap())
    }

    async fn search_status(
        &self,
        search_ref: &str,
        wait_timeout_ms: u32,
        groups: &[SearchGroup],
    ) -> Result<SearchObservation, SearchError> {
        assert_eq!(groups, GROUPS);
        assert_eq!(search_ref, "reference/with %25");
        assert_eq!(wait_timeout_ms, 30_000);
        Ok(serde_json::from_value(self.observation.clone()).unwrap())
    }
}

fn search(value: Value) -> SearchInput {
    serde_json::from_value(value).unwrap()
}

fn status() -> SearchStatusInput {
    SearchStatusInput {
        search_ref: "reference/with %25".into(),
        wait_timeout_ms: None,
    }
}

#[test]
fn rejects_over_cap_waits_and_incompatible_targets_or_filters() {
    for (input, message) in [
        (
            json!({"query":"router","target":"npm:express","wait_timeout_ms":60001}),
            "wait_timeout_ms exceeds the public API limit of 60000 ms.",
        ),
        (
            json!({"query":"router","target":"site:docs.example.test","path_prefix":"lib/"}),
            "Path prefixes require a code search source. Remove the path prefix for documentation or symbol searches.",
        ),
        (
            json!({"query":"router","target":"npm:express","targets":["npm:demo"]}),
            "Provide either `target` for one search target or `targets` for multiple, not both.",
        ),
    ] {
        assert_eq!(
            search(input)
                .prepare(SearchSyntax::Mcp)
                .err()
                .unwrap()
                .message,
            message
        );
    }
    let input = SearchStatusInput {
        wait_timeout_ms: Some(60001),
        ..status()
    };
    assert_eq!(
        input.prepare(SearchSyntax::Cli).err().unwrap().message,
        "--wait exceeds the public API limit of 60000 ms."
    );
}

#[tokio::test]
async fn start_preserves_order_and_exact_available_locator_evidence() {
    let input = json!({
        "query":" guide OR reference ",
        "targets":["npm:@example/docs@1.2", "github:example/project@feature/docs", "site:HTTPS://DOCS.EXAMPLE.TEST/guide/", "https://github.com/example/project@feature/docs"],
        "source":"docs","name":"Getting started","language":"JavaScript","public_only":true,"kind":"function","category":"callable",
        "allow_partial_results":false,"limit":2,"offset":4,
    });
    let api = Api {
        request: Some(json!({
            "query":"(guide OR reference) AND (name:\"Getting started\" AND lang:JavaScript)",
            "targets":[{"registry":"npm","name":"@example/docs","version":"1.2"},{"repo_url":"https://github.com/example/project","git_ref":"feature/docs"},{"site":"site:docs.example.test/guide"}],
            "sources":["docs"],"allow_partial_results":false,"limit":2,"offset":4,"wait_timeout_ms":30000,
        })),
        observation: json!({
            "completed":true,"selected_fields":["results","results.highlights","sources","progress"],
            "query_warnings":[],"result":{
                "query":"guide","query_warnings":["parser warning"],"sources":["docs"],"partial_results":false,
                "results":[{"id":"fixture","result_type":"documentation_page","target_label":"site:docs.example.test/guide","title":"Guides","highlights":{"title":[[0,6]]},
                    "summary":"Public summary is not the producer's documentation preview.",
                    "locator":{"page_id":"fixture-page","docs_read_target":"https://docs.example.test/guide/","source_kind":"crawled","start_line":2,"end_line":5}}],
                "page":{"offset":4,"limit":2,"returned":1,"has_more":true},
                "source_status":[],
            },
            "sources":{"sources":["docs"],"partial_results":false,"source_status":[{
                "source":"docs","target_label":"site:docs.example.test/guide","result_count":1,
                "ignored_filters":[],"incompatible_filters":[],"ignored_query_features":[],"incompatible_query_features":["lang"],
                "applied_filters":[],"applied_query_features":["name"],"suggested_site_targets":[],"suggested_site_targets_truncated":false,"contributors":[]
            }]}
        }),
    };
    let output = search(input)
        .prepare(SearchSyntax::Cli)
        .unwrap()
        .run(&api, SearchSyntax::Cli)
        .await
        .unwrap()
        .json();
    assert_eq!(
        output["query"],
        json!({"raw":"guide OR reference","compiled":"(guide OR reference) AND (name:\"Getting started\" AND lang:JavaScript)","sources":["docs"],"warnings":["parser warning"],"allowPartialResults":false,"limit":2,"offset":4})
    );
    assert_eq!(output["nextOffset"], 5);
    assert_eq!(
        output["results"],
        json!([{
            "type":"documentation_page","target":"site:docs.example.test/guide","title":"Guides","highlights":{"title":[[0,6]]},
        "locator":{"pageId":"fixture-page","docsReadTarget":"https://docs.example.test/guide/","sourceKind":"CRAWLED","startLine":2,"endLine":5}
        }])
    );
    assert_eq!(
        output["sourceStatus"][0]["incompatibleQueryFeatures"],
        json!(["lang"])
    );
    assert_eq!(
        output["warnings"],
        json!([
            "parser warning",
            "Source 'docs' for site:docs.example.test/guide: incompatible query features [lang]"
        ])
    );
    assert!(output.get("searchRef").is_none());
}

#[tokio::test]
async fn status_distinguishes_active_no_snapshot_and_terminal_retained_snapshot() {
    let mut observation = json!({
        "completed":false, "search_ref":"reference/with %25", "status":"indexing", "query_warnings":[], "selected_fields":["results","progress"],
        "progress":{
            "targets_ready":0,"targets_total":1,"elapsed_ms":23,"query":"guide","sources":["docs"],"requested_sources":["auto"],
            "target_mode":"sites","requested_targets":[{"site":"site:docs.example.test"}],"filters":{},"targets":[]
        }
    });
    let api = Api {
        request: None,
        observation: observation.clone(),
    };
    let active = status()
        .prepare(SearchSyntax::Mcp)
        .unwrap()
        .run(&api, SearchSyntax::Mcp)
        .await
        .unwrap()
        .json();
    assert!(!active["completed"].as_bool().unwrap());
    assert!(active.get("result").is_none());
    assert_eq!(
        active["progress"]["next"],
        "search_status search_ref=\"reference/with %25\" wait_timeout_ms=30000"
    );
    assert_eq!(active["progress"]["targetMode"], "SITES");
    assert!(active["progress"].get("indexingEstimates").is_none());

    observation["status"] = json!("deferred");
    observation["result"] = json!({"query":"guide","query_warnings":[],"sources":["docs"],"results":[],"page":{"offset":0,"limit":10,"returned":0,"has_more":false},"partial_results":true,"source_status":[]});
    let api = Api {
        request: None,
        observation,
    };
    let terminal = status()
        .prepare(SearchSyntax::Cli)
        .unwrap()
        .run(&api, SearchSyntax::Cli)
        .await
        .unwrap()
        .json();
    assert_eq!(terminal["progress"]["next"], "rerun search");
    assert!(!terminal["completed"].as_bool().unwrap());
    assert_eq!(
        terminal["result"],
        json!({"query":{"raw":"guide","sources":["docs"]},"partialResults":true,"hasMore":false,"results":[],"sources":["docs"]})
    );
}

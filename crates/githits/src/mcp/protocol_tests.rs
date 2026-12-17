use super::{McpServer, ProgressSequence, mcp_skill, quick_start_guide};
use githits_tools::PkgInfoInput;
use rmcp::ServiceExt;
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines, ReadHalf, WriteHalf},
    task::JoinHandle,
    time::timeout,
};

const MODERN: &str = "2026-07-28";
const LEGACY: [&str; 5] = [
    "2024-10-07",
    "2024-11-05",
    "2025-03-26",
    "2025-06-18",
    "2025-11-25",
];
const SKILL_URI: &str = "skill://githits-mcp/SKILL.md";
const TEST_TIMEOUT: Duration = Duration::from_secs(5);

struct Peer {
    input: WriteHalf<DuplexStream>,
    output: Lines<BufReader<ReadHalf<DuplexStream>>>,
    task: JoinHandle<()>,
    id: u64,
    modern: bool,
}

impl Peer {
    fn start() -> Self {
        Self::start_with_package_handler(|_: PkgInfoInput| async {
            panic!("no API calls for MCP bootstrap")
        })
    }

    fn start_with_package_handler<F, Output>(handler: F) -> Self
    where
        F: Fn(PkgInfoInput) -> Output + Send + Sync + 'static,
        Output: Future<Output = Result<crate::PackageOutput, crate::Failure>> + Send + 'static,
    {
        let (client, transport) = tokio::io::duplex(16_384);
        let server = McpServer::new(handler);
        let task = tokio::spawn(async move {
            server
                .serve(transport)
                .await
                .unwrap()
                .waiting()
                .await
                .unwrap();
        });
        let (output, input) = tokio::io::split(client);
        Self {
            input,
            output: BufReader::new(output).lines(),
            task,
            id: 0,
            modern: true,
        }
    }

    async fn transmit(&mut self, frame: Value) {
        timeout(
            TEST_TIMEOUT,
            self.input.write_all(format!("{frame}\n").as_bytes()),
        )
        .await
        .expect("client writes request")
        .unwrap();
    }

    async fn call(&mut self, method: &str, mut params: Value) -> Value {
        self.id += 1;
        if self.modern {
            params["_meta"] = json!({
                "io.modelcontextprotocol/protocolVersion": MODERN,
                "io.modelcontextprotocol/clientCapabilities": {}
            });
        }
        self.transmit(json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params}))
            .await;
        let reply = self.receive().await;
        assert_eq!(reply["id"], self.id);
        reply
    }

    async fn receive(&mut self) -> Value {
        let reply = timeout(TEST_TIMEOUT, self.output.next_line())
            .await
            .expect("server answers")
            .unwrap()
            .expect("server stays connected");
        serde_json::from_str(&reply).unwrap()
    }

    async fn initialize(&mut self, revision: &str) {
        self.modern = false;
        let reply = self
            .call(
                "initialize",
                json!({
                    "protocolVersion": revision, "capabilities": {},
                    "clientInfo": {"name": "wire", "version": "1"}
                }),
            )
            .await;
        assert_eq!(reply["result"]["protocolVersion"], revision, "{reply}");
        assert_eq!(
            reply["result"]["capabilities"],
            json!({"tools": {"listChanged": true}, "logging": {}})
        );
        self.transmit(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await;
    }

    async fn tools_and_guide(&mut self) -> Value {
        let catalog = self.call("tools/list", json!({})).await;
        let guide = self
            .call("tools/call", json!({"name":"quick_start","arguments":{}}))
            .await;
        assert_eq!(guide["result"]["content"][0]["text"], quick_start_guide());
        let tools = &catalog["result"]["tools"];
        assert!(tools.as_array().is_some_and(|tools| !tools.is_empty()));
        tools.clone()
    }

    async fn finish(mut self) {
        self.input.shutdown().await.unwrap();
        timeout(TEST_TIMEOUT, self.task)
            .await
            .expect("server exits after EOF")
            .unwrap();
    }
}

#[test]
fn keychain_notice_preserves_research_progress_order() {
    let mut progress = ProgressSequence {
        latest: -1.0,
        offset: 0.0,
    };
    assert_eq!(progress.next(Some(0.0)), 0.0);
    assert_eq!(progress.next(Some(0.5)), 0.5);
    assert_eq!(progress.next(None), 1.5);
    assert_eq!(progress.next(Some(2.0)), 3.0);
}

#[tokio::test]
async fn keychain_wait_notice_reaches_stdio_clients_before_the_typed_timeout() {
    for version in [MODERN, LEGACY[4]] {
        let mut peer = Peer::start_with_package_handler(|_: PkgInfoInput| async {
            Err(crate::auth::stalled_keychain_fixture_error().await)
        });
        if version == MODERN {
            let discovery = peer.call("server/discover", json!({})).await;
            assert_eq!(discovery["result"]["capabilities"]["logging"], json!({}));
        } else {
            peer.initialize(version).await;
        }
        for (level, progress_token, expect_notice) in [
            (None, None, version != MODERN),
            (Some("warning"), None, false),
            (None, Some(0), true),
            (Some("info"), None, true),
        ] {
            let mut meta = json!({});
            if let Some(level) = level {
                if version == MODERN {
                    meta["io.modelcontextprotocol/logLevel"] = json!(level);
                } else {
                    let reply = peer.call("logging/setLevel", json!({"level":level})).await;
                    assert_eq!(reply["result"], json!({}), "{reply}");
                }
            }
            if version == MODERN {
                meta["io.modelcontextprotocol/protocolVersion"] = json!(version);
                meta["io.modelcontextprotocol/clientCapabilities"] = json!({});
            }
            if let Some(token) = progress_token {
                meta["progressToken"] = json!(token);
            }
            peer.id += 1;
            peer.transmit(json!({
                "jsonrpc": "2.0", "id": peer.id, "method": "tools/call", "params": {
                    "name": "pkg_info", "arguments": {"target": "pypi:apsw", "format": "json"},
                    "_meta": meta,
                }
            }))
            .await;
            if expect_notice {
                let notice = peer.receive().await;
                let message = crate::auth::WAIT_MESSAGE;
                if let Some(token) = progress_token {
                    assert_eq!(notice["method"], "notifications/progress");
                    assert_eq!(notice["params"]["progressToken"], token);
                    assert_eq!(notice["params"]["message"], message);
                } else {
                    assert_eq!(notice["method"], "notifications/message");
                    assert_eq!(notice["params"]["logger"], "githits.keychain");
                    assert_eq!(notice["params"]["data"], message);
                }
            }
            let response = peer.receive().await;
            assert_eq!(response["id"], peer.id);
            assert_eq!(response["result"]["isError"], true);
            let error: Value =
                serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(error["code"], "KEYCHAIN_TIMEOUT");
            assert_eq!(error["retryable"], true);
            assert!(
                error["error"]
                    .as_str()
                    .unwrap()
                    .contains("unlock the keychain, then retry")
            );
        }
        peer.finish().await;
    }
}

#[tokio::test]
async fn keychain_wait_notice_reaches_stdio_clients_during_a_slow_write() {
    // A client may need the wait notice to unblock the tool.
    let resume = std::sync::Arc::new(tokio::sync::Notify::new());
    let tool = resume.clone();
    let mut peer = Peer::start_with_package_handler(move |_: PkgInfoInput| {
        let tool = tool.clone();
        async move {
            let failure = crate::auth::slow_keychain_write_fixture().await;
            tool.notified().await;
            Err(failure)
        }
    });
    peer.initialize(LEGACY[4]).await;
    peer.id += 1;
    peer.transmit(json!({
        "jsonrpc": "2.0", "id": peer.id, "method": "tools/call", "params": {
            "name": "pkg_info", "arguments": {"target": "pypi:apsw", "format": "json"},
            "_meta": {"progressToken": 0},
        }
    }))
    .await;
    let notice = peer.receive().await;
    assert_eq!(notice["method"], "notifications/progress");
    assert_eq!(notice["params"]["message"], crate::auth::WAIT_MESSAGE);
    resume.notify_one();
    // The write's own result follows; the notice thread did not replace it.
    let response = peer.receive().await;
    let text = response["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("fixture write finished"), "{text}");
    peer.finish().await;
}

#[tokio::test]
async fn a_save_warning_precedes_an_immediate_tool_result() {
    let mut peer = Peer::start_with_package_handler(|_: PkgInfoInput| async {
        // Finish in the same poll that reports the failed save. There is no
        // intervening network wait for a detached notification to run in.
        crate::auth::warn_unsaved_refresh_fixture();
        Err(crate::Failure::new(
            "UNKNOWN",
            "fixture request finished",
            false,
        ))
    });
    peer.initialize(LEGACY[4]).await;
    peer.call("logging/setLevel", json!({"level":"error"}))
        .await;
    peer.call(
        "tools/call",
        json!({"name":"pkg_info","arguments":{"target":"pypi:apsw","format":"json"}}),
    )
    .await;
    peer.call("logging/setLevel", json!({"level":"warning"}))
        .await;
    peer.id += 1;
    peer.transmit(json!({
        "jsonrpc": "2.0", "id": peer.id, "method": "tools/call", "params": {
            "name": "pkg_info", "arguments": {"target": "pypi:apsw", "format": "json"},
        }
    }))
    .await;
    let first = peer.receive().await;
    let second = peer.receive().await;
    assert_eq!(
        first["method"], "notifications/message",
        "received {first} then {second}"
    );
    assert_eq!(first["params"]["logger"], "githits.auth");
    assert_eq!(second["id"], peer.id);
    peer.finish().await;
}

#[tokio::test]
async fn an_unsaved_refresh_is_reported_to_stdio_clients() {
    for version in [MODERN, LEGACY[4]] {
        for level in [Some("warning"), Some("error"), None] {
            let mut peer = Peer::start_with_package_handler(|_: PkgInfoInput| async {
                Err(crate::auth::unsaved_refresh_fixture().await)
            });
            let mut meta = json!({"progressToken": 0});
            if version == MODERN {
                peer.call("server/discover", json!({})).await;
                meta["io.modelcontextprotocol/protocolVersion"] = json!(version);
                meta["io.modelcontextprotocol/clientCapabilities"] = json!({});
                if let Some(level) = level {
                    meta["io.modelcontextprotocol/logLevel"] = json!(level);
                }
            } else {
                peer.initialize(version).await;
                if let Some(level) = level {
                    peer.call("logging/setLevel", json!({"level":level})).await;
                }
            }
            peer.id += 1;
            peer.transmit(json!({
                "jsonrpc": "2.0", "id": peer.id, "method": "tools/call", "params": {
                    "_meta": meta, "name": "pkg_info", "arguments": {"target": "pypi:apsw", "format": "json"},
                }
            }))
            .await;
            let progress = peer.receive().await;
            assert_eq!(progress["method"], "notifications/progress");
            assert_eq!(progress["params"]["message"], crate::auth::WAIT_MESSAGE);
            if level == Some("warning") || (version != MODERN && level.is_none()) {
                let notice = peer.receive().await;
                assert_eq!(
                    notice["method"], "notifications/message",
                    "received {notice} before the warning"
                );
                assert_eq!(notice["params"]["logger"], "githits.auth");
                assert_eq!(notice["params"]["level"], "warning");
                assert_eq!(
                    notice["params"]["data"],
                    "Could not save your refreshed GitHits sign-in: the system keychain is unavailable. This session continues. Once credential storage is writable, sign in again:\n  githits login --force"
                );
            }
            let response = peer.receive().await;
            let text = response["result"]["content"][0]["text"].as_str().unwrap();
            assert!(text.contains("fixture request finished"), "{text}");
            peer.finish().await;
        }
    }
}

#[tokio::test]
async fn discovery_keeps_legacy_initialize_available_and_catalogs_agree() {
    let mut modern = Peer::start();
    let discovery = modern.call("server/discover", json!({})).await;
    assert_eq!(discovery["result"]["supportedVersions"], json!([MODERN]));
    assert_eq!(
        discovery["result"]["capabilities"],
        json!({
            "tools": {"listChanged": true},
            "logging": {},
            "resources": {"listChanged": true},
            "extensions": {"io.modelcontextprotocol/skills": {"directoryRead": true}}
        })
    );
    let modern_tools = modern.tools_and_guide().await;
    modern.finish().await;

    for revision in LEGACY {
        let mut legacy = Peer::start();
        if revision == LEGACY[0] {
            let discovery = legacy.call("server/discover", json!({})).await;
            assert_eq!(discovery["result"]["supportedVersions"], json!([MODERN]));
        }
        legacy.initialize(revision).await;
        assert_eq!(legacy.tools_and_guide().await, modern_tools);
        for (method, params) in [
            ("skills/list", json!({})),
            ("skills/get", json!({"uri":SKILL_URI})),
            ("resources/read", json!({"uri":SKILL_URI})),
            ("resources/list", json!({})),
            ("resources/templates/list", json!({})),
            (
                "resources/directory/read",
                json!({"uri":"skill://githits-mcp"}),
            ),
        ] {
            let reply = legacy.call(method, params).await;
            assert_eq!(reply["error"]["code"], -32601, "{method}: {reply}");
        }
        legacy.finish().await;
    }
}

#[tokio::test]
async fn modern_skills_serve_the_canonical_catalog_and_resource() {
    let mut peer = Peer::start();
    let discovery = peer.call("server/discover", json!({})).await;
    let listing = peer.call("skills/list", json!({})).await;
    let expected = &mcp_skill().entry;
    assert_eq!(listing["result"]["skills"], json!([expected]));
    let entry = peer.call("skills/get", json!({"uri":SKILL_URI})).await;
    assert_eq!(entry["result"]["skill"], *expected);
    assert_eq!(entry["result"]["_meta"], discovery["result"]["_meta"]);

    let data = peer.call("resources/read", json!({"uri":SKILL_URI})).await;
    assert_eq!(
        data["result"]["contents"],
        json!([{
            "uri": SKILL_URI, "mimeType": "text/markdown", "text": mcp_skill().markdown
        }])
    );
    assert_eq!(expected["resources"][0]["size"], mcp_skill().markdown.len());
    let resource_list = peer.call("resources/list", json!({})).await;
    assert_eq!(
        resource_list["result"]["resources"],
        json!([{
            "uri": SKILL_URI, "name": "githits-mcp", "description": expected["frontmatter"]["description"],
            "mimeType": "text/markdown", "size": expected["resources"][0]["size"]
        }])
    );
    let templates = peer.call("resources/templates/list", json!({})).await;
    assert_eq!(
        templates["result"]["resourceTemplates"],
        json!([{
            "name": "io.modelcontextprotocol/skills", "uriTemplate": "skill://{+path}"
        }])
    );
    let directory = peer
        .call(
            "resources/directory/read",
            json!({"uri":"skill://githits-mcp"}),
        )
        .await;
    assert_eq!(
        directory["result"]["resources"],
        json!([{
            "uri": SKILL_URI, "name": "SKILL.md", "mimeType": "text/markdown",
            "size": expected["resources"][0]["size"]
        }])
    );

    for (method, params) in [
        ("skills/list", json!({"cursor":"invalid"})),
        ("skills/get", json!({"uri":"skill://unknown/SKILL.md"})),
        ("resources/read", json!({"uri":"skill://unknown/SKILL.md"})),
        ("resources/directory/read", json!({"uri":SKILL_URI})),
    ] {
        let reply = peer.call(method, params).await;
        assert_eq!(reply["error"]["code"], -32602, "{method}: {reply}");
    }
    peer.finish().await;
}

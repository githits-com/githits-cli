use crate::{Failure, PackageOutput, Surface, execute};
use githits_tools::{Format, PkgInfoInput, TextOptions, definitions};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ErrorData,
    Implementation, ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig,
    Tool, ToolAnnotations,
};
use rmcp::service::{RequestContext, RoleServer};
use rmcp::{ServerHandler, ServiceExt};
use serde::Deserialize;
use serde_json::{Value, json};
use std::future::Future;

struct McpServer<F>(F);

impl<F, Output> ServerHandler for McpServer<F>
where
    F: Fn(PkgInfoInput) -> Output + Send + Sync + 'static,
    Output: Future<Output = Result<PackageOutput, Failure>> + Send + 'static,
{
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build()).with_server_info(
            Implementation::new(env!("CARGO_PKG_NAME"), env!("CARGO_PKG_VERSION")),
        )
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let tools = definitions()
            .into_iter()
            .map(|definition| {
                let Value::Object(schema) = definition.input_schema else {
                    unreachable!("tool catalog schemas are objects");
                };
                let hints = definition.annotations;
                let annotations = ToolAnnotations::from_raw(
                    None,
                    Some(hints.read_only),
                    Some(hints.destructive),
                    Some(hints.idempotent),
                    Some(hints.open_world),
                );
                Tool::new_with_raw(definition.name, Some(definition.description.into()), schema)
                    .with_annotations(annotations)
            })
            .collect();
        Ok(ListToolsResult::with_all_items(tools))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if request.name != "pkg_info" {
            return Err(ErrorData::invalid_params(
                format!("Tool {} not found", request.name),
                None,
            ));
        }
        let arguments = Value::Object(request.arguments.unwrap_or_default());
        let Ok(input) = PkgInfoInput::deserialize(&arguments) else {
            return Ok(
                CallToolResult::error(vec![ContentBlock::text(invalid_arguments(&arguments))])
                    .into(),
            );
        };
        let format = input.format;
        let output = match input.specs() {
            Ok(_) => (self.0)(input).await,
            Err(error) => Err(error),
        };
        let result = match output {
            Ok(output) => {
                let content = vec![ContentBlock::text(output.text.trim_end())];
                if output.failed == output.total {
                    CallToolResult::error(content)
                } else {
                    CallToolResult::success(content)
                }
            }
            Err(mut error) => {
                if let Some(Value::Object(details)) = &mut error.details {
                    let action = match error.code {
                        "AUTH_REQUIRED"
                            if details.get("authSource").and_then(Value::as_str)
                                == Some("server") =>
                        {
                            Some(
                                "Re-authenticate with `githits login` or update GITHITS_API_TOKEN if set. If this persists, contact support@githits.com.",
                            )
                        }
                        "AUTH_REQUIRED" => Some(
                            "Run `githits login`, or set GITHITS_API_TOKEN, then retry this tool call.",
                        ),
                        "REAUTH_REQUIRED" => {
                            Some("Run `npx githits@latest login`, then retry this tool call.")
                        }
                        _ => None,
                    };
                    if let Some(action) = action {
                        details.insert("action".into(), json!(action));
                    }
                }
                let output = match format {
                    Format::Text => error.text(80, None),
                    Format::Json => error.json(),
                };
                CallToolResult::error(vec![ContentBlock::text(output)])
            }
        };
        Ok(result.into())
    }
}

fn invalid_arguments(arguments: &Value) -> String {
    let json_type = |value: Option<&Value>| match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    };
    let mut issues = Vec::new();
    let target = json_type(arguments.get("target"));
    if !matches!(target, "undefined" | "string") {
        issues.push(format!(
            "target: Invalid input: expected string, received {target}"
        ));
    }
    if let Some(targets) = arguments.get("targets") {
        if let Some(targets) = targets.as_array() {
            for (index, target) in targets.iter().enumerate() {
                if !target.is_string() {
                    issues.push(format!(
                        "targets.{index}: Invalid input: expected string, received {}",
                        json_type(Some(target))
                    ));
                }
            }
        } else {
            issues.push(format!(
                "targets: Invalid input: expected array, received {}",
                json_type(Some(targets))
            ));
        }
    }
    let verbose = json_type(arguments.get("verbose"));
    if !matches!(verbose, "undefined" | "boolean") {
        issues.push(format!(
            "verbose: Invalid input: expected boolean, received {verbose}"
        ));
    }
    if let Some(format) = arguments.get("format")
        && !matches!(format.as_str(), Some("text" | "json"))
    {
        issues.push("format: Invalid option: expected one of \"text\"|\"json\"".into());
    }
    format!(
        "Input validation error: Invalid arguments for tool pkg_info: {}",
        issues.join(", ")
    )
}

pub async fn serve_stdio() -> Result<(), ()> {
    let server = McpServer(|input: PkgInfoInput| async move {
        let options = TextOptions {
            unresolved_advisory_action: Some(|target| {
                format!(
                    "pkg_vulns target={} advisory_scope=\"unknown\"",
                    json!(target)
                )
            }),
            ..TextOptions::default()
        };
        execute(&input, options, Surface::Mcp).await
    });
    server
        .serve(rmcp::transport::stdio())
        .await
        .map_err(|_| ())?
        .waiting()
        .await
        .map_err(|_| ())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    #[tokio::test]
    async fn advertises_and_calls_pkg_info_over_json_rpc() {
        let (client_io, server_io) = tokio::io::duplex(16_384);
        let server = McpServer(|input: PkgInfoInput| async move {
            let specs = input.specs().unwrap();
            if specs[0] == "npm:missing-auth" {
                return Err(crate::auth_failure(
                    "AUTH_REQUIRED",
                    "No local GitHits authentication token found.",
                    "local",
                ));
            }
            let failed = specs
                .iter()
                .filter(|target| *target == "npm:missing-fixture")
                .count();
            let text = match input.format {
                Format::Json => json!({
                    "results": specs.iter().map(|target| if target == "npm:missing-fixture" {
                        json!({"target": target, "code": "NOT_FOUND"})
                    } else {
                        assert_eq!(target, "npm:express@4.21.2");
                        json!({"target": target, "info": {"version": "4.21.2"}})
                    }).collect::<Vec<_>>()
                })
                .to_string(),
                Format::Text => "express @ 4.21.2\n".into(),
            };
            Ok(PackageOutput {
                text,
                failed,
                total: specs.len(),
            })
        });
        let task = tokio::spawn(async move {
            server
                .serve(server_io)
                .await
                .unwrap()
                .waiting()
                .await
                .unwrap()
        });
        let (read, mut write) = tokio::io::split(client_io);
        let mut lines = BufReader::new(read).lines();
        let requests = [
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
                "protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"wire","version":"1"}
            }}),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"target":"npm:express@4.21.2","format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"target":"npm:express@4.21.2"}
            }}),
            json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":6,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"target":"npm:missing-auth","format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":7,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"target":5,"verbose":1,"format":null}
            }}),
            json!({"jsonrpc":"2.0","id":8,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"target":"npm:missing-fixture","format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"targets":["npm:missing-fixture","npm:express@4.21.2","npm:express@4.21.2"],"format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":10,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"targets":["npm:missing-fixture","npm:missing-fixture"],"format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":11,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"targets":[false],"format":"json"}
            }}),
        ];
        for request in requests {
            write
                .write_all(format!("{request}\n").as_bytes())
                .await
                .unwrap();
            if request["id"].is_null() {
                continue;
            }
            let response: Value =
                serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
            assert_eq!(response["id"], request["id"]);
            let result = &response["result"];
            match request["id"].as_u64().unwrap() {
                1 => {
                    assert!(result["capabilities"]["tools"].is_object());
                    assert_eq!(result["serverInfo"]["name"], "githits");
                    assert_eq!(result["serverInfo"]["version"], env!("CARGO_PKG_VERSION"));
                }
                2 => {
                    assert_eq!(result["tools"].as_array().unwrap().len(), 1);
                    assert_eq!(result["tools"][0]["name"], "pkg_info");
                    assert_eq!(result["tools"][0]["annotations"]["readOnlyHint"], true);
                    assert_eq!(
                        result["tools"][0]["inputSchema"]["properties"]["targets"]["type"],
                        "array"
                    );
                }
                3 => {
                    let output: Value =
                        serde_json::from_str(result["content"][0]["text"].as_str().unwrap())
                            .unwrap();
                    assert_eq!(
                        output,
                        json!({
                            "results":[{"target":"npm:express@4.21.2","info":{"version":"4.21.2"}}]
                        })
                    );
                }
                4 => assert_eq!(result["content"][0]["text"], "express @ 4.21.2"),
                5 => {
                    assert_eq!(result["isError"], true);
                    let error: Value =
                        serde_json::from_str(result["content"][0]["text"].as_str().unwrap())
                            .unwrap();
                    assert_eq!(error["error"], "Pass a target or a nonempty targets array.");
                }
                6 => {
                    assert_eq!(result["isError"], true);
                    let error: Value =
                        serde_json::from_str(result["content"][0]["text"].as_str().unwrap())
                            .unwrap();
                    assert_eq!(error["details"]["authSource"], "local");
                    assert_eq!(
                        error["details"]["action"],
                        "Run `githits login`, or set GITHITS_API_TOKEN, then retry this tool call."
                    );
                }
                7 => {
                    assert_eq!(result["isError"], true);
                    assert_eq!(
                        result["content"][0]["text"],
                        "Input validation error: Invalid arguments for tool pkg_info: target: Invalid input: expected string, received number, verbose: Invalid input: expected boolean, received number, format: Invalid option: expected one of \"text\"|\"json\""
                    );
                }
                8 => {
                    assert_eq!(result["isError"], true);
                    let output: Value =
                        serde_json::from_str(result["content"][0]["text"].as_str().unwrap())
                            .unwrap();
                    assert_eq!(output["results"][0]["target"], "npm:missing-fixture");
                    assert_eq!(output["results"][0]["code"], "NOT_FOUND");
                }
                9 | 10 => {
                    let all_failed = request["id"] == 10;
                    assert_eq!(result["isError"] == true, all_failed);
                    let output: Value =
                        serde_json::from_str(result["content"][0]["text"].as_str().unwrap())
                            .unwrap();
                    let items = output["results"].as_array().unwrap();
                    assert_eq!(items.len(), if all_failed { 2 } else { 3 });
                    assert_eq!(items[0]["code"], "NOT_FOUND");
                    if !all_failed {
                        assert_eq!(items[1], items[2]);
                        assert_eq!(items[1]["info"]["version"], "4.21.2");
                    }
                }
                11 => {
                    assert_eq!(result["isError"], true);
                    assert_eq!(
                        result["content"][0]["text"],
                        "Input validation error: Invalid arguments for tool pkg_info: targets.0: Invalid input: expected string, received boolean"
                    );
                }
                _ => unreachable!(),
            }
        }
        write.shutdown().await.unwrap();
        task.await.unwrap();
    }
}

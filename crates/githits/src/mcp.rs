use crate::{Failure, auth_action, error_text, execute};
use githits_tools::{Format, PkgInfoInput, TextOptions, definitions};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ErrorData,
    ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    ToolAnnotations,
};
use rmcp::service::{RequestContext, RoleServer};
use rmcp::{ServerHandler, ServiceExt};
use serde_json::{Value, json};
use std::future::Future;

struct McpServer<F>(F);

impl<F, Output> ServerHandler for McpServer<F>
where
    F: Fn(PkgInfoInput) -> Output + Send + Sync + 'static,
    Output: Future<Output = Result<String, Failure>> + Send + 'static,
{
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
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
        let input: PkgInfoInput =
            serde_json::from_value(Value::Object(request.arguments.unwrap_or_default()))
                .map_err(|_| ErrorData::invalid_params("Invalid pkg_info arguments.", None))?;
        let format = input.format;
        let result = match (self.0)(input).await {
            Ok(output) => CallToolResult::success(vec![ContentBlock::text(output.trim_end())]),
            Err(error) => {
                let mut error = error.with_version_retry(|target| {
                    format!("Retry pkg_info with target={}.", json!(target))
                });
                if let Some(action) = auth_action(&error) {
                    error.details = Some(json!({"action": action}));
                }
                let output = match format {
                    Format::Text => error_text(&error, 80),
                    Format::Json => error.json(),
                };
                CallToolResult::error(vec![ContentBlock::text(output)])
            }
        };
        Ok(result.into())
    }
}

pub async fn serve_stdio() -> Result<(), ()> {
    let server =
        McpServer(
            |input: PkgInfoInput| async move { execute(&input, TextOptions::default()).await },
        );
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
            assert_eq!(input.target, "npm:express@4.21.2");
            Ok(match input.format {
                Format::Json => {
                    json!({"registry":"npm","name":"express","version":"4.21.2"}).to_string()
                }
                Format::Text => "express @ 4.21.2\n".into(),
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
                1 => assert!(result["capabilities"]["tools"].is_object()),
                2 => {
                    assert_eq!(result["tools"].as_array().unwrap().len(), 1);
                    assert_eq!(result["tools"][0]["name"], "pkg_info");
                    assert_eq!(result["tools"][0]["annotations"]["readOnlyHint"], true);
                }
                3 => {
                    let output: Value =
                        serde_json::from_str(result["content"][0]["text"].as_str().unwrap())
                            .unwrap();
                    assert_eq!(output["version"], "4.21.2");
                }
                4 => assert_eq!(result["content"][0]["text"], "express @ 4.21.2"),
                _ => unreachable!(),
            }
        }
        write.shutdown().await.unwrap();
        task.await.unwrap();
    }
}

use crate::{Failure, PackageOutput, Surface, attribution, execute};
use githits_tools::{
    CodeDiffMcpInput, CodeDiffSide, ExampleInput, Format, GrepInput, GrepSyntax, GrepTextOptions,
    ListInput, ListSyntax, ListTextOptions, PkgInfoInput, ReadInput, ReadSyntax, ReadTextOptions,
    ResearchInput, ResolveTargetInput, SearchInput, SearchStatusInput, SearchTextOptions,
    TextOptions, code_diff_retry, definitions, format_code_diff_error, format_grep_error,
    format_list_error, mcp_server_instructions, mcp_skill, quick_start_guide, search_definition,
    tool_definition,
};
use rmcp::model::{
    self as model, CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock,
    ErrorData, Implementation, ListToolsResult, PaginatedRequestParams, ServerCapabilities,
    ServerConfig, Tool, ToolAnnotations,
};
use rmcp::service::{Peer, RequestContext, RoleServer};
use rmcp::{ServerHandler, ServiceExt};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::{
    borrow::Cow,
    future::Future,
    sync::{Arc, LazyLock},
};

#[cfg(test)]
mod protocol_tests;

struct McpServer<F> {
    package_handler: F,
    log_threshold: Arc<AtomicU8>,
    save_warning_sent: Arc<AtomicBool>,
}

impl<F> McpServer<F> {
    fn new(package_handler: F) -> Self {
        Self {
            package_handler,
            log_threshold: Arc::default(),
            save_warning_sent: Arc::default(),
        }
    }
}

static SUPPORTED_REVISIONS: LazyLock<Vec<model::ProtocolVersion>> = LazyLock::new(|| {
    // The local TypeScript host also echoes this draft legacy revision.
    use model::ProtocolVersion as Version;
    vec![
        serde_json::from_value(json!("2024-10-07")).expect("protocol revision"),
        Version::V_2024_11_05,
        Version::V_2025_03_26,
        Version::V_2025_06_18,
        Version::V_2025_11_25,
        Version::V_2026_07_28,
    ]
});

const SKILL_MIME: &str = "text/markdown";

fn server_info() -> Implementation {
    Implementation::new(env!("CARGO_PKG_NAME"), crate::CLIENT_VERSION)
}

fn server_metadata() -> model::MetaObject {
    let mut meta = model::MetaObject::new();
    meta.insert(
        "io.modelcontextprotocol/serverInfo".into(),
        json!(server_info()),
    );
    meta
}

fn require_modern<M: model::ConstString>(
    context: &RequestContext<RoleServer>,
) -> Result<(), ErrorData> {
    if context.peer.peer_info().is_none()
        && context.protocol_version() == Some(model::ProtocolVersion::V_2026_07_28)
    {
        Ok(())
    } else {
        Err(ErrorData::method_not_found::<M>())
    }
}

fn skill_entry() -> model::Skill {
    serde_json::from_value(mcp_skill().entry.clone()).expect("generated skill catalog entry")
}

fn skill_file(uri: String, name: String) -> model::Resource {
    model::Resource::new(uri, name)
        .with_mime_type(SKILL_MIME)
        .with_size(mcp_skill().markdown.len() as u64)
}

impl<F, Output> ServerHandler for McpServer<F>
where
    F: Fn(PkgInfoInput) -> Output + Send + Sync + 'static,
    Output: Future<Output = Result<PackageOutput, Failure>> + Send + 'static,
{
    #[allow(deprecated)] // Credential warnings use protocol logs.
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder()
                .enable_logging()
                .enable_tools()
                .enable_tool_list_changed()
                .enable_resources()
                .enable_resources_list_changed()
                .enable_skills_with_directory_read()
                .build(),
        )
        .with_server_info(server_info())
        .with_instructions(mcp_server_instructions())
    }

    #[allow(deprecated)] // Modern clients set the threshold in request metadata.
    async fn set_level(
        &self,
        request: model::SetLevelRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<(), ErrorData> {
        if context.peer.peer_info().is_none() {
            return Err(ErrorData::method_not_found::<model::SetLevelRequestMethod>());
        }
        self.log_threshold
            .store(request.level as u8, Ordering::Relaxed);
        Ok(())
    }

    fn supported_protocol_versions(&self) -> Cow<'static, [model::ProtocolVersion]> {
        Cow::Borrowed(&SUPPORTED_REVISIONS)
    }

    async fn initialize(
        &self,
        request: model::InitializeRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<model::InitializeResult, ErrorData> {
        let mut result = self.negotiate_initialize(&request)?;
        context.peer.set_peer_info(request);
        result.capabilities.resources = None;
        result.capabilities.extensions = None;
        Ok(result)
    }

    async fn discover(
        &self,
        _context: RequestContext<RoleServer>,
    ) -> Result<model::DiscoverResult, ErrorData> {
        Ok(model::DiscoverResult::from_server_info(
            vec![model::ProtocolVersion::V_2026_07_28],
            self.get_info(),
        ))
    }

    async fn list_skills(
        &self,
        request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<model::ListSkillsResult, ErrorData> {
        require_modern::<model::ListSkillsRequestMethod>(&context)?;
        if request.is_some_and(|request| request.cursor.is_some()) {
            return Err(ErrorData::invalid_params("Invalid cursor", None));
        }
        let mut result = model::ListSkillsResult::with_all_items(vec![skill_entry()]);
        result.meta = Some(server_metadata());
        Ok(result)
    }

    async fn get_skill(
        &self,
        request: model::GetSkillRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<model::GetSkillResult, ErrorData> {
        require_modern::<model::GetSkillRequestMethod>(&context)?;
        let entry = skill_entry();
        if request.uri != entry.uri {
            return Err(ErrorData::invalid_params(
                format!("No skill is served at {}", request.uri),
                None,
            ));
        }
        Ok(model::GetSkillResult::new(entry).with_meta(server_metadata()))
    }

    async fn read_resource(
        &self,
        request: model::ReadResourceRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<model::ReadResourceResponse, ErrorData> {
        require_modern::<model::ReadResourceRequestMethod>(&context)?;
        if request.uri != skill_entry().uri {
            return Err(ErrorData::resource_not_found("Resource not found", None));
        }
        let contents = model::ResourceContents::text(&mcp_skill().markdown, request.uri)
            .with_mime_type(SKILL_MIME);
        let mut result = model::ReadResourceResult::new(vec![contents]);
        result.meta = Some(server_metadata());
        Ok(result.into())
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<model::ListResourcesResult, ErrorData> {
        require_modern::<model::ListResourcesRequestMethod>(&context)?;
        let entry = skill_entry();
        let resource = skill_file(entry.uri, entry.frontmatter.name)
            .with_description(entry.frontmatter.description);
        let mut result = model::ListResourcesResult::with_all_items(vec![resource]);
        result.meta = Some(server_metadata());
        Ok(result)
    }

    async fn list_resource_templates(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<model::ListResourceTemplatesResult, ErrorData> {
        require_modern::<model::ListResourceTemplatesRequestMethod>(&context)?;
        let template = model::ResourceTemplate::new("skill://{+path}", model::SKILLS_EXTENSION_ID);
        let mut result = model::ListResourceTemplatesResult::with_all_items(vec![template]);
        result.meta = Some(server_metadata());
        Ok(result)
    }

    async fn read_resource_directory(
        &self,
        request: model::ReadResourceDirectoryRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<model::ReadResourceDirectoryResult, ErrorData> {
        require_modern::<model::ReadResourceDirectoryRequestMethod>(&context)?;
        let entry = skill_entry();
        let (directory, filename) = entry.uri.rsplit_once('/').expect("generated skill URI");
        if request.uri != directory {
            return Err(ErrorData::invalid_params(
                format!("{} is not a directory resource", request.uri),
                None,
            ));
        }
        if request.cursor.is_some() {
            return Err(ErrorData::invalid_params("Invalid cursor", None));
        }
        let resource = skill_file(entry.uri.clone(), filename.into());
        let mut result = model::ReadResourceDirectoryResult::with_all_items(vec![resource]);
        result.meta = Some(server_metadata());
        Ok(result)
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let quick_start = tool_definition("quick_start").expect("quick-start descriptor");
        let tools = std::iter::once(quick_start)
            .chain(definitions())
            .map(|definition| {
                let description = Cow::Borrowed(definition.description);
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
                let mut tool = Tool::new_with_raw(definition.name, Some(description), schema)
                    .with_annotations(annotations);
                tool.meta = definition.meta.cloned().map(model::MetaObject::from);
                tool
            })
            .collect();
        Ok(ListToolsResult::with_all_items(tools))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let agent = context
            .client_info()
            .and_then(|client| attribution::agent_identity(&client.name, &client.version));
        let progress = RequestProgress::new(&context);
        let run = with_credential_notices(
            &context,
            progress.clone(),
            self.log_threshold.clone(),
            self.save_warning_sent.clone(),
            attribution::MCP_AGENT.scope(agent, self.dispatch_tool(request, progress.as_ref())),
        );
        // rmcp drops the response to a cancelled request. Dropping this
        // future also releases work waiting on the upstream HTTP body.
        context
            .ct
            .run_until_cancelled(run)
            .await
            .unwrap_or_else(|| Err(ErrorData::internal_error("Request cancelled", None)))
    }
}

/// Keep progress monotonic when an auth notice interrupts an animated tool.
#[derive(Clone)]
pub(super) struct RequestProgress {
    peer: Peer<RoleServer>,
    token: model::ProgressToken,
    sequence: Arc<tokio::sync::Mutex<ProgressSequence>>,
}

struct ProgressSequence {
    latest: f64,
    offset: f64,
}

impl ProgressSequence {
    fn next(&mut self, value: Option<f64>) -> f64 {
        self.latest = if let Some(value) = value {
            value + self.offset
        } else {
            self.offset += 1.0;
            self.latest + 1.0
        };
        self.latest
    }
}

impl RequestProgress {
    fn new(context: &RequestContext<RoleServer>) -> Option<Self> {
        Some(Self {
            peer: context.peer.clone(),
            token: context.meta.get_progress_token()?,
            sequence: Arc::new(tokio::sync::Mutex::new(ProgressSequence {
                latest: -1.0,
                offset: 0.0,
            })),
        })
    }

    pub(super) async fn emit(&self, value: f64, message: String) -> bool {
        self.send(Some(value), message).await
    }

    async fn send(&self, value: Option<f64>, message: String) -> bool {
        let mut sequence = self.sequence.lock().await;
        let progress = sequence.next(value);
        self.peer
            .notify_progress(
                model::ProgressNotificationParam::new(self.token.clone(), progress)
                    .with_message(message),
            )
            .await
            .is_ok()
    }
}

#[allow(deprecated)] // MCP logs carry warnings and waits without a progress token.
async fn with_credential_notices<T>(
    context: &RequestContext<RoleServer>,
    progress: Option<RequestProgress>,
    log_threshold: Arc<AtomicU8>,
    save_warning_sent: Arc<AtomicBool>,
    tool: impl Future<Output = T>,
) -> T {
    let peer = context.peer.clone();
    let wait_reported = AtomicBool::new(false);
    let request_level = context.meta.log_level();
    let modern = context.peer.peer_info().is_none();
    // At most one wait per request and one save warning per process.
    // A blocking credential operation can outlive the tool, so only the
    // request owns the sender that keeps the channel open.
    let (sender, mut pending) = tokio::sync::mpsc::channel(2);
    let notices = sender.downgrade();
    let callback = crate::auth::WaitNotice::new(move |notice| {
        let Some(sender) = notices.upgrade() else {
            return;
        };
        let (message, level, progress, logger) = match notice {
            crate::auth::CredentialNotice::Waiting => {
                if wait_reported.swap(true, Ordering::Relaxed) {
                    return;
                }
                (
                    crate::auth::WAIT_MESSAGE,
                    model::LoggingLevel::Info,
                    progress.clone(),
                    "githits.keychain",
                )
            }
            crate::auth::CredentialNotice::Warning(message) => {
                (message, model::LoggingLevel::Warning, None, "githits.auth")
            }
        };
        // rmcp declares the syslog levels in increasing severity.
        let threshold = request_level.map_or_else(
            || log_threshold.load(Ordering::Relaxed),
            |level| level as u8,
        );
        let peer = peer.clone();
        let message = message.to_owned();
        let save_warning_sent = save_warning_sent.clone();
        let _ = sender.try_send(async move {
            if let Some(progress) = progress {
                progress.send(None, message).await;
            } else if (!modern || request_level.is_some()) && level as u8 >= threshold {
                // Only an eligible, still-running request can claim the warning.
                if level == model::LoggingLevel::Warning
                    && save_warning_sent.swap(true, Ordering::Relaxed)
                {
                    return;
                }
                let _ = peer
                    .notify_logging_message(
                        model::LoggingMessageNotificationParam::new(level, json!(message))
                            .with_logger(logger),
                    )
                    .await;
            }
        });
    });

    // Show waits while the tool runs, and finish sending in callback order
    // before rmcp can send the response. Cancellation drops both futures.
    let dispatch = async {
        let result = crate::auth::KEYCHAIN_WAIT_NOTICE
            .scope(Some(callback), tool)
            .await;
        drop(sender);
        result
    };
    let deliver = async {
        while let Some(send) = pending.recv().await {
            if context.ct.is_cancelled() {
                break;
            }
            send.await;
        }
    };
    tokio::join!(dispatch, deliver).0
}

impl<F, Output> McpServer<F>
where
    F: Fn(PkgInfoInput) -> Output + Send + Sync + 'static,
    Output: Future<Output = Result<PackageOutput, Failure>> + Send + 'static,
{
    async fn dispatch_tool(
        &self,
        request: CallToolRequestParams,
        progress: Option<&RequestProgress>,
    ) -> Result<CallToolResponse, ErrorData> {
        if request.name == "quick_start" {
            return Ok(
                CallToolResult::success(vec![ContentBlock::text(quick_start_guide())]).into(),
            );
        }
        if request.name == "grep" {
            return Ok(
                call_grep(Value::Object(request.arguments.unwrap_or_default()))
                    .await
                    .into(),
            );
        }
        if request.name == "read" {
            return Ok(
                call_read(Value::Object(request.arguments.unwrap_or_default()))
                    .await
                    .into(),
            );
        }
        if request.name == "list" {
            return Ok(
                call_list(Value::Object(request.arguments.unwrap_or_default()))
                    .await
                    .into(),
            );
        }
        if request.name == "research" {
            return Ok(call_research(
                Value::Object(request.arguments.unwrap_or_default()),
                progress,
            )
            .await
            .into());
        }
        if matches!(request.name.as_ref(), "search" | "search_status") {
            return Ok(call_search(
                &request.name,
                Value::Object(request.arguments.unwrap_or_default()),
            )
            .await
            .into());
        }
        if request.name == "code_diff" {
            return Ok(
                call_code_diff(Value::Object(request.arguments.unwrap_or_default()))
                    .await
                    .into(),
            );
        }
        match request.name.as_ref() {
            "pkg_changelog" => {
                return Ok(call_package_report(
                    &request.name,
                    Value::Object(request.arguments.unwrap_or_default()),
                    crate::changelog::execute,
                    |input| input.format,
                )
                .await
                .into());
            }
            "pkg_vulns" => {
                return Ok(call_report_result(
                    &request.name,
                    Value::Object(request.arguments.unwrap_or_default()),
                    async |input| {
                        let (text, all_failed) =
                            crate::vulnerabilities::execute(input, progress).await?;
                        let content = vec![ContentBlock::text(text.trim_end())];
                        Ok(if all_failed {
                            CallToolResult::error(content)
                        } else {
                            CallToolResult::success(content)
                        })
                    },
                    |input| input.single.format,
                    |error| {
                        error.with_version_retry(|target| {
                            format!("Retry pkg_vulns with target={}.", json!(target))
                        })
                    },
                )
                .await
                .into());
            }
            "get_example" => {
                return Ok(call_report(
                    &request.name,
                    Value::Object(request.arguments.unwrap_or_default()),
                    crate::example::execute,
                    |input: &ExampleInput| input.format,
                    |error| error,
                )
                .await
                .into());
            }
            "resolve_target" => {
                return Ok(call_report(
                    &request.name,
                    Value::Object(request.arguments.unwrap_or_default()),
                    crate::resolve::execute,
                    |input: &ResolveTargetInput| input.format,
                    |error| error,
                )
                .await
                .into());
            }
            "pkg_upgrade_review" => {
                return Ok(call_package_report(
                    &request.name,
                    Value::Object(request.arguments.unwrap_or_default()),
                    crate::upgrade_review::execute,
                    |input| input.format,
                )
                .await
                .into());
            }
            "pkg_deps" => {
                return Ok(call_package_report(
                    &request.name,
                    Value::Object(request.arguments.unwrap_or_default()),
                    crate::dependencies::execute,
                    |input| input.format,
                )
                .await
                .into());
            }
            _ => {}
        }
        if request.name != "pkg_info" {
            return Err(ErrorData::invalid_params(
                format!("Tool {} not found", request.name),
                None,
            ));
        }
        let mut arguments = Value::Object(request.arguments.unwrap_or_default());
        let Ok(input) = PkgInfoInput::deserialize(&arguments) else {
            let schema = tool_definition("pkg_info")
                .expect("package info is registered")
                .input_schema;
            let mut issues = Vec::new();
            schema_issues(&schema, &mut arguments, "", &mut issues);
            return Ok(invalid_tool_input("pkg_info", &issues.join(", ")).into());
        };
        let format = input.format;
        let output = match input.specs() {
            Ok(_) => (self.package_handler)(input).await,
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
                add_access_recovery(&mut error);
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

async fn call_grep(mut arguments: Value) -> CallToolResult {
    let mut issues = Vec::new();
    schema_issues(
        &githits_tools::grep_definition().input_schema,
        &mut arguments,
        "",
        &mut issues,
    );
    if !issues.is_empty() {
        return invalid_tool_input("grep", &issues.join(", "));
    }
    let input = match GrepInput::deserialize(&arguments) {
        Ok(input) => input,
        Err(error) => return invalid_tool_input("grep", &error.to_string()),
    };
    let format = input.format;
    let target = (input.targets.len() == 1).then(|| input.targets[0].target.clone());
    let options = GrepTextOptions {
        syntax: GrepSyntax::Mcp,
        width: 80,
        color: false,
    };
    let output = crate::grep::execute_mcp(input, options).await;
    match output {
        Ok(output) => CallToolResult::success(vec![ContentBlock::text(output)]),
        Err(mut error) => {
            crate::ref_retry::mcp(&mut error, "grep", &arguments);
            add_access_recovery(&mut error);
            let output = match format {
                Format::Json => error.json(),
                Format::Text => format_grep_error(&error, target.as_deref(), options),
            };
            CallToolResult::error(vec![ContentBlock::text(output)])
        }
    }
}

async fn call_research(mut arguments: Value, progress: Option<&RequestProgress>) -> CallToolResult {
    let descriptor = tool_definition("research").expect("Research descriptor");
    let mut issues = Vec::new();
    schema_issues(&descriptor.input_schema, &mut arguments, "", &mut issues);
    if !issues.is_empty() {
        return invalid_tool_input("research", &issues.join(", "));
    }
    let input = match ResearchInput::deserialize(&arguments) {
        Ok(input) => input,
        Err(error) => return invalid_tool_input("research", &error.to_string()),
    };
    let format = input.format;
    match crate::research::execute(input, progress).await {
        Ok(output) => CallToolResult::success(vec![ContentBlock::text(output)]),
        Err(mut failure) => {
            add_access_recovery(&mut failure.error);
            let output = match format {
                Format::Json => failure.json(),
                // Keep the Research terms command on its own line, as in the CLI.
                Format::Text if failure.error.code == "ACCESS_DENIED" => failure
                    .text(false, |error| {
                        githits_tools::wrap_terminal_prose(&error.message, 80)
                    }),
                Format::Text => failure.text(false, |error| error.text(80, None)),
            };
            CallToolResult::error(vec![ContentBlock::text(output)])
        }
    }
}

async fn call_read(mut arguments: Value) -> CallToolResult {
    let descriptor = tool_definition("read").expect("read descriptor");
    let mut issues = Vec::new();
    schema_issues(&descriptor.input_schema, &mut arguments, "", &mut issues);
    if !issues.is_empty() {
        return invalid_tool_input("read", &issues.join(", "));
    }
    let input = match ReadInput::deserialize(&arguments) {
        Ok(input) => input,
        Err(error) => return invalid_tool_input("read", &error.to_string()),
    };
    let format = input.format;
    let options = ReadTextOptions {
        syntax: ReadSyntax::Mcp,
        verbose: false,
        width: 0,
        color: false,
    };
    match crate::read::execute(input, options).await {
        Ok(output) => CallToolResult::success(vec![ContentBlock::text(output)]),
        Err(mut error) => {
            crate::ref_retry::mcp(&mut error, "read", &arguments);
            add_access_recovery(&mut error);
            let output = match format {
                Format::Json => error.json(),
                Format::Text if error.code == "INDEXING" => githits_tools::format_read_indexing(
                    &error,
                    arguments["target"].as_str().unwrap_or_default(),
                    80,
                ),
                Format::Text => error.text(80, None),
            };
            CallToolResult::error(vec![ContentBlock::text(output)])
        }
    }
}

async fn call_list(mut arguments: Value) -> CallToolResult {
    let descriptor = tool_definition("list").expect("list descriptor");
    let mut issues = Vec::new();
    schema_issues(&descriptor.input_schema, &mut arguments, "", &mut issues);
    if !issues.is_empty() {
        return invalid_tool_input("list", &issues.join(", "));
    }
    let input = match ListInput::deserialize(&arguments) {
        Ok(input) => input,
        Err(error) => return invalid_tool_input("list", &error.to_string()),
    };
    let format = input.format;
    let target = input.target.clone();
    let options = ListTextOptions {
        syntax: ListSyntax::Mcp,
        silent: false,
        width: 0,
        color: false,
    };
    match crate::list::execute(input, options).await {
        Ok(output) => CallToolResult::success(vec![ContentBlock::text(output)]),
        Err(mut error) => {
            crate::ref_retry::mcp(&mut error, "list", &arguments);
            add_access_recovery(&mut error);
            let output = match format {
                Format::Json => error.json(),
                Format::Text => format_list_error(&error, &target, 80),
            };
            CallToolResult::error(vec![ContentBlock::text(output)])
        }
    }
}

async fn call_code_diff(mut arguments: Value) -> CallToolResult {
    let descriptor = tool_definition("code_diff").expect("code diff descriptor");
    let mut issues = Vec::new();
    schema_issues(&descriptor.input_schema, &mut arguments, "", &mut issues);
    if !issues.is_empty() {
        return invalid_tool_input("code_diff", &issues.join(", "));
    }
    let input: CodeDiffMcpInput = match serde_json::from_value(arguments) {
        Ok(input) => input,
        Err(error) => return invalid_tool_input("code_diff", &error.to_string()),
    };
    let format = input.format;
    match crate::code_diff::execute(input).await {
        Ok(output) => CallToolResult::success(vec![ContentBlock::text(output)]),
        Err(mut error) => {
            if let Some(retry) = code_diff_retry(&error) {
                let side = match retry.side {
                    CodeDiffSide::From => "from",
                    CodeDiffSide::To => "to",
                };
                let action = format!("Retry code_diff with {side}={}.", json!(retry.replacement));
                if let Some(details) = &mut error.details {
                    details["action"] = json!(action);
                }
            }
            add_access_recovery(&mut error);
            let output = match format {
                Format::Json => error.json(),
                Format::Text => format_code_diff_error(&error, false, 80),
            };
            CallToolResult::error(vec![ContentBlock::text(output)])
        }
    }
}

async fn call_package_report<T: DeserializeOwned>(
    name: &str,
    arguments: Value,
    run: impl AsyncFnOnce(T) -> Result<String, Failure>,
    output_format: impl FnOnce(&T) -> Format,
) -> CallToolResult {
    call_report(
        name,
        arguments,
        async move |input| {
            let mut output = run(input).await?;
            output.truncate(output.trim_end().len());
            Ok(output)
        },
        output_format,
        |error| {
            error
                .with_version_retry(|target| format!("Retry {name} with target={}.", json!(target)))
        },
    )
    .await
}

async fn call_report<T: DeserializeOwned>(
    name: &str,
    arguments: Value,
    run: impl AsyncFnOnce(T) -> Result<String, Failure>,
    output_format: impl FnOnce(&T) -> Format,
    recover: impl FnOnce(Failure) -> Failure,
) -> CallToolResult {
    call_report_result(
        name,
        arguments,
        async |input| {
            let output = run(input).await?;
            Ok(CallToolResult::success(vec![ContentBlock::text(output)]))
        },
        output_format,
        recover,
    )
    .await
}

async fn call_report_result<T: DeserializeOwned>(
    name: &str,
    mut arguments: Value,
    run: impl AsyncFnOnce(T) -> Result<CallToolResult, Failure>,
    output_format: impl FnOnce(&T) -> Format,
    recover: impl FnOnce(Failure) -> Failure,
) -> CallToolResult {
    let descriptor = tool_definition(name).expect("report descriptor");
    let mut issues = Vec::new();
    schema_issues(&descriptor.input_schema, &mut arguments, "", &mut issues);
    if !issues.is_empty() {
        return invalid_tool_input(name, &issues.join(", "));
    }
    let input = match T::deserialize(&arguments) {
        Ok(input) => input,
        Err(error) => return invalid_tool_input(name, &error.to_string()),
    };
    let format = output_format(&input);
    match run(input).await {
        Ok(output) => output,
        Err(error) => {
            let mut error = recover(error);
            add_access_recovery(&mut error);
            let text = match format {
                Format::Json => error.json(),
                Format::Text => error.text(80, None),
            };
            CallToolResult::error(vec![ContentBlock::text(text)])
        }
    }
}

async fn call_search(name: &str, mut arguments: Value) -> CallToolResult {
    let schema = search_definition(name)
        .expect("search descriptor")
        .input_schema;
    let properties = schema["properties"]
        .as_object()
        .expect("tool schema object");
    let arguments_object = arguments.as_object_mut().expect("tool arguments object");
    arguments_object.retain(|key, _| properties.contains_key(key));
    let mut issues = Vec::new();
    validate_schema(&schema, &mut arguments, "", &mut issues, true);
    if !issues.is_empty() {
        return invalid_tool_input(name, &issues.join(", "));
    }
    let format = if arguments["format"] == "json" {
        Format::Json
    } else {
        Format::Text
    };
    let result = if name == "search_status" {
        match SearchStatusInput::deserialize(&arguments) {
            Ok(input) => crate::search::execute_status(input, format).await,
            Err(error) => return invalid_tool_input(name, &error.to_string()),
        }
    } else {
        match SearchInput::deserialize(&arguments) {
            Ok(input) => crate::search::execute(input, format).await,
            Err(error) => return invalid_tool_input(name, &error.to_string()),
        }
    };
    match result {
        Ok(result) => CallToolResult::success(vec![ContentBlock::text(crate::search::render(
            &result,
            format,
            SearchTextOptions::default(),
        ))]),
        Err(mut error) => {
            crate::ref_retry::mcp(&mut error, name, &arguments);
            add_access_recovery(&mut error);
            let output = match format {
                Format::Json => error.json(),
                Format::Text => error.text(80, None),
            };
            CallToolResult::error(vec![ContentBlock::text(output)])
        }
    }
}

// The TypeScript search schemas use JavaScript Number() coercion for integer inputs.
fn search_number(mut value: &Value) -> f64 {
    let mut from_array = false;
    while let Value::Array(values) = value {
        match values.as_slice() {
            [] => return 0.0,
            [item] => value = item,
            _ => return f64::NAN,
        }
        from_array = true;
    }
    let text = match value {
        Value::Number(value) => return value.as_f64().unwrap_or(f64::NAN),
        Value::Null => return 0.0,
        Value::Bool(value) if !from_array => return if *value { 1.0 } else { 0.0 },
        Value::String(value) => {
            value.trim_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}')
        }
        _ => return f64::NAN,
    };
    match text {
        "" => return 0.0,
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    for (prefix, radix) in [(['x', 'X'], 16), (['o', 'O'], 8), (['b', 'B'], 2)] {
        if let Some(value) = text
            .strip_prefix('0')
            .and_then(|value| value.strip_prefix(prefix))
        {
            if value.is_empty() {
                return f64::NAN;
            }
            return value
                .chars()
                .try_fold(0.0, |result, ch| {
                    ch.to_digit(radix)
                        .map(|digit| result * f64::from(radix) + f64::from(digit))
                })
                .unwrap_or(f64::NAN);
        }
    }
    if text
        .trim_start_matches(['+', '-'])
        .starts_with(|ch: char| ch.is_ascii_digit() || ch == '.')
    {
        text.parse().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
}

/// Collect every schema issue in schema property order, as the TypeScript
/// MCP server's validator reports them, and normalize integral numbers.
fn schema_issues(schema: &Value, value: &mut Value, path: &str, issues: &mut Vec<String>) {
    validate_schema(schema, value, path, issues, false);
}

fn validate_schema(
    schema: &Value,
    value: &mut Value,
    path: &str,
    issues: &mut Vec<String>,
    coerce_numbers: bool,
) {
    if let Some(alternatives) = schema["anyOf"].as_array() {
        for alternative in alternatives {
            let mut candidate = value.clone();
            let mut branch_issues = Vec::new();
            validate_schema(
                alternative,
                &mut candidate,
                path,
                &mut branch_issues,
                coerce_numbers,
            );
            if branch_issues.is_empty() {
                *value = candidate;
                return;
            }
        }
        issues.push(format!("{path}: Invalid input"));
        return;
    }
    let kind = schema["type"].as_str().expect("tool schema type");
    let mut issue = |message: String| issues.push(format!("{path}: {message}"));
    if let Some(options) = schema["enum"].as_array()
        && !options.contains(value)
    {
        let options = options
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("|");
        return issue(format!("Invalid option: expected one of {options}"));
    }
    if coerce_numbers && kind == "integer" {
        let number = search_number(value);
        if !number.is_finite() {
            let description = if number.is_nan() {
                "NaN"
            } else if number.is_sign_positive() {
                "Infinity"
            } else {
                "-Infinity"
            };
            return issue(format!(
                "Invalid input: expected number, received {description}"
            ));
        }
        *value = json!(number);
    }
    let actual = json_type(value);
    let expected = if kind == "integer" { "number" } else { kind };
    if actual != expected {
        return issue(format!(
            "Invalid input: expected {expected}, received {actual}"
        ));
    }
    match kind {
        "object" => {
            let properties = schema["properties"]
                .as_object()
                .expect("tool schema object");
            for (key, property) in properties {
                let key_path = if path.is_empty() {
                    key.clone()
                } else {
                    format!("{path}.{key}")
                };
                if let Some(field) = value.get_mut(key) {
                    validate_schema(property, field, &key_path, issues, coerce_numbers);
                } else if schema["required"]
                    .as_array()
                    .is_some_and(|fields| fields.iter().any(|field| field == key))
                {
                    issues.push(format!(
                        "{key_path}: Invalid input: expected {}, received undefined",
                        property["type"].as_str().unwrap()
                    ));
                }
            }
        }
        "array" => {
            let values = value.as_array_mut().expect("validated array");
            let size = values.len() as u64;
            if let Some(min) = schema["minItems"].as_u64()
                && size < min
            {
                issue(format!("Too small: expected array to have >={min} items"));
            }
            if let Some(max) = schema["maxItems"].as_u64()
                && size > max
            {
                issue(format!("Too big: expected array to have <={max} items"));
            }
            for (index, item) in values.iter_mut().enumerate() {
                validate_schema(
                    &schema["items"],
                    item,
                    &format!("{path}.{index}"),
                    issues,
                    coerce_numbers,
                );
            }
        }
        "string" => {
            if let Some(minimum) = schema["minLength"].as_u64()
                && (value
                    .as_str()
                    .expect("validated string")
                    .encode_utf16()
                    .count() as u64)
                    < minimum
            {
                issue(format!(
                    "Too small: expected string to have >={minimum} characters"
                ));
            }
        }
        "integer" => {
            let number = value.as_f64().expect("validated number");
            if number.fract() != 0.0 {
                return issue("Invalid input: expected int, received number".into());
            }
            if let Some(min) = schema["minimum"].as_i64()
                && number < min as f64
            {
                return issue(format!("Too small: expected number to be >={min}"));
            }
            if let Some(max) = schema["maximum"].as_i64()
                && number > max as f64
            {
                return issue(format!("Too big: expected number to be <={max}"));
            }
            *value = json!(number as i64);
        }
        _ => {}
    }
}

fn add_access_recovery(error: &mut Failure) {
    crate::auth::add_terms_action(error);
    if let Some(Value::Object(details)) = &mut error.details {
        let action = match error.code {
            "AUTH_REQUIRED"
                if details.get("authSource").and_then(Value::as_str) == Some("server") =>
            {
                Some(
                    "Re-authenticate with `githits login` or update GITHITS_API_TOKEN if set. If this persists, contact support@githits.com.",
                )
            }
            "AUTH_REQUIRED" => {
                Some("Run `githits login`, or set GITHITS_API_TOKEN, then retry this tool call.")
            }
            "REAUTH_REQUIRED" => Some("Run `npx githits@latest login`, then retry this tool call."),
            _ => None,
        };
        if let Some(action) = action {
            details.entry("action").or_insert_with(|| json!(action));
        }
    }
}

fn json_type(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn invalid_tool_input(name: &str, message: &str) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(format!(
        "Input validation error: Invalid arguments for tool {name}: {message}"
    ))])
}

pub async fn serve_stdio() -> Result<(), Failure> {
    attribution::validate_session_override()?;
    if crate::PREVIEW_VERSION.is_none() {
        crate::mcp_skill::update_installed();
    }
    let server = McpServer::new(|input: PkgInfoInput| async move {
        let options = TextOptions {
            read_syntax: ReadSyntax::Mcp,
            vulnerability_syntax: Some(githits_tools::VulnerabilitySyntax::Mcp),
            unresolved_advisory_action: Some(|target| {
                format!(
                    "pkg_vulns target={} advisory_scope=\"unknown\"",
                    json!(target)
                )
            }),
            ..TextOptions::default()
        };
        execute(
            &input,
            options,
            Surface::Mcp,
            crate::prepare_package_info(&input, Surface::Mcp),
        )
        .await
    });
    let failure = || {
        Failure::new(
            "INTERNAL_ERROR",
            "The MCP server could not complete its stdio session.",
            false,
        )
    };
    server
        .serve(rmcp::transport::stdio())
        .await
        .map_err(|_| failure())?
        .waiting()
        .await
        .map_err(|_| failure())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    #[tokio::test]
    async fn pkg_vulns_mcp_reports_a_stalled_keychain_read() {
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            call_package_report(
                "pkg_vulns",
                json!({"target":"pypi:apsw@3.50.1.0","format":"json"}),
                async |_: githits_tools::VulnerabilityInput| {
                    Err(crate::auth::stalled_keychain_fixture_error().await)
                },
                |input| input.format,
            ),
        )
        .await
        .expect("the tool call returns while the keychain read is stalled");
        assert_eq!(result.is_error, Some(true));
        let output: Value =
            serde_json::from_str(&result.content[0].as_text().unwrap().text).unwrap();
        assert_eq!(output["code"], "KEYCHAIN_TIMEOUT");
        assert_eq!(output["retryable"], true);
        assert_eq!(
            output["error"],
            "System keychain access timed out. Approve any keychain access prompt or unlock the keychain, then retry."
        );
    }

    #[test]
    fn grep_schema_reports_every_issue_in_schema_order() {
        let schema = githits_tools::grep_definition().input_schema;
        for (mut arguments, expected) in [
            (
                json!({}),
                "targets: Invalid input: expected array, received undefined, pattern: Invalid input: expected string, received undefined",
            ),
            (
                json!({"targets": [5, {"target": 3}], "pattern": "a"}),
                "targets.0: Invalid input: expected object, received number, targets.1.target: Invalid input: expected string, received number",
            ),
        ] {
            let mut issues = Vec::new();
            schema_issues(&schema, &mut arguments, "", &mut issues);
            assert_eq!(issues.join(", "), expected);
        }
    }

    #[tokio::test]
    async fn grep_mcp_rejects_an_over_cap_wait_before_authentication() {
        let response = call_grep(json!({
            "targets":[{"target":"npm:express"}],
            "pattern":"router",
            "wait_timeout_ms":210001,
            "format":"json",
        }))
        .await;
        assert_eq!(response.is_error, Some(true));
        assert_eq!(
            response.content[0].as_text().unwrap().text,
            "Input validation error: Invalid arguments for tool grep: wait_timeout_ms: Too big: expected number to be <=210000"
        );
    }

    #[test]
    fn search_mcp_coerces_the_same_integer_inputs_as_typescript() {
        let schema = search_definition("search").unwrap().input_schema;
        let mut arguments = json!({"query": "router", "target":"npm:express", "wait_timeout_ms": [], "offset":[7], "limit":"0x10"});
        let mut issues = Vec::new();
        validate_schema(&schema, &mut arguments, "", &mut issues, true);
        assert!(issues.is_empty());
        assert_eq!(arguments["limit"], 16);
        assert_eq!(arguments["offset"], 7);
        assert_eq!(arguments["wait_timeout_ms"], 0);
        arguments["limit"] = json!("abc");
        arguments["offset"] = json!({});
        arguments["wait_timeout_ms"] = json!("-Infinity");
        validate_schema(&schema, &mut arguments, "", &mut issues, true);
        assert_eq!(
            issues,
            [
                "limit: Invalid input: expected number, received NaN",
                "offset: Invalid input: expected number, received NaN",
                "wait_timeout_ms: Invalid input: expected number, received -Infinity",
            ]
        );
    }

    #[tokio::test]
    async fn search_mcp_enforces_the_advertised_limit_and_required_text() {
        for (name, mut arguments) in [
            (
                "search",
                json!({"query":"router","target":"npm:express","wait_timeout_ms":"210000"}),
            ),
            (
                "search_status",
                json!({"search_ref":"fixture","wait_timeout_ms":210000}),
            ),
        ] {
            let schema = search_definition(name).unwrap().input_schema;
            let mut issues = Vec::new();
            validate_schema(&schema, &mut arguments, "", &mut issues, true);
            assert!(issues.is_empty());
            assert_eq!(arguments["wait_timeout_ms"], 210000);
        }
        for (name, arguments, message) in [
            (
                "search",
                json!({"query":"router","target":"npm:express","wait_timeout_ms":"210001"}),
                "wait_timeout_ms: Too big: expected number to be <=210000",
            ),
            (
                "search_status",
                json!({"search_ref":"fixture","wait_timeout_ms":210001}),
                "wait_timeout_ms: Too big: expected number to be <=210000",
            ),
            (
                "search_status",
                json!({"search_ref":""}),
                "search_ref: Too small: expected string to have >=1 characters",
            ),
        ] {
            let response = call_search(name, arguments).await;
            assert_eq!(response.is_error, Some(true));
            assert_eq!(
                response.content[0].as_text().unwrap().text,
                format!("Input validation error: Invalid arguments for tool {name}: {message}")
            );
        }
    }

    #[tokio::test]
    async fn list_mcp_rejects_an_over_cap_wait_before_authentication() {
        let response = call_list(json!({
            "target":"npm:express",
            "wait_timeout_ms":210001,
            "format":"json",
        }))
        .await;
        assert_eq!(response.is_error, Some(true));
        assert_eq!(
            response.content[0].as_text().unwrap().text,
            "Input validation error: Invalid arguments for tool list: wait_timeout_ms: Too big: expected number to be <=210000"
        );
    }

    #[tokio::test]
    async fn changelog_mcp_ignores_cli_only_range_fields() {
        let actual = call_package_report(
            "pkg_changelog",
            json!({
                "target":"npm:express@4.20.0","limit":1,"format":"json",
                "from_version":"4.19.2","to_version":"4.20.0"
            }),
            crate::changelog::execute,
            |input| input.format,
        )
        .await;
        assert_eq!(actual.is_error, Some(true));
        let payload: Value =
            serde_json::from_str(&actual.content[0].as_text().unwrap().text).unwrap();
        assert_eq!(payload["code"], "INVALID_ARGUMENT");
        assert_eq!(
            payload["error"],
            "Inline single-release target already selects one release; drop `limit`."
        );
    }

    #[tokio::test]
    async fn example_mcp_keeps_explicit_provider_reconnect_guidance() {
        let action = "Sign in again in the GitHits app, then retry your request.";
        let response = call_report(
            "get_example",
            json!({"query":"fixed-probe","format":"json"}),
            async |_: ExampleInput| {
                Err(Failure {
                    details: Some(json!({"action":action})),
                    ..Failure::new(
                        "REAUTH_REQUIRED",
                        "Please sign in again to continue.",
                        false,
                    )
                })
            },
            |input| input.format,
            |error| error,
        )
        .await;
        assert_eq!(response.is_error, Some(true));
        let payload: Value =
            serde_json::from_str(&response.content[0].as_text().unwrap().text).unwrap();
        assert_eq!(payload["details"]["action"], action);
    }

    #[tokio::test]
    async fn resolver_mcp_keeps_the_formatter_line_ending() {
        let response = call_report(
            "resolve_target",
            json!({"name":"express"}),
            async |_: ResolveTargetInput| Ok("Targets:\n".to_owned()),
            |input| input.format,
            |error| error,
        )
        .await;
        assert_eq!(response.content[0].as_text().unwrap().text, "Targets:\n");
    }

    #[tokio::test]
    async fn upgrade_review_mcp_validates_nested_package_rows() {
        let response = call_package_report(
            "pkg_upgrade_review",
            json!({"packages":[{"registry":"npm","package_name":"express","current_version":"5.0.0"}]}),
            crate::upgrade_review::execute,
            |input| input.format,
        )
        .await;
        assert_eq!(response.is_error, Some(true));
        assert_eq!(
            response.content[0].as_text().unwrap().text,
            "Input validation error: Invalid arguments for tool pkg_upgrade_review: packages.0.target_version: Invalid input: expected string, received undefined"
        );
    }

    #[tokio::test]
    async fn dependency_mcp_validates_both_lifecycle_input_shapes() {
        let schema = tool_definition("pkg_deps").unwrap().input_schema;
        for lifecycle in [json!("development"), json!(["peer", "optional"])] {
            let mut input = json!({"target":"npm:express","lifecycle":lifecycle});
            let mut issues = Vec::new();
            schema_issues(&schema, &mut input, "", &mut issues);
            assert!(issues.is_empty());
        }
        let response = call_package_report(
            "pkg_deps",
            json!({"target":"npm:express","lifecycle":[true]}),
            crate::dependencies::execute,
            |input| input.format,
        )
        .await;
        assert_eq!(response.is_error, Some(true));
        assert_eq!(
            response.content[0].as_text().unwrap().text,
            "Input validation error: Invalid arguments for tool pkg_deps: lifecycle: Invalid input"
        );
    }

    #[tokio::test]
    async fn read_mcp_reports_public_validation_errors() {
        for (arguments, expected) in [
            (
                json!({"target":"npm:express","path":"lib/","format":"json"}),
                "`path` must be an exact file path, not a directory prefix. Use `list` with `paths: [\"lib/\"]` to list files, then pass an emitted `path` to `read`.",
            ),
            (
                json!({"target":"npm:express","wait_timeout_ms":210001,"format":"json"}),
                "`wait_timeout_ms` must be an integer between 0 and 210000. Got 210001.",
            ),
            (
                json!({"target":"npm:express","start_line":3,"end_line":2,"format":"json"}),
                "Line range is reversed: start_line (3) must be ≤ end_line (2).",
            ),
        ] {
            let response = call_read(arguments).await;
            assert_eq!(response.is_error, Some(true));
            let payload: Value =
                serde_json::from_str(&response.content[0].as_text().unwrap().text).unwrap();
            assert_eq!(payload["code"], "INVALID_ARGUMENT");
            assert_eq!(payload["error"], expected);
        }
    }

    #[tokio::test]
    async fn advertises_and_calls_pkg_info_over_json_rpc() {
        let (client_io, server_io) = tokio::io::duplex(16_384);
        let server = McpServer::new(|input: PkgInfoInput| async move {
            let specs = input.specs().unwrap();
            if specs[0] == "npm:missing-auth" {
                return Err(crate::auth_failure(
                    "AUTH_REQUIRED",
                    "No local GitHits authentication token found.",
                    "local",
                ));
            }
            if specs[0] == "npm:terms-required" {
                return Err(Failure {
                    details: Some(json!({"acceptanceUrl":"https://example.test/terms"})),
                    ..Failure::new(
                        "TERMS_ACCEPTANCE_REQUIRED",
                        "Terms acceptance required.",
                        false,
                    )
                });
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
            json!({"jsonrpc":"2.0","id":12,"method":"tools/call","params":{
                "name":"grep","arguments":{"targets":[{"target":"npm:express"}],"pattern":"router","max_matches":1001,"format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":13,"method":"tools/call","params":{
                "name":"grep","arguments":{"targets":[],"pattern":"router","format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":14,"method":"tools/call","params":{
                "name":"grep","arguments":{"targets":[{"target":"npm:express","corpus":"SOURCE"}],"pattern":"router","format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":15,"method":"tools/call","params":{
                "name":"grep","arguments":{"targets":[{"target":"npm:express","path_selectors":[{"kind":"fuzzy","value":"x"}]}],"pattern":"router","format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":16,"method":"tools/call","params":{
                "name":"quick_start","arguments":{}
            }}),
            json!({"jsonrpc":"2.0","id":17,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"target":"npm:terms-required","format":"json"}
            }}),
            json!({"jsonrpc":"2.0","id":18,"method":"tools/call","params":{
                "name":"pkg_info","arguments":{"target":"npm:terms-required"}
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
                    assert_eq!(result["serverInfo"]["version"], crate::CLIENT_VERSION);
                    assert_eq!(result["instructions"], mcp_server_instructions());
                }
                2 => {
                    let tools = result["tools"].as_array().unwrap();
                    let [
                        quick_start,
                        package,
                        grep,
                        read,
                        list,
                        search,
                        search_status,
                        deps,
                        diff,
                        vulns,
                        changelog,
                        upgrade,
                        resolve,
                        example,
                        research,
                    ] = tools.as_slice()
                    else {
                        panic!("expected fifteen registered tools");
                    };
                    assert_eq!(quick_start["name"], "quick_start");
                    assert_eq!(quick_start["annotations"]["openWorldHint"], false);
                    assert_eq!(quick_start["_meta"], json!({"anthropic/alwaysLoad": true}));
                    assert!(tools[1..].iter().all(|tool| tool.get("_meta").is_none()));
                    assert_eq!(grep["name"], "grep");
                    let descriptor = tool_definition("research").unwrap();
                    assert_eq!(research["name"], "research");
                    assert_eq!(research["inputSchema"], descriptor.input_schema);
                    assert_eq!(
                        research["annotations"],
                        json!({"readOnlyHint":false,"destructiveHint":false,"idempotentHint":false,"openWorldHint":true})
                    );
                    let descriptor = tool_definition("get_example").unwrap();
                    assert_eq!(example["name"], "get_example");
                    assert_eq!(example["inputSchema"], descriptor.input_schema);
                    assert_eq!(
                        example["annotations"],
                        json!({"readOnlyHint":false,"destructiveHint":false,"idempotentHint":false,"openWorldHint":true})
                    );
                    let descriptor = tool_definition("resolve_target").unwrap();
                    assert_eq!(resolve["name"], "resolve_target");
                    assert_eq!(resolve["inputSchema"], descriptor.input_schema);
                    assert_eq!(
                        resolve["annotations"],
                        json!({"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true})
                    );
                    let descriptor = tool_definition("read").unwrap();
                    assert_eq!(read["name"], "read");
                    assert_eq!(read["inputSchema"], descriptor.input_schema);
                    assert_eq!(read["annotations"]["readOnlyHint"], true);
                    let descriptor = tool_definition("list").unwrap();
                    assert_eq!(list["name"], "list");
                    assert_eq!(list["inputSchema"], descriptor.input_schema);
                    assert_eq!(list["annotations"]["readOnlyHint"], true);
                    let descriptor = tool_definition("code_diff").unwrap();
                    assert_eq!(diff["name"], "code_diff");
                    assert_eq!(diff["description"], descriptor.description);
                    assert_eq!(diff["inputSchema"], descriptor.input_schema);
                    assert_eq!(
                        diff["annotations"],
                        json!({"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true})
                    );
                    let descriptor = tool_definition("pkg_deps").unwrap();
                    assert_eq!(deps["name"], "pkg_deps");
                    assert_eq!(deps["inputSchema"], descriptor.input_schema);
                    assert_eq!(deps["annotations"]["readOnlyHint"], true);
                    let descriptor = tool_definition("pkg_vulns").unwrap();
                    assert_eq!(vulns["name"], "pkg_vulns");
                    assert_eq!(vulns["inputSchema"], descriptor.input_schema);
                    assert_eq!(
                        vulns["annotations"],
                        json!({"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true})
                    );
                    let descriptor = tool_definition("pkg_changelog").unwrap();
                    assert_eq!(changelog["name"], "pkg_changelog");
                    assert_eq!(changelog["inputSchema"], descriptor.input_schema);
                    assert_eq!(
                        changelog["annotations"],
                        json!({"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true})
                    );
                    let descriptor = tool_definition("pkg_upgrade_review").unwrap();
                    assert_eq!(upgrade["name"], "pkg_upgrade_review");
                    assert_eq!(upgrade["inputSchema"], descriptor.input_schema);
                    assert_eq!(
                        upgrade["annotations"],
                        json!({"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true})
                    );
                    for (tool, name) in [(search, "search"), (search_status, "search_status")] {
                        let descriptor = search_definition(name).unwrap();
                        assert_eq!(tool["name"], name);
                        assert_eq!(tool["inputSchema"], descriptor.input_schema);
                        assert_eq!(tool["annotations"]["readOnlyHint"], true);
                        assert_eq!(tool["annotations"]["openWorldHint"], true);
                    }
                    assert_eq!(
                        grep["inputSchema"]["properties"]["wait_timeout_ms"]["maximum"],
                        210000
                    );
                    assert_eq!(package["name"], "pkg_info");
                    assert_eq!(package["annotations"]["readOnlyHint"], true);
                    assert_eq!(
                        package["inputSchema"]["properties"]["targets"]["type"],
                        "array"
                    );
                    assert_eq!(
                        package["description"],
                        tool_definition("pkg_info").unwrap().description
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
                id @ 12..=15 => {
                    let expected = match id {
                        12 => "max_matches: Too big: expected number to be <=1000",
                        13 => "targets: Too small: expected array to have >=1 items",
                        14 => {
                            r#"targets.0.corpus: Invalid option: expected one of "source"|"documentation"|"all""#
                        }
                        _ => {
                            r#"targets.0.path_selectors.0.kind: Invalid option: expected one of "exact"|"prefix"|"glob""#
                        }
                    };
                    assert_eq!(result["isError"], true);
                    assert_eq!(
                        result["content"][0]["text"],
                        format!(
                            "Input validation error: Invalid arguments for tool grep: {expected}"
                        )
                    );
                }
                16 => {
                    assert_ne!(result["isError"], true);
                    assert_eq!(result["content"][0]["text"], quick_start_guide());
                }
                id @ 17..=18 => {
                    assert_eq!(result["isError"], true);
                    let message = "Terms acceptance required. Run `githits settings terms accept`, then retry.";
                    let text = result["content"][0]["text"].as_str().unwrap();
                    if id == 17 {
                        let error: Value = serde_json::from_str(text).unwrap();
                        assert_eq!(error["error"], message);
                        assert_eq!(error["details"]["action"], "githits settings terms accept");
                        assert_eq!(
                            error["details"]["acceptanceUrl"],
                            "https://example.test/terms"
                        );
                    } else {
                        assert_eq!(text, message);
                    }
                }
                _ => unreachable!(),
            }
        }
        write.shutdown().await.unwrap();
        task.await.unwrap();
    }
}

use serde::Deserialize;
use serde_json::{Map, Value};
use std::sync::LazyLock;

/// A tool catalog entry independent of any protocol SDK.
#[derive(Debug)]
pub struct ToolDefinition {
    pub name: &'static str,
    pub description: &'static str,
    pub input_schema: Value,
    pub annotations: ToolAnnotations,
    /// MCP `_meta` a host publishes with the tool in `tools/list`, when present.
    pub meta: Option<&'static Map<String, Value>>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ToolAnnotations {
    #[serde(rename = "readOnlyHint")]
    pub read_only: bool,
    #[serde(rename = "destructiveHint")]
    pub destructive: bool,
    #[serde(rename = "idempotentHint")]
    pub idempotent: bool,
    #[serde(rename = "openWorldHint")]
    pub open_world: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Contract {
    server_instructions: String,
    quick_start: String,
    tools: Vec<Descriptor>,
    skill: McpSkill,
}

/// A generated, transport-independent copy of the canonical skill.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpSkill {
    /// MCP Skills catalog entry, including the SHA-256 digest and byte size.
    pub entry: Value,
    /// Complete UTF-8 content, including the authored frontmatter.
    pub markdown: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Descriptor {
    name: String,
    description: String,
    input_schema: Value,
    annotations: ToolAnnotations,
    #[serde(rename = "_meta", default)]
    meta: Option<Map<String, Value>>,
}

static CONTRACT: LazyLock<Contract> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../data/mcp-contract.json")).expect("generated MCP contract")
});

/// Look up a callable descriptor in the stable catalog, including tools awaiting a Rust port.
pub fn tool_definition(name: &str) -> Option<ToolDefinition> {
    CONTRACT
        .tools
        .iter()
        .find(|tool| tool.name == name)
        .map(|tool| ToolDefinition {
            name: &tool.name,
            description: &tool.description,
            input_schema: tool.input_schema.clone(),
            annotations: tool.annotations,
            meta: tool.meta.as_ref(),
        })
}

/// Callable tools implemented by this library.
pub fn definitions() -> [ToolDefinition; 14] {
    [
        tool_definition("pkg_info").expect("package info descriptor"),
        grep_definition(),
        tool_definition("read").expect("read descriptor"),
        tool_definition("list").expect("list descriptor"),
        search_definition("search").expect("search descriptor"),
        search_definition("search_status").expect("search status descriptor"),
        tool_definition("pkg_deps").expect("package dependency descriptor"),
        tool_definition("code_diff").expect("code diff descriptor"),
        tool_definition("pkg_vulns").expect("package vulnerability descriptor"),
        tool_definition("pkg_changelog").expect("package changelog descriptor"),
        tool_definition("pkg_upgrade_review").expect("package upgrade review descriptor"),
        tool_definition("resolve_target").expect("resolve target descriptor"),
        tool_definition("get_example").expect("example descriptor"),
        tool_definition("research").expect("Research descriptor"),
    ]
}

/// Shared search descriptor, constrained by the public transport's current bounds.
pub fn search_definition(name: &str) -> Option<ToolDefinition> {
    if !matches!(name, "search" | "search_status") {
        return None;
    }
    let mut definition = tool_definition(name)?;
    if name == "search" {
        definition.input_schema["properties"]["offset"]["maximum"] = i32::MAX.into();
    }
    Some(definition)
}

/// The grep descriptor for hosts registering the search tool explicitly.
pub fn grep_definition() -> ToolDefinition {
    tool_definition("grep").expect("grep descriptor")
}

/// Server instructions a GitHits MCP host advertises at initialization and discovery.
pub fn mcp_server_instructions() -> &'static str {
    &CONTRACT.server_instructions
}

/// Stable guidance returned by quick_start.
pub fn quick_start_guide() -> &'static str {
    &CONTRACT.quick_start
}

/// Canonical skill catalog entry and resource content for a host to serve.
pub fn mcp_skill() -> &'static McpSkill {
    &CONTRACT.skill
}

#[cfg(test)]
pub(crate) fn assert_input_contract(name: &str, supported: Value) {
    // Drop prose at schema nodes, leaving all property names and validation rules.
    fn remove_prose(schema: &mut Value) {
        let node = schema.as_object_mut().expect("schema node");
        node.shift_remove("description");
        node.shift_remove("$schema");
        if let Some(properties) = node.get_mut("properties").and_then(Value::as_object_mut) {
            properties.values_mut().for_each(remove_prose);
        }
        if let Some(items) = node.get_mut("items") {
            remove_prose(items);
        }
    }

    let mut definition = tool_definition(name).expect("implemented descriptor");
    remove_prose(&mut definition.input_schema);
    assert_eq!(
        definition.input_schema, supported,
        "{name} descriptor changed. Verify native input support before updating this test."
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use githits_api::{MAX_READ_WAIT_TIMEOUT_MS, MAX_SEARCH_WAIT_TIMEOUT_MS};
    use serde_json::json;

    #[test]
    fn wait_descriptors_follow_the_native_public_api_limits() {
        let read = tool_definition("read").unwrap();
        let wait = &read.input_schema["properties"]["wait_timeout_ms"];
        assert!(
            wait["description"]
                .as_str()
                .unwrap()
                .contains(&format!("0-{MAX_READ_WAIT_TIMEOUT_MS}"))
        );
        for name in ["search", "search_status"] {
            let descriptor = tool_definition(name).unwrap();
            let wait = &descriptor.input_schema["properties"]["wait_timeout_ms"];
            assert_eq!(wait["maximum"], MAX_SEARCH_WAIT_TIMEOUT_MS);
            assert_eq!(
                wait["description"],
                format!(
                    "Time to wait for results in ms. Default 30000, max {MAX_SEARCH_WAIT_TIMEOUT_MS}."
                )
            );
        }
    }

    #[test]
    fn search_descriptors_preserve_the_selection_sentence_and_native_bounds() {
        for (name, first_sentence) in [
            (
                "search",
                "Discover relevant docs, code, and symbols in a known public target.",
            ),
            (
                "search_status",
                "Continue an explicit search reference for progress and results.",
            ),
        ] {
            let canonical = tool_definition(name).unwrap();
            let definition = search_definition(name).unwrap();
            assert_eq!(definition.description, canonical.description);
            let (sentence, _) = definition.description.split_once(". ").unwrap();
            assert_eq!(format!("{sentence}."), first_sentence);
            assert!(
                definition
                    .description
                    .chars()
                    .take(80)
                    .collect::<String>()
                    .starts_with(first_sentence)
            );
        }
        assert_eq!(
            search_definition("search").unwrap().input_schema["properties"]["offset"]["maximum"],
            i32::MAX
        );
    }

    #[test]
    fn package_info_schema_matches_native_input() {
        assert_input_contract(
            "pkg_info",
            json!({
                "type": "object",
                "properties": {
                    "target": {"type": "string"},
                    "targets": {"type": "array", "items": {"type": "string"}},
                    "verbose": {"type": "boolean"},
                    "format": {"type": "string", "enum": ["text", "json"], "default": "text"}
                }
            }),
        );
    }

    #[test]
    fn vulnerability_schema_matches_native_input() {
        assert_input_contract(
            "pkg_vulns",
            json!({
                "type":"object","properties":{
                    "target":{"type":"string"},
                    "targets":{"type":"array","items":{"type":"string"}},
                    "min_severity":{"type":"string"},"advisory_scope":{"type":"string"},
                    "include_withdrawn":{"type":"boolean"},"include_transitive":{"type":"boolean"},
                    "details":{"type":"boolean"},"verbose":{"type":"boolean"},
                    "format":{"type":"string","enum":["text","json"],"default":"text"}
                }
            }),
        );
    }

    #[test]
    fn package_upgrade_review_schema_matches_native_input() {
        let pair = json!({
            "registry": {"type": "string"},
            "package_name": {"type": "string"},
            "current_version": {"type": "string"},
            "target_version": {"type": "string"}
        });
        let mut properties = pair.clone();
        for field in ["target", "from", "to"] {
            properties[field] = json!({"type": "string"});
        }
        properties["packages"] = json!({
            "type": "array",
            "items": {
                "type": "object",
                "properties": pair,
                "required": ["registry","package_name","current_version","target_version"]
            }
        });
        for field in [
            "skip_transitive_security",
            "include_dependency_issues",
            "verbose",
        ] {
            properties[field] = json!({"type": "boolean"});
        }
        for field in ["min_severity", "changes"] {
            properties[field] = json!({"type": "string"});
        }
        properties["format"] =
            json!({"type": "string", "enum": ["text", "json"], "default": "text"});
        assert_input_contract(
            "pkg_upgrade_review",
            json!({"type": "object", "properties": properties}),
        );
    }

    #[test]
    fn package_changelog_schema_matches_native_input() {
        assert_input_contract(
            "pkg_changelog",
            json!({
                "type": "object",
                "required": ["target"],
                "properties": {
                    "target": {"type": "string"},
                    "limit": {"type": "number"},
                    "changes": {"type": "string"},
                    "omit_bodies": {"type": "boolean"},
                    "verbatim": {"type": "boolean"},
                    "verbose": {"type": "boolean"},
                    "body_lines": {"type": "number"},
                    "format": {"type": "string", "enum": ["text", "json"], "default": "text"}
                }
            }),
        );

        let input: crate::ChangelogInput = serde_json::from_value(json!({
            "target": "npm:express@4.21.2",
            "from_version": "4.20.0",
            "to_version": "5.2.1",
            "limit": 4,
            "changes": "all",
            "omit_bodies": false,
            "verbatim": false,
            "verbose": false,
            "body_lines": 12,
            "format": "json"
        }))
        .unwrap();
        assert_eq!(input.target, "npm:express@4.21.2");
        assert_eq!(input.limit, Some(4.0));
        assert_eq!(input.changes.as_deref(), Some("all"));
        assert_eq!(input.omit_bodies, Some(false));
        assert_eq!(input.verbatim, Some(false));
        assert_eq!(input.verbose, Some(false));
        assert_eq!(input.body_lines, Some(12.0));
        assert_eq!(input.format, crate::Format::Json);
        assert_eq!(input.from_version, None);
        assert_eq!(input.to_version, None);
    }

    #[test]
    fn package_info_advertises_native_registries_and_batch_limit() {
        let descriptor = tool_definition("pkg_info").unwrap();
        let limit = crate::MAX_PKG_INFO_TARGETS;
        assert!(
            descriptor
                .description
                .contains(&format!("up to {limit} such strings")),
            "pkg_info must advertise a batch limit of {limit}"
        );
        let properties = &descriptor.input_schema["properties"];
        let target = properties["target"]["description"].as_str().unwrap();
        let (_, registries) = target.split_once("Registries: ").unwrap();
        assert_eq!(
            registries.trim_end_matches('.'),
            crate::pkg_info::REGISTRIES.join(", ")
        );
        let targets = properties["targets"]["description"].as_str().unwrap();
        let (_, limit) = targets.split_once("Batch of 1 to ").unwrap();
        assert_eq!(
            limit
                .split_whitespace()
                .next()
                .unwrap()
                .parse::<usize>()
                .unwrap(),
            crate::MAX_PKG_INFO_TARGETS
        );
    }

    #[test]
    fn embedded_tools_can_be_used_without_session_guidance() {
        for tool in definitions() {
            assert!(
                !tool
                    .description
                    .contains("Load the GitHits guide once per session")
            );
        }
        assert!(tool_definition("read").is_some());
    }

    #[test]
    fn server_instructions_fit_host_limits() {
        let instructions = mcp_server_instructions();
        let first_line = instructions.lines().next().expect("first line");
        assert!(first_line.chars().count() <= 250);
        assert!(instructions.chars().count() < 4096);
        assert!(instructions.contains("quick_start"));
    }

    #[test]
    fn only_quick_start_loads_up_front() {
        let quick_start = tool_definition("quick_start").expect("quick-start descriptor");
        assert_eq!(
            quick_start
                .meta
                .and_then(|meta| meta.get("anthropic/alwaysLoad")),
            Some(&Value::Bool(true))
        );
        for tool in definitions() {
            assert!(tool.meta.is_none(), "{} must stay deferred", tool.name);
        }
    }
}

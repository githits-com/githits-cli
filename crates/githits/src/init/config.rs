//! MCP configuration classification and source-preserving file changes. Never include config data in probe errors.

use super::status::Check;
use super::{ConfigFormat, Method, Route, Shape};
use crate::auth::DEFAULT_MCP_URL as URL;
use serde_json::{Value, json};

pub(super) mod file;
#[cfg(test)]
mod file_tests;
mod json;
mod toml_edit;
mod yaml_edit;

pub(super) const INVOCATION: [&str; 5] = ["npx", "-y", "githits@latest", "mcp", "start"];
const URL_KEYS: [&str; 3] = ["url", "serverUrl", "httpUrl"];

impl Shape {
    pub(super) fn entry(self) -> Value {
        let command = INVOCATION[0];
        let args = &INVOCATION[1..];
        match self {
            Self::Stdio => json!({"command":command,"args":args}),
            Self::Typed => json!({"type":"stdio","command":command,"args":args}),
            Self::Array => json!({"type":"local","command":INVOCATION,"enabled":true}),
            Self::Zed => json!({"source":"custom","command":{"path":command,"args":args}}),
            Self::Pi => {
                json!({"command":command,"args":args,"lifecycle":"eager","directTools":true})
            }
            Self::Url => json!({"url":URL}),
            Self::Http => json!({"type":"http","url":URL}),
            Self::DevinHttp => json!({"transport":"http","url":URL}),
            Self::StreamableHttp => json!({"type":"streamableHttp","url":URL}),
            Self::ServerUrl => json!({"serverUrl":URL}),
            Self::HttpUrl => json!({"httpUrl":URL}),
            Self::Remote => json!({"type":"remote","url":URL,"enabled":true}),
            Self::Oauth => json!({"url":URL,"auth":"oauth"}),
            Self::PiHttp => json!({"url":URL,"lifecycle":"eager","directTools":true}),
            Self::PiNative => json!({"command":command,"args":args,"exposure":"direct"}),
            Self::PiNativeHttp => json!({"url":URL,"exposure":"direct"}),
        }
    }
}

const JSON_OPTIONS: jsonc_parser::ParseOptions = jsonc_parser::ParseOptions {
    allow_comments: true,
    allow_trailing_commas: true,
    allow_loose_object_property_names: false,
    allow_missing_commas: false,
    allow_single_quoted_strings: false,
    allow_hexadecimal_numbers: false,
    allow_unary_plus_numbers: false,
    allow_bare_decimal_point_numbers: false,
    allow_non_finite_numbers: false,
    allow_extended_string_escapes: false,
};

// Discovery and read-only absence checks treat null YAML as empty. File
// changes require a mapping, even for a comment-only document.
fn parse(format: ConfigFormat, text: &str) -> Option<Value> {
    match parse_document(format, text)? {
        Value::Null if format == ConfigFormat::Yaml => Some(json!({})),
        value => Some(value),
    }
}

fn parse_document(format: ConfigFormat, text: &str) -> Option<Value> {
    parse_checked(format, text).ok()
}

// Parser messages can include private settings. Preserve only format and location.
fn parse_checked(format: ConfigFormat, text: &str) -> Result<Value, String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if text.trim().is_empty() {
        return Ok(json!({}));
    }
    match format {
        ConfigFormat::Json => serde_json::from_str(text).or_else(|_| {
            jsonc_parser::parse_to_serde_value(text, &JSON_OPTIONS).map_err(|error| {
                format!(
                    "is not valid JSON or JSONC (line {}, column {})",
                    error.line_display(),
                    error.column_display()
                )
            })
        }),
        ConfigFormat::Toml => {
            let table = toml::from_str::<toml::Table>(text).map_err(|error| {
                format!(
                    "is not valid TOML{}",
                    crate::app_config::toml_location(text, &error)
                )
            })?;
            serde_json::to_value(table).map_err(|_| "is not valid TOML".to_owned())
        }
        ConfigFormat::Yaml => serde_saphyr::from_str_with_options::<Value>(
            text,
            serde_saphyr::options! {
                strict_booleans: true,
                merge_keys: serde_saphyr::MergeKeyPolicy::AsOrdinary,
            },
        )
        .map_err(|error| {
            error.location().map_or_else(
                || "is not valid YAML".into(),
                |at| {
                    format!(
                        "is not valid YAML (line {}, column {})",
                        at.line(),
                        at.column()
                    )
                },
            )
        }),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct HostedAlias {
    pub key: String,
    shape: Shape,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum CommandEntry {
    Alias(HostedAlias),
    Competing(Vec<String>),
    NonExact(String),
    Missing,
    Canonical,
    Unreadable,
    Syntax(String),
    Issue(String),
    Other,
}

/// Command-backed setup must recheck the original spelling and value after legacy cleanup.
pub(super) fn command_entry(text: &str, gemini: bool) -> CommandEntry {
    use CommandEntry::*;
    let root = match parse_checked(ConfigFormat::Json, text) {
        Ok(Value::Object(root)) => root,
        Ok(_) => return Syntax(invalid_root(ConfigFormat::Json)),
        Err(reason) => return Syntax(reason),
    };
    if !gemini && text.trim_start_matches('\u{feff}').trim().is_empty() {
        return Unreadable;
    }
    let keys = json::server_names(text, "mcpServers", "githits");
    if keys.len() > 1 {
        return Competing(keys);
    }
    let Some(servers) = root.get("mcpServers") else {
        return if keys.is_empty() { Missing } else { Other };
    };
    let Some(servers) = servers.as_object() else {
        return Other;
    };
    match keys.as_slice() {
        [] if !servers.keys().any(|k| k.eq_ignore_ascii_case("githits")) => Missing,
        [key] if servers.contains_key(key) => {
            if key == "githits" {
                return Canonical;
            }
            let shape = if servers[key] == Shape::Http.entry() {
                Shape::Http
            } else if gemini && servers[key] == Shape::HttpUrl.entry() {
                Shape::HttpUrl
            } else {
                return NonExact(key.clone());
            };
            Alias(HostedAlias {
                key: key.clone(),
                shape,
            })
        }
        _ => Other,
    }
}

fn strings(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|items| items.iter().all(Value::is_string))
}

fn valid_command(value: &Value) -> bool {
    value.is_string() || strings(value) || (value["path"].is_string() && strings(&value["args"]))
}

fn nonempty(value: &Value) -> bool {
    match value {
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(_) => nonempty(&value["path"]) || nonempty(&value["args"]),
        _ => false,
    }
}

fn local_invocation(entry: &Value) -> bool {
    let command = &entry["command"];
    let (program, args) = match command {
        Value::Array(items) => match items.split_first() {
            Some(parts) => parts,
            None => return false,
        },
        Value::Object(_) => (
            &command["path"],
            command["args"].as_array().map_or(&[][..], Vec::as_slice),
        ),
        _ => (
            command,
            entry["args"].as_array().map_or(&[][..], Vec::as_slice),
        ),
    };
    program == INVOCATION[0]
        && args.len() == 4
        && args[0] == INVOCATION[1]
        && args[1]
            .as_str()
            .is_some_and(|s| s.eq_ignore_ascii_case(INVOCATION[2]))
        && args[2] == INVOCATION[3]
        && args[3] == INVOCATION[4]
}

fn equivalent(entry: &Value, shape: Shape) -> bool {
    let expected = shape.entry();
    let remote = URL_KEYS.iter().any(|key| expected.get(key).is_some());
    if remote {
        if nonempty(&entry["command"])
            || nonempty(&entry["args"])
            || URL_KEYS
                .iter()
                .any(|key| nonempty(&entry[key]) && entry[key] != URL)
            || entry
                .get("type")
                .is_some_and(|kind| *kind != expected["type"])
        {
            return false;
        }
    } else if !local_invocation(entry)
        || URL_KEYS.iter().any(|key| nonempty(&entry[key]))
        || (expected.get("type").is_none()
            && matches!(entry["type"].as_str(), Some("http" | "streamableHttp")))
    {
        return false;
    }
    expected.as_object().unwrap().iter().all(|(key, value)| {
        matches!(key.as_str(), "args" | "command") || entry.get(key) == Some(value)
    })
}

fn entry_blocker(entry: &Value) -> Option<Check> {
    if !entry.is_object()
        || ["enabled", "disabled"]
            .iter()
            .any(|k| entry.get(k).is_some_and(|v| !v.is_boolean()))
    {
        return Some(Check::ProbeFailed);
    }
    if entry["enabled"] == false || entry["disabled"] == true {
        return Some(Check::Disabled);
    }
    None
}

/// Only an explicit migration can choose a transport for distinct case variants.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Selection {
    Preserve,
    Migrate,
}

/// An alias requires a write. Only an exact hosted value preserves HTTP.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Inspection {
    Duplicates(Vec<String>),
    BlockedAlias(Check),
    Status(Check),
    Alias { key: String, exact_hosted: bool },
}

impl Inspection {
    pub(super) fn check(&self) -> Check {
        match self {
            Self::Status(check) | Self::BlockedAlias(check) => *check,
            Self::Duplicates(_) => Check::ProbeFailed,
            Self::Alias { .. } => Check::NonCanonical,
        }
    }
}

use Inspection::{Alias, Status};

fn classify_servers(servers: &Value, route: &Route<'_>) -> Inspection {
    let Some(servers) = servers.as_object() else {
        return Status(Check::ProbeFailed);
    };
    let mut matched = None;
    for (key, entry) in servers
        .iter()
        .filter(|(k, _)| k.eq_ignore_ascii_case(route.server_name))
    {
        let blocked = |check| {
            if key != route.server_name
                && !servers
                    .keys()
                    .any(|other| other != key && other.eq_ignore_ascii_case(key))
            {
                Inspection::BlockedAlias(check)
            } else {
                Status(check)
            }
        };
        if let Some(check) = entry_blocker(entry) {
            return blocked(check);
        }
        if ["url", "serverUrl", "httpUrl", "type"]
            .iter()
            .any(|k| entry.get(k).is_some_and(|v| !v.is_string()))
            || entry.get("command").is_some_and(|v| !valid_command(v))
            || entry.get("args").is_some_and(|v| !strings(v))
        {
            return blocked(Check::ProbeFailed);
        }
        matched = Some(if matched.is_some() {
            Status(Check::NonCanonical)
        } else if key != route.server_name {
            // Alias repair requires an exact value, not the broader
            // equivalence accepted for an already canonical key.
            Alias {
                key: key.clone(),
                exact_hosted: route.http
                    && route.method != Method::Cli
                    && *entry == route.shape.entry(),
            }
        } else if equivalent(entry, route.shape)
            || (route.method == Method::Cli
                && route.shape == Shape::HttpUrl
                && equivalent(entry, Shape::Http))
        {
            Status(Check::Configured)
        } else {
            Status(Check::NonCanonical)
        });
    }
    matched.unwrap_or(Status(Check::NotConfigured))
}

// Claude's user CLI probe checks a case-sensitive key and exact invocation.
// Project files use the ordinary classifier shared with Pi.
fn claude_user(root: &serde_json::Map<String, Value>, route: &Route<'_>) -> Check {
    let Some(servers) = root.get(route.key) else {
        return Check::NotConfigured;
    };
    let Some(servers) = servers.as_object() else {
        return Check::ProbeFailed;
    };
    let Some(entry) = servers.get(route.server_name) else {
        return Check::NotConfigured;
    };
    if ["type", "url", "command"]
        .iter()
        .any(|k| entry.get(k).is_some_and(|v| !v.is_string()))
        || entry.get("args").is_some_and(|v| !strings(v))
    {
        return Check::ProbeFailed;
    }
    if let Some(blocked) = entry_blocker(entry) {
        return blocked;
    }
    let canonical = if route.http {
        entry["type"] == "http"
            && entry["url"] == URL
            && !nonempty(&entry["command"])
            && !nonempty(&entry["args"])
    } else {
        entry.get("type").is_none_or(|v| v == "stdio")
            && entry["command"] == INVOCATION[0]
            && entry["args"] == json!(&INVOCATION[1..])
            && !nonempty(&entry["url"])
    };
    if canonical {
        Check::Configured
    } else {
        Check::NonCanonical
    }
}

#[cfg(test)]
pub(super) fn classify(id: &str, route: &Route<'_>, text: &str) -> Check {
    inspect(
        id == "claude-code" && route.method == Method::Cli,
        route,
        text,
        None,
    )
    .map_or(Check::ProbeFailed, |i| i.check())
}

pub(super) fn inspect(
    user_claude: bool,
    route: &Route<'_>,
    text: &str,
    selection: Option<Selection>,
) -> Result<Inspection, String> {
    if user_claude && text.trim_start_matches('\u{feff}').trim().is_empty() {
        return Ok(Status(Check::ProbeFailed));
    }
    let value = parse_checked(route.format, text)?;
    match value {
        Value::Object(root) if user_claude => Ok(Status(claude_user(&root, route))),
        Value::Object(root) => {
            if let Some(mode) = selection
                && let Some(keys) = duplicates(&root, route, text, mode)
            {
                return Ok(Inspection::Duplicates(keys));
            }
            Ok(classify_root(&root, route))
        }
        Value::Null if route.format == ConfigFormat::Yaml => Ok(Status(Check::NotConfigured)),
        _ => Err(invalid_root(route.format)),
    }
}

fn duplicates(
    root: &serde_json::Map<String, Value>,
    route: &Route<'_>,
    text: &str,
    mode: Selection,
) -> Option<Vec<String>> {
    let mut keys = match route.format {
        ConfigFormat::Json => json::server_names(text, route.key, route.server_name),
        _ => root
            .get(route.key)
            .and_then(Value::as_object)
            .into_iter()
            .flat_map(|m| m.keys())
            .filter(|k| k.eq_ignore_ascii_case(route.server_name))
            .cloned()
            .collect(),
    };
    if keys.len() > 1 {
        keys.sort();
        if mode == Selection::Preserve || keys.windows(2).any(|w| w[0] == w[1]) {
            return Some(keys);
        }
    }
    None
}

fn invalid_root(format: ConfigFormat) -> String {
    match format {
        ConfigFormat::Json => "is not a JSON object",
        ConfigFormat::Toml => "is not a TOML object",
        ConfigFormat::Yaml => "is not a YAML object",
    }
    .into()
}

fn classify_root(root: &serde_json::Map<String, Value>, route: &Route<'_>) -> Inspection {
    root.get(route.key)
        .map_or(Status(Check::NotConfigured), |servers| {
            classify_servers(servers, route)
        })
}

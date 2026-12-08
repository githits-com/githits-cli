use super::ContextClamping;
use githits_api::{GrepAvailableVersion, GrepResponse};
use serde_json::{Value, json};

pub(super) fn format(result: &GrepResponse, adjustment: Option<&ContextClamping>) -> Value {
    let mut output = cli_fields(json!(result));
    for hit in output["hits"].as_array_mut().expect("typed grep hits") {
        let fields = hit.as_object_mut().expect("typed grep hit");
        let kind = fields.remove("kind");
        let name = match kind.as_ref().and_then(Value::as_str) {
            Some("REPOSITORY") => "GrepRepositoryHit",
            Some("SITE") => "GrepSiteHit",
            _ => unreachable!("typed grep hit kind"),
        };
        fields.insert("__typename".into(), json!(name));
    }
    // The existing tool contract puts repository URLs on physical scopes,
    // not on unavailable logical targets.
    for target in output["unavailableTargets"]
        .as_array_mut()
        .expect("typed unavailable targets")
    {
        target
            .as_object_mut()
            .expect("typed unavailable target")
            .remove("repoUrl");
    }
    if let Some(adjustment) = adjustment {
        output["contextClamping"] = json!(adjustment);
    }
    output
}

/// Project the typed public grep wire keys into the existing CLI/MCP JSON casing.
/// Match text, source coordinates, URLs and producer error codes stay untouched.
fn cli_fields(value: Value) -> Value {
    match value {
        Value::Array(values) => Value::Array(values.into_iter().map(cli_fields).collect()),
        Value::Object(fields) => Value::Object(
            fields
                .into_iter()
                .map(|(key, value)| {
                    let value = match (key.as_str(), value) {
                        ("kind" | "traversal" | "readiness" | "corpus", Value::String(value)) => {
                            Value::String(value.to_ascii_uppercase())
                        }
                        ("modifications", Value::Array(values)) => json!(
                            values
                                .iter()
                                .filter_map(Value::as_str)
                                .map(str::to_ascii_uppercase)
                                .collect::<Vec<_>>()
                        ),
                        (_, value) => cli_fields(value),
                    };
                    (camel_case(&key), value)
                })
                .collect(),
        ),
        value => value,
    }
}

fn camel_case(key: &str) -> String {
    let mut capital = false;
    key.chars()
        .filter_map(|character| {
            if character == '_' {
                capital = true;
                None
            } else {
                Some(if std::mem::take(&mut capital) {
                    character.to_ascii_uppercase()
                } else {
                    character
                })
            }
        })
        .collect()
}

pub(super) fn refs(entries: Option<&[GrepAvailableVersion]>) -> Value {
    json!(entries)
}

use super::ContextClamping;
use crate::format::source::{alternatives, identity_json};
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
    output["targetResolutions"] = json!(result.target_resolutions.iter().flatten().map(|entry| {
        let r = &entry.target_resolution;
        let identity = |value: &githits_api::SourceIdentity| {
            let mut fields = identity_json(value);
            fields.as_object_mut().unwrap().retain(|k,v| k == "releaseCorrespondence" || !v.is_null());
            fields
        };
        let mut resolution = json!({
            "requested": r.requested.as_ref().map(identity),
            "resolvedRequested": r.resolved_requested.as_ref().map(identity),
            "served": r.served.as_ref().map(identity),
            "freshness": r.freshness, "freshnessReason": r.freshness_reason, "indexingRef": r.indexing_ref,
            "availableVersions": alternatives(&r.available_versions),
            "availableRefs": alternatives(&r.available_refs),
            "suggestedRefs": alternatives(&r.suggested_refs),
        });
        resolution.as_object_mut().unwrap().retain(|_,v| !v.is_null());
        json!({"inputIndex": entry.input_index, "target": entry.target, "targetResolution": resolution})
    }).collect::<Vec<_>>());
    output["pathWarnings"] = json!(super::text::warnings(result));
    output["indexingEstimates"] = json!(crate::indexing::estimates(
        result.indexing_estimates.as_deref().unwrap_or_default()
    ));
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

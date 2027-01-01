//! Publication payload normalization belongs to the CLI projection, before rendering.
use serde_json::{Value, json};

fn clean(value: &mut Value, omit_empty: bool) {
    match value {
        Value::Array(values) => values.iter_mut().for_each(|v| clean(v, omit_empty)),
        Value::Object(object) => {
            object.retain(|_, v| {
                !v.is_null() && !(omit_empty && v.as_array().is_some_and(Vec::is_empty))
            });
            object.values_mut().for_each(|v| clean(v, omit_empty));
        }
        _ => {}
    }
}
fn rows(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn preserved(observed: &Value, full: &Value, truncated: bool) -> bool {
    match observed {
        Value::Array(values) => full.as_array().is_some_and(|target| {
            (!values.is_empty() || target.is_empty())
                && (if truncated {
                    values.len() <= target.len()
                } else {
                    values.len() == target.len()
                })
                && values
                    .iter()
                    .zip(target)
                    .all(|(v, t)| preserved(v, t, truncated))
        }),
        Value::Object(object) => {
            full.is_object()
                && object
                    .iter()
                    .all(|(k, v)| preserved(v, &full[k], truncated))
        }
        _ => observed == full,
    }
}

/// Whether `advisory` is the record of this publication. Publishers share IDs, so
/// the ID alone does not say so. An OSV record can have another URL than its
/// publication. A record of any other publisher has the same one.
pub(in crate::vulns) fn is_served(publication: &Value, advisory: &Value) -> bool {
    publication["originalId"] == advisory["id"]
        && (publication["sourcePublisher"] == "OSV" || publication["url"] == advisory["url"])
}

pub(super) fn compact(result: &mut Value, verbose: bool) {
    let Some(mut outcome) = result.as_object_mut().unwrap().remove("advisoryResult") else {
        return;
    };
    if outcome["advisory"].is_null() {
        result["advisoryResult"] = outcome;
        return;
    }
    let legacy = &result["advisory"];
    let mut full = legacy["originalAffected"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    for affected in &mut full {
        for key in ["ranges", "versions", "versionRules"] {
            if affected.get(key).is_none() {
                affected[key] = json!([]);
            }
        }
    }
    let full = Value::Array(full);
    let mut representative_ref = false;
    for p in outcome["advisory"]["publications"]["entries"]
        .as_array_mut()
        .unwrap()
    {
        if verbose
            && !legacy.is_null()
            && is_served(p, legacy)
            && !(p["state"] == "ACTIVE" && legacy["withdrawnAt"].is_string())
            && !(p["state"] == "WITHDRAWN" && !legacy["withdrawnAt"].is_string())
        {
            let mut observed = p["affected"].clone();
            clean(&mut observed, false);
            if preserved(
                &p["severity"],
                legacy.get("severity").unwrap_or(&json!([])),
                p["severityTruncated"] == true,
            ) && preserved(
                &p["references"],
                legacy.get("references").unwrap_or(&json!([])),
                p["referencesTruncated"] == true,
            ) && preserved(&observed, &full, p["affectedTruncated"] == true)
            {
                p["detailsRef"] = json!("advisory");
                for key in ["severity", "references", "affected"] {
                    p.as_object_mut().unwrap().remove(key);
                }
                representative_ref |= p["representative"] == true;
            }
        }
        if let Some(affected) = p.get_mut("affected") {
            clean(affected, true);
        }
    }
    if representative_ref {
        let a = &mut outcome["advisory"];
        if a["explanation"] == legacy["explanation"]
            || (a["detailsTruncated"] == true
                && a["explanation"]
                    .as_str()
                    .zip(legacy["explanation"].as_str())
                    .is_some_and(|(short, full)| full.starts_with(short)))
        {
            a.as_object_mut().unwrap().remove("explanation");
        }
        for key in ["publishedAt", "modifiedAt"] {
            if a[key] == legacy[key] {
                a.as_object_mut().unwrap().remove(key);
            }
        }
    }
    let display_summary = outcome["advisory"]["summary"].clone();
    let projects = result
        .as_object_mut()
        .unwrap()
        .remove("githubProjectRecords");
    let mut remaining = Vec::new();
    for project in rows(projects.as_ref().unwrap_or(&Value::Null)) {
        let p = outcome["advisory"]["publications"]["entries"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|p| {
                p["sourcePublisher"] == "GITHUB_PROJECT"
                    && p["originalId"] == project["osvId"]
                    && p["url"] == project["sourceUrl"]
            });
        let Some(p) = p else {
            remaining.push(project.clone());
            continue;
        };
        let facts:Vec<_> = rows(&p["affected"]).iter().map(|a| json!({"package":if a["package"].is_null() {Value::Null} else {json!({"name":a["package"]["name"],"ecosystem":a["package"]["ecosystem"]})},"vulnerableVersionRange":a["vulnerableVersionRange"],"patchedVersions":a["patchedVersions"]})).collect();
        if (verbose && Value::Array(facts) != project["affected"])
            || (p["representative"] == true
                && project["summary"].is_string()
                && display_summary.is_string()
                && project["summary"] != display_summary)
            || (p["state"] == "ACTIVE" && project["withdrawnAt"].is_string())
            || (p["summary"].is_string()
                && project["summary"].is_string()
                && p["summary"] != project["summary"])
            || (p["withdrawnAt"].is_string()
                && project["withdrawnAt"].is_string()
                && p["withdrawnAt"] != project["withdrawnAt"])
        {
            remaining.push(project.clone());
            continue;
        }
        if !verbose {
            let mut affected = project["affected"].clone();
            clean(&mut affected, true);
            if p.get("affected").is_some() && !preserved(&affected, &p["affected"], false) {
                remaining.push(project.clone());
                continue;
            }
            p["affected"] = affected;
        }
        if let Some(summary) = project["summary"].as_str() {
            p["summary"] = json!(summary);
        }
        if let Some(date) = project["withdrawnAt"].as_str() {
            p["withdrawnAt"] = json!(date);
        }
    }
    let summary = outcome["advisory"]["summary"].clone();
    for p in outcome["advisory"]["publications"]["entries"]
        .as_array_mut()
        .unwrap()
    {
        if p["summary"] == summary {
            p.as_object_mut().unwrap().remove("summary");
        }
    }
    if !remaining.is_empty() {
        result["githubProjectRecords"] = Value::Array(remaining);
    }
    result["advisoryResult"] = outcome;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report() -> Value {
        let severity = json!([{"type":"CVSS_V3","vector":"CVSS:3.1/AV:N"}]);
        let references = json!([{"type":"WEB","url":"https://example.test/a"}]);
        let affected = json!([{"package":{"name":"demo","ecosystem":"npm"},"ranges":[],"versions":["1"],"versionRules":[]}]);
        json!({"advisory":{"id":"GHSA-example","explanation":"Full source text","modifiedAt":"2026-01-02","severity":severity,"references":references,"originalAffected":affected},"advisoryResult":{"status":"FOUND","advisory":{"id":"GHSA-example","explanation":"Full source text","modifiedAt":"2026-01-02","publications":{"entries":[{"sourcePublisher":"OSV","originalId":"GHSA-example","url":"https://example.test/osv","state":"ACTIVE","representative":true,"severity":severity,"references":references,"affected":affected}]}}}})
    }

    #[test]
    fn matching_details_are_referenced_without_mutating_the_owner_or_source_indexes() {
        let mut r = report();
        let full = r["advisory"].clone();
        r["packages"] = json!([{"evidence":[{"details":[{"advisoryAffectedIndexes":[0]}]}]}]);
        compact(&mut r, true);
        let a = &r["advisoryResult"]["advisory"];
        let p = &a["publications"]["entries"][0];
        assert_eq!(p["detailsRef"], "advisory");
        assert!(p.get("affected").is_none());
        assert!(p.get("severity").is_none());
        assert!(p.get("references").is_none());
        assert!(a.get("explanation").is_none());
        assert_eq!(r["advisory"], full);
        assert_eq!(
            r["packages"][0]["evidence"][0]["details"][0]["advisoryAffectedIndexes"][0],
            0
        );
    }

    #[test]
    fn a_served_packagist_record_is_referenced_by_its_id_and_url() {
        let served = |url: &str| {
            let mut r = report();
            r["advisory"]["url"] = json!("https://example.test/packagist");
            let p = &mut r["advisoryResult"]["advisory"]["publications"]["entries"][0];
            p["sourcePublisher"] = json!("PACKAGIST");
            p["url"] = json!(url);
            compact(&mut r, true);
            r["advisoryResult"]["advisory"]["publications"]["entries"][0]["detailsRef"].clone()
        };
        assert_eq!(served("https://example.test/packagist"), "advisory");
        // Another publisher can use the ID of the served record.
        assert!(served("https://example.test/other").is_null());
    }

    #[test]
    fn differing_order_empty_inventory_and_lifecycle_remain_independent() {
        for mode in [
            "severity",
            "references",
            "affected",
            "unmarked",
            "reordered",
            "empty",
            "active",
            "withdrawn",
        ] {
            let mut r = report();
            match mode {
                "severity" => {
                    r["advisoryResult"]["advisory"]["publications"]["entries"][0]["severity"][0]["vector"] =
                        json!("different")
                }
                "references" => {
                    r["advisoryResult"]["advisory"]["publications"]["entries"][0]["references"][0]
                        ["url"] = json!("different")
                }
                "affected" => {
                    r["advisoryResult"]["advisory"]["publications"]["entries"][0]["affected"][0]["versions"]
                        [0] = json!("different")
                }
                "unmarked" | "reordered" => {
                    r["advisory"]["references"]
                        .as_array_mut()
                        .unwrap()
                        .push(json!({"type":"WEB","url":"second"}));
                    if mode == "reordered" {
                        let reversed = r["advisory"]["references"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .rev()
                            .cloned()
                            .collect::<Vec<_>>();
                        r["advisoryResult"]["advisory"]["publications"]["entries"][0]["references"] =
                            json!(reversed);
                    }
                }
                "empty" => {
                    let p = &mut r["advisoryResult"]["advisory"]["publications"]["entries"][0];
                    p["affected"] = json!([]);
                    p["affectedTruncated"] = json!(true);
                }
                "active" => r["advisory"]["withdrawnAt"] = json!("2026-01-01"),
                "withdrawn" => {
                    r["advisoryResult"]["advisory"]["publications"]["entries"][0]["state"] =
                        json!("WITHDRAWN")
                }
                _ => unreachable!(),
            }
            compact(&mut r, true);
            let p = &r["advisoryResult"]["advisory"]["publications"]["entries"][0];
            assert!(p.get("detailsRef").is_none(), "{mode}: {p}");
            assert!(p.get("affected").is_some());
        }
    }

    #[test]
    fn bounded_prefix_preserves_flags_and_full_target() {
        let mut r = report();
        r["advisory"]["references"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"WEB","url":"second"}));
        r["advisoryResult"]["advisory"]["publications"]["entries"][0]["referencesTruncated"] =
            json!(true);
        r["advisoryResult"]["advisory"]["explanation"] = json!("Full source");
        r["advisoryResult"]["advisory"]["detailsTruncated"] = json!(true);
        compact(&mut r, true);
        let p = &r["advisoryResult"]["advisory"]["publications"]["entries"][0];
        assert_eq!(p["detailsRef"], "advisory");
        assert_eq!(p["referencesTruncated"], true);
        assert_eq!(r["advisory"]["references"].as_array().unwrap().len(), 2);
        assert!(r["advisoryResult"]["advisory"].get("explanation").is_none());
    }

    #[test]
    fn matching_projects_fold_but_differing_observations_remain() {
        let affected = json!([{"package":{"name":"demo","ecosystem":"npm"},"vulnerableVersionRange":"<2","patchedVersions":"2"}]);
        for verbose in [false, true] {
            let mut r = report();
            let p = &mut r["advisoryResult"]["advisory"]["publications"]["entries"][0];
            p["sourcePublisher"] = json!("GITHUB_PROJECT");
            p["state"] = json!("WITHDRAWN");
            p["affected"] = affected.clone();
            r["githubProjectRecords"] = json!([{"osvId":"GHSA-example","sourceUrl":"https://example.test/osv","summary":"Project summary","withdrawnAt":"2026-01-01","affected":affected}]);
            let mut additional = r["githubProjectRecords"][0].clone();
            additional["affected"][0]["vulnerableVersionRange"] = json!("<3");
            let mut repeated = r.clone();
            repeated["githubProjectRecords"]
                .as_array_mut()
                .unwrap()
                .push(additional);
            compact(&mut repeated, verbose);
            assert_eq!(
                repeated["advisoryResult"]["advisory"]["publications"]["entries"][0]["affected"],
                affected
            );
            assert_eq!(
                repeated["githubProjectRecords"][0]["affected"][0]["vulnerableVersionRange"],
                "<3"
            );
            let mut different = r.clone();
            different["githubProjectRecords"][0]["affected"][0]["patchedVersions"] = json!("3");
            compact(&mut r, verbose);
            assert!(r.get("githubProjectRecords").is_none());
            let p = &r["advisoryResult"]["advisory"]["publications"]["entries"][0];
            assert_eq!(p["summary"], "Project summary");
            assert_eq!(p["withdrawnAt"], "2026-01-01");
            assert_eq!(p["affected"], affected);
            if verbose {
                compact(&mut different, true);
                assert_eq!(
                    different["githubProjectRecords"][0]["affected"][0]["patchedVersions"],
                    "3"
                );
            }
        }
    }
}

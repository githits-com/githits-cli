//! Build the CLI's public JSON projection once. Text renders the same report.
mod publications;
use super::{Lookup, diagnostic};
use githits_tools::{advisory::*, parse_registry, supports_vulnerabilities, visible_summary};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

pub(super) fn project(input: &str, mut lookup: Lookup, verbose: bool) -> Value {
    let mut result = json!({"inputId":input});
    let source = lookup.source.as_ref();
    let resolved = lookup.canonical.as_ref().is_some_and(|r| {
        r.advisory.is_some() && matches!(r.status.as_str(), "found" | "historical")
    });
    if let Some(c) = &lookup.canonical {
        result["advisoryResult"] = canonical(c, verbose);
        if !resolved && lookup.diagnostics.is_empty() {
            lookup.diagnostics.push(diagnostic(
                status(&c.status),
                &format!("Advisory lookup outcome: {}.", status(&c.status)),
                c.status == "incomplete",
            ));
        }
    }
    let projects = !lookup.projects.is_empty();
    let mut found = projects
        || source.is_some()
        || lookup
            .canonical
            .as_ref()
            .is_some_and(|r| r.advisory.is_some());
    let mut complete = false;
    if projects {
        result["githubProjectRecords"]=json!(lookup.projects.iter().map(|p|{
            let affected:Vec<_>=p.affected.iter().map(|v|json!({
                "package":v.package.as_ref().map(|p|json!({"ecosystem":p.ecosystem,"name":p.name})),
                "vulnerableVersionRange":v.vulnerable_version_range,"patchedVersions":v.patched_versions
            })).collect();
            let mut item=json!({"osvId":p.osv_id,"sourceUrl":p.source_url,"affected":affected});
            optional(&mut item,"summary",visible_summary(p.summary.as_deref()));
            optional(&mut item,"withdrawnAt",p.withdrawn_at.as_deref());
            item
        }).collect::<Vec<_>>());
    }
    if let Some(a) = source {
        let mut item = json!({"id":a.osv_id,"url":a.source_url});
        optional(&mut item, "summary", visible_summary(a.summary.as_deref()));
        optional(&mut item, "withdrawnAt", a.withdrawn_at.as_deref());
        if verbose {
            metadata(
                &mut item,
                &a.aliases,
                a.published_at.as_deref(),
                Some(&a.modified_at),
            );
            content(&mut item, &a.affected, &a.content_safety);
            if let Some(m) = &a.source_metadata {
                item["schemaVersion"] = json!(m.schema_version);
                item["relatedIds"] = json!(m.related_ids);
                item["upstreamIds"] = json!(m.upstream_ids);
                item["credits"] = json!(
                    m.credits
                        .iter()
                        .map(|c| json!({"name":c.name,"type":c.r#type,"contact":c.contact}))
                        .collect::<Vec<_>>()
                );
            }
            optional(&mut item, "explanation", a.details.as_deref());
            severity(&mut item, &a.severity);
            if !a.references.is_empty() {
                item["references"] = json!(
                    a.references
                        .iter()
                        .map(|r| json!({"type":r.r#type,"url":r.url}))
                        .collect::<Vec<_>>()
                );
            }
        }
        result["advisory"] = item;
    }
    if let Some(c) = lookup.packages {
        let mut sources = Vec::new();
        let packages: Vec<_> = c
            .entries
            .iter()
            .map(|group| package(group, source, &result["advisory"], verbose, &mut sources))
            .collect();
        found |= !packages.is_empty();
        let live = status(&c.coverage.source_status);
        let local = status(&c.coverage.imported_status);
        complete = !c.page_info.has_next_page
            && (live == "AVAILABLE" || (resolved && matches!(live, "NOT_FOUND" | "AMBIGUOUS")))
            && local == "AVAILABLE";
        result["coverage"] = json!({"live":live,"local":local,"returned":packages.len(),"total":c.page_info.total_count,"complete":!c.page_info.has_next_page});
        result["packages"] = Value::Array(packages);
        if !sources.is_empty() {
            result["sources"] = Value::Array(sources);
        }
    }
    let independent_identity = |d: &Value| {
        resolved
            && d["section"] == "ADVISORY"
            && matches!(
                d["code"].as_str(),
                Some("NOT_FOUND" | "AMBIGUOUS_VULNERABILITY_ID")
            )
    };
    let mut failed = lookup.diagnostics.iter().any(|d| !independent_identity(d));
    if !complete && !failed {
        lookup.diagnostics.push(diagnostic(
            "INCOMPLETE_EVIDENCE",
            "Advisory evidence is incomplete; inspect coverage and package pagination.",
            false,
        ));
        failed = true;
    }
    if lookup.canonical.is_some() && !resolved {
        failed = true;
    }
    result["status"] = json!(if !failed {
        "success"
    } else if found {
        "partial"
    } else {
        "error"
    });
    if !lookup.diagnostics.is_empty() {
        for d in &mut lookup.diagnostics {
            if d["code"] == "NOT_FOUND"
                && d.get("hint").is_none()
                && !((projects || resolved) && d["section"] == "ADVISORY")
            {
                d["hint"] = json!(not_found(
                    input.trim(),
                    result["advisoryResult"]["status"] == "NOT_FOUND"
                ));
            }
        }
        result["diagnostics"] = Value::Array(lookup.diagnostics);
    }
    publications::compact(&mut result, verbose);
    result
}

fn status(s: &str) -> &str {
    match s {
        "found" => "FOUND",
        "historical" => "HISTORICAL",
        "incomplete" => "INCOMPLETE",
        "not_found" => "NOT_FOUND",
        "available" => "AVAILABLE",
        "unavailable" => "UNAVAILABLE",
        "ambiguous" => "AMBIGUOUS",
        other => other,
    }
}

fn publisher(value: &str) -> &str {
    match value {
        "osv" => "OSV",
        "cve_list" => "CVE_LIST",
        "github_project" => "GITHUB_PROJECT",
        "vcpkg" => "VCPKG",
        other => other,
    }
}

fn canonical(c: &AdvisoryResult, verbose: bool) -> Value {
    let mut out = json!({"status":status(&c.status)});
    let Some(a) = &c.advisory else {
        return out;
    };
    let entries: Vec<_> = a.advisory_publications.entries.iter().map(|p| {
        let publisher = publisher(&p.source_publisher);
        let state = match p.state.as_str() { "active" => "ACTIVE", "withdrawn" => "WITHDRAWN", "rejected" => "REJECTED", "removed" => "REMOVED", other => other };
        let mut item = json!({"originalId":p.original_id,"sourcePublisher":publisher,"url":p.url,"state":state,"representative":p.representative});
        if verbose {
            item["severity"] = json!(p.severity.iter().map(|s| {
                let mut v = json!({"type":s.r#type});
                v[if s.score.starts_with("CVSS:") || s.score.starts_with("AV:") { "vector" } else { "value" }] = json!(s.score);
                optional(&mut v, "source", s.source.as_deref());
                optional(&mut v, "provider", s.provider.as_deref());
                v
            }).collect::<Vec<_>>());
            item["references"] = json!(p.references.iter().map(|r| json!({"type":r.r#type,"url":r.url})).collect::<Vec<_>>());
            item["affected"] = json!(p.affected);
            item["severityTruncated"] = json!(p.severity_truncated);
            item["referencesTruncated"] = json!(p.references_truncated);
            item["affectedTruncated"] = json!(p.affected_truncated);
        }
        item
    }).collect();
    let mut advisory = json!({"id":a.id,"aliases":a.aliases,"aliasesTruncated":a.aliases_truncated,"publications":{"entries":entries,"truncated":a.advisory_publications.truncated}});
    optional(
        &mut advisory,
        "summary",
        visible_summary(a.summary.as_deref()),
    );
    if verbose {
        optional(&mut advisory, "explanation", a.details.as_deref());
        advisory["detailsTruncated"] = json!(a.details_truncated);
        optional(&mut advisory, "publishedAt", a.published_at.as_deref());
        optional(&mut advisory, "modifiedAt", a.modified_at.as_deref());
    }
    out["advisory"] = advisory;
    out
}

fn not_found(id: &str, canonical: bool) -> String {
    static CVE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^cve-[0-9]{4}-[0-9]+$").unwrap());
    static GHSA: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^ghsa-(?:[a-z0-9]{4}-){2}[a-z0-9]{4}$").unwrap());
    let corrected = if CVE.is_match(id) {
        id.to_ascii_uppercase()
    } else if GHSA.is_match(id) {
        format!("GHSA-{}", id[5..].to_ascii_lowercase())
    } else {
        id.to_string()
    };
    if corrected != id {
        format!("IDs are case-sensitive; try {corrected}.")
    } else if canonical {
        "No retained publisher record was found for this ID or its recorded aliases.".into()
    } else {
        "Missing OSV details do not rule out an advisory. Check the original publication in pkg vulns.".into()
    }
}

fn optional(item: &mut Value, key: &str, value: Option<&str>) {
    if let Some(value) = value.filter(|s| !s.is_empty()) {
        item[key] = json!(value);
    }
}
fn metadata(item: &mut Value, aliases: &[String], published: Option<&str>, modified: Option<&str>) {
    if !aliases.is_empty() {
        item["aliases"] = json!(aliases);
    }
    optional(item, "publishedAt", published);
    optional(item, "modifiedAt", modified);
}
fn severity(item: &mut Value, items: &[Severity]) {
    if !items.is_empty() {
        item["severity"] = Value::Array(
            items
                .iter()
                .map(|s| {
                    let mut entry = json!({"type":s.r#type});
                    let key = if s.score.starts_with("CVSS:") || s.score.starts_with("AV:") {
                        "vector"
                    } else {
                        "value"
                    };
                    entry[key] = json!(s.score);
                    optional(&mut entry, "source", s.source.as_deref());
                    entry
                })
                .collect(),
        );
    }
}
fn content(item: &mut Value, affected: &[Affected], safety: &ContentSafety) {
    if !affected.is_empty() {
        item["originalAffected"] = Value::Array(affected.iter().map(original).collect());
    }
    if safety.filtered || !safety.modifications.is_empty() {
        item["normalization"] =
            json!({"filtered":safety.filtered,"modifications":safety.modifications});
    }
}
fn original(a: &Affected) -> Value {
    let mut item = json!({});
    if let Some(p) = &a.package {
        item["package"] = json!({"name":p.name,"ecosystem":p.ecosystem});
        optional(&mut item["package"], "purl", p.purl.as_deref());
    }
    severity(&mut item, &a.severity);
    if !a.versions.is_empty() {
        item["versions"] = json!(a.versions);
    }
    if !a.ranges.is_empty() {
        item["ranges"]=Value::Array(a.ranges.iter().map(|r|{
            let mut range=json!({"type":r.r#type});
            optional(&mut range,"repo",r.repo.as_deref());
            range["events"]=Value::Array(r.events.iter().map(|e|{
                let mut event=json!({"introduced":e.introduced,"fixed":e.fixed,"lastAffected":e.last_affected,"limit":e.limit});
                event.as_object_mut().unwrap().retain(|_,v|!v.is_null());
                event
            }).collect());
            range
        }).collect());
    }
    item
}

fn package(
    group: &PackageGroup,
    root: Option<&SourceAdvisory>,
    projected: &Value,
    verbose: bool,
    sources: &mut Vec<Value>,
) -> Value {
    let p = &group.package;
    let registry = p.registry.as_deref().and_then(|r| parse_registry(r).ok());
    let mut package = json!({});
    if let Some(claims) = &group.publisher_claims {
        package["publisherClaims"] = json!({
            "entries": claims.entries.iter().map(|c| json!({
                "originalId": c.original_id, "sourcePublisher": publisher(&c.source_publisher),
                "url": c.url, "affected": c.affected,
            })).collect::<Vec<_>>(),
            "truncated": claims.truncated,
        });
    }
    if let Some(reg) = registry {
        package["target"] = json!(format!("{reg}:{}", p.name));
        optional(&mut package, "url", package_url(reg, &p.name).as_deref());
    } else {
        package["name"] = json!(p.name);
        optional(&mut package, "registry", p.registry.as_deref());
        optional(&mut package, "ecosystem", p.ecosystem.as_deref());
    }
    if registry == Some("go") {
        package["assessment"] = json!("module_or_toolchain");
    } else if !registry.is_some_and(supports_vulnerabilities) {
        package["assessment"] = json!("unsupported_registry");
    } else if registry == Some("swift") && package.get("url").is_none() {
        package["assessment"] = json!("unverified_provider");
    }

    let mut evidence = Vec::<Value>::new();
    let mut keys = Vec::new();
    let mut add = |mut source: Value,
                   aliases: &[String],
                   raw: Option<&[String]>,
                   fixed: Option<&[String]>,
                   display: Option<&Display>,
                   mut detail: Value| {
        if let Some(root) = root {
            let alias = aliases.contains(&root.osv_id);
            source["relationship"] = json!(if source["id"] == root.osv_id {
                "advisory"
            } else if alias || root.aliases.iter().any(|id| source["id"] == *id) {
                "alias"
            } else {
                "related"
            });
        }
        let index = sources
            .iter()
            .position(|v| *v == source)
            .unwrap_or_else(|| {
                sources.push(source);
                sources.len() - 1
            });
        let view = display.filter(|d| !d.ranges.is_empty());
        let shown =
            raw.map(|items| view.map_or(&items[..items.len().min(10)], |d| d.ranges.as_slice()));
        let truncated = raw.is_some_and(|items| view.map_or(items.len() > 10, |d| d.truncated));
        let total = view
            .map(|d| d.total_count as usize)
            .or_else(|| raw.map(<[_]>::len));
        let key = json!([raw, fixed, shown, truncated, total]);
        let previous = keys.iter().position(|k| raw.is_some() && *k == key);
        let entry = if let Some(i) = previous {
            &mut evidence[i]
        } else {
            let mut entry =
                json!({"affectedRanges":shown,"sourceFixVersions":fixed,"sourceIndexes":[]});
            if truncated {
                entry["affectedTruncated"] = json!(true);
                entry["affectedTotal"] = json!(total);
            }
            if raw.is_none()
                && let Some(d) = display
            {
                entry["affectedDisplay"] =
                    json!({"ranges":d.ranges,"totalCount":d.total_count,"truncated":d.truncated});
            }
            keys.push(key);
            evidence.push(entry);
            evidence.last_mut().unwrap()
        };
        let indexes = entry["sourceIndexes"].as_array_mut().unwrap();
        if !indexes.contains(&json!(index)) {
            indexes.push(json!(index));
        }
        if verbose {
            if !(view.is_some_and(|d| !d.truncated)
                && package["assessment"] != "unsupported_registry")
                && raw != shown
            {
                detail["rawAffected"] = json!(raw);
            }
            if sources[index]["relationship"] == "advisory"
                && let Some(original) = detail["originalAffected"].as_array()
                && let Some(root) = projected["originalAffected"].as_array()
                && let Some(indices) = original
                    .iter()
                    .map(|item| root.iter().position(|v| v == item))
                    .collect::<Option<Vec<_>>>()
            {
                detail.as_object_mut().unwrap().remove("originalAffected");
                detail["advisoryAffectedIndexes"] = json!(indices);
            }
            if detail != json!({}) {
                detail["sourceIndex"] = json!(index);
                if entry.get("details").is_none() {
                    entry["details"] = json!([]);
                }
                let details = entry["details"].as_array_mut().unwrap();
                if !details.contains(&detail) {
                    details.push(detail);
                }
            }
        }
    };
    if let Some(s) = &group.source_evidence {
        let mut source = json!({"id":s.osv_id,"origin":"live","url":s.source_url});
        optional(&mut source, "withdrawnAt", s.withdrawn_at.as_deref());
        let mut detail = json!({});
        if verbose {
            metadata(&mut source, &[], None, Some(&s.modified_at));
            content(&mut detail, &s.affected, &s.content_safety);
        }
        add(
            source,
            &[],
            s.affected_version_ranges.as_deref(),
            Some(&s.fixed_in_versions),
            s.affected_version_display.as_ref(),
            detail,
        );
    }
    for a in &group.advisories {
        let mut source = json!({"origin":"local","url":a.source_url});
        optional(&mut source, "id", a.osv_id.as_deref());
        optional(&mut source, "withdrawnAt", a.withdrawn_at.as_deref());
        optional(
            &mut source,
            "summary",
            visible_summary(a.summary.as_deref())
                .filter(|s| Some(*s) != root.and_then(|r| r.summary.as_deref())),
        );
        if a.is_malicious == Some(true) {
            source["malicious"] = json!(true);
        }
        if let (Some(score), Some(kind @ ("CVSS_V2" | "CVSS_V3" | "CVSS_V4"))) =
            (a.severity_score, a.severity_type.as_deref())
        {
            source["severity"] = json!({"score":score,"type":kind});
        }
        let mut detail = json!({});
        if verbose {
            metadata(
                &mut source,
                &a.aliases,
                a.published_at.as_deref(),
                a.modified_at.as_deref(),
            );
            content(&mut detail, &[], &a.content_safety);
            if a.package_name.as_ref().is_some_and(|name| *name != p.name)
                || a.registry.is_some() && a.registry != p.registry
            {
                let mut declared = json!({});
                let reg = a.registry.as_ref().map(|r| {
                    if parse_registry(r).is_ok() {
                        r.to_ascii_uppercase()
                    } else {
                        r.to_owned()
                    }
                });
                optional(&mut declared, "registry", reg.as_deref());
                optional(&mut declared, "name", a.package_name.as_deref());
                detail["reportedPackage"] = declared;
            }
        }
        add(
            source,
            &a.aliases,
            a.affected_version_ranges.as_deref(),
            a.fixed_in_versions.as_deref(),
            a.affected_version_display.as_ref(),
            detail,
        );
    }
    package["evidence"] = Value::Array(evidence);
    package
}

use githits_tools::encode_uri_component as encode;
fn package_url(registry: &str, name: &str) -> Option<String> {
    let path = |name: &str| name.split('/').map(encode).collect::<Vec<_>>().join("/");
    Some(match registry {
        "npm" => format!("https://www.npmjs.com/package/{}", path(name)),
        "pypi" => format!("https://pypi.org/project/{}/", encode(name)),
        "hex" => format!("https://hex.pm/packages/{}", encode(name)),
        "crates" => format!("https://crates.io/crates/{}", encode(name)),
        "nuget" => format!("https://www.nuget.org/packages/{}", encode(name)),
        "maven" => {
            let (group, artifact) = name.split_once(':')?;
            if artifact.contains(':') {
                return None;
            }
            format!(
                "https://central.sonatype.com/artifact/{}/{}",
                encode(group),
                encode(artifact)
            )
        }
        "packagist" => format!("https://packagist.org/packages/{}", path(name)),
        "rubygems" => format!("https://rubygems.org/gems/{}", encode(name)),
        "go" if name == "stdlib" => "https://pkg.go.dev/std".into(),
        "go" => format!("https://pkg.go.dev/{}", path(name)),
        "swift" => format!(
            "https://github.com/{}",
            path(name.strip_prefix("github.com/")?)
        ),
        "pub" => format!("https://pub.dev/packages/{}", encode(name)),
        _ => return None,
    })
}

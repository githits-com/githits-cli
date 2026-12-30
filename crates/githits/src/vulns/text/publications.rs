use super::{Text, rows, s, strings};
use serde_json::Value;

const PREVIEW: usize = 3;
pub(super) fn publisher(p: &Value) -> &str {
    match s(&p["sourcePublisher"]) {
        "CVE_LIST" => "CVE List",
        "GITHUB_PROJECT" => "GitHub",
        "VCPKG" => "vcpkg",
        other => other,
    }
}
fn name(a: &Value) -> String {
    let p = &a["package"];
    if !p.is_null() {
        format!(
            "{}{}{}",
            s(&p["ecosystem"]),
            if s(&p["ecosystem"]).is_empty() {
                ""
            } else {
                ":"
            },
            s(&p["name"])
        )
    } else {
        ["packageName", "product", "repository"]
            .iter()
            .find_map(|k| a[k].as_str().filter(|v| !v.is_empty()))
            .unwrap_or("unspecified")
            .into()
    }
}

impl Text {
    pub(super) fn preview_more(&mut self, total: usize, label: &str, indent: &str) {
        if total > PREVIEW {
            self.add(format!(
                "{indent}{} more {label}; use --verbose --json.",
                total - PREVIEW
            ));
        }
    }
    pub(super) fn publication_links(&mut self, r: &Value) {
        let a = &r["advisoryResult"]["advisory"];
        if a.is_null() {
            return;
        }
        let entries = rows(&a["publications"]["entries"]);
        let aliases: Vec<_> = strings(&a["aliases"])
            .into_iter()
            .filter(|id| {
                *id != s(&r["inputId"]).trim()
                    && *id != s(&a["id"])
                    && !entries.iter().any(|p| p["originalId"] == *id)
            })
            .collect();
        if !aliases.is_empty() || a["aliasesTruncated"] == true {
            self.add(format!(
                "Known IDs: {}{}",
                if aliases.is_empty() {
                    "more omitted".into()
                } else {
                    aliases.join(", ")
                },
                if !aliases.is_empty() && a["aliasesTruncated"] == true {
                    " (more omitted)"
                } else {
                    ""
                }
            ));
        }
        for p in entries {
            self.add(format!(
                "{}{}{}: {}",
                publisher(p),
                if p["originalId"] == a["id"] {
                    String::new()
                } else {
                    format!(" {}", s(&p["originalId"]))
                },
                if p["state"] == "ACTIVE" {
                    String::new()
                } else {
                    format!(" [{}]", s(&p["state"]))
                },
                s(&p["url"])
            ));
            if !self.verbose && p["sourcePublisher"] == "GITHUB_PROJECT" && p["affected"].is_array()
            {
                for entry in rows(&p["affected"]).iter().take(PREVIEW) {
                    let range = entry["vulnerableVersionRange"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("range unavailable");
                    let patch = s(&entry["patchedVersions"]).trim();
                    self.add(format!(
                        "  {} {range} | {}",
                        name(entry),
                        if patch.is_empty() {
                            "no patch declared".into()
                        } else {
                            format!("source-reported patches: {patch}")
                        }
                    ));
                }
                if rows(&p["affected"]).len() > PREVIEW {
                    self.add(format!(
                        "  {} more declarations; use --verbose --json.",
                        rows(&p["affected"]).len() - PREVIEW
                    ));
                }
            }
        }
        if a["publications"]["truncated"] == true {
            self.add("More publications omitted by the source response.");
        }
    }

    pub(super) fn publication_details(&mut self, r: &Value) {
        let a = &r["advisoryResult"]["advisory"];
        if a.is_null() {
            return;
        }
        if let Some(text) = a["explanation"].as_str()
            && r["advisory"]["explanation"] != text
        {
            self.add("");
            self.add("Advisory text:");
            self.markdown(text);
        }
        let representative = rows(&a["publications"]["entries"])
            .iter()
            .find(|p| p["representative"] == true);
        if a["detailsTruncated"] == true
            && (a["explanation"].is_string()
                || representative.is_none_or(|p| p["detailsRef"] != "advisory"))
        {
            self.add(format!(
                "Description truncated; open {} above.",
                representative
                    .map(|p| format!("{} {}", publisher(p), s(&p["originalId"])))
                    .unwrap_or("the source publication".into())
            ));
        }
        if let Some(date) = a["publishedAt"].as_str() {
            self.add(format!("Published: {date}"));
        }
        if let Some(date) = a["modifiedAt"].as_str()
            && a["modifiedAt"] != a["publishedAt"]
        {
            self.add(format!("Updated: {date}"));
        }
        for p in rows(&a["publications"]["entries"]) {
            if p["detailsRef"] == "advisory" {
                continue;
            }
            if rows(&p["severity"]).is_empty()
                && rows(&p["affected"]).is_empty()
                && rows(&p["references"]).is_empty()
                && !p["summary"].is_string()
                && !p["withdrawnAt"].is_string()
                && p["severityTruncated"] != true
                && p["referencesTruncated"] != true
                && p["affectedTruncated"] != true
            {
                continue;
            }
            self.add("");
            self.add(format!("{} {}:", publisher(p), s(&p["originalId"])));
            if let Some(summary) = p["summary"].as_str() {
                self.add(format!("  {summary}"));
            }
            if let Some(date) = p["withdrawnAt"].as_str() {
                self.add(format!("  Withdrawn: {date}"));
            }
            self.severity(p, "  ");
            self.publication_affected(rows(&p["affected"]));
            let mut references: Vec<&Value> = Vec::new();
            for reference in rows(&p["references"]) {
                if reference["url"] != p["url"] && !references.contains(&reference) {
                    references.push(reference);
                }
            }
            for reference in references.iter().take(PREVIEW) {
                self.add(format!(
                    "  {}: {}",
                    s(&reference["type"]),
                    reference["url"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("URL unavailable")
                ));
            }
            self.preview_more(references.len(), "references", "  ");
            let omitted: Vec<_> = [
                ("severityTruncated", "severity"),
                ("referencesTruncated", "references"),
                ("affectedTruncated", "affected declarations"),
            ]
            .iter()
            .filter(|(k, _)| p[k] == true)
            .map(|(_, label)| *label)
            .collect();
            if !omitted.is_empty() {
                self.add(format!(
                    "  Source response omitted more {}.",
                    omitted.join(", ")
                ));
            }
        }
    }

    fn publication_affected(&mut self, entries: &[Value]) {
        if entries.is_empty() {
            return;
        }
        let shown = &entries[..entries.len().min(PREVIEW)];
        let fields = [
            ("provider", "Provider"),
            ("vendor", "Vendor"),
            ("collectionUrl", "Collection"),
            ("repository", "Repository"),
            ("defaultStatus", "Default status"),
        ];
        let shared: Vec<_> = fields
            .iter()
            .filter(|(k, _)| {
                entries[0][k].as_str().is_some_and(|s| !s.is_empty())
                    && shown.iter().all(|v| v[k] == entries[0][k])
            })
            .collect();
        if entries.len() > PREVIEW {
            self.add(format!(
                "  Affected declarations ({PREVIEW} of {}):",
                entries.len()
            ));
        }
        for (key, label) in &shared {
            self.add(format!("  {label}: {}", s(&entries[0][*key])));
        }
        for a in shown {
            let target = name(a);
            let mut context = vec![target.clone()];
            if let Some(product) = a["product"]
                .as_str()
                .filter(|s| !s.is_empty() && *s != target)
            {
                context.push(product.into());
            }
            for (key, label) in [
                ("provider", "Provider"),
                ("vendor", "Vendor"),
                ("defaultStatus", "Default status"),
            ] {
                if let Some(value) = a[key].as_str().filter(|s| !s.is_empty())
                    && !shared.iter().any(|(k, _)| *k == key)
                {
                    context.push(format!("{label}: {value}"));
                }
            }
            self.add(format!("  Affected: {}", context.join(" | ")));
            for (key, label) in [
                ("collectionUrl", "Collection"),
                ("repository", "Repository"),
            ] {
                if let Some(value) = a[key].as_str().filter(|s| !s.is_empty() && *s != target)
                    && !shared.iter().any(|(k, _)| *k == key)
                {
                    self.add(format!("    {label}: {value}"));
                }
            }
            if let Some(purl) = a["package"]["purl"].as_str().filter(|s| !s.is_empty()) {
                self.add(format!("    {purl}"));
            }
            if let Some(range) = a["vulnerableVersionRange"]
                .as_str()
                .filter(|s| !s.is_empty())
            {
                self.add(format!("    Range: {range}"));
            }
            if let Some(patch) = a["patchedVersions"].as_str() {
                self.add(format!(
                    "    Source patches: {}",
                    if patch.is_empty() {
                        "none declared"
                    } else {
                        patch
                    }
                ));
            }
            let versions = strings(&a["versions"]);
            if !versions.is_empty() {
                self.add(format!(
                    "    Versions/tags: {}{}",
                    versions
                        .iter()
                        .take(PREVIEW)
                        .copied()
                        .collect::<Vec<_>>()
                        .join(", "),
                    if versions.len() > PREVIEW {
                        format!(" ({} more; use --verbose --json)", versions.len() - PREVIEW)
                    } else {
                        String::new()
                    }
                ));
            }
            for rule in rows(&a["versionRules"]).iter().take(PREVIEW) {
                let parts: Vec<_> = [
                    ("version", "version"),
                    ("versionType", "scheme"),
                    ("status", "status"),
                    ("lessThan", "<"),
                    ("lessThanOrEqual", "<="),
                ]
                .iter()
                .filter_map(|(k, label)| rule[k].as_str().map(|s| format!("{label}: {s}")))
                .collect();
                self.add(format!(
                    "    Rule: {}",
                    if parts.is_empty() {
                        "unspecified".into()
                    } else {
                        parts.join("; ")
                    }
                ));
                if rows(&rule["changes"]).len() > 10 {
                    self.add(format!(
                        "      {} changes omitted as one sequence; use --verbose --json.",
                        rows(&rule["changes"]).len()
                    ));
                } else {
                    for change in rows(&rule["changes"]) {
                        self.add(format!(
                            "      At {}: {}",
                            change["at"].as_str().unwrap_or("unknown version"),
                            change["status"].as_str().unwrap_or("unknown status")
                        ));
                    }
                }
            }
            self.preview_more(rows(&a["versionRules"]).len(), "rules", "    ");
            for range in rows(&a["ranges"]).iter().take(PREVIEW) {
                self.add(format!(
                    "    {}{}",
                    s(&range["type"]),
                    range["repo"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(|s| format!(" {s}"))
                        .unwrap_or_default()
                ));
                if rows(&range["events"]).len() > 10 {
                    self.add(format!(
                        "      {} events omitted as one sequence; use --verbose --json.",
                        rows(&range["events"]).len()
                    ));
                    continue;
                }
                for event in rows(&range["events"]) {
                    let parts: Vec<_> = [
                        ("introduced", "introduced"),
                        ("fixed", "fixed"),
                        ("lastAffected", "last affected"),
                        ("limit", "limit"),
                    ]
                    .iter()
                    .filter_map(|(k, label)| event[k].as_str().map(|s| format!("{label}: {s}")))
                    .collect();
                    self.add(format!("      {}", parts.join("; ")));
                }
            }
            self.preview_more(rows(&a["ranges"]).len(), "ranges", "    ");
        }
        self.preview_more(entries.len(), "declarations", "  ");
    }
}

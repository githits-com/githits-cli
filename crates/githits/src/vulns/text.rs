//! Render the public projection. Never parse ranges or infer a safe release.
use githits_tools::sanitize;
use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use std::cmp::Ordering;
use unicode_width::UnicodeWidthStr;

fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn s(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}
fn strings(value: &Value) -> Vec<&str> {
    rows(value).iter().map(s).collect()
}
// Compare lowercased labels, including arbitrary tags and range expressions.
// Digit runs can exceed any fixed integer type. Compare significant lengths first.
fn natural_order(mut a: &[u8], mut b: &[u8]) -> Ordering {
    fn number<'a>(input: &mut &'a [u8]) -> &'a [u8] {
        let len = input.iter().take_while(|c| c.is_ascii_digit()).count();
        let (digits, rest) = input.split_at(len);
        *input = rest;
        &digits[digits.iter().take_while(|&&d| d == b'0').count()..]
    }
    while let ([x, xs @ ..], [y, ys @ ..]) = (a, b) {
        let order = if x.is_ascii_digit() && y.is_ascii_digit() {
            let (left, right) = (number(&mut a), number(&mut b));
            left.len().cmp(&right.len()).then_with(|| left.cmp(right))
        } else {
            (a, b) = (xs, ys);
            x.cmp(y)
        };
        if !order.is_eq() {
            return order;
        }
    }
    a.len().cmp(&b.len())
}

fn equivalent(source: &Value) -> bool {
    matches!(s(&source["relationship"]), "alias" | "advisory")
}
fn markers(source: &Value) -> String {
    let mut out = String::new();
    if source["malicious"] == true {
        out.push_str(" [MALICIOUS]");
    }
    if !s(&source["withdrawnAt"]).is_empty() {
        out.push_str(" [WITHDRAWN]");
    }
    out
}
fn refs(indexes: &[usize]) -> String {
    indexes
        .iter()
        .map(|n| (n + 1).to_string())
        .collect::<Vec<_>>()
        .join(", ")
}
fn score(source: &Value) -> Option<String> {
    let severity = &source["severity"];
    Some(format!(
        "{}: {}",
        s(&severity["type"]).replace("CVSS_V", "CVSS v"),
        severity["score"].as_f64()?
    ))
}
fn absence(value: &Value) -> &'static str {
    if value.is_null() {
        "unknown"
    } else {
        "none reported"
    }
}

struct Text {
    width: usize,
    verbose: bool,
    output: String,
}
pub(super) fn render(reports: &[Value], verbose: bool, width: usize) -> String {
    let mut t = Text {
        width,
        verbose,
        output: String::new(),
    };
    for report in reports {
        if !t.output.is_empty() {
            t.add("");
        }
        t.report(report);
    }
    if !verbose && reports.iter().any(|r| !r["advisory"].is_null()) {
        t.add("");
        t.add("Full advisory report: add --verbose.");
    }
    t.output
}

impl Text {
    fn line(&mut self, line: &str) {
        self.output.push_str(&sanitize(line));
        self.output.push('\n');
    }
    fn add(&mut self, line: impl AsRef<str>) {
        self.prose(line.as_ref(), 2);
    }
    fn prose(&mut self, line: &str, hanging: usize) {
        for raw in line.split('\n') {
            let safe = sanitize(raw);
            let indent = &safe[..safe.len() - safe.trim_start().len()];
            let mut current = indent.to_string();
            for word in safe.split_whitespace() {
                if !current.trim().is_empty() {
                    if current.width() + 1 + word.width() > self.width {
                        self.line(&current);
                        current = format!("{indent}{}", " ".repeat(hanging));
                    } else {
                        current.push(' ');
                    }
                }
                current.push_str(word);
            }
            self.line(&current);
        }
    }

    fn ordered<'a>(&self, values: &'a Value) -> Vec<&'a str> {
        let labels = strings(values);
        if !self.verbose || labels.len() < 2 {
            return labels;
        }
        let mut keyed: Vec<_> = labels.into_iter().map(|s| (s.to_lowercase(), s)).collect();
        // Keep source order for labels differing only in case or leading zeroes.
        keyed.sort_by(|(a, _), (b, _)| natural_order(a.as_bytes(), b.as_bytes()));
        keyed.into_iter().map(|(_, label)| label).collect()
    }

    fn items(&mut self, prefix: &str, values: &Value, separator: &str) {
        let mut line = prefix.to_owned();
        let indent = " ".repeat(prefix.len() - prefix.trim_start().len() + 2);
        let labels = self.ordered(values);
        for (i, label) in labels.iter().enumerate() {
            let mut atom =
                if prefix.starts_with("    Affected") && label.starts_with("osv-invalid:") {
                    "(unevaluable source range)".into()
                } else {
                    sanitize(label)
                };
            if i + 1 < labels.len() {
                atom.push_str(separator);
            }
            if line.width() + usize::from(i > 0) + atom.width() > self.width {
                self.line(line.trim_end());
                line.clone_from(&indent);
            } else if i > 0 {
                line.push(' ');
            }
            line.push_str(&atom);
        }
        self.line(line.trim_end());
    }
    fn report(&mut self, r: &Value) {
        let input = s(&r["inputId"]).trim();
        let input = if input.is_empty() {
            "(empty ID)"
        } else {
            input
        };
        let a = &r["advisory"];
        let sources = rows(&r["sources"]);
        let numbered = self.verbose || sources.len() != 1 || !equivalent(&sources[0]);
        let mut ids = vec![input, s(&a["id"])];
        ids.extend(
            sources
                .iter()
                .filter(|v| equivalent(v))
                .map(|v| s(&v["id"])),
        );
        let mut title = input.to_owned();
        if r["status"] != "success" {
            title += &format!(" | {}", s(&r["status"]));
        }
        if let Some(n) = r["coverage"]["returned"].as_u64()
            && (rows(&r["githubProjectRecords"]).is_empty() || n > 0)
        {
            title += &format!(" | {n} package{}", if n == 1 { "" } else { "s" });
        }
        self.add(title + &markers(a));
        let mut scores = IndexMap::<String, Vec<usize>>::new();
        for (i, source) in sources.iter().enumerate() {
            if equivalent(source)
                && let Some(label) = score(source)
            {
                scores.entry(label).or_default().push(i);
            }
        }
        for (label, indexes) in scores {
            if numbered {
                self.add(format!("{label} [{}]", refs(&indexes)));
            } else {
                self.add(label);
            }
        }
        if !a.is_null() && a["id"] != input {
            self.add(format!("Resolved advisory: {}", s(&a["id"])));
        }
        let mut summary = s(&a["summary"]);
        if !summary.is_empty() {
            self.add(summary);
        } else if let Some(shared) = sources.first().and_then(|v| v["summary"].as_str())
            && sources
                .iter()
                .all(|v| equivalent(v) && v["summary"] == shared)
        {
            summary = shared;
            let attribution = if numbered {
                format!(
                    "Summary [{}]",
                    refs(&(0..sources.len()).collect::<Vec<_>>())
                )
            } else if sources[0]["relationship"] == "alias" {
                "Alias summary".into()
            } else {
                "Source summary".into()
            };
            self.add(format!("{attribution}: {summary}"));
        }
        self.diagnostics(r);
        for project in rows(&r["githubProjectRecords"]) {
            self.add(format!(
                "GitHub project original: {}{}",
                s(&project["osvId"]),
                markers(project)
            ));
            if let Some(text) = project["summary"].as_str().filter(|t| *t != summary) {
                self.add(text);
            }
            self.add(s(&project["sourceUrl"]));
            for item in rows(&project["affected"]) {
                let p = &item["package"];
                let target = if p.is_null() {
                    "Affected".into()
                } else {
                    format!("{}:{}", s(&p["ecosystem"]), s(&p["name"]))
                };
                let range = item["vulnerableVersionRange"]
                    .as_str()
                    .filter(|v| !v.is_empty())
                    .unwrap_or("range unavailable");
                let patches = s(&item["patchedVersions"]).trim();
                let fix = if patches.is_empty() {
                    "no patch declared".into()
                } else {
                    format!("source-reported patches: {patches}")
                };
                self.add(format!("  {target} {range} | {fix}"));
            }
        }
        if !a.is_null() {
            self.add(s(&a["url"]));
            if let Some(date) = a["withdrawnAt"].as_str() {
                self.add(format!("Withdrawn: {date}"));
            }
        }
        if !numbered {
            self.source(sources, 0, a, summary, &ids, false);
        }
        for p in rows(&r["packages"]) {
            self.package(p, sources, numbered);
        }
        if numbered && !sources.is_empty() {
            self.add("");
            if self.verbose {
                self.add("Package evidence sources:");
            } else if sources.len() > 1 {
                self.add("Advisory records:");
            }
            for i in 0..sources.len() {
                self.source(sources, i, a, summary, &ids, true);
            }
        }
        if self.verbose && !a.is_null() {
            self.advisory(a, &ids);
        }
    }

    fn diagnostics(&mut self, r: &Value) {
        let diagnostics = rows(&r["diagnostics"]);
        for d in diagnostics {
            let message = s(&d["message"]);
            let location = d["packageIndex"]
                .as_u64()
                .map(|n| format!(" (package {})", n + 1))
                .unwrap_or_default();
            self.add(format!("  {}{location}: {message}", s(&d["code"])));
            if d.get("candidateIds").is_some() {
                let ids = strings(&d["candidateIds"]).join(", ");
                self.add(format!(
                    "  Candidates{}: {}",
                    if d["candidateIdsTruncated"] == true {
                        " (more omitted)"
                    } else {
                        ""
                    },
                    if ids.is_empty() {
                        "none supplied"
                    } else {
                        &ids
                    }
                ));
                if !ids.is_empty() {
                    self.add("  Choose an ID: githits vulns <candidate-id>");
                }
            }
            for key in ["action", "hint"] {
                if let Some(action) = d[key].as_str().filter(|action| !message.contains(action)) {
                    self.add(format!("  {action}"));
                }
            }
            let lower = message.to_lowercase();
            if d["retryable"] == true && !lower.contains("try again") && !lower.contains("retry") {
                if let Some(delay) = d["retryAfterSeconds"].as_u64() {
                    self.add(format!("  Retry in {delay} seconds."));
                } else {
                    self.add("  Retry this lookup.");
                }
            }
            if d["notAttempted"] == true {
                self.add("  Not attempted after an earlier access failure.");
            }
        }
        let c = &r["coverage"];
        if c.is_null() {
            return;
        }
        if c["complete"] == false {
            self.add(format!(
                "  Package coverage: {}/{} (INCOMPLETE).",
                c["returned"], c["total"]
            ));
        }
        let explained = diagnostics.iter().any(|d| {
            (c["live"] == "AMBIGUOUS" && d["code"] == "AMBIGUOUS_VULNERABILITY_ID")
                || (c["live"] == "NOT_FOUND"
                    && (r["status"] == "error" || !rows(&r["githubProjectRecords"]).is_empty())
                    && d["code"] == "NOT_FOUND")
        });
        let mut missing = Vec::new();
        for (key, label) in [("live", "live source"), ("local", "indexed records")] {
            if c[key] != "AVAILABLE" && !(key == "live" && explained) {
                missing.push(format!(
                    "{label} {}",
                    s(&c[key]).to_lowercase().replace('_', " ")
                ));
            }
        }
        if !missing.is_empty() {
            self.add(format!("  Missing evidence: {}.", missing.join("; ")));
        }
    }

    fn source(
        &mut self,
        sources: &[Value],
        index: usize,
        a: &Value,
        summary: &str,
        ids: &[&str],
        numbered: bool,
    ) {
        let source = &sources[index];
        let same = source["relationship"] == "advisory";
        let alias = source["relationship"] == "alias";
        let distinct_summary = source["summary"].as_str().filter(|t| *t != summary);
        let withdrawn = source["withdrawnAt"]
            .as_str()
            .filter(|t| a["withdrawnAt"] != *t);
        if !numbered
            && same
            && source["url"] == a["url"]
            && distinct_summary.is_none()
            && source["malicious"] != true
            && withdrawn.is_none()
        {
            return;
        }
        let indent = if numbered { "    " } else { "  " };
        let id = source["id"].as_str().unwrap_or("ID unavailable");
        let mut line = if numbered {
            format!("  [{}] ", index + 1)
        } else {
            String::new()
        };
        if self.verbose && equivalent(source) {
            line += id;
            if alias {
                line += " (same vulnerability)";
            }
        } else {
            let relation = match s(&source["relationship"]) {
                "advisory" => "Advisory",
                "alias" => "Alias",
                "related" => "Related advisory",
                _ => "Source",
            };
            line += &format!("{relation}: {id}");
        }
        if sources.iter().enumerate().any(|(i, other)| {
            i != index && other["id"] == source["id"] && other["url"] == source["url"]
        }) {
            line += if source["origin"] == "live" {
                " | live source"
            } else {
                " | indexed record"
            };
        }
        if !equivalent(source)
            && let Some(label) = score(source)
        {
            line += &format!(" | {label}");
        }
        self.add(line + &markers(source));
        if let Some(text) = distinct_summary {
            self.add(format!("{indent}{text}"));
        }
        if source["url"] != a["url"] {
            self.add(format!("{indent}{}", s(&source["url"])));
        }
        if let Some(date) = withdrawn {
            self.add(format!("{indent}Withdrawn: {date}"));
        }
        if self.verbose {
            let mut ignored = if equivalent(source) {
                ids.to_vec()
            } else {
                vec![]
            };
            if same {
                ignored.extend(strings(&a["aliases"]));
            }
            self.detail(
                source,
                indent,
                &ignored,
                if same { a } else { &Value::Null },
            );
        }
    }
    fn package(&mut self, p: &Value, sources: &[Value], numbered: bool) {
        self.add("");
        if let Some(target) = p["target"].as_str() {
            self.add(format!("  {target}"));
        } else {
            let ecosystem = p["ecosystem"]
                .as_str()
                .or(p["registry"].as_str())
                .unwrap_or("unknown ecosystem");
            self.add(format!(
                "  {ecosystem}:{} (unmapped registry)",
                s(&p["name"])
            ));
        }
        if let Some(url) = p["url"].as_str() {
            self.add(format!("  {url}"));
        }
        for e in rows(&p["evidence"]) {
            let mut labels = Vec::new();
            for index in rows(&e["sourceIndexes"]) {
                let i = index.as_u64().unwrap() as usize;
                let mut parts = Vec::new();
                if numbered {
                    parts.push((i + 1).to_string());
                }
                if sources[i].get("withdrawnAt").is_some() {
                    parts.push("WITHDRAWN".into());
                }
                if sources[i]["malicious"] == true {
                    parts.push("MALICIOUS".into());
                }
                if !parts.is_empty() {
                    labels.push(parts.join(" "));
                }
            }
            let attribution = if labels.is_empty() {
                String::new()
            } else {
                format!(" [{}]", labels.join(", "))
            };
            let display = &e["affectedDisplay"];
            let affected = &e["affectedRanges"];
            let ranges = if affected.is_null() {
                &display["ranges"]
            } else {
                affected
            };
            let prefix = format!("    Affected{attribution}: ");
            if rows(ranges).is_empty() {
                self.add(format!("{prefix}{}", absence(affected)));
            } else {
                self.items(&prefix, ranges, ";");
            }
            if e["affectedTruncated"] == true {
                self.add(format!(
                    "    Showing {} of {} spans; {}",
                    rows(affected).len(),
                    e["affectedTotal"],
                    if self.verbose {
                        "raw evidence follows."
                    } else {
                        "add --verbose for raw evidence."
                    }
                ));
            }
            if display["truncated"] == true {
                self.add(format!(
                    "    Display: {} of {} spans; truncated display-only evidence.",
                    rows(ranges).len(),
                    display["totalCount"]
                ));
            }
            let fixed = &e["sourceFixVersions"];
            if rows(fixed).is_empty() {
                self.add(format!("    Source fixes: {}", absence(fixed)));
            } else {
                self.items("    Source fixes: ", fixed, ",");
            }
            for d in rows(&e["details"]) {
                if d.get("advisoryAffectedIndexes").is_some()
                    && ["reportedPackage", "rawAffected", "normalization"]
                        .iter()
                        .all(|k| d.get(k).is_none())
                {
                    continue;
                }
                self.add(format!(
                    "    Original package evidence [{}]:",
                    d["sourceIndex"].as_u64().unwrap() + 1
                ));
                if let Some(pkg) = d.get("reportedPackage") {
                    self.add(format!(
                        "      Source package: {}:{}",
                        pkg["registry"].as_str().unwrap_or("unknown registry"),
                        pkg["name"].as_str().unwrap_or("unknown name")
                    ));
                }
                if let Some(raw) = d.get("rawAffected") {
                    if rows(raw).is_empty() {
                        self.add(format!("      Raw affected: {}", absence(raw)));
                    } else {
                        self.items("      Raw affected: ", raw, ";");
                    }
                }
                self.detail(d, "      ", &[], &Value::Null);
            }
        }
    }

    fn advisory(&mut self, a: &Value, ids: &[&str]) {
        self.add("");
        self.add(format!("Details: {}", s(&a["id"])));
        let mut metadata = |text: String| self.prose(&text.replace(['\n', '\r', '\t'], " "), 0);
        if let Some(schema) = a["schemaVersion"].as_str().filter(|v| !v.is_empty()) {
            metadata(format!("  OSV schema: {schema}"));
        }
        for (key, label) in [
            ("relatedIds", "Related IDs"),
            ("upstreamIds", "Upstream IDs"),
        ] {
            if !rows(&a[key]).is_empty() {
                metadata(format!("  {label}: {}", strings(&a[key]).join(", ")));
            }
        }
        if !rows(&a["credits"]).is_empty() {
            metadata("  Credits:".into());
            for c in rows(&a["credits"]) {
                let kind = c["type"]
                    .as_str()
                    .map(|t| format!(" [{t}]"))
                    .unwrap_or_default();
                metadata(format!("    {}{kind}", s(&c["name"])));
                for contact in strings(&c["contact"]).into_iter().filter(|c| !c.is_empty()) {
                    metadata(format!("      {contact}"));
                }
            }
        }
        if let Some(body) = a["explanation"].as_str() {
            self.add("  Advisory text:");
            for line in body.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
                let clean = sanitize(&line.replace('\t', "    "));
                if !clean.is_empty() {
                    self.output.push_str("  ");
                }
                self.line(&clean);
            }
        } else {
            self.add("  No advisory text supplied by source.");
        }
        self.severity(a, "  ");
        self.detail(a, "  ", ids, &Value::Null);
        let mut references = IndexMap::<&str, IndexSet<Option<&str>>>::new();
        for r in rows(&a["references"]) {
            references
                .entry(s(&r["type"]))
                .or_default()
                .insert(r["url"].as_str());
        }
        if !references.is_empty() {
            self.add("  References:");
        }
        for (kind, urls) in references {
            self.add(format!("    {kind}:"));
            for url in urls {
                self.add(format!(
                    "      {}",
                    url.filter(|u| !u.is_empty()).unwrap_or("URL unavailable")
                ));
            }
        }
    }
    fn severity(&mut self, v: &Value, indent: &str) {
        for entry in rows(&v["severity"]) {
            let kind = s(&entry["type"]);
            let label = match kind {
                "CVSS_V2" | "CVSS_V3" | "CVSS_V4" => kind.replace("_V", " v"),
                _ => kind.to_string(),
            };
            let score = entry["vector"]
                .as_str()
                .unwrap_or_else(|| s(&entry["value"]));
            let vector = if score.starts_with("CVSS:") {
                " vector"
            } else {
                ""
            };
            let source = entry["source"]
                .as_str()
                .map(|url| format!(" ({url})"))
                .unwrap_or_default();
            self.add(format!("{indent}{label}{vector}: {score}{source}"));
        }
    }
    fn detail(&mut self, d: &Value, indent: &str, ids: &[&str], root: &Value) {
        let aliases: Vec<_> = strings(&d["aliases"])
            .into_iter()
            .filter(|id| !ids.contains(id))
            .collect();
        if !aliases.is_empty() {
            self.add(format!("{indent}Aliases: {}", aliases.join(", ")));
        }
        let published = d["publishedAt"]
            .as_str()
            .filter(|v| root["publishedAt"] != *v);
        if let Some(date) = published {
            self.add(format!("{indent}Published: {date}"));
        }
        if let Some(date) = d["modifiedAt"]
            .as_str()
            .filter(|v| root["modifiedAt"] != *v && Some(*v) != published)
        {
            self.add(format!("{indent}Updated: {date}"));
        }
        let mut previous = None;
        let mut seen = std::collections::HashSet::new();
        for entry in rows(&d["originalAffected"]) {
            if !seen.insert(entry) {
                continue;
            }
            let p = &entry["package"];
            let ranges = rows(&entry["ranges"]);
            if p.is_null() || previous != Some(p) {
                let heading = if !p.is_null() {
                    format!("{}:{}", s(&p["ecosystem"]), s(&p["name"]))
                } else if ranges.iter().any(|r| r["type"] == "GIT") {
                    "Repository evidence".into()
                } else {
                    "Unmapped evidence".into()
                };
                self.add(format!("{indent}Original affected: {heading}"));
                if let Some(purl) = p["purl"].as_str() {
                    self.add(format!("{indent}  Purl: {purl}"));
                }
            }
            previous = Some(p);
            self.severity(entry, &format!("{indent}  "));
            let versions = self.ordered(&entry["versions"]);
            if !versions.is_empty() {
                self.add(format!(
                    "{indent}  Affected versions/tags: {}",
                    versions.join(", ")
                ));
            }
            for range in ranges {
                let mut label = format!("{indent}  {}", s(&range["type"]));
                if let Some(repo) = range["repo"].as_str() {
                    label += &format!(" {repo}");
                }
                let mut events = vec![];
                for event in rows(&range["events"]) {
                    for (key, value) in event.as_object().unwrap() {
                        let field = if key == "lastAffected" {
                            "last affected"
                        } else {
                            key
                        };
                        events.push(format!("{field}: {}", s(value)));
                    }
                }
                if range["type"] == "GIT" {
                    self.add(label);
                    for event in events {
                        self.add(format!("{indent}    {event}"));
                    }
                } else {
                    if !events.is_empty() {
                        label += &format!(": {}", events.join("; "));
                    }
                    self.add(label);
                }
            }
            if ranges.is_empty() && versions.is_empty() {
                self.add(format!("{indent}  Affected versions/ranges: unknown"));
            }
        }
        if let Some(norm) = d.get("normalization") {
            let state = if norm["filtered"] == true {
                "modified"
            } else {
                "unchanged"
            };
            let mods = strings(&norm["modifications"]);
            let changes = if mods.is_empty() {
                String::new()
            } else {
                format!(" ({})", mods.join(", "))
            };
            self.add(format!("{indent}Content normalization: {state}{changes}"));
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn verbose_advisory_orders_numbers_and_keeps_equal_labels_in_source_order() {
        let labels = serde_json::json!([
            "v10",
            "V2",
            "v02",
            "v2",
            "1.0-rc",
            "1.0+build",
            "É10",
            "é2",
            "v100000000000000000000",
            "V99999999999999999999"
        ]);
        let report = serde_json::json!({
            "inputId":"CVE-valid", "status":"success",
            "advisory":{"id":"CVE-valid","originalAffected":[{"versions":labels}]}
        });
        let text = super::render(std::slice::from_ref(&report), true, 200);
        assert!(text.contains("Affected versions/tags: 1.0+build, 1.0-rc, V2, v02, v2, v10, V99999999999999999999, v100000000000000000000, é2, É10"), "{text}");
        assert_eq!(
            report["advisory"]["originalAffected"][0]["versions"],
            labels
        );
    }

    #[test]
    fn narrow_text_keeps_ranges_and_source_locators_whole() {
        let page = serde_json::from_str::<githits_tools::advisory::AdvisoryReport>(include_str!(
            "../../tests/data/advisory.json"
        ))
        .unwrap();
        let lookup = super::super::Lookup {
            source: page.advisory,
            packages: page.affected_packages,
            ..Default::default()
        };
        let report = super::super::report::project("CVE-valid", lookup, false);
        let text = super::render(&[report], false, 40);
        assert!(text.contains("    Affected [MALICIOUS]:\n      >=1.0.0 <2.0.0; 10.0.0"));
        assert!(
            text.contains("Résumé for library with a very long\n  title and a quoted Unicode word")
        );
        assert!(text.contains("  https://example.test/local"));
        assert!(text.lines().all(|l| l.chars().count() <= 40));
    }
}

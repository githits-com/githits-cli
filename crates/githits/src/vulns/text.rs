//! Render the public projection. Never parse ranges or infer a safe release.
mod publications;
use githits_tools::{is_labelled_url, sanitize};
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
            let mut wrapped = false;
            for word in safe.split_whitespace() {
                if !current.trim().is_empty() {
                    let labelled = !wrapped && is_labelled_url(&current, word);
                    if !labelled && current.width() + 1 + word.width() > self.width {
                        self.line(&current);
                        wrapped = true;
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
        let canonical = &r["advisoryResult"]["advisory"];
        let sources = rows(&r["sources"]);
        let numbered = self.verbose || sources.len() != 1 || !equivalent(&sources[0]);
        let mut ids = vec![input, s(&a["id"])];
        ids.push(s(&canonical["id"]));
        ids.extend(strings(&canonical["aliases"]));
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
            if n == 0
                && !canonical.is_null()
                && r["coverage"]["complete"] == true
                && ["live", "local"]
                    .iter()
                    .all(|k| matches!(r["coverage"][k].as_str(), Some("AVAILABLE" | "NOT_FOUND")))
            {
                title += " | no mapped packages";
            } else {
                title += &format!(" | {n} package{}", if n == 1 { "" } else { "s" });
            }
        }
        if r["advisoryResult"]["status"] == "HISTORICAL" {
            title += " [HISTORICAL]";
        }
        let marker = if canonical.is_null() {
            markers(a)
        } else if a["malicious"] == true {
            " [MALICIOUS]".into()
        } else {
            String::new()
        };
        self.add(title + &marker);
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
        if !canonical.is_null() && canonical["id"] != input {
            self.add(format!("Resolved advisory: {}", s(&canonical["id"])));
        } else if canonical.is_null() && !a.is_null() && a["id"] != input {
            self.add(format!("Resolved advisory: {}", s(&a["id"])));
        }
        let mut summary = s(&a["summary"]);
        if let Some(text) = canonical["summary"].as_str() {
            self.add(text);
        } else if !summary.is_empty() {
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
        self.publication_links(r);
        self.diagnostics(r);
        for project in rows(&r["githubProjectRecords"]).iter() {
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
            if !rows(&canonical["publications"]["entries"])
                .iter()
                .any(|p| super::report::is_served(p, a))
            {
                self.add(s(&a["url"]));
            }
            if let Some(date) = a["withdrawnAt"].as_str() {
                self.add(format!(
                    "{}: {date}",
                    if canonical.is_null() {
                        "Withdrawn"
                    } else {
                        "OSV original withdrawn"
                    }
                ));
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
        if self.verbose {
            self.publication_details(r);
        }
        if self.verbose && !a.is_null() {
            self.advisory(a, &ids);
        }
    }

    fn diagnostics(&mut self, r: &Value) {
        let diagnostics = rows(&r["diagnostics"]);
        let resolved = !r["advisoryResult"]["advisory"].is_null()
            && matches!(s(&r["advisoryResult"]["status"]), "FOUND" | "HISTORICAL");
        for d in diagnostics {
            if resolved
                && d["section"] == "ADVISORY"
                && matches!(s(&d["code"]), "NOT_FOUND" | "AMBIGUOUS_VULNERABILITY_ID")
            {
                continue;
            }
            let message = if r["advisoryResult"]["status"] == "NOT_FOUND"
                && d["section"] == "ADVISORY"
                && d["code"] == "NOT_FOUND"
            {
                "No retained publisher record was found for this ID or its recorded aliases."
            } else {
                s(&d["message"])
            };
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
                    && (resolved
                        || r["status"] == "error"
                        || !rows(&r["githubProjectRecords"]).is_empty())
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
                    "complete raw evidence: --verbose --json."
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
                        self.items(
                            "      Raw affected: ",
                            &Value::Array(rows(raw).iter().take(3).cloned().collect()),
                            ";",
                        );
                        if rows(raw).len() > 3 {
                            self.add(format!(
                                "      {} more raw ranges; use --verbose --json.",
                                rows(raw).len() - 3
                            ));
                        }
                    }
                }
                self.detail(d, "      ", &[], &Value::Null);
            }
        }
    }

    fn advisory(&mut self, a: &Value, ids: &[&str]) {
        self.add("");
        self.add(format!("Details: {}", s(&a["id"])));
        let counts: Vec<_> = [
            ("relatedIds", "related IDs"),
            ("upstreamIds", "upstream IDs"),
            ("credits", "credits"),
            ("severity", "severity reports"),
            ("references", "references"),
        ]
        .iter()
        .filter(|(k, _)| rows(&a[k]).len() > 3)
        .map(|(k, label)| format!("3 of {} {label}", rows(&a[k]).len()))
        .collect();
        if !counts.is_empty() {
            self.add(format!(
                "  Source detail preview: {}; use --verbose --json.",
                counts.join("; ")
            ));
        }
        let mut metadata = |text: String| self.prose(&text.replace(['\n', '\r', '\t'], " "), 0);
        for (key, label) in [
            ("relatedIds", "Related IDs"),
            ("upstreamIds", "Upstream IDs"),
        ] {
            if !rows(&a[key]).is_empty() {
                metadata(format!(
                    "  {label}: {}",
                    strings(&a[key])
                        .into_iter()
                        .take(3)
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
        }
        if !rows(&a["credits"]).is_empty() {
            metadata("  Credits:".into());
            for c in rows(&a["credits"]).iter().take(3) {
                let kind = c["type"]
                    .as_str()
                    .map(|t| format!(" [{t}]"))
                    .unwrap_or_default();
                metadata(format!("    {}{kind}", s(&c["name"])));
                for contact in strings(&c["contact"])
                    .into_iter()
                    .filter(|c| !c.is_empty())
                    .take(3)
                {
                    metadata(format!("      {contact}"));
                }
                if rows(&c["contact"]).len() > 3 {
                    metadata(format!(
                        "      {} more contacts; use --verbose --json.",
                        rows(&c["contact"]).len() - 3
                    ));
                }
            }
        }
        if let Some(body) = a["explanation"].as_str() {
            self.add("  Advisory text:");
            self.markdown(body);
        } else {
            self.add("  No advisory text supplied by source.");
        }
        self.severity(a, "  ");
        self.detail(a, "  ", ids, &Value::Null);
        let mut references = IndexMap::<&str, IndexSet<Option<&str>>>::new();
        for r in rows(&a["references"]).iter().take(3) {
            references
                .entry(s(&r["type"]))
                .or_default()
                .insert(r["url"].as_str());
        }
        if !references.is_empty() {
            self.add("  References:");
        }
        for (kind, urls) in references {
            for url in urls {
                self.add(format!(
                    "    {kind}: {}",
                    url.filter(|u| !u.is_empty()).unwrap_or("URL unavailable")
                ));
            }
        }
    }

    fn markdown(&mut self, body: &str) {
        let normalized = body.replace("\r\n", "\n").replace('\r', "\n");
        let shown: String = normalized
            .split('\n')
            .take(12)
            .collect::<Vec<_>>()
            .join("\n")
            .chars()
            .take(800)
            .collect();
        for line in shown.split('\n') {
            let clean = sanitize(&line.replace('\t', "    "));
            if !clean.is_empty() {
                self.output.push_str("  ");
            }
            self.line(&clean);
        }
        if shown.len() < normalized.len() {
            self.add("  Text preview; use --verbose --json for the complete returned text.");
        }
    }
    fn severity(&mut self, v: &Value, indent: &str) {
        for entry in rows(&v["severity"]).iter().take(3) {
            let kind = s(&entry["type"]);
            let label = match kind {
                "CVSS_V2" | "CVSS_V3" | "CVSS_V4" => kind.replace("_V", " v"),
                _ => kind.to_string(),
            };
            let score = entry["vector"]
                .as_str()
                .unwrap_or_else(|| s(&entry["value"]));
            let vector = if entry["vector"].is_string() {
                " vector"
            } else {
                ""
            };
            let source = entry["source"]
                .as_str()
                .map(|s| format!(" ({s})"))
                .unwrap_or_default();
            let provider = entry["provider"]
                .as_str()
                .map(|s| format!(" | provider: {s}"))
                .unwrap_or_default();
            self.add(format!(
                "{indent}{label}{vector}: {score}{provider}{source}"
            ));
        }
        self.preview_more(rows(&v["severity"]).len(), "severity reports", indent);
    }
    fn detail(&mut self, d: &Value, indent: &str, ids: &[&str], root: &Value) {
        let aliases: Vec<_> = strings(&d["aliases"])
            .into_iter()
            .filter(|id| !ids.contains(id))
            .collect();
        if !aliases.is_empty() {
            self.add(format!(
                "{indent}Aliases: {}",
                aliases
                    .iter()
                    .take(3)
                    .copied()
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        self.preview_more(aliases.len(), "aliases", indent);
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
        let originals = rows(&d["originalAffected"]);
        self.preview_more(originals.len(), "original declarations", indent);
        for entry in originals.iter().take(3) {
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
            let shown_versions =
                Value::Array(rows(&entry["versions"]).iter().take(3).cloned().collect());
            let versions = self.ordered(&shown_versions);
            if !versions.is_empty() {
                self.add(format!(
                    "{indent}  Affected versions/tags: {}",
                    versions.join(", ")
                ));
            }
            self.preview_more(
                rows(&entry["versions"]).len(),
                "versions/tags",
                &format!("{indent}  "),
            );
            self.preview_more(ranges.len(), "ranges", &format!("{indent}  "));
            for range in ranges.iter().take(3) {
                let mut label = format!("{indent}  {}", s(&range["type"]));
                if let Some(repo) = range["repo"].as_str() {
                    label += &format!(" {repo}");
                }
                let source_events = rows(&range["events"]);
                if source_events.len() > 10 {
                    self.add(format!(
                        "{label}: {} events omitted as one sequence; use --verbose --json.",
                        source_events.len()
                    ));
                    continue;
                }
                let mut events = vec![];
                for event in source_events {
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
    fn canonical_publication_identity_preserves_attribution_and_prints_osv_detail_once() {
        let publication = serde_json::json!({"sourcePublisher":"OSV", "originalId":"GHSA-fixture", "url":"https://github.com/example/security/advisories/GHSA-fixture", "state":"ACTIVE", "representative":true,
            "detailsRef":"advisory"});
        let mut project = publication.clone();
        project["sourcePublisher"] = serde_json::json!("GITHUB_PROJECT");
        project["representative"] = serde_json::json!(false);
        project.as_object_mut().unwrap().remove("detailsRef");
        project["affected"] = serde_json::json!([{"package":{"ecosystem":"npm","name":"demo"},"vulnerableVersionRange":"project-only-range","patchedVersions":"2"}]);
        project["severity"] = serde_json::json!([]);
        project["references"] = serde_json::json!([]);
        let report = serde_json::json!({"inputId":"GHSA-fixture","status":"success",
            "advisoryResult":{"status":"FOUND","advisory":{"id":"GHSA-fixture","aliases":["CVE-known"],"aliasesTruncated":false,"detailsTruncated":true,"publications":{"entries":[publication,project],"truncated":false}}},
            "advisory":{"id":"GHSA-fixture","url":"https://osv.dev/vulnerability/GHSA-fixture","explanation":"Full source explanation.\n\nLast paragraph.","aliases":["CVE-known"],"publishedAt":"2026-01-01","modifiedAt":"2026-02-01","severity":[{"type":"CVSS_V3","vector":"CVSS:3.1/AV:N"}],"references":[{"type":"WEB","url":"https://example.test/reference"}]}});
        let compact = super::render(std::slice::from_ref(&report), false, 80);
        assert_eq!(
            compact.matches("project-only-range").count(),
            1,
            "{compact}"
        );
        assert!(!compact.contains("https://osv.dev/vulnerability/GHSA-fixture"));
        let text = super::render(&[report], true, 80);
        for unique in [
            "Advisory text:",
            "CVSS:3.1/AV:N",
            "https://example.test/reference",
            "Published: 2026-01-01",
            "Updated: 2026-02-01",
        ] {
            assert_eq!(text.matches(unique).count(), 1, "{unique}: {text}");
        }
        assert!(text.contains("Last paragraph."));
        assert!(!text.contains("Description truncated"));
        assert!(!text.contains("Aliases: CVE-known"));
    }

    #[test]
    fn a_link_stays_beside_its_label_at_any_width() {
        let url = "https://example.test/a/very/long/path/to/the/advisory/record";
        let report = serde_json::json!({"inputId":"CVE-1","status":"success",
            "advisory":{"id":"CVE-1","url":"https://osv.dev/vulnerability/CVE-1","schemaVersion":"1.0",
                "references":[{"type":"WEB","url":url},{"type":"WEB","url":format!("{url}/2")}]},
            "advisoryResult":{"status":"FOUND","advisory":{"id":"CVE-1","aliases":[],"publications":{"truncated":false,
                "entries":[{"sourcePublisher":"GITHUB_PROJECT","originalId":"GHSA-1","url":format!("{url}/3"),"state":"ACTIVE","representative":true}]}}}});
        let text = super::render(&[report], true, 40);
        for line in [
            format!("    WEB: {url}"),
            format!("    WEB: {url}/2"),
            format!("GitHub GHSA-1: {url}/3"),
        ] {
            assert!(text.lines().any(|l| l == line), "{line}: {text}");
        }
    }

    #[test]
    fn a_served_packagist_link_prints_once() {
        const ID: &str = "PKSA-jjqm-t5jj-c2r4";
        const URL: &str = "https://packagist.org/security-advisories/PKSA-jjqm-t5jj-c2r4";
        let publication = |publisher: &str, id: &str, url: &str| serde_json::json!({"sourcePublisher":publisher,"originalId":id,"url":url,"state":"ACTIVE","representative":true});
        let report = |id: &str, url: &str, publication: serde_json::Value| serde_json::json!({"inputId":id,"status":"success","advisory":{"id":id,"url":url,"schemaVersion":"1.0"},"advisoryResult":{"status":"FOUND","advisory":{"id":id,"aliases":[],"publications":{"entries":[publication],"truncated":false}}}});
        let served = report(ID, URL, publication("PACKAGIST", ID, URL));
        for verbose in [false, true] {
            let text = super::render(std::slice::from_ref(&served), verbose, 120);
            assert_eq!(text.matches(URL).count(), 1, "{text}");
            assert!(text.contains(&format!("Packagist: {URL}")), "{text}");
            assert!(!text.contains("OSV"), "{text}");
        }
        // The CVE List uses the ID of the OSV record, which has its own link.
        let cve = "CVE-2026-1";
        let osv = "https://osv.dev/vulnerability/CVE-2026-1";
        let list = publication(
            "CVE_LIST",
            cve,
            "https://www.cve.org/CVERecord?id=CVE-2026-1",
        );
        let text = super::render(&[report(cve, osv, list)], false, 120);
        assert_eq!(text.matches(osv).count(), 1, "{text}");
    }

    #[test]
    fn differing_bounded_description_keeps_its_notice_with_referenced_inventories() {
        let report = serde_json::json!({"inputId":"CVE-fixture","status":"success","advisory":{"id":"CVE-fixture","explanation":"Full source text"},"advisoryResult":{"status":"FOUND","advisory":{"id":"CVE-fixture","explanation":"Different bounded description","detailsTruncated":true,"publications":{"entries":[{"sourcePublisher":"OSV","originalId":"CVE-fixture","url":"https://example.test/osv","representative":true,"detailsRef":"advisory"}]}}}});
        let text = super::render(&[report], true, 120);
        assert!(text.contains("Different bounded description"));
        assert!(text.contains("Description truncated; open OSV CVE-fixture"));
        assert!(text.contains("Full source text"));
    }

    #[test]
    fn active_canonical_header_does_not_inherit_legacy_withdrawal() {
        let report = serde_json::json!({"inputId":"CVE-fixture","status":"success","advisory":{"id":"OSV-fixture","url":"https://osv.dev/vulnerability/OSV-fixture","withdrawnAt":"2026-01-02","malicious":true},"advisoryResult":{"status":"FOUND","advisory":{"id":"CVE-fixture","aliases":[],"publications":{"entries":[],"truncated":false}}}});
        let text = super::render(&[report], false, 80);
        assert!(!text.lines().next().unwrap().contains("WITHDRAWN"));
        assert!(text.lines().next().unwrap().contains("MALICIOUS"));
        assert!(text.contains("OSV original withdrawn: 2026-01-02"));
    }

    #[test]
    fn canonical_miss_text_describes_all_retained_publishers() {
        let report = serde_json::json!({"inputId":"CVE-fixture","status":"error","advisoryResult":{"status":"NOT_FOUND"},"diagnostics":[{"code":"NOT_FOUND","section":"ADVISORY","message":"No OSV original.","hint":"No retained publisher record was found for this ID or its recorded aliases."}]});
        let text = super::render(&[report], false, 80);
        assert_eq!(text.matches("No retained publisher record").count(), 1);
        assert!(!text.contains("No OSV"));
    }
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
        assert!(
            text.contains("Affected versions/tags: V2, v02, v10"),
            "{text}"
        );
        assert!(text.contains("7 more versions/tags; use --verbose --json"));
        assert_eq!(
            report["advisory"]["originalAffected"][0]["versions"],
            labels
        );
    }

    #[test]
    fn legacy_source_inventories_are_previews_without_mutating_json() {
        let values = |key: &str| {
            (0..8)
                .map(|i| serde_json::json!({key: format!("marker-{i}"), "type":"WEB"}))
                .collect::<Vec<_>>()
        };
        let mut report = serde_json::json!({"inputId":"CVE-fixture","status":"success","advisory":{"id":"CVE-fixture","references":values("url"),"severity":values("value"),"credits":values("name")}});
        report["advisory"]["credits"][0]["contact"] =
            serde_json::json!(["contact-0", "contact-1", "contact-2", "contact-3"]);
        report["advisory"]["aliases"] =
            serde_json::json!(["alias-0", "alias-1", "alias-2", "alias-3"]);
        report["advisory"]["originalAffected"] = serde_json::json!([{"severity":[{"type":"CVSS_V3","vector":"nested-0"},{"type":"CVSS_V3","vector":"nested-1"},{"type":"CVSS_V3","vector":"nested-2"},{"type":"CVSS_V3","vector":"nested-3"}]}]);
        let text = super::render(std::slice::from_ref(&report), true, 120);
        assert_eq!(text.matches("marker-2").count(), 3, "{text}");
        assert!(!text.contains("marker-3"));
        assert!(text.contains("3 of 8 references"));
        for label in ["contacts", "aliases", "severity reports"] {
            assert!(
                text.contains(&format!("1 more {label}; use --verbose --json")),
                "{text}"
            );
        }
        assert_eq!(
            report["advisory"]["credits"][0]["contact"]
                .as_array()
                .unwrap()
                .len(),
            4
        );
        for key in ["references", "severity", "credits"] {
            assert_eq!(report["advisory"][key].as_array().unwrap().len(), 8);
        }
    }

    #[test]
    fn event_sequences_stay_whole_in_both_source_previews() {
        for count in [4, 11] {
            let events: Vec<_> = (0..count).map(|i| serde_json::json!({if i % 2 == 0 {"introduced"} else {"fixed"}:format!("sequence-{i}")})).collect();
            let changes: Vec<_> = (0..count)
                .map(|i| serde_json::json!({"at":format!("change-{i}"),"status":"affected"}))
                .collect();
            let affected = serde_json::json!([{"versionRules":[{"changes":changes}],"ranges":[{"type":"GIT","repo":"https://example.test/repo","events":events}]}]);
            let report = serde_json::json!({"inputId":"CVE-fixture","status":"success","advisory":{"id":"CVE-fixture","originalAffected":affected},"advisoryResult":{"status":"FOUND","advisory":{"id":"CVE-fixture","publications":{"entries":[{"sourcePublisher":"CVE_LIST","originalId":"CVE-fixture","state":"ACTIVE","affected":affected}]}}}});
            let text = super::render(std::slice::from_ref(&report), true, 120);
            if count == 4 {
                assert_eq!(text.matches("fixed: sequence-3").count(), 2, "{text}");
                assert!(text.contains("At change-3: affected"));
            } else {
                assert_eq!(
                    text.matches("11 events omitted as one sequence").count(),
                    2,
                    "{text}"
                );
                assert!(!text.contains("sequence-0"));
                assert!(text.contains("11 changes omitted as one sequence"));
                assert!(!text.contains("At change-0"));
            }
            assert_eq!(
                report["advisory"]["originalAffected"][0]["ranges"][0]["events"]
                    .as_array()
                    .unwrap()
                    .len(),
                count
            );
        }
    }

    #[test]
    fn unavailable_package_source_does_not_claim_empty_mapping() {
        let report = serde_json::json!({"inputId":"CVE-fixture","status":"partial","coverage":{"returned":0,"complete":true,"live":"NOT_FOUND","local":"UNAVAILABLE"},"advisoryResult":{"status":"FOUND","advisory":{"id":"CVE-fixture","publications":{"entries":[]}}}});
        let text = super::render(&[report], false, 80);
        assert!(text.contains("0 packages"));
        assert!(!text.contains("no mapped packages"));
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

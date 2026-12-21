//! Text for package-scoped original statements; JSON retains every raw nullable field.
use super::{Text, rows, s};
use serde_json::Value;

const PREVIEW: usize = 3;

fn compact_claim(affected: &Value) -> String {
    if affected.is_null() {
        return "claim detail unavailable".into();
    }
    let rules = rows(&affected["versionRules"]);
    let Some(rule) = rules
        .iter()
        .find(|r| r["status"] == "affected")
        .or(rules.first())
    else {
        return "no version rules reported".into();
    };

    let mut bounds = Vec::new();
    if let Some(version) = rule["version"].as_str() {
        bounds.push(
            if rule["lessThan"].is_string() || rule["lessThanOrEqual"].is_string() {
                format!(">={version}")
            } else {
                version.to_owned()
            },
        );
    }
    if let Some(upper) = rule["lessThan"].as_str() {
        bounds.push(format!("<{upper}"));
    }
    if let Some(upper) = rule["lessThanOrEqual"].as_str() {
        bounds.push(format!("<={upper}"));
    }

    let changes = !rows(&rule["changes"]).is_empty();
    let mut details = Vec::new();
    if changes {
        details.push("status changes".to_owned());
    }
    if rules.len() > 1 {
        details.push(format!(
            "+{} {}",
            rules.len() - 1,
            if rules.len() == 2 { "rule" } else { "rules" }
        ));
    }
    let suffix = if details.is_empty() {
        String::new()
    } else {
        format!(" ({}, see --verbose)", details.join(", "))
    };
    let span = if bounds.is_empty() {
        "version unspecified".into()
    } else {
        bounds.join(" ")
    };
    let status = rule["status"].as_str().unwrap_or("status unspecified");
    let initial = if changes { "initially " } else { "" };
    format!("{initial}{status} {span}{suffix}")
}

impl Text {
    pub(super) fn publisher_claims(&mut self, p: &Value, report: &Value) {
        let claims = &p["publisherClaims"];
        let entries = rows(&claims["entries"]);
        let advisory = &report["advisoryResult"]["advisory"];
        let bound = if self.verbose { usize::MAX } else { PREVIEW };
        for claim in entries.iter().take(bound) {
            let publisher = super::publications::publisher(claim);
            let linked = rows(&advisory["publications"]["entries"]).iter().any(|p| {
                ["originalId", "sourcePublisher", "url"]
                    .iter()
                    .all(|k| p[k] == claim[k])
            });
            if !self.verbose {
                let original = if linked && advisory["id"] == claim["originalId"] {
                    String::new()
                } else {
                    format!(" {}", s(&claim["originalId"]))
                };
                self.add(format!(
                    "    {publisher}{original}: {}",
                    compact_claim(&claim["affected"])
                ));
                if !linked {
                    self.add(format!("      {}", s(&claim["url"])));
                }
                continue;
            }
            self.add(format!(
                "    Publisher claim: {publisher} {}",
                s(&claim["originalId"])
            ));
            if !linked {
                self.add(format!("      {}", s(&claim["url"])));
            }
            let a = &claim["affected"];
            if a.is_null() {
                self.add("      Original detail unavailable.");
                continue;
            }
            for (key, label) in [("provider", "Provider"), ("packageName", "Package name")] {
                if let Some(value) = a[key].as_str().filter(|v| !v.is_empty()) {
                    self.add(format!("      {label}: {value}"));
                }
            }
            let name = p["target"]
                .as_str()
                .and_then(|v| v.split_once(':').map(|(_, n)| n))
                .or(p["name"].as_str());
            if let Some(product) = a["product"]
                .as_str()
                .filter(|v| !v.is_empty() && Some(*v) != name)
            {
                self.add(format!("      Product: {product}"));
            }
            if let Some(value) = a["defaultStatus"].as_str() {
                self.add(format!("      Default status: {value}"));
            }
            let rules = rows(&a["versionRules"]);
            for rule in rules {
                let mut parts = Vec::new();
                if let Some(value) = rule["version"].as_str() {
                    parts.push(
                        if rule["lessThan"].is_string() || rule["lessThanOrEqual"].is_string() {
                            format!("from {value} (inclusive)")
                        } else {
                            format!("version {value}")
                        },
                    );
                }
                if let Some(value) = rule["lessThan"].as_str() {
                    parts.push(format!("before {value} (exclusive)"));
                }
                if let Some(value) = rule["lessThanOrEqual"].as_str() {
                    parts.push(format!("through {value} (inclusive)"));
                }
                let scheme = rule["versionType"]
                    .as_str()
                    .map(|v| format!(" | scheme: {v}"))
                    .unwrap_or_default();
                self.add(format!(
                    "      {}: {}{scheme}",
                    rule["status"].as_str().unwrap_or("Status unspecified"),
                    if parts.is_empty() {
                        "version unspecified".into()
                    } else {
                        parts.join("; ")
                    }
                ));
                for change in rows(&rule["changes"]) {
                    self.add(format!(
                        "        At {}: {}",
                        change["at"].as_str().unwrap_or("unknown version"),
                        change["status"].as_str().unwrap_or("unknown status")
                    ));
                }
            }
            if rules.is_empty() {
                self.add("      No version rules reported.");
            }
        }
        if !self.verbose && entries.len() > PREVIEW {
            self.add(format!(
                "    {} more publisher claims; use --verbose.",
                entries.len() - PREVIEW
            ));
        }
        if claims["truncated"] == true {
            self.add("    Source response omitted publisher claims or original details.");
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn compact_claims_are_bounded_and_verbose_keeps_rules_and_whole_changes() {
        use serde_json::json;
        let changes: Vec<_> = (0..11)
            .map(|i| json!({"at":format!("change-{i}"),"status":"affected"}))
            .collect();
        let mut rules = vec![
            json!({"version":"earlier","versionType":"custom","status":"unaffected","lessThanOrEqual":"limit","changes":[]}),
        ];
        rules.extend((0..5).map(|i| json!({"version":format!("tail-{i}"),"versionType":"custom","status":"affected","lessThanOrEqual":"limit","changes":changes})));
        let entries: Vec<_> = (0..5).map(|i| json!({"originalId":format!("claim-{i}"),"sourcePublisher":"CVE_LIST","url":"https://example.test/claim","affected":{"provider":null,"packageName":null,"product":null,"defaultStatus":null,"versionRules":rules}})).collect();
        let report = json!({"inputId":"CVE-fixture","status":"success","packages":[{"target":"npm:demo","evidence":[],"publisherClaims":{"entries":entries,"truncated":true}}]});
        let compact = super::super::render(std::slice::from_ref(&report), false, 80);
        assert!(!compact.contains("claim-4"));
        assert!(!compact.contains("tail-4"));
        assert!(!compact.contains("earlier"));
        let flat = compact.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(flat.contains("CVE List claim-0: initially affected >=tail-0 <=limit (status changes, +5 rules, see --verbose)"));
        assert!(!compact.contains("At change-0"));
        let verbose = super::super::render(std::slice::from_ref(&report), true, 80);
        assert!(verbose.contains("claim-4"));
        assert!(verbose.contains("tail-4"));
        assert!(verbose.contains("At change-10: affected"));
        assert_eq!(report["packages"][0]["publisherClaims"]["entries"][0]["affected"]["versionRules"][1]["changes"].as_array().unwrap().len(), 11);
    }
}

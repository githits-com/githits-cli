//! Classify only the status of the canonical hosted connection. Never display probe data.
use crate::auth::DEFAULT_MCP_URL;
use regex::Regex;
use serde_json::Value;
use std::borrow::Cow;
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Status {
    Authenticated,
    Required,
    Unknown,
}
use Status::*;

pub(super) fn plain(text: &str) -> Cow<'_, str> {
    static ESCAPES: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:\x1b\]|\x{9d})[^\x07\x1b\x{9c}]*(?:\x07|\x1b\\|\x{9c})|(?:\x1b\[|\x{9b})[0-?]*[ -/]*[@-~]").unwrap()
    });
    ESCAPES.replace_all(text, "")
}

pub(super) fn codex(text: &str) -> Status {
    let Ok(Value::Array(rows)) = serde_json::from_str(text) else {
        return Unknown;
    };
    let mut matching = rows.iter().filter(|row| row["name"] == "githits");
    let Some(row) = matching.next() else {
        return Unknown;
    };
    if matching.next().is_some()
        || row["enabled"] != true
        || row["transport"]["type"] != "streamable_http"
        || row["transport"]["url"] != DEFAULT_MCP_URL
    {
        return Unknown;
    }
    match row["auth_status"].as_str() {
        Some("o_auth" | "bearer_token") => Authenticated,
        Some("not_logged_in") => Required,
        _ => Unknown,
    }
}

pub(super) fn claude(text: &str) -> Status {
    static HEADER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_.-]+:$").unwrap());
    static USER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^User config(?:\s+\([^\r\n]*\))?$").unwrap());
    let mut lines = text.lines().map(str::trim);
    if !lines.any(|l| l == "githits:") || lines.clone().any(|l| l == "githits:") {
        return Unknown;
    }
    let block = lines.take_while(|line| !HEADER.is_match(line));
    let field = |key| {
        let mut values = block
            .clone()
            .filter_map(|line| line.split_once(':'))
            .filter(|(name, _)| *name == key)
            .map(|(_, value)| value.trim());
        let first = values.next()?;
        values.next().is_none().then_some(first)
    };
    if !field("Scope").is_some_and(|s| USER.is_match(s))
        || field("Type") != Some("http")
        || field("URL") != Some(DEFAULT_MCP_URL)
    {
        return Unknown;
    }
    let status = field("Status").unwrap_or_default();
    if status
        .strip_prefix(['✓', '✔'])
        .unwrap_or(status)
        .trim_start()
        == "Connected"
    {
        Authenticated
    } else if status
        .strip_prefix(['!', '✘', '✗', '⚠'])
        .unwrap_or(status)
        .trim_start()
        == "Needs authentication"
    {
        Required
    } else {
        Unknown
    }
}

pub(super) fn named(text: &str) -> Status {
    static ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^[\s│┌└├─●✓✗⚠]*GitHits\s+(authenticated|not authenticated|expired)\s*$")
            .unwrap()
    });
    let mut lines = text.lines();
    while let Some(line) = lines.next() {
        if let Some(row) = ROW.captures(line) {
            let url = lines
                .clone()
                .find(|line| !line.trim().is_empty())
                .unwrap_or_default()
                .trim_start_matches(|c: char| c.is_whitespace() || "│┌└├─".contains(c))
                .trim_end();
            return if url != DEFAULT_MCP_URL || lines.any(|l| ROW.is_match(l)) {
                Unknown
            } else if &row[1] == "authenticated" {
                Authenticated
            } else {
                Required
            };
        }
    }
    Unknown
}

#[test]
fn matches_typescript_status_cases() {
    let cases: Vec<[String; 3]> = serde_json::from_str(include_str!("status-cases.json")).unwrap();
    for [family, input, expected] in cases {
        let parser = match family.as_str() {
            "codex" => codex,
            "claude" => claude,
            "named" => named,
            _ => panic!("unknown fixture family"),
        };
        let status = parser(&plain(&input));
        assert_eq!(format!("{status:?}").to_lowercase(), expected, "{family}");
    }
}

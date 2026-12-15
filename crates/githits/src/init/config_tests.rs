use super::status::Check::*;
use super::*;
use serde_json::json;

fn check(id: &str, profile: Profile, text: &str) -> status::Check {
    let catalog = Catalog::load();
    let paths = Paths {
        home: Path::new("home"),
        cwd: Path::new("project"),
        variable: &|_| None,
    };
    let route = catalog
        .route(&catalog.hosts[id], &paths, Scope::User, profile)
        .unwrap();
    config::classify(id, &route, text)
}

#[test]
fn jsonc_accepts_comments_trailing_commas_and_bom_but_not_json5() {
    for text in [
        "\u{feff}{// config\n\"mcpServers\":{\"GitHits\":{\"url\":\"https://mcp.githits.com\",},},}",
        r#"{/* config */"mcpServers":{"GitHits":{"url":"https://mcp.githits.com"}}}"#,
    ] {
        assert_eq!(check("cursor", Profile::Remote, text), Configured);
    }
    for text in [
        "{",
        "[]",
        "null",
        "// comment only",
        "{'x':1}",
        "{x:1}",
        r#"{"x":0xFF}"#,
        r#"{"x":1 "y":2}"#,
        r#"{"mcpServers":[]}"#,
    ] {
        assert_eq!(
            check("cursor", Profile::Remote, text),
            ProbeFailed,
            "{text}"
        );
    }
    for text in ["", "  ", "{}"] {
        assert_eq!(check("cursor", Profile::Remote, text), NotConfigured);
    }
}

#[test]
fn local_invocations_accept_package_case_and_host_extras_only() {
    let args = json!(["-y", "GitHits@LATEST", "mcp", "start"]);
    for entry in [
        json!({"command":"npx","args":args,"env":{}}),
        json!({"command":["npx","-y","GitHits@LATEST","mcp","start"]}),
        json!({"command":{"path":"npx","args":args}}),
    ] {
        let doc = |value| json!({"mcpServers":{"GitHits":value}}).to_string();
        assert_eq!(
            check("windsurf", Profile::Local, &doc(entry.clone())),
            Configured
        );
        for (key, value, status) in [
            ("type", json!("streamableHttp"), NonCanonical),
            ("httpUrl", json!("https://example.test"), NonCanonical),
            ("command", json!("other"), NonCanonical),
            ("disabled", json!(true), Disabled),
            ("enabled", json!(false), Disabled),
            ("enabled", json!("false"), ProbeFailed),
            ("args", json!([null]), ProbeFailed),
            ("command", json!({"path":false}), ProbeFailed),
        ] {
            let mut changed = entry.clone();
            changed[key] = value;
            assert_eq!(
                check("windsurf", Profile::Local, &doc(changed)),
                status,
                "{key}"
            );
        }
    }
}

#[test]
fn hosted_entries_reject_competing_settings_and_duplicate_names() {
    for extra in [
        json!({"command":"npx"}),
        json!({"command":{"path":"npx","args":[]}}),
        json!({"args":["start"]}),
        json!({"serverUrl":"https://example.test"}),
        json!({"type":"http"}),
    ] {
        let mut entry = Shape::Url.entry();
        entry
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let doc = json!({"mcpServers":{"GitHits":entry}});
        assert_eq!(
            check("cursor", Profile::Local, &doc.to_string()),
            NonCanonical
        );
    }
    let entry = Shape::Url.entry();
    for servers in [
        json!({"githits":entry}),
        json!({"githits":entry,"GitHits":entry}),
    ] {
        assert_eq!(
            check(
                "cursor",
                Profile::Remote,
                &json!({"mcpServers":servers}).to_string()
            ),
            NonCanonical
        );
    }
    for shape in [Shape::Http, Shape::HttpUrl] {
        let doc = json!({"mcpServers":{"githits":shape.entry()}});
        assert_eq!(
            check("gemini-cli", Profile::Remote, &doc.to_string()),
            Configured
        );
    }
}

#[test]
fn parses_non_json_formats_and_preserves_distinct_failure_states() {
    for (id, text, status) in [
        (
            "hermes-agent",
            "mcp_servers: {GitHits: {enabled: no}}",
            ProbeFailed,
        ),
        (
            "hermes-agent",
            "mcp_servers: {GitHits: {disabled: yes}}",
            ProbeFailed,
        ),
        (
            "hermes-agent",
            "base: &base {url: https://mcp.githits.com, auth: oauth}\nmcp_servers: {GitHits: {<<: *base}}",
            NonCanonical,
        ),
        ("hermes-agent", "# comment\n", NotConfigured),
        ("hermes-agent", "null", NotConfigured),
        ("hermes-agent", "mcp_servers: [", ProbeFailed),
        (
            "hermes-agent",
            "mcp_servers:\n  GitHits:\n    enabled: false",
            Disabled,
        ),
        (
            "hermes-agent",
            "mcp_servers:\n  GitHits:\n    url: https://mcp.githits.com\n    auth: oauth\n",
            Configured,
        ),
        (
            "codex-cli",
            "[mcp_servers.githits]\nurl = 'https://mcp.githits.com' # x",
            Configured,
        ),
        (
            "codex-cli",
            "[mcp_servers.githits]\nenabled = false",
            Disabled,
        ),
        ("codex-cli", "[mcp_servers", ProbeFailed),
    ] {
        assert_eq!(check(id, Profile::Remote, text), status, "{id} {text}");
    }
}

#[test]
fn only_single_exact_hosted_values_qualify_for_key_repair() {
    use config::Inspection::{Alias, Status};
    let catalog = Catalog::load();
    let paths = Paths {
        home: Path::new("home"),
        cwd: Path::new("project"),
        variable: &|_| None,
    };
    for (id, host) in &catalog.hosts {
        for scope in [Scope::User, Scope::Project] {
            let Some(route) = catalog.route(host, &paths, scope, Profile::Remote) else {
                continue;
            };
            if route.method == Method::Cli || route.directory_url.is_some() {
                continue;
            }
            let alias = route.server_name.to_uppercase();
            let entry = route.shape.entry();
            let inspect = |servers| {
                let root = json!({(route.key):servers});
                let text = match route.format {
                    ConfigFormat::Toml => toml::to_string(&root).unwrap(),
                    _ => root.to_string(),
                };
                config::inspect(false, &route, &text, Some(config::Selection::Migrate)).unwrap()
            };
            assert_eq!(
                inspect(json!({(alias.clone()):entry})),
                Alias {
                    key: alias.clone(),
                    exact_hosted: true
                },
                "{id}"
            );
            assert_eq!(
                inspect(json!({(alias.clone()):entry, (route.server_name):entry})),
                Status(NonCanonical),
                "{id}"
            );
            let mut custom = entry;
            custom["headers"] = json!({});
            assert_eq!(
                inspect(json!({(alias.clone()):custom})),
                Alias {
                    key: alias.clone(),
                    exact_hosted: false
                },
                "{id}"
            );
            custom["disabled"] = json!(true);
            assert_eq!(inspect(json!({(alias):custom})), Status(Disabled), "{id}");
        }
    }
}

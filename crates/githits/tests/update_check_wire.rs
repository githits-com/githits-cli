use serde_json::json;
use std::fs;
use std::process::Command;

mod support;

#[test]
fn cached_required_update_runs_before_cli_parsing_and_mcp_startup() {
    let root = tempfile::tempdir().unwrap();
    let config_dir = root.path().join("githits");
    fs::create_dir(&config_dir).unwrap();
    let preview = option_env!("GITHITS_NATIVE_PREVIEW_VERSION");
    let version = preview.unwrap_or(env!("CARGO_PKG_VERSION"));
    fs::write(
        config_dir.join("update-check.json"),
        json!({
            "checkedAt": "2026-04-28T12:00:00.000Z",
            "latestVersion": "999.0.0",
            "currentVersionStatus": {
                "version": version,
                "checkedAt": "2026-04-28T12:00:00.000Z",
                "deprecatedReason": "Fixture deprecation"
            }
        })
        .to_string(),
    )
    .unwrap();

    let binary = support::preview_test_binary();
    let run = |args: &[&str]| {
        Command::new(&binary)
            .args(args)
            .env_clear()
            .env("XDG_CONFIG_HOME", root.path())
            .env("GITHITS_AUTH_STORAGE", "file")
            .env("CI", "1")
            .env("GITHITS_DISABLE_UPDATE_CHECK", "1")
            .env("npm_config_user_agent", "bun/1.0")
            .output()
            .unwrap()
    };
    if preview.is_some() {
        let output = run(&["doctor", "--json"]);
        assert!(output.status.success());
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(report["version"], version);
        return;
    }
    let json = run(&["unknown-command", "--json"]);
    assert_eq!(json.status.code(), Some(1));
    assert!(json.stdout.is_empty());
    assert_eq!(
        String::from_utf8(json.stderr).unwrap(),
        format!(
            concat!(
                "{{\"error\":\"Update required: Fixture deprecation\",\"code\":\"UPDATE_REQUIRED\",\"retryable\":false,",
                "\"details\":{{\"currentVersion\":\"{}\",\"latestKnownVersion\":\"999.0.0\",",
                "\"updateCommand\":\"bun add -g githits@latest\",\"reason\":\"Fixture deprecation\"}}}}\n"
            ),
            version
        )
    );
    let mcp = run(&["mcp", "start"]);
    assert_eq!(mcp.status.code(), Some(1));
    assert!(mcp.stdout.is_empty());
    assert_eq!(
        String::from_utf8(mcp.stderr).unwrap(),
        format!(
            "Update required: Fixture deprecation\n\nInstalled githits {version} is no longer supported.\nLatest known version: 999.0.0\nUpdate with:\n  bun add -g githits@latest\n"
        )
    );

    let plain = run(&["--no-color", "help", "search"]);
    assert!(plain.status.success());
    assert!(plain.stderr.is_empty());
    let help = run(&["pkg", "--help"]);
    assert!(help.status.success());
    assert!(help.stderr.is_empty());
    let version_output = run(&["--version"]);
    assert!(version_output.status.success());
    assert!(version_output.stderr.is_empty());
}

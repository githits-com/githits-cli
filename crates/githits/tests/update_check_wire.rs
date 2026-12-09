use serde_json::{Value, json};
use std::fs;
use std::process::Command;

#[test]
fn cached_required_update_runs_before_cli_parsing_and_mcp_startup() {
    let root = tempfile::tempdir().unwrap();
    let config_dir = root.path().join("githits");
    fs::create_dir(&config_dir).unwrap();
    let version = env!("CARGO_PKG_VERSION");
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

    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_githits"))
            .args(args)
            .env_clear()
            .env("XDG_CONFIG_HOME", root.path())
            .env("CI", "1")
            .env("GITHITS_DISABLE_UPDATE_CHECK", "1")
            .env("npm_config_user_agent", "bun/1.0")
            .output()
            .unwrap()
    };
    let json = run(&["unknown-command", "--json"]);
    assert_eq!(json.status.code(), Some(1));
    assert!(json.stdout.is_empty());
    assert_eq!(
        serde_json::from_slice::<Value>(&json.stderr).unwrap(),
        json!({
            "error":"Update required: Fixture deprecation",
            "code":"UPDATE_REQUIRED",
            "retryable":false,
            "details":{
                "currentVersion": version,
                "latestKnownVersion":"999.0.0",
                "reason":"Fixture deprecation",
                "updateCommand":"bun add -g githits@latest"
            }
        })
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

    let help = run(&["pkg", "--help"]);
    assert!(help.status.success());
    assert!(help.stderr.is_empty());
    let version_output = run(&["--version"]);
    assert!(version_output.status.success());
    assert!(version_output.stderr.is_empty());
}

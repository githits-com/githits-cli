use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::process::Command;

const SENTINEL: &str = "synthetic-doctor-wire-marker";
const DEV: &str = "https://mcp-dev.githits.com";
const TIME: &str = "2026-01-02T03:04:05.000Z";
const NEWER: &str = "2026-01-03T03:04:05.0123+01:00";

fn command(home: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_githits"));
    command
        .env_clear()
        .env("HOME", home)
        .env("USERPROFILE", home)
        .env(
            if cfg!(windows) {
                "APPDATA"
            } else {
                "XDG_CONFIG_HOME"
            },
            home,
        )
        .env("npm_lifecycle_event", "npx")
        .env("NO_COLOR", "1")
        .arg("doctor");
    command
}

fn output(command: &mut Command) -> String {
    let output = command.output().unwrap();
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let output = String::from_utf8(output.stdout).unwrap();
    assert!(!output.contains(SENTINEL));
    output
}

fn write_json(path: &Path, contents: Value) {
    fs::write(path, contents.to_string()).unwrap();
}

#[cfg(unix)]
#[test]
fn doctor_checks_token_presence_without_decoding_the_override() {
    use std::os::unix::ffi::OsStrExt;
    let home = tempfile::tempdir().unwrap();
    for (bytes, present) in [(b"".as_slice(), false), (b" ", true), (b"\xff", true)] {
        let mut cli = command(home.path());
        cli.env("GITHITS_API_TOKEN", std::ffi::OsStr::from_bytes(bytes));
        let report: Value = serde_json::from_str(&output(cli.arg("--json"))).unwrap();
        assert_eq!(
            report["environment"]["envApiToken"]["status"] == "present",
            present
        );
    }
}

#[cfg(unix)]
#[test]
fn doctor_reports_non_unicode_accounts_override_as_invalid() {
    use std::os::unix::ffi::OsStrExt;
    let home = tempfile::tempdir().unwrap();
    let mut cli = command(home.path());
    cli.env(
        "GITHITS_ACCOUNTS_URL",
        std::ffi::OsStr::from_bytes(b"http://localhost/\xff"),
    );
    let report: Value = serde_json::from_str(&output(cli.arg("--json"))).unwrap();
    let probe = &report["services"]["accountsUrl"];
    assert_eq!(probe["source"], "env");
    assert!(probe.get("value").is_none());
    assert!(
        probe["error"]["message"]
            .as_str()
            .unwrap()
            .starts_with("Invalid GITHITS_ACCOUNTS_URL:")
    );
}

#[test]
fn doctor_names_the_selected_native_api_default() {
    let home = tempfile::tempdir().unwrap();
    for (preset, label, api) in [
        ("prod", "production", "https://api.githits.dev"),
        ("dev", "development", "https://api-dev.githits.dev"),
    ] {
        let mut cli = command(home.path());
        cli.env("GITHITS_ENV", preset);
        assert!(output(&mut cli).contains(&format!("API URL: default {label}: {api}")));
        let report: Value = serde_json::from_str(&output(cli.arg("--json"))).unwrap();
        assert_eq!(
            report["services"]["apiUrl"],
            json!({"source":"default","value":api,"environment":preset})
        );
    }
}

#[test]
fn doctor_reports_an_invalid_environment_and_keeps_local_probes_available() {
    let home = tempfile::tempdir().unwrap();
    let mut cli = command(home.path());
    cli.env("GITHITS_ENV", "staging")
        .env("GITHITS_AUTH_STORAGE", "file")
        .env(
            "HTTPS_PROXY",
            format!("https://proxy:{SENTINEL}@proxy.example.test"),
        );
    let text = output(&mut cli);
    assert!(text.contains("GITHITS_ENV: invalid:"));
    assert!(text.contains("HTTPS_PROXY: set"));
    assert!(text.contains("\nAuth:\n"));
    let report: Value = serde_json::from_str(&output(cli.arg("--json"))).unwrap();
    assert_eq!(
        report["environment"]["backendEnvironment"]["status"],
        "invalid"
    );
    assert_eq!(report["environment"]["httpsProxy"]["value"], "set");
    assert_eq!(report["auth"]["storageMode"]["value"], "file");
}

#[test]
fn doctor_reports_native_ca_overrides_without_exposing_paths() {
    let home = tempfile::tempdir().unwrap();
    let mut cli = command(home.path());
    cli.env("SSL_CERT_FILE", SENTINEL);
    let text = output(&mut cli);
    assert!(text.lines().any(|line| line == "  SSL_CERT_FILE: set"));
    assert!(
        text.lines()
            .any(|line| line == "  SSL_CERT_DIR: unset/missing")
    );
    cli.env("SSL_CERT_DIR", SENTINEL);
    let report: Value = serde_json::from_str(&output(cli.arg("--json"))).unwrap();
    assert_eq!(report["environment"]["sslCertFile"]["value"], "set");
    assert_eq!(report["environment"]["sslCertDir"]["value"], "set");
}

#[test]
fn doctor_distinguishes_empty_ca_directory_lists_from_an_empty_ca_file() {
    let home = tempfile::tempdir().unwrap();
    let empty_list = std::env::join_paths(["", ""]).unwrap();
    for directories in [std::ffi::OsStr::new(""), &empty_list] {
        let mut cli = command(home.path());
        cli.env("SSL_CERT_FILE", "")
            .env("SSL_CERT_DIR", directories);
        let text = output(&mut cli);
        assert!(text.lines().any(|line| line == "  SSL_CERT_FILE: set"));
        assert!(text.lines().any(|line| line == "  SSL_CERT_DIR: ignored"));
        let report: Value = serde_json::from_str(&output(cli.arg("--json"))).unwrap();
        assert_eq!(report["environment"]["sslCertFile"]["value"], "set");
        assert_eq!(
            report["environment"]["sslCertDir"],
            json!({"status":"ignored","source":"env"})
        );
    }
}

#[test]
fn doctor_uses_the_home_config_for_blank_overrides() {
    let home = tempfile::tempdir().unwrap();
    let (key, field, fallback) = if cfg!(windows) {
        ("APPDATA", "appData", "AppData/Roaming")
    } else {
        ("XDG_CONFIG_HOME", "xdgConfigHome", ".config")
    };
    let config_dir = home.path().join(fallback).join("githits");
    fs::create_dir_all(&config_dir).unwrap();
    fs::write(config_dir.join("config.toml"), "[auth]\nstorage = \"file\"").unwrap();
    for value in ["", "   ", "\t", "\u{feff}", "\u{a0}\u{3000}"] {
        let mut cli = command(home.path());
        cli.current_dir(home.path()).env(key, value).arg("--json");
        let report: Value = serde_json::from_str(&output(&mut cli)).unwrap();
        assert_eq!(report["environment"][field]["status"], "missing");
        assert_eq!(report["config"]["configFile"]["status"], "present");
    }
    // JavaScript treats NEXT LINE as a nonblank character.
    for value in ["\u{85}", "config "] {
        let mut cli = command(home.path());
        cli.current_dir(home.path()).env(key, value).arg("--json");
        let report: Value = serde_json::from_str(&output(&mut cli)).unwrap();
        assert_eq!(report["environment"][field]["status"], "present");
        assert_eq!(
            Path::new(report["config"]["appConfigDir"].as_str().unwrap()),
            Path::new(value).join("githits")
        );
    }
}

#[test]
fn doctor_preserves_a_read_only_report_and_redacts_all_auth_and_url_inputs() {
    let home = tempfile::tempdir().unwrap();
    let config_dir = home.path().join("githits");
    let active = config_dir.join("auth");
    fs::create_dir_all(&active).unwrap();
    fs::write(config_dir.join("config.toml"), "[auth]\nstorage = \"file\"").unwrap();
    fs::write(
        active.join("auth.json"),
        format!("{{\"secret\":{SENTINEL}}}"),
    )
    .unwrap();
    write_json(
        &active.join("client.json"),
        json!({"version":1,"clients":SENTINEL}),
    );
    write_json(
        &active.join("metadata.json"),
        json!({"version":1,"sessions":{DEV: {
            "createdAt": TIME, "expiresAt": null, "updatedAt": NEWER, "clientSecret": SENTINEL,
        }}}),
    );
    write_json(
        &active.join("diagnostics.json"),
        json!({"version":1,"events":{DEV: {
            "reason":"terminal_invalid_client", "at":TIME, "secret":SENTINEL,
        }}}),
    );
    let files = [
        active.join("auth.json"),
        active.join("client.json"),
        active.join("metadata.json"),
        active.join("diagnostics.json"),
        config_dir.join("config.toml"),
    ];
    let before = files.each_ref().map(|path| fs::read(path).unwrap());
    let mut cli = command(home.path());
    cli.env("GITHITS_ENV", "dev")
        .env("GITHITS_API_TOKEN", SENTINEL)
        .env(
            "HTTPS_PROXY",
            format!("https://proxy:{SENTINEL}@proxy.example.test"),
        )
        .env(
            "GITHITS_ACCOUNTS_URL",
            format!("https://user:{SENTINEL}@accounts.example.test/x?t={SENTINEL}#{SENTINEL}"),
        )
        .env(
            "GITHITS_PUBLIC_API_URL",
            format!("https://user:{SENTINEL}@host.example.test/api?token={SENTINEL}#{SENTINEL}"),
        );
    let text = output(&mut cli);
    assert!(!text.contains("Code navigation URL"));
    assert!(text.contains("Runtime: rust"));
    assert!(text.contains("API URL: Invalid GITHITS_PUBLIC_API_URL:"));
    assert!(text.contains("Accounts URL: Invalid GITHITS_ACCOUNTS_URL:"));
    assert!(text.contains("auth.json: invalid: Invalid JSON"));
    assert!(text.contains("client.json: invalid: Unexpected JSON shape"));
    assert!(text.contains(&format!("updatedAt={NEWER}")));
    let report: Value = serde_json::from_str(&output(cli.arg("--json"))).unwrap();
    assert_eq!(report["schemaVersion"], 1);
    assert_eq!(
        report["platform"]["platform"],
        if cfg!(target_os = "macos") {
            "darwin"
        } else if cfg!(windows) {
            "win32"
        } else {
            std::env::consts::OS
        }
    );
    assert_eq!(report["runtime"]["kind"], "rust");
    assert!(report["runtime"].get("nodeVersion").is_none());
    assert_eq!(
        report["environment"]["envApiToken"],
        json!({"status":"present","value":"set","source":"env"})
    );
    assert_eq!(report["environment"]["httpsProxy"]["value"], "set");
    assert_eq!(
        report["services"]["accountsUrl"],
        json!({"source":"env","error":{"message":"Invalid GITHITS_ACCOUNTS_URL: remove the user name, password, query and fragment."}})
    );
    assert_eq!(
        report["services"]["apiUrl"],
        json!({"source":"env","error":{"message":"Invalid GITHITS_PUBLIC_API_URL: remove the user name, password, query and fragment."}})
    );
    assert_eq!(report["config"]["authStorageMode"]["value"], "file");
    assert_eq!(
        report["auth"]["storageMode"],
        report["config"]["authStorageMode"]
    );
    let snapshots = &report["auth"]["files"][0];
    assert_eq!(snapshots["authFile"]["error"]["message"], "Invalid JSON");
    assert_eq!(
        snapshots["clientFile"]["error"]["message"],
        "Unexpected JSON shape"
    );
    assert_eq!(snapshots["token"]["status"], "skipped");
    assert_eq!(
        snapshots["metadata"]["value"],
        json!({"createdAt":TIME,"expiresAt":null,"updatedAt":NEWER})
    );
    assert_eq!(
        snapshots["lastClear"]["value"],
        json!({"reason":"terminal_invalid_client","at":TIME})
    );
    assert_eq!(files.each_ref().map(|path| fs::read(path).unwrap()), before);
}

#[test]
fn doctor_separates_config_presence_and_mode_and_uses_clear_chronology() {
    let home = tempfile::tempdir().unwrap();
    let config = home.path().join("githits/config.toml");
    let active = config.with_file_name("auth");
    fs::create_dir_all(&active).unwrap();
    fs::write(&config, format!("auth = [\"{SENTINEL}")).unwrap();
    let invalid: Value = serde_json::from_str(&output(command(home.path()).arg("--json"))).unwrap();
    assert_eq!(invalid["config"]["configFile"]["status"], "invalid");
    assert_eq!(
        invalid["config"]["authStorageMode"]["error"]["message"],
        "Invalid TOML in GitHits config"
    );
    let override_mode: Value = serde_json::from_str(&output(
        command(home.path())
            .arg("--json")
            .env("GITHITS_AUTH_STORAGE", "file"),
    ))
    .unwrap();
    assert_eq!(override_mode["config"]["configFile"]["status"], "present");
    assert_eq!(override_mode["config"]["configFile"]["source"], "file");
    assert_eq!(override_mode["config"]["authStorageMode"]["source"], "env");
    assert_eq!(override_mode["config"]["authStorageMode"]["value"], "file");

    fs::write(&config, b"# Invalid UTF-8 byte here: \xff").unwrap();
    let invalid_encoding: Value =
        serde_json::from_str(&output(command(home.path()).arg("--json"))).unwrap();
    assert_eq!(
        invalid_encoding["config"]["configFile"]["status"],
        "invalid"
    );
    assert_eq!(
        invalid_encoding["config"]["authStorageMode"]["status"],
        "invalid"
    );

    for (contents, message) in [
        ("auth = 2026-01-02", "Expected auth to be a TOML table."),
        (
            "[auth]\nstorage = 123",
            "Expected auth.storage to be a string.",
        ),
    ] {
        fs::write(&config, contents).unwrap();
        let report: Value =
            serde_json::from_str(&output(command(home.path()).arg("--json"))).unwrap();
        assert_eq!(report["config"]["configFile"]["status"], "invalid");
        let storage = json!({"status":"invalid","source":"config","error":{"message":message}});
        assert_eq!(report["config"]["authStorageMode"], storage);
        assert_eq!(report["auth"]["storageMode"], storage);
    }

    fs::write(&config, "[auth]\nstorage = \"file\"").unwrap();
    let namespace = "https://mcp.githits.com";
    write_json(
        &active.join("diagnostics.json"),
        json!({"version":1,"events":{namespace: {"reason":"logout","at":TIME}}}),
    );
    let cleared = output(&mut command(home.path()));
    assert!(cleared.contains("You signed out with `githits logout`"));
    assert!(!cleared.contains("Legacy auth dir:"));
    write_json(
        &active.join("metadata.json"),
        json!({"version":1,"sessions":{namespace:{"createdAt":TIME,"expiresAt":null,"updatedAt":NEWER}}}),
    );
    let active_session = output(&mut command(home.path()));
    assert!(!active_session.contains("You signed out with `githits logout`"));
    assert!(
        active_session.contains("File auth token is missing but client/session metadata remains.")
    );
}

#[test]
fn doctor_rejects_mcp_userinfo_and_preserves_a_valid_native_api_override() {
    let home = tempfile::tempdir().unwrap();
    let report: Value = serde_json::from_str(&output(
        command(home.path())
            .arg("--json")
            .env(
                "GITHITS_MCP_URL",
                format!("https://user:{SENTINEL}@mcp.example.test/mcp"),
            )
            .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:8080/api"),
    ))
    .unwrap();
    assert_eq!(
        report["services"]["mcpUrl"],
        json!({"source":"env","error":{"message":"Invalid GITHITS_MCP_URL: remove the user name and password."}})
    );
    assert_eq!(
        report["services"]["apiUrl"],
        json!({"source":"env","value":"http://127.0.0.1:8080/api"})
    );
}

#[test]
fn doctor_reports_the_native_api_validation_error_without_the_rejected_value() {
    let home = tempfile::tempdir().unwrap();
    let urls = [
        format!("https://user:{SENTINEL}@api.example.test/api"),
        format!("https://api.example.test/api?token={SENTINEL}"),
        format!("https://api.example.test/api#{SENTINEL}"),
    ]
    .map(std::ffi::OsString::from);
    #[cfg(unix)]
    let urls = {
        use std::os::unix::ffi::OsStringExt;
        urls.into_iter().chain([std::ffi::OsString::from_vec(
            b"https://api.example.test/\xff".into(),
        )])
    };
    for url in urls {
        let report: Value = serde_json::from_str(&output(
            command(home.path())
                .arg("--json")
                .env("GITHITS_PUBLIC_API_URL", &url),
        ))
        .unwrap();
        let api = &report["services"]["apiUrl"];
        assert!(api.get("value").is_none());
        if url.to_str().is_some() {
            assert_eq!(
                api["error"]["message"],
                "Invalid GITHITS_PUBLIC_API_URL: remove the user name, password, query and fragment."
            );
        }
        let rejected = Command::new(env!("CARGO_BIN_EXE_githits"))
            .env_clear()
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("APPDATA", home.path())
            .env("XDG_CONFIG_HOME", home.path())
            .env("GITHITS_AUTH_STORAGE", "file")
            .env("npm_lifecycle_event", "npx")
            .env("GITHITS_PUBLIC_API_URL", &url)
            .args(["pkg", "info", "npm:express", "--json"])
            .output()
            .unwrap();
        assert_eq!(rejected.status.code(), Some(1));
        let error: Value = serde_json::from_slice(&rejected.stderr).unwrap();
        assert_eq!(api["error"]["message"], error["error"]);
    }
}

#[cfg(unix)]
#[test]
fn doctor_distinguishes_a_path_lookup_from_an_explicit_entrypoint() {
    use std::os::unix::process::CommandExt;
    let home = tempfile::tempdir().unwrap();
    let local = home.path().join("githits");
    fs::create_dir(&local).unwrap();
    for entry in ["githits", "./githits"] {
        let report: Value = serde_json::from_str(&output(
            command(home.path())
                .current_dir(home.path())
                .arg0(entry)
                .arg("--json"),
        ))
        .unwrap();
        let runtime = &report["runtime"];
        let expected = if entry == "githits" {
            runtime["execPath"].clone()
        } else {
            json!(local.canonicalize().unwrap())
        };
        assert_eq!(runtime["argv1Realpath"]["value"], expected);
    }
}

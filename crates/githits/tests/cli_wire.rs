use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

mod support;

const CLI: &str = env!("CARGO_BIN_EXE_githits");
const EXPRESS: &str = include_str!("../../githits-api/tests/fixtures/express-4.21.2.json");
const CODE_DIFF_PATCH: &str = include_str!("../../githits-api/tests/fixtures/code-diff.json");
const CODE_DIFF_MISSING_VERSION: &str = r#"{"code":"VERSION_NOT_FOUND","detail":"The requested release is unavailable.","side":"to","published_versions":["2.0.0"],"available_versions":[{"ref":"refs/tags/2.0.0","version":"2.0.0"}]}"#;

#[test]
fn requires_https_for_non_loopback_overrides_before_loading_credentials() {
    for url in ["", "http://example.test"] {
        let output = without_npm_update_check()
            .args(["pkg", "info", "npm:express", "--json"])
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_AUTH_STORAGE", "invalid-mode")
            .env_remove("GITHITS_API_TOKEN")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "INVALID_ARGUMENT");
        assert!(
            error["error"]
                .as_str()
                .unwrap()
                .starts_with("Invalid GITHITS_PUBLIC_API_URL")
        );
    }
}

fn expected_version() -> &'static str {
    option_env!("GITHITS_NATIVE_PREVIEW_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"))
}

#[cfg(target_os = "linux")]
#[test]
fn empty_certificate_file_override_never_uses_bundled_roots() {
    let home = tempfile::tempdir().unwrap();
    let result = Command::new(CLI)
        .env_clear()
        .env("HOME", home.path())
        .env("npm_lifecycle_event", "npx")
        .env("GITHITS_API_TOKEN", "synthetic-token")
        .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
        .env("SSL_CERT_FILE", "")
        .args(["pkg", "info", "npm:express", "--json"])
        .output()
        .unwrap();
    let error: Value = serde_json::from_slice(&result.stderr).unwrap();
    assert_eq!(error["code"], "INVALID_ARGUMENT");
    assert!(error["error"].as_str().unwrap().contains("SSL_CERT_FILE"));
}

#[cfg(target_os = "linux")]
#[test]
fn missing_trusted_roots_explain_how_to_configure_tls() {
    let home = tempfile::tempdir().unwrap();
    for (args, file, dir) in [
        (&["pkg", "info", "npm:express"][..], true, false),
        (&["settings"][..], false, true),
        (&["login", "--no-browser"][..], true, true),
    ] {
        for json in [false, true] {
            if json && args[0] == "login" {
                continue;
            }
            let output = Command::new(CLI)
                .env_clear()
                .env("HOME", home.path())
                .env("npm_lifecycle_event", "npx")
                .env("GITHITS_AUTH_STORAGE", "file")
                .env("GITHITS_MCP_URL", "http://127.0.0.1:1")
                .envs((args[0] != "login").then_some(("GITHITS_API_TOKEN", "synthetic-token")))
                .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
                .env("GITHITS_ACCOUNTS_URL", "http://127.0.0.1:1")
                .envs(file.then_some(("SSL_CERT_FILE", home.path().join("missing.pem"))))
                .env(
                    "SSL_CERT_DIR",
                    if dir {
                        home.path()
                    } else {
                        std::path::Path::new(":")
                    },
                )
                .args(args)
                .args(json.then_some("--json"))
                .output()
                .unwrap();
            assert_eq!(output.status.code(), Some(1));
            let mut message = String::from_utf8(output.stderr).unwrap();
            if json {
                let error: Value = serde_json::from_str(&message).unwrap();
                assert_eq!(error["code"], "INVALID_ARGUMENT");
                assert_eq!(error["retryable"], false);
                message = error["error"].as_str().unwrap().to_owned();
            } else if args[0] != "login" {
                assert!(message.lines().all(|line| line.len() <= 80), "{message}");
            }
            let text = message.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(text.contains("no trusted certificates"), "{text}");
            assert_eq!(text.contains("SSL_CERT_FILE"), file);
            assert_eq!(text.contains("SSL_CERT_DIR"), dir);
            assert!(text.contains("unset"));
            assert!(!text.contains(home.path().to_str().unwrap()));
            assert!(!text.contains("GITHITS_PUBLIC_API_URL"));
        }
    }
}

fn without_npm_update_check() -> Command {
    let mut command = Command::new(CLI);
    command.env("npm_lifecycle_event", "npx");
    command
}

#[test]
fn kernel_org_target_guidance_precedes_client_configuration() {
    let origin = "https://git.kernel.org/pub/scm/git/git.git";
    let legacy = format!("{origin}#main");
    for (args, guidance) in [
        (vec!["resolve", origin], "Canonical target"),
        (
            vec!["search", "parse_options", "--in", &legacy],
            "git.git@main",
        ),
    ] {
        let output = without_npm_update_check()
            .args(args)
            .arg("--json")
            .env_remove("GITHITS_API_TOKEN")
            .env("GITHITS_ENV", "invalid")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "INVALID_ARGUMENT", "{error}");
        assert!(
            error["error"].as_str().unwrap().contains(guidance),
            "{error}"
        );
    }
}

#[test]
fn parser_errors_match_the_typescript_json_envelope_across_commands() {
    for (args, message) in [
        (
            "unknown-command --json",
            "error: unknown command 'unknown-command'",
        ),
        ("pkg nope --json", "error: unknown command 'nope'"),
        ("pkg in🦀🦀 --json", "error: unknown command 'in🦀🦀'"),
        (
            "pkg info --versoin --json",
            "error: unknown option '--versoin'\n(Did you mean --version?)",
        ),
        (
            "pkg info npm:x --bad --json --package",
            "error: option '--package <spec>' argument missing",
        ),
        (
            "resolve a --json --bad -n",
            "error: option '-n, --limit <n>' argument missing",
        ),
        ("login foo --json", "error: unknown option '--json'"),
        ("login --json --bogus", "error: unknown option '--json'"),
        ("login --bogus --json", "error: unknown option '--bogus'"),
        ("grep pat -zq --json", "error: unknown option '-zq'"),
        ("pkg info foo -vzq --json", "error: unknown option '-zq'"),
        (
            "pkg info🦀 --json",
            "error: unknown command 'info🦀'\n(Did you mean info?)",
        ),
        (
            "pkg info npm:express --json --bad --bad=abc",
            "error: unknown option '--bad'",
        ),
        ("mcp strat --bad --json", "error: unknown option '--bad'"),
        (
            "resolve --json express -- --verbose",
            "error: too many arguments for 'resolve'. Expected 1 argument but got 2.",
        ),
        (
            "resolve --json express -",
            "error: too many arguments for 'resolve'. Expected 1 argument but got 2.",
        ),
        (
            "resolve --json -vq context first extra",
            "error: too many arguments for 'resolve'. Expected 1 argument but got 2.",
        ),
        (
            "resolve --json express react --query",
            "error: option '-q, --query <text>' argument missing",
        ),
        (
            "login --json --port --",
            "error: option '--port <port>' argument '--' is invalid. Port must be an integer between 1 and 65535.",
        ),
        (
            "pkg inof --json",
            "error: unknown command 'inof'\n(Did you mean info?)",
        ),
        ("auth nope --json", "error: unknown command 'nope'"),
        ("--json pkg info", "error: unknown option '--json'"),
        ("--bad --json", "error: unknown option '--bad'"),
        (
            "code diff --unknown-option --json",
            "error: unknown option '--unknown-option'",
        ),
        (
            "auth status --zzzz --json",
            "error: unknown option '--zzzz'",
        ),
        (
            "pkg info --verbse --json",
            "error: unknown option '--verbse'\n(Did you mean --verbose?)",
        ),
        (
            "pkg info --json --invalid=abc",
            "error: unknown option '--invalid=abc'",
        ),
        ("pkg deps --json", "error: missing required argument 'spec'"),
        (
            "pkg vulns --json",
            "error: missing required argument 'spec'",
        ),
        (
            "pkg changelog --json",
            "error: missing required argument 'spec'",
        ),
        ("resolve --json", "error: missing required argument 'name'"),
        (
            "resolve --query q a b --json",
            "error: too many arguments for 'resolve'. Expected 1 argument but got 2.",
        ),
        (
            "pkg info foo bar --json",
            "error: too many arguments for 'info'. Expected 1 argument but got 2.",
        ),
        (
            "doctor foo --json",
            "error: too many arguments for 'doctor'. Expected 0 arguments but got 1.",
        ),
        (
            "pkg info --json --package",
            "error: option '--package <spec>' argument missing",
        ),
        (
            "resolve a --json -n",
            "error: option '-n, --limit <n>' argument missing",
        ),
        (
            "research --json --source-format",
            "error: option '--source-format <format>' argument missing",
        ),
        (
            "login --json --port bad",
            "error: option '--port <port>' argument 'bad' is invalid. Port must be an integer between 1 and 65535.",
        ),
        (
            "login --json --port",
            "error: option '--port <port>' argument missing",
        ),
        (
            "login --port --json",
            "error: option '--port <port>' argument '--json' is invalid. Port must be an integer between 1 and 65535.",
        ),
        (
            "search q --in npm:x --source bad --json",
            "Unsupported source 'bad'.",
        ),
        (
            "search q --in npm:x --category bad --json",
            "error: option '--category <category>' argument 'bad' is invalid. Allowed choices are callable, type, module, data, documentation.",
        ),
    ] {
        let output = without_npm_update_check()
            .args(args.split_whitespace())
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1), "{args}");
        assert!(output.stdout.is_empty(), "{args}");
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&stderr).unwrap_or_else(|_| panic!("{args}: {stderr}")),
            serde_json::json!({"error":message,"code":"INVALID_ARGUMENT","retryable":false}),
            "{args}"
        );
    }
}

#[test]
fn missing_option_values_before_a_flag_use_public_labels() {
    // Clap treats --json as a flag here, even when Commander consumes it as a value.
    for (args, label) in [
        ("resolve a -n --json", "-n, --limit <n>"),
        (
            "search q --in npm:x --category --json",
            "--category <category>",
        ),
    ] {
        let output = without_npm_update_check()
            .args(args.split_whitespace())
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stderr).unwrap()["error"],
            format!("error: option '{label}' argument missing")
        );
    }
}

#[test]
fn json_parser_errors_exit_one_even_with_closed_stderr() {
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let output = without_npm_update_check()
        .args(["unknown-command", "--json"])
        .stderr(writer)
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
}

#[test]
fn retired_docs_commands_explain_the_replacement_before_authentication() {
    for (command, target, replacements) in [
        (
            "list",
            "npm:express",
            &["githits list site:<host[/path]>", "githits list <package>"][..],
        ),
        ("read", "page-id", &["githits read <target>"][..]),
    ] {
        for json in [false, true] {
            let mut cli = without_npm_update_check();
            cli.env("GITHITS_ENV", "invalid")
                .args(["docs", command, target]);
            if json {
                cli.arg("--json");
            }
            let output = cli.output().unwrap();
            assert_eq!(output.status.code(), Some(1));
            assert!(output.stdout.is_empty());
            let message = if json {
                let body: Value = serde_json::from_slice(&output.stderr).unwrap();
                assert_eq!(body["code"], "INVALID_ARGUMENT");
                assert_eq!(body["retryable"], false);
                body["error"].as_str().unwrap().to_owned()
            } else {
                String::from_utf8(output.stderr).unwrap()
            };
            for replacement in replacements {
                assert!(message.contains(replacement), "{message}");
            }
        }
    }
    let help = without_npm_update_check().arg("--help").output().unwrap();
    assert!(help.status.success());
    assert!(
        !String::from_utf8(help.stdout)
            .unwrap()
            .lines()
            .any(|line| line.split_whitespace().next() == Some("docs"))
    );
}

#[test]
fn docs_migration_covers_legacy_help_and_root_options() {
    for args in [
        &["--no-color", "docs", "list", "npm:express", "--json"][..],
        &["help", "docs", "list"],
        &["docs", "help", "read"],
        &["docs", "help", "list"],
        &["docs", "--help"],
        &["help", "docs"],
    ] {
        let output = without_npm_update_check().args(args).output().unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        let message = String::from_utf8(output.stderr).unwrap();
        assert!(message.contains("githits list site:"), "{message}");
        if args.contains(&"--json") {
            assert_eq!(
                serde_json::from_str::<Value>(&message).unwrap()["code"],
                "INVALID_ARGUMENT"
            );
        } else if !args.contains(&"list") {
            assert!(message.contains("githits read <target>"));
        }
    }
}

#[test]
fn old_repository_page_ids_get_a_search_route() {
    for target in [
        "repo-page:codeberg.org/acme/project:README.md",
        "repo-page:github:owner/repo@main/docs/guide.md",
        "https://example.test/guide",
    ] {
        let output = without_npm_update_check()
            .args(["docs", "read", "--lines", "2-4", target, "--json"])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        let body: Value = serde_json::from_slice(&output.stderr).unwrap();
        let message = body["error"].as_str().unwrap();
        assert_eq!(
            message.contains("githits search"),
            target.starts_with("repo-page:")
        );
        assert!(message.contains("githits read <target>"));
    }
}

#[test]
fn native_help_preserves_copyable_examples_and_search_constraints() {
    for (command, phrases) in [
        (
            "--help",
            &["--no-color", "githits research npm:express \"How?\""][..],
        ),
        (
            "--no-color research --help",
            &[
                "omit it for identification",
                "--source-format <format>",
                "choices: \"cli\", \"url\"",
            ],
        ),
        (
            "search --help",
            &[
                "PENDING, INDEXING or SEARCHING",
                "githits search --in npm:express -- '-deprecated router'",
            ],
        ),
        (
            "grep --help",
            &[
                r"githits grep 'foo\|bar' npm:express",
                r"foo|bar alternates; foo\|bar matches a literal pipe.",
                "Content-index regex needs literal text",
                "a single exact-file route accepts anchorless regex",
                "global page cap",
                "capped at 10",
                "--path lib/express.js",
                "--path-prefix lib/",
            ],
        ),
        (
            "pkg info --help",
            &[
                "pub",
                "--package npm:express --package pypi:requests",
                "NuGet originals",
            ],
        ),
    ] {
        let output = without_npm_update_check()
            .args(command.split_whitespace())
            .output()
            .unwrap();
        assert!(output.status.success());
        let help = String::from_utf8(output.stdout).unwrap();
        for phrase in phrases {
            assert!(help.contains(phrase), "{command}: {phrase}");
        }
    }
}

#[test]
fn no_color_preserves_parser_guidance() {
    for args in [
        &["login", "--port", "0"][..],
        &["example", "query", "extra", "--json"],
        &["feedback", "--accept"],
        &["settings", "get", "--json"],
        &["pkg", "info", "--bad", "--json"],
    ] {
        let normal = without_npm_update_check().args(args).output().unwrap();
        assert_eq!(normal.status.code(), Some(1));
        for position in [0, 1, args.len()] {
            let mut plain_args = args.to_vec();
            plain_args.splice(position..position, ["--no-color", "--no-color"]);
            let plain = without_npm_update_check()
                .args(&plain_args)
                .output()
                .unwrap();
            assert_eq!(plain.status, normal.status);
            assert_eq!(plain.stderr, normal.stderr, "{plain_args:?}");
        }
    }
    for value in ["--no-color", "fixture"] {
        let result = without_npm_update_check()
            .args(["example", "--json", "--", value, "extra"])
            .output()
            .unwrap();
        assert_eq!(result.status.code(), Some(1));
        assert!(
            String::from_utf8(result.stderr)
                .unwrap()
                .contains("too many arguments")
        );
    }
}

#[test]
fn unknown_commands_without_json_keep_native_usage() {
    let output = without_npm_update_check()
        .arg("unknown-command")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    let stderr = String::from_utf8(output.stderr).unwrap();
    assert!(stderr.contains("unknown command 'unknown-command'"));
    assert!(stderr.contains("Usage: githits"));
    let typo = without_npm_update_check().arg("serch").output().unwrap();
    assert!(
        String::from_utf8(typo.stderr)
            .unwrap()
            .contains("Did you mean search?")
    );
}

#[test]
fn malformed_package_info_commands_keep_the_json_error_contract() {
    for (args, message) in [
        (
            vec!["pkg", "info", "--json"],
            "error: missing required argument 'spec'",
        ),
        (
            vec!["pkg", "info", "npm:express", "--unknown-option", "--json"],
            "error: unknown option '--unknown-option'",
        ),
    ] {
        let output = without_npm_update_check()
            .args(args)
            .env("GITHITS_ENV", "invalid")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "INVALID_ARGUMENT");
        assert_eq!(error["error"], message);
        assert_eq!(error["retryable"], false);
    }
}

#[test]
fn example_parser_failures_use_the_json_error_envelope() {
    for (args, message) in [
        (
            vec!["example", "--json"],
            "error: missing required argument 'query'",
        ),
        (
            vec!["example", "fixed-probe", "--license", "bad-mode", "--json"],
            "error: option '--license <mode>' argument 'bad-mode' is invalid. Allowed choices are strict, yolo, custom.",
        ),
    ] {
        let output = without_npm_update_check()
            .args(args)
            .env("GITHITS_ENV", "invalid")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stderr).unwrap(),
            serde_json::json!({"error":message,"code":"INVALID_ARGUMENT","retryable":false})
        );
    }
}

#[test]
fn grep_cli_parser_failures_keep_the_json_error_contract() {
    for (args, message) in [
        (
            vec!["grep", "--json"],
            "error: missing required argument 'pattern'",
        ),
        (
            vec!["grep", "router", "--json"],
            "error: missing required argument 'targets'",
        ),
        (
            vec![
                "grep",
                "router",
                "npm:express",
                "--unknown-option",
                "--json",
            ],
            "error: unknown option '--unknown-option'",
        ),
    ] {
        let output = without_npm_update_check().args(args).output().unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "INVALID_ARGUMENT");
        assert_eq!(error["error"], message);
        assert_eq!(error["retryable"], false);
    }
}

#[test]
fn grep_cli_rejects_wait_outside_the_advertised_range() {
    for wait in ["-1", "210001"] {
        let output = without_npm_update_check()
            .args(["grep", "router", "npm:express", "--wait", wait, "--json"])
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stderr).unwrap(),
            serde_json::json!({
                "error":"--wait must be a safe integer from 0 to 210000.",
                "code":"INVALID_ARGUMENT",
                "retryable":false
            })
        );
    }
}

#[test]
fn grep_cli_accepts_hyphen_values_and_checks_arguments_before_auth() {
    for (flag, value, message) in [
        (
            "-A",
            "-1",
            "--after-context: nonnegative safe integer required. Got \"-1\".",
        ),
        (
            "--limit",
            "-5",
            "--limit must be a safe integer from 1 to 1000.",
        ),
    ] {
        let output = without_npm_update_check()
            .args(["grep", "router", "npm:express", flag, value, "--json"])
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "INVALID_ARGUMENT");
        assert_eq!(error["error"], message);
    }

    let home = tempfile::tempdir().unwrap();
    let output = file_auth_cli(home.path(), "http://127.0.0.1:1")
        .args([
            "grep",
            "router",
            "npm:express",
            "--wait",
            "210001",
            "--json",
        ])
        .env("npm_lifecycle_event", "npx")
        .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    let error: Value = serde_json::from_slice(&output.stderr).unwrap();
    assert_eq!(error["code"], "INVALID_ARGUMENT");
    assert!(error["error"].as_str().unwrap().contains("--wait"));
}

#[test]
fn auth_storage_errors_identify_the_setting_without_quoting_input() {
    let home = tempfile::tempdir().unwrap();
    let config_file = home.path().join("githits").join("config.toml");
    std::fs::create_dir(config_file.parent().unwrap()).unwrap();
    let invalid = "SENTINEL_PRIVATE_VALUE";
    let mode_error = r#"must be "keychain" or "file". With "file", your GitHits sign-in is stored unencrypted on disk."#;
    let path = PathBuf::from("~").join("githits").join("config.toml");
    let path = path.display();
    let cases = [
        (
            invalid,
            Some(Vec::new()),
            format!("`GITHITS_AUTH_STORAGE` {mode_error}"),
        ),
        (
            "",
            Some(format!("[auth]\nstorage = \"{invalid}\"").into_bytes()),
            format!("`auth.storage` in `{path}` {mode_error}"),
        ),
        (
            "",
            Some(format!("[auth]\r\n\"🌿\" = {invalid}").into_bytes()),
            format!(
                "Your GitHits settings file `{path}` is not valid TOML (line 2, column 8). Fix the file, then run the command again."
            ),
        ),
        (
            "",
            Some(vec![0xff, 0xfe, b'[', 0]),
            format!(
                "Your GitHits settings file `{path}` is not valid UTF-8 text. Save it as UTF-8, then run the command again."
            ),
        ),
        (
            "",
            None,
            format!(
                "Could not read your GitHits settings file `{path}`. Check that the path points to a file you can read, then run the command again."
            ),
        ),
    ];
    for (mode, raw_toml, expected) in cases {
        if let Some(contents) = raw_toml {
            std::fs::write(&config_file, contents).unwrap();
        } else {
            std::fs::remove_file(&config_file).unwrap();
            std::fs::create_dir(&config_file).unwrap();
        }
        let mut cli = file_auth_cli(home.path(), "http://127.0.0.1:1");
        cli.env("npm_lifecycle_event", "npx")
            .env("GITHITS_AUTH_STORAGE", mode);
        let output = cli
            .args(["pkg", "info", "npm:express", "--json"])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "INVALID_ARGUMENT");
        assert_eq!(error["error"], expected);
        assert_eq!(error["retryable"], false);
        assert!(!error.to_string().contains(invalid));
    }
}

// Keep the isolated fixtures free of caller settings while retaining the
// Windows system directory needed to load Winsock providers.
fn isolated_network_cli() -> Command {
    let mut command = Command::new(support::preview_test_binary());
    command.env_clear().env("npm_lifecycle_event", "npx");
    #[cfg(windows)]
    command.env("SystemRoot", std::env::var_os("SystemRoot").unwrap());
    command
}

#[test]
fn cancelling_a_stdio_tool_releases_only_its_request_and_keeps_attribution() {
    use serde_json::json;
    use std::sync::mpsc;

    for (modern, opt_out) in [(false, ""), (true, ""), (true, "0")] {
        let home = tempfile::tempdir().unwrap();
        let skill = home.path().join(".agents/skills/githits-mcp/SKILL.md");
        std::fs::create_dir_all(skill.parent().unwrap()).unwrap();
        let history: Value = serde_json::from_str(include_str!(
            "../../../src/services/fixtures/mcp-skill-history.json"
        ))
        .unwrap();
        let legacy = history[0]["content"].as_str().unwrap();
        std::fs::write(&skill, legacy).unwrap();
        let session = if modern {
            "39f4cddb0617cfd6"
        } else {
            "overridden-fixture"
        };
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (body_started, body_ready) = mpsc::channel();
        let (body_closed, closed) = mpsc::channel();
        let server = std::thread::spawn(move || {
            let (mut first, _) = listener.accept().unwrap();
            let slow = read_request(&mut first);
            first
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 42\r\n\r\n{")
                .unwrap();
            body_started.send(()).unwrap();

            let (mut second, _) = listener.accept().unwrap();
            let completed = read_request(&mut second);
            respond(&mut second, "200 OK", EXPRESS);
            assert_eq!(first.read(&mut [0]).unwrap(), 0, "cancel closes the body");
            body_closed.send(()).unwrap();

            let expected_agents = if modern {
                ["modern-a/2", "environment-agent"]
            } else {
                ["legacy-agent/1", "legacy-agent/1"]
            };
            for (request, (agent, route)) in [slow, completed]
                .iter()
                .zip(expected_agents.into_iter().zip(["stalled", "express"]))
            {
                assert!(request.starts_with(&format!("GET /v1/packages/npm/{route}?")));
                let header = |key| request_header(request, key);
                assert_eq!(header("x-githits-session-id"), Some(session));
                assert_eq!(header("x-githits-agent"), Some(agent));
                assert_eq!(header("x-githits-client-name"), Some("githits-cli/mcp"));
                assert_eq!(header("x-githits-client-version"), Some(expected_version()));
            }
        });

        let mut command = isolated_network_cli();
        command
            .args(["mcp", "start"])
            .current_dir(home.path())
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("XDG_CONFIG_HOME", home.path())
            .env("APPDATA", home.path())
            .env("GITHITS_DISABLE_SKILL_UPDATE", opt_out)
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-mcp-wire-fixture")
            .env("GITHITS_DEBUG", "http-request")
            .env("GITHITS_AGENT", "environment-agent")
            .env("CLAUDE_CODE_SESSION_ID", " claude-fixture ")
            .env("TERM_SESSION_ID", "terminal-fixture")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if !modern {
            command.env("GITHITS_SESSION_ID", session);
        }
        let mut child = command.spawn().unwrap();
        let input = child.stdin.take().unwrap();
        let output = child.stdout.take().unwrap();
        let (reply, replies) = mpsc::channel::<Value>();
        let reader = std::thread::spawn(move || {
            for line in BufReader::new(output).lines() {
                let frame = serde_json::from_str(&line.unwrap()).unwrap();
                reply.send(frame).unwrap();
            }
        });
        let mut input = input;
        let mut send =
            |id: Option<u64>, method: &str, mut params: Value, name: &str, version: &str| {
                if modern {
                    params["_meta"] = json!({
                        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                        "io.modelcontextprotocol/clientCapabilities": {},
                        "io.modelcontextprotocol/clientInfo": {"name": name, "version": version},
                    });
                }
                let mut frame = json!({"jsonrpc":"2.0","method":method,"params":params});
                if let Some(id) = id {
                    frame["id"] = id.into();
                }
                writeln!(input, "{frame}").unwrap();
            };
        let checked_reply = |id| {
            let result = replies.recv_timeout(Duration::from_secs(5)).unwrap();
            assert_eq!(result["id"], id);
            assert!(result.get("error").is_none(), "{result}");
            result
        };

        if modern {
            send(Some(1), "server/discover", json!({}), "discovery", "1");
            checked_reply(1);
        } else {
            send(
                Some(1),
                "initialize",
                json!({
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {"name": "legacy-agent", "version": "1"},
                }),
                "",
                "",
            );
            assert_eq!(
                checked_reply(1)["result"]["serverInfo"]["version"],
                expected_version()
            );
            send(None, "notifications/initialized", json!({}), "", "");
        }
        let installed = std::fs::read_to_string(&skill).unwrap();
        if opt_out.is_empty() && option_env!("GITHITS_NATIVE_PREVIEW_VERSION").is_none() {
            let bundled = &githits_tools::mcp_skill().markdown;
            let checksum = hex::encode(Sha256::digest(bundled));
            let marker = format!(
                "<!-- githits-managed-skill v1 version={} sha256={checksum} -->\n",
                env!("CARGO_PKG_VERSION")
            );
            assert!(installed.contains(&marker));
            assert_eq!(installed.replacen(&marker, "", 1), *bundled);
        } else {
            assert_eq!(installed, legacy, "a non-empty opt-out skips maintenance");
        }
        send(
            Some(2),
            "tools/call",
            json!({
                "name": "pkg_info", "arguments": {"target": "npm:stalled", "format": "json"}
            }),
            " modern-a ",
            " 2 ",
        );
        body_ready.recv_timeout(Duration::from_secs(5)).unwrap();
        send(
            Some(3),
            "tools/call",
            json!({
                "name": "pkg_info", "arguments": {"target": "npm:express@4.21.2", "format": "json"}
            }),
            "  ",
            "3",
        );
        assert!(
            checked_reply(3)["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("4.21.2"),
            "the other request completes while the first body is pending"
        );

        send(
            None,
            "notifications/cancelled",
            json!({"requestId":2}),
            "modern-a",
            "2",
        );
        closed.recv_timeout(Duration::from_secs(5)).unwrap();
        send(
            Some(4),
            "tools/call",
            json!({"name":"quick_start","arguments":{}}),
            "modern-b",
            "3",
        );
        checked_reply(4);

        drop(input);
        let done = child.wait_with_output().unwrap();
        assert!(done.status.success());
        let diagnostics = String::from_utf8(done.stderr).unwrap();
        assert!(diagnostics.contains("http-request"));
        for raw in [
            "claude-fixture",
            "terminal-fixture",
            session,
            "modern-a",
            "legacy-agent",
            "environment-agent",
        ] {
            assert!(!diagnostics.contains(raw));
        }
        server.join().unwrap();
        reader.join().unwrap();
        assert!(
            replies.try_recv().is_err(),
            "cancelled request has no late reply"
        );
    }
}

#[test]
fn invalid_session_configuration_is_redacted_at_stdio_startup() {
    let output = without_npm_update_check()
        .args(["mcp", "start"])
        .env_clear()
        .env("npm_lifecycle_event", "npx")
        .env("GITHITS_SESSION_ID", "invalid/session-fixture")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    assert_eq!(
        String::from_utf8(output.stderr).unwrap().trim(),
        "Invalid GITHITS_SESSION_ID: expected [A-Za-z0-9_-]{1,64}."
    );
}

fn request_header<'a>(request: &'a str, key: &str) -> Option<&'a str> {
    request
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case(key))
        .map(|(_, value)| value.trim())
}

fn read_request(client: &mut TcpStream) -> String {
    client
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut request = Vec::new();
    while request
        .windows(4)
        .position(|bytes| bytes == b"\r\n\r\n")
        .is_none()
    {
        let mut chunk = [0; 1024];
        let count = client.read(&mut chunk).unwrap();
        assert_ne!(count, 0);
        request.extend_from_slice(&chunk[..count]);
    }
    let body_start = request
        .windows(4)
        .position(|bytes| bytes == b"\r\n\r\n")
        .unwrap()
        + 4;
    let body_length = std::str::from_utf8(&request[..body_start])
        .unwrap()
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find_map(|(name, value)| {
            name.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().unwrap())
        })
        .unwrap_or(0);
    let original_length = request.len();
    if body_start + body_length > original_length {
        request.resize(body_start + body_length, 0);
        client.read_exact(&mut request[original_length..]).unwrap();
    }
    String::from_utf8(request).unwrap()
}

fn respond(client: &mut TcpStream, status: &str, body: &str) {
    write!(
        client,
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    ).unwrap();
}

fn api_fixture_server(
    status: &'static str,
    body: impl Into<String>,
) -> (String, std::thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let body = body.into();
    let server = std::thread::spawn(move || {
        let mut client = accept_fixture_client(&listener);
        let request = read_request(&mut client);
        respond(&mut client, status, &body);
        request
    });
    (url, server)
}

fn accept_fixture_client(listener: &TcpListener) -> TcpStream {
    listener.set_nonblocking(true).unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match listener.accept() {
            Ok((client, _)) => {
                client.set_nonblocking(false).unwrap();
                return client;
            }
            Err(error) if error.kind() == ErrorKind::WouldBlock && Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(error) => panic!("the API fixture did not receive a request: {error}"),
        }
    }
}

#[test]
fn example_explain_rejects_before_submitting_a_request() {
    let (url, server) = api_fixture_server("500 Internal Server Error", "");
    let mut command = without_npm_update_check();
    command
        .args(["example", "fixed-probe", "--explain", "--json"])
        .env("GITHITS_ENV", "prod")
        .env("GITHITS_PUBLIC_API_URL", &url)
        .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
    let valid_config = command.output().unwrap();
    let invalid_config = command
        .env("GITHITS_ENV", "invalid")
        .env_remove("GITHITS_API_TOKEN")
        .output()
        .unwrap();
    // Wake the fixture only after the CLI has exited. Its first connection
    // must come from this test rather than a generation attempted by the CLI.
    let mut sentinel = TcpStream::connect(url.strip_prefix("http://").unwrap()).ok();
    if let Some(connection) = &mut sentinel {
        connection
            .write_all(b"GET /fixture-finished HTTP/1.1\r\n\r\n")
            .unwrap();
    }
    assert!(
        server.join().unwrap().starts_with("GET /fixture-finished "),
        "--explain submitted a generation request"
    );
    for output in [valid_config, invalid_config] {
        assert_eq!(output.status.code(), Some(1));
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "UNSUPPORTED_OPTION");
        assert!(error["error"].as_str().unwrap().contains("--explain"));
    }
}

#[test]
fn example_cli_preserves_provider_reconnect_guidance() {
    let (url, server) = api_fixture_server(
        "401 Unauthorized",
        r#"{"code":"REAUTH_REQUIRED","detail":"The caller must reconnect their source provider account."}"#,
    );
    let output = without_npm_update_check()
        .args(["example", "fixed-probe"])
        .env("GITHITS_ENV", "prod")
        .env("GITHITS_PUBLIC_API_URL", url)
        .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
        .env_remove("GITHITS_DEBUG")
        .output()
        .unwrap();
    assert!(
        server
            .join()
            .unwrap()
            .starts_with("POST /v1/examples/search ")
    );
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&output.stderr).replace("\r\n", "\n"),
        "Please sign in again to continue.\n\nSign in again in the GitHits app, then retry your request.\n"
    );
}

#[test]
fn example_cli_preserves_uncertainty_after_a_server_failure() {
    let (url, server) = api_fixture_server(
        "503 Service Unavailable",
        r#"{"code":"UPSTREAM_UNAVAILABLE","detail":"The example service is temporarily unavailable."}"#,
    );
    let output = without_npm_update_check()
        .args(["example", "fixed-probe", "--json"])
        .env("GITHITS_ENV", "prod")
        .env("GITHITS_PUBLIC_API_URL", url)
        .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
        .env_remove("GITHITS_DEBUG")
        .output()
        .unwrap();
    assert!(
        server
            .join()
            .unwrap()
            .starts_with("POST /v1/examples/search ")
    );
    assert_eq!(output.status.code(), Some(1));
    let error: Value = serde_json::from_slice(&output.stderr).unwrap();
    assert_eq!(error["code"], "BACKEND_ERROR");
    assert_eq!(error["retryable"], false);
    assert!(
        error["error"]
            .as_str()
            .unwrap()
            .contains("Open Agent sessions at https://app.githits.com/")
    );
}

#[test]
fn code_diff_cli_suppresses_patch_with_implicit_inventory_limit() {
    let mut patch: Value = serde_json::from_str(CODE_DIFF_PATCH).unwrap();
    patch["scope"]["path_glob"] = Value::Null;
    patch["content_coverage"] = Value::from("complete");
    patch["content_failure"] = Value::Null;
    patch["files"].as_array_mut().unwrap().truncate(1);
    for explicit_max_files in [false, true] {
        let (url, server) = api_fixture_server("200 OK", patch.to_string());
        let mut command = without_npm_update_check();
        command
            .args(["code", "diff", "npm:@fixture/example", "1.0..2.0.0"])
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
        if explicit_max_files {
            command.args(["--max-files", "1"]);
        }
        let output = command.output().unwrap();
        let diagnostics = String::from_utf8(output.stderr).unwrap();
        assert!(diagnostics.contains("More matching files exist"));
        if explicit_max_files {
            assert!(output.status.success());
            assert!(String::from_utf8(output.stdout).unwrap().contains("+new\n"));
        } else {
            assert_eq!(output.status.code(), Some(1));
            assert!(output.stdout.is_empty());
            assert!(diagnostics.contains("Patch output was suppressed"));
        }
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /v1/code/diff?fields=files.patch"));
        let (_, body) = request.split_once("\r\n\r\n").unwrap();
        let body: Value = serde_json::from_str(body).unwrap();
        assert_eq!(body["max_files"].as_u64(), explicit_max_files.then_some(1));
    }
}

#[test]
fn code_diff_cli_replays_the_typed_missing_version_action() {
    let run = |status, body, args: &[&str]| {
        let (url, server) = api_fixture_server(status, body);
        let output = without_npm_update_check()
            .args(args)
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .output()
            .unwrap();
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /v1/code/diff?fields=files%2Cresolution_details "));
        let (_, body) = request.split_once("\r\n\r\n").unwrap();
        (output, serde_json::from_str::<Value>(body).unwrap())
    };
    let (missing, body) = run(
        "404 Not Found",
        CODE_DIFF_MISSING_VERSION,
        &[
            "code",
            "diff",
            "npm:@fixture/example",
            "1.0..9.0.0",
            "--name-only",
            "--max-files",
            "1",
            "--json",
            "--",
            "lib",
        ],
    );
    assert_eq!(missing.status.code(), Some(1));
    assert!(missing.stdout.is_empty());
    assert_eq!(body["to_version"], "9.0.0");
    let error: Value = serde_json::from_slice(&missing.stderr).unwrap();
    assert_eq!(error["code"], "VERSION_NOT_FOUND");
    assert_eq!(error["details"]["side"], "to");
    let action = error["details"]["action"].as_str().unwrap();
    assert_eq!(
        action,
        "Try: githits code diff npm:@fixture/example 1.0..2.0.0 --name-only --max-files 1 --json -- lib"
    );

    let args: Vec<_> = action
        .strip_prefix("Try: githits ")
        .unwrap()
        .split_whitespace()
        .collect();
    let (success, replayed) = run("200 OK", CODE_DIFF_PATCH, &args);
    assert!(success.status.success());
    let mut expected = body;
    expected["to_version"] = Value::from("2.0.0");
    assert_eq!(replayed, expected);
}

#[test]
fn code_diff_mcp_renders_a_typed_missing_version_action() {
    let (url, server) = api_fixture_server("404 Not Found", CODE_DIFF_MISSING_VERSION);
    let result = call_mcp_tool(
        without_npm_update_check()
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture"),
        "code_diff",
        serde_json::json!({"target":"npm:@fixture/example","from":"1.0","to":"9.0.0"}),
    );
    assert!(
        server
            .join()
            .unwrap()
            .starts_with("POST /v1/code/diff?fields=files%2Cresolution_details ")
    );
    assert_eq!(result["isError"], true);
    assert_eq!(
        result["content"][0]["text"],
        "The requested release is unavailable.\nComparison side: to\n\nRetry code_diff with to=\"2.0.0\"."
    );
}

fn initialize_mcp(input: &mut impl Write, output: &mut std::io::Lines<impl BufRead>) {
    writeln!(input, "{}", serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"wire","version":"1"}}})).unwrap();
    let response: Value = serde_json::from_str(&output.next().unwrap().unwrap()).unwrap();
    assert_eq!(response["id"], 1);
    writeln!(
        input,
        r#"{{"jsonrpc":"2.0","method":"notifications/initialized"}}"#
    )
    .unwrap();
}

fn call_mcp_tool(command: &mut Command, name: &str, arguments: Value) -> Value {
    let mut child = command
        .args(["mcp", "start"])
        .env("GITHITS_DISABLE_SKILL_UPDATE", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
    initialize_mcp(&mut input, &mut output);
    writeln!(input, "{}", serde_json::json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":name,"arguments":arguments}})).unwrap();
    let response: Value = serde_json::from_str(&output.next().unwrap().unwrap()).unwrap();
    drop(input);
    assert!(child.wait().unwrap().success());
    assert_eq!(response["id"], 2);
    response["result"].clone()
}

#[test]
fn upgrade_review_generation_reasons_and_follow_ups_match_across_cli_and_mcp() {
    let name = "example.org/packages/a-package-with-a-long-name-for-command-wrapping";
    let target = format!("go:{name}@v2.0.0");
    let spec = format!("go:{name}@v1.0.0..v2.0.0");
    let coverage: Vec<_> = [
        ("v2.0.0", "pending", "generating"),
        ("v1.9.0", "pending", "generating"),
        ("v1.8.0", "pending", "future_pending_a"),
        ("v1.7.0", "pending", "future_pending_b"),
        ("v1.6.0", "not_generated", "no_step"),
        ("v1.5.0", "generated", ""),
    ]
    .map(|(version, status, reason)| {
        json!({
            "version": version, "status": "without_notes", "statements_total": 0,
            "statements_assessed": 0, "statements_not_assessed": 0, "statements_no_impact": 0,
            "statements_unclassified": 0, "generation": {"status": status, "reason": reason}
        })
    })
    .into();
    let body = json!({"total":1,"reviews":[{
        "registry":"go","name":name,"current_version":"v1.0.0",
        "target_version":"v2.0.0","version_delta":"major",
        "unknown_details":[{"section":"target_vulnerabilities","code":"vulnerability_checks_incomplete",
            "message":"Some checks are still running."}],
        "changelog_statements":{"total_count":0,"matching_count":0,"coverage":coverage,"items":[]},
        "risk_coverage":{"versions_classified":0,"versions_not_assessed":0,"versions_without_notes":6,
            "versions_unparseable":0,"items_no_impact":0,"items_must_act_confident":0,
            "items_must_act_ambiguous":0,"items_should_know_confident":0,
            "items_should_know_ambiguous":0,"items_unclassified":0},
        "migration_guides":[],
        "security":{
            "target":{"version":"v2.0.0","assessment_status":"affected","affected_count":1,
                "unknown_count":1,"non_affecting_count":0,"all_count":2,"advisories":[]},
            "current":{"version":"v1.0.0","assessment_status":"unsupported","affected_count":0,
                "unknown_count":1,"non_affecting_count":0,"all_count":1,"advisories":[]}
        }
    }]}).to_string();
    let fixture = || {
        let (url, server) = api_fixture_server("200 OK", body.clone());
        let mut command = without_npm_update_check();
        command
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
        (command, server)
    };
    for (verbose, json_format) in [(false, false), (true, false), (false, true), (true, true)] {
        // Compact JSON counts advisories, so it reads no assessment of each.
        let assessment = verbose || !json_format;
        let assert_selection = |request: &str| {
            let route = request.lines().next().unwrap();
            assert!(route.starts_with("POST /v1/package-upgrade-reviews?"));
            assert!(route.contains("resolved_versions"), "{route}");
            assert_eq!(
                route.contains("security.direct.assessment"),
                assessment,
                "{route}"
            );
        };
        let (mut command, server) = fixture();
        let output = command
            .args(["pkg", "upgrade-review", &spec])
            .args(verbose.then_some("--verbose"))
            .args(json_format.then_some("--json"))
            .output()
            .unwrap();
        assert_selection(&server.join().unwrap());
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let cli = String::from_utf8(output.stdout).unwrap();
        let (mut command, server) = fixture();
        let mcp_result = call_mcp_tool(
            &mut command,
            "pkg_upgrade_review",
            json!({
                "registry":"go","package_name":name,"current_version":"v1.0.0",
                "target_version":"v2.0.0","verbose":verbose,"format":if json_format {"json"} else {"text"}
            }),
        );
        assert_selection(&server.join().unwrap());
        assert_ne!(mcp_result["isError"], true, "{mcp_result}");
        let mcp = mcp_result["content"][0]["text"].as_str().unwrap();
        if json_format {
            let cli: Value = serde_json::from_str(&cli).unwrap();
            assert_eq!(cli, serde_json::from_str::<Value>(mcp).unwrap());
            let notices = cli["reviews"][0]["changelog"]["analysis"]
                .as_array()
                .unwrap();
            let reasons: Vec<_> = notices
                .iter()
                .map(|row| row["reason"].as_str().unwrap())
                .collect();
            assert_eq!(
                reasons,
                if verbose {
                    vec![
                        "generating",
                        "generating",
                        "future_pending_a",
                        "future_pending_b",
                        "no_step",
                    ]
                } else {
                    assert_eq!(notices[0]["count"], 2);
                    vec![
                        "generating",
                        "future_pending_a",
                        "future_pending_b",
                        "no_step",
                    ]
                }
            );
            assert_eq!(
                cli["reviews"][0]["unknownDetails"][0]["code"],
                "vulnerability_checks_incomplete"
            );
            continue;
        }
        let cli_retry = format!("githits pkg changelog {target}");
        let mcp_retry = format!("pkg_changelog {}", json!({"target":target}));
        let cli_advisories = format!("githits pkg vulns {target}");
        let mcp_advisories = format!("pkg_vulns target={}", json!(target));
        for (text, retry, advisories, scope) in [
            (&*cli, cli_retry, cli_advisories, "--scope unknown"),
            (mcp, mcp_retry, mcp_advisories, "advisory_scope=\"unknown\""),
        ] {
            assert!(!text.contains("no_step") && !text.contains("future_pending"));
            assert!(!text.contains("vulnerability_checks_incomplete"));
            assert!(
                text.lines()
                    .any(|line| line.trim_start() == format!("Please retry later with {retry}")),
                "{text}"
            );
            assert!(
                text.lines()
                    .any(|line| line == format!("    Try: {advisories} {scope}")),
                "{text}"
            );
            let prose = text.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(prose.contains("no dated release pair to compare"));
            assert!(prose.contains("target vulnerabilities: Some checks are still running."));
            assert!(prose.contains(
                "1 of 1 advisory not evaluable; vulnerability data unavailable for this package assessment"
            ));
            if verbose {
                assert!(prose.contains("No actionable statements (generated from commits)."));
            } else {
                assert!(
                    text.contains(
                        "Target coverage incomplete\n    1 of 2 advisories not evaluable."
                    )
                );
                assert_eq!(
                    prose
                        .matches("GitHits didn't finish checking the commits.")
                        .count(),
                    1
                );
                assert!(
                    text.lines()
                        .any(|line| line == format!("Target advisories: {advisories}"))
                );
            }
        }
    }
}

#[test]
fn pub_upgrade_review_replays_the_same_default_request_on_both_hosts() {
    let response = json!({"total":1,"reviews":[{
        "registry":"pub","name":"http","current_version":"1.5.0","target_version":"1.6.0",
        "version_delta":"minor","unknown_details":[],"migration_guides":[],
        "changelog_statements":{"total_count":0,"matching_count":0,"coverage":[],"items":[]},
        "risk_coverage":{"versions_classified":0,"versions_not_assessed":0,
            "versions_without_notes":0,"versions_unparseable":0,"items_no_impact":0,
            "items_must_act_confident":0,"items_must_act_ambiguous":0,
            "items_should_know_confident":0,"items_should_know_ambiguous":0,"items_unclassified":0}
    }]});
    for mcp in [false, true] {
        let (url, server) = api_fixture_server("200 OK", response.to_string());
        let mut command = without_npm_update_check();
        command
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
        let text = if mcp {
            let reply = call_mcp_tool(
                &mut command,
                "pkg_upgrade_review",
                json!({
                    "registry":"pub","package_name":"http","current_version":"1.5.0","target_version":"1.6.0"
                }),
            );
            assert_ne!(reply["isError"], true);
            reply["content"][0]["text"].as_str().unwrap().to_owned()
        } else {
            let output = command
                .args(["pkg", "upgrade-review", "pub:http@1.5.0..1.6.0"])
                .output()
                .unwrap();
            assert!(output.status.success());
            String::from_utf8(output.stdout).unwrap()
        };
        assert!(text.contains("pub:http 1.5.0 -> 1.6.0 (minor)"), "{text}");
        let request = server.join().unwrap();
        let (headers, body) = request.split_once("\r\n\r\n").unwrap();
        let route = headers.lines().next().unwrap();
        assert!(route.starts_with("POST /v1/package-upgrade-reviews?"));
        assert!(route.contains("security.transitive"));
        assert_eq!(
            serde_json::from_str::<Value>(body).unwrap()["packages"],
            json!([{
                "registry":"pub","name":"http","current_version":"1.5.0","target_version":"1.6.0"
            }])
        );
    }
}

#[test]
fn zig_vulnerability_report_is_rejected_by_cli_and_mcp() {
    let expected: Value = serde_json::from_str(include_str!(
        "../../githits-api/tests/fixtures/unsupported-zig-vulnerability.json"
    ))
    .unwrap();
    let command = || {
        let mut command = without_npm_update_check();
        command
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
        command
    };
    for spec in ["zig:foo", "zig:foo@v1.0.0"] {
        let output = command()
            .env("GITHITS_ENV", "invalid-mode")
            .env_remove("GITHITS_API_TOKEN")
            .args(["pkg", "vulns", spec, "--json"])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stderr).unwrap(),
            expected
        );

        let result = call_mcp_tool(
            &mut command(),
            "pkg_vulns",
            serde_json::json!({"target":spec,"format":"json"}),
        );
        assert_eq!(result["isError"], true);
        let response: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(response, expected);
    }
}

#[test]
fn pypi_bundled_evidence_reaches_cli_and_mcp() {
    use serde_json::json;

    for (name, version, component, component_version, basis, flag, proof) in [
        (
            "cryptography",
            "50.0.0",
            "OpenSSL",
            "4.0.1",
            "declared_source_release",
            "downstream_patch_state",
            "package declares this source release, upstream commit 0123456789ab, vendor patches not checked",
        ),
        (
            "sqlite-wheel-fixture",
            "1.0.0",
            "SQLite",
            "3.51.0",
            "verified_native_identity",
            "optional_feature_applicability",
            "identified from the binary, upstream commit 0123456789ab, requires an optional feature that may be disabled",
        ),
    ] {
        let target = format!("pypi:{name}@{version}");
        let artifact = format!("{name}-{version}-fixture.whl");
        let commit = "0123456789abcdef0123456789abcdef01234567";
        let next_step = "Check the publisher's affected releases.";
        let diverged_reason = "The advisory supplies a release range, but it does not settle all recorded Git boundaries.";
        let retry_at = "2026-12-10T18:30:00+02:00";
        let advisory_retry_at = "2026-12-10T19:45:00+02:00";
        let mut coverage_gaps: Vec<_> = ["CVE-2025-9230", "CVE-2026-2673", "CVE-fixture"]
            .into_iter()
            .filter(|_| name == "cryptography")
            .map(|id| {
                json!({
                    "advisory_count":null,"sample_advisory_ids":null,"check":"shipped_components","reason":"diverged_git_fix_boundary",
                    "message":diverged_reason,
                    "next_step":next_step,"retry_at":(id == "CVE-fixture").then_some(advisory_retry_at),
                    "advisory_id":id,
                })
            })
            .collect();
        let importing_message =
            "GitHits is still importing CVE List package claims. Current findings are shown.";
        let importing_step = "Retry when the import finishes.";
        let new_gap_message = "The release archive check could not establish component ownership.";
        let new_gap_step = "Verify the component's publisher.";
        if name == "cryptography" {
            coverage_gaps.push(json!({
                "advisory_count":null,"sample_advisory_ids":null,"check":"cve_list_package_claims","reason":"projection_incomplete",
                "message":importing_message,"next_step":importing_step,"retry_at":retry_at,"advisory_id":null,
            }));
            coverage_gaps.push(json!({
                "advisory_count":null,"sample_advisory_ids":null,"check":"package_version_ranges","reason":"invalid_range",
                "message":"The package version range could not be evaluated.","next_step":next_step,
                "retry_at":null,"advisory_id":null,
            }));
            coverage_gaps.extend([
                json!({
                    "advisory_count":null,"sample_advisory_ids":null,"check":"package_version_ranges","reason":"invalid_range","advisory_id":"CVE-2026-144970",
                    "message":"An advisory range for this release could not be evaluated.","next_step":next_step,"retry_at":null,
                }),
                json!({
                    "advisory_count":null,"sample_advisory_ids":null,"check":"shipped_components","reason":"related_component_unproved","advisory_id":"CVE-2026-144970",
                    "message":"The affected component's inclusion is unverified.","next_step":next_step,"retry_at":null,
                }),
            ]);
            coverage_gaps.extend(["CVE-fixture-future", "CVE-fixture-other"].map(|id| {
                json!({
                    "advisory_count":null,"sample_advisory_ids":null,"check":"shipped_components","reason":"unknown_registry_observation",
                    "message":format!("{id} — {new_gap_message}"),"next_step":new_gap_step,"advisory_id":id,"retry_at":null,
                })
            }));
        }
        let (score, score_type, band) = if name == "cryptography" {
            (Some(8.5), Some("CVSS_V3"), "high")
        } else {
            (None, None, "unscored")
        };
        let mut first = json!({
            "package":{"registry":"pypi","name":name,"version":version},
            "filters":{"advisory_scope":"affected","include_withdrawn":false,"include_bundled_only_findings":false},
            "vulnerabilities":{
                "summary":{
                    "affected_vulnerability_count":1,"regular_affected_vulnerability_count":0,
                    "bundled_group_count":1,"bundled_advisory_count":1,"non_affecting_vulnerability_count":0,
                    "all_vulnerability_count":1,"unknown_vulnerability_count":0,"current_version_affected":true,
                    "assessment_status":"affected","assessment_reasons":[],
                },
                "advisories":{"entries":[],"page_info":{"total_count":0,"has_next_page":false}},
                "upgrade_guidance":{
                    "status":"no_fixed_upstream_release","coverage_gaps":[],"candidates":[],
                    "upstream_releases":[{"component":component,"advisory_ids":["OSV-fixture"],"newest_release":"5.0","fixed_release":null,"checked_at":"2026-12-15T00:00:00Z"}]
                },
                "bundled":{"groups":[{
                    "component":component,"component_version":component_version,"platform":"linux-x64",
                    "artifact_path":artifact,"artifact_digest":"sha256:fixture","match_basis":basis,
                    "uncertainty_flags":[flag],"upstream_commit":commit,
                    "member_paths":["package/.libs/component.so"],"advisory_count":1,"advisory_ids":["OSV-fixture"],
                    "component_severity":{
                        "highest_score":score,
                        "scores":[{"band":band,"score":score,"score_type":score_type,"advisory_ids":["OSV-fixture"]}],
                    },
                }],"advisories":{"entries":[{
                    "osv_id":"OSV-fixture","advisory_publications":[],"matches":{"entries":[{
                        "group_index":0,"advisory_id":"CVE-original","source":"cve_list",
                        "members":[{"member_index":0,"matched_symbol_count":2}],
                        "verified_replacement_version":"9.9.9","complete":true
                    }]},
                }],"next_cursor":null}},
            },
        });
        if !coverage_gaps.is_empty() {
            first["vulnerabilities"]["summary"]["coverage_gaps"] = json!(coverage_gaps);
        }
        let mut combined = first.clone();
        combined["filters"]["include_bundled_only_findings"] = json!(true);
        combined["vulnerabilities"] = json!({
            "advisories":{
                "entries":[{
                    "osv_id":"OSV-fixture","affects_inspected_version":true,"assessment_status":"affected",
                    "assessment_reasons":[],"matched_affected_version_ranges":[],"duplicate_ids":[],
                }],
                "page_info":{"total_count":1,"has_next_page":false},
            },
        });
        for (as_json, verbose) in [(false, false), (true, false), (false, true), (true, true)] {
            let mut outputs = Vec::new();
            for mcp in [false, true] {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let url = format!("http://{}", listener.local_addr().unwrap());
                let first = first.to_string();
                let combined = combined.to_string();
                let request_prefix = format!("GET /v1/packages/pypi/{name}/vulnerabilities?");
                let server = std::thread::spawn(move || {
                    let mut client = accept_fixture_client(&listener);
                    let request = read_request(&mut client);
                    assert!(request.starts_with(&request_prefix));
                    assert!(request.contains("vulnerabilities.bundled"));
                    assert!(request.contains("vulnerabilities.upgrade_guidance"));
                    assert!(request.contains("vulnerabilities.upgrade_paths.details"));
                    assert_eq!(
                        request.contains("vulnerabilities.upgrade_guidance.profiles"),
                        !as_json || verbose
                    );
                    // Every layout reads the component rows. Verbose text and
                    // JSON add their reasons, and the checks of each upgrade.
                    let fields = request.split_once("fields=").unwrap().1;
                    let fields = fields.split(['&', ' ']).next().unwrap().replace("%2C", ",");
                    let selects = |name| fields.split(',').any(|field| field == name);
                    assert!(selects("vulnerabilities.components"));
                    assert_eq!(
                        selects("vulnerabilities.components.details"),
                        as_json || verbose
                    );
                    assert_eq!(
                        selects("vulnerabilities.upgrade_guidance.coverage"),
                        as_json || verbose
                    );
                    // Only verbose layouts say what each advisory matches.
                    assert_eq!(selects("vulnerabilities.bundled.details"), verbose);
                    assert_eq!(selects("vulnerabilities.evidence.references"), verbose);
                    assert_eq!(selects("vulnerabilities.evidence"), !verbose);
                    // Only full JSON lists the claims that no conflict names.
                    let claims = verbose && as_json;
                    assert_eq!(selects("vulnerabilities.analysis.claims"), claims);
                    assert_eq!(selects("vulnerabilities.analysis"), !claims);
                    assert!(request.contains("include_bundled_only_findings=false"));
                    respond(&mut client, "200 OK", &first);
                    // JSON adds the dates and aliases of the records.
                    if verbose && as_json {
                        let mut client = accept_fixture_client(&listener);
                        let request = read_request(&mut client);
                        assert!(request.starts_with(&request_prefix));
                        assert!(request.contains("include_bundled_only_findings=true"));
                        assert!(!request.contains("vulnerabilities.upgrade_guidance"));
                        assert!(!request.contains("vulnerabilities.components"));
                        respond(&mut client, "200 OK", &combined);
                    }
                });
                let mut command = without_npm_update_check();
                command
                    .env("GITHITS_ENV", "prod")
                    .env("GITHITS_PUBLIC_API_URL", url)
                    .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
                    .env("NO_COLOR", "1")
                    .env("COLUMNS", "72");
                let output = if mcp {
                    let format = if as_json { "json" } else { "text" };
                    let result = call_mcp_tool(
                        &mut command,
                        "pkg_vulns",
                        json!({
                            "target":target,"format":format,"verbose":verbose,
                        }),
                    );
                    assert_ne!(result["isError"], true, "{result}");
                    result["content"][0]["text"].as_str().unwrap().to_owned()
                } else {
                    command.args(["pkg", "vulns", &target]);
                    if as_json {
                        command.arg("--json");
                    }
                    if verbose {
                        command.arg("--verbose");
                    }
                    let output = command.output().unwrap();
                    assert!(
                        output.status.success(),
                        "{}",
                        String::from_utf8_lossy(&output.stderr)
                    );
                    String::from_utf8(output.stdout).unwrap()
                };
                server.join().unwrap();
                outputs.push(output);
            }
            if as_json {
                let cli: Value = serde_json::from_str(&outputs[0]).unwrap();
                let mcp: Value = serde_json::from_str(&outputs[1]).unwrap();
                assert_eq!(cli, mcp);
                assert_eq!(cli["summary"]["regularAffectedVulnerabilityCount"], 0);
                if name == "cryptography" && verbose {
                    let gaps = cli["summary"]["coverageGaps"].as_array().unwrap();
                    assert_eq!(gaps.len(), coverage_gaps.len());
                    for (projected, wire) in gaps.iter().zip(&coverage_gaps) {
                        let mut expected = json!({
                            "check":wire["check"],"reason":wire["reason"],
                            "message":wire["message"],"nextStep":wire["next_step"],
                            "undecidedAdvisoryIds":null,
                        });
                        for (source, field) in
                            [("retry_at", "retryAt"), ("advisory_id", "advisoryId")]
                        {
                            if !wire[source].is_null() {
                                expected[field] = wire[source].clone();
                            }
                        }
                        assert_eq!(*projected, expected);
                    }
                } else {
                    assert!(cli["summary"].get("coverageGaps").is_none());
                    if name == "cryptography" {
                        assert_eq!(
                            cli["summary"]["coverageGapCounts"],
                            json!([
                                {"check":"cve_list_package_claims","reason":"projection_incomplete","count":1,"undecidedAdvisoryIds":null},
                                {"check":"package_version_ranges","reason":"invalid_range","count":2,"undecidedAdvisoryIds":null,"advisoryIds":["CVE-2026-144970"]},
                                {"check":"shipped_components","reason":"diverged_git_fix_boundary","count":3,"undecidedAdvisoryIds":null,"advisoryIds":["CVE-2025-9230","CVE-2026-2673","CVE-fixture"]},
                                {"check":"shipped_components","reason":"related_component_unproved","count":1,"undecidedAdvisoryIds":null,"advisoryIds":["CVE-2026-144970"]},
                                {"check":"shipped_components","reason":"unknown_registry_observation","count":2,"undecidedAdvisoryIds":null,"advisoryIds":["CVE-fixture-future","CVE-fixture-other"]}
                            ])
                        );
                    }
                }
                assert!(cli.get("advisories").is_none());
                let guidance = &cli["bundledUpgradeGuidance"];
                assert_eq!(guidance["status"], "NO_FIXED_UPSTREAM_RELEASE");
                assert_eq!(
                    guidance["upstreamReleases"][0].get("fixedRelease"),
                    Some(&Value::Null)
                );
                assert_eq!(
                    guidance["upstreamReleases"][0]["advisoryIds"],
                    json!(["OSV-fixture"])
                );
                let group = &cli["bundledAdvisoryGroups"][0];
                assert_eq!(group["memberPaths"], json!(["package/.libs/component.so"]));
                assert_eq!(group["matchBasis"], basis.to_ascii_uppercase());
                assert_eq!(
                    group["uncertaintyFlags"],
                    json!([flag.to_ascii_uppercase()])
                );
                assert_eq!(group["upstreamCommit"], commit);
                assert_eq!(group["artifactDigest"], "sha256:fixture");
                if verbose {
                    assert!(group.get("componentSeverity").is_none());
                    assert_eq!(
                        group["componentSeveritySummary"]["highestScore"],
                        json!(score)
                    );
                    assert_eq!(group["componentSeveritySummary"][band], 1);
                    assert_eq!(
                        group["advisories"],
                        json!([{
                            "id":"OSV-fixture","severityScore":score,"severityType":score_type,
                            "severityBand":band.to_ascii_uppercase(),
                            "matches":[{
                                "sourceId":"CVE-original","sourcePublisher":"CVE_LIST",
                                "members":[{"path":"package/.libs/component.so","matchedSymbolCount":2}],
                                "replacement":{"version":"9.9.9"}
                            }]
                        }])
                    );
                } else {
                    assert!(group.get("advisories").is_none());
                    assert!(group.get("componentSeveritySummary").is_none());
                    assert_eq!(
                        group["componentSeverity"],
                        json!({
                            "highestScore":score,
                            "scores":[{"band":band,"score":score,"scoreType":score_type,"advisoryIds":["OSV-fixture"]}],
                        })
                    );
                }
            } else {
                for (index, output) in outputs.into_iter().enumerate() {
                    let cli = index == 0;
                    let flat = output.split_whitespace().collect::<Vec<_>>().join(" ");
                    let band = if name == "cryptography" {
                        "high"
                    } else {
                        "unrated"
                    };
                    assert!(flat.contains(&format!(
                        "1 advisory affects bundled components (1 {band}); none are known to affect the package itself."
                    )), "{flat}");
                    assert!(flat.contains(&format!("{component} {component_version}")));
                    // Both modes state each check's reason, without its advisory's ID.
                    for gap in &coverage_gaps {
                        let message = gap["message"].as_str().unwrap();
                        let shown = match gap["advisory_id"].as_str() {
                            Some(id) => message.replace(&format!("{id} — "), ""),
                            None => message.to_owned(),
                        };
                        assert!(flat.contains(&shown), "{flat}");
                    }
                    // A group lists its IDs under its guidance. A single one labels it, or
                    // is a lookup in the CLI.
                    let group = |ids: &str, guidance: &str| {
                        if ids.contains(", ") {
                            format!("{guidance} IDs: {ids}")
                        } else if cli {
                            format!("{guidance} Details: githits vulns {ids}")
                        } else {
                            format!("{ids}: {guidance}")
                        }
                    };
                    // Identical backend messages group; each states its reason.
                    let diverged = diverged_reason;
                    if name == "cryptography" {
                        assert!(flat.contains(&group(
                            "CVE-2025-9230, CVE-2026-2673",
                            &format!("{diverged} {next_step}")
                        )));
                    }
                    if name == "cryptography" {
                        assert!(flat.contains("undecided advisories"), "{flat}");
                        // A check of no advisory comes under the release, after the advisories.
                        assert!(
                            flat.contains(&format!(
                                "Incomplete checks for this release {importing_message}"
                            )),
                            "{output}"
                        );
                        assert!(
                            flat.contains(&group(
                                "CVE-fixture",
                                &format!(
                                    "{diverged} {} (retry after {}).",
                                    next_step.trim_end_matches('.'),
                                    if verbose {
                                        advisory_retry_at
                                    } else {
                                        "2026-12-10 17:45 UTC"
                                    }
                                )
                            )),
                            "{output}"
                        );
                        assert!(flat.contains(&format!(
                            "{importing_message} Retry when the import finishes (retry after {}).",
                            if verbose {
                                retry_at
                            } else {
                                "2026-12-10 16:30 UTC"
                            }
                        )));
                        assert!(flat.contains(&group(
                            "CVE-fixture-future, CVE-fixture-other",
                            &format!("{new_gap_message} {new_gap_step}")
                        )));
                        assert!(flat.contains(&format!(
                            "The package version range could not be evaluated. {next_step}"
                        )));
                        // One advisory's reasons share their next step once.
                        let combined = format!(
                            "An advisory range for this release could not be evaluated. The affected component's inclusion is unverified. {next_step}"
                        );
                        assert!(flat.contains(&group("CVE-2026-144970", &combined)));
                        assert_eq!(flat.matches("CVE-2026-144970").count(), 1);
                        let report_wide_start = flat.find(importing_message).unwrap();
                        assert!(flat.find(&combined).unwrap() < report_wide_start);
                        assert!(flat.find(new_gap_message).unwrap() < report_wide_start);
                        assert!(!flat.contains("1 (CVE-"));
                        assert!(!flat.contains("Fix status uncertain"));
                        assert!(!flat.contains("projection incomplete"));
                    }
                    assert_eq!(
                        flat.contains(&format!("No fix yet: {component} has none through 5.0")),
                        !verbose
                    );
                    assert_eq!(flat.contains("checked 2026-12-15"), verbose);
                    assert_eq!(flat.contains(&artifact), verbose);
                    assert_eq!(flat.contains("File: package/.libs/component.so"), verbose);
                    if name == "cryptography" {
                        assert!(flat.contains(if verbose {
                            "1 advisory: 1 high (highest 8.5)"
                        } else {
                            "1 advisory, 1 high (highest 8.5)"
                        }));
                        assert_eq!(flat.contains("high 8.5"), verbose);
                    } else {
                        assert!(flat.contains(if verbose {
                            "1 advisory: 1 unrated"
                        } else {
                            "1 advisory, 1 unrated"
                        }));
                    }
                    for (i, phrase) in proof.split(", ").enumerate() {
                        assert_eq!(
                            flat.to_lowercase().contains(phrase),
                            verbose || (i > 0 && !phrase.starts_with("upstream commit"))
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn cli_reports_terms_acceptance_in_text_and_json() {
    let message = "Terms acceptance required. Run `githits settings terms accept`, then retry.";
    let cases: [(&[&str], &str); 4] = [
        (
            &["code", "diff", "npm:express", "4.18.1..4.18.2"],
            "POST /v1/code/diff?",
        ),
        (&["read", "npm:express", "README.md"], "GET /v1/read?"),
        (
            &["pkg", "info", "npm:express"],
            "GET /v1/packages/npm/express?",
        ),
        (
            &["pkg", "deps", "npm:express@4.21.2"],
            "GET /v1/packages/npm/express/dependencies?",
        ),
    ];
    for (args, request) in cases {
        for json in [false, true] {
            let (url, server) = api_fixture_server(
                "403 Forbidden",
                r#"{"code":"TERMS_ACCEPTANCE_REQUIRED","detail":"Terms acceptance required.","terms_url":"https://example.test/terms","acceptance_url":"https://example.test/accept"}"#,
            );
            let mut command = without_npm_update_check();
            command
                .args(args)
                .env("GITHITS_ENV", "prod")
                .env("GITHITS_PUBLIC_API_URL", url)
                .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
            if json {
                command.arg("--json");
            }
            let output = command.output().unwrap();
            assert_eq!(output.status.code(), Some(1));
            assert!(output.stdout.is_empty());
            assert!(server.join().unwrap().starts_with(request));
            if json {
                let error: Value = serde_json::from_slice(&output.stderr).unwrap();
                assert_eq!(error["code"], "TERMS_ACCEPTANCE_REQUIRED");
                assert_eq!(error["error"], message);
                assert_eq!(error["details"]["action"], "githits settings terms accept");
                assert_eq!(error["details"]["termsUrl"], "https://example.test/terms");
                assert_eq!(
                    error["details"]["acceptanceUrl"],
                    "https://example.test/accept"
                );
            } else {
                assert_eq!(
                    String::from_utf8(output.stderr).unwrap(),
                    format!("{message}\n")
                );
            }
        }
    }
}

#[test]
fn pkg_info_batch_preserves_positions_partial_facets_and_registry_recovery() {
    let targets = [
        "npm:express",
        "npm:missing-fixture",
        "npm:express@4.21.2",
        "npm:express@4.21.2",
        "npm:express@999",
    ];
    let mut partial: Value = serde_json::from_str(EXPRESS).unwrap();
    partial["security"] = Value::Null;
    let complete: Value = serde_json::from_str(EXPRESS).unwrap();
    let (url,server)=api_fixture_server("200 OK",json!({"results":[
        {"index":0,"info":partial,"facet_errors":[{"facet":"security","code":"TIMEOUT","detail":"Assessment timed out.","retryable":true}]},
        {"index":1,"error":{"status":404,"code":"PACKAGE_NOT_FOUND"}},
        {"index":2,"info":complete},
        {"index":3,"info":complete},
        {"index":4,"error":{"status":404,"code":"VERSION_NOT_FOUND","latest_version":"5.3.0","detail":"Unknown release."}}
    ]}).to_string());
    let output = without_npm_update_check()
        .args(["pkg", "info", "--json"])
        .args(targets.into_iter().flat_map(|target| ["--package", target]))
        .env("GITHITS_ENV", "prod")
        .env("GITHITS_PUBLIC_API_URL", url)
        .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
        .env_remove("GITHITS_DEBUG")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stderr.is_empty());
    let request = server.join().unwrap();
    assert!(request.starts_with("POST /v1/packages/batch HTTP/1.1"));
    let body: Value = serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
    let posted = body["targets"].as_array().unwrap();
    assert_eq!(posted.len(), 5);
    assert_eq!(posted[2], posted[3]);
    assert_eq!(posted[4]["version"], "999");
    assert_eq!(posted[1]["name"], "missing-fixture");
    assert!(posted[0].get("version").is_none());
    let latest = posted[0]["fields"].as_str().unwrap();
    assert!(latest.contains("selected_version.recent_changelogs.body"));
    assert!(!latest.contains("version_recovery"));
    assert!(latest.contains("selected_version.registry_latest_difference"));
    for target in posted {
        let fields = target["fields"].as_str().unwrap();
        assert!(fields.contains("selected_version.license_info.evidence"));
        assert!(!fields.contains("selected_version.license_info.artifacts"));
        assert!(fields.contains("security.assessment"));
        assert!(fields.contains("security.severity"));
        assert!(fields.contains("security.components"));
        assert!(fields.contains("package.github_repository.availability"));
        assert!(fields.contains("security.coverage_gaps"));
        assert!(fields.contains("security.source_checks"));
        assert!(fields.contains("selected_version.registry_repository"));
    }
    let selected = posted[2]["fields"].as_str().unwrap();
    assert!(selected.contains("selected_version.changelog.body"));
    assert!(selected.contains("version_recovery"));
    assert!(!selected.contains("recent_changelogs"));
    assert!(selected.contains("selected_version.registry_latest_difference"));
    let payload: Value = serde_json::from_slice(&output.stdout).unwrap();
    let items = payload["results"].as_array().unwrap();
    assert_eq!(
        items
            .iter()
            .map(|item| item["target"].as_str().unwrap())
            .collect::<Vec<_>>(),
        targets
    );
    assert_eq!(items[1]["code"], "NOT_FOUND");
    assert_eq!(items[2], items[3]);
    assert_eq!(items[0]["info"]["version"], "4.21.2");
    assert_eq!(
        items[0]["info"]["securityError"],
        json!({"code":"TIMEOUT","message":"Assessment timed out.","retryable":true})
    );
    assert!(items[0]["info"].get("vulnerabilities").is_none());
    assert_eq!(items[4]["details"]["latestVersion"], "5.3.0");
    assert_eq!(
        items[4]["details"]["action"],
        "Try: githits pkg info npm:express@5.3.0 --json"
    );
}

#[test]
fn pkg_info_batch_reports_auth_and_access_failures_for_the_whole_call() {
    for (status, body, code) in [
        ("401 Unauthorized", "{}", "AUTH_REQUIRED"),
        ("403 Forbidden", "{}", "ACCESS_DENIED"),
        (
            "403 Forbidden",
            r#"{"code":"FORBIDDEN","detail":"Access is forbidden."}"#,
            "ACCESS_DENIED",
        ),
        (
            "403 Forbidden",
            r#"{"code":"TERMS_ACCEPTANCE_REQUIRED","detail":"Terms acceptance required."}"#,
            "TERMS_ACCEPTANCE_REQUIRED",
        ),
    ] {
        let (url, server) = api_fixture_server(status, body);
        let output = without_npm_update_check()
            .args([
                "pkg",
                "info",
                "--json",
                "--package",
                "npm:express",
                "--package",
                "npm:blocked-fixture",
            ])
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .env_remove("GITHITS_DEBUG")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], code);
        assert!(error.get("results").is_none());
        if code == "TERMS_ACCEPTANCE_REQUIRED" {
            assert_eq!(error["details"]["action"], "githits settings terms accept");
        }
        server.join().unwrap();
    }
}

#[test]
fn pkg_info_batch_rejects_mixed_inputs_and_over_limit_batches_before_requests() {
    let batch = ["--package", "npm:express"].repeat(31);
    for (args, expected) in [
        (
            &["npm:express", "--package", "npm:react"][..],
            "Pass a positional package spec or repeatable --package entries, not both.",
        ),
        (&batch, "Package info batches accept 1 to 30 targets."),
    ] {
        let output = without_npm_update_check()
            .args(["pkg", "info", "--json"])
            .args(args)
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .env_remove("GITHITS_DEBUG")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "INVALID_ARGUMENT");
        assert_eq!(error["error"], expected);
    }
}

#[test]
fn pkg_info_uses_the_public_api_override_and_keeps_stdout_machine_readable() {
    let (url, server) = api_fixture_server("200 OK", EXPRESS);
    let output = isolated_network_cli()
        .args(["pkg", "info", "npm:express@4.21.2", "--json"])
        .env("GITHITS_ENV", "dev")
        .env("GITHITS_PUBLIC_API_URL", url)
        .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
        .env("GITHITS_DEBUG", "http-request")
        .env("GITHITS_AGENT", "cli-fixture/1")
        .output()
        .unwrap();
    assert!(output.status.success());
    let payload: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(payload["results"].as_array().unwrap().len(), 1);
    assert_eq!(payload["results"][0]["target"], "npm:express@4.21.2");
    assert_eq!(payload["results"][0]["info"]["version"], "4.21.2");
    let diagnostics: Value = serde_json::from_slice(&output.stderr).unwrap();
    assert_eq!(diagnostics["method"], "GET");
    assert_eq!(diagnostics["path"], "/v1/packages/npm/express");
    assert_eq!(diagnostics["status"], 200);
    assert_eq!(diagnostics["responseBytes"], EXPRESS.len());
    let parent_digest = Sha256::digest(std::process::id().to_string().as_bytes());
    let session = format!(
        "{:016x}",
        u64::from_be_bytes(*parent_digest.first_chunk().unwrap())
    );
    let diagnostic_text = String::from_utf8(output.stderr).unwrap();
    for private in ["local-cli-wire-fixture", "cli-fixture/1", &session] {
        assert!(!diagnostic_text.contains(private));
    }
    let request = server.join().unwrap();
    assert!(request.starts_with("GET /v1/packages/npm/express?"));
    assert!(request.contains("version=4.21.2"));
    assert!(request.contains("selected_version.license_info.evidence"));
    assert!(!request.contains("selected_version.license_info.artifacts"));
    assert!(request.contains("security.assessment"));
    assert!(request.contains("security.severity"));
    assert!(request.contains("security.components"));
    assert!(request.contains("package.github_repository.availability"));
    assert!(request.contains("security.coverage_gaps"));
    assert!(request.contains("security.source_checks"));
    assert!(request.contains("selected_version.registry_repository"));
    assert!(request.contains("selected_version.registry_latest_difference"));
    assert!(request.contains("selected_version.changelog.body"));
    assert_eq!(
        request_header(&request, "x-githits-client-name"),
        Some("githits-cli")
    );
    assert_eq!(
        request_header(&request, "x-githits-client-version"),
        Some(expected_version())
    );
    assert_eq!(
        request_header(&request, "x-githits-session-id"),
        Some(session.as_str())
    );
    assert_eq!(
        request_header(&request, "x-githits-agent"),
        Some("cli-fixture/1")
    );
}

#[test]
fn pkg_info_json_reports_a_lookup_failure_in_stdout_with_exit_status_one() {
    for (status, body, code, target_error) in [
        (
            "404 Not Found",
            r#"{"code":"PACKAGE_NOT_FOUND"}"#,
            "NOT_FOUND",
            true,
        ),
        (
            "404 Not Found",
            r#"{"code":"PACKAGE_NOT_FOUND","reason":"registry_withdrawn","detail":"Removed from registry."}"#,
            "NOT_FOUND",
            true,
        ),
        (
            "404 Not Found",
            r#"{"code":"NO_CURRENT_RELEASE"}"#,
            "BACKEND_ERROR",
            true,
        ),
        (
            "502 Bad Gateway",
            r#"{"code":"UPSTREAM_ERROR"}"#,
            "BACKEND_ERROR",
            true,
        ),
        ("502 Bad Gateway", "", "BACKEND_ERROR", false),
    ] {
        let (url, server) = api_fixture_server(status, body);
        let output = without_npm_update_check()
            .args(["pkg", "info", "npm:missing-fixture", "--json"])
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .env_remove("GITHITS_DEBUG")
            .output()
            .unwrap();
        server.join().unwrap();
        assert_eq!(output.status.code(), Some(1));
        if target_error {
            assert!(output.stderr.is_empty());
            let payload: Value = serde_json::from_slice(&output.stdout).unwrap();
            assert_eq!(payload["results"].as_array().unwrap().len(), 1);
            assert_eq!(payload["results"][0]["target"], "npm:missing-fixture");
            assert_eq!(payload["results"][0]["code"], code);
            if body.contains("registry_withdrawn") {
                assert_eq!(payload["results"][0]["error"], "Removed from registry.");
                assert_eq!(
                    payload["results"][0]["details"]["reason"],
                    "registry_withdrawn"
                );
            }
            if body.contains("NO_CURRENT_RELEASE") {
                assert_eq!(
                    String::from_utf8_lossy(&output.stdout).trim_end(),
                    concat!(
                        r#"{"results":[{"target":"npm:missing-fixture","#,
                        r#""error":"The package has no current release. Request an exact published version.","#,
                        r#""code":"BACKEND_ERROR","retryable":false,"details":{"graphqlCode":"NO_CURRENT_RELEASE"}}]}"#
                    )
                );
            }
        } else {
            assert!(output.stdout.is_empty());
            let payload: Value = serde_json::from_slice(&output.stderr).unwrap();
            assert_eq!(payload["code"], code);
        }
    }
}

#[test]
fn help_and_version_are_available_with_invalid_network_configuration() {
    for args in [vec!["--help"], vec!["pkg", "info", "--help"]] {
        let output = without_npm_update_check()
            .args(args)
            .env("GITHITS_ENV", "wrong")
            .env("GITHITS_PUBLIC_API_URL", "wrong")
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(!output.stdout.is_empty());
        assert!(output.stderr.is_empty());
    }
}

/// TypeScript prints the bare version at the root and in every subcommand.
#[test]
fn version_is_bare_and_an_operand_after_the_delimiter() {
    let run = |args: &[&str]| {
        without_npm_update_check()
            .args(args)
            .env("GITHITS_ENV", "wrong")
            .env("GITHITS_PUBLIC_API_URL", "wrong")
            .output()
            .unwrap()
    };
    for args in [
        &["--version"][..],
        &["-V"],
        &["--no-color", "-V"],
        &["grep", "-V"],
        &["pkg", "vulns", "npm:x", "--version"],
        &["grep", "needle", "npm:x", "--path", "--version"],
    ] {
        let output = run(args);
        assert!(output.status.success(), "{args:?}");
        assert!(output.stderr.is_empty(), "{args:?}");
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            concat!(env!("CARGO_PKG_VERSION"), "\n"),
            "{args:?}"
        );
    }
    for args in [
        &["pkg", "vulns", "--", "-V"][..],
        &["grep", "needle", "npm:x", "--path=--version"],
    ] {
        let operand = run(args);
        assert_eq!(operand.status.code(), Some(1), "{args:?}");
        assert!(operand.stdout.is_empty(), "{args:?}");
    }
}

/// TypeScript accepts a repeated flag, and the last repeated value wins.
#[test]
fn repeated_options_are_accepted() {
    let body: Value = serde_json::from_str(EXPRESS).unwrap();
    let (url, server) = api_fixture_server("200 OK", body.to_string());
    let output = without_npm_update_check()
        .args(["pkg", "info", "npm:express@4.21.2"])
        .args(["--json", "--json", "--verbose", "--verbose"])
        .env("GITHITS_ENV", "prod")
        .env("GITHITS_PUBLIC_API_URL", url)
        .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
        .output()
        .unwrap();
    server.join().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let data: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(data["results"][0]["info"]["version"], "4.21.2", "{data}");
}

#[test]
fn list_cli_reports_invalid_operands_before_malformed_numeric_flags() {
    for (args, message) in [
        (vec!["", "--wait", "1ms"], "<target> is required."),
        (
            vec!["site:docs.example.test", "/", "/guide", "--limit", "bad"],
            "`/` cannot be combined with other site [paths...].",
        ),
        (
            vec!["npm:demo", "--wait", "1ms"],
            "--wait must be an integer from 0 to 210000.",
        ),
    ] {
        let output = without_npm_update_check()
            .args(["list", "--json"])
            .args(args)
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "INVALID_ARGUMENT");
        assert_eq!(error["error"], message);
    }
}

#[test]
fn search_cli_preserves_order_and_polls_the_exact_reference() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let pending = serde_json::json!({"completed":false,"status":"searching","search_ref":"fixture/with space","selected_fields":["results","sources","progress"],"query_warnings":[],"progress":{
            "targets_ready":1,"targets_total":2,"elapsed_ms":1,"query":"(router) AND (lang:typescript)","sources":["code"],"requested_sources":["code"],"filters":{},"requested_targets":[],"targets":[]
        }});
        let (mut client, _) = listener.accept().unwrap();
        let request = read_request(&mut client);
        assert!(request.starts_with("POST /v1/searches?fields="));
        let (_, body) = request.split_once("\r\n\r\n").unwrap();
        let body: Value = serde_json::from_str(body).unwrap();
        assert_eq!(
            body["targets"],
            serde_json::json!([
                {"registry":"npm","name":"express"},{"repo_url":"https://github.com/example/project","git_ref":"main"}
            ])
        );
        assert_eq!(body["query"], "(router) AND (lang:typescript)");
        assert_eq!(body["wait_timeout_ms"], 210000);
        assert_eq!(body["allow_partial_results"], false);
        respond(&mut client, "200 OK", &pending.to_string());
        let (mut client, _) = listener.accept().unwrap();
        let request = read_request(&mut client);
        assert!(request.starts_with("GET /v1/searches/fixture%2Fwith%20space?"));
        assert!(request.contains("wait_timeout_ms=210000"));
        respond(&mut client, "200 OK", &pending.to_string());
    });
    let run = |args: &[&str]| {
        let output = without_npm_update_check()
            .args(args)
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", &url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .env("GITHITS_DEBUG", "http-request")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(0));
        let diagnostic: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert!(
            diagnostic["path"]
                .as_str()
                .unwrap()
                .starts_with("/v1/searches")
        );
        assert!(
            !diagnostic["path"]
                .as_str()
                .unwrap()
                .contains("with%20space")
        );
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let start = run(&[
        "search",
        "router",
        "--in",
        "npm:express",
        "--in",
        "github:example/project@main",
        "--source",
        "code",
        "--lang",
        "typescript",
        "--no-allow-partial",
        "--wait",
        "210000",
        "--json",
    ]);
    let reference = start["searchRef"].as_str().unwrap();
    assert_eq!(reference, "fixture/with space");
    let status = run(&["search-status", reference, "--wait", "210000", "--json"]);
    assert_eq!(start["progress"], status["progress"]);
    assert_eq!(status["searchRef"], reference);
    server.join().unwrap();
}

#[test]
fn search_cli_explains_the_missing_scope_in_json() {
    let output = without_npm_update_check()
        .args(["search", "router", "--json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    let error: Value = serde_json::from_slice(&output.stderr).unwrap();
    assert_eq!(error["code"], "INVALID_ARGUMENT");
    assert_eq!(error["error"], "Provide at least one --in target.");
}

#[test]
fn dependency_cli_uses_typed_suggestions_and_replays_the_flags() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let (mut client, _) = listener.accept().unwrap();
        let request = read_request(&mut client);
        assert!(request.starts_with(concat!(
            "GET /v1/packages/npm/fixture/dependencies?version=9999.0.0",
            "&fields=dependencies.direct%2Cdependencies.transitive%2Cdependencies.issues&max_depth=2 HTTP/1.1"
        )));
        respond(
            &mut client,
            "404 Not Found",
            r#"{"code":"VERSION_NOT_FOUND","detail":"The requested release is unavailable.","available_package_versions":["1.2.3"]}"#,
        );
    });
    let output = without_npm_update_check()
        .args([
            "pkg",
            "deps",
            "--depth",
            "2",
            "npm:fixture@9999.0.0",
            "--issues",
            "--json",
        ])
        .env("GITHITS_ENV", "prod")
        .env("GITHITS_PUBLIC_API_URL", url)
        .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
        .env_remove("GITHITS_DEBUG")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    let error: Value = serde_json::from_slice(&output.stderr).unwrap();
    assert_eq!(error["code"], "VERSION_NOT_FOUND");
    assert_eq!(error["error"], "The requested release is unavailable.");
    assert_eq!(
        error["details"]["action"],
        "Try: githits pkg deps --depth 2 npm:fixture@1.2.3 --issues --json"
    );
    server.join().unwrap();
}

fn file_auth_cli(home: &std::path::Path, scope: &str) -> Command {
    let mut cli = Command::new(CLI);
    cli.env("HOME", home)
        .env("USERPROFILE", home)
        .env("APPDATA", home)
        .env("XDG_CONFIG_HOME", home)
        .env("GITHITS_ENV", "prod")
        .env("GITHITS_AUTH_STORAGE", "file")
        .env("GITHITS_MCP_URL", scope)
        .env_remove("GITHITS_API_TOKEN")
        .env_remove("GITHITS_PUBLIC_API_URL");
    cli
}

#[test]
fn missing_auth_names_the_selected_environment_in_text() {
    let home = tempfile::tempdir().unwrap();
    for (preset, override_url, expected) in [
        ("prod", None, None),
        (
            "dev",
            None,
            Some(("https://mcp-dev.githits.com", "the development")),
        ),
        (
            "dev",
            Some(
                "https://fixture-user:fixture-password@example.test/mcp?fixture-query#fixture-fragment",
            ),
            Some(("https://example.test/mcp", "a custom")),
        ),
        (
            "prod",
            Some("https://mcp.githits.com"),
            Some(("https://mcp.githits.com", "a custom")),
        ),
    ] {
        let mut cli = file_auth_cli(home.path(), "");
        cli.env("GITHITS_ENV", preset)
            .env("npm_lifecycle_event", "npx")
            .env_remove("GITHITS_MCP_URL");
        if let Some(url) = override_url {
            cli.env("GITHITS_MCP_URL", url);
        }
        let output = cli
            .args(["research", "How does routing work?"])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert!(stderr.starts_with("No local GitHits authentication token found."));
        assert!(stderr.contains("githits login"));
        match expected {
            Some((url, label)) => assert!(stderr.contains(&format!(
                "  Environment: {url}\n  You're using {label} environment.\n"
            ))),
            None => assert!(!stderr.contains("Environment:")),
        }
        assert!(!stderr.contains("fixture-"));
    }
}

fn oauth_test_server(
    responses: impl FnOnce(&str) -> Vec<(&'static str, String)>,
) -> (String, std::thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let responses = responses(&url);
    listener.set_nonblocking(true).unwrap();
    let server = std::thread::spawn(move || {
        responses
            .into_iter()
            .map(|(status, body)| {
                let deadline = Instant::now() + Duration::from_secs(8);
                let mut socket = loop {
                    match listener.accept() {
                        Ok((socket, _)) => break socket,
                        Err(error)
                            if error.kind() == ErrorKind::WouldBlock
                                && Instant::now() < deadline =>
                        {
                            std::thread::sleep(Duration::from_millis(5));
                        }
                        Err(error) => panic!("missing fake OAuth request: {error}"),
                    }
                };
                socket.set_nonblocking(false).unwrap();
                let request = read_request(&mut socket);
                respond(&mut socket, status, &body);
                request
            })
            .collect()
    });
    (url, server)
}

fn proxy_cli(home: &std::path::Path, proxy: &str) -> Command {
    let mut cli = file_auth_cli(home, "http://127.0.0.1:1");
    cli.env("npm_lifecycle_event", "npx")
        .env("HTTP_PROXY", proxy)
        .env("NO_PROXY", "")
        .env_remove("HTTPS_PROXY")
        .env_remove("ALL_PROXY");
    #[cfg(not(windows))]
    for key in ["http_proxy", "https_proxy", "no_proxy", "all_proxy"] {
        cli.env_remove(key);
    }
    cli
}

#[test]
fn proxy_configuration_is_lazy_and_redacted() {
    let home = tempfile::tempdir().unwrap();
    let cli = || {
        let mut cli = proxy_cli(
            home.path(),
            "ftp://hidden:private@localhost/secret?q#fragment",
        );
        cli.env("GITHITS_API_TOKEN", "fake-token")
            .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1");
        cli
    };
    let local = cli().args(["auth", "token"]).output().unwrap();
    assert!(local.status.success());
    assert_eq!(local.stdout, b"fake-token\n");
    let guide = call_mcp_tool(&mut cli(), "quick_start", serde_json::json!({}));
    assert!(guide["content"][0]["text"].is_string());
    let remote = cli()
        .args(["pkg", "info", "npm:express", "--json"])
        .output()
        .unwrap();
    assert_eq!(remote.status.code(), Some(1));
    let error: Value = serde_json::from_slice(&remote.stderr).unwrap();
    assert_eq!(
        error["error"].as_str().unwrap().to_ascii_uppercase(),
        "HTTP_PROXY MUST BE AN HTTP:// OR HTTPS:// PROXY URL."
    );
    assert!(!String::from_utf8_lossy(&remote.stderr).contains("hidden"));
}

#[test]
fn proxy_validation_precedes_login_storage_writes() {
    let home = tempfile::tempdir().unwrap();
    let store = home.path().join("githits/auth");
    save_auth_fixture(&store, "http://127.0.0.1:1", None);
    let result = proxy_cli(home.path(), "ftp://hidden:private@localhost/secret")
        .args(["login", "--no-browser", "--force"])
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(1));
    assert!(
        String::from_utf8_lossy(&result.stderr)
            .to_ascii_lowercase()
            .contains("http_proxy must be an http:// or https:// proxy url.")
    );
    assert!(result.stdout.is_empty());
    assert!(!store.join("metadata.json").exists());
}

#[test]
fn proxy_routes_oauth_and_accounts_requests() {
    let home = tempfile::tempdir().unwrap();
    let scope = "http://127.0.0.1:1";
    save_auth_fixture(
        &home.path().join("githits/auth"),
        scope,
        Some("2025-01-01T01:00:00.000Z"),
    );
    let (proxy, server) = oauth_test_server(|_| {
        vec![
            oauth_metadata(scope),
            (
                "200 OK",
                r#"{"access_token":"fake-fresh-access","expires_in":9000}"#.into(),
            ),
            ("503 Service Unavailable", "{}".into()),
        ]
    });
    let output = proxy_cli(home.path(), &proxy)
        .args(["auth", "token"])
        .output()
        .unwrap();
    assert_eq!(output.stdout, b"fake-fresh-access\n");
    let output = proxy_cli(home.path(), &proxy)
        .env("GITHITS_ACCOUNTS_URL", scope)
        .env("GITHITS_API_TOKEN", "fake-token")
        .args(["settings", "show", "--json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    let requests = server.join().unwrap();
    assert!(requests[0].starts_with(&format!(
        "GET {scope}/.well-known/oauth-authorization-server "
    )));
    assert!(requests[1].starts_with(&format!("POST {scope}/token ")));
    assert!(requests[2].starts_with(&format!("GET {scope}/functions/v1/settings/me ")));
}

#[test]
fn proxy_tunnels_https_api_with_http_fallback_and_redacts_failures() {
    let home = tempfile::tempdir().unwrap();
    let (proxy, server) =
        oauth_test_server(|_| vec![("407 Proxy Authentication Required", "{}".into())]);
    let proxy = format!(
        "{}/private-path?private-query#private-fragment",
        proxy.replace("http://", "http://private-user:private-pass@")
    );
    let output = proxy_cli(home.path(), &proxy)
        .env("GITHITS_PUBLIC_API_URL", "https://127.0.0.1:1")
        .env("ALL_PROXY", "http://127.0.0.1:1")
        .env("GITHITS_API_TOKEN", "fake-token")
        .env("GITHITS_DEBUG", "*")
        .args(["pkg", "info", "npm:express", "--json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(!String::from_utf8_lossy(&output.stderr).contains("private-"));
    let request = &server.join().unwrap()[0];
    assert!(request.starts_with("CONNECT 127.0.0.1:1 "));
    assert!(
        request
            .to_ascii_lowercase()
            .contains("proxy-authorization: basic ")
    );
    assert!(!request.contains("fake-token"));
}

#[cfg(target_os = "linux")]
#[test]
fn staged_refresh_preserves_trust_store_recovery() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    let url = "http://127.0.0.1:1";
    save_auth_fixture(
        &root.join("githits/auth"),
        url,
        Some("2025-01-01T01:00:00Z"),
    );
    std::fs::create_dir_all(root.join(".cline/data/settings")).unwrap();
    let output = Command::new(CLI)
        .env_clear()
        .current_dir(root)
        .env("HOME", root)
        .env("PATH", "/usr/bin:/bin")
        .env("XDG_CONFIG_HOME", root)
        .env("GITHITS_AUTH_STORAGE", "file")
        .env("GITHITS_MCP_URL", url)
        .env("SSL_CERT_FILE", root.join("missing.pem"))
        .env("SSL_CERT_DIR", ":")
        .env("npm_lifecycle_event", "npx")
        .args([
            "init",
            "--install-agents",
            "cline",
            "--no-guidance",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(output.status.success());
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    let auth = &report["auth"];
    assert_eq!(auth["status"], "not_checked");
    assert!(auth.get("command").is_none());
    let reason = auth["reason"].as_str().unwrap();
    assert!(reason.contains("SSL_CERT_FILE") && reason.contains("unset"));
    assert!(reason.ends_with("githits@latest auth status"));
}

#[test]
fn proxy_errors_precede_sign_in_and_expired_status() {
    let home = tempfile::tempdir().unwrap();
    let settings = proxy_cli(home.path(), "wrong")
        .args(["settings", "show", "--json"])
        .output()
        .unwrap();
    let error: Value = serde_json::from_slice(&settings.stderr).unwrap();
    assert_eq!(error["code"], "INVALID_ARGUMENT");
    assert!(
        error["error"]
            .as_str()
            .unwrap()
            .to_ascii_lowercase()
            .contains("http_proxy")
    );
    save_auth_fixture(
        &home.path().join("githits/auth"),
        "http://127.0.0.1:1",
        Some("2025-01-01T01:00:00Z"),
    );
    let status = proxy_cli(home.path(), "")
        .env("HTTPS_PROXY", "wrong")
        .args(["auth", "status"])
        .output()
        .unwrap();
    assert_eq!(status.status.code(), Some(1));
    assert!(status.stdout.is_empty());
    assert!(
        String::from_utf8_lossy(&status.stderr)
            .to_ascii_lowercase()
            .contains("https_proxy")
    );
}

#[test]
fn proxy_invalid_all_is_ignored_only_when_needed() {
    let home = tempfile::tempdir().unwrap();
    let cli = || {
        let mut cli = proxy_cli(home.path(), "");
        cli.env("ALL_PROXY", "socks5://hidden:private@localhost/private")
            .env("GITHITS_API_TOKEN", "fake-token")
            .env("GITHITS_DEBUG", "http-request");
        cli
    };
    let (proxy, server) = oauth_test_server(|_| vec![("502 Bad Gateway", "{}".into())]);
    let https = cli()
        .env("HTTPS_PROXY", proxy)
        .env("GITHITS_PUBLIC_API_URL", "https://127.0.0.1:1")
        .args(["pkg", "info", "npm:express", "--json"])
        .output()
        .unwrap();
    assert!(
        !String::from_utf8_lossy(&https.stderr)
            .to_ascii_lowercase()
            .contains("all_proxy")
    );
    assert!(server.join().unwrap()[0].starts_with("CONNECT 127.0.0.1:1 "));
    let (origin, server) = oauth_test_server(|_| vec![("200 OK", EXPRESS.into())]);
    let direct = cli()
        .env("GITHITS_PUBLIC_API_URL", origin)
        .args(["pkg", "info", "npm:express", "--json"])
        .output()
        .unwrap();
    assert!(direct.status.success());
    assert!(server.join().unwrap()[0].starts_with("GET /"));
    let debug = String::from_utf8(direct.stderr)
        .unwrap()
        .to_ascii_lowercase();
    assert_eq!(debug.matches("all_proxy").count(), 1);
    assert!(!debug.contains("hidden") && !debug.contains("private"));
}

#[test]
fn proxy_all_is_the_last_fallback() {
    let home = tempfile::tempdir().unwrap();
    let (proxy, server) = oauth_test_server(|_| vec![("200 OK", EXPRESS.into())]);
    let output = proxy_cli(home.path(), "")
        .env("ALL_PROXY", &proxy)
        .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
        .env("GITHITS_API_TOKEN", "fake-token")
        .args(["pkg", "info", "npm:express", "--json"])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(server.join().unwrap()[0].starts_with("GET http://127.0.0.1:1/"));
}

#[test]
fn proxy_bypass_keeps_proxy_authorization_off_the_origin() {
    for subnet in [true, false] {
        let home = tempfile::tempdir().unwrap();
        let (origin, server) = oauth_test_server(|_| vec![("200 OK", EXPRESS.into())]);
        let output = proxy_cli(home.path(), "http://fixture:password@127.0.0.1:1")
            .env(
                "NO_PROXY",
                format!(
                    "example.test {}",
                    if subnet {
                        "127.0.0.0/8"
                    } else {
                        origin.trim_start_matches("http://")
                    }
                ),
            )
            .env("GITHITS_PUBLIC_API_URL", &origin)
            .env("GITHITS_API_TOKEN", "fake-token")
            .args(["pkg", "info", "npm:express", "--json"])
            .output()
            .unwrap();
        assert!(output.status.success());
        let request = &server.join().unwrap()[0];
        assert!(request.starts_with("GET /"));
        assert!(!request.to_ascii_lowercase().contains("proxy-authorization"));
    }
}

#[test]
fn proxy_update_check_prefers_https_proxy() {
    let home = tempfile::tempdir().unwrap();
    let (proxy, server) = oauth_test_server(|_| vec![("502 Bad Gateway", "{}".into())]);
    // Keep stdio open until the background check connects, independent of the exit flush budget.
    let mut child = proxy_cli(home.path(), "http://127.0.0.1:1")
        .env_remove("npm_lifecycle_event")
        .env_remove("npm_command")
        .env("HTTPS_PROXY", proxy)
        .env("GITHITS_DISABLE_SKILL_UPDATE", "1")
        .args(["mcp", "start"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap()).lines();
    initialize_mcp(child.stdin.as_mut().unwrap(), &mut stdout);
    let requests = server.join();
    drop(child.stdin.take());
    let output = child.wait_with_output().unwrap();
    assert!(requests.unwrap()[0].starts_with("CONNECT registry.npmjs.org:443 "));
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
}

fn oauth_metadata(url: &str) -> (&'static str, String) {
    (
        "200 OK",
        serde_json::json!({
            "authorization_endpoint": format!("{url}/authorize"),
            "registration_endpoint": format!("{url}/register"),
            "token_endpoint": format!("{url}/token"),
        })
        .to_string(),
    )
}

#[test]
fn refresh_gateway_timeout_survives_truncated_body() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let scope = format!("http://{}", listener.local_addr().unwrap());
    let (status, metadata) = oauth_metadata(&scope);
    let server = std::thread::spawn(move || {
        let mut discovery = accept_fixture_client(&listener);
        assert!(
            read_request(&mut discovery)
                .starts_with("GET /.well-known/oauth-authorization-server ")
        );
        respond(&mut discovery, status, &metadata);
        drop(discovery);
        let mut token = accept_fixture_client(&listener);
        assert!(read_request(&mut token).starts_with("POST /token "));
        write!(
            token,
            "HTTP/1.1 504 Gateway Timeout\r\nContent-Length: 100\r\nConnection: close\r\n\r\nshort"
        )
        .unwrap();
    });
    let home = tempfile::tempdir().unwrap();
    save_auth_fixture(
        &home.path().join("githits/auth"),
        &scope,
        Some("2025-01-02T03:04:05.000Z"),
    );
    let output = file_auth_cli(home.path(), &scope)
        .env("GITHITS_PUBLIC_API_URL", &scope)
        .env("GITHITS_DISABLE_UPDATE_CHECK", "1")
        .args(["pkg", "info", "npm:fixture", "--json"])
        .output()
        .unwrap();
    server.join().unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    let error: serde_json::Value = serde_json::from_slice(&output.stderr).unwrap();
    assert_eq!(error["code"], "TIMEOUT");
    assert_eq!(error["retryable"], true);
    assert!(error.get("details").is_none());
}

#[test]
fn example_hosts_distinguish_oauth_and_generation_timeouts() {
    const GATEWAY_TIMEOUT: &str = "504 Gateway Timeout";
    for mcp in [false, true] {
        for stage in [
            "proactive",
            "forced-rejection",
            "forced-gateway",
            "forced-network",
            "forced-malformed",
            "generation",
        ] {
            let home = tempfile::tempdir().unwrap();
            let (scope, server) = oauth_test_server(|url| {
                let refresh_timeout = (GATEWAY_TIMEOUT, "{}".into());
                match stage {
                    "proactive" => vec![oauth_metadata(url), refresh_timeout],
                    "forced-rejection" | "forced-gateway" | "forced-network"
                    | "forced-malformed" => {
                        let mut responses = vec![
                            (
                                "401 Unauthorized",
                                r#"{"code":"AUTHENTICATION_REQUIRED"}"#.into(),
                            ),
                            oauth_metadata(url),
                        ];
                        match stage {
                            "forced-rejection" => responses
                                .push(("400 Bad Request", r#"{"error":"invalid_grant"}"#.into())),
                            "forced-gateway" => responses.push(refresh_timeout),
                            "forced-malformed" => responses.push(("200 OK", "{".into())),
                            // Closing the listener after discovery makes /token unreachable.
                            _ => {}
                        }
                        responses
                    }
                    _ => vec![(
                        GATEWAY_TIMEOUT,
                        r#"{"code":"TIMEOUT","detail":"Example fixture timed out."}"#.into(),
                    )],
                }
            });
            let expiry = (stage == "proactive").then_some("2025-01-02T03:04:05.000Z");
            save_auth_fixture(&home.path().join("githits/auth"), &scope, expiry);
            let mut command = file_auth_cli(home.path(), &scope);
            command
                .env("GITHITS_PUBLIC_API_URL", &scope)
                .env("GITHITS_DISABLE_UPDATE_CHECK", "1");
            let error: Value = if mcp {
                let result = call_mcp_tool(
                    &mut command,
                    "get_example",
                    serde_json::json!({"query":"fixed-probe","format":"json"}),
                );
                assert_eq!(result["isError"], true);
                serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
            } else {
                let output = command
                    .args(["example", "fixed-probe", "--json"])
                    .output()
                    .unwrap();
                assert_eq!(output.status.code(), Some(1));
                assert!(output.stdout.is_empty());
                serde_json::from_slice(&output.stderr).unwrap()
            };
            let requests = server.join().unwrap();
            let routes: Vec<_> = requests
                .iter()
                .map(|request| request.lines().next().unwrap())
                .collect();
            let message = error["error"].as_str().unwrap();
            match stage {
                "proactive" => {
                    assert_eq!(
                        routes,
                        [
                            "GET /.well-known/oauth-authorization-server HTTP/1.1",
                            "POST /token HTTP/1.1",
                        ]
                    );
                    assert_eq!(error["code"], "TIMEOUT");
                    assert_eq!(error["retryable"], true);
                    assert_eq!(
                        message,
                        "The GitHits sign-in service did not respond in time."
                    );
                }
                "forced-rejection" | "forced-gateway" | "forced-network" | "forced-malformed" => {
                    let mut expected_routes = vec![
                        "POST /v1/examples/search HTTP/1.1",
                        "GET /.well-known/oauth-authorization-server HTTP/1.1",
                    ];
                    if stage != "forced-network" {
                        expected_routes.push("POST /token HTTP/1.1");
                    }
                    assert_eq!(routes, expected_routes);
                    if stage == "forced-malformed" {
                        assert_eq!(error["code"], "PROTOCOL_ERROR");
                        assert_eq!(error["retryable"], false);
                        assert_eq!(
                            error["details"]["action"],
                            "If this keeps happening, contact support@githits.com."
                        );
                        assert_eq!(
                            message,
                            "The GitHits sign-in service returned an incomplete response."
                        );
                    } else if stage == "forced-rejection" {
                        assert_eq!(error["code"], "AUTH_REQUIRED");
                        assert_eq!(error["details"]["authSource"], "server");
                        assert!(!message.contains("may already have been saved"));
                    } else {
                        assert_eq!(
                            error["code"],
                            if stage == "forced-network" {
                                "NETWORK"
                            } else {
                                "TIMEOUT"
                            }
                        );
                        assert!(error["details"].get("timeoutMs").is_none());
                        assert_eq!(error["retryable"], true);
                        assert_eq!(
                            message,
                            if stage == "forced-network" {
                                "Could not reach the GitHits sign-in service."
                            } else {
                                "The GitHits sign-in service did not respond in time."
                            }
                        );
                    }
                }
                _ => {
                    assert_eq!(routes, ["POST /v1/examples/search HTTP/1.1"]);
                    assert_eq!(error["code"], "TIMEOUT");
                    assert_eq!(error["retryable"], false);
                    assert!(message.contains("may already have been saved"));
                    assert!(message.contains("Agent sessions at https://app.githits.com/"));
                }
            }
        }
    }
}

fn save_auth_fixture(dir: &std::path::Path, scope: &str, expires: Option<&str>) {
    use serde_json::json;
    std::fs::create_dir_all(dir).unwrap();
    let token = json!({
        "accessToken": "fake-oauth-access",
        "refreshToken": "fake-oauth-refresh",
        "expiresAt": expires,
        "createdAt": "2025-01-01T00:00:00.000Z",
    });
    let client = json!({
        "clientId": "fake-client",
        "clientSecret": "fake-client-secret",
        "redirectUri": "http://127.0.0.1:1/callback",
        "registeredAt": "2025-01-01T00:00:00.000Z",
    });
    for (name, value) in [
        (
            "auth.json",
            json!({"version": 1, "tokens": {scope: token, "https://other.example.test": token}}),
        ),
        (
            "client.json",
            json!({"version": 1, "clients": {scope: client, "https://other.example.test": client}}),
        ),
    ] {
        std::fs::write(dir.join(name), value.to_string()).unwrap();
    }
}

#[test]
fn login_reports_invalid_mcp_configuration_without_auth_recovery() {
    let home = tempfile::tempdir().unwrap();
    let result = file_auth_cli(home.path(), "bad-url")
        .args(["login", "--no-browser"])
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(1));
    assert!(result.stdout.is_empty());
    assert_eq!(
        String::from_utf8(result.stderr).unwrap().trim(),
        "Invalid GITHITS_MCP_URL: enter a full https:// URL. To use the default GitHits service, unset GITHITS_MCP_URL."
    );
}

#[test]
fn login_explains_invalid_service_urls_without_echoing_them() {
    for (url, reason) in [
        (
            "https://fixture@example.test",
            "a URL with a user name or password",
        ),
        ("not-a-url", "an invalid URL"),
        ("http://example.test", "an insecure URL"),
    ] {
        let home = tempfile::tempdir().unwrap();
        let (scope, server) = oauth_test_server(move |_| vec![oauth_metadata(url)]);
        let result = file_auth_cli(home.path(), &scope)
            .args(["login", "--no-browser"])
            .output()
            .unwrap();
        assert!(result.stdout.is_empty(), "unexpected login recovery");
        assert_eq!(result.status.code(), Some(1));
        let text = String::from_utf8(result.stderr).unwrap();
        assert_eq!(
            text,
            format!(
                "Could not start sign-in: The GitHits sign-in service returned {reason}.\n\nIf this keeps happening, contact support@githits.com.\n"
            )
        );
        assert_eq!(server.join().unwrap().len(), 1);
    }
}

#[test]
fn login_preserves_registration_throttle_before_opening_a_browser() {
    let home = tempfile::tempdir().unwrap();
    let (scope, server) = oauth_test_server(|url| {
        vec![
            oauth_metadata(url),
            ("429 Too Many Requests\r\nRetry-After: 17", "ignored".into()),
        ]
    });
    let result = file_auth_cli(home.path(), &scope)
        .args(["login", "--no-browser"])
        .output()
        .unwrap();
    assert_eq!(server.join().unwrap().len(), 2);
    assert_eq!(result.status.code(), Some(1));
    assert!(result.stdout.is_empty());
    assert_eq!(
        String::from_utf8(result.stderr)
            .unwrap()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" "),
        "Could not start sign-in: Too many GitHits sign-in requests. Try again in 17 seconds."
    );
}

#[test]
fn login_rejects_incomplete_registration_without_opening_a_browser() {
    let home = tempfile::tempdir().unwrap();
    let (scope, server) = oauth_test_server(|url| {
        vec![
            oauth_metadata(url),
            ("200 OK", r#"{"client_secret":"fake-secret"}"#.into()),
        ]
    });
    let result = file_auth_cli(home.path(), &scope)
        .args(["login", "--no-browser", "--port", "8080"])
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(1));
    assert!(result.stdout.is_empty());
    assert_eq!(
        result.stderr,
        b"Could not start sign-in: The GitHits sign-in service returned an incomplete response.\n\nIf this keeps happening, contact support@githits.com.\n"
    );
    let requests = server.join().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].starts_with("POST /register "));
}

fn complete_login(
    home: &std::path::Path,
    scope: &str,
    proxy: &str,
    before_callback: impl FnOnce(),
) -> String {
    let reservation = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = reservation.local_addr().unwrap();
    drop(reservation);
    let mut child = proxy_cli(home, proxy)
        .args(["login", "--force", "--no-browser", "--port"])
        .arg(address.port().to_string())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let authorize_path = format!("{scope}/authorize?");
    let authorization = stdout
        .by_ref()
        .lines()
        .map(Result::unwrap)
        .find(|line| line.trim_start().starts_with(&authorize_path))
        .expect("login prints its authorization URL after storage preflight");
    let authorization = githits_tools::Url::parse(authorization.trim()).unwrap();
    let state = authorization
        .query_pairs()
        .find_map(|(name, value)| (name == "state").then_some(value))
        .unwrap();

    before_callback();
    let mut callback = TcpStream::connect_timeout(&address, Duration::from_secs(5)).unwrap();
    write!(
        callback,
        "GET /callback?code=fixture-code&state={state} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    callback
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut page = String::new();
    callback.read_to_string(&mut page).unwrap();
    assert!(page.starts_with("HTTP/1.1 200 OK"));

    let mut terminal = String::new();
    stdout.read_to_string(&mut terminal).unwrap();
    let output = child.wait_with_output().unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(terminal.contains("Sign-in callback received."));
    assert!(!terminal.contains("Recovery steps:"));
    String::from_utf8(output.stderr).unwrap()
}

#[test]
fn login_preserves_exchange_throttle_without_treating_it_as_client_rejection() {
    let home = tempfile::tempdir().unwrap();
    let scope = "http://127.0.0.1:1";
    let (proxy, server) = oauth_test_server(|_| {
        vec![
            oauth_metadata(scope),
            (
                "200 OK",
                r#"{"client_id":"fake-new-client","client_secret":"fake-new-secret"}"#.into(),
            ),
            (
                "429 Too Many Requests\r\nRetry-After: 1",
                r#"{"error":"invalid_client"}"#.into(),
            ),
        ]
    });
    let stderr = complete_login(home.path(), scope, &proxy, || {});
    let requests = server.join().unwrap();
    assert!(requests[2].contains("grant_type=authorization_code"));
    assert_eq!(
        stderr.split_whitespace().collect::<Vec<_>>().join(" "),
        "Could not finish sign-in: Too many GitHits sign-in requests. Try again in 1 second."
    );
}

#[test]
fn login_reports_recovery_when_the_exchanged_tokens_cannot_be_saved() {
    let home = tempfile::tempdir().unwrap();
    let scope = String::from("http://127.0.0.1:1");
    let (proxy, server) = oauth_test_server(|_| {
        vec![
            oauth_metadata(&scope),
            (
                "200 OK",
                r#"{"client_id":"fake-new-client","client_secret":"fake-new-secret"}"#.into(),
            ),
            (
                "200 OK",
                r#"{"access_token":"fake-new-access","refresh_token":"fake-new-refresh","expires_in":3600}"#.into(),
            ),
        ]
    });
    let dir = home.path().join("githits/auth");
    save_auth_fixture(&dir, &scope, None);
    // Block the token file after preflight while allowing the client write.
    let auth_path = dir.join("auth.json");
    let prior_auth = dir.join("auth.fixture-backup.json");
    let stderr = complete_login(home.path(), &scope, &proxy, || {
        std::fs::rename(&auth_path, &prior_auth).unwrap();
        std::fs::create_dir(&auth_path).unwrap();
    });
    let mut lines = stderr.lines();
    assert_eq!(
        lines.next(),
        Some(
            "Sign-in completed, but GitHits could not save your credentials. Once credential storage is writable, run `githits login --force`."
        ),
    );
    assert!(
        lines
            .next()
            .unwrap()
            .starts_with("Could not access file auth:")
    );
    assert_eq!(lines.collect::<Vec<_>>(), [""]);
    let requests = server.join().unwrap();
    assert!(requests[1].starts_with(&format!("POST {scope}/register ")));
    assert!(requests[2].starts_with(&format!("POST {scope}/token ")));
    assert!(requests[2].contains("grant_type=authorization_code"));

    assert!(auth_path.is_dir());
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_file() {
            let contents = std::fs::read_to_string(path).unwrap();
            assert!(!contents.contains("fake-new-access"));
            assert!(!contents.contains("fake-new-refresh"));
        }
    }
    let clients: Value =
        serde_json::from_slice(&std::fs::read(dir.join("client.json")).unwrap()).unwrap();
    assert_eq!(clients["clients"][&scope]["clientId"], "fake-new-client");
}

#[test]
fn auth_token_reports_a_closed_output_pipe_without_panicking() {
    let home = tempfile::tempdir().unwrap();
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let output = file_auth_cli(home.path(), "http://127.0.0.1:1")
        .env("GITHITS_API_TOKEN", "fake-access")
        .args(["auth", "token"])
        .stdout(writer)
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stderr.is_empty());
}

#[test]
fn environment_token_is_raw_for_export_and_trimmed_for_http_only() {
    let home = tempfile::tempdir().unwrap();
    let (scope, server) = oauth_test_server(|_| vec![("404 Not Found", "{}".into())]);
    let run = |args: &[&str]| {
        file_auth_cli(home.path(), &scope)
            .env("GITHITS_PUBLIC_API_URL", &scope)
            .env("GITHITS_API_TOKEN", " fake-access\r\n")
            .args(args)
            .output()
            .unwrap()
    };
    let exported = run(&["auth", "token"]);
    assert!(exported.status.success());
    assert_eq!(exported.stdout, b" fake-access\r\n\n");
    let result = run(&["pkg", "info", "npm:express", "--json"]);
    assert!(!String::from_utf8_lossy(&result.stderr).contains("AUTH_REQUIRED"));
    assert_eq!(
        request_header(&server.join().unwrap()[0], "authorization"),
        Some("Bearer fake-access")
    );
}

#[test]
fn login_reports_failure_even_with_closed_stderr() {
    let home = tempfile::tempdir().unwrap();
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let output = file_auth_cli(home.path(), "http://127.0.0.1:1")
        .env("GITHITS_AUTH_STORAGE", "invalid")
        .arg("login")
        .stderr(writer)
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
}

#[cfg(unix)]
#[test]
fn non_unicode_environment_token_never_selects_stored_oauth() {
    use std::{ffi::OsString, os::unix::ffi::OsStringExt};
    let home = tempfile::tempdir().unwrap();
    let scope = "http://127.0.0.1:1";
    save_auth_fixture(&home.path().join("githits/auth"), scope, None);
    for args in [
        vec!["auth", "token"],
        vec!["auth", "status"],
        vec!["research", "why", "--json"],
    ] {
        let output = file_auth_cli(home.path(), scope)
            .env("GITHITS_PUBLIC_API_URL", scope)
            .env("GITHITS_API_TOKEN", OsString::from_vec(vec![0xff]))
            .args(&args)
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1), "{args:?}");
        assert!(output.stdout.is_empty());
        let stderr = String::from_utf8(output.stderr).unwrap();
        if args.contains(&"status") {
            assert!(stderr.split_whitespace().collect::<Vec<_>>().join(" ").contains("GITHITS_API_TOKEN is not valid UTF-8 text. Set it to your GitHits API token, or unset it to use your saved GitHits sign-in."));
        } else {
            assert!(
                stderr.contains("GITHITS_API_TOKEN must be valid UTF-8."),
                "{args:?}"
            );
        }
        if args.contains(&"--json") {
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&stderr).unwrap()["code"],
                "INVALID_ARGUMENT"
            );
        }
    }
}

#[test]
fn auth_token_reports_failure_even_with_closed_stderr() {
    let home = tempfile::tempdir().unwrap();
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let output = file_auth_cli(home.path(), "http://127.0.0.1:1")
        .args(["auth", "token"])
        .stderr(writer)
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
}

#[test]
fn auth_token_refreshes_an_unusable_bearer_with_a_saved_client() {
    let home = tempfile::tempdir().unwrap();
    let (scope, server) = oauth_test_server(|url| {
        vec![
            oauth_metadata(url),
            (
                "200 OK",
                r#"{"access_token":"fake-renewed-access","expires_in":9000}"#.into(),
            ),
        ]
    });
    let dir = home.path().join("githits/auth");
    save_auth_fixture(&dir, &scope, None);
    let path = dir.join("auth.json");
    let mut store: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    store["tokens"][&scope]["accessToken"] = "".into();
    std::fs::write(path, store.to_string()).unwrap();
    let output = file_auth_cli(home.path(), &scope)
        .args(["auth", "token"])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(output.stdout, b"fake-renewed-access\n");
    assert!(server.join().unwrap()[1].starts_with("POST /token "));
}

#[test]
fn auth_token_and_login_agree_on_unusable_records_without_a_client() {
    for (access, expiry) in [("", None), ("fake-access", Some("invalid"))] {
        let (scope, server) = oauth_test_server(|_| vec![("503 Service Unavailable", "{}".into())]);
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("githits/auth");
        std::fs::create_dir_all(&dir).unwrap();
        let record = serde_json::json!({"version": 1, "tokens": {scope.as_str(): {
            "accessToken": access,
            "refreshToken": "fake-refresh",
            "expiresAt": expiry,
            "createdAt": "2025-01-01T00:00:00Z",
        }}});
        std::fs::write(dir.join("auth.json"), record.to_string()).unwrap();
        let output = file_auth_cli(home.path(), &scope)
            .args(["auth", "token"])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert!(
            output
                .stderr
                .starts_with(b"Authentication required to print token.")
        );
        let login = file_auth_cli(home.path(), &scope)
            .arg("login")
            .output()
            .unwrap();
        assert_eq!(login.status.code(), Some(1));
        assert!(login.stdout.starts_with(b"Starting sign-in..."));
        assert!(server.join().unwrap()[0].starts_with("GET /.well-known/"));
    }
}

#[test]
fn auth_token_surfaces_invalid_environment_only_when_refresh_needs_it() {
    let home = tempfile::tempdir().unwrap();
    let scope = "http://127.0.0.1:1";
    let dir = home.path().join("githits/auth");
    let run = |cmd| {
        file_auth_cli(home.path(), scope)
            .env("GITHITS_ENV", "development")
            .args(["auth", cmd])
            .output()
            .unwrap()
    };
    save_auth_fixture(&dir, scope, None);
    assert_eq!(run("token").stdout, b"fake-oauth-access\n");
    save_auth_fixture(&dir, scope, Some("2025-01-01T01:00:00Z"));
    let output = run("token");
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    assert_eq!(output.stderr, b"Invalid GITHITS_ENV: use prod or dev.\n");
    assert_eq!(run("status").stderr, output.stderr);
}

#[test]
fn auth_token_recovery_ignores_invalid_public_api_url() {
    let home = tempfile::tempdir().unwrap();
    for scope in [None, Some("https://example.test/mcp")] {
        let mut cli = file_auth_cli(home.path(), "");
        cli.env_remove("GITHITS_MCP_URL")
            .env("GITHITS_ENV", "dev")
            .env("GITHITS_PUBLIC_API_URL", "invalid");
        if let Some(url) = scope {
            cli.env("GITHITS_MCP_URL", url);
        }
        let output = cli.args(["auth", "token"]).output().unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        assert!(
            String::from_utf8(output.stderr)
                .unwrap()
                .contains(scope.unwrap_or("https://mcp-dev.githits.com"))
        );
    }
}

#[test]
fn auth_status_rejects_malformed_overrides_without_reading_config() {
    let home = tempfile::tempdir().unwrap();
    for token in ["   ", "fixture\nline"] {
        let result = file_auth_cli(home.path(), "invalid-env")
            .env("GITHITS_AUTH_STORAGE", "invalid-env")
            .env("GITHITS_API_TOKEN", token)
            .args(["auth", "status"])
            .output()
            .unwrap();
        assert_eq!(result.status.code(), Some(1));
        assert!(result.stdout.is_empty());
        let error = String::from_utf8(result.stderr).unwrap();
        assert!(!error.contains("fixture"));
        assert!(error.split_whitespace().collect::<Vec<_>>().join(" ").contains("Set it to your GitHits API token, or unset it to use your saved GitHits sign-in."));
    }
}

#[test]
fn auth_status_reports_environment_without_reading_config_or_printing_the_token() {
    let home = tempfile::tempdir().unwrap();
    let result = file_auth_cli(home.path(), "invalid-env")
        .env("GITHITS_PUBLIC_API_URL", "invalid-env")
        .env("GITHITS_AUTH_STORAGE", "invalid-env")
        .env("GITHITS_API_TOKEN", "fake-environment-credential")
        .args(["auth", "status"])
        .output()
        .unwrap();
    assert!(result.status.success());
    assert!(result.stderr.is_empty());
    assert_eq!(
        result.stdout,
        b"Authenticated via environment variable.\n\n  Source: GITHITS_API_TOKEN\n",
    );
}

#[test]
fn auth_status_refreshes_expired_tokens_and_preserves_a_second_namespace() {
    let home = tempfile::tempdir().unwrap();
    let (scope, server) = oauth_test_server(|url| {
        vec![
        oauth_metadata(url),
        ("200 OK", r#"{"access_token":"fake-fresh-access","refresh_token":"fake-fresh-refresh","expires_in":"9000"}"#.into()),
    ]
    });
    let dir = home.path().join("githits/auth");
    save_auth_fixture(&dir, &scope, Some("2025-01-01T01:00:00.000Z"));
    let result = file_auth_cli(home.path(), &format!("{scope}/"))
        .env("GITHITS_PUBLIC_API_URL", "invalid-env")
        .args(["auth", "status"])
        .output()
        .unwrap();
    assert!(result.status.success());
    assert!(result.stderr.is_empty());
    assert_eq!(
        String::from_utf8(result.stdout).unwrap(),
        format!(
            "Authenticated (token refreshed).\n\n  Environment: {scope}/\n  Expires: in 3 hours\n\n  Storage: {}\n",
            dir.display()
        ),
    );
    let requests = server.join().unwrap();
    assert!(requests[0].starts_with("GET /.well-known/oauth-authorization-server "));
    assert!(requests[1].starts_with("POST /token "));
    assert!(requests[1].contains("grant_type=refresh_token&client_id=fake-client&client_secret=fake-client-secret&refresh_token=fake-oauth-refresh"));
    let stored: Value =
        serde_json::from_slice(&std::fs::read(dir.join("auth.json")).unwrap()).unwrap();
    assert_eq!(stored["tokens"][&scope]["accessToken"], "fake-fresh-access");
    assert_eq!(
        stored["tokens"][&scope]["refreshToken"],
        "fake-fresh-refresh"
    );
    assert_eq!(
        stored["tokens"]["https://other.example.test"]["accessToken"],
        "fake-oauth-access"
    );
}

#[cfg(unix)]
#[test]
fn a_failed_save_after_a_successful_refresh_completes_the_command_and_is_reported() {
    use std::{fs, os::unix::fs::PermissionsExt};

    let token = (
        "200 OK",
        r#"{"access_token":"fake-fresh-access","refresh_token":"fake-fresh-refresh","expires_in":"9000"}"#,
    );
    let rejection = (
        "401 Unauthorized",
        r#"{"code":"AUTHENTICATION_REQUIRED","detail":"Sign in."}"#,
    );
    for (expiry, args, rejected_first) in [
        (
            Some("2025-01-01T01:00:00.000Z"),
            vec!["auth", "status"],
            false,
        ),
        (
            Some("2025-01-01T01:00:00.000Z"),
            vec!["auth", "token"],
            false,
        ),
        (None, vec!["example", "query", "--json"], true),
    ] {
        let home = tempfile::tempdir().unwrap();
        let (scope, server) = oauth_test_server(|url| {
            let mut replies = vec![];
            if rejected_first {
                replies.push((rejection.0, rejection.1.to_owned()));
            }
            replies.push(oauth_metadata(url));
            replies.push((token.0, token.1.to_owned()));
            if rejected_first {
                // The retried request, answered with a non-auth denial.
                replies.push((
                    "403 Forbidden",
                    r#"{"code":"TERMS_ACCEPTANCE_REQUIRED","detail":"Accept terms."}"#.to_owned(),
                ));
            }
            replies
        });
        let dir = home.path().join("githits/auth");
        save_auth_fixture(&dir, &scope, expiry);
        let writable = fs::metadata(&dir).unwrap().permissions();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o500)).unwrap();
        // Privileged test runners can write despite the fixture permissions.
        if tempfile::tempfile_in(&dir).is_ok() {
            fs::set_permissions(&dir, writable).unwrap();
            return;
        }
        let output = file_auth_cli(home.path(), &scope)
            .env("GITHITS_PUBLIC_API_URL", &scope)
            .env("GITHITS_DISABLE_UPDATE_CHECK", "1")
            .args(&args)
            .output()
            .unwrap();
        fs::set_permissions(&dir, writable).unwrap();

        let stderr = String::from_utf8(output.stderr).unwrap();
        assert_eq!(
            stderr
                .matches("Could not save your refreshed GitHits sign-in: the sign-in file could not be written. This command continues. Once credential storage is writable, sign in again:\n  githits login --force")
                .count(),
            1,
            "{stderr}"
        );
        let requests = server.join().unwrap();
        if rejected_first {
            // The command went on with the unsaved token.
            assert!(stderr.contains("TERMS_ACCEPTANCE_REQUIRED"), "{stderr}");
            assert_eq!(
                request_header(requests.last().unwrap(), "authorization"),
                Some("Bearer fake-fresh-access")
            );
        } else if args == ["auth", "token"] {
            assert!(output.status.success(), "{stderr}");
            assert_eq!(output.stdout, b"fake-fresh-access\n");
        } else {
            // The stored record is still the expired one, and status says so.
            assert!(output.status.success(), "{stderr}");
            let stdout = String::from_utf8(output.stdout).unwrap();
            assert!(stdout.starts_with("Token expired.\n\n"), "{stdout}");
            assert!(requests.last().unwrap().starts_with("POST /token "));
        }
    }
}

#[test]
fn auth_refresh_discovers_metadata_without_query_or_fragment_in_the_request() {
    let home = tempfile::tempdir().unwrap();
    let (origin, server) = oauth_test_server(|url| {
        vec![
            oauth_metadata(url),
            ("200 OK", r#"{"access_token":"fake-fresh-access"}"#.into()),
        ]
    });
    let scope = format!("{origin}/tenant%2Fname/mcp///?fixture=value#fragment");
    let store = home.path().join("githits/auth");
    save_auth_fixture(&store, &scope, Some("2025-01-01T01:00:00.000Z"));
    let result = file_auth_cli(home.path(), &scope)
        .args(["auth", "status"])
        .output()
        .unwrap();
    assert!(result.status.success());
    assert!(
        result
            .stdout
            .starts_with(b"Authenticated (token refreshed).")
    );
    let requests = server.join().unwrap();
    assert!(
        requests[0].starts_with("GET /tenant%2Fname/mcp/.well-known/oauth-authorization-server ")
    );
    assert!(requests[1].starts_with("POST /token "));
    let stored: Value =
        serde_json::from_slice(&std::fs::read(store.join("auth.json")).unwrap()).unwrap();
    assert_eq!(stored["tokens"][scope]["accessToken"], "fake-fresh-access");
}

#[test]
fn retry_preserves_all_attribution_on_both_attempts() {
    let home = tempfile::tempdir().unwrap();
    let (scope, server) = oauth_test_server(|url| {
        vec![
            (
                "401 Unauthorized",
                r#"{"code":"AUTHENTICATION_REQUIRED"}"#.into(),
            ),
            oauth_metadata(url),
            ("200 OK", r#"{"access_token":"fake-fresh-access"}"#.into()),
            ("200 OK", EXPRESS.into()),
        ]
    });
    let dir = home.path().join("githits/auth");
    save_auth_fixture(&dir, &scope, None);
    let result = file_auth_cli(home.path(), &scope)
        .env("GITHITS_PUBLIC_API_URL", &scope)
        .env("GITHITS_AGENT", "explicit-agent")
        .env("GITHITS_SESSION_ID", "test-session-id")
        .args(["pkg", "info", "npm:express@4.21.2", "--json"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let requests = server.join().unwrap();
    assert_eq!(requests[0].lines().next(), requests[3].lines().next());
    for name in [
        "x-githits-client-name",
        "x-githits-client-version",
        "x-githits-session-id",
        "x-githits-agent",
    ] {
        assert!(request_header(&requests[0], name).is_some());
        assert_eq!(
            request_header(&requests[0], name),
            request_header(&requests[3], name)
        );
    }
    assert_eq!(
        request_header(&requests[0], "authorization"),
        Some("Bearer fake-oauth-access")
    );
    assert_eq!(
        request_header(&requests[3], "authorization"),
        Some("Bearer fake-fresh-access")
    );
    let stored: Value =
        serde_json::from_slice(&std::fs::read(dir.join("auth.json")).unwrap()).unwrap();
    assert_eq!(
        stored["tokens"][&scope]["refreshToken"],
        "fake-oauth-refresh"
    );
}

#[test]
fn auth_status_keeps_transient_failures_and_clears_a_rejected_refresh_token() {
    for (status, body, terminal) in [
        (
            "503 Service Unavailable",
            r#"{"error":"invalid_grant"}"#,
            false,
        ),
        ("400 Bad Request", r#"{"code":"invalid_grant"}"#, true),
    ] {
        let home = tempfile::tempdir().unwrap();
        let (scope, server) =
            oauth_test_server(|url| vec![oauth_metadata(url), (status, body.into())]);
        let dir = home.path().join("githits/auth");
        save_auth_fixture(&dir, &scope, Some("2025-01-02T03:04:05.000Z"));
        let result = file_auth_cli(home.path(), &scope)
            .args(["auth", "status"])
            .output()
            .unwrap();
        assert!(result.status.success());
        assert!(result.stderr.is_empty());
        let output = String::from_utf8(result.stdout).unwrap();
        assert!(output.starts_with("Token expired.\n\n"));
        assert!(!output.contains("invalid_grant"));
        server.join().unwrap();
        let data: Value =
            serde_json::from_slice(&std::fs::read(dir.join("auth.json")).unwrap()).unwrap();
        assert_eq!(data["tokens"].get(&scope).is_none(), terminal);
        assert!(data["tokens"].get("https://other.example.test").is_some());
        assert_eq!(dir.join("diagnostics.json").exists(), terminal);
    }
}

#[test]
fn expired_credential_distinguishes_transient_oauth_failures_from_rejection() {
    for (response, code, retryable, cleared, message) in [
        (
            None,
            "NETWORK",
            true,
            false,
            "Could not reach the GitHits sign-in service.",
        ),
        (
            Some(("503 Service Unavailable", r#"{"error":"invalid_grant"}"#)),
            "BACKEND_ERROR",
            true,
            false,
            "Could not refresh your GitHits sign-in: the sign-in service returned HTTP 503.",
        ),
        (
            Some(("504 Gateway Timeout", "")),
            "TIMEOUT",
            true,
            false,
            "The GitHits sign-in service did not respond in time.",
        ),
        (
            Some(("429 Too Many Requests", "")),
            "RATE_LIMITED",
            true,
            false,
            "Too many GitHits sign-in requests.",
        ),
        (
            Some(("200 OK", "invalid fixture response")),
            "PROTOCOL_ERROR",
            false,
            false,
            "The GitHits sign-in service returned an incomplete response.",
        ),
        (
            Some(("400 Bad Request", r#"{"error":"invalid_grant"}"#)),
            "AUTH_REQUIRED",
            false,
            true,
            "Authentication required to print token.",
        ),
    ] {
        for args in [
            &["auth", "token"][..],
            &["pkg", "info", "npm:fixture", "--json"][..],
        ] {
            let home = tempfile::tempdir().unwrap();
            let (scope, server) = oauth_test_server(|url| {
                // With no token response the listener closes after discovery.
                let mut responses = vec![oauth_metadata(url)];
                if let Some((status, body)) = response {
                    responses.push((status, body.into()));
                }
                responses
            });
            let dir = home.path().join("githits/auth");
            save_auth_fixture(&dir, &scope, Some("2025-01-02T03:04:05.000Z"));
            let load_store = || -> Value {
                serde_json::from_slice(&std::fs::read(dir.join("auth.json")).unwrap()).unwrap()
            };
            let before = load_store();
            let result = file_auth_cli(home.path(), &scope)
                .env("GITHITS_PUBLIC_API_URL", &scope)
                .args(args)
                .output()
                .unwrap();
            assert_eq!(result.status.code(), Some(1));
            assert!(result.stdout.is_empty());
            if args[0] == "auth" {
                let stderr = String::from_utf8(result.stderr).unwrap();
                assert!(stderr.starts_with(message), "{code}: {stderr}");
                assert_eq!(stderr.contains("Try again."), retryable, "{code}");
                assert_eq!(stderr.contains("githits login"), cleared, "{code}");
                assert_eq!(
                    stderr.contains("\n\nIf this keeps happening, contact support@githits.com."),
                    code == "PROTOCOL_ERROR"
                );
            } else {
                let error: Value = serde_json::from_slice(&result.stderr).unwrap();
                assert_eq!(error["code"], code);
                assert_eq!(error["retryable"], retryable);
                assert_eq!(error["details"].get("authSource").is_some(), cleared);
            }
            server.join().unwrap();

            let data = load_store();
            if cleared {
                assert!(data["tokens"].get(&scope).is_none());
            } else {
                assert!(data == before, "{code} changed stored credentials");
            }
            assert!(data["tokens"].get("https://other.example.test").is_some());
            assert_eq!(dir.join("diagnostics.json").exists(), cleared);
        }
    }
}

#[test]
fn cli_example_validates_operands_before_authentication() {
    for (args, message) in [
        (vec![""], "Provide a non-empty example query."),
        (vec!["\u{feff}"], "Provide a non-empty example query."),
        (
            vec!["why", "--lang", " "],
            "Provide a non-empty --lang or omit it.",
        ),
    ] {
        let output = without_npm_update_check()
            .args(["example", "--json"])
            .args(args)
            .env("GITHITS_ENV", "invalid")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stderr).unwrap(),
            serde_json::json!({"code":"INVALID_ARGUMENT","error":message,"retryable":false})
        );
    }
}

#[test]
fn mcp_paid_operands_reject_blanks_before_authentication() {
    use serde_json::json;
    for blank in [" ", "\u{85}", "\u{feff}", "\u{3000}\u{feff}"] {
        for (name, args) in [
            ("get_example", json!({"query":blank})),
            ("get_example", json!({"query":"why", "language":blank})),
            ("research", json!({"question":blank})),
            ("research", json!({"question":"why", "target":blank})),
        ] {
            let result = call_mcp_tool(
                without_npm_update_check().env("GITHITS_ENV", "invalid"),
                name,
                args,
            );
            assert_eq!(result["isError"], true);
            assert!(
                result["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .contains("non-empty"),
                "{result}"
            );
        }
    }
}

mod research {
    use super::*;
    use serde_json::json;
    use std::sync::mpsc;

    const THREAD: &str = "01900000-0000-7000-8000-000000000001";
    const RUN: &str = "01900000-0000-7000-8000-000000000002";
    const STREAM: &str = "text/event-stream";
    const DISPLAY: &str = "application/vnd.githits.research-display+json";

    fn listen() -> (String, TcpListener) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        (
            format!("http://{}", listener.local_addr().unwrap()),
            listener,
        )
    }

    fn command(url: &str) -> Command {
        let mut command = without_npm_update_check();
        command
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-research-wire-fixture")
            .env_remove("GITHITS_DEBUG");
        command
    }

    fn check(request: &str, stream: bool, body: Value) {
        let path = if stream {
            "/v1/experimental/research/stream"
        } else {
            "/v1/experimental/research"
        };
        assert!(request.starts_with(&format!("POST {path} HTTP/1.1")));
        assert_eq!(
            request_header(request, "accept"),
            Some(if stream { STREAM } else { DISPLAY })
        );
        assert_eq!(
            serde_json::from_str::<Value>(request.split_once("\r\n\r\n").unwrap().1).unwrap(),
            body
        );
    }

    fn event(name: &str, body: Value) -> String {
        format!("event: {name}\ndata: {body}\n\n")
    }

    fn reply(stream: &mut TcpStream, media: &str, before: &str, after: &str) {
        write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {media}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{before}{after}", before.len() + after.len()).unwrap();
    }

    #[test]
    fn cli_research_preserves_human_and_json_display() {
        let rendered = "## Answer\r\n\tRead with `githits read npm:express source.js`.\r\n\x1b[31mSource\x1b[0m";
        let result = json!({"display_markdown":rendered,"tool_call_id":RUN,"thread_id":THREAD});
        let (url, listener) = listen();
        let wire = event("result", result.clone());
        let server = std::thread::spawn(move || {
            for source_format in ["cli", "url"] {
                let (mut client, _) = listener.accept().unwrap();
                check(
                    &read_request(&mut client),
                    true,
                    json!({
                        "target":"npm:express","question":"Where is routing defined?","source_format":source_format
                    }),
                );
                reply(&mut client, STREAM, ": keep-alive\r\n\r\n", &wire);
            }
        });
        let result_text = command(&url)
            .args(["research", "npm:express", "Where is routing defined?"])
            .output()
            .unwrap();
        assert!(result_text.status.success());
        assert!(result_text.stderr.is_empty());
        assert_eq!(
            String::from_utf8(result_text.stdout).unwrap(),
            "## Answer\n\tRead with `githits read npm:express source.js`.\nSource"
        );

        let output = command(&url)
            .args([
                "research",
                "npm:express",
                "Where is routing defined?",
                "--source-format",
                "url",
                "--json",
            ])
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(output.stderr.is_empty());
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stdout).unwrap(),
            result
        );
        server.join().unwrap();
    }

    #[test]
    fn cli_research_falls_back_only_for_explicit_route_absence() {
        for (status, code) in [
            ("404 Not Found", "ROUTE_NOT_FOUND"),
            ("405 Method Not Allowed", "METHOD_NOT_ALLOWED"),
        ] {
            let (url, listener) = listen();
            let wire = json!({"display_markdown":"Please specify a project."});
            let expected = wire.clone();
            let server = std::thread::spawn(move || {
                let expected = json!({"question":"How does routing work?","source_format":"cli"});
                let (mut stream, _) = listener.accept().unwrap();
                check(&read_request(&mut stream), true, expected.clone());
                respond(
                    &mut stream,
                    status,
                    &json!({"code":code,"detail":"No stream route."}).to_string(),
                );
                let (mut blocking, _) = listener.accept().unwrap();
                check(&read_request(&mut blocking), false, expected);
                reply(&mut blocking, DISPLAY, &wire.to_string(), "");
            });
            let output = command(&url)
                .args(["research", "How does routing work?", "--json"])
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "stream route absence must use blocking display"
            );
            assert!(output.stderr.is_empty());
            assert_eq!(
                serde_json::from_slice::<Value>(&output.stdout).unwrap(),
                expected
            );
            server.join().unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn cli_research_interrupt_with_full_debug_pipe() {
        use nix::poll::{PollFd, PollFlags, PollTimeout, poll};
        use nix::sys::signal::{Signal, kill};
        use nix::unistd::{Pid, pipe};
        use std::os::fd::AsFd;

        let (_reader, writer) = pipe().unwrap();
        let mut writer = std::fs::File::from(writer);
        loop {
            let mut fds = [PollFd::new(writer.as_fd(), PollFlags::POLLOUT)];
            if poll(&mut fds, PollTimeout::ZERO).unwrap() == 0 {
                break;
            }
            writer.write_all(&[0; 4096]).unwrap();
        }
        let (url, listener) = listen();
        let mut child = command(&url)
            .args(["research", "Why?", "--json"])
            .env("GITHITS_DEBUG", "http-request")
            .stderr(writer)
            .spawn()
            .unwrap();
        let mut socket = accept_fixture_client(&listener);
        read_request(&mut socket);
        let pid = Pid::from_raw(child.id() as i32);
        kill(pid, Signal::SIGINT).unwrap();
        // The API request has been cancelled when the connection closes.
        let _ = socket.read(&mut [0]);
        let deadline = Instant::now() + Duration::from_secs(5);
        while child.try_wait().unwrap().is_none() {
            if Instant::now() >= deadline {
                child.kill().unwrap();
                child.wait().unwrap();
                panic!("blocked HTTP diagnostics prevented cancellation");
            }
            std::thread::sleep(Duration::from_millis(50));
            let _ = kill(pid, Signal::SIGINT);
        }
        assert_eq!(child.wait().unwrap().code(), Some(130));
    }

    #[cfg(unix)]
    #[test]
    fn cli_research_interrupt_preserves_headers_and_complete_events() {
        use nix::sys::signal::{Signal, kill};
        use nix::unistd::Pid;
        for mode in ["headers", "result", "error", "closed-stderr", "full-pipe"] {
            let (url, listener) = listen();
            let mut cli = command(&url);
            if mode == "closed-stderr" {
                cli.env("GITHITS_DEBUG", "http-request");
            }
            let mut child = cli
                .args(["research", "Why?", "--json"])
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            let mut socket = accept_fixture_client(&listener);
            read_request(&mut socket);
            match mode {
                "closed-stderr" => drop(child.stderr.take()),
                "full-pipe" => {
                    let wire = event(
                        "result",
                        json!({"display_markdown":"x".repeat(4 * 1024 * 1024)}),
                    );
                    reply(&mut socket, STREAM, "", &wire);
                    // The write has started. Leave the remainder in the pipe.
                    child.stdout.as_mut().unwrap().read_exact(&mut [0]).unwrap();
                }
                _ => {
                    write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: {STREAM}\r\nX-GitHits-Tool-Call-Id: {RUN}\r\nX-GitHits-Thread-Id: {THREAD}\r\nConnection: close\r\n\r\n").unwrap();
                    let frame = match mode {
                        "result" => event("result", json!({"display_markdown":"Answer"})),
                        "error" => event(
                            "error",
                            json!({"status":429,"code":"RATE_LIMITED","detail":"Slow down"}),
                        ),
                        _ => String::new(),
                    };
                    // Force the client to read the first frame without sending EOF.
                    socket.write_all(frame.as_bytes()).unwrap();
                    for _ in 0..1024 {
                        socket.write_all(&[b':'; 4095]).unwrap();
                        socket.write_all(b"\n").unwrap();
                    }
                }
            }
            kill(Pid::from_raw(child.id() as i32), Signal::SIGINT).unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            while child.try_wait().unwrap().is_none() {
                if Instant::now() >= deadline {
                    child.kill().unwrap();
                    child.wait().unwrap();
                    panic!("Ctrl-C failed to stop {mode}");
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            let result = child.wait_with_output().unwrap();
            match mode {
                "result" => {
                    assert!(result.status.success());
                    assert!(result.stderr.is_empty());
                    assert_eq!(
                        serde_json::from_slice::<Value>(&result.stdout).unwrap()["display_markdown"],
                        "Answer"
                    );
                }
                "error" => {
                    assert_eq!(result.status.code(), Some(1));
                    let body: Value = serde_json::from_slice(&result.stderr).unwrap();
                    assert_eq!(body["code"], "RATE_LIMITED");
                    assert_eq!(body["tool_call_id"], RUN);
                    assert_eq!(body["thread_id"], THREAD);
                }
                "headers" => {
                    assert_eq!(result.status.code(), Some(130));
                    let body: Value = serde_json::from_slice(&result.stderr).unwrap();
                    assert_eq!(body["thread_id"], THREAD);
                    assert_eq!(body["tool_call_id"], RUN);
                    assert!(
                        body["error"]
                            .as_str()
                            .unwrap()
                            .contains("Research stopped. GitHits received your request, so it may still use credits.")
                    );
                }
                _ => assert_eq!(result.status.code(), Some(130)),
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn cli_research_interrupt_only_warns_after_submission() {
        use nix::sys::signal::{Signal, kill};
        use nix::unistd::Pid;
        use std::os::unix::process::ExitStatusExt;

        for mode in ["auth", "refresh", "text", "json"] {
            let home = tempfile::tempdir().unwrap();
            let (url, listener) = listen();
            let mut cli = if matches!(mode, "auth" | "refresh") {
                save_auth_fixture(
                    &home.path().join("githits/auth"),
                    &url,
                    (mode == "auth").then_some("2025-01-02T03:04:05.000Z"),
                );
                file_auth_cli(home.path(), &url)
            } else {
                command(&url)
            };
            cli.env("GITHITS_PUBLIC_API_URL", &url)
                .env("GITHITS_DISABLE_UPDATE_CHECK", "1")
                .args(["research", "--thread", THREAD, "Continue?"]);
            if mode == "json" {
                cli.arg("--json");
            }
            let child = cli
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            let mut socket = accept_fixture_client(&listener);
            let request = read_request(&mut socket);
            if mode == "auth" {
                assert!(request.starts_with("GET /.well-known/oauth-authorization-server "));
            } else {
                check(
                    &request,
                    true,
                    json!({"thread_id":THREAD,"question":"Continue?", "source_format":"cli"}),
                );
            }
            if mode == "refresh" {
                respond(
                    &mut socket,
                    "401 Unauthorized",
                    r#"{"code":"AUTHENTICATION_REQUIRED","detail":"Refresh sign-in."}"#,
                );
                socket = accept_fixture_client(&listener);
                assert!(
                    read_request(&mut socket)
                        .starts_with("GET /.well-known/oauth-authorization-server ")
                );
            }
            kill(Pid::from_raw(child.id() as i32), Signal::SIGINT).unwrap();
            let result = child.wait_with_output().unwrap();
            assert!(result.stdout.is_empty());
            if mode == "auth" {
                assert_eq!(result.status.signal(), Some(2));
                assert!(result.stderr.is_empty());
                continue;
            }
            assert_eq!(result.status.code(), Some(130));
            if mode == "refresh" {
                assert!(result.stderr.is_empty());
                continue;
            }
            let message = if mode == "json" {
                let body: Value = serde_json::from_slice(&result.stderr).unwrap();
                assert_eq!(body["thread_id"], THREAD);
                assert_eq!(body["retryable"], false);
                assert_eq!(body["code"], "CANCELLED");
                body["error"].as_str().unwrap().to_owned()
            } else {
                let text = String::from_utf8(result.stderr).unwrap();
                assert!(text.contains(&format!("include:\n\n  Thread ID: {THREAD}")));
                text.split_whitespace().collect::<Vec<_>>().join(" ")
            };
            assert!(message.contains(
                "Research stopped. GitHits may have received your request, so it may still use credits. Running it again may use more credits."
            ));
            assert!(!message.contains("Agent sessions"));
            assert!(message.contains("If you contact support@githits.com about this run, include"));
            assert!(
                matches!(listener.accept(), Err(error) if error.kind() == ErrorKind::WouldBlock)
            );
        }
    }

    #[test]
    fn cli_research_does_not_repeat_a_failed_or_interrupted_run() {
        for scenario in [
            "thread-missing",
            "rejected",
            "upstream",
            "internal",
            "reset-before-headers",
            "eof",
            "body-closed",
            "terminal-http-status",
        ] {
            let (url, listener) = listen();
            let server = std::thread::spawn(move || {
                let (mut client, _) = listener.accept().unwrap();
                let request = read_request(&mut client);
                check(
                    &request,
                    true,
                    json!({
                        "thread_id":THREAD,"question":"Continue?", "source_format":"cli"
                    }),
                );
                match scenario {
                    "reset-before-headers"=>{},
                    "internal" => respond(
                        &mut client,
                        "500 Internal Server Error",
                        r#"{"code":"INTERNAL_SERVER_ERROR","detail":"Internal failure."}"#,
                    ),
                    "upstream" => respond(
                        &mut client,
                        "502 Bad Gateway",
                        r#"{"code":"UPSTREAM_ERROR","detail":"Gateway failure."}"#,
                    ),
                    "rejected" => respond(
                        &mut client,
                        "422 Unprocessable Entity",
                        r#"{"code":"NEW_VALIDATION_CODE","detail":"Question rejected."}"#,
                    ),
                    "thread-missing" => respond(
                        &mut client,
                        "404 Not Found",
                        r#"{"code":"THREAD_NOT_FOUND","detail":"Not found."}"#,
                    ),
                    "body-closed" => client.write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 1000\r\nConnection: close\r\n\r\nevent: prog",
                    ).unwrap(),
                    "eof" => reply(
                        &mut client,
                        STREAM,
                        &event(
                            "progress",
                            json!({
                                "sequence":1,"stage":"reading","message":"Reading…"
                            }),
                        ),
                        "",
                    ),
                    _ => reply(
                        &mut client,
                        STREAM,
                        &event(
                            "error",
                            json!({
                                "status":404,"code":"ROUTE_NOT_FOUND","detail":"Finished with an error.","thread_id":THREAD,"tool_call_id":RUN,
                            }),
                        ),
                        "",
                    ),
                }
            });
            let output = command(&url)
                .args(["research", "--thread", THREAD, "Continue?", "--json"])
                .output()
                .unwrap();
            assert_eq!(output.status.code(), Some(1));
            assert!(output.stdout.is_empty());
            let error: Value = serde_json::from_slice(&output.stderr).unwrap();
            let expected = match scenario {
                "thread-missing" => "NOT_FOUND",
                "rejected" => "INVALID_ARGUMENT",
                "eof" | "body-closed" | "reset-before-headers" => "NETWORK",
                _ => "BACKEND_ERROR",
            };
            assert_eq!(error["code"], expected);
            if matches!(
                scenario,
                "eof" | "body-closed" | "reset-before-headers" | "upstream" | "internal"
            ) {
                assert_eq!(error["thread_id"], THREAD);
                assert_eq!(
                    error["error"]
                        .as_str()
                        .unwrap()
                        .matches("Running it again may use more credits.")
                        .count(),
                    1
                );
                assert!(
                    error["error"]
                        .as_str()
                        .unwrap()
                        .contains("may still use credits")
                );
                assert_eq!(error["retryable"], false);
                assert!(
                    error["error"]
                        .as_str()
                        .unwrap()
                        .contains("The run may have completed, so it may still use credits.")
                );
            }
            if matches!(
                scenario,
                "rejected" | "thread-missing" | "terminal-http-status"
            ) {
                assert!(!error["error"].as_str().unwrap().contains("Agent sessions"));
            }
            if scenario == "terminal-http-status" {
                assert_eq!(error["tool_call_id"], RUN);
                assert_eq!(error["thread_id"], THREAD);
                assert_eq!(error["details"]["status"], 404);
            }
            server.join().unwrap();
        }
    }

    #[test]
    fn cli_research_keeps_a_complete_terminal_when_the_connection_closes_early() {
        for terminal in ["result", "error"] {
            let (url, listener) = listen();
            let server = std::thread::spawn(move || {
                let (mut client, _) = listener.accept().unwrap();
                check(
                    &read_request(&mut client),
                    true,
                    json!({
                        "question":"Where is routing defined?","source_format":"cli"
                    }),
                );
                let data = if terminal == "result" {
                    json!({"display_markdown":"Inspect the router entry point.","tool_call_id":RUN})
                } else {
                    json!({"status":504,"code":"TIMEOUT","detail":"Research timed out.","tool_call_id":RUN})
                };
                let wire = event(terminal, data);
                // The event arrives in full, but the response ends before its announced length.
                write!(client, "HTTP/1.1 200 OK\r\nContent-Type: {STREAM}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{wire}", wire.len() + 1).unwrap();
            });
            let output = command(&url)
                .args(["research", "Where is routing defined?", "--json"])
                .output()
                .unwrap();
            server.join().unwrap();
            if terminal == "result" {
                assert!(output.status.success());
                assert!(output.stderr.is_empty());
                let result = serde_json::from_slice::<Value>(&output.stdout).unwrap();
                assert_eq!(
                    result["display_markdown"],
                    "Inspect the router entry point."
                );
                assert_eq!(result["tool_call_id"], RUN);
            } else {
                assert_eq!(output.status.code(), Some(1));
                assert!(output.stdout.is_empty());
                let error = serde_json::from_slice::<Value>(&output.stderr).unwrap();
                assert_eq!(error["code"], "TIMEOUT");
                assert_eq!(error["details"]["status"], 504);
                assert_eq!(error["tool_call_id"], RUN);
            }
        }
    }

    #[test]
    fn cli_research_ignores_trailing_progress_and_drains_the_body() {
        let (url, listener) = listen();
        let result =
            json!({"display_markdown":"Inspect the router entry point.","tool_call_id":RUN});
        let terminal = event("result", result.clone());
        let progress = event(
            "progress",
            json!({
                "sequence":1,"stage":"reading","message":"fixture-private-progress"
            }),
        );
        let trailing_bytes = progress.len();
        let server = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            check(
                &read_request(&mut client),
                true,
                json!({
                    "question":"Where is routing defined?","source_format":"cli"
                }),
            );
            reply(&mut client, STREAM, &terminal, &progress);
        });
        let output = command(&url)
            .env("GITHITS_DEBUG", "http-request")
            .args(["research", "Where is routing defined?", "--json"])
            .output()
            .unwrap();
        server.join().unwrap();

        assert!(output.status.success());
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stdout).unwrap(),
            result
        );
        let debug = String::from_utf8(output.stderr).unwrap();
        assert!(!debug.contains("fixture-private-progress"));
        let debug = serde_json::from_str::<Value>(&debug).unwrap();
        assert_eq!(debug["ignoredTrailingResearchBytes"], trailing_bytes);
    }

    #[test]
    fn cli_research_keeps_first_terminal_when_a_second_arrives() {
        for first in ["result", "error"] {
            let (url, listener) = listen();
            let server = std::thread::spawn(move || {
                let (mut client, _) = listener.accept().unwrap();
                check(
                    &read_request(&mut client),
                    true,
                    json!({
                        "question":"Where is routing defined?","source_format":"cli"
                    }),
                );
                let result = event(
                    "result",
                    json!({
                        "display_markdown":"Inspect the router entry point.","tool_call_id":RUN
                    }),
                );
                let error = event(
                    "error",
                    json!({
                        "status":504,"code":"TIMEOUT","detail":"Research timed out.","tool_call_id":RUN
                    }),
                );
                let (before, after) = if first == "result" {
                    (result, error)
                } else {
                    (error, result)
                };
                reply(&mut client, STREAM, &before, &after);
            });
            let output = command(&url)
                .args(["research", "Where is routing defined?", "--json"])
                .output()
                .unwrap();
            server.join().unwrap();

            if first == "result" {
                assert!(output.status.success());
                assert!(output.stderr.is_empty());
                let result = serde_json::from_slice::<Value>(&output.stdout).unwrap();
                assert_eq!(
                    result["display_markdown"],
                    "Inspect the router entry point."
                );
                assert_eq!(result["tool_call_id"], RUN);
            } else {
                assert_eq!(output.status.code(), Some(1));
                assert!(output.stdout.is_empty());
                let error = serde_json::from_slice::<Value>(&output.stderr).unwrap();
                assert_eq!(error["code"], "TIMEOUT");
                assert_eq!(error["tool_call_id"], RUN);
            }
        }
    }

    #[test]
    fn research_refused_connections_are_safe_to_retry() {
        for proxy in [false, true] {
            let (refused, listener) = listen();
            drop(listener);
            let mut cli = command(if proxy {
                "https://127.0.0.1:1"
            } else {
                &refused
            });
            for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"] {
                cli.env_remove(key).env_remove(key.to_ascii_lowercase());
            }
            if proxy {
                cli.env("HTTPS_PROXY", refused);
            }
            let output = cli.args(["research", "Why?", "--json"]).output().unwrap();
            let error: Value = serde_json::from_slice(&output.stderr).unwrap();
            assert_eq!(error["code"], "NETWORK");
            assert_eq!(error["retryable"], true);
            assert!(
                error["error"]
                    .as_str()
                    .unwrap()
                    .contains("Could not connect")
            );
        }
    }

    #[test]
    fn research_gateway_and_stream_timeouts_require_explicit_rollback() {
        for stream in [false, true] {
            for retry in [None, Some(false), Some(true)] {
                let (url, listener) = listen();
                let server = std::thread::spawn(move || {
                    let (mut client, _) = listener.accept().unwrap();
                    read_request(&mut client);
                    let mut body = json!({"status":504,"code":"TIMEOUT","detail":"Timed out.","thread_id":THREAD,"tool_call_id":RUN});
                    if let Some(value) = retry {
                        body["retryable"] = json!(value);
                    }
                    if stream {
                        reply(&mut client, STREAM, &event("error", body), "");
                    } else {
                        let body = body.to_string();
                        write!(client,"HTTP/1.1 504 Gateway Timeout\r\nX-Githits-Tool-Call-Id: {RUN}\r\nX-Githits-Thread-Id: {THREAD}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
                    }
                });
                let output = command(&url)
                    .args(["research", "Why?", "--json"])
                    .output()
                    .unwrap();
                server.join().unwrap();
                let error: Value = serde_json::from_slice(&output.stderr).unwrap();
                assert_eq!(error["code"], "TIMEOUT");
                assert_eq!(error["retryable"], retry.unwrap_or(false));
                assert_eq!(error["thread_id"], THREAD);
                assert_eq!(error["tool_call_id"], RUN);
                assert!(error["details"].get("timeoutMs").is_none());
                assert_eq!(
                    error["error"]
                        .as_str()
                        .unwrap()
                        .contains("support@githits.com"),
                    retry != Some(true)
                );
                assert_eq!(
                    error["error"]
                        .as_str()
                        .unwrap()
                        .contains("may have completed"),
                    retry != Some(true)
                );
            }
        }
    }

    #[test]
    fn research_broken_rejection_keeps_rate_limit() {
        let (url, listener) = listen();
        let server = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            read_request(&mut client);
            client.write_all(b"HTTP/1.1 429 Rate Limited\r\nRetry-After: 23\r\nContent-Length: 99\r\nConnection: close\r\n\r\n{").unwrap();
        });
        let output = command(&url)
            .args(["research", "Why?", "--json"])
            .output()
            .unwrap();
        server.join().unwrap();
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "RATE_LIMITED");
        assert_eq!(error["details"]["retryAfterSeconds"], 23);
    }
    #[test]
    fn research_invalid_success_preserves_locators() {
        for media in [STREAM, "text/plain"] {
            let (url, listener) = listen();
            let server = std::thread::spawn(move || {
                let (mut client, _) = listener.accept().unwrap();
                read_request(&mut client);
                reply(
                    &mut client,
                    &format!(
                        "{media}\r\nX-Githits-Tool-Call-Id: {RUN}\r\nX-Githits-Thread-Id: {THREAD}"
                    ),
                    &event("result", json!({})),
                    "",
                );
            });
            let output = command(&url)
                .args(["research", "Why?", "--json"])
                .output()
                .unwrap();
            server.join().unwrap();
            let error: Value = serde_json::from_slice(&output.stderr).unwrap();
            assert_eq!(error["code"], "PROTOCOL_ERROR");
            assert_eq!(error["retryable"], false);
            assert_eq!(error["thread_id"], THREAD);
            assert_eq!(error["tool_call_id"], RUN);
            assert!(
                error["error"]
                    .as_str()
                    .unwrap()
                    .contains("may have completed")
            );
        }
    }
    #[test]
    fn research_503_requires_explicit_retry_evidence() {
        for (code, retry, safe) in [
            ("UPSTREAM_UNAVAILABLE", None, false),
            ("UPSTREAM_UNAVAILABLE", Some(false), false),
            ("UPSTREAM_UNAVAILABLE", Some(true), true),
            ("QUOTA_UNAVAILABLE", Some(true), true),
        ] {
            for stream in [false, true] {
                let (url, listener) = listen();
                let server = std::thread::spawn(move || {
                    let (mut client, _) = listener.accept().unwrap();
                    read_request(&mut client);
                    let mut body = json!({"status":503,"code":code,"detail":"Unavailable."});
                    if let Some(value) = retry {
                        body["retryable"] = json!(value);
                    }
                    if stream {
                        reply(&mut client, STREAM, &event("error", body), "");
                    } else {
                        respond(&mut client, "503 Service Unavailable", &body.to_string());
                    }
                });
                let result = call_mcp_tool(
                    &mut command(&url),
                    "research",
                    json!({"question":"Why?", "thread_id":THREAD,"format":"json"}),
                );
                server.join().unwrap();
                let error: Value =
                    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
                assert_eq!(error["retryable"], safe, "{code} {retry:?} stream={stream}");
                let message = error["error"].as_str().unwrap();
                assert_eq!(
                    message.contains("Running it again may use more credits."),
                    !safe
                );
                assert!(!message.contains("Agent sessions"));
                assert_eq!(message.contains("support@githits.com"), !safe);
                assert_eq!(error["thread_id"].as_str(), (!safe).then_some(THREAD));
            }
        }
    }

    #[test]
    fn research_denied_suggests_checking_terms_and_project_access() {
        for body in [
            r#"{"code":"FORBIDDEN","detail":"Access denied."}"#,
            r#"{"code":"UNFAMILIAR","detail":"Access denied."}"#,
            "",
        ] {
            let (url, server) = super::api_fixture_server("403 Forbidden", body);
            let output = command(&url)
                .args(["research", "Why?", "--json"])
                .output()
                .unwrap();
            server.join().unwrap();
            let error: Value = serde_json::from_slice(&output.stderr).unwrap();
            assert_eq!(error["code"], "ACCESS_DENIED");
            assert_eq!(error["retryable"], false);
            assert_eq!(error["details"]["status"], 403);
            let message = error["error"].as_str().unwrap();
            assert!(message.ends_with("\n\n  githits settings terms"));
            assert!(message.contains("personal token"));
            assert!(message.contains("project has Research access"));
        }
    }

    #[test]
    fn research_truncated_throttle_keeps_ids_without_promising_a_retry() {
        let (url, listener) = listen();
        let server = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            read_request(&mut client);
            write!(client,"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 17\r\nX-Githits-Tool-Call-Id: {RUN}\r\nX-Githits-Thread-Id: {THREAD}\r\nContent-Length: 40\r\nConnection: close\r\n\r\n{{").unwrap();
        });
        let output = command(&url)
            .args(["research", "Why?", "--json"])
            .output()
            .unwrap();
        server.join().unwrap();
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "RATE_LIMITED");
        assert_eq!(error["retryable"], false);
        assert_eq!(error["details"]["retryAfterSeconds"], 17);
        assert_eq!(error["tool_call_id"], RUN);
        assert_eq!(error["thread_id"], THREAD);
    }

    #[test]
    fn research_503_retry_after_does_not_authorize_another_submission() {
        let (url, listener) = listen();
        let server = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            read_request(&mut client);
            client.write_all(b"HTTP/1.1 503 Service Unavailable\r\nRetry-After: 17\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        });
        let output = command(&url).args(["research", "Why?"]).output().unwrap();
        server.join().unwrap();
        let message = String::from_utf8(output.stderr)
            .unwrap()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        assert!(message.contains("Running it again may use more credits."));
        assert!(!message.contains("support@githits.com"));
        assert!(!message.contains("Try again"));
    }

    #[test]
    fn research_untyped_gateway_failures_keep_run_identifiers() {
        for status in [500, 502, 503, 504] {
            let (url, listener) = listen();
            let server = std::thread::spawn(move || {
                let (mut client, _) = listener.accept().unwrap();
                read_request(&mut client);
                write!(client,"HTTP/1.1 {status} Error\r\nRetry-After: 17\r\nX-Githits-Tool-Call-Id: {RUN}\r\nX-Githits-Thread-Id: {THREAD}\r\nContent-Length: 4\r\nConnection: close\r\n\r\noops").unwrap();
            });
            let output = command(&url)
                .args(["research", "Why?", "--json"])
                .output()
                .unwrap();
            server.join().unwrap();
            let error: Value = serde_json::from_slice(&output.stderr).unwrap();
            assert_eq!(error["retryable"], false);
            if status == 503 {
                assert_eq!(error["details"]["retryAfterSeconds"], 17);
            }
            if matches!(status, 500 | 502) {
                assert!(
                    error["error"]
                        .as_str()
                        .unwrap()
                        .starts_with("Research failed.")
                );
            }
            assert_eq!(
                error["code"],
                if status == 504 {
                    "TIMEOUT"
                } else {
                    "BACKEND_ERROR"
                }
            );
            assert_eq!(error["thread_id"], THREAD);
            assert_eq!(error["tool_call_id"], RUN);
            assert!(error["details"].get("timeoutMs").is_none());
            let message = error["error"].as_str().unwrap();
            assert!(message.contains("may have completed"));
            assert!(!message.contains("Agent sessions"));
        }
    }

    #[test]
    fn cli_research_keeps_daily_limit_recovery_and_locators() {
        let (url, listener) = listen();
        let server = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            check(
                &read_request(&mut client),
                true,
                json!({
                    "target":"npm:express","question":"How does routing work?","source_format":"cli"
                }),
            );
            let body =
                r#"{"code":"RATE_LIMITED","detail":"Daily limit.","rate_limit_scope":"daily"}"#;
            write!(client, "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/problem+json\r\nContent-Length: {}\r\nRetry-After: 210\r\nX-Githits-Tool-Call-Id: {RUN}\r\nX-Githits-Thread-Id: {THREAD}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        let output = command(&url)
            .args([
                "research",
                "npm:express",
                "How does routing work?",
                "--json",
            ])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty());
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "RATE_LIMITED");
        assert_eq!(error["retryable"], false);
        assert_eq!(error["tool_call_id"], RUN);
        assert_eq!(error["thread_id"], THREAD);
        assert_eq!(
            error["details"],
            json!({
                "status":429,"retryAfterSeconds":210,"rateLimitScope":"daily",
                "example":"githits search --in 'npm:express' -- 'your query'"
            })
        );
        assert!(error["error"].as_str().unwrap().contains("00:00 UTC"));
        server.join().unwrap();
    }

    #[test]
    fn cli_research_validates_operands_before_authentication() {
        for (args, message) in [
            (
                vec![],
                "Provide a question, optionally preceded by a target.",
            ),
            (vec![" "], "Provide a non-empty question."),
            (vec!["\u{85}"], "Provide a non-empty question."),
            (vec!["\u{feff}"], "Provide a non-empty question."),
            (vec![" ", "Why?"], "Provide a non-empty target or omit it."),
            (
                vec!["Continue?", "--source-format", "mcp"],
                "error: option '--source-format <format>' argument 'mcp' is invalid. Allowed choices are cli, url.",
            ),
            (
                vec!["--thread", "bad", "Continue?"],
                "--thread must be one valid thread UUID.",
            ),
            (
                vec!["npm:express", "Continue?", "--thread", THREAD],
                "Do not provide a target together with --thread.",
            ),
        ] {
            let output = without_npm_update_check()
                .arg("research")
                .arg("--json")
                .args(args)
                .env("GITHITS_ENV", "invalid")
                .output()
                .unwrap();
            assert_eq!(output.status.code(), Some(1));
            assert_eq!(
                serde_json::from_slice::<Value>(&output.stderr).unwrap(),
                json!({
                    "code":"INVALID_ARGUMENT","error":message,"retryable":false
                })
            );
        }
    }

    #[test]
    fn mcp_research_notifies_live_progress_and_keeps_the_authored_answer() {
        let (url, listener) = listen();
        let (finish, gate) = mpsc::channel();
        let result =
            "Read `source.js` using the call below.\n\n```json\n{\"name\":\"read\"}\n```\n";
        let server = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            let request = read_request(&mut client);
            check(
                &request,
                true,
                json!({
                    "thread_id":THREAD,"question":"Where is routing defined?","source_format":"mcp"
                }),
            );
            assert_eq!(
                request_header(&request, "x-githits-client-name"),
                Some("githits-cli/mcp")
            );
            let progress = event(
                "progress",
                json!({
                    "sequence":3, "stage":"reading", "message":"Reading the router…"
                }),
            );
            let terminal = event(
                "result",
                json!({"display_markdown":result,"tool_call_id":RUN,"thread_id":THREAD}),
            );
            write!(client, "HTTP/1.1 200 OK\r\nContent-Type: {STREAM}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", progress.len() + terminal.len()).unwrap();
            // The framing is deliberately split across transport writes.
            client.write_all(&progress.as_bytes()[..11]).unwrap();
            client.write_all(&progress.as_bytes()[11..]).unwrap();
            gate.recv_timeout(Duration::from_secs(8))
                .expect("client sees progress and a tick before the terminal arrives");
            client.write_all(terminal.as_bytes()).unwrap();
        });
        let mut child = command(&url)
            .args(["mcp", "start"])
            .env("GITHITS_DISABLE_SKILL_UPDATE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = child.stdin.take().unwrap();
        let output = child.stdout.take().unwrap();
        let (send, receive) = mpsc::channel();
        let reader = std::thread::spawn(move || {
            for line in BufReader::new(output).lines() {
                send.send(serde_json::from_str::<Value>(&line.unwrap()).unwrap())
                    .unwrap();
            }
        });
        let send = |input: &mut std::process::ChildStdin, frame: Value| {
            writeln!(input, "{frame}").unwrap()
        };
        let receive_frame = || receive.recv_timeout(Duration::from_secs(5)).unwrap();
        send(
            &mut input,
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
                "protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"wire","version":"1"}
            }}),
        );
        assert_eq!(receive_frame()["id"], 1);
        send(
            &mut input,
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        );
        send(
            &mut input,
            json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{
                "name":"research","arguments":{"question":"Where is routing defined?","thread_id":THREAD},
                "_meta":{"progressToken":0}
            }}),
        );
        let opening = receive_frame();
        assert_eq!(
            opening["params"],
            json!({
                "progressToken":0,"progress":0.0,"message":"⠐⠴⣄⠂⡒⠁ Researching…"
            })
        );
        let mut previous = 0.0;
        loop {
            let frame = receive_frame();
            assert_eq!(frame["method"], "notifications/progress");
            let value = frame["params"]["progress"].as_f64().unwrap();
            assert!(value > previous);
            assert_eq!(frame["params"]["progressToken"], 0);
            if value >= 3.0 {
                let message = frame["params"]["message"].as_str().unwrap();
                assert!(message.ends_with(" Reading the router…"));
                assert_eq!(message.split_once(' ').unwrap().0.chars().count(), 6);
            }
            if value > 3.0 {
                assert_eq!(value, 3.5);
                break;
            }
            previous = value;
        }
        finish.send(()).unwrap();
        let response = receive_frame();
        assert_eq!(response["id"], 2);
        assert_eq!(response["result"]["content"][0]["text"], result);
        drop(input);
        assert!(child.wait().unwrap().success());
        server.join().unwrap();
        reader.join().unwrap();
        assert!(receive.try_recv().is_err());
    }

    #[test]
    fn mcp_research_denial_keeps_the_terms_command_copyable() {
        let (url, server) = super::api_fixture_server("403 Forbidden", "");
        let result = call_mcp_tool(&mut command(&url), "research", json!({"question":"Why?"}));
        server.join().unwrap();
        assert!(
            result["content"][0]["text"]
                .as_str()
                .unwrap()
                .ends_with("\n\n  githits settings terms")
        );
    }

    #[test]
    fn mcp_interrupted_follow_up_keeps_the_thread_for_support() {
        let (url, listener) = listen();
        let server = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            check(
                &read_request(&mut client),
                true,
                json!({
                    "thread_id":THREAD,"question":"Continue?", "source_format":"mcp"
                }),
            );
        });
        let result = call_mcp_tool(
            command(&url).env("GITHITS_ENV", "dev"),
            "research",
            json!({"question":"Continue?", "thread_id":THREAD, "format":"json"}),
        );
        server.join().unwrap();
        let error: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(error["thread_id"], THREAD);
        assert_eq!(error["retryable"], false);
        assert!(
            error["error"]
                .as_str()
                .unwrap()
                .ends_with("If you contact support@githits.com about this run, include thread_id.")
        );
    }

    #[test]
    fn mcp_research_returns_typed_target_details_and_ids_without_a_progress_token() {
        let (url, listener) = listen();
        let server = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            check(
                &read_request(&mut client),
                true,
                json!({
                    "target":"lp:project","question":"Where is routing defined?","source_format":"url"
                }),
            );
            let terminal = event(
                "error",
                json!({
                    "status":400,"code":"VALIDATION_ERROR","detail":"Could not resolve target.",
                    "target_error_code":"TARGET_RESOLUTION_FAILED","target_resolution_reason":"unsafe_latest_version",
                    "hint":"Choose a published version.","tool_call_id":RUN,"thread_id":THREAD
                }),
            );
            let progress = event(
                "progress",
                json!({"sequence":1,"stage":"resolving","message":"Resolving target…"}),
            );
            reply(&mut client, STREAM, &progress, &terminal);
        });
        let result = call_mcp_tool(
            &mut command(&url),
            "research",
            json!({
                "target":"lp:project","question":"Where is routing defined?","source_format":"url","format":"json"
            }),
        );
        assert_eq!(result["isError"], true);
        let error: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(
            error,
            json!({
                "code":"INVALID_ARGUMENT","error":"Could not resolve target. Choose a published version.",
                "retryable":false,"tool_call_id":RUN,"thread_id":THREAD,"details":{
                    "status":400,"apiCode":"VALIDATION_ERROR","targetErrorCode":"TARGET_RESOLUTION_FAILED","reason":"unsafe_latest_version",
                    "hint":"Choose a published version."
                }
            })
        );
        server.join().unwrap();
    }
}

#[test]
fn oauth_refreshes_once_on_terms_for_regular_requests_and_research() {
    for args in [
        vec!["example", "query", "--json"],
        vec!["research", "Why?", "--json"],
    ] {
        let home = tempfile::tempdir().unwrap();
        let denial = (
            "403 Forbidden",
            r#"{"code":"TERMS_ACCEPTANCE_REQUIRED","detail":"Accept terms."}"#.to_owned(),
        );
        let (scope, server) = oauth_test_server(|url| {
            vec![
                denial.clone(),
                oauth_metadata(url),
                ("200 OK", r#"{"access_token":"fake-fresh-access"}"#.into()),
                denial,
            ]
        });
        save_auth_fixture(&home.path().join("githits/auth"), &scope, None);
        let output = file_auth_cli(home.path(), &scope)
            .env("GITHITS_PUBLIC_API_URL", &scope)
            .env("GITHITS_DISABLE_UPDATE_CHECK", "1")
            .args(args)
            .output()
            .unwrap();
        let result: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(result["code"], "TERMS_ACCEPTANCE_REQUIRED");
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 4);
        assert_eq!(
            request_header(&requests[3], "authorization"),
            Some("Bearer fake-fresh-access")
        );
    }
}

#[test]
fn oauth_throttle_reaches_tools_before_and_after_a_bearer_rejection() {
    for tool in ["example", "research"] {
        let soon = (time::OffsetDateTime::now_utc() + time::Duration::minutes(1))
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
        for discovery in [true, false] {
            for expiry in [Some(soon.as_str()), None, Some("2025-01-02T03:04:05.000Z")] {
                let home = tempfile::tempdir().unwrap();
                let (scope, server) = oauth_test_server(|url| {
                    let mut replies = vec![];
                    if expiry.is_none() {
                        replies.push((
                            "401 Unauthorized",
                            r#"{"code":"AUTHENTICATION_REQUIRED","detail":"Sign in."}"#.into(),
                        ));
                    }
                    if !discovery {
                        replies.push(oauth_metadata(url));
                    }
                    replies.push(("429 Too Many Requests\r\nRetry-After: 19", "{}".into()));
                    if expiry == Some(soon.as_str()) {
                        replies.push((
                            "403 Forbidden",
                            r#"{"code":"TERMS_ACCEPTANCE_REQUIRED","detail":"Accept terms."}"#
                                .into(),
                        ));
                    }
                    replies
                });
                save_auth_fixture(&home.path().join("githits/auth"), &scope, expiry);
                let output = file_auth_cli(home.path(), &scope)
                    .env("GITHITS_PUBLIC_API_URL", &scope)
                    .env("GITHITS_DISABLE_UPDATE_CHECK", "1")
                    .args([tool, "probe", "--json"])
                    .output()
                    .unwrap();
                let result: Value = serde_json::from_slice(&output.stderr).unwrap();
                let requests = server.join().unwrap();
                if expiry == Some(soon.as_str()) {
                    assert_eq!(
                        request_header(requests.last().unwrap(), "authorization"),
                        Some("Bearer fake-oauth-access")
                    );
                }
                assert_eq!(result["code"], "RATE_LIMITED");
                assert_eq!(result["retryable"], true);
                assert_eq!(result["details"]["retryAfterSeconds"], 19);
                assert_eq!(result["error"], "Too many GitHits sign-in requests.");
            }
        }
    }
}

fn ended_support(version: &str) -> Value {
    serde_json::json!({
        "findings":[], "retained_warnings":[], "content_safety":{"filtered":false},
        "upstream_support":{
            "product":"Fixture","line":"1","version":version,"scope":"Security",
            "status":"end_of_life","ends_on":"2025-03-01","stale":false,"gaps":[],
            "security_evidence":[{"source":"https://example.org/schedule","authority":"publisher",
            "method":"manual","observed_at":"2026-01-01T10:00:00Z","ends_on":"2025-03-01"}]
        }
    })
}

#[test]
fn resolved_dependency_scope_and_limit_reach_the_wire_from_both_hosts() {
    use serde_json::json;
    let mut reports = Vec::new();
    for (mcp, format, verbose) in [
        (true, "text", false),
        (true, "text", true),
        (false, "text", false),
        (false, "json", false),
        (true, "json", false),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let mut client = accept_fixture_client(&listener);
            let request = read_request(&mut client);
            let path = request.split_whitespace().nth(1).unwrap();
            assert!(path.contains("vulnerabilities.related%2Clifecycle%2C"));
            assert!(path.contains("vulnerabilities.transitive.advisories%2C"));
            let evidence = path.contains("vulnerabilities.evidence");
            let references = path.contains("vulnerabilities.evidence.references");
            assert!(evidence && references == verbose);
            assert!(path.contains("advisory_scope=all") && path.contains("min_severity=high"));
            assert!(path.contains("include_withdrawn=true"));
            // Every surface asks for every transitive row.
            assert!(!path.contains("transitive_advisory_limit"));
            let empty = json!({"entries":[],"page_info":{"total_count":0,"has_next_page":false}});
            let report = json!({
                "package":{"registry":"npm","name":"fixture","version":"1.0.0"},
                "lifecycle":ended_support("1.0.0"),
                "filters":{"advisory_scope":"all","min_severity":"high","include_withdrawn":true,"include_bundled_only_findings":false},
                "vulnerabilities":{
                    "summary":{"affected_vulnerability_count":0,"regular_affected_vulnerability_count":0,
                        "bundled_group_count":0,"bundled_advisory_count":0,"non_affecting_vulnerability_count":0,
                        "all_vulnerability_count":0,"unknown_vulnerability_count":0,"assessment_status":"non_affecting",
                        "assessment_reasons":[],"current_version_affected":false},
                    "bundled":{"groups":[]},"advisories":empty,"related":empty,
                    "transitive":{"resolved_version_count":2,"affected_package_count":0,"affected_finding_count":0,
                        "non_affecting_finding_count":1,"unknown_finding_count":0,
                        "advisories":{"total_count":1,"package_count":1,"truncated":false,
                            "by_severity":{"malware":0,"critical":0,"high":1,"medium":0,"low":0,"unrated":0},
                            "entries":[{"registry":"npm","name":"past","version":"2.0.0","osv_id":"GHSA-past",
                                "severity_score":8.0,"assessment_status":"non_affecting","assessment_reasons":[],
                                "matched_affected_version_ranges":[],"higher_fixed_versions":[],"advisory_publications":[]}]}
                    }
                }
            });
            respond(&mut client, "200 OK", &report.to_string());
        });
        let mut command = without_npm_update_check();
        command
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
        let text = if mcp {
            let result = call_mcp_tool(
                &mut command,
                "pkg_vulns",
                json!({"target":"npm:fixture","format":format,"verbose":verbose,
                "include_transitive":true,"advisory_scope":"all","min_severity":"high","include_withdrawn":true}),
            );
            assert_ne!(result["isError"], true);
            result["content"][0]["text"].as_str().unwrap().to_owned()
        } else {
            command.args([
                "pkg",
                "vulns",
                "npm:fixture",
                "--transitive",
                "--scope",
                "all",
                "--severity",
                "high",
                "--include-withdrawn",
            ]);
            if format == "json" {
                command.arg("--json");
            }
            let output = command.output().unwrap();
            assert!(output.status.success());
            String::from_utf8(output.stdout).unwrap()
        };
        server.join().unwrap();
        if format == "json" {
            let report: Value = serde_json::from_str(&text).unwrap();
            let support = &report["lifecycle"]["upstreamSupport"];
            assert_eq!(support["status"], "END_OF_LIFE");
            assert_eq!(support["stale"], false);
            assert_eq!(support["securityEvidence"][0]["authority"], "PUBLISHER");
            let graph = &report["transitive"];
            assert_eq!(graph["withdrawnAdvisoriesIncluded"], false);
            assert_eq!(graph["summary"]["affectedCount"], 0);
            assert_eq!(graph["summary"]["occurrenceCount"], 1);
            assert_eq!(
                graph["packages"][0]["occurrences"][0]["affectsResolvedVersion"],
                false
            );
            assert_eq!(
                graph["packages"][0]["occurrences"][0]["fixVersionsAboveResolved"],
                json!([])
            );
            reports.push(report);
        } else {
            assert_eq!(
                text.matches("Fixture 1 security support ended 2025-03-01")
                    .count(),
                1
            );
            assert_eq!(
                text.contains("Source: https://example.org/schedule"),
                verbose
            );
            assert!(text.contains("past@2.0.0 [non-affecting]"));
        }
    }
    assert_eq!(reports[0], reports[1]);
}

/// The text of the CLI and of MCP for a report read in one request per body.
fn vulnerability_texts(
    bodies: &[serde_json::Value],
    targets: &[&str],
    arguments: &[&str],
) -> [String; 2] {
    let serve = || {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let bodies: Vec<_> = bodies.iter().map(ToString::to_string).collect();
        let server = std::thread::spawn(move || {
            for body in bodies {
                let mut client = accept_fixture_client(&listener);
                read_request(&mut client);
                respond(&mut client, "200 OK", &body);
            }
        });
        (url, server)
    };
    let (url, server) = serve();
    let output = without_npm_update_check()
        .env("GITHITS_ENV", "prod")
        .env("GITHITS_PUBLIC_API_URL", url)
        .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
        .args(["pkg", "vulns"])
        .args(targets)
        .args(arguments)
        .output()
        .unwrap();
    server.join().unwrap();
    assert!(output.status.success(), "{output:?}");
    let cli = String::from_utf8(output.stdout).unwrap();
    let mut call = serde_json::json!({"format":"text","verbose":arguments.contains(&"--verbose")});
    match targets {
        [target] => call["target"] = (*target).into(),
        _ => call["targets"] = targets.into(),
    }
    if let Some(at) = arguments.iter().position(|value| *value == "--scope") {
        call["advisory_scope"] = arguments[at + 1].replace('-', "_").into();
    }
    let (url, server) = serve();
    let result = call_mcp_tool(
        without_npm_update_check()
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture"),
        "pkg_vulns",
        call,
    );
    server.join().unwrap();
    [
        cli,
        result["content"][0]["text"].as_str().unwrap().to_owned(),
    ]
}

fn krb5_origin() -> serde_json::Value {
    serde_json::json!({
        "evidence_kind":"verified_build","distribution":"centos","package_type":"rpm",
        "package_name":"krb5-libs","release":"1.15.1-55","source_package":"krb5",
        "stream":"centos:7","architecture":"x86_64","member_paths":["demo.libs/libkrb5.so.3"]
    })
}

fn krb5_coverage(undecided: &[&str]) -> serde_json::Value {
    serde_json::json!({
        "component":"MIT Kerberos","component_version":"1.15.1","platform":"linux-x64",
        "unresolved_advisory_count":undecided.len(),"continuing_advisory_count":0,
        "member_count":2,"unchecked_vendor_patch_member_count":0,
        "advisory_ids":undecided,"version_matched_advisory_ids":[],
        "version_matched_severity":{
            "highest_score":null,"critical":0,"high":0,"medium":0,"low":0,"unscored":0
        },
        "reasons":[],"distribution_origins":[krb5_origin()]
    })
}

fn krb5_report(scope: &str, undecided: &[&str]) -> serde_json::Value {
    let group = |id: &str, flags: &[&str]| {
        serde_json::json!({
            "component":"MIT Kerberos","component_version":"1.15.1","platform":"linux-x64",
            "artifact_path":"/demo.whl","match_basis":"linked_code","uncertainty_flags":flags,
            "member_paths":["demo.libs/libkrb5.so.3"],"advisory_count":1,"advisory_ids":[id],
            "component_severity":{"highest_score":7.5,"scores":[
                {"band":"high","score":7.5,"score_type":"CVSS_V3","advisory_ids":[id]}
            ]},
            "distribution_origins":[krb5_origin()]
        })
    };
    let matched = |id: &str, group: usize| {
        serde_json::json!({
            "osv_id":id,"advisory_publications":[],"matches":{"entries":[{
                "group_index":group,"advisory_id":id,"source":"osv","members":[{"member_index":0}],
                "verified_replacement_version":null,"complete":true
            }]}
        })
    };
    serde_json::json!({
        "package":{"registry":"npm","name":"demo","version":"2.0.0"},
        "filters":{"advisory_scope":scope,"include_withdrawn":false,"include_bundled_only_findings":false},
        "vulnerabilities":{
            "summary":{
                "affected_vulnerability_count":2,"regular_affected_vulnerability_count":0,
                "bundled_group_count":2,"bundled_advisory_count":2,"non_affecting_vulnerability_count":0,
                "all_vulnerability_count":2,"unknown_vulnerability_count":0,"current_version_affected":true,
                "assessment_status":"affected","assessment_reasons":[],
                "coverage_gaps":[{
                    "check":"artifact","reason":"incomplete","message":"Some symbols were not read.",
                    "next_step":"Inspect the wheel.","component":"MIT Kerberos",
                    "component_version":"1.15.1","retry_at":null,"advisory_id":null,"advisory_count":null,"sample_advisory_ids":null
                }]
            },
            "advisories":{"entries":[],"page_info":{"total_count":0,"has_next_page":false}},
            "bundled":{
                "groups":[group("CVE-A", &[]), group("CVE-B", &["optional_feature_applicability"])],
                "advisories":{"entries":[matched("CVE-A", 0), matched("CVE-B", 1)],"next_cursor":null}
            },
            "component_coverage":[krb5_coverage(undecided)],
            "undecided_outside_components_count":0
        }
    })
}

/// Each fact about where a file came from, and each file, is in a report once.
fn assert_origin_once(text: &str) {
    for fact in [
        "Verified distribution build: centos:7 krb5-libs 1.15.1-55 (x86_64)",
        "Source package: krb5",
        "demo.libs/libkrb5.so.3",
    ] {
        assert_eq!(text.matches(fact).count(), 1, "{fact}\n{text}");
    }
}

/// The affected rows list the file, so the component entry adds only its origin,
/// whether or not the component has undecided advisories.
#[test]
fn verbose_text_lists_each_bundled_file_and_origin_once() {
    for undecided in [&[][..], &["CVE-C"]] {
        let report = krb5_report("affected", undecided);
        for text in vulnerability_texts(&[report], &["npm:demo@2.0.0"], &["--verbose"]) {
            assert_origin_once(&text);
            let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
            assert_eq!(
                flat.matches("1 matching file (listed above)").count(),
                1,
                "{text}"
            );
        }
    }
}

/// A file says which build has it unless all of them do. A group whose files an
/// earlier one printed says so. One with a file of its own prints that, also when
/// the origins above mention it.
#[test]
fn verbose_text_names_the_build_of_a_file_that_only_one_has() {
    let build = |release: &str, files: &[&str]| {
        let mut origin = krb5_origin();
        origin["release"] = release.into();
        origin["member_paths"] = files.into();
        origin
    };
    let origins = serde_json::json!([build("1-50", &["a.so"]), build("1-51", &["a.so", "b.so"])]);
    let all = &["a.so", "b.so", "c.so"][..];
    for (first, second) in [(all, all), (&["a.so", "c.so"], &["b.so"])] {
        let same = first == second;
        let mut body = krb5_report("affected", &[]);
        let report = &mut body["vulnerabilities"];
        report["component_coverage"][0]["distribution_origins"] = origins.clone();
        let groups = report["bundled"]["groups"].as_array_mut().unwrap();
        for (group, files) in groups.iter_mut().zip([first, second]) {
            group["member_paths"] = files.into();
            group["distribution_origins"] = origins.clone();
        }
        let rows = report["bundled"]["advisories"]["entries"].as_array_mut();
        for (row, files) in rows.unwrap().iter_mut().zip([first, second]) {
            row["matches"]["entries"][0]["members"] = (0..files.len())
                .map(|at| serde_json::json!({"member_index":at}))
                .collect();
        }
        let bodies = [body];
        for text in vulnerability_texts(&bodies, &["npm:demo@2.0.0"], &["--verbose"]) {
            for (fact, count) in [
                (
                    "Verified distribution builds: centos:7 krb5-libs 1-50, 1-51 (x86_64)\n",
                    1,
                ),
                ("      File: a.so (matched from OSV)\n", 1),
                (
                    "      File: b.so (1-51; matched from OSV)\n",
                    usize::from(same),
                ),
                ("      File: b.so (1-51)\n", usize::from(!same)),
                ("\n    File: b.so (matched from OSV)\n", usize::from(!same)),
                ("\n    File: c.so (matched from OSV)\n", 1),
                ("(listed above)", usize::from(same)),
                ("a.so", 1),
                ("b.so", if same { 1 } else { 2 }),
                ("c.so", 1),
            ] {
                assert_eq!(text.matches(fact).count(), count, "{fact}\n{text}");
            }
        }
    }
}

/// A scope without affected components still explains a check of one.
#[test]
fn a_component_check_stays_visible_where_affected_components_are_hidden() {
    for scope in ["unknown", "non-affecting"] {
        for verbose in [false, true] {
            let mut arguments = vec!["--scope", scope];
            if verbose {
                arguments.push("--verbose");
            }
            let report = krb5_report(&scope.replace('-', "_"), &[]);
            for text in vulnerability_texts(
                std::slice::from_ref(&report),
                &["npm:demo@2.0.0"],
                &arguments,
            ) {
                let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
                assert!(!flat.contains("Affected bundled components"), "{text}");
                assert_eq!(
                    flat.matches("Incomplete checks for bundled components MIT Kerberos 1.15.1: Some symbols were not read. Inspect the wheel.").count(),
                    1,
                    "{text}"
                );
            }
        }
    }
}

mod vulnerability_batch {
    use super::*;
    use serde_json::json;

    #[test]
    fn help_shows_two_different_pinned_packages() {
        let output = without_npm_update_check()
            .args(["pkg", "vulns", "--help"])
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(
            String::from_utf8(output.stdout)
                .unwrap()
                .contains("Example: githits pkg vulns npm:express@4.18.2 npm:lodash@4.17.21")
        );
    }

    const SPECS: [&str; 7] = [
        "npm:form-data@4.0.6",
        "pypi:demo@1.2",
        "npm:form-data@4.0.7",
        "npm:form-data@4.0.6",
        "npm:undici@6.19.7",
        "npm:undici@6.29.2",
        "zig:demo@1.0.0",
    ];

    fn command(url: &str) -> Command {
        let mut command = without_npm_update_check();
        command
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .args(["pkg", "vulns"]);
        command
    }

    /// A component version on Linux x64 whose advisories share one score.
    fn platform_group(component: &str, version: &str, ids: &[&str], score: Option<f64>) -> Value {
        json!({
            "component":component,"component_version":version,"platform":"linux-x64",
            "uncertainty_flags":[],"advisory_count":ids.len(),"advisory_ids":ids,
            "component_severity":{"highest_score":score,"scores":[{
                "band":if score.is_some() {"critical"} else {"unscored"},
                "score":score,"score_type":score.map(|_| "CVSS_V3"),"advisory_ids":ids
            }]},
            "replacement_check":null
        })
    }

    fn comparison(component: &str, version: &str, cleared: usize, remaining: &[&str]) -> Value {
        json!({
            "component":component,"installed_versions":[version],"candidate_versions":[],
            "fixes_component":remaining.is_empty(),
            "cleared_advisory_count":cleared,"remaining_advisory_ids":remaining,
            "unresolved_advisory_ids":[],"introduced_advisory_ids":[],
            "unresolved_candidate_advisory_ids":[]
        })
    }

    pub(super) fn result(index: usize, status: &str, version: Option<&str>) -> Value {
        let complete = matches!(status, "affected" | "non_affecting");
        let empty = json!({"entries":[],"page_info":{"total_count":0,"has_next_page":false,"end_cursor":null}});
        let mut assessment = json!({
            "version":version,"assessment_status":status,"assessment_complete":complete,
            "assessment_reasons":[],"coverage_gaps":[],
            "affected_vulnerability_count":u8::from(status=="affected"),
            "unknown_vulnerability_count":u8::from(status=="unknown"),
            "non_affecting_vulnerability_count":0,"upgrade_paths":[],"upgrade_path_details":[],"findings":[],
            "bundled":{"platform_groups":[]},"upgrade_guidance":null,
            "advisories":empty,"related":empty
        });
        if matches!(status, "affected" | "unknown") {
            assessment["findings"] = json!([{
                "osv_id":"GHSA-example", "source_url":"https://example.org/source", "aliases":["CVE-example"], "severity_score":null,
                "severity_type":null, "is_malicious":false, "assessment_status":status, "fixed_in_versions":[],
                "assessment_complete":complete, "advisory_publications":[{
                    "original_id":"example",
                    "source_publisher":"github","url":"https://example.org/advisory"
                }]
            }]);
        }
        if status == "unknown" {
            assessment["coverage_gaps"] = json!([{"advisory_count":null,"sample_advisory_ids":null,"check":"range","reason":"unresolved",
                "message":"Uncertain range","advisory_id":"GHSA-example",
                "next_step":"Check upstream","retry_at":null}]);
        }
        json!({"index":index,"assessment":assessment})
    }

    /// Compact text names the build with the affected row, verbose text only with
    /// the component's entry.
    #[test]
    fn batch_text_states_a_bundled_origin_once() {
        let mut row = result(0, "affected", Some("4.0.6"));
        let assessment = &mut row["assessment"];
        assessment["bundled"]["platform_groups"] = json!([platform_group(
            "MIT Kerberos",
            "1.15.1",
            &["CVE-A"],
            Some(9.8)
        )]);
        assessment["component_coverage"] = json!([super::krb5_coverage(&["CVE-C"])]);
        let body = json!({"results":[row,result(1,"non_affecting",Some("1.2"))]});
        for verbose in [false, true] {
            let arguments = if verbose { &["--verbose"][..] } else { &[] };
            for text in
                super::vulnerability_texts(std::slice::from_ref(&body), &SPECS[..2], arguments)
            {
                if verbose {
                    super::assert_origin_once(&text);
                } else {
                    assert_eq!(text.matches("krb5-libs").count(), 1, "{text}");
                }
            }
        }
    }

    #[test]
    fn batch_findings_state_each_missing_fix_in_the_advisory_block() {
        let mut row = result(0, "affected", Some("4.0.6"));
        let assessment = &mut row["assessment"];
        let mut second = assessment["findings"][0].clone();
        second["osv_id"] = json!("GHSA-second");
        let mut third = second.clone();
        third["osv_id"] = json!("GHSA-third");
        third["fixed_in_versions"] = json!(["4.0.7"]);
        assessment["findings"]
            .as_array_mut()
            .unwrap()
            .extend([second, third]);
        assessment["affected_vulnerability_count"] = json!(3);
        let body = json!({"results":[row,result(1,"non_affecting",Some("1.2"))]});
        for verbose in [false, true] {
            let (url, server) = api_fixture_server("200 OK", body.to_string());
            let mut cmd = command(&url);
            cmd.args(&SPECS[..2]);
            if verbose {
                cmd.arg("--verbose");
            }
            let output = cmd.output().unwrap();
            server.join().unwrap();
            assert!(output.status.success());
            let text = String::from_utf8(output.stdout).unwrap();
            let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
            assert_eq!(words.matches("fix none reported").count(), 2, "{text}");
            assert!(text.contains("GHSA-second") && text.contains("GHSA-third"));
            assert!(words.contains("fixed in 4.0.7 (source-reported)"));
            assert!(
                words.contains("3 advisories affect this version (3 unrated)."),
                "{text}"
            );
        }
    }

    #[test]
    fn both_batch_hosts_rank_publications_and_preserve_verbose_evidence() {
        let mut affected = result(0, "affected", Some("4.0.6"));
        affected["assessment"]["assessment_reasons"] =
            json!(["REVIEWED_FIX_DISAGREEMENT", "FUTURE_REASON"]);
        let finding = &mut affected["assessment"]["findings"][0];
        finding["severity_score"] = json!(8.0);
        finding["summary"] = json!("Request parsing error");
        finding["fixed_in_versions"] = json!(["4.0.6", "4.0.7", "2.5.5"]);
        finding["advisory_publications"] = json!([
            {"original_id":"CVE-example","source_publisher":"cve_list","url":"https://example.org/alias"},
            {"original_id":"GHSA-example","source_publisher":"osv","url":"https://example.org/source"},
            {"original_id":"GHSA-example","source_publisher":"github_project","url":"https://example.org/original"}
        ]);
        let mut unresolved = result(1, "unknown", Some("1.2"));
        unresolved["assessment"]["assessment_reasons"] = json!(["shipped_components_incomplete"]);
        unresolved["assessment"]["findings"][0]["advisory_publications"] = json!([
            {"original_id":"","source_publisher":"osv","url":"https://example.org/no-id"}
        ]);
        let mut bundled = result(2, "affected", Some("4.0.7"));
        let assessment = &mut bundled["assessment"];
        assessment["affected_vulnerability_count"] = json!(0);
        assessment["findings"] = json!([]);
        assessment["bundled"] = json!({"platform_groups":[
            platform_group("tar", "6.2.1", &["CVE-a", "CVE-b", "CVE-c"], Some(9.0))
        ]});
        assessment["upgrade_guidance"] = json!({
            "status":"checks_in_progress",
            "coverage_gaps":[],
            "upstream_releases":[],
            "candidates":[{
                "version":"5.0.0",
                "status":"partial",
                "package_check":"non_affecting",
                "coverage_gaps":[{
                    "check":"artifact",
                    "reason":"candidate_gap",
                    "message":"Another check is incomplete.",
                    "next_step":"Check the candidate publication.",
                    "retry_at":null,
                    "advisory_id":"GHSA-bundle",
                    "advisory_count":null,
                    "sample_advisory_ids":null
                }],
                "components":[comparison("tar", "6.2.1", 3, &[])]
            }]
        });
        let body = json!({"results":[affected,unresolved,bundled]});
        for mcp in [false, true] {
            for (verbose, json) in [(false, false), (true, false), (false, true)] {
                let (url, server) = api_fixture_server("200 OK", body.to_string());
                let text = if mcp {
                    let mut cmd = without_npm_update_check();
                    cmd.env("GITHITS_ENV", "prod")
                        .env("GITHITS_PUBLIC_API_URL", &url)
                        .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
                    let reply = call_mcp_tool(
                        &mut cmd,
                        "pkg_vulns",
                        json!({"targets":&SPECS[..3],"verbose":verbose,"format":if json {"json"} else {"text"}}),
                    );
                    reply["content"][0]["text"].as_str().unwrap().to_owned()
                } else {
                    let mut cmd = command(&url);
                    cmd.args(&SPECS[..3]);
                    if verbose {
                        cmd.arg("--verbose");
                    }
                    if json {
                        cmd.arg("--json");
                    }
                    let output = cmd.output().unwrap();
                    assert!(output.status.success());
                    String::from_utf8(output.stdout).unwrap()
                };
                server.join().unwrap();
                assert_eq!(text.ends_with('\n'), !mcp);
                if json {
                    let report: Value = serde_json::from_str(&text).unwrap();
                    let row = &report["results"][0]["assessment"]["findings"][0];
                    assert_eq!(row["severityScore"].as_u64(), Some(8));
                    assert_eq!(row["summary"], "Request parsing error");
                    assert_eq!(row["fixedInVersions"], json!(["4.0.6", "4.0.7", "2.5.5"]));
                    let unknown = &report["results"][1]["assessment"]["findings"][0];
                    assert_eq!(unknown.get("summary"), Some(&Value::Null));
                    assert_eq!(unknown["fixedInVersions"], json!([]));
                    assert_eq!(row["advisoryPublications"].as_array().unwrap().len(), 3);
                    assert!(
                        report["results"][1]["assessment"]["findings"][0]["severityScore"]
                            .is_null()
                    );
                    let bundled = &report["results"][2]["assessment"];
                    assert_eq!(bundled["affectedVulnerabilityCount"], 0);
                    assert_eq!(bundled["findings"], json!([]));
                    let group = &bundled["bundledAdvisoryGroups"][0];
                    assert_eq!(group["componentVersion"], "6.2.1");
                    assert_eq!(group["platform"], "linux-x64");
                    assert_eq!(group["advisoryIds"], json!(["CVE-a", "CVE-b", "CVE-c"]));
                    assert!(
                        bundled["bundledUpgradeGuidance"]
                            .get("upstreamReleases")
                            .is_none()
                    );
                    assert_eq!(group["advisoryCount"], 3);
                    assert_eq!(
                        group["componentSeveritySummary"]["highestScore"].as_u64(),
                        Some(9)
                    );
                    let candidate = &bundled["bundledUpgradeGuidance"]["candidates"][0];
                    assert_eq!(candidate["packageCheck"], "NON_AFFECTING");
                    assert!(candidate.get("artifactPath").is_none());
                    assert_eq!(candidate["components"][0]["clearedAdvisoryCount"], 3);
                    assert_eq!(candidate["status"], "PARTIAL");
                    assert_eq!(
                        bundled["bundledUpgradeGuidance"]["status"],
                        "CHECKS_IN_PROGRESS"
                    );
                    assert_eq!(bundled["assessmentStatus"], "affected");
                    assert_eq!(candidate["coverageGaps"][0]["advisoryId"], "GHSA-bundle");
                    assert_eq!(
                        candidate["coverageGaps"][0].get("retryAt"),
                        Some(&Value::Null)
                    );
                } else {
                    assert!(
                        text.contains("  unrated  GHSA-example  [unknown]\n"),
                        "{text}"
                    );
                    let fixes = if verbose {
                        "    fixed in     4.0.6, 4.0.7, 2.5.5 (source-reported)\n"
                    } else {
                        "    fixed in 4.0.6, 4.0.7, 2.5.5 (source-reported)\n"
                    };
                    // Verbose headlines cite the shared sources section; compact names the primary.
                    // Verbose text has a row for the aliases.
                    let refs = if verbose { " [1,2,3]" } else { "  CVE-example" };
                    assert!(
                        text.contains(&format!("  high  GHSA-example{refs}\n    Request parsing error\n    GitHub's reviewed advisory lists this version as fixed, but the project's\n    own advisory still lists it as affected.\n{fixes}")),
                        "{text}"
                    );
                    let none = if verbose {
                        "fix          none reported"
                    } else {
                        "fix      none reported"
                    };
                    // The finding's open check stands in place of the general reason.
                    let reason = "Uncertain range Check upstream";
                    assert!(
                        text.contains(&format!("    {reason}\n    {none}\n")),
                        "{text}"
                    );
                    let primary = if verbose {
                        "  [3] GHSA-example (GitHub) - https://example.org/original"
                    } else {
                        "    GitHub  https://example.org/original\n"
                    };
                    assert!(text.contains(primary), "{text}");
                    // The unknown finding has no citable publication, so its source URL stays.
                    assert_eq!(
                        text.matches("https://example.org/source").count(),
                        if verbose { 2 } else { 1 }
                    );
                    assert_eq!(text.contains("https://example.org/alias"), verbose);
                    assert!(!text.contains("https://example.org/no-id"));
                    assert_eq!(text.matches("Uncertain range").count(), 1, "{text}");
                    assert!(!text.contains("SHIPPED_COMPONENTS_INCOMPLETE"));
                    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
                    assert!(!words.contains("FUTURE_REASON"));
                    // The listed gap explains the shipped-code reason.
                    assert!(
                        !words.contains("Bundled-component checks are incomplete"),
                        "{words}"
                    );
                    assert!(words.contains("Vulnerabilities: 2 of 3 targets affected, 1 with none confirmed; 1 assessment incomplete."));
                    assert!(words.contains("3 advisories affect bundled components (3 critical); none are known to affect the package itself."));
                    assert!(
                        words.contains("tar 6.2.1: 3 advisories, 3 critical"),
                        "{words}"
                    );
                    assert!(words.contains(
                        "Upgrade to 5.0.0 fixes all 3 bundled advisories (other checks failed or incomplete). GitHits has not finished checking newer package releases for these fixes."
                    ), "{words}");
                    assert_eq!(
                        words.contains("Upgrade: form-data 5.0.0 fixes 3 of 3 (other checks failed or incomplete) | fixes 1 of 1 component"),
                        verbose,
                        "{words}"
                    );
                    // Compact text says that a check is open; verbose text explains it.
                    // Without a lookup, the advisory labels its check.
                    let check = if mcp {
                        "Upgrade to form-data 5.0.0 1 undecided advisory GHSA-bundle: Another check is incomplete."
                    } else {
                        "Upgrade to form-data 5.0.0 1 undecided advisory Another check is incomplete."
                    };
                    assert_eq!(words.contains(check), verbose, "{words}");
                    assert!(!words.contains("candidate_gap"), "{words}");
                    // Candidate gaps name the CLI advisory lookup; MCP has no such tool.
                    assert_eq!(
                        words.contains("Details: githits vulns GHSA-bundle"),
                        verbose && !mcp,
                        "{text}"
                    );
                    assert!(!words.contains("Details: githits vulns") || !mcp);
                    // A bundled-only affected release still offers a review of its one candidate.
                    let review = if mcp {
                        "pkg_upgrade_review registry=\"npm\" package_name=\"form-data\" current_version=\"4.0.7\" target_version=\"5.0.0\""
                    } else {
                        "githits pkg upgrade-review 'npm:form-data@4.0.7' --to '5.0.0'"
                    };
                    assert!(text.contains(review), "{text}");
                    assert!(
                        words.contains("Request parsing error GitHub's reviewed advisory"),
                        "{words}"
                    );
                    assert_eq!(words.matches("GitHub's reviewed advisory lists this version as fixed, but the project's own advisory still lists it as affected.").count(),1);
                }
            }
        }
    }

    #[test]
    fn bundled_batch_displays_candidate_verdicts_and_keeps_other_verified_paths() {
        const OPEN: &str = "No upgrade is confirmed to fix them: 5.0.0";
        let cases = [
            (
                Some("future_verdict"),
                "no_verified_replacement",
                format!("{OPEN} has an unknown verdict."),
            ),
            (
                Some("incompatible_platform"),
                "no_verified_replacement",
                format!("{OPEN} has no compatible build."),
            ),
            (
                Some("verified"),
                "verified_replacement_available",
                "Upgrade to 5.0.0 fixes both bundled advisories (verified). Version 5.1.0 fixes all of these advisories.".into(),
            ),
            (
                Some("conditional_platform"),
                "no_verified_replacement",
                "Upgrade to 5.0.0 fixes both bundled advisories, requires glibc 2.28+.".into(),
            ),
            (
                Some("partial"),
                "no_verified_replacement",
                "Upgrade to 5.0.0 fixes 1 of 2 bundled advisories.".into(),
            ),
            (
                None,
                "no_newer_stable_release",
                "No upgrade is available: there is no newer stable form-data release.".into(),
            ),
            (
                None,
                "checks_in_progress",
                "GitHits has not finished checking newer package releases for these fixes.".into(),
            ),
            (
                None,
                "no_verified_replacement",
                "No upgrade is confirmed to fix them.".into(),
            ),
        ];
        for (status, guidance_status, expected) in cases {
            let mut row = result(0, "affected", Some("4.0.6"));
            let assessment = &mut row["assessment"];
            assessment["affected_vulnerability_count"] = json!(0);
            assessment["findings"] = json!([]);
            assessment["bundled"] = json!({"platform_groups":[
                platform_group("tar", "6.2.1", &["CVE-a", "CVE-b"], None)
            ]});
            let candidates: Vec<_> = status
                .into_iter()
                .map(|status| {
                    let compared = if status == "partial" {
                        comparison("tar", "6.2.1", 1, &["CVE-b"])
                    } else {
                        comparison("tar", "6.2.1", 2, &[])
                    };
                    let mut candidate = json!({
                        "version":"5.0.0","status":status,"package_check":"non_affecting",
                        "coverage_gaps":[],"components":[compared]
                    });
                    if status == "conditional_platform" {
                        candidate["required_glibc_version"] = json!("2.28");
                    }
                    candidate
                })
                .collect();
            assessment["upgrade_guidance"] = json!({
                "status":guidance_status,"coverage_gaps":[],"upstream_releases":[],"candidates":candidates
            });
            if status == Some("verified") {
                assessment["upgrade_paths"] = json!(["5.0.0", "5.1.0"]);
            }
            let body = json!({"results":[row,result(1,"non_affecting",Some("1.2"))]});
            let (url, server) = api_fixture_server("200 OK", body.to_string());
            let output = command(&url).args(&SPECS[..2]).output().unwrap();
            server.join().unwrap();
            assert!(output.status.success(), "{status:?}");
            let text = String::from_utf8(output.stdout).unwrap();
            let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(words.contains(&expected), "{text}");
            assert!(
                text.contains("tar 6.2.1: 2 advisories, 2 unrated"),
                "{text}"
            );
            if status == Some("verified") {
                assert!(
                    text.contains(
                        "  githits pkg upgrade-review 'npm:form-data@4.0.6' --to '5.0.0'"
                    ),
                    "{text}"
                );
            }
        }
    }

    #[test]
    fn verbose_batch_names_the_shorter_side_of_each_component_comparison() {
        let mut row = result(0, "affected", Some("4.0.6"));
        let assessment = &mut row["assessment"];
        assessment["affected_vulnerability_count"] = json!(0);
        assessment["findings"] = json!([]);
        let installed = ["brace-expansion", "diff", "tar"];
        assessment["bundled"] = json!({
            "platform_groups":installed.map(|component| platform_group(component, "1", &[component], None))
        });
        let candidates = [
            ("5.0.0", &["brace-expansion", "diff"][..]),
            ("4.1.0", &["diff"][..]),
        ]
        .map(|(version, fixed)| {
            let components = installed.map(|component| {
                if fixed.contains(&component) {
                    comparison(component, "1", 1, &[])
                } else {
                    comparison(component, "1", 0, &[component])
                }
            });
            json!({
                "version":version,"status":"partial","package_check":"non_affecting",
                "coverage_gaps":[],"components":components
            })
        });
        assessment["upgrade_guidance"] = json!({
            "status":"no_verified_replacement","coverage_gaps":[],"upstream_releases":[],"candidates":candidates
        });
        let body = json!({"results":[row,result(1,"non_affecting",Some("1.2"))]});
        let (url, server) = api_fixture_server("200 OK", body.to_string());
        let output = command(&url)
            .args(&SPECS[..2])
            .arg("--verbose")
            .output()
            .unwrap();
        server.join().unwrap();
        assert!(output.status.success());
        let text = String::from_utf8(output.stdout).unwrap();
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        for expected in [
            "Upgrade to 5.0.0 fixes 2 of 3 bundled advisories; 4.1.0 fixes 1 of 3.",
            "Upgrade: form-data 5.0.0 fixes 2 of 3 | fixes 2 of 3 components; still affected or undecided: tar",
            "Upgrade: form-data 4.1.0 fixes 1 of 3 | fixes 1 of 3 components: diff",
        ] {
            assert!(words.contains(expected), "{text}");
        }
    }

    /// The comparison per platform is requested only for PyPI and where the layout
    /// shows it. All layouts read the component rows; verbose text and JSON also
    /// their reasons and the coverage of each upgrade.
    #[test]
    fn batch_requests_only_the_evidence_its_layout_shows() {
        let base = "vulnerabilities.upgrade_paths.details,vulnerabilities.upgrade_guidance,vulnerabilities.bundled";
        let profiles = format!("{base},vulnerabilities.upgrade_guidance.profiles");
        let lists = "vulnerabilities.advisories,vulnerabilities.related";
        let compact =
            format!("{profiles},vulnerabilities.components,vulnerabilities.analysis,{lists}");
        let compact_npm =
            format!("{base},vulnerabilities.components,vulnerabilities.analysis,{lists}");
        let coverage = "vulnerabilities.upgrade_guidance.coverage,vulnerabilities.components,vulnerabilities.components.details";
        let without_profiles = format!("{base},{coverage},vulnerabilities.analysis");
        let verbose_npm = format!("{without_profiles},{lists}");
        let full = format!("{profiles},{coverage},vulnerabilities.analysis.claims");
        let verbose = format!("{profiles},{coverage},vulnerabilities.analysis,{lists}");
        for (spec, flags, expected) in [
            ("pypi:requests@2.0.0", &[][..], compact.as_str()),
            ("pypi:requests@2.0.0", &["--verbose"], &verbose),
            ("pypi:requests@2.0.0", &["--json"], &without_profiles),
            ("pypi:requests@2.0.0", &["--json", "--verbose"], &full),
            ("npm:demo@2.0.0", &[], &compact_npm),
        ] {
            let body = json!({"results":[
                result(0,"non_affecting",Some("4.0.6")),result(1,"non_affecting",Some("2.0.0"))
            ]});
            let (url, server) = api_fixture_server("200 OK", body.to_string());
            let output = command(&url)
                .args([SPECS[0], spec])
                .args(flags)
                .output()
                .unwrap();
            let request = server.join().unwrap();
            assert!(output.status.success());
            let body: Value =
                serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
            assert_eq!(body["fields"], expected, "{spec} {flags:?}");
            // Compact text shows no title of a bundled advisory.
            let own_only = flags.is_empty().then_some(false);
            assert_eq!(
                body.get("include_bundled_only_findings"),
                own_only.map(Value::from).as_ref(),
                "{spec} {flags:?}"
            );
        }
        for (spec, format, verbose, expected) in [
            ("pypi:requests@2.0.0", "text", false, compact.as_str()),
            ("pypi:requests@2.0.0", "text", true, &verbose),
            ("pypi:requests@2.0.0", "json", false, &without_profiles),
            ("pypi:requests@2.0.0", "json", true, &full),
            ("npm:demo@2.0.0", "text", false, &compact_npm),
            ("npm:demo@2.0.0", "text", true, &verbose_npm),
        ] {
            let body = json!({"results":[
                result(0,"non_affecting",Some("4.0.6")),result(1,"non_affecting",Some("2.0.0"))
            ]});
            let (url, server) = api_fixture_server("200 OK", body.to_string());
            let mut mcp = without_npm_update_check();
            mcp.env("GITHITS_ENV", "prod")
                .env("GITHITS_PUBLIC_API_URL", &url)
                .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
            let arguments = json!({
                "targets":[SPECS[0], spec],"format":format,"verbose":verbose
            });
            let reply = call_mcp_tool(&mut mcp, "pkg_vulns", arguments);
            assert_ne!(reply["isError"], true, "{reply}");
            let request = server.join().unwrap();
            let body: Value =
                serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
            assert_eq!(body["fields"], expected, "MCP {spec} {format} {verbose}");
        }
    }

    #[test]
    fn disagreement_requires_reason_and_matching_affected_version() {
        let mut missing = result(0, "affected", Some("4.0.6"));
        missing["assessment"]["assessment_reasons"] = json!(["REVIEWED_FIX_DISAGREEMENT"]);
        let mut unknown = result(1, "unknown", Some("1.2"));
        unknown["assessment"]["assessment_reasons"] = json!(["REVIEWED_FIX_DISAGREEMENT"]);
        unknown["assessment"]["findings"][0]["fixed_in_versions"] = json!(["1.2"]);
        let mut no_reason = result(2, "affected", Some("4.0.7"));
        no_reason["assessment"]["findings"][0]["fixed_in_versions"] = json!(["4.0.7"]);
        let body = json!({"results":[missing,unknown,no_reason]});
        for mcp in [false, true] {
            let (url, server) = api_fixture_server("200 OK", body.to_string());
            let text = if mcp {
                let mut cmd = without_npm_update_check();
                cmd.env("GITHITS_ENV", "prod")
                    .env("GITHITS_PUBLIC_API_URL", &url)
                    .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
                call_mcp_tool(&mut cmd,"pkg_vulns",json!({"targets":&SPECS[..3]}))["content"][0]["text"].as_str().unwrap().to_owned()
            } else {
                let output = command(&url).args(&SPECS[..3]).output().unwrap();
                assert!(output.status.success());
                String::from_utf8(output.stdout).unwrap()
            };
            server.join().unwrap();
            let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
            assert_eq!(words.matches("See which:").count(), 2, "{words}");
            assert!(!words.contains("GitHub's reviewed advisory"));
            for target in &SPECS[..2] {
                let action = if mcp {
                    format!("pkg_vulns target={}", json!(target))
                } else {
                    format!("githits pkg vulns {target}")
                };
                let action = format!("  {action}");
                assert!(text.lines().any(|line| line == action), "{words}");
            }
        }
    }

    #[test]
    fn one_post_preserves_versions_duplicates_and_failures() {
        let mut first = result(0, "affected", Some("4.0.6"));
        first["assessment"]["upgrade_paths"] = json!(["4.0.7"]);
        first["assessment"]["lifecycle"] = super::ended_support("4.0.6");
        let body = json!({"results":[first,result(1, "unknown", Some("1.2")),result(2, "non_affecting", Some("4.0.7")),
            {"index":3,"assessment":first["assessment"]},
            {"index":4,"error":{"status":502,"code":"UPSTREAM_ERROR","detail":"Lookup failed","retryable":true}},
            result(5, "non_affecting", Some("6.29.2")),result(6, "unsupported", Some("1.0.0"))]});
        for json in [true, false] {
            let (url, server) = api_fixture_server("200 OK", body.to_string());
            let mut cmd = command(&url);
            cmd.args(SPECS);
            if json {
                cmd.arg("--json");
            }
            let output = cmd.output().unwrap();
            assert!(
                output.stderr.is_empty(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert_eq!(output.status.code(), Some(1));
            let request = server.join().unwrap();
            assert!(request.starts_with("POST /v1/packages/vulnerabilities/batch HTTP/1.1"));
            let targets: Vec<_> = SPECS
                .iter()
                .map(|spec| {
                    let (registry, rest) = spec.split_once(':').unwrap();
                    let (name, version) = rest.rsplit_once('@').unwrap();
                    json!({"registry":registry,"name":name,"version":version})
                })
                .collect();
            let (extra, lists) = if json {
                (
                    ",vulnerabilities.upgrade_guidance.coverage,vulnerabilities.components,vulnerabilities.components.details",
                    "",
                )
            } else {
                (
                    ",vulnerabilities.upgrade_guidance.profiles,vulnerabilities.components",
                    ",vulnerabilities.advisories,vulnerabilities.related",
                )
            };
            let mut expected = json!({
                "targets":targets,
                "fields":format!(
                    "vulnerabilities.upgrade_paths.details,vulnerabilities.upgrade_guidance,vulnerabilities.bundled{extra},vulnerabilities.analysis{lists}"
                )
            });
            if !json {
                expected["include_bundled_only_findings"] = json!(false);
            }
            assert_eq!(
                serde_json::from_str::<Value>(request.split_once("\r\n\r\n").unwrap().1).unwrap(),
                expected
            );
            if json {
                let report: Value = serde_json::from_slice(&output.stdout).unwrap();
                let rows = report["results"].as_array().unwrap();
                assert_eq!(rows.len(), SPECS.len());
                for (i, spec) in SPECS.iter().enumerate() {
                    assert_eq!(rows[i]["target"], *spec);
                }
                assert_eq!(rows[0], rows[3]);
                assert_eq!(rows[0]["assessment"]["upgradePaths"], json!(["4.0.7"]));
                assert_eq!(
                    rows[0]["assessment"]["lifecycle"]["upstreamSupport"]["version"],
                    "4.0.6"
                );
                assert!(rows[1]["assessment"].get("lifecycle").is_none());
                assert_eq!(
                    rows[1]["assessment"]["coverageGaps"][0]["nextStep"],
                    "Check upstream"
                );
                assert_eq!(
                    rows[1]["assessment"]["findings"][0]["advisoryPublications"][0],
                    json!({"originalId":"example","sourcePublisher":"github","url":"https://example.org/advisory"})
                );
                assert_eq!(
                    rows[1]["assessment"]["findings"][0]["osvId"],
                    "GHSA-example"
                );
                assert_eq!(
                    rows[1]["assessment"]["coverageGaps"][0]["advisoryId"],
                    "GHSA-example"
                );
                assert_eq!(rows[4]["code"], "UPSTREAM_ERROR");
                assert_eq!(rows[4]["error"], "Lookup failed");
                assert_eq!(rows[4]["retryable"], true);
                assert!(rows[4].get("assessment").is_none());
            } else {
                let text = String::from_utf8(output.stdout).unwrap();
                for expected in [
                    "GHSA-example",
                    "4.0.7",
                    "unknown",
                    "Advisory checks are not supported for this registry.",
                    "Lookup failed",
                    "Try again.",
                    "Check upstream",
                    "https://example.org/advisory",
                    "Vulnerabilities: 2 of 7 targets affected, 2 with no known advisories, 1 with",
                ] {
                    assert!(text.contains(expected), "{text}");
                }
                // The finding states its open check, so no other block repeats it.
                let finding = text.find("GHSA-example [1]  [unknown]").unwrap();
                assert!(finding < text.find("Uncertain range").unwrap(), "{text}");
                assert_eq!(text.matches("Check upstream").count(), 1, "{text}");
                assert_eq!(text.matches("No known").count(), 2, "{text}");
                assert_eq!(text.matches("Fixture 1 security support ended").count(), 2);
            }
        }
    }

    #[test]
    fn validates_before_authentication() {
        for specs in [
            vec![SPECS[0]; 31],
            vec![SPECS[0], "npm:foo"],
            vec![SPECS[0], "npm:foo@"],
            vec![SPECS[0], SPECS[1], "--scope", "all"],
            vec![SPECS[0], SPECS[1], "--transitive"],
        ] {
            let output = command("invalid")
                .args(specs)
                .arg("--json")
                .output()
                .unwrap();
            assert!(!output.status.success());
            assert_eq!(
                serde_json::from_slice::<Value>(&output.stderr).unwrap()["code"],
                "INVALID_ARGUMENT"
            );
        }
    }

    #[test]
    fn trailing_separator_requires_a_version_and_never_suggests_omitting_it() {
        let output = command("invalid")
            .args([SPECS[0], "npm:foo@", "--json"])
            .output()
            .unwrap();
        let problem: Value = serde_json::from_slice(&output.stderr).unwrap();
        let message = problem["error"].as_str().unwrap();
        assert!(message.contains("exact version"), "{message}");
        assert!(!message.contains("Omit"), "{message}");
    }

    #[test]
    fn mcp_batches_preserve_errors_and_only_mark_all_failed_as_errors() {
        for all_failed in [true, false] {
            let mut rows =
                vec![json!({"index":0,"error":{"code":"PACKAGE_NOT_FOUND","detail":"Missing."}})];
            rows.push(json!({"index":1,"error":{"code":"VERSION_NOT_FOUND","detail":"Missing release.","package":"npm:demo","requested_version":"1","available_package_versions":["2"]}}));
            let mut targets = vec!["npm:missing@1", "npm:demo@1"];
            if !all_failed {
                rows.push(result(2, "affected", Some("4.0.6")));
                targets.push(SPECS[0]);
            }
            let (url, server) = api_fixture_server("200 OK", json!({"results":rows}).to_string());
            let mut cmd = without_npm_update_check();
            cmd.env("GITHITS_ENV", "prod")
                .env("GITHITS_PUBLIC_API_URL", url)
                .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
            let reply = call_mcp_tool(
                &mut cmd,
                "pkg_vulns",
                json!({"targets":targets,"format":"json","verbose":true,"details":false,"include_transitive":false}),
            );
            assert!(
                server
                    .join()
                    .unwrap()
                    .contains("/v1/packages/vulnerabilities/batch")
            );
            assert_eq!(reply["isError"] == true, all_failed);
            let report: Value =
                serde_json::from_str(reply["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(report["results"][0]["code"], "NOT_FOUND");
            assert_eq!(
                report["results"][1]["details"]["action"],
                r#"Retry pkg_vulns with target="npm:demo@2", verbose=true, format="json"."#
            );
            if !all_failed {
                assert_eq!(report["results"][2]["assessment"]["version"], "4.0.6");
            }
        }
    }

    #[test]
    fn exact_lookup_rejects_selectors_per_position_without_losing_valid_siblings() {
        let rows = json!([result(0, "affected", Some("4.0.6")), {"index":1, "error":{
            "code":"VALIDATION_ERROR", "detail":"Invalid exact published version.", "status":400
        }}]);
        let (url, server) = api_fixture_server("200 OK", json!({"results":rows}).to_string());
        let output = command(&url)
            .args([SPECS[0], "npm:form-data@^4.0.6", "--json"])
            .output()
            .unwrap();
        let request = server.join().unwrap();
        let body: Value = serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(body["targets"][1]["version"], "^4.0.6");
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stderr.is_empty());
        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(
            report["results"][0]["assessment"]["affectedVulnerabilityCount"],
            1
        );
        assert_eq!(report["results"][1]["code"], "VALIDATION_ERROR");
        assert_eq!(report["results"][1]["details"]["status"], 400);
    }

    #[test]
    fn version_recovery_matches_canonical_batch_coordinates() {
        let cases = [
            ("cargo:serde@99.99.99", "crates:serde", "99.99.99", "1.0.0"),
            (
                "go:github.com/gin-gonic/gin@99.99.99",
                "go:github.com/gin-gonic/gin",
                "v99.99.99",
                "v1.0.0",
            ),
            (
                "swift:github.com/apple/swift-nio@v99.99.99",
                "swift:github.com/apple/swift-nio",
                "99.99.99",
                "1.0.0",
            ),
        ];
        let rows: Vec<_> = cases.iter().enumerate().map(|(index, (_,package,requested,suggestion))| {
            json!({"index":index,"error":{"status":404,"code":"VERSION_NOT_FOUND","detail":"No release found.",
                "package":package,"requested_version":requested,"available_package_versions":[suggestion]}})
        }).collect();
        let (url, server) = api_fixture_server("200 OK", json!({"results":rows}).to_string());
        let output = command(&url)
            .args(cases.map(|case| case.0))
            .arg("--json")
            .output()
            .unwrap();
        server.join().unwrap();
        assert_eq!(output.status.code(), Some(1));
        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
        for (index, (_, package, _, suggestion)) in cases.iter().enumerate() {
            assert_eq!(
                report["results"][index]["details"]["action"],
                format!("Try: githits pkg vulns {package}@{suggestion} --json")
            );
        }
    }

    #[test]
    fn version_recovery_preserves_alternatives_and_only_retries_the_failed_target() {
        let alternatives = json!([
            "7.20.0",
            "6.19.2",
            "5.16.0",
            "4.0.0-rc.8",
            "6.21.3",
            "6.19.5"
        ]);
        let body = json!({"results":[result(0,"affected",Some("4.0.6")),
            {"index":1,"error":{"status":404,"code":"VERSION_NOT_FOUND",
                "detail":"No release found.","package":"npm:undici","requested_version":"9999.0.0",
                "available_package_versions":alternatives}},
            {"index":2,"error":{"status":404,"code":"VERSION_NOT_FOUND",
                "detail":"Missing revision.","package":"vcpkg:openssl","requested_version":"1.1.1n#2",
                "available_package_versions":[]}},
            {"index":3,"error":{"status":404,"code":"VERSION_NOT_FOUND",
                "detail":"Other package.","package":"npm:other","requested_version":"4.0.7",
                "available_package_versions":["5"]}},
            {"index":4,"error":{"status":404,"code":"VERSION_NOT_FOUND",
                "detail":"Other version.","package":"npm:form-data","requested_version":"3",
                "available_package_versions":["5"]}}]});
        for json in [true, false] {
            let (url, server) = api_fixture_server("200 OK", body.to_string());
            let mut cmd = command(&url);
            cmd.args([
                SPECS[0],
                "npm:undici@9999.0.0",
                "vcpkg:openssl@1.1.1n#2",
                SPECS[2],
                SPECS[2],
                "--no-color",
                "--verbose",
            ]);
            if json {
                cmd.arg("--json");
            }
            let output = cmd.output().unwrap();
            server.join().unwrap();
            assert_eq!(output.status.code(), Some(1));
            if json {
                let report: Value = serde_json::from_slice(&output.stdout).unwrap();
                let rows = &report["results"];
                assert_eq!(rows[1]["error"], "No release found.");
                let details = &rows[1]["details"];
                assert_eq!(details["status"], 404);
                assert_eq!(details["requestedVersion"], "9999.0.0");
                assert_eq!(details["availablePackageVersions"], alternatives);
                assert!(details.get("requested_version").is_none());
                assert!(details.get("available_package_versions").is_none());
                assert_eq!(
                    details["action"],
                    "Try: githits --no-color pkg vulns npm:undici@7.20.0 --verbose --json"
                );
                let empty = &rows[2]["details"];
                assert_eq!(empty["requestedVersion"], "1.1.1n#2");
                assert_eq!(empty["availablePackageVersions"], json!([]));
                for index in [3, 4] {
                    assert!(rows[index]["details"].get("action").is_none());
                }
                assert!(empty.get("action").is_none());
            } else {
                let text = String::from_utf8(output.stdout).unwrap();
                assert!(text.contains("6.21.3 (+1 more)"), "{text}");
                assert!(text.lines().any(|line| line
                    == "  Try: githits --no-color pkg vulns npm:undici@7.20.0 --verbose"));
                assert!(text.contains("Missing revision."));
                assert_eq!(text.matches("Try: githits").count(), 1);
            }
        }
    }

    #[test]
    fn all_failed_is_explicit_and_never_looks_clean() {
        let rows: Vec<_> = (0..2)
            .map(|index| {
                json!({"index":index, "error":{
                    "code":"VERSION_NOT_FOUND","detail":"No release found."
                }})
            })
            .collect();
        let (url, server) = api_fixture_server("200 OK", json!({"results":rows}).to_string());
        let output = command(&url).args(&SPECS[..2]).output().unwrap();
        server.join().unwrap();
        assert_eq!(output.status.code(), Some(1));
        let text = String::from_utf8(output.stdout).unwrap();
        assert!(text.contains("incomplete: all 2 lookups failed"), "{text}");
        assert_eq!(text.matches("VERSION_NOT_FOUND").count(), 2);
        assert!(!text.contains("No known"));
    }

    #[test]
    fn thirty_submitted_scoped_targets_preserve_distinct_sources() {
        let mut rows: Vec<_> = (0..30)
            .map(|index| result(index, "affected", Some("1.2.3")))
            .collect();
        rows[0]["assessment"]["findings"][0]["advisory_publications"] = json!([]);
        rows[0]["assessment"]["findings"][0]["summary"] = json!("  No  summary available  ");
        rows[1]["assessment"]["findings"][0]["summary"] = json!("  Two\nlines  ");
        rows[2]["assessment"]["findings"][0]["fixed_in_versions"] = json!(["1.2.\n4"]);
        rows[1]["assessment"]["findings"][0]["advisory_publications"][0]["url"] =
            json!("https://example.org/source");
        let (url, server) = api_fixture_server("200 OK", json!({"results":rows}).to_string());
        let output = command(&url)
            .args(["npm:@scope/demo@1.2.3"; 30])
            .arg("--verbose")
            .output()
            .unwrap();
        let request = server.join().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let body: Value = serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(body["targets"].as_array().unwrap().len(), 30);
        assert_eq!(body["targets"][0]["name"], "@scope/demo");
        let text = String::from_utf8(output.stdout).unwrap();
        assert!(
            text.contains("    Two lines\n    fix          none reported"),
            "{text}"
        );
        assert!(
            text.contains("fixed in     1.2.4 (source-reported)"),
            "{text}"
        );
        assert!(!text.contains("summary available"));
        // Each publication is listed once in the batch's sources section; a finding
        // without one keeps its own source URL.
        assert_eq!(text.matches("https://example.org/source").count(), 2);
        assert_eq!(text.matches("https://example.org/advisory").count(), 1);
        assert_eq!(text.matches("GHSA-example [1]\n").count(), 1);
        assert_eq!(text.matches("GHSA-example [2]\n").count(), 28);
        assert!(text.contains("    aliases      CVE-example"), "{text}");
    }

    #[test]
    fn rejects_missing_misaligned_or_inconsistent_results() {
        let first = result(0, "non_affecting", Some("4.0.6"));
        let mut both = result(1, "affected", Some("1.2"));
        both["error"] = json!({"code":"UPSTREAM_ERROR","detail":"Failure"});
        let mut missing_fixes = result(1, "unknown", Some("1.2"));
        missing_fixes["assessment"]["findings"][0]
            .as_object_mut()
            .unwrap()
            .remove("fixed_in_versions");
        let mut missing_finding = result(1, "unknown", Some("1.2"));
        missing_finding["assessment"]["findings"] = json!([]);
        let mut missing_version = result(1, "non_affecting", None);
        missing_version["assessment"]
            .as_object_mut()
            .unwrap()
            .remove("version");
        for results in [
            json!([first, missing_version]),
            json!([first]),
            json!([first, first]),
            json!([first, both]),
            json!([first,{"index":1,"assessment":null}]),
            json!([first, missing_finding]),
            json!([first, missing_fixes]),
        ] {
            let (url, server) =
                api_fixture_server("200 OK", json!({"results":results}).to_string());
            let output = command(&url)
                .args(&SPECS[..2])
                .arg("--json")
                .output()
                .unwrap();
            server.join().unwrap();
            assert!(!output.status.success());
            assert!(output.stdout.is_empty());
            assert_eq!(
                serde_json::from_slice::<Value>(&output.stderr).unwrap()["code"],
                "PROTOCOL_ERROR"
            );
        }
    }

    #[test]
    fn incomplete_zero_counts_never_claim_no_known_vulnerabilities() {
        let mut partial = result(0, "non_affecting", Some("v1.0.0"));
        partial["assessment"]["assessment_complete"] = json!(false);
        partial["assessment"]["assessment_reasons"] = json!(["SOURCE_UNAVAILABLE"]);
        let body = json!({"results":[partial,result(1, "not_assessed", Some("1.2"))]});
        let (url, server) = api_fixture_server("200 OK", body.to_string());
        let output = command(&url)
            .args(["packagist:vendor/lib@v1.0.0", "pypi:demo@1.2"])
            .output()
            .unwrap();
        let request = server.join().unwrap();
        assert!(request.contains(r#""version":"v1.0.0""#));
        assert!(output.status.success());
        let text = String::from_utf8(output.stdout).unwrap();
        assert!(
            text.contains("0 of 2 targets affected, 1 with none confirmed, 1 not checked"),
            "{text}"
        );
        assert!(text.contains("Some advisory data is unavailable"));
        assert!(!text.contains("No known"));

        let (url, server) = api_fixture_server("200 OK", body.to_string());
        let mut cmd = without_npm_update_check();
        cmd.env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
        let reply = call_mcp_tool(
            &mut cmd,
            "pkg_vulns",
            json!({
                "targets":["packagist:vendor/lib@v1.0.0","pypi:demo@1.2"],"format":"json"
            }),
        );
        server.join().unwrap();
        assert_ne!(reply["isError"], true);
        let report: Value =
            serde_json::from_str(reply["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(
            report["results"][0]["assessment"]["assessmentReasons"],
            json!(["source_unavailable"])
        );
    }

    #[test]
    fn distinguishes_requested_and_inspected_versions_and_marks_unconfirmed() {
        let specs = [
            "pypi:demo@1.2",
            "vcpkg:openssl@1.1.1n",
            "npm:demo@1.0.0",
            "npm:other@1.0.0",
        ];
        let body = json!({"results":[
            result(0, "non_affecting", Some("1.2.0")),
            result(1, "non_affecting", Some("1.1.1n#2")),
            result(2, "not_assessed", None),
            result(3, "non_affecting", Some("1.0.0"))
        ]});
        for json in [true, false] {
            let (url, server) = api_fixture_server("200 OK", body.to_string());
            let mut cmd = command(&url);
            cmd.args(specs);
            if json {
                cmd.arg("--json");
            }
            let output = cmd.output().unwrap();
            let request = server.join().unwrap();
            let submitted: Value =
                serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
            assert_eq!(submitted["targets"][1]["version"], "1.1.1n");
            assert!(output.status.success());
            if json {
                let report: Value = serde_json::from_slice(&output.stdout).unwrap();
                for (i, spec) in specs.iter().enumerate() {
                    let row = &report["results"][i];
                    assert_eq!(row["target"], *spec);
                    assert_eq!(
                        row["assessment"].get("version"),
                        Some(&body["results"][i]["assessment"]["version"])
                    );
                }
                assert_eq!(
                    report["results"][2]["assessment"]["assessmentComplete"],
                    false
                );
            } else {
                let text = String::from_utf8(output.stdout).unwrap();
                assert!(
                    text.contains("0 of 4 targets affected, 3 with no known advisories, 1 not"),
                    "{text}"
                );
                assert!(text.contains("pypi:demo@1.2\n  Inspected version: 1.2.0"));
                assert!(text.contains("vcpkg:openssl@1.1.1n\n  Inspected version: 1.1.1n#2"));
                assert!(text.contains("Inspected version unconfirmed"));
                assert_eq!(text.matches("Inspected version:").count(), 2);
                assert_eq!(text.matches("No known").count(), 3);
            }
        }
    }
}
#[test]
fn advisory_startup_configuration_errors_use_stderr_before_lookup() {
    for (key, value) in [("GITHITS_ENV", "invalid"), ("HTTPS_PROXY", "://invalid")] {
        let output = without_npm_update_check()
            .env(key, value)
            .env("GITHITS_API_TOKEN", "fixture")
            .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
            .args(["vulns", "CVE-one", "bad id", "--json"])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stdout.is_empty(), "{key}");
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stderr).unwrap()["code"],
            "INVALID_ARGUMENT"
        );
    }
}

#[test]
fn canonical_advisory_succeeds_with_independent_osv_miss_or_ambiguity() {
    for (historical, ambiguous, verbose, json_output) in [
        (false, false, false, false),
        (false, false, false, true),
        (true, false, true, false),
        (true, false, true, true),
        (false, true, false, false),
        (false, true, false, true),
    ] {
        let mut page: Value = serde_json::from_str(include_str!(
            "../../githits-api/tests/fixtures/unified-advisory.json"
        ))
        .unwrap();
        page["advisory"] = Value::Null;
        page["affected_packages"]["entries"] = json!([]);
        page["affected_packages"]["page_info"]["total_count"] = json!(0);
        page["affected_packages"]["coverage"]["source_status"] =
            json!(if ambiguous { "ambiguous" } else { "not_found" });
        page["advisory_result"]["status"] = json!(if historical { "historical" } else { "found" });
        page["advisory_result"]["advisory"]["advisory_publications"]["entries"][0]["state"] =
            json!(if historical { "withdrawn" } else { "active" });
        page["diagnostics"] = json!([{"section":"advisory", "code":if ambiguous {"AMBIGUOUS_VULNERABILITY_ID"} else {"NOT_FOUND"}, "message":"Independent OSV identity unavailable", "retryable":false, "candidate_ids":["GHSA-one","RUSTSEC-two"], "candidate_ids_truncated":false, "path":null}]);
        let (api, server) = api_fixture_server("200 OK", page.to_string());
        let mut command = without_npm_update_check();
        command
            .env("GITHITS_API_TOKEN", "fixture")
            .env("GITHITS_PUBLIC_API_URL", api)
            .args(["vulns", "CVE-2026-26996"]);
        if verbose {
            command.arg("--verbose");
        }
        if json_output {
            command.arg("--json");
        }
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        assert!(output.stderr.is_empty());
        if json_output {
            let result = &serde_json::from_slice::<Value>(&output.stdout).unwrap()["results"][0];
            assert_eq!(result["status"], "success");
            assert_eq!(
                result["advisoryResult"]["status"],
                if historical { "HISTORICAL" } else { "FOUND" }
            );
            let p = &result["advisoryResult"]["advisory"]["publications"]["entries"][0];
            assert_eq!(p["sourcePublisher"], "OSV");
            assert_eq!(p["state"], if historical { "WITHDRAWN" } else { "ACTIVE" });
            assert!(result["diagnostics"][0].get("hint").is_none());
            assert_eq!(p.get("severity").is_some(), verbose);
            if verbose {
                assert!(p["severity"][0]["vector"].is_string());
                assert!(p["severity"][0].get("score").is_none());
            }
        } else {
            let text = String::from_utf8(output.stdout).unwrap();
            assert!(text.lines().any(|line| line.starts_with("OSV")), "{text}");
            assert!(text.contains("https://osv.dev/vulnerability/CVE-2026-26996"));
            assert!(!text.contains("Independent OSV identity unavailable"));
            assert!(!text.contains("Missing evidence"));
            assert!(!text.contains("Choose"));
            if historical {
                assert!(text.contains("[HISTORICAL]"));
                assert!(text.contains("[WITHDRAWN]"));
            }
        }
        server.join().unwrap();
    }
}

#[test]
fn advisory_input_order_and_session_validation_precede_credentials() {
    let output = without_npm_update_check()
        .env("GITHITS_SESSION_ID", "invalid session")
        .args(["vulns", "CVE-example", "bad id", "CVE-example", "--json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stderr.is_empty());
    let response: Value = serde_json::from_slice(&output.stdout).unwrap();
    let results = response["results"].as_array().unwrap();
    assert_eq!(results.len(), 3);
    assert_eq!(results[0], results[2]);
    assert_eq!(results[0]["diagnostics"][0]["code"], "INVALID_ARGUMENT");
    assert_eq!(results[1]["diagnostics"][0]["code"], "VALIDATION_ERROR");
}

#[test]
fn advisory_project_only_result_preserves_the_original_and_stops_on_denial() {
    let (api, server) = api_fixture_server(
        "200 OK",
        r#"{"requested_id":"GHSA-one","advisory":null,"affected_packages":null,
      "github_project_records":[{"osv_id":"GHSA-one","source_url":"https://example.test/one","summary":"Summary","withdrawn_at":null,
       "affected":[{"package":{"ecosystem":"npm","name":"lib"},"vulnerable_version_range":"<2","patched_versions":""}]}],
      "diagnostics":[{"code":"NOT_FOUND","message":"Missing","section":"advisory","retryable":false,"candidate_ids":null,"candidate_ids_truncated":null,"path":null}]}"#,
    );
    let output = without_npm_update_check()
        .env("GITHITS_API_TOKEN", "fixture")
        .env("GITHITS_PUBLIC_API_URL", api)
        .args(["vulns", "GHSA-one", "--json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stderr.is_empty());
    let report = &serde_json::from_slice::<Value>(&output.stdout).unwrap()["results"][0];
    assert_eq!(report["status"], "partial");
    assert_eq!(
        report["githubProjectRecords"][0]["affected"][0]["patchedVersions"],
        ""
    );
    assert!(report["diagnostics"][0].get("hint").is_none());
    assert!(
        server
            .join()
            .unwrap()
            .starts_with("GET /v1/vulnerabilities/GHSA-one?fields=github_project_records ")
    );
    let (api, server) = api_fixture_server(
        "403 Forbidden",
        r#"{"code":"FORBIDDEN","detail":"Access denied."}"#,
    );
    let output = without_npm_update_check()
        .env("GITHITS_API_TOKEN", "fixture")
        .env("GITHITS_PUBLIC_API_URL", api)
        .args(["vulns", "CVE-one", "bad id", "CVE-two", "--json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    let reports = serde_json::from_slice::<Value>(&output.stdout).unwrap();
    assert_eq!(reports["results"][0]["diagnostics"][0]["code"], "FORBIDDEN");
    assert_eq!(
        reports["results"][1]["diagnostics"][0]["code"],
        "VALIDATION_ERROR"
    );
    assert_eq!(
        reports["results"][2]["diagnostics"][0]["notAttempted"],
        true
    );
    server.join().unwrap();
}

#[test]
fn advisory_rejected_token_explains_recovery_and_stops_admission() {
    let (api, server) = api_fixture_server("401 Unauthorized", "{}");
    let output = without_npm_update_check()
        .env("GITHITS_API_TOKEN", "fixture")
        .env("GITHITS_PUBLIC_API_URL", api)
        .args(["vulns", "CVE-one", "CVE-two", "--json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    let reports = serde_json::from_slice::<Value>(&output.stdout).unwrap();
    let first = &reports["results"][0]["diagnostics"][0];
    assert_eq!(first["code"], "AUTH_REQUIRED");
    assert_eq!(first["action"], "githits login");
    assert!(
        first["message"]
            .as_str()
            .unwrap()
            .contains("or update GITHITS_API_TOKEN")
    );
    assert_eq!(
        reports["results"][1]["diagnostics"][0]["notAttempted"],
        true
    );
    server.join().unwrap();
}

#[test]
fn advisory_http_errors_keep_status_and_retryability_without_a_problem_body() {
    for (status, code) in [
        ("429 Too Many Requests", "RATE_LIMITED"),
        ("500 Internal Server Error", "UPSTREAM_ERROR"),
        ("502 Bad Gateway", "UPSTREAM_ERROR"),
    ] {
        let (api, server) = api_fixture_server(status, "{}");
        let output = without_npm_update_check()
            .env("GITHITS_API_TOKEN", "fixture")
            .env("GITHITS_PUBLIC_API_URL", api)
            .args(["vulns", "CVE-one", "--json"])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        let reports = serde_json::from_slice::<Value>(&output.stdout).unwrap();
        let error = &reports["results"][0]["diagnostics"][0];
        assert_eq!(error["code"], code);
        assert_eq!(error["retryable"], true);
        assert_eq!(
            error["message"],
            format!("Advisory service returned HTTP {}.", &status[..3])
        );
        server.join().unwrap();
    }
}

#[test]
fn advisory_help_describes_ids_and_coverage() {
    let help = without_npm_update_check()
        .args(["vulns", "--help"])
        .output()
        .unwrap();
    assert!(help.status.success());
    let text = String::from_utf8(help.stdout).unwrap();
    assert!(text.contains("<ids...>") && text.contains("--verbose") && text.contains("coverage"));
    let root = without_npm_update_check().arg("--help").output().unwrap();
    assert!(
        String::from_utf8(root.stdout)
            .unwrap()
            .lines()
            .any(|line| line.split_whitespace().next() == Some("vulns"))
    );
}

const ADVISORY: &str = include_str!("data/advisory.json");

#[test]
fn advisory_continuations_keep_the_first_source_and_rebase_display_diagnostics() {
    for failed in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let mut first: Value = serde_json::from_str(ADVISORY).unwrap();
            first["affected_packages"]["page_info"] =
                serde_json::json!({"total_count":2,"has_next_page":true,"end_cursor":"p+/="});
            let mut second: Value = serde_json::from_str(ADVISORY).unwrap();
            second["advisory"]["summary"] = "Changed source".into();
            second["affected_packages"]["page_info"]["total_count"] = 2.into();
            second["diagnostics"] = serde_json::json!([{"code":"DISPLAY_ERROR","message":"Unavailable","retryable":true,"section":"affected_packages","path":"/affected_packages/entries/0/advisories/0/affected_version_display","candidate_ids":null,"candidate_ids_truncated":null}]);
            if failed {
                first["diagnostics"] = serde_json::json!([{"code":"UPSTREAM_ERROR","message":"Display failed.","candidate_ids":null,"candidate_ids_truncated":null,"retryable":false,"section":"affected_packages","path":"/affected_packages/entries/0/advisories/0/affected_version_display"}]);
                second = serde_json::json!({"code":"UPSTREAM_ERROR","detail":"Continuation failed.","retryable":true,
                    "diagnostics":[{"code":"UPSTREAM_ERROR","message":"Continuation failed.","path":null,"candidate_ids":null,"candidate_ids_truncated":null,"retryable":false,"section":"affected_packages"}]});
            }
            for (page, query, status) in [
                (first, "?fields=advisory.source_metadata", "200 OK"),
                (
                    second,
                    "?after=p%2B%2F%3D",
                    if failed { "502 Bad Gateway" } else { "200 OK" },
                ),
            ] {
                let mut stream = accept_fixture_client(&listener);
                let request = read_request(&mut stream);
                assert!(request.starts_with(&format!("GET /v1/vulnerabilities/CVE-valid{query} ")));
                respond(&mut stream, status, &page.to_string());
            }
        });
        let output = without_npm_update_check()
            .env("GITHITS_API_TOKEN", "fixture")
            .env("GITHITS_PUBLIC_API_URL", base)
            .args(["vulns", "CVE-valid", "--verbose", "--json"])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stderr.is_empty());
        let report = &serde_json::from_slice::<Value>(&output.stdout).unwrap()["results"][0];
        assert_eq!(report["status"], "partial");
        assert!(
            report["advisory"]["summary"]
                .as_str()
                .unwrap()
                .starts_with("Résumé")
        );
        assert_eq!(report["coverage"]["complete"], !failed);
        assert_eq!(report["coverage"]["returned"], if failed { 1 } else { 2 });
        let diagnostic = &report["diagnostics"][0];
        if failed {
            assert_eq!(diagnostic["message"], "Continuation failed.");
            assert_eq!(diagnostic["retryable"], true);
            assert_eq!(diagnostic["section"], "AFFECTED_PACKAGES");
            assert_eq!(report["diagnostics"][1]["message"], "Display failed.");
            assert_eq!(report["diagnostics"].as_array().unwrap().len(), 2);
        } else {
            assert_eq!(diagnostic["packageIndex"], 1);
        }
        server.join().unwrap();
    }
}

#[test]
fn verbose_advisory_keeps_projected_source_and_sanitizes_only_terminal_text() {
    for json in [true, false] {
        let (api, server) = api_fixture_server("200 OK", ADVISORY);
        let mut cmd = without_npm_update_check();
        cmd.env("GITHITS_API_TOKEN", "fixture")
            .env("GITHITS_PUBLIC_API_URL", api)
            .args(["vulns", "CVE-valid", "--verbose"]);
        if json {
            cmd.arg("--json");
        }
        let output = cmd.output().unwrap();
        assert!(output.status.success());
        assert!(output.stderr.is_empty());
        if json {
            let report = &serde_json::from_slice::<Value>(&output.stdout).unwrap()["results"][0];
            assert_eq!(report["advisory"]["schemaVersion"], "1.7.0");
            assert!(
                report["advisory"]["explanation"]
                    .as_str()
                    .unwrap()
                    .contains('\x1b')
            );
            assert_eq!(report["sources"][0]["relationship"], "alias");
            assert_eq!(
                report["packages"][0]["evidence"][0]["sourceFixVersions"][0],
                "10.2.0"
            );
        } else {
            let text = String::from_utf8(output.stdout).unwrap();
            assert!(text.contains("Source fixes: 2.1.0, 10.2.0"));
            assert!(text.contains("Original affected: Repository evidence"));
            assert!(text.contains("  line 1\n\n      line 2\n"));
            assert!(!text.contains('\x1b'));
        }
        server.join().unwrap();
    }
}

#[test]
fn advisory_missing_token_keeps_both_recovery_options() {
    let home = tempfile::tempdir().unwrap();
    let output = without_npm_update_check()
        .env_remove("GITHITS_API_TOKEN")
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .env("GITHITS_AUTH_STORAGE", "file")
        .env("GITHITS_MCP_URL", "http://127.0.0.1:1")
        .env("GITHITS_PUBLIC_API_URL", "http://127.0.0.1:1")
        .args(["vulns", "CVE-valid", "--json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    let d =
        &serde_json::from_slice::<Value>(&output.stdout).unwrap()["results"][0]["diagnostics"][0];
    assert_eq!(d["code"], "AUTH_REQUIRED");
    assert_eq!(d["action"], "githits login");
    assert!(
        d["message"]
            .as_str()
            .unwrap()
            .contains("set GITHITS_API_TOKEN")
    );
}

#[test]
fn advisory_lookup_problem_keeps_one_detailed_diagnostic_and_ambiguity_candidates() {
    for (status, code) in [
        ("404 Not Found", "NOT_FOUND"),
        ("422 Unprocessable Entity", "AMBIGUOUS_VULNERABILITY_ID"),
    ] {
        let mut problem = serde_json::json!({"code":code,"detail":"Lookup summary.","retryable":false,
          "diagnostics":[{"code":code,"message":"Source diagnostic.","section":"advisory","retryable":false,
          "path":null,"candidate_ids":null,"candidate_ids_truncated":null}]});
        if code == "AMBIGUOUS_VULNERABILITY_ID" {
            problem["candidate_ids"] = serde_json::json!(["OSV-a", "OSV-b"]);
            problem["candidate_ids_truncated"] = true.into();
        }
        let (api, server) = api_fixture_server(status, problem.to_string());
        let output = without_npm_update_check()
            .env("GITHITS_API_TOKEN", "fixture")
            .env("GITHITS_PUBLIC_API_URL", api)
            .args(["vulns", "CVE-valid", "--json"])
            .output()
            .unwrap();
        server.join().unwrap();
        assert_eq!(output.status.code(), Some(1));
        let diagnostics =
            &serde_json::from_slice::<Value>(&output.stdout).unwrap()["results"][0]["diagnostics"];
        assert_eq!(diagnostics.as_array().unwrap().len(), 1);
        let d = &diagnostics[0];
        assert_eq!(d["message"], "Source diagnostic.");
        assert_eq!(d["section"], "ADVISORY");
        let result = &serde_json::from_slice::<Value>(&output.stdout).unwrap()["results"][0];
        if code == "NOT_FOUND" {
            assert_eq!(result["advisoryResult"]["status"], "NOT_FOUND");
        } else {
            assert!(result.get("advisoryResult").is_none());
        }
        if code == "AMBIGUOUS_VULNERABILITY_ID" {
            assert_eq!(d["candidateIds"], serde_json::json!(["OSV-a", "OSV-b"]));
            assert_eq!(d["candidateIdsTruncated"], true);
        }
    }
}

/// The recovery text of an unknown ID, as TypeScript prints it.
#[test]
fn unknown_advisory_keeps_its_recovery_text() {
    let problem = json!({"code":"NOT_FOUND","detail":"Lookup summary.","retryable":false});
    let (api, server) = api_fixture_server("404 Not Found", problem.to_string());
    let output = without_npm_update_check()
        .env("GITHITS_API_TOKEN", "fixture")
        .env("GITHITS_PUBLIC_API_URL", api)
        .args(["vulns", "CVE-2099-99999"])
        .output()
        .unwrap();
    server.join().unwrap();
    assert_eq!(output.status.code(), Some(1));
    let text = String::from_utf8(output.stdout).unwrap();
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(
        words.contains(
            "NOT_FOUND: Lookup summary. No retained publisher record was found for this ID or its recorded aliases."
        ),
        "{text}"
    );
}

#[test]
fn advisory_evidence_keeps_withdrawals_partial_displays_and_raw_ranges_distinct() {
    use serde_json::json;
    let mut fixture: Value = serde_json::from_str(ADVISORY).unwrap();
    let mut local = fixture["affected_packages"]["entries"][0]["advisories"][0].clone();
    local["aliases"] = json!([]);
    local["withdrawn_at"] = json!("2026-03-01");
    local["affected_version_ranges"] = Value::Null;
    local["affected_version_display"] = json!({"ranges":["<3"],"total_count":2,"truncated":true});
    local["content_safety"] = json!({"filtered":true,"modifications":["removed controls"]});
    let live = json!({
        "osv_id":"GHSA-aaaa-bbbb-cccc","source_url":"https://example.test/record",
        "modified_at":"2026-01-01","withdrawn_at":null,"affected":fixture["advisory"]["affected"],
        "content_safety":fixture["advisory"]["content_safety"],"fixed_in_versions":[],
        "affected_version_ranges":["osv-invalid:broken","1","2","3","4","5","6","7","8","9","10"],
        "affected_version_display":null
    });
    fixture["affected_packages"]["entries"] = json!([
        {"package":{"name":"example.test/lib","registry":"go","ecosystem":"Go"},"source_evidence":live,"advisories":[]},
        {"package":{"name":"lib2","registry":"other","ecosystem":"Other"},"source_evidence":null,"advisories":[local]}
    ]);
    fixture["affected_packages"]["page_info"]["total_count"] = json!(2);
    for verbose in [false, true] {
        for machine in [false, true] {
            let (api, server) = api_fixture_server("200 OK", fixture.to_string());
            let mut cmd = without_npm_update_check();
            cmd.env("GITHITS_API_TOKEN", "fixture")
                .env("GITHITS_PUBLIC_API_URL", api)
                .args(["vulns", "CVE-valid"]);
            if verbose {
                cmd.arg("--verbose");
            }
            if machine {
                cmd.arg("--json");
            }
            let output = cmd.output().unwrap();
            server.join().unwrap();
            assert!(output.status.success());
            if machine {
                let report =
                    &serde_json::from_slice::<Value>(&output.stdout).unwrap()["results"][0];
                assert_eq!(report["sources"][1]["relationship"], "related");
                assert_eq!(report["sources"][1]["withdrawnAt"], "2026-03-01");
                let packages = &report["packages"];
                assert_eq!(packages[0]["assessment"], "module_or_toolchain");
                assert_eq!(packages[1]["assessment"], "unsupported_registry");
                let live = &packages[0]["evidence"][0];
                assert_eq!(live["affectedTruncated"], true);
                assert_eq!(live["affectedTotal"], 11);
                assert_eq!(live["affectedRanges"].as_array().unwrap().len(), 10);
                let local = &packages[1]["evidence"][0];
                assert_eq!(local["affectedRanges"], Value::Null);
                assert_eq!(local["affectedDisplay"]["ranges"], json!(["<3"]));
                assert_eq!(live.get("details").is_some(), verbose);
                if verbose {
                    assert_eq!(live["details"][0]["rawAffected"][10], "10");
                    assert_eq!(live["details"][0]["advisoryAffectedIndexes"], json!([0]));
                    assert_eq!(local["details"][0]["reportedPackage"]["name"], "lib");
                    assert_eq!(local["details"][0]["normalization"]["filtered"], true);
                }
            } else {
                let text = String::from_utf8(output.stdout).unwrap();
                for label in [
                    "WITHDRAWN",
                    "unevaluable source range",
                    "Showing 10 of 11 spans",
                    "Display: 1 of 2 spans",
                ] {
                    assert!(text.contains(label), "{text}");
                }
                for label in [
                    "Source package: NPM:lib",
                    "Raw affected:",
                    "Content normalization:",
                ] {
                    assert_eq!(text.contains(label), verbose, "{text}");
                }
            }
        }
    }
}

#[test]
fn source_throttling_keeps_the_assessment_and_retry_delay_on_both_hosts() {
    use serde_json::json;
    for (mcp, missing) in [(false, false), (true, false), (false, true), (true, true)] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let mut first = accept_fixture_client(&listener);
            let request = read_request(&mut first);
            assert!(request.contains("vulnerabilities.coverage"));
            assert!(request.contains("vulnerabilities.source_checks"));
            assert!(request.contains("vulnerabilities.evidence"));
            let report = json!({
                "package":{"registry":"npm","name":"fixture","version":"1"},
                "filters":{"advisory_scope":"affected","include_withdrawn":false,"include_bundled_only_findings":false},
                "vulnerabilities":{
                    "summary":{"affected_vulnerability_count":1,"regular_affected_vulnerability_count":1,
                        "bundled_group_count":0,"bundled_advisory_count":0,"non_affecting_vulnerability_count":0,
                        "all_vulnerability_count":1,"unknown_vulnerability_count":0,"assessment_status":"affected",
                        "assessment_reasons":[],"current_version_affected":true},
                    "bundled":{"groups":[]},"advisories":{"entries":[{"osv_id":"GHSA-x","duplicate_ids":[],
                        "affects_inspected_version":true,"assessment_status":"affected","assessment_reasons":[],
                        "matched_affected_version_ranges":[]}],"page_info":{"total_count":1,"has_next_page":false}}
                }
            });
            respond(&mut first, "200 OK", &report.to_string());
            let mut second = accept_fixture_client(&listener);
            assert!(read_request(&mut second).starts_with(
                "GET /v1/vulnerabilities/GHSA-x?fields=advisory.source_metadata&limit=1 "
            ));
            if missing {
                respond(
                    &mut second,
                    "404 Not Found",
                    r#"{"code":"NOT_FOUND","detail":"missing"}"#,
                );
                return;
            }
            respond(
                &mut second,
                "429 Too Many Requests\r\nRetry-After: 7",
                r#"{"code":"RATE_LIMITED","detail":"fixture","retryable":true}"#,
            );
        });
        let mut command = without_npm_update_check();
        command
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture");
        let report: Value = if mcp {
            let reply = call_mcp_tool(
                &mut command,
                "pkg_vulns",
                json!({"target":"npm:fixture","format":"json","details":true}),
            );
            assert_ne!(reply["isError"], true);
            serde_json::from_str(reply["content"][0]["text"].as_str().unwrap()).unwrap()
        } else {
            let output = command
                .args(["pkg", "vulns", "npm:fixture", "--details", "--json"])
                .output()
                .unwrap();
            assert_eq!(output.status.code(), Some(i32::from(!missing)));
            serde_json::from_slice(&output.stdout).unwrap()
        };
        server.join().unwrap();
        assert_eq!(report["advisories"][0]["id"], "GHSA-x");
        if missing {
            assert_eq!(
                report["sourceDetails"][0],
                json!({"advisoryId":"GHSA-x","source":null})
            );
            continue;
        }
        let error = &report["sourceDetails"][0]["error"];
        assert_eq!(error["code"], "RATE_LIMITED");
        assert_eq!(error["retryAfterSeconds"], 7);
    }
}

#[test]
fn pkg_info_keeps_a_throttled_overview_on_stdout_and_signals_partial_success() {
    let report = json!({
        "package":{"name":"express","registry":"npm"},
        "selected_version":{"resolved_version":"5.3.0","is_latest":true,"recent_changelogs":null},
        "facet_errors":[{"facet":"selected_version.recent_changelogs","code":"RATE_LIMITED","detail":"Recent changelogs temporarily unavailable.","retryable":true},{"facet":"security","code":"RATE_LIMITED","detail":"Assessment temporarily unavailable.","retryable":true}]
    });
    for option in ["--json", "--verbose"] {
        let (url, server) = api_fixture_server("200 OK", report.to_string());
        let output = without_npm_update_check()
            .args(["pkg", "info", "npm:express", option])
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .env_remove("GITHITS_DEBUG")
            .output()
            .unwrap();
        let request = server.join().unwrap();
        assert!(request.contains("selected_version.recent_changelogs.body"));
        assert_eq!(output.status.code(), Some(1));
        assert!(output.stderr.is_empty());
        if option == "--json" {
            let data: Value = serde_json::from_slice(&output.stdout).unwrap();
            let info = &data["results"][0]["info"];
            assert_eq!(info["version"], "5.3.0");
            assert_eq!(info["changelogError"]["code"], "RATE_LIMITED");
            assert_eq!(info["changelogError"]["retryable"], true);
            assert!(info.get("recentChanges").is_none());
        } else {
            let text = String::from_utf8(output.stdout).unwrap();
            assert!(text.contains("express @ 5.3.0"));
            assert_eq!(text.matches("RATE_LIMITED").count(), 1);
            assert_eq!(text.matches("Try again.").count(), 1);
            assert!(text.contains("Recent changelogs, Selected-release vulnerability assessment"));
        }
    }
}

#[test]
fn pkg_info_rejects_misaligned_batch_results() {
    for results in [
        json!([]),
        json!([{"index":1,"error":{"status":404,"code":"PACKAGE_NOT_FOUND"}}]),
        json!([{"index":0}]),
    ] {
        let (url, server) = api_fixture_server("200 OK", json!({"results":results}).to_string());
        let output = without_npm_update_check()
            .args(["pkg", "info", "--package", "npm:express", "--json"])
            .env("GITHITS_PUBLIC_API_URL", url)
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .env_remove("GITHITS_DEBUG")
            .output()
            .unwrap();
        server.join().unwrap();
        assert_eq!(output.status.code(), Some(1));
        let error: Value = serde_json::from_slice(&output.stderr).unwrap();
        assert_eq!(error["code"], "PROTOCOL_ERROR");
    }
}

fn cli_claims(value: &Value) -> Value {
    match value {
        Value::Array(values) => Value::Array(values.iter().map(cli_claims).collect()),
        Value::Object(object) => Value::Object(
            object
                .iter()
                .map(|(key, value)| {
                    let mut parts = key.split('_');
                    let mut name = parts.next().unwrap().to_string();
                    for part in parts {
                        let mut chars = part.chars();
                        if let Some(first) = chars.next() {
                            name.extend(first.to_uppercase());
                            name.extend(chars);
                        }
                    }
                    let value = if key == "source_publisher" && value == "cve_list" {
                        json!("CVE_LIST")
                    } else {
                        cli_claims(value)
                    };
                    (name, value)
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

#[test]
fn advisory_package_claims_preserve_shared_raw_fixture_in_both_modes() {
    let groups: Value = serde_json::from_str(include_str!(
        "../../githits-api/tests/fixtures/publisher-claim-groups.json"
    ))
    .unwrap();
    // Convert only names and the documented publisher vocabulary to CLI JSON.
    for (name, group) in groups.as_object().unwrap() {
        for verbose in [false, true] {
            for mixed in [false, true] {
                for json_output in [false, true] {
                    let mut page: Value = serde_json::from_str(include_str!(
                        "../../githits-api/tests/fixtures/unified-advisory.json"
                    ))
                    .unwrap();
                    page["requested_id"] = json!("CVE-2026-146661");
                    page["advisory"] =
                        serde_json::from_str::<Value>(ADVISORY).unwrap()["advisory"].clone();
                    let mut group = group.clone();
                    if mixed {
                        group["advisories"] = serde_json::from_str::<Value>(ADVISORY).unwrap()["affected_packages"]["entries"][0]["advisories"].clone();
                    }
                    page["affected_packages"]["entries"] = json!([group]);
                    page["affected_packages"]["page_info"] =
                        json!({"total_count":1,"has_next_page":false,"end_cursor":null});
                    let (api, server) = api_fixture_server("200 OK", page.to_string());
                    let mut command = without_npm_update_check();
                    command
                        .env("GITHITS_API_TOKEN", "fixture")
                        .env("GITHITS_PUBLIC_API_URL", api)
                        .env("COLUMNS", "40")
                        .args(["vulns", "CVE-2026-146661"]);
                    if verbose {
                        command.arg("--verbose");
                    }
                    if json_output {
                        command.arg("--json");
                    }
                    let output = command.output().unwrap();
                    assert!(
                        output.status.success(),
                        "{name}: {}",
                        String::from_utf8_lossy(&output.stdout)
                    );
                    assert!(output.stderr.is_empty());
                    if json_output {
                        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
                        let package = &report["results"][0]["packages"][0];
                        assert_eq!(
                            package["publisherClaims"],
                            cli_claims(&group["publisher_claims"]),
                            "{name}"
                        );
                        assert_eq!(!package["evidence"].as_array().unwrap().is_empty(), mixed);
                        if name == "preClaim" {
                            assert!(package.get("publisherClaims").is_none());
                        }
                    } else {
                        let text = String::from_utf8(output.stdout).unwrap();
                        let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
                        assert!(text.contains("pypi:chessimg2pos"));
                        if matches!(name.as_str(), "claimOnly" | "complex") {
                            let expected: &[_] = if verbose {
                                &[
                                    "Publisher claim: CVE List CVE-2026-146661",
                                    "from 0.2.0 (inclusive)",
                                    "before 0.2.1 (exclusive)",
                                    "Provider: VulnCheck",
                                ]
                            } else {
                                assert!(!text.contains("Provider: VulnCheck"));
                                assert!(!text.contains("Default status:"));
                                assert!(!text.contains("scheme:"));
                                &["CVE List CVE-2026-146661: affected >=0.2.0 <0.2.1"]
                            };
                            for &expected in expected {
                                assert!(flat.contains(expected), "{expected}: {text}");
                            }
                            assert!(
                                text.contains("https://www.cve.org/CVERecord?id=CVE-2026-146661")
                            );
                        } else {
                            assert!(!text.contains("Publisher claim:"));
                            assert!(!flat.contains("affected >=0.2.0 <0.2.1"));
                        }
                        if name == "complex" {
                            assert!(flat.contains(
                                "Source response omitted publisher claims or original details."
                            ));
                            assert!(text.contains("https://example.test/second"));
                            if verbose {
                                assert!(text.contains("Original detail unavailable."));
                                assert!(flat.contains("through release-z (inclusive)"));
                                assert!(text.contains("At release-d: affected"));
                            } else {
                                assert!(flat.contains("(+2 rules, see --verbose)"));
                                assert!(flat.contains(
                                    "future_publisher CVE-2026-146661: claim detail unavailable"
                                ));
                                assert!(!text.contains("release-z"));
                                assert!(!text.contains("At release-d"));
                            }
                        }
                    }
                    server.join().unwrap();
                }
            }
        }
    }
}

#[test]
fn advisory_claim_continuations_keep_pathless_diagnostics_and_order() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let groups: Value = serde_json::from_str(include_str!(
            "../../githits-api/tests/fixtures/publisher-claim-groups.json"
        ))
        .unwrap();
        for index in 0..2 {
            let mut page: Value = serde_json::from_str(ADVISORY).unwrap();
            page["affected_packages"]["entries"] =
                json!([groups[if index == 0 { "claimOnly" } else { "complex" }]]);
            page["affected_packages"]["entries"][0]["package"]["name"] =
                json!(if index == 0 { "chessimg2pos" } else { "second" });
            page["affected_packages"]["page_info"] =
                json!({"total_count":2,"has_next_page":index == 0,"end_cursor":"next"});
            if index == 1 {
                page["diagnostics"] = json!([{"section":"affected_packages","code":"CLAIM_DETAIL_UNAVAILABLE","message":"Could not reopen original.","retryable":true,"candidate_ids":null,"candidate_ids_truncated":null,"path":null}]);
            }
            let mut stream = accept_fixture_client(&listener);
            let request = read_request(&mut stream);
            assert!(request.starts_with(if index == 0 {
                "GET /v1/vulnerabilities/CVE-valid "
            } else {
                "GET /v1/vulnerabilities/CVE-valid?after=next "
            }));
            respond(&mut stream, "200 OK", &page.to_string());
        }
    });
    let output = without_npm_update_check()
        .env("GITHITS_API_TOKEN", "fixture")
        .env("GITHITS_PUBLIC_API_URL", base)
        .args(["vulns", "CVE-valid", "--json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    let report = &report["results"][0];
    assert_eq!(report["status"], "partial");
    assert_eq!(report["packages"][0]["target"], "pypi:chessimg2pos");
    assert_eq!(report["packages"][1]["target"], "pypi:second");
    assert!(
        report["packages"][1]["publisherClaims"]["truncated"]
            .as_bool()
            .unwrap()
    );
    assert_eq!(report["diagnostics"][0]["code"], "CLAIM_DETAIL_UNAVAILABLE");
    assert_eq!(report["diagnostics"][0]["section"], "AFFECTED_PACKAGES");
    server.join().unwrap();
}

#[test]
fn advisory_dense_claims_match_the_live_fourteen_group_fixture() {
    let groups: Vec<Value> = serde_json::from_str(include_str!(
        "../../githits-api/tests/fixtures/dense-publisher-claim-groups.json"
    ))
    .unwrap();
    for verbose in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let pages = groups.clone();
        let server = std::thread::spawn(move || {
            for (index, entries) in pages.chunks(5).enumerate() {
                let mut page: Value = serde_json::from_str(ADVISORY).unwrap();
                page["requested_id"] = json!("CVE-2026-138026");
                page["affected_packages"]["entries"] = json!(entries);
                page["affected_packages"]["page_info"] = json!({"total_count":14,"has_next_page":index < 2,"end_cursor":format!("page-{}", index + 1)});
                let mut stream = accept_fixture_client(&listener);
                let request = read_request(&mut stream);
                let query = if index == 0 {
                    if verbose {
                        "?fields=advisory.source_metadata".to_string()
                    } else {
                        String::new()
                    }
                } else {
                    format!("?after=page-{index}")
                };
                assert!(
                    request
                        .starts_with(&format!("GET /v1/vulnerabilities/CVE-2026-138026{query} "))
                );
                respond(&mut stream, "200 OK", &page.to_string());
            }
        });
        let mut command = without_npm_update_check();
        command
            .env("GITHITS_API_TOKEN", "fixture")
            .env("GITHITS_PUBLIC_API_URL", base)
            .args(["vulns", "CVE-2026-138026", "--json"]);
        if verbose {
            command.arg("--verbose");
        }
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
        let packages = report["results"][0]["packages"].as_array().unwrap();
        assert_eq!(packages.len(), 14);
        for (package, group) in packages.iter().zip(&groups) {
            assert_eq!(
                package["target"],
                format!("npm:{}", group["package"]["name"].as_str().unwrap())
            );
            assert_eq!(
                package["publisherClaims"],
                cli_claims(&group["publisher_claims"])
            );
        }
        server.join().unwrap();
    }
}

#[test]
fn advisory_failed_continuation_keeps_a_repeated_current_diagnostic_retryable() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        for index in 0..3 {
            let mut page: Value = serde_json::from_str(ADVISORY).unwrap();
            page["affected_packages"]["page_info"] = json!({"total_count":3,"has_next_page":true,"end_cursor":format!("page-{}", index + 1)});
            if index > 0 {
                page["diagnostics"] = json!([{"section":"affected_packages","code":"CLAIM_DETAIL_UNAVAILABLE","message":"Could not reopen original.","retryable":true,"candidate_ids":null,"candidate_ids_truncated":null,"path":null}]);
            }
            if index == 2 {
                page["affected_packages"] = Value::Null;
            }
            let mut stream = accept_fixture_client(&listener);
            let request = read_request(&mut stream);
            let query = if index == 0 {
                String::new()
            } else {
                format!("?after=page-{index}")
            };
            assert!(request.starts_with(&format!("GET /v1/vulnerabilities/CVE-valid{query} ")));
            respond(&mut stream, "200 OK", &page.to_string());
        }
    });
    let output = without_npm_update_check()
        .env("GITHITS_API_TOKEN", "fixture")
        .env("GITHITS_PUBLIC_API_URL", base)
        .args(["vulns", "CVE-valid", "--json"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stderr.is_empty());
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    let report = &report["results"][0];
    assert_eq!(report["status"], "partial");
    assert_eq!(report["coverage"]["complete"], false);
    assert_eq!(report["packages"].as_array().unwrap().len(), 2);
    let diagnostics = report["diagnostics"].as_array().unwrap();
    assert_eq!(diagnostics.len(), 1);
    assert_eq!(diagnostics[0]["code"], "CLAIM_DETAIL_UNAVAILABLE");
    assert_eq!(diagnostics[0]["retryable"], true);
    assert_eq!(diagnostics[0]["section"], "AFFECTED_PACKAGES");
    assert_eq!(diagnostics[0]["message"], "Could not reopen original.");
    server.join().unwrap();
}

#[path = "cli_wire/shared_refresh.rs"]
mod shared_refresh;

/// The exact fields of every vulnerability request, through the executable. The
/// field groups set the page size, so an unused one makes a large report slow.
mod vulnerability_requests {
    use super::*;
    use serde_json::json;

    /// Runs the CLI against `answer` and returns its output with the request
    /// lines, sorted because some requests run at the same time.
    fn run(
        args: &[&str],
        answer: impl Fn(&str) -> (&'static str, Value) + Send + 'static,
    ) -> (std::process::Output, Vec<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut requests = Vec::new();
            loop {
                let mut client = accept_fixture_client(&listener);
                let request = read_request(&mut client).replace("%2C", ",");
                if request.starts_with("GET /fixture-finished ") {
                    requests.sort();
                    return requests;
                }
                let (status, body) = answer(&request);
                respond(&mut client, status, &body.to_string());
                requests.push(request);
            }
        });
        let output = without_npm_update_check()
            .args(["pkg", "vulns"])
            .args(args)
            .env("GITHITS_ENV", "prod")
            .env("GITHITS_PUBLIC_API_URL", format!("http://{address}"))
            .env("GITHITS_API_TOKEN", "local-cli-wire-fixture")
            .env("NO_COLOR", "1")
            .output()
            .unwrap();
        TcpStream::connect(address)
            .unwrap()
            .write_all(b"GET /fixture-finished HTTP/1.1\r\n\r\n")
            .unwrap();
        (output, server.join().unwrap())
    }

    /// `after | include_bundled_only_findings | fields` of a report request, with
    /// `-` for an absent value and `vulnerabilities.` left out of each field.
    fn selection(request: &str) -> String {
        let (_, query) = request.split_once('?').unwrap();
        let query = query.split(' ').next().unwrap();
        let value = |name: &str| {
            query
                .split('&')
                .find_map(|pair| pair.strip_prefix(name)?.strip_prefix('='))
                .unwrap_or("-")
        };
        format!(
            "{} | {} | {}",
            value("after"),
            value("include_bundled_only_findings"),
            value("fields").replace("vulnerabilities.", "")
        )
    }

    fn sorted(rows: &[String]) -> Vec<String> {
        let mut rows = rows.to_vec();
        rows.sort();
        rows
    }

    fn row(id: &str) -> Value {
        json!({
            "osv_id":id,"duplicate_ids":[],"affects_inspected_version":true,
            "assessment_status":"affected","assessment_reasons":[],"matched_affected_version_ranges":[]
        })
    }

    /// The first or, with no `next`, the last page of two rows.
    fn page(id: &str, next: Option<&str>) -> Value {
        json!({"entries":[row(id)],
            "page_info":{"total_count":2,"has_next_page":next.is_some(),"end_cursor":next}})
    }

    fn answer(request: &str) -> (&'static str, Value) {
        if request.starts_with("GET /v1/vulnerabilities/") {
            return (
                "404 Not Found",
                json!({"code":"NOT_FOUND","detail":"missing"}),
            );
        }
        let own_only =
            |value: &str| request.contains(&format!("include_bundled_only_findings={value}"));
        let matched = |id: &str, next: Option<&str>| {
            json!({
                "groups":[{
                    "component":"OpenSSL","component_version":"3.0.1","platform":"linux-x64",
                    "artifact_path":"fixture.tgz","member_paths":["lib/ssl.so"],
                    "advisory_count":2,"advisory_ids":["BUNDLED-1","BUNDLED-2"],
                    "component_severity":{"highest_score":null,"scores":[{"band":"unscored",
                        "score":null,"score_type":null,"advisory_ids":["BUNDLED-1","BUNDLED-2"]}]}
                }],
                "advisories":{"entries":[{
                    "osv_id":id,
                    "advisory_publications":[{"advisory_id":id,"source":"osv",
                        "advisory_url":format!("https://example.test/{id}")}],
                    "matches":{"entries":[{"group_index":0,"advisory_id":id,"source":"osv",
                        "members":[{"member_index":0}],"complete":true}]}
                }],"next_cursor":next}
            })
        };
        let parts = if request.contains("after=own-next") {
            json!({"advisories":page("OWN-2", None)})
        } else if request.contains("after=related-next") {
            json!({"related":page("RELATED-2", None)})
        } else if request.contains("after=matches-next") {
            json!({"bundled":matched("BUNDLED-2", None)})
        } else if request.contains("after=records-next") {
            json!({"advisories":page("BUNDLED-2", None)})
        } else if own_only("true") {
            json!({"advisories":page("BUNDLED-1", Some("records-next"))})
        } else {
            json!({
                "summary":{
                    "affected_vulnerability_count":4,"regular_affected_vulnerability_count":2,
                    "bundled_group_count":1,"bundled_advisory_count":2,
                    "non_affecting_vulnerability_count":0,"all_vulnerability_count":4,
                    "unknown_vulnerability_count":0,"current_version_affected":true,
                    "assessment_status":"affected","assessment_reasons":[]
                },
                "advisories":page("OWN-1", Some("own-next")),
                "related":page("RELATED-1", Some("related-next")),
                "bundled":matched("BUNDLED-1", Some("matches-next"))
            })
        };
        let mut filters = json!({"advisory_scope":"affected","include_withdrawn":false});
        for value in ["true", "false"] {
            if own_only(value) {
                filters["include_bundled_only_findings"] = json!(value == "true");
            }
        }
        let package = json!({"registry":"npm","name":"fixture","version":"2.0.0"});
        (
            "200 OK",
            json!({"package":package,"filters":filters,"vulnerabilities":parts}),
        )
    }

    #[test]
    fn single_reports_request_only_what_their_layout_shows() {
        let base = "coverage,source_checks,advisories,upgrade_paths,upgrade_paths.details,bundled,related,lifecycle,upgrade_guidance";
        let checks = "upgrade_guidance.coverage,components,components.details";
        let compact = |checks: &str| {
            vec![
                format!("- | false | {base},{checks},evidence,analysis,non_affecting_examples"),
                "own-next | false | advisories,evidence,coverage,analysis".to_owned(),
                "related-next | - | related,evidence".to_owned(),
            ]
        };
        let full = |analysis: &str, matches: &str| {
            vec![
                format!(
                    "- | false | {base},{checks},bundled.details,evidence.references,{analysis},non_affecting_examples"
                ),
                format!("own-next | false | advisories,evidence.references,coverage,{analysis}"),
                "related-next | - | related,evidence.references".to_owned(),
                format!("matches-next | - | bundled.details,{matches}"),
            ]
        };
        let records =
            |fields: &str| ["-", "records-next"].map(|after| format!("{after} | true | {fields}"));
        let mut details_text = compact("components");
        details_text.extend(records("advisories"));
        let mut full_json = full("analysis.claims", "evidence.references");
        full_json.extend(records("advisories,analysis.claims"));
        for (flags, expected) in [
            (&[][..], compact("components")),
            (&["--json"], compact(checks)),
            (&["--verbose"], full("analysis", "analysis")),
            (&["--details"], details_text),
            (&["--verbose", "--json"], full_json.clone()),
            (&["--details", "--json"], full_json),
        ] {
            let mut args = vec!["npm:fixture@2.0.0"];
            args.extend(flags);
            let (output, requests) = run(&args, answer);
            let errors = String::from_utf8_lossy(&output.stderr);
            let reports: Vec<_> = requests
                .iter()
                .filter(|request| {
                    request.starts_with("GET /v1/packages/npm/fixture/vulnerabilities?")
                })
                .map(|request| selection(request))
                .collect();
            assert_eq!(sorted(&reports), sorted(&expected), "{flags:?}: {errors}");
            // The other requests are the source reports of `--details`.
            let details = flags.contains(&"--details");
            assert_eq!(
                requests.len() - reports.len(),
                if details { 6 } else { 0 },
                "{flags:?}"
            );
            if flags.len() == 2 {
                let report: Value = serde_json::from_slice(&output.stdout).unwrap();
                let rows = report["bundledAdvisoryGroups"][0]["advisories"]
                    .as_array()
                    .unwrap();
                assert_eq!(rows.len(), 2);
                for row in rows {
                    let link = format!("https://example.test/{}", row["id"].as_str().unwrap());
                    assert_eq!(row["advisoryPublications"][0]["url"], link);
                }
            }
        }
    }

    #[test]
    fn batch_text_continues_each_list_with_its_own_field() {
        for (flags, own_only) in [(&[][..], "false"), (&["--verbose"], "-"), (&["--json"], "")] {
            let mut args = vec!["npm:fixture@2.0.0", "npm:other@1.0.0"];
            args.extend(flags);
            let (output, requests) = run(&args, |request| {
                if request.starts_with("GET ") {
                    return answer(request);
                }
                let mut first = vulnerability_batch::result(0, "affected", Some("2.0.0"));
                let list = |id: &str, next: &str| page(id, Some(next));
                first["assessment"]["advisories"] = list("OWN-1", "own-next");
                first["assessment"]["related"] = list("RELATED-1", "related-next");
                let second = vulnerability_batch::result(1, "non_affecting", Some("1.0.0"));
                ("200 OK", json!({"results":[first, second]}))
            });
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            let pages: Vec<_> = requests
                .iter()
                .filter(|request| request.starts_with("GET "))
                .map(|request| selection(request))
                .collect();
            // JSON does not print these lists.
            let expected = if own_only.is_empty() {
                Vec::new()
            } else {
                vec![
                    format!("own-next | {own_only} | advisories"),
                    "related-next | - | related".to_owned(),
                ]
            };
            assert_eq!(sorted(&pages), expected, "{flags:?}");
            assert_eq!(requests.len(), pages.len() + 1, "{flags:?}");
        }
    }
}

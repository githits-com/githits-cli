use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::process::{Command, Output};
use std::time::Duration;

const UID: &str = "a67443a1-a254-44a7-accd-cd842d609f4a";
const LANGUAGE: &str = "ff6012b1-b715-4abd-91e1-4d55adeaaa18";
const LICENSE: &str = "6bfe5ee8-c0a0-479b-94b0-d9a29e8fb731";
const BEARER: &str = "settings-wire-local-fixture";
const SETTINGS: &str = "/functions/v1/settings/me";
const ACCEPT: &str = "/functions/v1/settings/me/terms/accept";

fn command(home: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_githits"));
    command
        .env_clear()
        .env("HOME", home)
        .env("USERPROFILE", home)
        .env("APPDATA", home)
        .env("XDG_CONFIG_HOME", home)
        .env("GITHITS_AUTH_STORAGE", "file")
        .env("GITHITS_ENV", "prod")
        .env("npm_lifecycle_event", "npx")
        .env("NO_COLOR", "1")
        .arg("settings");
    command
}

fn account(terms_required: bool) -> Value {
    json!({
        "user_id": UID,
        "default_language_id": null,
        "license_mode": "safe",
        "blocked_license_ids": null,
        "marketing_email_opted_out": false,
        "example_generation_limit": 0,
        "terms_required": terms_required,
    })
}

fn json_stdout(output: &Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty());
    serde_json::from_slice(&output.stdout).unwrap()
}

fn json_stderr(output: &Output) -> Value {
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    serde_json::from_slice(&output.stderr).unwrap()
}

fn request(socket: &mut TcpStream, method: &str, path: &str, authenticated: bool) -> Vec<u8> {
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut reader = BufReader::new(socket);
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    assert_eq!(line, format!("{method} {path} HTTP/1.1\r\n"));
    let mut length = 0;
    let mut auth_matches = false;
    loop {
        line.clear();
        assert_ne!(reader.read_line(&mut line).unwrap(), 0);
        if line == "\r\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse().unwrap();
            }
            if name.eq_ignore_ascii_case("authorization") {
                auth_matches = value.trim().strip_prefix("Bearer ") == Some(BEARER);
            }
        }
    }
    assert_eq!(auth_matches, authenticated);
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    body
}

fn reply(socket: &mut TcpStream, status: &str, body: &Value) {
    let body = body.to_string();
    write!(socket, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
}

#[test]
fn settings_rejects_an_invalid_environment_before_authentication() {
    let home = tempfile::tempdir().unwrap();
    let output = command(home.path())
        .env("GITHITS_ENV", "staging")
        .args(["show", "--json"])
        .output()
        .unwrap();
    let error = json_stderr(&output);
    assert_eq!(error["code"], "INVALID_ARGUMENT");
    assert_eq!(error["error"], "Invalid GITHITS_ENV: use prod or dev.");
}

#[cfg(unix)]
#[test]
fn settings_rejects_a_non_unicode_accounts_override_before_authentication() {
    use std::os::unix::ffi::OsStrExt;
    let home = tempfile::tempdir().unwrap();
    let output = command(home.path())
        .env(
            "GITHITS_ACCOUNTS_URL",
            std::ffi::OsStr::from_bytes(b"http://localhost/\xff"),
        )
        .args(["set", "marketing-emails", "disabled", "--json"])
        .output()
        .unwrap();
    assert!(
        json_stderr(&output)["error"]
            .as_str()
            .unwrap()
            .starts_with("Invalid GITHITS_ACCOUNTS_URL:")
    );
}

#[test]
fn account_settings_route_output_and_selective_patch_match_the_cli_contract() {
    let home = tempfile::tempdir().unwrap();
    let fixture = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/", fixture.local_addr().unwrap());
    let mut result = account(true);
    result["ignored_account_field"] = json!("additive field");
    let server = std::thread::spawn(move || {
        for (method, path, body) in [
            ("GET", SETTINGS, None),
            ("GET", SETTINGS, None),
            (
                "PATCH",
                SETTINGS,
                Some(json!({"default_language_id": LANGUAGE})),
            ),
            (
                "PATCH",
                SETTINGS,
                Some(json!({"blocked_license_ids": [LICENSE, LICENSE]})),
            ),
            (
                "PATCH",
                SETTINGS,
                Some(json!({"marketing_email_opted_out": true})),
            ),
            (
                "PATCH",
                SETTINGS,
                Some(json!({"default_language_id": null})),
            ),
            ("PATCH", SETTINGS, Some(json!({"blocked_license_ids": []}))),
            ("GET", SETTINGS, None),
            ("POST", ACCEPT, Some(json!({}))),
        ] {
            let (mut socket, _) = fixture.accept().unwrap();
            let payload = request(&mut socket, method, path, true);
            if let Some(body) = body {
                assert_eq!(serde_json::from_slice::<Value>(&payload).unwrap(), body);
            } else {
                assert!(payload.is_empty());
            }
            if path == ACCEPT {
                result["terms_required"] = json!(false);
            }
            reply(&mut socket, "200 OK", &result);
        }
    });
    let run = |args: &[&str]| {
        command(home.path())
            .args(args)
            .env("GITHITS_API_TOKEN", BEARER)
            .env("GITHITS_ACCOUNTS_URL", &base)
            .env("GITHITS_PUBLIC_API_URL", "unused unrelated setting")
            .output()
            .unwrap()
    };
    let text = run(&[]);
    assert!(text.status.success());
    assert_eq!(
        String::from_utf8(text.stdout).unwrap(),
        concat!(
            "Preferences\n  Default language ID: Not set\n  License mode: safe\n  Blocked license IDs: None\n\n",
            "Privacy and terms\n  Marketing emails: Enabled\n  Terms: Acceptance required\n",
            "  Terms URL: https://githits.com/legal/terms-of-service/\n\nAccount limits\n  Example generation limit: 0\n"
        )
    );
    assert_eq!(
        json_stdout(&run(&["--json", "get", "blocked-license-ids"])),
        json!({"key":"blocked-license-ids","value":null})
    );
    for args in [
        vec!["set", "default-language-id", LANGUAGE, "--json"],
        vec!["set", "blocked-license-ids", LICENSE, LICENSE, "--json"],
        vec!["set", "marketing-emails", "disabled", "--json"],
        vec!["clear", "default-language-id", "--json"],
        vec!["clear", "blocked-license-ids", "--json"],
    ] {
        assert_eq!(json_stdout(&run(&args)), account(true));
    }
    assert_eq!(
        json_stdout(&run(&["terms", "--json"])),
        json!({"terms_required":true})
    );
    assert_eq!(
        json_stdout(&run(&["terms", "accept", "--yes", "--json"])),
        json!({
            "accepted":true,"token_refreshed":null,"settings":account(false)
        })
    );
    server.join().unwrap();
}

#[test]
fn local_settings_failures_keep_public_arguments_and_skip_network() {
    let home = tempfile::tempdir().unwrap();
    let fixture = TcpListener::bind("127.0.0.1:0").unwrap();
    fixture.set_nonblocking(true).unwrap();
    let base = format!("http://{}", fixture.local_addr().unwrap());
    for (args, code, message) in [
        (
            vec!["get", "--json"],
            "INVALID_ARGUMENT",
            "error: missing required argument 'key'",
        ),
        (
            vec!["set", "--json"],
            "INVALID_ARGUMENT",
            "error: missing required argument 'key'",
        ),
        (
            vec!["unknown", "--json"],
            "INVALID_ARGUMENT",
            "error: too many arguments for 'settings'. Expected 0 arguments but got 1.",
        ),
        (
            vec!["terms", "--json", "unknown"],
            "INVALID_ARGUMENT",
            "error: too many arguments for 'terms'. Expected 0 arguments but got 1.",
        ),
        (
            vec!["set", "license-mode", "--json"],
            "INVALID_ARGUMENT",
            "error: missing required argument 'values'",
        ),
        (
            vec!["set", "default-language-id", "invalid", "--json"],
            "INVALID_ARGUMENT",
            "Expected a UUID.",
        ),
        (
            vec!["clear", "license-mode", "--json"],
            "INVALID_ARGUMENT",
            "error: command-argument value 'license-mode' is invalid for argument 'key'. Setting 'license-mode' cannot be cleared. Expected one of: default-language-id, blocked-license-ids.",
        ),
        (
            vec!["terms", "accept", "--json"],
            "INVALID_ARGUMENT",
            "Confirmation required. Review the Terms of Service, then run `githits settings terms accept --yes`.",
        ),
    ] {
        let output = command(home.path())
            .args(args)
            .env("GITHITS_API_TOKEN", BEARER)
            .env("GITHITS_ACCOUNTS_URL", &base)
            .output()
            .unwrap();
        assert_eq!(
            json_stderr(&output),
            json!({"error":message,"code":code,"retryable":false})
        );
    }
    let missing = command(home.path())
        .arg("--json")
        .env("GITHITS_ACCOUNTS_URL", &base)
        .output()
        .unwrap();
    assert_eq!(
        json_stderr(&missing),
        json!({"error":"No local GitHits authentication token found.","code":"AUTH_REQUIRED","retryable":false,"details":{"authSource":"local"}})
    );
    let bad_value = command(home.path())
        .args(["set", "default-language-id", "invalid", "--json"])
        .env("GITHITS_ACCOUNTS_URL", &base)
        .output()
        .unwrap();
    assert_eq!(
        json_stderr(&bad_value),
        json!({"error":"Expected a UUID.","code":"INVALID_ARGUMENT","retryable":false})
    );
    let reminder = command(home.path())
        .args(["terms", "accept"])
        .env("GITHITS_ACCOUNTS_URL", &base)
        .output()
        .unwrap();
    let text = String::from_utf8(reminder.stderr).unwrap();
    assert!(
        text.contains("githits settings terms accept --yes"),
        "{text}"
    );
    let needs_confirmation = command(home.path())
        .args(["terms", "accept", "--json"])
        .env("GITHITS_ACCOUNTS_URL", "http://remote.invalid")
        .output()
        .unwrap();
    assert_eq!(
        json_stderr(&needs_confirmation)["error"],
        "Confirmation required. Review the Terms of Service, then run `githits settings terms accept --yes`."
    );
    let bad_origin = command(home.path())
        .arg("--json")
        .env("GITHITS_ACCOUNTS_URL", "http://remote.invalid")
        .output()
        .unwrap();
    assert_eq!(json_stderr(&bad_origin)["code"], "INVALID_ARGUMENT");
    assert_eq!(
        json_stderr(&bad_origin)["error"],
        "Invalid GITHITS_ACCOUNTS_URL: use HTTPS. Plain HTTP is allowed only for localhost, 127.0.0.1, or [::1]."
    );
    let bad_key = command(home.path())
        .args(["get", "unknown"])
        .output()
        .unwrap();
    assert_eq!(bad_key.status.code(), Some(1));
    assert_eq!(
        String::from_utf8(bad_key.stderr).unwrap().lines().count(),
        1
    );
    assert!(
        matches!(fixture.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    let help = command(home.path())
        .args(["set", "--help"])
        .env("GITHITS_ACCOUNTS_URL", "http://remote.invalid")
        .output()
        .unwrap();
    assert!(help.status.success());
    assert!(
        String::from_utf8(help.stdout)
            .unwrap()
            .contains("githits settings clear <key>")
    );
}

#[test]
fn settings_does_not_follow_account_redirects() {
    let home = tempfile::tempdir().unwrap();
    let fixture = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", fixture.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let (mut socket, _) = fixture.accept().unwrap();
        drop(fixture);
        request(&mut socket, "PATCH", SETTINGS, true);
        socket
            .write_all(b"HTTP/1.1 307 Temporary Redirect\r\nLocation: /redirected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .unwrap();
    });
    let output = command(home.path())
        .args(["set", "license-mode", "custom", "--json"])
        .env("GITHITS_API_TOKEN", BEARER)
        .env("GITHITS_ACCOUNTS_URL", &base)
        .output()
        .unwrap();
    assert_eq!(
        json_stderr(&output)["error"],
        "Account settings request failed with status 307."
    );
    server.join().unwrap();
}

#[test]
fn account_failures_validate_the_entire_response_and_do_not_retry_rejected_credentials() {
    const REJECTED: &str = "GitHits could not accept the authentication token.";
    let home = tempfile::tempdir().unwrap();
    let fixture = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", fixture.local_addr().unwrap());
    let mut missing = account(true);
    missing
        .as_object_mut()
        .unwrap()
        .remove("default_language_id");
    let server = std::thread::spawn(move || {
        for (status, body) in [
            ("200 OK", missing),
            ("401 Unauthorized", json!({"error": "ignored auth body"})),
            (
                "503 Unavailable",
                json!({"error": {"unexpected": true}, "message": "ignored"}),
            ),
            ("401 Unauthorized", json!({"error": "ignored auth body"})),
        ] {
            let (mut socket, _) = fixture.accept().unwrap();
            assert!(request(&mut socket, "GET", SETTINGS, true).is_empty());
            reply(&mut socket, status, &body);
        }
    });
    let run = |args: &[&str]| {
        command(home.path())
            .args(args)
            .env("GITHITS_API_TOKEN", BEARER)
            .env("GITHITS_ACCOUNTS_URL", &base)
            .output()
            .unwrap()
    };
    for expected in [
        json!({"error":"GitHits returned an invalid settings response.","code":"PROTOCOL_ERROR","retryable":false}),
        json!({"error":REJECTED,"code":"AUTH_REQUIRED","retryable":false,"details":{"authSource":"server"}}),
        json!({"error":"Account settings request failed with status 503.","code":"BACKEND_ERROR","retryable":true}),
    ] {
        assert_eq!(json_stderr(&run(&["--json"])), expected);
    }
    let text = run(&[]);
    assert_eq!(text.status.code(), Some(1));
    assert!(text.stdout.is_empty());
    assert_eq!(
        String::from_utf8(text.stderr).unwrap(),
        format!(
            "{REJECTED}\n\nRe-authenticate with:\n  githits login\n\nOr update GITHITS_API_TOKEN if set. If this persists, contact\nsupport@githits.com.\n"
        )
    );
    server.join().unwrap();
}

#[test]
fn accepted_terms_stays_successful_when_oauth_refresh_succeeds_or_fails() {
    let home = tempfile::tempdir().unwrap();
    let auth = home.path().join("githits/auth");
    std::fs::create_dir_all(&auth).unwrap();
    let fixture = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", fixture.local_addr().unwrap());
    let oauth = base.clone();
    let server = std::thread::spawn(move || {
        for (status, token) in [
            (
                "200 OK",
                json!({"access_token":"settings-rotated-fixture","expires_in":3600}),
            ),
            (
                "503 Unavailable",
                json!({"error":"temporarily_unavailable"}),
            ),
        ] {
            let (mut socket, _) = fixture.accept().unwrap();
            assert_eq!(request(&mut socket, "POST", ACCEPT, true), b"{}");
            reply(&mut socket, "200 OK", &account(false));
            let (mut socket, _) = fixture.accept().unwrap();
            assert!(
                request(
                    &mut socket,
                    "GET",
                    "/.well-known/oauth-authorization-server",
                    false
                )
                .is_empty()
            );
            reply(
                &mut socket,
                "200 OK",
                &json!({
                    "authorization_endpoint": format!("{oauth}/authorize"),
                    "token_endpoint": format!("{oauth}/token"),
                    "registration_endpoint": format!("{oauth}/register"),
                }),
            );
            let (mut socket, _) = fixture.accept().unwrap();
            let body = request(&mut socket, "POST", "/token", false);
            let form = String::from_utf8(body).unwrap();
            assert!(
                form.split('&')
                    .any(|item| item == "grant_type=refresh_token")
            );
            reply(&mut socket, status, &token);
        }
    });
    let old = "2026-01-02T03:04:05.000Z";
    std::fs::write(
        auth.join("client.json"),
        json!({"version":1,"clients" : {&base: {
            "clientId":"settings-fixture-client", "clientSecret":"settings-fixture-secret",
            "redirectUri":"http://127.0.0.1:3000/callback", "registeredAt":old,
        }}})
        .to_string(),
    )
    .unwrap();
    for refresh_succeeded in [true, false] {
        let token_path = auth.join("auth.json");
        std::fs::write(&token_path, json!({"version":1,"tokens" : {&base: {
            "accessToken":BEARER,"refreshToken":"settings-fixture-refresh", "expiresAt":null, "createdAt":old,
        }}}).to_string()).unwrap();
        let output = command(home.path())
            .args(["terms", "accept", "--yes", "--json"])
            .env("GITHITS_MCP_URL", &base)
            .env("GITHITS_ACCOUNTS_URL", &base)
            .output()
            .unwrap();
        let data = json_stdout(&output);
        assert_eq!(data["accepted"], true);
        assert_eq!(data["token_refreshed"], refresh_succeeded);
        assert_eq!(data["settings"], account(false));
        if refresh_succeeded {
            assert!(data.get("warning").is_none());
        } else {
            assert_eq!(
                data["warning"],
                "Terms acceptance was saved, but authentication refresh failed. Run `githits login --force` before retrying other commands."
            );
        }
        let stored: Value = serde_json::from_slice(&std::fs::read(&token_path).unwrap()).unwrap();
        assert_eq!(
            stored["tokens"][&base]["accessToken"],
            if refresh_succeeded {
                "settings-rotated-fixture"
            } else {
                BEARER
            }
        );
    }
    server.join().unwrap();
}

#[test]
fn settings_distinguishes_a_reset_after_headers_from_invalid_json() {
    for (status, code, retryable) in [
        (403, "ACCESS_DENIED", false),
        (404, "NOT_FOUND", false),
        (200, "NETWORK", true),
    ] {
        let home = tempfile::tempdir().unwrap();
        let fixture = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", fixture.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut socket, _) = fixture.accept().unwrap();
            request(&mut socket, "GET", SETTINGS, true);
            write!(
                socket,
                "HTTP/1.1 {status} Response\r\nContent-Length: 99\r\nConnection: close\r\n\r\n{{"
            )
            .unwrap();
        });
        let output = command(home.path())
            .arg("--json")
            .env("GITHITS_API_TOKEN", BEARER)
            .env("GITHITS_ACCOUNTS_URL", base)
            .output()
            .unwrap();
        server.join().unwrap();
        let error = json_stderr(&output);
        assert_eq!(error["code"], code);
        assert_eq!(error["retryable"], retryable);
    }
}

#[test]
fn settings_reports_rejections_and_retry_delays_without_issue_footer() {
    let home = tempfile::tempdir().unwrap();
    let fixture = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", fixture.local_addr().unwrap());
    let cases = [
        ("400 Bad Request", "INVALID_ARGUMENT", false),
        ("403 Forbidden", "ACCESS_DENIED", false),
        ("404 Not Found", "NOT_FOUND", false),
        (
            "429 Too Many Requests\r\nRetry-After: 13",
            "RATE_LIMITED",
            true,
        ),
        ("502 Bad Gateway", "BACKEND_ERROR", true),
    ];
    let server = std::thread::spawn(move || {
        for (status, _, _) in cases {
            for _ in 0..2 {
                let (mut socket, _) = fixture.accept().unwrap();
                request(&mut socket, "GET", SETTINGS, true);
                reply(&mut socket, status, &json!({"message":"Account failure."}));
            }
        }
    });
    let run = |json: bool| {
        let mut cmd = command(home.path());
        if json {
            cmd.arg("--json");
        }
        cmd.env("GITHITS_API_TOKEN", BEARER)
            .env("GITHITS_ACCOUNTS_URL", &base)
            .output()
            .unwrap()
    };
    for (_, code, retryable) in cases {
        let error = json_stderr(&run(true));
        assert_eq!(error["code"], code);
        assert_eq!(error["retryable"], retryable);
        let text = String::from_utf8(run(false).stderr).unwrap();
        assert!(!text.contains("report this"));
        if code == "RATE_LIMITED" {
            assert_eq!(error["details"]["retryAfterSeconds"], 13);
            assert!(text.contains("13 seconds"));
        } else {
            assert!(text.contains("Account failure."));
        }
    }
    server.join().unwrap();
}

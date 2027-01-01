use super::*;

struct Fixture {
    home: tempfile::TempDir,
    listener: TcpListener,
    url: String,
}

const REJECTION: &str = r#"{"code":"AUTHENTICATION_REQUIRED","detail":"Sign in."}"#;
const REPORTS: &str = "POST /v1/vulnerabilities/reports/batch ";
const ROTATED: &str = r#"{"access_token":"fake-fresh-access","refresh_token":"fake-fresh-refresh","expires_in":3600}"#;

impl Fixture {
    fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        save_auth_fixture(&home.path().join("githits/auth"), &url, None);
        Self {
            home,
            listener,
            url,
        }
    }

    fn command(&self) -> Command {
        let mut command = file_auth_cli(self.home.path(), &self.url);
        command
            .env("GITHITS_PUBLIC_API_URL", &self.url)
            .env("GITHITS_DISABLE_UPDATE_CHECK", "1")
            .env("GITHITS_DISABLE_SKILL_UPDATE", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        command
    }

    fn request(&self, prefix: &str, fresh: bool) -> TcpStream {
        self.request_text(prefix, fresh).0
    }

    fn request_text(&self, prefix: &str, fresh: bool) -> (TcpStream, String) {
        let mut socket = accept_fixture_client(&self.listener);
        let request = read_request(&mut socket);
        assert!(request.starts_with(prefix), "expected {prefix}");
        if prefix.contains(" /v1/") {
            let bearer = if fresh {
                "Bearer fake-fresh-access"
            } else {
                "Bearer fake-oauth-access"
            };
            assert!(request_header(&request, "authorization") == Some(bearer));
        }
        (socket, request)
    }

    fn exchange(&self) -> TcpStream {
        let mut metadata = self.request("GET /.well-known/", false);
        respond(&mut metadata, "200 OK", &oauth_metadata(&self.url).1);
        self.request("POST /token ", false)
    }

    /// A report whose sources take two requests, which are then both open.
    fn sources(&self) -> (std::process::Child, TcpStream, TcpStream) {
        let child = self
            .command()
            .args(["pkg", "vulns", "npm:fixture", "--details", "--json"])
            .spawn()
            .unwrap();
        let mut summary = self.request("GET /v1/", false);
        let entries: Vec<_> = (0..101).map(|n| {
            json!({"advisory_source":"osv","osv_id":format!("GHSA-{n}"),"duplicate_ids":[],
            "affects_inspected_version":true,"assessment_status":"affected","assessment_reasons":[],"matched_affected_version_ranges":[]})
        }).collect();
        let body = json!({
            "package":{"registry":"npm","name":"fixture","version":"1"},
            "filters":{"advisory_scope":"affected","include_withdrawn":false,"include_bundled_only_findings":false},
            "vulnerabilities":{
                "summary":{"affected_vulnerability_count":101,"regular_affected_vulnerability_count":101,
                    "bundled_group_count":0,"bundled_advisory_count":0,"non_affecting_vulnerability_count":0,
                    "all_vulnerability_count":101,"unknown_vulnerability_count":0,"assessment_status":"affected",
                    "assessment_reasons":[],"current_version_affected":true},
                "bundled":{"groups":[]},"advisories":{"entries":entries,"page_info":{"total_count":101,"has_next_page":false}}
            }
        });
        respond(&mut summary, "200 OK", &body.to_string());
        (
            child,
            self.request(REPORTS, false),
            self.request(REPORTS, false),
        )
    }

    fn check_saved(&self) {
        let data: Value = serde_json::from_slice(
            &std::fs::read(self.home.path().join("githits/auth/auth.json")).unwrap(),
        )
        .unwrap();
        let record = &data["tokens"][&self.url];
        assert!(
            record["refreshToken"] == "fake-fresh-refresh",
            "rotation was lost"
        );
        let child = self
            .command()
            .args(["pkg", "info", "npm:express", "--json"])
            .spawn()
            .unwrap();
        respond(&mut self.request("GET /v1/", true), "200 OK", EXPRESS);
        assert!(child.wait_with_output().unwrap().status.success());
    }
}

fn held_rotation(interrupt: bool) {
    let fixture = Fixture::new();
    let (mut child, mut first, mut second) = fixture.sources();
    respond(&mut first, "401 Unauthorized", REJECTION);
    let mut exchange = fixture.exchange();
    if interrupt {
        // A disconnected diagnostic stream must not abort the pending save.
        drop(child.stderr.take());
        #[cfg(unix)]
        nix::sys::signal::kill(
            nix::unistd::Pid::from_raw(child.id() as i32),
            nix::sys::signal::Signal::SIGINT,
        )
        .unwrap();
    } else {
        respond(
            &mut second,
            "403 Forbidden",
            r#"{"code":"ACCESS_DENIED","detail":"Denied."}"#,
        );
    }
    // A discarded sibling must release its socket even while rotation is waiting.
    if interrupt {
        assert_eq!(second.read(&mut [0]).unwrap(), 0);
    } else {
        let mut line = String::new();
        BufReader::new(child.stderr.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        assert!(line.contains("ACCESS_DENIED"));
    }
    assert!(
        child.try_wait().unwrap().is_none(),
        "exit before token response"
    );
    respond(&mut exchange, "200 OK", ROTATED);
    let status = child.wait().unwrap();
    if interrupt {
        #[cfg(unix)]
        {
            use std::os::unix::process::ExitStatusExt;
            assert_eq!(status.signal(), Some(2));
        }
    } else {
        assert_eq!(status.code(), Some(1));
    }
    fixture.check_saved();
}

#[test]
fn cli_saves_rotation_after_sibling_error() {
    held_rotation(false);
}

#[cfg(unix)]
#[test]
fn cli_saves_rotation_after_interrupt() {
    held_rotation(true);
}

#[cfg(unix)]
#[test]
fn cli_reuses_unsaved_rotation_for_queued_and_late_rejections() {
    use std::os::unix::fs::PermissionsExt;
    for late in [false, true] {
        let fixture = Fixture::new();
        let dir = fixture.home.path().join("githits/auth");
        let perms = dir.metadata().unwrap().permissions();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
        if tempfile::tempfile_in(&dir).is_ok() {
            std::fs::set_permissions(dir, perms).unwrap();
            return;
        }
        let (child, mut first, mut second) = fixture.sources();
        respond(&mut first, "401 Unauthorized", REJECTION);
        let mut exchange = fixture.exchange();
        if !late {
            respond(&mut second, "401 Unauthorized", REJECTION);
        }
        respond(&mut exchange, "200 OK", ROTATED);
        for i in 0..2 {
            let (mut retry, request) = fixture.request_text(REPORTS, true);
            let (_, body) = request.split_once("\r\n\r\n").unwrap();
            let body: Value = serde_json::from_str(body).unwrap();
            let results: Vec<_> = body["reports"]
                .as_array()
                .unwrap()
                .iter()
                .enumerate()
                .map(|(index, report)| {
                    json!({"index":index,"report":{
                        "id":report["advisory_id"],"url":"https://example.test","aliases":[],
                        "related_ids":[],"upstream_ids":[],"summary":null,"details":null,
                        "published_at":null,"modified_at":"2026-01-01","withdrawn_at":null,
                        "severity":[],"references":[],"credits":[],
                        "content_safety":{"filtered":false,"modifications":[]}
                    }})
                })
                .collect();
            respond(
                &mut retry,
                "200 OK",
                &json!({"results":results}).to_string(),
            );
            if i == 0 && late {
                respond(&mut second, "401 Unauthorized", REJECTION);
            }
        }
        let output = child.wait_with_output().unwrap();
        std::fs::set_permissions(dir, perms).unwrap();
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8_lossy(&output.stderr)
                .matches("Could not save your refreshed")
                .count(),
            1
        );
    }
}

/// A report keeps the pages it has read when a later page is rejected, and a
/// second rejection further on renews the sign-in again.
#[test]
fn a_rejected_report_page_repeats_alone() {
    let fixture = Fixture::new();
    let child = fixture
        .command()
        .args(["pkg", "vulns", "npm:fixture", "--json"])
        .spawn()
        .unwrap();
    let page = |after: Option<&str>, token: &str| {
        let mut socket = accept_fixture_client(&fixture.listener);
        let request = read_request(&mut socket);
        let target = request.lines().next().unwrap();
        assert!(target.starts_with("GET /v1/packages/"), "{target}");
        match after {
            Some(cursor) => assert!(target.contains(&format!("after={cursor}")), "{target}"),
            None => assert!(!target.contains("after="), "{target}"),
        }
        assert!(request_header(&request, "authorization") == Some(&format!("Bearer {token}")));
        socket
    };
    let body = |id: &str, next: Option<&str>| {
        json!({
            "package":{"registry":"npm","name":"fixture","version":"1"},
            "filters":{"advisory_scope":"affected","include_withdrawn":false,"include_bundled_only_findings":false},
            "vulnerabilities":{
                "summary":{"affected_vulnerability_count":3,"regular_affected_vulnerability_count":3,
                    "bundled_group_count":0,"bundled_advisory_count":0,"non_affecting_vulnerability_count":0,
                    "all_vulnerability_count":3,"unknown_vulnerability_count":0,"assessment_status":"affected",
                    "assessment_reasons":[],"current_version_affected":true},
                "bundled":{"groups":[]},
                "advisories":{
                    "entries":[{"advisory_source":"osv","osv_id":id,"duplicate_ids":[],"affects_inspected_version":true,
                        "assessment_status":"affected","assessment_reasons":[],"matched_affected_version_ranges":[]}],
                    "page_info":{"total_count":3,"has_next_page":next.is_some(),"end_cursor":next}
                }
            }
        })
        .to_string()
    };
    let renew = |access: &str| {
        let tokens = json!({"access_token":access,"refresh_token":format!("{access}-refresh"),"expires_in":3600});
        respond(&mut fixture.exchange(), "200 OK", &tokens.to_string());
    };

    respond(
        &mut page(None, "fake-oauth-access"),
        "200 OK",
        &body("GHSA-1", Some("two")),
    );
    respond(
        &mut page(Some("two"), "fake-oauth-access"),
        "401 Unauthorized",
        REJECTION,
    );
    renew("fake-second");
    respond(
        &mut page(Some("two"), "fake-second"),
        "200 OK",
        &body("GHSA-2", Some("three")),
    );
    respond(
        &mut page(Some("three"), "fake-second"),
        "401 Unauthorized",
        REJECTION,
    );
    renew("fake-third");
    respond(
        &mut page(Some("three"), "fake-third"),
        "200 OK",
        &body("GHSA-3", None),
    );

    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    let ids = ["GHSA-1", "GHSA-2", "GHSA-3"];
    let text = report.to_string();
    assert!(ids.iter().all(|id| text.contains(id)), "{text}");
}

#[test]
fn stdio_shares_throttle_with_a_late_rejection() {
    let fixture = Fixture::new();
    let (mut child, input, mut output) = stdio(&fixture, [2, 3]);
    let mut first = fixture.request("GET /v1/", false);
    let mut second = fixture.request("GET /v1/", false);
    respond(&mut first, "401 Unauthorized", REJECTION);
    let mut exchange = fixture.exchange();
    respond(
        &mut exchange,
        "429 Too Many Requests\r\nRetry-After: 12",
        "{}",
    );
    let mut reply = || {
        let message: Value = serde_json::from_str(&output.next().unwrap().unwrap()).unwrap();
        assert_eq!(message["result"]["isError"], true);
        assert!(
            message["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("12"),
            "lost Retry-After"
        );
        message["id"].as_u64().unwrap()
    };
    let id = reply();
    respond(&mut second, "401 Unauthorized", REJECTION);
    // No additional discovery or exchange can succeed after this point.
    drop(fixture.listener);
    assert_ne!(id, reply());
    drop(input);
    assert!(child.wait().unwrap().success());
}

fn stdio(
    fixture: &Fixture,
    ids: impl IntoIterator<Item = u64>,
) -> (
    std::process::Child,
    std::process::ChildStdin,
    std::io::Lines<BufReader<std::process::ChildStdout>>,
) {
    let mut child = fixture
        .command()
        .args(["mcp", "start"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
    initialize_mcp(&mut input, &mut output);
    for id in ids {
        writeln!(input,"{}",json!({"id":id,"jsonrpc":"2.0","method":"tools/call","params":{"name":"pkg_info","arguments":{"target":"npm:express","format":"json"}}})).unwrap();
    }
    (child, input, output)
}

#[test]
fn stdio_eof_does_not_abandon_an_exchange() {
    let fixture = Fixture::new();
    let (mut child, mut input, _output) = stdio(&fixture, [2]);
    let mut first = fixture.request("GET /v1/", false);
    respond(&mut first, "401 Unauthorized", REJECTION);
    let mut exchange = fixture.exchange();
    writeln!(
        input,
        "{}",
        json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":2}})
    )
    .unwrap();
    drop(input);
    // The request and stdio stream can close without closing the token POST.
    exchange
        .set_read_timeout(Some(Duration::from_millis(200)))
        .unwrap();
    assert!(
        matches!(exchange.peek(&mut [0]),Err(e) if matches!(e.kind(),ErrorKind::WouldBlock | ErrorKind::TimedOut))
    );
    respond(&mut exchange, "200 OK", ROTATED);
    assert!(child.wait().unwrap().success());
    fixture.check_saved();
}

#[test]
fn cli_does_not_wait_for_pending_lookups_without_an_exchange() {
    let fixture = Fixture::new();
    let (mut child, mut first, mut second) = fixture.sources();
    respond(
        &mut first,
        "403 Forbidden",
        r#"{"code":"ACCESS_DENIED","detail":"Denied."}"#,
    );
    assert_eq!(second.read(&mut [0]).unwrap(), 0);
    assert_eq!(child.wait().unwrap().code(), Some(1));
}

#[cfg(unix)]
#[test]
fn stdio_shares_a_failed_save_and_forgets_it_when_sign_in_changes() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let dir = fixture.home.path().join("githits/auth");
    let perms = dir.metadata().unwrap().permissions();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
    if tempfile::tempfile_in(&dir).is_ok() {
        std::fs::set_permissions(dir, perms).unwrap();
        return;
    }
    let (mut child, mut input, mut output) = stdio(&fixture, [2, 3]);
    let mut first = fixture.request("GET /v1/", false);
    let mut second = fixture.request("GET /v1/", false);
    respond(&mut first, "401 Unauthorized", REJECTION);
    let mut exchange = fixture.exchange();
    respond(&mut second, "401 Unauthorized", REJECTION);
    respond(&mut exchange, "200 OK", ROTATED);
    let mut ids = Vec::new();
    let mut reply = || loop {
        let message: Value = serde_json::from_str(&output.next().unwrap().unwrap()).unwrap();
        if let Some(id) = message["id"].as_u64() {
            assert_ne!(message["result"]["isError"], true);
            break id;
        }
    };
    for _ in 0..2 {
        respond(&mut fixture.request("GET /v1/", true), "200 OK", EXPRESS);
        ids.push(reply());
    }
    ids.sort();
    assert_eq!(ids, [2, 3]);
    std::fs::set_permissions(&dir, perms).unwrap();
    for id in [4, 5] {
        if id == 5 {
            // A new sign-in replaces the stored record.
            let path = dir.join("auth.json");
            let mut stored: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            stored["tokens"][&fixture.url]["refreshToken"] = json!("fixture-replacement");
            std::fs::write(path, stored.to_string()).unwrap();
        }
        writeln!(input,"{}",json!({"id":id,"jsonrpc":"2.0","method":"tools/call","params":{"name":"pkg_info","arguments":{"target":"npm:express","format":"json"}}})).unwrap();
        respond(&mut fixture.request("GET /v1/", id == 4), "200 OK", EXPRESS);
        assert_eq!(reply(), id);
    }
    drop(input);
    assert!(child.wait().unwrap().success());
}

#[test]
fn stdio_call_joining_a_rejected_refresh_skips_the_rejected_bearer() {
    let fixture = Fixture::new();
    let (mut child, mut input, mut output) = stdio(&fixture, [2]);
    respond(
        &mut fixture.request("GET /v1/", false),
        "401 Unauthorized",
        REJECTION,
    );
    let mut exchange = fixture.exchange();
    writeln!(input,"{}",json!({"id":3,"jsonrpc":"2.0","method":"tools/call","params":{"name":"pkg_info","arguments":{"target":"npm:express","format":"json"}}})).unwrap();
    // A local tool can complete while the other calls wait for OAuth.
    writeln!(input,"{}",json!({"id":4,"jsonrpc":"2.0","method":"tools/call","params":{"name":"quick_start","arguments":{}}})).unwrap();
    let barrier: Value = serde_json::from_str(&output.next().unwrap().unwrap()).unwrap();
    assert_eq!(barrier["id"], 4);
    drop(fixture.listener);
    respond(
        &mut exchange,
        "429 Too Many Requests\r\nRetry-After: 12",
        "{}",
    );
    for _ in 0..2 {
        let reply: Value = serde_json::from_str(&output.next().unwrap().unwrap()).unwrap();
        assert_eq!(reply["result"]["isError"], true);
        assert!(
            reply["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("12")
        );
    }
    drop(input);
    assert!(child.wait().unwrap().success());
}

#[cfg(unix)]
#[test]
fn stdio_survivor_reports_save_failure_when_owner_cancels() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let dir = fixture.home.path().join("githits/auth");
    let perms = dir.metadata().unwrap().permissions();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o500)).unwrap();
    if tempfile::tempfile_in(&dir).is_ok() {
        std::fs::set_permissions(dir, perms).unwrap();
        return;
    }
    let (mut child, mut input, mut output) = stdio(&fixture, [2]);
    respond(
        &mut fixture.request("GET /v1/", false),
        "401 Unauthorized",
        REJECTION,
    );
    let mut exchange = fixture.exchange();
    writeln!(input,"{}",json!({"id":3,"jsonrpc":"2.0","method":"tools/call","params":{"name":"pkg_info","arguments":{"target":"npm:express","format":"json"}}})).unwrap();
    writeln!(
        input,
        "{}",
        json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":2}})
    )
    .unwrap();
    writeln!(input,"{}",json!({"id":4,"jsonrpc":"2.0","method":"tools/call","params":{"name":"quick_start","arguments":{}}})).unwrap();
    let mut read = || -> Value { serde_json::from_str(&output.next().unwrap().unwrap()).unwrap() };
    loop {
        let reply = read();
        if reply["id"] == 4 {
            break;
        }
        assert_eq!(reply["id"], 2);
    }
    respond(&mut exchange, "200 OK", &ROTATED.replace("3600", "2"));
    respond(&mut fixture.request("GET /v1/", true), "200 OK", EXPRESS);
    std::fs::set_permissions(&dir, perms).unwrap();
    let mut warnings = 0;
    loop {
        let reply = read();
        if reply["id"] == 3 {
            assert_ne!(reply["result"]["isError"], true);
            break;
        }
        if reply["params"]["logger"] == "githits.auth" {
            warnings += 1;
        }
    }
    assert_eq!(warnings, 1);
    drop(fixture.listener);
    std::thread::sleep(Duration::from_secs(2));
    writeln!(input,"{}",json!({"id":5,"jsonrpc":"2.0","method":"tools/call","params":{"name":"pkg_info","arguments":{"target":"npm:express","format":"json"}}})).unwrap();
    let expired = read();
    assert_eq!(expired["id"], 5);
    assert!(
        expired["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains(&fixture.url)
    );
    assert!(
        expired["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("githits login --force")
    );
    drop(input);
    assert!(child.wait().unwrap().success());
}

#[cfg(unix)]
fn interrupt(child: &std::process::Child) {
    nix::sys::signal::kill(
        nix::unistd::Pid::from_raw(child.id() as i32),
        nix::sys::signal::Signal::SIGINT,
    )
    .unwrap();
}

#[cfg(unix)]
fn expect_sigint(mut child: std::process::Child) {
    use std::os::unix::process::ExitStatusExt;
    let start = std::time::Instant::now();
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            assert_eq!(status.signal(), Some(2));
            return;
        }
        if start.elapsed() > Duration::from_secs(3) {
            let _ = child.kill();
            let _ = child.wait();
            panic!("Ctrl-C did not stop the command");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(unix)]
#[test]
fn cli_interrupt_before_exchange_does_not_wait_for_the_storage_lock() {
    let fixture = Fixture::new();
    let lock = fixture.home.path().join(".githits/auth.lock");
    std::fs::create_dir_all(&lock).unwrap();
    let owner = json!({"pid":std::process::id(), "id": uuid::Uuid::new_v4().to_string(), "createdAt":"2026-01-01T00:00:00Z", "processStartedAt": null});
    std::fs::write(lock.join("owner.json"), owner.to_string()).unwrap();
    let mut child = fixture
        .command()
        .args(["pkg", "info", "npm:express"])
        .spawn()
        .unwrap();
    std::thread::sleep(Duration::from_millis(500));
    assert!(child.try_wait().unwrap().is_none());
    interrupt(&child);
    expect_sigint(child);
}

#[cfg(unix)]
#[test]
fn cli_interrupt_protects_serial_commands_and_a_second_interrupt_forces_exit() {
    for args in [
        &["list", "npm:express"][..],
        &["research", "npm:express", "How?"],
        &["auth", "token"],
    ] {
        let fixture = Fixture::new();
        save_auth_fixture(
            &fixture.home.path().join("githits/auth"),
            &fixture.url,
            Some("2025-01-02T00:00:00Z"),
        );
        let terminal = nix::pty::openpty(None, None).unwrap();
        let stdin = if args[0] == "auth" {
            Stdio::from(terminal.slave)
        } else {
            Stdio::piped()
        };
        let mut child = fixture.command().stdin(stdin).args(args).spawn().unwrap();
        let mut exchange = fixture.exchange();
        interrupt(&child);
        let mut line = String::new();
        BufReader::new(child.stderr.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        assert!(line.contains("refreshing and saving your sign-in"));
        assert_eq!(line.contains("Press Ctrl-C again"), args[0] == "auth");
        assert!(child.try_wait().unwrap().is_none());
        interrupt(&child);
        if args[0] == "auth" {
            expect_sigint(child);
        } else {
            // The same group signal may also be forwarded by the launcher.
            exchange
                .set_read_timeout(Some(Duration::from_millis(150)))
                .unwrap();
            assert!(
                matches!(exchange.peek(&mut [0]), Err(e) if matches!(e.kind(),ErrorKind::WouldBlock | ErrorKind::TimedOut))
            );
            respond(&mut exchange, "200 OK", ROTATED);
            expect_sigint(child);
            fixture.check_saved();
        }
    }
}

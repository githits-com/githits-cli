use super::*;

fn args(values: &[&str]) -> Vec<OsString> {
    values.iter().map(OsString::from).collect()
}

#[test]
fn advisory_and_required_update_policy_follow_the_typescript_invocation_gates() {
    let tty = (true, true, true);
    for (argv, envs, terminal, expected) in [
        (vec!["pkg", "info"], vec![], tty, Check::Advisory),
        (vec!["pkg", "info", "--json"], vec![], tty, Check::Required),
        (
            vec!["pkg", "info"],
            vec![],
            (true, true, false),
            Check::Required,
        ),
        (vec!["pkg", "info"], vec![("CI", "1")], tty, Check::Required),
        (
            vec!["pkg", "info"],
            vec![("GITHITS_DISABLE_UPDATE_CHECK", "0")],
            tty,
            Check::Required,
        ),
        (vec!["mcp", "start"], vec![], tty, Check::Required),
        (
            vec!["--no-color", "mcp"],
            vec![],
            (false, true, true),
            Check::Required,
        ),
        (vec!["mcp"], vec![], tty, Check::Advisory),
        (vec!["pkg", "--help"], vec![], tty, Check::Disabled),
        (vec!["--version"], vec![], tty, Check::Disabled),
        (
            vec!["pkg", "info"],
            vec![("npm_lifecycle_event", "npx")],
            tty,
            Check::Disabled,
        ),
        (
            vec!["pkg", "info"],
            vec![("npm_command", "exec"), ("npm_config_user_agent", "bun/1")],
            tty,
            Check::Disabled,
        ),
    ] {
        let read = |key: &str| {
            envs.iter()
                .find(|(name, _)| *name == key)
                .map(|(_, value)| (*value).to_owned())
        };
        assert!(
            policy(&args(&argv), read, terminal) == expected,
            "{argv:?}, {envs:?}"
        );
    }
}

#[test]
fn typescript_cache_fields_keep_independent_freshness_and_notice_formats() {
    let cache = Cache::decode(&json!({
        "checkedAt": "2026-04-28T12:00:00.000Z",
        "latestVersion": "0.3.0",
        "currentVersionStatus": {
            "version": "0.2.0", "checkedAt": "2026-04-28T13:00:00.000Z",
            "deprecatedReason": "  Replaced\u{1b} by\n the next version  "
        }
    }));
    let now = OffsetDateTime::parse("2026-04-29T12:00:00Z", &Rfc3339).unwrap();
    assert!(stale(cache.checked_at.as_deref(), now));
    assert!(!stale(
        cache
            .current_version_status
            .as_ref()
            .map(|value| value.checked_at.as_str()),
        now
    ));
    assert_eq!(
        cache.advisory_notice("0.2.0").unwrap(),
        "Update available: githits 0.2.0 -> 0.3.0\nRun: npm i -g githits@latest"
    );
    let update = update_command("npm/1", "/bin/pnpm");
    let notice = cache.required_notice("0.2.0", update, true).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&notice).unwrap(),
        json!({
            "error": "Update required: Replaced by the next version",
            "code": "UPDATE_REQUIRED", "retryable": false,
            "details": {
                "currentVersion": "0.2.0", "latestKnownVersion": "0.3.0",
                "updateCommand": "pnpm add -g githits@latest", "reason": "Replaced by the next version"
            }
        })
    );
    assert!(cache.required_notice("0.3.0", update, false).is_none());
    assert!(cache.advisory_notice("0.3.0+build.8").is_none());
    let partial = Cache::decode(&json!({
        "checkedAt": {}, "latestVersion": "0.3.0",
        "currentVersionStatus": {"version":"0.2.0","checkedAt":"2026-04-28T13:00:00Z","deprecatedReason":"Blocked"}
    }));
    assert!(partial.latest_version.is_none());
    assert!(partial.required_notice("0.2.0", update, false).is_some());
}

#[tokio::test]
async fn registry_refresh_updates_the_shared_cache_and_keeps_stale_latest_on_failure() {
    verify_registry_refresh(true).await;
}

#[tokio::test]
async fn required_only_refresh_skips_latest_lookup_and_advisory_output() {
    verify_registry_refresh(false).await;
}

async fn verify_registry_refresh(advisory: bool) {
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    let fixture = TcpListener::bind("127.0.0.1:0").unwrap();
    let registry = Url::parse(&format!("http://{}", fixture.local_addr().unwrap())).unwrap();
    let server_listener = fixture.try_clone().unwrap();
    let server = std::thread::spawn(move || {
        for (path, status, payload) in [
            ("/githits/0.2.0", "200 OK", r#"{"name":"githits"}"#),
            ("/-/package/githits/dist-tags", "503 Unavailable", "{}"),
        ]
        .into_iter()
        .take(if advisory { 2 } else { 1 })
        {
            let (mut socket, _) = server_listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&mut socket);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with(&format!("GET {path} ")));
            while line != "\r\n" {
                line.clear();
                assert_ne!(reader.read_line(&mut line).unwrap(), 0);
            }
            write!(socket, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}", payload.len()).unwrap();
        }
    });

    let config = tempfile::tempdir().unwrap();
    let path = config.path().join("githits/update-check.json");
    let cached = Cache::decode(&json!({
        "checkedAt": "2026-01-01T10:00:00.000Z",
        "latestVersion": "0.3.0",
        "currentVersionStatus": {
            "version": "0.2.0", "checkedAt": "2026-01-01T10:00:00.000Z", "deprecatedReason": "Old notice"
        }
    }));
    cached.save(&path).unwrap();
    let (checked, _) = oneshot::channel();
    let notice = refresh(cached, &path, &registry, "0.2.0", advisory, checked, || {
        Client::builder()
            .no_proxy()
            .timeout(REQUEST_TIMEOUT)
            .build()
            .ok()
    })
    .await;
    assert_eq!(
        notice.as_deref(),
        advisory
            .then_some("Update available: githits 0.2.0 -> 0.3.0\nRun: npm i -g githits@latest")
    );
    let written = Cache::load(&path);
    assert_eq!(written.latest_version.as_deref(), Some("0.3.0"));
    assert!(written.required_notice("0.2.0", NPM_UPDATE, true).is_none());
    server.join().unwrap();
    fixture.set_nonblocking(true).unwrap();
    assert!(matches!(fixture.accept(), Err(error) if error.kind() == io::ErrorKind::WouldBlock));
}

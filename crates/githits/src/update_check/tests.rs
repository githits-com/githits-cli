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

const NOW: OffsetDateTime = time::macros::datetime!(2026-04-28 12:00:00 UTC);
const INSTALLED: &str = "/githits/0.2.0";
const DIST_TAGS: &str = "/-/package/githits/dist-tags";
type Response = Option<(&'static str, &'static str)>;
const SUPPORTED: Response = Some(("200 OK", "{}"));
const NEW_LATEST: Response = Some(("200 OK", r#"{"latest":"0.4.0"}"#));

fn cache_at(checked_at: OffsetDateTime, latest: &str) -> Cache {
    let checked_at = timestamp(checked_at);
    Cache {
        checked_at: Some(checked_at.clone()),
        latest_version: Some(latest.into()),
        current_version_status: Some(InstalledRelease {
            version: "0.2.0".into(),
            checked_at,
            deprecated_reason: None,
        }),
    }
}

fn notice(latest: &str) -> String {
    format!("Update available: githits 0.2.0 -> {latest}\nRun: {NPM_UPDATE}")
}

#[tokio::test]
async fn fresh_install_records_both_registry_responses_and_prints_a_notice() {
    let (written, advisory) = verify_registry_refresh(
        Cache::default(),
        true,
        vec![(INSTALLED, SUPPORTED), (DIST_TAGS, NEW_LATEST)],
    )
    .await;
    assert_eq!(written, cache_at(NOW, "0.4.0"));
    assert_eq!(advisory, Some(notice("0.4.0")));
}

#[tokio::test]
async fn fresh_cache_is_reused_and_either_record_can_expire_independently() {
    let cached = cache_at(NOW - time::Duration::minutes(30), "0.3.0");
    let (written, advisory) = verify_registry_refresh(cached.clone(), true, vec![]).await;
    assert_eq!(written, cached);
    assert_eq!(advisory, Some(notice("0.3.0")));

    let mut stale_latest = cached.clone();
    stale_latest.checked_at = Some(timestamp(NOW - CHECK_INTERVAL));
    let (written, advisory) =
        verify_registry_refresh(stale_latest, true, vec![(DIST_TAGS, NEW_LATEST)]).await;
    assert_eq!(written.checked_at, Some(timestamp(NOW)));
    assert_eq!(
        written.current_version_status,
        cached.current_version_status
    );
    assert_eq!(advisory, Some(notice("0.4.0")));

    let mut stale_installed = cached.clone();
    stale_installed
        .current_version_status
        .as_mut()
        .unwrap()
        .checked_at = timestamp(NOW - CHECK_INTERVAL);
    let (written, advisory) =
        verify_registry_refresh(stale_installed, true, vec![(INSTALLED, SUPPORTED)]).await;
    assert_eq!(written.checked_at, cached.checked_at);
    assert_eq!(
        written.current_version_status,
        cache_at(NOW, "0.3.0").current_version_status
    );
    assert_eq!(advisory, Some(notice("0.3.0")));
}

#[tokio::test]
async fn stale_cache_refreshes_both_records_and_offline_keeps_timestamps_and_notice() {
    let cached = cache_at(NOW - CHECK_INTERVAL, "0.3.0");
    let (written, advisory) = verify_registry_refresh(
        cached.clone(),
        true,
        vec![(INSTALLED, SUPPORTED), (DIST_TAGS, NEW_LATEST)],
    )
    .await;
    assert_eq!(written, cache_at(NOW, "0.4.0"));
    assert_eq!(advisory, Some(notice("0.4.0")));

    let (written, advisory) = verify_registry_refresh(
        cached.clone(),
        true,
        vec![(INSTALLED, None), (DIST_TAGS, None)],
    )
    .await;
    assert_eq!(written, cached);
    assert_eq!(advisory, Some(notice("0.3.0")));

    let (written, advisory) = verify_registry_refresh(
        cached.clone(),
        true,
        vec![
            (INSTALLED, SUPPORTED),
            (DIST_TAGS, Some(("503 Unavailable", "{}"))),
        ],
    )
    .await;
    assert_eq!(written.checked_at, cached.checked_at);
    assert_eq!(
        written.current_version_status,
        cache_at(NOW, "0.3.0").current_version_status
    );
    assert_eq!(advisory, Some(notice("0.3.0")));

    let (written, advisory) = verify_registry_refresh(
        Cache::default(),
        true,
        vec![(INSTALLED, None), (DIST_TAGS, None)],
    )
    .await;
    assert_eq!(written, Cache::default());
    assert!(advisory.is_none());
}

#[tokio::test]
async fn required_only_refresh_records_deprecation_without_fetching_latest() {
    let cached = cache_at(NOW - CHECK_INTERVAL, "0.3.0");
    assert!(cached.required_notice("0.2.0", NPM_UPDATE, true).is_none());
    let (written, advisory) = verify_registry_refresh(
        cached.clone(),
        false,
        vec![(
            INSTALLED,
            Some(("200 OK", r#"{"deprecated":"Fixture deprecation"}"#)),
        )],
    )
    .await;
    assert_eq!(written.checked_at, cached.checked_at);
    assert_eq!(written.latest_version, cached.latest_version);
    assert!(written.required_notice("0.2.0", NPM_UPDATE, true).is_some());
    assert!(advisory.is_none());

    let mut stale = written;
    stale.current_version_status.as_mut().unwrap().checked_at = timestamp(NOW - CHECK_INTERVAL);
    let (written, _) = verify_registry_refresh(stale.clone(), false, vec![(INSTALLED, None)]).await;
    assert_eq!(written, stale);
    let (written, _) = verify_registry_refresh(stale, false, vec![(INSTALLED, SUPPORTED)]).await;
    assert!(written.required_notice("0.2.0", NPM_UPDATE, true).is_none());
}

#[tokio::test]
async fn compiled_version_replaces_a_different_deprecated_installation() {
    let mut previous = cache_at(NOW, "999.0.0");
    previous
        .current_version_status
        .as_mut()
        .unwrap()
        .deprecated_reason = Some("old release".into());
    previous.checked_at = None;
    assert!(
        previous
            .required_notice(CURRENT_VERSION, NPM_UPDATE, true)
            .is_none()
    );
    let (written, _) = verify_refresh_for(
        CURRENT_VERSION,
        previous,
        true,
        vec![
            (
                concat!("/githits/", env!("CARGO_PKG_VERSION")),
                Some(("200 OK", r#"{"deprecated":"current release"}"#)),
            ),
            (DIST_TAGS, NEW_LATEST),
        ],
    )
    .await;
    assert_eq!(written.latest_version.as_deref(), Some("0.4.0"));
    assert_eq!(
        written.current_version_status.as_ref().unwrap().version,
        CURRENT_VERSION
    );
    let error = written
        .required_notice(CURRENT_VERSION, NPM_UPDATE, true)
        .unwrap();
    let error: Value = serde_json::from_str(&error).unwrap();
    assert_eq!(error["code"], "UPDATE_REQUIRED");
    assert_eq!(error["details"]["reason"], "current release");
}

async fn verify_registry_refresh(
    cached: Cache,
    advisory: bool,
    responses: Vec<(&'static str, Response)>,
) -> (Cache, Option<String>) {
    verify_refresh_for("0.2.0", cached, advisory, responses).await
}

async fn verify_refresh_for(
    current: &str,
    cached: Cache,
    advisory: bool,
    responses: Vec<(&'static str, Response)>,
) -> (Cache, Option<String>) {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let registry = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let server = async {
        for (path, payload) in responses {
            let (socket, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(socket);
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            assert!(line.starts_with(&format!("GET {path} ")));
            while line != "\r\n" {
                line.clear();
                assert_ne!(reader.read_line(&mut line).await.unwrap(), 0);
            }
            if let Some((status, payload)) = payload {
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
                    payload.len()
                );
                reader
                    .get_mut()
                    .write_all(response.as_bytes())
                    .await
                    .unwrap();
            }
        }
    };

    let config = tempfile::tempdir().unwrap();
    let path = config.path().join("githits/update-check.json");
    if cached != Cache::default() {
        cached.save(&path).unwrap();
    }
    let (checked, _) = oneshot::channel();
    let notice = refresh(
        Cache::load(&path),
        &path,
        &registry,
        current,
        advisory.then_some(checked),
        || {
            Client::builder()
                .no_proxy()
                .timeout(REQUEST_TIMEOUT)
                .build()
                .ok()
        },
        || NOW,
    );
    // At most two sequential HTTP requests plus the server completion budget.
    let (notice, ()) = timeout(REQUEST_TIMEOUT * 3, async { tokio::join!(notice, server) })
        .await
        .expect("registry refresh and expected requests did not complete");

    // Check the same nonblocking socket for extra requests. A synchronous
    // accept cannot be interrupted by a timeout on the runtime thread.
    let fixture = listener.into_std().unwrap();
    let (send, received) = oneshot::channel();
    std::thread::spawn(move || {
        let _ = send.send(fixture.accept());
    });
    let extra = timeout(REQUEST_TIMEOUT, received)
        .await
        .expect("nonblocking registry probe stalled")
        .unwrap();
    assert_eq!(extra.unwrap_err().kind(), io::ErrorKind::WouldBlock);
    (Cache::load(&path), notice)
}

#[tokio::test(start_paused = true)]
async fn advisory_flush_waits_for_the_installed_record_then_prints_the_notice() {
    let (installed, ready) = oneshot::channel();
    let started = tokio::time::Instant::now();
    let pending = tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(40)).await;
        installed.send(()).unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;
        Some(notice("0.3.0"))
    });
    assert_eq!(flush(Some(ready), pending).await, Some(notice("0.3.0")));
    assert_eq!(started.elapsed(), Duration::from_millis(80));
}

#[tokio::test(start_paused = true)]
async fn flush_cancels_pending_work_at_the_invocations_budget() {
    for advisory in [false, true] {
        let started = tokio::time::Instant::now();
        let (installed, ready) = oneshot::channel::<()>();
        let (finished, observed) = oneshot::channel::<()>();
        let pending = tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(200)).await;
            let _ = installed.send(());
            let _ = finished.send(());
            Some(notice("0.3.0"))
        });
        assert!(flush(advisory.then_some(ready), pending).await.is_none());
        assert_eq!(
            started.elapsed(),
            if advisory {
                FLUSH_TIMEOUT * 2
            } else {
                FLUSH_TIMEOUT
            }
        );
        assert!(observed.await.is_err());
    }
}

use super::oauth::{self, Rejection};
use super::storage::{LocalAuth, LockedAuth};
use super::{
    KEYCHAIN_WAIT_NOTICE, StorageMode, StoredToken, expired_credential, format_timestamp,
    oauth_failure,
};
use crate::Failure;
use githits_tools::BearerToken;
use std::sync::Arc;
use std::time::Instant;
use time::OffsetDateTime;
use tokio::sync::{Mutex, MutexGuard, watch};

/// Terminal setup reports a failed save together with its other setup steps.
/// Ordinary requests must warn even if the caller stops awaiting the exchange.
#[derive(Clone, Copy)]
pub(super) enum SaveWarning {
    Immediate,
    InSetupSummary,
}

pub(super) enum RefreshWhen {
    Proactive(Instant),
    Unusable,
    Rejected(BearerToken, Instant),
}

impl RefreshWhen {
    fn needed(&self, tokens: &StoredToken, now: OffsetDateTime) -> bool {
        match self {
            Self::Proactive(_) => proactive_due(tokens, now),
            Self::Unusable => !matches!(usable_bearer_at(tokens, now), Ok(Some(_))),
            Self::Rejected(rejected, _) => {
                tokens.is_expired(now)
                    || BearerToken::new(&tokens.access_token).is_ok_and(|token| token == *rejected)
            }
        }
    }
}

pub(super) fn proactive_due(tokens: &StoredToken, now: OffsetDateTime) -> bool {
    if tokens.is_expired(now) {
        return true;
    }
    let Some((created, expires)) = tokens.created().zip(tokens.expiry()) else {
        return false;
    };
    let lifetime = expires - created;
    lifetime.is_positive() && now >= created + lifetime * 0.9_f64
}

/// The session after a refresh attempt.
#[derive(Clone)]
pub(super) struct Refreshed {
    pub(super) tokens: StoredToken,
    /// An error identifies the store that failed to save the new tokens.
    /// Only this process can use them.
    pub(super) save: Result<(), StorageMode>,
}

impl Refreshed {
    pub(super) fn terms_refresh_status(&self) -> Option<Result<(), StorageMode>> {
        if self.save.is_err() {
            return Some(self.save);
        }
        usable_bearer(&self.tokens).ok().flatten().map(|_| Ok(()))
    }

    fn stored(tokens: StoredToken) -> Option<Self> {
        Some(Self {
            tokens,
            save: Ok(()),
        })
    }
}

// A command and all calls in one stdio host use the same sign-in namespace.
// The file lock protects other processes. This guard stays with the exchange
// through settlement, even when the caller drops its future.
static ROTATION: Mutex<Option<Completed>> = Mutex::const_new(None);

// Only the keychain watcher can tell whether a save needs user input.
// Forward that notice to other tools waiting for this same rotation, even
// when the initiating request has already closed its notification channel.
static WAITING: std::sync::LazyLock<watch::Sender<bool>> =
    std::sync::LazyLock::new(|| watch::channel(false).0);

async fn join_rotation() -> MutexGuard<'static, Option<Completed>> {
    let Some(notice) = KEYCHAIN_WAIT_NOTICE.try_with(Clone::clone).ok().flatten() else {
        return ROTATION.lock().await;
    };
    let mut waiting = WAITING.subscribe();
    let lock = ROTATION.lock();
    tokio::pin!(lock);
    tokio::select! {
        biased;
        guard = &mut lock => return guard,
        _ = waiting.wait_for(|active| *active) => notice.waiting(),
    }
    lock.await
}

type Outcome = Result<Option<Refreshed>, Failure>;

struct Completed {
    scope: String,
    mode: StorageMode,
    previous: StoredToken,
    rejected: bool,
    finished: Instant,
    outcome: Outcome,
}

impl Completed {
    fn matches(&self, store: &LocalAuth, loaded: &StoredToken) -> bool {
        self.scope == store.scope
            && self.mode == store.mode
            && self.previous.refresh_token == loaded.refresh_token
            && self.previous.access_token == loaded.access_token
    }

    fn unsaved(&self) -> Option<&Refreshed> {
        self.outcome
            .as_ref()
            .ok()?
            .as_ref()
            .filter(|fresh| fresh.save.is_err())
    }
}

pub(crate) async fn finish_rotation() {
    let rotation = ROTATION.lock().await;
    // Interrupted setup cannot display its usual summary.
    if crate::interrupt::interrupted()
        && let Some(last) = rotation.as_ref()
        && last.unsaved().is_some()
    {
        report_unsaved(last.mode);
    }
}

pub(super) async fn refresh(
    store: Arc<LocalAuth>,
    when: RefreshWhen,
    warning: SaveWarning,
) -> Result<Option<Refreshed>, Failure> {
    let outcome = rotate(store, when, warning).await?;
    if let Some(Refreshed {
        save: Err(mode), ..
    }) = &outcome
    {
        emit_unsaved_warning(*mode);
    }
    Ok(outcome)
}

async fn rotate(store: Arc<LocalAuth>, when: RefreshWhen, warning: SaveWarning) -> Outcome {
    // Queue local waiters here rather than blocking a thread per waiter
    // on the cross-process lock while the first exchange is in progress.
    let mut rotation = join_rotation().await;
    let scope = store.scope.clone();
    let mode = store.mode;
    let writer = store.clone();
    let (transaction, before) = blocking(move || {
        let transaction = writer.acquire()?;
        let tokens = transaction.tokens()?;
        Ok((transaction, tokens))
    })
    .await?;
    let Some(before) = before else {
        return Ok(None);
    };
    if let Some(last) = rotation
        .as_ref()
        .filter(|last| last.matches(&store, &before))
    {
        // Never present a spent credential again, even for later stdio calls.
        if let Some(fresh) = last.unsaved() {
            if let RefreshWhen::Rejected(rejected, _) = &when
                && usable_bearer(&fresh.tokens)?.as_ref() == Some(rejected)
            {
                return Ok(None);
            }
            return last.outcome.clone();
        }
        // Compare with credential acquisition, not the arrival of the 401.
        // Another parallel request can have finished refreshing in between.
        if let RefreshWhen::Proactive(start) | RefreshWhen::Rejected(_, start) = &when
            && *start <= last.finished
        {
            return last.outcome.clone();
        }
    }
    if !when.needed(&before, OffsetDateTime::now_utc()) {
        return Ok(Refreshed::stored(before));
    }
    let refresh_token = before
        .refresh_token
        .clone()
        .ok_or_else(|| oauth_failure("Stored GitHits credentials are missing a refresh token."))?;
    let (transaction, client) = blocking(move || {
        let client = transaction.client()?;
        Ok((transaction, client))
    })
    .await?;
    let client = client.filter(super::ClientRegistration::is_complete).ok_or_else(|| {
        Failure {
            details: Some(serde_json::json!({
                "authSource": "local",
                "action": format!("{}Sign in again:\n  githits login --force", crate::auth_environment_reminder(&scope))
            })),
            ..Failure::new("AUTH_REQUIRED",
                "GitHits could not refresh your sign-in because saved sign-in details are missing or unreadable.",
                false)
        }
    })?;
    super::is_development()?;

    // Discovery is an ordinary cancellable GET. Only the POST can consume
    // the credential, so a dropped caller must not start it after discovery.
    let request = oauth::prepare_refresh(&scope, &client, &refresh_token).await;
    // Once the exchange begins it may consume the refresh token. Complete
    // reconciliation even if an individual MCP request stops waiting.
    let notice = KEYCHAIN_WAIT_NOTICE.try_with(Clone::clone).ok().flatten();
    let notice = notice.map(|owner| {
        super::WaitNotice::new(move |event| {
            if matches!(event, super::CredentialNotice::Waiting) {
                WAITING.send_replace(true);
                owner.waiting();
            }
        })
    });
    let sending = request.is_ok();
    tokio::spawn(KEYCHAIN_WAIT_NOTICE.scope(notice, async move {
        let exchange = async move {
            let response = match request {
                Ok(request) => oauth::refresh(request).await,
                Err(error) => Err(error),
            };
            let previous = before.clone();
            let outcome = blocking(move || settle(transaction, before, response, warning)).await;
            WAITING.send_replace(false);
            *rotation = Some(Completed {
                scope,
                mode,
                previous,
                rejected: matches!(when, RefreshWhen::Rejected(..)),
                finished: Instant::now(),
                outcome: outcome.clone(),
            });
            outcome
        };
        if sending {
            crate::interrupt::protect(exchange).await
        } else {
            exchange.await
        }
    }))
    .await
    .map_err(|_| {
        Failure::new(
            "UNKNOWN",
            "GitHits credential refresh did not complete.",
            false,
        )
    })?
}

fn settle(
    transaction: LockedAuth,
    before: StoredToken,
    response: Result<oauth::RefreshedToken, oauth::RefreshError>,
    warning: SaveWarning,
) -> Result<Option<Refreshed>, Failure> {
    let error = match response {
        Ok(response) => {
            let now = OffsetDateTime::now_utc();
            let expiry = now
                .checked_add(response.lifetime)
                .and_then(format_timestamp)
                .ok_or_else(oauth::incomplete_response)?;
            let tokens = StoredToken {
                access_token: response.access,
                refresh_token: response.refresh.or(before.refresh_token),
                expires_at: Some(expiry),
                created_at: format_timestamp(now),
            };
            // The exchange consumed the previous refresh token, so these tokens
            // are the only usable credential. Save them without reading the
            // store again: every supported writer waits for the lock held
            // here, and a failed or timed-out read must not discard them.
            let save = transaction.save_tokens(&tokens).map_err(|_| {
                let mode = transaction.mode();
                if matches!(warning, SaveWarning::Immediate) {
                    report_unsaved(mode);
                }
                mode
            });
            // Also after a failed save: the access token is valid, so this
            // request completes. The save is not retried later, because a
            // delayed write could overwrite a newer sign-in.
            return Ok(Some(Refreshed { tokens, save }));
        }
        Err(error) => error,
    };
    let Some(current) = transaction.tokens()? else {
        return Ok(None);
    };
    if current != before {
        return Ok(Refreshed::stored(current));
    }
    match error {
        oauth::RefreshError::Rejected(rejection) => {
            transaction.clear_terminal(rejection == Rejection::InvalidClient)?;
            Ok(None)
        }
        oauth::RefreshError::Failed(error) => Err(error),
    }
}

/// The stored record still holds the refresh token the exchange consumed, so
/// the stored sign-in is lost. Says so once per process.
fn report_unsaved(mode: StorageMode) {
    static REPORTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if !REPORTED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        super::keychain::read::report_unsaved_sign_in(mode.save_failure(), true);
    }
}

// Deliver MCP logging through a still-live waiter. The initiating call may
// have closed its notification channel before the exchange settled.
pub(super) fn emit_unsaved_warning(mode: StorageMode) {
    super::keychain::read::report_unsaved_sign_in(mode.save_failure(), false);
}

// A keychain save may wait for user input past the new token's expiry.
pub(super) fn usable_bearer(tokens: &StoredToken) -> Result<Option<BearerToken>, Failure> {
    usable_bearer_at(tokens, OffsetDateTime::now_utc())
}

fn usable_bearer_at(
    tokens: &StoredToken,
    now: OffsetDateTime,
) -> Result<Option<BearerToken>, Failure> {
    if tokens.is_expired(now) {
        return Ok(None);
    }
    BearerToken::new(&tokens.access_token)
        .map(Some)
        .map_err(|_| super::missing_credential())
}

pub(super) async fn resolve(store: Arc<LocalAuth>) -> Result<Option<super::Credential>, Failure> {
    let Some((tokens, refresh)) = resolve_session(store.clone(), SaveWarning::Immediate).await?
    else {
        return Ok(None);
    };
    Ok(Some(super::Credential {
        bearer: usable_bearer(&tokens)?.ok_or_else(|| {
            if matches!(refresh, super::RefreshSource::Unsaved(_)) {
                Failure {
                    details: Some(serde_json::json!({"authSource": "local", "action": format!("{}Once credential storage is writable, sign in again:\n  githits login --force",crate::auth_environment_reminder(&store.scope))})),
                    ..Failure::new("REAUTH_REQUIRED", "GitHits could not save your refreshed sign-in and it has expired.", false)
                }
            } else {
                expired_credential()
            }
        })?,
        refresh,
    }))
}

/// Keep the outcome of saving a refresh available to status checks before
/// requests require a bearer that is still usable.
pub(super) async fn resolve_session(
    store: Arc<LocalAuth>,
    warning: SaveWarning,
) -> Result<Option<(StoredToken, super::RefreshSource)>, Failure> {
    use super::RefreshSource;
    let started = Instant::now();
    // A keychain save can outlast the file lock timeout. Join the local
    // exchange first, then check for an intervening sign-in or logout.
    drop(join_rotation().await);
    let reader = store.clone();
    let Some(loaded) = blocking(move || reader.load_tokens()).await? else {
        return Ok(None);
    };
    if let Some(last) = join_rotation()
        .await
        .as_ref()
        .filter(|last| last.matches(&store, &loaded))
    {
        if let Some(fresh) = last.unsaved() {
            emit_unsaved_warning(store.mode);
            return Ok(Some((
                fresh.tokens.clone(),
                RefreshSource::Unsaved(store.mode),
            )));
        }
        // A forced exchange can finish between the storage read and this
        // check. Use its result even when the old bearer looks unexpired.
        if last.rejected && started <= last.finished {
            return Ok(last
                .outcome
                .clone()?
                .map(|fresh| (fresh.tokens, RefreshSource::Local(store, Instant::now()))));
        }
    }
    let (tokens, source) = if proactive_due(&loaded, OffsetDateTime::now_utc()) {
        match refresh(store.clone(), RefreshWhen::Proactive(started), warning).await {
            Ok(Some(Refreshed {
                tokens,
                save: Err(mode),
            })) => (tokens, RefreshSource::Unsaved(mode)),
            Ok(Some(fresh)) => (fresh.tokens, RefreshSource::Local(store, Instant::now())),
            Ok(None) => return Ok(None),
            Err(error) if loaded.is_expired(OffsetDateTime::now_utc()) => return Err(error),
            // Try the valid bearer, but don't repeat a throttled exchange if
            // this same request is rejected.
            Err(error) if error.code == "RATE_LIMITED" => (loaded, RefreshSource::Throttled(error)),
            Err(error)
                if matches!(
                    error.code,
                    "NETWORK" | "TIMEOUT" | "PROTOCOL_ERROR" | "BACKEND_ERROR"
                ) =>
            {
                (loaded, RefreshSource::Local(store, Instant::now()))
            }
            Err(error) => return Err(error),
        }
    } else {
        (loaded, RefreshSource::Local(store, started))
    };
    Ok(Some((tokens, source)))
}

pub(super) async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, Failure> + Send + 'static,
) -> Result<T, Failure> {
    let notice = KEYCHAIN_WAIT_NOTICE.try_with(Clone::clone).ok().flatten();
    tokio::task::spawn_blocking(move || KEYCHAIN_WAIT_NOTICE.sync_scope(notice, task))
        .await
        .map_err(|_| Failure::new("UNKNOWN", "Could not read the GitHits credential.", false))?
}

#[cfg(test)]
mod tests {
    use super::super::storage::tests::{session_fixture, session_fixture_with_keychain_faults};
    use super::*;

    fn renewed() -> Result<oauth::RefreshedToken, oauth::RefreshError> {
        Ok(oauth::RefreshedToken {
            access: "fake-renewed-access".into(),
            refresh: Some("fake-renewed-refresh".into()),
            lifetime: time::Duration::hours(1),
        })
    }

    #[test]
    fn refresh_is_due_at_the_exact_instant_the_bearer_stops_being_usable() {
        let (_home, store) = session_fixture();
        let mut tokens = store.load_tokens().unwrap().unwrap();
        let expiry = OffsetDateTime::UNIX_EPOCH;
        tokens.expires_at = format_timestamp(expiry);
        let before = expiry - time::Duration::NANOSECOND;
        assert!(usable_bearer_at(&tokens, before).unwrap().is_some());
        assert!(!RefreshWhen::Unusable.needed(&tokens, before));
        assert!(usable_bearer_at(&tokens, expiry).unwrap().is_none());
        assert!(RefreshWhen::Unusable.needed(&tokens, expiry));
    }

    #[test]
    fn expired_after_save_is_not_a_usable_bearer() {
        let (_home, store) = session_fixture();
        let transaction = store.acquire().unwrap();
        let before = transaction.tokens().unwrap().unwrap();
        let mut response = renewed().ok().unwrap();
        response.lifetime = time::Duration::ZERO;
        let fresh = settle(transaction, before, Ok(response), SaveWarning::Immediate)
            .unwrap()
            .unwrap();
        assert!(fresh.save.is_ok());
        assert!(usable_bearer(&fresh.tokens).unwrap().is_none());
        assert_eq!(fresh.terms_refresh_status(), None);
    }

    #[test]
    fn successful_exchange_saves_the_rotated_token_when_the_store_cannot_be_read() {
        let (_home, store, faults) = session_fixture_with_keychain_faults();
        let transaction = store.clone().acquire().unwrap();
        let before = transaction.tokens().unwrap().unwrap();
        faults.stall_reads(true);

        let fresh = settle(transaction, before, renewed(), SaveWarning::Immediate)
            .unwrap()
            .unwrap();

        assert!(fresh.save.is_ok());
        let saved = fresh.tokens;
        assert_eq!(saved.refresh_token.as_deref(), Some("fake-renewed-refresh"));
        faults.stall_reads(false);
        assert!(store.load_tokens().unwrap() == Some(saved));
    }

    #[tokio::test]
    async fn another_tool_sees_a_pending_keychain_prompt() {
        let owner = ROTATION.lock().await;
        WAITING.send_replace(true);
        let (send, received) = tokio::sync::oneshot::channel();
        let send = std::sync::Mutex::new(Some(send));
        let notice = super::super::WaitNotice::new(move |_| {
            send.lock().unwrap().take().unwrap().send(()).unwrap();
        });
        let waiter = KEYCHAIN_WAIT_NOTICE.scope(Some(notice), join_rotation());
        tokio::pin!(waiter);
        tokio::select! {
            _ = &mut waiter => panic!("rotation has not finished"),
            result = received => result.unwrap(),
        }
        WAITING.send_replace(false);
        drop(owner);
        drop(waiter.await);
    }

    #[test]
    fn successful_exchange_returns_the_new_tokens_and_reports_a_failed_save() {
        let (_home, store, faults) = session_fixture_with_keychain_faults();
        let transaction = store.clone().acquire().unwrap();
        let before = transaction.tokens().unwrap().unwrap();
        faults.refuse_writes();
        let (reported, reports) = std::sync::mpsc::channel();
        let notice = super::super::WaitNotice::new(move |notice| {
            let super::super::CredentialNotice::Warning(message) = notice else {
                panic!("unexpected keychain wait");
            };
            reported.send(message.to_owned()).unwrap();
        });

        let fresh = KEYCHAIN_WAIT_NOTICE
            .sync_scope(Some(notice), || {
                let result = settle(
                    transaction,
                    before.clone(),
                    renewed(),
                    SaveWarning::Immediate,
                );
                emit_unsaved_warning(StorageMode::Keychain);
                result
            })
            .unwrap()
            .unwrap();

        assert_eq!(fresh.save, Err(StorageMode::Keychain));
        assert_eq!(fresh.tokens.access_token, "fake-renewed-access");
        let report = reports.try_recv().unwrap();
        assert!(reports.try_recv().is_err());
        assert_eq!(
            report,
            "Could not save your refreshed GitHits sign-in: the system keychain is unavailable. This session continues. Once credential storage is writable, sign in again:\n  githits login --force"
        );
        assert!(store.load_tokens().unwrap() == Some(before));
    }

    #[test]
    fn setup_returns_the_storage_warning_for_its_summary() {
        let (_home, store, faults) = session_fixture_with_keychain_faults();
        let transaction = store.clone().acquire().unwrap();
        let before = transaction.tokens().unwrap().unwrap();
        faults.refuse_writes();
        let notice = super::super::WaitNotice::new(|_| panic!("duplicate storage warning"));
        let refreshed = KEYCHAIN_WAIT_NOTICE
            .sync_scope(Some(notice), || {
                settle(transaction, before, renewed(), SaveWarning::InSetupSummary)
            })
            .unwrap()
            .unwrap();
        assert_eq!(refreshed.save, Err(StorageMode::Keychain));
    }

    #[test]
    fn logout_waits_for_a_refresh_in_flight_and_then_wins() {
        use std::{sync::mpsc, time::Duration};

        let (_home, store) = session_fixture();
        let transaction = store.clone().acquire().unwrap();
        let before = transaction.tokens().unwrap().unwrap();
        let (done, logged_out) = mpsc::channel();
        let other = store.clone();
        let logout = std::thread::spawn(move || {
            other.acquire().unwrap().logout().result.unwrap();
            done.send(()).unwrap();
        });
        assert!(matches!(
            logged_out.recv_timeout(Duration::from_millis(100)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));

        assert!(
            settle(transaction, before, renewed(), SaveWarning::Immediate)
                .unwrap()
                .is_some()
        );
        logout.join().unwrap();

        assert!(store.load_tokens().unwrap().is_none());
    }

    #[test]
    fn failed_exchange_keeps_a_session_replaced_or_removed_meanwhile() {
        for replaced in [true, false] {
            let (_home, store) = session_fixture();
            let transaction = store.clone().acquire().unwrap();
            let before = transaction.tokens().unwrap().unwrap();
            if replaced {
                transaction
                    .save_tokens(&StoredToken {
                        access_token: "fake-other-access".into(),
                        ..before.clone()
                    })
                    .unwrap();
            } else {
                transaction.logout().result.unwrap();
            }

            let result = settle(
                transaction,
                before,
                Err(oauth::RefreshError::Rejected(
                    Rejection::InvalidRefreshToken,
                )),
                SaveWarning::Immediate,
            )
            .unwrap();

            let result = result.map(|current| {
                assert!(current.save.is_ok());
                current.tokens
            });
            assert_eq!(
                result.as_ref().map(|value| value.access_token.as_str()),
                replaced.then_some("fake-other-access")
            );
            assert!(store.load_tokens().unwrap() == result);
        }
    }
}

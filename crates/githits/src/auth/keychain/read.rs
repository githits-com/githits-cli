use super::{Error, read_timeout};
use std::io::{self, IsTerminal};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::{Instant, timeout_at};

pub(crate) enum CredentialNotice<'a> {
    Waiting,
    Warning(&'a str),
}

#[derive(Clone)]
pub(crate) struct WaitNotice(Arc<dyn Fn(CredentialNotice<'_>) + Send + Sync>);

impl WaitNotice {
    pub(in crate::auth) fn waiting(&self) {
        (self.0)(CredentialNotice::Waiting);
    }

    pub(crate) fn new(notify: impl Fn(CredentialNotice<'_>) + Send + Sync + 'static) -> Self {
        Self(Arc::new(notify))
    }
}

/// Tells the user something they must know about their stored sign-in: on
/// stderr, and to the MCP client when a request is running.
pub(in crate::auth) fn report_unsaved_sign_in(reason: &str, stderr: bool) {
    use std::io::Write;
    let notice = KEYCHAIN_WAIT_NOTICE.try_with(Clone::clone).ok().flatten();
    let continuation = if crate::interrupt::interrupted() {
        ""
    } else if notice.is_some() {
        " This session continues."
    } else {
        " This command continues."
    };
    let intro = format!(
        "Could not save your refreshed GitHits sign-in: {reason}.{continuation} Once credential storage is writable, sign in again:"
    );
    let command = "  githits login --force";
    if !stderr {
        if let Some(notice) = notice {
            (notice.0)(CredentialNotice::Warning(&format!("{intro}\n{command}")));
        }
        return;
    }
    let prose = if io::stderr().is_terminal() {
        githits_tools::wrap_terminal_prose(&intro, crate::terminal::stderr_width(80))
    } else {
        intro
    };
    let _ = writeln!(io::stderr(), "{prose}\n{command}");
}

tokio::task_local! {
    pub(crate) static KEYCHAIN_WAIT_NOTICE: Option<WaitNotice>;
}

const NOTICE_AFTER: Duration = Duration::from_millis(500);
const INTERACTIVE_DEADLINE: Duration = Duration::from_secs(60);
const UNATTENDED_DEADLINE: Duration = Duration::from_secs(10);

pub(crate) const WAIT_MESSAGE: &str = if cfg!(target_os = "macos") {
    "Waiting for macOS Keychain access. Approve the prompt or unlock the keychain."
} else if cfg!(windows) {
    "Waiting for Windows Credential Manager access. Approve the prompt or unlock the keychain."
} else if cfg!(target_os = "linux") {
    "Waiting for Secret Service access. Approve the prompt or unlock the keychain."
} else {
    "Waiting for system keychain access. Approve the prompt or unlock the keychain."
};

type ReadResult = keyring_core::Result<Option<String>>;
type SharedResult = Result<Option<String>, Arc<Error>>;

#[derive(Clone)]
struct Flight {
    account: String,
    notice_at: Instant,
    deadline: Instant,
    cli_notice_sent: Arc<AtomicBool>,
    result: watch::Receiver<Option<SharedResult>>,
}

#[derive(Clone, Default)]
pub(in crate::auth) struct ReadGate(Arc<Mutex<Option<Flight>>>);

static SYSTEM_READS: LazyLock<ReadGate> = LazyLock::new(ReadGate::default);

pub(super) fn system_read(
    account: &str,
    read: impl FnOnce(&str) -> ReadResult + Send + 'static,
) -> ReadResult {
    let notice = KEYCHAIN_WAIT_NOTICE.try_with(Clone::clone).ok().flatten();
    let deadline = read_deadline(io::stderr().is_terminal(), notice.is_some());
    SYSTEM_READS.read(account, NOTICE_AFTER, deadline, notice, read)
}

fn read_deadline(stderr_is_terminal: bool, mcp: bool) -> Duration {
    if stderr_is_terminal && !mcp {
        INTERACTIVE_DEADLINE
    } else {
        UNATTENDED_DEADLINE
    }
}

/// Runs a keychain write or delete, which has no deadline, and shows the same
/// notice as a slow read while it waits on the OS.
pub(super) fn with_wait_notice<T>(operation: impl FnOnce() -> T) -> T {
    let notice = KEYCHAIN_WAIT_NOTICE.try_with(Clone::clone).ok().flatten();
    notify_while_waiting(NOTICE_AFTER, notice, operation)
}

#[cfg(test)]
pub(in crate::auth) fn notify_slow_write_fixture() {
    let notice = KEYCHAIN_WAIT_NOTICE.try_with(Clone::clone).ok().flatten();
    notify_while_waiting(Duration::from_millis(5), notice, || {
        thread::sleep(Duration::from_millis(100));
    });
}

fn notify_while_waiting<T>(
    notice_after: Duration,
    notice: Option<WaitNotice>,
    operation: impl FnOnce() -> T,
) -> T {
    let (done, finished) = std::sync::mpsc::channel::<()>();
    thread::scope(|scope| {
        // If the watcher cannot start, the operation still runs without a notice.
        let _ = thread::Builder::new()
            .name("githits-keychain-notice".into())
            .spawn_scoped(scope, move || {
                if finished.recv_timeout(notice_after)
                    == Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                {
                    match notice {
                        Some(notice) => (notice.0)(CredentialNotice::Waiting),
                        None => cli_notice(),
                    }
                }
            });
        let value = operation();
        drop(done);
        value
    })
}

impl ReadGate {
    pub(in crate::auth) fn read(
        &self,
        account: &str,
        notice_after: Duration,
        deadline: Duration,
        notice: Option<WaitNotice>,
        read: impl FnOnce(&str) -> ReadResult + Send + 'static,
    ) -> ReadResult {
        let runtime = tokio::runtime::Handle::current();
        let mut read = Some(read);
        loop {
            let flight = {
                let mut active = self.0.lock().unwrap();
                match active.as_ref() {
                    Some(flight) => flight.clone(),
                    None => {
                        let (send, result) = watch::channel(None);
                        let gate = self.clone();
                        let key = account.to_owned();
                        let operation = read.take().expect("only the owner's read can start");
                        let started = Instant::now();
                        let flight = Flight {
                            account: account.into(),
                            notice_at: started + notice_after,
                            deadline: started + deadline,
                            cli_notice_sent: Arc::default(),
                            result,
                        };
                        #[cfg(target_os = "linux")]
                        let worker_runtime = runtime.clone();
                        // The OS operation owns only the credential read. Its slot
                        // survives a caller deadline, and shutdown can leave it behind.
                        thread::Builder::new()
                            .name("githits-keychain-read".into())
                            .spawn(move || {
                                #[cfg(target_os = "linux")]
                                let _runtime = worker_runtime.enter();
                                let value =
                                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                        operation(&key)
                                    }))
                                    .unwrap_or_else(|_| {
                                        Err(worker_error("Keychain worker failed."))
                                    });
                                *gate.0.lock().unwrap() = None;
                                send.send_replace(Some(value.map_err(Arc::new)));
                            })
                            .map_err(|error| Error::PlatformFailure(Box::new(error)))?;
                        *active = Some(flight.clone());
                        flight
                    }
                }
            };
            let same_account = flight.account == account;
            let result = runtime.block_on(flight.wait(notice.as_ref()))?;
            if same_account {
                return result.map_err(|error| Error::PlatformFailure(Box::new(error)));
            }
        }
    }
}

impl Flight {
    async fn wait(mut self, notice: Option<&WaitNotice>) -> keyring_core::Result<SharedResult> {
        if Instant::now() >= self.deadline {
            return Err(read_timeout());
        }
        let result = self.result.wait_for(Option::is_some);
        tokio::pin!(result);
        let value = match timeout_at(self.notice_at.min(self.deadline), &mut result).await {
            Ok(value) => value,
            Err(_) => {
                if self.notice_at < self.deadline {
                    if let Some(notice) = notice {
                        (notice.0)(CredentialNotice::Waiting);
                    } else if !self.cli_notice_sent.swap(true, Ordering::Relaxed) {
                        cli_notice();
                    }
                }
                timeout_at(self.deadline, result)
                    .await
                    .map_err(|_| read_timeout())?
            }
        };
        value
            .map(|value| value.clone().expect("completed read"))
            .map_err(|_| worker_error("Keychain worker did not report a result."))
    }
}

/// A closed stderr must not turn a finished keychain operation into a panic.
fn cli_notice() {
    use std::io::Write;
    let _ = writeln!(io::stderr(), "{WAIT_MESSAGE}");
}

fn worker_error(message: &'static str) -> Error {
    Error::PlatformFailure(Box::new(io::Error::other(message)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use tokio::sync::oneshot;

    const SOON: Duration = Duration::from_millis(5);
    const LIMIT: Duration = Duration::from_secs(2);

    #[test]
    fn only_a_terminal_cli_read_gets_the_longer_deadline() {
        for (terminal, mcp, seconds) in [
            (true, false, 60),
            (false, false, 10),
            (true, true, 10),
            (false, true, 10),
        ] {
            assert_eq!(read_deadline(terminal, mcp), Duration::from_secs(seconds));
        }
    }

    #[test]
    fn a_slow_mutation_shows_the_notice_once_and_a_fast_one_stays_silent() {
        let (notified, notices) = mpsc::channel();
        let notice = WaitNotice::new(move |_| notified.send(()).unwrap());
        let (release, stalled) = mpsc::channel::<()>();
        let slow = std::thread::spawn({
            let notice = notice.clone();
            move || notify_while_waiting(SOON, Some(notice), || stalled.recv().unwrap())
        });
        notices.recv_timeout(LIMIT).unwrap();
        release.send(()).unwrap();
        slow.join().unwrap();

        assert_eq!(
            notify_while_waiting(LIMIT, Some(notice), || "saved"),
            "saved"
        );
        assert!(notices.try_recv().is_err());
    }

    #[tokio::test]
    async fn fast_reads_are_silent() {
        tokio::task::spawn_blocking(|| {
            let notice = WaitNotice::new(|_| panic!("fast read displayed a notice"));
            let value = ReadGate::default()
                .read("first", Duration::from_secs(1), LIMIT, Some(notice), |_| {
                    Ok(Some("fixture".into()))
                })
                .unwrap();
            assert_eq!(value.as_deref(), Some("fixture"));
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn joined_readers_get_a_notice_and_share_one_os_read() {
        let gate = ReadGate::default();
        let (notified, first_notice) = oneshot::channel();
        let (release, stalled) = mpsc::channel();
        let (joined_notice, joined_wait) = oneshot::channel();
        let (other_notice, other_wait) = oneshot::channel();
        let first = tokio::task::spawn_blocking({
            let gate = gate.clone();
            move || {
                gate.read(
                    "first",
                    SOON,
                    LIMIT,
                    Some(notice_for(notified)),
                    move |_| {
                        stalled.recv().unwrap();
                        Ok(Some("first".into()))
                    },
                )
            }
        });
        first_notice.await.unwrap();
        let joined = tokio::task::spawn_blocking({
            let gate = gate.clone();
            move || {
                gate.read(
                    "first",
                    SOON,
                    LIMIT,
                    Some(notice_for(joined_notice)),
                    |_| panic!("joined reader started a second OS read"),
                )
            }
        });
        let other = tokio::task::spawn_blocking(move || {
            gate.read(
                "second",
                // Only the wait on the first account should use the one-shot notice.
                LIMIT,
                LIMIT,
                Some(notice_for(other_notice)),
                |key| {
                    assert_eq!(key, "second");
                    Ok(Some("second".into()))
                },
            )
        });
        joined_wait.await.unwrap();
        other_wait.await.unwrap();
        release.send(()).unwrap();
        assert_eq!(first.await.unwrap().unwrap().as_deref(), Some("first"));
        assert_eq!(joined.await.unwrap().unwrap().as_deref(), Some("first"));
        assert_eq!(other.await.unwrap().unwrap().as_deref(), Some("second"));
    }

    #[tokio::test]
    async fn a_different_key_can_continue_after_the_previous_key_fails() {
        let gate = ReadGate::default();
        let (notified, first_notice) = oneshot::channel();
        let (release, stalled) = mpsc::channel();
        let first = tokio::task::spawn_blocking({
            let gate = gate.clone();
            move || {
                gate.read(
                    "first",
                    SOON,
                    LIMIT,
                    Some(notice_for(notified)),
                    move |_| {
                        stalled.recv().unwrap();
                        Err(Error::NoStorageAccess("fixture".into()))
                    },
                )
            }
        });
        first_notice.await.unwrap();
        let (notified, waiting) = oneshot::channel();
        let second = tokio::task::spawn_blocking(move || {
            gate.read("second", LIMIT, LIMIT, Some(notice_for(notified)), |key| {
                assert_eq!(key, "second");
                Ok(Some("second".into()))
            })
        });
        waiting.await.unwrap();
        release.send(()).unwrap();
        assert!(first.await.unwrap().is_err());
        assert_eq!(second.await.unwrap().unwrap().as_deref(), Some("second"));
    }

    #[tokio::test]
    async fn timeout_leaves_the_os_read_in_its_slot_until_it_finishes() {
        let gate = ReadGate::default();
        let (notified, waiting) = oneshot::channel();
        let (release, stalled) = mpsc::channel();
        let first = tokio::task::spawn_blocking({
            let gate = gate.clone();
            move || {
                gate.read(
                    "first",
                    SOON,
                    Duration::from_millis(75),
                    Some(notice_for(notified)),
                    move |_| {
                        stalled.recv().unwrap();
                        Ok(None)
                    },
                )
            }
        });
        waiting.await.unwrap();
        let error = first.await.unwrap().unwrap_err();
        assert!(super::super::is_read_timeout(&error));
        let mut pending = gate.0.lock().unwrap().as_ref().unwrap().result.clone();

        tokio::task::spawn_blocking({
            let gate = gate.clone();
            move || {
                for key in ["first", "second"] {
                    let error = gate
                        .read(key, SOON, LIMIT, None, |_| {
                            panic!("timed-out read released its OS slot")
                        })
                        .unwrap_err();
                    assert!(super::super::is_read_timeout(&error));
                }
            }
        })
        .await
        .unwrap();

        release.send(()).unwrap();
        pending.wait_for(Option::is_some).await.unwrap();
        tokio::task::spawn_blocking(move || {
            let value = gate.read("second", SOON, LIMIT, None, |_| {
                Ok(Some("recovered".into()))
            });
            assert_eq!(value.unwrap().as_deref(), Some("recovered"));
        })
        .await
        .unwrap();
    }

    fn notice_for(sender: oneshot::Sender<()>) -> WaitNotice {
        let sender = Mutex::new(Some(sender));
        WaitNotice::new(move |_| sender.lock().unwrap().take().unwrap().send(()).unwrap())
    }
}

//! Each consent covers one foreground command. The child owns the browser and its output.
use std::io;
use std::process::ExitStatus;
use tokio::process::Command;

#[cfg(unix)]
fn snapshot() -> io::Result<impl FnOnce() -> io::Result<()>> {
    use nix::sys::termios::{SetArg, tcgetattr, tcsetattr};
    let mode = tcgetattr(io::stdin())?;
    Ok(move || Ok(tcsetattr(io::stdin(), SetArg::TCSANOW, &mode)?))
}

#[cfg(windows)]
fn snapshot() -> io::Result<impl FnOnce() -> io::Result<()>> {
    use winsafe::{HSTD, co};
    // The process owns stdin. Dropping GetStdHandle's guard would close it.
    let input = HSTD::GetStdHandle(co::STD_HANDLE::INPUT)
        .map_err(io::Error::other)?
        .leak();
    let mode = input.GetConsoleMode().map_err(io::Error::other)?;
    Ok(move || input.SetConsoleMode(mode).map_err(io::Error::other))
}

pub(super) fn cancelled(code: Option<i32>) -> bool {
    // ExitStatus::code exposes the Windows STATUS_CONTROL_C_EXIT bit pattern as i32.
    const STATUS_CONTROL_C_EXIT: i32 = 0xc000013a_u32 as i32;
    matches!(code, None | Some(130 | STATUS_CONTROL_C_EXIT))
}

#[test]
fn foreground_interrupts_stop_the_login_sequence() {
    assert!(cancelled(None));
    assert!(cancelled(Some(130)));
    assert!(cancelled(Some(-1073741510)));
    assert!(cancelled(Some(3221225786_u32 as i32)));
    assert!(!cancelled(Some(0)));
    assert!(!cancelled(Some(1)));
}

pub(super) async fn run(mut command: Command) -> io::Result<ExitStatus> {
    let restore = snapshot()?;
    // Tokio installs its handler for the rest of the process. Ctrl-C goes to the
    // foreground group. A host that handles it itself decides its own exit code.
    let mut child = command.spawn()?;
    let result = tokio::select! {
        biased;
        Ok(()) = tokio::signal::ctrl_c() => child.wait().await,
        result = child.wait() => result,
    };
    restore()?;
    result
}

/// Ctrl-C during a series of captured commands. Keep one value for the whole
/// series: a Ctrl-C that lands between two commands still stops the next one.
#[cfg(windows)]
pub(super) struct Interrupts(Option<tokio::signal::windows::CtrlC>);

#[cfg(windows)]
impl Interrupts {
    pub fn new() -> Self {
        Self(tokio::signal::windows::ctrl_c().ok())
    }

    /// Returns None, without polling an unstarted command, after Ctrl-C.
    pub async fn watch<T>(&mut self, command: impl Future<Output = T>) -> Option<T> {
        let Some(interrupts) = &mut self.0 else {
            return Some(command.await);
        };
        // The console sends Ctrl-C to the command too, so both are often ready.
        tokio::select! {
            biased;
            Some(()) = interrupts.recv() => None,
            result = command => Some(result),
        }
    }
}

// Tokio broadcasts pending signals when the runtime drains its pipe. A
// listener created after a child exits can still get that child's Ctrl-C.
// Check the flag set at signal delivery, scoped to this series only.
#[cfg(unix)]
pub(super) struct Interrupts(Option<Watch>);

#[cfg(unix)]
struct Watch {
    interrupts: tokio::signal::unix::Signal,
    received: std::sync::Arc<std::sync::atomic::AtomicBool>,
    id: signal_hook::SigId,
}

#[cfg(unix)]
impl Drop for Watch {
    fn drop(&mut self) {
        signal_hook::low_level::unregister(self.id);
    }
}

#[cfg(unix)]
impl Interrupts {
    pub fn new() -> Self {
        use tokio::signal::unix::{SignalKind, signal};
        let received = std::sync::Arc::default();
        let watch = signal(SignalKind::interrupt()).ok().and_then(|interrupts| {
            let flag = std::sync::Arc::clone(&received);
            let id = signal_hook::flag::register(signal_hook::consts::SIGINT, flag).ok()?;
            Some(Watch {
                interrupts,
                received,
                id,
            })
        });
        Self(watch)
    }

    /// Returns None, without polling an unstarted command, after Ctrl-C.
    pub async fn watch<T>(&mut self, command: impl Future<Output = T>) -> Option<T> {
        use std::sync::atomic::Ordering::SeqCst;
        let Some(watch) = &mut self.0 else {
            return Some(command.await);
        };
        tokio::pin!(command);
        while !watch.received.load(SeqCst) {
            tokio::select! {
                Some(()) = watch.interrupts.recv() => (),
                // The command can finish before Tokio broadcasts a fresh signal.
                result = &mut command => {
                    return (!watch.received.load(SeqCst)).then_some(result);
                }
            }
        }
        None
    }
}

#[cfg(windows)]
#[test]
fn windows_snapshot_keeps_stdin_open() {
    use std::io::{Read, Write};
    use std::process::Stdio;
    // Windows CI redirects stdin. Even the failed GetConsoleMode path must
    // leave the borrowed handle open for the next prompt.
    if std::env::var_os("HOST_AUTH_PIPE_TEST").is_some() {
        assert!(snapshot().is_err());
        let mut bytes = [0; 4];
        io::stdin().read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"next");
        return;
    }
    let mut child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "init::host_auth::interactive::windows_snapshot_keeps_stdin_open",
        ])
        .env("HOST_AUTH_PIPE_TEST", "1")
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(b"next").unwrap();
    assert!(child.wait().unwrap().success());
}

#[cfg(unix)]
#[tokio::test]
async fn recheck_only_accepts_a_new_interrupt() {
    use nix::sys::signal::{Signal, raise};
    use tokio::signal::unix::{SignalKind, signal};

    // Keep process-wide SIGINT notifications out of parallel tests.
    const CHILD: &str = "GITHITS_RECHECK_SIGNAL_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "init::host_auth::interactive::recheck_only_accepts_a_new_interrupt",
                "--nocapture",
            ])
            .env_clear()
            .env(CHILD, "1")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }

    // Raise while the current-thread driver cannot broadcast yet. The
    // notification will arrive after the recheck begins, as with a host
    // handling Ctrl-C and exiting before Tokio processes its signal pipe.
    let mut witness = signal(SignalKind::interrupt()).unwrap();
    raise(Signal::SIGINT).unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        let mut interrupts = Interrupts::new();
        let pending = interrupts.watch(std::future::pending::<()>());
        tokio::pin!(pending);
        tokio::select! {
            biased;
            _ = &mut pending => panic!("stale SIGINT cancelled the recheck"),
            _ = witness.recv() => (),
        }
        raise(Signal::SIGINT).unwrap();
        assert_eq!(pending.await, None);
    })
    .await
    .unwrap();

    // A fresh interrupt can arrive on the final poll of the status check,
    // before Tokio has had a chance to notify any listeners.
    let mut interrupts = Interrupts::new();
    let result = interrupts
        .watch(async {
            raise(Signal::SIGINT).unwrap();
            true
        })
        .await;
    assert_eq!(result, None);

    // An interrupt between two commands stops the second before it starts.
    let mut interrupts = Interrupts::new();
    assert_eq!(interrupts.watch(async { 1 }).await, Some(1));
    raise(Signal::SIGINT).unwrap();
    let next = interrupts.watch(async { panic!("started a command after Ctrl-C") });
    assert_eq!(next.await, None::<()>);
}

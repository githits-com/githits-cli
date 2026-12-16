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

#[cfg(windows)]
pub(super) use tokio::signal::ctrl_c as recheck_interrupt;

// Tokio broadcasts pending signals when the runtime drains its pipe. A
// listener created after the child exits can still get the child's Ctrl-C.
// Check the flag set at signal delivery, scoped to this recheck only.
#[cfg(unix)]
pub(super) fn recheck_interrupt() -> impl Future<Output = io::Result<()>> {
    use std::sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    };
    use tokio::signal::unix::{SignalKind, signal};

    struct Registration(signal_hook::SigId);
    impl Drop for Registration {
        fn drop(&mut self) {
            signal_hook::low_level::unregister(self.0);
        }
    }

    // Arm before select! polls either branch. The probe may spawn its
    // child on its first poll.
    let interrupts = signal(SignalKind::interrupt());
    let received = Arc::new(AtomicBool::new(false));
    let registration = signal_hook::flag::register(signal_hook::consts::SIGINT, received.clone())
        .map(Registration);
    async move {
        let _registration = registration?;
        let mut interrupts = interrupts?;
        while interrupts.recv().await.is_some() {
            if received.load(Ordering::SeqCst) {
                break;
            }
        }
        Ok(())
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
    let interrupt = recheck_interrupt();
    tokio::pin!(interrupt);
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        tokio::select! {
            biased;
            _ = &mut interrupt => panic!("stale SIGINT cancelled the recheck"),
            _ = witness.recv() => (),
        }
        raise(Signal::SIGINT).unwrap();
        interrupt.await.unwrap();
    })
    .await
    .unwrap();
}

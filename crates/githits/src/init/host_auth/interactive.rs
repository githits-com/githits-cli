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

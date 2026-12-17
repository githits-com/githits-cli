use std::env;
use std::io::{IsTerminal, stderr, stdout};
use terminal_size::{Height, Width, terminal_size_of};

pub(crate) fn stdout_width(fallback_width: usize) -> usize {
    columns(terminal_size_of(stdout()), fallback_width)
}

pub(crate) fn stdout_color() -> bool {
    env::var_os("NO_COLOR").is_none() && stdout_ansi()
}

pub(crate) fn stdout_ansi() -> bool {
    let ansi = stdout().is_terminal() && env::var("TERM").as_deref() != Ok("dumb");
    #[cfg(windows)]
    let ansi = ansi && console_ansi(console::Term::stdout());
    ansi
}

pub(crate) fn stderr_ansi() -> bool {
    let ansi = stderr().is_terminal() && env::var("TERM").as_deref() != Ok("dumb");
    #[cfg(windows)]
    let ansi = ansi && console_ansi(console::Term::stderr());
    ansi
}

#[cfg(windows)]
fn console_ansi(term: console::Term) -> bool {
    // console's color probe enables VT unless NO_COLOR is set. Its MSYS
    // probe recognizes both named PTYs and already-enabled VT consoles.
    if env::var_os("NO_COLOR").is_some() {
        term.features().is_msys_tty()
    } else {
        term.features().colors_supported()
    }
}

pub(crate) fn stderr_width(fallback_width: usize) -> usize {
    columns(terminal_size_of(stderr()), fallback_width)
}

fn columns(size: Option<(Width, Height)>, fallback_width: usize) -> usize {
    size.map_or(fallback_width, |(Width(width), _)| width.into())
}

/// Only interactive choices require key events. A command with no questions
/// (including init --yes) can still work in an MSYS terminal backed by pipes.
pub(crate) fn can_prompt() -> bool {
    #[cfg(windows)]
    let input = console_input();
    #[cfg(not(windows))]
    let input = std::io::stdin().is_terminal();
    input && stdout().is_terminal()
}

#[cfg(windows)]
fn console_input() -> bool {
    use winsafe::{HSTD, co};
    HSTD::GetStdHandle(co::STD_HANDLE::INPUT)
        .and_then(|mut handle| handle.leak().GetConsoleMode())
        .is_ok()
}

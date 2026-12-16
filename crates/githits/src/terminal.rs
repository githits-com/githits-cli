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
    let ansi = ansi && console_ansi(console::Term::stdout(), winsafe::co::STD_HANDLE::OUTPUT);
    ansi
}

pub(crate) fn stderr_ansi() -> bool {
    let ansi = stderr().is_terminal() && env::var("TERM").as_deref() != Ok("dumb");
    #[cfg(windows)]
    let ansi = ansi && console_ansi(console::Term::stderr(), winsafe::co::STD_HANDLE::ERROR);
    ansi
}

#[cfg(windows)]
fn console_ansi(term: console::Term, stream: winsafe::co::STD_HANDLE) -> bool {
    use winsafe::{HSTD, co};
    // Console enables VT on this stream unless NO_COLOR disables its probe.
    // In that case an already-enabled terminal can still redraw without color.
    if env::var_os("NO_COLOR").is_none() {
        return term.features().colors_supported();
    }
    let vt = co::CONSOLE::ENABLE_VIRTUAL_TERMINAL_PROCESSING;
    HSTD::GetStdHandle(stream)
        .and_then(|mut handle| handle.leak().GetConsoleMode())
        .is_ok_and(|mode| mode & vt == vt)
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

use std::env;
use std::io::{IsTerminal, stderr, stdout};
use terminal_size::{Height, Width, terminal_size_of};

pub(crate) fn stdout_width(fallback_width: usize) -> usize {
    columns(terminal_size_of(stdout()), fallback_width)
}

pub(crate) fn plain_output_requested() -> bool {
    env::args_os()
        .skip(1)
        .take_while(|arg| arg != "--")
        .any(|arg| arg == "--no-color")
}

pub(crate) fn stdout_color() -> bool {
    let color =
        stdout().is_terminal() && env::var_os("NO_COLOR").is_none() && !plain_output_requested();
    // A Windows console can be a TTY with ANSI processing disabled.
    // Console enables it when supported, otherwise use plain text.
    #[cfg(windows)]
    let color = color && console::Term::stdout().features().colors_supported();
    color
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

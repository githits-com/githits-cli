use std::env;
use std::io::{IsTerminal, stderr, stdout};
use terminal_size::{Height, Width, terminal_size_of};

pub(crate) fn stdout_width(fallback_width: usize) -> usize {
    columns(terminal_size_of(stdout()), fallback_width)
}

pub(crate) fn stdout_color() -> bool {
    stdout().is_terminal() && env::var_os("NO_COLOR").is_none()
}

pub(crate) fn stderr_width(fallback_width: usize) -> usize {
    columns(terminal_size_of(stderr()), fallback_width)
}

fn columns(size: Option<(Width, Height)>, fallback_width: usize) -> usize {
    size.map_or(fallback_width, |(Width(width), _)| width.into())
}

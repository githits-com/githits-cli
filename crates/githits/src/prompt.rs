//! Shared terminal questions. Callers await one prompt at a time and decide
//! what cancellation means at that stage of setup.
mod render;
#[cfg(test)]
mod tests;

use console::{Key, Term};
#[cfg(unix)]
use nix::sys::termios::{self, SetArg};
use std::io;
#[cfg(windows)]
use winsafe::{HSTD, co};

#[derive(Default)]
pub(crate) struct Choice {
    pub label: String,
    pub short: Option<String>,
    pub description: Option<String>,
    pub disabled: Option<String>,
    pub checked: bool,
}

impl Choice {
    pub fn new(label: impl Into<String>) -> Self {
        Self {
            label: label.into(),
            ..Self::default()
        }
    }

    fn answer(&self) -> &str {
        self.short.as_deref().unwrap_or(&self.label)
    }
}

enum Mode {
    Select,
    Multi,
    Confirm {
        answer: bool,
        input: String,
        invalid: bool,
    },
}

impl Mode {
    fn confirmation(default: bool) -> Self {
        Self::Confirm {
            answer: default,
            input: String::new(),
            invalid: false,
        }
    }
}

struct Prompt {
    question: String,
    choices: Vec<Choice>,
    focus: usize,
    mode: Mode,
    color: bool,
}

/// Return the original index. Esc, Ctrl-D and EOF return None. Ctrl-C returns
/// ErrorKind::Interrupted after cleanup so the caller can preserve exit status.
pub(crate) async fn select(
    question: &str,
    choices: Vec<Choice>,
    default: usize,
    no_color: bool,
) -> io::Result<Option<usize>> {
    Ok(ask(question, choices, default, Mode::Select, no_color)
        .await?
        .map(|p| p.focus))
}

/// An empty selection is Some(vec![]). Esc, Ctrl-D and EOF return None.
/// Ctrl-C returns ErrorKind::Interrupted after cleanup.
pub(crate) async fn multi_select(
    question: &str,
    choices: Vec<Choice>,
    no_color: bool,
) -> io::Result<Option<Vec<usize>>> {
    Ok(ask(question, choices, 0, Mode::Multi, no_color)
        .await?
        .map(|p| p.checked().collect()))
}

/// A decline is Some(false). Esc, Ctrl-D and EOF return None.
/// Ctrl-C returns ErrorKind::Interrupted after cleanup.
pub(crate) async fn confirm(
    question: &str,
    default: bool,
    no_color: bool,
) -> io::Result<Option<bool>> {
    let mode = Mode::confirmation(default);
    Ok(ask(question, vec![], 0, mode, no_color)
        .await?
        .map(|p| p.confirmed()))
}

async fn ask(
    question: &str,
    choices: Vec<Choice>,
    default: usize,
    mode: Mode,
    no_color: bool,
) -> io::Result<Option<Prompt>> {
    if !crate::terminal::can_prompt() {
        return Err(io::Error::from(io::ErrorKind::NotConnected));
    }
    let focus = if matches!(mode, Mode::Confirm { .. }) {
        0
    } else {
        choices
            .get(default)
            .filter(|c| c.disabled.is_none())
            .map(|_| default)
            .or_else(|| choices.iter().position(|c| c.disabled.is_none()))
            .ok_or(io::ErrorKind::InvalidInput)?
    };
    let prompt = Prompt {
        question: question.to_owned(),
        choices,
        focus,
        mode,
        color: !no_color && crate::terminal::stdout_color(),
    };
    tokio::task::spawn_blocking(move || prompt.run()).await?
}

enum Action {
    Redraw,
    Ignore,
    Submit,
    Cancel,
    Interrupt,
}

fn erase_word(input: &mut String) {
    let end = input
        .trim_end()
        .trim_end_matches(|c: char| !c.is_whitespace());
    input.truncate(end.len());
}

impl Prompt {
    fn checked(&self) -> impl Iterator<Item = usize> + '_ {
        self.choices
            .iter()
            .enumerate()
            .filter_map(|(i, c)| (c.checked && c.disabled.is_none()).then_some(i))
    }

    fn confirmed(&self) -> bool {
        let Mode::Confirm { answer, .. } = self.mode else {
            unreachable!()
        };
        answer
    }

    fn key(&mut self, key: Key) -> Action {
        match key {
            Key::CtrlC => return Action::Interrupt,
            Key::Escape | Key::Char('\x04') => return Action::Cancel,
            _ => {}
        }
        if let Mode::Confirm {
            answer,
            input,
            invalid,
        } = &mut self.mode
        {
            match key {
                Key::Enter => {
                    match input.trim().to_ascii_lowercase().as_str() {
                        "" => (),
                        "y" | "yes" => *answer = true,
                        "n" | "no" => *answer = false,
                        _ => {
                            *invalid = true;
                            return Action::Redraw;
                        }
                    }
                    return Action::Submit;
                }
                Key::Char(c) if !c.is_control() => input.push(c),
                Key::Tab => input.push(' '),
                Key::Char('\x15') => input.clear(),     // Ctrl-U
                Key::Char('\x17') => erase_word(input), // Ctrl-W
                Key::UnknownEscSeq(seq) if seq == ['\x7f'] => erase_word(input), // Alt-Backspace
                Key::Backspace => {
                    input.pop();
                }
                _ => return Action::Ignore,
            }
            *invalid = false;
            return Action::Redraw;
        }
        let multi = matches!(self.mode, Mode::Multi);
        match key {
            Key::Enter => return Action::Submit,
            Key::ArrowUp | Key::ArrowDown | Key::Char('j' | 'k') => {
                let n = self.choices.len();
                let step = if matches!(key, Key::ArrowUp | Key::Char('k')) {
                    n - 1
                } else {
                    1
                };
                loop {
                    self.focus = (self.focus + step) % n;
                    if self.choices[self.focus].disabled.is_none() {
                        break;
                    }
                }
            }
            Key::Char(' ') if multi => {
                let c = &mut self.choices[self.focus];
                c.checked = !c.checked;
            }
            Key::Char('a' | 'i') if multi => {
                let all = self
                    .choices
                    .iter()
                    .all(|c| c.checked || c.disabled.is_some());
                for c in self.choices.iter_mut().filter(|c| c.disabled.is_none()) {
                    c.checked = if key == Key::Char('a') {
                        !all
                    } else {
                        !c.checked
                    };
                }
            }
            _ => return Action::Ignore,
        }
        Action::Redraw
    }

    fn run(mut self) -> io::Result<Option<Self>> {
        #[cfg(unix)]
        let _mask = ChildMask::block()?;
        let mut screen = Screen::open()?;
        loop {
            let (rows, cols) = screen.term.size();
            let frame = self.frame(rows.into(), cols.into());
            // An Enter queued before this question cannot authorize it.
            // Preserve keys typed within the question, including on redraw.
            if screen.lines == 0 {
                #[cfg(unix)]
                {
                    use nix::sys::termios::{FlushArg, tcflush};
                    tcflush(io::stdin(), FlushArg::TCIFLUSH)?;
                }
                #[cfg(windows)]
                screen
                    .input
                    .FlushConsoleInputBuffer()
                    .map_err(io::Error::other)?;
            }
            screen.show(&frame)?;
            loop {
                let key = match screen.term.read_key_raw() {
                    Ok(key) => key,
                    Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
                    Err(e) => return Err(e),
                };
                match self.key(key) {
                    Action::Ignore => continue,
                    Action::Redraw => break,
                    Action::Cancel => return Ok(None),
                    Action::Interrupt => return Err(io::ErrorKind::Interrupted.into()),
                    Action::Submit => {
                        screen.clear()?;
                        screen
                            .term
                            .write_line(&self.answer(screen.term.size().1.into()))?;
                        return Ok(Some(self));
                    }
                }
            }
        }
    }
}

struct Screen {
    term: Term,
    lines: usize,
    #[cfg(unix)]
    original: termios::Termios,
    #[cfg(windows)]
    input: HSTD,
    #[cfg(windows)]
    original: co::CONSOLE,
}

impl Screen {
    fn open() -> io::Result<Self> {
        // Console restores the saved mode after each key. Keep Ctrl-C a
        // key through redraws too, until the cursor is visible again.
        #[cfg(unix)]
        let original = {
            use termios::LocalFlags as Flags;
            let original = termios::tcgetattr(io::stdin())?;
            let mut keys = original.clone();
            keys.local_flags
                .remove(Flags::ISIG | Flags::ICANON | Flags::ECHO | Flags::ECHONL);
            termios::tcsetattr(io::stdin(), SetArg::TCSANOW, &keys)?;
            original
        };
        #[cfg(windows)]
        let (input, original) = {
            // The process owns the standard handle.
            let input = HSTD::GetStdHandle(co::STD_HANDLE::INPUT)
                .map_err(io::Error::other)?
                .leak();
            let original = input.GetConsoleMode().map_err(io::Error::other)?;
            input
                .SetConsoleMode(original & !co::CONSOLE::ENABLE_PROCESSED_INPUT)
                .map_err(io::Error::other)?;
            (input, original)
        };
        let screen = Self {
            original,
            #[cfg(windows)]
            input,
            term: Term::stdout(),
            lines: 0,
        };
        screen.term.hide_cursor()?;
        Ok(screen)
    }

    fn clear(&mut self) -> io::Result<()> {
        if self.lines > 0 {
            self.term.clear_last_lines(self.lines)?;
            self.lines = 0;
        }
        Ok(())
    }

    fn show(&mut self, frame: &[String]) -> io::Result<()> {
        self.clear()?;
        self.term.write_line(&frame.join("\n"))?;
        self.lines = frame.len();
        Ok(())
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        let _ = self.clear();
        let _ = self.term.show_cursor();
        #[cfg(unix)]
        let _ = termios::tcsetattr(io::stdin(), SetArg::TCSANOW, &self.original);
        #[cfg(windows)]
        let _ = self.input.SetConsoleMode(self.original);
    }
}

// Console maps an interrupted read to Ctrl-C. A probe exiting after its
// deadline must not cancel an unrelated question on this thread.
#[cfg(unix)]
struct ChildMask(nix::sys::signal::SigSet);

#[cfg(unix)]
impl ChildMask {
    fn block() -> io::Result<Self> {
        use nix::sys::signal::{SigSet, SigmaskHow, Signal};
        let mut set = SigSet::empty();
        set.add(Signal::SIGCHLD);
        Ok(Self(set.thread_swap_mask(SigmaskHow::SIG_BLOCK)?))
    }
}

#[cfg(unix)]
impl Drop for ChildMask {
    fn drop(&mut self) {
        let _ = self.0.thread_set_mask();
    }
}

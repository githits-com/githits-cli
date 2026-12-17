use super::*;
use std::process::{Command, Stdio};
use unicode_width::UnicodeWidthStr;

fn options() -> Vec<Choice> {
    let mut list = Vec::new();
    for label in ["Cursor", "Claude Code", "Cline"] {
        let mut row = Choice::new(label);
        row.checked = true;
        list.push(row);
    }
    list[1].disabled = Some("already configured".into());
    list
}

fn fixture(mode: Mode) -> Prompt {
    Prompt {
        question: "Select which tools should use GitHits:".into(),
        choices: options(),
        focus: 0,
        mode,
        color: false,
    }
}

#[test]
fn shortcuts_skip_disabled_rows_and_preserve_order() {
    let mut p = fixture(Mode::Multi);
    for key in [Key::ArrowDown, Key::Char('k'), Key::ArrowUp, Key::Char('j')] {
        p.key(key);
        assert!(p.focus == 0 || p.focus == 2);
    }
    assert_eq!(p.focus, 0);
    assert!(matches!(p.key(Key::Char('A')), Action::Ignore));
    p.key(Key::Char(' '));
    assert_eq!(p.checked().collect::<Vec<_>>(), [2]);
    p.key(Key::Char('i'));
    assert_eq!(p.checked().collect::<Vec<_>>(), [0]);
    p.key(Key::Char('a'));
    assert_eq!(p.checked().collect::<Vec<_>>(), [0, 2]);
    assert!(p.answer(80).ends_with("\n    Cursor, Cline"));
    p.key(Key::Char('a'));
    assert_eq!(p.checked().count(), 0);
    assert!(p.answer(80).ends_with("\n    None"));
    assert!(matches!(p.key(Key::Enter), Action::Submit));
}

#[test]
fn decoded_console_events_do_not_submit_on_cancel_or_typing() {
    for mode in [Mode::Multi, Mode::Select, Mode::confirmation(true)] {
        let mut p = fixture(mode);
        assert!(matches!(p.key(Key::CtrlC), Action::Interrupt));
        for key in [Key::Escape, Key::Char('\x04')] {
            assert!(matches!(p.key(key), Action::Cancel));
        }
    }
    for mode in [Mode::Multi, Mode::Select] {
        let mut p = fixture(mode);
        for c in "yYnN jkaix".chars() {
            assert!(matches!(
                p.key(Key::Char(c)),
                Action::Ignore | Action::Redraw
            ));
        }
        assert!(matches!(p.key(Key::Enter), Action::Submit));
    }
}

#[test]
fn confirmation_erases_the_previous_word_before_enter() {
    for (text, key, expected) in [
        ("yes", Key::Char('\x17'), false),
        ("yes please  ", Key::Char('\x17'), true),
        ("yes", Key::UnknownEscSeq(vec!['\x7f']), false),
    ] {
        let mut p = fixture(Mode::confirmation(false));
        for c in text.chars() {
            p.key(Key::Char(c));
        }
        assert!(matches!(p.key(key), Action::Redraw));
        assert!(matches!(p.key(Key::Enter), Action::Submit));
        assert_eq!(p.confirmed(), expected);
    }
}

#[test]
fn confirmation_requires_a_whole_answer_on_enter() {
    for default in [true, false] {
        for (text, expected) in [
            ("", default),
            ("  ", default),
            ("Y", true),
            (" yes ", true),
            ("YeS", true),
            ("N", false),
            ("no", false),
            (" No ", false),
        ] {
            let mut p = fixture(Mode::confirmation(default));
            for c in text.chars() {
                assert!(matches!(p.key(Key::Char(c)), Action::Redraw));
            }
            assert_eq!(p.confirmed(), default);
            assert!(matches!(p.key(Key::Enter), Action::Submit));
            assert_eq!(p.confirmed(), expected);
        }
        for text in ["not today", "yes please", "ny", "yesterday"] {
            let mut p = fixture(Mode::confirmation(default));
            for c in text.chars() {
                assert!(matches!(p.key(Key::Char(c)), Action::Redraw));
            }
            for _ in 0..2 {
                assert!(matches!(p.key(Key::Enter), Action::Redraw), "{text}");
                assert_eq!(
                    p.frame(24, 48)
                        .join("\n")
                        .matches("Type y or n, then press Enter.")
                        .count(),
                    1
                );
            }
            for cols in [12, 20, 32, 48] {
                assert!(p.frame(24, cols).iter().all(|row| row.width() < cols));
            }
            for _ in text.chars() {
                p.key(Key::Backspace);
            }
            assert!(
                !p.frame(24, 48)
                    .join("\n")
                    .contains("Type y or n, then press Enter.")
            );
            p.key(Key::Char('n'));
            assert!(matches!(p.key(Key::Enter), Action::Submit));
            assert!(!p.confirmed());
        }
    }
}

#[test]
fn layout_wraps_long_paths_and_scrolls_with_focus() {
    let mut p = fixture(Mode::Multi);
    assert!(
        p.frame(24, 80)
            .contains(&"  - Claude Code (already configured)".into())
    );
    p.choices
        .extend((3..19).map(|i| Choice::new(format!("Tool {i}"))));
    p.focus = 13;
    p.choices[13].description = Some(format!("See ~/工具/{}", "word".repeat(12)));
    for cols in [20, 32, 48, 80] {
        let rows = p.frame(14, cols);
        assert!(rows.len() < 14);
        assert!(
            rows.iter()
                .all(|row| row.width() < cols && !row.contains('\x1b'))
        );
        assert!(rows.iter().any(|r| r.contains("> [ ] Tool 13")));
        assert!(rows.iter().any(|r| r.ends_with(" of 19")));
    }
    let tiny = p.frame(3, 20);
    assert!(tiny.iter().any(|r| r.contains("> [ ] Tool 13")));
    p.color = true;
    assert!(
        p.frame(24, 80)
            .iter()
            .any(|r| r.contains("\x1b[1;36m  > [ ] Tool 13"))
    );
}

#[test]
fn select_keeps_description_and_short_answer() {
    let mut p = fixture(Mode::Select);
    p.choices[0].short = Some("Short".into());
    p.choices[0].description = Some("Visible detail".into());
    assert!(p.frame(24, 80).join("\n").contains("Visible detail"));
    assert!(p.answer(80).ends_with("\n    Short"));
    p.key(Key::ArrowUp);
    assert_eq!(p.focus, 2);
    assert!(!p.frame(24, 80).join("\n").contains("Visible detail"));
}

const CHILD: &str = "prompt::tests::interactive_child";

#[test]
fn terminal_driver() {
    let python = if cfg!(windows) { "python" } else { "python3" };
    let result = Command::new(python)
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/prompt/terminal_test.py"
        ))
        .arg(std::env::current_exe().unwrap())
        .arg(CHILD)
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}

#[cfg(windows)]
#[tokio::test]
async fn colorless_msys_pipe_still_supports_redraw() {
    // MSYS uses a named pipe for terminal output. There is no console mode
    // on that handle, even when the terminal supports ANSI.
    let pipe = format!(r"\\.\pipe\msys-{}-pty0-to-master", std::process::id());
    let _server = tokio::net::windows::named_pipe::ServerOptions::new()
        .first_pipe_instance(true)
        .create(&pipe)
        .unwrap();
    let output = std::fs::OpenOptions::new().write(true).open(pipe).unwrap();
    let child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", CHILD, "--nocapture"])
        .env("GITHITS_PROMPT_TEST_CHILD", "msys")
        .env("TERM", "xterm")
        .env("NO_COLOR", "1")
        .stdout(output)
        .output()
        .unwrap();
    assert!(
        child.status.success(),
        "{}",
        String::from_utf8_lossy(&child.stderr)
    );
}

#[tokio::test]
async fn interactive_child() {
    let Ok(case) = std::env::var("GITHITS_PROMPT_TEST_CHILD") else {
        return;
    };
    #[cfg(windows)]
    if case == "msys" {
        assert!(crate::terminal::stdout_ansi());
        assert!(!crate::terminal::stdout_color());
        assert!(!crate::terminal::stderr_ansi());
        return;
    }
    if case == "pipe" {
        assert!(!crate::terminal::can_prompt());
        return;
    }
    assert!(crate::terminal::can_prompt());
    #[cfg(windows)]
    let input = winsafe::HSTD::GetStdHandle(winsafe::co::STD_HANDLE::INPUT)
        .unwrap()
        .leak();
    #[cfg(windows)]
    let before = input.GetConsoleMode().unwrap();
    #[cfg(windows)]
    if case == "guided" {
        let status =
            crate::run_cli(&["githits".into(), "init".into(), "--skip-login".into()]).await;
        assert_eq!(input.GetConsoleMode().unwrap(), before);
        assert_eq!(status, std::process::ExitCode::from(130));
        std::process::exit(130);
    }
    #[cfg(unix)]
    if case == "redraw" {
        use std::io::Read;
        let mut screen = Screen::open().unwrap();
        screen.show(&["First frame".into()]).unwrap();
        assert_eq!(screen.term.read_key_raw().unwrap(), Key::Char('j'));
        screen.show(&["Second frame".into()]).unwrap();
        // Wait inside the redraw interval without entering console's raw
        // read again. The terminal must deliver Ctrl-C as an ordinary byte.
        let mut byte = [0];
        io::stdin().read_exact(&mut byte).unwrap();
        assert_eq!(byte, [3]);
        return;
    }
    #[cfg(unix)]
    if case == "child" {
        use nix::sys::signal::{SigSet, Signal};
        let before = SigSet::thread_get_mask().unwrap();
        let mut child = tokio::process::Command::new("/bin/sleep")
            .arg("0.15")
            .spawn()
            .unwrap();
        // libtest can receive the child's SIGCHLD on its main thread.
        // Also deliver it directly to the reader to exercise EINTR reliably.
        use nix::sys::pthread::{Pthread, pthread_kill, pthread_self};
        let reader = pthread_self() as usize;
        let signal = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(100));
            pthread_kill(reader as Pthread, Signal::SIGCHLD).unwrap();
        });
        let result = fixture(Mode::Select).run().unwrap();
        signal.join().unwrap();
        assert!(result.is_some());
        assert_eq!(
            SigSet::thread_get_mask().unwrap().contains(Signal::SIGCHLD),
            before.contains(Signal::SIGCHLD)
        );
        child.wait().await.unwrap();
        return;
    }
    #[cfg(windows)]
    let output_mode = || {
        use winsafe::{HSTD, co};
        let output = HSTD::GetStdHandle(co::STD_HANDLE::OUTPUT).unwrap().leak();
        (output, co::CONSOLE::ENABLE_VIRTUAL_TERMINAL_PROCESSING)
    };
    #[cfg(windows)]
    if case == "escape" {
        // This ConPTY child runs with NO_COLOR. Redraw must follow the actual
        // mode of the output stream without enabling ANSI for a color probe.
        use winsafe::{HSTD, co};
        for (stream, supports) in [
            (
                co::STD_HANDLE::OUTPUT,
                crate::terminal::stdout_ansi as fn() -> bool,
            ),
            (co::STD_HANDLE::ERROR, crate::terminal::stderr_ansi),
        ] {
            let handle = HSTD::GetStdHandle(stream).unwrap().leak();
            let original = handle.GetConsoleMode().unwrap();
            let vt = co::CONSOLE::ENABLE_VIRTUAL_TERMINAL_PROCESSING;
            handle.SetConsoleMode(original & !vt).unwrap();
            assert!(!supports());
            handle.SetConsoleMode(original | vt).unwrap();
            assert!(supports());
            handle.SetConsoleMode(original).unwrap();
        }
    }
    #[cfg(windows)]
    if case == "color" {
        let (output, vt) = output_mode();
        output
            .SetConsoleMode(output.GetConsoleMode().unwrap() & !vt)
            .unwrap();
    }
    if case == "success" {
        let mut choices = vec![
            Choice::new("Connect via remote MCP (recommended)"),
            Choice::new("Run MCP locally (supports experimental features)"),
            Choice::new("Use the CLI with supporting skills"),
            Choice::new("Exit"),
        ];
        choices[0].description = Some("Use hosted GitHits. Sign in through your agent.".into());
        choices[0].short = Some("Remote MCP".into());
        assert_eq!(
            select("How would you like to set up GitHits?", choices, 0, false)
                .await
                .unwrap(),
            Some(0)
        );
        let mut rows = options();
        rows.remove(1);
        assert_eq!(
            multi_select("Select which tools should use GitHits:", rows, false)
                .await
                .unwrap(),
            Some(vec![0])
        );
        assert_eq!(
            confirm("Continue with GitHits setup?", true, false)
                .await
                .unwrap(),
            Some(false)
        );
        assert_eq!(
            confirm("Remove GitHits?", false, false).await.unwrap(),
            Some(false)
        );
    } else {
        let result = select("Select a tool", options(), 0, false).await;
        if case == "ctrl-c" {
            assert_eq!(result.unwrap_err().kind(), io::ErrorKind::Interrupted);
        } else {
            assert_eq!(result.unwrap(), None);
        }
    }
    #[cfg(windows)]
    assert_eq!(input.GetConsoleMode().unwrap(), before);
    #[cfg(windows)]
    if case == "color" {
        let (output, vt) = output_mode();
        assert_eq!(output.GetConsoleMode().unwrap() & vt, vt);
    }
}

#[test]
fn hints_at_standard_width_and_markers_in_narrow_frames() {
    let mut p = fixture(Mode::Multi);
    let concise = "Up/Down move, Space toggle, a all, i invert, Enter confirm, Esc cancel";
    assert_eq!(p.frame(24, 80).last().unwrap().trim(), concise);
    assert_eq!(
        fixture(Mode::Select).frame(24, 80).last().unwrap().trim(),
        "Up/Down move, Enter select, Esc cancel"
    );
    assert!(p.frame(24, 10).iter().any(|r| r.contains("> [x]")));
    p.key(Key::Char(' '));
    assert!(p.frame(24, 10).iter().any(|r| r.contains("> [ ]")));
}

#[test]
fn confirmation_default_stays_with_the_question() {
    let mut p = fixture(Mode::confirmation(true));
    p.question = "Continue with GitHits setup?".into();
    for cols in [33, 36, 80] {
        assert!(p.frame(24, cols).last().unwrap().contains("setup? (Y/n)"));
        p.key(Key::Char('n'));
        assert!(p.frame(24, cols).last().unwrap().contains("setup? (Y/n) n"));
        p.key(Key::Backspace);
    }
}

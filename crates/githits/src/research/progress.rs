use crate::mcp::RequestProgress;
use githits_tools::{ResearchProgress, sanitize_research_text};
use std::{
    io::{Write, stderr},
    time::Duration,
};
use tokio::{
    sync::watch,
    time::{Instant, MissedTickBehavior, interval_at},
};

const MARK_WIDTH: usize = 6;
const CLEAR: &str = "\r\x1b[2K";

pub(super) fn updates() -> (
    impl FnMut(ResearchProgress) + Send,
    watch::Receiver<Option<ResearchProgress>>,
) {
    // A slow renderer may skip intermediate stages. It never holds up the HTTP body.
    let (sender, receiver) = watch::channel(None);
    (
        move |event| {
            if event.stage != "started" {
                sender.send_replace(Some(event));
            }
        },
        receiver,
    )
}

pub(super) async fn terminal(
    target: Option<&str>,
    mut updates: watch::Receiver<Option<ResearchProgress>>,
) {
    if !crate::terminal::stderr_ansi() {
        let label = spinner_label(&opening(target));
        let line =
            githits_tools::truncate_terminal_label(&label, crate::terminal::stderr_width(80));
        let _ = writeln!(stderr().lock(), "{line}");
        return;
    }
    let _line = SpinnerLine;
    let color = terminal_color();
    let mut animator = Animator::new(target);
    let mut interval = timer(80);
    loop {
        let frame = animator.terminal_frame(color, crate::terminal::stderr_width(80));
        let mut output = stderr().lock();
        let _ = write!(output, "{CLEAR}{frame}").and_then(|()| output.flush());
        drop(output);

        animator.advance();
        if !animator.wait(&mut interval, &mut updates, false).await {
            return;
        }
    }
}

pub(super) async fn mcp(
    progress: &RequestProgress,
    target: Option<&str>,
    mut updates: watch::Receiver<Option<ResearchProgress>>,
) {
    let mut animator = Animator::new(target);
    let mut interval = timer(500);
    loop {
        let message = format!(
            "{} {}",
            animator.mark(6, Color::Plain, MARK_WIDTH),
            animator.message
        );
        if !progress.emit(animator.value(), message).await
            || !animator.wait(&mut interval, &mut updates, true).await
        {
            return;
        }
    }
}

struct SpinnerLine;

impl Drop for SpinnerLine {
    fn drop(&mut self) {
        let mut output = stderr().lock();
        let _ = write!(output, "{CLEAR}").and_then(|()| output.flush());
    }
}

fn timer(ms: u64) -> tokio::time::Interval {
    let period = Duration::from_millis(ms);
    let mut timer = interval_at(Instant::now() + period, period);
    timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
    timer
}

fn opening(target: Option<&str>) -> String {
    target
        .filter(|target| {
            target.len() <= 80
                && target
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                && target
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"@/._:+#~-".contains(&byte))
        })
        .map_or_else(
            || "Researching…".into(),
            |target| format!("Resolving {target}…"),
        )
}

fn spinner_label(message: &str) -> String {
    let text = message.trim();
    if text.is_empty() {
        return "Working...".into();
    }
    text.strip_suffix("...")
        .or_else(|| text.strip_suffix('…'))
        .or_else(|| text.strip_suffix('.'))
        .map_or_else(|| text.to_owned(), |stem| format!("{stem}..."))
}

struct Animator {
    sequence: u32,
    ticks: u32,
    frame: u32,
    focus: f64,
    message: String,
}

impl Animator {
    fn new(target: Option<&str>) -> Self {
        Self {
            sequence: 0,
            ticks: 0,
            frame: 0,
            focus: 0.0,
            message: opening(target),
        }
    }

    fn set(&mut self, update: &ResearchProgress) {
        self.sequence = update.sequence;
        self.ticks = 0;
        self.focus = match update.stage.as_str() {
            "searching" => 0.2,
            "searching_related" => 0.35,
            "reading" => 0.45,
            "ranking" => 0.6,
            "verifying" => 0.75,
            "answering" | "generating" | "explaining" => 0.85,
            "completed" => 1.0,
            _ => 0.0,
        };
        // The API contract is single-line text. Keep terminal controls out of host labels.
        self.message = sanitize_research_text(&update.message);
    }

    fn advance(&mut self) {
        self.frame += 1;
    }

    fn value(&self) -> f64 {
        // Real updates are whole sequence numbers. Tick values stay below the next one.
        let ticks = f64::from(self.ticks);
        f64::from(self.sequence) + ticks / (ticks + 1.0)
    }

    async fn wait(
        &mut self,
        interval: &mut tokio::time::Interval,
        updates: &mut watch::Receiver<Option<ResearchProgress>>,
        advance_on_tick: bool,
    ) -> bool {
        tokio::select! {
            result = updates.changed() => {
                if result.is_err() { return false; }
                if let Some(update) = updates.borrow_and_update().as_ref() {
                    self.set(update);
                }
            }
            _ = interval.tick() => {
                self.ticks += 1;
                if advance_on_tick { self.advance(); }
            }
        }
        true
    }

    fn terminal_frame(&self, color: Color, width: usize) -> String {
        let mut frame = self.mark(30, color, width);
        if width > MARK_WIDTH + 1 {
            let label = spinner_label(&self.message).replace(['\n', '\t'], " ");
            frame.push(' ');
            frame.push_str(&githits_tools::truncate_terminal_label(
                &label,
                width - MARK_WIDTH - 1,
            ));
        }
        frame
    }

    fn mark(&self, period: u32, color: Color, width: usize) -> String {
        const BITS: [[u8; 2]; 4] = [[1, 8], [2, 16], [4, 32], [64, 128]];
        let mut cells = [0; MARK_WIDTH];
        let mut light = |x: i32, y: i32| {
            if (0..12).contains(&x) && (0..4).contains(&y) {
                cells[x as usize / 2] |= BITS[y as usize][x as usize % 2];
            }
        };
        let phase = f64::from(self.frame % period) / f64::from(period);
        let tone = if self.focus == 1.0 || phase >= 0.75 {
            light(5, 1);
            light(5, 2);
            1.0
        } else {
            let spread = (1.0 - self.focus * 0.7) * (1.0 - phase / 0.75);
            for dot in 0..14 {
                let x = 5.0 + (seeded(dot) * 2.0 - 1.0) * 6.0 * spread;
                let y = 1.5 + (seeded(dot + 50) * 4.0 - 2.0) * spread;
                light((x + 0.5).floor() as i32, (y + 0.5).floor() as i32);
            }
            0.2 + 0.6 * (1.0 - spread)
        };
        let mut mark = String::new();
        for code in cells.into_iter().take(width) {
            // The six cells share a tone except for unlit background cells.
            let glyph = char::from_u32(0x2800 + u32::from(code)).expect("Braille code point");
            color.push(&mut mark, glyph, if code == 0 { 0.0 } else { tone });
        }
        mark
    }
}

fn seeded(dot: u32) -> f64 {
    let value = (f64::from(dot) * 127.1).sin() * 43758.5453;
    value - value.floor()
}

#[derive(Clone, Copy)]
enum Color {
    Plain,
    Basic,
    Indexed,
    Rgb,
}

fn terminal_color() -> Color {
    use std::env::var;
    if std::env::var_os("NO_COLOR").is_some() {
        Color::Plain
    } else if matches!(var("COLORTERM").as_deref(), Ok("truecolor" | "24bit")) {
        Color::Rgb
    } else if var("TERM").is_ok_and(|value| value.contains("256color")) {
        Color::Indexed
    } else {
        Color::Basic
    }
}

impl Color {
    fn push(self, mark: &mut String, glyph: char, tone: f64) {
        let palette = match self {
            Self::Plain => {
                mark.push(glyph);
                return;
            }
            Self::Basic => ["\x1b[33m", "\x1b[33m", "\x1b[35m"],
            Self::Indexed => ["\x1b[38;5;239m", "\x1b[38;5;208m", "\x1b[38;5;205m"],
            Self::Rgb => [
                "\x1b[38;2;74;78;86m",
                "\x1b[38;2;255;135;47m",
                "\x1b[38;2;255;79;174m",
            ],
        };
        let index = if tone >= 0.9 {
            2
        } else if tone >= 0.5 {
            1
        } else {
            0
        };
        if index == 0 {
            mark.push_str("\x1b[2m");
        }
        mark.push_str(palette[index]);
        mark.push(glyph);
        mark.push_str("\x1b[0m");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn narrow_frame_keeps_whole_graphemes_and_fits_the_mark() {
        let mut animator = Animator::new(None);
        animator.message = "界e\u{301}🔎more".into();
        assert_eq!(
            animator.terminal_frame(Color::Plain, 13),
            "⠐⠴⣄⠂⡒⠁ 界e\u{301}..."
        );
        assert_eq!(animator.terminal_frame(Color::Plain, 3), "⠐⠴⣄");
        assert_eq!(
            animator.terminal_frame(Color::Plain, 80),
            "⠐⠴⣄⠂⡒⠁ 界e\u{301}🔎more"
        );
    }

    #[test]
    fn research_animator_matches_typescript_frames_and_labels() {
        let mut animator = Animator::new(Some("npm:express"));
        assert_eq!(animator.mark(30, Color::Plain, MARK_WIDTH), "⠐⠴⣄⠂⡒⠁");
        assert_eq!(spinner_label(&animator.message), "Resolving npm:express...");
        animator.set(&ResearchProgress {
            sequence: 2,
            stage: "ranking".into(),
            message: "Ranking.".into(),
        });
        animator.frame = 8;
        assert_eq!(animator.mark(30, Color::Plain, MARK_WIDTH), "⠀⠰⠶⠖⠀⠀");
        assert_eq!(spinner_label(&animator.message), "Ranking...");
        animator.set(&ResearchProgress {
            sequence: 4,
            stage: "completed".into(),
            message: "Ready".into(),
        });
        assert_eq!(animator.mark(30, Color::Plain, MARK_WIDTH), "⠀⠀⠰⠀⠀⠀");
        assert_eq!(spinner_label(&animator.message), "Ready");
        assert_eq!(opening(Some("untrusted\nmessage")), "Researching…");
    }
}

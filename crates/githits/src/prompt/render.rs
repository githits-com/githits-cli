use super::{Mode, Prompt};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

const MOVE: &str = "Up/Down move, Enter select, Esc cancel";
const TOGGLE: &str = "Up/Down move, Space toggle, a all, i invert,";
const SUBMIT: &str = "Enter confirm, Esc cancel";

// The last column can trigger automatic wrapping before the explicit newline.
// Split even long unbroken paths so the redraw counts physical rows.
fn lines(prefix: &str, text: &str, cols: usize) -> Vec<String> {
    let width = cols.saturating_sub(1).max(1);
    let prefix = if prefix.len() + 2 <= width {
        prefix
    } else {
        prefix.trim_start()
    };
    if !prefix.is_empty() && prefix.len() + 2 > width {
        let mut marker = lines("", prefix.trim_end(), cols);
        marker.extend(lines("", text, cols));
        return marker;
    }
    let indent = " ".repeat(prefix.len());
    let body = width - prefix.len();
    let mut result = Vec::new();
    for line in githits_tools::wrap_terminal_prose(text, body).lines() {
        let mut row = String::new();
        let mut used = 0;
        for c in line.chars() {
            let w = c.width().unwrap_or(0);
            if used + w > body && !row.is_empty() {
                result.push(row);
                row = String::new();
                used = 0;
            }
            row.push(c);
            used += w;
        }
        result.push(row);
    }
    for (i, row) in result.iter_mut().enumerate() {
        row.insert_str(0, if i == 0 { prefix } else { &indent });
    }
    result
}

impl Prompt {
    fn accent(&self, line: &mut String) {
        if self.color {
            *line = format!("\x1b[1;36m{line}\x1b[0m");
        }
    }

    pub(super) fn answer(&self, cols: usize) -> String {
        let answer = match self.mode {
            Mode::Confirm { .. } => if self.confirmed() { "Yes" } else { "No" }.to_owned(),
            Mode::Select => self.choices[self.focus].answer().to_owned(),
            Mode::Multi => {
                let names: Vec<_> = self.checked().map(|i| self.choices[i].answer()).collect();
                if names.is_empty() {
                    "None".to_owned()
                } else {
                    names.join(", ")
                }
            }
        };
        let mut result = lines("  ", &self.question, cols);
        for mut line in lines("    ", &answer, cols) {
            self.accent(&mut line);
            result.push(line);
        }
        result.join("\n")
    }

    fn option(&self, i: usize, cols: usize) -> Vec<String> {
        let choice = &self.choices[i];
        if let Some(reason) = &choice.disabled {
            return lines("  - ", &format!("{} ({reason})", choice.label), cols);
        }
        let prefix = match (self.focus == i, &self.mode, choice.checked) {
            (true, Mode::Multi, true) => "  > [x] ",
            (true, Mode::Multi, false) => "  > [ ] ",
            (false, Mode::Multi, true) => "    [x] ",
            (false, Mode::Multi, false) => "    [ ] ",
            (true, _, _) => "  > ",
            _ => "    ",
        };
        let mut rows = lines(prefix, &choice.label, cols);
        if self.focus == i {
            for row in &mut rows {
                self.accent(row);
            }
        }
        rows
    }

    pub(super) fn frame(&self, rows: usize, cols: usize) -> Vec<String> {
        let limit = rows.saturating_sub(1).max(1);
        if let Mode::Confirm {
            answer,
            input,
            invalid,
        } = &self.mode
        {
            let hint = if *answer { "(Y/n)" } else { "(y/N)" };
            // Reserve the entire suffix, including a typed answer, so the
            // question doesn't jump when the user types y or n.
            let mut question = if cols >= 13 {
                let mut question = lines("? ", &self.question, cols - 8);
                if let Some(last) = question.last_mut() {
                    last.push_str(&format!(" {hint}"));
                }
                question
            } else {
                lines("? ", &format!("{} {hint}", self.question), cols)
            };
            if !input.is_empty() {
                let mut line = question.pop().unwrap_or_default();
                let mut width = line.width();
                for c in std::iter::once(' ').chain(input.chars()) {
                    let w = c.width().unwrap_or(0);
                    if width + w >= cols {
                        question.push(line);
                        line = String::new();
                        width = 0;
                    }
                    line.push(c);
                    width += w;
                }
                question.push(line);
            }
            if *invalid {
                question.extend(lines("  ", "Type y or n, then press Enter.", cols));
            }
            return question.split_off(question.len().saturating_sub(limit));
        }
        let mut question = lines("? ", &self.question, cols);
        let mut hint = if matches!(self.mode, Mode::Multi) {
            // Keep the submit and cancel hints together when the line wraps.
            let separator = if TOGGLE.len() + SUBMIT.len() + 3 < cols {
                " "
            } else {
                "\n"
            };
            lines("  ", &format!("{TOGGLE}{separator}{SUBMIT}"), cols)
        } else {
            lines("  ", MOVE, cols)
        };
        let mut detail = self.choices[self.focus]
            .description
            .as_deref()
            .map(|s| lines("  ", s, cols))
            .unwrap_or_default();
        let options: Vec<_> = (0..self.choices.len())
            .map(|i| self.option(i, cols))
            .collect();
        let total: usize = options.iter().map(Vec::len).sum();
        let focused = options[self.focus].len();
        question.truncate(limit.saturating_sub(focused));
        let extra = limit.saturating_sub(question.len() + focused);
        if hint.len() > extra {
            hint.clear();
        }
        let reserve_range = total > focused && extra > 0;
        detail.truncate((extra - hint.len()).saturating_sub(usize::from(reserve_range)));
        let available = limit - question.len() - hint.len() - detail.len();
        let scroll = total > available;
        let range = scroll && available > focused;
        let budget = available - usize::from(range);
        let (mut first, mut end) = (self.focus, self.focus + 1);
        let mut free = budget.saturating_sub(focused);
        // Grow around the focus, keeping complete options on screen.
        loop {
            let above = first > 0 && options[first - 1].len() <= free;
            let below = end < options.len() && options[end].len() <= free;
            if above && (!below || self.focus - first < end - self.focus) {
                first -= 1;
                free -= options[first].len();
            } else if below {
                free -= options[end].len();
                end += 1;
            } else {
                break;
            }
        }
        question.extend(options[first..end].iter().flatten().take(budget).cloned());
        if range {
            let counter = format!("  {}-{end} of {}", first + 1, options.len());
            if counter.width() < cols {
                question.push(counter);
            }
        }
        if question.len() + detail.len() + hint.len() < limit {
            question.push(String::new());
        }
        question.extend(detail);
        question.extend(hint);
        question
    }
}

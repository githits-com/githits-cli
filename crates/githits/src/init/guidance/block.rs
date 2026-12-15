//! Recognize the managed instruction pair that setup would replace.

use super::GUIDANCE;
use crate::mcp_skill;
use std::ops::Range;

fn shipped(body: &str) -> bool {
    body == GUIDANCE.block
        || GUIDANCE
            .historical_block_hashes
            .contains(&mcp_skill::hash(body))
}

// Ranges exclude the line ending of the final marker. A fourth marker
// rules out the older installer's three-marker shape.
fn locate(text: &str) -> Option<Range<usize>> {
    let mut offset = 0;
    let marks: Vec<_> = text
        .split_inclusive('\n')
        .filter_map(|line| {
            let start = offset;
            offset += line.len();
            let content = line
                .strip_suffix("\r\n")
                .or_else(|| line.strip_suffix('\n'))
                .unwrap_or(line);
            (content == GUIDANCE.marker).then_some((start..start + content.len(), offset))
        })
        .take(4)
        .collect();
    let body = |i: usize| {
        text[marks[i].1..marks[i + 1].0.start]
            .strip_suffix('\n')
            .unwrap_or("")
            .trim_end_matches('\r')
    };
    match marks.len() {
        0 | 1 => None,
        3 if shipped(body(1)) && !shipped(body(0)) => Some(marks[1].0.start..marks[2].0.end),
        _ => Some(marks[0].0.start..marks[1].0.end),
    }
}

pub(super) fn current(source: &str) -> bool {
    let text = source.strip_prefix('\u{feff}').unwrap_or(source);
    let marker = &GUIDANCE.marker;
    locate(text).is_some_and(|pair| {
        text[pair].replace("\r\n", "\n") == format!("{marker}\n{}\n{marker}", GUIDANCE.block.trim())
    })
}

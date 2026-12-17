//! Locate the same owned lines for inspection, replacement and removal.

use super::GUIDANCE;
use crate::mcp_skill;
use std::ops::Range;

struct Markers {
    pair: Option<Range<usize>>,
    orphan: Option<usize>,
}

/// Whether a block body is a current or earlier CLI-only GitHits block.
fn is_cli(body: &str) -> bool {
    body == GUIDANCE.cli_block
        || GUIDANCE
            .historical_cli_block_hashes
            .contains(&mcp_skill::hash(body))
}

fn shipped(body: &str) -> bool {
    body == GUIDANCE.block
        || GUIDANCE
            .historical_block_hashes
            .contains(&mcp_skill::hash(body))
        || is_cli(body)
}

fn body(cli: bool) -> &'static str {
    if cli {
        &GUIDANCE.cli_block
    } else {
        &GUIDANCE.block
    }
}

/// Body between the markers of an owned pair, with normalized line endings.
fn pair_body(pair: &str) -> String {
    let marker = &GUIDANCE.marker;
    let text = pair.replace("\r\n", "\n");
    text.strip_prefix(marker.as_str())
        .and_then(|rest| rest.strip_suffix(marker.as_str()))
        .unwrap_or_default()
        .trim()
        .to_owned()
}

/// CLI-only setup keeps any existing block that is not a CLI block, so a
/// configured MCP block or a block the user edited wins.
fn kept(pair: &str, cli: bool) -> bool {
    cli && !is_cli(&pair_body(pair))
}

// Ranges exclude the line ending of the final marker. A fourth marker
// rules out the older installer's three-marker shape.
fn locate(text: &str) -> Markers {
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
    let pair = match marks.len() {
        0 | 1 => None,
        3 if shipped(body(1)) && !shipped(body(0)) => Some(marks[1].0.start..marks[2].0.end),
        _ => Some(marks[0].0.start..marks[1].0.end),
    };
    Markers {
        pair,
        orphan: (marks.len() == 1).then(|| marks[0].0.start),
    }
}

fn block(eol: &str, cli: bool) -> String {
    let marker = &GUIDANCE.marker;
    format!(
        "{marker}{eol}{}{eol}{marker}",
        body(cli).trim().replace('\n', eol)
    )
}

pub(super) fn current(source: &str, cli: bool) -> bool {
    let text = source.strip_prefix('\u{feff}').unwrap_or(source);
    locate(text).pair.is_some_and(|pair| {
        text[pair.clone()].replace("\r\n", "\n") == block("\n", cli) || kept(&text[pair], cli)
    })
}

fn ending(text: &str) -> &'static str {
    if text
        .split_once('\n')
        .is_some_and(|(first, _)| first.ends_with('\r'))
    {
        "\r\n"
    } else {
        "\n"
    }
}

pub(super) fn install(source: &str, vscode: bool, cli: bool) -> Option<String> {
    let text = source.strip_prefix('\u{feff}').unwrap_or(source);
    let bom = &source[..source.len() - text.len()];
    let marks = locate(text);
    if let Some(pair) = marks.pair {
        if text[pair.clone()].replace("\r\n", "\n") == block("\n", cli)
            || kept(&text[pair.clone()], cli)
        {
            return None;
        }
        let replacement = block(ending(&text[pair.clone()]), cli);
        return Some(format!(
            "{bom}{}{}{}",
            &text[..pair.start],
            replacement,
            &text[pair.end..]
        ));
    }
    let eol = ending(text);
    let content = block(eol, cli);
    if let Some(at) = marks.orphan {
        return Some(format!("{bom}{}{content}{eol}{}", &text[..at], &text[at..]));
    }
    let header = if cli {
        &GUIDANCE.cli_vscode_header
    } else {
        &GUIDANCE.vscode_header
    };
    let mut result = if vscode && text.trim().is_empty() {
        format!("{bom}{}", header.trim().replace('\n', eol))
    } else {
        source.to_owned()
    };
    if result.len() > bom.len() {
        if !result.ends_with('\n') {
            result.push_str(eol);
        }
        if !result.trim_start_matches('\u{feff}').trim().is_empty() {
            result.push_str(eol);
        }
    }
    Some(format!("{result}{content}{eol}"))
}

fn without_eol(text: &str) -> &str {
    text.strip_suffix("\r\n")
        .or_else(|| text.strip_suffix('\n'))
        .unwrap_or(text)
}

pub(super) fn remove(source: &str, vscode: bool) -> Option<String> {
    let text = source.strip_prefix('\u{feff}').unwrap_or(source);
    let bom = &source[..source.len() - text.len()];
    let pair = locate(text).pair?;
    let mut before = &text[..pair.start];
    let tail = &text[pair.end..];
    let after = tail
        .strip_prefix("\r\n")
        .or_else(|| tail.strip_prefix('\n'))
        .unwrap_or(tail);
    // Keep the paragraph break if the user wrote directly below the block.
    if (after.is_empty() || after.starts_with('\n') || after.starts_with("\r\n"))
        && without_eol(before).ends_with('\n')
    {
        before = without_eol(before);
    }
    let remaining = format!("{before}{after}");
    // Either setup may have created the file, so both GitHits headers count.
    let only_header = || {
        let rest = remaining.replace("\r\n", "\n");
        [&GUIDANCE.vscode_header, &GUIDANCE.cli_vscode_header]
            .iter()
            .any(|header| rest.trim() == header.trim())
    };
    if remaining.trim().is_empty() || (vscode && only_header()) {
        return Some(String::new());
    }
    Some(format!("{bom}{remaining}"))
}

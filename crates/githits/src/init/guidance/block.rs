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

/// Text between a pair's marker lines, without the two delimiting line endings
/// and with LF line endings. Other whitespace is kept, so an edited block does
/// not match shipped text.
fn pair_body(pair: &str) -> String {
    let marker = &GUIDANCE.marker;
    let text = pair.replace("\r\n", "\n");
    let inner = text
        .strip_prefix(marker.as_str())
        .and_then(|rest| rest.strip_suffix(marker.as_str()))
        .unwrap_or_default();
    let inner = inner.strip_prefix('\n').unwrap_or(inner);
    inner.strip_suffix('\n').unwrap_or(inner).to_owned()
}

fn header(cli: bool) -> &'static str {
    if cli {
        &GUIDANCE.cli_vscode_header
    } else {
        &GUIDANCE.vscode_header
    }
}

/// When a VS Code file starts with only a GitHits-supplied header that differs
/// from the wanted one, return the replacement prefix. Customized front matter
/// is kept.
fn header_replacement(prefix: &str, vscode: bool, cli: bool, eol: &str) -> Option<String> {
    let current = prefix.replace("\r\n", "\n");
    let current = current.trim();
    let wanted = header(cli).trim();
    let ours = [header(false).trim(), header(true).trim()].contains(&current);
    (vscode && ours && current != wanted)
        .then(|| format!("{}{eol}{eol}", wanted.replace('\n', eol)))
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
    // Compare with LF endings: shipped bodies span several lines.
    let body = |i: usize| {
        text[marks[i].1..marks[i + 1].0.start]
            .strip_suffix('\n')
            .unwrap_or("")
            .trim_end_matches('\r')
            .replace("\r\n", "\n")
    };
    let pair = match marks.len() {
        0 | 1 => None,
        3 if shipped(&body(1)) && !shipped(&body(0)) => Some(marks[1].0.start..marks[2].0.end),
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

pub(super) fn current(source: &str, vscode: bool, cli: bool) -> bool {
    install(source, vscode, cli).is_none()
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
        if kept(&text[pair.clone()], cli) {
            return None;
        }
        let eol = ending(&text[pair.clone()]);
        let prefix = header_replacement(&text[..pair.start], vscode, cli, eol);
        if text[pair.clone()].replace("\r\n", "\n") == block("\n", cli) && prefix.is_none() {
            return None;
        }
        return Some(format!(
            "{bom}{}{}{}",
            prefix.as_deref().unwrap_or(&text[..pair.start]),
            block(eol, cli),
            &text[pair.end..]
        ));
    }
    let eol = ending(text);
    let content = block(eol, cli);
    if let Some(at) = marks.orphan {
        return Some(format!("{bom}{}{content}{eol}{}", &text[..at], &text[at..]));
    }
    let mut result = if vscode && text.trim().is_empty() {
        format!("{bom}{}", header(cli).trim().replace('\n', eol))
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

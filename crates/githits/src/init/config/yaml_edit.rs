//! Source ranges for Hermes YAML. Keep the existing document byte-for-byte
//! outside the affected entries. Render only fields from the host catalog.
use super::Value;
use granit_parser::{Event, Parser, ScalarStyle};
use std::ops::Range;

type Patch = (Range<usize>, String);

struct Node {
    span: Range<usize>,
    scalar: Option<String>,
    mapping: bool,
    block: bool,
    keeps_newlines: bool,
    children: Vec<Node>,
}

fn line(s: &str, at: usize) -> usize {
    s[..at].rfind('\n').map_or(0, |i| i + 1)
}

fn after_line(s: &str, at: usize) -> usize {
    s[at..].find('\n').map_or(s.len(), |i| at + i + 1)
}

fn indent(s: &str, at: usize) -> &str {
    let prefix = &s[line(s, at)..at];
    &prefix[..prefix.len() - prefix.trim_start_matches(' ').len()]
}

// Event offsets count Unicode scalar values. Only collection boundaries and
// scalar keys are needed. Block collections end before standalone comments.
fn document(s: &str) -> Option<Node> {
    let offsets = s
        .char_indices()
        .map(|(i, _)| i)
        .chain([s.len()])
        .collect::<Vec<_>>();
    let mut stack = Vec::<Node>::new();
    let mut root = None;
    for event in Parser::new_from_str(s) {
        let (e, span) = event.ok()?;
        let finish = *offsets.get(span.end.index())?;
        let span = *offsets.get(span.start.index())?..finish;
        let mut node = Node {
            span,
            scalar: None,
            mapping: false,
            block: false,
            keeps_newlines: false,
            children: Vec::new(),
        };
        match e {
            Event::MappingStart { .. } | Event::SequenceStart { .. } => {
                node.mapping = matches!(e, Event::MappingStart { .. });
                node.block = node.span.is_empty();
                stack.push(node);
                continue;
            }
            Event::MappingEnd { .. } | Event::SequenceEnd { .. } => {
                node = stack.pop()?;
                node.span.end = if node.block {
                    let last = node.children.last()?;
                    node.keeps_newlines = last.keeps_newlines;
                    let mut end = last.span.end;
                    // For a colonless explicit key the parser emits its implicit
                    // null at the next sibling, past any intervening comments.
                    if node.mapping && last.span.is_empty() && !s[end..].starts_with(':') {
                        let key = node.children.iter().rev().nth(1)?;
                        if punctuation(s, key.span.end, end, ':').is_none() {
                            end = key.span.end;
                        }
                    }
                    if s[..end].ends_with('\n') {
                        end
                    } else {
                        after_line(s, end)
                    }
                } else {
                    finish
                };
            }
            Event::Scalar { value, style, .. } => {
                // A block scalar span can include the indentation of the next
                // comment or sibling. Only keep extra newlines when the
                // scalar itself retains them (the YAML "+" chomping mode).
                if matches!(
                    style,
                    ScalarStyle::Literal { .. } | ScalarStyle::Folded { .. }
                ) {
                    // A |+ or >+ scalar absorbs blank lines after a removed sibling.
                    // The parser starts at the content, or at the header itself
                    // when the body contains only line breaks at EOF.
                    let header = if value.trim().is_empty()
                        && s[node.span.start..].starts_with(['|', '>'])
                    {
                        &s[..after_line(s, node.span.start)]
                    } else {
                        &s[..line(s, node.span.start)]
                    }
                    .trim_end();
                    node.keeps_newlines = header
                        .lines()
                        .next_back()
                        .and_then(|row| {
                            row.split_whitespace()
                                .take_while(|word| !word.starts_with('#'))
                                .last()
                        })
                        .is_some_and(|indicator| {
                            indicator.starts_with(['|', '>']) && indicator.contains('+')
                        });
                    let text = &s[..finish];
                    node.span.end = if value.is_empty() || node.keeps_newlines {
                        text.trim_end_matches([' ', '\t']).len()
                    } else {
                        text.trim_end_matches([' ', '\t', '\r', '\n']).len()
                    };
                }
                node.scalar = Some(value.into_owned());
            }
            Event::Alias { .. } => {}
            _ => continue,
        }
        if let Some(parent) = stack.last_mut() {
            parent.children.push(node);
        } else if root.replace(node).is_some() {
            return None;
        }
    }
    root
}

// The catalog only emits plain YAML scalars. The transaction verifies
// the parsed result against the complete intended document before writing.
fn flow(value: &Value) -> String {
    match value {
        Value::Array(values) => format!(
            "[ {} ]",
            values.iter().map(flow).collect::<Vec<_>>().join(", ")
        ),
        Value::Object(map) => format!(
            "{{ {} }}",
            map.iter()
                .map(|(k, v)| format!("{k}: {}", flow(v)))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        Value::String(value) => value.clone(),
        _ => value.to_string(),
    }
}

fn block(value: &Value, pad: &str, unit: usize, nl: &str) -> String {
    let next = format!("{pad}{}", " ".repeat(unit));
    let sep = format!("{nl}{pad}");
    match value {
        Value::Array(values) => values
            .iter()
            .map(|v| format!("- {}", flow(v)))
            .collect::<Vec<_>>()
            .join(&sep),
        Value::Object(map) => map
            .iter()
            .map(|(k, v)| {
                if v.is_array() || v.is_object() {
                    format!("{k}:{nl}{next}{}", block(v, &next, unit, nl))
                } else {
                    format!("{k}: {}", flow(v))
                }
            })
            .collect::<Vec<_>>()
            .join(&sep),
        _ => flow(value),
    }
}

struct Pair<'a> {
    key: &'a Node,
    value: &'a Node,
    start: usize,
    colon: Option<usize>,
    end: usize,
    comma: Option<usize>,
}

fn punctuation(s: &str, start: usize, end: usize, needle: char) -> Option<usize> {
    let mut at = start;
    while at < end {
        let row = &s[at..after_line(s, at).min(end)];
        if let Some(i) = row.split('#').next()?.find(needle) {
            return Some(at + i);
        }
        at += row.len();
    }
    None
}

fn pairs<'a>(s: &str, node: &'a Node) -> Option<Vec<Pair<'a>>> {
    if !node.mapping {
        return None;
    }
    let mut entries = Vec::new();
    let mut previous = node.span.start;
    let (members, _) = node.children.as_chunks::<2>();
    for (i, [key, value]) in members.iter().enumerate() {
        // An explicit key indicator can occupy a separate line.
        let start = punctuation(s, previous, key.span.start, '?').unwrap_or(key.span.start);
        let stop = members
            .get(i + 1)
            .map_or(node.span.end, |[next, _]| next.span.start);
        let implicit = value.span.is_empty();
        let colon = punctuation(
            s,
            key.span.end,
            if implicit { stop } else { value.span.start },
            ':',
        );
        let end = if implicit {
            colon.map_or(key.span.end, |i| i + 1)
        } else {
            value.span.end
        };
        let comma = if node.block {
            None
        } else {
            punctuation(s, end, stop, ',')
        };
        previous = end;
        entries.push(Pair {
            key,
            value,
            start,
            colon,
            end,
            comma,
        });
    }
    Some(entries)
}

fn set_value(s: &str, pair: &Pair, value: &Value, unit: usize, nl: &str) -> Patch {
    let mut span = pair.value.span.clone();
    if span.is_empty() {
        let at = pair.end;
        let sep = if pair.colon.is_some() { " " } else { ": " };
        return (at..at, format!("{sep}{}", flow(value)));
    }
    let text = if pair.value.block {
        span.end = after_comments(s, span.end, indent(s, pair.start));
        let mut text = block(value, indent(s, span.start), unit, nl);
        if s[..span.end].ends_with('\n') {
            text.push_str(nl);
        }
        text
    } else if pair.colon.is_some_and(|colon| colon + 1 == span.start) {
        // A compact quoted JSON key becomes a plain YAML key on update.
        // Separate its colon from the new flow mapping.
        format!(" {}", flow(value))
    } else {
        flow(value)
    };
    (span, text)
}

// Comments deeper than the key belong to this field. Stop at a sibling comment.
fn after_comments(s: &str, mut end: usize, pad: &str) -> usize {
    let mut cursor = end;
    while s[..cursor].ends_with('\n') && cursor < s.len() {
        let next = after_line(s, cursor);
        let row = &s[cursor..next];
        cursor = next;
        if row.trim().is_empty() {
            continue;
        }
        if !row.strip_prefix(pad).is_some_and(|tail| {
            tail.starts_with(' ') && tail.trim_start_matches(' ').starts_with('#')
        }) {
            break;
        }
        end = cursor;
    }
    end
}

fn append(
    s: &str,
    map: &Node,
    items: &[Pair],
    entry: &Value,
    unit: usize,
    nl: &str,
    edits: &mut Vec<Patch>,
) {
    let start = map.span.start;
    let end = map.span.end;
    if map.block {
        let pad = indent(s, start);
        let end = after_comments(s, end, pad);
        let text = format!("{pad}{}", block(entry, pad, unit, nl));
        edits.push((
            end..end,
            if s[..end].ends_with('\n') {
                format!("{text}{nl}")
            } else {
                format!("{nl}{text}")
            },
        ));
        return;
    }
    let close = end - 1;
    let last = items.last();
    let trailing = last.and_then(|m| m.comma);
    if let Some(last) = last
        && trailing.is_none()
    {
        edits.push((last.end..last.end, ",".into()));
    }
    let mut text = flow(entry);
    text = text[2..text.len() - 2].to_owned();
    if trailing.is_some() {
        text.push(',');
    }
    let row = line(s, close);
    if row > start && s[row..close].trim().is_empty() {
        let pad = if let Some(last) = last
            && line(s, last.key.span.start) > start
        {
            indent(s, last.key.span.start).to_owned()
        } else {
            format!("{}{}", &s[row..close], " ".repeat(unit))
        };
        let at = after_line(s, trailing.or(last.map(|p| p.end)).unwrap_or(start));
        edits.push((at..at, format!("{pad}{text}{nl}")));
    } else {
        let at = s[..close].trim_end().len();
        if last.is_some() {
            text.insert(0, ' ');
        }
        edits.push((at..at, text));
    }
}

fn gap(s: &str, at: usize) -> usize {
    let tail = s[at..].trim_start_matches([' ', '\t']);
    s.len() - tail.len()
}

fn comment_start(s: &str, at: usize) -> usize {
    let end = gap(s, at);
    if s[end..].starts_with('#') { end } else { at }
}

fn key_comments(s: &str, pair: &Pair, nl: &str) -> String {
    let Some(colon) = pair.colon else {
        return String::new();
    };
    if pair.value.span.start <= colon {
        return String::new();
    }
    s[colon + 1..pair.value.span.start]
        .lines()
        .filter_map(|line| {
            // An anchor or tag can precede the comment and contain its own '#'.
            line.match_indices('#')
                .map(|(i, _)| i)
                .find(|&i| i == 0 || line[..i].ends_with([' ', '\t']))
                .map(|i| &line[i..])
        })
        .collect::<Vec<_>>()
        .join(&format!("{nl}{}", indent(s, pair.start)))
}

fn remove_block(s: &str, p: &Pair, empty: bool, nl: &str) -> Patch {
    let mut end = after_comments(s, p.end, indent(s, p.start));
    if s[..end].ends_with('\n') {
        end -= 1;
        if s[..end].ends_with('\r') {
            end -= 1;
        }
    }
    let comments = key_comments(s, p, nl);
    if !comments.is_empty() {
        let prefix = if empty { "{} " } else { "" };
        return (p.start..end, format!("{prefix}{comments}"));
    }
    if empty {
        return (p.start..end, "{}".into());
    }
    let suffix = gap(s, end);
    if suffix == s.len() || s[suffix..].starts_with(['\r', '\n']) {
        let stop = after_comments(s, after_line(s, suffix), indent(s, p.start));
        (line(s, p.start)..stop, String::new())
    } else {
        (p.start..comment_start(s, end), String::new())
    }
}

fn remove_flow(
    s: &str,
    map: &Node,
    items: &[Pair],
    removed: &[bool],
    nl: &str,
    edits: &mut Vec<Patch>,
) {
    let mut last_kept = None;
    for (i, p) in items.iter().enumerate() {
        if !removed[i] {
            last_kept = Some(i);
            continue;
        }
        let row = line(s, p.start);
        let own_line = row > map.span.start && s[row..p.start].trim().is_empty();
        let through = if let Some(comma) = p.comma {
            if gap(s, p.end) == comma {
                comma + 1
            } else {
                edits.push((comma..comma + 1, String::new()));
                p.end
            }
        } else {
            p.end
        };
        let ends_line = s[gap(s, through)..].starts_with(['\r', '\n']);
        let mut comments = key_comments(s, p, nl);
        if !comments.is_empty() {
            if !ends_line {
                comments.push_str(nl);
                comments.push_str(indent(s, p.start));
            }
            edits.push((p.start..through, comments));
        } else if own_line && ends_line {
            edits.push((row..after_line(s, through), String::new()));
        } else {
            let before = s[..p.start].trim_end_matches([' ', '\t']);
            let start = if before.ends_with(',') {
                before.len()
            } else {
                p.start
            };
            let end = if own_line {
                comment_start(s, through)
            } else {
                through
            };
            edits.push((start..end, String::new()));
        }
        if last_kept.is_none()
            && let Some(comma) = p.comma
            && let Some(next) = items.get(i + 1)
            && !removed[i + 1]
            && gap(s, comma + 1) == next.key.span.start
        {
            edits.push((comma + 1..next.key.span.start, String::new()));
        }
    }
    if items.last().is_some_and(|p| p.comma.is_none())
        && let Some(last) = last_kept
        && let Some(comma) = items[last].comma
    {
        edits.push((comma..comma + 1, String::new()));
    }
}

// Rename only the key. A sibling may reference an anchor inside the value.
pub(super) fn rename(source: &str, key: &str, name: &str) -> Option<String> {
    let s = source.strip_prefix('\u{feff}').unwrap_or(source);
    let root = document(s)?;
    let servers = pairs(s, &root)?
        .into_iter()
        .find(|p| p.key.scalar.as_deref() == Some(key))?
        .value;
    let field = pairs(s, servers)?.into_iter().find(|p| {
        p.key
            .scalar
            .as_ref()
            .is_some_and(|k| k.eq_ignore_ascii_case(name))
    })?;
    let span = field.key.span.clone();
    let quote = match s[span.clone()].chars().next()? {
        '"' => "\"",
        '\'' => "'",
        _ => "",
    };
    Some(format!(
        "{}{}{}{}{}",
        &source[..source.len() - s.len() + span.start],
        quote,
        name,
        quote,
        &s[span.end..]
    ))
}

pub(super) fn edit(
    source: &str,
    key: &str,
    name: &str,
    replacement: Option<&Value>,
) -> Option<String> {
    let s = source.strip_prefix('\u{feff}').unwrap_or(source);
    let bom = &source[..source.len() - s.len()];
    let nl = if s.contains("\r\n") { "\r\n" } else { "\n" };
    let entry = serde_json::json!({(name):replacement});
    let section = serde_json::json!({(key):entry});
    if s.trim().is_empty() {
        return Some(format!("{bom}{}{nl}", block(&section, "", 2, nl)));
    }
    let root = document(s)?;
    let fields = pairs(s, &root)?;
    let unit = fields
        .iter()
        .find_map(|p| {
            if !p.value.mapping || !p.value.block {
                return None;
            }
            let width = indent(s, p.value.span.start)
                .len()
                .checked_sub(indent(s, p.key.span.start).len())?;
            (width > 0).then_some(width)
        })
        .unwrap_or(2);
    let mut edits = Vec::<Patch>::new();
    let mut scalar_end = None;
    if let Some(parent) = fields.iter().find(|p| p.key.scalar.as_deref() == Some(key)) {
        let map = parent.value;
        if map.mapping {
            let items = pairs(s, map)?;
            let mut selected = items
                .iter()
                .map(|p| {
                    p.key
                        .scalar
                        .as_ref()
                        .is_some_and(|k| k.eq_ignore_ascii_case(name))
                })
                .collect::<Vec<_>>();
            if let Some(first) = selected.iter().position(|b| *b) {
                if let Some(value) = replacement {
                    let p = &items[first];
                    edits.push((p.key.span.clone(), name.into()));
                    edits.push(set_value(s, p, value, unit, nl));
                    selected[first] = false;
                }
                if map.block {
                    let empty = selected.iter().all(|b| *b);
                    // Track the end of a surviving scalar across contiguous
                    // removals so its original trailing newlines stay intact.
                    for (i, p) in items.iter().enumerate() {
                        if !selected[i] {
                            scalar_end = p.value.keeps_newlines.then_some(p.end);
                            continue;
                        }
                        let (mut span, text) = remove_block(s, p, empty && i == 0, nl);
                        if Some(span.start) == scalar_end && text.is_empty() {
                            while span.end < s.len()
                                && s[gap(s, span.end)..].starts_with(['\r', '\n'])
                            {
                                span.end = after_line(s, span.end);
                            }
                            scalar_end = Some(span.end);
                        }
                        edits.push((span, text));
                    }
                } else {
                    remove_flow(s, map, &items, &selected, nl, &mut edits);
                }
            } else if replacement.is_some() {
                append(s, map, &items, &entry, unit, nl, &mut edits);
            }
        } else if replacement.is_some() {
            edits.push(set_value(s, parent, &entry, unit, nl));
        }
    } else if replacement.is_some() {
        append(s, &root, &fields, &section, unit, nl, &mut edits);
    }
    let mut result = s.to_owned();
    // Stable order puts the comma before the new member at a shared offset.
    edits.sort_by_key(|(span, _)| span.start);
    let mut boundary = result.len();
    for (span, text) in edits.into_iter().rev() {
        if span.end > boundary {
            return None;
        }
        boundary = span.start;
        result.replace_range(span, &text);
    }
    if scalar_end != Some(s.len())
        && replacement.is_none()
        && !s.ends_with('\n')
        && result.ends_with('\n')
    {
        result.pop();
        if result.ends_with('\r') {
            result.pop();
        }
    }
    Some(format!("{bom}{result}"))
}

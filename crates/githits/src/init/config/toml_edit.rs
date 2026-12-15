//! Localized Codex TOML edits. Parser events distinguish real keys, commas and
//! statement boundaries from punctuation inside strings, arrays and comments.
use super::Value;
use std::ops::Range;
use toml_parser::parser::{Event, EventKind::*, parse_document};

type Patch = (Range<usize>, String);

fn range(events: &[Event]) -> Option<Range<usize>> {
    Some(events.first()?.span().start()..events.last()?.span().end())
}

// Only decode quoted keys. A dot inside a quoted key is part of that key.
fn keys(source: &str, events: &[Event]) -> Option<Vec<String>> {
    events
        .iter()
        .filter(|e| e.kind() == SimpleKey)
        .map(|event| {
            let span = event.span();
            let raw = &source[span.start()..span.end()];
            if raw.starts_with(['"', '\'']) {
                toml::from_str::<toml::Table>(&format!("{raw}=0"))
                    .ok()?
                    .into_iter()
                    .next()
                    .map(|(key, _)| key)
            } else {
                Some(raw.to_owned())
            }
        })
        .collect()
}

// Codex entries contain strings and arrays of strings. The TS writer pads
// arrays in standard tables but uses compact arrays in inline tables.
fn fields(value: &Value, inline: bool) -> Option<String> {
    let mut fields = Vec::new();
    for (key, value) in value.as_object()? {
        let text = match value {
            Value::String(_) => value.to_string(),
            Value::Array(values) => {
                let elements = values
                    .iter()
                    .map(Value::to_string)
                    .collect::<Vec<_>>()
                    .join(", ");
                if inline {
                    format!("[{elements}]")
                } else {
                    format!("[ {elements} ]")
                }
            }
            _ => return None,
        };
        fields.push(if inline {
            format!("{key:?} = {text}")
        } else {
            format!("{key} = {text}")
        });
    }
    Some(fields.join(if inline { ", " } else { "\n" }))
}

struct Member {
    span: Range<usize>,
    comma: Option<Range<usize>>,
    remove: bool,
}

fn inline_edits(
    source: &str,
    events: &[Event],
    name: &str,
    replacement: Option<&Value>,
    patches: &mut Vec<Patch>,
) -> Option<()> {
    let close = events.last()?.span().start();
    let mut members = Vec::<Member>::new();
    let mut depth = 0;
    let mut start = 1;
    for (i, event) in events.iter().enumerate().skip(1) {
        match event.kind() {
            InlineTableOpen | ArrayOpen => depth += 1,
            ValueSep | InlineTableClose if depth == 0 => {
                let part = &events[start..i];
                if !part.is_empty() {
                    let equals = part.iter().position(|e| e.kind() == KeyValSep)?;
                    let key = keys(source, &part[..equals])?;
                    members.push(Member {
                        span: range(part)?,
                        comma: (event.kind() == ValueSep)
                            .then(|| event.span().start()..event.span().end()),
                        remove: key.first()?.eq_ignore_ascii_case(name),
                    });
                }
                start = i + 1;
            }
            InlineTableClose | ArrayClose => depth -= 1,
            _ => {}
        }
    }
    if let Some(value) = replacement {
        let entry = format!("{name:?} = {{ {} }}", fields(value, true)?);
        if let Some(first) = members.iter_mut().find(|m| m.remove) {
            first.remove = false;
            patches.push((first.span.clone(), entry));
        } else {
            let prefix = if members.last().is_some_and(|m| m.comma.is_none()) {
                ", "
            } else {
                ""
            };
            patches.push((close..close, format!("{prefix}{entry}")));
        }
    }
    // A final removed run owns the preceding comma. Other runs own their
    // following comma, leaving the neighboring member and its spacing alone.
    let mut i = 0;
    while i < members.len() {
        if !members[i].remove {
            i += 1;
            continue;
        }
        let first = i;
        while i + 1 < members.len() && members[i + 1].remove {
            i += 1;
        }
        let start = if first > 0 && i + 1 == members.len() {
            let comma = members[first - 1].comma.clone()?;
            if source[comma.end..members[first].span.start].contains('#') {
                // A comment after the separator can belong to the retained
                // server. Remove its comma separately to leave the gap intact.
                patches.push((comma, String::new()));
                members[first].span.start
            } else {
                comma.start
            }
        } else {
            members[first].span.start
        };
        let end = members[i]
            .comma
            .as_ref()
            .map_or(members[i].span.end, |c| c.end);
        patches.push((start..end, String::new()));
        i += 1;
    }
    Some(())
}

fn statement(source: &str, span: Range<usize>) -> Range<usize> {
    let end = source[span.end..]
        .find('\n')
        .map_or(source.len(), |i| span.end + i + 1);
    if source[span.end..end].trim_start().starts_with('#') {
        return span;
    }
    let start = source[..span.start].rfind('\n').map_or(0, |i| i + 1);
    start..end
}

pub(super) fn edit(
    source: &str,
    key: &str,
    name: &str,
    replacement: Option<&Value>,
) -> Option<String> {
    let body = source.strip_prefix('\u{feff}').unwrap_or(source);
    let mut events = Vec::<Event>::new();
    let mut error = None;
    let tokens = toml_parser::Source::new(body).lex().collect::<Vec<_>>();
    parse_document(&tokens, &mut events, &mut error);
    if error.is_some() {
        return None;
    }
    let mut depth = 0;
    events.retain(|e| match e.kind() {
        Whitespace | Comment => false,
        Newline => depth == 0,
        ArrayOpen | InlineTableOpen => {
            depth += 1;
            true
        }
        ArrayClose | InlineTableClose => {
            depth -= 1;
            true
        }
        _ => true,
    });
    let mut patches = Vec::new();
    let mut table = Vec::new();
    let mut inline = false;
    for line in events
        .split(|e| e.kind() == Newline)
        .filter(|line| !line.is_empty())
    {
        let path = if matches!(line[0].kind(), StdTableOpen | ArrayTableOpen) {
            table = keys(body, line)?;
            table.clone()
        } else {
            let equals = line.iter().position(|e| e.kind() == KeyValSep)?;
            let mut path = table.clone();
            path.extend(keys(body, &line[..equals])?);
            let value = &line[equals + 1..];
            if path == [key] && value.first()?.kind() == InlineTableOpen {
                inline = true;
                inline_edits(body, value, name, replacement, &mut patches)?;
            }
            path
        };
        if path.first().is_some_and(|k| k == key)
            && path.get(1).is_some_and(|k| k.eq_ignore_ascii_case(name))
        {
            patches.push((statement(body, range(line)?), String::new()));
        }
    }
    let mut content = body.to_owned();
    patches.sort_by_key(|(span, _)| span.start);
    for (span, text) in patches.into_iter().rev() {
        content.replace_range(span, &text);
    }
    let append = match replacement {
        Some(value) if !inline => Some(format!("[{key}.{name}]\n{}\n", fields(value, false)?)),
        None if !toml::from_str::<toml::Table>(&content)
            .ok()?
            .contains_key(key) =>
        {
            Some(format!("[{key:?}]\n"))
        }
        _ => None,
    };
    if let Some(text) = append {
        let newline = if body.contains("\r\n") { "\r\n" } else { "\n" };
        if !content.is_empty() && !content.ends_with('\n') {
            content.push_str(newline);
        }
        content.push_str(&text.replace('\n', newline));
    }
    if body.len() != source.len() {
        content.insert(0, '\u{feff}');
    }
    Some(content)
}

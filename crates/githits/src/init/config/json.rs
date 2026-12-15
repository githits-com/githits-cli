//! JSON/JSONC edits use byte ranges from the original document. Only the new
//! value is formatted. Punctuation inside strings and comments is never a token.

use super::{JSON_OPTIONS, Value};
use jsonc_parser::ast::{Object, ObjectProp};
use jsonc_parser::common::Ranged;
use jsonc_parser::tokens::{Token, TokenAndRange};
use serde::Serialize;
use std::ops::Range;

type Patch = (Range<usize>, String);

struct Document<'a> {
    text: &'a str,
    tokens: Vec<TokenAndRange<'a>>,
    newline: &'a str,
    unit: &'a str,
}

fn line_start(text: &str, pos: usize) -> usize {
    text[..pos].rfind(['\r', '\n']).map_or(0, |i| i + 1)
}

fn indent(text: &str, pos: usize) -> &str {
    let line = &text[line_start(text, pos)..pos];
    &line[..line.len() - line.trim_start_matches([' ', '\t']).len()]
}

fn unit<'a>(text: &'a str, map: &Object<'_>) -> Option<&'a str> {
    let base = indent(text, map.range.start).len();
    map.properties.iter().find_map(|prop| {
        indent(text, prop.range.start)
            .get(base..)
            .filter(|s| !s.is_empty())
    })
}

fn inline(value: &Value, spaced: bool) -> String {
    if !spaced {
        return value.to_string();
    }
    let mut result = String::new();
    for line in serde_json::to_string_pretty(value).unwrap().lines() {
        if result.ends_with(',') {
            result.push(' ');
        }
        result.push_str(line.trim_start());
    }
    result
}

impl Document<'_> {
    fn next_token(&self, pos: usize) -> Option<&TokenAndRange<'_>> {
        self.tokens
            .get(self.tokens.partition_point(|token| token.range.start < pos))
    }

    fn comma(&self, prop: &ObjectProp<'_>) -> Option<usize> {
        self.next_token(prop.range.end)
            .filter(|t| matches!(t.token, Token::Comma))
            .map(|t| t.range.start)
    }

    fn colon(&self, prop: &ObjectProp<'_>) -> usize {
        let token = self
            .next_token(prop.name.range().end)
            .expect("parsed property has a colon");
        debug_assert!(matches!(token.token, Token::Colon));
        token.range.start
    }

    fn spaced(&self, prop: &ObjectProp<'_>) -> bool {
        self.text.as_bytes()[self.colon(prop) + 1] == b' '
    }

    fn multiline(&self, value: &Value, padding: &str) -> String {
        let mut bytes = Vec::new();
        let fmt = serde_json::ser::PrettyFormatter::with_indent(self.unit.as_bytes());
        value
            .serialize(&mut serde_json::Serializer::with_formatter(&mut bytes, fmt))
            .unwrap();
        String::from_utf8(bytes)
            .unwrap()
            .replace('\n', &format!("{}{padding}", self.newline))
    }

    fn append(&self, parent: &Object<'_>, name: &str, value: &Value, edits: &mut Vec<Patch>) {
        let text = self.text;
        let last = parent.properties.last();
        let close = parent.range.end - 1;
        let start = line_start(text, close);
        let trailing = last.and_then(|p| self.comma(p)).is_some();
        if let Some(p) = last.filter(|_| !trailing) {
            let end = p.range.end;
            edits.push((end..end, ",".into()));
        }
        let name = serde_json::to_string(name).unwrap();
        let suffix = if trailing { "," } else { "" };
        if start > parent.range.start && text[start..close].trim_matches([' ', '\t']).is_empty() {
            let padding = last.map_or_else(
                || format!("{}{}", &text[start..close], self.unit),
                |p| indent(text, p.range.start).to_owned(),
            );
            let body = self.multiline(value, &padding);
            edits.push((
                start..start,
                format!("{padding}{name}: {body}{suffix}{}", self.newline),
            ));
        } else {
            let spaced = last.is_some_and(|p| self.spaced(p));
            let space = if spaced { " " } else { "" };
            let gap = last
                .and_then(|p| {
                    let before = &text[parent.range.start..p.range.start];
                    let prefix = before.trim_end_matches([' ', '\t']);
                    prefix.ends_with(',').then_some(&before[prefix.len()..])
                })
                .unwrap_or(space);
            let open = parent.range.start + 1;
            let at = open + text[open..close].trim_end().len();
            let body = inline(value, spaced);
            edits.push((at..at, format!("{gap}{name}:{space}{body}{suffix}")));
        }
    }

    fn remove(&self, p: &ObjectProp<'_>, edits: &mut Vec<Patch>) {
        let text = self.text;
        let pos = p.range.start;
        let line = line_start(text, pos);
        let end = p.range.end;
        let comma = self.comma(p);
        let through = comma.map_or(end, |c| c + 1);
        let tail = text[through..].trim_start_matches([' ', '\t']);
        let before = &text[line..pos];
        let prefix = before.trim_end_matches([' ', '\t']);
        let key = p.name.range();
        let value = p.value.range();
        let comment = text[key.end..value.start].contains('/');
        if prefix.is_empty()
            && !comment
            && !text[end..through].contains('/')
            && tail.starts_with(['\n', '\r'])
        {
            let next = text.len() - tail.len() + if tail.starts_with("\r\n") { 2 } else { 1 };
            edits.push((line..next, String::new()));
            return;
        }
        if comment {
            let colon = self.colon(p);
            for range in [key.start..key.end, colon..colon + 1, value.start..value.end] {
                edits.push((range, String::new()));
            }
        } else {
            edits.push((pos..end, String::new()));
        }
        if prefix.len() < before.len() && (prefix.ends_with(',') || prefix.ends_with("*/")) {
            edits.push((line + prefix.len()..pos, String::new()));
        }
        if let Some(c) = comma {
            edits.push((c..c + 1, String::new()));
        }
    }

    fn patch(&self, map: &Object<'_>, name: &str, entry: Option<&Value>) -> Option<Vec<Patch>> {
        let mut edits = Vec::new();
        let mut matches = map
            .properties
            .iter()
            .filter(|p| p.name.as_str().eq_ignore_ascii_case(name));
        let Some(first) = matches.next() else {
            self.append(map, name, entry?, &mut edits);
            return Some(edits);
        };
        if let Some(value) = entry {
            let key = first.name.range();
            let old = first.value.range();
            let body = if self.text[map.range.start..map.range.end].contains(['\r', '\n']) {
                self.multiline(value, indent(self.text, first.range.start))
            } else {
                inline(value, self.spaced(first))
            };
            edits.push((key.start..key.end, serde_json::to_string(name).unwrap()));
            edits.push((old.start..old.end, body));
        } else {
            self.remove(first, &mut edits);
        }
        for p in matches {
            self.remove(p, &mut edits);
        }
        let keep = |p: &&ObjectProp<'_>| {
            !p.name.as_str().eq_ignore_ascii_case(name)
                || (entry.is_some() && p.range.start == first.range.start)
        };
        let mut retained = map.properties.iter().filter(keep);
        if let Some(next) = retained.next() {
            // A removed prefix has no separator on its left.
            if next.range.start != map.properties.first()?.range.start {
                let end = next.range.start;
                let prefix = self.text[..end].trim_end_matches([' ', '\t']);
                if prefix.ends_with(',') && prefix.len() < end {
                    edits.push((prefix.len()..end, String::new()));
                }
            }
            // Drop the preceding comma for a suffix without a trailing comma.
            let last = map.properties.last()?;
            if !keep(&last) && self.comma(last).is_none() {
                let c = self.comma(retained.next_back().unwrap_or(next))?;
                edits.push((c..c + 1, String::new()));
            }
        }
        Some(edits)
    }
}

// A parsed map collapses repeated keys. Count the source properties
// before treating a differently cased server as a single exact entry.
pub(super) fn server_names(source: &str, section: &str, name: &str) -> Vec<String> {
    let text = source.strip_prefix('\u{feff}').unwrap_or(source);
    let Ok(parsed) = jsonc_parser::parse_to_ast(text, &Default::default(), &JSON_OPTIONS) else {
        return Vec::new();
    };
    let Some(root) = parsed.value.as_ref().and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    root.properties
        .iter()
        .filter(|p| p.name.as_str() == section)
        .filter_map(|p| p.value.as_object())
        .flat_map(|map| &map.properties)
        .filter(|p| p.name.as_str().eq_ignore_ascii_case(name))
        .map(|p| p.name.as_str().to_owned())
        .collect()
}

pub(super) fn edit(
    original: &str,
    section: &str,
    name: &str,
    entry: Option<&Value>,
) -> Option<String> {
    let text = original.strip_prefix('\u{feff}').unwrap_or(original);
    let bom = &original[..original.len() - text.len()];
    if text.trim().is_empty() {
        let root = serde_json::json!({section:{name:entry?}});
        return Some(format!(
            "{bom}{}\n",
            serde_json::to_string_pretty(&root).ok()?
        ));
    }
    let parsed = jsonc_parser::parse_to_ast(
        text,
        &jsonc_parser::CollectOptions {
            tokens: true,
            ..Default::default()
        },
        &JSON_OPTIONS,
    )
    .ok()?;
    let root = parsed.value.as_ref()?.as_object()?;
    let servers = root
        .properties
        .iter()
        .rev()
        .find(|p| p.name.as_str() == section)
        .and_then(|p| p.value.as_object());
    let newline = text.find(['\r', '\n']).map_or("\n", |i| {
        if text[i..].starts_with("\r\n") {
            "\r\n"
        } else {
            &text[i..i + 1]
        }
    });
    let doc = Document {
        text,
        tokens: parsed.tokens?,
        newline,
        unit: unit(text, root)
            .or_else(|| unit(text, servers?))
            .unwrap_or("  "),
    };
    let mut patches = if let Some(map) = servers {
        doc.patch(map, name, entry)?
    } else {
        let mut edits = Vec::new();
        doc.append(root, section, &serde_json::json!({name:entry?}), &mut edits);
        edits
    };
    // Stable order keeps the separator before an insertion at the same offset.
    patches.sort_by_key(|(range, _)| range.start);
    let mut out = String::from(bom);
    let mut pos = 0;
    for (range, replacement) in patches {
        out.push_str(text.get(pos..range.start)?);
        out.push_str(&replacement);
        pos = range.end;
    }
    out.push_str(&text[pos..]);
    Some(out)
}

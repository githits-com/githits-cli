use super::{SearchTextOptions, color};
use crate::format::sanitize;
use crate::search::source::label;
use githits_api::SearchHit;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

pub(super) fn render(
    lines: &mut Vec<String>,
    hits: &[SearchHit],
    query: &str,
    options: SearchTextOptions,
) {
    for (index, hit) in hits.iter().enumerate() {
        if index != 0 {
            lines.push(String::new());
        }
        let raw_title =
            hit.title
                .as_deref()
                .filter(|title| !title.is_empty())
                .filter(|title| {
                    !hit.repository_evidence.as_ref().is_some_and(|evidence| {
                        hit.result_type == "repository_code"
                            || (hit.result_type=="repository_doc" && evidence.matched_source.is_none()
                                && matches!(evidence.matched_fields.as_deref(),Some([field]) if field=="file_path"))
                            || evidence.semantic_context.as_ref().is_some_and(|context| {
                                context.scopes.iter().any(|scope| {
                                    *title == scope.name || *title == scope.qualified_path
                                })
                            })
                    })
                });
        let title = raw_title
            .map(|title| {
                title
                    .split('\n')
                    .map(sanitize)
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .filter(|title| !title.is_empty());
        let (prefix, title) = if hit.result_type == "documentation_page" {
            (
                documentation_header(hit, options.color),
                title.or_else(|| Some("title unavailable".into())),
            )
        } else {
            (repository_header(hit, query, options.color), title)
        };
        let plain_width = sanitize(&prefix).width() + format!("[{}] ", index + 1).len();
        let rank = format!("[{}] {prefix}", index + 1);
        if let Some(title) = title {
            let spans = hit
                .highlights
                .as_ref()
                .and_then(|highlights| highlights.title.as_deref());
            // Source offsets refer to the unchanged title. Strip controls before showing it.
            let spans = if options.color && raw_title == Some(title.as_str()) {
                spans.unwrap_or_default()
            } else {
                &[]
            };
            if !title.contains('\n') && plain_width + 3 + title.width() <= options.width {
                lines.push(format!("{rank} - {}", title_style(&title, spans, 0)));
            } else {
                lines.push(format!("{rank} -"));
                title_lines(lines, &title, spans, options.width - 2, 0);
            }
        } else {
            lines.push(rank);
        }
        render_evidence(lines, hit, options);
    }
}

fn render_evidence(lines: &mut Vec<String>, hit: &SearchHit, options: SearchTextOptions) {
    if let Some(evidence) = &hit.repository_evidence {
        if evidence.matched_source.is_some()
            && let Some(context) = &evidence.semantic_context
        {
            if context.scope_chain_truncated {
                lines.push("  ... outer scopes omitted".into());
            }
            for (index, scope) in context.scopes.iter().enumerate() {
                let range = if scope.start_line == scope.end_line {
                    format!("line {}", scope.start_line)
                } else {
                    format!("lines {}-{}", scope.start_line, scope.end_line)
                };
                lines.push(format!(
                    "{}- {} {} | {range}",
                    "  ".repeat(index + 1),
                    sanitize(&scope.kind),
                    sanitize(&scope.qualified_path)
                ));
            }
        }
        if let Some(source) = &evidence.matched_source {
            if source.lines_omitted_before {
                lines.push("  ... lines omitted before".into());
            }
            let digits = source.range.end_line.to_string().len();
            for line in &source.lines {
                let text = line
                    .text
                    .split('\t')
                    .map(sanitize)
                    .collect::<Vec<_>>()
                    .join("\t");
                let spans = if options.color && text == line.text {
                    &line.highlights[..]
                } else {
                    &[]
                };
                let marker = if line.highlights.iter().any(|[start, end]| start < end) {
                    ">"
                } else {
                    " "
                };
                let before = if line.prefix_truncated { "..." } else { "" };
                let after = if line.suffix_truncated { "..." } else { "" };
                lines.push(format!(
                    "{marker} {:>digits$} | {before}{}{after}",
                    line.line_number,
                    title_style(&text, spans, 0)
                ));
            }
            if source.lines_omitted_after {
                lines.push("  ... lines omitted after".into());
            }
            if source.range.match_spans_truncated {
                lines.push("  Some matches are not highlighted".into());
            }
        }
    }
    if hit.repository_evidence.is_none()
        && matches!(
            hit.result_type.as_str(),
            "repository_code" | "repository_doc"
        )
    {
        lines.push("  Source not shown.".into());
    }
    if let Some(preview) = &hit.documentation_preview {
        let text = preview
            .text
            .split('\n')
            .map(sanitize)
            .collect::<Vec<_>>()
            .join("\n");
        let spans = if options.color && text == preview.text {
            &preview.highlights[..]
        } else {
            &[]
        };
        let mut body = text.as_str();
        let (heading, rest) = body.split_once('\n').unwrap_or((body, ""));
        if hit.title.as_deref().is_some_and(|title| {
            !title.is_empty() && normalize_heading(heading) == normalize_heading(title)
        }) {
            body = rest;
            let (underline, rest) = body.split_once('\n').unwrap_or((body, ""));
            let underline = underline.trim();
            if !underline.is_empty()
                && (underline.bytes().all(|c| c == b'-') || underline.bytes().all(|c| c == b'='))
            {
                body = rest;
            }
        }
        let body = body.trim_start_matches('\n');
        let offset = text[..text.len() - body.len()].graphemes(true).count();
        let body = body.trim_end_matches('\n');
        if !body.trim().is_empty() {
            title_lines(lines, body, spans, options.width - 2, offset);
        }
    }
}

fn normalize_heading(value: &str) -> &str {
    let text = value.trim();
    let title = text.trim_start_matches('#');
    if (1..=6).contains(&(text.len() - title.len())) && title.starts_with(char::is_whitespace) {
        title.trim_start()
    } else {
        text
    }
}

fn documentation_header(hit: &SearchHit, use_color: bool) -> String {
    let locator = &hit.locator;
    let target = match (locator.registry.as_deref(), locator.package_name.as_deref()) {
        (Some(registry), Some(name)) => format!("{}:{name}", registry.to_ascii_lowercase()),
        _ => {
            let target = hit
                .requested_target_label
                .as_deref()
                .unwrap_or(&hit.target_label);
            target
                .rsplit_once('@')
                .map_or(target, |(name, _)| name)
                .into()
        }
    };
    let page = locator
        .docs_read_target
        .as_deref()
        .unwrap_or("documentation target unavailable");
    let suffix = locator.source_url.as_deref().map_or_else(
        || "source URL unavailable".into(),
        |url| {
            let url = trim_scheme(url);
            let page = trim_scheme(page);
            if url == page {
                String::new()
            } else {
                let displayed = url
                    .split_once('#')
                    .filter(|(root, _)| *root == page)
                    .map_or_else(|| url.into(), |(_, fragment)| format!("#{fragment}"));
                sanitize(&displayed)
            }
        },
    );
    let page = color(&sanitize(page), "\x1b[1m\x1b[36m", use_color);
    let tag = color("[docs page]", "\x1b[2m", use_color);
    let target = color(&sanitize(&target), "\x1b[2m", use_color);
    if suffix.is_empty() {
        format!("{page} {tag} {target}")
    } else {
        format!(
            "{page} {tag} {target} - {}",
            color(&suffix, "\x1b[2m", use_color)
        )
    }
}

fn trim_scheme(url: &str) -> &str {
    url.strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url)
}

fn repository_header(hit: &SearchHit, query: &str, use_color: bool) -> String {
    let locator = &hit.locator;
    let target = color(
        &sanitize(&label(&hit.target_label, locator.repo_url.as_deref())),
        "\x1b[1m\x1b[36m",
        use_color,
    );
    let evidence = hit.repository_evidence.as_ref();
    let candidate = evidence.filter(|e| {
        e.matched_source.is_none()
            && matches!(
                hit.result_type.as_str(),
                "repository_code" | "repository_doc"
            )
    });
    let preferred =
        candidate.and_then(|e| e.semantic_context.as_ref()?.preferred_location.as_ref());
    let path = preferred
        .map(|p| p.file_path.as_str())
        .or(locator.file_path.as_deref());
    let bounds = evidence
        .and_then(|e| e.matched_source.as_ref())
        .map(|s| &s.range)
        .map(|r| (Some(r.start_line), Some(r.end_line)))
        .or_else(|| preferred.map(|p| (Some(p.start_line), Some(p.end_line))))
        .or_else(|| {
            locator
                .evidence_range
                .as_ref()
                .map(|range| (Some(range.start_line), Some(range.end_line)))
        })
        .unwrap_or((locator.start_line, locator.end_line));
    let location = if let Some(path) = path {
        let path = sanitize(path);
        match bounds {
            (Some(start), Some(end)) if start != end => format!("{path}:{start}-{end}"),
            (Some(start), _) => format!("{path}:{start}"),
            _ => path,
        }
    } else {
        "location unavailable".into()
    };
    let kind = match hit.result_type.as_str() {
        "repository_code" => "repo code",
        "repository_doc" => "repo doc",
        "repository_symbol" => "repo symbol",
        other => other,
    };
    let location = color(&location, "\x1b[1m\x1b[36m", use_color);
    let mut tag = sanitize(kind);
    let mut symbol = String::new();
    if let Some(evidence) = candidate {
        tag.push_str(", candidate");
        if let Some(fields) = evidence
            .matched_fields
            .as_deref()
            .filter(|fields| !fields.is_empty())
        {
            tag.push_str(&match_basis(
                fields,
                query,
                hit.title.as_deref(),
                path.filter(|value| Some(*value) == locator.file_path.as_deref()),
            ));
        }
        if hit.result_type == "repository_code"
            && let Some(context) = &locator.symbol_context
            && let (Some(kind), Some(name), Some(definition)) = (
                &context.kind,
                &context.qualified_path,
                &context.definition_range,
            )
            && let (Some(start), Some(end)) = bounds
            && (Some(definition.file_path.as_str()) == path
                || Some(definition.repository_file_path.as_str()) == path)
            && definition.start_line <= start
            && end <= definition.end_line
        {
            symbol = format!(" - {} {}", sanitize(kind), sanitize(name));
        } else if hit.result_type == "repository_code"
            && let Some(title) = &hit.title
        {
            symbol = format!(" - {}", sanitize(title));
        }
    }
    let kind = color(&format!("[{tag}]{symbol}"), "\x1b[2m", use_color);
    format!("{target} {location} {kind}")
}

fn match_basis(fields: &[String], query: &str, title: Option<&str>, path: Option<&str>) -> String {
    let mut labels = Vec::new();
    let mut visible = Vec::new();
    for field in fields {
        let (label, value) = match field.as_str() {
            "symbol_name" => ("name", title),
            "file_path" => ("path", path),
            "documentation" => ("docs", None),
            "source_identifier" => ("identifiers", None),
            other => (other, None),
        };
        labels.push(sanitize(label));
        if let Some(value) = value {
            visible.push(value.to_ascii_lowercase());
        }
    }
    let mut terms = Vec::new();
    if !query.starts_with(|c: char| c.is_ascii_digit())
        && query
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'$'))
    {
        let mut start = 0;
        let bytes = query.as_bytes();
        for end in 1..=bytes.len() {
            if end == bytes.len()
                || matches!(bytes[end], b'_' | b'$')
                || (bytes[end].is_ascii_uppercase()
                    && (!bytes[end - 1].is_ascii_uppercase()
                        || bytes.get(end + 1).is_some_and(u8::is_ascii_lowercase)))
            {
                let term = query[start..end]
                    .trim_matches(['_', '$'])
                    .to_ascii_lowercase();
                if !term.is_empty()
                    && visible.iter().any(|value| value.contains(&term))
                    && !terms.contains(&term)
                {
                    terms.push(term);
                }
                start = end;
            }
        }
    }
    if terms.is_empty() {
        format!("; indexed: {}", labels.join("/"))
    } else {
        format!("; visible terms: {}", terms.join(", "))
    }
}

fn title_style(text: &str, highlights: &[[u32; 2]], offset: usize) -> String {
    if highlights.is_empty() {
        return text.to_owned();
    }
    let mut styled = String::new();
    let mut highlighted = false;
    for (index, character) in text.graphemes(true).enumerate() {
        let position = offset + index;
        let inside = highlights.iter().any(|[start, end]| {
            let (start, end) = (*start as usize, *end as usize);
            start <= position && end > position
        });
        if inside != highlighted {
            styled.push_str(if inside { "\x1b[1m\x1b[33m" } else { "\x1b[0m" });
        }
        styled.push_str(character);
        highlighted = inside;
    }
    if highlighted {
        styled.push_str("\x1b[0m");
    }
    styled
}

fn title_lines(
    lines: &mut Vec<String>,
    title: &str,
    highlights: &[[u32; 2]],
    width: usize,
    mut offset: usize,
) {
    for original in title.split('\n') {
        let mut line = original;
        while line.width() > width {
            let split = line
                .match_indices(' ')
                .filter(|(index, _)| *index > 0)
                .find(|(index, _)| line[..*index].width() > width)
                .map_or_else(
                    || line.rfind(' '),
                    |(after, _)| {
                        line[..after]
                            .rfind(' ')
                            .filter(|previous| *previous > 0)
                            .or(Some(after))
                    },
                );
            let Some(split) = split.filter(|index| *index != 0) else {
                break;
            };
            let chunk = line[..split].trim_end();
            lines.push(format!("  {}", title_style(chunk, highlights, offset)));
            let rest = line[split..].trim_start_matches(' ');
            offset += line[..line.len() - rest.len()].graphemes(true).count();
            line = rest;
        }
        if line.is_empty() {
            lines.push(String::new());
        } else {
            lines.push(format!("  {}", title_style(line, highlights, offset)));
        }
        offset += line.graphemes(true).count() + 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stripped_titles_fall_back_without_a_dangling_separator() {
        let docs = serde_json::from_value(serde_json::json!({
            "id":"docs","result_type":"documentation_page","target_label":"site:docs.example.test",
            "title":"\x1b[2m","locator":{"docs_read_target":"https://docs.example.test/","source_url":"https://docs.example.test/"}
        })).unwrap();
        let code = serde_json::from_value(serde_json::json!({
            "id":"code","result_type":"repository_code","target_label":"npm:example",
            "title":"\x1b[2m","locator":{"file_path":"lib/router.js"}
        }))
        .unwrap();
        let mut lines = Vec::new();
        render(&mut lines, &[docs, code], "", SearchTextOptions::default());
        assert!(lines.join("\n").contains("title unavailable"));
        assert!(
            lines
                .join("\n")
                .ends_with("[2] npm:example lib/router.js [repo code]\n  Source not shown.")
        );
    }

    #[test]
    fn title_highlights_follow_the_source_grapheme_offsets_across_wraps() {
        assert_eq!(
            title_style("😀router", &[[1, 4], [4, 7]], 0),
            "😀\x1b[1m\x1b[33mrouter\x1b[0m"
        );
        assert_eq!(
            title_style("e\u{301}👩‍💻x", &[[0, 2]], 0),
            "\x1b[1m\x1b[33me\u{301}👩‍💻\x1b[0mx"
        );
        let mut lines = Vec::new();
        title_lines(&mut lines, "😀 words router", &[[8, 14]], 8, 0);
        assert_eq!(lines, ["  😀 words", "  \x1b[1m\x1b[33mrouter\x1b[0m"]);
    }
}

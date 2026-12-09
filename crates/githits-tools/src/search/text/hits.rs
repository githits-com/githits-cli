use super::{SearchTextOptions, color};
use crate::format::sanitize;
use crate::search::source::label;
use githits_api::SearchHit;
use unicode_width::UnicodeWidthStr;

pub(super) fn render(lines: &mut Vec<String>, hits: &[SearchHit], options: SearchTextOptions) {
    for (index, hit) in hits.iter().enumerate() {
        if index != 0 {
            lines.push(String::new());
        }
        let raw_title = hit.title.as_deref().filter(|title| !title.is_empty());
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
            (repository_header(hit, options.color), title)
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
                title_lines(lines, &title, spans, options.width - 2);
            }
        } else {
            lines.push(rank);
        }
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

fn repository_header(hit: &SearchHit, use_color: bool) -> String {
    let locator = &hit.locator;
    let target = color(
        &sanitize(&label(&hit.target_label, locator.repo_url.as_deref())),
        "\x1b[1m\x1b[36m",
        use_color,
    );
    let bounds = locator
        .evidence_range
        .as_ref()
        .map(|range| (Some(range.start_line), Some(range.end_line)))
        .unwrap_or((locator.start_line, locator.end_line));
    let location = if let Some(path) = locator.file_path.as_deref() {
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
    let kind = color(&format!("[{}]", sanitize(kind)), "\x1b[2m", use_color);
    format!("{target} {location} {kind}")
}

fn title_style(text: &str, highlights: &[[u32; 2]], offset: usize) -> String {
    if highlights.is_empty() {
        return text.to_owned();
    }
    let mut styled = String::new();
    let mut highlighted = false;
    let mut position = offset;
    for character in text.chars() {
        let next = position + character.len_utf16();
        let inside = highlights.iter().any(|[start, end]| {
            let (start, end) = (*start as usize, *end as usize);
            start < end && start < next && end > position
        });
        if inside != highlighted {
            styled.push_str(if inside { "\x1b[1m\x1b[33m" } else { "\x1b[0m" });
        }
        styled.push(character);
        highlighted = inside;
        position = next;
    }
    if highlighted {
        styled.push_str("\x1b[0m");
    }
    styled
}

fn title_lines(lines: &mut Vec<String>, title: &str, highlights: &[[u32; 2]], width: usize) {
    let mut offset = 0;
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
            offset += line[..line.len() - rest.len()].encode_utf16().count();
            line = rest;
        }
        if line.is_empty() {
            lines.push(String::new());
        } else {
            lines.push(format!("  {}", title_style(line, highlights, offset)));
        }
        offset += line.encode_utf16().count() + 1;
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
        render(&mut lines, &[docs, code], SearchTextOptions::default());
        assert!(lines.join("\n").contains("title unavailable"));
        assert_eq!(
            lines.last().map(String::as_str),
            Some("[2] npm:example lib/router.js [repo code]")
        );
    }

    #[test]
    fn title_highlights_follow_the_source_utf16_offsets_across_wraps() {
        assert_eq!(
            title_style("😀router", &[[2, 5], [5, 8]], 0),
            "😀\x1b[1m\x1b[33mrouter\x1b[0m"
        );
        let mut lines = Vec::new();
        title_lines(&mut lines, "😀 words router", &[[9, 15]], 8);
        assert_eq!(lines, ["  😀 words", "  \x1b[1m\x1b[33mrouter\x1b[0m"]);
    }
}

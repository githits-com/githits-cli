use super::{SearchTextOptions, color, prose};
use crate::format::sanitize;
use crate::search::source::label;
use githits_api::SearchHit;
use unicode_width::UnicodeWidthStr;

pub(super) fn render(lines: &mut Vec<String>, hits: &[SearchHit], options: SearchTextOptions) {
    for (index, hit) in hits.iter().enumerate() {
        if index != 0 {
            lines.push(String::new());
        }
        let title = hit
            .title
            .as_deref()
            .map(sanitize)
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
            if plain_width + 3 + title.width() <= options.width {
                lines.push(format!("{rank} - {title}"));
            } else {
                lines.push(format!("{rank} -"));
                lines.extend(prose(&title, "  ", options.width));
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
    let page = color(&sanitize(page), "\x1b[36m", use_color);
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
        "\x1b[36m",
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
    let location = color(&location, "\x1b[36m", use_color);
    let kind = color(&format!("[{}]", sanitize(kind)), "\x1b[2m", use_color);
    format!("{target} {location} {kind}")
}

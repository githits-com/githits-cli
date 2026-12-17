use super::ReadSyntax;
use crate::format::{quote_operand, shell_quote};

/// Preserve literal paths, including leading hyphens and numeric line suffixes.
pub(crate) fn action(
    syntax: ReadSyntax,
    target: &str,
    path: Option<&str>,
    selector: Option<&str>,
    start: Option<u32>,
    end: Option<u32>,
) -> String {
    let mut parts = Vec::new();
    match syntax {
        ReadSyntax::Mcp => {
            parts.push(format!("read target={}", quote_operand(target)));
            if let Some(path) = path {
                parts.push(format!("path={}", quote_operand(path)));
            }
            if let Some(selector) = selector {
                parts.push(format!("selector={}", quote_operand(selector)));
            }
            if let Some(start) = start {
                parts.push(format!("start_line={start}"));
            }
            if let Some(end) = end {
                parts.push(format!("end_line={end}"));
            }
        }
        ReadSyntax::Cli => {
            parts.push(format!("githits read {}", shell_quote(target)));
            if let Some(path) = path.filter(|path| !path.starts_with('-')) {
                parts.push(shell_quote(path));
            }
            if path.is_some_and(|path| {
                path.rsplit_once(':').is_some_and(|(_, suffix)| {
                    let (start, end) = suffix.split_once('-').unwrap_or((suffix, ""));
                    !start.is_empty()
                        && start
                            .bytes()
                            .chain(end.bytes())
                            .all(|byte| byte.is_ascii_digit())
                })
            }) {
                parts.push("--literal-path".into());
            }
            if let Some(selector) = selector {
                let separator = if selector.starts_with('-') { "=" } else { " " };
                parts.push(format!("--selector{separator}{}", shell_quote(selector)));
            }
            match (start, end) {
                (Some(start), Some(end)) => parts.push(format!("--lines {start}-{end}")),
                (Some(start), None) => parts.push(format!("--start {start}")),
                (None, Some(end)) => parts.push(format!("--lines -{end}")),
                _ => {}
            }
            if let Some(path) = path.filter(|path| path.starts_with('-')) {
                parts.push(format!("-- {}", shell_quote(path)));
            }
        }
    }
    parts.join(" ")
}

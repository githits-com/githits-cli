use super::super::{
    Category, Deprecated, Duplicate, IssueConflict, Outdated, Payload, Requirement,
};
use super::{DependencySyntax, DependencyTextOptions, cmp, joined, package_label, paint};
use crate::format::sanitize;
use std::collections::{BTreeMap, HashSet};
use unicode_width::UnicodeWidthStr;

const COMPACT_LIMIT: usize = 3;

pub(super) fn analysis(payload: &Payload<'_>, options: DependencyTextOptions) -> Option<String> {
    let issues = payload.issues.as_ref()?;
    let width = width(options.width);
    let scope = match issues.scope.max_depth {
        Some(depth) => format!("max depth {depth}"),
        None => "full graph".into(),
    };
    let title = paint("Dependency issues", "33", options.color);
    let mut writer = IssueWriter {
        lines: vec![format!("{title}: {} ({scope})", issues.total)],
        width,
        options,
        truncated: false,
    };
    writer.evidence(&format!(
        "  Deprecated {} | Outdated {} | Duplicates {} | Conflicts {}",
        issues.deprecated.count,
        issues.outdated.count,
        issues.duplicates.count,
        issues.conflicts.count
    ));
    if issues.total == 0
        && issues.deprecated.items.is_empty()
        && issues.outdated.items.is_empty()
        && issues.duplicates.items.is_empty()
        && issues.conflicts.items.is_empty()
    {
        writer.lines.push("No dependency issues detected.".into());
        return Some(writer.lines.join("\n"));
    }

    writer.category(
        "Deprecated dependencies:",
        &issues.deprecated,
        |item| (item.name, &item.registry),
        |writer, item| writer.evidence(&deprecated_row(item)),
    );
    writer.category(
        "Outdated dependencies:",
        &issues.outdated,
        |item| (item.name, &item.registry),
        |writer, item| writer.evidence(&outdated_row(item)),
    );
    writer.category(
        "Duplicate dependencies:",
        &issues.duplicates,
        |item| (item.name, item.registry.as_deref().unwrap_or_default()),
        |writer, item| writer.evidence(&duplicate_row(item)),
    );
    writer.category(
        if options.verbose {
            "Issue conflicts:"
        } else {
            "Conflicts:"
        },
        &issues.conflicts,
        |item| (item.name, item.registry.as_deref().unwrap_or_default()),
        |writer, item| {
            writer.evidence(&conflict_row(item));
            let (lines, truncated) =
                requirements(&item.requirements, &payload.registry, options.verbose);
            writer.truncated |= truncated;
            for line in lines {
                writer.evidence(&line);
            }
        },
    );
    if writer.truncated {
        let hint = match options.syntax {
            DependencySyntax::Cli => "Use --verbose for complete issue details.",
            DependencySyntax::Mcp => "Pass format: \"json\" for complete issue details.",
        };
        writer.lines.extend(wrap_line(hint, width));
    }
    Some(writer.lines.join("\n"))
}

pub(super) fn graph_findings(
    payload: &Payload<'_>,
    options: DependencyTextOptions,
) -> Option<String> {
    let transitive = payload.transitive.as_ref()?;
    let conflicts = &transitive.conflicts;
    let cycles = &transitive.circular_dependencies;
    if conflicts.is_empty() && cycles.is_empty() {
        let note = if transitive.cycles_available {
            "No version conflicts or circular dependencies detected."
        } else {
            "No version conflicts detected. Circular dependency evidence is unavailable."
        };
        return Some(paint(note, "2", options.color));
    }
    if !options.verbose {
        return None;
    }
    let mut lines = Vec::new();
    if !conflicts.is_empty() {
        lines.push(paint(
            &format!("Conflicts ({}):", conflicts.len()),
            "33",
            options.color,
        ));
        let mut ordered: Vec<_> = conflicts.iter().collect();
        ordered.sort_by(|left, right| cmp(left.name, right.name));
        let name_width = conflicts
            .iter()
            .map(|conflict| sanitize(conflict.name).width())
            .max()
            .unwrap_or(0);
        let width = width(options.width);
        for conflict in ordered {
            let name = sanitize(conflict.name);
            let versions = conflict
                .required_versions
                .iter()
                .map(|version| sanitize(version))
                .collect::<Vec<_>>()
                .join(", ");
            if conflict.requirements.is_empty() {
                let padding = " ".repeat(name_width.saturating_sub(name.width()) + 3);
                lines.push(format!("  {name}:{padding}{versions}"));
            } else {
                lines.extend(wrap_line(&format!("  {name}: {versions}"), width));
                for line in requirements(&conflict.requirements, &payload.registry, true).0 {
                    lines.extend(wrap_line(&line, width));
                }
            }
        }
    }
    if !cycles.is_empty() {
        if !lines.is_empty() {
            lines.push(String::new());
        }
        lines.push(paint(
            &format!("Circular dependencies ({}):", cycles.len()),
            "31",
            options.color,
        ));
        lines.extend(
            cycles
                .iter()
                .map(|cycle| format!("  {}", joined(cycle.cycle, " -> "))),
        );
    }
    Some(lines.join("\n"))
}

struct IssueWriter {
    lines: Vec<String>,
    width: usize,
    options: DependencyTextOptions,
    truncated: bool,
}

impl IssueWriter {
    fn evidence(&mut self, line: &str) {
        if self.options.verbose {
            self.lines.extend(wrap_line(line, self.width));
        } else if line.width() <= self.width {
            self.lines.push(line.into());
        } else {
            self.truncated = true;
            let suffix = ".".repeat(self.width.min(3));
            let start = prefix_at_width(line, self.width - suffix.len());
            self.lines.push(format!("{start}{suffix}"));
        }
    }

    fn category<'a, T>(
        &mut self,
        title: &str,
        data: &'a Category<T>,
        key: impl Fn(&'a T) -> (&'a str, &'a str),
        render: impl Fn(&mut Self, &'a T),
    ) {
        let mut items: Vec<_> = data.items.iter().collect();
        items.sort_by(|left, right| {
            let (left_name, left_registry) = key(left);
            let (right_name, right_registry) = key(right);
            cmp(left_name, right_name).then_with(|| cmp(left_registry, right_registry))
        });
        if !items.is_empty() {
            self.lines.push(paint(title, "33", self.options.color));
        }
        let limit = if self.options.verbose {
            items.len()
        } else {
            items.len().min(COMPACT_LIMIT)
        };
        if !self.options.verbose && (items.len() > limit || data.count > limit as u64) {
            self.truncated = true;
        }
        for item in items.into_iter().take(limit) {
            render(self, item);
        }
    }
}

fn deprecated_row(item: &Deprecated<'_>) -> String {
    let mut reasons: Vec<(&str, Vec<String>)> = Vec::new();
    for reason in &item.reasons {
        if let Some(message) = reason.reason {
            let version = sanitize(reason.version);
            if let Some((_, versions)) = reasons
                .iter_mut()
                .find(|(existing, _)| *existing == message)
            {
                versions.push(version);
            } else {
                reasons.push((message, vec![version]));
            }
        }
    }
    let mut row = format!(
        "  - {} [{}]",
        sanitize(item.name),
        joined(item.versions, ", ")
    );
    if !reasons.is_empty() {
        let text = reasons
            .into_iter()
            .map(|(message, versions)| format!("{}: {}", versions.join(", "), sanitize(message)))
            .collect::<Vec<_>>()
            .join("; ");
        row.push_str(&format!(" - {text}"));
    }
    row
}

fn outdated_row(item: &Outdated<'_>) -> String {
    let versions = item
        .versions
        .iter()
        .map(|version| {
            format!(
                "{} ({})",
                sanitize(version.version),
                sanitize(&version.severity)
            )
        })
        .collect::<Vec<_>>()
        .join(", ");
    let latest = item
        .latest_version
        .map(|version| format!(" (latest {})", sanitize(version)))
        .unwrap_or_default();
    format!("  - {} [{versions}]{latest}", sanitize(item.name))
}

fn duplicate_row(item: &Duplicate<'_>) -> String {
    format!(
        "  - {} [{}]",
        sanitize(item.name),
        joined(item.versions, ", ")
    )
}

fn conflict_row(item: &IssueConflict<'_>) -> String {
    let versions = if item.versions.is_empty() {
        String::new()
    } else {
        format!(" [{}]", joined(item.versions, ", "))
    };
    format!(
        "  - {}{versions}: {}",
        sanitize(item.name),
        joined(item.required_versions, ", ")
    )
}

fn requirements(
    requirements: &[Requirement<'_>],
    registry: &str,
    verbose: bool,
) -> (Vec<String>, bool) {
    let mut grouped = BTreeMap::<&str, Vec<&Requirement<'_>>>::new();
    for requirement in requirements {
        grouped
            .entry(requirement.constraint)
            .or_default()
            .push(requirement);
    }
    let mut groups: Vec<_> = grouped.into_iter().collect();
    groups.sort_by(|(left, _), (right, _)| cmp(left, right));
    let limit = if verbose { usize::MAX } else { COMPACT_LIMIT };
    let mut truncated = groups.len() > limit;
    let mut lines = Vec::new();
    for (constraint, group) in groups.into_iter().take(limit) {
        let include_type = group
            .iter()
            .map(|requirement| requirement.dependency_type)
            .collect::<HashSet<_>>()
            .len()
            > 1;
        let mut importers: Vec<_> = group
            .into_iter()
            .map(|requirement| {
                let label = match &requirement.importer {
                    Some(identity) => package_label(
                        identity.name,
                        identity.version,
                        Some(&identity.registry),
                        registry,
                    ),
                    None => "importer unavailable".into(),
                };
                (label, requirement.dependency_type)
            })
            .collect();
        importers.sort_by(|(left_name, left_type), (right_name, right_type)| {
            cmp(left_name, right_name).then_with(|| cmp(left_type, right_type))
        });
        importers.dedup();
        truncated |= importers.len() > limit;
        let labels = importers
            .into_iter()
            .take(limit)
            .map(|(label, kind)| {
                if include_type {
                    format!("{label} ({})", sanitize(kind))
                } else {
                    label
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        lines.push(format!(
            "    - {} required by {labels}",
            sanitize(constraint)
        ));
    }
    (lines, truncated)
}

fn width(width: usize) -> usize {
    if width == 0 { 80 } else { width }
}

fn prefix_at_width(text: &str, width: usize) -> &str {
    for (start, character) in text.char_indices() {
        if text[..start + character.len_utf8()].width() > width {
            return &text[..start];
        }
    }
    text
}

fn wrap_line(line: &str, width: usize) -> Vec<String> {
    if line.width() <= width {
        return vec![line.into()];
    }
    let indent = line.len() - line.trim_start().len();
    let prefix = if line[indent..].starts_with("- ") {
        &line[..indent + 2]
    } else {
        &line[..indent]
    };
    let continuation = " ".repeat(prefix.chars().count());
    let mut lines = Vec::new();
    let mut current = prefix_at_width(prefix, width).to_owned();
    let mut first = true;
    for word in line[prefix.len()..].split_whitespace() {
        let separator = if current == prefix { "" } else { " " };
        if current.width() + separator.len() + word.width() <= width {
            current.push_str(separator);
            current.push_str(word);
            continue;
        }
        let starts_bullet = current == prefix && first;
        if current != prefix {
            lines.push(std::mem::take(&mut current));
        }
        current =
            prefix_at_width(if starts_bullet { prefix } else { &continuation }, width).to_owned();
        first = false;
        for character in word.chars() {
            current.push(character);
            if current.width() > width && current.chars().count() > 1 {
                current.pop();
                lines.push(std::mem::take(&mut current));
                current.push_str(prefix_at_width(&continuation, width));
                current.push(character);
            }
        }
    }
    if current != prefix {
        lines.push(current);
    }
    lines
}

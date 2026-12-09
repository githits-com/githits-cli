mod issues;

use super::{DependencyOutcome, EnvironmentMarker, Group, LIFECYCLES, Payload};
use crate::{dependencies::DependencySyntax, format::sanitize};
use std::collections::{BTreeMap, HashSet};
use unicode_width::UnicodeWidthStr;

#[derive(Clone, Copy)]
pub struct DependencyTextOptions {
    pub syntax: DependencySyntax,
    pub verbose: bool,
    pub width: usize,
    pub color: bool,
}

impl DependencyOutcome {
    pub fn text(&self, options: DependencyTextOptions) -> String {
        let show_groups = self.query.show_groups();
        let payload = self.project(self.query.lifecycles.is_empty());
        let mut sections = vec![header(&payload, show_groups, options)];
        if self.query.include_transitive {
            sections.extend(transitive_list(
                &payload,
                self.query.include_importers,
                options,
            ));
            sections.extend(issues::graph_findings(&payload, options));
        } else if !show_groups {
            sections.extend(direct_list(&payload, options));
        }
        if show_groups {
            sections.push(groups_block(&payload, options));
        }
        sections.extend(issues::analysis(&payload, options));
        sections.join("\n\n") + "\n"
    }
}

fn header(payload: &Payload<'_>, show_groups: bool, options: DependencyTextOptions) -> String {
    let name = paint(&sanitize(payload.name), "1", options.color);
    let version = payload
        .version
        .map(sanitize)
        .unwrap_or_else(|| "version unavailable".into());
    let mut lines = vec![format!(
        "{name} @ {version} | {}",
        sanitize(&payload.registry)
    )];
    if let Some(requested) = payload.requested_version {
        lines.push(paint(
            &format!("(requested {})", sanitize(requested)),
            "2",
            options.color,
        ));
    }

    let direct = match &payload.runtime {
        None => "Direct runtime dependency evidence unavailable".to_owned(),
        Some(runtime) if runtime.count == 0 => "No direct runtime dependencies".to_owned(),
        Some(runtime) => {
            let noun = plural(runtime.count as u64, "dependency", "dependencies");
            format!("{} direct runtime {noun}", runtime.count)
        }
    };
    let mut counts = vec![direct];
    if let Some(transitive) = &payload.transitive {
        if let Some(edges) = transitive.edges {
            counts.push(format!(
                "{edges} transitive {}",
                plural(edges, "edge", "edges")
            ));
        }
        if let Some(packages) = transitive.unique_packages {
            let depth = transitive
                .depth
                .map(|depth| format!(" (max depth {depth})"))
                .unwrap_or_default();
            counts.push(format!(
                "{packages} unique {}{depth}",
                plural(packages, "package", "packages")
            ));
        }
        for (count, single, multiple, color) in [
            (transitive.conflicts.len(), "conflict", "conflicts", "33"),
            (
                transitive.circular_dependencies.len(),
                "cycle",
                "cycles",
                "31",
            ),
        ] {
            if count > 0 {
                counts.push(paint(
                    &format!("{count} {}", plural(count as u64, single, multiple)),
                    color,
                    options.color,
                ));
            }
        }
    }
    lines.push(counts.join(" | "));
    if !show_groups && let Some(groups) = &payload.groups {
        let hidden: Vec<_> = groups
            .items
            .iter()
            .filter(|group| group.lifecycle != "runtime")
            .map(|group| sanitize(group.name))
            .collect();
        if !hidden.is_empty() {
            let hint = match options.syntax {
                DependencySyntax::Cli => "use --lifecycle all.",
                DependencySyntax::Mcp => "pass lifecycle=\"all\".",
            };
            lines.push(paint(
                &format!("Hidden groups: {} - {hint}", hidden.join(", ")),
                "2",
                options.color,
            ));
        }
    }
    lines.join("\n")
}

fn direct_list(payload: &Payload<'_>, options: DependencyTextOptions) -> Option<String> {
    let runtime = payload
        .runtime
        .as_ref()
        .filter(|runtime| runtime.count != 0)?;
    let mut items: Vec<_> = runtime.items.iter().collect();
    items.sort_by(|left, right| cmp(left.name, right.name));
    let mut lines = vec!["Runtime dependencies:".to_owned(), String::new()];
    let root = coordinate(payload.name, payload.version);
    for item in items {
        let label = match (item.version, item.constraint) {
            (None, Some(constraint)) => {
                format!("{}  {}", sanitize(item.name), sanitize(constraint))
            }
            _ => coordinate(item.name, item.version),
        };
        lines.push(format!("  {label}"));
        if options.verbose {
            let constraint = sanitize(item.constraint.unwrap_or("*"));
            lines.push(paint(
                &format!("    - {constraint} required by {root}"),
                "2",
                options.color,
            ));
        }
    }
    Some(lines.join("\n"))
}

fn transitive_list(
    payload: &Payload<'_>,
    include_importers: bool,
    options: DependencyTextOptions,
) -> Option<String> {
    let transitive = payload
        .transitive
        .as_ref()
        .filter(|transitive| !transitive.packages.is_empty())?;
    let mut packages: Vec<_> = transitive.packages.iter().collect();
    packages.sort_by(|left, right| cmp(left.name, right.name));
    let mut lines = vec!["Transitive packages:".to_owned(), String::new()];
    for package in packages {
        lines.push(format!(
            "  {}",
            package_label(
                package.name,
                package.version,
                package.registry.as_deref(),
                &payload.registry
            )
        ));
        if include_importers {
            let mut by_constraint = BTreeMap::<&str, Vec<String>>::new();
            for importer in &package.importers {
                let identity = &importer.identity;
                let label = package_label(
                    identity.name,
                    identity.version,
                    Some(&identity.registry),
                    &payload.registry,
                );
                let labels = by_constraint
                    .entry(importer.constraint.unwrap_or("*"))
                    .or_default();
                if !labels.contains(&label) {
                    labels.push(label);
                }
            }
            let mut constraints: Vec<_> = by_constraint.into_iter().collect();
            constraints.sort_by(|(left, _), (right, _)| cmp(left, right));
            for (constraint, mut labels) in constraints {
                labels.sort_by(|left, right| cmp(left, right));
                let line = format!(
                    "    - {} required by {}",
                    sanitize(constraint),
                    labels.join(", ")
                );
                lines.push(paint(&line, "2", options.color));
            }
        }
    }
    Some(lines.join("\n"))
}

fn groups_block(payload: &Payload<'_>, options: DependencyTextOptions) -> String {
    let Some(groups) = &payload.groups else {
        return "Dependency group evidence unavailable.".into();
    };
    if groups.items.is_empty() {
        return match &payload.filter {
            Some(filter) => format!(
                "No dependency groups matched lifecycle filter: {}.",
                filter.lifecycles.join(", ")
            ),
            None => "No dependency groups available.".into(),
        };
    }
    let summary: Vec<_> = LIFECYCLES[..5]
        .iter()
        .filter_map(|lifecycle| {
            let name = lifecycle.as_str();
            let count = groups
                .items
                .iter()
                .filter(|group| group.lifecycle == name)
                .count();
            (count > 0).then(|| format!("{count} {name}"))
        })
        .collect();
    let summary = if summary.is_empty() {
        "0".into()
    } else {
        summary.join(", ")
    };
    let count = groups.items.len();
    let mut lines = vec![
        "Dependency groups:".to_owned(),
        String::new(),
        paint(
            &format!(
                "{count} {} ({summary}):",
                plural(count as u64, "group", "groups")
            ),
            "1",
            options.color,
        ),
        String::new(),
    ];
    if options.verbose && !groups.environment_markers.is_empty() {
        lines.push(paint(
            &format!("environmentMarkers ({}):", groups.environment_markers.len()),
            "2",
            options.color,
        ));
        for marker in &groups.environment_markers {
            lines.push(paint(
                &format!("  {}", environment_marker(marker)),
                "2",
                options.color,
            ));
        }
        lines.push(String::new());
    }
    for group in &groups.items {
        lines.push(format!(
            "  {}",
            paint(&group_heading(group, &payload.registry), "1", options.color)
        ));
        if options.verbose {
            lines.extend(
                group_metadata(group)
                    .into_iter()
                    .map(|line| format!("    {}", paint(&line, "2", options.color))),
            );
        }
        let mut seen = HashSet::new();
        let mut items: Vec<_> = group
            .items
            .iter()
            .filter(|item| seen.insert((item.name, item.constraint)))
            .collect();
        items.sort_by(|left, right| cmp(left.name, right.name));
        let Some(width) = items.iter().map(|item| sanitize(item.name).width()).max() else {
            lines.push(format!(
                "    {}",
                paint("(no dependencies)", "2", options.color)
            ));
            lines.push(String::new());
            continue;
        };
        for item in items {
            let version = if group.lifecycle == "runtime" {
                payload
                    .runtime
                    .as_ref()
                    .and_then(|runtime| {
                        runtime.items.iter().find(|direct| item.name == direct.name)
                    })
                    .and_then(|item| item.version)
            } else {
                None
            };
            let name = coordinate(item.name, version);
            let spaces = width.saturating_sub(name.width());
            let row = format!(
                "    {name}{}  {}",
                " ".repeat(spaces),
                sanitize(item.constraint.unwrap_or_default())
            );
            lines.push(row.trim_end().into());
        }
        lines.push(String::new());
    }
    lines.join("\n").trim_end().into()
}

fn environment_marker(marker: &EnvironmentMarker<'_>) -> String {
    match (
        marker.kind.filter(|value| !value.is_empty()),
        marker.value.filter(|value| !value.is_empty()),
    ) {
        (Some(kind), Some(value)) => format!("{}: {}", sanitize(kind), sanitize(value)),
        (Some(kind), None) => sanitize(kind),
        (None, Some(value)) => sanitize(value),
        (None, None) => sanitize(marker.raw.unwrap_or("(empty marker)")),
    }
}

fn group_heading(group: &Group<'_>, registry: &str) -> String {
    let name = sanitize(group.name);
    if group.condition_type == "always" {
        return name;
    }
    let kind = if group.condition_type == "feature" && registry == "pypi" {
        "extra"
    } else {
        group.condition_type
    };
    let condition = match group
        .condition_value
        .filter(|value| value.to_lowercase() != group.name.to_lowercase())
    {
        Some(value) => format!("{}: {}", sanitize(kind), sanitize(value)),
        None => sanitize(kind),
    };
    format!("{name} ({}, {condition})", sanitize(group.lifecycle))
}

fn group_metadata(group: &Group<'_>) -> Vec<String> {
    let mut result = Vec::new();
    if group.selection_mode != "required" {
        result.push(format!("selectionMode: {}", sanitize(group.selection_mode)));
    }
    if let Some(value) = group.default_enabled {
        result.push(format!("defaultEnabled: {value}"));
    }
    if let Some(value) = group.exclusive_group {
        result.push(format!("exclusiveGroup: {}", sanitize(value)));
    }
    if let Some(value) = group.fallback_priority {
        result.push(format!("fallbackPriority: {value}"));
    }
    if let Some(values) = group.compatible_with {
        result.push(format!("compatibleWith: {}", joined(values, ", ")));
    }
    result
}

fn joined(items: &[String], separator: &str) -> String {
    items
        .iter()
        .map(|item| sanitize(item))
        .collect::<Vec<_>>()
        .join(separator)
}

fn coordinate(name: &str, version: Option<&str>) -> String {
    let name = sanitize(name);
    match version {
        Some(version) => format!("{name}@{}", sanitize(version)),
        None => name,
    }
}

fn package_label(
    name: &str,
    version: Option<&str>,
    registry: Option<&str>,
    header_registry: &str,
) -> String {
    let label = coordinate(name, version);
    match registry.filter(|registry| !registry.is_empty() && *registry != header_registry) {
        Some(registry) => format!("{label} ({})", sanitize(registry)),
        None => label,
    }
}

fn plural<'a>(count: u64, one: &'a str, many: &'a str) -> &'a str {
    if count == 1 { one } else { many }
}

fn cmp(left: &str, right: &str) -> std::cmp::Ordering {
    left.encode_utf16().cmp(right.encode_utf16())
}

fn paint(value: &str, color: &str, enabled: bool) -> String {
    if enabled {
        format!("\x1b[{color}m{value}\x1b[0m")
    } else {
        value.into()
    }
}

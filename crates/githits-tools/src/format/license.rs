use super::quote_operand;
use crate::ReadSyntax;
use githits_api::LicenseInfo;
use serde_json::{Value, json};

fn scope(value: &str) -> &str {
    match value {
        "release" => "RELEASE",
        "package" => "PACKAGE",
        "repository" => "REPOSITORY",
        "repository_manifest" => "REPOSITORY_MANIFEST",
        other => other,
    }
}

pub(super) fn project(info: &LicenseInfo) -> Value {
    let limits = info.limitations.iter().map(|limit| json!({
        "code":limit.code.to_ascii_uppercase(), "source":limit.source.to_ascii_uppercase(), "message":limit.message
    })).collect::<Vec<_>>();
    let mut result = super::without_nulls(json!({
        "limitations":limits,
        "displayValue":info.display_value,
        "releaseValue":info.release_value,
        "kind":info.kind.to_ascii_uppercase(),
        "scope":info.scope.as_ref().map(|s|s.to_ascii_uppercase()),
        "status":info.status,
        "explanation":info.explanation
    }));
    result["identifiedExpression"] = json!(info.identified_expression);
    if let Some(policy) = &info.policy_evidence {
        result["policyEvidence"] = json!(policy);
    }
    // Publisher observations are always present when the evidence group
    // is selected, even if the repository and recorded attempt are null.
    if let Some(publisher) = &info.publisher {
        let observations = publisher
            .iter()
            .map(|item| {
                json!({"observation":{
                    "scope":scope(&item.scope), "field":item.field, "statements":item.statements
                }})
            })
            .collect::<Vec<_>>();
        result["publisherEvidence"] = json!({"observations":observations});
        result["repositoryInspectionAttempt"] = json!(
            info.inspection
                .as_ref()
                .map(|attempt| json!({"state":attempt.status,"cause":attempt.causes}))
        );
        result["repositoryEvidence"] = json!(info.repository.as_ref().map(|repo| json!({
            "repositoryUrl":repo.repository_url, "commitSha":repo.commit_sha,"status":repo.status,
            "fileSelection":repo.blockers.as_ref().map(|paths| json!({
                "blockers":paths.iter().map(|path|json!({"path":path})).collect::<Vec<_>>()
            })),
            "files":repo.files.iter().map(|file| json!({"readTarget":file})).collect::<Vec<_>>()
        })));
    }
    if let Some(artifacts) = &info.artifacts {
        result["publishedArtifacts"] =
            Value::Array(artifacts.iter().map(project_archive).collect());
    }
    result
}

// Existing CLI and MCP consumers read retrieval coordinates per file.
fn project_archive(archive: &githits_api::LicenseArtifact) -> Value {
    let files = archive
        .files
        .iter()
        .map(|file| {
            json!({
                "originalAvailable": file.available,
                "retrieval": {"path": file.path, "archiveSha256": archive.archive_sha256}
            })
        })
        .collect::<Vec<_>>();
    json!({"archiveUrl":archive.archive_url, "files":files})
}

pub(super) fn text(info: &LicenseInfo, width: usize, syntax: ReadSyntax) -> String {
    let mut lines = vec!["License evidence".to_owned()];
    let add = |lines: &mut Vec<String>, value: String| {
        let line = super::wrap(&value, width.saturating_sub(2), false);
        let (first, rest) = line.split_once('\n').unwrap_or((&line, ""));
        lines.push(format!("  {first}"));
        let rest = super::wrap(rest, width.saturating_sub(4), false);
        lines.extend(rest.lines().map(|line| format!("    {line}")));
    };
    add(
        &mut lines,
        format!(
            "Identified expression: {}",
            info.identified_expression
                .as_deref()
                .unwrap_or("unresolved")
        ),
    );
    let mut source = vec![info.kind.to_ascii_uppercase()];
    source.extend(info.scope.as_ref().map(|scope| scope.to_ascii_uppercase()));
    source.push(info.status.clone());
    add(&mut lines, format!("Source: {}", source.join(" / ")));
    for item in info.publisher.iter().flatten() {
        for statement in &item.statements {
            let count = statement.chars().count();
            let url = statement
                .trim_start()
                .split_once("://")
                .is_some_and(|(scheme, _)| {
                    scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")
                });
            let value = if count > 200 && !url {
                let prefix = statement.chars().take(160).collect::<String>();
                let flag = match syntax {
                    ReadSyntax::Cli => "--json",
                    ReadSyntax::Mcp => r#"format="json""#,
                };
                format!(
                    "{}... ({count} characters, full statement in {flag})",
                    prefix.trim_end()
                )
            } else {
                statement.clone()
            };
            add(
                &mut lines,
                format!("Publisher {} ({}): {value}", item.field, scope(&item.scope)),
            );
        }
    }
    for archive in info.artifacts.iter().flatten() {
        add(
            &mut lines,
            format!("Published archive: {}", archive.archive_url),
        );
        for file in &archive.files {
            let member = file
                .path
                .as_deref()
                .map(quote_operand)
                .unwrap_or_else(|| "path unavailable".into());
            let availability = if file.available {
                "available"
            } else {
                "unavailable"
            };
            lines.push(format!("  Member: {} (original {availability})", member));
            add(
                &mut lines,
                format!(
                    "Archive SHA-256: {}",
                    archive.archive_sha256.as_deref().unwrap_or("unavailable")
                ),
            );
        }
    }
    if let Some(repo) = &info.repository {
        add(
            &mut lines,
            format!(
                "Repository ({}): {} at {}",
                repo.status, repo.repository_url, repo.commit_sha
            ),
        );
        for path in repo.blockers.iter().flatten() {
            lines.push(format!("  Blocking path: {}", quote_operand(path)));
        }
        for file in &repo.files {
            if let Some(path) = &file.path {
                if path.chars().any(char::is_control) {
                    lines.push(format!("  Repository file: {}", quote_operand(path)));
                    continue;
                }
                let action =
                    crate::read::action(syntax, &file.target, Some(path), None, None, None);
                lines.push(format!("  {action}"));
            }
        }
    }
    if let Some(attempt) = &info.inspection {
        let history = std::iter::once(&attempt.status)
            .chain(&attempt.causes)
            .map(String::as_str)
            .collect::<Vec<_>>()
            .join(" / ");
        add(&mut lines, format!("Recorded checkout: {history}"));
    }
    for limit in &info.limitations {
        add(
            &mut lines,
            format!("{}: {}", limit.source.to_ascii_uppercase(), limit.message),
        );
    }
    lines.join("\n")
}

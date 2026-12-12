use super::{CodeDiffQuery, CodeDiffView, Syntax, Target};
use crate::{
    Format, ToolError,
    pkg_info::REGISTRIES,
    repository_target::{RepositoryTargetError, parse_repository_target},
};
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
pub struct CodeDiffOptions {
    pub view: Option<CodeDiffView>,
    pub path_glob: Option<String>,
    pub max_files: Option<i64>,
    pub max_patch_bytes: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CodeDiffMcpInput {
    pub target: String,
    pub from: String,
    pub to: String,
    #[serde(flatten)]
    pub options: CodeDiffOptions,
    #[serde(default)]
    pub format: Format,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Source {
    CliTarget,
    CliRepository,
    McpTarget,
}

impl CodeDiffMcpInput {
    pub fn prepare(self) -> Result<CodeDiffQuery, ToolError> {
        let target = parse_target(&self.target, Source::McpTarget)?;
        let from = endpoint(&self.from, "from")?;
        let to = endpoint(&self.to, "to")?;
        build(target, from, to, self.options, Syntax::Mcp)
    }
}

impl CodeDiffQuery {
    pub fn prepare_cli(
        target: Option<&str>,
        repo_url: Option<&str>,
        range: &str,
        options: CodeDiffOptions,
    ) -> Result<Self, ToolError> {
        let result = (|| {
            let target = match (target, repo_url) {
                (Some(target), None) => parse_target(target, Source::CliTarget)?,
                (None, Some(repo_url)) => parse_target(repo_url, Source::CliRepository)?,
                (Some(_), Some(_)) => {
                    return Err(invalid("Provide either `target` or `repoUrl`, not both."));
                }
                (None, None) => {
                    return Err(invalid("Provide exactly one of `target` or `repoUrl`."));
                }
            };
            let (from, to) = parse_range(range)?;
            build(target, from, to, options, Syntax::Cli)
        })();
        result.map_err(|error| {
            let message = error
                .message
                .replace(
                    "The maximum patch byte limit is valid only when the view is patch.",
                    "The `--max-patch-bytes` option is valid only when `--patch` is selected.",
                )
                .replace("Path glob", "`<path-glob>`")
                .replace(
                    "Repository target must identify a repository, not a package.",
                    "`--repo-url` must identify a repository target.",
                )
                .replace("`repoUrl`", "`--repo-url`")
                .replace("`range`", "`<from>..<to>`");
            ToolError { message, ..error }
        })
    }
}

fn check_provider(url: &str) -> Result<(), ToolError> {
    let host = url
        .strip_prefix("https://")
        .and_then(|url| url.split_once('/'))
        .map(|(host, _)| host);
    if matches!(host, Some("github.com" | "gitlab.com" | "codeberg.org")) {
        Ok(())
    } else {
        Err(invalid(
            "The public code diff API supports GitHub, GitLab, and Codeberg repository targets.",
        ))
    }
}

fn parse_target(spec: &str, source: Source) -> Result<Target, ToolError> {
    let spec = spec.trim();
    let endpoints = if source == Source::McpTarget {
        "the comparison endpoints"
    } else {
        "`range`"
    };
    if let Some(repository) = parse_repository_target(spec) {
        let url = match &repository {
            Ok(repository) => &repository.url,
            Err(RepositoryTargetError::LegacyRef { url, .. }) => url,
            Err(RepositoryTargetError::Invalid(_)) => return Err(invalid_target()),
        };
        check_provider(url)?;
        let repository = repository?;
        if repository.git_ref.is_some() {
            return Err(invalid(format!(
                "Repository targets must not include a ref; put both refs in {endpoints}."
            )));
        }
        return Ok(Target::Repository {
            url: repository.url,
        });
    }
    let package = crate::Target::parse(spec).map_err(|_| invalid_target())?;
    if package.version.is_some() && source != Source::CliRepository {
        return Err(invalid(format!(
            "Package targets must not include a version; put both versions in {endpoints}."
        )));
    }
    if source == Source::CliRepository {
        return Err(invalid(
            "Repository target must identify a repository, not a package.",
        ));
    }
    if package.registry == "pub" {
        return Err(invalid(
            "The public code diff API does not support the pub registry.",
        ));
    }
    Ok(Target::Package {
        registry: package.registry,
        name: package.name,
    })
}

fn invalid_target() -> ToolError {
    invalid(format!(
        "Invalid Diff target. Expected an unversioned package target `<registry>:<name>` (for example `npm:express`; supported registries: {}) or an unversioned repository target (for example `github:expressjs/express`, `codeberg:owner/repo`, or `gitlab:group/subgroup/project`).",
        REGISTRIES
            .iter()
            .copied()
            .filter(|registry| *registry != "pub")
            .collect::<Vec<_>>()
            .join(", ")
    ))
}

fn parse_range(range: &str) -> Result<(&str, &str), ToolError> {
    if range.contains("...") {
        return Err(invalid(
            "Diff range must use one `from..to` separator, not `...`.",
        ));
    }
    let Some((from, to)) = range.split_once("..").filter(|(_, to)| !to.contains("..")) else {
        return Err(invalid(
            "Diff range must contain exactly one `from..to` separator.",
        ));
    };
    let (from, to) = (from.trim(), to.trim());
    if from.is_empty() || to.is_empty() {
        return Err(invalid("Diff range endpoints must not be empty."));
    }
    Ok((from, to))
}

fn endpoint<'a>(input: &'a str, label: &str) -> Result<&'a str, ToolError> {
    let endpoint = input.trim();
    if endpoint.is_empty() {
        return Err(invalid(format!("Diff {label} endpoint must not be empty.")));
    }
    Ok(endpoint)
}

fn build(
    target: Target,
    from: &str,
    to: &str,
    options: CodeDiffOptions,
    syntax: Syntax,
) -> Result<CodeDiffQuery, ToolError> {
    let view = options.view.unwrap_or(match syntax {
        Syntax::Cli => CodeDiffView::Patch,
        Syntax::Mcp => CodeDiffView::NameStatus,
    });
    if let Some(glob) = &options.path_glob {
        validate_glob(glob)?;
    }
    let max_files = bounded(options.max_files, "Maximum files", 1, 300)?.map(|value| value as u16);
    let max_patch_bytes = bounded(
        options.max_patch_bytes,
        "Maximum patch bytes",
        1024,
        2_097_152,
    )?;
    if max_patch_bytes.is_some() && view != CodeDiffView::Patch {
        return Err(invalid(
            "The maximum patch byte limit is valid only when the view is patch.",
        ));
    }
    Ok(CodeDiffQuery {
        target,
        from: from.into(),
        to: to.into(),
        view,
        path_glob: options.path_glob,
        max_files,
        max_patch_bytes,
        syntax,
    })
}

fn bounded(
    value: Option<i64>,
    name: &str,
    minimum: u32,
    maximum: u32,
) -> Result<Option<u32>, ToolError> {
    value
        .map(|value| {
            u32::try_from(value)
                .ok()
                .filter(|value| (minimum..=maximum).contains(value))
                .ok_or_else(|| {
                    invalid(format!(
                        "{name} must be an integer from {minimum} through {maximum}."
                    ))
                })
        })
        .transpose()
}

fn validate_glob(glob: &str) -> Result<(), ToolError> {
    if glob.is_empty() {
        return Err(invalid("Path glob must not be empty when supplied."));
    }
    if glob.len() > 1024 {
        return Err(invalid("Path glob must be at most 1024 UTF-8 bytes."));
    }
    if glob == ":"
        || [":(", ":/", ":!", ":^"]
            .iter()
            .any(|prefix| glob.starts_with(prefix))
    {
        return Err(invalid(
            "Path glob does not support Git pathspec magic; pass one bounded glob.",
        ));
    }
    let mut invalid_pair = false;
    for component in glob.split('/') {
        if component.is_empty() {
            return Err(invalid(
                "Path glob must use non-empty repository-relative components.",
            ));
        }
        let mut literal = String::new();
        let mut chars = component.chars();
        let mut previous_star = false;
        while let Some(character) = chars.next() {
            match character {
                '\\' => {
                    literal.push(chars.next().ok_or_else(|| {
                        invalid(
                            "Path glob backslashes must escape one following non-slash character.",
                        )
                    })?);
                    previous_star = false;
                }
                '[' | ']' | '{' | '}' | '!' => {
                    return Err(invalid(
                        "Path glob does not support unescaped brackets, braces, or `!`.",
                    ));
                }
                character => {
                    let star = character == '*';
                    invalid_pair |= star && previous_star && component != "**";
                    previous_star = star;
                    literal.push(character);
                }
            }
        }
        if matches!(literal.as_str(), "." | "..") {
            return Err(invalid(
                "Path glob must not contain `.` or `..` components.",
            ));
        }
    }
    if invalid_pair {
        return Err(invalid(
            "Path glob allows adjacent stars only as an exact `**` component.",
        ));
    }
    Ok(())
}

fn invalid(message: impl Into<String>) -> ToolError {
    ToolError::argument(message)
}

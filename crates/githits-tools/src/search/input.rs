use super::{SearchQuery, SearchStatusQuery, SearchSyntax};
use crate::{
    Target, ToolError, Url, pkg_info::REGISTRIES, repository_target::parse_repository_target,
};
use githits_api::{
    MAX_SEARCH_WAIT_TIMEOUT_MS, SearchFilters, SearchRequest, SearchSource, SearchTarget,
};
use serde::Deserialize;

pub(super) const DEFAULT_WAIT_MS: u32 = 30_000;
pub(super) const DEFAULT_LIMIT: u16 = 10;

#[derive(Debug, Deserialize)]
pub struct SearchInput {
    pub query: String,
    pub target: Option<String>,
    #[serde(default)]
    pub targets: Vec<String>,
    pub source: Option<String>,
    pub public_only: Option<bool>,
    pub allow_partial_results: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub wait_timeout_ms: Option<i64>,
    pub kind: Option<String>,
    pub category: Option<String>,
    pub path_prefix: Option<String>,
    pub file_intent: Option<String>,
    pub name: Option<String>,
    pub language: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SearchStatusInput {
    pub search_ref: String,
    pub wait_timeout_ms: Option<i64>,
}

impl SearchStatusInput {
    pub fn prepare(self, syntax: SearchSyntax) -> Result<SearchStatusQuery, ToolError> {
        let wait_timeout_ms = wait(self.wait_timeout_ms, syntax)?;
        if matches!(self.search_ref.as_str(), "" | "." | "..") {
            return Err(ToolError::argument(match syntax {
                SearchSyntax::Cli if self.search_ref.is_empty() => {
                    "Provide a non-empty <search-ref>."
                }
                SearchSyntax::Cli => "<search-ref> must not be '.' or '..'.",
                SearchSyntax::Mcp => "search_ref must be a nonempty path segment.",
            }));
        }
        Ok(SearchStatusQuery {
            search_ref: self.search_ref,
            wait_timeout_ms,
        })
    }
}

impl SearchInput {
    pub fn prepare(self, syntax: SearchSyntax) -> Result<SearchQuery, ToolError> {
        let targets = targets(self.target.as_deref(), &self.targets, syntax)?;
        let raw_query = self.query.trim();
        if raw_query.is_empty() {
            return Err(ToolError::argument("Query cannot be empty."));
        }
        let source = self.source.as_deref().map(parse_source).transpose()?;
        let selects_code = source == Some(SearchSource::Code)
            || (source.is_none()
                && targets
                    .iter()
                    .any(|target| !matches!(target, SearchTarget::Site { .. })));
        let path_prefix = nonempty(self.path_prefix);
        if path_prefix.is_some() && !selects_code {
            return Err(ToolError::argument(
                "Path prefixes require a code search source. Remove the path prefix for documentation or symbol searches.",
            ));
        }
        let limit = integer(
            self.limit,
            syntax,
            "limit",
            1,
            100,
            u32::from(DEFAULT_LIMIT),
        )? as u16;
        let offset = integer(self.offset, syntax, "offset", 0, i32::MAX as u32, 0)?;
        let wait_timeout_ms = wait(self.wait_timeout_ms, syntax)?;
        let query = compile(raw_query, self.name.as_deref(), self.language.as_deref())?;
        let filters = if source == Some(SearchSource::Docs) {
            None
        } else {
            let filters = SearchFilters {
                kind: lower(self.kind),
                category: lower(self.category),
                path_prefix,
                file_intent: lower(self.file_intent),
                public_only: self.public_only.filter(|value| *value),
            };
            [
                filters.kind.is_some(),
                filters.category.is_some(),
                filters.path_prefix.is_some(),
                filters.file_intent.is_some(),
                filters.public_only.is_some(),
            ]
            .into_iter()
            .any(|present| present)
            .then_some(filters)
        };
        Ok(SearchQuery {
            request: SearchRequest {
                query,
                targets,
                sources: source.map(|source| vec![source]),
                filters,
                allow_partial_results: self.allow_partial_results.unwrap_or(true),
                limit,
                offset,
                wait_timeout_ms,
            },
            raw_query: raw_query.to_owned(),
        })
    }
}

fn targets(
    target: Option<&str>,
    many: &[String],
    syntax: SearchSyntax,
) -> Result<Vec<SearchTarget>, ToolError> {
    if many.len() > 20 {
        return Err(ToolError::argument("Search supports up to 20 targets."));
    }
    let target = target.filter(|value| syntax == SearchSyntax::Cli || !value.trim().is_empty());
    let single = target.map(parse_target).transpose()?;
    let mut targets = Vec::new();
    for spec in many {
        if syntax == SearchSyntax::Mcp && spec.trim().is_empty() {
            continue;
        }
        let parsed = parse_target(spec)?;
        if !targets.contains(&parsed) {
            targets.push(parsed);
        }
    }
    match (single, targets.is_empty()) {
        (Some(_), false) => Err(ToolError::argument(
            "Provide either `target` for one search target or `targets` for multiple, not both.",
        )),
        (None, true) => Err(ToolError::argument(
            "Provide either `target` for one search target or `targets` for multiple; neither was set.",
        )),
        (Some(single), true) => Ok(vec![single]),
        (None, false) => Ok(targets),
    }
}

pub(crate) fn parse_target(spec: &str) -> Result<SearchTarget, ToolError> {
    let spec = spec.trim();
    if spec.is_empty() {
        return Err(ToolError::argument("Target spec cannot be empty."));
    }
    if spec
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("site:"))
    {
        return site(spec);
    }
    if let Some(repository) = parse_repository_target(spec) {
        let repository = repository?;
        return Ok(SearchTarget::Repository {
            repo_url: repository.url,
            git_ref: repository.git_ref,
        });
    }
    let package = Target::parse(spec).map_err(|error| {
        let registries = REGISTRIES.iter().copied().filter(|registry| *registry != "pub").collect::<Vec<_>>().join(", ");
        ToolError::argument(format!(
            "{} Expected package target <registry>:<name>[@<version>] (public search registries: {registries}) or repository target github:owner/repo, codeberg:owner/repo, gitlab:group[/subgroup...]/project, lp:PROJECT, or launchpad:~owner/+git/repo with optional @ref (approved full HTTPS URLs also accepted; GitHub additionally supports github.com/owner/repo and HTTP).",
            error.message,
        ))
    })?;
    if package.registry == "pub" {
        return Err(ToolError::argument(
            "The public search API does not support the pub registry.",
        ));
    }
    Ok(SearchTarget::Package {
        registry: package.registry.into(),
        name: package.name,
        version: package.version,
    })
}

fn site(spec: &str) -> Result<SearchTarget, ToolError> {
    let raw = spec["site:".len()..].trim();
    if raw.is_empty() {
        return Err(ToolError::argument(
            "Site target cannot be empty. Expected site:<host[/path]> for an exact documentation site.",
        ));
    }
    let lowercase = raw.to_ascii_lowercase();
    let site = if lowercase.starts_with("https://") || lowercase.starts_with("http://") {
        let url = Url::parse(raw).map_err(|_| invalid_site(spec))?;
        let host = url.host_str().ok_or_else(|| invalid_site(spec))?;
        let port = url
            .port()
            .map_or_else(String::new, |port| format!(":{port}"));
        format!("{host}{port}{}", url.path())
    } else {
        let host_end = raw.find('/').unwrap_or(raw.len());
        format!(
            "{}{}",
            raw[..host_end].to_ascii_lowercase(),
            &raw[host_end..]
        )
    };
    let site = site.trim_end_matches('/');
    if site.is_empty() || site.chars().any(char::is_whitespace) {
        return Err(ToolError::argument(format!(
            "Invalid site target {}. Expected site:<host[/path]> for an exact documentation site.",
            serde_json::json!(spec),
        )));
    }
    Ok(SearchTarget::Site {
        site: format!("site:{site}"),
    })
}

fn invalid_site(spec: &str) -> ToolError {
    ToolError::argument(format!(
        "Invalid site target {}. Expected site:<host[/path]> or site:https://<host[/path]>.",
        serde_json::json!(spec)
    ))
}

fn parse_source(source: &str) -> Result<SearchSource, ToolError> {
    match source {
        "docs" => Ok(SearchSource::Docs),
        "code" => Ok(SearchSource::Code),
        "symbol" => Ok(SearchSource::Symbol),
        _ => Err(ToolError::argument("Source must be docs, code, or symbol.")),
    }
}

fn compile(query: &str, name: Option<&str>, language: Option<&str>) -> Result<String, ToolError> {
    let mut qualifiers = Vec::new();
    for (field, value) in [("name", name), ("lang", language)] {
        let Some(value) = value.filter(|value| !value.is_empty()) else {
            continue;
        };
        let value = value.trim();
        if value.is_empty() {
            return Err(ToolError::argument(
                "Structured qualifier values cannot be empty.",
            ));
        }
        let boolean = value
            .split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '_')
            .any(|word| matches!(word, "AND" | "OR"));
        let quoted = boolean
            || value
                .chars()
                .any(|ch| ch.is_whitespace() || matches!(ch, '(' | ')' | ':' | '"' | '-'));
        let value = if quoted {
            format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
        } else {
            value.to_owned()
        };
        qualifiers.push(format!("{field}:{value}"));
    }
    if qualifiers.is_empty() {
        Ok(query.to_owned())
    } else {
        Ok(format!("({query}) AND ({})", qualifiers.join(" AND ")))
    }
}

fn wait(value: Option<i64>, syntax: SearchSyntax) -> Result<u32, ToolError> {
    integer(
        value,
        syntax,
        "wait_timeout_ms",
        0,
        MAX_SEARCH_WAIT_TIMEOUT_MS,
        DEFAULT_WAIT_MS,
    )
}

fn integer(
    value: Option<i64>,
    syntax: SearchSyntax,
    name: &str,
    lower: u32,
    upper: u32,
    default: u32,
) -> Result<u32, ToolError> {
    let Some(value) = value else {
        return Ok(default);
    };
    if !(i64::from(lower)..=i64::from(upper)).contains(&value) {
        return Err(ToolError::argument(format!(
            "{} must be a safe integer from {lower} to {upper}.",
            field(syntax, name)
        )));
    }
    Ok(value as u32)
}

fn field(syntax: SearchSyntax, name: &str) -> &str {
    match (syntax, name) {
        (SearchSyntax::Cli, "wait_timeout_ms") => "--wait",
        (SearchSyntax::Cli, "limit") => "--limit",
        (SearchSyntax::Cli, "offset") => "--offset",
        _ => name,
    }
}

fn nonempty(value: Option<String>) -> Option<String> {
    value.filter(|value| !value.is_empty())
}

fn lower(value: Option<String>) -> Option<String> {
    nonempty(value).map(|value| value.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_status_rejects_empty_and_dot_segments_with_host_operand_names() {
        for (reference, cli_message) in [
            ("", "Provide a non-empty <search-ref>."),
            (".", "<search-ref> must not be '.' or '..'."),
            ("..", "<search-ref> must not be '.' or '..'."),
        ] {
            for (syntax, message) in [
                (SearchSyntax::Cli, cli_message),
                (
                    SearchSyntax::Mcp,
                    "search_ref must be a nonempty path segment.",
                ),
            ] {
                let error = SearchStatusInput {
                    search_ref: reference.into(),
                    wait_timeout_ms: None,
                }
                .prepare(syntax)
                .err()
                .unwrap();
                assert_eq!(error.code, "INVALID_ARGUMENT");
                assert_eq!(error.message, message);
            }
        }
    }

    #[test]
    fn kernel_org_keeps_origins_and_opaque_refs_in_multi_target_search() {
        let origin = "https://git.kernel.org/pub/scm/Team.A/Sub_1-2/Foo.git.git";
        let values = [
            "github:owner/project".into(),
            format!(" {origin}@feature/a@b "),
        ];
        for syntax in [SearchSyntax::Cli, SearchSyntax::Mcp] {
            let parsed = targets(None, &values, syntax).unwrap();
            assert_eq!(parsed.len(), 2);
            assert_eq!(
                parsed[1],
                SearchTarget::Repository {
                    repo_url: origin.into(),
                    git_ref: Some("feature/a@b".into()),
                }
            );
        }
    }

    #[test]
    fn kernel_org_requires_a_literal_port_free_origin() {
        for authority in [
            "git.kernel.org:443",
            "git.kernel.org:",
            "git.kernel.org:8443",
            "GIT.kernel.org",
            "%67it.kernel.org",
        ] {
            let error =
                parse_target(&format!("https://{authority}/pub/scm/git/git.git")).unwrap_err();
            assert!(
                error
                    .message
                    .contains("Use https://git.kernel.org/pub/scm/"),
                "{}",
                error.message
            );
        }
        for spec in [
            "http://git.kernel.org/pub/scm/git/git.git",
            "HTTPS://git.kernel.org/pub/scm/git/git.git",
            "git://git.kernel.org/pub/scm/git/git.git",
            "kernel_org:pub/scm/git/git.git",
            "git.kernel.org/pub/scm/git/git.git",
            "https://git.kernel.org/scm/git/git.git",
        ] {
            assert!(parse_target(spec).is_err(), "{spec}");
        }
        for path in [
            "git.git",
            "git/git",
            "git/git.GIT",
            "git/git.git/",
            "git/git.git/@main",
            "git//git.git",
            "./git.git",
            "git/../git.git",
            "git/.git",
            "git/..git",
            "git/...git",
            "git.git/sub.git",
            "git/git.git/tree",
            "g%69t/git.git",
            "git/g+it.git",
            "git/gít.git",
            "git/git.git?",
            "git/git.git@",
            "git/git.git@main\nnext",
            "git/git.git@main\rnext",
            "git/git.git@main\u{2028}next",
            "git/git.git@main\u{2029}next",
        ] {
            assert!(
                parse_target(&format!("https://git.kernel.org/pub/scm/{path}")).is_err(),
                "{path}"
            );
        }
    }

    #[test]
    fn canonicalizes_repository_aliases_and_keeps_refs_opaque() {
        let values = [
            "https://go.googlesource.com/sync.git/",
            "https://go.googlesource.com/sync",
            "lp:%7EOwner/%50roject/%2Bgit/Repo%402@main",
            "git://git.launchpad.net:9418/~Owner/Project/+git/Repo%402@main",
            "gitlab:group/sub_group/project@refs/heads/example",
        ]
        .map(str::to_owned);
        assert_eq!(
            targets(None, &values, SearchSyntax::Mcp).unwrap(),
            [
                ("https://go.googlesource.com/sync", None),
                (
                    "https://git.launchpad.net/~Owner/Project/+git/Repo@2",
                    Some("main")
                ),
                (
                    "https://gitlab.com/group/sub_group/project",
                    Some("refs/heads/example")
                ),
            ]
            .map(|(repo_url, git_ref)| SearchTarget::Repository {
                repo_url: repo_url.into(),
                git_ref: git_ref.map(str::to_owned),
            }),
        );
    }

    #[test]
    fn invalid_targets_offer_a_copyable_recovery() {
        for (target, guidance) in [
            ("facebook/react", "or repository target github:owner/repo"),
            (
                "github:facebook/react#main",
                r#"Use "github:facebook/react@main""#,
            ),
            (
                "https://unsupported.example/owner/repo",
                "unsupported/self-hosted hosts and nondefault ports are not accepted",
            ),
            (
                "github:owner-/repo",
                "must use a valid GitHub owner name. Use github:owner/repo",
            ),
            (
                "github:owner/repo/tree/main",
                "GitHub web subpaths are not repository targets. Use github:owner/repo",
            ),
            (
                "site:docs example.test",
                "site:<host[/path]> for an exact documentation site",
            ),
        ] {
            let error = parse_target(target).unwrap_err();
            assert_eq!(error.code, "INVALID_ARGUMENT");
            assert!(
                error.message.contains(guidance),
                "{target}: {}",
                error.message
            );
        }
    }

    #[test]
    fn rejects_web_paths_and_invalid_repository_components() {
        for value in [
            "github:owner/repo/tree/main",
            "github:owner-/repo",
            "codeberg:owner/-repo",
            "gitlab:admin/project",
            "gitlab:group/project/tree/main",
            "gitlab:group/project/info/lfs/objects",
            "https://go.googlesource.com:443/sync",
            "https://go.googlesource.com/sync.git.git",
            "lp:~owner/+git/repo%2Fchild",
            "lp:~owner/+git/repo%2540child",
            "lp:~owner/+git/repo%",
            "git://git.launchpad.net/PROJECT",
        ] {
            assert!(parse_target(value).is_err(), "accepted {value}");
        }
        assert_eq!(
            parse_target("lp:PROJECT@refs/heads/main").unwrap(),
            SearchTarget::Repository {
                repo_url: "https://git.launchpad.net/PROJECT".into(),
                git_ref: Some("refs/heads/main".into()),
            },
        );
    }
}

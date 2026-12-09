use super::{SearchQuery, SearchStatusQuery, SearchSyntax};
use crate::{Target, ToolError, Url};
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
            return Err(ToolError::argument(
                "search_ref must be a nonempty path segment.",
            ));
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

fn parse_target(spec: &str) -> Result<SearchTarget, ToolError> {
    let spec = spec.trim();
    if spec.is_empty() {
        return Err(ToolError::argument("Target spec cannot be empty."));
    }
    let lowercase = spec.to_ascii_lowercase();
    if lowercase.starts_with("site:") {
        return site(&spec["site:".len()..]);
    }
    for (prefix, host) in [
        ("github:", "github.com"),
        ("codeberg:", "codeberg.org"),
        ("gitlab:", "gitlab.com"),
        ("launchpad:", "git.launchpad.net"),
        ("lp:", "git.launchpad.net"),
    ] {
        if lowercase.starts_with(prefix) {
            return repository(&format!("https://{host}/{}", &spec[prefix.len()..]));
        }
    }
    if lowercase.starts_with("github.com/") {
        return repository(&format!("https://{spec}"));
    }
    if [
        "http://",
        "https://",
        "git://git.launchpad.net/",
        "git://git.launchpad.net:9418/",
    ]
    .iter()
    .any(|prefix| lowercase.starts_with(prefix))
    {
        return repository(spec);
    }
    let package = Target::parse(spec)?;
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

fn site(raw: &str) -> Result<SearchTarget, ToolError> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(ToolError::argument(
            "Site target cannot be empty. Expected site:<host[/path]> for an exact documentation site.",
        ));
    }
    let lowercase = raw.to_ascii_lowercase();
    let site = if lowercase.starts_with("https://") || lowercase.starts_with("http://") {
        let url = Url::parse(raw).map_err(|_| invalid_site(raw))?;
        let host = url.host_str().ok_or_else(|| invalid_site(raw))?;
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
        return Err(invalid_site(raw));
    }
    Ok(SearchTarget::Site {
        site: format!("site:{site}"),
    })
}

fn invalid_site(raw: &str) -> ToolError {
    ToolError::argument(format!(
        "Invalid site target {}. Expected site:<host[/path]> or site:https://<host[/path]>.",
        serde_json::json!(format!("site:{raw}"))
    ))
}

fn repository(raw: &str) -> Result<SearchTarget, ToolError> {
    let invalid = || {
        ToolError::argument(
            "Repository target must name a supported public repository, with optional @gitRef suffix.",
        )
    };
    let (scheme, address) = raw.split_once("://").ok_or_else(invalid)?;
    let (authority, path) = address.split_once('/').ok_or_else(invalid)?;
    if authority.contains('@') {
        return Err(ToolError::argument(
            "Repository URL targets must not include credentials.",
        ));
    }
    if authority
        .chars()
        .any(|ch| ch.is_whitespace() || matches!(ch, '\\' | '?' | '#'))
    {
        return Err(invalid());
    }
    let url = Url::parse(&format!("{scheme}://{authority}")).map_err(|_| invalid())?;
    let host = url.host_str().ok_or_else(invalid)?;
    let host = match host {
        "code.launchpad.net" => "git.launchpad.net",
        host => host,
    };
    let supported = matches!(
        host,
        "github.com" | "codeberg.org" | "gitlab.com" | "git.launchpad.net"
    ) || (host.ends_with(".googlesource.com")
        && authority.eq_ignore_ascii_case(host));
    if !supported || (url.port().is_some() && !(url.scheme() == "git" && url.port() == Some(9418)))
    {
        return Err(invalid());
    }
    if url.scheme() == "http" && host != "github.com" {
        return Err(invalid());
    }
    let (path, reference) = path
        .split_once('@')
        .map_or((path, None), |(path, reference)| (path, Some(reference)));
    let path = path.strip_suffix('/').unwrap_or(path);
    if path.is_empty()
        || raw.contains(['#', '?'])
        || path.chars().any(|ch| ch.is_whitespace() || ch == '\\')
        || path.split('/').any(|part| matches!(part, "" | "." | ".."))
        || reference == Some("")
    {
        return Err(invalid());
    }
    Ok(SearchTarget::Repository {
        repo_url: format!("https://{host}/{path}"),
        git_ref: reference.map(str::to_owned),
    })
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
    if value.is_some_and(|value| value > i64::from(MAX_SEARCH_WAIT_TIMEOUT_MS)) {
        return Err(ToolError::argument(format!(
            "{} exceeds the public API limit of {MAX_SEARCH_WAIT_TIMEOUT_MS} ms.",
            field(syntax, "wait_timeout_ms")
        )));
    }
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

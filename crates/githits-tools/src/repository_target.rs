use crate::{ToolError, Url};
use regex::Regex;
use std::sync::LazyLock;

pub(crate) struct RepositoryTarget {
    pub url: String,
    pub git_ref: Option<String>,
    known_provider: bool,
}

impl RepositoryTarget {
    /// Only known provider identities can bypass exact resolution locally.
    /// Mutable Launchpad defaults still require the resolver.
    pub(crate) fn has_canonical_identity(&self) -> bool {
        self.known_provider
            && self
                .url
                .strip_prefix("https://git.launchpad.net/")
                .is_none_or(|path| {
                    valid_launchpad_path(&path.split('/').collect::<Vec<_>>(), false)
                })
    }
}

pub(crate) enum RepositoryTargetError {
    Invalid(ToolError),
    LegacyRef { original: String },
}

impl From<ToolError> for RepositoryTargetError {
    fn from(error: ToolError) -> Self {
        Self::Invalid(error)
    }
}

impl From<RepositoryTargetError> for ToolError {
    fn from(error: RepositoryTargetError) -> Self {
        match error {
            RepositoryTargetError::Invalid(error) => error,
            RepositoryTargetError::LegacyRef { original, .. } => {
                let migrated = original.replacen('#', "@", 1);
                ToolError::argument(format!(
                    "Repository target {} uses legacy #ref syntax. Use {}; # is reserved for semantic fragments.",
                    serde_json::json!(original),
                    serde_json::json!(migrated),
                ))
            }
        }
    }
}

/// Validate an explicit repository operand independently of the separate Git ref.
pub fn validate_repository_target(spec: &str) -> Result<(), ToolError> {
    parse_repository_target(spec).ok_or_else(invalid)??;
    Ok(())
}

pub(crate) fn parse_repository_target(
    spec: &str,
) -> Option<Result<RepositoryTarget, RepositoryTargetError>> {
    let spec = spec.trim();
    let lowercase = spec.to_ascii_lowercase();
    for (prefix, host) in [
        ("github:", "github.com"),
        ("codeberg:", "codeberg.org"),
        ("gitlab:", "gitlab.com"),
        ("launchpad:", "git.launchpad.net"),
        ("lp:", "git.launchpad.net"),
    ] {
        if lowercase.starts_with(prefix) {
            return Some(parse_url(
                &format!("https://{host}/{}", &spec[prefix.len()..]),
                spec,
            ));
        }
    }
    if let Some((host, path)) = spec
        .get(..10)
        .filter(|prefix| prefix.eq_ignore_ascii_case("ssh://git@"))
        .and_then(|_| spec[10..].split_once('/'))
        .map(|(authority, path)| (authority.strip_suffix(":22").unwrap_or(authority), path))
        .or_else(|| {
            spec.get(..4)
                .filter(|prefix| prefix.eq_ignore_ascii_case("git@"))?;
            spec[4..].split_once(':')
        })
        .filter(|(host, _)| !host.is_empty() && !host.contains([':', '/']))
    {
        return Some(parse_url(&format!("https://{host}/{path}"), spec));
    }
    if lowercase.starts_with("github.com/") {
        return Some(parse_url(&format!("https://{spec}"), spec));
    }
    if lowercase.starts_with("http://")
        || lowercase.starts_with("https://")
        || lowercase
            .strip_prefix("git://")
            .and_then(|address| address.split_once('/'))
            .is_some_and(|(authority, _)| authority.split(':').next() == Some("git.launchpad.net"))
    {
        return Some(parse_url(spec, spec));
    }
    None
}

fn parse_url(raw: &str, original: &str) -> Result<RepositoryTarget, RepositoryTargetError> {
    let (scheme, address) = raw.split_once("://").ok_or_else(invalid)?;
    let (authority, path) = address.split_once('/').ok_or_else(invalid)?;
    // Match the TypeScript parser's single-line path, including the opaque ref.
    if path.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
        return Err(invalid().into());
    }
    if authority.contains('@') {
        return Err(
            ToolError::argument("Repository URL targets must not include credentials.").into(),
        );
    }
    if authority.chars().any(|ch| {
        ch.is_whitespace() || ch.is_control() || matches!(ch, '\\' | '?' | '#' | '\u{feff}')
    }) {
        return Err(invalid().into());
    }
    let url = Url::parse(&format!("{scheme}://{authority}")).map_err(|_| invalid())?;
    let host = url.host_str().ok_or_else(invalid)?;
    let host = match host {
        "code.launchpad.net" => "git.launchpad.net",
        host => host,
    };
    let google = host
        .strip_suffix(".googlesource.com")
        .is_some_and(|subdomain| {
            host.len() <= 253 && subdomain.split('.').all(|label| valid_dns_label(label, 63))
        });
    let (provider, prefix, form) = match host {
        "github.com" => ("GitHub", Some("github:"), "owner/repo"),
        "codeberg.org" => ("Codeberg", Some("codeberg:"), "owner/repo"),
        "gitlab.com" => ("GitLab", Some("gitlab:"), "group[/subgroup...]/project"),
        "git.launchpad.net" => ("Launchpad", None, ""),
        "git.kernel.org" => ("kernel.org", None, "pub/scm/<namespace...>/<project>.git"),
        _ if google => ("Googlesource", None, "project[/subproject...]"),
        _ => ("Public", None, ""),
    };
    let guidance = match (provider, prefix) {
        ("Launchpad", _) => {
            "Use lp:PROJECT or lp:~owner/project/+git/repo, with optional @ref.".into()
        }
        (_, Some(prefix)) => {
            format!("Use {prefix}{form} with optional @gitRef, or https://{host}/{form}.")
        }
        ("Public", _) => "Use a full HTTPS repository URL with optional @gitRef.".into(),
        _ => format!("Use https://{host}/{form} with optional @gitRef."),
    };
    let with_guidance = |message: &str| {
        RepositoryTargetError::Invalid(ToolError::argument(format!("{message} {guidance}")))
    };
    let ssh = original
        .get(..10)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("ssh://git@"))
        || original
            .get(..4)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("git@"));
    // URL parsing folds case and default ports. This provider requires a literal origin.
    if host == "git.kernel.org" && (ssh || !raw.starts_with("https://git.kernel.org/")) {
        return Err(with_guidance("Expected an exact kernel.org HTTPS origin."));
    }
    if authority.ends_with(':') {
        return Err(ToolError::argument("Repository ports must be nonempty.").into());
    }
    if url.port().is_some() && !(url.scheme() == "git" && url.port() == Some(9418)) {
        return Err(ToolError::argument(
            "Repository URL targets must not include nondefault ports.",
        )
        .into());
    }
    if provider == "Public"
        && (!authority.eq_ignore_ascii_case(host)
            || (!host.starts_with('[')
                && (host.len() > 253
                    || !host
                        .strip_suffix('.')
                        .unwrap_or(host)
                        .split('.')
                        .all(|label| valid_dns_label(label, 63)))))
    {
        return Err(ToolError::argument(
            "Use a valid HTTPS repository hostname without an explicit port.",
        )
        .into());
    }
    if google && !authority.eq_ignore_ascii_case(host) {
        return Err(ToolError::argument(
            "Use a valid Googlesource HTTPS hostname without an explicit port.",
        )
        .into());
    }
    if (url.scheme() == "http" && host != "github.com")
        || (ssh && (google || host == "git.launchpad.net"))
    {
        return Err(with_guidance(&format!(
            "{provider} repository URLs require HTTPS."
        )));
    }
    if path.contains('?') {
        return Err(with_guidance(
            "Repository URL targets must not include query parameters.",
        ));
    }
    if host == "github.com"
        && !path
            .split('/')
            .next()
            .is_some_and(|owner| valid_dns_label(owner, 39))
    {
        return Err(with_guidance(
            "Repository URL targets must use a valid GitHub owner name.",
        ));
    }
    if let Some((before, fragment)) = path.split_once('#') {
        if provider != "Public"
            && !fragment.is_empty()
            && !fragment.contains('#')
            && !before.contains('@')
            && normalized_path(host, url.scheme(), before)?.is_some()
        {
            return Err(RepositoryTargetError::LegacyRef {
                original: original.to_owned(),
            });
        }
        return Err(with_guidance(
            "Repository targets do not accept # fragments or legacy #ref suffixes. Use @gitRef for repository revisions; documentation locators with fragments must be passed unchanged to a documentation read.",
        ));
    }
    let (path, reference) = path
        .split_once('@')
        .map_or((path, None), |(path, reference)| (path, Some(reference)));
    if reference == Some("") {
        return Err(with_guidance("Repository refs must be nonempty."));
    }
    let path = normalized_path(host, url.scheme(), path)?.ok_or_else(|| match host {
        "git.launchpad.net" => with_guidance("Invalid Launchpad Git target."),
        "github.com" if path.strip_suffix('/').unwrap_or(path).split('/').count() == 2 => with_guidance("Repository URL targets must use a valid GitHub repository name."),
        _ if provider == "Public" => with_guidance("Repository URL targets must include a valid repository path."),
        _ => with_guidance(&format!("Repository URL targets must point to {host}/{form}; pass refs with @gitRef. {provider} web subpaths are not repository targets.")),
    })?;
    Ok(RepositoryTarget {
        url: format!("https://{host}/{path}"),
        git_ref: reference.map(str::to_owned),
        known_provider: provider != "Public",
    })
}

fn normalized_path(host: &str, scheme: &str, path: &str) -> Result<Option<String>, ToolError> {
    if host == "git.kernel.org" {
        let valid = path
            .strip_prefix("pub/scm/")
            .and_then(|tail| tail.rsplit_once('/'))
            .is_some_and(|(namespace, project)| {
                namespace
                    .split('/')
                    .all(|part| valid_component(part) && !part.ends_with(".git"))
                    && project.strip_suffix(".git").is_some_and(valid_component)
            });
        return Ok(valid.then(|| path.to_owned()));
    }
    let path = path.strip_suffix('/').unwrap_or(path);
    let google = host.ends_with(".googlesource.com");
    let path = if google {
        path.strip_suffix(".git").unwrap_or(path)
    } else {
        path
    };
    let decoded;
    let parts: Vec<_> = if host == "git.launchpad.net" {
        decoded = path
            .split('/')
            .map(decode_component)
            .collect::<Result<Vec<_>, _>>()?;
        decoded.iter().map(String::as_str).collect()
    } else {
        path.split('/').collect()
    };
    let valid = match host {
        "github.com" => {
            parts.len() == 2 && valid_dns_label(parts[0], 39) && valid_component(parts[1])
        }
        "codeberg.org" => {
            parts.len() == 2
                && parts
                    .iter()
                    .all(|part| starts_alphanumeric(part) && valid_component(part))
        }
        "gitlab.com" => valid_gitlab_path(&parts),
        "git.launchpad.net" => valid_launchpad_path(&parts, scheme == "https"),
        _ if google => {
            parts.iter().all(|part| valid_component(part))
                && !parts.last().is_some_and(|part| part.ends_with(".git"))
        }
        _ => parts.iter().all(|part| valid_generic_component(part)),
    };
    Ok(valid.then(|| parts.join("/")))
}

fn invalid() -> ToolError {
    ToolError::argument(
        "Repository target must be github:owner/repo, codeberg:owner/repo, gitlab:group[/subgroup...]/project, lp:PROJECT, launchpad:~owner/+git/repo, or a full HTTPS repository URL, with optional @gitRef suffix.",
    )
}

fn valid_dns_label(value: &str, max_len: usize) -> bool {
    value.len() <= max_len
        && starts_alphanumeric(value)
        && value
            .as_bytes()
            .last()
            .is_some_and(u8::is_ascii_alphanumeric)
        && value
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == b'-')
}

fn starts_alphanumeric(value: &str) -> bool {
    value
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
}

fn valid_component(value: &str) -> bool {
    !matches!(value, "" | "." | "..")
        && value
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || b"._-".contains(&ch))
}

/// Validate URL syntax without applying a particular provider's path grammar.
fn valid_generic_component(part: &str) -> bool {
    !part.is_empty()
        && part
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || b"._~!$&'()*+,;=:@-%".contains(&ch))
        && decode_component(part).is_ok_and(|decoded| {
            !matches!(decoded.as_str(), "." | "..")
                && !decoded.chars().any(|ch| {
                    ch.is_whitespace()
                        || ch.is_control()
                        || matches!(ch, '/' | '\\' | '?' | '#' | '\u{feff}')
                })
        })
}

fn valid_gitlab_path(parts: &[&str]) -> bool {
    static TOP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:-|\.well-known|404\.html|422\.html|500\.html|502\.html|503\.html|admin|api|apple-touch-icon\.png|assets|dashboard|deploy\.html|explore|favicon\.ico|favicon\.png|files|groups|health_check|help|import|jwt|login|oauth|profile|projects|public|robots\.txt|s|search|sitemap|sitemap\.xml|sitemap\.xml\.gz|slash-command-logo\.png|snippets|unsubscribes|uploads|users|v2)$").expect("valid GitLab top-level routes")
    });
    static PROJECT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:-|badges|blame|blob|builds|commits|create|create_dir|edit|files|find_file|new|preview|raw|refs|tree|update|wikis)$").expect("valid GitLab project routes")
    });
    static NESTED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)(?:^|/)(?:environments/folders|gitlab-lfs/objects|info/lfs/objects)(?:/|$)",
        )
        .expect("valid nested GitLab routes")
    });
    parts.len() >= 2
        && parts.iter().all(|part| {
            (starts_alphanumeric(part) || part.starts_with('_')) && valid_component(part)
        })
        && !TOP.is_match(parts[0])
        && parts[1..].iter().all(|part| !PROJECT.is_match(part))
        && !NESTED.is_match(&parts[1..].join("/"))
}

fn valid_launchpad_path(parts: &[&str], allow_default: bool) -> bool {
    fn valid(value: &str, extra: &[u8]) -> bool {
        starts_alphanumeric(value)
            && value
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || extra.contains(&ch))
    }
    fn namespace(value: &str) -> bool {
        valid(value, b"+._-")
    }
    fn repository(value: &str) -> bool {
        valid(value, b"+._@-") && !value.ends_with(".git")
    }
    fn owner(value: &str) -> bool {
        value.strip_prefix('~').is_some_and(namespace)
    }
    match parts {
        [who, "+git", repo] => owner(who) && repository(repo),
        [who, project, "+git", repo] => owner(who) && namespace(project) && repository(repo),
        [who, distro, "+source", source, "+git", repo] => {
            owner(who) && namespace(distro) && namespace(source) && repository(repo)
        }
        [project] if allow_default => namespace(project),
        [who, project] if allow_default => owner(who) && namespace(project),
        [distro, "+source", source] if allow_default => namespace(distro) && namespace(source),
        [who, distro, "+source", source] if allow_default => {
            owner(who) && namespace(distro) && namespace(source)
        }
        _ => false,
    }
}

fn decode_component(value: &str) -> Result<String, ToolError> {
    let error =
        || ToolError::argument("Repository paths must use valid percent-encoded components.");
    let mut bytes = value.bytes();
    let mut decoded = Vec::with_capacity(value.len());
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let high = bytes
                .next()
                .and_then(|ch| char::from(ch).to_digit(16))
                .ok_or_else(error)?;
            let low = bytes
                .next()
                .and_then(|ch| char::from(ch).to_digit(16))
                .ok_or_else(error)?;
            decoded.push((high * 16 + low) as u8);
        } else {
            decoded.push(byte);
        }
    }
    String::from_utf8(decoded).map_err(|_| error())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forwards_repository_urls_and_normalizes_git_clone_forms() {
        for (target, url) in [
            (
                "https://git.example.org/a/b@main",
                "https://git.example.org/a/b",
            ),
            (
                "https://gitlab.gnome.org/GNOME/pygobject@main",
                "https://gitlab.gnome.org/GNOME/pygobject",
            ),
            (
                "https://go.googlesource.com.example/Repo.git@main",
                "https://go.googlesource.com.example/Repo.git",
            ),
            (
                "git@gitlab.gnome.org:GNOME/pygobject@main",
                "https://gitlab.gnome.org/GNOME/pygobject",
            ),
            (
                "ssh://git@gitlab.gnome.org:22/GNOME/pygobject@main",
                "https://gitlab.gnome.org/GNOME/pygobject",
            ),
        ] {
            let parsed = parse_repository_target(target)
                .unwrap()
                .map_err(ToolError::from)
                .unwrap();
            assert_eq!(parsed.url, url);
            assert_eq!(parsed.git_ref.as_deref(), Some("main"));
            assert_eq!(crate::format::repository_name(&parsed.url), url);
        }
    }

    #[test]
    fn replays_unfamiliar_repository_paths_with_an_at_sign() {
        let url = "https://git.example.org/team/repo@archive";
        let target = format!("{}@main", crate::format::repository_name(url));
        let parsed = parse_repository_target(&target)
            .unwrap()
            .map_err(ToolError::from)
            .unwrap();
        assert_eq!(parsed.url, "https://git.example.org/team/repo%40archive");
        assert_eq!(parsed.git_ref.as_deref(), Some("main"));
    }

    #[test]
    fn rejects_invalid_generic_repository_urls() {
        for target in [
            "http://git.example.org/a/b",
            "https://git.example.org:443/a/b",
            "https://git.example.org:8443/a/b",
            "https://git.example.org:/a/b",
            "https://user:password@git.example.org/a/b",
            "https://git .example.org/a/b",
            "https://git.example.org/a b",
            "https://git.example.org/a//b",
            "https://git.example.org/a/%2E%2E/b",
            "https://git.example.org/a%2Fb",
            "https://git.example.org/a%23fragment",
            "https://git.example.org/a%3Fquery",
            "https://git.example.org/a/%GG",
            "https://git.example.org/a/b%EF%BB%BF",
            "https://git.example.org/a/b?query",
            "https://git.example.org/a/b#fragment",
            "ssh://other@git.example.org/a/b",
            "ssh://git@git.example.org:2222/a/b",
        ] {
            assert!(validate_repository_target(target).is_err(), "{target}");
        }
    }
}

//! Maintenance of verified installed MCP skills at local server startup.

use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io::{self, Write};
use std::path::Path;
use std::{env, fs};

#[cfg(test)]
mod tests;

const DATA: &str = include_str!("../data/installed-mcp-skill.json");
// Installed checksums cover the packaged file, including its original line endings.
pub(crate) const BUNDLED: &str = include_str!("../../../skills/githits-mcp/SKILL.md");

const MARKER: &str = "<!-- githits-managed-skill";
const POLICY_WARNING: &str =
    "GitHits MCP skill maintenance skipped: cannot read skill update policy.";
const WRITE_WARNING: &str = "GitHits could not update an installed MCP skill; continuing startup.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillData {
    pub(crate) roots: BTreeMap<String, SkillRoots>,
    legacy_hashes: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct SkillRoots {
    pub(crate) user: Vec<Vec<String>>,
    #[serde(default)]
    pub(crate) project: Vec<Vec<String>>,
}

pub(crate) fn data() -> SkillData {
    serde_json::from_str(DATA).expect("checked-in installed MCP skill data")
}

pub(crate) fn update_installed() {
    if env::var_os("GITHITS_DISABLE_SKILL_UPDATE").is_some_and(|value| !value.is_empty()) {
        return;
    }
    let mut warn = |message: &str| {
        let _ = writeln!(io::stderr().lock(), "{message}");
    };
    match crate::app_config::read_config_file()
        .ok()
        .and_then(|config| auto_update(config.contents))
    {
        Some(true) => {}
        Some(false) => return,
        None => {
            warn(POLICY_WARNING);
            return;
        }
    }

    let version = Version::parse(env!("CARGO_PKG_VERSION")).expect("Cargo package version");
    maintain(
        env::home_dir().as_deref(),
        env::current_dir().ok().as_deref(),
        env::var("GEMINI_CLI_HOME").ok().as_deref(),
        &data(),
        BUNDLED,
        &version,
        &mut warn,
    );
}

fn auto_update(contents: io::Result<String>) -> Option<bool> {
    let contents = match contents {
        Ok(contents) => contents,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Some(true),
        Err(_) => return None,
    };
    let config: toml::Table = toml::from_str(&contents).ok()?;
    match config.get("skills") {
        None => Some(true),
        Some(skills) => match skills.as_table()?.get("auto_update") {
            None => Some(true),
            Some(value) => value.as_bool(),
        },
    }
}

fn maintain(
    home: Option<&Path>,
    cwd: Option<&Path>,
    gemini_home: Option<&str>,
    data: &SkillData,
    bundled: &str,
    version: &Version,
    warn: &mut impl FnMut(&str),
) {
    let Some(replacement) = render_managed(bundled, &version.to_string()) else {
        warn("GitHits MCP skill maintenance skipped: cannot read packaged skill.");
        return;
    };

    let mut roots = BTreeSet::new();
    for (scope, base, user) in [("user", home, true), ("project", cwd, false)] {
        let Some(base) = base else {
            warn(&format!(
                "GitHits MCP skill maintenance skipped an unreadable {scope} skill scope."
            ));
            continue;
        };
        for root in data
            .roots
            .values()
            .flat_map(|entry| if user { &entry.user } else { &entry.project })
        {
            let mut path = base.to_path_buf();
            path.extend(root);
            roots.insert(path);
        }
    }

    if let Some(entry) = data.roots.get("gemini-cli") {
        if let Some(home) = crate::init::gemini_override(cwd, gemini_home) {
            for root in &entry.user {
                let mut path = home.clone();
                path.extend(root);
                roots.insert(path);
            }
        } else if gemini_home.is_some_and(|value| !value.is_empty()) {
            warn("GitHits MCP skill maintenance skipped an unreadable Gemini home.");
        }
    }

    let mut destinations = BTreeSet::new();
    for root in roots {
        match fs::canonicalize(root) {
            Ok(root) => {
                destinations.insert(root.join("githits-mcp/SKILL.md"));
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => warn("GitHits MCP skill maintenance skipped an unreadable skill root."),
        }
    }
    let mut seen = HashSet::new();
    for candidate in &destinations {
        match fs::canonicalize(candidate) {
            Ok(path) if destinations.contains(&path) && seen.insert(path.clone()) => {
                if let Err(error) = maintain_file(
                    &path,
                    bundled,
                    version,
                    &data.legacy_hashes,
                    &replacement,
                    warn,
                ) && error.kind() != io::ErrorKind::NotFound
                {
                    warn(WRITE_WARNING);
                }
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => warn(WRITE_WARNING),
        }
    }
}

fn maintain_file(
    path: &Path,
    bundled: &str,
    version: &Version,
    legacy_hashes: &[String],
    replacement: &str,
    warn: &mut impl FnMut(&str),
) -> io::Result<()> {
    if !fs::metadata(path)?.is_file() {
        return Ok(());
    }
    let installed = match fs::read_to_string(path) {
        Ok(installed) => installed,
        Err(error) if error.kind() == io::ErrorKind::InvalidData => return Ok(()),
        Err(error) => return Err(error),
    };
    match decide(&installed, bundled, version, legacy_hashes) {
        Decision::Preserve => {}
        Decision::Update => {
            replace_if_unchanged(path, installed.as_bytes(), replacement.as_bytes())?
        }
        Decision::Newer(installed_version) => warn(&format!(
            "GitHits CLI {version} has different guidance from the MCP skill installed by {installed_version}; preserving the newer shared skill. Use this CLI's init to intentionally reinstall its guidance."
        )),
    }
    Ok(())
}

fn replace_if_unchanged(path: &Path, inspected: &[u8], replacement: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .expect("installed skill has a parent directory");
    let mut temporary = tempfile::Builder::new()
        .prefix(".githits-skill-")
        .tempfile_in(parent)?;
    temporary.write_all(replacement)?;
    temporary.flush()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(path)?.permissions().mode() & 0o777;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(mode))?;
    }
    if fs::read(path)? != inspected {
        return Ok(());
    }
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
enum Decision {
    Preserve,
    Update,
    Newer(Version),
}

fn decide(installed: &str, bundled: &str, version: &Version, legacy_hashes: &[String]) -> Decision {
    if installed == bundled {
        return Decision::Preserve;
    }
    if !installed.contains(MARKER) {
        return if legacy_hashes.contains(&hash(installed)) {
            Decision::Update
        } else {
            Decision::Preserve
        };
    }
    let Some((installed_version, payload)) = inspect_managed(installed) else {
        return Decision::Preserve;
    };
    if payload == bundled {
        return Decision::Preserve;
    }
    match installed_version.cmp_precedence(version) {
        std::cmp::Ordering::Less => Decision::Update,
        std::cmp::Ordering::Equal => Decision::Preserve,
        std::cmp::Ordering::Greater => Decision::Newer(installed_version),
    }
}

pub(crate) fn hash(content: &str) -> String {
    hex::encode(Sha256::digest(content))
}

fn frontmatter_end(content: &str) -> Option<usize> {
    let is_delimiter = |line: &str| matches!(line, "---\n" | "---\r\n");
    let mut lines = content.split_inclusive('\n');
    let opening = lines.next().filter(|line| is_delimiter(line))?;
    // The TypeScript matcher requires a line break before the closing delimiter.
    let mut end = opening.len() + lines.next()?.len();
    for line in lines {
        end += line.len();
        if is_delimiter(line) {
            return Some(end);
        }
    }
    None
}

pub(crate) fn render_managed(content: &str, version: &str) -> Option<String> {
    if content.contains(MARKER) {
        return None;
    }
    let (frontmatter, body) = content.split_at(frontmatter_end(content)?);
    let newline = if frontmatter.ends_with("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    Some(format!(
        "{frontmatter}{MARKER} v1 version={version} sha256={} -->{newline}{body}",
        hash(content)
    ))
}

pub(crate) fn inspect_managed(content: &str) -> Option<(Version, String)> {
    if content.matches(MARKER).count() != 1 {
        return None;
    }
    let (frontmatter, body) = content.split_at(frontmatter_end(content)?);
    let (line, body) = body.split_once('\n')?;
    let line = line.strip_suffix('\r').unwrap_or(line);
    let (version, checksum) = line
        .strip_prefix("<!-- githits-managed-skill v1 version=")?
        .strip_suffix(" -->")?
        .split_once(" sha256=")?;
    let parsed = Version::parse(version).ok()?;
    // npm semver validates safe-integer components and drops build metadata.
    let safe_max = (1 << 53) - 1;
    if version.len() > 256
        || !parsed.build.is_empty()
        || [parsed.major, parsed.minor, parsed.patch]
            .iter()
            .any(|&part| part > safe_max)
    {
        return None;
    }
    let payload = format!("{frontmatter}{body}");
    (hash(&payload) == checksum).then_some((parsed, payload))
}

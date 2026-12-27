//! One file step. Callers own selection, command sequencing and user-facing errors.

use super::{
    Check, ConfigFormat, Method, Route, Value, classify_root, json, parse, parse_document,
    toml_edit, yaml_edit,
};
use crate::init::Action;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    Created,
    Updated,
    Unchanged,
}

#[derive(Debug)]
pub enum Diagnostic {
    Locations(PathBuf),
    Encoding,
    Syntax(String),
}

#[derive(Debug)]
pub enum Error {
    Unsupported,
    Read(io::Error),
    InvalidUtf8,
    Duplicates(Vec<String>),
    Locations(PathBuf),
    NonExactAlias(String),
    InvalidConfig(Option<String>),
    Disabled,
    Dangling { link: PathBuf, target: PathBuf },
    Preservation,
    Write(io::Error),
    Verification(Change, Check, Option<Diagnostic>),
}

impl Error {
    pub fn is_conflict(&self) -> bool {
        matches!(
            self,
            Self::Locations(_) | Self::Duplicates(_) | Self::NonExactAlias(_)
        )
    }
}

/// Resolve only existing targets. Before creating a new file, distinguish a
/// missing component from a dangling link anywhere along the missing path.
pub(in crate::init) fn destination(path: &Path) -> Result<PathBuf, Error> {
    match fs::canonicalize(path) {
        Ok(target) => return Ok(target),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(Error::Write(e)),
    }
    for component in path.ancestors() {
        match fs::symlink_metadata(component) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(Error::Write(e)),
            Ok(meta) if meta.is_symlink() && !component.try_exists().map_err(Error::Write)? => {
                let mut target = component.to_owned();
                loop {
                    let next = fs::read_link(&target).map_err(Error::Write)?;
                    // Resolve leading parent steps through the existing directory,
                    // but do not collapse missing/../file across a missing component.
                    let mut base = target.parent().unwrap_or(Path::new("")).to_owned();
                    let mut rest = next.strip_prefix(".").unwrap_or(&next);
                    if rest.starts_with("..") {
                        base = fs::canonicalize(&base).map_err(Error::Write)?;
                        while let Ok(tail) = rest.strip_prefix("..") {
                            base.pop();
                            rest = tail;
                        }
                    }
                    target = base.join(rest);
                    if !target.is_symlink() {
                        return Err(Error::Dangling {
                            link: component.to_owned(),
                            target,
                        });
                    }
                }
            }
            Ok(_) => break,
        }
    }
    Ok(path.to_owned())
}

pub(in crate::init) fn write(path: &Path, content: &str, existed: bool) -> Result<(), Error> {
    replace(&destination(path)?, content, existed).map_err(Error::Write)
}

fn replace(target: &Path, content: &str, existed: bool) -> io::Result<()> {
    let parent = target
        .parent()
        .expect("catalog config has parent directory");
    if !existed {
        fs::create_dir_all(parent)?;
    }
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    temporary.write_all(content.as_bytes())?;
    temporary.flush()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = if existed {
            fs::metadata(target)?.permissions().mode() & 0o777
        } else {
            0o600
        };
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(mode))?;
    }
    if existed {
        temporary.persist(target).map_err(|e| e.error)?;
    } else {
        temporary.persist_noclobber(target).map_err(|e| e.error)?;
    }
    Ok(())
}

/// Removal owns matching keys even when the entry itself is malformed.
/// Validate the surrounding document before offering it. Execution re-reads it.
pub fn has_entry(route: &Route<'_>) -> Result<bool, Error> {
    if let Some(other) = &route.conflicting_path {
        return Err(Error::Locations(other.clone()));
    }
    let bytes = match fs::read(&route.path) {
        Ok(bytes) => bytes,
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            return Ok(false);
        }
        Err(e) => return Err(Error::Read(e)),
    };
    let text = String::from_utf8_lossy(&bytes);
    let invalid = matches!(text, std::borrow::Cow::Owned(_));
    let inspect = || {
        let root = super::parse_checked(route.format, &text)
            .map_err(|detail| Error::InvalidConfig(Some(detail)))?;
        if route.format == ConfigFormat::Yaml && root.is_null() {
            return Ok(false);
        }
        let root = root
            .as_object()
            .ok_or_else(|| Error::InvalidConfig(Some(super::invalid_root(route.format))))?;
        match root.get(route.key) {
            None | Some(Value::Null) => Ok(false),
            Some(Value::Object(map)) => Ok(map
                .keys()
                .any(|key| key.eq_ignore_ascii_case(route.server_name))),
            _ => Err(Error::InvalidConfig(Some(format!(
                "has a \"{}\" entry that {}",
                route.key,
                super::invalid_root(route.format)
            )))),
        }
    };
    match inspect() {
        Ok(false) => Ok(false),
        _ if invalid => Err(Error::InvalidUtf8),
        result => result,
    }
}

pub fn execute(route: &Route<'_>, action: Action, mode: super::Selection) -> Result<Change, Error> {
    if let Some(other) = &route.conflicting_path {
        return Err(Error::Locations(other.clone()));
    }
    let installing = action == Action::Install;
    if route.method == Method::Cli || (installing && route.directory_url.is_some()) {
        return Err(Error::Unsupported);
    }
    let edit = match route.format {
        ConfigFormat::Json => json::edit,
        ConfigFormat::Toml => toml_edit::edit,
        ConfigFormat::Yaml => yaml_edit::edit,
    };
    let (source, existed) = match fs::read(&route.path) {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(text) => (text, true),
            Err(error) => {
                // Replacement characters may establish absence. Never pass
                // the lossy view to an editor or write it back.
                if !installing
                    && let Some(Value::Object(root)) =
                        parse(route.format, &String::from_utf8_lossy(error.as_bytes()))
                    && ((route.format != ConfigFormat::Toml
                        && root.get(route.key) == Some(&Value::Null))
                        || classify_root(&root, route).check() == Check::NotConfigured)
                {
                    return Ok(Change::Unchanged);
                }
                return Err(Error::InvalidUtf8);
            }
        },
        Err(e) if e.kind() == io::ErrorKind::NotFound => (String::new(), false),
        Err(e) => return Err(Error::Read(e)),
    };
    let Value::Object(mut root) = super::parse_checked(route.format, &source)
        .map_err(|detail| Error::InvalidConfig(Some(detail)))?
    else {
        return Err(Error::InvalidConfig(Some(super::invalid_root(
            route.format,
        ))));
    };
    // The TypeScript YAML editor treats a null server section as absent,
    // even though discovery rejects it as a non-mapping.
    if route.format == ConfigFormat::Yaml && root.get(route.key) == Some(&Value::Null) {
        root.remove(route.key);
    }
    let rename_yaml_key = if installing {
        if let Some(keys) = super::duplicates(&root, route, &source, mode) {
            return Err(Error::Duplicates(keys));
        }
        let inspection = classify_root(&root, route);
        match inspection.check() {
            Check::ProbeFailed => return Err(Error::InvalidConfig(None)),
            Check::Disabled => return Err(Error::Disabled),
            Check::Configured => return Ok(Change::Unchanged),
            _ => {
                route.format == ConfigFormat::Yaml
                    && matches!(
                        inspection,
                        super::Inspection::Alias {
                            exact_hosted: true,
                            ..
                        }
                    )
            }
        }
    } else {
        false
    };
    let servers = root
        .entry(route.key)
        .or_insert_with(|| serde_json::json!({}))
        .as_object_mut()
        .ok_or(Error::InvalidConfig(None))?;
    // Removal owns matching keys, even when the entry itself is malformed.
    // The surrounding document and server map must still be valid.
    let before = servers.len();
    servers.retain(|name, _| !name.eq_ignore_ascii_case(route.server_name));
    if installing {
        servers.insert(route.server_name.to_owned(), route.shape.entry());
    } else if servers.len() == before {
        return Ok(Change::Unchanged);
    }
    let content = if rename_yaml_key {
        yaml_edit::rename(&source, route.key, route.server_name)
    } else {
        edit(
            &source,
            route.key,
            route.server_name,
            servers.get(route.server_name),
        )
    }
    .ok_or(Error::Preservation)?;
    if parse_document(route.format, &content) != Some(Value::Object(root)) {
        return Err(Error::Preservation);
    }

    write(&route.path, &content, existed)?;
    let change = if existed {
        Change::Updated
    } else {
        Change::Created
    };
    let expected = if installing {
        Check::Configured
    } else {
        Check::NotConfigured
    };
    verify(route, change, expected)
}

pub(super) fn verify(route: &Route<'_>, change: Change, expected: Check) -> Result<Change, Error> {
    let (observed, detail) = match fs::read_to_string(&route.path) {
        Ok(text) => match super::inspect(false, route, &text, None) {
            Ok(result) => (result.check(), None),
            Err(reason) => (Check::ProbeFailed, Some(Diagnostic::Syntax(reason))),
        },
        Err(error) if error.kind() == io::ErrorKind::InvalidData => {
            (Check::ProbeFailed, Some(Diagnostic::Encoding))
        }
        Err(_) => (Check::ProbeFailed, None),
    };
    if observed != expected {
        return Err(Error::Verification(change, observed, detail));
    }
    Ok(change)
}

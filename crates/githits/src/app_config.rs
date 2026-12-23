//! Shared host config lookup. Callers validate the sections they own.

use crate::{Failure, configuration};
use std::{env, fs, path::PathBuf};

pub(crate) fn toml_location(contents: &str, error: &toml::de::Error) -> String {
    // Parser messages can include input. Keep only the structured position.
    error.span().map_or_else(String::new, |span| {
        let (mut line, mut column) = (1, 1);
        for (_, character) in contents.char_indices().take_while(|(i, _)| *i < span.start) {
            if character == '\n' {
                line += 1;
                column = 1;
            } else {
                // Match the published CLI's UTF-16 column count.
                column += character.len_utf16();
            }
        }
        format!(" (line {line}, column {column})")
    })
}

pub(crate) fn config_dir() -> Option<PathBuf> {
    let (key, fallback) = if cfg!(windows) {
        ("APPDATA", "AppData/Roaming")
    } else {
        ("XDG_CONFIG_HOME", ".config")
    };
    let root = env::var_os(key)
        .filter(|value| !value.to_str().is_some_and(is_blank))
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|home| home.join(fallback)))?;
    Some(root.join("githits"))
}

// Match JavaScript trim for the blank check only. Never rewrite a path.
fn is_blank(value: &str) -> bool {
    value
        .chars()
        .all(|c| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
}

pub(crate) fn mac_legacy_config_dir() -> Option<PathBuf> {
    cfg!(target_os = "macos")
        .then(env::home_dir)
        .flatten()
        .map(|home| home.join("Library/Application Support/githits"))
}

pub(crate) fn default_config_path() -> Result<PathBuf, Failure> {
    config_dir()
        .map(|dir| dir.join("config.toml"))
        .ok_or_else(|| configuration("Could not locate the GitHits config directory."))
}

#[derive(Clone, Copy)]
pub(crate) enum ConfigLocation {
    Canonical,
    Legacy,
}

pub(crate) struct ConfigFile {
    pub(crate) path: PathBuf,
    pub(crate) location: ConfigLocation,
    pub(crate) contents: std::io::Result<String>,
}

pub(crate) fn read_config_file() -> Result<ConfigFile, Failure> {
    let canonical = default_config_path()?;
    let contents = fs::read_to_string(&canonical);
    if contents
        .as_ref()
        .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
        && let Some(dir) = mac_legacy_config_dir()
    {
        let path = dir.join("config.toml");
        let legacy = fs::read_to_string(&path);
        if !legacy
            .as_ref()
            .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
        {
            return Ok(ConfigFile {
                path,
                location: ConfigLocation::Legacy,
                contents: legacy,
            });
        }
    }
    Ok(ConfigFile {
        path: canonical,
        location: ConfigLocation::Canonical,
        contents,
    })
}

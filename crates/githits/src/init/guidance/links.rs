//! Protect each file and directory needed to reach retained guidance.
use super::{GUIDANCE, Kind, Scope, Target, catalog_path};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub(super) fn linked(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_symlink())
}

// A link may belong to a tool omitted from this uninstall. Its target
// must remain usable even when the last managed block goes away.
pub(super) fn instruction_targets(scope: Scope, base: &Path) -> HashSet<PathBuf> {
    GUIDANCE
        .instructions
        .values()
        .filter_map(|paths| paths.get(scope.label()))
        .map(|path| base.join(catalog_path(path)))
        .filter(|path| linked(path))
        .filter_map(|path| path.canonicalize().ok())
        .collect()
}

pub(super) fn present(path: &Path) -> bool {
    let dir = path.parent().unwrap();
    // A failed probe needs setup so cleanup can report the inaccessible path.
    match path.symlink_metadata() {
        Err(err)
            if matches!(
                err.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            linked(dir) && !dir.exists()
        }
        _ => true,
    }
}

// Resolve the parent only. A selected skill link is unlinked at its own
// name, even if the physical copy it points to is retained.
fn entry(path: &Path) -> PathBuf {
    let dir = path.parent().unwrap();
    dir.canonicalize()
        .unwrap_or_else(|_| dir.to_owned())
        .join(path.file_name().unwrap())
}

#[derive(Default)]
pub(super) struct Protected(HashMap<PathBuf, PathBuf>);

impl Protected {
    pub(super) fn new(targets: &[Target]) -> Self {
        let mut paths = Self::default();
        for target in targets {
            match target.kind {
                Kind::Skill(_, files) => {
                    for (name, _) in files {
                        let file = target.path.with_file_name(catalog_path(name));
                        paths.keep(&file, &file);
                    }
                }
                Kind::Block { .. } => paths.keep(&target.path, &target.path),
            }
        }
        paths
    }

    // Canonicalization alone loses intermediate aliases. Follow each link
    // from its physical parent and stop at already visited entries.
    fn keep(&mut self, path: &Path, owner: &Path) {
        for part in path.ancestors().filter(|p| p.file_name().is_some()) {
            let name = entry(part);
            let std::collections::hash_map::Entry::Vacant(slot) = self.0.entry(name.clone()) else {
                continue;
            };
            slot.insert(owner.to_owned());
            if let Ok(dest) = fs::read_link(&name) {
                self.keep(&name.parent().unwrap().join(dest), owner);
            }
        }
    }

    // A case variant is an alias only if this volume resolves both names
    // to the same entry. Do not infer this from the operating system.
    fn owner(&self, name: &Path) -> Option<&Path> {
        self.0.get(name).map(PathBuf::as_path).or_else(|| {
            self.0.iter().find_map(|(other, owner)| {
                (other.as_os_str().eq_ignore_ascii_case(name.as_os_str())
                    && name.canonicalize().is_ok_and(|resolved| {
                        other.canonicalize().is_ok_and(|path| path == resolved)
                    }))
                .then_some(owner.as_path())
            })
        })
    }

    pub(super) fn retained_by(&self, target: &Target) -> Option<(PathBuf, PathBuf)> {
        if self.0.is_empty() {
            return None;
        }
        let path = &target.path;
        match target.kind {
            Kind::Block { .. } => self
                .owner(&entry(path))
                .or_else(|| self.owner(&path.canonicalize().ok()?))
                .map(|owner| (path.clone(), owner.to_owned())),
            Kind::Skill(_, files) => {
                let dir = path.parent().unwrap();
                if let Some(owner) = self.owner(&entry(dir)) {
                    return Some((dir.to_owned(), owner.to_owned()));
                }
                if linked(dir) {
                    return None;
                }
                files.iter().find_map(|(name, _)| {
                    let file = dir.join(catalog_path(name));
                    self.owner(&entry(&file))
                        .map(|owner| (file, owner.to_owned()))
                })
            }
        }
    }
}

pub(super) fn unlink(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileTypeExt;
        if path.symlink_metadata()?.file_type().is_symlink_dir() {
            return fs::remove_dir(path);
        }
    }
    fs::remove_file(path)
}

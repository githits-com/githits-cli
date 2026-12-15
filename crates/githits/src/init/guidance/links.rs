//! Protect each file and directory needed to reach retained guidance.
use super::{Kind, Target};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub(super) fn linked(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_symlink())
}

pub(super) fn present(path: &Path) -> bool {
    let dir = path.parent().unwrap();
    path.symlink_metadata().is_ok() || (linked(dir) && !dir.exists())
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
pub(super) struct Protected(HashSet<PathBuf>);

impl Protected {
    pub(super) fn new(targets: &[Target]) -> Self {
        let mut paths = Self::default();
        for target in targets {
            match target.kind {
                Kind::Skill(_, files) => {
                    for (name, _) in files {
                        paths.keep(&target.path.with_file_name(name));
                    }
                }
                Kind::Block { .. } => paths.keep(&target.path),
            }
        }
        paths
    }

    // Canonicalization alone loses intermediate aliases. Follow each link
    // from its physical parent and stop at already visited entries.
    fn keep(&mut self, path: &Path) {
        for part in path.ancestors().take_while(|p| p.file_name().is_some()) {
            let name = entry(part);
            if self.0.insert(name.clone())
                && let Ok(dest) = fs::read_link(&name)
            {
                self.keep(&name.parent().unwrap().join(dest));
            }
        }
    }

    pub(super) fn contains(&self, target: &Target) -> bool {
        if self.0.is_empty() {
            return false;
        }
        let path = &target.path;
        match target.kind {
            Kind::Block { .. } => {
                self.0.contains(&entry(path))
                    || path.canonicalize().is_ok_and(|full| self.0.contains(&full))
            }
            Kind::Skill(_, files) => {
                let dir = path.parent().unwrap();
                self.0.contains(&entry(dir))
                    || (!linked(dir)
                        && files
                            .iter()
                            .any(|(name, _)| self.0.contains(&entry(&dir.join(name)))))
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

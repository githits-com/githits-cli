//! Protect the entry we would unlink, not just its spelled path.
use super::{Kind, Target};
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

fn entry(path: &Path) -> PathBuf {
    let dir = path.parent().unwrap();
    dir.canonicalize()
        .unwrap_or_else(|_| dir.to_owned())
        .join(path.file_name().unwrap())
}

// Canonicalization loses intermediate links. A retained file may be
// linked through the very directory alias selected for removal.
fn depends_on(link: &Path, candidate: &Path) -> bool {
    let Ok(target) = fs::read_link(link) else {
        return false;
    };
    let path = link.parent().unwrap().join(target);
    path.ancestors()
        .take_while(|path| path.file_name().is_some())
        .any(|part| entry(part) == entry(candidate))
}

// A directory link owned by the selected agent can be unlinked even
// when its destination is shared. A link higher up aliases the entry.
pub(super) fn protected(target: &Target, kept: &[Target]) -> bool {
    if kept.is_empty() {
        return false;
    }
    if kept.iter().any(|other| other.path == target.path) {
        return true;
    }
    let path = &target.path;
    let check = |candidate: &Path, other: &Path| {
        let name = entry(candidate);
        name == entry(other) || other.canonicalize().is_ok_and(|full| full == name)
    };
    kept.iter().any(|other| match (target.kind, other.kind) {
        (Kind::Block { .. }, Kind::Block { .. }) => {
            check(path, &other.path)
                || path
                    .canonicalize()
                    .is_ok_and(|resolved| check(&resolved, &other.path))
        }
        (Kind::Skill(_, files), Kind::Skill(_, other_files)) => {
            let dir = path.parent().unwrap();
            let other_dir = other.path.parent().unwrap();
            if check(dir, other_dir) {
                return true;
            }
            if linked(dir) {
                return depends_on(other_dir, dir)
                    || other_files
                        .iter()
                        .any(|(relative, _)| depends_on(&other_dir.join(relative), dir));
            }
            files.iter().any(|(relative, _)| {
                let file = dir.join(relative);
                other_files.iter().any(|(kept, _)| {
                    let retained = other_dir.join(kept);
                    check(&file, &retained) || (linked(&file) && depends_on(&retained, &file))
                })
            })
        }
        _ => false,
    })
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

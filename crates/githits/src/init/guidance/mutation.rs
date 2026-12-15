use super::{Kind, Plan, Target, block, links};
use crate::init::{Profile, Scope, config::file};
use crate::mcp_skill;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Effect {
    Created,
    Updated,
    Unchanged,
    Removed,
}

#[derive(Debug)]
pub(crate) struct Change {
    pub path: PathBuf,
    pub skill: bool,
    pub effect: Effect,
}

#[derive(Debug)]
pub(crate) enum Failure {
    Install(PathBuf, file::Error),
    Verification,
    Cleanup(PathBuf, file::Error),
}

#[derive(Default, Debug)]
pub(crate) struct Outcome {
    pub changes: Vec<Change>,
    pub failures: Vec<Failure>,
    pub protected: usize,
}

impl Outcome {
    fn record(&mut self, target: &Target, effect: Effect) {
        self.changes.push(Change {
            path: target.path.clone(),
            skill: matches!(target.kind, Kind::Skill(..)),
            effect,
        });
    }

    fn clean(&mut self, targets: &[Target], protected: &[Target]) {
        let protected = links::Protected::new(protected);
        for target in targets {
            if protected.contains(target) {
                self.protected += 1;
                continue;
            }
            let mut removed = Vec::new();
            match target.remove(&mut removed) {
                Ok(true) => self.record(target, Effect::Removed),
                Ok(false) => self.record(target, Effect::Unchanged),
                Err(error) => {
                    self.changes.extend(removed.into_iter().map(|path| Change {
                        path,
                        skill: true,
                        effect: Effect::Removed,
                    }));
                    self.failures
                        .push(Failure::Cleanup(target.path.clone(), error));
                }
            }
        }
    }
}

impl Plan {
    pub(crate) fn install(&self) -> Outcome {
        let mut result = Outcome::default();
        for target in &self.active {
            match target.install(&mut result) {
                Ok(effect) => result.record(target, effect),
                Err(error) => {
                    result
                        .failures
                        .push(Failure::Install(target.path.clone(), error));
                    return result;
                }
            }
        }
        self.finish(&mut result);
        result
    }

    pub(super) fn finish(&self, result: &mut Outcome) {
        if !self.active.iter().all(Target::current) {
            result.failures.push(Failure::Verification);
        } else {
            result.clean(&self.historical, &self.active);
        }
    }

    fn removal(ids: &[&str], scope: Scope, base: &Path) -> Vec<Target> {
        let agents: Vec<_> = ids.iter().map(|&id| (id, Profile::Local)).collect();
        let mut plan = Self::new(&agents, scope, base, false);
        plan.active.extend(plan.historical);
        plan.active
    }

    pub(crate) fn uninstall(
        ids: &[&str],
        protected: &[&str],
        scope: Scope,
        base: &Path,
    ) -> Outcome {
        let mut result = Outcome::default();
        result.clean(
            &Self::removal(ids, scope, base),
            &Self::removal(protected, scope, base),
        );
        result
    }
}

fn read(path: &Path) -> Result<Option<Vec<u8>>, file::Error> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(file::Error::Read(err)),
    }
}

impl Target {
    fn install(&self, result: &mut Outcome) -> Result<Effect, file::Error> {
        let existed = match self.kind {
            Kind::Block { vscode } => {
                let bytes = read(&self.path)?;
                let text = std::str::from_utf8(bytes.as_deref().unwrap_or_default())
                    .map_err(|_| file::Error::InvalidUtf8)?;
                let Some(content) = block::install(text, vscode) else {
                    return Ok(Effect::Unchanged);
                };
                file::write(&self.path, &content, bytes.is_some())?;
                bytes.is_some()
            }
            Kind::Skill(name, files) => {
                let mut pending = Vec::new();
                let mut existed = false;
                for &(relative, content) in files {
                    let path = self.path.with_file_name(relative);
                    let old = read(&path)?;
                    if old.is_none() {
                        // Reject a dangling reference before enrolling its entrypoint.
                        file::destination(&path)?;
                    }
                    if relative == "SKILL.md" {
                        existed = old.is_some();
                    }
                    if old
                        .as_deref()
                        .and_then(|bytes| std::str::from_utf8(bytes).ok())
                        .is_some_and(|installed| super::skill_matches(name, installed, content))
                    {
                        continue;
                    }
                    let new = if name == super::MCP {
                        mcp_skill::render_managed(content, env!("CARGO_PKG_VERSION"))
                            .expect("packaged MCP skill")
                    } else {
                        content.to_owned()
                    };
                    pending.push((path, new, old.is_some()));
                }
                if pending.is_empty() {
                    return Ok(Effect::Unchanged);
                }
                for (index, (path, content, exists)) in pending.into_iter().enumerate() {
                    if let Err(error) = file::write(&path, &content, exists) {
                        if index > 0 {
                            result.record(
                                self,
                                if existed {
                                    Effect::Updated
                                } else {
                                    Effect::Created
                                },
                            );
                        }
                        return Err(error);
                    }
                }
                existed
            }
        };
        Ok(if existed {
            Effect::Updated
        } else {
            Effect::Created
        })
    }

    fn remove(&self, removed: &mut Vec<PathBuf>) -> Result<bool, file::Error> {
        match self.kind {
            Kind::Skill(_, files) => {
                remove_skill(&self.path, files, removed).map_err(file::Error::Write)
            }
            Kind::Block { vscode } => {
                let Some(bytes) = read(&self.path)? else {
                    return Ok(false);
                };
                let Ok(text) = std::str::from_utf8(&bytes) else {
                    // A UTF-16 BOM and interleaved NULs can hide ASCII markers.
                    // This view can establish absence only, never supply a write.
                    let probe = String::from_utf8_lossy(&bytes).replace('\0', "");
                    if block::remove(probe.trim_start_matches('\u{fffd}'), vscode).is_some() {
                        return Err(file::Error::InvalidUtf8);
                    }
                    return Ok(false);
                };
                let Some(content) = block::remove(text, vscode) else {
                    return Ok(false);
                };
                if content.is_empty() && !links::linked(&self.path) {
                    fs::remove_file(&self.path).map_err(file::Error::Write)?;
                } else {
                    file::write(&self.path, &content, true)?;
                }
                Ok(true)
            }
        }
    }
}

fn prune(dir: &Path) -> io::Result<()> {
    match fs::remove_dir(dir) {
        Err(err)
            if matches!(
                err.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::DirectoryNotEmpty
            ) =>
        {
            Ok(())
        }
        result => result,
    }
}

fn remove_skill(path: &Path, files: super::Files, removed: &mut Vec<PathBuf>) -> io::Result<bool> {
    let dir = path.parent().unwrap();
    if links::linked(dir) {
        if dir.exists()
            && !files
                .iter()
                .any(|(name, _)| dir.join(name).symlink_metadata().is_ok())
        {
            return Ok(false);
        }
        links::unlink(dir)?;
        return Ok(true);
    }
    for &(relative, _) in files.iter().rev() {
        let file = dir.join(relative);
        let parent = file.parent().unwrap();
        match links::unlink(&file) {
            Ok(()) => removed.push(file.clone()),
            Err(err)
                if matches!(
                    err.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                ) =>
            {
                continue;
            }
            Err(err) => return Err(err),
        }
        if parent != dir && !links::linked(parent) {
            prune(parent)?;
        }
    }
    if !removed.is_empty() {
        prune(dir)?;
    }
    Ok(!removed.is_empty())
}

use super::{Kind, Plan, Target, block, catalog_path, links};
use crate::init::{Profile, Scope, config::file};
use crate::mcp_skill;
use std::collections::HashSet;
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
pub(crate) enum Cleanup {
    Block,
    SkillFile(PathBuf),
    Link,
    Folder,
}

#[derive(Debug)]
pub(crate) enum Failure {
    Install(PathBuf, file::Error),
    Verification,
    Cleanup(PathBuf, file::Error, Cleanup),
}

#[derive(Default, Debug)]
pub(crate) struct Outcome {
    pub changes: Vec<Change>,
    pub failures: Vec<Failure>,
    pub protected: Vec<(PathBuf, PathBuf)>,
}

impl Outcome {
    fn record(&mut self, target: &Target, effect: Effect) {
        self.changes.push(Change {
            path: target.path.clone(),
            skill: matches!(target.kind, Kind::Skill(..)),
            effect,
        });
    }

    fn clean(&mut self, targets: &[Target], protected: &[Target], links: &HashSet<PathBuf>) {
        let protected = links::Protected::new(protected);
        for target in targets {
            if let Some(pair) = protected.retained_by(target) {
                if target.has_guidance().unwrap_or(false) {
                    self.protected.push(pair);
                }
                continue;
            }
            let mut removed = Vec::new();
            let mut at = (target.path.clone(), Cleanup::Block);
            match target.remove(&mut removed, &mut at, links) {
                // Skill files are removed in reverse order, entrypoint last.
                Ok(true) => match removed.pop() {
                    Some(path) => self.changes.push(Change {
                        path,
                        skill: true,
                        effect: Effect::Removed,
                    }),
                    None => self.record(target, Effect::Removed),
                },
                Ok(false) => self.record(target, Effect::Unchanged),
                Err(error) => {
                    self.changes.extend(removed.into_iter().map(|path| Change {
                        path,
                        skill: true,
                        effect: Effect::Removed,
                    }));
                    self.failures.push(Failure::Cleanup(at.0, error, at.1));
                }
            }
        }
    }
}

impl Plan {
    // A verification-only review did not authorize any writes.
    pub(crate) fn verify_skills(&self) -> Outcome {
        let mut result = Outcome::default();
        for target in &self.active {
            result.record(target, Effect::Unchanged);
        }
        if !self.current() {
            result.failures.push(Failure::Verification);
        }
        result
    }

    pub(crate) fn install(&self) -> Outcome {
        let mut result = Outcome::default();
        for target in &self.active {
            let mut at = target.path.clone();
            if let Err(error) = target.install(&mut result, &mut at) {
                result.failures.push(Failure::Install(at, error));
                return result;
            }
        }
        self.finish(&mut result);
        result
    }

    pub(super) fn finish(&self, result: &mut Outcome) {
        if !self.current() {
            result.failures.push(Failure::Verification);
        } else {
            result.clean(&self.historical, &self.active, &HashSet::new());
        }
    }

    fn removal(ids: &[&str], scope: Scope, base: &Path) -> Vec<Target> {
        let agents: Vec<_> = ids.iter().map(|&id| (id, Profile::Local)).collect();
        let mut plan = Self::new(&agents, scope, base, false);
        plan.active.extend(plan.historical);
        plan.active
    }

    pub(crate) fn has_removals(ids: &[&str], scope: Scope, base: &Path) -> bool {
        Self::removal(ids, scope, base)
            .iter()
            .any(Target::needs_removal)
    }

    /// Return the kept links only if no project guidance requires consent.
    pub(crate) fn kept_only(
        ids: &[&str],
        project: &Path,
        home: &Path,
    ) -> Option<Vec<(PathBuf, PathBuf)>> {
        let protected = links::Protected::new(&Self::removal(ids, Scope::User, home));
        let mut kept = Vec::new();
        for target in Self::removal(ids, Scope::Project, project) {
            if let Some(pair) = protected.retained_by(&target) {
                if target.has_guidance().unwrap_or(false) {
                    kept.push(pair);
                }
            } else if target.needs_removal() {
                return None;
            }
        }
        Some(kept)
    }

    pub(crate) fn uninstall_project(ids: &[&str], project: &Path, home: &Path) -> Outcome {
        let mut result = Outcome::default();
        result.clean(
            &Self::removal(ids, Scope::Project, project),
            &Self::removal(ids, Scope::User, home),
            &links::instruction_targets(Scope::Project, project),
        );
        result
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
            &links::instruction_targets(scope, base),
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
    fn needs_removal(&self) -> bool {
        match self.kind {
            Kind::Skill(_, files) => files.iter().any(|(relative, _)| {
                links::present(&self.path.with_file_name(catalog_path(relative)))
            }),
            Kind::Block { .. } => self.has_guidance().unwrap_or(true),
        }
    }

    // Cleanup must surface a read error. A count of kept guidance needs positive evidence.
    fn has_guidance(&self) -> Result<bool, file::Error> {
        Ok(match self.kind {
            Kind::Skill(_, files) => files
                .iter()
                .any(|(relative, _)| self.path.with_file_name(catalog_path(relative)).is_file()),
            Kind::Block { vscode, .. } => {
                read(&self.path)?.is_some_and(|bytes| match std::str::from_utf8(&bytes) {
                    Ok(text) => block::remove(text, vscode).is_some(),
                    Err(_) => invalid_has_block(&bytes, vscode),
                })
            }
        })
    }

    fn install(&self, result: &mut Outcome, at: &mut PathBuf) -> Result<(), file::Error> {
        match self.kind {
            Kind::Block { vscode, cli } => {
                let bytes = read(&self.path)?;
                let text = std::str::from_utf8(bytes.as_deref().unwrap_or_default())
                    .map_err(|_| file::Error::InvalidUtf8)?;
                let Some(content) = block::install(text, vscode, cli) else {
                    result.record(self, Effect::Unchanged);
                    return Ok(());
                };
                file::write(&self.path, &content, bytes.is_some())?;
                result.record(
                    self,
                    if bytes.is_some() {
                        Effect::Updated
                    } else {
                        Effect::Created
                    },
                );
            }
            Kind::Skill(name, files) => {
                let mut pending = Vec::new();
                for &(relative, content) in files {
                    let path = self.path.with_file_name(catalog_path(relative));
                    at.clone_from(&path);
                    let old = read(&path)?;
                    if old.is_none() {
                        // Reject a dangling reference before enrolling its entrypoint.
                        file::destination(&path)?;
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
                    result.record(self, Effect::Unchanged);
                    return Ok(());
                }
                for (index, (path, content, exists)) in pending.into_iter().enumerate() {
                    at.clone_from(&path);
                    file::write(&path, &content, exists)?;
                    if index == 0 {
                        result.changes.push(Change {
                            path,
                            skill: true,
                            effect: if exists {
                                Effect::Updated
                            } else {
                                Effect::Created
                            },
                        });
                    }
                }
            }
        }
        Ok(())
    }

    fn remove(
        &self,
        removed: &mut Vec<PathBuf>,
        at: &mut (PathBuf, Cleanup),
        links: &HashSet<PathBuf>,
    ) -> Result<bool, file::Error> {
        match self.kind {
            Kind::Skill(_, files) => {
                remove_skill(&self.path, files, removed, at).map_err(file::Error::Write)
            }
            Kind::Block { vscode, .. } => {
                let Some(bytes) = read(&self.path)? else {
                    return Ok(false);
                };
                let Ok(text) = std::str::from_utf8(&bytes) else {
                    // A UTF-16 BOM and interleaved NULs can hide ASCII markers.
                    // This view can establish absence only, never supply a write.
                    if invalid_has_block(&bytes, vscode) {
                        return Err(file::Error::InvalidUtf8);
                    }
                    return Ok(false);
                };
                let Some(content) = block::remove(text, vscode) else {
                    return Ok(false);
                };
                if content.is_empty()
                    && !links::linked(&self.path)
                    && !self
                        .path
                        .canonicalize()
                        .is_ok_and(|path| links.contains(&path))
                {
                    fs::remove_file(&self.path).map_err(file::Error::Write)?;
                } else {
                    file::write(&self.path, &content, true)?;
                }
                Ok(true)
            }
        }
    }
}

fn invalid_has_block(bytes: &[u8], vscode: bool) -> bool {
    let probe = String::from_utf8_lossy(bytes).replace('\0', "");
    block::remove(probe.trim_start_matches('\u{fffd}'), vscode).is_some()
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

fn remove_skill(
    path: &Path,
    files: super::Files,
    removed: &mut Vec<PathBuf>,
    at: &mut (PathBuf, Cleanup),
) -> io::Result<bool> {
    let dir = path.parent().unwrap();
    // A reference failure stops cleanup before the entrypoint. Keep the
    // entrypoint for manual repair and the exact path for scoped retries.
    at.1 = Cleanup::SkillFile(path.to_owned());
    if links::linked(dir) {
        at.0 = dir.to_owned();
        if dir.try_exists()? {
            let mut found = false;
            for &(name, _) in files {
                at.0 = dir.join(catalog_path(name));
                match at.0.symlink_metadata() {
                    Ok(_) => {
                        found = true;
                        break;
                    }
                    Err(err)
                        if matches!(
                            err.kind(),
                            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                        ) => {}
                    Err(err) => return Err(err),
                }
            }
            if !found {
                return Ok(false);
            }
        }
        *at = (dir.to_owned(), Cleanup::Link);
        links::unlink(dir)?;
        removed.push(dir.to_owned());
        return Ok(true);
    }
    for &(relative, _) in files.iter().rev() {
        let file = dir.join(catalog_path(relative));
        let parent = file.parent().unwrap();
        at.0.clone_from(&file);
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
            at.0 = parent.to_owned();
            prune(parent)?;
        }
    }
    if !removed.is_empty() {
        *at = (dir.to_owned(), Cleanup::Folder);
        prune(dir)?;
    }
    Ok(!removed.is_empty())
}

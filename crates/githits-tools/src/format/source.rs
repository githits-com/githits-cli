use super::{repository_name, wrap};
use githits_api::{ListTargetResolution, ReadCodeIdentity, ReadCodeResolution, SourceIdentity};

#[derive(Clone, Copy)]
struct Identity<'a> {
    kind: Option<&'a str>,
    registry: Option<&'a str>,
    name: Option<&'a str>,
    version: Option<&'a str>,
    repo_url: Option<&'a str>,
    git_ref: Option<&'a str>,
    commit_sha: Option<&'a str>,
    committed_at: Option<&'a str>,
    release: Option<&'a str>,
}

impl<'a> From<&'a ReadCodeIdentity> for Identity<'a> {
    fn from(identity: &'a ReadCodeIdentity) -> Self {
        Self {
            kind: identity.kind.as_deref(),
            registry: identity.registry.as_deref(),
            name: identity.name.as_deref(),
            version: identity.version.as_deref(),
            repo_url: identity.repo_url.as_deref(),
            git_ref: identity.git_ref.as_deref(),
            commit_sha: identity.commit_sha.as_deref(),
            committed_at: identity.committed_at.as_deref(),
            release: None,
        }
    }
}

impl<'a> From<&'a SourceIdentity> for Identity<'a> {
    fn from(identity: &'a SourceIdentity) -> Self {
        Self {
            kind: identity.kind.as_deref(),
            registry: identity.registry.as_deref(),
            name: identity.package_name.as_deref(),
            version: identity.version.as_deref(),
            repo_url: identity.repo_url.as_deref(),
            git_ref: identity.git_ref.as_deref(),
            commit_sha: identity.commit_sha.as_deref(),
            committed_at: identity.committed_at.as_deref(),
            release: identity.release_correspondence.as_deref(),
        }
    }
}

impl<'a> Identity<'a> {
    fn label(self) -> Option<String> {
        let short_commit = self
            .commit_sha
            .map(|sha| sha.chars().take(8).collect::<String>());
        let revision = short_commit.as_deref().or(self.git_ref);
        if let Some(repo) = self.repo_url {
            let name = repository_name(repo);
            return Some(
                revision
                    .map(|reference| format!("{name}@{reference}"))
                    .unwrap_or(name),
            );
        }
        if let (Some(registry), Some(name)) = (self.registry, self.name) {
            let version = self
                .version
                .map(|value| format!("@{value}"))
                .unwrap_or_default();
            return Some(format!("{}:{name}{version}", registry.to_lowercase()));
        }
        revision.or(self.version).map(str::to_owned)
    }

    fn commit_date(self) -> Option<&'a str> {
        self.commit_sha?;
        self.committed_at?.get(..10)
    }

    fn same_commit(self, other: Self) -> bool {
        self.repo_url.is_some()
            && self.commit_sha.is_some()
            && self.repo_url == other.repo_url
            && self.commit_sha == other.commit_sha
    }
}

pub(crate) struct SourceResolution<'a> {
    requested: Option<Identity<'a>>,
    resolved: Option<Identity<'a>>,
    served: Option<Identity<'a>>,
    pub(crate) freshness: Option<&'a str>,
    reason: Option<&'a str>,
}

impl<'a> From<&'a ReadCodeResolution> for SourceResolution<'a> {
    fn from(value: &'a ReadCodeResolution) -> Self {
        Self {
            requested: Some((&value.requested).into()),
            resolved: Some((&value.resolved_requested).into()),
            served: Some((&value.served).into()),
            freshness: value.freshness.as_deref(),
            reason: value.freshness_reason.as_deref(),
        }
    }
}

impl<'a> From<&'a ListTargetResolution> for SourceResolution<'a> {
    fn from(value: &'a ListTargetResolution) -> Self {
        Self {
            requested: value.requested.as_ref().map(Into::into),
            resolved: value.resolved_requested.as_ref().map(Into::into),
            served: value.served.as_ref().map(Into::into),
            freshness: value.freshness.as_deref(),
            reason: value.freshness_reason.as_deref(),
        }
    }
}

impl SourceResolution<'_> {
    pub(crate) fn served_row(&self) -> Option<String> {
        let served = self.served?;
        let source = served.label()?;
        let mut details = Vec::new();
        let indexed_ref = served
            .git_ref
            .filter(|value| served.commit_sha.is_some() && !sha_like(value));
        if self.freshness == Some("current")
            && let Some(requested) = self.requested
            && requested.kind == Some("repo_tag")
            && let Some(tag) = requested.git_ref.filter(|tag| !tag.is_empty())
            && Some(tag) != indexed_ref
            && self
                .resolved
                .is_some_and(|resolved| resolved.same_commit(served))
        {
            details.push(format!("requested {tag}"));
        }
        if let Some(date) = served.commit_date() {
            details.push(format!("committed {date}"));
        }
        if let Some(reference) = indexed_ref {
            details.push(format!("indexed from ref {reference}"));
        }
        if let Some(release) = served.release.or_else(|| {
            self.resolved
                .filter(|id| id.same_commit(served))
                .and_then(|id| id.release)
        }) {
            details.push(release_label(release));
        }
        let freshness = match self.freshness {
            Some("fallback_recent") => Some("older snapshot"),
            Some("provisional") => Some("provisional"),
            _ => None,
        };
        details.extend(freshness.map(str::to_owned));
        Some(if details.is_empty() {
            source
        } else {
            format!("{source} ({})", details.join(", "))
        })
    }

    pub(crate) fn freshness_details(
        &self,
        work: &[githits_api::IndexingWorkEstimate],
    ) -> Vec<String> {
        let state = self.freshness;
        if state == Some("current") {
            return Vec::new();
        }
        let mut details = Vec::new();
        let requested = self.resolved.or(self.requested);
        let prepared = requested.is_some_and(|id| {
            work.iter().any(|row| {
                if let Some(sha) = id.commit_sha {
                    row.kind == "repository"
                        && id.repo_url.is_some()
                        && row.repo_url.as_deref() == id.repo_url
                        && row.commit_sha.as_deref() == Some(sha)
                } else {
                    self.requested
                        .and_then(Identity::label)
                        .is_some_and(|label| row.targets.contains(&label))
                }
            })
        });
        if !prepared
            && let Some(requested) = requested
            && !self.served.is_some_and(|served| {
                requested.same_commit(served)
                    && (requested.commit_date().is_none() || served.commit_date().is_some())
            })
            && let Some(label) = requested.label()
        {
            let observed = requested.commit_sha.is_some()
                && matches!(
                    self.requested.and_then(|identity| identity.kind),
                    Some("repo_head" | "repo_default_branch")
                );
            let mut identity_details = Vec::new();
            if let Some(date) = requested.commit_date() {
                identity_details.push(format!("committed {date}"));
            }
            if let Some(release) = requested.release {
                identity_details.push(release_label(release));
            }
            if observed {
                identity_details.push("observed HEAD".into());
            }
            let suffix = if identity_details.is_empty() {
                String::new()
            } else {
                format!(" ({})", identity_details.join(", "))
            };
            details.push(format!("Requested: {label}{suffix}"));
        }
        if state == Some("unavailable") {
            details.push("Target unavailable.".into());
        }
        match self.reason {
            Some("ref_resolution_deferred") => {
                details.push("Branch resolution is deferred.".into())
            }
            Some("requested_ref_indexing" | "no_current_fallback") if prepared => {}
            Some("no_current_fallback") if self.served.is_none() => {
                details.push(
                    "Requested target is being indexed; no current snapshot is available yet."
                        .into(),
                );
            }
            Some("requested_ref_indexing" | "no_current_fallback") => {
                details.push("Requested ref is being indexed.".into())
            }
            _ if state == Some("indexing") && work.is_empty() => {
                details.push("Requested target is being indexed.".into())
            }
            _ => {}
        }
        if !matches!(
            state,
            Some("fallback_recent" | "indexing" | "provisional" | "unavailable")
        ) {
            let reason = self
                .reason
                .map(|reason| format!("; reason: {reason}"))
                .unwrap_or_default();
            details.push(format!(
                "Resolution state: {}{reason}",
                state.unwrap_or("unknown")
            ));
        } else if let Some(reason) = self.reason
            && !matches!(
                reason,
                "exact_current"
                    | "exact_provisional"
                    | "no_current_fallback"
                    | "ref_resolution_deferred"
                    | "requested_ref_indexing"
            )
        {
            details.push(format!("Resolution reason: {reason}"));
        }
        details
    }
}

fn sha_like(reference: &str) -> bool {
    (7..=40).contains(&reference.len()) && reference.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) fn effective_width(width: usize) -> usize {
    if width == 0 { 80 } else { width.max(5) }
}

pub(crate) fn source_bullet(text: &str, width: usize) -> String {
    let prose = wrap(text, effective_width(width) - 4, false);
    format!("  - {}", prose.replace('\n', "\n    "))
}

pub(crate) fn release_label(value: &str) -> String {
    format!("release: {}", super::sanitize(value).replace('_', " "))
}

pub(crate) fn identity_json(value: &SourceIdentity) -> serde_json::Value {
    let mut result = serde_json::json!({
        "kind": value.kind, "registry": value.registry, "packageName": value.package_name,
        "version": value.version, "repoUrl": value.repo_url, "gitRef": value.git_ref,
        "commitSha": value.commit_sha, "releaseCorrespondence": value.release_correspondence,
    });
    if let Some(date) = &value.committed_at {
        result["committedAt"] = serde_json::json!(date);
    }
    result
}

/// Logical grep resolutions and indexing errors omit absent package versions.
/// Inventory success instead retains an explicit null on ref-only alternatives.
pub(crate) fn alternatives(rows: &[githits_api::SourceAlternative]) -> Vec<serde_json::Value> {
    rows.iter()
        .map(|row| match &row.version {
            Some(_) => serde_json::json!(row),
            None => serde_json::json!({"ref": row.r#ref}),
        })
        .collect()
}

/// Describe only uncertainty supplied by the release assessment.
pub(crate) fn correspondence(
    role: &str,
    package: Option<&str>,
    version: Option<&str>,
    assessment: Option<&str>,
    repo_url: Option<&str>,
    git_ref: Option<&str>,
    commit_sha: Option<&str>,
) -> Option<String> {
    use super::sanitize;
    let target = match (package, version) {
        (Some(name), Some(version)) => format!("{name}@{version}"),
        (Some(name), None) => name.to_owned(),
        _ => "the requested package".to_owned(),
    };
    let notice = match assessment? {
        "tag_inferred" => format!("version tag, match to {target} unconfirmed"),
        "unverified" => format!("match to {target} unconfirmed"),
        "declared_revision_unavailable" => {
            format!("listed revision for {target} unavailable; another revision selected")
        }
        _ => return None,
    };
    let commit = commit_sha.map(|sha| {
        if sha.len() >= 12 && sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            &sha[..7]
        } else {
            sha
        }
    });
    let revision = git_ref.or(commit);
    let locator = match (repo_url, revision) {
        (Some(url), Some(reference)) => format!("{}@{reference}", repository_name(url)),
        (Some(url), None) => repository_name(url),
        (None, Some(reference)) => reference.to_owned(),
        _ => return Some(sanitize(&format!("{role}: {notice}"))),
    };
    let detail = match (git_ref, commit) {
        (Some(_), Some(sha)) if git_ref != commit_sha => {
            format!("commit {sha}, ")
        }
        _ => String::new(),
    };
    Some(sanitize(&format!("{role}: {locator} ({detail}{notice})")))
}
pub(crate) fn recovery_details(
    available_versions: &[githits_api::SourceAlternative],
    available_refs: &[githits_api::SourceAlternative],
    suggested_refs: &[githits_api::SourceAlternative],
) -> Vec<String> {
    let labels = |versions: &[githits_api::SourceAlternative]| {
        versions
            .iter()
            .map(|value| {
                match value
                    .version
                    .as_deref()
                    .filter(|version| !version.is_empty())
                {
                    Some(version) => format!("{version}@{}", value.r#ref),
                    None => value.r#ref.clone(),
                }
            })
            .collect::<Vec<_>>()
            .join(",")
    };
    let mut parts = Vec::new();
    if !available_versions.is_empty() {
        parts.push(format!("versions={}", labels(available_versions)));
    }
    if !available_refs.is_empty() {
        parts.push(format!("refs={}", labels(available_refs)));
    }
    let mut details = Vec::new();
    if !parts.is_empty() {
        details.push(format!("queryable now: {}", parts.join(" | ")));
    }
    if !suggested_refs.is_empty() {
        details.push(format!(
            "suggested refs (may need indexing): {}",
            labels(suggested_refs)
        ));
    }
    details
}

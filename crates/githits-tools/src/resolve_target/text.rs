use super::{ResolveTargetOutcome, ResolveTargetSyntax, confident, status_actionable};
use crate::format::{compact_number, repository_name, sanitize, shell_quote, wrap};
use githits_api::{ResolveTargetCandidate, ResolveTargetMaliciousEvidence};
use std::collections::HashSet;
use unicode_width::UnicodeWidthStr;

#[derive(Clone, Copy)]
pub struct ResolveTargetTextOptions {
    pub syntax: ResolveTargetSyntax,
    pub verbose: bool,
    pub color: bool,
    pub width: usize,
}

impl ResolveTargetOutcome {
    pub fn text(&self, options: ResolveTargetTextOptions) -> String {
        let response = &self.response;
        let mut output = Text {
            lines: Vec::new(),
            options,
        };
        let name = sanitize(self.name());
        let cli = options.syntax == ResolveTargetSyntax::Cli;
        if cli && self.best().is_none() {
            output.prose(&format!("No targets found for '{name}'."), "", "");
            output.prose("Check the spelling or adjust --registry filters; --query, --prefer-kind, and --intent-hint only rank existing candidates.", "", "");
            return format!("{}\n", output.lines.join("\n"));
        }

        let next = self.next_target();
        let confident_best = self
            .best_candidate()
            .filter(|candidate| !response.ambiguous && confident(candidate));
        if response.ambiguous {
            output.prose(
                &ambiguity(&response.ambiguous_reason, options.syntax),
                "",
                "",
            );
        } else if !cli {
            if let Some(target) = next.or(confident_best) {
                let label = if next.is_some() {
                    "Best match"
                } else {
                    "Best identity match"
                };
                output.lines.push(format!(
                    "{label}: {} [{}; {}].",
                    sanitize(&target.target),
                    sanitize(
                        &target
                            .r#match
                            .as_ref()
                            .expect("confident candidate")
                            .confidence
                    ),
                    sanitize(&target.kind),
                ));
            } else if self.best().is_none() {
                output.prose(&format!("No targets found for \"{name}\"."), "", "");
            }
        }

        let protected = response
            .protected_matches
            .iter()
            .map(String::as_str)
            .collect::<HashSet<_>>();
        if !response.targets.is_empty() {
            output.lines.push("Targets:".to_owned());
        } else if cli {
            output.lines.push(String::new());
        }
        for (index, group) in response
            .targets
            .chunk_by(|left, right| left.group_key.is_some() && left.group_key == right.group_key)
            .enumerate()
        {
            output.group(group, index + 1, &protected);
        }
        if response.related_targets_truncated {
            output.note(
                "Note: Additional related targets were omitted; direct matches are complete.",
                true,
            );
        }
        if options.verbose
            && response.targets.iter().any(|target| {
                target
                    .r#match
                    .as_ref()
                    .and_then(|ranking| ranking.name_similarity)
                    .is_some()
            })
        {
            output.note("Name similarity is coarse lexical support; candidate order follows broader backend policy.", false);
        }

        let blocked_direct = response
            .targets
            .iter()
            .any(|candidate| candidate.r#match.is_some() && !status_actionable(candidate));
        if let Some(best) = confident_best.filter(|_| next.is_none()) {
            if status_actionable(best) {
                output.warning(
                    "The public API supplied a canonical identity without a native replay locator.",
                );
            }
        } else if (response.ambiguous || self.best().is_some() && next.is_none()) && blocked_direct
        {
            output.warning(
                "Some candidates are not actionable. Narrow the result before continuing.",
            );
        } else if cli {
            let query = shell_quote(&sanitize(self.query().unwrap_or("<query>")));
            let (lead, target, source) = if response.ambiguous {
                ("Next after choosing:", "'<target>'".to_owned(), "")
            } else if let Some(target) = next {
                let source = if target.kind == "site" {
                    " --source docs"
                } else {
                    ""
                };
                ("Next:", shell_quote(&sanitize(&target.target)), source)
            } else {
                (
                    "Next: narrow the name or filters, or explicitly choose a candidate before running",
                    "'<target>'".to_owned(),
                    "",
                )
            };
            output.command(
                lead,
                &format!("githits search {query} --in {target}{source}"),
            );
        } else {
            let action = if response.ambiguous {
                "Next: narrow the name or filters, or explicitly choose a candidate; pass its exact returned target to the next MCP tool, never auto-select.".to_owned()
            } else if let Some(target) = next {
                let locator = sanitize(&target.target);
                if target.kind == "site" {
                    format!(
                        "Next: call search with target \"{locator}\" and source \"docs\", then call read for relevant results."
                    )
                } else {
                    format!("Next: pass the returned target \"{locator}\" to the next MCP tool.")
                }
            } else if self.best().is_some() {
                "Next: narrow the name or filters, or explicitly choose a candidate; never auto-select the best match.".to_owned()
            } else {
                "Next: check spelling or registry filters; query, preferred kind, and intent hints only rank existing candidates.".to_owned()
            };
            output.prose(&action, "", "");
        }
        format!("{}\n", output.lines.join("\n"))
    }
}

struct Text {
    lines: Vec<String>,
    options: ResolveTargetTextOptions,
}

impl Text {
    fn styled(&self, text: &str, code: &str) -> String {
        if self.options.syntax == ResolveTargetSyntax::Cli && self.options.color && !code.is_empty()
        {
            format!("\x1b[{code}m{text}\x1b[0m")
        } else {
            text.to_owned()
        }
    }

    fn prose(&mut self, message: &str, indent: &str, style: &str) {
        let width = self.options.width.max(20).saturating_sub(indent.len());
        for line in wrap(message, width, false).lines() {
            self.lines
                .push(self.styled(&format!("{indent}{line}"), style));
        }
    }

    fn note(&mut self, message: &str, dim: bool) {
        if self.options.syntax == ResolveTargetSyntax::Cli {
            self.lines.push(String::new());
        }
        self.prose(message, "", if dim { "2" } else { "" });
    }

    fn warning(&mut self, message: &str) {
        if self.options.syntax == ResolveTargetSyntax::Cli {
            self.lines.push(String::new());
        }
        self.prose(&format!("Warning: {message}"), "", "31");
    }

    fn command(&mut self, lead: &str, command: &str) {
        self.lines.push(String::new());
        let line = format!("{lead} {command}");
        if line.width() <= self.options.width.max(20) {
            self.lines.push(line);
        } else {
            self.prose(lead, "", "");
            self.lines.push(format!("  {command}"));
        }
    }

    fn group(&mut self, group: &[ResolveTargetCandidate], index: usize, protected: &HashSet<&str>) {
        let plan = GroupEvidence {
            repository: group.iter().any(|candidate| candidate.kind == "repository"),
            site: group.iter().any(|candidate| candidate.kind == "site"),
            package_license: group.iter().any(|candidate| {
                candidate.kind == "package" && license(candidate.license.as_deref()).is_some()
            }),
        };
        for (row, candidate) in group.iter().enumerate() {
            if row == 1 {
                self.lines.push("     Related targets:".to_owned());
            }
            let identity = sanitize(&candidate.target);
            let candidate_kind = sanitize(&candidate.kind);
            let ranking = candidate.r#match.as_ref();
            let line = match self.options.syntax {
                ResolveTargetSyntax::Mcp => {
                    let relation = ranking.map_or("related", |value| &value.confidence);
                    format!("{identity} [{}; {candidate_kind}]", sanitize(relation))
                }
                ResolveTargetSyntax::Cli => {
                    let identity = self.styled(&identity, "1;36");
                    let kind =
                        if matches!(candidate_kind.as_str(), "package" | "repository" | "site") {
                            candidate_kind.as_str()
                        } else {
                            "target"
                        };
                    match ranking {
                        Some(ranking) => {
                            let confidence = match ranking.confidence.as_str() {
                                "exact" | "high" | "medium" | "low" => ranking.confidence.as_str(),
                                _ => "unknown",
                            };
                            format!("{identity} [{confidence}] · {kind}")
                        }
                        None => format!("{identity} · related {kind}"),
                    }
                }
            };
            let mut fields = vec![line];
            if protected.contains(candidate.target.as_str()) {
                fields.push("protected exact-name match".into());
            }
            fields.extend(plan.fields(candidate, self.options.verbose));
            let line = fields.join(" · ");
            let indent = if row == 0 {
                self.lines.push(format!("  {index}. {line}"));
                "     "
            } else {
                self.lines.push(format!("       {line}"));
                "         "
            };
            if let Some(description) = description(candidate.description.as_deref()) {
                self.prose(&description, indent, "2");
            }
            if let Some(warning) = malicious_warning(candidate) {
                self.prose(&format!("Warning: {warning}"), indent, "31");
            }
        }
    }
}

struct GroupEvidence {
    repository: bool,
    site: bool,
    package_license: bool,
}

impl GroupEvidence {
    fn fields(&self, target: &ResolveTargetCandidate, verbose: bool) -> Vec<String> {
        let kind = target.kind.as_str();
        let mut fields = Vec::new();
        if kind != "site"
            && !(kind == "package" && self.repository)
            && let Some(stars) = target.stars
        {
            fields.push(format!("{} stars", compact_number(stars)));
        }
        if !matches!(kind, "repository" | "site") {
            if let Some(downloads) = target.downloads_last_month {
                fields.push(format!("{} downloads/mo", compact_number(downloads)));
            } else if let Some(downloads) = target.downloads_total {
                fields.push(format!("{} downloads", compact_number(downloads)));
            }
        }
        if kind == "package"
            && !self.repository
            && let Some(url) = target
                .repository_url
                .as_deref()
                .filter(|url| !url.is_empty())
        {
            fields.push(format!("repo {}", repository_name(url)));
        }
        if kind != "site"
            && !(kind == "repository" && self.package_license)
            && let Some(value) = license(target.license.as_deref())
        {
            fields.push(format!("license {value}"));
        }
        if kind != "repository" && !(kind == "package" && self.site) {
            if kind == "site" && target.docs_available == Some(false) {
                fields.push("docs: crawled on demand".into());
            } else if target.docs_available == Some(true) {
                fields.push(target.docs_page_count.map_or_else(
                    || "docs available".into(),
                    |count| format!("docs {} pages", compact_number(count)),
                ));
            }
        }
        if kind != "site" && target.code_available == Some(true) {
            let scope = match kind {
                "package" => "indexed package snapshot",
                "repository" => "indexed repository snapshot",
                _ => "indexed code snapshot",
            };
            fields.push(target.code_file_count.map_or_else(
                || scope.into(),
                |count| format!("{scope} ({} files)", compact_number(count)),
            ));
        }
        if verbose
            && let Some(similarity) = target
                .r#match
                .as_ref()
                .and_then(|ranking| ranking.name_similarity)
        {
            fields.push(format!("{}% name similarity", (similarity * 100.0).round()));
        }
        fields.into_iter().map(|value| sanitize(&value)).collect()
    }
}

fn description(value: Option<&str>) -> Option<String> {
    let normalized = sanitize(&value?.split_whitespace().collect::<Vec<_>>().join(" "));
    let normalized = normalized.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        return None;
    }
    if normalized.encode_utf16().count() > 240 {
        let truncated =
            String::from_utf16_lossy(&normalized.encode_utf16().take(237).collect::<Vec<_>>());
        return Some(format!("{}...", truncated.trim_end()));
    }
    Some(normalized)
}

fn license(value: Option<&str>) -> Option<String> {
    let safe = sanitize(value?);
    match safe.trim() {
        "" => None,
        "mit" => Some("MIT".into()),
        value => Some(value.into()),
    }
}

fn ambiguity(reason: &str, syntax: ResolveTargetSyntax) -> String {
    match syntax {
        ResolveTargetSyntax::Cli => match reason {
            "duplicate_exact_name" => {
                "Ambiguous: multiple exact package names match; narrow with --registry."
            }
            "close_candidates" => {
                "Ambiguous: top candidates are equally plausible; review before use."
            }
            "low_confidence" => {
                "Ambiguous: only low-confidence matches were found; review before use."
            }
            _ => "Ambiguous: review the candidates below before use.",
        }
        .to_owned(),
        ResolveTargetSyntax::Mcp => {
            let reason = sanitize(&reason.replace('_', " "));
            if reason.is_empty() {
                "Ambiguous: review identity before use.".to_owned()
            } else {
                format!("Ambiguous: {reason}.")
            }
        }
    }
}

fn malicious_warning(candidate: &ResolveTargetCandidate) -> Option<String> {
    let (message, guidance, reasons) = match candidate.latest_version_malicious_status.as_str() {
        "affected" => (
            "Malicious content affects the latest version",
            "Do not use the latest version. Verify another version against the linked evidence.",
            false,
        ),
        "unknown" => (
            "Malicious-content status is uncertain",
            "Verify the advisory details before using this version.",
            true,
        ),
        "clear" | "not_applicable" => return None,
        value => {
            return Some(format!(
                "Unrecognized malicious-content status: {}. Do not use this target.",
                sanitize(value)
            ));
        }
    };
    let evidence = candidate.latest_version_malicious_evidence.as_ref();
    Some(
        if let Some(evidence) = evidence.filter(|evidence| !evidence.advisories.is_empty()) {
            format!(
                "{message} — {}. {guidance}",
                advisory_details(evidence, reasons)
            )
        } else {
            format!("{message}. {guidance}")
        },
    )
}

fn advisory_details(evidence: &ResolveTargetMaliciousEvidence, include_reasons: bool) -> String {
    let mut details = Vec::new();
    for advisory in &evidence.advisories {
        let mut label = sanitize(&advisory.osv_id);
        if include_reasons && !advisory.classification_reasons.is_empty() {
            let reasons = advisory
                .classification_reasons
                .iter()
                .map(|reason| match reason.as_str() {
                    "affected_version_range_match" => "affected range matched".into(),
                    "missing_displayed_version" => "latest version missing".into(),
                    "invalid_displayed_version" => "latest version invalid".into(),
                    "missing_affected_ranges" => "affected ranges missing".into(),
                    "empty_affected_ranges" => "affected ranges empty".into(),
                    "invalid_affected_range" => "affected range invalid".into(),
                    _ => format!("unrecognized reason {}", sanitize(reason)),
                })
                .collect::<Vec<_>>()
                .join(", ");
            label.push_str(&format!(" ({reasons})"));
        }
        let mut url =
            githits_api::Url::parse("https://osv.dev/vulnerability/").expect("valid OSV base URL");
        url.path_segments_mut()
            .expect("OSV URL supports paths")
            .pop_if_empty()
            .push(&advisory.osv_id);
        details.push(format!("{label}: {url}"));
    }
    let omitted = evidence
        .total_count
        .saturating_sub(evidence.advisories.len() as u64);
    if evidence.truncated && omitted > 0 {
        details.push(format!("+{omitted} more"));
    }
    details.join("; ")
}

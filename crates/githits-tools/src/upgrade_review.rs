mod project;
mod text;

pub use text::{UpgradeReviewSyntax, UpgradeReviewTextOptions};

use crate::changelog::{Changes, parse_changes};
use crate::pkg_info::{normalise_report_version, parse_registry, validate_package_name};
use crate::{ApiError, Format, ToolError};
use githits_api::{
    UpgradeReviewApi, UpgradeReviewBatch, UpgradeReviewGroup, UpgradeReviewPackage,
    UpgradeReviewRequest, VulnerabilitySeverity,
};
use serde::Deserialize;

pub const MAX_UPGRADE_REVIEWS: usize = 30;

#[derive(Debug, Deserialize)]
pub struct UpgradePairInput {
    pub registry: String,
    pub package_name: String,
    pub current_version: String,
    pub target_version: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct UpgradeReviewInput {
    /// Single form: a package with `from` and `to` (as in `code_diff`), or a
    /// `pkg_changelog`-style range such as `npm:zod@4.3.6..4.4.3`.
    pub target: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub registry: Option<String>,
    pub package_name: Option<String>,
    pub current_version: Option<String>,
    pub target_version: Option<String>,
    pub packages: Option<Vec<UpgradePairInput>>,
    pub skip_transitive_security: Option<bool>,
    pub include_dependency_issues: Option<bool>,
    pub min_severity: Option<String>,
    pub changes: Option<String>,
    pub verbose: Option<bool>,
    #[serde(default)]
    pub format: Format,
}

struct UpgradePair {
    registry: &'static str,
    name: String,
    current_version: String,
    target_version: String,
}

pub struct UpgradeReviewQuery {
    packages: Vec<UpgradePair>,
    include_transitive_security: bool,
    include_dependency_issues: bool,
    min_severity: Option<VulnerabilitySeverity>,
    changes: Option<Changes>,
    verbose: bool,
    format: Format,
}

pub struct UpgradeReviewOutcome {
    min_severity: Option<VulnerabilitySeverity>,
    include_transitive_security: bool,
    include_dependency_issues: bool,
    verbose: bool,
    batch: UpgradeReviewBatch,
    changes: Option<Changes>,
}

impl UpgradeReviewOutcome {
    fn selection(&self) -> &'static str {
        self.changes.map_or("focused", Changes::name)
    }
}

impl UpgradeReviewInput {
    pub fn prepare(self) -> Result<UpgradeReviewQuery, ToolError> {
        self.prepare_with_version_fields("current_version", "target_version")
    }

    /// Use the host's public argument names in version-validation messages.
    pub fn prepare_with_version_fields(
        mut self,
        current_field: &str,
        target_field: &str,
    ) -> Result<UpgradeReviewQuery, ToolError> {
        if self.expand_target()? {
            return self.prepare_with_version_fields("from", "to");
        }
        let single = UpgradePairInput {
            registry: self.registry.unwrap_or_default(),
            package_name: self.package_name.unwrap_or_default(),
            current_version: self.current_version.unwrap_or_default(),
            target_version: self.target_version.unwrap_or_default(),
        };
        let mut batch = self.packages.unwrap_or_default();
        batch.retain(|pair| !pair.is_blank());
        match (batch.is_empty(), single.is_blank()) {
            (false, false) => {
                return Err(ToolError::argument(
                    "Pass either packages[] or registry/package_name/current_version/target_version, not both.",
                ));
            }
            (true, true) => {
                return Err(ToolError::argument(
                    "Package upgrade review requires target (with from and to, or a range such as npm:zod@4.3.6..4.4.3); registry, package_name, current_version and target_version; or packages[].",
                ));
            }
            (true, false) => batch.push(single),
            (false, true) => {}
        }
        if batch.len() > MAX_UPGRADE_REVIEWS {
            return Err(ToolError::argument(format!(
                "packages[] must contain at most {MAX_UPGRADE_REVIEWS} upgrades."
            )));
        }
        let packages = batch
            .into_iter()
            .map(|pair| pair.prepare(current_field, target_field))
            .collect::<Result<_, _>>()?;
        Ok(UpgradeReviewQuery {
            packages,
            include_transitive_security: self.skip_transitive_security != Some(true),
            include_dependency_issues: self.include_dependency_issues == Some(true),
            min_severity: prepare_severity(self.min_severity.as_deref())?,
            changes: parse_changes(self.changes.as_deref())?,
            verbose: self.verbose.unwrap_or_default(),
            format: self.format,
        })
    }
}

impl UpgradeReviewInput {
    /// Expand `target`/`from`/`to` into the structured single form. Agents use
    /// that vocabulary across tools, so accept it instead of failing the call.
    fn expand_target(&mut self) -> Result<bool, ToolError> {
        let filled =
            |value: &Option<String>| value.as_deref().is_some_and(|v| !v.trim().is_empty());
        if ![&self.target, &self.from, &self.to].into_iter().any(filled) {
            return Ok(false);
        }
        let structured = [
            &self.registry,
            &self.package_name,
            &self.current_version,
            &self.target_version,
        ]
        .into_iter()
        .any(filled);
        // Blank rows from tool-call harnesses are not a batch.
        let batch = self
            .packages
            .as_ref()
            .is_some_and(|packages| packages.iter().any(|pair| !pair.is_blank()));
        if structured || batch {
            return Err(ToolError::argument(UPGRADE_REVIEW_FORM_MESSAGE));
        }
        let target = self.target.take().unwrap_or_default();
        let target = target.trim();
        let invalid = || ToolError::argument(UPGRADE_REVIEW_TARGET_MESSAGE);
        let (registry, operand) = target.split_once(':').unwrap_or(("", ""));
        let (registry, operand) = (registry.trim(), operand.trim());
        if registry.is_empty() || operand.is_empty() {
            return Err(invalid());
        }
        let (name, from, to) = match operand.rfind('@').filter(|at| *at > 0) {
            None => (
                operand,
                self.from.take().unwrap_or_default(),
                self.to.take().unwrap_or_default(),
            ),
            Some(at) => {
                // Scoped names keep their leading `@`; ranges use exactly `..`.
                let name = operand[..at].trim();
                let range = &operand[at + 1..];
                let mut ends = range.split("..").map(str::trim);
                let (Some(from), Some(to), None) = (ends.next(), ends.next(), ends.next()) else {
                    return Err(invalid());
                };
                if name.is_empty()
                    || name.rfind('@').is_some_and(|at| at > 0)
                    || range.contains("...")
                    || from.is_empty()
                    || to.is_empty()
                    || filled(&self.from)
                    || filled(&self.to)
                {
                    return Err(invalid());
                }
                (name, from.to_owned(), to.to_owned())
            }
        };
        self.registry = Some(registry.into());
        self.package_name = Some(name.into());
        self.current_version = Some(from);
        self.target_version = Some(to);
        Ok(true)
    }
}

const UPGRADE_REVIEW_FORM_MESSAGE: &str =
    "Pass one form: target, registry/package_name/current_version/target_version, or packages[].";
const UPGRADE_REVIEW_TARGET_MESSAGE: &str = "target must be a package such as npm:zod with from and to, or a range such as npm:zod@4.3.6..4.4.3.";

impl UpgradePairInput {
    fn is_blank(&self) -> bool {
        [
            &self.registry,
            &self.package_name,
            &self.current_version,
            &self.target_version,
        ]
        .into_iter()
        .all(|value| value.trim().is_empty())
    }

    fn prepare(self, current_field: &str, target_field: &str) -> Result<UpgradePair, ToolError> {
        let registry = parse_registry(&self.registry)?;
        let name = self.package_name.trim();
        validate_package_name(name)?;
        let current_version = prepare_version(registry, current_field, &self.current_version)?;
        let target_version = prepare_version(registry, target_field, &self.target_version)?;
        Ok(UpgradePair {
            registry,
            name: name.into(),
            current_version,
            target_version,
        })
    }
}

fn prepare_version(registry: &str, field: &str, version: &str) -> Result<String, ToolError> {
    let version = version.trim();
    if version.is_empty() {
        return Err(ToolError::argument(format!("{field} is required.")));
    }
    if version.contains([':', '@']) || version.contains("..") {
        return Err(ToolError::argument(format!(
            "Invalid {field}. Pass a bare version, for example '1.2.3'."
        )));
    }
    normalise_report_version(registry, field, version)
}

fn prepare_severity(raw: Option<&str>) -> Result<Option<VulnerabilitySeverity>, ToolError> {
    let label = raw.unwrap_or_default().trim().to_ascii_lowercase();
    use VulnerabilitySeverity::{Critical, High, Medium};
    match label.as_str() {
        "" | "low" => Ok(None),
        "medium" => Ok(Some(Medium)),
        "high" => Ok(Some(High)),
        "critical" => Ok(Some(Critical)),
        _ => Err(ToolError::argument(format!(
            "Unsupported min_severity '{}'. Expected one of: low, medium, high, critical.",
            raw.unwrap_or_default()
        ))),
    }
}

impl UpgradeReviewQuery {
    pub async fn run(self, api: &impl UpgradeReviewApi) -> Result<UpgradeReviewOutcome, ToolError> {
        use UpgradeReviewGroup::{
            Changelog, ChangelogBody, Compatibility, DependencyIssues, DirectDependencies,
            DirectSecurityAllPublications, DirectSecurityAssessment, DirectSecurityPublications,
            Lifecycle, MigrationGuides, ResolvedVersions, RiskCoverage, StatementClassification,
            StatementCoverage, StatementFullText, TransitiveDependencies, TransitiveSecurity,
            TransitiveSecurityPublications,
        };
        let compact = !self.verbose;
        let coverage_only = compact && self.packages.len() > 1;
        let direct_security = if compact {
            DirectSecurityPublications
        } else {
            DirectSecurityAllPublications
        };
        let mut fields = vec![
            direct_security,
            Lifecycle,
            DirectDependencies,
            Compatibility,
            ResolvedVersions,
        ];
        // Compact JSON gives counts, not assessment details.
        if !compact || self.format == Format::Text {
            fields.push(DirectSecurityAssessment);
        }
        if !compact {
            fields.insert(3, TransitiveDependencies);
        }
        if coverage_only {
            fields.push(StatementCoverage);
        } else if !compact && self.format == Format::Json {
            fields.extend([ChangelogBody, StatementClassification, StatementFullText]);
        } else {
            fields.extend([Changelog, StatementClassification]);
        }
        fields.extend([RiskCoverage, MigrationGuides]);
        if self.include_transitive_security {
            fields.push(if compact {
                TransitiveSecurity
            } else {
                TransitiveSecurityPublications
            });
        }
        if self.include_dependency_issues {
            fields.push(DependencyIssues);
        }
        let packages: Vec<_> = self
            .packages
            .iter()
            .map(|pair| UpgradeReviewPackage {
                registry: pair.registry,
                name: &pair.name,
                current_version: &pair.current_version,
                target_version: &pair.target_version,
            })
            .collect();
        let batch = api
            .review_package_upgrades(UpgradeReviewRequest {
                packages: &packages,
                min_severity: self.min_severity,
                fields: &fields,
                changes: Some(self.changes.map_or("focused", Changes::name)),
            })
            .await
            .map_err(ToolError::from_batch_api)?;
        if batch.total != packages.len() as u64
            || batch.reviews.len() != packages.len()
            || batch.reviews.iter().any(|review| {
                !complete_evidence(
                    review,
                    coverage_only,
                    self.changes,
                    if compact { Format::Text } else { self.format },
                )
            })
        {
            return Err(ToolError::from_batch_api(ApiError::MalformedResponse));
        }
        Ok(UpgradeReviewOutcome {
            min_severity: self.min_severity,
            include_transitive_security: self.include_transitive_security,
            include_dependency_issues: self.include_dependency_issues,
            verbose: self.verbose,
            batch,
            changes: self.changes,
        })
    }
}

/// The aggregate validates classification totals. Check the selected shape and
/// ordered release membership before consuming the unpaged sequence in text.
fn complete_evidence(
    review: &githits_api::UpgradeReview,
    compact: bool,
    changes: Option<Changes>,
    format: Format,
) -> bool {
    use githits_api::{ChangelogClassification, ChangelogTier};
    let (Some(block), Some(risk), Some(_)) = (
        &review.changelog_statements,
        &review.risk_coverage,
        &review.migration_guides,
    ) else {
        return false;
    };
    if block.matching_count > block.total_count
        || block
            .coverage
            .iter()
            .map(|release| u64::from(release.statements_total))
            .sum::<u64>()
            != u64::from(block.total_count)
    {
        return false;
    }
    if compact {
        return true;
    }
    let Some(items) = &block.items else {
        return false;
    };
    if items.len() != block.matching_count as usize {
        return false;
    }
    let mut items = items.iter().peekable();
    for release in &block.coverage {
        let mut last = None;
        let mut count = 0;
        while let Some(item) = items.next_if(|item| item.version == release.version) {
            if item.position >= release.statements_total
                || last.is_some_and(|position| position >= item.position)
                || (format == Format::Json
                    && (item.full_text.is_none()
                        || item
                            .context
                            .as_ref()
                            .is_some_and(|context| context.full_text.is_none())))
            {
                return false;
            }
            let tier = match &item.classification {
                ChangelogClassification::Assessed(label) => Some(label.tier),
                ChangelogClassification::Unassessed(()) => None,
                ChangelogClassification::Unselected => return false,
            };
            let selected = match changes {
                None => tier != Some(ChangelogTier::NoImpact),
                Some(Changes::Actionable) => tier == Some(ChangelogTier::MustAct),
                Some(Changes::Important) => matches!(
                    tier,
                    Some(ChangelogTier::MustAct | ChangelogTier::ShouldKnow)
                ),
                Some(Changes::All) => true,
            };
            if !selected {
                return false;
            }
            last = Some(item.position);
            count += 1;
        }
        let omitted = release.statements_total - count;
        if (changes.is_none() && omitted != release.statements_no_impact)
            || (changes == Some(Changes::All) && omitted != 0)
        {
            return false;
        }
    }
    items.next().is_none() && risk.items_no_impact <= block.total_count
}

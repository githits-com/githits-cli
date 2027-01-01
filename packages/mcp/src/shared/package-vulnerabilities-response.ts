/**
 * Hand-crafted response envelope for the `package_vulnerabilities`
 * tool. Shared by CLI `--json`, CLI terminal output, and MCP
 * `content[0].text`.
 *
 * Key design commitments (locked in the plan):
 * - Backend is the single source of truth for counts. `minSeverity`
 *   and `includeWithdrawn` are passed through on the wire; the
 *   backend returns version-aware affected/non-affecting/unknown/all
 *   advisory counts. `summary.total` is the affected count for the inspected
 *   version, not historical package advisory volume.
 * - The backend owns advisory identity, representative metadata and counts.
 * - Malware bucket is disjoint from severity bands. `summary.bySeverity`
 *   carries a `malware` key counting `isMalicious === true` advisories;
 *   severity bands count non-malicious advisories only. Non-malicious
 *   advisories with no CVSS score fall into a disjoint `unrated`
 *   bucket so every returned advisory is accounted for. The buckets
 *   always partition `security.vulnerabilities[]` as served by the backend.
 * - `requestedVersion` surfaces whenever the backend-resolved
 *   `version` differs from the normalized request. Exact Go versions
 *   are canonicalized by the shared request boundary; Swift normalization
 *   remains backend-owned and should stay visible as `requestedVersion`
 *   when it differs from the resolved version.
 * - `modifiedAt` is included only when it differs from `publishedAt`.
 * - Related findings reuse the ordinary advisory shape without package counts.
 * - Sort order: malware bucket first; within a bucket, severity desc,
 *   then `publishedAt` desc, then `osvId` asc (deterministic
 *   tiebreaker). Withdrawn advisories bucket below all active.
 */

import type {
  AdvisoryPublication,
  BundledAdvisoryGroup,
  FindingAnalysisError,
  RegistryRepository,
  TransitiveDependencyVulnerability,
  TransitiveVulnerabilityAuditCounts,
  UpgradePathDetail,
  UpstreamAdvisories,
  VulnerabilityBatchAssessment,
  VulnerabilityComponentCoverage,
  VulnerabilityCoverageGap,
  VulnerabilityCoverageGapCount,
  VulnerabilityDetail,
  VulnerabilityEvidence,
  VulnerabilityRecoveryStep,
  VulnerabilityReport,
  VulnerabilitySourceEntry,
} from "@githits/core-internal";
import { toPkgseerRegistryLowercase } from "@githits/core-internal";
import {
  type CorpusEvidence,
  corpusEvidence,
  formatClock,
  formatCorpusChecks,
} from "./advisory-corpus.js";
import {
  advisoryIdLines,
  advisoryLookupCommand,
  affectedOutcome,
  affectedVersion,
  type CandidateCoverage,
  checkIdLines,
  checksOf,
  compactCoverageIds,
  componentCheckLines,
  formatCandidateCoverage,
  formatCompactCoverage,
  formatComponentCoverage,
  formatReportChecks,
  formatUpgradeCoverage,
  formatVerboseCoverage,
  gapIsAbout,
  groupedGapIds,
  isFileRow,
  noneConfirmed,
  noneKnown,
  packageAssessed,
  placeComponentChecks,
  placeListedChecks,
  replacedByComponentRow,
  rowAdvisoryIds,
  splitReportChecks,
  uncheckedPackage,
  undecidedComponentRows,
  undecidedComponentsHeading,
  undecidedCoverageGaps,
  undecidedOutsideStatement,
  undecidedStatement,
  undecidedStatementLines,
  verboseRetryNote,
  withUndecided,
  wrapCoverageLines,
} from "./advisory-coverage.js";
import {
  AdvisoryPublicationLinks,
  primaryPublication,
  publisherName,
} from "./advisory-publication-links.js";
import {
  type BundledSeverity,
  compareLibraries,
  rankAdvisories,
  severityBand,
  severityCounts,
  severitySpread,
  type VulnSeverityLabel,
  vulnSeverityLabel,
} from "./bundled-severity.js";
import {
  advisoriesByComponent,
  bundledChecksPending,
  bundledUpgradeBlocker,
  bundledUpgradeBlockers,
  bundledUpgradePlatform,
  bundledUpgradeVerdicts,
  compareUpgrade,
  describedUpgradePaths,
  firstVerifiedVersion,
  isComparedUpgrade,
  packageUpgradeSentence,
  scopedUpgradeOutcome,
  type UpgradeComparison,
  type UpgradeOutcome,
  unknownOutcome,
  unpublishedPathNotice,
  upgradeLabel,
  upgradeScope,
} from "./bundled-upgrades.js";
import { colorize, dim } from "./colors.js";
import {
  assessedWithVerifiedBuild,
  compactOriginLabels,
  detailedOrigins,
  detailOriginLines,
  fileKey,
  filesOfOnePackage,
  gapOriginLines,
  mergedOriginLines,
  type OriginCoordinate,
  originKey,
  rowOriginLabels,
  rowsAt,
  withRowOrigins,
} from "./distribution-origin.js";
import {
  findingAnalysisLines,
  findingAnalysisRows,
  normaliseFindingAnalysis,
  type ProjectedFindingAnalysis,
} from "./finding-analysis.js";
import { toIsoDate } from "./format-date.js";
import {
  formatPackageSourceDetails,
  type PackageSourceDetailDisplay,
} from "./osv-source-details.js";
import {
  buildLifecyclePayload,
  formatVulnerabilityLifecycle,
  type LeanPackageLifecycle,
} from "./package-lifecycle-response.js";
import type {
  AdvisoryScopeLabel,
  PackageVulnerabilitiesFilterEcho,
} from "./package-vulnerabilities-request.js";
import {
  bundledHeading,
  bundledPlatform,
  checkedPlatforms,
  componentRowLine,
  everyPlatformLines,
  foldedRowLine,
  foldRows,
  groupBy,
  mergePlatforms,
  platformNames,
} from "./platform-rows.js";
import {
  type IdListing,
  possiblyAffectedIds,
  possiblyAffectedLines,
  possiblyAffectedListed,
  possiblyAffectedListing,
  possiblyAffectedReasons,
} from "./possibly-affected.js";
import { shellQuoteExact } from "./shell-quote.js";
import {
  escapeLineValue,
  sanitizeProse,
  sanitizeTerminalText,
  wrapTerminalProse,
} from "./terminal-text.js";
import { terminalWidth as measureTerminalWidth } from "./terminal-width.js";
import {
  type UpgradePlatform,
  upgradePlatformNames,
  upgradePlatforms,
} from "./upgrade-profiles.js";
import { upstreamAdvisoryLines } from "./upstream-advisories.js";
import { compareVersionsAscending } from "./version-order.js";
import {
  assessmentExplanations,
  disputedExclusionLines,
  formatAdvisoryAssessment,
  formatAssessmentUncertainty,
  incompleteAssessment,
  isAssessmentStatusImplied,
  noDependencyMatch,
  noSeverityMatch,
  releaseReasons,
  reviewedFixNotice,
  severityFilterHint,
  verboseReportCall,
} from "./vulnerability-assessment.js";

export { type VulnSeverityLabel, vulnSeverityLabel };

/**
 * Buckets for regular advisory severity. Malware
 * is disjoint from CVSS bands; `unrated` holds non-malicious advisories
 * with no CVSS score so the breakdown reconciles with the total.
 */
export type VulnBucket = "malware" | VulnSeverityLabel | "unrated";

export interface LeanAdvisory {
  fixEvidence?: "source_reported" | "not_reported";
  /** Backend conclusion for the inspected package version, nulls omitted. */
  analysis?: ProjectedFindingAnalysis;
  /** The backend failed to read `analysis`; the finding itself stands. */
  analysisError?: FindingAnalysisError;
  advisoryPublications?: AdvisoryPublication[];
  relationship?: "PACKAGE" | "RELATED";
  assessmentComplete?: boolean;
  evidence?: VulnerabilityEvidence[];
  verifiedSourceFix?: VulnerabilityDetail["verifiedSourceFix"];
  id?: string;
  advisoryUrl?: string;
  sourcePublisher?: string;
  sourceId?: string;
  aliases?: string[];
  summary?: string;
  severity?: number;
  severityLabel?: VulnSeverityLabel;
  affectedRanges?: string[];
  affectedVersionRangesCount?: number;
  affectedVersionRangesTruncated?: boolean;
  affectsInspectedVersion?: boolean;
  assessmentStatus?: string;
  assessmentReasons?: string[];
  matchedAffectedVersionRanges?: string[];
  duplicateIds?: string[];
  fixedIn?: string[];
  publishedAt?: string;
  modifiedAt?: string;
  withdrawnAt?: string;
  isMalicious?: boolean;
}

export interface LeanTransitiveVulnerabilityAudit {
  scope: "resolved_dependencies";
  advisoryScope: AdvisoryScopeLabel;
  withdrawnAdvisoriesIncluded: false;
  summary: {
    totalPackagesAnalyzed: number;
    packageCount: number;
    occurrenceCount: number;
    affectedCount: number;
    nonAffectingCount: number;
    unknownCount: number;
    totalCount: number;
    bySeverity?: Partial<Record<VulnBucket, number>>;
  };
  calculatedAt?: string;
  packages: LeanTransitiveVulnerablePackage[];
}

export interface LeanTransitiveVulnerablePackage {
  affectedCount?: number;
  nonAffectingCount?: number;
  unknownCount?: number;
  registry: string;
  name: string;
  occurrenceCount: number;
  occurrences: LeanTransitiveVulnerabilityOccurrence[];
}

export interface LeanTransitiveVulnerabilityOccurrence {
  advisoryPublications?: AdvisoryPublication[];
  assessmentStatus?: string;
  assessmentReasons?: string[];
  resolvedVersion: string;
  affectsResolvedVersion: boolean;
  id?: string;
  aliases?: string[];
  summary?: string;
  severity?: number;
  severityLabel?: VulnSeverityLabel;
  affectedRanges?: string[];
  fixedIn?: string[];
  matchedAffectedVersionRanges: string[];
  fixVersionsAboveResolved: string[];
  nearestFixedVersion?: string;
  publishedAt?: string;
  modifiedAt?: string;
  isMalicious?: true;
}

interface ExcludedAdvisory
  extends Pick<
    LeanAdvisory,
    | "advisoryPublications"
    | "fixedIn"
    | "sourceId"
    | "sourcePublisher"
    | "advisoryUrl"
  > {
  id: string;
  matchingFix?: string;
}

export interface LeanVulnerabilitySummary {
  scope: "direct_package";
  latestAdvisoryModifiedAt?: string;
  nonAffectingExamples?: ExcludedAdvisory[];
  samplePublishers?: string[];
  corpusChecks?: CorpusEvidence;
  sourceCoverage?: "unknown";
  feedFreshness?: "unknown";
  assessmentComplete?: boolean;
  assessmentReasons?: string[];
  coverageGaps?: VulnerabilityCoverageGap[];
  /** Unresolved bundled advisories per component; never summed with gap counts. */
  componentCoverage?: VulnerabilityComponentCoverage[];
  coverageNextSteps?: VulnerabilityRecoveryStep[];
  coverageGapCounts?: VulnerabilityCoverageGapCount[];
  /** Affected advisories for the inspected version. Kept for compatibility. */
  total: number;
  /** Undecided advisories, also those only about bundled components. */
  unknownVulnerabilityCount?: number;
  /** Undecided for the package or for bundled files without a component. */
  undecidedOutsideComponentsCount?: number;
  assessmentStatus?: string;
  affectedVulnerabilityCount?: number;
  regularAffectedVulnerabilityCount?: number;
  nonAffectingVulnerabilityCount?: number;
  /**
   * Non-affecting advisories that an active package source says are
   * affected; listed by the `disputed` scope, which omits this count.
   */
  nonAffectingDisagreementCount?: number;
  allVulnerabilityCount?: number;
  affected?: boolean;
  bySeverity?: Partial<Record<VulnBucket, number>>;
}

export interface LeanBundledAdvisoryMatch {
  /** Original advisory ID when the backend chose a different representative. */
  sourceId?: string;
  /** Who published the record: one ID can have a match per publisher. */
  sourcePublisher?: string;
  members: { path: string; symbols: string[] }[];
  replacement?: { version: string; path: string; sha512: string };
}

export interface LeanBundledAdvisory {
  id: string;
  /** Present when the backend's check of this affected advisory is incomplete. */
  assessmentComplete?: false;
  analysis?: ProjectedFindingAnalysis;
  analysisError?: FindingAnalysisError;
  severityScore?: number | null;
  severityType?: string | null;
  severityBand?: string;
  aliases?: string[];
  summary?: string;
  advisoryPublications?: AdvisoryPublication[];
  publishedAt?: string;
  modifiedAt?: string;
  withdrawnAt?: string;
  matches?: LeanBundledAdvisoryMatch[];
}

interface BundledScoreGroup {
  band: string;
  score: number | null;
  scoreType: string | null;
  advisoryIds: string[];
}

type BundledGroupIdentity = Omit<
  BundledAdvisoryGroup,
  "componentAdvisories" | "componentSeveritySummary"
>;

interface CompactBundledAdvisoryGroup
  extends Omit<BundledGroupIdentity, "upstreamCommit"> {
  upstreamCommit?: string;
  componentSeverity: {
    highestScore: number | null;
    scores: BundledScoreGroup[];
  };
}

export interface LeanBundledAdvisoryGroup extends BundledGroupIdentity {
  componentSeveritySummary?: BundledAdvisoryGroup["componentSeveritySummary"];
  advisories?: LeanBundledAdvisory[];
}

export interface LeanVulnerabilityReport {
  lifecycle?: LeanPackageLifecycle;
  paginationComplete?: false;
  related?: {
    totalCount: number;
    advisories: LeanAdvisory[];
    sourceDetails?: VulnerabilitySourceEntry[];
  };
  sourceDetails?: VulnerabilitySourceEntry[];
  registry: string;
  name: string;
  version: string | null;
  registryRepository?: RegistryRepository;
  requestedVersion?: string;
  summary: LeanVulnerabilitySummary;
  filter?: PackageVulnerabilitiesFilterEcho;
  advisories?: LeanAdvisory[];
  bundledAdvisoryGroups?: (
    | LeanBundledAdvisoryGroup
    | CompactBundledAdvisoryGroup
  )[];
  bundledSourceDetails?: VulnerabilitySourceEntry[];
  bundledUpgradeGuidance?: NonNullable<
    VulnerabilityReport["security"]
  >["bundledUpgradeGuidance"];
  upstreamAdvisories?: UpstreamAdvisories | null;
  upgradePaths?: string[];
  upgradePathDetails?: UpgradePathDetail[];
  upgradePathsStatus?: "candidates_only";
  transitive?: LeanTransitiveVulnerabilityAudit;
}

export interface BuildVulnerabilitiesPayloadOptions {
  verbose?: boolean;
  /** Canonical requested version sent to the backend. */
  requestedVersion?: string;
  /** Caller-supplied filters, echoed from shared request parsing. */
  filter?: PackageVulnerabilitiesFilterEcho;
  /** Shared direct-report projection for default JSON. */
  compactJson?: boolean;
}

/**
 * Build the lean envelope from a validated {@link VulnerabilityReport}.
 * Pure, deterministic — no clock, no env reads.
 */
export function buildPackageVulnerabilitiesSuccessPayload(
  report: VulnerabilityReport,
  options: BuildVulnerabilitiesPayloadOptions = {},
): LeanVulnerabilityReport {
  const pkg = report.package;
  const security = report.security;
  const { compactJson = false } = options;

  // Backend findings are already canonical; preserve their metadata and verdicts.
  const advisories = security?.vulnerabilities ?? [];
  const total = security?.affectedVulnerabilityCount ?? advisories.length;

  const payload: LeanVulnerabilityReport = {
    registry: lowerRegistry(pkg.registry),
    name: pkg.name,
    version: pkg.version,
    summary: buildSummary(
      total,
      security,
      advisories,
      compactJson,
      pkg.version,
    ),
  };
  if (security?.upstreamAdvisories !== undefined)
    payload.upstreamAdvisories = security.upstreamAdvisories;
  const lifecycle = buildLifecyclePayload(report.lifecycle, options.verbose);
  if (lifecycle) payload.lifecycle = lifecycle;
  if (!compactJson && report.sourceDetails !== undefined)
    payload.sourceDetails = report.sourceDetails;
  if (security?.bundledUpgradeGuidance)
    payload.bundledUpgradeGuidance = security.bundledUpgradeGuidance;
  if (security?.bundledAdvisoryGroups?.length) {
    const byId = new Map(
      report.bundled?.vulnerabilities.map((row) => [row.osvId, row]),
    );
    payload.bundledAdvisoryGroups = security.bundledAdvisoryGroups.map(
      (group) => {
        if (compactJson) return compactBundledGroup(group);
        const { componentAdvisories, ...projected } = group;
        const advisories = componentAdvisories.map(
          ({ advisoryId, ...severity }) => ({
            ...buildBundledAdvisory(group, advisoryId, byId.get(advisoryId)),
            ...severity,
          }),
        );
        return { ...projected, advisories };
      },
    );
  }
  if (!compactJson && report.bundled?.sourceDetails !== undefined)
    payload.bundledSourceDetails = report.bundled.sourceDetails;
  if (report.paginationComplete === false) payload.paginationComplete = false;
  if (report.related && (!compactJson || report.related.totalCount > 0))
    payload.related = {
      totalCount: report.related.totalCount,
      advisories: report.related.vulnerabilities.map((row) =>
        buildAdvisory(row, compactJson),
      ),
      ...(!compactJson && report.related.sourceDetails
        ? { sourceDetails: report.related.sourceDetails }
        : {}),
    };
  if (!compactJson && pkg.registryRepository)
    payload.registryRepository = pkg.registryRepository;

  const requestedEcho = deriveRequestedVersion(
    options.requestedVersion,
    pkg.version,
  );
  if (requestedEcho !== undefined) {
    payload.requestedVersion = requestedEcho;
  }

  if (options.filter !== undefined) {
    payload.filter = options.filter;
    if (options.filter.minSeverity && total === 0) {
      // Older responses describe only visible matches. A filtered zero cannot establish safety.
      if (payload.summary.assessmentStatus === "NON_AFFECTING")
        delete payload.summary.assessmentStatus;
      if (payload.summary.assessmentStatus === "AFFECTED")
        payload.summary.affected = true;
      else if (payload.summary.affected === false)
        delete payload.summary.affected;
    }
  }

  const sortedAdvisories = sortAdvisories(
    advisories.map((advisory) => buildAdvisory(advisory, compactJson)),
  );
  if (sortedAdvisories.length > 0) {
    payload.advisories = sortedAdvisories;
  }

  const upgradePaths = security?.upgradePaths;
  if (upgradePaths && upgradePaths.length > 0) {
    // The backend orders them; the details list the same versions in that order.
    payload.upgradePaths = upgradePaths;
    if (security.upgradePathDetails)
      payload.upgradePathDetails = security.upgradePathDetails;
    payload.upgradePathsStatus = "candidates_only";
  }

  if (report.transitive !== undefined) {
    payload.transitive = buildTransitiveAudit(report.transitive);
  }

  return payload;
}

function compareString(left: string, right: string): number {
  return left < right ? -1 : Number(left > right);
}

function compactBundledGroup(
  group: BundledAdvisoryGroup,
): CompactBundledAdvisoryGroup {
  const {
    upstreamCommit,
    componentAdvisories,
    componentSeveritySummary,
    ...identity
  } = group;
  if (!componentSeveritySummary)
    throw new Error("Compact JSON requires a component severity summary.");
  const buckets = new Map<string, BundledScoreGroup>();
  for (const row of componentAdvisories) {
    if (row.severityBand === undefined || row.severityType === undefined)
      throw new Error(
        "Compact JSON requires complete component severity fields.",
      );
    const band = row.severityBand.toLowerCase();
    const score = row.severityScore;
    const scoreType = row.severityType;
    const key = JSON.stringify([band, score, scoreType]);
    const existing = buckets.get(key);
    if (existing) existing.advisoryIds.push(row.advisoryId);
    else
      buckets.set(key, {
        band,
        score,
        scoreType,
        advisoryIds: [row.advisoryId],
      });
  }
  const scores = [...buckets.values()].sort(
    (left, right) =>
      (right.score ?? -Infinity) - (left.score ?? -Infinity) ||
      compareString(left.band, right.band) ||
      compareString(left.scoreType ?? "", right.scoreType ?? ""),
  );
  for (const score of scores) score.advisoryIds.sort(compareString);
  return {
    ...identity,
    ...(upstreamCommit === null ? {} : { upstreamCommit }),
    componentSeverity: {
      highestScore: componentSeveritySummary.highestScore,
      scores,
    },
  };
}

// --------------------------------------------------------------------
// Summary
// --------------------------------------------------------------------

/** An explicit fix for the inspected release explains an exclusion without parsing ranges. */
function compactExample(
  sample: ExcludedAdvisory[],
  version: string | null,
): ExcludedAdvisory {
  const fixed = version
    ? sample.find((row) => row.fixedIn?.includes(version))
    : undefined;
  const row =
    fixed ??
    sample.find(
      (row) => row.id && primaryPublication(row.id, row.advisoryPublications),
    ) ??
    sample[0]!;
  return {
    id: row.id,
    ...citation(row.id, row.advisoryPublications),
    ...(fixed && version ? { matchingFix: version } : {}),
  };
}

function citation(
  id: string,
  publications?: AdvisoryPublication[],
): Pick<LeanAdvisory, "advisoryUrl" | "sourcePublisher" | "sourceId"> {
  const source = primaryPublication(id, publications);
  return source
    ? {
        advisoryUrl: source.url,
        sourcePublisher: source.sourcePublisher,
        ...(source.originalId !== id ? { sourceId: source.originalId } : {}),
      }
    : { advisoryUrl: advisoryRecordUrl(id) };
}

function buildSummary(
  total: number,
  security: VulnerabilityReport["security"],
  advisories: readonly VulnerabilityDetail[],
  compact: boolean,
  version: string | null,
): LeanVulnerabilitySummary {
  const summary: LeanVulnerabilitySummary = { scope: "direct_package", total };
  if (security) {
    summary.affectedVulnerabilityCount = security.affectedVulnerabilityCount;
    if (security.regularAffectedVulnerabilityCount !== undefined)
      summary.regularAffectedVulnerabilityCount =
        security.regularAffectedVulnerabilityCount;
    summary.nonAffectingVulnerabilityCount =
      security.nonAffectingVulnerabilityCount;
    if (security.nonAffectingDisagreementCount !== undefined)
      summary.nonAffectingDisagreementCount =
        security.nonAffectingDisagreementCount;
    summary.allVulnerabilityCount = security.allVulnerabilityCount;
    summary.unknownVulnerabilityCount = security.unknownVulnerabilityCount;
    if (security.undecidedOutsideComponentsCount !== undefined)
      summary.undecidedOutsideComponentsCount =
        security.undecidedOutsideComponentsCount;
    summary.assessmentStatus = security.assessmentStatus;
    summary.assessmentComplete = security.assessmentComplete;
    if (security.corpusChecks?.length)
      summary.corpusChecks = corpusEvidence(security.corpusChecks, compact);
    if (!compact || security.assessmentReasons?.length)
      summary.assessmentReasons = security.assessmentReasons;
    if (security.coverageGaps?.length)
      summary.coverageGaps = security.coverageGaps;
    if (security.componentCoverage?.length)
      summary.componentCoverage = security.componentCoverage;
    if (security.coverageNextSteps?.length)
      summary.coverageNextSteps = security.coverageNextSteps;
    if (security.coverageGapCounts?.length)
      summary.coverageGapCounts = security.coverageGapCounts;
  }

  if (typeof security?.currentVersionAffected === "boolean") {
    summary.affected = security.currentVersionAffected;
  }

  if (total === 0) {
    if (!security?.corpusChecks?.length) {
      summary.sourceCoverage = "unknown";
      summary.feedFreshness = "unknown";
    }
    if (security?.latestAdvisoryModifiedAt)
      summary.latestAdvisoryModifiedAt = security.latestAdvisoryModifiedAt;
    const sample = security?.nonAffectingExamples;
    if (sample?.length) {
      const publishers = new Set(
        sample.flatMap(
          (row) =>
            row.advisoryPublications
              ?.filter((p) => p.advisoryId === row.id)
              .map((p) => p.sourcePublisher) ?? [],
        ),
      );
      if (publishers.size) summary.samplePublishers = [...publishers];
      summary.nonAffectingExamples = compact
        ? [compactExample(sample, version)]
        : sample;
    }
  }
  if (advisories.length === 0) return summary;

  const bySeverity = computeBySeverity(advisories);
  const anyCounted = Object.values(bySeverity).some((n) => n > 0);
  if (anyCounted) {
    const trimmed: Partial<Record<VulnBucket, number>> = {};
    // Preserve insertion order so JSON output is deterministic and
    // matches the terminal breakdown line order.
    for (const key of BUCKET_ORDER) {
      const n = bySeverity[key];
      if (n > 0) trimmed[key] = n;
    }
    summary.bySeverity = trimmed;
  }

  return summary;
}

function buildTransitiveAudit(
  audit: NonNullable<VulnerabilityReport["transitive"]>,
): LeanTransitiveVulnerabilityAudit {
  const packages = audit.packages
    .map((pkg) => ({
      registry: lowerRegistry(pkg.registry),
      name: pkg.name,
      occurrenceCount: pkg.occurrenceCount,
      ...(audit.advisoryScope !== "ALL" &&
      audit.advisoryScope !== "AFFECTED" &&
      pkg.affectedCount > 0
        ? { affectedCount: pkg.affectedCount }
        : {}),
      ...(audit.advisoryScope !== "ALL" &&
      audit.advisoryScope !== "NON_AFFECTING" &&
      pkg.nonAffectingCount > 0
        ? { nonAffectingCount: pkg.nonAffectingCount }
        : {}),
      ...(audit.advisoryScope !== "ALL" &&
      audit.advisoryScope !== "UNKNOWN" &&
      pkg.unknownCount > 0
        ? { unknownCount: pkg.unknownCount }
        : {}),
      occurrences: pkg.occurrences
        .map(buildTransitiveOccurrence)
        .sort(compareTransitiveOccurrences),
    }))
    .sort(compareTransitivePackages);

  const occurrences = packages.flatMap((pkg) => pkg.occurrences);
  const bySeverity = computeTransitiveBySeverity(occurrences);
  const hasCountedSeverity = Object.values(bySeverity).some(
    (count) => count > 0,
  );

  return {
    scope: "resolved_dependencies",
    advisoryScope: toAdvisoryScopeLabel(audit.advisoryScope),
    withdrawnAdvisoriesIncluded: false,
    summary: {
      totalPackagesAnalyzed: audit.totalPackagesAnalyzed,
      packageCount: audit.packageCount,
      occurrenceCount: audit.occurrenceCount,
      affectedCount: audit.affectedCount,
      nonAffectingCount: audit.nonAffectingCount,
      unknownCount: audit.unknownCount,
      totalCount: audit.totalCount,
      ...(hasCountedSeverity
        ? { bySeverity: trimSeverityBuckets(bySeverity) }
        : {}),
    },
    ...(audit.calculatedAt !== undefined
      ? { calculatedAt: audit.calculatedAt }
      : {}),
    packages,
  };
}

function buildTransitiveOccurrence(
  occurrence: TransitiveDependencyVulnerability,
): LeanTransitiveVulnerabilityOccurrence {
  const advisory = occurrence.advisory;
  const publishedAt = toIsoDate(advisory.publishedAt);
  const modifiedAt = toIsoDate(advisory.modifiedAt);
  const lean: LeanTransitiveVulnerabilityOccurrence = {
    resolvedVersion: occurrence.version,
    affectsResolvedVersion: occurrence.affectsResolvedVersion,
    matchedAffectedVersionRanges:
      occurrence.matchedAffectedVersionRanges.slice(),
    fixVersionsAboveResolved: occurrence.fixVersionsAboveResolved.slice(),
  };

  if (
    !isAssessmentStatusImplied(
      occurrence.assessmentStatus,
      occurrence.affectsResolvedVersion,
    )
  )
    lean.assessmentStatus = occurrence.assessmentStatus;
  if (occurrence.assessmentReasons?.length)
    lean.assessmentReasons = occurrence.assessmentReasons.slice();

  if (advisory.osvId) lean.id = advisory.osvId;
  if (advisory.advisoryPublications?.length)
    lean.advisoryPublications = advisory.advisoryPublications;
  if (advisory.aliases && advisory.aliases.length > 0) {
    lean.aliases = advisory.aliases.slice();
  }
  if (advisory.summary && !isPlaceholderSummary(advisory.summary)) {
    lean.summary = advisory.summary;
  }
  if (
    typeof advisory.severityScore === "number" &&
    advisory.severityScore > 0
  ) {
    lean.severity = advisory.severityScore;
    const severityLabel = vulnSeverityLabel(advisory.severityScore);
    if (severityLabel !== undefined) lean.severityLabel = severityLabel;
  }
  if (
    advisory.affectedVersionRanges &&
    advisory.affectedVersionRanges.length > 0
  ) {
    lean.affectedRanges = advisory.affectedVersionRanges.slice();
  }
  if (advisory.fixedInVersions && advisory.fixedInVersions.length > 0) {
    lean.fixedIn = advisory.fixedInVersions.slice();
  }
  if (occurrence.nearestFixedVersion) {
    lean.nearestFixedVersion = occurrence.nearestFixedVersion;
  }
  if (publishedAt) lean.publishedAt = publishedAt;
  if (modifiedAt && modifiedAt !== publishedAt) lean.modifiedAt = modifiedAt;
  if (advisory.isMalicious === true) lean.isMalicious = true;

  return lean;
}

function toAdvisoryScopeLabel(
  scope: NonNullable<VulnerabilityReport["transitive"]>["advisoryScope"],
): AdvisoryScopeLabel {
  if (scope === "NON_AFFECTING") return "non_affecting";
  if (scope === "UNKNOWN") return "unknown";
  return scope === "ALL" ? "all" : "affected";
}

function computeTransitiveBySeverity(
  occurrences: readonly LeanTransitiveVulnerabilityOccurrence[],
): Record<VulnBucket, number> {
  const histogram: Record<VulnBucket, number> = {
    malware: 0,
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    unrated: 0,
  };
  for (const occurrence of occurrences) {
    if (occurrence.isMalicious === true) {
      histogram.malware += 1;
      continue;
    }
    if (occurrence.severityLabel !== undefined) {
      histogram[occurrence.severityLabel] += 1;
    } else {
      histogram.unrated += 1;
    }
  }
  return histogram;
}

function trimSeverityBuckets(
  histogram: Record<VulnBucket, number>,
): Partial<Record<VulnBucket, number>> {
  const trimmed: Partial<Record<VulnBucket, number>> = {};
  for (const key of BUCKET_ORDER) {
    if (histogram[key] > 0) trimmed[key] = histogram[key];
  }
  return trimmed;
}

function compareTransitivePackages(
  a: Pick<LeanTransitiveVulnerablePackage, "registry" | "name">,
  b: Pick<LeanTransitiveVulnerablePackage, "registry" | "name">,
): number {
  const registry = compareStrings(a.registry, b.registry);
  return registry !== 0 ? registry : compareStrings(a.name, b.name);
}

function compareTransitiveOccurrences(
  a: LeanTransitiveVulnerabilityOccurrence,
  b: LeanTransitiveVulnerabilityOccurrence,
): number {
  const risk = transitiveRiskRank(b) - transitiveRiskRank(a);
  if (risk !== 0) return risk;
  const version = compareStrings(a.resolvedVersion, b.resolvedVersion);
  if (version !== 0) return version;
  const identity = compareStrings(
    transitiveAdvisoryIdentity(a),
    transitiveAdvisoryIdentity(b),
  );
  if (identity !== 0) return identity;
  const aliases = compareStrings(
    (a.aliases ?? []).join("\u0000"),
    (b.aliases ?? []).join("\u0000"),
  );
  if (aliases !== 0) return aliases;
  return compareStrings(JSON.stringify(a), JSON.stringify(b));
}

function transitiveAdvisoryIdentity(
  occurrence: LeanTransitiveVulnerabilityOccurrence,
): string {
  return occurrence.id ?? occurrence.aliases?.[0] ?? occurrence.summary ?? "";
}

function transitiveRiskRank(
  occurrence: LeanTransitiveVulnerabilityOccurrence,
): number {
  const severityRank = occurrence.severityLabel
    ? SEVERITY_RANK[occurrence.severityLabel]
    : 0;
  return (occurrence.isMalicious === true ? 100 : 0) + severityRank;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Partitioning histogram: every advisory lands in exactly one bucket.
 * Malicious advisories count under `malware`; non-malicious advisories
 * with a positive CVSS score count under their band; non-malicious
 * advisories with no score count under `unrated`.
 */
export function computeBySeverity(
  advisories: readonly Pick<
    VulnerabilityDetail,
    "isMalicious" | "severityScore"
  >[],
): Record<VulnBucket, number> {
  const histogram: Record<VulnBucket, number> = {
    malware: 0,
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    unrated: 0,
  };
  for (const advisory of advisories) {
    if (advisory.isMalicious === true) {
      histogram.malware += 1;
      continue;
    }
    const label = vulnSeverityLabel(advisory.severityScore);
    if (label !== undefined) {
      histogram[label] += 1;
    } else {
      histogram.unrated += 1;
    }
  }
  return histogram;
}

const BUCKET_ORDER: readonly VulnBucket[] = [
  "malware",
  "critical",
  "high",
  "medium",
  "low",
  "unrated",
];

// --------------------------------------------------------------------
// Advisory shaping
// --------------------------------------------------------------------

function buildAdvisory(
  advisory: VulnerabilityDetail,
  compact = false,
): LeanAdvisory {
  // Full JSON is lossless; only compact JSON trims the analysis.
  const analysis = compact
    ? normaliseFindingAnalysis(advisory.analysis)
    : (advisory.analysis ?? undefined);
  const lean: LeanAdvisory = {
    ...(analysis && { analysis }),
    ...(advisory.analysisError && { analysisError: advisory.analysisError }),
  };
  if (
    advisory.relationship !== "RELATED" &&
    (advisory.assessmentStatus === "AFFECTED" ||
      (advisory.assessmentStatus === undefined &&
        advisory.affectsInspectedVersion === true))
  ) {
    lean.fixEvidence = advisory.fixedInVersions?.length
      ? "source_reported"
      : "not_reported";
  }
  if (!compact) {
    if (advisory.advisoryPublications?.length)
      lean.advisoryPublications = advisory.advisoryPublications;
    if (advisory.relationship) lean.relationship = advisory.relationship;
    if (advisory.assessmentComplete !== undefined)
      lean.assessmentComplete = advisory.assessmentComplete;
    if (advisory.evidence) lean.evidence = advisory.evidence;
    if (advisory.relationship === "RELATED" && advisory.verifiedSourceFix)
      lean.verifiedSourceFix = advisory.verifiedSourceFix;
  }
  if (compact && advisory.relationship === "RELATED") {
    lean.relationship = advisory.relationship;
    if (advisory.verifiedSourceFix)
      lean.verifiedSourceFix = { version: advisory.verifiedSourceFix.version };
  }
  if (advisory.osvId) {
    lean.id = advisory.osvId;
    if (compact)
      Object.assign(
        lean,
        citation(advisory.osvId, advisory.advisoryPublications),
      );
  }
  if (advisory.aliases && advisory.aliases.length > 0) {
    lean.aliases = advisory.aliases.slice();
  }
  if (advisory.summary && !isPlaceholderSummary(advisory.summary)) {
    lean.summary = advisory.summary;
  }

  if (
    typeof advisory.severityScore === "number" &&
    advisory.severityScore > 0
  ) {
    lean.severity = advisory.severityScore;
    const label = vulnSeverityLabel(advisory.severityScore);
    if (label !== undefined) lean.severityLabel = label;
  }

  if (
    advisory.affectedVersionRanges &&
    advisory.affectedVersionRanges.length > 0
  ) {
    lean.affectedRanges = advisory.affectedVersionRanges.slice();
  }
  if (typeof advisory.affectedVersionRangesCount === "number") {
    lean.affectedVersionRangesCount = advisory.affectedVersionRangesCount;
  }
  if (advisory.affectedVersionRangesTruncated === true) {
    lean.affectedVersionRangesTruncated = true;
  }
  if (
    !isAssessmentStatusImplied(
      advisory.assessmentStatus,
      advisory.affectsInspectedVersion,
    )
  )
    lean.assessmentStatus = advisory.assessmentStatus;
  if (advisory.assessmentReasons?.length)
    lean.assessmentReasons = advisory.assessmentReasons.slice();
  if (typeof advisory.affectsInspectedVersion === "boolean") {
    lean.affectsInspectedVersion = advisory.affectsInspectedVersion;
  }
  if (
    advisory.matchedAffectedVersionRanges &&
    advisory.matchedAffectedVersionRanges.length > 0
  ) {
    lean.matchedAffectedVersionRanges =
      advisory.matchedAffectedVersionRanges.slice();
  }
  if (advisory.duplicateIds && advisory.duplicateIds.length > 0) {
    lean.duplicateIds = advisory.duplicateIds.slice();
  }
  if (advisory.fixedInVersions && advisory.fixedInVersions.length > 0) {
    lean.fixedIn = advisory.fixedInVersions.slice();
  }

  const publishedAt = toIsoDate(advisory.publishedAt);
  if (publishedAt) lean.publishedAt = publishedAt;

  const modifiedAt = toIsoDate(advisory.modifiedAt);
  if (modifiedAt && modifiedAt !== publishedAt) {
    lean.modifiedAt = modifiedAt;
  }

  const withdrawnAt = toIsoDate(advisory.withdrawnAt);
  if (withdrawnAt) lean.withdrawnAt = withdrawnAt;

  if (advisory.isMalicious === true) {
    lean.isMalicious = true;
  }

  if (compact) {
    if (
      !lean.affectedVersionRangesTruncated &&
      lean.affectedVersionRangesCount === (lean.affectedRanges?.length ?? 0)
    )
      delete lean.affectedVersionRangesCount;
    if (lean.duplicateIds?.every((id) => lean.aliases?.includes(id)))
      delete lean.duplicateIds;
    if (
      lean.fixEvidence &&
      lean.matchedAffectedVersionRanges?.length &&
      !lean.affectedVersionRangesTruncated
    )
      delete lean.affectedRanges;
  }
  return lean;
}

export function advisoryRecordUrl(id: string): string {
  const encoded = encodeURIComponent(id);
  if (id.startsWith("CVE-"))
    return `https://www.cve.org/CVERecord?id=${encoded}`;
  if (id.startsWith("GHSA-")) return `https://github.com/advisories/${encoded}`;
  return `https://osv.dev/vulnerability/${encoded}`;
}

/** Project the public matches for this group. Its archive and component identity apply to every match. */
function buildBundledAdvisory(
  group: BundledAdvisoryGroup,
  id: string,
  advisory: VulnerabilityDetail | undefined,
): LeanBundledAdvisory {
  if (!advisory) return { id };
  const {
    aliases,
    summary,
    advisoryPublications,
    analysis,
    analysisError,
    publishedAt,
    modifiedAt,
    withdrawnAt,
  } = buildAdvisory(advisory);
  const matches: LeanBundledAdvisoryMatch[] = [];
  for (const evidence of advisory.evidence ?? []) {
    const artifact = evidence.bundledArtifact;
    if (
      evidence.kind !== "BUNDLED_COMPONENT" ||
      !artifact ||
      artifact.platform !== group.platform ||
      artifact.component !== group.component ||
      artifact.path !== group.artifactPath ||
      artifact.artifactDigest !== group.artifactDigest ||
      artifact.matchBasis !== group.matchBasis ||
      artifact.uncertaintyFlags.length !== group.uncertaintyFlags.length ||
      !artifact.uncertaintyFlags.every(
        (flag, index) => flag === group.uncertaintyFlags[index],
      )
    )
      continue;
    const members = artifact.members
      .filter(
        (member) =>
          (!group.memberPaths || group.memberPaths.includes(member.path)) &&
          member.version === group.componentVersion &&
          member.upstreamCommit === group.upstreamCommit,
      )
      .map(({ path, symbols }) => ({ path, symbols }));
    if (!members.length) continue;
    matches.push({
      ...(evidence.sourceId !== id && { sourceId: evidence.sourceId }),
      ...(evidence.sourcePublisher && {
        sourcePublisher: evidence.sourcePublisher,
      }),
      members,
      ...(artifact.replacement && { replacement: artifact.replacement }),
    });
  }
  return {
    id,
    ...(advisory.assessmentComplete === false && {
      assessmentComplete: false as const,
    }),
    ...(analysis && { analysis }),
    ...(analysisError && { analysisError }),
    aliases,
    summary,
    advisoryPublications,
    publishedAt,
    modifiedAt,
    withdrawnAt,
    ...(matches.length && { matches }),
  };
}

// --------------------------------------------------------------------
// Sort
// --------------------------------------------------------------------

const SEVERITY_RANK: Readonly<Record<VulnSeverityLabel, number>> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

function sortAdvisories(advisories: LeanAdvisory[]): LeanAdvisory[] {
  return advisories.slice().sort(compareAdvisories);
}

/** JSON order. Text sorts by score instead of date; see `compareForText`. */
function compareAdvisories(a: LeanAdvisory, b: LeanAdvisory): number {
  // 1. Active advisories come before withdrawn.
  const aWithdrawn = a.withdrawnAt !== undefined;
  const bWithdrawn = b.withdrawnAt !== undefined;
  if (aWithdrawn !== bWithdrawn) return aWithdrawn ? 1 : -1;

  // 2. Malicious advisories float to the top of their bucket.
  const aMalware = a.isMalicious === true;
  const bMalware = b.isMalicious === true;
  if (aMalware !== bMalware) return aMalware ? -1 : 1;

  // 3. Severity descending.
  const aRank = a.severityLabel ? SEVERITY_RANK[a.severityLabel] : 0;
  const bRank = b.severityLabel ? SEVERITY_RANK[b.severityLabel] : 0;
  if (aRank !== bRank) return bRank - aRank;

  // 4. publishedAt descending (most recent first).
  const aDate = a.publishedAt ?? "";
  const bDate = b.publishedAt ?? "";
  if (aDate !== bDate) return aDate < bDate ? 1 : -1;

  // 5. Final deterministic tiebreaker: osvId ascending.
  return compareString(a.id ?? "", b.id ?? "");
}

/**
 * Text order of reports and batches: the most severe first, by band and then
 * score, with the ID as tiebreaker. Batches select no publication date.
 */
function compareForText(a: LeanAdvisory, b: LeanAdvisory): number {
  const rank = (row: LeanAdvisory): number[] => [
    row.withdrawnAt === undefined ? 1 : 0,
    row.isMalicious ? 1 : 0,
    row.severityLabel ? SEVERITY_RANK[row.severityLabel] : 0,
    row.severity ?? 0,
  ];
  const [left, right] = [rank(a), rank(b)];
  for (const [index, value] of left.entries()) {
    const difference = (right[index] ?? 0) - value;
    if (difference) return difference;
  }
  return compareString(a.id ?? "", b.id ?? "");
}

// --------------------------------------------------------------------
// Version-echo derivation
// --------------------------------------------------------------------

function deriveRequestedVersion(
  requested: string | undefined,
  resolved: string | null,
): string | undefined {
  if (requested === undefined) return undefined;
  const trimmed = requested.trim();
  if (trimmed.length === 0) return undefined;
  // The request builder already canonicalized registry-specific syntax.
  // Any remaining divergence from the backend-resolved version is a real
  // signal the caller should see.
  if (trimmed === resolved) return undefined;
  return trimmed;
}

// --------------------------------------------------------------------
// Registry lowering
// --------------------------------------------------------------------

function lowerRegistry(value: string | undefined): string {
  if (!value) return "";
  const upper = value.toUpperCase();
  try {
    // biome-ignore lint/suspicious/noExplicitAny: boundary guard
    return toPkgseerRegistryLowercase(upper as any);
  } catch {
    return value.toLowerCase();
  }
}

// --------------------------------------------------------------------
// Shared terminal/text formatter used by both CLI and MCP.
// --------------------------------------------------------------------

export type VulnerabilitiesTextSurface = "cli" | "mcp";

export interface FormatVulnerabilitiesTerminalOptions {
  verbose?: boolean;
  useColors?: boolean;
  requestedVersion?: string;
  filter?: PackageVulnerabilitiesFilterEcho;
  surface?: VulnerabilitiesTextSurface;
  /**
   * Terminal width in columns. Used to decide how many
   * affected-version ranges to show before collapsing into a
   * `(+N more)` hint. Defaults to a conservative 80 when the caller
   * doesn't know (tests, piped output).
   */
  terminalWidth?: number;
  /** IDs in the possibly affected section of default text; `POSSIBLY_AFFECTED_IDS` if unset. */
  possiblyAffectedIds?: IdListing;
}

export function formatPackageVulnerabilitiesTerminal(
  report: VulnerabilityReport,
  options: FormatVulnerabilitiesTerminalOptions = {},
): string {
  const payload = buildPackageVulnerabilitiesSuccessPayload(report, {
    requestedVersion: options.requestedVersion,
    filter: options.filter,
  });
  payload.advisories?.sort(compareForText);
  payload.related?.advisories.sort(compareForText);
  const useColors = options.useColors ?? false;
  const verbose = options.verbose ?? false;
  const surface = options.surface ?? "cli";

  const width = normaliseTerminalWidth(options.terminalWidth);
  const lifecycleNotice = formatVulnerabilityLifecycle(
    report.lifecycle,
    payload.lifecycle,
    payload.version ?? undefined,
    width,
    verbose,
    surface,
  );
  const publicationLinks = new AdvisoryPublicationLinks();
  const rangeLimit = resolveAffectedRangesLimit(options.terminalWidth);
  const releaseCheck =
    !!options.requestedVersion &&
    !verbose &&
    !payload.filter &&
    !payload.transitive &&
    !payload.sourceDetails;
  const scope = payload.filter?.advisoryScope;
  const shownGroups =
    isNonAffectingScope(scope) || scope === "unknown"
      ? []
      : (payload.bundledAdvisoryGroups ?? []).filter(
          (group): group is LeanBundledAdvisoryGroup => "advisories" in group,
        );
  // Verbose receipts give origin details the report does not list elsewhere,
  // once; groups, component rows and gaps list their own.
  const originDetails = verbose
    ? detailedOrigins([
        ...shownGroups,
        ...(payload.summary.componentCoverage ?? []),
        ...undecidedCoverageGaps(payload.summary.coverageGaps ?? []),
      ])
    : undefined;
  const componentRows = payload.summary.componentCoverage ?? [];
  const directRows = payload.advisories ?? [];
  const gaps = undecidedCoverageGaps(payload.summary.coverageGaps ?? []);
  const split = splitReportChecks(gaps);
  const { reportChecks } = split;
  // An undecided advisory in the list takes its reason from its gap.
  const direct = placeListedChecks(
    split.advisoryGaps,
    (payload.advisories ?? []).map((row) =>
      row.assessmentStatus === "UNKNOWN" ? advisoryNames(row) : [],
    ),
    verbose,
  );
  // That list has no heading for a reason that several share.
  const directChecks = direct.shared.length ? undefined : direct;
  const affectedGroups = (payload.bundledAdvisoryGroups ?? []).filter(
    (group): group is LeanBundledAdvisoryGroup => "advisories" in group,
  );
  const outsideIds = new Set(
    compactCoverageIds(split.advisoryGaps, componentRows),
  );
  // An undecided finding can be only about bundled components, which the list
  // then has a heading for. One with a check outside them stays the package's own.
  const bundledNotes = (payload.advisories ?? []).map((row) => {
    const names = advisoryNames(row);
    return row.assessmentStatus === "UNKNOWN" &&
      !names.some((id) => outsideIds.has(id))
      ? undecidedComponentsHeading(names, componentRows)
      : undefined;
  });
  const relatedRows = payload.related?.advisories ?? [];
  const repositoryEvidence = verbose
    ? sharedEvidenceContext([...(payload.advisories ?? []), ...relatedRows])
    : undefined;
  const directBlock = payload.advisories?.length
    ? formatAdvisoryList(
        payload.advisories.map((row, index) => ({
          ...row,
          check: directChecks?.reasons[index],
          heading: bundledNotes[index],
        })),
        verbose,
        useColors,
        rangeLimit,
        surface,
        options.terminalWidth,
        publicationLinks,
        repositoryEvidence,
        releaseCheck,
        originDetails,
      )
    : undefined;
  const related = placeListedChecks(
    directChecks?.rest ?? split.advisoryGaps,
    relatedRows.map(advisoryNames),
    verbose,
  );
  const advisoryGaps = related.rest;
  const listedChecks =
    related.shared.length > 0 ||
    [...related.reasons, ...(directChecks?.reasons ?? [])].some(Boolean);
  const checks = placeComponentChecks(
    reportChecks,
    componentRows,
    shownGroups,
    verbose,
  );
  const evidence = verboseReportCall(payload, surface);
  const bundledIds = affectedGroups.flatMap(
    (group) => group.advisories?.map(({ id }) => id) ?? [],
  );
  const confirmed = payload.summary.total > 0;
  const affectedRows = affectedPackageRows(payload);
  // A severity filter also leaves out affected bundled advisories, and a list
  // that changed while it was read can lack some.
  const allAffectedKnown =
    affectedRows.length === affectedPackageCount(payload) &&
    !payload.filter?.minSeverity &&
    payload.paginationComplete !== false;
  const possibleIds = possiblyAffectedIds(componentRows);
  const possible = possibleIds.length;
  const severityFiltered = !!payload.filter?.minSeverity;
  const listing = possiblyAffectedListing(verbose, options.possiblyAffectedIds);
  const confirmedIds = [...bundledIds, ...affectedRows.flatMap(advisoryNames)];
  // With nothing confirmed the statement opens the report and counts these.
  const listedNames = confirmed
    ? directRows.flatMap((row) =>
        row.assessmentStatus === "UNKNOWN" ? advisoryNames(row) : [],
      )
    : [];
  const rowIds = new Set(componentRows.flatMap(rowAdvisoryIds));
  const listedBundled = listedNames.some((id) => rowIds.has(id));
  const statement = undecidedStatement(componentRows, {
    confirmed: confirmedIds,
    unknownConfirmed: !allAffectedKnown,
    // With nothing confirmed the statement is in the opening, above the list.
    listed: [
      ...possibleIds,
      ...listedNames,
      ...(verbose || !confirmed
        ? []
        : compactCoverageIds(advisoryGaps, componentRows)),
    ],
    groups: affectedGroups,
    verbose,
  });
  const undecidedText = undecidedStatementLines(
    statement,
    evidence,
    advisoryGaps.filter((gap) => replacedByComponentRow(gap, componentRows)),
    surface,
    possiblyAffectedListed(possible, listing) ??
      (listedBundled ? "all" : undefined),
  );
  const undecidedTotals: UndecidedTotals = {
    outsideListed: outsideIds.size,
    listed: directRows.filter((row) => row.assessmentStatus === "UNKNOWN")
      .length,
    listedBundled: bundledNotes.filter(Boolean).length,
  };
  // Without a statement the call is only about the possibly affected ones.
  const possibleCommand =
    possible && confirmed && !verbose && !undecidedText.sentence
      ? undecidedText.command
      : undefined;
  const upgrade = packageUpgrades(
    payload,
    affectedGroups,
    // The package's own count can be zero while a component is affected.
    affectedPackageCount(payload) > 0,
  );
  const wrapCoverage = (lines: string[]): string =>
    lines
      .flatMap((line) =>
        wrapCoverageLines(line, (part, hang) =>
          wrapTerminalProse(part, width, hang),
        ),
      )
      .join("\n");
  const bundledBlock = formatBundledGroups(
    payload,
    shownGroups,
    checks.affected,
    advisoryGaps,
    upgrade,
    verbose,
    width,
    publicationLinks,
    surface,
  );
  const possibleBlock = wrapCoverage(
    possiblyAffectedLines(componentRows, {
      groups: affectedGroups,
      confirmed: confirmedIds,
      severityFiltered,
      listing,
      above: bundledBlock,
      command: possibleCommand,
    }),
  );
  const hasRelatedRows = Boolean(payload.related?.advisories.length);
  const dependencyId = payload.transitive
    ? flattenTransitiveRows(payload.transitive).find((row) => row.occurrence.id)
        ?.occurrence.id
    : undefined;
  const sourceBlock =
    payload.sourceDetails !== undefined
      ? formatPackageSourceDetails(sourceReportDisplay(report, payload), width)
      : undefined;
  const detailsHint =
    payload.sourceDetails === undefined &&
    report.related?.sourceDetails === undefined &&
    (payload.advisories?.length || hasRelatedRows)
      ? `Use ${surface === "mcp" ? "details=true" : "--details"} for full advisory texts.`
      : undefined;
  const dependencySourceHint =
    (payload.transitive?.summary.occurrenceCount ?? 0) > 0 &&
    (payload.sourceDetails !== undefined || !payload.advisories?.length)
      ? wrapTerminalProse(
          surface === "mcp"
            ? `${payload.sourceDetails?.length ? "Source results cover selected direct advisories. " : ""}For dependency advisory reports, call pkg_vulns on the dependency registry:name@resolvedVersion with details=true.`
            : `${payload.sourceDetails?.length ? "Source results cover selected direct advisories. " : ""}${dependencyId ? `Full dependency advisory report: ${advisoryReportCommand(dependencyId)}` : ""}`,
          width,
        ).join("\n")
      : undefined;
  const relatedBlock = relatedRows.length
    ? [
        ...relatedAdvisoryLines(relatedRows, related, {
          verbose,
          useColors,
          surface,
          terminalWidth: options.terminalWidth,
          links: publicationLinks,
          evidence: repositoryEvidence,
        }),
        ...(report.related?.sourceDetails
          ? [
              formatPackageSourceDetails(
                report.related.sourceDetails.map((entry) => ({
                  ...entry,
                  unlinked: false,
                  assessmentLabel: "Related; package applicability unproved",
                })),
                width,
              ),
            ]
          : []),
      ].join("\n")
    : undefined;
  const notices: string[] = [];
  // Every finding is listed, so a disputed one carries its own notice.
  const notice = reviewedFixNotice(payload.summary.assessmentReasons);
  if (
    notice &&
    !directRows.some((row) => reviewedFixNotice(row.assessmentReasons))
  ) {
    const flags: string[] = [];
    if (payload.filter?.minSeverity)
      flags.push(surface === "cli" ? "--severity" : "min_severity");
    if (isNonAffectingScope(scope) || scope === "unknown")
      flags.push(surface === "cli" ? "--scope" : "advisory_scope");
    notices.push(
      flags.length
        ? `Your filter hides a disputed advisory. ${notice} Omit ${flags.join(" and ")} to see it.`
        : notice,
    );
  }
  const reasons = assessmentExplanations(
    releaseReasons(
      payload.summary.assessmentReasons,
      split.advisoryGaps,
    ).filter(
      (reason) =>
        payload.summary.assessmentStatus !== "UNSUPPORTED" ||
        reason !== "UNSUPPORTED_NATIVE_CORPUS",
    ),
    [...gaps, ...componentRows],
  );
  // Findings lead. What GitHits could not decide follows them, then checks
  // about the release itself.
  const undecidedBlock = [
    wrapCoverage(
      verbose
        ? [
            ...formatComponentCoverage(componentRows, {
              gaps: [...checks.undecided, ...advisoryGaps],
              statement:
                [
                  possiblyAffectedReasons(statement, possible),
                  listedBundled
                    ? "The reasons below include those of the undecided advisories listed above."
                    : undefined,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined,
              groupOrigins: detailedOrigins(
                withRowOrigins(shownGroups, componentRows),
              ),
              gapOrigins: detailedOrigins(gaps),
              groups: shownGroups,
              possibleListed: listing === "all",
            }),
          ]
        : formatCompactCoverage(advisoryGaps, componentRows, surface),
    ),
    verbose
      ? wrapCoverage(
          formatVerboseCoverage(advisoryGaps, componentRows, surface),
        )
      : "",
    // With nothing confirmed the opening holds the statement.
    verbose || !confirmed
      ? ""
      : wrapCoverage(
          [
            undecidedText.sentence,
            possibleCommand ? undefined : undecidedText.command,
          ].flatMap((line) => line ?? []),
        ),
    wrapCoverage(formatReportChecks(checks.rest, verbose)),
  ]
    .filter(Boolean)
    .join("\n\n");
  if (report.paginationComplete === false)
    notices.push(
      "Results changed during pagination; shown findings are incomplete. Run the report again for a complete list.",
    );
  if (payload.summary.assessmentComplete === false) {
    if (reasons.length && (verbose || !gaps.length))
      notices.push(`${reasons.join(". ")}.`);
    // Some line has to say what the missing part of an incomplete result is.
    else if (
      !["UNSUPPORTED", "NOT_ASSESSED"].includes(
        payload.summary.assessmentStatus ?? "",
      ) &&
      !notice &&
      !notices.length &&
      !(
        payload.summary.undecidedOutsideComponentsCount ??
        payload.summary.unknownVulnerabilityCount
      ) &&
      !undecidedTotals.listed &&
      !directRows.some((row) => row.assessmentComplete === false) &&
      !statement &&
      !possible &&
      !undecidedBlock &&
      !listedChecks &&
      !checks.affected.length
    )
      notices.push(`${incompleteAssessment}.`);
  }
  const assessmentNotice = notices
    .flatMap((line) => wrapTerminalProse(line, width))
    .join("\n");
  const explained = !!(
    statement ||
    possible ||
    assessmentNotice ||
    undecidedBlock ||
    listedChecks ||
    checks.affected.length
  );
  const verboseHint =
    !verbose &&
    !undecidedText.command &&
    (undecidedBlock || bundledBlock || listedChecks)
      ? `Use ${surface === "mcp" ? "verbose=true" : "--verbose"} for ${bundledBlock ? "files and evidence" : "complete evidence"}.`
      : undefined;
  const hints = [verboseHint, detailsHint]
    .flatMap((hint) => (hint ? wrapTerminalProse(hint, width) : []))
    .join("\n");
  const corpus = formatCorpusChecks(
    report.security?.corpusChecks,
    width,
    verbose,
    gaps,
  );
  const headerLine = formatHeader(payload, useColors);
  const requestedLine = payload.requestedVersion
    ? dim(
        `(requested ${sanitizeIdentity(payload.requestedVersion)})`,
        useColors,
      )
    : undefined;
  const filterLines = formatFilterLines(payload.filter);
  const filteredZero =
    !!payload.filter?.minSeverity &&
    !!payload.version &&
    payload.summary.affectedVulnerabilityCount === 0 &&
    payload.summary.assessmentStatus !== "UNSUPPORTED" &&
    payload.summary.assessmentStatus !== "NOT_ASSESSED";
  const widen = severityFilterHint(
    surface === "mcp" ? "min_severity" : "--severity",
  );
  const transitiveBlock =
    payload.transitive && report.transitive
      ? formatTransitiveAuditTerminal(payload.transitive, report.transitive, {
          verbose,
          useColors,
          surface,
          terminalWidth: options.terminalWidth,
          includeWithdrawn: payload.filter?.includeWithdrawn === true,
          severityFiltered: !!payload.filter?.minSeverity,
          filterHint: filteredZero ? undefined : widen,
          publicationLinks,
        })
      : undefined;
  const sample = payload.summary.nonAffectingExamples;
  const excluded = verbose
    ? sample?.flatMap((row) => {
        const references = publicationLinks.references(
          row.id,
          row.advisoryPublications,
        );
        const fixes = row.fixedIn?.length
          ? ` | Source-reported fixes: ${row.fixedIn.map(sanitizeIdentity).join(", ")}`
          : "";
        return wrapTerminalProse(
          `  ${sanitizeIdentity(row.id)}${references}${fixes}`,
          width,
          "    ",
        );
      })
    : undefined;
  const publicationsBlock = publicationLinks.format(width).join("\n");

  const upstream = upstreamAdvisoryLines(payload.upstreamAdvisories)
    .flatMap((line) => wrapTerminalProse(line, width))
    .join("\n");
  if (payload.summary.total === 0) {
    const undecided = verbose ? statement : undecidedText.sentence;
    const lines = [headerLine];
    if (requestedLine) lines.push(requestedLine);
    lines.push(...filterLines);
    if (filteredZero) {
      const affected = payload.summary.affected === true;
      const upstreamMatches = !!payload.upstreamAdvisories?.entries.length;
      const otherMatches = Boolean(
        payload.advisories?.length ||
          payload.summary.nonAffectingVulnerabilityCount ||
          payload.summary.unknownVulnerabilityCount ||
          hasRelatedRows ||
          upstreamMatches,
      );
      const headline = noSeverityMatch(affected, otherMatches);
      if (upstreamMatches && incompleteDirectCheck(payload.summary, affected))
        lines.push(...wrapTerminalProse(portAssessmentWarning, width));
      lines.push(
        ...wrapTerminalProse(
          withUndecided(headline, undecided, { possible, severityFiltered }),
          width,
        ),
        ...wrapTerminalProse(widen, width),
      );
    } else
      lines.push(
        ...wrapTerminalProse(
          withUndecided(
            formatNoAffectedVulnerabilitiesLine(
              payload,
              !!statement || possible > 0,
            ),
            undecided,
            { possible, severityFiltered },
          ),
          width,
        ),
      );
    if (!verbose && undecidedText.command) lines.push(undecidedText.command);
    if (lifecycleNotice)
      lines.push("", lifecycleNotice, ...(corpus.length ? [""] : []));
    lines.push(...corpus);
    if (upstream) lines.push("", upstream);
    if (assessmentNotice) lines.push("", assessmentNotice);
    const evidence = formatAssessmentLines(
      payload,
      explained,
      undecidedTotals,
      surface,
      options.terminalWidth,
    );
    if (excluded?.length) evidence.push("Non-affecting examples:", ...excluded);
    const publishers = payload.summary.samplePublishers?.map(publisherName);
    let shownPublisher: string | undefined;
    if (!verbose && sample?.length) {
      const example = compactExample(sample, payload.version);
      const identity = sanitizeIdentity(example.id);
      shownPublisher =
        example.sourcePublisher && publisherName(example.sourcePublisher);
      const source = shownPublisher
        ? ` (${shownPublisher}${example.sourceId ? ` ${sanitizeIdentity(example.sourceId)}` : ""})`
        : "";
      evidence.push(
        ...wrapTerminalProse(
          `Non-affecting example: ${identity}${source}`,
          width,
        ),
      );
      if (example.matchingFix)
        evidence.push(
          ...wrapTerminalProse(
            `Source-reported fix: ${sanitizeIdentity(example.matchingFix)}`,
            width,
          ),
        );
      if (example.advisoryUrl) evidence.push(example.advisoryUrl);
    }
    // The example already names its publisher.
    if (publishers?.some((name) => name !== shownPublisher))
      evidence.push(
        ...wrapTerminalProse(
          `Publishers of non-affecting examples: ${publishers.join(", ")}`,
          width,
        ),
      );
    if (payload.summary.latestAdvisoryModifiedAt)
      evidence.push(
        ...wrapTerminalProse(
          `Latest advisory edit: ${sanitizeIdentity(verbose ? payload.summary.latestAdvisoryModifiedAt : (toIsoDate(payload.summary.latestAdvisoryModifiedAt) ?? payload.summary.latestAdvisoryModifiedAt))}`,
          width,
        ),
      );
    if (
      !corpus.length &&
      !payload.filter &&
      payload.version &&
      payload.summary.assessmentStatus !== "UNSUPPORTED"
    )
      evidence.push(
        ...wrapTerminalProse(
          "Source coverage and feed freshness unavailable.",
          width,
        ),
      );
    const findings = [
      directBlock,
      possibleBlock,
      relatedBlock,
      transitiveBlock,
    ];
    // Undecided advisories matter more than evidence about excluded ones.
    if (undecidedBlock || possibleBlock) {
      for (const block of [...findings, undecidedBlock])
        if (block) lines.push("", block);
      if (evidence.length) lines.push("", ...evidence);
    } else {
      if (
        evidence.length &&
        (assessmentNotice || (lifecycleNotice && !corpus.length))
      )
        lines.push("");
      lines.push(...evidence);
      for (const block of findings) if (block) lines.push("", block);
    }
    for (const block of [
      publicationsBlock,
      hints,
      sourceBlock,
      dependencySourceHint,
    ])
      if (block) lines.push("", block);
    return `${lines.join("\n")}\n`;
  }

  const blocks: string[] = [];
  const headerBlock: string[] = [headerLine];
  if (requestedLine) headerBlock.push(requestedLine);
  headerBlock.push(...filterLines);
  headerBlock.push(
    formatOpening(
      payload,
      affectedGroups,
      { undecided: statement, possible },
      useColors,
      width,
    ),
  );
  if (upgrade)
    headerBlock.push(
      ...upgrade.sentence
        .split("\n")
        .flatMap((line) => wrapTerminalProse(line, width)),
    );
  // The bundled sentence already names these, unless it is per platform.
  const stated = payload.bundledUpgradeGuidance?.candidates.flatMap(
    (candidate) =>
      upgrade && !upgrade.scoped && candidate.status === "VERIFIED"
        ? candidate.version
        : [],
  );
  const paths = describedUpgradePaths(report.security ?? {});
  const packageUpgrade = packageUpgradeSentence({
    version: payload.version,
    paths,
    stated,
    direct: affectedPackageCount(payload),
    bundled: bundledIds.length > 0,
  });
  if (packageUpgrade)
    headerBlock.push(...wrapTerminalProse(packageUpgrade, width));
  const unpublished = unpublishedPathNotice(paths);
  if (unpublished) headerBlock.push(...wrapTerminalProse(unpublished, width));
  const selectedAdvisoryCount = payload.advisories?.length ?? 0;
  const selectedCountLine = formatSelectedAdvisoryCountLine(
    selectedAdvisoryCount,
    scope,
  );
  if (selectedCountLine) headerBlock.push(selectedCountLine);
  headerBlock.push(
    ...formatAssessmentLines(
      payload,
      explained,
      undecidedTotals,
      surface,
      options.terminalWidth,
      isNonAffectingScope(scope) ? selectedAdvisoryCount : undefined,
    ),
  );
  if (lifecycleNotice)
    headerBlock.push("", lifecycleNotice, ...(corpus.length ? [""] : []));
  headerBlock.push(...corpus);
  blocks.push(headerBlock.join("\n"));
  if (upstream) blocks.push(upstream);
  if (assessmentNotice) blocks.push(assessmentNotice);

  const actionBlock =
    payload.upgradePaths?.length ||
    upgrade?.reviewTarget ||
    payload.advisories?.some((a) => a.fixEvidence)
      ? upgradeReviewAction(payload, surface, upgrade?.reviewTarget, stated)
      : undefined;
  // The upgrade review leads the findings.
  if (actionBlock) blocks.push(actionBlock);
  if (directBlock) blocks.push(directBlock);
  if (bundledBlock) blocks.push(bundledBlock);
  if (possibleBlock) blocks.push(possibleBlock);
  if (relatedBlock) blocks.push(relatedBlock);
  if (transitiveBlock) blocks.push(transitiveBlock);
  if (undecidedBlock) blocks.push(undecidedBlock);
  if (publicationsBlock) blocks.push(publicationsBlock);
  if (hints) blocks.push(hints);
  if (sourceBlock) blocks.push(sourceBlock);
  if (dependencySourceHint) blocks.push(dependencySourceHint);

  return `${blocks.join("\n\n")}\n`;
}

type UpstreamRelease = NonNullable<
  LeanVulnerabilityReport["bundledUpgradeGuidance"]
>["upstreamReleases"][number];

export const OPTIONAL_BUNDLED_FEATURE = "OPTIONAL_FEATURE_APPLICABILITY";

/**
 * Names each component and version whose vendor patches were not checked, and
 * the platforms only where another platform of that version differs; none when
 * the backend flagged every component without counting its files.
 */
function vendorPatchCaveat(
  byComponent: ReadonlyMap<
    string,
    readonly (OriginCoordinate & { uncertaintyFlags: string[] })[]
  >,
  coverage: readonly VulnerabilityComponentCoverage[] | undefined,
): string[] {
  const unchecked = [...byComponent].flatMap(([component, groups]) => {
    const versions = uncheckedVendorPatches(groups, coverage);
    return versions ? [{ component, versions }] : [];
  });
  if (!unchecked.length) return [];
  const names = unchecked.flatMap(({ component, versions }) =>
    versions === "component"
      ? [sanitizeProse(component)]
      : versions.map(({ version, details }) => {
          const note = details.filter(Boolean).join("; ");
          return `${sanitizeProse(component)} ${sanitizeIdentity(version)}${note ? ` (${note})` : ""}`;
        }),
  );
  const everywhere =
    unchecked.length === byComponent.size &&
    unchecked.every(({ versions }) => versions === "component");
  return [
    `  Vendor patches not checked${everywhere ? "" : ` for ${names.join(", ")}`}.`,
  ];
}

/**
 * The severities of a batch group. An older service gives only the highest
 * score, which still orders the libraries.
 */
export function groupSeverities(
  group: NonNullable<
    VulnerabilityBatchAssessment["bundledAdvisoryGroups"]
  >[number],
): BundledSeverity[] {
  return (
    group.componentAdvisories?.map(({ advisoryId, ...severity }) => ({
      id: advisoryId,
      ...severity,
    })) ??
    group.advisoryIds.map((id) => ({
      id,
      severityScore: group.componentSeveritySummary.highestScore,
    }))
  );
}

/**
 * Summarize overlapping artifact groups without counting an advisory twice per
 * component. `upgrade` is the outcome of the suggested upgrades for the opening.
 * Verbose text adds one verdict per upgrade to `findings`, and what each adds
 * or leaves undecided in `upgradeChecks`.
 */
export function batchBundledLines(
  { name }: { name: string },
  assessment: VulnerabilityBatchAssessment,
  verbose: boolean,
  surface: VulnerabilitiesTextSurface,
  /** Checks about the affected components that name no advisory. */
  checks: Parameters<typeof componentCheckLines>[0] = [],
  /** The checks that the report's own component rows print. */
  listedGaps: Parameters<typeof formatVerboseCoverage>[0] = [],
): { findings: string[]; upgradeChecks: string[][]; upgrade?: UpgradeOutcome } {
  const { bundledAdvisoryGroups = [], bundledUpgradeGuidance } = assessment;
  const platforms = new Set(
    bundledAdvisoryGroups.map((group) => bundledPlatform(group.platform)),
  );
  // One affected platform is in the heading.
  const checked =
    platforms.size === 1
      ? checkedPlatforms(bundledAdvisoryGroups)
      : checkedPlatforms(bundledAdvisoryGroups, assessment.componentCoverage);
  const grouped = new Map<string, typeof bundledAdvisoryGroups>();
  for (const group of bundledAdvisoryGroups)
    grouped.set(group.component, [
      ...(grouped.get(group.component) ?? []),
      group,
    ]);
  // The library with the most severe advisory leads.
  const byComponent = new Map(
    [...grouped].sort(([, a], [, b]) =>
      compareLibraries(a.flatMap(groupSeverities), b.flatMap(groupSeverities)),
    ),
  );
  const idsOf = (group: (typeof bundledAdvisoryGroups)[number]) =>
    group.advisoryIds;
  const outcome = (guidance: Parameters<typeof scopedUpgradeOutcome>[3]) =>
    scopedUpgradeOutcome(
      name,
      bundledAdvisoryGroups,
      idsOf,
      guidance,
      assessment.affectedVulnerabilityCount > 0,
      assessment.upgradePaths,
    );
  const scope =
    bundledUpgradeGuidance &&
    upgradeScope(bundledAdvisoryGroups, bundledUpgradeGuidance);
  // Older services give no comparison, only a status for each upgrade.
  const upgrade = !scope
    ? outcome(undefined)
    : grouped.size && scope.candidates.every(isComparedUpgrade)
      ? outcome({
          status: bundledUpgradeGuidance.status,
          candidates: scope.candidates,
          coverageGaps: bundledUpgradeGuidance.coverageGaps,
        })
      : undefined;
  const upstream = bundledUpgradeGuidance?.upstreamReleases
    ? upstreamFixes(
        {
          ...bundledUpgradeGuidance,
          upstreamReleases: bundledUpgradeGuidance.upstreamReleases,
        },
        advisoriesByComponent([...byComponent.values()].flat(), idsOf),
        !!upgrade?.verified,
      )
    : undefined;
  const titles = verbose
    ? new Map(
        assessment.affectedAdvisories?.entries.flatMap(({ osvId, summary }) =>
          osvId
            ? [
                [
                  osvId,
                  summary && !isPlaceholderSummary(summary)
                    ? summary
                    : undefined,
                ] as const,
              ]
            : [],
        ),
      )
    : undefined;
  const lines: string[] = [];
  const described = new DescribedAdvisories(
    assessment.findings.map(({ osvId, summary }) => ({ id: osvId, summary })),
  );
  const upgradeChecks: string[][] = [];
  if (grouped.size)
    lines.push(
      bundledHeading("Affected bundled components", platforms),
      ...vendorPatchCaveat(byComponent, assessment.componentCoverage),
      ...everyPlatformLines(
        [...byComponent.values()].flatMap((groups) =>
          platformRows(groups, groupSeverities).map(({ row }) =>
            platformNames(row, checked),
          ),
        ),
      ),
    );
  for (const [component, groups] of byComponent) {
    const upstreamOf = upstream?.counts(component);
    for (const { row: rows, folded } of platformRows(groups, groupSeverities)) {
      const all = [...rows, ...folded.flat()];
      lines.push(
        ...compactComponent(
          rows.map((group) => ({
            ...group,
            advisories: groupSeverities(group),
            ...(!group.componentAdvisories && { highestOnly: true }),
          })),
          // Verbose rows list the origins in full instead.
          verbose ? [] : rowOriginLabels(all, assessment.componentCoverage),
          platformNames(rows, checked),
          upstreamOf,
          titles && { titles, described },
        ),
        ...componentCheckLines(
          checksOf(checks, bundledAdvisoryGroups, all),
          verbose,
          all,
        ),
        ...foldedLines(rows, folded, groupSeverities, upstreamOf),
      );
    }
  }
  lines.push(...(upstream?.verdicts ?? []));
  if (!bundledUpgradeGuidance || !scope)
    return { findings: lines, upgradeChecks, upgrade };
  const { coverageGaps } = bundledUpgradeGuidance;
  const { candidates } = scope;
  const status = bundledUpgradeGuidance.status.toLowerCase();
  const installedIds = advisoriesByComponent(scope.compared, idsOf);
  // The opening has the outcome; verbose text repeats it per upgrade.
  const verdictLines = verbose || !upgrade;
  if (!candidates.length && verdictLines) {
    switch (status) {
      case "no_newer_stable_release":
        if (!upgrade)
          lines.push(
            `  Upgrade: no newer stable ${sanitizeIdentity(name)} release`,
          );
        break;
      case "checks_in_progress":
        lines.push("  Upgrade: checks in progress");
        break;
      default:
        lines.push("  Upgrade: no verified replacement");
    }
  }
  if (
    !upgrade &&
    status === "checks_in_progress" &&
    candidates.length &&
    !candidates.some(
      (candidate) => candidate.status.toLowerCase() === "checks_in_progress",
    )
  )
    lines.push(`  ${bundledChecksPending}`);
  if (verbose)
    lines.push(
      ...formatVerboseCoverage(coverageGaps, [], surface).map(
        (line) => `  ${line}`,
      ),
    );
  // Without a comparison per platform, each upgrade has one result.
  const wheels = upgradePlatforms(bundledAdvisoryGroups, candidates);
  const compared: Parameters<typeof upgradeCheckBlocks>[1][number][] = [];
  for (const [index, candidate] of candidates.entries()) {
    const results: (ReturnType<typeof batchUpgradeResult> & {
      wheel?: (typeof wheels)[number];
    })[] = wheels.length
      ? wheels.map((wheel) => ({
          wheel,
          ...batchUpgradeResult(
            name,
            advisoriesByComponent(wheel.groups, idsOf),
            wheel.candidates[index] ?? candidate,
            true,
          ),
        }))
      : [batchUpgradeResult(name, installedIds, candidate)];
    /** Empty where the text holds for every affected platform. */
    const names = (own: typeof results) =>
      own.length === results.length
        ? wheels.length
          ? ""
          : scope.platforms
        : upgradePlatformNames(
            own.flatMap(({ wheel }) => wheel ?? []),
            wheels,
          );
    for (const own of groupBy(results, ({ line }) => line()).values()) {
      const [first] = own;
      if (first && (!first.compared || (verdictLines && first.installed)))
        lines.push(first.line(names(own)));
    }
    if (!verbose) continue;
    if (wheels.length) {
      compared.push({
        version: candidate.version,
        results: results.map(({ wheel, view, added }) => ({
          ...view,
          platform: wheel ? upgradePlatformNames([wheel], wheels) : "",
          added,
        })),
      });
      continue;
    }
    for (const { view, added } of results) {
      const checks = checkBlock(
        `Upgrade to ${sanitizeIdentity(name)} ${sanitizeIdentity(candidate.version)}${scope.platforms ? ` (${scope.platforms})` : ""}`,
        [
          ...newAdvisoryLines([{ platform: "", added }]),
          ...formatCandidateCoverage(view, surface),
        ],
      );
      if (checks.length) upgradeChecks.push(checks);
    }
  }
  upgradeChecks.push(
    ...upgradeCheckBlocks(name, compared, surface, {
      name: `${name} ${assessment.version ?? ""}`.trim(),
      where: "above",
      rows: assessment.componentCoverage ?? [],
      gaps: listedGaps,
    }),
  );
  return { findings: lines, upgradeChecks, upgrade };
}

type BatchCandidate = NonNullable<
  VulnerabilityBatchAssessment["bundledUpgradeGuidance"]
>["candidates"][number];
type BatchUpgrade = Omit<BatchCandidate, "coverageGaps" | "components"> &
  Pick<CandidateCoverage, "coverageGaps"> & {
    requiredMuslVersion?: string | null;
    components: (Omit<BatchCandidate["components"][number], "fixesComponent"> &
      Partial<Pick<BatchCandidate["components"][number], "fixesComponent">>)[];
  };

/** The advisories an upgrade adds, each once with the platforms it is new on. */
function newAdvisoryLines(
  results: readonly { platform: string; added: readonly string[] }[],
): string[] {
  const added = results.flatMap(({ platform, added }) =>
    added.map((id) => ({ platform, id })),
  );
  const platforms = [...groupBy(added, ({ id }) => id).values()].map((own) => ({
    id: own[0]?.id ?? "",
    names: platformNames(own, checkedPlatforms(results)),
  }));
  return [...groupBy(platforms, ({ names }) => names).values()].flatMap(
    (own) => [
      `${own.length} new ${own.length === 1 ? "advisory" : "advisories"}${own[0]?.names ? ` (${own[0].names})` : ""}`,
      ...advisoryIdLines(
        own.map(({ id }) => id),
        "  ",
      ),
    ],
  );
}

/** A heading with its lines under it; empty without any. */
function checkBlock(heading: string, lines: readonly string[]): string[] {
  return lines.length
    ? [heading, ...lines.map((line) => line && `  ${line}`)]
    : [];
}

/**
 * What each suggested upgrade adds on the platforms it was compared on and the
 * checks behind its results, for verbose reports and batches: a block for each
 * upgrade, then one for each set of upgrades with checks in common.
 */
function upgradeCheckBlocks(
  name: string,
  upgrades: readonly {
    version: string;
    results: readonly (CandidateCoverage & {
      platform: string;
      added: readonly string[];
    })[];
  }[],
  surface: VulnerabilitiesTextSurface,
  installed: Parameters<typeof formatUpgradeCoverage>[2],
): string[][] {
  const { own, shared } = formatUpgradeCoverage(upgrades, surface, installed);
  return [
    ...upgrades.map(({ version, results }, index) =>
      checkBlock(
        `Upgrade to ${sanitizeIdentity(name)} ${sanitizeIdentity(version)}`,
        [...newAdvisoryLines(results), ...(own[index] ?? [])],
      ),
    ),
    ...shared.map(({ versions, lines }) =>
      checkBlock(
        `Upgrades to ${sanitizeIdentity(name)} ${versions.map((v) => sanitizeIdentity(v)).join(", ")}`,
        lines,
      ),
    ),
  ].filter((block) => block.length);
}

/** One suggested upgrade's row, for the installed components it was compared with. */
function batchUpgradeResult(
  name: string,
  installedIds: ReadonlyMap<string, ReadonlySet<string>>,
  candidate: BatchUpgrade,
  /**
   * The result of one platform. Its fixed components follow from the counts;
   * other reports give only the backend's flags.
   */
  perPlatform = false,
): {
  view: BatchUpgrade;
  line: (platforms?: string) => string;
  /** The backend gave a comparison, not only a status. */
  compared: boolean;
  installed: number;
  /** Confirmed advisories that no installed component has. */
  added: string[];
} {
  const installed = [...installedIds.keys()];
  const comparison = isComparedUpgrade(candidate)
    ? compareUpgrade(name, installedIds, candidate)
    : undefined;
  const candidateStatus = candidate.status.toLowerCase();
  const verdict =
    bundledUpgradeVerdicts.get(candidateStatus) ??
    bundledUpgradeBlockers.get(candidateStatus);
  const fixedNames = new Set(
    verdict && candidateStatus !== "incompatible_platform"
      ? candidate.components
          .filter((component) => component.fixesComponent)
          .map((component) => component.component)
      : [],
  );
  const isFixed = (component: string): boolean =>
    perPlatform && comparison
      ? comparison.componentResult(component)?.clearedAdvisoryCount ===
        installedIds.get(component)?.size
      : fixedNames.has(component);
  const fixed = installed.filter(isFixed);
  const remaining = installed.filter((component) => !isFixed(component));
  const partial = candidateStatus === "partial";
  let fixes = "";
  if (fixed.length || (partial && installed.length)) {
    fixes = `fixes ${fixed.length} of ${installed.length} ${installed.length === 1 ? "component" : "components"}`;
    if (remaining.length && remaining.length < fixed.length)
      fixes += `; still affected or undecided: ${remaining.map(sanitizeProse).join(", ")}`;
    else if (fixed.length && remaining.length)
      fixes += `: ${fixed.map(sanitizeProse).join(", ")}`;
  }
  if (comparison) {
    const { line, verified, added } = comparison;
    // The comparison counts advisories; the batch also names fixed components.
    const facts = [fixed.length && fixes, verified && "verified"];
    return {
      view: candidate,
      line: (platforms) =>
        [line(platforms), ...facts].filter(Boolean).join(" | "),
      compared: true,
      installed: installed.length,
      added,
    };
  }
  let qualification = verdict ?? "verdict unknown";
  if (partial && installed.length) {
    if (!fixed.length) qualification = "some advisories fixed";
    else
      qualification = remaining.length
        ? ""
        : "other checks failed or incomplete";
  }
  const platform = bundledUpgradePlatform(candidate);
  const status =
    candidateStatus === "conditional_platform" && platform
      ? platform
      : [qualification, platform].filter(Boolean).join(", ");
  const text = `  Upgrade: ${sanitizeIdentity(name)} ${sanitizeIdentity(candidate.version)} ${[fixes, status].filter(Boolean).join(" | ")}`;
  return {
    view: candidate,
    line: () => text,
    compared: false,
    installed: installed.length,
    added: [],
  };
}

type SuggestedUpgrade = NonNullable<
  LeanVulnerabilityReport["bundledUpgradeGuidance"]
>["candidates"][number];

/**
 * What each suggested upgrade does for one component, a line for each set of
 * platforms with its own result. Comparisons count distinct advisories across
 * overlapping artifact groups.
 */
function upgradeLines(
  name: string,
  component: string,
  guidance: NonNullable<LeanVulnerabilityReport["bundledUpgradeGuidance"]>,
  /** The compared platforms, when other affected ones are not. */
  platforms: string,
  /** The comparisons per platform, if the report has them. */
  wheels: readonly UpgradePlatform<
    LeanBundledAdvisoryGroup,
    SuggestedUpgrade
  >[],
  /** The report's opening says that there is no newer stable release. */
  stated: boolean,
): string[] {
  const pkg = sanitizeIdentity(name);
  if (guidance.status === "NO_NEWER_STABLE_RELEASE")
    return stated ? [] : [`    Upgrade: no newer stable ${pkg} release`];
  const own = wheels.filter(({ groups }) =>
    groups.some((group) => group.component === component),
  );
  return guidance.candidates.flatMap((candidate, index) => {
    if (!own.length)
      return `    ${upgradeLabel(platforms)}: ${pkg} ${upgradeVerdict(component, candidate)}`;
    const results = own.map((wheel) => {
      const view = wheel.candidates[index] ?? candidate;
      const comparison = compareUpgrade(name, installedOn(wheel), view);
      return { wheel, verdict: upgradeVerdict(component, view, comparison) };
    });
    return [...groupBy(results, ({ verdict }) => verdict).values()].map(
      (same) => {
        const names =
          same.length === own.length
            ? ""
            : upgradePlatformNames(
                same.map(({ wheel }) => wheel),
                wheels,
              );
        return `    ${upgradeLabel(names)}: ${pkg} ${same[0]?.verdict}`;
      },
    );
  });
}

/** The affected advisories of each library on one platform. */
function installedOn({
  groups,
}: {
  groups: readonly LeanBundledAdvisoryGroup[];
}): Map<string, Set<string>> {
  return advisoriesByComponent(groups, (group) =>
    (group.advisories ?? []).map(({ id }) => id),
  );
}

/**
 * One suggested upgrade's version and what it does for one component. With
 * the comparison of one platform, the row is a share of it and so agrees with
 * the opening; other reports have only the backend's row.
 */
function upgradeVerdict(
  component: string,
  candidate: Pick<
    SuggestedUpgrade,
    "version" | "status" | "requiredGlibcVersion" | "components"
  > & { requiredMuslVersion?: string | null },
  comparison?: UpgradeComparison,
): string {
  const prefix = sanitizeIdentity(candidate.version);
  const result = comparison
    ? comparison.componentResult(component)
    : candidate.components.find((row) => row.component === component);
  const floor = bundledUpgradePlatform(candidate);
  const platform = floor && `, ${floor}`;
  const blocker = bundledUpgradeBlocker(candidate.status);
  if (blocker)
    return `${prefix} ${blocker}${candidate.status === "INCOMPATIBLE_PLATFORM" ? "" : platform}`;
  if (comparison?.blocker) return `${prefix} ${comparison.blocker}${platform}`;
  const fixed = result?.clearedAdvisoryCount ?? 0;
  const unknown = result?.unresolvedAdvisoryIds.length ?? 0;
  const remaining = result?.remainingAdvisoryIds.length ?? 0;
  const total = fixed + remaining + unknown;
  const added = result?.introducedAdvisoryIds.length ?? 0;
  // The opening counts what an upgrade fixes even if others remain.
  if (candidate.status === "STILL_AFFECTED" && !(comparison && fixed)) {
    const blockers = [
      ...(remaining
        ? [`${remaining} still ${remaining === 1 ? "applies" : "apply"}`]
        : []),
      ...(added ? [`${added} new`] : []),
      ...(unknown ? [unknownOutcome(unknown, total)] : []),
    ];
    // The package or another component can be affected before this one is checked.
    const verdict =
      remaining || added
        ? "does not help"
        : `still affected, ${sanitizeProse(component)} fixes unverified`;
    return `${prefix} ${verdict}${blockers.length ? ` (${blockers.join(", ")})` : ""}${platform}`;
  }
  if (!result || !total)
    return `${prefix} has no ${sanitizeProse(component)} comparison${platform}`;
  const versions = result.candidateVersions.map((v) => sanitizeIdentity(v));
  const bundles = versions.length
    ? ` bundles ${sanitizeProse(component)} ${versions.join(", ")},`
    : "";
  const details = [
    ...(unknown ? [unknownOutcome(unknown, total)] : []),
    ...(added
      ? [`${added} new ${added === 1 ? "advisory" : "advisories"}`]
      : []),
    ...(candidate.status === "PARTIAL" && fixed === total && !added
      ? ["other checks failed or incomplete"]
      : []),
    ...(candidate.status === "CONDITIONAL_PLATFORM" && !floor
      ? ["platform requirements apply"]
      : []),
  ];
  const note = details.length ? ` (${details.join(", ")})` : "";
  return `${prefix}${bundles} fixes ${fixed} of ${total}${note}${platform}`;
}

/** Group by the displayed release outcome without merging checks from different days. */
function formatUpstreamReleases(
  component: string,
  releases: UpstreamRelease[],
  incomplete: string[],
): string[] {
  const dates = releases.map((r) => {
    if (!r.checkedAt)
      throw new Error("Verbose upstream evidence requires a check date.");
    return toIsoDate(r.checkedAt) ?? sanitizeIdentity(r.checkedAt);
  });
  const shared = new Set(dates).size === 1 ? dates[0] : undefined;
  const heading = `  Upstream ${sanitizeProse(component)} releases${shared ? ` (checked ${shared})` : ""}`;
  const outcomes = new Map<
    string,
    { label: string; suffix: string; ids: Set<string> }
  >();
  for (const [index, release] of releases.entries()) {
    const label =
      release.fixedRelease === null
        ? "No fix yet"
        : `Fixed in ${sanitizeIdentity(release.fixedRelease)}`;
    const details = [
      ...(release.fixedRelease === null
        ? [`newest release ${sanitizeIdentity(release.newestRelease)}`]
        : []),
      ...(shared ? [] : [`checked ${dates[index]}`]),
    ];
    const suffix = details.length ? ` (${details.join(", ")})` : "";
    const key = JSON.stringify([label, suffix]);
    const outcome = outcomes.get(key) ?? {
      label,
      suffix,
      ids: new Set<string>(),
    };
    for (const id of release.advisoryIds) outcome.ids.add(sanitizeIdentity(id));
    outcomes.set(key, outcome);
  }
  return [
    heading,
    ...[...outcomes.values()].map(
      ({ label, suffix, ids }) =>
        `    ${label}: ${[...ids].join(", ")}${suffix}`,
    ),
    ...incomplete.map((line) => `    ${line}`),
  ];
}

function bundledComponentCaveats(flags: ReadonlySet<string>): string[] {
  const caveats: string[] = [];
  for (const flag of flags) {
    if (flag === OPTIONAL_BUNDLED_FEATURE || flag === "DOWNSTREAM_PATCH_STATE")
      continue;
    caveats.push(
      `${sanitizeProse(flag.replaceAll("_", " ").toLowerCase())} unverified`,
    );
  }
  return caveats;
}

/** Display unresolved releases first, then fixes in ascending release order. */
function compareUpstreamReleases(
  a: UpstreamRelease,
  b: UpstreamRelease,
): number {
  if (a.fixedRelease === null) return b.fixedRelease === null ? 0 : -1;
  if (b.fixedRelease === null) return 1;
  return compareVersionsAscending(a.fixedRelease, b.fixedRelease);
}

/** Upgrade lines of a single report, leaving out candidates that fix nothing when another helps. */
function packageUpgrades(
  payload: LeanVulnerabilityReport,
  groups: readonly LeanBundledAdvisoryGroup[],
  direct: boolean,
): UpgradeOutcome | undefined {
  return scopedUpgradeOutcome(
    payload.name,
    groups,
    (group) => (group.advisories ?? []).map(({ id }) => id),
    payload.bundledUpgradeGuidance,
    direct,
    payload.upgradePaths,
  );
}

/**
 * What the upstream release checks say about each component, for the rows of
 * single reports and batches. `counts` gives a row's fixes by release; a
 * component without any fix has a verdict line instead when no upgrade of the
 * package was compared.
 */
function upstreamFixes(
  guidance: Pick<
    NonNullable<LeanVulnerabilityReport["bundledUpgradeGuidance"]>,
    "upstreamReleases"
  > & {
    candidates: readonly unknown[];
    coverageGaps: readonly {
      advisoryId?: string | null;
      sampleAdvisoryIds?: string[] | null;
    }[];
  },
  /** The affected advisories of each component. */
  idsByComponent: ReadonlyMap<string, ReadonlySet<string>>,
  /** The report already names an upgrade that fixes everything. */
  verifiedUpgrade: boolean,
): {
  counts: (component: string) => ((ids: string[]) => string) | undefined;
  verdicts: string[];
} {
  const gapIds = new Set(
    guidance.coverageGaps.flatMap((gap) =>
      gap.advisoryId ? [gap.advisoryId] : (gap.sampleAdvisoryIds ?? []),
    ),
  );
  const releasesOf = (component: string): UpstreamRelease[] =>
    guidance.upstreamReleases.filter((r) => r.component === component);
  const noFix = new Set<string>();
  const verdicts: string[] = [];
  if (!guidance.candidates.length)
    for (const [component, ids] of idsByComponent) {
      const releases = releasesOf(component).filter((r) =>
        r.advisoryIds.some((id) => ids.has(id)),
      );
      const newest = releases[0]?.newestRelease;
      if (
        newest &&
        releases.every(
          (r) => r.fixedRelease === null && r.newestRelease === newest,
        ) &&
        [...ids].every(
          (id) =>
            !gapIds.has(id) && releases.some((r) => r.advisoryIds.includes(id)),
        )
      ) {
        noFix.add(component);
        verdicts.push(
          `  No fix yet: ${sanitizeProse(component)} has none through ${sanitizeIdentity(newest)}`,
        );
      }
    }
  return {
    verdicts,
    counts: (component) => {
      if (verifiedUpgrade || noFix.has(component)) return undefined;
      const releases = releasesOf(component).sort((a, b) =>
        (a.fixedRelease === null) !== (b.fixedRelease === null)
          ? a.fixedRelease === null
            ? 1
            : -1
          : compareUpstreamReleases(a, b),
      );
      return (ids) => upstreamCounts(ids, releases, gapIds);
    },
  };
}

/** Release checks name IDs, not files. Count each ID once, including conflicting results. */
function upstreamCounts(
  ids: string[],
  releases: UpstreamRelease[],
  incomplete: ReadonlySet<string> | undefined,
): string {
  const outcomes = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  for (const release of releases) {
    const label =
      release.fixedRelease === null
        ? `not fixed through ${sanitizeIdentity(release.newestRelease)}`
        : `fixed in ${sanitizeIdentity(release.fixedRelease)}`;
    counts.set(label, 0);
    for (const id of release.advisoryIds) {
      const results = outcomes.get(id) ?? new Set();
      results.add(label);
      outcomes.set(id, results);
    }
  }
  for (const id of ids) {
    const results = outcomes.get(id);
    const label = !results
      ? "unknown"
      : results.size > 1
        ? "with differing results"
        : (results.values().next().value ?? "unknown");
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  if (counts.get("unknown") === ids.length) return "";
  let seenFix = false;
  const summary = [...counts]
    .filter(([, n]) => n)
    .map(([label, n]) => {
      const short = seenFix ? label.replace(/^fixed in /, "in ") : label;
      if (label.startsWith("fixed in ")) seenFix = true;
      return `${n} ${short}`;
    })
    .join(", ");
  // Gap IDs may only be samples. They qualify the checks, never the counts.
  return ids.some((id) => outcomes.has(id) && incomplete?.has(id))
    ? `${summary} (incomplete check)`
    : summary;
}

/**
 * Each advisory with its flags, which must agree before platforms share a
 * compact row. Two flags are not part of it, because the text names what they
 * apply to: `vendorPatchCaveat` and `optionalFeatureCaveats`.
 */
function compactResult<T extends { uncertaintyFlags: string[] }>(
  groups: readonly T[],
  severities: (group: T) => readonly BundledSeverity[],
): Map<string, string> {
  const ids = new Map<string, Set<string>>();
  for (const group of groups) {
    const flags = group.uncertaintyFlags
      .filter(
        (flag) =>
          flag !== "DOWNSTREAM_PATCH_STATE" &&
          flag !== OPTIONAL_BUNDLED_FEATURE,
      )
      .sort()
      .join();
    for (const { id } of severities(group))
      ids.set(id, new Set([...(ids.get(id) ?? []), flags]));
  }
  return new Map(
    [...ids]
      .map(([id, own]): [string, string] => [id, [...own].sort().join(";")])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/**
 * A component's compact rows, the most severe first: each version on every
 * platform with the same result, and under it the platforms that have most of
 * the same advisories.
 */
function platformRows<
  T extends OriginCoordinate & { uncertaintyFlags: string[] },
>(
  groups: readonly T[],
  severities: (group: T) => readonly BundledSeverity[],
): ReturnType<typeof foldRows<T[]>> {
  const rows = mergePlatforms(groups, (scope) => [
    ...compactResult(scope, severities),
  ]).sort((a, b) =>
    compareLibraries(a.flatMap(severities), b.flatMap(severities)),
  );
  return foldRows(rows, (row) => ({
    version: row[0]?.componentVersion ?? "",
    advisories: compactResult(row, severities),
  }));
}

/**
 * An entry per platform row under a larger one, with its own upstream fixes
 * and caveats. It says only which of the larger row's advisories this row does
 * not list: those can be undecided here.
 */
function foldedLines<
  T extends OriginCoordinate & { uncertaintyFlags: string[] },
>(
  larger: readonly T[],
  folded: readonly (readonly T[])[],
  severities: (group: T) => readonly BundledSeverity[],
  upstreamOf?: (ids: string[]) => string,
): string[] {
  const all = rankAdvisories(larger.flatMap(severities)).map(({ id }) => id);
  return folded.flatMap((row) => {
    const ranked = rankAdvisories(row.flatMap(severities));
    const ids = ranked.map(({ id }) => id);
    const scores = ranked.flatMap((advisory) => advisory.severityScore ?? []);
    const missing = all.filter((id) => !ids.includes(id));
    const upstream = upstreamOf?.(ids);
    const caveats = rowCaveats(row, severities);
    return [
      foldedRowLine({
        platforms: row,
        count: ids.length,
        highest: scores.length ? Math.max(...scores) : undefined,
        missing,
      }),
      ...(upstream ? [`      Upstream: ${upstream}`] : []),
      ...(caveats ? [`      ${caveats}`] : []),
    ];
  });
}

/**
 * Which of a row's advisories need an optional feature, and on which of its
 * platforms where they differ. An advisory needs one only when every group
 * that lists it on that platform says so.
 */
function optionalFeatureCaveats<
  T extends { platform: string; uncertaintyFlags: string[] },
>(
  row: readonly T[],
  severities: (group: T) => readonly BundledSeverity[],
): string[] {
  const platforms = [
    ...groupBy(
      row.filter((group) => severities(group).length),
      ({ platform }) => platform,
    ).values(),
  ].map((groups) => {
    const always = new Set(
      groups
        .filter(
          (group) => !group.uncertaintyFlags.includes(OPTIONAL_BUNDLED_FEATURE),
        )
        .flatMap((group) => severities(group).map(({ id }) => id)),
    );
    const ids = rankAdvisories(groups.flatMap(severities)).map(({ id }) => id);
    return {
      platform: bundledPlatform(groups[0]?.platform ?? ""),
      optional: ids.filter((id) => !always.has(id)).map(sanitizeIdentity),
      always: ids.filter((id) => always.has(id)).map(sanitizeIdentity),
    };
  });
  const results = [
    ...groupBy(platforms, ({ optional, always }) => [
      optional,
      always,
    ]).values(),
  ];
  return results.flatMap((same) => {
    const [first] = same;
    if (!first?.optional.length) return [];
    const { optional, always } = first;
    // Name whichever IDs are fewer. The row says how many advisories it has,
    // which can be more than one of its platforms has.
    const subject = !always.length
      ? results.length > 1
        ? `${optional.length} ${optional.length === 1 ? "advisory requires" : "advisories require"}`
        : "requires"
      : optional.length > always.length
        ? `all but ${always.join(", ")} require`
        : `${optional.join(", ")} ${optional.length === 1 ? "requires" : "require"}`;
    const caveat = `${subject} an optional feature that may be disabled`;
    return results.length > 1
      ? `on ${same.map(({ platform }) => platform).join(", ")}: ${caveat}`
      : caveat;
  });
}

/** The caveats of a row's flags. */
function rowCaveats<T extends { platform: string; uncertaintyFlags: string[] }>(
  row: readonly T[],
  severities: (group: T) => readonly BundledSeverity[],
): string | undefined {
  const caveats = [
    ...optionalFeatureCaveats(row, severities),
    ...bundledComponentCaveats(
      new Set(row.flatMap((group) => group.uncertaintyFlags)),
    ),
  ];
  const text = caveats.join("; ");
  return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}.` : undefined;
}

/**
 * One compact row, for single reports and batches: a component version on
 * every platform with the same result. It counts an advisory once, however
 * many groups repeat it.
 */
function compactComponent(
  rows: readonly {
    component: string;
    componentVersion: string;
    platform: string;
    uncertaintyFlags: string[];
    advisories?: readonly BundledSeverity[];
    /** Each severity is only the group's highest score. */
    highestOnly?: boolean;
  }[],
  /** The origins of the row and of those under it. */
  origins: readonly string[],
  /** The row's platforms, when it does not cover every checked one. */
  platforms: string,
  upstreamOf?: (ids: string[]) => string,
  /**
   * Titles by advisory ID for verbose text, which gives each its own row where
   * the report first lists it.
   */
  verbose?: {
    titles: ReadonlyMap<string, string | undefined>;
    described: DescribedAdvisories;
  },
): string[] {
  const first = rows[0];
  if (!first) return [];
  const ranked = rankAdvisories(rows.flatMap((row) => row.advisories ?? []));
  const ids = ranked.map((row) => row.id);
  const scores = ranked.flatMap((row) => row.severityScore ?? []);
  const highest = scores.length ? Math.max(...scores) : undefined;
  const lines = [
    componentRowLine({
      component: first.component,
      componentVersion: first.componentVersion,
      platforms,
      count: ids.length,
      spread: rows.some((row) => row.highestOnly) ? "" : severitySpread(ranked),
      highest,
    }),
    ...origins.map((label) => `    ${label}`),
  ];
  const upstream = upstreamOf?.(ids);
  if (upstream) lines.push(`    Upstream: ${upstream}`);
  lines.push(
    ...(verbose?.titles.size && !rows.some((row) => row.highestOnly)
      ? verbose.described.lines(
          `${sanitizeProse(first.component)} ${sanitizeIdentity(first.componentVersion)}`,
          ranked.map((advisory) => ({
            id: advisory.id,
            lines: bundledAdvisoryLines({
              ...advisory,
              summary: verbose.titles.get(advisory.id),
            }),
            files: [],
          })),
        )
      : advisoryIdLines(ids, "    ")),
  );
  const caveats = rowCaveats(rows, (row) => row.advisories ?? []);
  if (caveats) lines.push(`    ${caveats}`);
  return lines;
}

/**
 * An affected bundled advisory in verbose text, for single reports and
 * batches: its ID and severity, then its title on a row of its own.
 */
function bundledAdvisoryLines(
  advisory: Pick<
    LeanBundledAdvisory,
    "id" | "severityBand" | "severityScore" | "severityType" | "summary"
  >,
  reference = "",
): string[] {
  const score = advisory.severityBand
    ? ` | ${sanitizeProse(severityBand(advisory).replaceAll("_", " "))}${advisory.severityScore == null ? "" : ` ${advisory.severityScore}`}${advisory.severityType === "SEVERITY_LABEL" ? " (publisher label)" : ""}`
    : "";
  const title = advisory.summary ? sanitizeProse(advisory.summary) : "";
  return [
    `    ${sanitizeIdentity(advisory.id)}${reference}${score}`,
    ...(title ? [`      ${title}`] : []),
  ];
}

/**
 * The advisories a section has described. One that affects several versions of
 * a component in the same words is described once; later rows give its ID and
 * what is their own. Its title is left out when the package's own advisories
 * above have it.
 */
class DescribedAdvisories {
  private readonly texts = new Map<string, string>();
  private readonly rows = new Map<string, readonly string[]>();
  private readonly titles: ReadonlyMap<string | undefined, string>;

  constructor(
    listed: readonly { id?: string; summary?: string | null }[] = [],
  ) {
    this.titles = new Map(
      listed.map(({ id, summary }) => [
        id,
        `      ${sanitizeProse(summary ?? "")}`,
      ]),
    );
  }

  lines(
    /** The component version of the row. */
    row: string,
    advisories: readonly {
      id: string;
      lines: readonly string[];
      /** The row's own files and fixes of the advisory. */
      files: readonly string[];
      /** The row's own note on the first line. */
      note?: string;
    }[],
  ): string[] {
    const repeated: string[] = [];
    const lines = advisories.flatMap(({ id, lines, files, note = "" }) => {
      const text = lines.join("\n");
      if (this.texts.get(id) !== text) {
        this.texts.set(id, text);
        const [first, ...rest] = lines;
        const more = rest.filter((line) => line !== this.titles.get(id));
        return [`${first}${note}`, ...more, ...files];
      }
      if (files.length || note)
        return [
          `    ${sanitizeIdentity(id)} (described above)${note}`,
          ...files,
        ];
      repeated.push(id);
      return [];
    });
    // An earlier row whose advisories are all here stands for its IDs.
    const [whole] = [...this.rows]
      .filter(
        ([, ids]) => ids.length > 2 && ids.every((id) => repeated.includes(id)),
      )
      .sort(([, a], [, b]) => b.length - a.length);
    const rest = repeated.filter((id) => !whole?.[1].includes(id));
    if (!this.rows.has(row))
      this.rows.set(
        row,
        advisories.map(({ id }) => id),
      );
    return [
      ...lines,
      ...(whole
        ? [
            `    Described above: all ${whole[1].length} in the first row of ${whole[0]}${rest.length ? `, and ${rest.map((id) => sanitizeIdentity(id)).join(", ")}` : "."}`,
          ]
        : repeated.length
          ? ["    Described above:", ...advisoryIdLines(repeated, "      ")]
          : []),
    ];
  }
}

/** Every affected wheel, once for all of the components it bundles. */
function artifactLines(
  groups: readonly LeanBundledAdvisoryGroup[],
  platforms: number,
): string[] {
  const wheels = groupBy(
    groups.flatMap(({ platform, artifactPath }) =>
      artifactPath ? { platform, artifactPath } : [],
    ),
    ({ platform, artifactPath }) => [platform, artifactPath],
  );
  return [...wheels.values()].flatMap(([wheel]) =>
    wheel
      ? `  Artifact${platforms > 1 ? ` (${bundledPlatform(wheel.platform)})` : ""}: ${sanitizeIdentity(wheel.artifactPath)}`
      : [],
  );
}

function formatBundledArtifacts(
  groups: LeanBundledAdvisoryGroup[],
  publications: AdvisoryPublicationLinks,
  verbose: boolean,
  width: number,
  gaps: readonly VulnerabilityCoverageGap[],
  checks: readonly VulnerabilityCoverageGap[],
  coverage: LeanVulnerabilitySummary["componentCoverage"],
  described: DescribedAdvisories,
  /** Platforms with several wheels, whose rows name the wheel. */
  several: ReadonlySet<string>,
): string[] {
  const wording = (value: string): string =>
    sanitizeProse(value.replaceAll("_", " ").toLowerCase());
  const blocks = groups.map((group) => {
    const platform = bundledPlatform(group.platform);
    const count = group.advisoryCount;
    const noun = count === 1 ? "advisory" : "advisories";
    const severity = group.componentSeveritySummary;
    if (
      !severity ||
      group.matchBasis === undefined ||
      group.artifactPath === undefined
    )
      throw new Error("Verbose bundled evidence requires artifact details.");
    const distribution = (
      ["critical", "high", "medium", "low", "unscored"] as const
    )
      .filter((band) => severity[band] > 0)
      .map(
        (band) => `${severity[band]} ${severityBand({ severityBand: band })}`,
      )
      .join(", ");
    const highest =
      severity.highestScore === null
        ? ""
        : ` (highest ${severity.highestScore})`;
    const groupCount = `${count} ${noun}: ${distribution}${highest}`;
    const basis = [
      BUNDLED_MATCH_WORDING.get(group.matchBasis) ?? wording(group.matchBasis),
      ...(group.upstreamCommit
        ? [
            `upstream commit ${sanitizeIdentity(group.upstreamCommit.slice(0, 12))}`,
          ]
        : []),
    ];
    const uncertainty = group.uncertaintyFlags.map(
      (flag) => BUNDLED_FLAG_WORDING.get(flag) ?? `${wording(flag)} unverified`,
    );
    const members = group.memberPaths?.length;
    const memberCount =
      members === undefined
        ? ""
        : `, ${members} matching ${members === 1 ? "file" : "files"}`;
    const summary = [
      `${groupCount}${memberCount}`,
      [...basis, ...uncertainty].join(", "),
    ];
    const matchedFiles = new Set(
      group.advisories?.flatMap(
        (advisory) =>
          advisory.matches?.flatMap((match) =>
            match.members.map((member) => member.path),
          ) ?? [],
      ),
    );
    const unmatched = (group.memberPaths ?? [])
      .filter((path) => !matchedFiles.has(path))
      .map((path) => fileRow("    ", escapeLineValue(path)));
    const advisories = rankAdvisories(group.advisories ?? []).map(
      (advisory) => {
        const lines: string[] = [];
        const matched = new Map<string, FileMatch[]>();
        const fixes = new Set<string>();
        const { id } = advisory;
        const reference = publications.references(
          id,
          advisory.advisoryPublications,
        );
        lines.push(...bundledAdvisoryLines(advisory, reference));
        // An affected advisory whose check is incomplete takes its reason from
        // the gap about the same advisory; a complete one is settled.
        if (advisory.assessmentComplete === false) {
          // Every gap counts here, including one left out of the undecided
          // list because all of its advisories are affected. A component gap
          // explains only the rows of its component, version and platform.
          // Gaps about this advisory alone come before grouped ones.
          const applies = (entry: VulnerabilityCoverageGap): boolean =>
            !entry.component || gapIsAbout(entry, group);
          const explanations = new Set(
            [
              ...gaps.filter((entry) => entry.advisoryId === id),
              ...gaps.filter(
                (entry) =>
                  entry.advisoryId !== id && entry.advisoryIds?.includes(id),
              ),
            ]
              .filter(applies)
              .map(
                (entry) =>
                  `      Check incomplete: ${sanitizeProse(entry.message)} ${sanitizeProse(entry.nextStep)}`,
              ),
          );
          lines.push(
            ...(explanations.size ? explanations : ["      Check incomplete."]),
          );
        }
        lines.push(
          ...findingAnalysisLines(
            findingAnalysisRows(advisory.analysis, {
              verbose,
              unavailable: !!advisory.analysisError,
              listedUrls: new Set(
                advisory.advisoryPublications?.map(({ url }) => url),
              ),
            }),
            (label) => `      ${label.padEnd(8)} `,
            width,
          ),
        );
        for (const match of advisory.matches ?? []) {
          for (const member of match.members) {
            const path = escapeLineValue(member.path);
            matched.set(path, [
              ...(matched.get(path) ?? []),
              {
                symbols: member.symbols.length,
                publisher:
                  match.sourcePublisher && publisherName(match.sourcePublisher),
              },
            ]);
          }
          if (match.replacement)
            fixes.add(
              `      Verified fix for this advisory on ${platform}: ${sanitizeIdentity(match.replacement.version)}.`,
            );
        }
        return {
          id,
          lines,
          note: "",
          matched: new Map(
            [...matched].map(([path, matches]) => [path, fileNotes(matches)]),
          ),
          files: [] as FileRow[],
          fixes: [...fixes],
        };
      },
    );
    // Files that every advisory matches are listed once, above them. Files
    // that none matches take that place when there are any. A file names the
    // publishers whose records match it. When these differ only by advisory,
    // the file has the most common ones and the other advisories name theirs.
    // When they differ by file too, or one advisory has none, each advisory
    // lists its own files.
    const [first, ...others] = advisories;
    const common =
      first && !unmatched.length
        ? [...first.matched].filter(([path, { symbols }]) =>
            others.every(
              ({ matched }) => matched.get(path)?.symbols === symbols,
            ),
          )
        : [];
    const uniform = common.filter(([path, { publishers }]) =>
      others.every(
        ({ matched }) => matched.get(path)?.publishers === publishers,
      ),
    );
    const own = advisories.map(({ matched }) => [
      ...new Set([...matched.values()].map(({ publishers }) => publishers)),
    ]);
    const byAdvisory =
      uniform.length < common.length &&
      own.every(([publishers, ...more]) => publishers && !more.length);
    const usual = byAdvisory
      ? [
          ...groupBy(own.flat(), (publishers) => publishers ?? "").values(),
        ].sort((a, b) => b.length - a.length)[0]?.[0]
      : undefined;
    const shared = byAdvisory
      ? common.map(([path, notes]) =>
          fileRow("    ", path, { ...notes, publishers: usual }),
        )
      : uniform.map(([path, notes]) => fileRow("    ", path, notes));
    const above = new Set(
      (byAdvisory ? common : uniform).map(([path]) => path),
    );
    for (const [index, advisory] of advisories.entries()) {
      const publishers = byAdvisory ? own[index]?.[0] : undefined;
      if (publishers && publishers !== usual)
        advisory.note = ` | ${matchedFrom(publishers)}`;
      advisory.files = [
        ...[...advisory.matched]
          .filter(([path]) => !above.has(path))
          .map(([path, notes]) => fileRow("      ", path, notes)),
        ...advisory.fixes.map((line) => ({ line, notes: [] })),
      ];
    }
    return {
      group,
      platform,
      artifact: several.has(group.platform)
        ? sanitizeIdentity(group.artifactPath)
        : undefined,
      summary,
      unmatched,
      shared,
      advisories,
    };
  });
  // Wheels with the same result share a block. A check, origin or file that
  // only some of them have names those.
  const printed: PrintedFiles = new Map();
  const listedOrigins = new Set<string>();
  const same = groupBy(blocks, ({ group, summary, advisories }) => [
    group.component,
    group.componentVersion,
    summary,
    advisories.map(({ lines, note }) => [lines, note]),
  ]);
  return [...same.values()]
    .flatMap((wheels) =>
      new Set(wheels.map(({ platform }) => platform)).size === wheels.length
        ? [wheels]
        : wheels.map((wheel) => [wheel]),
    )
    .flatMap((wheels) => {
      const [first] = wheels;
      if (!first) return [];
      const { group, summary } = first;
      const platforms = wheels.map(({ platform }) => platform);
      const own = wheels.map((wheel) => wheel.group);
      // A row of the same library can have the same files, such as one for
      // an optional feature. They are listed once.
      const fileRows = wheels.map((wheel) => [
        ...wheel.unmatched,
        ...wheel.shared,
      ]);
      const above = listedAbove(
        fileRows.flatMap((rows, at) =>
          rows.map(({ line, notes }) => ({
            key: JSON.stringify([
              group.component,
              group.componentVersion,
              wheels[at]?.group.artifactPath,
              platforms[at],
              line,
            ]),
            notes: notes.join("; "),
          })),
        ),
        printed,
      );
      const repeated = above !== undefined;
      const [counts, basis] = summary;
      const header = `  ${sanitizeProse(group.component)} ${sanitizeIdentity(group.componentVersion)} (${platforms.join(", ")}) | ${counts}${above ?? ""} | ${basis}`;
      // A file that an origin lists has its match there.
      const notes = new Map(
        fileRows.flatMap((rows, at) =>
          rows.flatMap(({ path, notes }): [string, readonly string[]][] =>
            path ? [[fileKey(own[at]?.platform ?? "", path), notes]] : [],
          ),
        ),
      );
      const origins = repeated
        ? []
        : withRowOrigins(own, coverage).filter((entry) => {
            const key = JSON.stringify(entry);
            return !listedOrigins.has(key) && listedOrigins.add(key);
          });
      const placed = filesOfOnePackage(origins);
      return [
        wheels.length === 1 && first.artifact
          ? `${header} | artifact ${first.artifact}`
          : header,
        ...(wheels.length > 1
          ? wheels.flatMap(({ platform, artifact }) =>
              artifact ? `    Artifact (${platform}): ${artifact}` : [],
            )
          : []),
        ...mergedOriginLines(origins, "    ", notes),
        ...componentCheckLines(checksOf(checks, groups, own), true, own),
        ...(repeated
          ? []
          : wheelFiles(
              fileRows.map((rows, at) =>
                rows.filter(
                  ({ path }) =>
                    !path ||
                    !placed.has(fileKey(own[at]?.platform ?? "", path)),
                ),
              ),
              platforms,
            )),
        ...described.lines(
          `${sanitizeProse(group.component)} ${sanitizeIdentity(group.componentVersion)}`,
          first.advisories.map(({ id, lines, note }, index) => ({
            id,
            lines,
            note,
            files: wheelFiles(
              wheels.map((wheel) => wheel.advisories[index]?.files ?? []),
              platforms,
            ),
          })),
        ),
      ];
    });
}

/** One publisher's record of an advisory matching a file. */
interface FileMatch {
  symbols: number;
  publisher: string | undefined;
}

/** What a file row says about its matches. */
interface FileNotes {
  /** Matching symbols, with publishers where their counts differ. */
  symbols: string;
  /** Unset when `symbols` names them, or the response has none. */
  publishers: string | undefined;
}

/** A row of a wheel's file list; only file rows have notes. */
interface FileRow {
  line: string;
  path?: string;
  notes: string[];
}

/** The notes on each row printed for a file of a wheel. */
type PrintedFiles = Map<string, Set<string>>;

/**
 * Points to the rows above when they have all of a group's files. Notes that
 * differ from those rows move into the pointer, if all of the files have the
 * same. Otherwise the files get their own rows, recorded in `printed`.
 */
function listedAbove(
  files: readonly { key: string; notes: string }[],
  printed: PrintedFiles,
): string | undefined {
  const [first] = files;
  if (first && files.every(({ key }) => printed.has(key))) {
    const known = files.every(({ key, notes }) => {
      const rows = printed.get(key);
      return rows?.size === 1 && rows.has(notes);
    });
    if (known) return " (listed above)";
    if (first.notes && files.every(({ notes }) => notes === first.notes))
      return ` (listed above; ${first.notes})`;
  }
  for (const { key, notes } of files)
    printed.set(key, (printed.get(key) ?? new Set()).add(notes));
  return undefined;
}

const matchedFrom = (publishers: string): string =>
  `matched from ${publishers}`;

function fileNotes(matches: readonly FileMatch[]): FileNotes {
  const counts = [...groupBy(matches, ({ symbols }) => symbols).values()]
    .map((same) => ({
      symbols: same[0]?.symbols ?? 0,
      publishers: [...new Set(same.flatMap(({ publisher }) => publisher ?? []))]
        .sort()
        .join(", "),
    }))
    .sort((a, b) => b.symbols - a.symbols);
  const label = (n: number): string =>
    `${n} matching ${n === 1 ? "symbol" : "symbols"}`;
  const [only, ...more] = counts;
  if (only && !more.length)
    return {
      symbols: only.symbols ? label(only.symbols) : "",
      publishers: only.publishers || undefined,
    };
  return {
    symbols: counts
      .map(({ symbols, publishers }) =>
        publishers ? `${label(symbols)} from ${publishers}` : label(symbols),
      )
      .join("; "),
    publishers: undefined,
  };
}

function fileRow(indent: string, path: string, notes?: FileNotes): FileRow {
  return {
    line: `${indent}File: ${path}`,
    path,
    notes: [
      ...(notes?.symbols ? [notes.symbols] : []),
      ...(notes?.publishers ? [matchedFrom(notes.publishers)] : []),
    ],
  };
}

/** A file row has one parenthetical: the wheels it is in, then its matches. */
function fileLine(
  { line, notes }: FileRow,
  platforms: readonly string[] = [],
): string {
  const all = [...(platforms.length ? [platforms.join(", ")] : []), ...notes];
  return all.length ? `${line} (${all.join("; ")})` : line;
}

/** Each wheel's file rows once, naming the wheels unless all have the row. */
function wheelFiles(
  files: readonly (readonly FileRow[])[],
  platforms: readonly string[],
): string[] {
  const rows = groupBy(
    files.flatMap((own, at) =>
      own.map((row) => ({ row, platform: platforms[at] ?? "" })),
    ),
    ({ row }) => row,
  );
  return [...rows.values()].flatMap((same) => {
    const [first] = same;
    if (!first) return [];
    const owners = [...new Set(same.map(({ platform }) => platform))];
    return fileLine(
      first.row,
      owners.length === platforms.length || !isFileRow(first.row.line)
        ? []
        : owners,
    );
  });
}

function advisoriesOf(
  groups: readonly LeanBundledAdvisoryGroup[],
): LeanBundledAdvisory[] {
  return groups.flatMap((group) => group.advisories ?? []);
}

/** Render each backend group with the evidence that supports its applicability. */
function formatBundledGroups(
  payload: LeanVulnerabilityReport,
  groups: readonly LeanBundledAdvisoryGroup[],
  /** Checks about these components that name no advisory. */
  checks: readonly VulnerabilityCoverageGap[],
  /** The checks that the report's own component rows print. */
  listedGaps: readonly VulnerabilityCoverageGap[],
  /** The outcome in the report's opening. */
  opening: ReturnType<typeof packageUpgrades>,
  verbose: boolean,
  width: number,
  publications: AdvisoryPublicationLinks,
  surface: VulnerabilitiesTextSurface,
): string | undefined {
  if (!groups.length) return undefined;
  const lines = ["Affected bundled components"];
  const grouped = new Map<string, LeanBundledAdvisoryGroup[]>();
  for (const group of groups) {
    const rows = grouped.get(group.component) ?? [];
    rows.push(group);
    grouped.set(group.component, rows);
  }
  // The library with the most severe advisory leads.
  const byComponent = new Map(
    [...grouped].sort(([, a], [, b]) =>
      compareLibraries(advisoriesOf(a), advisoriesOf(b)),
    ),
  );
  const guidance = payload.bundledUpgradeGuidance;
  const gaps = guidance?.coverageGaps ?? [];
  const gapLines = new Map<string | undefined, string[]>();
  const gapIds = new Set<string>();
  let truncated = false;
  for (const gap of gaps) {
    // Guidance gaps have no component field. Only attach one when its IDs
    // identify a single component across all installed artifacts.
    const ids = gap.advisoryId
      ? [gap.advisoryId]
      : (gap.sampleAdvisoryIds ?? []);
    for (const id of ids) gapIds.add(id);
    if (gap.advisoryCount && gap.advisoryCount > ids.length) truncated = true;
    const owners = [...byComponent].filter(
      ([, rows]) =>
        ids.length &&
        ids.every((id) =>
          rows.some((row) => row.advisories?.some((a) => a.id === id)),
        ),
    );
    const owner = owners.length === 1 ? owners[0]?.[0] : undefined;
    const component =
      !gap.advisoryCount || gap.advisoryCount === ids.length
        ? owner
        : undefined;
    if (!verbose) continue;
    const entries = gapLines.get(component) ?? [];
    const subject = gap.advisoryId
      ? `${sanitizeIdentity(gap.advisoryId)}. `
      : "";
    const note = verboseRetryNote(gap);
    const retry = note ? ` ${sanitizeIdentity(note)}` : "";
    const partial = guidance?.upstreamReleases.some(
      (release) =>
        release.component === component &&
        release.advisoryIds.some((id) => ids.includes(id)),
    );
    const label = component && !partial ? "Not determined" : "Incomplete check";
    entries.push(
      `${label}: ${subject}${sanitizeProse(gap.message ?? "")} ${sanitizeProse(gap.nextStep ?? "")}${retry}`,
    );
    gapLines.set(component, entries);
  }
  const platforms = new Set(groups.map((row) => bundledPlatform(row.platform)));
  // One affected platform is in the heading. A platform is checked when it
  // has any result, affected or not.
  const checked =
    platforms.size === 1
      ? checkedPlatforms(groups)
      : checkedPlatforms(groups, payload.summary.componentCoverage);
  const scope = upgradeScope(groups, guidance);
  const wheels = upgradePlatforms(groups, scope.candidates);
  const comparedComponents = new Set(
    (wheels.length
      ? wheels.flatMap((wheel) => wheel.groups)
      : scope.compared
    ).map((g) => g.component),
  );
  const upstream =
    guidance && !verbose
      ? upstreamFixes(
          guidance,
          // Most severe component first, which orders the verdicts.
          advisoriesByComponent(
            [...byComponent.values()].flat(),
            (group) => group.advisories?.map(({ id }) => id) ?? [],
          ),
          !!opening?.verified,
        )
      : undefined;
  if (!verbose) {
    lines[0] = bundledHeading("Affected bundled components", platforms);
    lines.push(
      ...vendorPatchCaveat(byComponent, payload.summary.componentCoverage),
      ...everyPlatformLines(
        [...byComponent.values()].flatMap((rows) =>
          platformRows(rows, ({ advisories }) => advisories ?? []).map(
            ({ row }) => platformNames(row, checked),
          ),
        ),
      ),
    );
  }
  const described = new DescribedAdvisories(payload.advisories);
  if (verbose) lines.push(...artifactLines(groups, platforms.size));
  const several = new Set(
    [...groupBy(groups, ({ platform }) => platform)].flatMap(([, own]) =>
      new Set(own.map(({ artifactPath }) => artifactPath)).size > 1
        ? own.slice(0, 1).map(({ platform }) => platform)
        : [],
    ),
  );
  let lastReleaseEnd = 0;
  for (const [component, rows] of byComponent) {
    const releases =
      guidance?.upstreamReleases.filter((r) => r.component === component) ?? [];
    releases.sort(compareUpstreamReleases);

    if (!verbose) {
      const upstreamOf = upstream?.counts(component);
      const severities = (row: LeanBundledAdvisoryGroup) =>
        row.advisories ?? [];
      for (const { row: version, folded } of platformRows(rows, severities)) {
        const all = [...version, ...folded.flat()];
        lines.push(
          ...compactComponent(
            version,
            rowOriginLabels(all, payload.summary.componentCoverage),
            platformNames(version, checked),
            upstreamOf,
          ),
          ...componentCheckLines(checksOf(checks, groups, all), false, all),
          ...foldedLines(version, folded, severities, upstreamOf),
        );
      }
      continue;
    }
    const upgrades =
      guidance &&
      (comparedComponents.has(component) ||
        guidance.status === "NO_NEWER_STABLE_RELEASE")
        ? upgradeLines(
            payload.name,
            component,
            { ...guidance, candidates: scope.candidates },
            scope.platforms,
            wheels,
            !!opening,
          )
        : [];
    lines.push(
      ...formatBundledArtifacts(
        rows,
        publications,
        verbose,
        width,
        payload.summary.coverageGaps ?? [],
        checks,
        payload.summary.componentCoverage,
        described,
        several,
      ),
    );
    const incomplete = gapLines.get(component) ?? [];
    if (!releases.length && !incomplete.length) {
      lines.push(...upgrades);
      continue;
    }
    lines.push(...formatUpstreamReleases(component, releases, incomplete));
    // Git-derived findings can lack a release check. A sampled gap might
    // cover the remaining IDs, so only list them when the IDs are complete.
    if (!truncated) {
      const remaining = new Set(
        rows.flatMap((row) => row.advisories?.map((a) => a.id) ?? []),
      );
      for (const release of releases)
        for (const id of release.advisoryIds) remaining.delete(id);
      for (const id of gapIds) remaining.delete(id);
      if (remaining.size)
        lines.push(
          `    No release result: ${[...remaining].map((id) => sanitizeIdentity(id)).join(", ")}`,
        );
    }
    if (upgrades.length) lines.push(...upgrades);
    else if (releases.length && guidance?.status !== "NO_NEWER_STABLE_RELEASE")
      lastReleaseEnd = lines.length;
  }
  if (lastReleaseEnd)
    lines.splice(
      lastReleaseEnd,
      0,
      "    An upstream fix helps only once this package ships a build that includes it.",
    );

  lines.push(...(upstream?.verdicts ?? []));
  for (const gap of gapLines.get(undefined) ?? []) lines.push(`  ${gap}`);
  const wrapped = lines.flatMap((line) =>
    wrapCoverageLines(line, (part) => wrapTerminalProse(part, width)),
  );
  const blocks = verbose
    ? upgradeCheckBlocks(
        payload.name,
        scope.candidates.map(({ version }, index) => ({
          version,
          results: wheels.flatMap((wheel) => {
            const view = wheel.candidates[index];
            if (!view) return [];
            const { added } = compareUpgrade(
              payload.name,
              installedOn(wheel),
              view,
            );
            return {
              ...view,
              platform: upgradePlatformNames([wheel], wheels),
              added,
            };
          }),
        })),
        surface,
        {
          name: `${payload.name} ${payload.version ?? ""}`.trim(),
          where: "below",
          rows: payload.summary.componentCoverage ?? [],
          gaps: listedGaps,
        },
      )
    : [];
  // These blocks hold component reasons, which hang as they do elsewhere.
  for (const block of blocks)
    wrapped.push(
      "",
      ...block.flatMap((line) =>
        wrapCoverageLines(line && `  ${line}`, (part, hang) =>
          wrapTerminalProse(part, width, hang),
        ),
      ),
    );
  const text = wrapped.join("\n");
  const sources = payload.bundledSourceDetails?.length
    ? formatPackageSourceDetails(
        payload.bundledSourceDetails.map((entry) => ({
          ...entry,
          unlinked: false,
          assessmentLabel: "Affects a bundled component",
        })),
        width,
      )
    : undefined;
  return sources ? `${text}\n\n${sources}` : text;
}

/**
 * Where a component's vendor patches were not checked, from the backend's
 * member counts on its component rows; text does no arithmetic. Without a
 * counted row at any of the component's coordinates, `component` when the
 * backend flagged it at each of them. Otherwise each version with a platform
 * whose row counts unchecked members, or that has no counted row and a
 * flagged group. `details` names the platforms where they differ, and
 * `1 of 2 files` when the row counts other members as checked.
 */
function uncheckedVendorPatches(
  groups: readonly (OriginCoordinate & { uncertaintyFlags: string[] })[],
  coverage: readonly VulnerabilityComponentCoverage[] | undefined,
): "component" | { version: string; details: string[] }[] | undefined {
  const flagged = (entries: readonly { uncertaintyFlags: string[] }[]) =>
    entries.some((group) =>
      group.uncertaintyFlags.includes("DOWNSTREAM_PATCH_STATE"),
    );
  const countedAt = (entries: readonly OriginCoordinate[]) =>
    rowsAt(entries, coverage).find(
      (row) =>
        row.memberCount !== undefined &&
        row.uncheckedVendorPatchMemberCount !== undefined,
    );
  const coordinates = groupBy(groups, (g) => [g.componentVersion, g.platform]);
  if (!countedAt(groups) && [...coordinates.values()].every(flagged))
    return "component";
  // The files not checked on one platform: undefined when none are.
  const files = (
    entries: readonly (OriginCoordinate & { uncertaintyFlags: string[] })[],
  ): string | undefined => {
    const row = countedAt(entries);
    if (!row) return flagged(entries) ? "" : undefined;
    const unchecked = row.uncheckedVendorPatchMemberCount ?? 0;
    const members = row.memberCount ?? 0;
    if (!unchecked) return undefined;
    return unchecked < members ? `${unchecked} of ${members} files` : "";
  };
  const versions = new Map<string, string[]>();
  for (const row of mergePlatforms(groups, (scope) => files(scope) ?? null)) {
    const version = row[0]?.componentVersion ?? "";
    const own = files(row);
    if (own === undefined) continue;
    const names = platformNames(
      row,
      checkedPlatforms(groups.filter((g) => g.componentVersion === version)),
    );
    versions.set(version, [
      ...(versions.get(version) ?? []),
      [names, own].filter(Boolean).join(", "),
    ]);
  }
  return versions.size
    ? [...versions].map(([version, details]) => ({ version, details }))
    : undefined;
}

const BUNDLED_MATCH_WORDING = new Map([
  ["LINKED_CODE", "linked into the binary"],
  ["VERIFIED_NESTED_PACKAGE", "nested package verified"],
  ["DECLARED_SOURCE_RELEASE", "package declares this source release"],
  ["VERIFIED_NATIVE_IDENTITY", "identified from the binary"],
]);

const BUNDLED_FLAG_WORDING = new Map([
  ["DOWNSTREAM_PATCH_STATE", "vendor patches not checked"],
  [
    "OPTIONAL_FEATURE_APPLICABILITY",
    "requires an optional feature that may be disabled",
  ],
]);

/** Package presentation owns group order; raw source JSON remains in backend order. */
function sourceReportDisplay(
  report: VulnerabilityReport,
  payload: LeanVulnerabilityReport,
): PackageSourceDetailDisplay[] {
  const positions = new Map<string, number>();
  payload.advisories?.forEach((advisory, index) => {
    for (const id of [advisory.id, ...(advisory.aliases ?? [])])
      if (id) positions.set(id, index);
  });
  // Reports follow the order of the findings. A finding has one or more, all
  // with its ID, so a report that is not of the next finding is of the last one.
  const rows = report.security?.vulnerabilities ?? [];
  let next = 0;
  return (report.sourceDetails ?? [])
    .map((entry, index) => {
      if (
        next < rows.length &&
        entry.advisoryId === (rows[next]?.osvId ?? null)
      )
        next++;
      const row = rows[next - 1];
      const keys = [row?.osvId, ...(row?.aliases ?? [])];
      const position = keys
        .map((id) => (id ? positions.get(id) : undefined))
        .find((value) => value !== undefined);
      const advisory = row ? buildAdvisory(row) : undefined;
      const assessment = advisory
        ? formatAdvisoryAssessment(
            advisory.assessmentStatus,
            advisory.affectsInspectedVersion,
          )
        : undefined;
      return {
        index,
        position: position ?? Number.MAX_SAFE_INTEGER,
        display: {
          ...entry,
          unlinked: position === undefined,
          ...(advisory
            ? {
                assessmentLabel: [severityColumnLabel(advisory), assessment]
                  .filter(Boolean)
                  .join("; "),
              }
            : {}),
        },
      };
    })
    .sort((a, b) => a.position - b.position || a.index - b.index)
    .map((row) => row.display);
}

/** Quote source IDs as shell arguments and keep options outside the positional separator. */
function advisoryReportCommand(id: string): string {
  return `githits vulns --verbose --json -- ${shellQuoteExact(id)}`;
}

function formatHeader(
  payload: LeanVulnerabilityReport,
  useColors: boolean,
): string {
  const name = colorize(sanitizeIdentity(payload.name), "bold", useColors);
  return payload.version === null
    ? `${name} | ${sanitizeIdentity(payload.registry)} (no release selected)`
    : `${name} @ ${sanitizeIdentity(payload.version)} | ${sanitizeIdentity(payload.registry)}`;
}

function formatFilterLines(
  filter: PackageVulnerabilitiesFilterEcho | undefined,
): string[] {
  if (!filter) return [];
  const lines: string[] = [];
  if (filter.advisoryScope) {
    lines.push(
      `Scope   ${sanitizeIdentity(formatAdvisoryScope(filter.advisoryScope))}`,
    );
  }
  if (filter.minSeverity) {
    lines.push(`Filter  severity >= ${sanitizeIdentity(filter.minSeverity)}`);
  }
  if (filter.includeWithdrawn === true) {
    lines.push("Filter  include withdrawn");
  }
  return lines;
}

/** Both list exclusions; `disputed` keeps those a package source opposes. */
function isNonAffectingScope(scope: string | undefined): boolean {
  return scope === "non_affecting" || scope === "disputed";
}

function formatAdvisoryScope(scope: string): string {
  if (scope === "non_affecting") return "non-affecting advisories only";
  if (scope === "disputed")
    return "non-affecting advisories a package source disputes";
  if (scope === "all") return "all advisories";
  return scope;
}

/** Advisories that affect the package itself. */
function affectedPackageCount({ summary }: LeanVulnerabilityReport): number {
  return summary.regularAffectedVulnerabilityCount ?? summary.total;
}

/**
 * The listed rows that `affectedPackageCount` counts. A scope, a filter or a
 * partial list can leave some out.
 */
function affectedPackageRows(payload: LeanVulnerabilityReport): LeanAdvisory[] {
  // Only affected rows carry fix evidence.
  return (payload.advisories ?? []).filter((row) => row.fixEvidence);
}

/** Every ID of an advisory, to compare it with another source's. */
export function advisoryNames(row: {
  id?: string;
  aliases?: readonly string[];
}): string[] {
  return [...(row.id ? [row.id] : []), ...(row.aliases ?? [])];
}

/** What is affected and how severe it is. */
function formatOpening(
  payload: LeanVulnerabilityReport,
  groups: readonly LeanBundledAdvisoryGroup[],
  open: { undecided: string | undefined; possible: number },
  useColors: boolean,
  width: number,
): string {
  const { summary } = payload;
  const advisories = groups.flatMap((group) => group.advisories ?? []);
  const affectedRows = affectedPackageRows(payload);
  const outcome =
    affectedOutcome({
      direct: affectedPackageCount(payload),
      directChecked:
        packageAssessed(payload.version, summary.assessmentStatus) &&
        summary.affectedVulnerabilityCount !== undefined &&
        // A severity filter counts only the package advisories it matches.
        !payload.filter?.minSeverity,
      directSpread: packageSpread(
        affectedRows.length === affectedPackageCount(payload)
          ? affectedRows.map((row) => ({
              isMalicious: row.isMalicious,
              severityScore: row.severity,
            }))
          : [],
      ),
      bundledIds: advisories.map(({ id }) => id),
      bundledSpread: severitySpread(advisories),
      ...open,
    }) ?? affectedVersion;
  const text = wrapTerminalProse(outcome, width).join("\n");
  // Colour reflects caller risk: yellow/warn when the inspected version
  // is affected; plain text when clean.
  return summary.affected === true ? colorize(text, "yellow", useColors) : text;
}

/** Severity counts of a package's own advisories, such as `1 critical, 2 high`. */
export function packageSpread(
  rows: readonly {
    isMalicious?: boolean;
    severityScore?: number | null;
  }[],
): string {
  const counts = computeBySeverity(
    rows.map(({ isMalicious, severityScore }) => ({
      isMalicious,
      severityScore: severityScore ?? undefined,
    })),
  );
  return severityCounts(BUCKET_ORDER.map((key) => [key, counts[key]]));
}

/** The undecided advisories the report lists. */
interface UndecidedTotals {
  /** Those of checks outside the component rows, listed with their reasons. */
  outsideListed: number;
  /** Findings in the selected scope. */
  listed: number;
  /** The findings that are only about bundled components. */
  listedBundled: number;
}

/** Scope totals and uncertainty, then any disputed exclusions to review. */
function formatAssessmentLines(
  payload: LeanVulnerabilityReport,
  /** Other lines already say what GitHits could not decide. */
  explained: boolean,
  undecided: UndecidedTotals,
  surface: VulnerabilitiesTextSurface,
  terminalWidth: number | undefined,
  /** The non-affecting count that the header already gives. */
  shownNonAffecting?: number,
): string[] {
  const disputed = payload.summary.nonAffectingDisagreementCount ?? 0;
  return [
    ...formatScopeTotals(
      payload,
      explained,
      undecided,
      surface,
      terminalWidth,
      shownNonAffecting,
    ),
    ...(disputed > 0
      ? disputedExclusionLines(
          disputed,
          payload.version,
          normaliseTerminalWidth(terminalWidth),
          {
            option:
              surface === "mcp"
                ? 'advisory_scope="disputed"'
                : "--scope disputed",
          },
        )
      : []),
  ];
}

/** Keep scope totals and uncertainty visible without repeating advisory detail. */
function formatScopeTotals(
  payload: LeanVulnerabilityReport,
  explained: boolean,
  undecided: UndecidedTotals,
  surface: VulnerabilitiesTextSurface,
  terminalWidth: number | undefined,
  shownNonAffecting?: number,
): string[] {
  const summary = payload.summary;
  const unknown = summary.unknownVulnerabilityCount ?? 0;
  const outside = summary.undecidedOutsideComponentsCount;
  if (outside !== undefined && (unknown > 0 || outside > 0)) {
    const width = normaliseTerminalWidth(terminalWidth);
    const selected = payload.filter?.advisoryScope === "unknown";
    const lines: string[] = [];
    // A report with checks or component rows explains its results there. No
    // total: it holds the combined undecided count, which can differ.
    if (
      !summary.coverageGaps?.length &&
      !summary.coverageGapCounts?.length &&
      !summary.componentCoverage?.length &&
      summary.nonAffectingVulnerabilityCount &&
      summary.nonAffectingVulnerabilityCount !== shownNonAffecting
    )
      lines.push(
        ...totalsLines({
          nonAffecting: summary.nonAffectingVulnerabilityCount,
          unknown: 0,
          nouns: ["advisory", "advisories"],
          subject: "this version",
          listing: false,
          surface,
          width,
        }),
      );
    if (selected && undecided.listed)
      lines.push(...wrapTerminalProse(listedUndecidedLine(undecided), width));
    // The list gives each ID, its reason and, in the CLI, its lookup.
    const below = undecided.outsideListed >= outside;
    const listable = !selected && unknown > 0;
    if (!outside || (below && (surface === "cli" || !listable))) return lines;
    const action =
      surface === "mcp" ? 'advisory_scope="unknown"' : "--scope unknown";
    const hint = listable
      ? `Use ${action} ${below ? "for severity and affected ranges" : "to list"}.`
      : "";
    return [
      ...lines,
      ...wrapTerminalProse(
        [undecidedOutsideStatement(outside), hint].filter(Boolean).join(" "),
        width,
      ),
    ];
  }
  const nonAffecting = summary.nonAffectingVulnerabilityCount ?? 0;
  const uncertainty = formatAssessmentUncertainty(
    payload.filter?.minSeverity && summary.assessmentStatus === "AFFECTED"
      ? undefined
      : summary.assessmentStatus,
    summary.total > 0,
  );
  if (unknown === 0 && uncertainty === undefined) {
    // The affected opening does not answer what this scope asked for.
    if (
      payload.filter?.advisoryScope !== "unknown" ||
      !summary.total ||
      outside !== 0
    )
      return [];
    // A severity filter also applies to the counts, so they can hide some.
    if (payload.filter.minSeverity)
      return ["No undecided advisories match the severity filter."];
    return nothingUnresolved(payload)
      ? ["No advisories are undecided for this version."]
      : [];
  }
  return totalsLines({
    nonAffecting,
    unknown,
    total:
      summary.regularAffectedVulnerabilityCount === undefined
        ? summary.allVulnerabilityCount
        : undefined,
    nouns: ["advisory", "advisories"],
    subject: "this version",
    listing: payload.filter?.advisoryScope === "unknown",
    uncertainty:
      summary.assessmentStatus !== "UNKNOWN"
        ? uncertainty
        : unknown || explained
          ? undefined
          : incompleteAssessment,
    surface,
    width: normaliseTerminalWidth(terminalWidth),
  });
}

/** How many undecided findings the scope lists, and which are only bundled. */
function listedUndecidedLine({
  listed,
  listedBundled,
}: UndecidedTotals): string {
  const count = `Showing ${listed} undecided ${listed === 1 ? "advisory" : "advisories"}`;
  if (!listedBundled) return `${count}.`;
  if (listed === 1) return `${count}, only for a bundled component.`;
  return `${count}, ${listedBundled === listed ? "" : `${listedBundled} of them `}only for bundled components.`;
}

/** Totals outside the listed findings, the undecided and how to list them. */
function totalsLines(options: {
  nonAffecting: number;
  unknown: number;
  total?: number;
  nouns: readonly [singular: string, plural: string];
  subject: string;
  /** The report already lists the undecided. */
  listing: boolean;
  uncertainty?: string;
  surface: VulnerabilitiesTextSurface;
  width: number;
}): string[] {
  const { nonAffecting, unknown, total } = options;
  const noun = (count: number): string => options.nouns[count === 1 ? 0 : 1];
  const counts: string[] = [];
  if (nonAffecting)
    counts.push(
      `${nonAffecting} ${noun(nonAffecting)} ${nonAffecting === 1 ? "does" : "do"} not affect ${options.subject}`,
    );
  if (unknown)
    counts.push(
      `${unknown}${nonAffecting ? "" : ` ${noun(unknown)}`} undecided`,
    );
  // A total equal to the one count shown adds nothing.
  const totals =
    total !== undefined && (unknown || total !== nonAffecting)
      ? ` (${total} in total)`
      : "";
  const sentences = counts.length ? [`${counts.join(", ")}${totals}.`] : [];
  if (unknown)
    sentences.push(
      options.listing
        ? "The reasons are below."
        : `Use ${options.surface === "mcp" ? 'advisory_scope="unknown"' : "--scope unknown"} to list the undecided.`,
    );
  if (options.uncertainty !== undefined) {
    const text = sanitizeProse(options.uncertainty);
    sentences.push(`${text.charAt(0).toUpperCase()}${text.slice(1)}.`);
  }
  return wrapFreeText(sentences.join(" "), options.width);
}

/** Scope totals and unknown follow-up for dependency reports. */
function formatAssessmentHintLines(
  counts: {
    affectedCount: number;
    nonAffectingCount?: number;
    unknownCount?: number;
    totalCount?: number;
    assessmentStatus?: string;
  },
  scope: AdvisoryScopeLabel,
  surface: VulnerabilitiesTextSurface,
  width: number,
): string[] {
  const unknown = counts.unknownCount ?? 0;
  const uncertainty = formatAssessmentUncertainty(
    counts.assessmentStatus,
    counts.affectedCount > 0,
  );
  if (unknown === 0 && uncertainty === undefined) return [];
  return totalsLines({
    nonAffecting: counts.nonAffectingCount ?? 0,
    unknown,
    total: counts.totalCount,
    // One advisory counts once for each resolved version it was checked for.
    nouns: ["advisory occurrence", "advisory occurrences"],
    subject: "the resolved versions",
    listing: scope === "unknown",
    uncertainty:
      counts.assessmentStatus !== "UNKNOWN"
        ? uncertainty
        : unknown
          ? undefined
          : incompleteAssessment,
    surface,
    width,
  });
}

export const portAssessmentWarning =
  "Port assessment incomplete. Check upstream evidence against your build.";

function incompleteDirectCheck(
  summary: LeanVulnerabilitySummary,
  affected: boolean,
): boolean {
  return (
    summary.assessmentComplete === false ||
    (summary.unknownVulnerabilityCount ?? 0) > 0 ||
    !isAssessmentStatusImplied(summary.assessmentStatus, affected)
  );
}

/**
 * Whether text can say that a release or package has none of something. An
 * empty list is not enough: a severity filter also applies to the counts, and a
 * complete assessment settles the package's findings, not advisories that are
 * open for a bundled component. A count that was not served proves nothing.
 */
function nothingUnresolved({
  filter,
  summary,
}: LeanVulnerabilityReport): boolean {
  return (
    !filter?.minSeverity &&
    summary.assessmentComplete === true &&
    summary.unknownVulnerabilityCount === 0 &&
    summary.undecidedOutsideComponentsCount === 0 &&
    !undecidedComponentRows(summary.componentCoverage ?? []).length
  );
}

/** What an empty advisory scope means when nothing is unresolved. */
const EMPTY_SCOPE: Partial<Record<AdvisoryScopeLabel, string>> = {
  non_affecting:
    "No known advisories affect this version; the package has no non-affecting advisories.",
  disputed:
    "No known advisories affect this version; no non-affecting advisory is disputed.",
  all: "No known advisories affect this version; the package has no known advisories.",
  unknown: "No known advisories affect this version, and none are undecided.",
};

function formatNoAffectedVulnerabilitiesLine(
  payload: LeanVulnerabilityReport,
  /** Bundled components have undecided advisories. */
  bundled: boolean,
): string {
  if (payload.summary.assessmentStatus === "UNSUPPORTED")
    return uncheckedPackage(true, bundled);
  if (
    !payload.version ||
    payload.summary.assessmentStatus === "NOT_ASSESSED" ||
    payload.summary.affectedVulnerabilityCount === undefined
  )
    return uncheckedPackage(false, bundled);
  if (reviewedFixNotice(payload.summary.assessmentReasons))
    return affectedVersion;
  const selectedAdvisoryCount = payload.advisories?.length ?? 0;
  if (incompleteDirectCheck(payload.summary, false)) {
    if (payload.upstreamAdvisories?.entries.length)
      return portAssessmentWarning;
    return noneConfirmed;
  }
  const scope = payload.filter?.advisoryScope;
  if (selectedAdvisoryCount > 0) {
    if (isNonAffectingScope(scope))
      return "No known advisories affect this version; non-affecting advisories are listed below.";
    if (scope === "all")
      return "No known advisories affect this version; package advisories are listed below.";
  }
  const empty = scope && EMPTY_SCOPE[scope];
  if (empty) return nothingUnresolved(payload) ? empty : noneConfirmed;
  if (payload.filter !== undefined) {
    return "No advisories matching the filter affect this version.";
  }
  const nonAffecting = payload.summary.nonAffectingVulnerabilityCount ?? 0;
  if (nonAffecting > 0) {
    const noun = nonAffecting === 1 ? "advisory" : "advisories";
    const verb = nonAffecting === 1 ? "does" : "do";
    return `No known advisories affect this version (${nonAffecting} ${noun} ${verb} not apply).`;
  }
  return noneKnown;
}

function formatSelectedAdvisoryCountLine(
  count: number,
  scope: string | undefined,
): string | undefined {
  if (scope === undefined) return undefined;
  const noun = count === 1 ? "advisory" : "advisories";
  if (scope === "non_affecting") {
    return `  showing ${count} non-affecting ${noun}`;
  }
  if (scope === "disputed") {
    return `  showing ${count} disputed non-affecting ${noun}`;
  }
  if (scope === "all") {
    return `  showing ${count} ${noun} across affected, non-affecting and unknown scopes`;
  }
  return undefined;
}

interface BreakdownPart {
  text: string;
  color?: "red";
}

function formatBreakdownParts(
  parts: readonly BreakdownPart[],
  useColors: boolean,
  terminalWidth: number | undefined,
): string {
  const width = normaliseTerminalWidth(terminalWidth);
  const lines: BreakdownPart[][] = [];
  let current: BreakdownPart[] = [];
  for (const part of parts) {
    const candidate = [...current, part].map(({ text }) => text).join(" | ");
    if (
      current.length === 0 ||
      measureTerminalWidth(`  ${candidate}`) <= width
    ) {
      current.push(part);
    } else {
      lines.push(current);
      current = [part];
    }
  }
  if (current.length > 0) lines.push(current);
  return lines
    .map(
      (line) =>
        `  ${line
          .map(({ text, color }) =>
            color ? colorize(text, color, useColors) : text,
          )
          .join(" | ")}`,
    )
    .join("\n");
}

// --------------------------------------------------------------------
// Advisory rendering
// --------------------------------------------------------------------

/** Compact text keeps full finding blocks for up to this many findings. */
export const FULL_FINDING_LIMIT = 3;

/** An advisory as text lists it. */
export interface ListedAdvisory extends LeanAdvisory {
  /** Why GitHits could not decide it, in place of the assessment reasons. */
  check?: string;
  /** What it shares with others, printed once above them. */
  heading?: string;
}

/** Rows without a heading come first, so that none reads as part of a group. */
function formatAdvisoryList(
  advisories: ListedAdvisory[],
  verbose: boolean,
  useColors: boolean,
  rangeLimit: number,
  surface: VulnerabilitiesTextSurface,
  terminalWidth: number | undefined,
  publicationLinks: AdvisoryPublicationLinks,
  shared = verbose ? sharedEvidenceContext(advisories) : undefined,
  releaseCheck = false,
  originDetails?: Set<string>,
): string {
  // Many findings become one row each: headline with fix, then title.
  const rows = !verbose && advisories.length > FULL_FINDING_LIMIT;
  const labelWidth = Math.max(
    ...advisories.map((a) => severityColumnLabel(a).length),
  );
  const lines: string[] = [];
  if (
    shared &&
    !shared.printed &&
    advisories.some(({ evidence }) =>
      evidence?.some((row) => sharesEvidence(shared, row)),
    )
  ) {
    shared.printed = true;
    lines.push(
      "Repository check referenced below:",
      ...[
        ...shared.context,
        ...(shared.evaluated ? [`Evaluated: ${shared.evaluated}`] : []),
      ].flatMap((line) =>
        wrapTerminalProse(
          `  ${line}`,
          normaliseTerminalWidth(terminalWidth),
          "    ",
        ),
      ),
      "",
    );
  }
  // Groups keep the order of the list, so the most severe leads.
  const groups = [
    ...groupBy(advisories, ({ heading }) => heading ?? "").values(),
  ].sort(([a], [b]) => Number(!!a?.heading) - Number(!!b?.heading));
  const headings = new Map(groups.map(([first]) => [first, first?.heading]));
  for (const advisory of groups.flat()) {
    const heading = headings.get(advisory);
    if (heading) {
      if (rows && lines.length) lines.push("");
      lines.push(
        ...wrapTerminalProse(
          heading,
          normaliseTerminalWidth(terminalWidth),
          "  ",
        ),
      );
    }
    const concise =
      releaseCheck &&
      !!advisory.fixEvidence &&
      advisory.assessmentComplete !== false;
    lines.push(
      ...citedAdvisoryLines(
        advisory,
        labelWidth,
        verbose,
        useColors,
        rangeLimit,
        surface,
        terminalWidth,
        publicationLinks,
        concise,
        rows,
        shared,
        originDetails,
      ),
    );
    if (!rows) lines.push("");
  }
  return lines.join("\n").trimEnd();
}

/** A batch's related advisories in the single report's shape and order. */
export function batchRelatedAdvisories(
  advisories: readonly VulnerabilityDetail[],
): LeanAdvisory[] {
  return advisories
    .map((advisory) => buildAdvisory(advisory))
    .sort(compareForText);
}

/**
 * Advisories that are not proven to apply to the package, for single reports
 * and batches. Each takes its reason from its check, and a reason that several
 * share heads the list.
 */
export function relatedAdvisoryLines(
  rows: readonly LeanAdvisory[],
  checks: Pick<ReturnType<typeof placeListedChecks>, "reasons" | "shared">,
  {
    verbose,
    useColors = false,
    surface,
    terminalWidth,
    links,
    evidence,
  }: {
    verbose: boolean;
    useColors?: boolean;
    surface: VulnerabilitiesTextSurface;
    terminalWidth: number | undefined;
    links: AdvisoryPublicationLinks;
    evidence?: SharedEvidence;
  },
): string[] {
  const width = normaliseTerminalWidth(terminalWidth);
  return [
    "Related vulnerabilities (package applicability unproved)",
    ...checks.shared.flatMap(({ guidance, ids }) => [
      ...wrapTerminalProse(`  ${guidance}`, width, "  "),
      ...advisoryIdLines(ids, "    ").flatMap((line) =>
        wrapTerminalProse(line, width, "    "),
      ),
      "",
    ]),
    formatAdvisoryList(
      rows.map((row, index) => ({
        ...row,
        check: checks.reasons[index] ?? (checks.shared.length ? "" : undefined),
      })),
      verbose,
      useColors,
      resolveAffectedRangesLimit(terminalWidth),
      surface,
      terminalWidth,
      links,
      evidence,
    ),
  ];
}

/**
 * One advisory block with its sources: a compact concise block names its
 * primary publication; any other block cites the shared sources section.
 */
function citedAdvisoryLines(
  advisory: ListedAdvisory,
  labelWidth: number,
  verbose: boolean,
  useColors: boolean,
  rangeLimit: number,
  surface: VulnerabilitiesTextSurface,
  terminalWidth: number | undefined,
  links: AdvisoryPublicationLinks,
  concise: boolean,
  row = false,
  sharedEvidence?: SharedEvidence,
  originDetails?: Set<string>,
): string[] {
  // A row is located by its ID; its publications stay in verbose output.
  if (row)
    return formatAdvisoryLines(
      advisory,
      labelWidth,
      verbose,
      useColors,
      rangeLimit,
      surface,
      terminalWidth,
      "",
      concise,
      true,
    );
  const primary =
    concise && !verbose && advisory.id
      ? primaryPublication(advisory.id, advisory.advisoryPublications)
      : undefined;
  const lines = formatAdvisoryLines(
    advisory,
    labelWidth,
    verbose,
    useColors,
    rangeLimit,
    surface,
    terminalWidth,
    primary ? "" : links.references(advisory.id, advisory.advisoryPublications),
    concise,
    false,
    sharedEvidence,
    originDetails,
  );
  if (primary) {
    const alias =
      primary.originalId !== advisory.id
        ? ` ${sanitizeIdentity(primary.originalId)}`
        : "";
    // The URL keeps the line when it fits; otherwise it takes its own row.
    const label = `    ${publisherName(primary.sourcePublisher)}${alias}`;
    const line = `${label}  ${primary.url}`;
    lines.push(
      ...(measureTerminalWidth(line) <= normaliseTerminalWidth(terminalWidth)
        ? [line]
        : [label, `      ${primary.url}`]),
    );
  }
  return lines;
}

/**
 * Batch findings reuse the report's layout and order: full blocks for a few
 * findings, otherwise one row each.
 */
export function formatAdvisoryBlocks(
  rows: readonly { advisory: ListedAdvisory; concise: boolean }[],
  verbose: boolean,
  surface: VulnerabilitiesTextSurface,
  terminalWidth: number,
  links: AdvisoryPublicationLinks,
): {
  rows: boolean;
  /** Findings in report order, each with its input position. */
  blocks: { index: number; lines: string[] }[];
} {
  const compactRows = !verbose && rows.length > FULL_FINDING_LIMIT;
  const visible = rows
    .map((row, index) => ({ ...row, index }))
    .sort((a, b) => compareForText(a.advisory, b.advisory));
  const labelWidth = Math.max(
    0,
    ...visible.map(({ advisory }) => severityColumnLabel(advisory).length),
  );
  const rangeLimit = resolveAffectedRangesLimit(terminalWidth);
  return {
    rows: compactRows,
    blocks: visible.map(({ advisory, concise, index }) => ({
      index,
      lines: citedAdvisoryLines(
        advisory,
        labelWidth,
        verbose,
        false,
        rangeLimit,
        surface,
        terminalWidth,
        links,
        concise,
        compactRows,
      ),
    })),
  };
}

function severityColumnLabel(advisory: LeanAdvisory): string {
  if (advisory.isMalicious === true) {
    if (advisory.severityLabel) return `MALWARE | ${advisory.severityLabel}`;
    return "MALWARE";
  }
  // Filling the column with "unrated" (dim) when the advisory has no
  // CVSS score beats an empty gutter — users immediately see the
  // advisory is present, just unbanded, rather than wondering why
  // the severity column is blank. Matches the header breakdown
  // label so the two surfaces share vocabulary.
  return advisory.severityLabel ?? "unrated";
}

/**
 * Backend (OSV upstream, in particular) occasionally ships a literal
 * "No summary available" string where a real summary would go. Strip
 * it so the terminal row doesn't render a non-informative sentence
 * and the JSON envelope doesn't leak a placeholder string to
 * agents. Absence of the field is the signal.
 */
export function isPlaceholderSummary(summary: string): boolean {
  return /^\s*no summary available\s*$/i.test(summary);
}

function severityColumnColor(
  advisory: LeanAdvisory,
  useColors: boolean,
  padded: string,
): string {
  if (!useColors) return padded;
  if (advisory.withdrawnAt !== undefined) return dim(padded, useColors);
  if (advisory.isMalicious === true) {
    return `${colorize(padded, "red", useColors)}`;
  }
  switch (advisory.severityLabel) {
    case "critical":
      return colorize(padded, "red", useColors);
    case "high":
      return colorize(padded, "yellow", useColors);
    case "medium":
      return colorize(padded, "yellow", useColors);
    case "low":
      return dim(padded, useColors);
    default:
      // Unrated advisories (no CVSS score) — the label was filled in
      // by severityColumnLabel; render it dim so it visually ranks
      // below banded rows.
      return dim(padded, useColors);
  }
}

function formatAdvisoryLines(
  advisory: ListedAdvisory,
  labelWidth: number,
  verbose: boolean,
  useColors: boolean,
  rangeLimit: number,
  surface: VulnerabilitiesTextSurface,
  terminalWidth: number | undefined,
  publications: string,
  concise: boolean,
  row = false,
  sharedEvidence?: SharedEvidence,
  originDetails?: Set<string>,
): string[] {
  const rawLabel = severityColumnLabel(advisory);
  const padded = rawLabel.padEnd(labelWidth);
  const colouredLabel = severityColumnColor(advisory, useColors, padded);

  const parts: string[] = [colouredLabel];
  if (advisory.id)
    parts.push(`${sanitizeIdentity(advisory.id)}${publications}`);
  const assessment =
    advisory.relationship === "RELATED"
      ? undefined
      : formatAdvisoryAssessment(
          advisory.assessmentStatus,
          advisory.affectsInspectedVersion,
        );
  // Verbose text has a row for every alias.
  if (concise && !verbose && advisory.aliases?.length) {
    const aliases = advisory.aliases.slice(0, 2).map(sanitizeIdentity);
    if (advisory.aliases.length > 2) {
      const more = advisory.aliases.length - 2;
      aliases.push(`+${more} ${more === 1 ? "alias" : "aliases"}`);
    }
    parts.push(aliases.join(", "));
  }
  // Rows mark only findings that do not affect this version.
  if (
    !concise &&
    assessment !== undefined &&
    !(row && assessment === "affects this version")
  )
    parts.push(`[${sanitizeIdentity(assessment)}]`);
  if (advisory.withdrawnAt) parts.push("[withdrawn]");
  if (!concise && !row && advisory.publishedAt)
    parts.push(sanitizeIdentity(advisory.publishedAt));
  const fixedIn = advisory.fixedIn?.map(sanitizeIdentity) ?? [];
  const width = normaliseTerminalWidth(terminalWidth);
  let headline = `  ${parts.join("  ")}`;
  // A row carries its fix, or without one the matched range, on the headline
  // when it fits. A range never stands alone, so a bound is not read as a fix.
  const matched = advisory.matchedAffectedVersionRanges?.map((range) =>
    range.startsWith("osv-invalid:")
      ? "(unevaluable source range)"
      : sanitizeIdentity(range),
  );
  let rowFix = false;
  if (row) {
    const fix = fixedIn.length
      ? `fixed in ${fixedIn.join(", ")}`
      : matched?.length
        ? `affected ${matched.join(", ")}${advisory.fixEvidence === "not_reported" ? ", no fix reported" : ""}`
        : advisory.fixEvidence === "not_reported"
          ? "no fix reported"
          : undefined;
    if (fix && measureTerminalWidth(`${headline}  ${fix}`) <= width) {
      headline += `  ${fix}`;
      rowFix = true;
    }
  }

  const lines = [headline];
  // Titles always get their own row so a list scans the same at any width.
  const summary = sanitizeProse(advisory.summary ?? "");
  if (summary)
    lines.push(
      ...wrapFreeText(
        summary,
        normaliseTerminalWidth(terminalWidth) - 4,
        "",
      ).map((line) => `    ${line}`),
    );
  const notice = reviewedFixNotice(advisory.assessmentReasons);
  if (notice)
    lines.push(
      ...wrapTerminalProse(
        "    " + notice,
        normaliseTerminalWidth(terminalWidth),
        "    ",
      ),
    );
  const reasons =
    advisory.check ??
    (advisory.heading
      ? ""
      : assessmentExplanations(advisory.assessmentReasons).join("; "));
  if (
    advisory.relationship !== "RELATED" &&
    (advisory.check || !advisory.heading) &&
    (advisory.assessmentComplete === false ||
      (assessment === "unknown" &&
        advisory.assessmentReasons?.length &&
        !reasons &&
        !notice))
  ) {
    lines.push(
      ...wrapTerminalProse(
        `    ${advisory.check || `${reasons || incompleteAssessment}.`}`,
        normaliseTerminalWidth(terminalWidth),
      ),
    );
  }

  // Detail rows hang under the headline; wrapped values align with the
  // value column. Lists keep each item whole; free text wraps by word.
  const detailWidth = verbose ? 12 : 8;
  const prefix = (label: string) => `    ${label.padEnd(detailWidth)} `;
  const pushRow = (label: string, value: string) => {
    lines.push(
      ...wrapDetailItems(
        prefix(label),
        value.split(" ").filter(Boolean),
        " ",
        width,
      ),
    );
  };
  const pushList = (label: string, items: readonly string[]) => {
    lines.push(...wrapDetailItems(prefix(label), items, ", ", width));
  };
  if (
    reasons &&
    (advisory.assessmentComplete !== false ||
      advisory.relationship === "RELATED") &&
    formatAdvisoryAssessment(
      advisory.assessmentStatus,
      advisory.affectsInspectedVersion,
    ) !== "affects this version"
  ) {
    pushRow("reason", reasons);
  }
  const showMatch =
    !row &&
    concise &&
    !!advisory.matchedAffectedVersionRanges?.length &&
    !advisory.affectedVersionRangesTruncated;
  if (
    !row &&
    !showMatch &&
    advisory.affectedRanges &&
    advisory.affectedRanges.length > 0
  ) {
    pushList(
      "affected",
      formatRangeList(
        advisory.affectedRanges.map((range) =>
          range.startsWith("osv-invalid:")
            ? "(unevaluable source range)"
            : range,
        ),
        verbose,
        useColors,
        rangeLimit,
        surface,
        advisory.affectedVersionRangesCount,
        advisory.affectedVersionRangesTruncated,
      ),
    );
  }
  if (
    !row &&
    formatAdvisoryAssessment(
      advisory.assessmentStatus,
      advisory.affectsInspectedVersion,
    ) === "affects this version" &&
    matched?.length &&
    (showMatch ||
      advisory.affectedVersionRangesTruncated ||
      matched.length !== advisory.affectedRanges?.length ||
      matched.some((range) => !advisory.affectedRanges?.includes(range)))
  ) {
    pushList(
      "matched",
      formatRangeList(
        matched.map((range) =>
          range.startsWith("osv-invalid:")
            ? "(unevaluable source range)"
            : range,
        ),
        verbose,
        useColors,
        rangeLimit,
        surface,
        undefined,
        undefined,
      ),
    );
  }
  // Otherwise the headline already names the fix or the matched range.
  if (!rowFix) {
    if (row && !fixedIn.length && matched?.length)
      pushList("affected", matched);
    if (fixedIn.length > 0) {
      const fixes = [...fixedIn];
      if (!row) fixes.push(`${fixes.pop()} (source-reported)`);
      pushList("fixed in", fixes);
    } else if (advisory.fixEvidence === "not_reported") {
      pushRow(
        "fix",
        matched?.some((range) => /<\s*\d/.test(range))
          ? "none reported (upper bound only)"
          : "none reported",
      );
    }
  }
  const sourceFix = advisory.verifiedSourceFix;
  if (sourceFix) {
    lines.push(
      ...wrapTerminalProse(
        `    Upstream fix verified in vcpkg source: ${sanitizeIdentity(sourceFix.version)}`,
        normaliseTerminalWidth(terminalWidth),
      ),
    );
    if (verbose) {
      if (sourceFix.candidateSourceSha)
        pushRow("source SHA", sanitizeIdentity(sourceFix.candidateSourceSha));
      if (sourceFix.fixSha)
        pushRow("fix SHA", sanitizeIdentity(sourceFix.fixSha));
    }
  }

  if (verbose) {
    if (advisory.aliases && advisory.aliases.length > 0) {
      pushList("aliases", advisory.aliases.map(sanitizeIdentity));
    }
    if (typeof advisory.severity === "number") {
      pushRow("severity", `${advisory.severity} (CVSS)`);
    }
    // A non-concise headline already shows the publication date.
    if (concise && advisory.publishedAt) {
      pushRow("published", sanitizeIdentity(advisory.publishedAt));
    }
    if (advisory.modifiedAt) {
      pushRow("modified", sanitizeIdentity(advisory.modifiedAt));
    }
    if (advisory.withdrawnAt) {
      pushRow("withdrawn", sanitizeIdentity(advisory.withdrawnAt));
    }
    if (advisory.isMalicious === true) {
      pushRow("malicious", "yes");
    }
  }

  lines.push(
    ...findingAnalysisLines(
      findingAnalysisRows(advisory.analysis, {
        verbose,
        unavailable: !!advisory.analysisError,
        listedUrls: new Set(
          advisory.advisoryPublications?.map(({ url }) => url),
        ),
      }),
      prefix,
      width,
    ),
  );
  if (verbose) {
    // Sources can report the same check twice; print each distinct row once.
    // The key is the full rendering, origin details included, so neither
    // hoisting nor an origin listed earlier merges distinct rows.
    const printed = new Set<string>();
    for (const evidence of advisory.evidence ?? []) {
      // Affected bundled evidence is listed with its component group. A
      // non-affecting bundled route, such as a distribution fix, has no group.
      if (
        evidence.kind === "BUNDLED_COMPONENT" &&
        evidence.assessmentStatus !== "NON_AFFECTING"
      )
        continue;
      const key = formatEvidenceLines(
        evidence,
        terminalWidth,
        undefined,
        new Set(),
      ).join("\n");
      if (printed.has(key)) continue;
      printed.add(key);
      lines.push(
        ...formatEvidenceLines(
          evidence,
          terminalWidth,
          sharedEvidence,
          originDetails,
        ),
      );
    }
  }
  return lines;
}

/**
 * Where and when an evidence row was checked: `Repository: ...` when it names
 * a repository, then `Checked: <time>; source <state>.` Either may be absent.
 */
function evidenceContext(evidence: VulnerabilityEvidence): string[] {
  const location = [
    evidence.repositoryUrl
      ? sanitizeIdentity(evidence.repositoryUrl)
      : undefined,
    evidence.commitSha
      ? `@${sanitizeIdentity(evidence.commitSha.slice(0, 12))}`
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  const proof =
    location && evidence.proofKind
      ? ` (${sanitizeProse(evidence.proofKind.replaceAll("_", " ").toLowerCase())})`
      : "";
  const state =
    evidence.sourceStale === null
      ? undefined
      : `source ${evidence.sourceStale ? "stale" : "current"}`;
  const check = evidence.checkedAt
    ? `Checked: ${formatClock(evidence.checkedAt)}${state ? `; ${state}` : ""}.`
    : state
      ? `Source check: ${state.slice("source ".length)}.`
      : undefined;
  return [
    ...(location ? [`Repository: ${location}${proof}`] : []),
    ...(check ? [check] : []),
  ];
}

interface SharedEvidence {
  context: string[];
  /** When most of the rows that share it were evaluated. */
  evaluated: string | undefined;
  /** An earlier list of the report has it. */
  printed: boolean;
}

function sharesEvidence(
  { context }: SharedEvidence,
  evidence: VulnerabilityEvidence,
): boolean {
  return (
    evidence.kind !== "BUNDLED_COMPONENT" &&
    evidenceContext(evidence).join("\n") === context.join("\n")
  );
}

/**
 * The repository context most evidence rows of a verbose report share, printed
 * once above its first list that has it, with their usual evaluation time. Rows that share it
 * point back to it and name only another time; other contexts stay on their
 * rows, and rows without one carry no pointer.
 */
function sharedEvidenceContext(
  advisories: readonly LeanAdvisory[],
): SharedEvidence | undefined {
  const counts = new Map<string, (string | undefined)[]>();
  for (const advisory of advisories)
    for (const evidence of advisory.evidence ?? []) {
      if (evidence.kind === "BUNDLED_COMPONENT") continue;
      const context = evidenceContext(evidence);
      // Only a repository location is worth hoisting.
      if (context[0]?.startsWith("Repository: ")) {
        const key = context.join("\n");
        counts.set(key, [
          ...(counts.get(key) ?? []),
          evidence.evaluatedAt ? formatClock(evidence.evaluatedAt) : undefined,
        ]);
      }
    }
  let shared: [string, (string | undefined)[]] | undefined;
  for (const entry of counts)
    if (entry[1].length > (shared?.[1].length ?? 1)) shared = entry;
  if (!shared) return undefined;
  const [context, times] = shared;
  const [usual] = [...groupBy(times, (time) => time ?? "").values()].sort(
    (a, b) => b.length - a.length,
  );
  return {
    context: context.split("\n"),
    evaluated: usual?.[0],
    printed: false,
  };
}

/** Human provenance stays concise; JSON retains exact revisions and digests. */
function formatEvidenceLines(
  evidence: VulnerabilityEvidence,
  terminalWidth: number | undefined,
  sharedContext?: SharedEvidence,
  originDetails?: Set<string>,
): string[] {
  const context = evidenceContext(evidence);
  const shared = !!sharedContext && sharesEvidence(sharedContext, evidence);
  const human = (value: string): string =>
    value === "NON_AFFECTING"
      ? "non-affecting"
      : sanitizeProse(value.replaceAll("_", " ").toLowerCase());
  const lines = [
    `    Evidence: ${human(evidence.kind)} | ${human(evidence.relationship)} | ${sanitizeIdentity(evidence.sourceId)} | ${human(evidence.assessmentStatus)}${evidence.complete ? "" : "; incomplete"}${shared ? " | repository check above" : ""}`,
  ];
  const artifact = evidence.bundledArtifact;
  // Bundled evidence reasons are backend prose, such as the distribution's
  // fixed release and publisher; print them as given.
  const reasons = artifact
    ? evidence.reasons.map(sanitizeProse)
    : assessmentExplanations(evidence.reasons);
  if (reasons.length) lines.push(`      Reason: ${reasons.join("; ")}`);
  else if (!evidence.complete && evidence.reasons.length)
    lines.push(`      Reason: ${incompleteAssessment}`);
  if (artifact) {
    lines.push(
      `      Component: ${sanitizeProse(artifact.component)} (${bundledPlatform(artifact.platform)}) | artifact ${sanitizeIdentity(artifact.path)} ${sanitizeIdentity(artifact.artifactDigest)}`,
    );
    // A receipt names its member's origins. Details listed elsewhere in the
    // report, or by an earlier receipt, are not repeated.
    for (const member of artifact.members) {
      const origins = member.distributionOrigins ?? [];
      const listed = origins.filter((origin) =>
        originDetails?.has(originKey(origin)),
      );
      const fresh = originDetails
        ? origins.filter((origin) => !originDetails.has(originKey(origin)))
        : [];
      for (const origin of fresh) originDetails?.add(originKey(origin));
      // A declaration beside the verified build the assessment used is kept
      // for reference, without the not-checked caveat.
      const reference = assessedWithVerifiedBuild(origins);
      lines.push(
        `      File: ${escapeLineValue(member.path)} (${sanitizeIdentity(member.version)})`,
        ...compactOriginLabels(originDetails ? listed : origins, reference).map(
          (label) => `        ${label}`,
        ),
        ...detailOriginLines(fresh, "        ", [member.path], reference),
      );
    }
  }
  for (const reference of evidence.supportingReferences ?? [])
    lines.push(`      Reference: ${sanitizeIdentity(reference)}`);
  if (!shared) lines.push(...context.map((line) => `      ${line}`));
  const evaluated = evidence.evaluatedAt && formatClock(evidence.evaluatedAt);
  if (evaluated && !(shared && evaluated === sharedContext.evaluated))
    lines.push(`      Evaluated: ${evaluated}`);
  if (evidence.withdrawnAt)
    lines.push(`      Source withdrawn: ${formatClock(evidence.withdrawnAt)}`);
  if (
    evidence.contentDigest !== null &&
    evidence.assessedContentDigest !== null &&
    evidence.contentDigest !== evidence.assessedContentDigest
  )
    lines.push("      Source content changed since assessment.");
  // File and reference rows stay whole so a path or link pastes as one line.
  return lines.flatMap((line) =>
    isFileRow(line) || line.startsWith("      Reference: ")
      ? [line]
      : wrapTerminalProse(line, normaliseTerminalWidth(terminalWidth)),
  );
}

/**
 * Cap the displayed affected-range list in compact mode so long-history
 * packages (e.g. `requests`) don't drown the advisory headline. Verbose
 * mode shows the full list — operators auditing a specific CVE still
 * get it with `-v`. JSON output is never truncated (machine consumers
 * need the full list).
 */
function formatRangeList(
  ranges: string[],
  verbose: boolean,
  useColors: boolean,
  limit: number,
  surface: VulnerabilitiesTextSurface,
  totalCount: number | undefined,
  backendTruncated: boolean | undefined,
): string[] {
  const safeRanges = ranges.map(sanitizeIdentity);
  const actualTotal = Math.max(
    totalCount ?? safeRanges.length,
    safeRanges.length,
  );
  const backendHidden =
    backendTruncated === true ? actualTotal - safeRanges.length : 0;
  if (verbose || safeRanges.length <= limit) {
    return backendHidden > 0
      ? [
          ...safeRanges,
          dim(`... (+${backendHidden} ranges omitted by service)`, useColors),
        ]
      : safeRanges;
  }
  const shown = safeRanges.slice(0, limit);
  const localHidden = safeRanges.length - limit;
  const localHint = surface === "mcp" ? "use verbose=true" : "use -v";
  const hintText =
    backendHidden > 0
      ? `... (+${localHidden} more with ${localHint}; +${backendHidden} omitted by service)`
      : `... (+${localHidden} more; ${localHint})`;
  return [...shown, dim(hintText, useColors)];
}

function sanitizeIdentity(value: string): string {
  return sanitizeTerminalText(value);
}

interface FormatTransitiveAuditOptions {
  verbose: boolean;
  useColors: boolean;
  surface: VulnerabilitiesTextSurface;
  terminalWidth?: number;
  includeWithdrawn: boolean;
  severityFiltered: boolean;
  filterHint?: string;
  publicationLinks: AdvisoryPublicationLinks;
}

interface TransitiveTextRow {
  registry: string;
  name: string;
  occurrence: LeanTransitiveVulnerabilityOccurrence;
}

function formatTransitiveAuditTerminal(
  audit: LeanTransitiveVulnerabilityAudit,
  fullAudit: NonNullable<VulnerabilityReport["transitive"]>,
  options: FormatTransitiveAuditOptions,
): string {
  const width = normaliseTerminalWidth(options.terminalWidth);
  const lines = ["Resolved dependencies"];
  const {
    occurrenceCount,
    affectedCount,
    totalPackagesAnalyzed: versions,
  } = audit.summary;
  const filteredZero = options.severityFiltered && affectedCount === 0;
  if (filteredZero) {
    const message =
      occurrenceCount === 0 &&
      !audit.summary.unknownCount &&
      !audit.summary.nonAffectingCount
        ? noDependencyMatch
        : "No affected dependency finding matches the severity filter.";
    lines.push(...wrapFreeText(message, width));
    if (options.filterHint)
      lines.push(...wrapFreeText(options.filterHint, width));
  }
  const summaryLine =
    filteredZero && occurrenceCount === 0
      ? `${versions} resolved package ${versions === 1 ? "version" : "versions"} checked.`
      : formatTransitiveSummaryLine(audit);
  lines.push(...wrapFreeText(summaryLine, width));

  const breakdown = formatTransitiveBreakdown(
    audit.summary,
    options.useColors,
    width,
  );
  if (breakdown) lines.push(breakdown);
  if (audit.advisoryScope !== "all")
    lines.push(
      ...formatAssessmentHintLines(
        audit.summary,
        audit.advisoryScope,
        options.surface,
        width,
      ),
    );
  if (
    audit.advisoryScope === "affected" ||
    audit.advisoryScope === "non_affecting"
  ) {
    const mixedRegistries =
      new Set(fullAudit.packages.map((pkg) => lowerRegistry(pkg.registry)))
        .size > 1;
    for (const pkg of [...fullAudit.packages].sort(compareTransitivePackages)) {
      if (pkg.unknownCount > 0) {
        const identity = mixedRegistries
          ? `${lowerRegistry(pkg.registry)}:${pkg.name}`
          : pkg.name;
        lines.push(
          ...wrapFreeText(
            `${sanitizeIdentity(identity)}: ${formatTransitiveCounts(pkg)}`,
            width - 2,
            "  ",
          ).map((line) => `  ${line}`),
        );
      }
    }
  }
  if (options.includeWithdrawn) {
    lines.push(
      ...wrapFreeText(
        "Dependency analysis excludes withdrawn advisories.",
        width,
        "  ",
      ),
    );
  }

  const rows = flattenTransitiveRows(audit);
  if (rows.length > 0) {
    lines.push("", ...formatTransitiveRows(rows, options));
  }

  return lines.join("\n");
}

function formatTransitiveSummaryLine(
  audit: LeanTransitiveVulnerabilityAudit,
): string {
  const summary = audit.summary;
  const scopeLabel =
    audit.advisoryScope === "unknown"
      ? "undecided"
      : audit.advisoryScope === "affected"
        ? "affected"
        : "non-affecting";
  const occurrenceNoun = `${scopeLabel} advisory ${summary.occurrenceCount === 1 ? "occurrence" : "occurrences"}`;
  const packageNoun =
    summary.packageCount === 1 ? "dependency package" : "dependency packages";
  const versionNoun =
    summary.totalPackagesAnalyzed === 1
      ? "resolved package version"
      : "resolved package versions";
  if (summary.occurrenceCount === 0) {
    if (audit.advisoryScope === "all")
      return `No advisory occurrences found. ${summary.totalPackagesAnalyzed} ${versionNoun} checked.`;
    return `No ${scopeLabel} advisory occurrences found; ${summary.totalPackagesAnalyzed} ${versionNoun} checked.`;
  }
  if (audit.advisoryScope === "all") {
    const unknownText =
      summary.unknownCount > 0 ? `, ${summary.unknownCount} undecided` : "";
    const noun = summary.occurrenceCount === 1 ? "occurrence" : "occurrences";
    return `${summary.occurrenceCount} advisory ${noun} (${summary.affectedCount} affected, ${summary.nonAffectingCount} non-affecting${unknownText}) in ${summary.packageCount} ${packageNoun}; ${summary.totalPackagesAnalyzed} ${versionNoun} checked.`;
  }
  return `${summary.occurrenceCount} ${occurrenceNoun} in ${summary.packageCount} ${packageNoun}; ${summary.totalPackagesAnalyzed} ${versionNoun} checked.`;
}

/** Complete backend totals, independent of the selected occurrence list. */
function formatTransitiveCounts(
  counts: TransitiveVulnerabilityAuditCounts,
): string {
  return `${counts.affectedCount} affected, ${counts.nonAffectingCount} not affecting, ${counts.unknownCount} undecided (${counts.totalCount} in total)`;
}

const TRANSITIVE_ROW_MARGIN = "  ";
const TRANSITIVE_COLUMN_SEPARATOR = "  ";
const TRANSITIVE_SEVERITY_LABEL_WIDTH = "critical".length;
const TRANSITIVE_COORDINATE_INDENT =
  TRANSITIVE_ROW_MARGIN.length +
  TRANSITIVE_SEVERITY_LABEL_WIDTH +
  TRANSITIVE_COLUMN_SEPARATOR.length;
const TRANSITIVE_DETAIL_LABEL_WIDTH = "advisory ranges".length;
const TRANSITIVE_COORDINATE_PREFIX = " ".repeat(TRANSITIVE_COORDINATE_INDENT);

function formatTransitiveBreakdown(
  summary: LeanTransitiveVulnerabilityAudit["summary"],
  useColors: boolean,
  terminalWidth: number,
): string | undefined {
  if (!summary.bySeverity) return undefined;
  const labels: Record<VulnBucket, string> = {
    malware: "MALWARE",
    critical: "critical",
    high: "high",
    medium: "medium",
    low: "low",
    unrated: "unrated",
  };
  const parts: BreakdownPart[] = [];
  for (const key of BUCKET_ORDER) {
    const count = summary.bySeverity[key];
    if (typeof count === "number" && count > 0) {
      const part = `${count} ${labels[key]}`;
      parts.push({
        text: part,
        color: key === "malware" ? "red" : undefined,
      });
    }
  }
  return parts.length > 0
    ? formatBreakdownParts(parts, useColors, terminalWidth)
    : undefined;
}

function flattenTransitiveRows(
  audit: LeanTransitiveVulnerabilityAudit,
): TransitiveTextRow[] {
  return audit.packages
    .flatMap((pkg) =>
      pkg.occurrences.map((occurrence) => ({
        registry: pkg.registry,
        name: pkg.name,
        occurrence,
      })),
    )
    .sort(compareTransitiveTextRows);
}

function compareTransitiveTextRows(
  a: TransitiveTextRow,
  b: TransitiveTextRow,
): number {
  const risk =
    transitiveRiskRank(b.occurrence) - transitiveRiskRank(a.occurrence);
  if (risk !== 0) return risk;
  const registry = compareStrings(a.registry, b.registry);
  if (registry !== 0) return registry;
  const name = compareStrings(a.name, b.name);
  if (name !== 0) return name;
  const version = compareStrings(
    a.occurrence.resolvedVersion,
    b.occurrence.resolvedVersion,
  );
  if (version !== 0) return version;
  const identity = compareStrings(
    transitiveAdvisoryIdentity(a.occurrence),
    transitiveAdvisoryIdentity(b.occurrence),
  );
  if (identity !== 0) return identity;
  return compareStrings(
    JSON.stringify(a.occurrence),
    JSON.stringify(b.occurrence),
  );
}

/** Every surface lists every selected transitive row. */
function formatTransitiveRows(
  rows: TransitiveTextRow[],
  options: FormatTransitiveAuditOptions,
): string[] {
  return rows.flatMap((row) => formatTransitiveOccurrence(row, options));
}

function formatTransitiveOccurrence(
  row: TransitiveTextRow,
  options: FormatTransitiveAuditOptions,
): string[] {
  const occurrence = row.occurrence;
  const label = transitiveSeverityColumnLabel(occurrence);
  const paddedLabel = label.padEnd(TRANSITIVE_SEVERITY_LABEL_WIDTH);
  const coordinate = `${sanitizeIdentity(row.name)}@${sanitizeIdentity(occurrence.resolvedVersion)}`;
  const identity = occurrence.id ? sanitizeIdentity(occurrence.id) : undefined;
  const headlineParts = [paddedLabel, coordinate];
  const assessment = formatAdvisoryAssessment(
    occurrence.assessmentStatus,
    occurrence.affectsResolvedVersion,
  );
  if (assessment !== undefined && assessment !== "affects this version")
    headlineParts.push(`[${sanitizeIdentity(assessment)}]`);
  if (identity) {
    const publications = options.publicationLinks.references(
      occurrence.id,
      occurrence.advisoryPublications,
    );
    headlineParts.push(`${identity}${publications}`);
  }
  let headline = `${TRANSITIVE_ROW_MARGIN}${headlineParts.join(TRANSITIVE_COLUMN_SEPARATOR)}`;
  // A compact affected row carries its fix, or without one the matched range,
  // on the headline when it fits; otherwise the detail rows below stay.
  let fixOnHeadline = false;
  if (!options.verbose && occurrence.affectsResolvedVersion) {
    const ranges =
      occurrence.matchedAffectedVersionRanges.map(sanitizeIdentity);
    const fix = occurrence.nearestFixedVersion
      ? `fix ${sanitizeIdentity(occurrence.nearestFixedVersion)}`
      : ranges.length
        ? `affected ${ranges.join(", ")}, no fix reported`
        : "no fix reported";
    const candidate = `${headline}${TRANSITIVE_COLUMN_SEPARATOR}${fix}`;
    if (
      measureTerminalWidth(candidate) <=
      normaliseTerminalWidth(options.terminalWidth)
    ) {
      headline = candidate;
      fixOnHeadline = true;
    }
  }
  const lines = formatTransitiveHeadline(
    headline,
    occurrence.summary,
    options.terminalWidth,
  );
  const coloredLabel = colorize(
    label,
    transitiveLabelColor(label),
    options.useColors,
  );
  const labelStart = lines[0]?.indexOf(paddedLabel) ?? 0;
  lines[0] = `${lines[0]?.slice(0, labelStart) ?? ""}${coloredLabel}${" ".repeat(paddedLabel.length - label.length)}${lines[0]?.slice(labelStart + paddedLabel.length) ?? ""}`;

  const notice = reviewedFixNotice(occurrence.assessmentReasons);
  if (notice)
    lines.push(...formatFreeDetail("reason", notice, options.terminalWidth));
  if (!occurrence.affectsResolvedVersion) {
    const reasons = assessmentExplanations(occurrence.assessmentReasons);
    if (
      !reasons.length &&
      occurrence.assessmentReasons?.length &&
      !notice &&
      occurrence.assessmentStatus === "UNKNOWN"
    )
      reasons.push(incompleteAssessment + ".");
    for (const reason of reasons)
      lines.push(...formatFreeDetail("reason", reason, options.terminalWidth));
  }
  if (occurrence.affectsResolvedVersion && !fixOnHeadline) {
    lines.push(
      ...formatAtomicDetail(
        "matched",
        occurrence.matchedAffectedVersionRanges,
        options.terminalWidth,
      ),
    );
    const nearest = occurrence.nearestFixedVersion
      ? sanitizeIdentity(occurrence.nearestFixedVersion)
      : "no higher fix reported";
    lines.push(
      ...formatFreeDetail("nearest fix", nearest, options.terminalWidth),
    );
  }
  if (occurrence.affectsResolvedVersion) {
    const higherFixesRepeatNearest =
      occurrence.fixVersionsAboveResolved.length === 1 &&
      occurrence.nearestFixedVersion !== undefined &&
      occurrence.fixVersionsAboveResolved[0] === occurrence.nearestFixedVersion;
    if (
      options.verbose &&
      occurrence.fixVersionsAboveResolved.length > 0 &&
      !higherFixesRepeatNearest
    ) {
      lines.push(
        ...formatAtomicDetail(
          "higher fixes",
          occurrence.fixVersionsAboveResolved,
          options.terminalWidth,
        ),
      );
    }
    if (
      options.verbose &&
      occurrence.aliases &&
      occurrence.aliases.length > 0
    ) {
      lines.push(
        ...formatAtomicDetail(
          "aliases",
          occurrence.aliases,
          options.terminalWidth,
        ),
      );
    }
  } else if (options.verbose) {
    if (occurrence.affectedRanges && occurrence.affectedRanges.length > 0) {
      lines.push(
        ...formatAtomicDetail(
          "advisory ranges",
          occurrence.affectedRanges,
          options.terminalWidth,
        ),
      );
    }
    if (occurrence.fixedIn && occurrence.fixedIn.length > 0) {
      lines.push(
        ...formatAtomicDetail(
          "advisory fixes",
          occurrence.fixedIn,
          options.terminalWidth,
        ),
      );
    }
    if (occurrence.aliases && occurrence.aliases.length > 0) {
      lines.push(
        ...formatAtomicDetail(
          "aliases",
          occurrence.aliases,
          options.terminalWidth,
        ),
      );
    }
  }
  return lines;
}

/** Titles take their own row under the coordinate, like direct advisories. */
function formatTransitiveHeadline(
  headline: string,
  summary: string | undefined,
  terminalWidth: number | undefined,
): string[] {
  const cleanSummary = summary ? sanitizeProse(summary) : "";
  if (!cleanSummary) return [headline];
  const width = normaliseTerminalWidth(terminalWidth);
  return [
    headline,
    ...wrapFreeText(cleanSummary, width - TRANSITIVE_COORDINATE_INDENT, "").map(
      (line) => `${TRANSITIVE_COORDINATE_PREFIX}${line}`,
    ),
  ];
}

/**
 * Wrap a labelled detail value: the first item follows the prefix, and
 * continuation rows align with the value column. Items are never split.
 */
function wrapDetailItems(
  prefix: string,
  items: readonly string[],
  separator: ", " | " ",
  width: number,
): string[] {
  if (items.length === 0) return [prefix.trimEnd()];
  const continuation = " ".repeat(measureTerminalWidth(prefix));
  const lines: string[] = [];
  let current = prefix;
  for (const [index, item] of items.entries()) {
    if (
      index === 0 ||
      measureTerminalWidth(`${current}${separator}${item}`) <= width
    ) {
      current += index === 0 ? item : `${separator}${item}`;
      continue;
    }
    lines.push(current.trimEnd());
    current = `${continuation}${item}`;
  }
  lines.push(current.trimEnd());
  return lines;
}

function formatAtomicDetail(
  label: string,
  values: readonly string[],
  terminalWidth: number | undefined,
): string[] {
  if (values.length === 0) return [];
  return wrapDetailItems(
    `${TRANSITIVE_COORDINATE_PREFIX}${label.padEnd(TRANSITIVE_DETAIL_LABEL_WIDTH)} `,
    values.map(sanitizeIdentity),
    ", ",
    normaliseTerminalWidth(terminalWidth),
  );
}

function formatFreeDetail(
  label: string,
  value: string,
  terminalWidth: number | undefined,
): string[] {
  return wrapDetailItems(
    `${TRANSITIVE_COORDINATE_PREFIX}${label.padEnd(TRANSITIVE_DETAIL_LABEL_WIDTH)} `,
    sanitizeProse(value).split(" ").filter(Boolean),
    " ",
    normaliseTerminalWidth(terminalWidth),
  );
}

function wrapFreeText(
  value: string,
  width: number,
  continuationPrefix = "  ",
): string[] {
  // Keep the native follow-up flag and its value on one line.
  const words = value.match(/--scope unknown|\S+/g) ?? [];
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0] ?? "";
  for (const word of words.slice(1)) {
    const candidate = `${current} ${word}`;
    if (measureTerminalWidth(candidate) <= width) {
      current = candidate;
    } else {
      lines.push(current);
      current = `${continuationPrefix}${word}`;
    }
  }
  lines.push(current);
  return lines;
}

function transitiveSeverityColumnLabel(
  occurrence: LeanTransitiveVulnerabilityOccurrence,
): string {
  if (occurrence.isMalicious === true) return "MALWARE";
  return occurrence.severityLabel ?? "unrated";
}

function transitiveLabelColor(label: string): "red" | "yellow" | "dim" {
  if (label === "MALWARE" || label === "critical") return "red";
  if (label === "high" || label === "medium") return "yellow";
  return "dim";
}

function normaliseTerminalWidth(width: number | undefined): number {
  if (width === undefined || !Number.isFinite(width)) return 80;
  return Math.max(20, Math.floor(width));
}

/**
 * Adaptive cap: wider terminals accommodate more ranges before the
 * row wraps awkwardly. These thresholds are empirical — 80 cols is
 * the lowest common default; ≥120 is a typical modern terminal; a
 * few ultrawide rigs justify more. Chosen to keep most rows on a
 * single visual line without truncating the advisory ID column.
 */
function resolveAffectedRangesLimit(terminalWidth: number | undefined): number {
  const cols = typeof terminalWidth === "number" ? terminalWidth : 80;
  if (cols >= 160) return 8;
  if (cols >= 120) return 6;
  return 4;
}

// --------------------------------------------------------------------
// Upgrade footer
// --------------------------------------------------------------------

/**
 * Review the verified version the report names first (`stated` by the bundled
 * sentence), else a sole useful bundled candidate, which is a review target only.
 */
export function upgradeReviewAction(
  payload: Pick<
    LeanVulnerabilityReport,
    "registry" | "name" | "version" | "upgradePaths"
  >,
  surface: VulnerabilitiesTextSurface,
  reviewTarget?: string,
  stated?: readonly string[],
): string | undefined {
  const { registry, name, version, upgradePaths = [] } = payload;
  if (!registry || !version) return undefined;
  const target = firstVerifiedVersion(upgradePaths, stated) ?? reviewTarget;
  if (surface === "cli")
    return `githits pkg upgrade-review ${shellQuoteExact(`${registry}:${name}@${version}`)} --to ${target === undefined ? "TARGET" : shellQuoteExact(target)}`;
  return sanitizeTerminalText(
    `pkg_upgrade_review registry=${JSON.stringify(registry)} package_name=${JSON.stringify(name)} current_version=${JSON.stringify(version)} target_version=${JSON.stringify(target ?? "TARGET")}`,
  );
}

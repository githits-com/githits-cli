/**
 * Package intelligence service — reads registry metadata, vulnerability
 * reports, dependency reports, and changelogs from the upstream
 * GraphQL endpoint.
 *
 * Wire-level plumbing (URL, headers, POST, transport-error wrapping)
 * lives in `src/shared/pkgseer-graphql.ts`. This service owns:
 * - Domain error classes (`PackageIntelligence*Error`) including the
 *   typed `PackageIntelligenceVersionNotFoundError` for structured
 *   VERSION_NOT_FOUND responses.
 * - GraphQL-error classification on structured responses.
 * - Zod schemas for each query's response shape (packageInfo,
 *   packageVulnerabilities, and transitive vulnerability audits).
 * - The `executeWithTokenRefresh` wrapper around each request, so
 *   GraphQL-level `UNAUTHORIZED` errors, classified after the POST,
 *   trigger token refresh. Reports read in several pages wrap each page,
 *   so a refresh repeats one request and not the report.
 */

import { z } from "zod";
import { isFetchTimeoutError } from "../shared/fetch-timeout.js";
import { parseHttpErrorDetail } from "../shared/http-error-detail.js";
import {
  getPrimaryExtensions,
  httpRateLimitError,
  type PkgseerErrorDetails,
  parsePkgseerErrorDetails,
} from "../shared/pkgseer-error-details.js";
import {
  type PkgseerGraphqlResponse,
  PkgseerTransportError,
  postPkgseerGraphql,
} from "../shared/pkgseer-graphql.js";
import {
  PKGSEER_REGISTRY_VALUES,
  type PkgseerRegistry,
  toPkgseerRegistryLowercase,
} from "../shared/pkgseer-registry.js";
import type { ClientHeaderBuilder } from "../shared/request-headers.js";
import {
  COMPACT_CORPUS_FIELDS,
  CORPUS_FIELDS,
  type CorpusCheck,
  corpusChecksSchema,
  postAdvisoryQuery,
} from "./advisory-evidence.js";
import {
  ADVISORY_PUBLICATIONS_FIELDS,
  type AdvisoryPublication,
  advisoryPublicationsSchema,
} from "./advisory-publication.js";
import {
  ClientUpdateRequiredError,
  isClientUpdateRequiredGraphQLError,
  isGraphQLSchemaMismatchError,
} from "./client-update-required-error.js";
import type { CodeIndexState } from "./code-navigation-service.js";
import type { DistributionOrigin } from "./distribution-origin.js";
import { executeWithTokenRefresh } from "./execute-with-token-refresh.js";
import {
  analysisFieldError,
  type FindingAnalysisError,
  type VulnerabilityFindingAnalysis,
} from "./finding-analysis.js";
import {
  AuthenticationError,
  isTokenRefreshableError,
  SERVER_AUTHENTICATION_REJECTED_MESSAGE,
} from "./githits-service.js";
import {
  type DiscoveryIndexingEstimate,
  INDEXING_ESTIMATES_SELECTION,
  indexingEstimatesSchema,
} from "./indexing-estimates.js";
import type { VulnerabilitySourceEntry } from "./osv-source-details.js";
import {
  lifecycleFields,
  type PackageLifecycle,
  packageLifecycleSchema,
  type ReportLifecycle,
  reportLifecycleSchema,
  supportSelection,
} from "./package-lifecycle.js";
import {
  type BundledUpgradeGuidance,
  fetchPackageVulnerabilityReport,
  type VulnerabilityEvidence,
} from "./package-vulnerability-report.js";
import { promoteGenericVersionNotFound } from "./promote-version-not-found.js";
import { type ReadTarget, readTargetSchema } from "./read-target.js";
import type { BundledReplacementCheck } from "./replacement-check.js";
import {
  type ServiceDiagnostics,
  withServiceDiagnostics,
} from "./runtime-diagnostics.js";
import type { ServiceRequestOptions } from "./service-request-options.js";
import type { TokenProvider } from "./token-provider.js";
import type { UpgradePathDetail } from "./upgrade-path-detail.js";
import type { UpstreamAdvisories } from "./upstream-advisories.js";
import type { VerifiedSourceFix } from "./verified-source-fix.js";
import {
  parseVersionRefRecovery,
  type VersionRefRecovery,
} from "./version-ref-recovery.js";
import {
  VULNERABILITY_BATCH_LIMIT,
  type VulnerabilityBatchItem,
  type VulnerabilityBatchParams,
  vulnerabilityBatchProjection,
} from "./vulnerability-batch.js";
import {
  type BatchPageKey,
  batchPageError,
  completeBatchPages,
} from "./vulnerability-batch-pages.js";
import {
  VULNERABILITY_COVERAGE_GAP_GUIDANCE,
  VULNERABILITY_COVERAGE_GAPS_FIELDS,
  VULNERABILITY_OVERVIEW_COUNTS_JSON,
  VULNERABILITY_OVERVIEW_COUNTS_TEXT,
  VULNERABILITY_OVERVIEW_TEXT,
  type VulnerabilityComponentCounts,
  type VulnerabilityComponentCoverage,
  type VulnerabilityCoverageGap,
  type VulnerabilityCoverageGapCount,
  type VulnerabilityRecoveryStep,
  vulnerabilityComponentCountsSchema,
  vulnerabilityCoverageGapSchema,
} from "./vulnerability-coverage-gap.js";

export type { DistributionOrigin } from "./distribution-origin.js";
export {
  countVulnerabilityCoverageGaps,
  type VulnerabilityComponentCounts,
  type VulnerabilityComponentCoverage,
  type VulnerabilityComponentOrigins,
  type VulnerabilityComponentReason,
  type VulnerabilityCoverageGap,
  type VulnerabilityCoverageGapCount,
  type VulnerabilityRecoveryStep,
} from "./vulnerability-coverage-gap.js";

export interface PackageSummaryTarget {
  registry: PkgseerRegistry;
  packageName: string;
  /** Exact published version or numeric prefix. Omission uses registry read policy. */
  version?: string;
}

export interface PackageSummaryParams extends PackageSummaryTarget {
  /** Include verbose/json-only fields such as recent advisories and changes. */
  includeVerboseFields?: boolean;
  compactJson?: boolean;
  /** `text` selects only the coverage gap fields overview text renders. */
  view?: "text" | "json";
}

export const PACKAGE_SUMMARY_MAX_TARGETS = 30;

export interface PackageSummaryBatchParams {
  targets: readonly PackageSummaryTarget[];
  includeVerboseFields?: boolean;
  compactJson?: boolean;
  /** `text` selects only the coverage gap fields overview text renders. */
  view?: "text" | "json";
}

export interface PackageSummaryBatchFieldError extends PkgseerErrorDetails {
  /** GraphQL field path relative to the successful item's info. */
  path: (string | number)[];
  code:
    | "NOT_FOUND"
    | "RATE_LIMITED"
    | "TIMEOUT"
    | "UPSTREAM_ERROR"
    | "INTERNAL_ERROR"
    | "BACKEND_ERROR";
  retryable: boolean;
}

/** A summary or a classified failure at the corresponding request position. */
export type PackageSummaryBatchItem =
  | { info: PackageSummary; fieldErrors?: PackageSummaryBatchFieldError[] }
  | { error: Error };

/** Logical artifact repository that supplied validated release metadata. */
export interface RegistryRepository {
  id: string;
  name: string;
  url: string;
}

/** Why the registry pointer is excluded from default release selection. */
export type RegistryLatestDifferenceReason =
  | "DEPRECATED"
  | "RETRACTED"
  | "YANKED"
  | "NO_FILES"
  | "UNLISTED"
  | "PRERELEASE_EXCLUDED"
  | "NOT_IN_CATALOG"
  | "NATIVE_ORDERING";

export interface RegistryLatestDifference {
  version: string;
  reason: RegistryLatestDifferenceReason;
}

export interface PackageIdentity {
  name: string;
  registry?: string;
  description?: string;
  /** Release selected for this overview; absent when no release is selected. */
  version?: string;
  publishedAt?: string;
  registryLatestDifference?: RegistryLatestDifference;
  /** Registry pointer, which may differ from the selected release. */
  latestVersion?: string;
  /** Whether the displayed release matches the observed registry pointer. */
  isLatest?: boolean;
  latestVersionPublishedAt?: string;
  homepage?: string;
  repositoryUrl?: string;
  license?: string;
  licenseInfo?: PackageOverviewLicenseInfo;
  downloadsLastMonth?: number;
  downloadsTotal?: number;
  versionCount?: number;
  downloadsRefreshedAt?: string;
  githubRepository?: GithubRepository;
  registryRepository?: RegistryRepository;
  /** Explicit temporary failure of optional repository popularity metadata. */
  githubRepositoryError?: PackageSummaryMetadataError;
  /** Explicit temporary failure of optional selected-release registry provenance. */
  registryRepositoryError?: PackageSummaryMetadataError;
}

/** Evidence belongs to the selected release. A null expression is an explicit non-conclusion. */
export interface PackageOverviewLicenseInfo {
  identifiedExpression?: string | null;
  limitations?: Array<{ code: string; source: string; message: string }>;
  publisherEvidence?: {
    observations: Array<{
      observation: { scope: string; field: string; statements: string[] };
    }>;
  };
  repositoryInspectionAttempt?: { state: string; cause: string[] } | null;
  repositoryEvidence?: {
    repositoryUrl: string;
    commitSha: string;
    status: string;
    fileSelection: { blockers: Array<{ path: string }> } | null;
    files: Array<{ readTarget: { target: string; path: string | null } }>;
  } | null;
  publishedArtifacts?: Array<{
    archiveUrl: string;
    files: Array<{
      originalAvailable: boolean;
      retrieval: {
        path: string | null;
        archiveSha256: string;
        readerRevision: number;
      };
    }>;
  }>;
  displayValue?: string;
  releaseValue?: string;
  kind?: string;
  scope?: string;
  status?: string;
}

/** A nullable summary metadata failure; independently readable facts remain valid. */
export interface PackageSummaryMetadataError extends PkgseerErrorDetails {
  code: "RATE_LIMITED";
  message: string;
  retryable: boolean;
}

export interface GithubRepository {
  stargazersCount?: number;
  forksCount?: number;
  openIssuesCount?: number;
  archived?: boolean;
  language?: string;
  topics?: string[];
  pushedAt?: string;
  /** When the repository facts above were last read. */
  observedAt?: string;
  /**
   * Last confirmed result: AVAILABLE, NOT_FOUND or REPLACED. Absent means
   * unconfirmed, not gone. Kept open so a new value cannot fail the response.
   */
  availability?: string;
  availabilityCheckedAt?: string;
}

export interface VulnerabilityOverview {
  osvId?: string;
  summary?: string;
  severityScore?: number;
  publishedAt?: string;
}

/** Severity bands of an overview count. Text selects no score. */
export type OverviewSeveritySummary = Omit<
  BundledComponentSeveritySummary,
  "highestScore"
> &
  Partial<Pick<BundledComponentSeveritySummary, "highestScore">>;

export interface PackageSecurityOverview {
  /** Combined confirmed findings for the matched selected release. */
  vulnerabilityCount?: number;
  /** Native package-wide history, independently optional. */
  allVulnerabilityCount?: number;
  /** Compatibility name for selectedVersionAffected, not the registry pointer. */
  hasCurrentVulnerabilities?: boolean;
  assessmentStatus?: string;
  assessmentComplete?: boolean;
  assessmentReasons?: string[];
  corpusChecks?: CorpusCheck[];
  coverageGaps?: VulnerabilityCoverageGap[];
  /**
   * Undecided bundled advisories per component, version and platform. Text
   * views only; absent when not selected or not served.
   */
  componentCoverage?: VulnerabilityComponentCounts[];
  /**
   * Distinct undecided advisories in gaps about no bundled component, minus
   * confirmed findings. Can share advisories with component rows.
   */
  undecidedOutsideComponentsCount?: number;
  /**
   * Distinct advisories undecided for a bundled component and not confirmed
   * for the release or any platform. Never overlaps
   * `undecidedOutsideComponentsCount`.
   */
  undecidedBundledAdvisoryCount?: number;
  /** Bands of the affected advisories other than malware. */
  affectedSeveritySummary?: OverviewSeveritySummary;
  affectedMalwareCount?: number;
  /**
   * The part of `undecidedBundledAdvisoryCount` whose published ranges include
   * a bundled component's version, without malware.
   */
  versionMatchedBundledAdvisoryCount?: number;
  versionMatchedBundledSeveritySummary?: OverviewSeveritySummary;
  unknownVulnerabilityCount?: number;
  recentVulnerabilities?: VulnerabilityOverview[];
}

export interface ChangelogEntry {
  version?: string;
  publishedAt?: string;
  body?: string;
}

export interface PackageSummaryChangelog {
  hasChangelog: boolean;
  entry: ChangelogEntry & { version: string };
}

export interface PackageSummary {
  package: PackageIdentity;
  /** Caller-supplied selector, distinct from the resolved package version. */
  requestedVersion?: string;
  /** Absent when the optional selected-release assessment is unavailable. */
  lifecycle?: PackageLifecycle;
  security?: PackageSecurityOverview;
  /** Explicit temporary failure of the optional selected-release security facet. */
  securityError?: PackageSummaryMetadataError;
  /** Explicit temporary failure of package-wide native advisory history. */
  advisoryHistoryError?: PackageSummaryMetadataError;
  latestChangelogs?: ChangelogEntry[];
  /** Exact notes for an explicitly selected release, when requested. */
  selectedChangelog?: PackageSummaryChangelog;
  changelogError?: PackageSummaryMetadataError;
}

export interface PackageVulnerabilitiesParams {
  /** Select upstream evidence for the single-report host projection. */
  bundledGuidanceView?: "text" | "json";
  /** Opt in to full current OSV explanations on bounded direct advisory pages. */
  includeSourceDetails?: boolean;
  /** Expanded per-finding provenance, consumed by verbose text or JSON. */
  includeVulnerabilityEvidence?: boolean;
  /** Request bundled IDs and coverage reasons without their detailed evidence. */
  compactEvidence?: boolean;
  /** Select the fields for the compact machine-readable direct report. */
  compactJson?: boolean;
  registry: PkgseerRegistry;
  packageName: string;
  /** Optional — backend defaults to latest when omitted. */
  version?: string;
  /** Optional CVSS float; backend filters advisories below this score. */
  minSeverity?: number;
  /** Optional — backend defaults to false when omitted. */
  includeWithdrawn?: boolean;
  /** Optional — only true enables the extra graph-analysis request; omission/false preserve direct-only behavior. */
  includeTransitive?: boolean;
  /** Optional internal breadth for advisory-wide transitive detail fields. */
  includeTransitiveAdvisoryDetails?: boolean;
  /** Advisory rows to return. Summary counts always include all scopes. */
  advisoryScope?: VulnerabilityScope;
  /**
   * With `advisoryScope: "NON_AFFECTING"`, list only exclusions an active
   * package source disputes by saying the version is affected.
   */
  disputedOnly?: boolean;
}

export type VulnerabilityScope =
  | "AFFECTED"
  | "NON_AFFECTING"
  | "UNKNOWN"
  | "ALL";

export interface PackageVersionIdentity {
  name: string;
  registry?: string;
  version: string;
  publishedAt?: string;
  deprecated?: boolean;
  deprecationReason?: string;
  registryRepository?: RegistryRepository;
}

export interface VulnerabilityDetail {
  /** Backend conclusion for an inspected package version; null otherwise. */
  analysis?: VulnerabilityFindingAnalysis | null;
  /** Set when the backend failed to read `analysis` for this finding. */
  analysisError?: FindingAnalysisError;
  advisoryPublications?: AdvisoryPublication[];
  relationship?: "PACKAGE" | "RELATED";
  assessmentComplete?: boolean;
  evidence?: VulnerabilityEvidence[];
  /** Source-level proof for a Related vcpkg advisory. Commit SHAs require the provenance projection. */
  verifiedSourceFix?: VerifiedSourceFix;
  osvId?: string;
  summary?: string;
  severityScore?: number;
  severityType?: string;
  affectedVersionRanges?: string[];
  affectedVersionRangesCount?: number;
  affectedVersionRangesTruncated?: boolean;
  fixedInVersions?: string[];
  publishedAt?: string;
  modifiedAt?: string;
  withdrawnAt?: string;
  aliases?: string[];
  isMalicious?: boolean;
  affectsInspectedVersion?: boolean;
  assessmentStatus?: string;
  assessmentReasons?: string[];
  matchedAffectedVersionRanges?: string[];
  duplicateIds?: string[];
}

/** Backend grouping for positive observations of one shipped component. */
export interface BundledComponentAdvisory {
  advisoryId: string;
  severityScore: number | null;
  severityType?: string | null;
  severityBand?: string;
}

export interface BundledComponentSeveritySummary {
  highestScore: number | null;
  critical: number;
  high: number;
  medium: number;
  low: number;
  unscored: number;
}

export interface BundledAdvisoryGroup {
  component: string;
  componentVersion: string;
  platform: string;
  memberPaths?: string[];
  advisoryCount: number;
  artifactPath?: string;
  matchBasis?: string;
  uncertaintyFlags: string[];
  upstreamCommit?: string | null;
  artifactDigest?: string;
  componentAdvisories: BundledComponentAdvisory[];
  componentSeveritySummary?: BundledComponentSeveritySummary;
  /** Origins of the group's matched members; absent when none. */
  distributionOrigins?: DistributionOrigin[];
  /** PyPI text only; absent where the backend gives none. */
  replacementCheck?: BundledReplacementCheck;
}

export interface VulnerabilitySecurityDetails {
  upstreamAdvisories?: UpstreamAdvisories | null;
  latestAdvisoryModifiedAt?: string;
  nonAffectingExamples?: {
    id: string;
    fixedIn?: string[];
    advisoryPublications?: AdvisoryPublication[];
  }[];
  assessmentComplete?: boolean;
  assessmentReasons?: string[];
  corpusChecks?: CorpusCheck[];
  coverageGaps?: VulnerabilityCoverageGap[];
  /** Unresolved bundled advisories per shipped component; never summed with gap counts. */
  componentCoverage?: VulnerabilityComponentCoverage[];
  coverageNextSteps?: VulnerabilityRecoveryStep[];
  coverageGapCounts?: VulnerabilityCoverageGapCount[];
  /** Undecided findings of the release, also those only about bundled components. */
  unknownVulnerabilityCount?: number;
  /**
   * Distinct advisories with an unfinished check outside `componentCoverage`,
   * net of confirmed findings. Not a subset of `unknownVulnerabilityCount`: a
   * check about a component GitHits could not identify counts only here.
   */
  undecidedOutsideComponentsCount?: number;
  assessmentStatus?: string;
  affectedVulnerabilityCount: number;
  /** Count from the affected page excluding findings supported only by bundled evidence. */
  regularAffectedVulnerabilityCount?: number;
  nonAffectingVulnerabilityCount: number;
  /**
   * Non-affecting findings that an active package source says are affected;
   * selected only where a report renders it.
   */
  nonAffectingDisagreementCount?: number;
  allVulnerabilityCount: number;
  currentVersionAffected?: boolean;
  vulnerabilities?: VulnerabilityDetail[];
  bundledAdvisoryGroups?: BundledAdvisoryGroup[];
  bundledUpgradeGuidance?: BundledUpgradeGuidance;
  upgradePaths?: string[];
  /** The same versions with their evidence. Older injected services may omit it. */
  upgradePathDetails?: UpgradePathDetail[];
}

export interface VulnerabilityReport {
  lifecycle?: ReportLifecycle;
  paginationComplete?: false;
  related?: {
    totalCount: number;
    vulnerabilities: VulnerabilityDetail[];
    sourceDetails?: VulnerabilitySourceEntry[];
  };
  bundled?: {
    vulnerabilities: VulnerabilityDetail[];
    sourceDetails?: VulnerabilitySourceEntry[];
  };
  sourceDetails?: VulnerabilitySourceEntry[];
  package: Omit<PackageVersionIdentity, "version"> & { version: string | null };
  security?: VulnerabilitySecurityDetails;
  transitive?: TransitiveVulnerabilityAudit;
}

export interface TransitiveVulnerabilityAuditCounts {
  affectedCount: number;
  nonAffectingCount: number;
  unknownCount: number;
  totalCount: number;
}

export interface TransitiveVulnerabilityAudit
  extends TransitiveVulnerabilityAuditCounts {
  /** Advisory scope applied to dependency-package occurrences. */
  advisoryScope: VulnerabilityScope;
  /** Number of resolved package-version graph nodes checked. */
  totalPackagesAnalyzed: number;
  /** Number of dependency package rows with occurrences in the selected scope. */
  packageCount: number;
  /** Number of advisory occurrences across dependency rows in the selected scope. */
  occurrenceCount: number;
  calculatedAt?: string;
  packages: TransitiveVulnerabilityAuditPackage[];
}

export interface TransitiveVulnerabilityAuditPackage
  extends TransitiveVulnerabilityAuditCounts {
  registry: string;
  name: string;
  occurrenceCount: number;
  occurrences: TransitiveDependencyVulnerability[];
}

export interface PackageDependenciesParams {
  registry: PkgseerRegistry;
  packageName: string;
  /** Optional — backend defaults to latest when omitted. */
  version?: string;
  /** Optional. Backend returns a full transitive graph when true. */
  includeTransitive?: boolean;
  /** Include transitive aggregate/detail fields beyond the dependency graph. */
  includeTransitiveDetails?: boolean;
  /** Include dependency group metadata. */
  includeGroups?: boolean;
  /** Include transitive dependency issue analysis. */
  includeDependencyIssues?: boolean;
  /**
   * Optional transitive-traversal depth (1–10). Omit for the backend's full
   * graph default. Normal direct-only CLI/MCP calls send depth 1 explicitly;
   * issue-only calls omit depth for full analysis unless the caller bounds it.
   */
  maxDepth?: number;
  /**
   * Optional server-side lifecycle filter. Only affects
   * `dependencyGroups`; `direct` and `transitive` are unaffected.
   * Canonical lowercase strings — `runtime`, `development`, `build`,
   * `peer`, `optional`.
   */
  lifecycle?: string[];
}

export interface PackageUpgradeDependencyProbeParams {
  registry: PkgseerRegistry;
  packageName: string;
  version: string;
  minSeverity?: number;
  includeTransitiveSecurity?: boolean;
  includeDependencyIssues?: boolean;
  includeDependencyChanges?: boolean;
  includeGroups?: boolean;
}

export interface PackageUpgradeReviewPackageParams {
  registry: PkgseerRegistry;
  name: string;
  currentVersion: string;
  targetVersion: string;
}

export interface PackageUpgradeReviewParams {
  verbose?: boolean;
  /** Host projection; compact batch text skips statement retrieval entirely. */
  changelogView?: "text" | "json" | "triage";
  /** CLI and MCP always supply the effective selection. */
  changesSelection?: "focused" | "actionable" | "important" | "all";
  /** Legacy direct service callers can still select arbitrary tier subsets. */
  statementTiers?: ChangelogStatementTier[];
  packages: PackageUpgradeReviewPackageParams[];
  includeTransitiveSecurity: boolean;
  includeDependencyIssues: boolean;
  changelogLimit: number;
  minSeverity?: number;
}

export interface PackageUpgradeAdvisorySummary {
  advisoryPublications?: AdvisoryPublication[];
  assessmentStatus?: string;
  assessmentReasons?: string[];
  id?: string;
  aliases: string[];
  summary?: string;
  severity?: number;
  severityLabel?: string;
  fixedIn: string[];
  isMalicious?: boolean;
}

export interface PackageUpgradeVersionVulnerabilitySummary {
  unknownVulnerabilityCount?: number;
  assessmentStatus?: string;
  version: string;
  publishedAt?: string;
  deprecated?: boolean;
  deprecationReason?: string;
  affectedCount: number;
  nonAffectingCount: number;
  allCount: number;
  lastModifiedAt?: string;
  advisories: PackageUpgradeAdvisorySummary[];
}

export interface PackageUpgradeTransitiveVulnerablePackage {
  advisoryPublications?: AdvisoryPublication[];
  id: string;
  registry: string;
  name: string;
  versions: string[];
  affectedCount: number;
  maxSeverityScore?: number;
  maxSeverityLabel?: string;
  advisoryIds: string[];
}

export interface PackageUpgradeTransitivePackagePage {
  entries: PackageUpgradeTransitiveVulnerablePackage[];
  totalCount: number;
  truncated: boolean;
}

export interface PackageUpgradeTransitiveSecurity {
  currentAffected: number;
  targetAffected: number;
  introducedPackages: string[];
  fixedPackages: string[];
  introducedPackageDetails: PackageUpgradeTransitivePackagePage;
  fixedPackageDetails: PackageUpgradeTransitivePackagePage;
  stillAffectedPackageDetails: PackageUpgradeTransitivePackagePage;
}

export interface PackageUpgradeBundledComponent {
  component: string;
  currentVersions: string[] | null;
  targetVersions: string[] | null;
  fixedCount: number;
  notAddressedCount: number;
  introducedCount: number;
  targetAffectedCount: number | null;
}

export interface PackageUpgradeSecurity {
  bundledComponents?: PackageUpgradeBundledComponent[];
  current?: PackageUpgradeVersionVulnerabilitySummary;
  target?: PackageUpgradeVersionVulnerabilitySummary;
  added: PackageUpgradeAdvisorySummary[];
  removed: PackageUpgradeAdvisorySummary[];
  notAddressed: PackageUpgradeAdvisorySummary[];
  fixed: PackageUpgradeAdvisorySummary[];
  introduced: PackageUpgradeAdvisorySummary[];
  unchanged: PackageUpgradeAdvisorySummary[];
  transitive?: PackageUpgradeTransitiveSecurity;
}

export interface PackageUpgradeChangelogEntry {
  detailSource?: string;
  version?: string;
  publishedAt?: string;
  htmlUrl?: string;
  body?: string;
  bodyPreview?: string;
  headline?: string;
}

export interface ChangelogRiskCoverage {
  versionsClassified: number;
  versionsNotAssessed: number;
  versionsWithoutNotes: number;
  versionsUnparseable: number;
  unitsNoImpact: number;
  /** Whole-range statement totals, separated by backend ambiguity. */
  itemsMustActConfident: number;
  itemsMustActAmbiguous: number;
  itemsShouldKnowConfident: number;
  itemsShouldKnowAmbiguous: number;
  itemsUnclassified: number;
}

export interface PackageUpgradeChangelogRiskCoverage
  extends ChangelogRiskCoverage {}

export interface PackageUpgradeChangelog {
  statements?: ChangelogStatements;
  riskCoverage: PackageUpgradeChangelogRiskCoverage;
  source?: string;
  fallback?: string;
  entries?: PackageUpgradeChangelogEntry[];
  sampledEntries?: PackageUpgradeChangelogEntry[];
  totalEntries: number;
  totalEntriesWithBodies: number;
  truncated: boolean;
  hasReleaseNoteBodies: boolean;
}

export interface PackageUpgradeCompatibility {
  peerDependencyChanges: string[];
  notes: string[];
}

export interface PackageUpgradeDependencyChangeItem {
  name: string;
  registry?: string;
  version?: string;
  fromVersions: string[];
  toVersions: string[];
  constraint?: string;
  type?: string;
}

export interface PackageUpgradeDependencyChangeGroup {
  added: PackageUpgradeDependencyChangeItem[];
  removed: PackageUpgradeDependencyChangeItem[];
  changed: PackageUpgradeDependencyChangeItem[];
}

export interface PackageUpgradeDependencyChanges {
  direct: PackageUpgradeDependencyChangeGroup;
  transitive: PackageUpgradeDependencyChangeGroup;
}

export interface PackageUpgradeDependencyIssues {
  currentTotal: number;
  targetTotal: number;
  introducedDeprecated: string[];
  introducedDuplicates: string[];
  introducedConflicts: string[];
  introducedOutdated: string[];
}

export interface PackageUpgradeUnknownEvidence {
  section: string;
  code: string;
  message: string;
  retryable?: boolean;
}

export interface PackageUpgradeMigrationGuide {
  url: string;
  label?: string;
}

export interface PackageUpgradeReview {
  lifecycle?: {
    current?: ReportLifecycle | null;
    target?: ReportLifecycle | null;
  } | null;
  registry: string;
  name: string;
  /** The version as requested. It can be a selector such as latest or 5.x. */
  currentVersion: string;
  targetVersion: string;
  /** The release the request resolved to. Missing when the backend named none. */
  currentResolvedVersion?: string;
  targetResolvedVersion?: string;
  latestVersion?: string;
  versionDelta: string;
  migrationGuides?: PackageUpgradeMigrationGuide[];
  security: PackageUpgradeSecurity;
  changelog: PackageUpgradeChangelog;
  compatibility?: PackageUpgradeCompatibility;
  dependencyChanges?: PackageUpgradeDependencyChanges;
  dependencyIssues?: PackageUpgradeDependencyIssues;
  /** Compatibility field derived from unknownDetails, never selected separately. */
  unknowns: string[];
  unknownDetails?: PackageUpgradeUnknownEvidence[];
}

/** Reduced aggregate. Omitted collections were not fetched, never inferred empty. */
export interface PackageUpgradeSummaryResponse {
  summary: PackageUpgradeReviewResponse["summary"];
  reviews: Array<
    Omit<
      PackageUpgradeReview,
      "security" | "changelog" | "dependencyChanges" | "unknowns"
    > & {
      security: {
        current?: Omit<
          PackageUpgradeVersionVulnerabilitySummary,
          "advisories" | "nonAffectingCount"
        >;
        target?: Omit<
          PackageUpgradeVersionVulnerabilitySummary,
          "advisories" | "nonAffectingCount"
        > & { advisories: Omit<PackageUpgradeAdvisorySummary, "aliases">[] };
        added: { id?: string }[];
        removed: { id?: string }[];
        notAddressed: { id?: string }[];
        bundledComponents?: PackageUpgradeBundledComponent[];
        transitive?: Pick<
          PackageUpgradeTransitiveSecurity,
          "currentAffected" | "targetAffected"
        > &
          Record<
            | "introducedPackageDetails"
            | "fixedPackageDetails"
            | "stillAffectedPackageDetails",
            Omit<PackageUpgradeTransitivePackagePage, "entries">
          >;
      };
      changelog: Pick<
        PackageUpgradeChangelog,
        "riskCoverage" | "fallback" | "entries"
      > & {
        statements?: Omit<ChangelogStatements, "items"> & {
          items?: ChangelogStatements["items"];
        };
      };
      dependencyChanges?: {
        direct: Record<"added" | "removed" | "changed", { name: string }[]>;
      };
    }
  >;
}

export interface PackageUpgradeReviewResponse {
  summary: {
    total: number;
    withUnknowns: number;
    withAddedAdvisories: number;
    withDirectDependencyChanges: number;
    withTransitiveVulnerabilityAdditions: number;
  };
  reviews: PackageUpgradeReview[];
}

export interface DirectDependency {
  name: string;
  versionConstraint?: string;
  type?: string;
}

/**
 * Node in a typed dependency graph. Mirrors `DependencyGraphNode`.
 * `registry` is a lowercase string: `"npm"`, `"pypi"`, …, or
 * `"flutter_sdk"` for SDK nodes, or `"synthetic"` for project root nodes.
 * These graph namespaces are not package registry inputs. `version` is null
 * for synthetic roots.
 */
export interface DependencyGraphNode {
  registry: string;
  name: string;
  version?: string;
}

/**
 * Edge in a typed dependency graph. `fromIndex` / `toIndex` index
 * into the companion `nodes` list. `fromIndex` is null for
 * synthetic-root edges emitted by the resolver.
 */
export interface DependencyGraphEdge {
  fromIndex?: number;
  toIndex: number;
  /** Caller's declared constraint (e.g. `^4.2.3`). Null for implicit edges. */
  constraint?: string;
  /** `runtime` / `dev` / `peer` / `optional` / `circular` or registry-specific. */
  dependencyType?: string;
}

export interface DependencyGraph {
  formatVersion: number;
  nodes: DependencyGraphNode[];
  edges: DependencyGraphEdge[];
}

export interface DependencyConflictEdge {
  /** Index into `DependencyGraph.nodes`. Null for synthetic-root edges. */
  fromIndex?: number;
  /** Index into `DependencyGraph.nodes`. Never null. */
  toIndex: number;
  versionConstraint: string;
  dependencyType: string;
}

export interface DependencyConflict {
  packageName: string;
  requiredVersions: string[];
  conflictingEdges: DependencyConflictEdge[];
}

export interface CircularDependencyCycle {
  cycleStart: string;
  /** Ordered node names, with the starting node repeated at the end. */
  circularPath: string[];
  /** Pre-joined human-readable display, e.g. `"a → b → c → a"`. */
  displayChain: string;
}

export interface EnvironmentMarker {
  /** `extra` / `python_version` / `sys_platform` / `cfg` / …; null when unclassified. */
  type?: string;
  /** Marker value (e.g. `async`, `>= 3.8`). Null when raw-only. */
  value?: string;
  /** Original unparsed marker text as it appeared in the package manifest. */
  raw?: string;
}

export interface TransitiveDependencySummary {
  totalEdges?: number;
  uniquePackagesCount?: number;
  uniqueDependencies?: string[];
  /**
   * Typed conflict list. Each `conflictingEdges[].fromIndex` /
   * `toIndex` indexes into `dependencyGraph.nodes`.
   */
  dependencyConflicts?: DependencyConflict[];
  /** Typed circular-dependency cycles. */
  circularDependencyCycles?: CircularDependencyCycle[];
  /**
   * Typed directed-acyclic-graph of transitive dependencies. Kept on
   * the service-level result so the future `pkg deps-dag` command can
   * consume it without re-querying; deliberately not surfaced on the
   * `package_dependencies` envelope.
   */
  dependencyGraph?: DependencyGraph;
  vulnerabilitySummary?: TransitiveVulnerabilitySummary;
  dependencyIssues?: DependencyIssuesSummary;
}

export interface VulnerabilityCountSummary {
  totalVulnerabilities: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  unknown: number;
}

export interface VulnerabilitySummaryDetail {
  advisoryPublications?: AdvisoryPublication[];
  osvId?: string;
  registry?: string;
  packageName?: string;
  summary?: string;
  severityScore?: number;
  severityType?: string;
  affectedVersionRanges?: string[];
  fixedInVersions?: string[];
  publishedAt?: string;
  modifiedAt?: string;
  withdrawnAt?: string;
  aliases?: string[];
  isMalicious?: boolean;
}

export interface TransitiveDependencyVulnerability {
  assessmentStatus?: string;
  assessmentReasons?: string[];
  version: string;
  affectsResolvedVersion: boolean;
  matchedAffectedVersionRanges: string[];
  fixVersionsAboveResolved: string[];
  nearestFixedVersion?: string;
  advisory: VulnerabilitySummaryDetail;
}

export interface TransitiveVulnerablePackage {
  registry: string;
  name: string;
  versions: string[];
  affectedCount: number;
  nonAffectingCount: number;
  totalCount: number;
  maxSeverityScore?: number;
  maxSeverityLabel?: string;
  advisoryIds: string[];
  mostCritical?: VulnerabilitySummaryDetail;
  advisoryOccurrences?: TransitiveDependencyVulnerability[];
}

export interface TransitiveVulnerabilitySummary {
  affected: VulnerabilityCountSummary;
  nonAffecting: VulnerabilityCountSummary;
  combined: VulnerabilityCountSummary;
  totalPackagesAnalyzed: number;
  affectedPackageCount: number;
  packages: TransitiveVulnerablePackage[];
  calculatedAt?: string;
}

export interface DependencyDeprecationReason {
  version: string;
  reason?: string;
}

export interface DeprecatedDependency {
  registry: string;
  name: string;
  versions: string[];
  reasons: DependencyDeprecationReason[];
}

export interface OutdatedDependencyVersion {
  version: string;
  severity: string;
}

export interface OutdatedDependency {
  registry: string;
  name: string;
  latestVersion?: string;
  severity: string;
  versions: OutdatedDependencyVersion[];
  repositoryUrl?: string;
}

export interface DuplicateDependency {
  registry?: string;
  name: string;
  versions: string[];
}

export interface DependencyIssueConflict {
  registry?: string;
  name: string;
  versions: string[];
  requiredVersions: string[];
  conflictingEdges: DependencyConflictEdge[];
}

export interface DependencyIssuesSummary {
  totalCount: number;
  deprecatedCount: number;
  outdatedCount: number;
  duplicateCount: number;
  conflictCount: number;
  deprecatedPackages: DeprecatedDependency[];
  outdatedPackages: OutdatedDependency[];
  duplicatePackages: DuplicateDependency[];
  conflicts: DependencyIssueConflict[];
}

export interface DependencyBundle {
  direct?: DirectDependency[];
  transitive?: TransitiveDependencySummary;
}

export interface GroupDependency {
  name: string;
  constraint?: string;
}

export interface DependencyGroup {
  name: string;
  lifecycle: string;
  conditionType: string;
  conditionValue?: string;
  selectionMode: string;
  exclusiveGroup?: string;
  fallbackPriority?: number;
  compatibleWith?: string[];
  defaultEnabled?: boolean;
  dependencies: GroupDependency[];
}

export interface DependencyGroupsInfo {
  primaryGroup?: string;
  environmentMarkers?: EnvironmentMarker[];
  groups: DependencyGroup[];
}

export interface DependencyReport {
  package: PackageVersionIdentity;
  dependencies?: DependencyBundle;
  dependencyGroups?: DependencyGroupsInfo;
}

/**
 * Inputs to `packageChangelog`. Package-only: `registry` + `packageName`
 * are required. `version` selects one release via `packageInfo`;
 * otherwise the timeline `packageChangelog` query is used.
 */
export interface PackageChangelogParams {
  /** Uppercase GraphQL registry enum value. */
  registry: PkgseerRegistry;
  /** Package name. */
  packageName: string;
  /**
   * Exact selected-release selector. When set, the service queries
   * `packageInfo.selectedVersion.changelog` and ignores range/limit.
   */
  version?: string;
  /**
   * Exclusive start of version range. When set, the backend returns every
   * entry after `fromVersion` through `toVersion` (or latest); `limit` is
   * rejected client-side in this mode.
   */
  fromVersion?: string;
  /** End of range / latest-mode cap. Defaults to latest on the wire. */
  toVersion?: string;
  /** Latest-mode cap (1–50). Rejected client-side when `fromVersion` is set. */
  limit?: number;
  /** Default: complete parsed statements. Original notes and timeline do no label work. */
  view?: PackageChangelogView;
  statementTiers?: ChangelogStatementTier[];
  /** Select full statement text and classification provenance for machine consumers. */
  includeJsonFields?: boolean;
}

/**
 * Package-info echo from the changelog response. Mirrors
 * `ChangelogPackageInfo` in the schema — all fields nullable at the
 * wire level.
 */
export interface ChangelogPackageInfo {
  name?: string;
  registry?: string;
  fromVersion?: string;
  toVersion?: string;
  limit?: number;
}

/** Full changelog entry as observed on the wire. */
export interface ChangelogEntryDetail {
  version?: string;
  normalizedVersion?: string;
  body?: string;
  htmlUrl?: string;
  publishedAt?: string;
  /** Present for exact selected-release results. */
  hasChangelog?: boolean;
}

export type PackageChangelogView = "statements" | "verbatim" | "timeline";
export type ChangelogStatementTier =
  | "MUST_ACT"
  | "SHOULD_KNOW"
  | "NO_IMPACT"
  | "UNCLASSIFIED";
export type ChangelogStatementAssessmentStatus =
  | "CLASSIFIED"
  | "NOT_ASSESSED"
  | "WITHOUT_NOTES"
  | "UNPARSEABLE";

export interface ChangelogStatementClassification {
  tier: ChangelogStatementTier;
  ambiguous: boolean;
  kind?: string;
  tierConfidence?: number;
  kindConfidence?: number;
  model?: string;
  formulation?: string;
}

export interface ChangelogStatementContext {
  heading?: string;
  text: string;
  textTruncated: boolean;
  fullText?: string;
}

export interface ChangelogStatementCommit {
  sha: string;
  url: string | null;
}

export interface ChangelogStatementGeneration {
  status: "GENERATED" | "PENDING" | "NOT_GENERATED";
  reason: string | null;
}

export interface ChangelogStatement {
  version: string;
  position: number;
  sourceIndex: number;
  sourcePosition?: number;
  heading?: string;
  source?: string;
  url?: string;
  commits?: ChangelogStatementCommit[];
  text: string;
  textTruncated: boolean;
  fullText?: string;
  context?: ChangelogStatementContext;
  /** Null is missing assessment, never a no-impact classification. */
  classification: ChangelogStatementClassification | null;
}

export interface ChangelogStatementCoverage {
  version: string;
  status: ChangelogStatementAssessmentStatus;
  statementsTotal: number;
  statementsAssessed: number;
  statementsNotAssessed: number;
  statementsNoImpact: number;
  statementsUnclassified: number;
  generation?: ChangelogStatementGeneration;
}

export interface ChangelogStatements {
  totalCount: number;
  matchingCount: number;
  items: ChangelogStatement[];
  coverage: ChangelogStatementCoverage[];
}

export interface ChangelogReport {
  statements?: ChangelogStatements;
  /** Optional legacy addressing echo; hosts already know the request identity. */
  package?: ChangelogPackageInfo;
  source?: string;
  /** Entries in backend/source order. */
  entries: ChangelogEntryDetail[];
}

export type PackageDocSourceKind = "CRAWLED" | "REPOSITORY";

export interface ListPackageDocsParams {
  registry: PkgseerRegistry;
  packageName: string;
  version?: string;
  limit?: number;
  after?: string;
}

export interface ReadPackageDocParams {
  pageId: string;
  startLine?: number;
  endLine?: number;
}

export interface PackageDocPageSummary {
  id?: string;
  /** Preferred read target emitted by the backend. */
  docsReadTarget: string;
  title?: string;
  slug?: string;
  order?: number;
  linkName?: string;
  lastUpdatedAt?: string;
  sourceKind?: PackageDocSourceKind;
  sourceUrl?: string;
  repoUrl?: string;
  gitRef?: string;
  requestedRef?: string;
  filePath?: string;
}

export interface PackageDocsPageInfo {
  hasNextPage: boolean;
  endCursor?: string;
  totalCount?: number;
}

export interface PackageDocsList {
  indexingEstimates?: DiscoveryIndexingEstimate[];
  registry?: string;
  packageName?: string;
  version?: string;
  stale?: boolean;
  /** Backend-owned repository documentation lifecycle state. */
  codeIndexState?: CodeIndexState;
  pages: PackageDocPageSummary[];
  pageInfo?: PackageDocsPageInfo;
}

export interface PackageDocSource {
  url?: string;
  label?: string;
}

export interface PackageDocPage {
  id?: string;
  /** Preferred read target emitted by the backend. */
  docsReadTarget: string;
  title?: string;
  content?: string;
  contentFormat?: string;
  breadcrumbs?: string[];
  linkName?: string;
  lastUpdatedAt?: string;
  sourceKind?: PackageDocSourceKind;
  source?: PackageDocSource;
  repoUrl?: string;
  gitRef?: string;
  requestedRef?: string;
  filePath?: string;
  baseUrl?: string;
}

export interface PackageDocContentRange {
  /** Inclusive one-based page-relative start; absent only for an empty page. */
  startLine?: number;
  /** Inclusive one-based page-relative end; absent only for an empty page. */
  endLine?: number;
  /** Whole stored page extent, including a trailing empty line. */
  totalLines: number;
  /** Indexed section anchor when a URL fragment resolved successfully. */
  anchor?: string;
}

export interface PackageDocResult {
  /** Enclosing served selection; legacy readers may omit it. */
  readTarget?: ReadTarget;
  registry?: string;
  packageName?: string;
  version?: string;
  sourceKind?: PackageDocSourceKind;
  contentRange: PackageDocContentRange;
  page?: PackageDocPage;
}

export interface PackageIntelligenceService {
  packageSummary(
    params: PackageSummaryParams,
    options?: ServiceRequestOptions,
  ): Promise<PackageSummary>;
  /** Optional for existing MCP hosts that inject a single-target service. */
  packageSummaryBatch?(
    params: PackageSummaryBatchParams,
    options?: ServiceRequestOptions,
  ): Promise<PackageSummaryBatchItem[]>;
  /** Optional for hosts built before exact-release batches. */
  packageVulnerabilitiesBatch?(
    params: VulnerabilityBatchParams,
    options?: ServiceRequestOptions,
  ): Promise<VulnerabilityBatchItem[]>;
  packageVulnerabilities(
    params: PackageVulnerabilitiesParams,
    options?: ServiceRequestOptions,
  ): Promise<VulnerabilityReport>;
  packageDependencies(
    params: PackageDependenciesParams,
    options?: ServiceRequestOptions,
  ): Promise<DependencyReport>;
  packageUpgradeDependencyProbe(
    params: PackageUpgradeDependencyProbeParams,
    options?: ServiceRequestOptions,
  ): Promise<DependencyReport>;
  packageUpgradeSummary?(
    params: PackageUpgradeReviewParams & { includeTargetReasons?: boolean },
    options?: ServiceRequestOptions,
  ): Promise<PackageUpgradeSummaryResponse>;
  packageUpgradeReview(
    params: PackageUpgradeReviewParams,
    options?: ServiceRequestOptions,
  ): Promise<PackageUpgradeReviewResponse>;
  packageChangelog(
    params: PackageChangelogParams,
    options?: ServiceRequestOptions,
  ): Promise<ChangelogReport>;
  listPackageDocs(
    params: ListPackageDocsParams,
    options?: ServiceRequestOptions,
  ): Promise<PackageDocsList>;
  readPackageDoc(
    params: ReadPackageDocParams,
    options?: ServiceRequestOptions,
  ): Promise<PackageDocResult>;
}

// --------------------------------------------------------------------
// Error classes
// --------------------------------------------------------------------

export class PackageIntelligenceAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackageIntelligenceAccessError";
  }
}

export class PackageIntelligenceFeatureFlagRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackageIntelligenceFeatureFlagRequiredError";
  }
}

export class PackageIntelligenceNetworkError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PackageIntelligenceNetworkError";
  }
}

export class PackageIntelligenceBackendError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly graphqlCode?: string,
    public readonly retryable?: boolean,
    public readonly recovery: VersionRefRecovery | undefined = undefined,
    public readonly metadata: PkgseerErrorDetails | undefined = undefined,
  ) {
    super(message);
    this.name = "PackageIntelligenceBackendError";
  }
}

/**
 * Legacy fallback for GraphQL errors without a recognised
 * `extensions.code`. New backend builds should hit
 * `PackageIntelligenceBackendError` via `createGraphQLError`; this
 * exists for rollover-window compatibility.
 */
export class PackageIntelligenceGraphQLError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "PackageIntelligenceGraphQLError";
  }
}

export class PackageIntelligenceTargetNotFoundError extends Error {
  constructor(
    message: string,
    public readonly reason?: "registry_withdrawn",
  ) {
    super(message);
    this.name = "PackageIntelligenceTargetNotFoundError";
  }
}

export class PackageIntelligenceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackageIntelligenceValidationError";
  }
}

export type DocumentationSectionUnresolvedReason =
  | "not_found"
  | "ambiguous"
  | "inexact_range"
  | "unsupported_format";

/** An HTTP(S) fragment did not resolve to one exact indexed section. */
export class PackageIntelligenceDocumentationSectionUnresolvedError extends Error {
  constructor(
    message: string,
    public readonly reason: DocumentationSectionUnresolvedReason | undefined,
  ) {
    super(message);
    this.name = "PackageIntelligenceDocumentationSectionUnresolvedError";
  }
}

/**
 * Raised when the caller asked for a version that the backend has no
 * record of. Mirrors the code-navigation precedent but narrower:
 * vulnerability data has no indexing lifecycle, so there is no
 * `latestIndexed` field. Backend may populate `availableVersions` in
 * `extensions` for "did you mean" hints — shape is `string[]` because
 * vulns registries expose plain version strings (no ref / commit
 * concept).
 */
export class PackageIntelligenceVersionNotFoundError extends Error {
  constructor(
    message: string,
    public readonly packageName: string | undefined,
    public readonly requestedVersion: string | undefined,
    public readonly availableVersions: string[] | undefined,
    public readonly recovery: VersionRefRecovery | undefined = undefined,
  ) {
    super(message);
    this.name = "PackageIntelligenceVersionNotFoundError";
  }
}

export class MalformedPackageIntelligenceResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MalformedPackageIntelligenceResponseError";
  }
}

// --------------------------------------------------------------------
// Zod schema and query for the strict packageInfo overview
// --------------------------------------------------------------------

const githubRepositorySchema = z
  .object({
    stargazersCount: z.number().int().nullable().optional(),
    forksCount: z.number().int().nullable().optional(),
    openIssuesCount: z.number().int().nullable().optional(),
    archived: z.boolean().nullable().optional(),
    language: z.string().nullable().optional(),
    topics: z.array(z.string()).nullable().optional(),
    pushedAt: z.string().nullable().optional(),
    observedAt: z.string().nullable().optional(),
    availability: z.string().nullable().optional(),
    availabilityCheckedAt: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const registryLatestDifferenceSchema = z.object({
  version: z.string(),
  reason: z.enum([
    "DEPRECATED",
    "RETRACTED",
    "YANKED",
    "NO_FILES",
    "UNLISTED",
    "PRERELEASE_EXCLUDED",
    "NOT_IN_CATALOG",
    "NATIVE_ORDERING",
  ]),
});

const packageInfoIdentitySchema = z.object({
  name: z.string().min(1),
  registry: z.enum(PKGSEER_REGISTRY_VALUES),
  description: z.string().nullable().optional(),
  latestVersion: z.string().nullable().optional(),
  latestVersionPublishedAt: z.string().nullable().optional(),
  versionCount: z.number().int().nullable().optional(),
  downloadsRefreshedAt: z.string().nullable().optional(),
  homepage: z.string().nullable().optional(),
  repositoryUrl: z.string().nullable().optional(),
  downloadsLastMonth: z.number().int().nullable().optional(),
  downloadsTotal: z.number().int().nullable().optional(),
  githubRepository: githubRepositorySchema,
});

const vulnerabilityOverviewSchema = z.object({
  osvId: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  severityScore: z.number().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
});

const overviewSeveritySummarySchema = z.object({
  highestScore: z.number().nullable().optional(),
  critical: z.number().int().nonnegative(),
  high: z.number().int().nonnegative(),
  medium: z.number().int().nonnegative(),
  low: z.number().int().nonnegative(),
  unscored: z.number().int().nonnegative(),
});

const packageInfoSecuritySchema = z.object({
  selectedVersionAffected: z.boolean(),
  assessmentStatus: z.string(),
  assessmentComplete: z.boolean(),
  assessmentReasons: z.array(z.string()),
  corpusChecks: corpusChecksSchema,
  coverageGaps: z.array(vulnerabilityCoverageGapSchema).optional(),
  // A backend without the counts omits them; text then keeps every gap.
  componentCoverage: z.array(vulnerabilityComponentCountsSchema).optional(),
  undecidedOutsideComponentsCount: z.number().int().nonnegative().optional(),
  undecidedBundledAdvisoryCount: z.number().int().nonnegative(),
  versionMatchedBundledAdvisoryCount: z.number().int().nonnegative(),
  versionMatchedBundledSeveritySummary: overviewSeveritySummarySchema,
  affectedSeveritySummary: overviewSeveritySummarySchema,
  affectedMalwareCount: z.number().int().nonnegative(),
  affectedVulnerabilityCount: z.number().int().nonnegative(),
  unknownVulnerabilityCount: z.number().int().nonnegative(),
});

const changelogEntrySchema = z.object({
  version: z.string().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
});

const changelogEntryDetailSchema = changelogEntrySchema.extend({
  normalizedVersion: z.string().nullable().optional(),
  htmlUrl: z.string().nullable().optional(),
});

const graphQLErrorSchema = z.object({
  message: z.string(),
  extensions: z.record(z.string(), z.unknown()).optional(),
  path: z.array(z.union([z.string(), z.number().int()])).optional(),
});
const graphQLErrorsSchema = z.object({
  errors: z.array(graphQLErrorSchema).min(1),
});

const registryRepositorySchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
});

const licenseEvidenceSchema = z
  .object({
    identifiedExpression: z.string().nullable(),
    limitations: z.array(
      z.object({ code: z.string(), source: z.string(), message: z.string() }),
    ),
    publisherEvidence: z.object({
      observations: z.array(
        z.object({
          observation: z.object({
            scope: z.string(),
            field: z.string(),
            statements: z.array(z.string()),
          }),
        }),
      ),
    }),
    repositoryInspectionAttempt: z
      .object({
        state: z.string(),
        cause: z.array(z.string()),
      })
      .nullable(),
    repositoryEvidence: z
      .object({
        repositoryUrl: z.string(),
        commitSha: z.string(),
        status: z.string(),
        fileSelection: z
          .object({ blockers: z.array(z.object({ path: z.string() })) })
          .nullable(),
        files: z.array(
          z.object({
            readTarget: z.object({
              target: z.string(),
              path: z.string().nullable(),
            }),
          }),
        ),
      })
      .nullable(),
    publishedArtifacts: z.array(
      z.object({
        archiveUrl: z.string(),
        files: z.array(
          z.object({
            originalAvailable: z.boolean(),
            retrieval: z.object({
              path: z.string().nullable(),
              archiveSha256: z.string(),
              readerRevision: z.number(),
            }),
          }),
        ),
      }),
    ),
  })
  .partial();

// The parent already identifies the release. Spend the 30-target field budget
// on blocking paths instead of repeating release coordinates on every member.
// Selecting publishedArtifacts explicitly admits missing NuGet originals.
// Only an explicit verbose request opts in, including for injected single-target clients.
function licenseEvidenceFields(
  params: PackageSummaryParams | PackageSummaryBatchParams,
): string {
  if (params.includeVerboseFields === false) return "";
  const originals = params.includeVerboseFields === true && !params.compactJson;
  return `
    identifiedExpression
    limitations { code source message }
    publisherEvidence { observations { observation { scope field statements } } }
    repositoryInspectionAttempt { state cause }
    repositoryEvidence {
      repositoryUrl commitSha status
      fileSelection { blockers { path } }
      files { readTarget { target path } }
    }
    ${
      originals
        ? `
    publishedArtifacts {
      archiveUrl
      files {
        originalAvailable
        retrieval { path archiveSha256 readerRevision }
      }
    }`
        : ""
    }
  `;
}

const packageInfoOverviewSchema = z.object({
  package: packageInfoIdentitySchema,
  advisoryHistory: z
    .object({
      total: z.number().int().nonnegative(),
      recent: z.array(vulnerabilityOverviewSchema).nullable().optional(),
    })
    .nullable()
    .optional(),
  security: packageInfoSecuritySchema.nullable().optional(),
  selectedVersion: z.object({
    requestedVersion: z.string().nullable(),
    resolvedVersion: z.string().min(1),
    isLatest: z.boolean(),
    publishedAt: z.string().nullable().optional(),
    registryLatestDifference: registryLatestDifferenceSchema
      .nullable()
      .optional(),
    recentChangelogs: z.array(changelogEntrySchema).nullable().optional(),
    licenseInfo: licenseEvidenceSchema
      .extend({
        displayValue: z.string().nullable().optional(),
        releaseValue: z.string().nullable().optional(),
        kind: z.string().optional(),
        scope: z.string().nullable().optional(),
        status: z.string().optional(),
      })
      .optional(),
    lifecycle: packageLifecycleSchema.optional(),
    registryRepository: registryRepositorySchema.nullable().optional(),
    changelog: z
      .object({
        hasChangelog: z.boolean(),
        entry: changelogEntryDetailSchema,
      })
      .nullable()
      .optional(),
  }),
});

const packageInfoOverviewGraphQLResponseSchema = z.object({
  data: z
    .object({ packageInfo: packageInfoOverviewSchema.nullable().optional() })
    .nullable()
    .optional(),
  errors: z.array(graphQLErrorSchema).optional(),
});

function overviewCorpusFields(
  params: PackageSummaryParams | PackageSummaryBatchParams,
): string {
  return params.compactJson || params.includeVerboseFields === false
    ? COMPACT_CORPUS_FIELDS
    : CORPUS_FIELDS;
}

function overviewSupportView(
  params: PackageSummaryParams | PackageSummaryBatchParams,
): "text" | "json" | "verbose" {
  return params.includeVerboseFields === false
    ? "text"
    : params.compactJson
      ? "json"
      : "verbose";
}

function packageInfoOverviewQuery(params: PackageSummaryParams): string {
  const explicitSelection = params.version !== undefined;
  return `
query PackageInfoOverview(
  $registry: Registry!
  $name: String!
  $version: String
  $includeVerboseFields: Boolean!
) {
  packageInfo(registry: $registry, name: $name, version: $version) {
    package {
      name registry description homepage repositoryUrl
      latestVersion ${explicitSelection ? "" : "@include(if: $includeVerboseFields)"}
      latestVersionPublishedAt @include(if: $includeVerboseFields)
      versionCount @include(if: $includeVerboseFields)
      downloadsLastMonth downloadsTotal
      downloadsRefreshedAt @include(if: $includeVerboseFields)
      githubRepository {
        stargazersCount forksCount openIssuesCount archived
        language @include(if: $includeVerboseFields)
        topics @include(if: $includeVerboseFields)
        pushedAt @include(if: $includeVerboseFields)
        observedAt availability availabilityCheckedAt
      }
    }
    selectedVersion {
      requestedVersion resolvedVersion isLatest
      publishedAt
      registryLatestDifference { version reason }
      ${
        explicitSelection
          ? ""
          : `recentChangelogs(limit: 3) @include(if: $includeVerboseFields) {
        version publishedAt body
      }`
      }
      licenseInfo {
        displayValue
        releaseValue ${explicitSelection ? "" : "@include(if: $includeVerboseFields)"}
        kind @include(if: $includeVerboseFields)
        scope @include(if: $includeVerboseFields)
        status @include(if: $includeVerboseFields)
        ${licenseEvidenceFields(params)}
      }
      lifecycle {
        ${supportSelection(overviewSupportView(params))}
        findings { kind scope source sourceVersion observedAt reason reasonCodes replacement }
        retainedWarnings { classification reason }
        contentSafety { filtered }
      }
      registryRepository { id name url }
      ${
        explicitSelection
          ? `changelog @include(if: $includeVerboseFields) {
        hasChangelog entry { publishedAt body }
      }`
          : ""
      }
    }
    security {
      selectedVersionAffected assessmentStatus assessmentComplete assessmentReasons
      ${overviewCorpusFields(params)} ${params.view === "text" ? VULNERABILITY_OVERVIEW_TEXT : VULNERABILITY_COVERAGE_GAP_GUIDANCE}
      affectedVulnerabilityCount unknownVulnerabilityCount
      ${params.view === "text" ? VULNERABILITY_OVERVIEW_COUNTS_TEXT : VULNERABILITY_OVERVIEW_COUNTS_JSON}
    }
    advisoryHistory: nativeAdvisoryHistory {
      total
      recent @include(if: $includeVerboseFields) {
        osvId summary severityScore publishedAt
      }
    }
  }
}`;
}

// The batch preserves input positions. Reuse the two request echoes to stay
// within the 30-target budget while retaining server-resolved names and versions.
const packageInfoBatchItemSchema = packageInfoOverviewSchema.extend({
  package: packageInfoIdentitySchema.omit({ registry: true }),
  selectedVersion: packageInfoOverviewSchema.shape.selectedVersion.omit({
    requestedVersion: true,
  }),
});

const packageInfoBatchGraphQLResponseSchema = z.object({
  data: z
    .object({
      packageInfoBatch: z
        .array(z.object({ info: packageInfoBatchItemSchema.nullable() }))
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  errors: z.array(graphQLErrorSchema).optional(),
});

// Keep the qualified backend projection within the 30-target complexity limit.
const packageInfoBatchQuery = (params: PackageSummaryBatchParams): string => `
query PackageInfoBatch($targets: [PackageInfoTargetInput!]!, $includeVerboseFields: Boolean!) {
  packageInfoBatch(targets: $targets) {
    info {
      package {
        name
        description
        homepage
        repositoryUrl
        latestVersion
        latestVersionPublishedAt @include(if: $includeVerboseFields)
        versionCount @include(if: $includeVerboseFields)
        downloadsLastMonth
        downloadsTotal
        downloadsRefreshedAt @include(if: $includeVerboseFields)
        githubRepository {
          stargazersCount
          forksCount
          openIssuesCount
          archived
          language @include(if: $includeVerboseFields)
          topics @include(if: $includeVerboseFields)
          pushedAt @include(if: $includeVerboseFields)
          observedAt
          availability
          availabilityCheckedAt
        }
      }
      selectedVersion {
        resolvedVersion
        isLatest
        publishedAt
        registryLatestDifference {
          version
          reason
        }
        licenseInfo {
          displayValue
          releaseValue @include(if: $includeVerboseFields)
          kind @include(if: $includeVerboseFields)
          scope @include(if: $includeVerboseFields)
          status @include(if: $includeVerboseFields)
          ${licenseEvidenceFields(params)}
        }
        lifecycle {
          ${supportSelection(overviewSupportView(params))}
          findings {
            kind
            scope
            source
            sourceVersion
            observedAt
            reason
            reasonCodes
            replacement
          }
          retainedWarnings {
            classification
            reason
          }
          contentSafety {
            filtered
          }
        }
        registryRepository {
          id
          name
          url
        }
      }
      security {
        selectedVersionAffected
        assessmentStatus
        assessmentComplete
        assessmentReasons
        ${overviewCorpusFields(params)}
        ${params.view === "text" ? VULNERABILITY_OVERVIEW_TEXT : params.includeVerboseFields === false ? VULNERABILITY_COVERAGE_GAP_GUIDANCE : VULNERABILITY_COVERAGE_GAPS_FIELDS}
        affectedVulnerabilityCount
        unknownVulnerabilityCount
        ${params.view === "text" ? VULNERABILITY_OVERVIEW_COUNTS_TEXT : VULNERABILITY_OVERVIEW_COUNTS_JSON}
      }
      advisoryHistory: nativeAdvisoryHistory {
        total
        recent @include(if: $includeVerboseFields) {
          osvId
          summary
          severityScore
          publishedAt
        }
      }
    }
    ... on PackageInfoDefaultItem {
      info {
        selectedVersion {
          recentChangelogs(limit: 3) @include(if: $includeVerboseFields) {
            version
            publishedAt
            body
          }
        }
      }
    }
    ... on PackageInfoExplicitItem {
      info {
        selectedVersion {
          changelog @include(if: $includeVerboseFields) {
            hasChangelog
            entry {
              publishedAt
              body
            }
          }
        }
      }
    }
  }
}
`;

// --------------------------------------------------------------------
// Zod schema + query for packageVulnerabilities
// --------------------------------------------------------------------

const packageVersionIdentitySchema = z.object({
  name: z.string().nullable().optional(),
  registry: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  deprecated: z.boolean().nullable().optional(),
  deprecationReason: z.string().nullable().optional(),
  registryRepository: registryRepositorySchema.nullable().optional(),
});

const transitiveAuditAdvisorySchema = z.object({
  advisoryPublications: advisoryPublicationsSchema,
  osvId: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  severityScore: z.number().nullable().optional(),
  affectedVersionRanges: z.array(z.string()).nullable().optional(),
  fixedInVersions: z.array(z.string()).nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  modifiedAt: z.string().nullable().optional(),
  aliases: z.array(z.string()).nullable().optional(),
  isMalicious: z.boolean().nullable().optional(),
});

const transitiveAuditOccurrenceSchema = z.object({
  assessmentStatus: z.string().nullable().optional(),
  assessmentReasons: z.array(z.string()).nullable().optional(),
  version: z.string(),
  affectsResolvedVersion: z.boolean(),
  matchedAffectedVersionRanges: z.array(z.string()),
  fixVersionsAboveResolved: z.array(z.string()),
  nearestFixedVersion: z.string().nullable().optional(),
  advisory: transitiveAuditAdvisorySchema,
});

const transitiveAuditPackageSchema = z.object({
  registry: z.string(),
  name: z.string(),
  affectedCount: z.number().int().nonnegative(),
  nonAffectingCount: z.number().int().nonnegative(),
  unknownCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  advisoryOccurrences: z
    .array(transitiveAuditOccurrenceSchema)
    .nullable()
    .optional(),
});

const transitiveAuditCountSchema = z.object({
  totalVulnerabilities: z.number().int().nonnegative(),
});

const transitiveAuditSummarySchema = z.object({
  affected: transitiveAuditCountSchema,
  nonAffecting: transitiveAuditCountSchema,
  unknown: transitiveAuditCountSchema,
  combined: transitiveAuditCountSchema,
  totalPackagesAnalyzed: z.number().int().nonnegative(),
  packages: z.array(transitiveAuditPackageSchema),
  calculatedAt: z.string().nullable().optional(),
});

const transitiveAuditResponseSchema = z.object({
  package: packageVersionIdentitySchema.nullable().optional(),
  dependencies: z
    .object({
      transitive: z
        .object({
          vulnerabilitySummary: transitiveAuditSummarySchema
            .nullable()
            .optional(),
        })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
});

const transitiveAuditGraphQLResponseSchema = z.object({
  data: z
    .object({
      packageDependencies: transitiveAuditResponseSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  errors: z.array(graphQLErrorSchema).optional(),
});

const TRANSITIVE_AUDIT_SCOPE_FIELDS = {
  AFFECTED: { summary: "affected", packageCount: "affectedCount" },
  NON_AFFECTING: {
    summary: "nonAffecting",
    packageCount: "nonAffectingCount",
  },
  UNKNOWN: { summary: "unknown", packageCount: "unknownCount" },
  ALL: { summary: "combined", packageCount: "totalCount" },
} as const;

function buildPackageTransitiveVulnerabilityAuditQuery(
  scope: VulnerabilityScope,
): string {
  return `
query PackageTransitiveVulnerabilityAudit(
  $registry: Registry!
  $name: String!
  $version: String!
  $minSeverity: Float
  $scope: VulnerabilityScope!
  $includeTransitiveAdvisoryDetails: Boolean! = false
) {
  packageDependencies(
    registry: $registry
    name: $name
    version: $version
    includeTransitive: true
  ) {
    package {
      name
      registry
      version
    }
    dependencies {
      transitive {
        vulnerabilitySummary(minSeverity: $minSeverity) {
          affected { totalVulnerabilities }
          nonAffecting { totalVulnerabilities }
          unknown { totalVulnerabilities }
          combined { totalVulnerabilities }
          totalPackagesAnalyzed
          calculatedAt
          packages {
            registry
            name
            affectedCount
            nonAffectingCount
            unknownCount
            totalCount
            advisoryOccurrences(scope: $scope, minSeverity: $minSeverity) {
              version
              affectsResolvedVersion
              ${scope === "ALL" || scope === "UNKNOWN" ? "assessmentStatus" : ""}
              assessmentReasons ${scope === "NON_AFFECTING" ? "@include(if: $includeTransitiveAdvisoryDetails)" : ""}
              matchedAffectedVersionRanges
              fixVersionsAboveResolved
              nearestFixedVersion
              advisory {
                osvId
                ${ADVISORY_PUBLICATIONS_FIELDS}
                summary
                severityScore
                affectedVersionRanges @include(if: $includeTransitiveAdvisoryDetails)
                fixedInVersions @include(if: $includeTransitiveAdvisoryDetails)
                publishedAt
                modifiedAt
                aliases
                isMalicious
              }
            }
          }
        }
      }
    }
  }
}`;
}

// --------------------------------------------------------------------
// Zod schema + query for packageDependencies
// --------------------------------------------------------------------

const directDependencySchema = z.object({
  name: z.string().nullable().optional(),
  versionConstraint: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
});

const dependencyGraphNodeSchema = z.object({
  registry: z.string(),
  name: z.string(),
  version: z.string().nullable().optional(),
});

const dependencyGraphEdgeSchema = z.object({
  fromIndex: z.number().int().nullable().optional(),
  toIndex: z.number().int(),
  constraint: z.string().nullable().optional(),
  dependencyType: z.string().nullable().optional(),
});

const dependencyGraphSchema = z.object({
  formatVersion: z.number().int(),
  nodes: z.array(dependencyGraphNodeSchema),
  edges: z.array(dependencyGraphEdgeSchema),
});

const vulnerabilityCountSummarySchema = z.object({
  totalVulnerabilities: z.number().int(),
  critical: z.number().int(),
  high: z.number().int(),
  medium: z.number().int(),
  low: z.number().int(),
  unknown: z.number().int(),
});

const vulnerabilitySummaryDetailSchema = z.object({
  osvId: z.string().nullable().optional(),
  registry: z.string().nullable().optional(),
  packageName: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  severityScore: z.number().nullable().optional(),
  severityType: z.string().nullable().optional(),
  affectedVersionRanges: z.array(z.string()).nullable().optional(),
  fixedInVersions: z.array(z.string()).nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  modifiedAt: z.string().nullable().optional(),
  withdrawnAt: z.string().nullable().optional(),
  aliases: z.array(z.string()).nullable().optional(),
  isMalicious: z.boolean().nullable().optional(),
});

const transitiveDependencyVulnerabilitySchema = z.object({
  version: z.string(),
  affectsResolvedVersion: z.boolean(),
  matchedAffectedVersionRanges: z.array(z.string()),
  fixVersionsAboveResolved: z.array(z.string()),
  nearestFixedVersion: z.string().nullable().optional(),
  advisory: vulnerabilitySummaryDetailSchema,
});

const transitiveVulnerablePackageSchema = z.object({
  registry: z.string(),
  name: z.string(),
  versions: z.array(z.string()),
  affectedCount: z.number().int(),
  nonAffectingCount: z.number().int(),
  totalCount: z.number().int(),
  maxSeverityScore: z.number().nullable().optional(),
  maxSeverityLabel: z.string().nullable().optional(),
  advisoryIds: z.array(z.string()),
  mostCritical: vulnerabilitySummaryDetailSchema.nullable().optional(),
  advisoryOccurrences: z
    .array(transitiveDependencyVulnerabilitySchema)
    .nullable()
    .optional(),
});

const transitiveVulnerabilitySummarySchema = z
  .object({
    affected: vulnerabilityCountSummarySchema,
    nonAffecting: vulnerabilityCountSummarySchema,
    combined: vulnerabilityCountSummarySchema,
    totalPackagesAnalyzed: z.number().int(),
    affectedPackageCount: z.number().int(),
    packages: z.array(transitiveVulnerablePackageSchema),
    calculatedAt: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const dependencyDeprecationReasonSchema = z.object({
  version: z.string(),
  reason: z.string().nullable().optional(),
});

const deprecatedDependencySchema = z.object({
  registry: z.string(),
  name: z.string(),
  versions: z.array(z.string()),
  reasons: z.array(dependencyDeprecationReasonSchema),
});

const outdatedDependencyVersionSchema = z.object({
  version: z.string(),
  severity: z.string(),
});

const outdatedDependencySchema = z.object({
  registry: z.string(),
  name: z.string(),
  latestVersion: z.string().nullable().optional(),
  severity: z.string(),
  versions: z.array(outdatedDependencyVersionSchema),
  repositoryUrl: z.string().nullable().optional(),
});

const duplicateDependencySchema = z.object({
  registry: z.string().nullable().optional(),
  name: z.string(),
  versions: z.array(z.string()),
});

const dependencyConflictEdgeSchema = z.object({
  fromIndex: z.number().int().nullable().optional(),
  toIndex: z.number().int(),
  versionConstraint: z.string(),
  dependencyType: z.string(),
});

const dependencyConflictSchema = z.object({
  packageName: z.string(),
  requiredVersions: z.array(z.string()),
  conflictingEdges: z.array(dependencyConflictEdgeSchema),
});

const dependencyIssueConflictSchema = z.object({
  registry: z.string().nullable().optional(),
  name: z.string(),
  versions: z.array(z.string()),
  requiredVersions: z.array(z.string()),
  conflictingEdges: z.array(dependencyConflictEdgeSchema),
});

const dependencyIssuesSummarySchema = z
  .object({
    totalCount: z.number().int(),
    deprecatedCount: z.number().int(),
    outdatedCount: z.number().int(),
    duplicateCount: z.number().int(),
    conflictCount: z.number().int(),
    deprecatedPackages: z.array(deprecatedDependencySchema),
    outdatedPackages: z.array(outdatedDependencySchema),
    duplicatePackages: z.array(duplicateDependencySchema),
    conflicts: z.array(dependencyIssueConflictSchema),
  })
  .nullable()
  .optional();

const circularDependencyCycleSchema = z.object({
  cycleStart: z.string(),
  circularPath: z.array(z.string()),
  displayChain: z.string(),
});

const environmentMarkerSchema = z.object({
  type: z.string().nullable().optional(),
  value: z.string().nullable().optional(),
  raw: z.string().nullable().optional(),
});

const transitiveDependencySchema = z
  .object({
    totalEdges: z.number().int().nullable().optional(),
    uniquePackagesCount: z.number().int().nullable().optional(),
    uniqueDependencies: z.array(z.string()).nullable().optional(),
    dependencyConflicts: z
      .array(dependencyConflictSchema)
      .nullable()
      .optional(),
    circularDependencyCycles: z
      .array(circularDependencyCycleSchema)
      .nullable()
      .optional(),
    dependencyGraph: dependencyGraphSchema.nullable().optional(),
    vulnerabilitySummary: transitiveVulnerabilitySummarySchema,
    dependencyIssues: dependencyIssuesSummarySchema,
  })
  .nullable()
  .optional();

const dependencyBundleSchema = z
  .object({
    direct: z.array(directDependencySchema).nullable().optional(),
    transitive: transitiveDependencySchema,
  })
  .nullable()
  .optional();

const groupDependencySchema = z.object({
  name: z.string(),
  constraint: z.string().nullable().optional(),
});

const dependencyGroupSchema = z.object({
  name: z.string(),
  lifecycle: z.string(),
  conditionType: z.string(),
  conditionValue: z.string().nullable().optional(),
  selectionMode: z.string(),
  exclusiveGroup: z.string().nullable().optional(),
  fallbackPriority: z.number().int().nullable().optional(),
  compatibleWith: z.array(z.string()).nullable().optional(),
  defaultEnabled: z.boolean().nullable().optional(),
  dependencies: z.array(groupDependencySchema),
});

const dependencyGroupsInfoSchema = z
  .object({
    primaryGroup: z.string().nullable().optional(),
    environmentMarkers: z.array(environmentMarkerSchema).nullable().optional(),
    groups: z.array(dependencyGroupSchema),
  })
  .nullable()
  .optional();

const dependencyReportResponseSchema = z.object({
  package: packageVersionIdentitySchema.nullable().optional(),
  dependencies: dependencyBundleSchema,
  dependencyGroups: dependencyGroupsInfoSchema,
});

const dependenciesGraphQLResponseSchema = z.object({
  data: z
    .object({
      packageDependencies: dependencyReportResponseSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  errors: z.array(graphQLErrorSchema).optional(),
});

const PACKAGE_DEPENDENCIES_QUERY = `
query PackageDependencies(
  $registry: Registry!
  $name: String!
  $version: String
  $includeTransitive: Boolean
  $includeTransitiveDetails: Boolean! = true
  $includeDependencyGraph: Boolean! = true
  $includeGroups: Boolean! = true
  $includeDependencyIssues: Boolean! = false
  $maxDepth: Int
  $lifecycle: [String!]
) {
  packageDependencies(
    registry: $registry
    name: $name
    version: $version
    includeTransitive: $includeTransitive
    maxDepth: $maxDepth
    lifecycle: $lifecycle
  ) {
    package {
      name
      registry
      version
      registryRepository { id name url }
    }
    dependencies {
      # Backend-side summary block intentionally not selected — our
      # envelope computes runtime.count client-side from direct[].length
      # so the invariant runtime.count === runtime.items.length always
      # holds regardless of backend-side drift.
      direct {
        name
        versionConstraint
        type
      }
      transitive {
        totalEdges @include(if: $includeTransitiveDetails)
        uniquePackagesCount @include(if: $includeTransitiveDetails)
        uniqueDependencies @include(if: $includeTransitiveDetails)
        dependencyConflicts @include(if: $includeTransitiveDetails) {
          packageName
          requiredVersions
          conflictingEdges {
            fromIndex
            toIndex
            versionConstraint
            dependencyType
          }
        }
        circularDependencyCycles @include(if: $includeTransitiveDetails) {
          cycleStart
          circularPath
          displayChain
        }
        dependencyGraph @include(if: $includeDependencyGraph) {
          formatVersion
          nodes {
            registry
            name
            version
          }
          edges {
            fromIndex
            toIndex
            constraint
            dependencyType
          }
        }
        dependencyIssues @include(if: $includeDependencyIssues) {
          totalCount
          deprecatedCount
          outdatedCount
          duplicateCount
          conflictCount
          deprecatedPackages {
            registry
            name
            versions
            reasons {
              version
              reason
            }
          }
          outdatedPackages {
            registry
            name
            latestVersion
            severity
            versions {
              version
              severity
            }
            repositoryUrl
          }
          duplicatePackages {
            registry
            name
            versions
          }
          conflicts {
            registry
            name
            versions
            requiredVersions
            conflictingEdges {
              fromIndex
              toIndex
              versionConstraint
              dependencyType
            }
          }
        }
      }
    }
    dependencyGroups @include(if: $includeGroups) {
      primaryGroup
      environmentMarkers {
        type
        value
        raw
      }
      groups {
        name
        lifecycle
        conditionType
        conditionValue
        selectionMode
        exclusiveGroup
        fallbackPriority
        compatibleWith
        defaultEnabled
        dependencies {
          name
          constraint
        }
      }
    }
  }
}`;

const PACKAGE_UPGRADE_DEPENDENCY_PROBE_QUERY = `
query PackageUpgradeDependencyProbe(
  $registry: Registry!
  $name: String!
  $version: String!
  $includeTransitiveRisk: Boolean!
  $includeTransitiveSecurity: Boolean!
  $includeDependencyIssues: Boolean!
  $includeDependencyChanges: Boolean!
  $includeGroups: Boolean!
  $lifecycle: [String!]
  $minSeverity: Float
) {
  packageDependencies(
    registry: $registry
    name: $name
    version: $version
    includeTransitive: $includeTransitiveRisk
    lifecycle: $lifecycle
  ) {
    package {
      name
      registry
      version
      registryRepository { id name url }
      publishedAt
      deprecated
      deprecationReason
    }
    dependencies {
      direct {
        name
        versionConstraint
        type
      }
      transitive @include(if: $includeTransitiveRisk) {
        dependencyGraph @include(if: $includeDependencyChanges) {
          formatVersion
          nodes {
            registry
            name
            version
          }
          edges {
            fromIndex
            toIndex
            constraint
            dependencyType
          }
        }
        vulnerabilitySummary(minSeverity: $minSeverity) @include(if: $includeTransitiveSecurity) {
          affected {
            totalVulnerabilities
            critical
            high
            medium
            low
            unknown
          }
          nonAffecting {
            totalVulnerabilities
            critical
            high
            medium
            low
            unknown
          }
          combined {
            totalVulnerabilities
            critical
            high
            medium
            low
            unknown
          }
          totalPackagesAnalyzed
          affectedPackageCount
          calculatedAt
          packages {
            registry
            name
            versions
            affectedCount
            nonAffectingCount
            totalCount
            maxSeverityScore
            maxSeverityLabel
            advisoryIds(scope: AFFECTED)
            mostCritical {
              osvId
              registry
              packageName
              summary
              severityScore
              severityType
              affectedVersionRanges
              fixedInVersions
              publishedAt
              modifiedAt
              withdrawnAt
              aliases
              isMalicious
            }
            advisoryOccurrences(scope: AFFECTED, minSeverity: $minSeverity, limit: 5) {
              version
              affectsResolvedVersion
              matchedAffectedVersionRanges
              fixVersionsAboveResolved
              nearestFixedVersion
              advisory {
                osvId
                registry
                packageName
                summary
                severityScore
                severityType
                affectedVersionRanges
                fixedInVersions
                publishedAt
                modifiedAt
                withdrawnAt
                aliases
                isMalicious
              }
            }
          }
        }
        dependencyIssues @include(if: $includeDependencyIssues) {
          totalCount
          deprecatedCount
          outdatedCount
          duplicateCount
          conflictCount
          deprecatedPackages {
            registry
            name
            versions
            reasons {
              version
              reason
            }
          }
          outdatedPackages {
            registry
            name
            latestVersion
            severity
            versions {
              version
              severity
            }
            repositoryUrl
          }
          duplicatePackages {
            registry
            name
            versions
          }
          conflicts {
            registry
            name
            versions
            requiredVersions
            conflictingEdges {
              fromIndex
              toIndex
              versionConstraint
              dependencyType
            }
          }
        }
      }
    }
    dependencyGroups @include(if: $includeGroups) {
      primaryGroup
      environmentMarkers {
        type
        value
        raw
      }
      groups {
        name
        lifecycle
        conditionType
        conditionValue
        selectionMode
        exclusiveGroup
        fallbackPriority
        compatibleWith
        defaultEnabled
        dependencies {
          name
          constraint
        }
      }
    }
  }
}`;

// --------------------------------------------------------------------
// Zod schema + query for packageUpgradeReview
// --------------------------------------------------------------------

const packageUpgradeAdvisorySchema = z.object({
  advisoryPublications: advisoryPublicationsSchema,
  assessmentStatus: z.string().nullable().optional(),
  assessmentReasons: z.array(z.string()).nullable().optional(),
  id: z.string().nullable().optional(),
  aliases: z.array(z.string()),
  summary: z.string().nullable().optional(),
  severity: z.number().nullable().optional(),
  severityLabel: z.string().nullable().optional(),
  fixedIn: z.array(z.string()),
  isMalicious: z.boolean().nullable().optional(),
});

const packageUpgradeVersionVulnerabilitySummarySchema = z
  .object({
    unknownVulnerabilityCount: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .optional(),
    assessmentStatus: z.string().nullable().optional(),
    version: z.string(),
    publishedAt: z.string().nullable().optional(),
    deprecated: z.boolean().nullable().optional(),
    deprecationReason: z.string().nullable().optional(),
    affectedCount: z.number().int(),
    nonAffectingCount: z.number().int(),
    allCount: z.number().int(),
    lastModifiedAt: z.string().nullable().optional(),
    advisories: z.array(packageUpgradeAdvisorySchema),
  })
  .nullable()
  .optional();

const packageUpgradeTransitivePackagePageSchema = z.object({
  entries: z.array(
    z.object({
      advisoryPublications: advisoryPublicationsSchema,
      id: z.string(),
      registry: z.string(),
      name: z.string(),
      versions: z.array(z.string()),
      affectedCount: z.number().int(),
      maxSeverityScore: z.number().nullable().optional(),
      maxSeverityLabel: z.string().nullable().optional(),
      advisoryIds: z.array(z.string()),
    }),
  ),
  totalCount: z.number().int(),
  truncated: z.boolean(),
});

const packageUpgradeTransitiveSecuritySchema = z
  .object({
    currentAffected: z.number().int(),
    targetAffected: z.number().int(),
    introducedPackages: z.array(z.string()),
    fixedPackages: z.array(z.string()),
    introducedPackageDetails: packageUpgradeTransitivePackagePageSchema,
    fixedPackageDetails: packageUpgradeTransitivePackagePageSchema,
    stillAffectedPackageDetails: packageUpgradeTransitivePackagePageSchema,
  })
  .nullable()
  .optional();

const bundledComponentSchema: z.ZodType<PackageUpgradeBundledComponent> =
  z.object({
    component: z.string(),
    currentVersions: z.array(z.string()).nullable(),
    targetVersions: z.array(z.string()).nullable(),
    fixedCount: z.number().int().nonnegative(),
    notAddressedCount: z.number().int().nonnegative(),
    introducedCount: z.number().int().nonnegative(),
    targetAffectedCount: z.number().int().nonnegative().nullable(),
  });
const bundledComponents = z.array(bundledComponentSchema).nullish();
const bundledComponentFields =
  "bundledComponents { component currentVersions targetVersions fixedCount notAddressedCount introducedCount targetAffectedCount }";

const packageUpgradeSecuritySchema = z.object({
  current: packageUpgradeVersionVulnerabilitySummarySchema,
  target: packageUpgradeVersionVulnerabilitySummarySchema,
  added: z.array(packageUpgradeAdvisorySchema),
  removed: z.array(packageUpgradeAdvisorySchema),
  notAddressed: z.array(packageUpgradeAdvisorySchema),
  bundledComponents,
  transitive: packageUpgradeTransitiveSecuritySchema,
});

const packageUpgradeChangelogEntrySchema = z.object({
  detailSource: z.string().nullable(),
  version: z.string().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  htmlUrl: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  bodyPreview: z.string().nullable().optional(),
  headline: z.string().nullable().optional(),
});

const changelogKindSchema = z
  .enum([
    "REMOVES_OR_RENAMES_API",
    "CHANGES_BEHAVIOR_OR_DEFAULT",
    "RAISES_RUNTIME_OR_PLATFORM_REQUIREMENT",
    "CHANGES_PACKAGING_OR_MODULE_FORMAT",
    "DEPRECATES_WITHOUT_REMOVAL",
    "SECURITY_FIX",
    "NOTABLE_CHANGE",
  ])
  .nullable();

const packageUpgradeChangelogRiskCoverageSchema = z.object({
  versionsClassified: z.number().int(),
  versionsNotAssessed: z.number().int(),
  versionsWithoutNotes: z.number().int(),
  versionsUnparseable: z.number().int(),
  unitsNoImpact: z.number().int(),
  itemsMustActConfident: z.number().int(),
  itemsMustActAmbiguous: z.number().int(),
  itemsShouldKnowConfident: z.number().int(),
  itemsShouldKnowAmbiguous: z.number().int(),
  itemsUnclassified: z.number().int(),
});

const changelogStatementClassificationSchema = z.object({
  tier: z.enum(["MUST_ACT", "SHOULD_KNOW", "NO_IMPACT", "UNCLASSIFIED"]),
  ambiguous: z.boolean(),
  kind: changelogKindSchema,
  tierConfidence: z.number().min(0).max(1).nullable().optional(),
  kindConfidence: z.number().min(0).max(1).nullable().optional(),
  model: z.string().optional(),
  formulation: z.string().optional(),
});
const changelogStatementContextSchema = z.object({
  heading: z.string().nullable(),
  text: z.string(),
  textTruncated: z.boolean(),
  fullText: z.string().optional(),
});
const changelogStatementSchema = z.object({
  version: z.string(),
  position: z.number().int().nonnegative(),
  sourceIndex: z.number().int().nonnegative(),
  sourcePosition: z.number().int().nonnegative().optional(),
  heading: z.string().nullable(),
  source: z.string().nullable(),
  url: z.string().nullable(),
  commits: z
    .array(z.object({ sha: z.string(), url: z.string().nullable() }))
    .nullable()
    .optional(),
  text: z.string(),
  textTruncated: z.boolean(),
  fullText: z.string().optional(),
  context: changelogStatementContextSchema.nullable(),
  classification: changelogStatementClassificationSchema.nullable(),
});
const changelogStatementCoverageSchema = z.object({
  version: z.string(),
  status: z.enum([
    "CLASSIFIED",
    "NOT_ASSESSED",
    "WITHOUT_NOTES",
    "UNPARSEABLE",
  ]),
  statementsTotal: z.number().int().nonnegative(),
  statementsAssessed: z.number().int().nonnegative().optional(),
  statementsNotAssessed: z.number().int().nonnegative().optional(),
  statementsNoImpact: z.number().int().nonnegative().optional(),
  statementsUnclassified: z.number().int().nonnegative().optional(),
  generation: z
    .object({
      status: z.enum(["GENERATED", "PENDING", "NOT_GENERATED"]),
      reason: z.string().nullable(),
    })
    .nullable(),
});
const changelogEvidenceSchema = z.object({
  items: z.array(changelogStatementSchema),
  coverage: z.array(changelogStatementCoverageSchema),
  totalCount: z.number().int().nonnegative(),
  matchingCount: z.number().int().nonnegative(),
});
type ChangelogEvidence = z.infer<typeof changelogEvidenceSchema>;
const changelogStatementPageSchema = changelogEvidenceSchema.extend({
  remainingCount: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().nullable(),
  hasMore: z.boolean(),
});
type ChangelogStatementPage = z.infer<typeof changelogStatementPageSchema>;

const packageUpgradeChangelogSchema = z.object({
  statements: changelogEvidenceSchema.optional(),
  riskCoverage: packageUpgradeChangelogRiskCoverageSchema,
  source: z.string().nullable().optional(),
  fallback: z.string().nullable().optional(),
  entries: z.array(packageUpgradeChangelogEntrySchema).optional(),
  sampledEntries: z.array(packageUpgradeChangelogEntrySchema).optional(),
  totalEntries: z.number().int(),
  totalEntriesWithBodies: z.number().int(),
  truncated: z.boolean(),
  hasReleaseNoteBodies: z.boolean(),
});

const packageUpgradeCompatibilitySchema = z
  .object({
    peerDependencyChanges: z.array(z.string()),
    notes: z.array(z.string()),
  })
  .nullable()
  .optional();

const packageUpgradeDependencyChangeItemSchema = z.object({
  name: z.string(),
  registry: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  fromVersions: z.array(z.string()),
  toVersions: z.array(z.string()),
  constraint: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
});

const packageUpgradeDependencyChangeGroupSchema = z.object({
  added: z.array(packageUpgradeDependencyChangeItemSchema),
  removed: z.array(packageUpgradeDependencyChangeItemSchema),
  changed: z.array(packageUpgradeDependencyChangeItemSchema),
});

const packageUpgradeDependencyChangesSchema = z
  .object({
    direct: packageUpgradeDependencyChangeGroupSchema,
    transitive: packageUpgradeDependencyChangeGroupSchema,
  })
  .nullable()
  .optional();

const packageUpgradeDependencyIssuesSchema = z
  .object({
    currentTotal: z.number().int(),
    targetTotal: z.number().int(),
    introducedDeprecated: z.array(z.string()),
    introducedDuplicates: z.array(z.string()),
    introducedConflicts: z.array(z.string()),
    introducedOutdated: z.array(z.string()),
  })
  .nullable()
  .optional();

const packageUpgradeReviewSchema = z.object({
  lifecycle: z
    .object({
      current: reportLifecycleSchema.nullish(),
      target: reportLifecycleSchema.nullish(),
    })
    .nullish(),
  registry: z.string(),
  name: z.string(),
  currentVersion: z.string(),
  targetVersion: z.string(),
  currentResolvedVersion: z.string().nullish(),
  targetResolvedVersion: z.string().nullish(),
  latestVersion: z.string().nullable().optional(),
  versionDelta: z.string(),
  migrationGuides: z
    .array(
      z.object({ url: z.string(), label: z.string().nullable().optional() }),
    )
    .nullable()
    .optional(),
  security: packageUpgradeSecuritySchema,
  changelog: packageUpgradeChangelogSchema,
  compatibility: packageUpgradeCompatibilitySchema,
  dependencyChanges: packageUpgradeDependencyChangesSchema,
  dependencyIssues: packageUpgradeDependencyIssuesSchema,
  unknownDetails: z
    .array(
      z.object({
        section: z.string(),
        code: z.string(),
        message: z.string(),
        retryable: z.boolean().nullable().optional(),
      }),
    )
    .nullable()
    .optional(),
});

const packageUpgradeReviewResponseSchema = z.object({
  summary: z.object({
    total: z.number().int(),
    withUnknowns: z.number().int(),
    withAddedAdvisories: z.number().int(),
    withDirectDependencyChanges: z.number().int(),
    withTransitiveVulnerabilityAdditions: z.number().int(),
  }),
  reviews: z.array(packageUpgradeReviewSchema),
});

const packageUpgradeReviewGraphQLResponseSchema = z.object({
  data: z
    .object({
      packageUpgradeReview: packageUpgradeReviewResponseSchema
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  errors: z.array(graphQLErrorSchema).optional(),
});

/** Upgrade projections share statement fields with standalone changelog. */
const summaryVersion = packageUpgradeVersionVulnerabilitySummarySchema
  .unwrap()
  .unwrap()
  .omit({ advisories: true, nonAffectingCount: true });
const summaryPage = packageUpgradeTransitivePackagePageSchema.omit({
  entries: true,
});
const deltaRows = z.array(packageUpgradeAdvisorySchema.pick({ id: true }));
const dependencyRows = z.array(z.object({ name: z.string() }));
const summaryEvidence = changelogEvidenceSchema.partial({ items: true });
const summaryReview = packageUpgradeReviewSchema.extend({
  security: z.object({
    current: summaryVersion.nullish(),
    target: summaryVersion
      .extend({
        advisories: z.array(
          packageUpgradeAdvisorySchema.omit({ aliases: true }),
        ),
      })
      .nullish(),
    added: deltaRows,
    removed: deltaRows,
    notAddressed: deltaRows,
    bundledComponents,
    transitive: z
      .object({
        currentAffected: z.number().int().nonnegative(),
        targetAffected: z.number().int().nonnegative(),
        introducedPackageDetails: summaryPage,
        fixedPackageDetails: summaryPage,
        stillAffectedPackageDetails: summaryPage,
      })
      .nullish(),
  }),
  changelog: z.object({
    riskCoverage: packageUpgradeChangelogRiskCoverageSchema,
    statements: summaryEvidence,
    fallback: z.string().nullish(),
    entries: z
      .array(packageUpgradeChangelogEntrySchema.omit({ detailSource: true }))
      .optional(),
  }),
  dependencyChanges: z
    .object({
      direct: z.object({
        added: dependencyRows,
        removed: dependencyRows,
        changed: dependencyRows,
      }),
    })
    .nullish(),
});
const summaryGraphQL = z.object({
  errors: z.array(graphQLErrorSchema).optional(),
  data: z
    .object({
      packageUpgradeReview: packageUpgradeReviewResponseSchema
        .extend({ reviews: z.array(summaryReview) })
        .nullish(),
    })
    .nullish(),
});

export function packageUpgradeSummaryQuery(
  single: boolean,
  includeTargetReasons = false,
): string {
  const lifecycle = lifecycleFields("json");
  const version =
    "version deprecated deprecationReason affectedCount unknownVulnerabilityCount assessmentStatus allCount";
  return `query PackageUpgradeReview($packages:[PackageUpgradeReviewPackageInput!]!, $selection:UpgradeEvidenceSelection!,
 $includeTransitiveSecurity:Boolean!, $includeDependencyIssues:Boolean!, $minSeverity:Float, $changelogLimit:Int!) {
 packageUpgradeReview(packages:$packages,includeTransitiveSecurity:$includeTransitiveSecurity,minSeverity:$minSeverity,changelogLimit:$changelogLimit){
 summary { total withUnknowns withAddedAdvisories withDirectDependencyChanges withTransitiveVulnerabilityAdditions }
 reviews {
 registry name currentVersion targetVersion currentResolvedVersion targetResolvedVersion latestVersion versionDelta
 lifecycle { current { ${lifecycle} } target { ${lifecycle} } }
 migrationGuides { url label }
 security {
 current { ${version} }
 target { ${version} advisories { id summary severity severityLabel fixedIn isMalicious ${includeTargetReasons ? "assessmentReasons" : ""} ${ADVISORY_PUBLICATIONS_FIELDS} } }
 added { id } removed { id } notAddressed { id }
 ${bundledComponentFields}
 transitive @include(if:$includeTransitiveSecurity) {
 currentAffected targetAffected
 introducedPackageDetails(first:50) { totalCount truncated }
 fixedPackageDetails(first:50) { totalCount truncated }
 stillAffectedPackageDetails(first:50) { totalCount truncated }
 }
 }
 changelog {
 statements: evidence(selection:$selection) { totalCount matchingCount ${changelogEvidenceFields(false, true, single)} }
 riskCoverage { versionsClassified versionsNotAssessed versionsWithoutNotes versionsUnparseable unitsNoImpact
 itemsMustActConfident itemsMustActAmbiguous itemsShouldKnowConfident itemsShouldKnowAmbiguous itemsUnclassified }
 ${single ? "fallback entries {version publishedAt htmlUrl}" : ""}
 }
 compatibility {peerDependencyChanges notes}
 dependencyChanges {direct {added {name} removed {name} changed {name}}}
 dependencyIssues @include(if:$includeDependencyIssues) {currentTotal targetTotal introducedDeprecated introducedDuplicates introducedConflicts introducedOutdated}
 unknownDetails {section code message retryable}
 }
 }
 }`;
}

function parseUpgradeSummary(
  data: NonNullable<
    NonNullable<z.infer<typeof summaryGraphQL>["data"]>["packageUpgradeReview"]
  >,
  params: PackageUpgradeReviewParams,
): PackageUpgradeSummaryResponse {
  const selection = params.changesSelection ?? "focused";
  const invalid = (): never => {
    throw new MalformedPackageIntelligenceResponseError(
      "Inconsistent upgrade summary evidence.",
    );
  };
  if (
    data.reviews.length !== params.packages.length ||
    data.summary.total !== params.packages.length
  )
    invalid();
  return {
    summary: data.summary,
    reviews: data.reviews.map((row, index) => {
      const input = params.packages[index] ?? invalid();
      if (
        row.registry.toLowerCase() !== input.registry.toLowerCase() ||
        row.name.toLowerCase() !== input.name.toLowerCase() ||
        row.currentVersion !== input.currentVersion ||
        row.targetVersion !== input.targetVersion
      )
        invalid();
      const { lifecycle, ...rest } = row;
      const { statements: e, riskCoverage: r } = row.changelog;
      const action = r.itemsMustActConfident + r.itemsMustActAmbiguous;
      const important =
        action + r.itemsShouldKnowConfident + r.itemsShouldKnowAmbiguous;
      const expected = {
        all: e.totalCount,
        focused: e.totalCount - r.unitsNoImpact,
        actionable: action,
        important,
      };
      if (
        e.matchingCount !== expected[selection] ||
        e.matchingCount > e.totalCount ||
        new Set(e.coverage.map((c) => c.version)).size !== e.coverage.length ||
        e.coverage.reduce((n, c) => n + c.statementsTotal, 0) !==
          e.totalCount ||
        e.coverage.reduce((n, c) => n + (c.statementsNoImpact ?? 0), 0) !==
          r.unitsNoImpact ||
        e.coverage.reduce((n, c) => n + (c.statementsUnclassified ?? 0), 0) !==
          r.itemsUnclassified ||
        e.coverage.some(
          (c) =>
            c.statementsAssessed === undefined ||
            c.statementsNotAssessed === undefined ||
            c.statementsNoImpact === undefined ||
            c.statementsUnclassified === undefined ||
            c.statementsAssessed + c.statementsNotAssessed !==
              c.statementsTotal ||
            c.statementsNoImpact + c.statementsUnclassified >
              c.statementsAssessed,
        ) ||
        important +
          r.itemsUnclassified +
          r.unitsNoImpact +
          e.coverage.reduce((n, c) => n + (c.statementsNotAssessed ?? 0), 0) !==
          e.totalCount ||
        ["CLASSIFIED", "NOT_ASSESSED", "WITHOUT_NOTES", "UNPARSEABLE"].some(
          (status, i) =>
            e.coverage.filter((c) => c.status === status).length !==
            [
              r.versionsClassified,
              r.versionsNotAssessed,
              r.versionsWithoutNotes,
              r.versionsUnparseable,
            ][i],
        )
      )
        invalid();
      const review = {
        ...(stripNullProperties(rest) as object),
        ...(lifecycle ? { lifecycle } : {}),
      } as PackageUpgradeSummaryResponse["reviews"][number];
      // Null versions and counts mean unknown. Preserve them in both projections.
      if (row.security.bundledComponents)
        review.security.bundledComponents = row.security.bundledComponents;
      if (params.packages.length === 1) {
        const items = e.items ?? invalid();
        const statements = collectChangelogStatements(
          [{ ...e, items }],
          selection === "actionable" || selection === "important"
            ? "tiers"
            : selection,
        );
        validateUpgradeStatementCounts(statements, r, selection);
        review.changelog.statements = statements;
      }
      return review;
    }),
  };
}

export function packageUpgradeReviewQuery(
  params: PackageUpgradeReviewParams,
): string {
  const view = params.changelogView ?? "text";
  const statements =
    view === "triage"
      ? ""
      : `statements: evidence(selection: $selection) {
      totalCount matchingCount
      ${changelogEvidenceFields(view === "json", true)}
    }`;
  const lifecycle = lifecycleFields(
    params.verbose ? "verbose" : view === "json" ? "json" : "review",
  );
  return `
query PackageUpgradeReview(
  ${view !== "triage" ? "$selection: UpgradeEvidenceSelection!" : ""}
  $packages: [PackageUpgradeReviewPackageInput!]!
  $includeTransitiveSecurity: Boolean!
  $includeDependencyIssues: Boolean!
  $minSeverity: Float
  $changelogLimit: Int!
) {
  packageUpgradeReview(
    packages: $packages
    includeTransitiveSecurity: $includeTransitiveSecurity
    minSeverity: $minSeverity
    changelogLimit: $changelogLimit
  ) {
    summary {
      total
      withUnknowns
      withAddedAdvisories
      withDirectDependencyChanges
      withTransitiveVulnerabilityAdditions
    }
    reviews {
      registry
      name
      currentVersion
      targetVersion
      currentResolvedVersion
      targetResolvedVersion
      latestVersion
      versionDelta
      lifecycle { current { ${lifecycle} } target { ${lifecycle} } }
      migrationGuides { url label }
      security {
        current {
          version
          publishedAt
          deprecated
          deprecationReason
          affectedCount
          nonAffectingCount
          unknownVulnerabilityCount
          assessmentStatus
          allCount
          lastModifiedAt
          advisories {
            ...PackageUpgradeAdvisoryFields
          }
        }
        target {
          version
          publishedAt
          deprecated
          deprecationReason
          affectedCount
          nonAffectingCount
          unknownVulnerabilityCount
          assessmentStatus
          allCount
          lastModifiedAt
          advisories {
            ...PackageUpgradeAdvisoryFields
            ${view === "triage" ? ADVISORY_PUBLICATIONS_FIELDS : ""}
          }
        }
        added {
          ...PackageUpgradeAdvisoryFields
          ${view === "text" ? ADVISORY_PUBLICATIONS_FIELDS : ""}
        }
        removed {
          ...PackageUpgradeAdvisoryFields
          ${view === "text" ? ADVISORY_PUBLICATIONS_FIELDS : ""}
        }
        notAddressed {
          ...PackageUpgradeAdvisoryFields
          ${view === "text" ? ADVISORY_PUBLICATIONS_FIELDS : ""}
        }
        ${bundledComponentFields}
        transitive @include(if: $includeTransitiveSecurity) {
          currentAffected
          targetAffected
          introducedPackages
          fixedPackages
          introducedPackageDetails(first: 50) {
            ...PackageUpgradeTransitivePackagePageFields
          }
          fixedPackageDetails(first: 50) {
            ...PackageUpgradeTransitivePackagePageFields
          }
          stillAffectedPackageDetails(first: 50) {
            ...PackageUpgradeTransitivePackagePageFields
          }
        }
      }
      changelog {
        ${statements}
        riskCoverage {
          versionsClassified
          versionsNotAssessed
          versionsWithoutNotes
          versionsUnparseable
          unitsNoImpact
          itemsMustActConfident
          itemsMustActAmbiguous
          itemsShouldKnowConfident
          itemsShouldKnowAmbiguous
          itemsUnclassified
        }
        source
        fallback
        ${
          view === "triage"
            ? ""
            : `entries { detailSource version publishedAt htmlUrl ${view === "json" ? "body bodyPreview headline" : ""} }
        sampledEntries { detailSource version publishedAt htmlUrl ${view === "json" ? "body bodyPreview headline" : ""} }`
        }
        totalEntries
        totalEntriesWithBodies
        truncated
        hasReleaseNoteBodies
      }
      compatibility {
        peerDependencyChanges
        notes
      }
      dependencyChanges {
        direct {
          ...PackageUpgradeDependencyChangeGroupFields
        }
        transitive {
          ...PackageUpgradeDependencyChangeGroupFields
        }
      }
      dependencyIssues @include(if: $includeDependencyIssues) {
        currentTotal
        targetTotal
        introducedDeprecated
        introducedDuplicates
        introducedConflicts
        introducedOutdated
      }
      unknownDetails { section code message ${view === "json" ? "retryable" : ""} }
    }
  }
}

fragment PackageUpgradeAdvisoryFields on PackageUpgradeAdvisorySummary {
  ${view !== "triage" ? "assessmentStatus assessmentReasons" : ""}
  ${view === "json" ? ADVISORY_PUBLICATIONS_FIELDS : ""}
  id
  aliases
  summary
  severity
  severityLabel
  fixedIn
  isMalicious
}

fragment PackageUpgradeTransitivePackagePageFields on PackageUpgradeTransitivePackagePage {
  entries {
    id
    registry
    name
    versions
    affectedCount
    maxSeverityScore
    maxSeverityLabel
    advisoryIds
    ${view !== "triage" ? ADVISORY_PUBLICATIONS_FIELDS : ""}
  }
  totalCount
  truncated
}

fragment PackageUpgradeDependencyChangeGroupFields on PackageUpgradeDependencyChangeGroup {
  added {
    name
    registry
    version
    fromVersions
    toVersions
    constraint
    type
  }
  removed {
    name
    registry
    version
    fromVersions
    toVersions
    constraint
    type
  }
  changed {
    name
    registry
    version
    fromVersions
    toVersions
    constraint
    type
  }
}`;
}

// --------------------------------------------------------------------
// Zod schema + query for packageChangelog
// --------------------------------------------------------------------

const changelogReportResponseSchema = z.object({
  source: z.string().nullable().optional(),
  entries: z.array(changelogEntryDetailSchema).nullable().optional(),
  statements: changelogStatementPageSchema.optional(),
});
const exactChangelogDetailSchema = z.object({
  detailSource: z.string().nullable().optional(),
  hasChangelog: z.boolean().optional(),
  entry: changelogEntryDetailSchema.nullable().optional(),
  statements: changelogStatementPageSchema.optional(),
});
const changelogGraphQLResponseSchema = z.object({
  data: z
    .object({
      packageChangelog: changelogReportResponseSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  errors: z.array(graphQLErrorSchema).optional(),
});
const exactChangelogGraphQLResponseSchema = z.object({
  data: z
    .object({
      packageInfo: z
        .object({
          selectedVersion: z
            .object({
              resolvedVersion: z.string().optional(),
              changelog: exactChangelogDetailSchema.nullable().optional(),
            })
            .nullable()
            .optional(),
        })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  errors: z.array(graphQLErrorSchema).optional(),
});

function changelogEvidenceFields(
  json: boolean,
  assessment: boolean,
  includeItems = true,
): string {
  const coverage = `
    coverage { version status statementsTotal generation { status reason } ${assessment ? "statementsAssessed statementsNotAssessed statementsNoImpact statementsUnclassified" : ""} }
    `;
  if (!includeItems) return coverage;
  return `${coverage} items {
      version position sourceIndex heading source url text textTruncated
      ${json ? "commits { sha url } sourcePosition fullText" : ""}
      context { heading text textTruncated ${json ? "fullText" : ""} }
      classification { tier ambiguous kind ${json ? "tierConfidence kindConfidence model formulation" : ""} }
    }`;
}

function validateChangelogEvidenceFields(
  page: ChangelogEvidence,
  json: boolean,
): void {
  if (
    json &&
    page.items.some(
      (item) =>
        item.commits === undefined ||
        item.fullText === undefined ||
        item.sourcePosition === undefined ||
        (item.context && item.context.fullText === undefined) ||
        (item.classification &&
          (item.classification.model === undefined ||
            item.classification.formulation === undefined ||
            item.classification.tierConfidence === undefined ||
            item.classification.kindConfidence === undefined)),
    )
  )
    throw new MalformedPackageIntelligenceResponseError(
      "Missing selected changelog statement evidence fields.",
    );
}

function validateChangelogStatementPage(
  page: ChangelogStatementPage,
  offset: number,
  json: boolean,
): void {
  validateChangelogEvidenceFields(page, json);
  const next = offset + page.items.length;
  if (
    page.items.length > 100 ||
    page.remainingCount !== page.matchingCount - next ||
    page.hasMore !== page.remainingCount > 0 ||
    (page.hasMore
      ? page.nextOffset !== next || next <= offset
      : page.nextOffset !== null)
  )
    throw new MalformedPackageIntelligenceResponseError(
      "Invalid changelog statement page progress.",
    );
}

function changelogCoverageSignature(
  coverage: ChangelogStatementPage["coverage"] | ChangelogStatementCoverage[],
): string {
  return JSON.stringify(
    coverage.map((c) => [
      c.version,
      c.status,
      c.statementsTotal,
      c.statementsAssessed,
      c.statementsNotAssessed,
      c.statementsNoImpact,
      c.statementsUnclassified,
      c.generation ?? null,
    ]),
  );
}

function validateUpgradeStatementCounts(
  statements: ChangelogStatements,
  counters: ChangelogRiskCoverage,
  selection: NonNullable<PackageUpgradeReviewParams["changesSelection"]>,
): void {
  const coverage = statements.coverage;
  const versionCounts = [
    "CLASSIFIED",
    "NOT_ASSESSED",
    "WITHOUT_NOTES",
    "UNPARSEABLE",
  ].map((status) => coverage.filter((c) => c.status === status).length);
  const expectedVersions = [
    counters.versionsClassified,
    counters.versionsNotAssessed,
    counters.versionsWithoutNotes,
    counters.versionsUnparseable,
  ];
  const actionable = selection === "actionable";
  const broad = selection === "focused" || selection === "all";
  const count = (tier: ChangelogStatementTier, ambiguous: boolean): number =>
    statements.items.filter(
      (item) =>
        item.classification?.tier === tier &&
        item.classification.ambiguous === ambiguous,
    ).length;
  if (
    JSON.stringify(versionCounts) !== JSON.stringify(expectedVersions) ||
    coverage.reduce((sum, c) => sum + c.statementsNoImpact, 0) !==
      counters.unitsNoImpact ||
    count("MUST_ACT", false) !== counters.itemsMustActConfident ||
    count("MUST_ACT", true) !== counters.itemsMustActAmbiguous ||
    (!broad &&
      statements.items.some(
        ({ classification }) =>
          classification?.tier !== "MUST_ACT" &&
          (actionable || classification?.tier !== "SHOULD_KNOW"),
      )) ||
    (!actionable &&
      (count("SHOULD_KNOW", false) !== counters.itemsShouldKnowConfident ||
        count("SHOULD_KNOW", true) !== counters.itemsShouldKnowAmbiguous)) ||
    (broad &&
      statements.items.filter(
        (item) => item.classification?.tier === "UNCLASSIFIED",
      ).length !== counters.itemsUnclassified) ||
    (broad &&
      statements.items.filter(
        (item) => item.classification?.tier === "NO_IMPACT",
      ).length !== (selection === "all" ? counters.unitsNoImpact : 0))
  )
    throw new MalformedPackageIntelligenceResponseError(
      "Upgrade statement evidence disagrees with whole-range counters.",
    );
}

/** Build only the projection consumed by the selected host view and page. */
function packageChangelogQuery(
  params: PackageChangelogParams,
  offset: number,
): string {
  const statementView = (params.view ?? "statements") === "statements";
  const json = params.includeJsonFields === true;
  const firstPage = offset === 0;
  const entry = `${params.version === undefined ? "version" : ""} ${json ? "normalizedVersion" : ""} htmlUrl publishedAt ${params.view === "verbatim" ? "body" : ""}`;
  const statements = statementView
    ? `statements(first: 100, offset: $offset, tiers: $tiers) {
      totalCount matchingCount remainingCount nextOffset hasMore
      ${changelogEvidenceFields(json, Boolean(params.statementTiers?.length))}
    }`
    : "";
  const pageVars = statementView
    ? "$offset: Int! $tiers: [ChangelogStatementTier!]"
    : "";
  if (params.version !== undefined)
    return `query PackageChangelogExact(
    $registry: Registry! $name: String! $version: String ${pageVars}
  ) {
    packageInfo(registry: $registry, name: $name, version: $version) { selectedVersion {
      ${firstPage ? "resolvedVersion" : ""}
      changelog { ${firstPage ? `${json ? "detailSource" : ""} ${json || !statementView ? "hasChangelog" : ""} entry { ${entry} }` : ""} ${statements} }
    } }
  }`;
  return `query PackageChangelog(
    $registry: Registry! $name: String! $fromVersion: String $toVersion: String $limit: Int ${pageVars}
  ) {
    packageChangelog(registry: $registry, name: $name, fromVersion: $fromVersion, toVersion: $toVersion, limit: $limit) {
      ${firstPage ? `${json ? "source" : ""} entries { ${entry} }` : ""} ${statements}
    }
  }`;
}

function normaliseChangelogStatement(
  item: ChangelogStatementPage["items"][number],
): ChangelogStatement {
  // The shared null stripper deliberately omits optional evidence, but a missing
  // classification must remain distinguishable from a no-impact answer.
  return {
    ...(stripNullProperties(item) as Omit<
      ChangelogStatement,
      "classification"
    >),
    classification:
      item.classification === null
        ? null
        : stripNullProperties(item.classification),
    ...(item.commits == null ? {} : { commits: item.commits }),
  } as ChangelogStatement;
}

/** Collect current evidence, without treating arriving labels as parse changes. */
function collectChangelogStatements(
  pages: ChangelogEvidence[],
  mode: "all" | "focused" | "tiers",
): ChangelogStatements {
  const filtered = mode !== "all";
  const first = pages[0];
  if (!first)
    throw new MalformedPackageIntelligenceResponseError(
      "Missing selected changelog statements.",
    );
  const coverage = first.coverage;
  if (new Set(coverage.map((c) => c.version)).size !== coverage.length)
    throw new MalformedPackageIntelligenceResponseError(
      "Duplicate changelog coverage versions.",
    );
  const sourceIndices = new Map<string, number>();
  const items: ChangelogStatement[] = [];
  const positions = new Map<string, number>();
  let lastVersionIndex = -1;
  for (const page of pages) {
    for (const item of page.items) {
      const index = coverage.findIndex((c) => c.version === item.version);
      const previous = positions.get(item.version) ?? -1;
      if (
        index < lastVersionIndex ||
        index < 0 ||
        item.position <= previous ||
        item.position >= (coverage[index]?.statementsTotal ?? 0) ||
        item.sourceIndex < (sourceIndices.get(item.version) ?? -1) ||
        (!filtered && item.position !== previous + 1)
      )
        throw new MalformedPackageIntelligenceResponseError(
          "Invalid changelog statement ordering or duplicate positions.",
        );
      lastVersionIndex = index;
      positions.set(item.version, item.position);
      sourceIndices.set(item.version, item.sourceIndex);
      items.push(normaliseChangelogStatement(item));
    }
  }
  if (
    items.length !== first.matchingCount ||
    coverage.reduce((sum, c) => sum + c.statementsTotal, 0) !==
      first.totalCount ||
    (!filtered && first.matchingCount !== first.totalCount)
  )
    throw new MalformedPackageIntelligenceResponseError(
      "Inconsistent changelog statement counts.",
    );
  const finalCoverage: ChangelogStatementCoverage[] = coverage.map((c) => {
    if (mode === "tiers") {
      if (
        c.statementsAssessed === undefined ||
        c.statementsNotAssessed === undefined ||
        c.statementsNoImpact === undefined ||
        c.statementsUnclassified === undefined ||
        c.statementsAssessed + c.statementsNotAssessed !== c.statementsTotal ||
        c.statementsNoImpact + c.statementsUnclassified > c.statementsAssessed
      )
        throw new MalformedPackageIntelligenceResponseError(
          "Missing or inconsistent selected changelog coverage counts.",
        );
      const { generation, ...counts } = c;
      return {
        ...counts,
        ...(generation ? { generation } : {}),
      } as ChangelogStatementCoverage;
    }
    const releaseItems = items.filter((item) => item.version === c.version);
    // Focused omits exactly the assessed no-impact statements for each version.
    const omitted =
      mode === "focused" ? c.statementsTotal - releaseItems.length : 0;
    if (releaseItems.length + omitted !== c.statementsTotal)
      throw new MalformedPackageIntelligenceResponseError(
        "Incomplete changelog release statements.",
      );
    const assessed =
      omitted +
      releaseItems.filter((item) => item.classification !== null).length;
    return {
      version: c.version,
      statementsTotal: c.statementsTotal,
      status:
        c.statementsTotal === 0 ||
        c.status === "WITHOUT_NOTES" ||
        c.status === "UNPARSEABLE"
          ? c.status
          : assessed === c.statementsTotal
            ? "CLASSIFIED"
            : "NOT_ASSESSED",
      statementsAssessed: assessed,
      statementsNotAssessed: c.statementsTotal - assessed,
      statementsNoImpact:
        omitted +
        releaseItems.filter((item) => item.classification?.tier === "NO_IMPACT")
          .length,
      statementsUnclassified: releaseItems.filter(
        (item) => item.classification?.tier === "UNCLASSIFIED",
      ).length,
      ...(c.generation ? { generation: c.generation } : {}),
    };
  });
  return {
    items,
    totalCount: first.totalCount,
    matchingCount: first.matchingCount,
    coverage: finalCoverage,
  };
}

function normaliseChangelogSource(
  raw: string | null | undefined,
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return trimmed.toLowerCase();
}

// --------------------------------------------------------------------
// Zod schema + queries for package docs
// --------------------------------------------------------------------

const packageDocSourceKindSchema = z.enum(["CRAWLED", "REPOSITORY"]);

const packageDocPageSummarySchema = z.object({
  id: z.string().nullable().optional(),
  readTarget: readTargetSchema,
  title: z.string().nullable().optional(),
  slug: z.string().nullable().optional(),
  order: z.number().int().nullable().optional(),
  linkName: z.string().nullable().optional(),
  lastUpdatedAt: z.string().nullable().optional(),
  sourceKind: packageDocSourceKindSchema.nullable().optional(),
  sourceUrl: z.string().nullable().optional(),
  repoUrl: z.string().nullable().optional(),
  gitRef: z.string().nullable().optional(),
  requestedRef: z.string().nullable().optional(),
  filePath: z.string().nullable().optional(),
});

const packageDocsPageInfoSchema = z
  .object({
    hasNextPage: z.boolean(),
    endCursor: z.string().nullable().optional(),
    totalCount: z.number().int().nullable().optional(),
  })
  .nullable()
  .optional();

const packageDocsListResponseSchema = z.object({
  indexingEstimates: indexingEstimatesSchema,
  registry: z.string().nullable().optional(),
  packageName: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  stale: z.boolean().nullable().optional(),
  codeIndexState: z.string().nullable().optional(),
  pages: z.array(packageDocPageSummarySchema).nullable().optional(),
  pageInfo: packageDocsPageInfoSchema,
});

const packageDocSourceSchema = z
  .object({
    url: z.string().nullable().optional(),
    label: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const packageDocPageSchema = z
  .object({
    id: z.string().nullable().optional(),
    docsReadTarget: z.string(),
    title: z.string().nullable().optional(),
    content: z.string().nullable().optional(),
    contentFormat: z.string().nullable().optional(),
    breadcrumbs: z.array(z.string()).nullable().optional(),
    linkName: z.string().nullable().optional(),
    lastUpdatedAt: z.string().nullable().optional(),
    sourceKind: packageDocSourceKindSchema.nullable().optional(),
    source: packageDocSourceSchema,
    repoUrl: z.string().nullable().optional(),
    gitRef: z.string().nullable().optional(),
    requestedRef: z.string().nullable().optional(),
    filePath: z.string().nullable().optional(),
    baseUrl: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const packageDocResultResponseSchema = z.object({
  registry: z.string().nullable().optional(),
  packageName: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  sourceKind: packageDocSourceKindSchema.nullable().optional(),
  contentRange: z
    .object({
      startLine: z.number().int().positive().nullable(),
      endLine: z.number().int().positive().nullable(),
      totalLines: z.number().int().nonnegative(),
      anchor: z.string().nullable(),
    })
    .superRefine((range, context) => {
      const empty = range.totalLines === 0;
      if (empty && (range.startLine !== null || range.endLine !== null)) {
        context.addIssue({
          code: "custom",
          message: "Empty documentation must have null range bounds.",
        });
      }
      if (!empty && (range.startLine === null || range.endLine === null)) {
        context.addIssue({
          code: "custom",
          message: "Non-empty documentation must have range bounds.",
        });
      }
      if (
        range.startLine !== null &&
        range.endLine !== null &&
        (range.startLine > range.endLine || range.endLine > range.totalLines)
      ) {
        context.addIssue({
          code: "custom",
          message: "Documentation range must fit within the complete page.",
        });
      }
    }),
  page: packageDocPageSchema,
});

const packageDocsListGraphQLResponseSchema = z.object({
  data: z
    .object({
      listPackageDocs: packageDocsListResponseSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  errors: z.array(graphQLErrorSchema).optional(),
});

const packageDocReadGraphQLResponseSchema = z.object({
  data: z
    .object({
      getDocPage: packageDocResultResponseSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
  errors: z.array(graphQLErrorSchema).optional(),
});

const LIST_PACKAGE_DOCS_QUERY = `
query ListPackageDocs(
  $registry: Registry!
  $packageName: String!
  $version: String
  $limit: Int
  $after: String
) {
  listPackageDocs(
    registry: $registry
    packageName: $packageName
    version: $version
    limit: $limit
    after: $after
  ) {
    registry
    packageName
    version
    stale
    codeIndexState
    ${INDEXING_ESTIMATES_SELECTION}
    pages {
      id
      readTarget { target }
      title
      slug
      order
      linkName
      lastUpdatedAt
      sourceKind
      sourceUrl
      repoUrl
      gitRef
      requestedRef
      filePath
    }
    pageInfo {
      hasNextPage
      endCursor
      totalCount
    }
  }
}`;

const READ_PACKAGE_DOC_QUERY = `
query ReadPackageDoc($pageId: String!, $startLine: Int, $endLine: Int) {
  getDocPage(pageId: $pageId, startLine: $startLine, endLine: $endLine) {
    registry
    packageName
    version
    sourceKind
    contentRange {
      startLine
      endLine
      totalLines
      anchor
    }
    page {
      id
      docsReadTarget
      title
      content
      contentFormat
      breadcrumbs
      linkName
      lastUpdatedAt
      sourceKind
      source {
        url
        label
      }
      repoUrl
      gitRef
      requestedRef
      filePath
      baseUrl
    }
  }
}`;

// --------------------------------------------------------------------
// Service implementation
// --------------------------------------------------------------------

export class PackageIntelligenceServiceImpl
  implements PackageIntelligenceService
{
  constructor(
    private readonly endpointUrl: string,
    private readonly tokenProvider: TokenProvider,
    private readonly fetchFn: typeof fetch = globalThis.fetch,
    private readonly runtime: {
      clientHeaders?: ClientHeaderBuilder;
      userAgent?: string;
      clientVersion?: string;
      diagnostics?: ServiceDiagnostics;
    } = {},
  ) {}

  async packageSummary(
    params: PackageSummaryParams,
    options?: ServiceRequestOptions,
  ): Promise<PackageSummary> {
    return this.requestPackageQuery(
      "pkg-intel.summary.request",
      packageInfoOverviewQuery(params),
      {
        registry: params.registry,
        name: params.packageName,
        version: params.version,
        includeVerboseFields: params.includeVerboseFields !== false,
      },
      options?.signal,
      (body) => this.decodePackageSummary(body, params.version !== undefined),
    );
  }

  /** Fetch all requested positions under the backend's shared admission budget. */
  async packageSummaryBatch(
    params: PackageSummaryBatchParams,
    options?: ServiceRequestOptions,
  ): Promise<PackageSummaryBatchItem[]> {
    const count = params.targets.length;
    if (count < 1 || count > PACKAGE_SUMMARY_MAX_TARGETS)
      throw new PackageIntelligenceValidationError(
        `Package info batches accept 1 to ${PACKAGE_SUMMARY_MAX_TARGETS} targets.`,
      );
    return this.requestPackageQuery(
      "pkg-intel.summary-batch.request",
      packageInfoBatchQuery(params),
      {
        targets: params.targets.map(({ registry, packageName, version }) => ({
          registry,
          name: packageName,
          version,
        })),
        includeVerboseFields: params.includeVerboseFields !== false,
      },
      options?.signal,
      (body) => this.decodePackageSummaryBatch(body, params.targets),
    );
  }

  async packageVulnerabilitiesBatch(
    params: VulnerabilityBatchParams,
    options?: ServiceRequestOptions,
  ): Promise<VulnerabilityBatchItem[]> {
    const { targets } = params;
    if (!targets.length || targets.length > VULNERABILITY_BATCH_LIMIT)
      throw new PackageIntelligenceValidationError(
        `Vulnerability batches accept 1 to ${VULNERABILITY_BATCH_LIMIT} targets.`,
      );
    const { query, assessment } = vulnerabilityBatchProjection(params);
    const envelope = z.object({
      data: z
        .object({
          packageVulnerabilitiesBatch: z
            .array(z.object({ assessment: assessment.nullable() }))
            .nullish(),
        })
        .nullish(),
      errors: z.array(graphQLErrorSchema).optional(),
    });
    const failedPages = new Map<number, Set<BatchPageKey>>();
    const items = await this.requestPackageQuery(
      "pkg-intel.vulnerabilities-batch.request",
      query,
      { targets },
      options?.signal,
      (body) => {
        const parsed = envelope.safeParse(body);
        if (!parsed.success) throw malformedPackageBatch();
        const rows = parsed.data.data?.packageVulnerabilitiesBatch;
        const errors = parsed.data.errors ?? [];
        if (!rows && errors.length) throw this.createGraphQLError(errors);
        if (!rows || rows.length !== targets.length)
          throw malformedPackageBatch();
        const failures = new Map<number, Error>();
        for (const error of errors) {
          const [root, index, field] = error.path ?? [];
          // A failed analysis read leaves its finding intact and marked.
          const findingIndex = error.path?.[4];
          const finding =
            typeof index === "number" && typeof findingIndex === "number"
              ? rows[index]?.assessment?.findings[findingIndex]
              : undefined;
          const analysisError = finding
            ? analysisFieldError(
                error,
                [
                  "packageVulnerabilitiesBatch",
                  index as number,
                  "assessment",
                  "findings",
                  findingIndex as number,
                ],
                finding,
              )
            : undefined;
          if (finding && analysisError) {
            finding.analysisError = analysisError;
            continue;
          }
          // A failure in a page leaves its assessment intact; see below.
          const page = batchPageError(error.path);
          if (page && rows[page.index]?.assessment) {
            const keys = failedPages.get(page.index) ?? new Set();
            failedPages.set(page.index, keys.add(page.key));
            continue;
          }
          const mapped = this.createGraphQLError([error]);
          if (
            isPackageAdmissionError(mapped) ||
            !error.path ||
            error.path.length <= 1
          )
            throw mapped;
          if (
            root !== "packageVulnerabilitiesBatch" ||
            typeof index !== "number" ||
            field !== "assessment" ||
            error.path.length !== 3 ||
            rows[index]?.assessment !== null ||
            failures.has(index)
          )
            throw malformedPackageBatch();
          failures.set(index, mapped);
        }
        return rows.map(({ assessment }, i) => {
          if (assessment) return { assessment };
          const error = failures.get(i);
          if (!error) throw malformedPackageBatch();
          return { error };
        });
      },
    );
    const complete: VulnerabilityBatchItem[] = [];
    for (const [i, item] of items.entries())
      complete.push(
        item.assessment
          ? {
              assessment: await completeBatchPages(item.assessment, {
                verbose: params.verbose,
                vcpkg: targets[i]?.registry === "VCPKG",
                failed: failedPages.get(i),
                request: (query, cursors) =>
                  this.requestPackageQuery(
                    "pkg-intel.vulnerabilities-batch.request",
                    query,
                    { targets: [targets[i]], ...cursors },
                    options?.signal,
                    (body) => body,
                  ),
                signal: options?.signal,
              }),
            }
          : { error: item.error },
      );
    return complete;
  }

  private async requestPackageQuery<T>(
    operation: string,
    query: string,
    variables: Record<string, unknown>,
    signal: AbortSignal | undefined,
    decode: (body: unknown) => T,
  ): Promise<T> {
    return withServiceDiagnostics(this.runtime.diagnostics, operation, () =>
      executeWithTokenRefresh({
        getToken: () => this.tokenProvider.getToken(),
        forceRefresh: () => this.tokenProvider.forceRefresh(),
        shouldRefresh: isTokenRefreshableError,
        signal,
        executeWithToken: async (token) => {
          let response: PkgseerGraphqlResponse;
          try {
            response = await postAdvisoryQuery({
              endpointUrl: this.endpointUrl,
              token,
              query,
              variables,
              signal,
              fetchFn: this.fetchFn,
              clientHeaders: this.runtime.clientHeaders,
              userAgent: this.runtime.userAgent,
              diagnostics: this.runtime.diagnostics,
            });
          } catch (cause) {
            if (cause instanceof PkgseerTransportError) {
              throw this.createTransportError(cause);
            }
            throw cause;
          }
          if (response.status < 200 || response.status >= 300) {
            throw this.createHttpError(response);
          }
          return decode(response.parsedBody);
        },
      }),
    );
  }

  private decodePackageSummary(
    body: unknown,
    explicit: boolean,
  ): PackageSummary {
    const parsed = packageInfoOverviewGraphQLResponseSchema.safeParse(body);
    if (!parsed.success) {
      throw new MalformedPackageIntelligenceResponseError(
        "Malformed response from the package-intelligence service.",
      );
    }

    const data = parsed.data.data?.packageInfo;
    const errors = parsed.data.errors ?? [];
    if (data == null && errors.length) throw this.createGraphQLError(errors);
    if (!data) {
      throw new MalformedPackageIntelligenceResponseError(
        "Empty response from the package-intelligence service.",
      );
    }

    return this.normalizePackageSummary(data, errors, explicit);
  }

  private decodePackageSummaryBatch(
    body: unknown,
    targets: readonly PackageSummaryTarget[],
  ): PackageSummaryBatchItem[] {
    const parsed = packageInfoBatchGraphQLResponseSchema.safeParse(body);
    if (!parsed.success) throw malformedPackageBatch();
    const data = parsed.data.data?.packageInfoBatch;
    const errors = parsed.data.errors ?? [];
    if (!data && errors.length) throw this.createGraphQLError(errors);
    if (!data || data.length !== targets.length) throw malformedPackageBatch();

    const itemErrors = data.map(
      (): PackageIntelligenceGraphQLResponseError[] => [],
    );
    const globalErrors: PackageIntelligenceGraphQLResponseError[] = [];
    for (const error of errors) {
      const [root, index, field] = error.path ?? [];
      const bucket =
        root === "packageInfoBatch" &&
        typeof index === "number" &&
        field === "info"
          ? itemErrors[index]
          : undefined;
      (bucket ?? globalErrors).push(error);
    }
    if (globalErrors.length) throw this.createGraphQLError(globalErrors);

    return data.map(({ info: item }, index) => {
      const errors = itemErrors[index] ?? [];
      for (const error of errors) {
        const mapped = this.createGraphQLError([error]);
        // Bad selectors are reported at the rejected position; admission is global.
        if (isPackageAdmissionError(mapped)) throw mapped;
      }
      if (!item || errors.some(({ path }) => path?.length === 3)) {
        return {
          error: errors.length
            ? this.createGraphQLError(errors)
            : malformedPackageBatch(),
        };
      }
      const target = targets[index];
      if (!target) throw malformedPackageBatch();
      const info = {
        ...item,
        package: { ...item.package, registry: target.registry },
        selectedVersion: {
          ...item.selectedVersion,
          requestedVersion: target.version ?? null,
        },
      };
      const overviewErrors: PackageIntelligenceGraphQLResponseError[] = [];
      const fieldErrors: PackageSummaryBatchFieldError[] = [];
      for (const error of errors) {
        const path = error.path?.slice(3) ?? [];
        const overviewError = { ...error, path: ["packageInfo", ...path] };
        const facet = overviewOptionalFacet(info, overviewError);
        if (facet && isGraphQLRateLimit(error))
          overviewErrors.push(overviewError);
        else fieldErrors.push(summaryBatchFieldError(error, path));
      }
      return {
        info: this.normalizePackageSummary(
          info,
          overviewErrors,
          target.version !== undefined,
        ),
        ...(fieldErrors.length ? { fieldErrors } : {}),
      };
    });
  }

  private normalizePackageSummary(
    data: z.infer<typeof packageInfoOverviewSchema>,
    errors: PackageIntelligenceGraphQLResponseError[],
    explicit: boolean,
  ): PackageSummary {
    const optionalErrors: Record<
      OverviewOptionalFacet,
      PackageIntelligenceGraphQLResponseError[]
    > = {
      githubRepository: [],
      registryRepository: [],
      security: [],
      advisoryHistory: [],
      changelog: [],
      recentChangelogs: [],
    };
    const primaryErrors: PackageIntelligenceGraphQLResponseError[] = [];
    for (const error of errors) {
      const facet = overviewOptionalFacet(data, error);
      if (!facet) {
        primaryErrors.push(error);
        continue;
      }

      // Optional metadata must never mask an admission or client protocol error.
      const mapped = this.createGraphQLError([error]);
      if (
        isPackageAdmissionError(mapped) ||
        mapped instanceof PackageIntelligenceValidationError
      )
        throw mapped;
      optionalErrors[facet].push(error);
    }
    if (primaryErrors.length) {
      throw this.createGraphQLError([
        ...primaryErrors,
        ...Object.values(optionalErrors).flat().filter(isGraphQLRateLimit),
      ]);
    }

    const selected = data.selectedVersion;
    const assessment = optionalErrors.security.length
      ? undefined
      : data.security;
    const history = data.advisoryHistory;
    const recentAdvisories = optionalErrors.advisoryHistory.length
      ? undefined
      : history?.recent;
    const changelog = selected.changelog;
    const license = selected.licenseInfo;

    const githubRepositoryError = summaryMetadataRateLimit(
      optionalErrors.githubRepository,
      "GitHub metadata temporarily unavailable (RATE_LIMITED).",
    );
    const registryRepositoryError = summaryMetadataRateLimit(
      optionalErrors.registryRepository,
      "Registry provenance temporarily unavailable (RATE_LIMITED).",
    );
    const securityError = summaryMetadataRateLimit(
      optionalErrors.security,
      "Selected-release vulnerability assessment temporarily unavailable (RATE_LIMITED).",
    );
    const advisoryHistoryError = summaryMetadataRateLimit(
      optionalErrors.advisoryHistory,
      "Native advisory history temporarily unavailable (RATE_LIMITED).",
    );
    const changelogError = summaryMetadataRateLimit(
      [...optionalErrors.changelog, ...optionalErrors.recentChangelogs],
      `${explicit ? "Selected-release changelog" : "Recent changelogs"} temporarily unavailable (RATE_LIMITED).`,
    );
    return {
      package: {
        ...(stripNullProperties(data.package) as Omit<
          PackageIdentity,
          "registry"
        >),
        registry: toPkgseerRegistryLowercase(data.package.registry),
        version: selected.resolvedVersion,
        isLatest: selected.isLatest,
        publishedAt: selected.publishedAt ?? undefined,
        license: license?.displayValue ?? undefined,
        licenseInfo: license
          ? {
              ...license,
              displayValue: license.displayValue ?? undefined,
              releaseValue: license.releaseValue ?? undefined,
              scope: license.scope ?? undefined,
            }
          : undefined,
        registryLatestDifference:
          selected.registryLatestDifference ?? undefined,
        registryRepository: optionalErrors.registryRepository.length
          ? undefined
          : (selected.registryRepository ?? undefined),
        ...(githubRepositoryError ? { githubRepositoryError } : {}),
        ...(registryRepositoryError ? { registryRepositoryError } : {}),
      },
      requestedVersion: selected.requestedVersion ?? undefined,
      lifecycle: selected.lifecycle,
      security:
        assessment || history
          ? {
              ...(assessment
                ? {
                    vulnerabilityCount: assessment.affectedVulnerabilityCount,
                    hasCurrentVulnerabilities:
                      assessment.selectedVersionAffected,
                    assessmentStatus: assessment.assessmentStatus,
                    assessmentComplete: assessment.assessmentComplete,
                    assessmentReasons: assessment.assessmentReasons,
                    corpusChecks: assessment.corpusChecks,
                    coverageGaps: assessment.coverageGaps,
                    ...(assessment.componentCoverage && {
                      componentCoverage: assessment.componentCoverage,
                    }),
                    ...(assessment.undecidedOutsideComponentsCount !==
                      undefined && {
                      undecidedOutsideComponentsCount:
                        assessment.undecidedOutsideComponentsCount,
                    }),
                    undecidedBundledAdvisoryCount:
                      assessment.undecidedBundledAdvisoryCount,
                    affectedSeveritySummary: assessment.affectedSeveritySummary,
                    affectedMalwareCount: assessment.affectedMalwareCount,
                    versionMatchedBundledAdvisoryCount:
                      assessment.versionMatchedBundledAdvisoryCount,
                    versionMatchedBundledSeveritySummary:
                      assessment.versionMatchedBundledSeveritySummary,
                    unknownVulnerabilityCount:
                      assessment.unknownVulnerabilityCount,
                  }
                : {}),
              ...(history
                ? {
                    allVulnerabilityCount: history.total,
                    recentVulnerabilities: recentAdvisories?.map((entry) => ({
                      osvId: entry.osvId ?? undefined,
                      summary: entry.summary ?? undefined,
                      severityScore: entry.severityScore ?? undefined,
                      publishedAt: entry.publishedAt ?? undefined,
                    })),
                  }
                : {}),
            }
          : undefined,
      latestChangelogs: optionalErrors.recentChangelogs.length
        ? undefined
        : selected.recentChangelogs?.map((entry) => ({
            version: entry.version ?? undefined,
            publishedAt: entry.publishedAt ?? undefined,
            body: entry.body ?? undefined,
          })),
      ...(securityError ? { securityError } : {}),
      ...(advisoryHistoryError ? { advisoryHistoryError } : {}),
      selectedChangelog: changelog
        ? {
            hasChangelog: changelog.hasChangelog,
            entry: {
              version: selected.resolvedVersion,
              publishedAt: changelog.entry.publishedAt ?? undefined,
              body: changelog.entry.body ?? undefined,
            },
          }
        : undefined,
      ...(changelogError ? { changelogError } : {}),
    };
  }

  private createHttpError(response: PkgseerGraphqlResponse): Error {
    return createPackageIntelligenceHttpError(response);
  }

  private createTransportError(error: PkgseerTransportError): Error {
    return createPackageIntelligenceTransportError(error);
  }

  private createGraphQLError(
    errors: Array<z.infer<typeof graphQLErrorSchema>>,
  ): Error {
    return createPackageIntelligenceGraphQLError(
      errors,
      this.runtime.clientVersion,
      this.runtime.diagnostics,
    );
  }

  async packageVulnerabilities(
    params: PackageVulnerabilitiesParams,
    options?: ServiceRequestOptions,
  ): Promise<VulnerabilityReport> {
    const signal = options?.signal;
    return withServiceDiagnostics(
      this.runtime.diagnostics,
      "pkg-intel.vulnerabilities.request",
      () => this.executePackageVulnerabilities(params, signal),
    );
  }

  /**
   * Send one request of an operation that reads several. A refused token is
   * renewed and only this request repeats, so pages already read are kept.
   */
  private requestWithTokenRefresh<T>(
    signal: AbortSignal | undefined,
    request: (token: string) => Promise<T>,
  ): Promise<T> {
    return executeWithTokenRefresh({
      getToken: () => this.tokenProvider.getToken(),
      forceRefresh: () => this.tokenProvider.forceRefresh(),
      shouldRefresh: isTokenRefreshableError,
      signal,
      executeWithToken: request,
    });
  }

  private async executePackageVulnerabilities(
    params: PackageVulnerabilitiesParams,
    signal: AbortSignal | undefined,
  ): Promise<VulnerabilityReport> {
    const report = await fetchPackageVulnerabilityReport(params, {
      request: ({ query, variables }) =>
        this.requestWithTokenRefresh(signal, (token) =>
          this.fetchVulnerabilityReportPage(token, query, variables, signal),
        ),
      graphQLError: (errors) =>
        promoteGenericVersionNotFound(this.createGraphQLError(errors), params),
    });
    if (params.includeTransitive === true) {
      if (report.package.version === null)
        throw new PackageIntelligenceValidationError(
          "No package release selected for dependency vulnerability analysis; request a version.",
        );
      const identity = { ...report.package, version: report.package.version };
      report.transitive = await this.requestWithTokenRefresh(signal, (token) =>
        this.fetchTransitiveVulnerabilityAudit(
          token,
          identity,
          params.minSeverity,
          params.advisoryScope ?? "AFFECTED",
          params,
          signal,
        ),
      );
    }
    return report;
  }

  private async fetchVulnerabilityReportPage(
    token: string,
    query: string,
    variables: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    let response: PkgseerGraphqlResponse;
    try {
      response = await postAdvisoryQuery({
        endpointUrl: this.endpointUrl,
        token,
        query,
        variables,
        signal,
        fetchFn: this.fetchFn,
        clientHeaders: this.runtime.clientHeaders,
        userAgent: this.runtime.userAgent,
        diagnostics: this.runtime.diagnostics,
      });
    } catch (cause) {
      if (cause instanceof PkgseerTransportError)
        throw this.createTransportError(cause);
      throw cause;
    }
    if (response.status < 200 || response.status >= 300)
      throw this.createHttpError(response);
    // The report reader classifies its own GraphQL errors after this returns.
    // A refused token has to surface here, where this request can repeat.
    const refused = graphQLErrorsSchema.safeParse(response.parsedBody);
    if (refused.success) {
      const error = createPackageIntelligenceGraphQLError(
        refused.data.errors,
        this.runtime.clientVersion,
      );
      if (isTokenRefreshableError(error)) throw error;
    }
    return response.parsedBody;
  }

  private async fetchTransitiveVulnerabilityAudit(
    token: string,
    directIdentity: PackageVersionIdentity,
    minSeverity: number | undefined,
    advisoryScope: VulnerabilityScope,
    params: PackageVulnerabilitiesParams,
    signal: AbortSignal | undefined,
  ): Promise<TransitiveVulnerabilityAudit> {
    if (!directIdentity.registry) {
      throw new MalformedPackageIntelligenceResponseError(
        "Vulnerability report response missing registry for transitive audit.",
      );
    }

    let response: PkgseerGraphqlResponse;
    try {
      response = await postPkgseerGraphql({
        endpointUrl: this.endpointUrl,
        token,
        query: buildPackageTransitiveVulnerabilityAuditQuery(advisoryScope),
        variables: {
          registry: params.registry,
          name: directIdentity.name,
          version: directIdentity.version,
          minSeverity,
          scope: advisoryScope,
          includeTransitiveAdvisoryDetails:
            params.includeTransitiveAdvisoryDetails === true,
        },
        signal,
        fetchFn: this.fetchFn,
        clientHeaders: this.runtime.clientHeaders,
        userAgent: this.runtime.userAgent,
        diagnostics: this.runtime.diagnostics,
      });
    } catch (cause) {
      if (cause instanceof PkgseerTransportError) {
        throw this.createTransportError(cause);
      }
      throw cause;
    }

    if (response.status < 200 || response.status >= 300) {
      throw this.createHttpError(response);
    }

    const parsed = transitiveAuditGraphQLResponseSchema.safeParse(
      response.parsedBody,
    );
    if (!parsed.success) {
      throw new MalformedPackageIntelligenceResponseError(
        "Malformed response from the package-intelligence service.",
      );
    }

    if (parsed.data.errors && parsed.data.errors.length > 0) {
      throw promoteGenericVersionNotFound(
        this.createGraphQLError(parsed.data.errors),
        {
          registry: params.registry,
          packageName: directIdentity.name,
          version: directIdentity.version,
        },
      );
    }

    const data = parsed.data.data?.packageDependencies;
    if (!data) {
      throw new MalformedPackageIntelligenceResponseError(
        "Empty response from the package-intelligence service.",
      );
    }

    const packageIdentity = data.package;
    if (
      packageIdentity?.name !== directIdentity.name ||
      packageIdentity.registry !== directIdentity.registry ||
      packageIdentity.version !== directIdentity.version
    ) {
      throw new MalformedPackageIntelligenceResponseError(
        "Transitive vulnerability audit response package identity differs from the direct report.",
      );
    }

    const summary = data.dependencies?.transitive?.vulnerabilitySummary;
    if (!summary) {
      throw new MalformedPackageIntelligenceResponseError(
        "Transitive vulnerability audit response missing vulnerability summary.",
      );
    }

    return this.normaliseTransitiveVulnerabilityAudit(summary, advisoryScope);
  }

  private normaliseTransitiveVulnerabilityAudit(
    summary: z.infer<typeof transitiveAuditSummarySchema>,
    advisoryScope: VulnerabilityScope,
  ): TransitiveVulnerabilityAudit {
    const fields = TRANSITIVE_AUDIT_SCOPE_FIELDS[advisoryScope];
    const packages = summary.packages
      .filter((pkg) => pkg[fields.packageCount] > 0)
      .map((pkg) => {
        const selectedCount = pkg[fields.packageCount];
        const occurrences = pkg.advisoryOccurrences ?? [];
        if (occurrences.length !== selectedCount) {
          throw new MalformedPackageIntelligenceResponseError(
            "Transitive vulnerability audit package occurrence count differs from selected count.",
          );
        }

        return {
          registry: pkg.registry,
          name: pkg.name,
          affectedCount: pkg.affectedCount,
          nonAffectingCount: pkg.nonAffectingCount,
          unknownCount: pkg.unknownCount,
          totalCount: pkg.totalCount,
          occurrenceCount: selectedCount,
          occurrences: occurrences.map((occurrence) => {
            const isAffected = occurrence.affectsResolvedVersion;
            if (
              (advisoryScope === "AFFECTED" && !isAffected) ||
              ((advisoryScope === "NON_AFFECTING" ||
                advisoryScope === "UNKNOWN") &&
                isAffected)
            ) {
              throw new MalformedPackageIntelligenceResponseError(
                "Transitive vulnerability audit occurrence differs from the requested scope.",
              );
            }
            const hasMatchedAffectedRange =
              occurrence.matchedAffectedVersionRanges.length > 0;
            if (isAffected !== hasMatchedAffectedRange) {
              throw new MalformedPackageIntelligenceResponseError(
                "Transitive vulnerability audit occurrence has inconsistent affectedness proof.",
              );
            }
            const hasHigherFixes =
              occurrence.fixVersionsAboveResolved.length > 0;
            const nearestFixedVersion =
              occurrence.nearestFixedVersion ?? undefined;
            const hasNearestFix = nearestFixedVersion !== undefined;
            if (
              (!isAffected && (hasHigherFixes || hasNearestFix)) ||
              hasHigherFixes !== hasNearestFix ||
              (hasNearestFix &&
                !occurrence.fixVersionsAboveResolved.includes(
                  nearestFixedVersion,
                ))
            ) {
              throw new MalformedPackageIntelligenceResponseError(
                "Transitive vulnerability audit fix metadata is inconsistent.",
              );
            }
            return {
              version: occurrence.version,
              affectsResolvedVersion: occurrence.affectsResolvedVersion,
              assessmentStatus: occurrence.assessmentStatus ?? undefined,
              assessmentReasons: occurrence.assessmentReasons ?? undefined,
              matchedAffectedVersionRanges:
                occurrence.matchedAffectedVersionRanges,
              fixVersionsAboveResolved: occurrence.fixVersionsAboveResolved,
              nearestFixedVersion,
              advisory: this.normaliseTransitiveAuditAdvisory(
                occurrence.advisory,
              ),
            };
          }),
        };
      });

    const normalisedOccurrenceCount = packages.reduce(
      (total, pkg) => total + pkg.occurrences.length,
      0,
    );
    const occurrenceCount = summary[fields.summary].totalVulnerabilities;
    if (normalisedOccurrenceCount !== occurrenceCount) {
      throw new MalformedPackageIntelligenceResponseError(
        "Transitive vulnerability audit occurrence count differs from selected total.",
      );
    }

    return {
      advisoryScope,
      affectedCount: summary.affected.totalVulnerabilities,
      nonAffectingCount: summary.nonAffecting.totalVulnerabilities,
      unknownCount: summary.unknown.totalVulnerabilities,
      totalCount: summary.combined.totalVulnerabilities,
      totalPackagesAnalyzed: summary.totalPackagesAnalyzed,
      packageCount: packages.length,
      occurrenceCount,
      calculatedAt: summary.calculatedAt ?? undefined,
      packages,
    };
  }

  async packageDependencies(
    params: PackageDependenciesParams,
    options?: ServiceRequestOptions,
  ): Promise<DependencyReport> {
    const signal = options?.signal;
    return withServiceDiagnostics(
      this.runtime.diagnostics,
      "pkg-intel.dependencies.request",
      () =>
        executeWithTokenRefresh({
          getToken: () => this.tokenProvider.getToken(),
          forceRefresh: () => this.tokenProvider.forceRefresh(),
          shouldRefresh: isTokenRefreshableError,
          signal,
          executeWithToken: (token) =>
            this.executePackageDependencies(token, params, signal),
        }),
    );
  }

  async packageUpgradeDependencyProbe(
    params: PackageUpgradeDependencyProbeParams,
    options?: ServiceRequestOptions,
  ): Promise<DependencyReport> {
    const signal = options?.signal;
    return withServiceDiagnostics(
      this.runtime.diagnostics,
      "pkg-intel.upgrade-dependency-probe.request",
      () =>
        executeWithTokenRefresh({
          getToken: () => this.tokenProvider.getToken(),
          forceRefresh: () => this.tokenProvider.forceRefresh(),
          shouldRefresh: isTokenRefreshableError,
          signal,
          executeWithToken: (token) =>
            this.executePackageUpgradeDependencyProbe(token, params, signal),
        }),
    );
  }

  async packageUpgradeSummary(
    params: PackageUpgradeReviewParams & { includeTargetReasons?: boolean },
    options?: ServiceRequestOptions,
  ): Promise<PackageUpgradeSummaryResponse> {
    const response = await this.fetchUpgradeReview(
      {
        ...params,
        changelogView: "text",
        changesSelection: params.changesSelection ?? "focused",
      },
      packageUpgradeSummaryQuery(
        params.packages.length === 1,
        params.includeTargetReasons,
      ),
      options,
    );
    const parsed = summaryGraphQL.safeParse(response.parsedBody);
    if (parsed.success && parsed.data.errors?.length)
      throw this.createGraphQLError(parsed.data.errors);
    if (!parsed.success || !parsed.data.data?.packageUpgradeReview)
      throw new MalformedPackageIntelligenceResponseError(
        "Malformed upgrade summary response.",
      );
    return parseUpgradeSummary(parsed.data.data.packageUpgradeReview, params);
  }
  private async fetchUpgradeReview(
    params: PackageUpgradeReviewParams,
    query: string,
    options?: ServiceRequestOptions,
  ): Promise<PkgseerGraphqlResponse> {
    const signal = options?.signal;
    return withServiceDiagnostics(
      this.runtime.diagnostics,
      "pkg-intel.upgrade-review.request",
      () =>
        executeWithTokenRefresh({
          getToken: () => this.tokenProvider.getToken(),
          forceRefresh: () => this.tokenProvider.forceRefresh(),
          shouldRefresh: isTokenRefreshableError,
          signal,
          executeWithToken: (token) =>
            this.executePackageUpgradeReview(token, params, query, signal),
        }),
    );
  }

  private async executePackageUpgradeReview(
    token: string,
    params: PackageUpgradeReviewParams,
    query: string,
    signal: AbortSignal | undefined,
  ): Promise<PkgseerGraphqlResponse> {
    const selection = params.changesSelection ?? "all";
    let response: PkgseerGraphqlResponse;
    try {
      response = await postPkgseerGraphql({
        endpointUrl: this.endpointUrl,
        token,
        query,
        variables: {
          ...((params.changelogView ?? "text") === "triage"
            ? {}
            : { selection: selection.toUpperCase() }),
          packages: params.packages,
          includeTransitiveSecurity: params.includeTransitiveSecurity,
          includeDependencyIssues: params.includeDependencyIssues,
          minSeverity: params.minSeverity,
          changelogLimit: params.changelogLimit,
        },
        signal,
        fetchFn: this.fetchFn,
        clientHeaders: this.runtime.clientHeaders,
        userAgent: this.runtime.userAgent,
        diagnostics: this.runtime.diagnostics,
      });
    } catch (cause) {
      if (cause instanceof PkgseerTransportError) {
        throw this.createTransportError(cause);
      }
      throw cause;
    }

    if (response.status < 200 || response.status >= 300) {
      throw this.createHttpError(response);
    }

    return response;
  }
  async packageUpgradeReview(
    params: PackageUpgradeReviewParams,
    options?: ServiceRequestOptions,
  ): Promise<PackageUpgradeReviewResponse> {
    const response = await this.fetchUpgradeReview(
      params,
      packageUpgradeReviewQuery(params),
      options,
    );
    const selection = params.changesSelection ?? "all";
    const parsed = packageUpgradeReviewGraphQLResponseSchema.safeParse(
      response.parsedBody,
    );
    if (!parsed.success) {
      throw new MalformedPackageIntelligenceResponseError(
        "Malformed response from the package-intelligence service.",
      );
    }

    if (parsed.data.errors && parsed.data.errors.length > 0) {
      throw this.createGraphQLError(parsed.data.errors);
    }

    const data = parsed.data.data?.packageUpgradeReview;
    if (!data) {
      throw new MalformedPackageIntelligenceResponseError(
        "Empty response from the package-intelligence service.",
      );
    }

    const { reviews } = data;
    // Keep nullable support dates intact while normalizing legacy review fields.
    const normalize = ({
      lifecycle,
      ...review
    }: (typeof reviews)[number]): PackageUpgradeReview => {
      const normalized = stripNullProperties(review) as Omit<
        PackageUpgradeReview,
        "unknowns"
      >;
      const security = normalized.security;
      // The three pairs are schema aliases. Fetch each list once for large batches.
      security.fixed = security.removed;
      security.introduced = security.added;
      security.unchanged = security.notAddressed;
      if (review.security.bundledComponents)
        security.bundledComponents = review.security.bundledComponents;
      return {
        ...normalized,
        unknowns: (review.unknownDetails ?? []).map((detail) => detail.message),
        ...(lifecycle ? { lifecycle } : {}),
      };
    };
    const detailed = (params.changelogView ?? "text") !== "triage";
    if (!detailed)
      return { summary: data.summary, reviews: reviews.map(normalize) };
    const result: PackageUpgradeReviewResponse = {
      summary: data.summary,
      reviews: [],
    };
    for (const review of reviews) {
      const evidence = review.changelog.statements;
      if (
        !evidence ||
        !review.changelog.entries ||
        !review.changelog.sampledEntries
      )
        throw new MalformedPackageIntelligenceResponseError(
          "Missing selected upgrade changelog evidence.",
        );
      validateChangelogEvidenceFields(
        evidence,
        params.changelogView === "json",
      );
      const collected = collectChangelogStatements(
        [evidence],
        selection === "actionable" || selection === "important"
          ? "tiers"
          : selection,
      );
      if (
        (selection === "all" || selection === "focused") &&
        changelogCoverageSignature(collected.coverage) !==
          changelogCoverageSignature(evidence.coverage)
      )
        throw new MalformedPackageIntelligenceResponseError(
          "Upgrade statement assessment coverage disagrees with collected evidence.",
        );
      validateUpgradeStatementCounts(
        collected,
        review.changelog.riskCoverage,
        selection,
      );
      // The public service predates named selections and accepts arbitrary tiers.
      const tiers = params.statementTiers;
      if (!params.changesSelection && tiers?.length) {
        collected.items = collected.items.filter(
          (item) =>
            item.classification && tiers.includes(item.classification.tier),
        );
        collected.matchingCount = collected.items.length;
      }
      const normalizedReview = normalize(review);
      normalizedReview.changelog.statements = collected;
      result.reviews.push(normalizedReview);
    }
    return result;
  }

  private async executePackageUpgradeDependencyProbe(
    token: string,
    params: PackageUpgradeDependencyProbeParams,
    signal: AbortSignal | undefined,
  ): Promise<DependencyReport> {
    const includeTransitiveRisk =
      params.includeTransitiveSecurity === true ||
      params.includeDependencyIssues === true ||
      params.includeDependencyChanges === true;
    let response: PkgseerGraphqlResponse;
    try {
      response = await postPkgseerGraphql({
        endpointUrl: this.endpointUrl,
        token,
        query: PACKAGE_UPGRADE_DEPENDENCY_PROBE_QUERY,
        variables: {
          registry: params.registry,
          name: params.packageName,
          version: params.version,
          includeTransitiveRisk,
          includeTransitiveSecurity: params.includeTransitiveSecurity === true,
          includeDependencyIssues: params.includeDependencyIssues === true,
          includeDependencyChanges: params.includeDependencyChanges === true,
          includeGroups: params.includeGroups === true,
          lifecycle: params.includeGroups === true ? ["peer"] : undefined,
          minSeverity: params.minSeverity,
        },
        signal,
        fetchFn: this.fetchFn,
        clientHeaders: this.runtime.clientHeaders,
        userAgent: this.runtime.userAgent,
        diagnostics: this.runtime.diagnostics,
      });
    } catch (cause) {
      if (cause instanceof PkgseerTransportError) {
        throw this.createTransportError(cause);
      }
      throw cause;
    }

    if (response.status < 200 || response.status >= 300) {
      throw this.createHttpError(response);
    }

    const parsed = dependenciesGraphQLResponseSchema.safeParse(
      response.parsedBody,
    );
    if (!parsed.success) {
      throw new MalformedPackageIntelligenceResponseError(
        "Malformed response from the package-intelligence service.",
      );
    }

    if (parsed.data.errors && parsed.data.errors.length > 0) {
      throw promoteGenericVersionNotFound(
        this.createGraphQLError(parsed.data.errors),
        params,
      );
    }

    const data = parsed.data.data?.packageDependencies;
    if (!data) {
      throw new MalformedPackageIntelligenceResponseError(
        "Empty response from the package-intelligence service.",
      );
    }

    return this.normaliseDependencyReport(data);
  }

  private async executePackageDependencies(
    token: string,
    params: PackageDependenciesParams,
    signal: AbortSignal | undefined,
  ): Promise<DependencyReport> {
    let response: PkgseerGraphqlResponse;
    try {
      response = await postPkgseerGraphql({
        endpointUrl: this.endpointUrl,
        token,
        query: PACKAGE_DEPENDENCIES_QUERY,
        variables: {
          registry: params.registry,
          name: params.packageName,
          version: params.version,
          includeTransitive:
            params.includeDependencyIssues === true
              ? true
              : params.includeTransitive,
          includeTransitiveDetails: params.includeTransitiveDetails !== false,
          includeDependencyGraph:
            params.includeTransitive === true ||
            params.includeDependencyIssues === true,
          includeDependencyIssues: params.includeDependencyIssues === true,
          includeGroups: params.includeGroups !== false,
          maxDepth: params.maxDepth,
          lifecycle:
            params.lifecycle && params.lifecycle.length > 0
              ? params.lifecycle
              : undefined,
        },
        signal,
        fetchFn: this.fetchFn,
        clientHeaders: this.runtime.clientHeaders,
        userAgent: this.runtime.userAgent,
        diagnostics: this.runtime.diagnostics,
      });
    } catch (cause) {
      if (cause instanceof PkgseerTransportError) {
        throw this.createTransportError(cause);
      }
      throw cause;
    }

    if (response.status < 200 || response.status >= 300) {
      throw this.createHttpError(response);
    }

    const parsed = dependenciesGraphQLResponseSchema.safeParse(
      response.parsedBody,
    );
    if (!parsed.success) {
      throw new MalformedPackageIntelligenceResponseError(
        "Malformed response from the package-intelligence service.",
      );
    }

    if (parsed.data.errors && parsed.data.errors.length > 0) {
      throw promoteGenericVersionNotFound(
        this.createGraphQLError(parsed.data.errors),
        params,
      );
    }

    const data = parsed.data.data?.packageDependencies;
    if (!data) {
      throw new MalformedPackageIntelligenceResponseError(
        "Empty response from the package-intelligence service.",
      );
    }

    const report = this.normaliseDependencyReport(data);
    if (params.includeDependencyIssues === true) {
      const transitive = report.dependencies?.transitive;
      if (!transitive?.dependencyIssues) {
        throw new MalformedPackageIntelligenceResponseError(
          "Dependency issue analysis response missing dependency issues.",
        );
      }
      if (!transitive.dependencyGraph) {
        throw new MalformedPackageIntelligenceResponseError(
          "Dependency issue analysis response missing dependency graph.",
        );
      }
    }
    if (params.includeTransitive === true) {
      const transitive = report.dependencies?.transitive;
      const hasConflictEdges = transitive?.dependencyConflicts?.some(
        (conflict) => conflict.conflictingEdges.length > 0,
      );
      if (hasConflictEdges && !transitive?.dependencyGraph) {
        throw new MalformedPackageIntelligenceResponseError(
          "Transitive dependency conflict edges response missing dependency graph.",
        );
      }
    }

    return report;
  }

  private normaliseDependencyReport(
    data: z.infer<typeof dependencyReportResponseSchema>,
  ): DependencyReport {
    const name = data.package?.name ?? undefined;
    const version = data.package?.version ?? undefined;
    if (!name || !version) {
      throw new MalformedPackageIntelligenceResponseError(
        "Package dependencies response missing required name/version.",
      );
    }

    const identity: PackageVersionIdentity = {
      name,
      version,
      registry: data.package?.registry ?? undefined,
      publishedAt: data.package?.publishedAt ?? undefined,
      deprecated: data.package?.deprecated ?? undefined,
      deprecationReason: data.package?.deprecationReason ?? undefined,
      registryRepository: data.package?.registryRepository ?? undefined,
    };

    const bundle = data.dependencies;
    const dependencies: DependencyBundle | undefined = bundle
      ? {
          direct:
            bundle.direct?.map((entry) => {
              // `name` is schema-level nullable but semantically
              // required — a dep entry with no name is meaningless
              // and silently collapsing to `""` would hide backend
              // bugs. Throw Malformed instead, matching how we
              // handle package.name/version upstream.
              if (!entry.name) {
                throw new MalformedPackageIntelligenceResponseError(
                  "Dependency entry missing required name.",
                );
              }
              return {
                name: entry.name,
                versionConstraint: entry.versionConstraint ?? undefined,
                type: entry.type ?? undefined,
              };
            }) ?? undefined,
          transitive: bundle.transitive
            ? {
                totalEdges: bundle.transitive.totalEdges ?? undefined,
                uniquePackagesCount:
                  bundle.transitive.uniquePackagesCount ?? undefined,
                uniqueDependencies:
                  bundle.transitive.uniqueDependencies ?? undefined,
                dependencyConflicts:
                  bundle.transitive.dependencyConflicts?.map((c) => ({
                    packageName: c.packageName,
                    requiredVersions: c.requiredVersions,
                    conflictingEdges: c.conflictingEdges.map((edge) => ({
                      fromIndex: edge.fromIndex ?? undefined,
                      toIndex: edge.toIndex,
                      versionConstraint: edge.versionConstraint,
                      dependencyType: edge.dependencyType,
                    })),
                  })) ?? undefined,
                circularDependencyCycles:
                  bundle.transitive.circularDependencyCycles?.map((cycle) => ({
                    cycleStart: cycle.cycleStart,
                    circularPath: cycle.circularPath,
                    displayChain: cycle.displayChain,
                  })) ?? undefined,
                dependencyGraph: bundle.transitive.dependencyGraph
                  ? {
                      formatVersion:
                        bundle.transitive.dependencyGraph.formatVersion,
                      nodes: bundle.transitive.dependencyGraph.nodes.map(
                        (n) => ({
                          registry: n.registry,
                          name: n.name,
                          version: n.version ?? undefined,
                        }),
                      ),
                      edges: bundle.transitive.dependencyGraph.edges.map(
                        (e) => ({
                          fromIndex: e.fromIndex ?? undefined,
                          toIndex: e.toIndex,
                          constraint: e.constraint ?? undefined,
                          dependencyType: e.dependencyType ?? undefined,
                        }),
                      ),
                    }
                  : undefined,
                vulnerabilitySummary:
                  this.normaliseTransitiveVulnerabilitySummary(
                    bundle.transitive.vulnerabilitySummary,
                  ),
                dependencyIssues: this.normaliseDependencyIssuesSummary(
                  bundle.transitive.dependencyIssues,
                ),
              }
            : undefined,
        }
      : undefined;

    const dependencyGroups: DependencyGroupsInfo | undefined =
      data.dependencyGroups
        ? {
            primaryGroup: data.dependencyGroups.primaryGroup ?? undefined,
            environmentMarkers:
              data.dependencyGroups.environmentMarkers?.map((m) => ({
                type: m.type ?? undefined,
                value: m.value ?? undefined,
                raw: m.raw ?? undefined,
              })) ?? undefined,
            groups: data.dependencyGroups.groups.map((group) => ({
              name: group.name,
              lifecycle: group.lifecycle,
              conditionType: group.conditionType,
              conditionValue: group.conditionValue ?? undefined,
              selectionMode: group.selectionMode,
              exclusiveGroup: group.exclusiveGroup ?? undefined,
              fallbackPriority: group.fallbackPriority ?? undefined,
              compatibleWith: group.compatibleWith ?? undefined,
              defaultEnabled: group.defaultEnabled ?? undefined,
              dependencies: group.dependencies.map((entry) => ({
                name: entry.name,
                constraint: entry.constraint ?? undefined,
              })),
            })),
          }
        : undefined;

    return {
      package: identity,
      dependencies,
      dependencyGroups,
    };
  }

  private normaliseTransitiveVulnerabilitySummary(
    summary: z.infer<typeof transitiveVulnerabilitySummarySchema>,
  ): TransitiveVulnerabilitySummary | undefined {
    if (!summary) return undefined;
    return {
      affected: summary.affected,
      nonAffecting: summary.nonAffecting,
      combined: summary.combined,
      totalPackagesAnalyzed: summary.totalPackagesAnalyzed,
      affectedPackageCount: summary.affectedPackageCount,
      calculatedAt: summary.calculatedAt ?? undefined,
      packages: summary.packages.map((pkg) => ({
        registry: pkg.registry,
        name: pkg.name,
        versions: pkg.versions,
        affectedCount: pkg.affectedCount,
        nonAffectingCount: pkg.nonAffectingCount,
        totalCount: pkg.totalCount,
        maxSeverityScore: pkg.maxSeverityScore ?? undefined,
        maxSeverityLabel: pkg.maxSeverityLabel ?? undefined,
        advisoryIds: pkg.advisoryIds,
        mostCritical: pkg.mostCritical
          ? this.normaliseVulnerabilitySummaryDetail(pkg.mostCritical)
          : undefined,
        advisoryOccurrences:
          pkg.advisoryOccurrences?.map((occurrence) => ({
            version: occurrence.version,
            affectsResolvedVersion: occurrence.affectsResolvedVersion,
            matchedAffectedVersionRanges:
              occurrence.matchedAffectedVersionRanges,
            fixVersionsAboveResolved: occurrence.fixVersionsAboveResolved,
            nearestFixedVersion: occurrence.nearestFixedVersion ?? undefined,
            advisory: this.normaliseVulnerabilitySummaryDetail(
              occurrence.advisory,
            ),
          })) ?? undefined,
      })),
    };
  }

  private normaliseVulnerabilitySummaryDetail(
    advisory: z.infer<typeof vulnerabilitySummaryDetailSchema>,
  ): VulnerabilitySummaryDetail {
    return {
      osvId: advisory.osvId ?? undefined,
      registry: advisory.registry ?? undefined,
      packageName: advisory.packageName ?? undefined,
      summary: advisory.summary ?? undefined,
      severityScore: advisory.severityScore ?? undefined,
      severityType: advisory.severityType ?? undefined,
      affectedVersionRanges: advisory.affectedVersionRanges ?? undefined,
      fixedInVersions: advisory.fixedInVersions ?? undefined,
      publishedAt: advisory.publishedAt ?? undefined,
      modifiedAt: advisory.modifiedAt ?? undefined,
      withdrawnAt: advisory.withdrawnAt ?? undefined,
      aliases: advisory.aliases ?? undefined,
      isMalicious: advisory.isMalicious ?? undefined,
    };
  }

  private normaliseTransitiveAuditAdvisory(
    advisory: z.infer<typeof transitiveAuditAdvisorySchema>,
  ): VulnerabilitySummaryDetail {
    return {
      advisoryPublications: advisory.advisoryPublications,
      osvId: advisory.osvId ?? undefined,
      summary: advisory.summary ?? undefined,
      severityScore: advisory.severityScore ?? undefined,
      affectedVersionRanges: advisory.affectedVersionRanges?.length
        ? advisory.affectedVersionRanges
        : undefined,
      fixedInVersions: advisory.fixedInVersions?.length
        ? advisory.fixedInVersions
        : undefined,
      publishedAt: advisory.publishedAt ?? undefined,
      modifiedAt: advisory.modifiedAt ?? undefined,
      aliases: advisory.aliases ?? undefined,
      isMalicious: advisory.isMalicious ?? undefined,
    };
  }

  private normaliseDependencyIssuesSummary(
    issues: z.infer<typeof dependencyIssuesSummarySchema>,
  ): DependencyIssuesSummary | undefined {
    if (!issues) return undefined;
    return {
      totalCount: issues.totalCount,
      deprecatedCount: issues.deprecatedCount,
      outdatedCount: issues.outdatedCount,
      duplicateCount: issues.duplicateCount,
      conflictCount: issues.conflictCount,
      deprecatedPackages: issues.deprecatedPackages.map((pkg) => ({
        registry: pkg.registry,
        name: pkg.name,
        versions: pkg.versions,
        reasons: pkg.reasons.map((reason) => ({
          version: reason.version,
          reason: reason.reason ?? undefined,
        })),
      })),
      outdatedPackages: issues.outdatedPackages.map((pkg) => ({
        registry: pkg.registry,
        name: pkg.name,
        latestVersion: pkg.latestVersion ?? undefined,
        severity: pkg.severity,
        versions: pkg.versions.map((version) => ({
          version: version.version,
          severity: version.severity,
        })),
        repositoryUrl: pkg.repositoryUrl ?? undefined,
      })),
      duplicatePackages: issues.duplicatePackages.map((pkg) => ({
        registry: pkg.registry ?? undefined,
        name: pkg.name,
        versions: pkg.versions,
      })),
      conflicts: issues.conflicts.map((conflict) => ({
        registry: conflict.registry ?? undefined,
        name: conflict.name,
        versions: conflict.versions,
        requiredVersions: conflict.requiredVersions,
        conflictingEdges: conflict.conflictingEdges.map((edge) => ({
          fromIndex: edge.fromIndex ?? undefined,
          toIndex: edge.toIndex,
          versionConstraint: edge.versionConstraint,
          dependencyType: edge.dependencyType,
        })),
      })),
    };
  }

  async packageChangelog(
    params: PackageChangelogParams,
    options?: ServiceRequestOptions,
  ): Promise<ChangelogReport> {
    const signal = options?.signal;
    return withServiceDiagnostics(
      this.runtime.diagnostics,
      "pkg-intel.changelog.request",
      () => this.executePackageChangelog(params, signal),
    );
  }

  private async executePackageChangelog(
    params: PackageChangelogParams,
    signal: AbortSignal | undefined,
  ): Promise<ChangelogReport> {
    const pages: ChangelogStatementPage[] = [];
    let nextOffset: number | null = 0;
    let report: ChangelogReport | undefined;
    while (nextOffset !== null) {
      const offset: number = nextOffset;
      const page = await this.requestWithTokenRefresh(signal, (token) =>
        this.fetchPackageChangelogPage(token, params, offset, signal),
      );
      if (offset === 0) report = page.report;
      if ((params.view ?? "statements") !== "statements") break;
      const statements = page.statements;
      if (!statements)
        throw new MalformedPackageIntelligenceResponseError(
          "Missing selected changelog statements.",
        );
      validateChangelogStatementPage(
        statements,
        offset,
        params.includeJsonFields === true,
      );
      pages.push(statements);
      // Validate comparable evidence before making another request. Final counts
      // and ordering are checked by collection once all pages have arrived.
      if (pages.length > 1) {
        const first = pages[0];
        const signature = (p: ChangelogStatementPage): string =>
          JSON.stringify(
            params.statementTiers?.length
              ? p.coverage
              : p.coverage.map((c) => [
                  c.version,
                  c.statementsTotal,
                  c.statementsTotal === 0 ? c.status : null,
                  c.generation,
                ]),
          );
        if (
          first &&
          (first.totalCount !== statements.totalCount ||
            first.matchingCount !== statements.matchingCount ||
            signature(first) !== signature(statements))
        )
          throw new PackageIntelligenceBackendError(
            "Changelog evidence changed during retrieval; classification or note generation may still be in progress. Rerun to retrieve the current view.",
            undefined,
            undefined,
            true,
          );
      }
      if (!statements.hasMore) break;
      nextOffset = statements.nextOffset;
    }
    if (!report)
      throw new MalformedPackageIntelligenceResponseError(
        "Empty changelog response.",
      );
    if ((params.view ?? "statements") === "statements") {
      report.statements = collectChangelogStatements(
        pages,
        params.statementTiers?.length ? "tiers" : "all",
      );
      const versions = report.entries.map((entry) => entry.version);
      if (
        JSON.stringify(versions) !==
        JSON.stringify(report.statements.coverage.map((c) => c.version))
      )
        throw new MalformedPackageIntelligenceResponseError(
          "Changelog coverage does not match the selected releases.",
        );
    }
    return report;
  }

  private async fetchPackageChangelogPage(
    token: string,
    params: PackageChangelogParams,
    offset: number,
    signal: AbortSignal | undefined,
  ): Promise<{ report: ChangelogReport; statements?: ChangelogStatementPage }> {
    const exact = params.version !== undefined;
    const statementView = (params.view ?? "statements") === "statements";
    let response: PkgseerGraphqlResponse;
    try {
      response = await postPkgseerGraphql({
        endpointUrl: this.endpointUrl,
        token,
        query: packageChangelogQuery(params, offset),
        variables: {
          registry: params.registry,
          name: params.packageName,
          ...(exact
            ? { version: params.version }
            : {
                fromVersion: params.fromVersion,
                toVersion: params.toVersion,
                limit: params.limit,
              }),
          ...(statementView ? { offset, tiers: params.statementTiers } : {}),
        },
        signal,
        fetchFn: this.fetchFn,
        clientHeaders: this.runtime.clientHeaders,
        userAgent: this.runtime.userAgent,
        diagnostics: this.runtime.diagnostics,
      });
    } catch (cause) {
      if (cause instanceof PkgseerTransportError)
        throw this.createTransportError(cause);
      throw cause;
    }
    if (response.status < 200 || response.status >= 300)
      throw this.createHttpError(response);
    const parsed = (
      exact
        ? exactChangelogGraphQLResponseSchema
        : changelogGraphQLResponseSchema
    ).safeParse(response.parsedBody);
    if (!parsed.success)
      throw new MalformedPackageIntelligenceResponseError(
        "Malformed response from the package-intelligence service.",
      );
    if (parsed.data.errors?.length)
      throw promoteGenericVersionNotFound(
        this.createGraphQLError(parsed.data.errors),
        params,
      );
    const data = parsed.data.data;
    if (exact) {
      const selected =
        data && "packageInfo" in data
          ? data.packageInfo?.selectedVersion
          : undefined;
      if (
        !selected?.changelog ||
        (offset === 0 &&
          (selected.resolvedVersion === undefined ||
            ((params.includeJsonFields || !statementView) &&
              selected.changelog.hasChangelog === undefined)))
      )
        throw new MalformedPackageIntelligenceResponseError(
          "Empty selected-release changelog response.",
        );
      const c = selected.changelog;
      return {
        statements: c.statements,
        report: {
          source: normaliseChangelogSource(c.detailSource),
          entries:
            offset === 0
              ? [
                  {
                    version: selected.resolvedVersion,
                    normalizedVersion: c.entry?.normalizedVersion ?? undefined,
                    htmlUrl: c.entry?.htmlUrl ?? undefined,
                    publishedAt: c.entry?.publishedAt ?? undefined,
                    body:
                      params.view === "verbatim"
                        ? (c.entry?.body ?? undefined)
                        : undefined,
                    hasChangelog: c.hasChangelog,
                  },
                ]
              : [],
        },
      };
    }
    const changelog =
      data && "packageChangelog" in data ? data.packageChangelog : undefined;
    if (!changelog || (offset === 0 && changelog.entries === undefined))
      throw new MalformedPackageIntelligenceResponseError(
        "Empty changelog response.",
      );
    return {
      statements: changelog.statements,
      report: {
        source: normaliseChangelogSource(changelog.source),
        entries: (changelog.entries ?? []).map((entry) => ({
          version: entry.version ?? undefined,
          normalizedVersion: entry.normalizedVersion ?? undefined,
          htmlUrl: entry.htmlUrl ?? undefined,
          publishedAt: entry.publishedAt ?? undefined,
          body:
            params.view === "verbatim" ? (entry.body ?? undefined) : undefined,
        })),
      },
    };
  }

  async listPackageDocs(
    params: ListPackageDocsParams,
    options?: ServiceRequestOptions,
  ): Promise<PackageDocsList> {
    const signal = options?.signal;
    return withServiceDiagnostics(
      this.runtime.diagnostics,
      "pkg-intel.docs.list",
      () =>
        executeWithTokenRefresh({
          getToken: () => this.tokenProvider.getToken(),
          forceRefresh: () => this.tokenProvider.forceRefresh(),
          shouldRefresh: isTokenRefreshableError,
          signal,
          executeWithToken: (token) =>
            this.executeListPackageDocs(token, params, signal),
        }),
    );
  }

  private async executeListPackageDocs(
    token: string,
    params: ListPackageDocsParams,
    signal: AbortSignal | undefined,
  ): Promise<PackageDocsList> {
    let response: PkgseerGraphqlResponse;
    try {
      response = await postPkgseerGraphql({
        endpointUrl: this.endpointUrl,
        token,
        query: LIST_PACKAGE_DOCS_QUERY,
        variables: {
          registry: params.registry,
          packageName: params.packageName,
          version: params.version,
          limit: params.limit,
          after: params.after,
        },
        signal,
        fetchFn: this.fetchFn,
        clientHeaders: this.runtime.clientHeaders,
        userAgent: this.runtime.userAgent,
        diagnostics: this.runtime.diagnostics,
      });
    } catch (cause) {
      if (cause instanceof PkgseerTransportError) {
        throw this.createTransportError(cause);
      }
      throw cause;
    }

    if (response.status < 200 || response.status >= 300) {
      throw this.createHttpError(response);
    }

    const parsed = packageDocsListGraphQLResponseSchema.safeParse(
      response.parsedBody,
    );
    if (!parsed.success) {
      throw new MalformedPackageIntelligenceResponseError(
        "Malformed response from the package-intelligence service.",
      );
    }

    if (parsed.data.errors && parsed.data.errors.length > 0) {
      throw promoteGenericVersionNotFound(
        this.createGraphQLError(parsed.data.errors),
        params,
      );
    }

    const data = parsed.data.data?.listPackageDocs;
    if (!data) {
      throw new MalformedPackageIntelligenceResponseError(
        "Empty response from the package-intelligence service.",
      );
    }

    return this.normalisePackageDocsList(data);
  }

  private normalisePackageDocsList(
    data: z.infer<typeof packageDocsListResponseSchema>,
  ): PackageDocsList {
    return {
      registry: data.registry ?? undefined,
      packageName: data.packageName ?? undefined,
      version: data.version ?? undefined,
      stale: data.stale ?? undefined,
      codeIndexState: data.codeIndexState ?? undefined,
      indexingEstimates: data.indexingEstimates,
      pages:
        data.pages?.map((page) => ({
          id: page.id ?? undefined,
          docsReadTarget: page.readTarget.target,
          title: page.title ?? undefined,
          slug: page.slug ?? undefined,
          order: page.order ?? undefined,
          linkName: page.linkName ?? undefined,
          lastUpdatedAt: page.lastUpdatedAt ?? undefined,
          sourceKind: page.sourceKind ?? undefined,
          sourceUrl: page.sourceUrl ?? undefined,
          repoUrl: page.repoUrl ?? undefined,
          gitRef: page.gitRef ?? undefined,
          requestedRef: page.requestedRef ?? undefined,
          filePath: page.filePath ?? undefined,
        })) ?? [],
      pageInfo: data.pageInfo
        ? {
            hasNextPage: data.pageInfo.hasNextPage,
            endCursor: data.pageInfo.endCursor ?? undefined,
            totalCount: data.pageInfo.totalCount ?? undefined,
          }
        : undefined,
    };
  }

  async readPackageDoc(
    params: ReadPackageDocParams,
    options?: ServiceRequestOptions,
  ): Promise<PackageDocResult> {
    const signal = options?.signal;
    return withServiceDiagnostics(
      this.runtime.diagnostics,
      "pkg-intel.docs.read",
      () =>
        executeWithTokenRefresh({
          getToken: () => this.tokenProvider.getToken(),
          forceRefresh: () => this.tokenProvider.forceRefresh(),
          shouldRefresh: isTokenRefreshableError,
          signal,
          executeWithToken: (token) =>
            this.executeReadPackageDoc(token, params, signal),
        }),
    );
  }

  private async executeReadPackageDoc(
    token: string,
    params: ReadPackageDocParams,
    signal: AbortSignal | undefined,
  ): Promise<PackageDocResult> {
    let response: PkgseerGraphqlResponse;
    try {
      response = await postPkgseerGraphql({
        endpointUrl: this.endpointUrl,
        token,
        query: READ_PACKAGE_DOC_QUERY,
        variables: {
          pageId: params.pageId,
          ...(params.startLine !== undefined
            ? { startLine: params.startLine }
            : {}),
          ...(params.endLine !== undefined ? { endLine: params.endLine } : {}),
        },
        signal,
        fetchFn: this.fetchFn,
        clientHeaders: this.runtime.clientHeaders,
        userAgent: this.runtime.userAgent,
        diagnostics: this.runtime.diagnostics,
      });
    } catch (cause) {
      if (cause instanceof PkgseerTransportError) {
        throw this.createTransportError(cause);
      }
      throw cause;
    }

    if (response.status < 200 || response.status >= 300) {
      throw this.createHttpError(response);
    }

    const parsed = packageDocReadGraphQLResponseSchema.safeParse(
      response.parsedBody,
    );
    if (!parsed.success) {
      throw new MalformedPackageIntelligenceResponseError(
        "Malformed response from the package-intelligence service.",
      );
    }

    if (parsed.data.errors && parsed.data.errors.length > 0) {
      throw this.createGraphQLError(parsed.data.errors);
    }

    const data = parsed.data.data?.getDocPage;
    if (!data) {
      throw new MalformedPackageIntelligenceResponseError(
        "Empty response from the package-intelligence service.",
      );
    }

    return normalisePackageDocResult(data);
  }
}

function normalisePackageDocResult(
  data: z.infer<typeof packageDocResultResponseSchema>,
): PackageDocResult {
  return {
    registry: data.registry ?? undefined,
    packageName: data.packageName ?? undefined,
    version: data.version ?? undefined,
    sourceKind: data.sourceKind ?? undefined,
    contentRange: {
      startLine: data.contentRange.startLine ?? undefined,
      endLine: data.contentRange.endLine ?? undefined,
      totalLines: data.contentRange.totalLines,
      anchor: data.contentRange.anchor ?? undefined,
    },
    page: data.page
      ? {
          id: data.page.id ?? undefined,
          docsReadTarget: data.page.docsReadTarget,
          title: data.page.title ?? undefined,
          content: data.page.content ?? undefined,
          contentFormat: data.page.contentFormat ?? undefined,
          breadcrumbs: data.page.breadcrumbs ?? undefined,
          linkName: data.page.linkName ?? undefined,
          lastUpdatedAt: data.page.lastUpdatedAt ?? undefined,
          sourceKind: data.page.sourceKind ?? undefined,
          source: data.page.source
            ? {
                url: data.page.source.url ?? undefined,
                label: data.page.source.label ?? undefined,
              }
            : undefined,
          repoUrl: data.page.repoUrl ?? undefined,
          gitRef: data.page.gitRef ?? undefined,
          requestedRef: data.page.requestedRef ?? undefined,
          filePath: data.page.filePath ?? undefined,
          baseUrl: data.page.baseUrl ?? undefined,
        }
      : undefined,
  };
}

/** Validate and normalize a `GetDocPageResult` returned by another query root. */
export function parsePackageDocResult(data: unknown): PackageDocResult {
  const parsed = packageDocResultResponseSchema.safeParse(data);
  if (!parsed.success) {
    throw new MalformedPackageIntelligenceResponseError(
      "Malformed response from the package-intelligence service.",
    );
  }
  return normalisePackageDocResult(parsed.data);
}

function stripNullProperties(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNullProperties);
  if (!value || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (child !== null) result[key] = stripNullProperties(child);
  }
  return result;
}

export interface PackageIntelligenceGraphQLResponseError {
  path?: Array<string | number>;
  message: string;
  extensions?: Record<string, unknown>;
}

/** Shared HTTP classification for clients of the package/source GraphQL API. */
export function createPackageIntelligenceHttpError(
  response: PkgseerGraphqlResponse,
): Error {
  const status = response.status;
  const detail = parseHttpErrorDetail(response.responseBody, [
    "detail",
    "error",
  ]);

  if (status === 401) {
    return new AuthenticationError(
      SERVER_AUTHENTICATION_REJECTED_MESSAGE,
      "server",
    );
  }

  if (status === 429) {
    const rateLimit = httpRateLimitError(response.parsedBody);
    return new PackageIntelligenceBackendError(
      detail ?? rateLimit.message ?? "Request rate limited.",
      status,
      "RATE_LIMITED",
      true,
      undefined,
      parsePkgseerErrorDetails(rateLimit.extensions),
    );
  }

  if (status === 403) {
    return new PackageIntelligenceAccessError(detail ?? "Access denied.");
  }

  if (status >= 500) {
    return new PackageIntelligenceBackendError(
      detail
        ? `Server error (${status}): ${detail}`
        : `Server error (${status})`,
      status,
    );
  }

  return new PackageIntelligenceBackendError(
    detail ?? `Request failed with status ${status}`,
    status,
  );
}

/** Shared transport classification for clients of the package/source API. */
export function createPackageIntelligenceTransportError(
  error: PkgseerTransportError,
): Error {
  if (isFetchTimeoutError(error.cause)) {
    return new PackageIntelligenceBackendError(
      "Package intelligence request timed out.",
      undefined,
      "TIMEOUT",
      true,
    );
  }
  return new PackageIntelligenceNetworkError(
    "Could not reach the package intelligence service. Check your connection or set GITHITS_CODE_NAV_URL.",
    { cause: error },
  );
}

/** Shared GraphQL classification for clients of the package/source API. */
export function createPackageIntelligenceGraphQLError(
  errors: PackageIntelligenceGraphQLResponseError[],
  clientVersion?: string,
  diagnostics?: ServiceDiagnostics,
): Error {
  const message = errors.map((error) => error.message).join(", ");
  const extensions = getPrimaryExtensions(errors);
  const code =
    typeof extensions?.code === "string" ? extensions.code : undefined;
  const retryable =
    typeof extensions?.retryable === "boolean"
      ? extensions.retryable
      : undefined;

  if (isClientUpdateRequiredGraphQLError({ message, code })) {
    return new ClientUpdateRequiredError(undefined, undefined, clientVersion);
  }

  if (isGraphQLSchemaMismatchError({ message, code })) {
    const sanitized =
      "Backend protocol mismatch. Your CLI may be newer than the server, or the server may require a newer CLI. Run `githits update-check` to verify your installed version. Set GITHITS_DEBUG=pkg-graphql to inspect GraphQL details during local development.";
    if (diagnostics?.isEnabled("pkg-graphql")) {
      diagnostics.debug("pkg-graphql", {
        event: "graphql-schema-mismatch",
        code: code ?? "omitted",
        message,
      });
    }
    return new PackageIntelligenceBackendError(
      diagnostics?.isEnabled("pkg-graphql") ? message : sanitized,
      undefined,
      code,
      retryable,
    );
  }

  const metadata = parsePkgseerErrorDetails(extensions);
  switch (code) {
    case "NOT_FOUND":
    case "PACKAGE_NOT_FOUND":
      return new PackageIntelligenceTargetNotFoundError(
        message,
        code === "PACKAGE_NOT_FOUND" &&
          extensions?.reason === "registry_withdrawn"
          ? "registry_withdrawn"
          : undefined,
      );

    case "VERSION_NOT_FOUND": {
      const recovery = parseVersionRefRecovery(extensions);
      return new PackageIntelligenceVersionNotFoundError(
        message,
        recovery?.package,
        recovery?.requestedVersion,
        recovery?.availablePackageVersions,
        recovery,
      );
    }

    case "REF_NOT_FOUND":
      return new PackageIntelligenceBackendError(
        message,
        undefined,
        code,
        retryable,
        parseVersionRefRecovery(extensions),
      );

    case "UNSUPPORTED_REGISTRY":
    case "VALIDATION_ERROR":
      return new PackageIntelligenceValidationError(message);

    case "DOCUMENTATION_SECTION_UNRESOLVED":
      return new PackageIntelligenceDocumentationSectionUnresolvedError(
        message,
        parseDocumentationSectionUnresolvedReason(extensions?.reason),
      );

    case "FEATURE_FLAG_REQUIRED":
      return new PackageIntelligenceFeatureFlagRequiredError(message);

    case "AUTHENTICATION_REQUIRED":
    case "UNAUTHORIZED":
      return new AuthenticationError(
        SERVER_AUTHENTICATION_REJECTED_MESSAGE,
        "server",
      );

    case "FORBIDDEN":
      return new PackageIntelligenceAccessError(
        "Access denied. This feature may not be enabled for your account.",
      );

    case "UPSTREAM_ERROR":
    case "TIMEOUT":
    case "RATE_LIMITED":
      return new PackageIntelligenceBackendError(
        message,
        undefined,
        code,
        retryable,
        undefined,
        metadata,
      );
    case "INTERNAL_ERROR":
    case "UNKNOWN_ERROR":
      return new PackageIntelligenceBackendError(
        message,
        undefined,
        code,
        retryable,
      );

    default:
      return new PackageIntelligenceBackendError(
        message,
        undefined,
        code,
        retryable,
      );
  }
}

function parseDocumentationSectionUnresolvedReason(
  value: unknown,
): DocumentationSectionUnresolvedReason | undefined {
  switch (value) {
    case "not_found":
    case "ambiguous":
    case "inexact_range":
    case "unsupported_format":
      return value;
    default:
      return undefined;
  }
}

type OverviewOptionalFacet =
  | "githubRepository"
  | "registryRepository"
  | "security"
  | "advisoryHistory"
  | "changelog"
  | "recentChangelogs";

/** Isolate nullable evidence from package facts and the accepted selection. */
function overviewOptionalFacet(
  data: z.infer<typeof packageInfoOverviewSchema>,
  error: PackageIntelligenceGraphQLResponseError,
): OverviewOptionalFacet | undefined {
  const [root, subject, facet] = error.path ?? [];
  if (root !== "packageInfo") return undefined;
  if (subject === "security") return "security";
  if (
    subject === "advisoryHistory" &&
    (data.advisoryHistory === null || facet === "recent")
  )
    return "advisoryHistory";
  if (
    subject === "package" &&
    facet === "githubRepository" &&
    error.path?.length === 3 &&
    isGraphQLRateLimit(error) &&
    data.package.githubRepository === null
  )
    return "githubRepository";
  if (subject === "selectedVersion") {
    if (
      facet === "recentChangelogs" &&
      data.selectedVersion.recentChangelogs === null
    )
      return facet;
    if (facet === "registryRepository") return facet;
    if (facet === "changelog" && data.selectedVersion.changelog === null)
      return facet;
  }
  return undefined;
}

function isGraphQLRateLimit(
  error: PackageIntelligenceGraphQLResponseError,
): boolean {
  return error.extensions?.code === "RATE_LIMITED";
}

function isPackageAdmissionError(error: Error): boolean {
  return (
    error instanceof AuthenticationError ||
    error instanceof PackageIntelligenceAccessError ||
    error instanceof PackageIntelligenceFeatureFlagRequiredError ||
    error instanceof ClientUpdateRequiredError
  );
}

function malformedPackageBatch(): MalformedPackageIntelligenceResponseError {
  return new MalformedPackageIntelligenceResponseError(
    "Malformed batch response from the package-intelligence service.",
  );
}

/** Nullable field errors can contain private provider prose. Keep only public facts. */
function summaryBatchFieldError(
  error: PackageIntelligenceGraphQLResponseError,
  path: (number | string)[],
): PackageSummaryBatchFieldError {
  const code = error.extensions?.code;
  return {
    path: path.map((part) =>
      typeof part === "string" && !/^[_A-Za-z][_0-9A-Za-z]*$/.test(part)
        ? "unknownField"
        : part,
    ),
    code:
      code === "NOT_FOUND" ||
      code === "RATE_LIMITED" ||
      code === "TIMEOUT" ||
      code === "UPSTREAM_ERROR" ||
      code === "INTERNAL_ERROR"
        ? code
        : "BACKEND_ERROR",
    retryable:
      typeof error.extensions?.retryable === "boolean"
        ? error.extensions.retryable
        : code === "RATE_LIMITED" || code === "TIMEOUT",
    ...(code === "RATE_LIMITED"
      ? parsePkgseerErrorDetails(error.extensions)
      : {}),
  };
}

/** Reuse the nullable-source error shape without exposing backend messages. */
function summaryMetadataRateLimit(
  errors: PackageIntelligenceGraphQLResponseError[],
  message: string,
): PackageSummaryMetadataError | undefined {
  const throttles = errors.filter(isGraphQLRateLimit);
  if (!throttles.length) return undefined;
  const extensions = getPrimaryExtensions(throttles);
  return {
    code: "RATE_LIMITED",
    message,
    retryable:
      typeof extensions?.retryable === "boolean" ? extensions.retryable : true,
    ...parsePkgseerErrorDetails(extensions),
  };
}

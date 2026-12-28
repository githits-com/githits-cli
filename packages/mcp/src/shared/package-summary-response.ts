/**
 * Hand-crafted response envelope for the `package_summary` tool,
 * shared by CLI `--json` output and MCP `content[0].text`.
 *
 * Principles:
 * - **Token-efficient.** Every field dropped from the GraphQL payload
 *   is a deliberate decision. Decision-relevant metadata such as the
 *   published-version count and download refresh date is retained;
 *   unrelated schema metadata and duplicate GitHub identifiers remain
 *   omitted.
 * - **Null-omitted.** Summary data scalars go missing when null; blocks go missing
 *   when every leaf is null; empty history arrays go missing. Backend assessment
 *   reasons retain their array, including an empty array. Agent
 *   callers receive present data only, not a skeleton. Publisher/source details
 *   expand only when verbose output is explicitly requested. Failure facts retain
 *   an explicit null gitRef when source selection has not completed. License
 *   evidence preserves null identifiedExpression for an unresolved release
 *   and nullable checkout evidence when no record exists.
 * - **Stable.** Two identical queries produce byte-identical output
 *   (no clock-dependent fields, no iteration-order tricks), so the
 *   parity test can deep-equal across surfaces.
 */

import type {
  ChangelogEntry,
  PackageSecurityOverview,
  PackageSummary,
  PackageSummaryMetadataError,
  RegistryLatestDifference,
  RegistryRepository,
  VulnerabilityCoverageGap,
  VulnerabilityOverview,
} from "@githits/core-internal";
import { toPkgseerRegistryLowercase } from "@githits/core-internal";
import {
  type CorpusEvidence,
  corpusEvidence,
  formatCorpusChecks,
} from "./advisory-corpus.js";
import {
  advisoryGapMessage,
  checkIdLines,
  coverageProgress,
  findingsRow,
  formatCoverageGaps,
  formatReportChecks,
  isCommandRow,
  isReportWideGap,
  placeComponentChecks,
  reasonsRow,
  undecidedCountStatement,
  verboseRetryNote,
} from "./advisory-coverage.js";
import { severityCounts } from "./bundled-severity.js";
import { colorize, highlight } from "./colors.js";
import { toIsoDate, toRelativeDate } from "./format-date.js";
import { formatCompactNumber } from "./format-number.js";
import { formatMappedErrorText } from "./mapped-error-text.js";
import {
  buildLifecyclePayload,
  formatCompactLifecycle,
  formatLifecycle,
  formatSecuritySupport,
  type LeanPackageLifecycle,
} from "./package-lifecycle-response.js";
import { SUPPORTED_VULN_REGISTRY_ARGS } from "./pkgseer-capabilities.js";
import { renderReadTarget } from "./read-target-text.js";
import { shellQuoteExact } from "./shell-quote.js";
import {
  sanitizeTerminalText,
  wrapTerminalProse,
  wrapText,
} from "./terminal-text.js";

export type {
  LeanLifecycleFinding,
  LeanLifecycleWarning,
  LeanPackageLifecycle,
} from "./package-lifecycle-response.js";

import {
  assessmentExplanations,
  incompleteAssessment,
  reviewedFixNotice,
  reviewedFixPointer,
  verboseReportCall,
  vulnerabilityReportCall,
} from "./vulnerability-assessment.js";

// --------------------------------------------------------------------
// Lean JSON envelope
// --------------------------------------------------------------------

export type SeverityLabel = "critical" | "high" | "medium" | "low";

export interface LeanDownloads {
  lastMonth?: number;
  total?: number;
  refreshedAt?: string;
}

export interface LeanGithub {
  stars?: number;
  forks?: number;
  openIssues?: number;
  archived?: boolean;
  language?: string;
  topics?: string[];
  lastPushedAt?: string;
  /** Full timestamp of the last successful read of these facts. */
  observedAt?: string;
  /** Last confirmed result. Absent means unconfirmed, not gone. */
  availability?: string;
  availabilityCheckedAt?: string;
}

export interface LeanVulnerability {
  id?: string;
  summary?: string;
  severity?: number;
  severityLabel?: SeverityLabel;
  publishedAt?: string;
}

export interface LeanVulnerabilities {
  total: number;
  /** Affectedness when the default lookup assessed the registry latest. */
  affectsLatest?: boolean;
  /** Affectedness for an explicit selection or a default that skipped the registry latest. */
  affectsSelectedVersion?: boolean;
  assessmentStatus?: string;
  assessmentComplete?: boolean;
  assessmentReasons?: string[];
  corpusChecks?: CorpusEvidence;
  coverageGaps?: VulnerabilityCoverageGap[];
  unknownVulnerabilityCount?: number;
  affectedSeveritySummary?: PackageSecurityOverview["affectedSeveritySummary"];
  affectedMalwareCount?: number;
  /** Undecided for a bundled component and not confirmed for the release. */
  undecidedBundledAdvisoryCount?: number;
  /** The part of those whose published ranges include the bundled version. */
  versionMatchedBundledAdvisoryCount?: number;
  versionMatchedBundledSeveritySummary?: PackageSecurityOverview["versionMatchedBundledSeveritySummary"];
  /** @deprecated Native history alias; use advisoryHistory.recent. */
  recent?: LeanVulnerability[];
}

export interface LeanAdvisoryHistory {
  total: number;
  recent?: LeanVulnerability[];
}

export interface LeanRecentChange {
  version: string;
  date?: string;
  summary?: string;
}

export interface LeanSelectedChangelog {
  hasChangelog: boolean;
  entry: LeanRecentChange;
}

export interface LeanPackageSummary {
  registry: string;
  name: string;
  requestedVersion?: string;
  version?: string;
  latestVersion?: string;
  latestVersionPublishedAt?: string;
  registryLatestDifference?: RegistryLatestDifference;
  registryRepository?: RegistryRepository;
  versionCount?: number;
  description?: string;
  license?: string;
  licenseInfo?: PackageSummary["package"]["licenseInfo"];
  homepage?: string;
  repository?: string;
  publishedAt?: string;
  downloads?: LeanDownloads;
  github?: LeanGithub;
  githubError?: PackageSummaryMetadataError;
  provenanceError?: PackageSummaryMetadataError;
  securityError?: PackageSummaryMetadataError;
  advisoryHistoryError?: PackageSummaryMetadataError;
  changelogError?: PackageSummaryMetadataError;
  /** Omitted when combined security for the displayed release is unavailable. */
  vulnerabilities?: LeanVulnerabilities;
  advisoryHistory?: LeanAdvisoryHistory;
  recentChanges?: LeanRecentChange[];
  selectedChangelog?: LeanSelectedChangelog;
  /** Verbose adds publisher/source evidence without repeating identity or empty fields. */
  lifecycle?: LeanPackageLifecycle;
}

/**
 * Build the lean envelope from a validated {@link PackageSummary}.
 * Pure, deterministic — no I/O, no clock, no env reads.
 */
export function buildPackageSummarySuccessPayload(
  summary: PackageSummary,
  options: { verbose?: boolean } = {},
): LeanPackageSummary {
  const pkg = summary.package;

  const payload: LeanPackageSummary = {
    registry: lowerRegistry(pkg.registry),
    name: pkg.name,
  };

  assignIfDefined(payload, "requestedVersion", summary.requestedVersion);
  assignIfDefined(payload, "version", pkg.version);
  assignIfDefined(payload, "latestVersion", pkg.latestVersion);
  assignIfDefined(
    payload,
    "latestVersionPublishedAt",
    toIsoDate(pkg.latestVersionPublishedAt),
  );
  assignIfDefined(
    payload,
    "registryLatestDifference",
    pkg.registryLatestDifference,
  );
  assignIfDefined(payload, "versionCount", pkg.versionCount);
  assignIfDefined(payload, "description", pkg.description);
  assignIfDefined(
    payload,
    "license",
    summary.requestedVersion === undefined
      ? pkg.license
      : pkg.licenseInfo?.releaseValue,
  );
  assignIfDefined(payload, "licenseInfo", pkg.licenseInfo);
  assignIfDefined(payload, "homepage", pkg.homepage);
  assignIfDefined(payload, "repository", pkg.repositoryUrl);
  assignIfDefined(payload, "registryRepository", pkg.registryRepository);
  assignIfDefined(payload, "publishedAt", toIsoDate(pkg.publishedAt));

  const downloads = buildDownloads(
    pkg.downloadsLastMonth,
    pkg.downloadsTotal,
    pkg.downloadsRefreshedAt,
  );
  if (downloads) payload.downloads = downloads;

  const github = buildGithub(pkg.githubRepository);
  if (github) payload.github = github;
  if (pkg.githubRepositoryError)
    payload.githubError = pkg.githubRepositoryError;
  if (pkg.registryRepositoryError)
    payload.provenanceError = pkg.registryRepositoryError;
  if (summary.securityError) payload.securityError = summary.securityError;
  if (summary.advisoryHistoryError)
    payload.advisoryHistoryError = summary.advisoryHistoryError;
  if (summary.changelogError) payload.changelogError = summary.changelogError;

  const advisoryHistory = buildAdvisoryHistory(summary.security);
  if (advisoryHistory) payload.advisoryHistory = advisoryHistory;
  const vulns = buildVulnerabilities(
    summary,
    summary.requestedVersion === undefined
      ? advisoryHistory?.recent
      : undefined,
    !options.verbose,
  );
  if (vulns) payload.vulnerabilities = vulns;

  const lifecycle = buildLifecyclePayload(summary.lifecycle, options.verbose);
  if (lifecycle) payload.lifecycle = lifecycle;

  const recent = buildRecentChanges(summary.latestChangelogs);
  if (recent) payload.recentChanges = recent;
  if (summary.selectedChangelog) {
    payload.selectedChangelog = {
      hasChangelog: summary.selectedChangelog.hasChangelog,
      entry: buildRecentChange(summary.selectedChangelog.entry),
    };
  }

  return payload;
}

function lowerRegistry(value: string | undefined): string {
  if (!value) return "";
  const upper = value.toUpperCase();
  try {
    // Type assertion is safe when the backend echoes a known enum
    // value; fall through for unexpected strings (schema drift).
    // biome-ignore lint/suspicious/noExplicitAny: boundary guard
    return toPkgseerRegistryLowercase(upper as any);
  } catch {
    return value.toLowerCase();
  }
}

function assignIfDefined<T, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | null | undefined,
): void {
  if (value !== undefined && value !== null) {
    target[key] = value;
  }
}

function buildDownloads(
  lastMonth: number | undefined,
  total: number | undefined,
  refreshedAt: string | undefined,
): LeanDownloads | undefined {
  const result: LeanDownloads = {};
  if (typeof lastMonth === "number") result.lastMonth = lastMonth;
  if (typeof total === "number") result.total = total;
  const normalizedRefresh = toIsoDate(refreshedAt);
  if (normalizedRefresh) result.refreshedAt = normalizedRefresh;
  return Object.keys(result).length > 0 ? result : undefined;
}

function buildGithub(
  github: PackageSummary["package"]["githubRepository"],
): LeanGithub | undefined {
  if (!github) return undefined;
  const result: LeanGithub = {};
  if (typeof github.stargazersCount === "number") {
    result.stars = github.stargazersCount;
  }
  if (typeof github.forksCount === "number") {
    result.forks = github.forksCount;
  }
  if (typeof github.openIssuesCount === "number") {
    result.openIssues = github.openIssuesCount;
  }
  if (typeof github.archived === "boolean") {
    result.archived = github.archived;
  }
  if (github.language) {
    result.language = github.language;
  }
  if (github.topics && github.topics.length > 0) {
    result.topics = github.topics;
  }
  const lastPushedAt = toIsoDate(github.pushedAt);
  if (lastPushedAt) result.lastPushedAt = lastPushedAt;
  assignIfDefined(result, "observedAt", github.observedAt);
  assignIfDefined(result, "availability", github.availability);
  assignIfDefined(
    result,
    "availabilityCheckedAt",
    github.availabilityCheckedAt,
  );
  return Object.keys(result).length > 0 ? result : undefined;
}

function assessesSelectedVersion(summary: PackageSummary): boolean {
  const { version, latestVersion, registryLatestDifference, isLatest } =
    summary.package;
  return (
    summary.requestedVersion !== undefined ||
    registryLatestDifference !== undefined ||
    version === undefined ||
    isLatest === false ||
    (isLatest === undefined &&
      latestVersion !== undefined &&
      version !== latestVersion)
  );
}

function buildVulnerabilities(
  summary: PackageSummary,
  recent: LeanVulnerability[] | undefined,
  compact: boolean,
): LeanVulnerabilities | undefined {
  const { security } = summary;
  if (typeof security?.vulnerabilityCount !== "number") return undefined;
  return {
    total: security.vulnerabilityCount,
    ...(security.hasCurrentVulnerabilities !== undefined
      ? assessesSelectedVersion(summary)
        ? { affectsSelectedVersion: security.hasCurrentVulnerabilities }
        : { affectsLatest: security.hasCurrentVulnerabilities }
      : {}),
    ...(security.assessmentStatus !== undefined
      ? { assessmentStatus: security.assessmentStatus }
      : {}),
    ...(security.assessmentComplete !== undefined
      ? { assessmentComplete: security.assessmentComplete }
      : {}),
    ...(security.assessmentReasons !== undefined
      ? { assessmentReasons: security.assessmentReasons }
      : {}),
    ...(security.corpusChecks?.length
      ? { corpusChecks: corpusEvidence(security.corpusChecks, compact) }
      : {}),
    ...(security.coverageGaps?.length
      ? { coverageGaps: security.coverageGaps }
      : {}),
    ...(security.unknownVulnerabilityCount !== undefined
      ? { unknownVulnerabilityCount: security.unknownVulnerabilityCount }
      : {}),
    ...(security.affectedSeveritySummary !== undefined
      ? { affectedSeveritySummary: security.affectedSeveritySummary }
      : {}),
    ...(security.affectedMalwareCount !== undefined
      ? { affectedMalwareCount: security.affectedMalwareCount }
      : {}),
    ...(security.undecidedBundledAdvisoryCount !== undefined
      ? {
          undecidedBundledAdvisoryCount: security.undecidedBundledAdvisoryCount,
        }
      : {}),
    ...(security.versionMatchedBundledAdvisoryCount !== undefined
      ? {
          versionMatchedBundledAdvisoryCount:
            security.versionMatchedBundledAdvisoryCount,
        }
      : {}),
    ...(security.versionMatchedBundledSeveritySummary !== undefined
      ? {
          versionMatchedBundledSeveritySummary:
            security.versionMatchedBundledSeveritySummary,
        }
      : {}),
    ...(recent ? { recent } : {}),
  };
}

function buildAdvisoryHistory(
  security: PackageSecurityOverview | undefined,
): LeanAdvisoryHistory | undefined {
  if (typeof security?.allVulnerabilityCount !== "number") return undefined;
  const recent = security.recentVulnerabilities
    ?.map(buildVulnerability)
    .filter((entry): entry is LeanVulnerability => entry !== undefined);
  return {
    total: security.allVulnerabilityCount,
    ...(recent?.length ? { recent } : {}),
  };
}

function buildVulnerability(
  entry: VulnerabilityOverview,
): LeanVulnerability | undefined {
  const lean: LeanVulnerability = {};
  if (entry.osvId) lean.id = entry.osvId;
  if (entry.summary) lean.summary = entry.summary;
  if (typeof entry.severityScore === "number" && entry.severityScore > 0) {
    lean.severity = entry.severityScore;
    lean.severityLabel = severityLabel(entry.severityScore);
  }
  const publishedAt = toIsoDate(entry.publishedAt);
  if (publishedAt) lean.publishedAt = publishedAt;
  return Object.keys(lean).length > 0 ? lean : undefined;
}

export function severityLabel(score: number): SeverityLabel {
  if (score >= 9) return "critical";
  if (score >= 7) return "high";
  if (score >= 4) return "medium";
  return "low";
}

function buildRecentChanges(
  entries: ChangelogEntry[] | undefined,
): LeanRecentChange[] | undefined {
  if (!entries || entries.length === 0) return undefined;
  const filtered = entries
    .filter(
      (entry): entry is ChangelogEntry & { version: string } => !!entry.version,
    )
    .map(buildRecentChange);
  return filtered.length > 0 ? filtered : undefined;
}

/** Project the same date and short note text for history and exact notes. */
function buildRecentChange(
  entry: ChangelogEntry & { version: string },
): LeanRecentChange {
  const lean: LeanRecentChange = { version: entry.version };
  const date = toIsoDate(entry.publishedAt);
  if (date) lean.date = date;
  const summary = pickChangelogSummary(entry);
  if (summary) lean.summary = summary;
  return lean;
}

function pickChangelogSummary(entry: ChangelogEntry): string | undefined {
  // ChangelogEntry has no dedicated summary field on the schema, so
  // we derive one from the first non-empty line of the body. Many
  // changelogs lead with markdown headers (`## What's Changed`,
  // `### Bug fixes`) — strip the `#` markers so the summary reads as
  // prose. Trimmed to 120 chars with trailing ASCII ellipsis.
  if (!entry.body) return undefined;
  const firstLine = entry.body
    .split(/\r?\n/)
    .map((line) => stripMarkdownHeading(line.trim()))
    .find((line) => line.length > 0);
  if (!firstLine) return undefined;
  return firstLine.length > 120
    ? `${firstLine.slice(0, 117).trimEnd()}...`
    : firstLine;
}

function stripMarkdownHeading(line: string): string {
  // Remove leading `#` markers (1-6) followed by whitespace.
  return line.replace(/^#{1,6}\s+/, "").trim();
}

// --------------------------------------------------------------------
// Terminal formatter
// --------------------------------------------------------------------

export interface FormatTerminalOptions {
  /** One-based position in a batch result, omitted for standalone text. */
  position?: number;
  surface?: "cli" | "mcp";
  verbose?: boolean;
  useColors?: boolean;
  /** Column width for wrapping the description line. Defaults to 80. */
  terminalWidth?: number;
  /**
   * Clock injection for relative-date rendering. Tests pin this; in
   * production `new Date()` is used.
   */
  now?: Date;
}

/**
 * Render a {@link PackageSummary} for terminal display. Pure.
 */
export function formatPackageSummaryTerminal(
  summary: PackageSummary,
  options: FormatTerminalOptions = {},
): string {
  const lean = buildPackageSummarySuccessPayload(summary);
  const useColors = options.useColors ?? false;
  const width = resolveWidth(options.terminalWidth);
  const now = options.now ?? new Date();

  const sections: string[] = [];

  const name =
    options.position === undefined
      ? lean.name
      : `[${options.position}] ${lean.registry}:${lean.name}`;
  const styledName = colorize(sanitizeTerminalText(name), "bold", useColors);
  const identity = lean.version
    ? `${styledName} @ ${sanitizeTerminalText(lean.version)}`
    : `${styledName} (no selected version)`;
  sections.push(
    lean.license
      ? `${identity} | ${sanitizeTerminalText(lean.license)}`
      : identity,
  );

  const difference = formatRegistryLatestDifference(lean);
  if (difference) sections.push(wrapText(difference, width));

  const support = formatSecuritySupport(
    summary.lifecycle?.upstreamSupport,
    width,
    options.verbose === true,
    true,
  );
  if (support) sections.push(support);
  const lifecycle = options.verbose
    ? formatLifecycle(summary.lifecycle, width, summary.package.version)
    : formatCompactLifecycle(
        buildLifecyclePayload(summary.lifecycle),
        width,
        options.surface ?? "cli",
      );
  if (support && lifecycle) sections.push(lifecycle);

  // Description, wrapped.
  if (lean.description) {
    sections.push(wrapText(lean.description, width));
  }

  // Field list.
  const fields = buildFieldList(
    lean,
    summary,
    useColors,
    now,
    options.verbose ?? false,
    width,
    options.position !== undefined,
    options.surface ?? "cli",
  );
  if (fields.length > 0) {
    sections.push(fields.join("\n"));
  }
  const coverage = formatAdvisoryCoverage(
    lean,
    summary.security,
    options.surface ?? "cli",
    width,
    options.verbose ?? false,
  );
  if (coverage) sections.push(coverage);
  if (!support && lifecycle) sections.push(lifecycle);

  const metadataErrors = [
    lean.githubError,
    lean.provenanceError,
    lean.securityError,
    lean.advisoryHistoryError,
    lean.changelogError,
  ].filter((error) => error !== undefined);
  const firstError = metadataErrors[0];
  if (firstError) {
    const delays = metadataErrors.flatMap((error) => {
      const seconds =
        error.retryAfterMs === undefined
          ? error.retryAfterSeconds
          : error.retryAfterMs / 1000;
      return seconds === undefined ? [] : [seconds];
    });
    sections.push(
      formatMappedErrorText(
        {
          code: firstError.code,
          message:
            metadataErrors.length > 1
              ? `${metadataErrors
                  .map((error, i) => {
                    const label = error.message.replace(
                      / temporarily unavailable \(RATE_LIMITED\)\.$/,
                      "",
                    );
                    return i === 0
                      ? label
                      : label.charAt(0).toLowerCase() + label.slice(1);
                  })
                  .join(", ")} temporarily unavailable (RATE_LIMITED).`
              : firstError.message,
          retryable: metadataErrors.every((error) => error.retryable),
          details: {
            rateLimitScope: metadataErrors.find(
              (error) => error.rateLimitScope === "repository_provider",
            )?.rateLimitScope,
            retryAfterSeconds: delays.length ? Math.max(...delays) : undefined,
          },
        },
        { width },
      ),
    );
  }

  if (options.verbose && lean.licenseInfo?.identifiedExpression !== undefined)
    sections.push(
      formatLicenseEvidence(lean.licenseInfo, width, options.surface ?? "cli"),
    );
  if (options.verbose) {
    const verbose = buildVerboseSections(lean, useColors, width);
    if (verbose.length > 0) sections.push(verbose);
  }

  return `${sections.join("\n\n")}\n`;
}

/** Explain the failed checks and route unresolved advisories to their report. */
function formatAdvisoryCoverage(
  lean: LeanPackageSummary,
  security: PackageSecurityOverview | undefined,
  surface: "cli" | "mcp",
  width: number,
  verbose: boolean,
): string {
  const checks = security?.corpusChecks;
  const assessment = lean.vulnerabilities;
  if (!assessment) return "";
  const notice = reviewedFixNotice(assessment.assessmentReasons);
  const lines = formatCorpusChecks(
    checks,
    width,
    verbose,
    assessment.coverageGaps,
  );
  if (notice) lines.push(reviewedFixPointer(lean, surface, width));
  // With undecided counts, the Vulnerabilities field counts the checks about
  // advisories and points to their report; report-wide checks stay verbatim.
  // A backend without the counts keeps every gap here.
  const all = assessment.coverageGaps ?? [];
  const gaps = undecidedCounts(security)
    ? []
    : all.filter((gap) => !isReportWideGap(gap));
  if (!verbose && gaps.some((gap) => gap.advisoryId || !gap.retryAt)) {
    for (const line of formatCoverageGaps(gaps, surface === "cli"))
      lines.push(
        // Overview rows are flush left, as wrapText leaves them.
        isCommandRow(line)
          ? sanitizeTerminalText(line.trim())
          : wrapText(line, width),
      );
  } else if (gaps.length) {
    const explanations = new Set(
      gaps.map((gap) => {
        const retry = verboseRetryNote(gap);
        return `${advisoryGapMessage(gap)} ${gap.nextStep}${retry ? ` ${retry}` : ""}`;
      }),
    );
    for (const explanation of explanations)
      lines.push(wrapText(explanation, width));
    // CLI text names the advisories to look up; MCP has no lookup tool.
    const ids = [...new Set(gaps.flatMap((gap) => gap.advisoryId ?? []))];
    if (surface === "cli")
      lines.push(
        ...checkIdLines(ids, true, "").map((line) =>
          isCommandRow(line) ? line : wrapText(line, width),
        ),
      );
  } else if (
    !assessment.coverageGaps?.length &&
    assessment.assessmentComplete === false
  ) {
    const reasons = assessmentExplanations(
      (assessment.assessmentReasons ?? []).filter(
        (reason) =>
          assessment.assessmentStatus !== "UNSUPPORTED" ||
          reason !== "UNSUPPORTED_NATIVE_CORPUS",
      ),
    );
    if (reasons.length) lines.push(wrapText(`${reasons.join("; ")}.`, width));
    else if (
      (!assessment.unknownVulnerabilityCount ||
        assessment.assessmentReasons?.length) &&
      assessment.assessmentStatus !== "UNSUPPORTED"
    )
      lines.push(wrapText(incompleteAssessment + ".", width));
  }
  const reportWide = all.filter(isReportWideGap);
  // The Vulnerabilities field counts the undecided advisories of a component.
  // Its checks are in the report that field names, and in verbose text here.
  const reportChecks = formatReportChecks(
    verbose
      ? reportWide
      : placeComponentChecks(
          reportWide,
          // Without that count, the check is only here.
          security?.undecidedBundledAdvisoryCount
            ? (undecidedCounts(security)?.componentCoverage ?? [])
            : [],
          [],
          false,
        ).rest,
    verbose,
  );
  if (reportChecks.length && lines.length) lines.push("");
  lines.push(...reportChecks.flatMap((line) => wrapTerminalProse(line, width)));
  // With undecided counts, the Vulnerabilities field has this call.
  if (
    assessment.unknownVulnerabilityCount &&
    !undecidedCounts(security)?.undecidedOutsideComponentsCount &&
    lean.version &&
    SUPPORTED_VULN_REGISTRY_ARGS.some((registry) => registry === lean.registry)
  ) {
    const target = `${lean.registry}:${lean.name}@${lean.version}`;
    const call =
      surface === "cli"
        ? `githits pkg vulns ${shellQuoteExact(target)} --scope unknown`
        : `pkg_vulns target=${JSON.stringify(target)} advisory_scope="unknown"`;
    lines.push(`Inspect undecided advisories: ${call}`);
  }
  return lines.join("\n");
}

/** Explain API selection without choosing a different release in the client. */
function formatRegistryLatestDifference(
  lean: LeanPackageSummary,
): string | undefined {
  const difference = lean.registryLatestDifference;
  if (!difference) return undefined;
  const reasons: Record<RegistryLatestDifference["reason"], string> = {
    DEPRECATED: "is deprecated",
    RETRACTED: "is retracted",
    YANKED: "is yanked",
    NO_FILES: "has no files",
    UNLISTED: "is unlisted",
    PRERELEASE_EXCLUDED: "is a prerelease",
    NOT_IN_CATALOG: "is missing from the release catalog",
    NATIVE_ORDERING: "is lower in the registry's release ordering",
  };
  const prefix = `latest ${difference.version} ${reasons[difference.reason]}`;
  if (
    difference.reason === "PRERELEASE_EXCLUDED" &&
    (!lean.version || lean.version === difference.version)
  ) {
    return `${prefix}; no default release; installing it requires an explicit version`;
  }
  if (!lean.version || lean.version === difference.version)
    return `${prefix}; no default release`;
  const installHint =
    lean.registry === "npm" && difference.reason === "DEPRECATED"
      ? " (what npm installs)"
      : "";
  return `${prefix}; showing ${lean.version}${installHint}`;
}

function resolveWidth(explicit: number | undefined): number {
  if (typeof explicit === "number" && explicit > 0) {
    return Math.min(explicit, 80);
  }
  const columns = process.stdout?.columns;
  if (typeof columns === "number" && columns > 0) {
    return Math.min(columns, 80);
  }
  return 80;
}

interface LabelledField {
  label: string;
  value: string;
  /** Prose wrapped below the value, or in its place when the value is empty. */
  note?: string;
}

function buildFieldList(
  lean: LeanPackageSummary,
  summary: PackageSummary,
  useColors: boolean,
  now: Date,
  verbose: boolean,
  width: number,
  batch: boolean,
  surface: "cli" | "mcp",
): string[] {
  const fields: LabelledField[] = [];
  const explicit = lean.requestedVersion !== undefined;
  if (
    lean.requestedVersion !== undefined &&
    lean.requestedVersion !== lean.version
  )
    fields.push({ label: "Requested", value: lean.requestedVersion });
  if ((batch || explicit) && lean.latestVersion !== undefined)
    fields.push({
      label: "Registry latest",
      value:
        !batch && summary.package.isLatest === true
          ? "This release"
          : lean.latestVersion,
    });
  if (explicit && !lean.license && lean.licenseInfo?.displayValue)
    fields.push({
      label: "License context",
      value: lean.licenseInfo.displayValue,
    });

  const repositoryNote = formatRepositoryAvailability(lean.github);
  if (lean.repository) {
    const repositoryParts = [
      colorize(sanitizeTerminalText(lean.repository), "cyan", useColors),
    ];
    const githubPopularity = formatGithubPopularity(lean.github);
    if (githubPopularity) repositoryParts.push(`(${githubPopularity})`);
    fields.push({
      label: "Repository",
      value: repositoryParts.join(" "),
      note: repositoryNote,
    });
  } else {
    const githubPopularity = formatGithubPopularity(lean.github);
    if (githubPopularity || repositoryNote) {
      fields.push({
        label: "GitHub",
        value: githubPopularity ?? "",
        note: repositoryNote,
      });
    }
  }
  if (lean.registryRepository) {
    fields.push({
      label: "Package registry",
      value: `${sanitizeTerminalText(lean.registryRepository.name)} (${colorize(sanitizeTerminalText(lean.registryRepository.url), "cyan", useColors)})`,
    });
  }
  if (lean.homepage) {
    fields.push({
      label: "Homepage",
      value: colorize(sanitizeTerminalText(lean.homepage), "cyan", useColors),
    });
  }

  const publishedRelative = toRelativeDate(summary.package.publishedAt, now);
  if (publishedRelative) {
    fields.push({ label: "Published", value: publishedRelative });
  }

  if (verbose && lean.versionCount !== undefined) {
    fields.push({
      label: "Versions",
      value: `${formatCompactNumber(lean.versionCount)} published`,
    });
  }

  if (lean.downloads?.lastMonth !== undefined) {
    const refreshed =
      verbose && lean.downloads.refreshedAt
        ? `; refreshed ${lean.downloads.refreshedAt}`
        : "";
    fields.push({
      label: "Downloads",
      value: `${formatCompactNumber(lean.downloads.lastMonth)} / month${refreshed}`,
    });
  } else if (lean.downloads?.total !== undefined) {
    const refreshed =
      verbose && lean.downloads.refreshedAt
        ? `; refreshed ${lean.downloads.refreshedAt}`
        : "";
    fields.push({
      label: "Downloads",
      value: `${formatCompactNumber(lean.downloads.total)} total${refreshed}`,
    });
  }
  const target = reportTarget(lean);
  fields.push({
    label: "Vulnerabilities",
    value: formatVulnerabilityStatus(
      lean.vulnerabilities,
      lean.advisoryHistory,
      undecidedLines(lean, summary.security, surface),
      target && vulnerabilityReportCall(target, surface),
      !!undecidedCounts(summary.security)?.undecidedOutsideComponentsCount,
    ),
  });

  // Label column sized to the widest *raw* label (no ANSI, matching
  // the locked padding rule). Minimum 10 cols for a readable gutter.
  const labelWidth = Math.max(10, ...fields.map((field) => field.label.length));

  const valueIndent = " ".repeat(labelWidth + 2);
  const valueWidth = Math.max(1, width - valueIndent.length);
  const lines = fields.flatMap((field) => {
    const valueLines =
      field.label === "Vulnerabilities" ||
      field.label === "Requested" ||
      field.label === "Registry latest" ||
      field.label === "License context"
        ? field.value.split("\n").flatMap((value) =>
            // The report command stays whole so it pastes as one line.
            field.label === "Vulnerabilities" && isCommandRow(value)
              ? [value]
              : wrapText(value, valueWidth).split("\n"),
          )
        : field.value
          ? [field.value]
          : [];
    if (field.note)
      valueLines.push(...wrapText(field.note, valueWidth).split("\n"));
    return valueLines.map((value, index) =>
      index === 0
        ? `${field.label.padEnd(labelWidth)}  ${value}`
        : `${valueIndent}${value}`,
    );
  });

  return lines;
}

/**
 * Explain a repository that is gone or replaced. GitHub answers the same for
 * private and removed projects, so the text must not claim deletion. Other
 * values, including ones this client does not know, add nothing.
 */
function formatRepositoryAvailability(
  github: LeanGithub | undefined,
): string | undefined {
  const checked = toIsoDate(github?.availabilityCheckedAt);
  const read = toIsoDate(github?.observedAt);
  const asOf = checked ? ` as of ${checked}` : "";
  switch (github?.availability) {
    case "NOT_FOUND":
      return `Not found on GitHub${asOf} (made private or removed).${read ? ` Repository facts last read ${read}.` : ""}`;
    case "REPLACED":
      return `Another project uses this address${asOf}. Repository facts describe the original project${read ? `, last read ${read}` : ""}.`;
    default:
      return undefined;
  }
}

function formatGithubPopularity(
  github: LeanGithub | undefined,
): string | undefined {
  if (!github) return undefined;
  const parts: string[] = [];
  if (github.archived) {
    parts.push("[ARCHIVED]");
  }
  if (github.stars !== undefined) {
    parts.push(`${formatCompactNumber(github.stars)} stars`);
  }
  if (github.forks !== undefined) {
    parts.push(`${formatCompactNumber(github.forks)} forks`);
  }
  if (github.openIssues !== undefined) {
    parts.push(`${formatCompactNumber(github.openIssues)} issues`);
  }
  return parts.length > 0 ? parts.join(", ") : undefined;
}

/** The release a vulnerability report can be requested for, if any. */
function reportTarget({
  registry,
  name,
  version,
}: LeanPackageSummary):
  | { registry: string; name: string; version: string }
  | undefined {
  return version &&
    SUPPORTED_VULN_REGISTRY_ARGS.some((supported) => supported === registry)
    ? { registry, name, version }
    : undefined;
}

/** The undecided counts, when the backend served them. */
function undecidedCounts(
  security: PackageSecurityOverview | undefined,
):
  | Required<
      Pick<
        PackageSecurityOverview,
        "componentCoverage" | "undecidedOutsideComponentsCount"
      >
    >
  | undefined {
  if (
    security?.componentCoverage === undefined &&
    security?.undecidedOutsideComponentsCount === undefined
  )
    return undefined;
  return {
    componentCoverage: security.componentCoverage ?? [],
    undecidedOutsideComponentsCount:
      security.undecidedOutsideComponentsCount ?? 0,
  };
}

/**
 * What GitHits could not determine, with the call that lists the advisories
 * and reasons unless the text already has it. The count of checks outside the
 * listed components (the package, or files GitHits could not identify) stays
 * apart from the bundled one. The backend's bundled count leaves out affected
 * advisories, as the report does. The component rows can hold affected ones and
 * come without affected IDs, so their counts are left to the verbose report.
 */
function undecidedLines(
  lean: LeanPackageSummary,
  security: PackageSecurityOverview | undefined,
  surface: "cli" | "mcp",
): string[] {
  const counts = undecidedCounts(security);
  if (!counts) return [];
  const outside = counts.undecidedOutsideComponentsCount;
  const bundled = security?.undecidedBundledAdvisoryCount ?? 0;
  const possible = security?.versionMatchedBundledAdvisoryCount ?? 0;
  const affected = !!lean.vulnerabilities?.total;
  const lines = [
    possible
      ? `${possible}${affected ? " more" : ""} possibly ${possible === 1 ? "affects" : "affect"} bundled components${severitySplit(security?.versionMatchedBundledSeveritySummary)}.`
      : undefined,
    undecidedCountStatement(
      // With nothing affected, only the call below stands for the rest.
      affected ? bundled - possible : 0,
      counts.componentCoverage,
      possible ? " other" : " more",
    ),
    outside
      ? `GitHits could not determine whether ${outside} ${outside === 1 ? "advisory applies" : "advisories apply"} to the package or to bundled files it could not identify.`
      : undefined,
  ].filter((line) => line !== undefined);
  const target = reportTarget(lean);
  if (!target || !(bundled || lines.length)) return lines;
  // The default report gives the reasons of the package's own advisories, and
  // its call is already there when advisories affect the release.
  if (bundled) lines.push(reasonsRow(verboseReportCall(target, surface)));
  else if (!affected)
    lines.push(reasonsRow(vulnerabilityReportCall(target, surface)));
  return lines;
}

/** ` (1 malware, 2 high)`, as the report counts them. */
function severitySplit(
  bands: PackageSecurityOverview["affectedSeveritySummary"],
  malware = 0,
): string {
  if (!bands) return "";
  const split = severityCounts([
    ["malware", malware],
    ["critical", bands.critical],
    ["high", bands.high],
    ["medium", bands.medium],
    ["low", bands.low],
    ["unrated", bands.unscored],
  ]);
  return split && ` (${split})`;
}

function formatVulnerabilityStatus(
  vulns: LeanVulnerabilities | undefined,
  history: LeanAdvisoryHistory | undefined,
  undecided: readonly string[] = [],
  /** The call that lists the affected advisories. */
  report?: string,
  /** `undecided` counts the package's own undecided advisories. */
  counted = false,
): string {
  let selected: string;
  const status = vulns?.assessmentStatus;
  if (!vulns) selected = "Not available";
  else if (vulns.total > 0)
    selected = `${vulns.total} ${vulns.total === 1 ? "affects" : "affect"} this version${severitySplit(vulns.affectedSeveritySummary, vulns.affectedMalwareCount)}`;
  else if (status === "UNSUPPORTED")
    selected = "Advisory checks are not supported for this registry";
  else if (status === "NOT_ASSESSED") selected = "This version was not checked";
  else if (
    status !== undefined &&
    status !== "NON_AFFECTING" &&
    status !== "AFFECTED" &&
    status !== "UNKNOWN"
  )
    selected = status;
  else if (
    vulns.assessmentComplete === false ||
    status === "UNKNOWN" ||
    (vulns.unknownVulnerabilityCount ?? 0) > 0
  )
    selected = "None confirmed to affect this version";
  else selected = "None known to affect this version";
  // A check of the whole release can still raise the count.
  const checking = vulns?.coverageGaps?.some(
    (gap) =>
      isReportWideGap(gap) && coverageProgress(gap.progress) === "CONTINUING",
  );
  const lines = [
    checking ? `${selected}; GitHits is still checking` : selected,
    ...(vulns?.total && report ? [findingsRow(report)] : []),
    ...undecided,
  ];
  const unknown = vulns?.unknownVulnerabilityCount ?? 0;
  if (unknown > 0 && !counted)
    lines.push(
      `${unknown} ${unknown === 1 ? "advisory could" : "advisories could"} not be evaluated for this version.`,
    );
  if (history) {
    const noun = history.total === 1 ? "advisory" : "advisories";
    lines.push(
      history.total === 0
        ? "All versions: no known advisories for the package itself"
        : `All versions: ${history.total} known ${noun} for the package itself`,
    );
  } else lines.push("All versions: not available");
  return lines.join("\n");
}

/** Keep publisher statements, archive members and checkout diagnostics independent. */
function formatLicenseEvidence(
  info: NonNullable<LeanPackageSummary["licenseInfo"]>,
  width: number,
  surface: "cli" | "mcp",
): string {
  const lines = ["License evidence"];
  const add = (value: string): void => {
    lines.push(
      ...wrapTerminalProse(`  ${sanitizeTerminalText(value)}`, width, "    "),
    );
  };
  add(`Identified expression: ${info.identifiedExpression ?? "unresolved"}`);
  if (info.kind)
    add(
      `Source: ${[info.kind, info.scope, info.status].filter(Boolean).join(" / ")}`,
    );
  for (const { observation } of info.publisherEvidence?.observations ?? []) {
    for (const value of observation.statements) {
      // Publisher metadata sometimes contains the complete license text.
      const chars = Array.from(value);
      const json = surface === "cli" ? "--json" : 'format="json"';
      const statement =
        chars.length > 200 && !/^https?:\/\//i.test(value.trim())
          ? `${chars.slice(0, 160).join("").trimEnd()}... (${chars.length} characters, full statement in ${json})`
          : value;
      add(
        `Publisher ${observation.field} (${observation.scope}): ${statement}`,
      );
    }
  }
  for (const archive of info.publishedArtifacts ?? []) {
    add(`Published archive: ${archive.archiveUrl}`);
    for (const { retrieval, originalAvailable } of archive.files) {
      // A raw member identifier may contain significant whitespace.
      const member =
        retrieval.path === null
          ? "path unavailable"
          : JSON.stringify(retrieval.path);
      lines.push(
        `  Member: ${sanitizeTerminalText(member)} (original ${originalAvailable ? "available" : "unavailable"})`,
      );
      add(
        `Archive SHA-256: ${retrieval.archiveSha256} (reader revision ${retrieval.readerRevision})`,
      );
    }
  }
  const repo = info.repositoryEvidence;
  if (repo) {
    add(
      `Repository (${repo.status}): ${repo.repositoryUrl} at ${repo.commitSha}`,
    );
    for (const { path } of repo.fileSelection?.blockers ?? [])
      lines.push(
        `  Blocking path: ${sanitizeTerminalText(JSON.stringify(path))}`,
      );
    for (const {
      readTarget: { target, path },
    } of repo.files) {
      if (path !== null)
        lines.push(
          `  ${sanitizeTerminalText(renderReadTarget({ target, path }, surface))}`,
        );
    }
  }
  const attempt = info.repositoryInspectionAttempt;
  if (attempt)
    add(`Recorded checkout: ${[attempt.state, ...attempt.cause].join(" / ")}`);
  for (const limit of info.limitations ?? [])
    add(`${limit.source}: ${limit.message}`);
  return lines.join("\n");
}

function buildVerboseSections(
  lean: LeanPackageSummary,
  useColors: boolean,
  width: number,
): string {
  const blocks: string[] = [];

  if (lean.github) {
    const github = formatVerboseGithub(lean.github, useColors, width);
    if (github) blocks.push(github);
  }

  if (lean.advisoryHistory?.recent?.length) {
    blocks.push(
      formatVerboseAdvisories(
        lean.advisoryHistory.recent,
        lean.advisoryHistory.total,
        useColors,
        width,
      ),
    );
  }

  if (lean.recentChanges && lean.recentChanges.length > 0) {
    blocks.push(formatVerboseChanges(lean.recentChanges, useColors, width));
  }
  if (lean.selectedChangelog) {
    const heading = "Selected-release changelog";
    blocks.push(
      lean.selectedChangelog.hasChangelog
        ? formatVerboseChanges(
            [lean.selectedChangelog.entry],
            useColors,
            width,
            heading,
          )
        : `${highlight(heading, useColors)}\n  No notes for this release.`,
    );
  }

  return blocks.join("\n\n");
}

/** `value` wrapped beside `lead`, whose spacing stays as given. */
function hangingLines(lead: string, value: string, width: number): string[] {
  return wrapText(value.trim(), Math.max(1, width - lead.length))
    .split("\n")
    .map((line, index) => (index ? " ".repeat(lead.length) : lead) + line);
}

function formatVerboseGithub(
  github: LeanGithub,
  useColors: boolean,
  width: number,
): string | undefined {
  const fields: LabelledField[] = [];
  if (github.language)
    fields.push({
      label: "Language",
      value: sanitizeTerminalText(github.language),
    });
  if (github.lastPushedAt) {
    fields.push({ label: "Last pushed", value: github.lastPushedAt });
  }
  if (github.topics && github.topics.length > 0) {
    fields.push({
      label: "Topics",
      value: sanitizeTerminalText(github.topics.join(", ")),
    });
  }
  const labelWidth = Math.max(10, ...fields.map((field) => field.label.length));
  return fields.length > 0
    ? [
        highlight("GitHub", useColors),
        ...fields.flatMap((field) =>
          hangingLines(
            `  ${field.label.padEnd(labelWidth)}  `,
            field.value,
            width,
          ),
        ),
      ].join("\n")
    : undefined;
}

function formatVerboseAdvisories(
  advisories: LeanVulnerability[],
  total: number,
  useColors: boolean,
  width: number,
): string {
  const labelWidth = Math.max(
    ...advisories.map((a) => (a.severityLabel ?? "").length),
  );
  const lines = [
    highlight(
      advisories.length < total
        ? `Recent advisories for the package itself (${advisories.length} of ${total}, all versions)`
        : "Advisories for the package itself (all versions)",
      useColors,
    ),
  ];
  for (const advisory of advisories) {
    const parts: string[] = [];
    const label = (advisory.severityLabel ?? "").padEnd(labelWidth);
    if (label.trim().length > 0) parts.push(label);
    if (advisory.id) parts.push(sanitizeTerminalText(advisory.id));
    if (advisory.publishedAt) parts.push(advisory.publishedAt);
    lines.push(`  ${parts.join("  ")}`);
    // Titles take their own row, as in the vulnerability report.
    if (advisory.summary)
      lines.push(...hangingLines("    ", advisory.summary, width));
  }
  return lines.join("\n");
}

function formatVerboseChanges(
  entries: LeanRecentChange[],
  useColors: boolean,
  width: number,
  heading = "Recent changes",
): string {
  const lines = [highlight(heading, useColors)];
  for (const entry of entries) {
    const parts: string[] = [sanitizeTerminalText(entry.version)];
    if (entry.date) parts.push(entry.date);
    const head = `  ${parts.join("  ")}`;
    lines.push(
      ...(entry.summary
        ? hangingLines(`${head}  `, entry.summary, width)
        : [head]),
    );
  }
  return lines.join("\n");
}

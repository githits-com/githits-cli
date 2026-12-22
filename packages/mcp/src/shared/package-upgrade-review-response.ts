import type {
  AdvisoryContainedChanges,
  AdvisoryPublication,
  PackageUpgradeReviewResponse as BackendPackageUpgradeReviewResponse,
  ChangelogStatement,
  PackageIntelligenceService,
  PackageUpgradeBundledComponent,
  PackageUpgradeChangelogRiskCoverage,
  PackageUpgradeReviewParams,
  PackageUpgradeSummaryResponse,
  PackageUpgradeUnknownEvidence,
} from "@githits/core-internal";
import {
  AdvisoryPublicationLinks,
  isPublicationUrl,
} from "./advisory-publication-links.js";
import {
  buildChangelogAnalysisNotices,
  buildChangelogRetry,
  type ChangelogAnalysisNotice,
  formatChangelogAnalysisNotice,
  formatChangelogRetry,
  INCOMPLETE_CHANGELOG_ANALYSIS,
  safeRiskText,
  UPSTREAM_NOTES_UNAVAILABLE,
} from "./changelog-risk-presentation.js";
import { colorize, colors, highlight } from "./colors.js";
import {
  compactContainedChanges,
  type LinkedAssessment,
  linkedChangeDetailLines,
  linkedChangeRows,
  linkedRelease,
  normaliseContainedChanges,
  type ProjectedContainedChanges,
} from "./contained-changes.js";
import {
  formatChangelogGeneration,
  formatChangelogVersionStatements,
  type LeanChangelogStatements,
  normaliseChangelogStatements,
} from "./package-changelog-response.js";
import {
  buildLifecyclePayload,
  formatCompactLifecycle,
  formatLifecycle,
  formatUpgradeSupport,
  type LeanPackageLifecycle,
} from "./package-lifecycle-response.js";
import type {
  PackageUpgradeReviewOptions,
  PackageUpgradeReviewRequestBuildResult,
  UpgradeChangelogSelection,
  UpgradeReviewPackageRequest,
} from "./package-upgrade-review-request.js";
import {
  SEVERITY_LABEL_TO_CVSS,
  type SeverityLabel,
} from "./package-vulnerabilities-request.js";
import { isPlaceholderSummary } from "./package-vulnerabilities-response.js";
import { serviceRequestArgs } from "./service-request-args.js";
import { quoteCliArg } from "./shell-quote.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";
import { terminalWidth } from "./terminal-width.js";
import {
  assessmentExplanations,
  formatAssessmentUncertainty,
  isAssessmentStatusImplied,
  noDependencyMatch,
  noSeverityMatch,
  reviewedFixNotice,
  severityFilterHint,
} from "./vulnerability-assessment.js";

export type VersionDelta =
  | "patch"
  | "minor"
  | "major"
  | "prerelease"
  | "downgrade"
  | "same"
  | "unknown";

export interface UpgradeAdvisorySummary {
  currentContainedChanges?: AdvisoryContainedChanges | null;
  targetContainedChanges?: AdvisoryContainedChanges | null;
  advisoryPublications?: AdvisoryPublication[];
  assessmentStatus?: string;
  assessmentReasons?: string[];
  id?: string;
  aliases?: string[];
  summary?: string;
  severity?: number;
  severityLabel?: string;
  fixedIn?: string[];
  isMalicious?: boolean;
}

export interface VersionVulnerabilitySummary {
  unknownVulnerabilityCount?: number;
  assessmentStatus?: string;
  version: string;
  publishedAt?: string;
  deprecated?: boolean;
  deprecationReason?: string;
  affectedCount: number;
  nonAffectingCount: number;
  allCount: number;
  advisories: UpgradeAdvisorySummary[];
}

export interface UpgradeSecurity {
  bundledComponents?: PackageUpgradeBundledComponent[];
  current?: VersionVulnerabilitySummary;
  target?: VersionVulnerabilitySummary;
  added: UpgradeAdvisorySummary[];
  removed: UpgradeAdvisorySummary[];
  notAddressed: UpgradeAdvisorySummary[];
  fixed: UpgradeAdvisorySummary[];
  introduced: UpgradeAdvisorySummary[];
  unchanged: UpgradeAdvisorySummary[];
  transitive?: UpgradeTransitiveSecurity;
}

export interface UpgradeTransitiveSecurity {
  currentAffected: number;
  targetAffected: number;
  introducedPackages: string[];
  fixedPackages: string[];
  introducedPackageDetails: UpgradeTransitiveVulnerablePackage[];
  introducedPackageDetailsTotalCount: number;
  introducedPackageDetailsTruncated: boolean;
  fixedPackageDetails: UpgradeTransitiveVulnerablePackage[];
  fixedPackageDetailsTotalCount: number;
  fixedPackageDetailsTruncated: boolean;
  stillAffectedPackageDetails: UpgradeTransitiveVulnerablePackage[];
  stillAffectedPackageDetailsTotalCount: number;
  stillAffectedPackageDetailsTruncated: boolean;
}

export interface UpgradeTransitiveVulnerablePackage {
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

export interface UpgradeChangelogEntry {
  detailSource?: string;
  version: string | null;
  publishedAt?: string;
  htmlUrl?: string;
  body?: string;
  bodyPreview?: string;
  headline?: string;
}

export interface UpgradeChangelog {
  analysis?: ChangelogAnalysisNotice[];
  statements?: LeanChangelogStatements & {
    selection: UpgradeChangelogSelection;
  };
  riskCoverage: PackageUpgradeChangelogRiskCoverage;
  source?: string;
  fallback?: "package_versions";
  entries?: UpgradeChangelogEntry[];
  sampledEntries?: UpgradeChangelogEntry[];
  totalEntries: number;
  totalEntriesWithBodies: number;
  truncated: boolean;
  hasReleaseNoteBodies: boolean;
}

export interface UpgradeDependencyIssues {
  currentTotal: number;
  targetTotal: number;
  introducedDeprecated: string[];
  introducedDuplicates: string[];
  introducedConflicts: string[];
  introducedOutdated: string[];
}

export interface UpgradeDependencyChangeItem {
  name: string;
  registry?: string;
  version?: string;
  fromVersions?: string[];
  toVersions?: string[];
  constraint?: string;
  type?: string;
}

export interface UpgradeDependencyChangeGroup {
  added: UpgradeDependencyChangeItem[];
  removed: UpgradeDependencyChangeItem[];
  changed: UpgradeDependencyChangeItem[];
}

export interface UpgradeDependencyChanges {
  direct: UpgradeDependencyChangeGroup;
  transitive: UpgradeDependencyChangeGroup;
}

export interface UpgradeCompatibility {
  peerDependencyChanges: string[];
  notes: string[];
}

export interface UpgradeReview {
  lifecycle?: { current?: LeanPackageLifecycle; target?: LeanPackageLifecycle };
  registry: string;
  name: string;
  currentVersion: string;
  targetVersion: string;
  latestVersion?: string;
  versionDelta: VersionDelta;
  migrationGuides?: BackendPackageUpgradeReviewResponse["reviews"][number]["migrationGuides"];
  security: UpgradeSecurity;
  changelog: UpgradeChangelog;
  compatibility?: UpgradeCompatibility;
  dependencyChanges?: UpgradeDependencyChanges;
  dependencyIssues?: UpgradeDependencyIssues;
  unknowns: string[];
  unknownDetails?: PackageUpgradeUnknownEvidence[];
}

export interface UpgradeReviewResponse {
  filter?: {
    changes?: "actionable" | "important" | "all";
    minSeverity?: SeverityLabel;
  };
  summary: {
    total: number;
    withUnknowns: number;
    withAddedAdvisories: number;
    withDirectDependencyChanges: number;
    withTransitiveVulnerabilityAdditions: number;
  };
  reviews: UpgradeReview[];
}

export interface FormatPackageUpgradeReviewTerminalOptions {
  surface?: "cli" | "mcp";
  minSeverity?: SeverityLabel;
  verbose?: boolean;
  useColors?: boolean;
  terminalWidth?: number;
}

/** Both hosts choose evidence depth before choosing serialization. */
export async function renderUpgradeReview(
  service: PackageIntelligenceService,
  request: PackageUpgradeReviewRequestBuildResult,
  output: FormatPackageUpgradeReviewTerminalOptions & { json: boolean },
  signal?: AbortSignal,
): Promise<string> {
  const { packages, options } = request;
  const minSeverity =
    options.minSeverity === undefined ? undefined : options.minSeverityLabel;
  if (options.verbose) {
    const result = await buildPackageUpgradeReview(
      service,
      packages,
      options,
      signal,
    );
    return output.json
      ? JSON.stringify(result)
      : formatPackageUpgradeReviewTerminal(result, {
          ...output,
          verbose: true,
        }).trimEnd();
  }
  const params = upgradeParams(packages, options);
  const args = serviceRequestArgs(signal);
  const response: PackageUpgradeSummaryResponse = service.packageUpgradeSummary
    ? await service.packageUpgradeSummary(
        { ...params, includeTargetReasons: !output.json },
        ...args,
      )
    : await service.packageUpgradeReview(
        {
          ...params,
          changelogView: "text",
          ...(output.json && { containedChangesView: "compact-json" }),
        },
        ...args,
      );
  const reviews = response.reviews.map((row) =>
    summarizeReview(
      row,
      options.changesSelection,
      packages.length === 1,
      !output.json,
    ),
  );
  if (minSeverity) omitFilteredNegatives(reviews);
  if (output.json)
    return JSON.stringify({
      view: "summary",
      summary: response.summary,
      filter: options.explicitChanges
        ? { changes: options.explicitChanges }
        : undefined,
      checks: {
        transitiveSecurity: options.includeTransitiveSecurity,
        dependencyIssues: options.includeDependencyIssues,
        minSeverity: options.minSeverityLabel ?? "low",
      },
      reviews,
    });
  return compactText(reviews, { ...output, minSeverity });
}

type WireReview = PackageUpgradeSummaryResponse["reviews"][number];

interface SideObservation {
  id?: string;
  aliases?: string[];
  containedChanges: ProjectedContainedChanges;
  /** Text only: the advisory is not confirmed on this side. */
  open?: true;
}

type DeltaSecurity = Pick<
  WireReview["security"],
  "added" | "removed" | "notAddressed"
> & {
  target?: { advisories: { id?: string; assessmentStatus?: string }[] };
};

/**
 * Delta rows affect the side they bind evidence to, except a retained
 * advisory the target list does not confirm.
 */
function sideAssessment(
  security: DeltaSecurity,
  side: "current" | "target",
  id: string | undefined,
): LinkedAssessment {
  if (side === "current" || security.added.some((row) => row.id === id))
    return "affected";
  const confirmed = security.target?.advisories.find((row) => row.id === id);
  return confirmed &&
    (!confirmed.assessmentStatus || confirmed.assessmentStatus === "AFFECTED")
    ? "affected"
    : "open";
}

/** Use the delta rows so evidence stays bound to its side on shared advisories. */
function sideObservations(
  security: DeltaSecurity,
  side: "current" | "target",
  text = true,
): SideObservation[] {
  const rows =
    side === "current"
      ? [...security.removed, ...security.notAddressed]
      : [...security.added, ...security.notAddressed];
  return rows.flatMap(
    (
      row: Pick<
        UpgradeAdvisorySummary,
        "id" | "aliases" | "currentContainedChanges" | "targetContainedChanges"
      >,
    ) => {
      const changes =
        side === "current"
          ? row.currentContainedChanges
          : row.targetContainedChanges;
      const containedChanges = text
        ? normaliseContainedChanges(changes)
        : compactContainedChanges(changes, row);
      return containedChanges
        ? [
            {
              id: row.id,
              aliases: text ? row.aliases : undefined,
              containedChanges,
              ...(text &&
                sideAssessment(security, side, row.id) === "open" && {
                  open: true as const,
                }),
            },
          ]
        : [];
    },
  );
}

/** Group by explanation, preserving distinct source reasons in JSON. */
function summaryNotices(
  notices: ChangelogAnalysisNotice[] | undefined,
  target: string,
  preserveReasons: boolean,
) {
  if (!notices?.length) return undefined;
  const groups = new Map<
    string,
    ChangelogAnalysisNotice & { count: number; lastVersion: string }
  >();
  for (const notice of notices) {
    const key = JSON.stringify([
      notice.kind,
      notice.message,
      preserveReasons ? notice.reason : undefined,
    ]);
    const group = groups.get(key);
    if (!group)
      groups.set(key, { ...notice, count: 1, lastVersion: notice.version });
    else {
      group.count++;
      group.lastVersion = notice.version;
      if (notice.version === target && notice.retry) group.retry = notice.retry;
    }
  }
  return [...groups.values()];
}

/** Bound only the two compact examples. Verbose retains the full advisory. */
function compactAdvisorySummary(summary?: string): string | undefined {
  const title = safeRiskText(summary ?? "");
  if (!title || isPlaceholderSummary(title)) return undefined;
  const chars = Array.from(title);
  return chars.length > 140
    ? chars.slice(0, 137).join("").trimEnd() + "..."
    : title;
}

function summarizeReview(
  row: WireReview & { unknowns?: string[] },
  selection: UpgradeChangelogSelection,
  single: boolean,
  text: boolean,
) {
  const {
    security: s,
    changelog: c,
    compatibility: compat,
    registry,
    name,
    currentVersion,
    targetVersion,
    latestVersion,
    versionDelta,
    migrationGuides,
    unknownDetails,
  } = row;
  const lifecycle = projectLifecycle(row.lifecycle, false).lifecycle;
  const incomplete = (section: string): true | undefined =>
    incompleteCoverage(unknownDetails, section);
  const targetObservations = sideObservations(s, "target", text);
  const assessment = (side: "current" | "target") => {
    const v = s[side];
    if (!v) return undefined;
    const {
      affectedCount,
      unknownVulnerabilityCount,
      assessmentStatus,
      allCount,
    } = v;
    const legacy = v.deprecated && !hasRegistryNotice({ lifecycle }, side);
    const advisories =
      side === "target" ? targetObservations : sideObservations(s, side, text);
    return {
      affectedCount,
      coverageIncomplete: incomplete(
        side === "current"
          ? "CURRENT_VULNERABILITIES"
          : "TARGET_VULNERABILITIES",
      ),
      unknownVulnerabilityCount,
      assessmentStatus,
      allCount,
      advisories: advisories.length ? advisories : undefined,
      ...(legacy
        ? { deprecated: true, deprecationReason: v.deprecationReason }
        : {}),
    };
  };
  const targets = s.target?.advisories;
  const examples = targets
    ?.slice()
    .sort(compareAdvisories)
    .slice(0, 2)
    .map(
      ({
        id,
        summary,
        severity,
        severityLabel,
        isMalicious,
        fixedIn,
        assessmentReasons,
        advisoryPublications,
      }) => {
        const original = advisoryPublications?.find(
          (p) => p.advisoryId === id && isPublicationUrl(p.url),
        );
        return {
          id,
          summary: compactAdvisorySummary(summary),
          notice: text
            ? reviewedFixNotice(assessmentReasons ?? undefined)
            : undefined,
          severity,
          severityLabel: lowerEnum(severityLabel),
          isMalicious,
          fixedIn: fixedIn?.length ? fixedIn : undefined,
          url: original?.url,
          originalId: original?.originalId,
          sourcePublisher: original?.sourcePublisher,
        };
      },
    );
  const t = s.transitive;
  const d = row.dependencyChanges?.direct;
  const e = c.statements;
  const matches = e?.items?.filter(
    (i) => selection !== "focused" || i.classification?.tier !== "NO_IMPACT",
  );
  const matchingCount = matches?.length ?? e?.matchingCount;
  const priority = (i: ChangelogStatement): number =>
    i.classification?.tier === "MUST_ACT"
      ? Number(i.classification.ambiguous)
      : 2;
  const preview = single
    ? matches
        ?.slice()
        .sort((a, b) => priority(a) - priority(b))
        .slice(0, 2)
    : undefined;
  const changeExamples =
    preview &&
    matches
      ?.filter((i) => preview.includes(i))
      .map(
        ({
          version,
          heading,
          source,
          url,
          text,
          textTruncated,
          context,
          classification,
        }) => {
          const entry = c.entries?.find((entry) => entry.version === version);
          return {
            version,
            publishedAt: entry?.publishedAt,
            heading,
            source: lowerEnum(source),
            url: url ?? entry?.htmlUrl,
            text,
            textTruncated,
            context: context && {
              heading: context.heading,
              text: context.text,
              textTruncated: context.textTruncated,
            },
            classification: classification && {
              tier: lowerEnum(classification.tier),
              ambiguous: classification.ambiguous,
              kind: lowerEnum(classification.kind ?? undefined),
            },
          };
        },
      );
  const peers = compat?.peerDependencyChanges;
  const issues = row.dependencyIssues;
  const registryName = registry.toLowerCase();
  return {
    registry: registryName,
    name,
    currentVersion,
    targetVersion,
    latestVersion,
    versionDelta: versionDelta.toLowerCase(),
    lifecycle,
    migrationGuides: migrationGuides?.length ? migrationGuides : undefined,
    security: {
      current: assessment("current"),
      target: assessment("target"),
      addedCount: s.added.length,
      fixedCount: s.removed.length,
      bundledComponents: s.bundledComponents,
      notAddressedCount: s.notAddressed.length,
      targetExamples: examples?.length ? examples : undefined,
      targetExamplesOmitted: targets
        ? targets.length - (examples?.length ?? 0)
        : undefined,
      transitive: t && {
        coverageIncomplete: incomplete("TRANSITIVE_SECURITY"),
        currentAffected: t.currentAffected,
        targetAffected: t.targetAffected,
        introducedCount: t.introducedPackageDetails.totalCount,
        fixedCount: t.fixedPackageDetails.totalCount,
        stillAffectedCount: t.stillAffectedPackageDetails.totalCount,
        introducedTruncated: t.introducedPackageDetails.truncated,
        fixedTruncated: t.fixedPackageDetails.truncated,
        stillAffectedTruncated: t.stillAffectedPackageDetails.truncated,
      },
    },
    changelog: {
      riskCoverage: c.riskCoverage,
      fallback: lowerEnum(c.fallback),
      analysis:
        e &&
        summaryNotices(
          buildChangelogAnalysisNotices(e.coverage, `${registryName}:${name}`),
          targetVersion,
          !text,
        ),
      statements: e && {
        selection,
        totalCount: e.totalCount,
        matchingCount,
        changeExamples,
        omittedCount:
          changeExamples && matchingCount !== undefined
            ? matchingCount - changeExamples.length
            : undefined,
      },
    },
    compatibility: compat && {
      peerChangeCount: peers?.length,
      peerDependencyChanges: peers?.slice(0, 10),
      omittedCount: Math.max(0, compat.peerDependencyChanges.length - 10),
      noteCount: compat.notes.length,
    },
    dependencyChanges: d && {
      direct: {
        addedCount: d.added.length,
        removedCount: d.removed.length,
        changedCount: d.changed.length,
      },
    },
    dependencyIssues: issues && {
      currentTotal: issues.currentTotal,
      targetTotal: issues.targetTotal,
      introducedDeprecated: issues.introducedDeprecated.length,
      introducedDuplicates: issues.introducedDuplicates.length,
      introducedConflicts: issues.introducedConflicts.length,
      introducedOutdated: issues.introducedOutdated.length,
    },
    unknownDetails: unknownDetails?.length ? unknownDetails : undefined,
    unknowns:
      !unknownDetails?.length && row.unknowns?.length
        ? row.unknowns
        : undefined,
    [sameNotices]: sameRegistryFacts(row.lifecycle),
  };
}

const sameNotices = Symbol("identical registry notices");
function sameRegistryFacts(pair: WireReview["lifecycle"]): boolean {
  const facts = (
    side: NonNullable<WireReview["lifecycle"]>["current"],
  ): string =>
    JSON.stringify([
      side?.findings,
      side?.retainedWarnings,
      side?.contentSafety,
    ]);
  return facts(pair?.current) === facts(pair?.target);
}
function compareAdvisories(
  a: UpgradeAdvisorySummary,
  b: UpgradeAdvisorySummary,
): number {
  return (
    Number(b.isMalicious === true) - Number(a.isMalicious === true) ||
    advisorySortScore(b) - advisorySortScore(a)
  );
}

function incompleteCoverage(
  unknownDetails: PackageUpgradeUnknownEvidence[] | undefined,
  section: string,
): true | undefined {
  return (
    unknownDetails?.some(
      (u) =>
        u.section === section &&
        (section === "TRANSITIVE_SECURITY"
          ? u.code === "transitive_vulnerability_checks_incomplete" ||
            u.code === "transitive_dependencies_unresolved"
          : u.code === "vulnerability_checks_incomplete"),
    ) || undefined
  );
}

function coverageGapText(detail: PackageUpgradeUnknownEvidence): string {
  const section = detail.section.toLowerCase().replaceAll("_", " ");
  return safeRiskText(`${section}: ${detail.message}`);
}

interface FilteredSecurity {
  current?: {
    affectedCount: number;
    allCount: number;
    assessmentStatus?: string;
  };
  target?: {
    affectedCount: number;
    allCount: number;
    assessmentStatus?: string;
  };
  transitive?: { currentAffected: number; targetAffected: number };
}

// A negative from a filtered report is not a verdict on the whole release.
function omitFilteredNegatives(
  reviews: { security: FilteredSecurity }[],
): void {
  for (const { security } of reviews)
    for (const side of [security.current, security.target])
      if (
        side?.affectedCount === 0 &&
        side.assessmentStatus === "NON_AFFECTING"
      )
        delete side.assessmentStatus;
}

function appendSeverityFilter(
  lines: string[],
  review: {
    security: FilteredSecurity;
    unknownDetails?: PackageUpgradeUnknownEvidence[];
  },
  options: FormatPackageUpgradeReviewTerminalOptions,
): void {
  if (!options.minSeverity) return;
  const width = normaliseTerminalWidth(options.terminalWidth);
  const write = (value: string): void =>
    appendWrappedText(lines, "  ", value, width, "    ");
  write(`Filter  severity >= ${options.minSeverity}`);
  const { current, target, transitive } = review.security;
  const empty = (side: FilteredSecurity["current"]): string | undefined =>
    side?.affectedCount === 0 &&
    side.assessmentStatus !== "NOT_ASSESSED" &&
    side.assessmentStatus !== "UNSUPPORTED"
      ? noSeverityMatch(side.assessmentStatus === "AFFECTED", side.allCount > 0)
      : undefined;
  const before = empty(current);
  const after = empty(target);
  if (before && before === after && current?.assessmentStatus !== "AFFECTED")
    write(before);
  else {
    if (before) write(`Current: ${before}`);
    if (after) write(`Target: ${after}`);
  }
  const currentEmpty = transitive?.currentAffected === 0;
  const targetEmpty = transitive?.targetAffected === 0;
  if (currentEmpty || targetEmpty)
    write(
      (currentEmpty && targetEmpty
        ? ""
        : currentEmpty
          ? "Current: "
          : "Target: ") +
        (incompleteCoverage(review.unknownDetails, "TRANSITIVE_SECURITY")
          ? "Dependency check incomplete. No confirmed dependency finding matches the severity filter."
          : noDependencyMatch),
    );
  if (before || after || currentEmpty || targetEmpty)
    write(
      severityFilterHint(
        options.surface === "mcp" ? "min_severity" : "--min-severity",
      ),
    );
}

function compactText(
  reviews: ReturnType<typeof summarizeReview>[],
  options: FormatPackageUpgradeReviewTerminalOptions,
): string {
  const width = normaliseTerminalWidth(options.terminalWidth);
  const lines: string[] = [];
  const links = new AdvisoryPublicationLinks();
  const line = (value: string, indent: string = ""): void =>
    appendWrappedText(lines, indent, safeRiskText(value), width, indent + "  ");
  const ordered = reviews
    .map((r, i) => ({ r, i }))
    .sort(
      (a, b) =>
        b.r.changelog.riskCoverage.itemsMustActConfident -
        a.r.changelog.riskCoverage.itemsMustActConfident,
    );
  for (const { r, i } of ordered) {
    if (lines.length) lines.push("");
    const {
      security: s,
      changelog: c,
      dependencyIssues: issues,
      compatibility: compat,
    } = r;
    const id = `${r.registry}:${r.name}`;
    line(
      `${reviews.length > 1 ? `#${i + 1} ` : ""}${id} ${r.currentVersion} -> ${r.targetVersion} (${r.versionDelta})`,
    );
    appendSeverityFilter(lines, r, options);
    appendWrappedText(
      lines,
      "  Direct: ",
      advisoryCounts(
        `${s.current?.affectedCount ?? "unknown"} -> ${s.target?.affectedCount ?? "unknown"} ${options.minSeverity ? "matching findings" : "affected"}`,
        s.fixedCount,
        s.addedCount,
        s.notAddressedCount,
      ),
      width,
    );
    appendBundledComponents(lines, s.bundledComponents, width);
    for (const [side, label] of [
      ["current", "Current"],
      ["target", "Target"],
    ] as const) {
      const v = s[side];
      if (!v) continue;
      const target = `${id}@${side === "current" ? r.currentVersion : r.targetVersion}`;
      if (v.coverageIncomplete) line(`${label} coverage incomplete`, "  ");
      const uncertain = formatAssessmentUncertainty(
        v.assessmentStatus,
        v.affectedCount > 0 ||
          (!!options.minSeverity && v.assessmentStatus === "AFFECTED"),
      );
      const explanation = v.unknownVulnerabilityCount
        ? `${unevaluableAdvisoryCount(v.unknownVulnerabilityCount, v.allCount)}.`
        : uncertain;
      if (explanation)
        line(
          v.coverageIncomplete ? explanation : `${label}: ${explanation}`,
          v.coverageIncomplete ? "    " : "  ",
        );
      if (v.unknownVulnerabilityCount)
        lines.push(
          `    Try: ${vulnerabilityFollowUp(target, options.surface, true)}`,
        );
      if (v.deprecated)
        line(
          `${label} deprecated${v.deprecationReason ? `: ${v.deprecationReason}` : ""}`,
          "  ",
        );
    }
    const observations = {
      current: s.current?.advisories ?? [],
      target: s.target?.advisories ?? [],
    };
    if (s.targetExamples?.length) {
      lines.push("  Open on target:");
      for (const a of s.targetExamples) {
        const publication =
          a.id && a.url && a.sourcePublisher && a.originalId
            ? [
                {
                  advisoryId: a.id,
                  originalId: a.originalId,
                  sourcePublisher: a.sourcePublisher,
                  url: a.url,
                },
              ]
            : undefined;
        line(
          formatAdvisoryPrefix(a) +
            links.references(a.id, publication) +
            (a.fixedIn ? ` fixed in ${a.fixedIn.join(", ")}` : ""),
          "    ",
        );
        if (a.summary) line(a.summary, "      ");
        if (a.notice) line(a.notice, "      ");
      }
      if (s.targetExamplesOmitted)
        line(`+${s.targetExamplesOmitted} more confirmed`, "    ");
    }
    appendOpenLinkedChanges(
      lines,
      observations,
      linkedReleases(r),
      options.surface ?? "cli",
      width,
    );
    const t = s.transitive;
    if (t)
      appendWrappedText(
        lines,
        "  Transitive: ",
        [
          t.coverageIncomplete && "incomplete",
          `${t.currentAffected} -> ${t.targetAffected} ${options.minSeverity ? "packages with matches" : "confirmed affected packages"}`,
          t.fixedCount && `${t.fixedCount} fixed`,
          t.introducedCount && `${t.introducedCount} added`,
          t.stillAffectedCount &&
            `${t.stillAffectedCount} ${options.minSeverity ? "remaining matches" : "still affected"}`,
        ]
          .filter(Boolean)
          .join(" | "),
        width,
        "             ",
      );
    else lines.push("  Transitive: not checked");
    appendSection(
      lines,
      formatReviewLifecycle(r, width, options, false, r[sameNotices]),
    );
    if (r.unknownDetails?.length || r.unknowns?.length)
      lines.push("", "Coverage gaps");
    for (const detail of r.unknownDetails ?? [])
      line(coverageGapText(detail), "  ");
    for (const message of r.unknowns ?? []) line(message, "  ");
    lines.push(...formatMigrationGuides(r, options, ""));
    for (const peer of compat?.peerDependencyChanges ?? [])
      line(`Peer: ${peer}`);
    if (compat?.omittedCount) line(`+${compat.omittedCount} peer changes`);
    const d = r.dependencyChanges?.direct;
    if (d && (d.addedCount || d.removedCount || d.changedCount))
      line(
        `Direct dependencies: ${d.addedCount} added, ${d.removedCount} removed, ${d.changedCount} changed`,
      );
    if (issues)
      line(
        `Dependency issues: ${issues.currentTotal} -> ${issues.targetTotal} | introduced: ${issues.introducedDeprecated} deprecated, ${issues.introducedDuplicates} duplicates, ${issues.introducedConflicts} conflicts, ${issues.introducedOutdated} outdated`,
      );
    const e = c.statements;
    if (
      e &&
      c.riskCoverage.versionsClassified +
        c.riskCoverage.versionsNotAssessed +
        c.riskCoverage.versionsWithoutNotes +
        c.riskCoverage.versionsUnparseable ===
        0
    )
      line("No release coverage available.");
    if (e)
      line(
        `Changes: ${e.matchingCount} of ${e.totalCount} match ${e.selection}`,
      );
    appendWrappedText(
      lines,
      "  ",
      `${formatRiskTierCount(c, "must_act", "require action")} | ${formatRiskTierCount(c, "should_know", "should know")}${c.riskCoverage.itemsUnclassified ? ` | ${c.riskCoverage.itemsUnclassified} too long to classify` : ""}`,
      width,
    );
    appendWrappedText(
      lines,
      "  ",
      `Releases: ${riskCoverageText(c, true)} | ${c.riskCoverage.unitsNoImpact} ${c.riskCoverage.unitsNoImpact === 1 ? "statement" : "statements"} labeled no impact`,
      width,
      "    ",
    );
    if (c.fallback === "package_versions")
      line("Using package-version metadata for the release list.");
    for (const notice of c.analysis ?? []) {
      const [message, retry] = formatChangelogAnalysisNotice(
        notice,
        options.surface,
      );
      const label =
        notice.count > 1
          ? `${notice.count} releases (${notice.version} ... ${notice.lastVersion}):`
          : notice.version;
      line(`${label} ${message}`);
      if (retry) lines.push(`  ${retry}`);
    }
    let lastUrl: string | undefined;
    for (const item of e?.changeExamples ?? []) {
      const label = item.classification;
      const shortened =
        label?.tier !== "must_act" && Array.from(item.text).length > 240;
      const quote = shortened
        ? Array.from(item.text).slice(0, 240).join("")
        : item.text;
      line(
        `${item.version}${item.source === "generated" ? " (generated from commits)" : ""} [${label?.tier === "must_act" ? "action" : label?.tier === "should_know" ? "review" : label?.tier === "no_impact" ? "no impact" : (label?.tier ?? "unclassified")}${label?.ambiguous ? ", uncertain" : ""}] ${[item.heading, item.context?.heading === item.heading ? undefined : item.context?.heading, item.context?.text, quote].filter(Boolean).join(" ")}${item.textTruncated || shortened ? "..." : ""}`,
      );
      if (shortened) line("Excerpt. Use verbose for the full bounded quote.");
      if (item.textTruncated || item.context?.textTruncated)
        line(
          options.surface === "mcp"
            ? 'Truncated. Use verbose=true with format="json" for full text.'
            : "Truncated. Use --verbose --json for full text.",
        );
      if (item.url && item.url !== lastUrl) {
        lines.push(safeRiskText(item.url));
        lastUrl = item.url;
      }
    }
    if (e?.omittedCount) line(`+${e.omittedCount} more matching changes`);
  }
  appendSection(lines, links.format(width));
  const single = reviews.length === 1 ? reviews[0] : undefined;
  if (single?.security.target?.affectedCount) {
    const target = `${single.registry}:${single.name}@${single.targetVersion}`;
    lines.push(
      `Target advisories: ${vulnerabilityFollowUp(target, options.surface)}`,
    );
  }
  line(
    `Full evidence: ${options.surface === "mcp" ? "verbose=true" : "--verbose"} (use ${options.surface === "mcp" ? 'changes="actionable"' : "--changes actionable"} for required actions).`,
  );
  return lines.join("\n");
}

function upgradeParams(
  packages: readonly UpgradeReviewPackageRequest[],
  options: PackageUpgradeReviewOptions,
): PackageUpgradeReviewParams {
  return {
    packages: packages.map((pkg) => ({
      registry: pkg.registry,
      name: pkg.packageName,
      currentVersion: pkg.currentVersion,
      targetVersion: pkg.targetVersion,
    })),
    ...(options.verbose ? { verbose: true } : {}),
    changelogView: options.changelogView,
    changesSelection: options.changesSelection,
    statementTiers: options.statementTiers,
    includeTransitiveSecurity: options.includeTransitiveSecurity,
    includeDependencyIssues: options.includeDependencyIssues,
    changelogLimit: options.changelogLimit,
    minSeverity: options.minSeverity,
  };
}
export async function buildPackageUpgradeReview(
  service: PackageIntelligenceService,
  packages: readonly UpgradeReviewPackageRequest[],
  options: PackageUpgradeReviewOptions,
  signal?: AbortSignal,
): Promise<UpgradeReviewResponse> {
  const response = await service.packageUpgradeReview(
    upgradeParams(packages, options),
    ...serviceRequestArgs(signal),
  );
  const result = normaliseBackendUpgradeReviewResponse(
    response,
    options.changesSelection,
    options.verbose === true,
  );
  if (options.explicitChanges || options.minSeverity !== undefined) {
    result.filter = {};
    if (options.explicitChanges)
      result.filter.changes = options.explicitChanges;
    if (options.minSeverity !== undefined) {
      result.filter.minSeverity = options.minSeverityLabel;
      omitFilteredNegatives(result.reviews);
    }
  }
  return result;
}

function projectLifecycle(
  pair: BackendPackageUpgradeReviewResponse["reviews"][number]["lifecycle"],
  verbose: boolean,
): Pick<UpgradeReview, "lifecycle"> {
  const current = buildLifecyclePayload(pair?.current ?? undefined, verbose);
  const target = buildLifecyclePayload(pair?.target ?? undefined, verbose);
  return current || target ? { lifecycle: { current, target } } : {};
}

function normaliseBackendUpgradeReviewResponse(
  response: BackendPackageUpgradeReviewResponse,
  selection: UpgradeChangelogSelection,
  verbose: boolean,
): UpgradeReviewResponse {
  return {
    summary: response.summary,
    reviews: response.reviews.map((review) => ({
      registry: lowerEnum(review.registry) ?? review.registry,
      name: review.name,
      currentVersion: review.currentVersion,
      targetVersion: review.targetVersion,
      latestVersion: review.latestVersion,
      versionDelta: lowerEnum(review.versionDelta) as VersionDelta,
      migrationGuides: review.migrationGuides,
      ...projectLifecycle(review.lifecycle, verbose),
      security: normaliseBackendSecurity(review.security),
      changelog: normaliseBackendChangelog(
        review.changelog,
        selection,
        `${lowerEnum(review.registry) ?? review.registry}:${review.name}`,
      ),
      compatibility: review.compatibility,
      dependencyChanges: review.dependencyChanges
        ? normaliseBackendDependencyChanges(review.dependencyChanges)
        : undefined,
      dependencyIssues: review.dependencyIssues,
      unknowns: review.unknowns,
      unknownDetails: review.unknownDetails,
    })),
  };
}

function normaliseBackendSecurity(
  security: BackendPackageUpgradeReviewResponse["reviews"][number]["security"],
): UpgradeSecurity {
  return {
    current: security.current
      ? normaliseBackendVersionVulnerabilitySummary(security.current)
      : undefined,
    target: security.target
      ? normaliseBackendVersionVulnerabilitySummary(security.target)
      : undefined,
    bundledComponents: security.bundledComponents,
    added: security.added.map(normaliseBackendAdvisory),
    removed: security.removed.map(normaliseBackendAdvisory),
    notAddressed: security.notAddressed.map(normaliseBackendAdvisory),
    fixed: security.fixed.map(normaliseBackendAdvisory),
    introduced: security.introduced.map(normaliseBackendAdvisory),
    unchanged: security.unchanged.map(normaliseBackendAdvisory),
    transitive: security.transitive
      ? normaliseBackendTransitiveSecurity(security.transitive)
      : undefined,
  };
}

function normaliseBackendVersionVulnerabilitySummary(
  summary: NonNullable<
    BackendPackageUpgradeReviewResponse["reviews"][number]["security"]["current"]
  >,
): VersionVulnerabilitySummary {
  return {
    version: summary.version,
    publishedAt: summary.publishedAt,
    deprecated: summary.deprecated,
    deprecationReason: summary.deprecationReason,
    affectedCount: summary.affectedCount,
    unknownVulnerabilityCount: summary.unknownVulnerabilityCount,
    assessmentStatus: summary.assessmentStatus,
    nonAffectingCount: summary.nonAffectingCount,
    allCount: summary.allCount,
    advisories: summary.advisories.map(normaliseBackendAdvisory),
  };
}

function normaliseBackendAdvisory(
  advisory: BackendPackageUpgradeReviewResponse["reviews"][number]["security"]["added"][number],
): UpgradeAdvisorySummary {
  return {
    currentContainedChanges: normaliseContainedChanges(
      advisory.currentContainedChanges,
    ),
    targetContainedChanges: normaliseContainedChanges(
      advisory.targetContainedChanges,
    ),
    // Every upgrade list contains advisories affected on a comparison side.
    assessmentStatus: isAssessmentStatusImplied(advisory.assessmentStatus, true)
      ? undefined
      : advisory.assessmentStatus,
    assessmentReasons: advisory.assessmentReasons?.length
      ? advisory.assessmentReasons
      : undefined,
    id: advisory.id,
    aliases: advisory.aliases,
    summary: advisory.summary,
    severity: advisory.severity,
    severityLabel: lowerEnum(advisory.severityLabel),
    fixedIn: advisory.fixedIn,
    isMalicious: advisory.isMalicious,
    advisoryPublications: advisory.advisoryPublications?.length
      ? advisory.advisoryPublications
      : undefined,
  };
}

function normaliseBackendTransitiveSecurity(
  transitive: NonNullable<
    BackendPackageUpgradeReviewResponse["reviews"][number]["security"]["transitive"]
  >,
): UpgradeTransitiveSecurity {
  return {
    currentAffected: transitive.currentAffected,
    targetAffected: transitive.targetAffected,
    introducedPackages: transitive.introducedPackages.map(
      normaliseRegistryPrefix,
    ),
    fixedPackages: transitive.fixedPackages.map(normaliseRegistryPrefix),
    introducedPackageDetails: transitive.introducedPackageDetails.entries.map(
      normaliseBackendTransitivePackage,
    ),
    introducedPackageDetailsTotalCount:
      transitive.introducedPackageDetails.totalCount,
    introducedPackageDetailsTruncated:
      transitive.introducedPackageDetails.truncated,
    fixedPackageDetails: transitive.fixedPackageDetails.entries.map(
      normaliseBackendTransitivePackage,
    ),
    fixedPackageDetailsTotalCount: transitive.fixedPackageDetails.totalCount,
    fixedPackageDetailsTruncated: transitive.fixedPackageDetails.truncated,
    stillAffectedPackageDetails:
      transitive.stillAffectedPackageDetails.entries.map(
        normaliseBackendTransitivePackage,
      ),
    stillAffectedPackageDetailsTotalCount:
      transitive.stillAffectedPackageDetails.totalCount,
    stillAffectedPackageDetailsTruncated:
      transitive.stillAffectedPackageDetails.truncated,
  };
}

function normaliseBackendDependencyChanges(
  changes: NonNullable<
    BackendPackageUpgradeReviewResponse["reviews"][number]["dependencyChanges"]
  >,
): UpgradeDependencyChanges {
  return {
    direct: normaliseBackendDependencyChangeGroup(changes.direct),
    transitive: normaliseBackendDependencyChangeGroup(changes.transitive),
  };
}

function normaliseBackendDependencyChangeGroup(
  group: BackendPackageUpgradeReviewResponse["reviews"][number]["dependencyChanges"] extends infer T
    ? T extends { direct: infer Group }
      ? Group
      : never
    : never,
): UpgradeDependencyChangeGroup {
  return {
    added: group.added.map(normaliseBackendDependencyChangeItem),
    removed: group.removed.map(normaliseBackendDependencyChangeItem),
    changed: group.changed.map(normaliseBackendDependencyChangeItem),
  };
}

function normaliseBackendDependencyChangeItem(
  item: BackendPackageUpgradeReviewResponse["reviews"][number]["dependencyChanges"] extends infer T
    ? T extends { direct: { added: Array<infer Item> } }
      ? Item
      : never
    : never,
): UpgradeDependencyChangeItem {
  return {
    name: item.name,
    registry: lowerEnum(item.registry),
    version: item.version,
    fromVersions: item.fromVersions,
    toVersions: item.toVersions,
    constraint: item.constraint,
    type: lowerEnum(item.type),
  };
}

function normaliseBackendTransitivePackage(
  pkg: BackendPackageUpgradeReviewResponse["reviews"][number]["security"]["transitive"] extends infer T
    ? T extends { introducedPackageDetails: { entries: Array<infer Entry> } }
      ? Entry
      : never
    : never,
): UpgradeTransitiveVulnerablePackage {
  return {
    id: pkg.id,
    registry: lowerEnum(pkg.registry) ?? pkg.registry,
    name: pkg.name,
    versions: pkg.versions,
    affectedCount: pkg.affectedCount,
    maxSeverityScore: pkg.maxSeverityScore,
    maxSeverityLabel: lowerEnum(pkg.maxSeverityLabel),
    advisoryIds: pkg.advisoryIds,
    advisoryPublications: pkg.advisoryPublications?.length
      ? pkg.advisoryPublications
      : undefined,
  };
}

function normaliseBackendChangelog(
  changelog: BackendPackageUpgradeReviewResponse["reviews"][number]["changelog"],
  selection: UpgradeChangelogSelection,
  identity: string,
): UpgradeChangelog {
  const statements = changelog.statements;
  const analysis =
    statements && buildChangelogAnalysisNotices(statements.coverage, identity);
  // Legacy injected providers return every tier for focused requests.
  const selected =
    statements && selection === "focused"
      ? statements.items.filter(
          (item) => item.classification?.tier !== "NO_IMPACT",
        )
      : undefined;
  return {
    ...(analysis ? { analysis } : {}),
    ...(statements
      ? {
          statements: {
            ...normaliseChangelogStatements(
              selected
                ? {
                    ...statements,
                    items: selected,
                    matchingCount: selected.length,
                  }
                : statements,
            ),
            selection,
          },
        }
      : {}),
    riskCoverage: { ...changelog.riskCoverage },
    source: lowerEnum(changelog.source),
    fallback: lowerEnum(changelog.fallback) as "package_versions" | undefined,
    entries: changelog.entries?.map(normaliseBackendChangelogEntry),
    sampledEntries: changelog.sampledEntries?.map(
      normaliseBackendChangelogEntry,
    ),
    totalEntries: changelog.totalEntries,
    totalEntriesWithBodies: changelog.totalEntriesWithBodies,
    truncated: changelog.truncated,
    hasReleaseNoteBodies: changelog.hasReleaseNoteBodies,
  };
}

function normaliseBackendChangelogEntry(
  entry: NonNullable<
    BackendPackageUpgradeReviewResponse["reviews"][number]["changelog"]["entries"]
  >[number],
): UpgradeChangelogEntry {
  return {
    detailSource: lowerEnum(entry.detailSource),
    version: entry.version ?? null,
    publishedAt: entry.publishedAt,
    htmlUrl: entry.htmlUrl,
    body: entry.body,
    bodyPreview: entry.bodyPreview,
    headline: entry.headline,
  };
}

function lowerEnum(value: string | undefined): string | undefined {
  return value?.toLowerCase();
}

function normaliseRegistryPrefix(value: string): string {
  return value.replace(/^([A-Z_]+):/, (prefix) => prefix.toLowerCase());
}

export function formatPackageUpgradeReviewTerminal(
  response: UpgradeReviewResponse,
  options: FormatPackageUpgradeReviewTerminalOptions = {},
): string {
  options = { ...options, minSeverity: response.filter?.minSeverity };
  const useColors = options.useColors === true;
  const width = normaliseTerminalWidth(options.terminalWidth);
  const publicationLinks = new AdvisoryPublicationLinks();
  const lines = [
    sectionTitle(
      `Upgrade review - ${response.reviews.length} ${response.reviews.length === 1 ? "package" : "packages"}`,
      useColors,
    ),
  ];
  if (response.reviews.length > 1) {
    if (options.minSeverity)
      lines.push(`Filter  severity >= ${options.minSeverity}`);
    appendWrappedText(
      lines,
      "Across packages: ",
      aggregateSummary(response),
      width,
    );
  }
  const reviews =
    response.reviews.length > 1
      ? [...response.reviews].sort(
          (a, b) =>
            b.changelog.riskCoverage.itemsMustActConfident -
            a.changelog.riskCoverage.itemsMustActConfident,
        )
      : response.reviews;
  if (reviews.length > 1) {
    appendSection(lines, formatBatchTriage(reviews, options, publicationLinks));
    if (response.filter?.changes)
      appendWrappedText(
        lines,
        "  ",
        `Changes filter: ${response.filter.changes} (applies to detailed reports; triage shows whole-range totals).`,
        width,
        "  ",
      );
    if (!options.verbose) {
      appendSection(lines, publicationLinks.format(width));
      return `${lines.join("\n").trimEnd()}\n`;
    }
  }
  for (const review of reviews) {
    lines.push("");
    lines.push(
      highlight(
        `${review.registry}:${review.name} ${review.currentVersion} -> ${review.targetVersion} (${review.versionDelta})`,
        useColors,
      ),
    );
    appendSection(lines, formatReviewLifecycle(review, width, options));
    if (review.unknownDetails?.length) {
      const unknownLines = [
        attentionSectionTitle("Unknown evidence", useColors),
      ];
      const details = review.unknownDetails ?? [];
      for (const detail of details) {
        appendWrappedText(
          unknownLines,
          "  - ",
          coverageGapText(detail),
          width,
          "    ",
        );
      }
      appendSection(lines, unknownLines);
    }
    lines.push(...formatMigrationGuides(review, options));
    appendSection(
      lines,
      formatVulnerabilitySection(review, options, publicationLinks),
    );
    if (reviews.length === 1)
      appendSection(lines, publicationLinks.format(width));
    const deprecation = formatDeprecationLine(review, options);
    if (deprecation) appendSection(lines, deprecation);
    appendSection(lines, formatChangesSection(review.changelog, options));
    if (review.compatibility) {
      appendSection(
        lines,
        formatCompatibilitySection(review.compatibility, options),
      );
    }
    if (review.dependencyChanges) {
      appendSection(
        lines,
        formatDependencyChangesSection(review.dependencyChanges, options),
      );
    }
    if (review.dependencyIssues)
      appendSection(
        lines,
        formatDependencyIssuesSection(review.dependencyIssues, options),
      );
  }
  if (reviews.length > 1) appendSection(lines, publicationLinks.format(width));
  return `${lines.join("\n").trimEnd()}\n`;
}

function sectionTitle(text: string, useColors: boolean): string {
  return useColors ? `${colors.bold}${text}${colors.reset}` : text;
}

function attentionSectionTitle(text: string, useColors: boolean): string {
  return useColors
    ? `${colors.bold}${colors.yellow}${text}${colors.reset}`
    : text;
}

function normaliseTerminalWidth(width: number | undefined): number {
  if (width === undefined || !Number.isFinite(width)) return 80;
  return Math.max(20, Math.floor(width));
}

function appendSection(lines: string[], section: string[]): void {
  if (section.length === 0) return;
  lines.push("", ...section);
}

function appendWrappedText(
  lines: string[],
  prefix: string,
  text: string,
  width: number,
  continuationPrefix = " ".repeat(prefix.length),
  style?: (line: string) => string,
): void {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    lines.push(style ? style(prefix.trimEnd()) : prefix.trimEnd());
    return;
  }
  let current = prefix;
  for (const word of words) {
    const separator = current === prefix ? "" : " ";
    if (
      current.length + separator.length + word.length <= width ||
      (current === prefix && current.trimEnd().length >= width)
    ) {
      current += `${separator}${word}`;
      continue;
    }
    if (current.trim())
      lines.push(style ? style(current.trimEnd()) : current.trimEnd());
    current = `${continuationPrefix}${word}`;
  }
  lines.push(style ? style(current.trimEnd()) : current.trimEnd());
}

function aggregateSummary(response: UpgradeReviewResponse): string {
  const reviewsWithTransitive = response.reviews.filter(
    (review) => review.security.transitive !== undefined,
  ).length;
  const omittedTransitive = response.reviews.length - reviewsWithTransitive;
  const clauses = [
    `${response.summary.withUnknowns} with reported unknowns`,
    `${response.summary.withAddedAdvisories} with added direct vulnerabilities`,
  ];
  const classificationGaps = response.reviews.filter(({ changelog }) => {
    const coverage = changelog.riskCoverage;
    return (
      coverage.versionsNotAssessed > 0 ||
      coverage.versionsWithoutNotes > 0 ||
      coverage.versionsUnparseable > 0
    );
  }).length;
  if (classificationGaps > 0)
    clauses.splice(
      1,
      0,
      `${classificationGaps} with classification coverage gaps`,
    );
  if (reviewsWithTransitive === 0) {
    clauses.push("transitive security not checked");
  } else {
    clauses.push(
      `${response.summary.withTransitiveVulnerabilityAdditions} with added transitive vulnerabilities`,
    );
    if (omittedTransitive > 0)
      clauses.push(`${omittedTransitive} without transitive security evidence`);
  }
  clauses.push(
    `${response.summary.withDirectDependencyChanges} with direct dependency changes`,
  );
  return clauses.join(" | ");
}

function formatReviewLifecycle(
  review: Pick<UpgradeReview, "lifecycle" | "currentVersion" | "targetVersion">,
  width: number,
  {
    verbose = false,
    useColors = false,
  }: FormatPackageUpgradeReviewTerminalOptions,
  compactBatch = false,
  same = true,
): string[] {
  const pair = review.lifecycle;
  if (!pair) return [];
  const lines: string[] = [];
  const indent = compactBatch ? "" : "  ";
  const contentWidth = width - indent.length;
  const section = (title: string, body: string[], registry = false): void => {
    if (!body.length) return;
    if (lines.length && !compactBatch) lines.push("");
    lines.push(sectionTitle(title, useColors));
    // The warning closes the support section, including its wrapped lines.
    let highlightNotice = registry;
    for (const line of body) {
      highlightNotice ||= line.startsWith("WARNING:");
      const text = indent + line;
      lines.push(highlightNotice ? attentionLine(text, useColors) : text);
    }
  };
  section(
    "Upstream security support",
    formatUpgradeSupport(
      pair.current?.upstreamSupport,
      pair.target?.upstreamSupport,
      contentWidth,
      verbose,
    ),
  );
  const registryNotice = (side: "current" | "target"): string => {
    const raw = pair[side];
    if (!raw) return "";
    const version =
      side === "current" ? review.currentVersion : review.targetVersion;
    return verbose
      ? formatLifecycle(raw, contentWidth, version, "")
      : formatCompactLifecycle(raw, contentWidth);
  };
  const current = registryNotice("current");
  const target = registryNotice("target");
  if (same && current && current === target)
    section("Registry notice for both releases", current.split("\n"), true);
  else {
    if (current) section("Current registry notice", current.split("\n"), true);
    if (target) section("Target registry notice", target.split("\n"), true);
  }
  return lines;
}

function hasRegistryNotice(
  review: Pick<UpgradeReview, "lifecycle">,
  side: "current" | "target",
): boolean {
  // Legacy deprecated also covers yanks, unlisting and unclassified warnings.
  const lifecycle = review.lifecycle?.[side];
  return Boolean(
    lifecycle?.findings?.length || lifecycle?.retainedWarnings?.length,
  );
}

function formatDeprecationLine(
  review: UpgradeReview,
  options: FormatPackageUpgradeReviewTerminalOptions,
): string[] | undefined {
  const current = review.security.current;
  const target = review.security.target;
  const width = normaliseTerminalWidth(options.terminalWidth);
  const useColors = options.useColors === true;
  const hasCurrentDeprecation =
    current?.deprecated === true && !hasRegistryNotice(review, "current");
  const hasTargetDeprecation =
    target?.deprecated === true && !hasRegistryNotice(review, "target");
  const lines = [sectionTitle("Deprecation", useColors)];
  if (hasCurrentDeprecation)
    lines.push(attentionLine("  Current: deprecated", useColors));
  if (hasTargetDeprecation) {
    const reason = target.deprecationReason
      ? `deprecated: ${target.deprecationReason}`
      : "deprecated";
    appendWrappedText(
      lines,
      "  Target: ",
      reason,
      width,
      "          ",
      (line) => attentionLine(line, useColors),
    );
  }
  return lines.length > 1 ? lines : undefined;
}

function advisoryCounts(
  affected: string,
  fixed: number,
  added: number,
  notAddressed: number,
): string {
  return [
    affected,
    fixed && `${fixed} fixed`,
    added && `${added} added`,
    notAddressed && `${notAddressed} not confirmed fixed`,
  ]
    .filter(Boolean)
    .join(" | ");
}

function appendBundledComponents(
  lines: string[],
  rows: PackageUpgradeBundledComponent[] | undefined,
  width: number,
): void {
  const versions = (values: string[] | null): string =>
    values === null
      ? "unknown"
      : values.length
        ? values.map((v) => safeRiskText(v)).join(", ")
        : "none found";
  for (const row of rows ?? []) {
    const counts = advisoryCounts(
      row.targetAffectedCount === null
        ? "affected count unknown"
        : `${row.targetAffectedCount} affected`,
      row.fixedCount,
      row.introducedCount,
      row.notAddressedCount,
    );
    appendWrappedText(
      lines,
      "  Bundled: ",
      `${safeRiskText(row.component)} ${versions(row.currentVersions)} -> ${versions(row.targetVersions)}: ${counts}`,
      width,
    );
  }
}

function unevaluableAdvisoryCount(unknown: number, total: number): string {
  return `${unknown} of ${total} ${total === 1 ? "advisory" : "advisories"} not evaluable`;
}

function vulnerabilityFollowUp(
  target: string,
  surface: FormatPackageUpgradeReviewTerminalOptions["surface"],
  unknown = false,
): string {
  const safeTarget = sanitizeTerminalText(target);
  return surface === "mcp"
    ? `pkg_vulns target=${JSON.stringify(safeTarget)}${unknown ? ' advisory_scope="unknown"' : ""}`
    : `githits pkg vulns ${quoteCliArg(safeTarget)}${unknown ? " --scope unknown" : ""}`;
}

function formatVulnerabilitySection(
  review: UpgradeReview,
  options: FormatPackageUpgradeReviewTerminalOptions,
  publicationLinks: AdvisoryPublicationLinks,
): string[] {
  const security = review.security;
  const current = security.current?.affectedCount ?? "unknown";
  const target = security.target?.affectedCount ?? "unknown";
  const width = normaliseTerminalWidth(options.terminalWidth);
  const useColors = options.useColors === true;
  const lines = [sectionTitle("Security", useColors)];
  appendSeverityFilter(lines, review, options);
  appendWrappedText(
    lines,
    "  Direct: ",
    `${options.minSeverity ? `${current} -> ${target} matching findings` : `${current} affected -> ${target} affected`} | ${security.removed.length} fixed | ${security.added.length} added | ${security.notAddressed.length} without a verified fix`,
    width,
    "          ",
    security.added.length > 0 || security.notAddressed.length > 0
      ? (line) => attentionLine(line, useColors)
      : undefined,
  );
  appendBundledComponents(lines, security.bundledComponents, width);
  for (const [label, summary] of [
    ["Current", security.current],
    ["Target", security.target],
  ] as const) {
    if (!summary) continue;
    const unknown = summary.unknownVulnerabilityCount ?? 0;
    const uncertainty = formatAssessmentUncertainty(
      summary.assessmentStatus,
      summary.affectedCount > 0 ||
        (!!options.minSeverity && summary.assessmentStatus === "AFFECTED"),
    );
    if (unknown === 0 && uncertainty === undefined) continue;
    const explanation =
      unknown > 0
        ? unevaluableAdvisoryCount(unknown, summary.allCount)
        : uncertainty;
    appendWrappedText(
      lines,
      `  ${label}: `,
      safeRiskText(
        [
          explanation,
          unknown > 0 && summary.assessmentStatus !== "UNKNOWN"
            ? uncertainty
            : undefined,
        ]
          .filter(Boolean)
          .join("; "),
      ),
      width,
      "    ",
    );
    if (unknown > 0) {
      const target = `${review.registry}:${review.name}@${summary.version}`;
      lines.push(
        `    Try: ${vulnerabilityFollowUp(target, options.surface, true)}`,
      );
    }
  }
  lines.push(
    ...formatTransitiveVulnerabilitySummary(security.transitive, options),
  );
  const linked = { security, releases: linkedReleases(review) };
  const added = appendAdvisoryLines(
    lines,
    "Added direct advisories",
    security.added,
    security.target,
    options.verbose === true,
    width,
    useColors,
    true,
    publicationLinks,
    linked,
  );
  const removed = appendAdvisoryLines(
    lines,
    "Fixed direct advisories",
    security.removed,
    security.current,
    options.verbose === true,
    width,
    useColors,
    false,
    publicationLinks,
    linked,
  );
  const remaining = appendAdvisoryLines(
    lines,
    "Current direct advisories without a verified fix",
    security.notAddressed,
    security.target,
    options.verbose === true,
    width,
    useColors,
    true,
    publicationLinks,
    linked,
  );
  lines.push(
    ...formatTransitiveVulnerabilityDetails(
      security.transitive,
      options,
      publicationLinks,
    ),
  );
  if (!options.verbose) {
    // Displayed rows already show their open observations inline.
    const shown = (rows: readonly UpgradeAdvisorySummary[]) =>
      new Set(rows.map(({ id }) => id));
    const current = shown([...removed, ...remaining]);
    const target = shown([...added, ...remaining]);
    appendOpenLinkedChanges(
      lines,
      {
        current: sideObservations(security, "current").filter(
          ({ id }) => !current.has(id),
        ),
        target: sideObservations(security, "target").filter(
          ({ id }) => !target.has(id),
        ),
      },
      linked.releases,
      options.surface ?? "cli",
      width,
    );
  }
  return lines;
}

function appendAdvisoryLines(
  lines: string[],
  label: string,
  advisories: UpgradeAdvisorySummary[],
  assessed: VersionVulnerabilitySummary | undefined,
  verbose: boolean,
  width: number,
  useColors: boolean,
  attention: boolean,
  publicationLinks: AdvisoryPublicationLinks,
  linked: { security: DeltaSecurity; releases: LinkedReleases },
): UpgradeAdvisorySummary[] {
  if (advisories.length === 0) return [];
  const limit = verbose ? advisories.length : 2;
  lines.push(attention ? attentionLine(`  ${label}`, useColors) : `  ${label}`);
  // Diff rows can lack the concrete version's assessment.
  const notices = new Map(
    assessed?.advisories.flatMap((row) => {
      const notice = reviewedFixNotice(row.assessmentReasons);
      return row.id && notice ? [[row.id, notice] as const] : [];
    }),
  );
  const displayed = advisories.slice(0, limit);
  for (const advisory of displayed) {
    const sources = publicationLinks.references(
      advisory.id,
      advisory.advisoryPublications,
    );
    const prefix = `    - ${formatAdvisoryPrefix(advisory)}${sources}`;
    const prose = formatAdvisoryProse(
      advisory,
      assessed?.version,
      advisory.id && notices.get(advisory.id),
    );
    if (prose) {
      appendWrappedText(lines, `${prefix}: `, prose, width, "      ");
    } else {
      lines.push(prefix);
    }
    for (const [side, changes] of [
      ["current", advisory.currentContainedChanges],
      ["target", advisory.targetContainedChanges],
    ] as const)
      lines.push(
        ...linkedChangeDetailLines(
          linkedChangeRows(normaliseContainedChanges(changes), advisory, {
            release: linked.releases[side],
            verbose,
            assessment: sideAssessment(linked.security, side, advisory.id),
            listedAdvisoryUrls: new Set(
              advisory.advisoryPublications?.map(({ url }) => url),
            ),
          }),
          "      linked ",
          width,
        ),
      );
  }
  const remaining = advisories.length - limit;
  if (remaining > 0)
    lines.push(`    - ... +${remaining} more with verbose output`);
  return displayed;
}

function formatAdvisoryPrefix(advisory: UpgradeAdvisorySummary): string {
  const id = advisory.id ?? advisory.aliases?.[0] ?? "unknown-id";
  const severity = advisory.severityLabel
    ? ` ${advisory.severityLabel}${typeof advisory.severity === "number" ? `(${advisory.severity})` : ""}`
    : "";
  const malicious = advisory.isMalicious ? " malicious" : "";
  return `${id}${severity}${malicious}`;
}

function formatAdvisoryProse(
  advisory: UpgradeAdvisorySummary,
  version?: string,
  versionNotice?: string,
): string {
  const parts: string[] = [];
  const uncertainty = formatAssessmentUncertainty(
    advisory.assessmentStatus,
    true,
  );
  // Diff rows have no concrete report on the producer; NOT_ASSESSED adds no evidence.
  if (uncertainty !== undefined && advisory.assessmentStatus !== "NOT_ASSESSED")
    parts.push(safeRiskText(uncertainty));
  const notice = reviewedFixNotice(advisory.assessmentReasons) ?? versionNotice;
  if (notice) parts.push(version ? `${version}: ${notice}` : notice);
  const reasons = assessmentExplanations(advisory.assessmentReasons);
  if (reasons.length) parts.push(reasons.join("; "));
  if (advisory.summary) parts.push(advisory.summary);
  if (advisory.fixedIn?.length)
    parts.push(`fixed in ${advisory.fixedIn.join(", ")}`);
  return parts.join(" | ");
}

function formatTransitiveVulnerabilitySummary(
  transitive: UpgradeTransitiveSecurity | undefined,
  options: FormatPackageUpgradeReviewTerminalOptions,
): string[] {
  const useColors = options.useColors === true;
  if (!transitive)
    return [attentionLine("  Transitive: not checked", useColors)];
  const lines: string[] = [];
  const width = normaliseTerminalWidth(options.terminalWidth);
  appendWrappedText(
    lines,
    "  Transitive: ",
    `${options.minSeverity ? `${transitive.currentAffected} -> ${transitive.targetAffected} packages with matches` : `${transitive.currentAffected} affected packages -> ${transitive.targetAffected}`} | ${transitive.fixedPackageDetailsTotalCount} fixed | ${transitive.introducedPackageDetailsTotalCount} added | ${transitive.stillAffectedPackageDetailsTotalCount} ${options.minSeverity ? "remaining matches" : "still affected"}`,
    width,
    "             ",
    transitive.introducedPackageDetailsTotalCount > 0 ||
      transitive.stillAffectedPackageDetailsTotalCount > 0
      ? (line) => attentionLine(line, useColors)
      : undefined,
  );
  return lines;
}

function formatTransitiveVulnerabilityDetails(
  transitive: UpgradeTransitiveSecurity | undefined,
  options: FormatPackageUpgradeReviewTerminalOptions,
  publicationLinks: AdvisoryPublicationLinks,
): string[] {
  if (!transitive) return [];
  const useColors = options.useColors === true;
  const width = normaliseTerminalWidth(options.terminalWidth);
  const lines: string[] = [];
  const limit = options.verbose ? Number.POSITIVE_INFINITY : 2;
  appendTransitivePackageLines(
    lines,
    "Added transitive vulnerable packages",
    transitive.introducedPackageDetails,
    transitive.introducedPackageDetailsTotalCount,
    transitive.introducedPackageDetailsTruncated,
    limit,
    width,
    true,
    useColors,
    publicationLinks,
  );
  appendTransitivePackageLines(
    lines,
    "Still affected transitive packages",
    transitive.stillAffectedPackageDetails,
    transitive.stillAffectedPackageDetailsTotalCount,
    transitive.stillAffectedPackageDetailsTruncated,
    limit,
    width,
    true,
    useColors,
    publicationLinks,
  );
  appendTransitivePackageLines(
    lines,
    "Fixed transitive vulnerable packages",
    transitive.fixedPackageDetails,
    transitive.fixedPackageDetailsTotalCount,
    transitive.fixedPackageDetailsTruncated,
    limit,
    width,
    false,
    useColors,
    publicationLinks,
  );
  return lines;
}

function appendTransitivePackageLines(
  lines: string[],
  label: string,
  packages: UpgradeTransitiveVulnerablePackage[],
  totalCount: number,
  truncated: boolean,
  limit: number,
  width: number,
  attention: boolean,
  useColors: boolean,
  publicationLinks: AdvisoryPublicationLinks,
): void {
  if (totalCount === 0) return;
  lines.push(attention ? attentionLine(`  ${label}`, useColors) : `  ${label}`);
  const visible = packages.slice(0, limit);
  for (const pkg of visible)
    lines.push(...formatTransitivePackageLines(pkg, width, publicationLinks));
  const verboseRemaining = Math.max(0, packages.length - visible.length);
  if (verboseRemaining > 0)
    lines.push(`    - ... +${verboseRemaining} more with verbose output`);
  const backendRemaining = Math.max(0, totalCount - packages.length);
  if (truncated || backendRemaining > 0)
    lines.push(
      `    - ... +${backendRemaining} more not returned by backend page`,
    );
}

function formatTransitivePackageLines(
  pkg: UpgradeTransitiveVulnerablePackage,
  width: number,
  publicationLinks: AdvisoryPublicationLinks,
): string[] {
  const highest = [pkg.maxSeverityScore, pkg.maxSeverityLabel]
    .filter((value) => value != null && value !== "")
    .join(" ");
  const heading = `    - ${pkg.registry}:${pkg.name}@${pkg.versions.join("|")}`;
  const facts = `${pkg.affectedCount} affected${highest ? `, highest ${highest}` : ""}`;
  const row = `${heading} | ${facts}`;
  const fits = terminalWidth(row) <= width;
  const lines = [fits ? row : heading];
  if (!fits) appendWrappedText(lines, "      ", facts, width);
  const ids = [
    ...new Set([
      ...pkg.advisoryIds,
      ...(pkg.advisoryPublications ?? []).map((p) => p.advisoryId),
    ]),
  ];
  if (ids.length > 0) {
    const prefix = "      Advisories: ";
    appendWrappedText(
      lines,
      prefix,
      ids
        .map(
          (id) =>
            `${id}${publicationLinks.references(id, pkg.advisoryPublications)}`,
        )
        .join(", "),
      width,
      " ".repeat(prefix.length),
    );
  }
  return lines;
}

/** Whole-range totals lead; detailed evidence stays in release/source order. */
function formatChangesSection(
  changelog: UpgradeChangelog,
  options: FormatPackageUpgradeReviewTerminalOptions,
): string[] {
  const width = normaliseTerminalWidth(options.terminalWidth);
  const statements = changelog.statements;
  const coverage = changelog.riskCoverage;
  const lines = [
    sectionTitle("Changelog statements", options.useColors === true),
  ];
  appendWrappedText(
    lines,
    "  ",
    `${formatRiskTierCount(changelog, "must_act", "require action")} | ${formatRiskTierCount(changelog, "should_know", "should know")} | ${coverage.itemsUnclassified} too long to classify`,
    width,
    "  ",
  );
  appendWrappedText(
    lines,
    "  Classification coverage: ",
    `${riskCoverageText(changelog)} | ${coverage.unitsNoImpact} statements labeled no impact`,
    width,
    "    ",
  );
  if (!statements) return lines;
  appendWrappedText(
    lines,
    "  ",
    `Selection: ${statements.selection} | ${statements.count} matching statements of ${statements.totalCount} parsed.`,
    width,
    "  ",
  );
  const unclassified = statements.coverage.reduce(
    (n, c) => n + c.statementsNotAssessed,
    0,
  );
  if (statements.selection !== "all")
    appendWrappedText(
      lines,
      "  ",
      statements.selection === "focused"
        ? `Filter excludes ${coverage.unitsNoImpact} no-impact statements.`
        : `Filter excludes ${coverage.unitsNoImpact} no-impact and ${unclassified} unclassified statements, and ${coverage.itemsUnclassified} too-long-to-classify statements${statements.selection === "actionable" ? ", and should-know statements" : ""}.`,
      width,
      "  ",
    );
  if (coverage.versionsWithoutNotes || coverage.versionsUnparseable)
    appendWrappedText(
      lines,
      "  ",
      "Missing or unparseable notes are not evidence of no risk.",
      width,
      "  ",
    );
  if (changelog.fallback === "package_versions")
    appendWrappedText(
      lines,
      "  ",
      "Using package-version metadata for the release list.",
      width,
      "  ",
    );
  appendWrappedText(
    lines,
    "  ",
    "! requires action | kind tags: should know | plain: no impact identified",
    width,
    "  ",
  );
  // Reserve preview space for action items, retaining release and source order.
  const limit = 5;
  let visible = statements.items;
  if (!options.verbose && visible.length > limit) {
    const actionCount = visible.filter(
      (item) => item.classification?.tier === "must_act",
    ).length;
    let actions = Math.min(limit, actionCount);
    let others = limit - actions;
    visible = visible.filter((item) =>
      item.classification?.tier === "must_act" ? actions-- > 0 : others-- > 0,
    );
    const flag = options.surface === "mcp" ? "verbose=true" : "--verbose";
    appendWrappedText(
      lines,
      "  ",
      `Showing ${limit} of ${statements.items.length} changes, prioritizing required actions. Use ${flag} for all matches.`,
      width,
      "  ",
    );
  }
  const entries = [
    ...(changelog.entries ?? []),
    ...(changelog.sampledEntries ?? []),
  ];
  for (const release of statements.coverage) {
    const items = visible.filter((item) => item.version === release.version);
    const metadata = entries.find((entry) => entry.version === release.version);
    const notices = changelog.analysis?.filter(
      (notice) => notice.version === release.version,
    );
    const hiddenByPreview =
      !items.length &&
      visible !== statements.items &&
      statements.items.some((item) => item.version === release.version);
    if (
      !items.length &&
      (release.statementsTotal ?? 0) > 0 &&
      (!release.generation || hiddenByPreview) &&
      !notices?.length
    )
      continue;
    lines.push("");
    lines.push(
      ...wrapTerminalProse(
        sanitizeTerminalText(
          `  ${release.version ?? "(unversioned)"}${metadata?.publishedAt ? ` (${metadata.publishedAt.slice(0, 10)})` : ""}`,
        ),
        width,
        "  ",
      ).map((line) => highlight(line, options.useColors === true)),
    );
    const noUpstreamNotes = release.status === "without_notes";
    for (const notice of notices ?? []) {
      const [message, retry] = formatChangelogAnalysisNotice(
        notice,
        options.surface,
        noUpstreamNotes,
      );
      appendWrappedText(lines, "    ", message, width, "    ");
      if (retry) lines.push(`    ${retry}`);
    }
    lines.push(
      ...formatChangelogGeneration(
        { ...release, statementsTotal: release.statementsTotal ?? 0 },
        {
          useColors: options.useColors === true,
          terminalWidth: width - 2,
        },
      ).map((line) => `  ${line}`),
      ...formatChangelogVersionStatements(items, {
        useColors: options.useColors === true,
        terminalWidth: width - 2,
        compactNonAction: !options.verbose,
        fullStatementHint:
          options.surface === "mcp"
            ? 'use verbose=true with format="json" for full text'
            : "use --verbose --json for full text",
      }).map((line) => `  ${line}`),
    );
    if (hiddenByPreview) continue;
    if (!items.length && metadata?.htmlUrl) {
      const url = safeRiskText(metadata.htmlUrl);
      appendWrappedText(lines, "    ", url, width, "    ");
    }
    if (
      !items.length &&
      !(noUpstreamNotes && release.generation?.status === "pending") &&
      !(
        release.generation?.status === "generated" &&
        release.statementsTotal === 0
      )
    )
      appendWrappedText(
        lines,
        "    ",
        (release.statementsTotal ?? 0) > 0
          ? "No statements match this filter."
          : noUpstreamNotes
            ? UPSTREAM_NOTES_UNAVAILABLE
            : release.status === "unparseable"
              ? "Upstream notes contain no parsed statements."
              : "No statements match this filter.",
        width,
        "    ",
      );
  }
  return lines;
}

function formatRiskTierCount(
  changelog: Pick<UpgradeChangelog, "riskCoverage">,
  tier: "must_act" | "should_know",
  label: string,
): string {
  const coverage = changelog.riskCoverage;
  const confident =
    tier === "must_act"
      ? coverage.itemsMustActConfident
      : coverage.itemsShouldKnowConfident;
  const uncertain =
    tier === "must_act"
      ? coverage.itemsMustActAmbiguous
      : coverage.itemsShouldKnowAmbiguous;
  return `${confident} ${label}${uncertain ? ` (+${uncertain} uncertain)` : ""}`;
}

function riskCoverageText(
  changelog: Pick<UpgradeChangelog, "riskCoverage">,
  compact: boolean = false,
): string {
  const c = changelog.riskCoverage;
  return [
    `${c.versionsClassified} classified`,
    (!compact || c.versionsNotAssessed) &&
      `${c.versionsNotAssessed} not assessed`,
    (!compact || c.versionsWithoutNotes) &&
      `${c.versionsWithoutNotes} without notes in this review`,
    c.versionsUnparseable && `${c.versionsUnparseable} unparseable`,
  ]
    .filter(Boolean)
    .join(" | ");
}

/** Share compact guide links across detailed reports and batch triage rows. */
function formatMigrationGuides(
  review: Pick<UpgradeReview, "migrationGuides">,
  options: FormatPackageUpgradeReviewTerminalOptions,
  prefix: string = "  ",
): string[] {
  const lines: string[] = [];
  for (const guide of review.migrationGuides ?? []) {
    const url = safeRiskText(guide.url);
    const label = safeRiskText(guide.label ?? "").trim();
    const informativeLabel =
      label &&
      label !== url &&
      !["migration guide", "upgrade guide"].includes(label.toLowerCase());
    appendWrappedText(
      lines,
      prefix,
      `Migration guide available at ${url}${informativeLabel ? ` (${label})` : ""}`,
      normaliseTerminalWidth(options.terminalWidth),
      prefix ? `${prefix}  ` : "    ",
    );
  }
  return lines;
}

function formatBatchTriage(
  reviews: UpgradeReview[],
  options: FormatPackageUpgradeReviewTerminalOptions,
  publicationLinks: AdvisoryPublicationLinks,
): string[] {
  const lines = [
    sectionTitle("Batch triage - statement totals", options.useColors === true),
  ];
  const width = normaliseTerminalWidth(options.terminalWidth);
  for (const review of reviews) {
    const c = review.changelog;
    const target = review.security.target;
    const deprecation = hasRegistryNotice(review, "target")
      ? ""
      : target?.deprecated === true
        ? "deprecated"
        : target?.deprecated === false
          ? "not deprecated"
          : "";
    const transitive = review.security.transitive;
    const unknownCurrent = review.security.current?.unknownVulnerabilityCount;
    const unknownTarget = target?.unknownVulnerabilityCount;
    const uncertainty =
      (unknownCurrent ?? 0) > 0 || (unknownTarget ?? 0) > 0
        ? ` / ${unknownCurrent ?? "?"} -> ${unknownTarget ?? "?"} unknown advisories`
        : "";
    const assessments = [
      ["current", review.security.current],
      ["target", target],
    ] as const;
    const assessmentText = assessments
      .map(([label, summary]) => {
        if (
          !summary ||
          ((summary.unknownVulnerabilityCount ?? 0) > 0 &&
            summary.assessmentStatus === "UNKNOWN")
        )
          return undefined;
        const uncertainty = formatAssessmentUncertainty(
          summary.assessmentStatus,
          summary.affectedCount > 0 ||
            (!!options.minSeverity && summary.assessmentStatus === "AFFECTED"),
        );
        return uncertainty === undefined
          ? undefined
          : `${label}: ${safeRiskText(uncertainty)}`;
      })
      .filter(Boolean)
      .join(" / ");
    const security = `${options.minSeverity ? "direct matches" : "direct vulnerabilities"}: ${review.security.added.length} added / ${review.security.notAddressed.length} without a verified fix${uncertainty}${assessmentText ? ` / ${assessmentText}` : ""}${target ? "" : " / target assessment unavailable"}`;
    const transitiveText = transitive
      ? `${options.minSeverity ? "transitive matches" : "transitive"}: ${transitive.introducedPackageDetailsTotalCount} added / ${transitive.stillAffectedPackageDetailsTotalCount} ${options.minSeverity ? "remaining" : "still affected"}`
      : "transitive: not checked";
    const dependencyCount = review.dependencyChanges
      ? [
          review.dependencyChanges.direct.added,
          review.dependencyChanges.direct.removed,
          review.dependencyChanges.direct.changed,
        ].reduce((n, rows) => n + rows.length, 0)
      : undefined;
    const issues = review.dependencyIssues;
    const issueCount = issues
      ? issues.introducedDeprecated.length +
        issues.introducedDuplicates.length +
        issues.introducedConflicts.length +
        issues.introducedOutdated.length
      : undefined;
    // Rows stay intact as a table; prose footers use the caller's width.
    lines.push(
      `  ${safeRiskText(`${review.registry}:${review.name} ${review.currentVersion} -> ${review.targetVersion} (${review.versionDelta})`)} | ${formatRiskTierCount(c, "must_act", "act")} | ${formatRiskTierCount(c, "should_know", "know")} | ${c.riskCoverage.itemsUnclassified} too long to classify | versions: ${riskCoverageText(c)} | ${c.riskCoverage.unitsNoImpact} labeled no impact${deprecation ? ` | ${deprecation}` : ""} | ${security} | ${transitiveText} | ${review.compatibility?.peerDependencyChanges.length ?? "not checked"} peer dependency changes | ${review.compatibility?.notes.length ?? "not checked"} compatibility notes | ${dependencyCount ?? "not checked"} direct dependency changes | ${issueCount ?? "not checked"} dependency issues | ${review.unknowns.length} unknowns`,
    );
    if (!options.verbose) {
      lines.push(
        ...formatReviewLifecycle(review, width - 4, options, true).map(
          (line) => `    ${line}`,
        ),
      );
      appendCompactTargetAdvisories(
        lines,
        target?.advisories ?? [],
        width,
        publicationLinks,
      );
      appendOpenLinkedChanges(
        lines,
        {
          current: sideObservations(review.security, "current"),
          target: sideObservations(review.security, "target"),
        },
        linkedReleases(review),
        options.surface ?? "cli",
        width,
        "    ",
      );
      lines.push(...formatMigrationGuides(review, options, "    "));
    }
    if (!options.verbose && c.riskCoverage.versionsNotAssessed > 0) {
      const retry = buildChangelogRetry(
        `${review.registry}:${review.name}@${review.targetVersion}`,
      );
      appendWrappedText(
        lines,
        "    ",
        INCOMPLETE_CHANGELOG_ANALYSIS,
        width,
        "    ",
      );
      lines.push(
        `    For the target release, retry later with ${formatChangelogRetry(retry, options.surface)}`,
      );
    }
    for (const detail of options.verbose ? [] : (review.unknownDetails ?? [])) {
      appendWrappedText(
        lines,
        "    Unknown: ",
        coverageGapText(detail),
        width,
        "      ",
      );
    }
  }
  appendWrappedText(
    lines,
    "  ",
    "Counts separate backend-confident statements from uncertain ones; ranking uses only confident action totals. Totals cover the whole range independently of the detailed statement filter.",
    width,
    "  ",
  );
  appendWrappedText(
    lines,
    "  ",
    "Counts reflect available agent classifications. Missing or unparseable notes are not evidence of no risk. Use verbose for full per-package quotes and evidence.",
    width,
    "  ",
  );
  return lines;
}

type ReviewObservations = Record<"current" | "target", SideObservation[]>;

type LinkedReleases = Record<"current" | "target", string>;

function linkedReleases(
  review: Pick<
    UpgradeReview,
    "registry" | "name" | "currentVersion" | "targetVersion"
  >,
): LinkedReleases {
  return {
    current: linkedRelease(review.registry, review.name, review.currentVersion),
    target: linkedRelease(review.registry, review.name, review.targetVersion),
  };
}

function appendCompactTargetAdvisories(
  lines: string[],
  advisories: UpgradeAdvisorySummary[],
  width: number,
  publicationLinks: AdvisoryPublicationLinks,
): void {
  if (advisories.length === 0) return;
  const preview = [...advisories]
    .sort(compareAdvisories)
    .slice(0, 2)
    .map((advisory) => {
      const source = publicationLinks.references(
        advisory.id,
        advisory.advisoryPublications,
        1,
      );
      return safeRiskText(formatAdvisoryPrefix(advisory)) + source;
    });
  const more = advisories.length - preview.length;
  appendWrappedText(
    lines,
    "    Open on target: ",
    `${preview.join(", ")}${more > 0 ? ` (+${more} more confirmed)` : ""}`,
    width,
    "      ",
  );
}

/**
 * Compact text names linked changes only on advisories not confirmed on that
 * side: beside a confirmed finding they would read as a fix.
 */
function appendOpenLinkedChanges(
  lines: string[],
  observations: ReviewObservations,
  releases: LinkedReleases,
  surface: "cli" | "mcp",
  width: number,
  indent = "  ",
): void {
  const rows = (["current", "target"] as const).flatMap((side) =>
    observations[side].flatMap((observation) =>
      observation.open
        ? linkedChangeRows(observation.containedChanges, observation, {
            release: releases[side],
            verbose: false,
            assessment: "open",
          }).map(({ text }) =>
            observation.id
              ? `${sanitizeTerminalText(observation.id)}: ${text}`
              : text,
          )
        : [],
    ),
  );
  for (const row of rows.slice(0, 2))
    appendWrappedText(lines, indent, row, width, `${indent}  `);
  if (rows.length > 2)
    appendWrappedText(
      lines,
      indent,
      `+${rows.length - 2} more linked changes. Details: ${surface === "mcp" ? "verbose=true" : "--verbose"}`,
      width,
      `${indent}  `,
    );
}

function advisorySortScore(advisory: UpgradeAdvisorySummary): number {
  if (typeof advisory.severity === "number") return advisory.severity;
  const label = advisory.severityLabel?.toLowerCase();
  return label && Object.hasOwn(SEVERITY_LABEL_TO_CVSS, label)
    ? SEVERITY_LABEL_TO_CVSS[label as SeverityLabel]
    : -1;
}

function formatCompatibilitySection(
  compatibility: UpgradeCompatibility,
  options: FormatPackageUpgradeReviewTerminalOptions,
): string[] {
  if (
    compatibility.peerDependencyChanges.length === 0 &&
    compatibility.notes.length === 0
  )
    return [];
  const width = normaliseTerminalWidth(options.terminalWidth);
  const lines = [sectionTitle("Compatibility", options.useColors === true)];
  if (compatibility.peerDependencyChanges.length > 0) {
    lines.push("  Peer dependency changes");
    const limit = options.verbose ? Number.POSITIVE_INFINITY : 10;
    for (const change of compatibility.peerDependencyChanges.slice(0, limit)) {
      appendWrappedText(lines, "    - ", change, width, "      ");
    }
    const remaining = compatibility.peerDependencyChanges.length - limit;
    if (remaining > 0)
      lines.push(`    - ... +${remaining} more with verbose output`);
  }
  for (const note of compatibility.notes) {
    appendWrappedText(lines, "  Note: ", note, width, "        ");
  }
  return lines;
}

function formatDependencyChangesSection(
  changes: UpgradeDependencyChanges,
  options: FormatPackageUpgradeReviewTerminalOptions,
): string[] {
  const useColors = options.useColors === true;
  const lines = [sectionTitle("Dependencies", useColors)];
  lines.push(
    `  Direct: ${changes.direct.added.length} added | ${changes.direct.removed.length} removed | ${changes.direct.changed.length} changed`,
  );
  lines.push(...formatDependencyChangeGroup("Direct", changes.direct, options));
  lines.push(
    `  Transitive: ${changes.transitive.added.length} added | ${changes.transitive.removed.length} removed | ${changes.transitive.changed.length} changed`,
  );
  if (options.verbose) {
    lines.push(
      ...formatDependencyChangeGroup("Transitive", changes.transitive, options),
    );
  } else if (hasDependencyChangeGroupItems(changes.transitive)) {
    lines.push(
      "  More transitive dependency details are available with verbose output.",
    );
  }
  return lines;
}

function hasDependencyChangeGroupItems(
  group: UpgradeDependencyChangeGroup,
): boolean {
  return (
    group.added.length > 0 ||
    group.removed.length > 0 ||
    group.changed.length > 0
  );
}

function formatDependencyChangeGroup(
  scope: "Direct" | "Transitive",
  group: UpgradeDependencyChangeGroup,
  options: FormatPackageUpgradeReviewTerminalOptions,
): string[] {
  const lines: string[] = [];
  const limit = options.verbose ? Number.POSITIVE_INFINITY : 5;
  appendChangeLines(lines, `${scope} added`, group.added, limit);
  appendChangeLines(lines, `${scope} removed`, group.removed, limit);
  appendChangeLines(lines, `${scope} changed`, group.changed, limit);
  return lines;
}

function appendChangeLines(
  lines: string[],
  label: string,
  items: UpgradeDependencyChangeItem[],
  limit: number,
): void {
  if (items.length === 0) return;
  const sample = items.slice(0, limit).map(formatDependencyChangeItem);
  const more = items.length > limit ? ` (+${items.length - limit} more)` : "";
  lines.push(`  ${label}${more ? `${more} with verbose output` : ""}`);
  for (const item of sample) lines.push(`    - ${item}`);
}

function formatDependencyIssuesSection(
  issues: UpgradeDependencyIssues,
  options: FormatPackageUpgradeReviewTerminalOptions,
): string[] {
  const introduced =
    issues.introducedDeprecated.length +
    issues.introducedDuplicates.length +
    issues.introducedConflicts.length +
    issues.introducedOutdated.length;
  const useColors = options.useColors === true;
  const limit = options.verbose ? Number.POSITIVE_INFINITY : 5;
  const lines = [sectionTitle("Dependency issues", useColors)];
  if (introduced === 0) {
    lines.push(
      `  none introduced | current total: ${issues.currentTotal} | target total: ${issues.targetTotal}`,
    );
    return lines;
  }
  lines.push(
    attentionLine(
      `  ${introduced} introduced | current total: ${issues.currentTotal} | target total: ${issues.targetTotal}`,
      useColors,
    ),
  );
  appendStringList(
    lines,
    "Introduced deprecated",
    issues.introducedDeprecated,
    limit,
    useColors,
  );
  appendStringList(
    lines,
    "Introduced duplicates",
    issues.introducedDuplicates,
    limit,
    useColors,
  );
  appendStringList(
    lines,
    "Introduced conflicts",
    issues.introducedConflicts,
    limit,
    useColors,
  );
  appendStringList(
    lines,
    "Introduced outdated",
    issues.introducedOutdated,
    limit,
    useColors,
  );
  return lines;
}

function appendStringList(
  lines: string[],
  label: string,
  items: string[],
  limit: number,
  useColors: boolean,
): void {
  if (items.length === 0) return;
  lines.push(attentionLine(`  ${label}`, useColors));
  for (const item of items.slice(0, limit)) lines.push(`    - ${item}`);
  const remaining = items.length - limit;
  if (remaining > 0)
    lines.push(`    - ... +${remaining} more with verbose output`);
}

function attentionLine(text: string, useColors: boolean): string {
  return colorize(text, "yellow", useColors);
}

function formatDependencyChangeItem(item: UpgradeDependencyChangeItem): string {
  const name = item.registry ? `${item.registry}:${item.name}` : item.name;
  const from = item.fromVersions?.join("|") ?? "";
  const to = item.toVersions?.join("|") ?? "";
  if (from && to && from !== to) return `${name} ${from} -> ${to}`;
  if (to) return `${name}@${to}`;
  if (from) return `${name}@${from}`;
  return name;
}

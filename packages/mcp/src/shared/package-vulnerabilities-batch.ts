import {
  type AdvisoryPublication,
  MalformedPackageIntelligenceResponseError,
  type PackageIntelligenceService,
  toPkgseerRegistry,
  toPkgseerRegistryLowercase,
  VULNERABILITY_BATCH_LIMIT,
  type VulnerabilityBatchAssessment,
  type VulnerabilityBatchParams,
} from "@githits/core-internal";
import {
  affectedOutcome,
  affectedVersion,
  compactCoverageIds,
  formatCompactCoverage,
  formatComponentCoverage,
  formatReportChecks,
  formatVerboseCoverage,
  noneConfirmed,
  noneKnown,
  packageAssessed,
  placeComponentChecks,
  placeListedChecks,
  replacedByComponentRow,
  splitReportChecks,
  uncheckedPackage,
  undecidedComponentRows,
  undecidedCoverageGaps,
  undecidedStatement,
  undecidedStatementLines,
  wrapCoverageLines,
} from "./advisory-coverage.js";
import {
  AdvisoryPublicationLinks,
  primaryPublication,
} from "./advisory-publication-links.js";
import { severitySpread, vulnSeverityLabel } from "./bundled-severity.js";
import {
  describedUpgradePaths,
  packageUpgradeSentence,
  unpublishedPathNotice,
} from "./bundled-upgrades.js";
import { detailedOrigins } from "./distribution-origin.js";
import { normaliseFindingAnalysis } from "./finding-analysis.js";
import type { MappedError } from "./mapped-error.js";
import { formatMappedErrorText } from "./mapped-error-text.js";
import { mapPackageIntelligenceError } from "./package-intelligence-error-map.js";
import {
  buildLifecyclePayload,
  formatVulnerabilityLifecycle,
} from "./package-lifecycle-response.js";
import { InvalidPackageSpecError, parsePackageSpec } from "./package-spec.js";
import {
  advisoryNames,
  batchBundledLines,
  batchRelatedAdvisories,
  formatAdvisoryBlocks,
  groupSeverities,
  isPlaceholderSummary,
  type LeanAdvisory,
  OPTIONAL_BUNDLED_FEATURE,
  packageSpread,
  portAssessmentWarning,
  relatedAdvisoryLines,
  upgradeReviewAction,
} from "./package-vulnerabilities-response.js";
import {
  possiblyAffectedIds,
  possiblyAffectedLines,
  possiblyAffectedListed,
  possiblyAffectedListing,
  possiblyAffectedReasons,
} from "./possibly-affected.js";
import { serviceRequestArgs } from "./service-request-args.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";
import { upstreamAdvisoryLines } from "./upstream-advisories.js";
import { withVersionRefRecovery } from "./version-ref-recovery.js";
import {
  assessmentExplanations,
  disputedExclusionCall,
  disputedExclusionLines,
  incompleteAssessment,
  releaseReasons,
  reviewedFixNotice,
  reviewedFixPointer,
  verboseReportCall,
} from "./vulnerability-assessment.js";

interface Batch {
  labels: readonly string[];
  params: VulnerabilityBatchParams;
}

interface Options {
  severity?: string;
  scope?: string;
  includeWithdrawn?: boolean;
  details?: boolean;
  transitive?: boolean;
  verbose?: boolean;
  json?: boolean;
}

/** Preserve every submitted position. The backend owns exact registry matching. */
export function prepareVulnerabilityBatch(
  labels: readonly string[],
  options: Options,
): Batch {
  if (!labels.length || labels.length > VULNERABILITY_BATCH_LIMIT)
    throw new InvalidPackageSpecError(
      `Vulnerability batches accept 1 to ${VULNERABILITY_BATCH_LIMIT} targets.`,
    );
  if (
    options.severity !== undefined ||
    options.scope !== undefined ||
    options.includeWithdrawn ||
    options.details ||
    options.transitive
  )
    throw new InvalidPackageSpecError(
      "Only verbose and JSON output apply to vulnerability batches. Use one target for filters, details or dependency checks.",
    );
  const targets = labels.map((label) => {
    const spec = label.trim();
    const missing = (): InvalidPackageSpecError =>
      new InvalidPackageSpecError(
        `Expected registry:name@version with an exact version for '${label}'.`,
      );
    if (spec.endsWith("@")) throw missing();
    const { registry, name, version } = parsePackageSpec(spec);
    if (!version?.trim() || !name.trim()) throw missing();
    return {
      registry: toPkgseerRegistry(registry),
      name: name.trim(),
      version: version.trim(),
    };
  });
  return {
    labels,
    params: {
      targets,
      format: options.json ? "json" : "text",
      verbose: !!options.verbose,
    },
  };
}

function complete(a: VulnerabilityBatchAssessment): boolean {
  return (
    (a.assessmentStatus === "affected" ||
      a.assessmentStatus === "non_affecting") &&
    a.version !== null &&
    a.assessmentComplete &&
    !a.coverageGaps.length &&
    !a.unknownVulnerabilityCount &&
    a.findings.every((f) => f.assessmentComplete)
  );
}

/**
 * Whether the summary can say that a target has no known advisories. As in a
 * single report, a complete assessment does not cover advisories that are open
 * for a bundled component. A batch lists every other open one as a gap.
 */
function clear(a: VulnerabilityBatchAssessment): boolean {
  return (
    complete(a) && !undecidedComponentRows(a.componentCoverage ?? []).length
  );
}

type BatchFinding = VulnerabilityBatchAssessment["findings"][number];

const BATCH_INDENT = "  ";

/** Batch findings carry only the facts the shared advisory block renders. */
function batchAdvisory(
  f: BatchFinding,
  disputed: boolean,
  matched: readonly string[] | undefined,
): LeanAdvisory {
  const title = f.summary?.trim().replace(/\s+/g, " ");
  const severityLabel = vulnSeverityLabel(f.severityScore);
  const fixes = f.fixedInVersions ?? [];
  const analysis = normaliseFindingAnalysis(f.analysis);
  return {
    id: f.osvId,
    ...(analysis ? { analysis } : {}),
    ...(f.analysisError ? { analysisError: f.analysisError } : {}),
    ...(f.aliases?.length ? { aliases: f.aliases } : {}),
    ...(title && !isPlaceholderSummary(title) ? { summary: title } : {}),
    ...(severityLabel && f.severityScore !== null
      ? { severity: f.severityScore, severityLabel }
      : {}),
    ...(f.isMalicious ? { isMalicious: true } : {}),
    assessmentStatus: f.assessmentStatus.toUpperCase(),
    assessmentComplete: f.assessmentComplete,
    ...(disputed ? { assessmentReasons: ["REVIEWED_FIX_DISAGREEMENT"] } : {}),
    fixEvidence: fixes.length ? "source_reported" : "not_reported",
    ...(fixes.length ? { fixedIn: fixes } : {}),
    ...(matched?.length ? { matchedAffectedVersionRanges: [...matched] } : {}),
    advisoryPublications: publications(f),
  };
}

/** The single report's publication shape, keyed to the finding's own ID. */
function publications(f: BatchFinding): AdvisoryPublication[] {
  return f.advisoryPublications.flatMap((p) =>
    p.originalId
      ? [
          {
            advisoryId: f.osvId,
            originalId: p.originalId,
            sourcePublisher: p.sourcePublisher.toUpperCase(),
            url: p.url,
          },
        ]
      : [],
  );
}

/** The shared block cites every publication; the source URL covers findings without one. */
function sourceLines(f: BatchFinding): string[] {
  return primaryPublication(f.osvId, publications(f))
    ? []
    : [`    ${sanitizeTerminalText(f.sourceUrl)}`];
}

/** Severity counts, unless an older service gives no severity per advisory. */
function batchSpread(
  groups: NonNullable<VulnerabilityBatchAssessment["bundledAdvisoryGroups"]>,
): string | undefined {
  return groups.every((group) => group.componentAdvisories)
    ? severitySpread(groups.flatMap(groupSeverities))
    : undefined;
}

function indent(text: string): string[] {
  return text.split("\n").map((line) => (line ? BATCH_INDENT + line : line));
}

function assessmentLines(
  a: VulnerabilityBatchAssessment,
  target: VulnerabilityBatchParams["targets"][number],
  surface: "cli" | "mcp",
  verbose: boolean,
  width: number,
  position: number,
  links: AdvisoryPublicationLinks,
  excerpts?: Map<string, number>,
): string[] {
  // Target bodies indent under their heading; findings keep the report's own indent.
  const bodyWidth = Math.max(20, width - BATCH_INDENT.length);
  const requested = target.version;
  const lines: string[] = [];
  if (a.version === null) lines.push("Inspected version unconfirmed.");
  else if (a.version !== requested)
    lines.push(`Inspected version: ${a.version}`);
  const bundled = !!a.bundledAdvisoryGroups?.length;
  const bundledOnly =
    a.assessmentStatus === "affected" &&
    bundled &&
    !a.affectedVulnerabilityCount;
  const incomplete = !complete(a);
  const rows = a.componentCoverage ?? [];
  const gaps = undecidedCoverageGaps(a.coverageGaps);
  const bundledIds =
    a.bundledAdvisoryGroups?.flatMap((group) => group.advisoryIds) ?? [];
  const confirmed = a.affectedVulnerabilityCount > 0 || bundledIds.length > 0;
  const affected = a.findings.filter((f) => f.assessmentStatus === "affected");
  const { advisoryGaps: open, reportChecks } = splitReportChecks(gaps);
  const placed = placeListedChecks(
    open,
    a.findings.map((f) =>
      f.assessmentStatus === "unknown"
        ? advisoryNames({ id: f.osvId, aliases: f.aliases })
        : [],
    ),
    verbose,
  );
  // Batch findings have no heading for a reason that several share.
  const listedChecks = placed.shared.length ? undefined : placed;
  const relatedRows = batchRelatedAdvisories(
    a.relatedAdvisories?.entries ?? [],
  );
  const related = placeListedChecks(
    listedChecks?.rest ?? open,
    relatedRows.map(advisoryNames),
    verbose,
  );
  const advisoryGaps = related.rest;
  const matched = new Map(
    a.affectedAdvisories?.entries.flatMap((row) =>
      row.osvId ? [[row.osvId, row.matchedAffectedVersionRanges] as const] : [],
    ),
  );
  // A failed page leaves out details, never an affected advisory.
  const unread = [
    ...(a.affectedAdvisories?.complete === false
      ? [
          ...(verbose && bundled ? ["advisory titles"] : []),
          ...(affected.length ? ["matched version ranges"] : []),
        ]
      : []),
    ...(a.relatedAdvisories?.complete === false ? ["related advisories"] : []),
  ];
  const possibleIds = possiblyAffectedIds(rows);
  const possible = possibleIds.length;
  const listing = possiblyAffectedListing(verbose);
  const confirmedIds = [
    ...bundledIds,
    ...affected.flatMap((f) =>
      advisoryNames({ id: f.osvId, aliases: f.aliases }),
    ),
  ];
  const statement = undecidedStatement(rows, {
    confirmed: confirmedIds,
    unknownConfirmed: affected.length !== a.affectedVulnerabilityCount,
    // With nothing confirmed the statement is in the opening, above the list.
    listed: [
      ...possibleIds,
      ...(verbose || !confirmed ? [] : compactCoverageIds(advisoryGaps, rows)),
    ],
    groups: a.bundledAdvisoryGroups ?? [],
    verbose,
  });
  const undecidedText = undecidedStatementLines(
    statement,
    verboseReportCall({ ...target, version: a.version ?? requested }, surface),
    gaps.filter((gap) => replacedByComponentRow(gap, rows)),
    surface,
    possiblyAffectedListed(possible, listing),
  );
  // Without a statement the call is only about the possibly affected ones.
  const possibleCommand =
    possible && confirmed && !verbose && !undecidedText.sentence
      ? undecidedText.command
      : undefined;
  const outcome = affectedOutcome({
    direct: a.affectedVulnerabilityCount,
    directChecked: packageAssessed(a.version, a.assessmentStatus),
    directSpread:
      affected.length === a.affectedVulnerabilityCount
        ? packageSpread(affected)
        : undefined,
    bundledIds,
    bundledSpread: batchSpread(a.bundledAdvisoryGroups ?? []),
    undecided: verbose || confirmed ? statement : undecidedText.sentence,
    possible,
  });
  const checks = placeComponentChecks(
    reportChecks,
    rows,
    a.bundledAdvisoryGroups ?? [],
    verbose,
  );
  const bundledText = batchBundledLines(
    target,
    a,
    verbose,
    surface,
    checks.affected,
    advisoryGaps,
  );
  if (outcome) lines.push(outcome);
  if (bundledText.upgrade)
    lines.push(...bundledText.upgrade.sentence.split("\n"));
  // The bundled sentence already names these, unless it is per platform.
  const stated = a.bundledUpgradeGuidance?.candidates.flatMap((candidate) =>
    bundledText.upgrade &&
    !bundledText.upgrade.scoped &&
    candidate.status.toLowerCase() === "verified"
      ? candidate.version
      : [],
  );
  const paths = describedUpgradePaths(a);
  const packageUpgrade = packageUpgradeSentence({
    version: a.version,
    paths,
    stated,
    direct: a.affectedVulnerabilityCount,
    bundled: bundledIds.length > 0,
  });
  if (packageUpgrade) lines.push(packageUpgrade);
  const unpublished = unpublishedPathNotice(paths);
  if (unpublished) lines.push(unpublished);
  // With nothing confirmed the outcome holds the statement.
  if (!confirmed && !verbose && undecidedText.command)
    lines.push(undecidedText.command);
  if (bundledOnly) {
    const optional = a.bundledAdvisoryGroups?.every((group) =>
      group.uncertaintyFlags.includes(OPTIONAL_BUNDLED_FEATURE),
    );
    if (optional)
      lines.push(
        "Affected through bundled code if an affected optional feature is enabled.",
      );
  }
  if (a.assessmentStatus === "unsupported")
    lines.push(uncheckedPackage(true, bundled || !!statement || possible > 0));
  else if (a.assessmentStatus === "not_assessed")
    lines.push(uncheckedPackage(false, bundled || !!statement || possible > 0));
  else if (outcome || incomplete) {
    // The outcome above already counts the affected.
    const unknown = a.unknownVulnerabilityCount;
    if (!outcome)
      lines.push(
        a.upstreamAdvisories?.entries.length
          ? portAssessmentWarning
          : noneConfirmed,
      );
    if (unknown)
      lines.push(
        `${unknown} package ${unknown === 1 ? "advisory" : "advisories"} undecided.`,
      );
  } else
    lines.push(
      a.assessmentStatus === "non_affecting" ? noneKnown : affectedVersion,
    );
  const raw = a.lifecycle ?? undefined;
  const notice = formatVulnerabilityLifecycle(
    raw,
    buildLifecyclePayload(raw),
    a.version ?? undefined,
    bodyWidth,
    verbose,
    surface,
  );
  const summaryEnd = lines.length;
  lines.push(
    ...upstreamAdvisoryLines(a.upstreamAdvisories, excerpts, position),
  );
  const disagreement = reviewedFixNotice(a.assessmentReasons);
  const matches = (finding: BatchFinding): boolean =>
    finding.assessmentStatus === "affected" &&
    a.version !== null &&
    !!finding.fixedInVersions?.includes(a.version);
  const undecided = verbose
    ? [
        ...formatComponentCoverage(rows, {
          gaps: [...checks.undecided, ...advisoryGaps],
          statement: possiblyAffectedReasons(statement, possible),
          gapOrigins: detailedOrigins(gaps),
          groups: a.bundledAdvisoryGroups,
          patchCaveat: true,
          possibleListed: listing === "all",
        }),
      ]
    : formatCompactCoverage(advisoryGaps, rows, surface);
  const verboseGaps = verbose
    ? formatVerboseCoverage(advisoryGaps, rows, surface)
    : [];
  const releaseChecks = formatReportChecks(checks.rest, verbose);
  const reasons =
    verbose || !gaps.length
      ? assessmentExplanations(releaseReasons(a.assessmentReasons, open), [
          ...gaps,
          ...rows,
        ])
      : [];
  lines.push(...reasons.map((reason) => `${reason}.`));
  // Some line has to say what the missing part of an incomplete result is.
  if (
    incomplete &&
    a.version !== null &&
    !["unsupported", "not_assessed"].includes(a.assessmentStatus) &&
    !a.unknownVulnerabilityCount &&
    a.findings.every((f) => f.assessmentComplete) &&
    !disagreement &&
    !reasons.length &&
    !statement &&
    !possible &&
    !undecided.length &&
    !related.shared.length &&
    !related.reasons.some(Boolean) &&
    !verboseGaps.length &&
    !releaseChecks.length &&
    !checks.affected.length
  )
    lines.push(`${incompleteAssessment}.`);
  const wrap = (line: string): string[] =>
    wrapCoverageLines(line, (part, hang) =>
      wrapTerminalProse(sanitizeTerminalText(part), bodyWidth, hang),
    );
  const head = lines.map((line) => wrap(line).join("\n"));
  if (disagreement && !a.findings.some(matches)) {
    head.splice(
      summaryEnd,
      0,
      reviewedFixPointer(
        { ...target, version: a.version ?? requested },
        surface,
        bodyWidth,
      ),
    );
  }
  const disputed = a.nonAffectingDisagreementCount ?? 0;
  if (disputed > 0) {
    const version = a.version ?? requested;
    head.splice(
      summaryEnd,
      0,
      disputedExclusionLines(disputed, version, bodyWidth, {
        call: disputedExclusionCall({ ...target, version }, surface),
      }).join("\n"),
    );
  }
  if (notice) {
    const separator = head.length > summaryEnd ? [""] : [];
    head.splice(
      summaryEnd,
      0,
      "",
      ...notice
        .split("\n")
        .flatMap((line) =>
          wrapTerminalProse(sanitizeTerminalText(line), bodyWidth),
        ),
      ...separator,
    );
  }
  const listed = formatAdvisoryBlocks(
    a.findings.map((f, index) => ({
      advisory: {
        ...batchAdvisory(f, !!disagreement && matches(f), matched.get(f.osvId)),
        check: listedChecks?.reasons[index],
      },
      concise: f.assessmentStatus === "affected",
    })),
    verbose,
    surface,
    width,
    links,
  );
  // Rows are located by ID; full blocks also name a source without a publication.
  const findings = listed.rows
    ? [listed.blocks.flatMap(({ lines }) => lines)]
    : listed.blocks.map(({ lines, index }) => [
        ...lines,
        ...sourceLines(a.findings[index] as BatchFinding),
      ]);
  const tail = bundledText.findings.flatMap(wrap);
  // As in a single report: an upgrade to review, or an affected package.
  const reviewTarget = bundledText.upgrade?.reviewTarget;
  const review =
    a.version !== null &&
    (a.upgradePaths.length > 0 || reviewTarget || affected.length > 0)
      ? upgradeReviewAction(
          {
            registry: toPkgseerRegistryLowercase(target.registry),
            name: target.name,
            version: a.version,
            upgradePaths: a.upgradePaths,
          },
          surface,
          reviewTarget,
          stated,
        )
      : undefined;
  const sections = (parts: readonly (readonly string[])[]): string[] =>
    parts.flatMap((section) =>
      section.length ? ["", ...section.flatMap(wrap).flatMap(indent)] : [],
    );
  return [
    ...head.flatMap(indent),
    // The upgrade review leads the findings, as in a single report.
    ...(review ? ["", ...indent(review)] : []),
    ...findings.flatMap((block) => ["", ...block]),
    ...(tail.length ? [""] : []),
    ...tail.flatMap(indent),
    // Undecided advisories follow every finding and upgrade verdict.
    ...sections([
      // Batches take no severity filter.
      possiblyAffectedLines(rows, {
        groups: a.bundledAdvisoryGroups ?? [],
        confirmed: confirmedIds,
        listing,
        above: bundledText.findings.join("\n"),
        command: possibleCommand,
      }),
    ]),
    ...(relatedRows.length
      ? [
          "",
          ...indent(
            relatedAdvisoryLines(relatedRows, related, {
              verbose,
              surface,
              terminalWidth: bodyWidth,
              links,
            }).join("\n"),
          ),
        ]
      : []),
    ...sections([
      undecided,
      verboseGaps,
      confirmed && !verbose
        ? [
            undecidedText.sentence,
            possibleCommand ? undefined : undecidedText.command,
          ].flatMap((line) => line ?? [])
        : [],
      releaseChecks,
      ...bundledText.upgradeChecks,
      unread.length
        ? [
            `Some details could not be loaded: ${unread.join(", ")}. Try this target again.`,
          ]
        : [],
    ]),
  ];
}

/** How many targets are affected, then how many results are incomplete. */
function batchSummary(items: readonly BatchItem[]): string {
  const total = items.length;
  const assessments = items.flatMap((item) =>
    "error" in item ? [] : [item.assessment],
  );
  const failed = total - assessments.length;
  const targets = total === 1 ? "target" : "targets";
  if (failed === total)
    return `Vulnerability assessments incomplete: all ${total} lookups failed.`;
  const affected = assessments.filter(
    (a) =>
      a.assessmentStatus === "affected" ||
      a.affectedVulnerabilityCount > 0 ||
      !!a.bundledAdvisoryGroups?.length,
  );
  const rest = assessments.filter((a) => !affected.includes(a));
  const cleared = rest.filter(clear).length;
  const unchecked = rest.filter((a) =>
    ["unsupported", "not_assessed"].includes(a.assessmentStatus),
  ).length;
  const unconfirmed = rest.length - cleared - unchecked;
  const outcomes = [
    `Vulnerabilities: ${affected.length} of ${total} ${targets} affected`,
    cleared && `${cleared} with no known advisories`,
    unconfirmed && `${unconfirmed} with none confirmed`,
    unchecked && `${unchecked} not checked`,
  ].filter(Boolean);
  const incomplete = assessments.filter((a) => !complete(a)).length;
  return `${[
    outcomes.join(", "),
    incomplete &&
      `${incomplete} ${incomplete === 1 ? "assessment" : "assessments"} incomplete`,
    failed && `${failed} ${failed === 1 ? "lookup" : "lookups"} failed`,
  ]
    .filter(Boolean)
    .join("; ")}.`;
}

type BatchItem = Awaited<
  ReturnType<
    NonNullable<PackageIntelligenceService["packageVulnerabilitiesBatch"]>
  >
>[number];

interface RenderOptions {
  surface: "cli" | "mcp";
  width?: number;
  mapError?: (error: unknown) => MappedError;
  signal?: AbortSignal;
}

export async function renderVulnerabilityBatch(
  service: PackageIntelligenceService,
  { labels, params }: Batch,
  options: RenderOptions,
): Promise<{ output: string; failed: number }> {
  if (!service.packageVulnerabilitiesBatch)
    throw new InvalidPackageSpecError(
      "Vulnerability batches are unavailable in this host. Use a single target.",
    );
  const items = await service.packageVulnerabilitiesBatch(
    params,
    ...serviceRequestArgs(options.signal),
  );
  const total = labels.length;
  if (items.length !== total)
    throw new MalformedPackageIntelligenceResponseError(
      "Expected one vulnerability result per target.",
    );
  const { format, verbose } = params;
  const json = format === "json";
  let failed = 0;
  const excerpts = json || verbose ? undefined : new Map<string, number>();
  // One numbered sources section for the batch, as in single reports.
  const links = new AdvisoryPublicationLinks();
  const results = items.map((item, i) => {
    const target = labels[i] as string;
    const heading = `[${i + 1}] ${sanitizeTerminalText(target)}`;
    if ("error" in item) {
      failed++;
      const argv = ["pkg", "vulns", target];
      if (verbose) argv.push("--verbose");
      if (json) argv.push("--json");
      const error = withVersionRefRecovery(
        (options.mapError ?? mapPackageIntelligenceError)(item.error),
        options.surface === "cli"
          ? { syntax: "cli", argv }
          : {
              syntax: "mcp",
              tool: "pkg_vulns",
              args: { targets: [target], verbose, format },
            },
      );
      if (json)
        return {
          target,
          error: error.message,
          code: error.code,
          retryable: error.retryable ?? false,
          details: error.details ?? {},
        };
      return [
        heading,
        ...indent(
          formatMappedErrorText(error, {
            width: Math.max(20, (options.width ?? 80) - BATCH_INDENT.length),
          }),
        ),
      ].join("\n");
    }
    const { assessment } = item;
    if (json) {
      const { lifecycle: raw, findings, ...rest } = assessment;
      const lifecycle = buildLifecyclePayload(raw ?? undefined, verbose);
      const facts = {
        ...rest,
        // Verbose JSON carries the analysis as returned; compact JSON trims it.
        findings: verbose
          ? findings
          : findings.map(({ analysis, ...finding }) => {
              const normalised = normaliseFindingAnalysis(analysis);
              return normalised
                ? { ...finding, analysis: normalised }
                : finding;
            }),
      };
      return {
        target,
        assessment: lifecycle ? { ...facts, lifecycle } : facts,
      };
    }
    return [
      heading,
      ...assessmentLines(
        assessment,
        params.targets[i] as VulnerabilityBatchParams["targets"][number],
        options.surface,
        verbose,
        options.width ?? 80,
        i + 1,
        links,
        excerpts,
      ),
    ].join("\n");
  });
  const sources = links.format(options.width ?? 80);
  const output = json
    ? JSON.stringify({ results })
    : [
        wrapTerminalProse(batchSummary(items), options.width).join("\n"),
        ...results,
        ...(sources.length ? [sources.join("\n")] : []),
      ].join("\n\n");
  return { output, failed };
}

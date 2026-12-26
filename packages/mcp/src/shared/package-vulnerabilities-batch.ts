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
  bundledOutcome,
  formatCompactCoverage,
  formatComponentCoverage,
  formatReportChecks,
  formatVerboseCoverageGaps,
  packageAssessed,
  placeComponentChecks,
  splitReportChecks,
  undecidedComponentRows,
  undecidedCoverageGaps,
  wrapCoverageLines,
} from "./advisory-coverage.js";
import {
  AdvisoryPublicationLinks,
  primaryPublication,
} from "./advisory-publication-links.js";
import { coordinateKey, detailedOrigins } from "./distribution-origin.js";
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
  batchBundledLines,
  formatAdvisoryBlocks,
  isPlaceholderSummary,
  type LeanAdvisory,
  OPTIONAL_BUNDLED_FEATURE,
  upgradeReviewAction,
  vulnSeverityLabel,
} from "./package-vulnerabilities-response.js";
import { serviceRequestArgs } from "./service-request-args.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";
import { upstreamAdvisoryLines } from "./upstream-advisories.js";
import { withVersionRefRecovery } from "./version-ref-recovery.js";
import {
  assessmentExplanations,
  disputedExclusionCall,
  disputedExclusionLines,
  incompleteAssessment,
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

type BatchFinding = VulnerabilityBatchAssessment["findings"][number];

const BATCH_INDENT = "  ";
const BREAKDOWN_ORDER = [
  "MALWARE",
  "critical",
  "high",
  "medium",
  "low",
  "unrated",
] as const;

/** Batch findings carry only the facts the shared advisory block renders. */
function batchAdvisory(f: BatchFinding, disputed: boolean): LeanAdvisory {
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

function findingBreakdown(findings: readonly BatchFinding[]): string {
  if (findings.length < 2) return "";
  const counts = new Map<string, number>();
  for (const f of findings) {
    const key = f.isMalicious
      ? "MALWARE"
      : (vulnSeverityLabel(f.severityScore) ?? "unrated");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = BREAKDOWN_ORDER.flatMap((key) =>
    counts.get(key) ? [`${counts.get(key)} ${key}`] : [],
  );
  return parts.join(", ");
}

/**
 * The one bundled candidate worth reviewing: it fixes an installed component
 * with a verified or partial verdict and no platform requirement.
 */
function bundledReviewTarget(
  guidance: VulnerabilityBatchAssessment["bundledUpgradeGuidance"],
): string | undefined {
  const reviewable = (guidance?.candidates ?? []).filter(
    (candidate) =>
      ["verified", "partial"].includes(candidate.status.toLowerCase()) &&
      !candidate.requiredGlibcVersion &&
      candidate.components.some((component) => component.fixesComponent),
  );
  return reviewable.length === 1 ? reviewable[0]?.version : undefined;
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
  const breakdown = findingBreakdown(a.findings);
  const incomplete = !complete(a);
  const outcome = bundledOutcome({
    direct: a.affectedVulnerabilityCount,
    directChecked: packageAssessed(a.version, a.assessmentStatus),
    bundledIds:
      a.bundledAdvisoryGroups?.flatMap((group) => group.advisoryIds) ?? [],
    rows: undecidedComponentRows(a.componentCoverage ?? []),
  });
  if (outcome) lines.push(outcome);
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
    lines.push("Direct vulnerability assessment unsupported.");
  else if (a.assessmentStatus === "not_assessed")
    lines.push("Direct vulnerability assessment unavailable.");
  else if (outcome || incomplete) {
    // The outcome above already counts the affected.
    const counts = [
      outcome ? undefined : `${a.affectedVulnerabilityCount} affected`,
      a.unknownVulnerabilityCount
        ? `${a.unknownVulnerabilityCount} undecided${outcome ? " in the package itself" : ""}`
        : undefined,
    ].filter(Boolean);
    const summary = [
      incomplete ? "Assessment incomplete" : "",
      counts.join(", "),
      breakdown,
    ].filter(Boolean);
    if (summary.length) lines.push(summary.join(" | "));
  } else if (a.assessmentStatus === "non_affecting" && !a.findings.length)
    lines.push("No known direct vulnerabilities found.");
  else
    lines.push(
      `${a.affectedVulnerabilityCount} affected${breakdown && ` | ${breakdown}`}`,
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
  const rows = a.componentCoverage ?? [];
  const gaps = undecidedCoverageGaps(a.coverageGaps);
  if (verbose || !gaps.length) {
    const reasons = assessmentExplanations(a.assessmentReasons, gaps);
    lines.push(...reasons.map((reason) => `${reason}.`));
    if (
      !a.assessmentComplete &&
      a.assessmentReasons.length &&
      !disagreement &&
      !reasons.length &&
      !gaps.length
    )
      lines.push(incompleteAssessment + ".");
  }
  // A bundled group line names its row's origins; the row then names none.
  const withGroups = new Set(
    (a.bundledAdvisoryGroups ?? []).map(coordinateKey),
  );
  const { advisoryGaps, reportChecks } = splitReportChecks(gaps);
  const checks = placeComponentChecks(
    reportChecks,
    rows,
    a.bundledAdvisoryGroups ?? [],
  );
  const undecided = verbose
    ? [
        ...formatComponentCoverage(
          rows,
          [],
          checks.undecided,
          detailedOrigins(gaps),
        ),
        ...formatVerboseCoverageGaps(advisoryGaps, surface === "cli", rows),
      ]
    : formatCompactCoverage(advisoryGaps, rows, surface, {
        withGroups,
        evidence: verboseReportCall(
          { ...target, version: a.version ?? requested },
          surface,
        ),
        checks: checks.undecided,
      });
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
    a.findings.map((f) => ({
      advisory: batchAdvisory(f, !!disagreement && matches(f)),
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
  const bundledText = batchBundledLines(
    target,
    a,
    verbose,
    surface,
    checks.affected,
  );
  const tail = bundledText.findings.flatMap(wrap);
  const shownVerified = new Set(
    a.bundledUpgradeGuidance?.candidates
      .filter((candidate) => candidate.status.toLowerCase() === "verified")
      .map((candidate) => candidate.version),
  );
  const upgrades = a.upgradePaths.filter(
    (version) => !shownVerified.has(version),
  );
  if (upgrades.length)
    tail.push(
      ...wrap(
        `Verified ${upgrades.length === 1 ? "upgrade" : "upgrades"}: ${upgrades.join(", ")}`,
      ),
    );
  const affectedBundled =
    a.assessmentStatus === "affected" && !!a.bundledAdvisoryGroups?.length;
  const review =
    a.version !== null &&
    (a.upgradePaths.length > 0 ||
      affectedBundled ||
      a.findings.some((f) => f.assessmentStatus === "affected"))
      ? upgradeReviewAction(
          {
            registry: toPkgseerRegistryLowercase(target.registry),
            name: target.name,
            version: a.version,
            upgradePaths: a.upgradePaths,
          },
          surface,
          bundledReviewTarget(a.bundledUpgradeGuidance),
        )
      : undefined;
  if (review) tail.push(review);
  // Upgrades lead the findings, as in a single report, unless bundled
  // guidance names their target after the findings.
  const lead = !bundled && tail.length;
  return [
    ...head.flatMap(indent),
    ...(lead ? ["", ...tail.flatMap(indent)] : []),
    ...findings.flatMap((block) => ["", ...block]),
    ...(!lead && findings.length && tail.length ? [""] : []),
    ...(lead ? [] : tail.flatMap(indent)),
    // Undecided advisories follow every finding and upgrade verdict.
    ...[
      undecided,
      formatReportChecks(checks.rest, verbose),
      ...bundledText.upgradeChecks,
    ].flatMap((section) =>
      section.length ? ["", ...section.flatMap(wrap).flatMap(indent)] : [],
    ),
  ];
}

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
  let checked = 0;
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
    if (complete(assessment)) checked++;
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
  const summary =
    failed === total
      ? `Vulnerability assessments incomplete: all ${total} lookups failed.`
      : `Vulnerability assessments: ${checked}/${total} complete, ${total - checked - failed} incomplete, ${failed} failed`;
  const sources = links.format(options.width ?? 80);
  const output = json
    ? JSON.stringify({ results })
    : [
        wrapTerminalProse(summary, options.width).join("\n"),
        ...results,
        ...(sources.length ? [sources.join("\n")] : []),
      ].join("\n\n");
  return { output, failed };
}

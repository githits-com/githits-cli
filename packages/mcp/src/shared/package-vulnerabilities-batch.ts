import {
  MalformedPackageIntelligenceResponseError,
  type PackageIntelligenceService,
  toPkgseerRegistry,
  VULNERABILITY_BATCH_LIMIT,
  type VulnerabilityBatchAssessment,
  type VulnerabilityBatchParams,
} from "@githits/core-internal";
import { formatCompactCoverageGaps } from "./advisory-coverage.js";
import { primaryPublication } from "./advisory-publication-links.js";
import {
  compactContainedChanges,
  compactOpenCheckLines,
  containedChangeLines,
  normaliseContainedChanges,
} from "./contained-changes.js";
import type { MappedError } from "./mapped-error.js";
import { formatMappedErrorText } from "./mapped-error-text.js";
import { mapPackageIntelligenceError } from "./package-intelligence-error-map.js";
import {
  buildLifecyclePayload,
  formatVulnerabilityLifecycle,
} from "./package-lifecycle-response.js";
import { InvalidPackageSpecError, parsePackageSpec } from "./package-spec.js";
import { isPlaceholderSummary } from "./package-vulnerabilities-response.js";
import { serviceRequestArgs } from "./service-request-args.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";
import { upstreamAdvisoryLines } from "./upstream-advisories.js";
import { withVersionRefRecovery } from "./version-ref-recovery.js";
import {
  assessmentExplanations,
  incompleteAssessment,
  reviewedFixNotice,
  reviewedFixPointer,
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

function assessmentLines(
  a: VulnerabilityBatchAssessment,
  target: VulnerabilityBatchParams["targets"][number],
  surface: "cli" | "mcp",
  verbose: boolean,
  width: number,
  position: number,
  excerpts?: Map<string, number>,
): string[] {
  const requested = target.version;
  const lines: string[] = [];
  if (a.version === null) lines.push("Inspected version unconfirmed.");
  else if (a.version !== requested)
    lines.push(`Inspected version: ${a.version}`);
  const affected = `${a.affectedVulnerabilityCount} affected`;
  if (a.assessmentStatus === "unsupported")
    lines.push("Direct vulnerability assessment unsupported.");
  else if (a.assessmentStatus === "not_assessed")
    lines.push("Direct vulnerability assessment unavailable.");
  else if (!complete(a))
    lines.push(
      `Assessment incomplete | ${affected}, ${a.unknownVulnerabilityCount} unknown`,
    );
  else if (a.assessmentStatus === "non_affecting" && !a.findings.length)
    lines.push("No known direct vulnerabilities found.");
  else lines.push(affected);
  const raw = a.lifecycle ?? undefined;
  const notice = formatVulnerabilityLifecycle(
    raw,
    buildLifecyclePayload(raw),
    a.version ?? undefined,
    width,
    verbose,
  );
  const summaryEnd = lines.length;
  lines.push(
    ...upstreamAdvisoryLines(a.upstreamAdvisories, excerpts, position),
  );
  const disagreement = reviewedFixNotice(a.assessmentReasons);
  const matches = (
    finding: VulnerabilityBatchAssessment["findings"][number],
  ): boolean =>
    finding.assessmentStatus === "affected" &&
    a.version !== null &&
    !!finding.fixedInVersions?.includes(a.version);
  if (verbose || !a.coverageGaps.length) {
    const reasons = assessmentExplanations(a.assessmentReasons);
    lines.push(...reasons);
    if (
      !a.assessmentComplete &&
      a.assessmentReasons.length &&
      !disagreement &&
      !reasons.length &&
      !a.coverageGaps.length
    )
      lines.push(incompleteAssessment + ".");
  }
  const checkLines = verbose
    ? []
    : compactOpenCheckLines(
        a.findings.map(({ osvId, containedChanges }) => ({
          id: osvId,
          containedChanges,
        })),
        surface,
      );
  if (verbose) {
    for (const gap of a.coverageGaps) {
      lines.push(`${gap.reason}: ${gap.message} ${gap.nextStep}`);
      if (gap.retryAt) lines.push(`Scheduled retry: ${gap.retryAt}`);
    }
  } else if (!checkLines.length) {
    lines.push(...formatCompactCoverageGaps(a.coverageGaps));
  }
  for (const f of a.findings) {
    const facts = [f.osvId, f.assessmentStatus];
    if (f.severityScore !== null)
      facts.push(`${f.severityType ?? "score"} ${f.severityScore}`);
    else facts.push("severity unknown");
    if (f.isMalicious) facts.push("malicious");
    lines.push(facts.join(" | "));
    if (disagreement && matches(f)) lines.push(disagreement);
    const title = f.summary?.trim().replace(/\s+/g, " ");
    if (title && !isPlaceholderSummary(title)) lines.push(title);
    lines.push(
      f.fixedInVersions?.length
        ? `Source-reported fixes: ${f.fixedInVersions.join(", ")}`
        : "Fix not reported",
    );
    const listedAdvisoryUrls = verbose
      ? new Set([f.sourceUrl, ...f.advisoryPublications.map(({ url }) => url)])
      : undefined;
    lines.push(
      ...containedChangeLines(
        f.containedChanges,
        verbose,
        {
          id: f.osvId,
          aliases: f.aliases,
        },
        { listedAdvisoryUrls },
      ),
    );
    if (verbose && f.aliases?.length)
      lines.push(`Aliases: ${f.aliases.join(", ")}`);
    if (!verbose) {
      const primary = primaryPublication(
        f.osvId,
        f.advisoryPublications.flatMap((p) =>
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
        ),
      );
      lines.push(primary?.url ?? f.sourceUrl);
      continue;
    }
    lines.push(f.sourceUrl);
    const seen = new Set([f.sourceUrl]);
    for (const pub of f.advisoryPublications)
      if (!seen.has(pub.url)) {
        seen.add(pub.url);
        lines.push(`${pub.sourcePublisher} ${pub.url}`);
      }
  }
  if (checkLines.length)
    lines.push(...checkLines, ...formatCompactCoverageGaps(a.coverageGaps));
  if (a.upgradePaths.length)
    lines.push(`Verified upgrades: ${a.upgradePaths.join(", ")}`);
  const output = lines.map((line) =>
    wrapTerminalProse(sanitizeTerminalText(line), width).join("\n"),
  );
  if (disagreement && !a.findings.some(matches)) {
    output.splice(
      summaryEnd,
      0,
      reviewedFixPointer(
        { ...target, version: a.version ?? requested },
        surface,
        width,
      ),
    );
  }
  if (notice) {
    const separator = output.length > summaryEnd ? [""] : [];
    output.splice(
      summaryEnd,
      0,
      "",
      ...notice
        .split("\n")
        .flatMap((line) =>
          wrapTerminalProse(sanitizeTerminalText(line), width),
        ),
      ...separator,
    );
  }
  return output;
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
        formatMappedErrorText(error, { width: options.width }),
      ].join("\n");
    }
    const { assessment } = item;
    if (json) {
      const { lifecycle: raw, findings, ...facts } = assessment;
      const lifecycle = buildLifecyclePayload(raw ?? undefined, verbose);
      return {
        target,
        assessment: {
          ...facts,
          lifecycle,
          findings: findings.map(({ containedChanges, ...finding }) => ({
            ...finding,
            containedChanges: verbose
              ? normaliseContainedChanges(containedChanges)
              : compactContainedChanges(containedChanges, {
                  id: finding.osvId,
                  aliases: finding.aliases,
                }),
          })),
        },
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
        excerpts,
      ),
    ].join("\n");
  });
  const summary =
    failed === total
      ? `Direct vulnerability checks incomplete: all ${total} lookups failed.`
      : `Direct vulnerability checks: ${checked}/${total} complete, ${total - checked - failed} incomplete, ${failed} failed`;
  const output = json
    ? JSON.stringify({ results })
    : [wrapTerminalProse(summary, options.width).join("\n"), ...results].join(
        "\n\n",
      );
  return { output, failed };
}

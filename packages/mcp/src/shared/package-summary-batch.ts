import {
  MalformedPackageIntelligenceResponseError,
  PACKAGE_SUMMARY_MAX_TARGETS,
  type PackageIntelligenceService,
  type PackageSummary,
  type PackageSummaryBatchFieldError,
} from "@githits/core-internal";
import type { MappedError } from "./mapped-error.js";
import { formatMappedErrorText } from "./mapped-error-text.js";
import { mapPackageIntelligenceError } from "./package-intelligence-error-map.js";
import { InvalidPackageSpecError } from "./package-spec.js";
import { parsePackageSummaryTarget } from "./package-summary-request.js";
import {
  buildPackageSummarySuccessPayload,
  type FormatTerminalOptions,
  formatPackageSummaryTerminal,
} from "./package-summary-response.js";
import { serviceRequestArgs } from "./service-request-args.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";
import {
  type VersionRefActionContext,
  withVersionRefRecovery,
} from "./version-ref-recovery.js";

interface BatchOptions extends FormatTerminalOptions {
  format?: "text" | "json";
  surface: "cli" | "mcp";
  mapError?: (error: unknown) => MappedError;
}

interface BatchOutput {
  output: string;
  failed: number;
  throttled: boolean;
}

/** Report positions in input order and reuse the per-release overview on both surfaces. */
export async function renderPackageSummaryBatch(
  service: PackageIntelligenceService,
  targets: readonly string[],
  options: BatchOptions,
  signal?: AbortSignal,
): Promise<BatchOutput> {
  if (targets.length < 1 || targets.length > PACKAGE_SUMMARY_MAX_TARGETS)
    throw new InvalidPackageSpecError(
      `Package info batches accept 1 to ${PACKAGE_SUMMARY_MAX_TARGETS} targets.`,
    );
  const params = targets.map((target) =>
    parsePackageSummaryTarget(target.trim()),
  );
  if (!service.packageSummaryBatch)
    throw new InvalidPackageSpecError(
      "Package info batch support is not configured in this host. Use a single package target.",
    );
  const json = options.format === "json";
  const items = await service.packageSummaryBatch(
    { targets: params, includeVerboseFields: json || options.verbose === true },
    ...serviceRequestArgs(signal),
  );
  if (items.length !== targets.length)
    throw new MalformedPackageIntelligenceResponseError(
      "Package info batch did not return one result per target.",
    );
  let failed = 0;
  let throttled = false;
  const results = items.map((item, index) => {
    // The result count was checked before pairing the ordered arrays.
    const target = targets[index] as string;
    if ("error" in item) {
      failed++;
      const mapped = (options.mapError ?? mapPackageIntelligenceError)(
        item.error,
      );
      const error = withVersionRefRecovery(
        mapped,
        batchRecovery(target, options),
      );
      return json
        ? {
            target,
            error: error.message,
            code: error.code,
            retryable: error.retryable ?? false,
            details: error.details,
          }
        : formatBatchRow(
            index,
            targets.length,
            target,
            formatMappedErrorText(error, { width: options.terminalWidth }),
          );
    }
    const { info, fieldErrors } = item;
    if (
      hasPackageSummaryThrottle(info) ||
      fieldErrors?.some((error) => error.code === "RATE_LIMITED")
    )
      throttled = true;
    if (json)
      return {
        target,
        info: buildPackageSummarySuccessPayload(info, options),
        fieldErrors,
      };
    const overview = formatPackageSummaryTerminal(info, options).trimEnd();
    const notices =
      fieldErrors?.map((error) =>
        formatFieldError(error, options.terminalWidth),
      ) ?? [];
    return formatBatchRow(
      index,
      targets.length,
      target,
      [overview, ...notices].join("\n\n"),
    );
  });
  const output = json
    ? JSON.stringify({ results })
    : [
        `Package info: ${items.length - failed}/${items.length} resolved`,
        ...results,
      ].join("\n\n");
  return { output, failed, throttled };
}

/** A throttled source has the CLI's existing partial-failure exit status. */
export function hasPackageSummaryThrottle(summary: PackageSummary): boolean {
  return Boolean(
    summary.package.githubRepositoryError ||
      summary.package.registryRepositoryError ||
      summary.securityError ||
      summary.advisoryHistoryError ||
      summary.changelogError,
  );
}

function batchRecovery(
  target: string,
  options: BatchOptions,
): VersionRefActionContext {
  if (options.surface === "cli") {
    const argv = ["pkg", "info", target];
    if (options.verbose) argv.push("--verbose");
    if (options.format === "json") argv.push("--json");
    return { syntax: "cli", argv };
  }
  return {
    syntax: "mcp",
    tool: "pkg_info",
    args: { target, format: options.format, verbose: options.verbose },
  };
}

function formatBatchRow(
  index: number,
  total: number,
  target: string,
  body: string,
): string {
  return `${index + 1}/${total} ${sanitizeTerminalText(target)}\n${body}`;
}

function formatFieldError(
  error: PackageSummaryBatchFieldError,
  width?: number,
): string {
  const path = error.path.join(".");
  const labels: Record<string, string> = {
    "package.githubRepository": "GitHub metadata",
    "selectedVersion.registryRepository": "Registry provenance",
    "selectedVersion.changelog": "Selected-release changelog",
    "selectedVersion.recentChangelogs": "Recent changelogs",
    security: "Selected-release vulnerability assessment",
    advisoryHistory: "Native advisory history",
  };
  return wrapTerminalProse(
    `${labels[path] ?? path} unavailable (${error.code}).`,
    width,
  ).join("\n");
}

import {
  MalformedPackageIntelligenceResponseError,
  PACKAGE_SUMMARY_MAX_TARGETS,
  type PackageIntelligenceService,
  PackageIntelligenceTargetNotFoundError,
  PackageIntelligenceVersionNotFoundError,
  type PackageSummary,
  type PackageSummaryBatchFieldError,
  type PackageSummaryBatchItem,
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

interface PreparedBatch {
  targets: readonly string[];
  parsed: ReturnType<typeof parsePackageSummaryTarget>[];
  single: boolean;
}

/** Preserve the original labels alongside the validated request targets. */
export function preparePackageSummaryBatch(
  input: string | readonly string[],
): PreparedBatch {
  const targets = typeof input === "string" ? [input] : input;
  if (targets.length < 1 || targets.length > PACKAGE_SUMMARY_MAX_TARGETS)
    throw new InvalidPackageSpecError(
      `Package info batches accept 1 to ${PACKAGE_SUMMARY_MAX_TARGETS} targets.`,
    );
  return {
    targets,
    parsed: targets.map((target) => parsePackageSummaryTarget(target.trim())),
    single: typeof input === "string",
  };
}

/** Report positions in input order and reuse the per-release overview on both surfaces. */
export async function renderPackageSummaryBatch(
  service: PackageIntelligenceService,
  { targets, parsed, single }: PreparedBatch,
  options: BatchOptions,
  signal?: AbortSignal,
): Promise<BatchOutput> {
  const json = options.format === "json";
  const fields = {
    includeVerboseFields: json || options.verbose === true,
    ...(json && !options.verbose ? { compactJson: true } : {}),
    view: json ? ("json" as const) : ("text" as const),
  };
  let items: PackageSummaryBatchItem[];
  if (service.packageSummaryBatch) {
    items = await service.packageSummaryBatch(
      {
        targets: parsed,
        ...fields,
      },
      ...serviceRequestArgs(signal),
    );
  } else if (single) {
    // MCP hosts can still inject an implementation with just packageSummary.
    const params = parsed[0] as ReturnType<typeof parsePackageSummaryTarget>;
    try {
      const info = await service.packageSummary(
        { ...params, ...fields },
        ...serviceRequestArgs(signal),
      );
      items = [{ info }];
    } catch (error) {
      if (
        !(
          error instanceof PackageIntelligenceTargetNotFoundError ||
          error instanceof PackageIntelligenceVersionNotFoundError
        )
      )
        throw error;
      items = [{ error }];
    }
  } else {
    throw new InvalidPackageSpecError(
      "Package info batch support is not configured in this host. Use a single package target.",
    );
  }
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
        : `[${index + 1}] ${sanitizeTerminalText(target)}\n${formatMappedErrorText(error, { width: options.terminalWidth })}`;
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
    const overview = formatPackageSummaryTerminal(info, {
      ...options,
      position: index + 1,
    }).trimEnd();
    const notices =
      fieldErrors?.map((error) =>
        formatFieldError(error, options.terminalWidth),
      ) ?? [];
    return [overview, ...notices].join("\n\n");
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

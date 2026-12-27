import { MAX_INDEXING_RETRY_WAIT_MS } from "./code-navigation-defaults.js";
import {
  grepIssueTargetLabel,
  grepPreparationState,
} from "./grep-preparation-text.js";
import {
  escapePreparationTarget,
  formatIndexedAlternatives,
  formatIndexingDuration,
  formatPreparationRetry,
  renderPreparationSection,
} from "./indexing-estimates-text.js";
import { indexingWaitMs } from "./indexing-wait.js";
import type { MappedError } from "./mapped-error.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";
import {
  type VersionRefActionContext,
  versionRefFailureText,
  versionRefSuggestions,
  withVersionRefRecovery,
} from "./version-ref-recovery.js";

export interface MappedErrorTextOptions {
  width?: number;
  recovery?: VersionRefActionContext;
  indexingTarget?: string;
  indexingOutcome?: string;
}

export interface IndexingRetryOptions {
  maxWaitMs?: number;
  hasAfter?: boolean;
}

/** Tool boundaries supply native retry syntax; classification retains backend facts. */
export function withIndexingRetryAction(
  mapped: MappedError,
  operation: string,
  syntax: "cli" | "mcp",
  options: IndexingRetryOptions = {},
): MappedError {
  if (mapped.code !== "INDEXING") return mapped;
  const details = mapped.details ?? {};
  return {
    ...mapped,
    details: {
      ...details,
      action:
        details.action ??
        formatPreparationRetry({
          operation,
          syntax,
          hasAfter: options.hasAfter,
          waitMs: indexingWaitMs(
            details.indexingEstimates,
            options.maxWaitMs ?? MAX_INDEXING_RETRY_WAIT_MS,
            details.indexingEstimate,
          ),
        }),
    },
  };
}

/** Human error content shared by CLI and MCP; JSON remains the complete evidence surface. */
export function formatMappedErrorText(
  mapped: MappedError,
  options: MappedErrorTextOptions = {},
): string {
  if (options.recovery)
    mapped = withVersionRefRecovery(mapped, options.recovery);
  const details = mapped.details ?? {};
  if (mapped.code === "VERSION_NOT_FOUND" || mapped.code === "REF_NOT_FOUND") {
    const identity = versionRefFailureText(mapped);
    const suggestions = versionRefSuggestions(mapped);
    const lines = [identity ?? mapped.message];
    if (
      identity &&
      suggestions.length &&
      (suggestions.length > 1 || !details.action)
    )
      lines.push(
        `Did you mean ${recoveryList(suggestions, details.publishedVersionsTruncated)}?`,
      );
    else if (
      (details.side || details.stage) &&
      !/did you mean/i.test(mapped.message)
    ) {
      const available =
        mapped.code === "VERSION_NOT_FOUND" && details.availableVersions?.length
          ? details.availableVersions.map((entry) => entry.version || entry.ref)
          : undefined;
      const choices = available ?? suggestions;
      if (
        choices.length &&
        !(
          choices.length === 1 &&
          choices[0] === suggestions[0] &&
          details.action
        ) &&
        !listsAlternatives(mapped.message, choices)
      ) {
        const label = available
          ? "Available versions/refs"
          : mapped.code === "REF_NOT_FOUND"
            ? "Available refs"
            : "Published versions";
        lines.push(
          `${label}: ${recoveryList(choices, !available && details.publishedVersionsTruncated)}`,
        );
      }
    }
    if (details.refKinds?.length)
      lines.push(`Matching ref types: ${details.refKinds.join(", ")}`);
    if (details.side) lines.push(`Comparison side: ${details.side}`);
    if (details.stage) lines.push(`Stage: ${details.stage}`);
    if (details.limitKind) lines.push(`Limit: ${details.limitKind}`);
    if (details.codeDiffResolution)
      lines.push(
        `Compared commits: ${details.codeDiffResolution.from.commitSha} -> ${details.codeDiffResolution.to.commitSha}`,
      );
    if (
      details.hint &&
      !lines.join("\n").includes(details.hint) &&
      details.hint !== details.action
    )
      lines.push("", details.hint);
    const output = lines.flatMap((line) =>
      wrapTerminalProse(line, options.width ?? 80),
    );
    if (details.action)
      output.push("", ...details.action.split("\n").map(sanitizeTerminalText));
    return output.join("\n");
  }
  const issue =
    details.targetIssues?.length === 1 ? details.targetIssues[0] : undefined;
  const issueTarget = issue ? grepIssueTargetLabel(issue) : undefined;
  const target =
    options.indexingTarget ?? issueTarget ?? details.package ?? details.repoUrl;
  const preparingDocumentation = target?.startsWith("site:") === true;
  const preparationState = issue
    ? grepPreparationState(issue.reason)
    : preparingDocumentation
      ? "preparing documentation"
      : "indexing";
  const lines: string[] = [
    mapped.code === "INDEXING"
      ? (options.indexingOutcome ??
        (issue
          ? "Requested content is being prepared."
          : preparingDocumentation
            ? "Documentation is being prepared."
            : "Source is being indexed."))
      : mapped.message,
  ];
  const versions = details.availableVersions
    ?.filter(
      (entry) =>
        entry.version !== undefined ||
        !details.availableRefs?.some(
          (candidate) => candidate.ref === entry.ref,
        ),
    )
    .map((entry) =>
      mapped.code === "INDEXING"
        ? (entry.version ?? entry.ref)
        : entry.version
          ? `${entry.version} (ref: ${entry.ref})`
          : entry.ref,
    );
  const refs = details.availableRefs?.map((entry) => entry.ref);
  const indexedSummary = [
    versions?.length
      ? `versions/refs ${versions.slice(0, 5).join(", ")}${versions.length > 5 ? ` (+${versions.length - 5} more)` : ""}`
      : undefined,
    refs?.length
      ? `refs ${refs.slice(0, 5).join(", ")}${refs.length > 5 ? ` (+${refs.length - 5} more)` : ""}`
      : undefined,
  ]
    .filter(Boolean)
    .join(", ");
  if (mapped.code === "INDEXING") {
    const rows = renderPreparationSection(details.indexingEstimates, {
      width: options.width,
      indexedAlternatives:
        target && indexedSummary
          ? [{ target, summary: indexedSummary }]
          : undefined,
    });
    if (rows.length) lines.push(...rows);
    else {
      const timing =
        formatIndexingDuration(details.indexingEstimate, "compact") ??
        "no estimate available";
      lines.push(
        "",
        "Preparing:",
        target
          ? `  - ${escapePreparationTarget(target)} (${preparationState}, ${timing})`
          : `  - Source (indexing, ${timing})`,
      );
    }
    if (
      indexedSummary &&
      !details.indexingEstimates?.some((entry) =>
        entry.targets.includes(target ?? ""),
      )
    )
      lines.push(
        formatIndexedAlternatives(
          indexedSummary,
          rows.length ? target : undefined,
        ),
      );
  }
  if (
    (mapped.code !== "INDEXING" && (versions?.length || refs?.length)) ||
    details.latestIndexed ||
    details.publishedVersions?.length
  )
    lines.push("");
  if (mapped.code !== "INDEXING" && versions?.length)
    lines.push(
      `Available versions/refs: ${versions.slice(0, 5).join(", ")}${versions.length > 5 ? ` (+${versions.length - 5} more)` : ""}`,
    );
  if (mapped.code !== "INDEXING" && refs?.length)
    lines.push(
      `Available refs: ${refs.slice(0, 5).join(", ")}${refs.length > 5 ? ` (+${refs.length - 5} more)` : ""}`,
    );
  if (details.latestIndexed)
    lines.push(`Latest indexed version: ${details.latestIndexed}`);
  if (details.publishedVersions?.length)
    lines.push(`Published versions: ${details.publishedVersions.join(", ")}`);
  if (details.refKinds?.length)
    lines.push(`Matching ref types: ${details.refKinds.join(", ")}`);
  if (details.side) lines.push(`Comparison side: ${details.side}`);
  if (details.codeDiffResolution)
    lines.push(
      `Compared commits: ${details.codeDiffResolution.from.commitSha} -> ${details.codeDiffResolution.to.commitSha}`,
    );
  if (details.updateCommand)
    lines.push("", `Update with: ${details.updateCommand}`);
  const retryAfterSeconds =
    details.retryAfterMs === undefined
      ? details.retryAfterSeconds
      : details.retryAfterMs / 1000;
  const rateLimitAdvice =
    (mapped.code === "RATE_LIMITED" ||
      (mapped.code === "BACKEND_ERROR" && details.status === 503)) &&
    retryAfterSeconds !== undefined;
  if (
    details.hint &&
    !(mapped.code === "INDEXING" && issue) &&
    !lines.join("\n").includes(details.hint) &&
    details.hint !== details.action
  )
    lines.push("", details.hint);
  if (mapped.code === "INDEXING" && typeof issue?.file_path === "string")
    lines.push("", `Path: ${issue.file_path}`);
  const unwrappedText = [...lines, details.action ?? ""].join("\n");
  const seconds =
    retryAfterSeconds === undefined ? undefined : Math.ceil(retryAfterSeconds);
  const timedAdvice = rateLimitAdvice
    ? seconds === 0
      ? "Try again now."
      : `Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`
    : undefined;
  if (mapped.retryable && timedAdvice && !unwrappedText.includes(timedAdvice)) {
    lines[0] = appendRateLimitTiming(lines[0] ?? mapped.message, timedAdvice);
  }
  const width = options.width ?? 80;
  const output = lines.flatMap((line) => wrapTerminalProse(line, width));
  // Keep callable/copyable action operands intact, and avoid repeating host remediation.
  if (details.action && !lines.join("\n").includes(details.action))
    output.push("", ...details.action.split("\n").map(sanitizeTerminalText));
  if (
    !timedAdvice &&
    !details.action &&
    mapped.retryable &&
    !hasRetryGuidance(lines.join("\n"))
  ) {
    output.push("", "Try again.");
  }
  return output.join("\n");
}

/** Replace the producer's generic reset clause with one concrete recovery sentence. */
export function appendRateLimitTiming(message: string, advice: string): string {
  if (message.includes(advice)) return message;
  const outcome = message.replace(/; retry after the limit resets\.$/, ".");
  return `${outcome}${/[.!?]$/.test(outcome) ? "" : "."} ${advice}`;
}

/** Preserve existing retry advice instead of appending a second instruction. */
export function hasRetryGuidance(message: string): boolean {
  return /\b(?:retry|try again)\b/i.test(message);
}

// Compare complete choices before wrapping or truncating. A version prefix is not a match.
function listsAlternatives(message: string, choices: string[]): boolean {
  const list = `: ${choices.join(", ")}`;
  return message
    .split(". ")
    .some((sentence) => sentence.replace(/\.$/, "").endsWith(list));
}

/** Bound human alternatives without dropping JSON facts or producer truncation. */
function recoveryList(values: string[], truncated = false): string {
  const omitted = Math.max(0, values.length - 5);
  const suffix = truncated
    ? omitted
      ? ` (+${omitted}+ more)`
      : " (+more)"
    : omitted
      ? ` (+${omitted} more)`
      : "";
  return values.slice(0, 5).join(", ") + suffix;
}

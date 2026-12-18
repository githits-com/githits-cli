import type { ChangelogStatementCoverage } from "@githits/core-internal";
import { shellQuoteExact } from "./shell-quote.js";
import { sanitizeTerminalText } from "./terminal-text.js";

export const RISK_KIND_LABELS: Record<string, string> = {
  removes_or_renames_api: "removal",
  changes_behavior_or_default: "behavior",
  raises_runtime_or_platform_requirement: "runtime/platform",
  changes_packaging_or_module_format: "packaging/modules",
  deprecates_without_removal: "deprecation",
  security_fix: "security fix",
  notable_change: "notable change",
};

export const INCOMPLETE_CHANGELOG_ANALYSIS =
  "GitHits hasn't checked all the release notes yet.";

const UPSTREAM_NOTES_UNAVAILABLE_TEXT =
  "Upstream release notes aren't available to this request";
export const UPSTREAM_NOTES_UNAVAILABLE = `${UPSTREAM_NOTES_UNAVAILABLE_TEXT}.`;

// Covers the serving gates, persisted exclusions, and recent job failures.
const GENERATION_EXCLUSIONS: ReadonlyMap<string, string> = new Map([
  ["no_repository", "no linked source repository"],
  ["unsupported_host", "unsupported source repository"],
  ["no_step", "no dated release pair to compare"],
  [
    "version_not_found",
    "release not found in the repository, rechecked on request after a day",
  ],
  [
    "repository_mismatch",
    "linked repository doesn't match the release source, rechecked on request after a day",
  ],
  ["failed", "analysis failed and can be retried after six hours"],
  ["no_change", "both releases point to the same commit"],
  ["tree_truncated", "repository file list was incomplete"],
  [
    "no_authority",
    "no unique source directory could be verified for the package",
  ],
  ["directory_unverified", "couldn't verify the package's source directory"],
  ["directory_names_other", "the source directory belongs to another package"],
  [
    "cargo_directory_unverified",
    "the crate archive didn't confirm the source directory",
  ],
  [
    "manifest_scope_unverified",
    "the package manifest didn't confirm the source directory",
  ],
  ["directories_differ", "the releases use different source directories"],
  ["no_scoped_changes", "no changes found in the package's source"],
  ["diff_incomplete", "the commit comparison was incomplete"],
]);

const PENDING_GENERATION_MESSAGES: ReadonlyMap<string, string> = new Map([
  ["generating", "GitHits commit analysis is queued or running."],
  ["budget", "GitHits couldn't queue or confirm commit analysis."],
]);

interface ChangelogRetry {
  cli: string;
  mcp: { tool: "pkg_changelog"; arguments: { target: string } };
}

export interface ChangelogAnalysisNotice {
  version: string;
  kind:
    | "classification_incomplete"
    | "commit_analysis_incomplete"
    | "commit_analysis_unavailable";
  message: string;
  reason?: string;
  retry?: ChangelogRetry;
}

export function buildChangelogRetry(target: string): ChangelogRetry {
  const operand = /^[\w:@/.-]+$/.test(target)
    ? target
    : shellQuoteExact(target);
  return {
    cli: `githits pkg changelog ${operand}`,
    mcp: { tool: "pkg_changelog", arguments: { target } },
  };
}

/** Explain incomplete analysis using only the coverage returned for each release. */
export function buildChangelogAnalysisNotices(
  coverage: readonly ChangelogStatementCoverage[],
  identity?: string,
): ChangelogAnalysisNotice[] | undefined {
  const notices: ChangelogAnalysisNotice[] = [];
  for (const release of coverage) {
    const { version, generation } = release;
    const incomplete =
      release.status === "NOT_ASSESSED" || release.statementsNotAssessed > 0;
    const retry =
      identity && (incomplete || generation?.status === "PENDING")
        ? buildChangelogRetry(`${identity}@${version}`)
        : undefined;
    if (incomplete)
      notices.push({
        version,
        kind: "classification_incomplete",
        message: INCOMPLETE_CHANGELOG_ANALYSIS,
        retry,
      });
    if (generation?.status === "PENDING") {
      notices.push({
        version,
        kind: "commit_analysis_incomplete",
        reason: generation.reason ?? undefined,
        message:
          PENDING_GENERATION_MESSAGES.get(generation.reason ?? "") ??
          "GitHits didn't finish checking the commits.",
        retry,
      });
    }
    if (generation?.status === "NOT_GENERATED") {
      const reason = GENERATION_EXCLUSIONS.get(generation.reason ?? "");
      notices.push({
        version,
        kind: "commit_analysis_unavailable",
        reason: generation.reason ?? undefined,
        message: `Commit-based changelog analysis was unavailable${reason ? ` (${reason})` : ""}.`,
      });
    }
  }
  return notices.length ? notices : undefined;
}

export function formatChangelogAnalysisNotice(
  notice: ChangelogAnalysisNotice,
  surface?: "cli" | "mcp",
  noUpstreamNotes = false,
): [message: string, retryLine?: string] {
  const notes =
    noUpstreamNotes && notice.kind === "commit_analysis_incomplete"
      ? `${UPSTREAM_NOTES_UNAVAILABLE_TEXT} and `
      : "";
  return [
    safeRiskText(`${notes}${notice.message}`),
    notice.retry &&
      `Please retry later with ${formatChangelogRetry(notice.retry, surface)}`,
  ];
}

export function formatChangelogRetry(
  retry: ChangelogRetry,
  surface: "cli" | "mcp" = "cli",
): string {
  const command =
    surface === "mcp"
      ? `${retry.mcp.tool} ${JSON.stringify(retry.mcp.arguments)}`
      : retry.cli;
  return sanitizeTerminalText(command);
}

export function safeRiskText(value: string): string {
  return sanitizeTerminalText(value.replace(/\s+/g, " ")).trim();
}

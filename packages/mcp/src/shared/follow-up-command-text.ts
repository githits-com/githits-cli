import type { ReadTarget } from "@githits/core-internal";
import { capSearchReadTarget } from "./read-target-range.js";
import { renderReadTarget } from "./read-target-text.js";
import type { UnifiedSearchHitPresentation } from "./unified-search-response.js";

/** Target-only command used by the CLI docs-inventory smoke assertion. */
export function buildCliDocsReadCommand(target: string): string {
  return renderReadTarget({ target }, "cli");
}
/** Only a match in the selected file can center its inspection window. */
export function searchReadAction(
  hit: UnifiedSearchHitPresentation,
  syntax: "mcp" | "cli",
): ReadTarget | null | undefined {
  const action = hit.readTarget;
  if (!action || syntax === "cli") return action;
  const { locator, repositoryEvidence } = hit;
  if (
    action.path !== locator.filePath &&
    action.path !== locator.repositoryFilePath
  )
    return capSearchReadTarget(action);
  const matched = repositoryEvidence?.matchedSource;
  return capSearchReadTarget(
    action,
    repositoryEvidence?.semanticContext
      ? matched
        ? {
            startLine: matched.startLine,
            endLine: matched.endLine,
            matchLine: matched.matchLine ?? undefined,
          }
        : undefined
      : locator.evidenceRange,
  );
}

/** Render the backend action; locator metadata only explains unavailable actions. */
export function buildSearchHitFollowUpCommand(
  hit: UnifiedSearchHitPresentation,
  syntax: "mcp" | "cli" = "mcp",
): string {
  const action = searchReadAction(hit, syntax);
  if (action) return renderReadTarget(action, syntax);
  const loc = hit.locator;
  const code =
    hit.type === "repository_code" || hit.type === "repository_symbol";
  if (code && loc.repoUrl && !loc.commitSha && !isPackageTarget(hit))
    return "follow-up unavailable: missing exact revision";
  if (code && !loc.filePath && !loc.repositoryFilePath)
    return "follow-up unavailable: missing filePath";
  return "follow-up unavailable: missing read target";
}

function isPackageTarget(hit: UnifiedSearchHitPresentation): boolean {
  const registry = hit.locator.registry;
  const packageName = hit.locator.packageName;
  return Boolean(
    registry &&
      packageName &&
      hit.target.startsWith(`${registry}:${packageName}`),
  );
}

import type { VulnerabilityCoverageGap } from "@githits/core-internal";
import { quoteCliArg } from "./shell-quote.js";
import { sanitizeTerminalText } from "./terminal-text.js";

type GapGuidance = Omit<
  VulnerabilityCoverageGap,
  "check" | "advisoryId" | "retryAt"
> & { advisoryId?: string | null; retryAt?: string | null };

/**
 * CLI lookup for advisory IDs named by unresolved checks. MCP has no
 * advisory lookup tool, so MCP callers pass no lookup.
 */
export function advisoryLookupCommand(ids: readonly string[]): string {
  const separator = ids.some((id) => id.startsWith("-")) ? "-- " : "";
  return `githits vulns ${separator}${ids.map(quoteCliArg).join(" ")}`;
}

/**
 * Callers never wrap a lookup row, as with `File:` rows, so the command
 * pastes as one line however many IDs it names.
 */
export function isAdvisoryLookupRow(line: string): boolean {
  return line.trimStart().startsWith("Details: githits vulns ");
}

/** Wrap guidance lines but keep every lookup row whole. */
export function wrapCoverageLines(
  text: string,
  wrap: (line: string) => string[],
): string[] {
  return text
    .split("\n")
    .flatMap((line) =>
      isAdvisoryLookupRow(line) ? [sanitizeTerminalText(line)] : wrap(line),
    );
}

/** A separate row keeps the command whole; it names every ID. */
function lookupLines(
  ids: readonly string[],
  lookup: boolean,
  indent: string,
): string[] {
  if (!lookup || !ids.length) return [];
  return [`${indent}Details: ${advisoryLookupCommand(ids)}`];
}

// Alphabetic or numeric, matching Rust's `char::is_alphanumeric`.
const ID_CHARACTER = /[\p{Alphabetic}\p{N}_-]/u;

/**
 * Whether `text` names advisory `id` as a whole ID: no letter, digit, `-` or
 * `_` touches it, so `CVE-2024-1000` is not found inside `CVE-2024-10001`.
 */
export function mentionsAdvisoryId(text: string, id: string): boolean {
  if (!id) return false;
  for (let at = text.indexOf(id); at >= 0; at = text.indexOf(id, at + 1)) {
    // Whole code points, so a supplementary-plane digit still touches the ID.
    const before = Array.from(text.slice(Math.max(0, at - 2), at)).at(-1) ?? "";
    const next = text.codePointAt(at + id.length);
    const after = next === undefined ? "" : String.fromCodePoint(next);
    if (!ID_CHARACTER.test(before) && !ID_CHARACTER.test(after)) return true;
  }
  return false;
}

/**
 * Backend messages usually name their advisory. When an advisory-scoped
 * message does not, the client names it, so every line says which advisory it
 * explains.
 */
export function advisoryGapMessage(gap: {
  advisoryId?: string | null;
  message: string;
}): string {
  return gap.advisoryId && !mentionsAdvisoryId(gap.message, gap.advisoryId)
    ? `${gap.advisoryId} — ${gap.message}`
    : gap.message;
}

export function formatVerboseCoverageGaps(
  gaps: readonly GapGuidance[],
  lookup = false,
): string[] {
  return gaps.flatMap((gap) => [
    `${gap.reason.toLowerCase()}: ${gap.advisoryId && !mentionsAdvisoryId(gap.message, gap.advisoryId) ? `${gap.advisoryId}. ` : ""}${gap.message} ${gap.nextStep}`,
    ...(gap.retryAt ? [`Scheduled retry: ${gap.retryAt}`] : []),
    ...lookupLines(gap.advisoryId ? [gap.advisoryId] : [], lookup, ""),
  ]);
}

/** Every advisory ID, for display where no lookup command names them. */
export function formatAdvisoryIds(ids: readonly string[]): string {
  return ids.map(sanitizeTerminalText).join(", ");
}

export function formatCompactCoverageGaps(
  gaps: readonly GapGuidance[],
  lookup = false,
): string[] {
  const byAdvisory = new Map<string, GapGuidance[]>();
  const reportWide = new Set<string>();
  let advisoryChecks = 0;
  for (const gap of gaps) {
    if (!gap.advisoryId) {
      reportWide.add(formatGapGuidance([gap]));
      continue;
    }
    advisoryChecks += 1;
    const checks = byAdvisory.get(gap.advisoryId) ?? [];
    checks.push(gap);
    byAdvisory.set(gap.advisoryId, checks);
  }
  const lines =
    advisoryChecks > 0
      ? [
          `${advisoryChecks} unresolved advisory ${advisoryChecks === 1 ? "check" : "checks"}`,
        ]
      : [];
  const byGuidance = new Map<string, string[]>();
  const advisories = [...byAdvisory].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  for (const [id, gaps] of advisories) {
    const guidance = formatGapGuidance(gaps);
    const ids = byGuidance.get(guidance) ?? [];
    ids.push(id);
    byGuidance.set(guidance, ids);
  }
  for (const [guidance, ids] of byGuidance) {
    if (lookup) {
      // CLI text has no label: the lookup row after the guidance names the IDs.
      lines.push(`  ${guidance}`, ...lookupLines(ids, lookup, "  "));
      continue;
    }
    // MCP labels the guidance with its IDs unless the guidance names them all.
    lines.push(
      ids.every((id) => mentionsAdvisoryId(guidance, id))
        ? `  ${guidance}`
        : `  ${formatAdvisoryIds(ids)}: ${guidance}`,
    );
  }
  return lines.concat([...reportWide].sort());
}

function compactGapMessage(gap: GapGuidance): string {
  const { advisoryId, message } = gap;
  if (!advisoryId) return message;
  // Bundled Git checks share a reason code but carry the specific causes in prose.
  if (gap.reason.toLowerCase() === "bundled_git_scope_unresolved") {
    const current = `GitHits could not tell whether ${advisoryId} affects the bundled code. `;
    if (message.startsWith(current)) {
      return `Bundled code match unresolved. ${message.slice(current.length)}`;
    }
    const prefix = `The retained repository assessment for ${advisoryId} did not settle the shipped source (`;
    if (message.startsWith(prefix) && message.endsWith(").")) {
      const causes = message.slice(prefix.length, -2);
      return `Bundled code match unresolved (${causes}).`;
    }
  }
  const prefix = `${advisoryId} — `;
  return message.startsWith(prefix) ? message.slice(prefix.length) : message;
}

function compactRetryTime(value: string): string | undefined {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return undefined;
  // Date.parse drops microseconds, so 00.000001 seconds can look exactly on the minute.
  const minute = 60_000;
  const onMinute = ms % minute === 0 && !/\.\d*[1-9]/.test(value);
  const retry = onMinute ? ms : (Math.floor(ms / minute) + 1) * minute;
  return new Date(retry).toISOString().slice(0, 16).replace("T", " ");
}

/**
 * Each gap keeps the backend's reason and next step. One advisory's reasons
 * come first and a shared next step appears once; a scheduled retry stays
 * with its own gap.
 */
function formatGapGuidance(gaps: readonly GapGuidance[]): string {
  const reasons = new Set<string>();
  const steps = new Set<string>();
  const retries = new Set<string>();
  const prose = (text: string): string =>
    sanitizeTerminalText(text.replace(/\s+/g, " ")).trim();
  // Reason-code, then text order keeps identical guidance identical whatever
  // the gap order.
  const compare = (a: string, b: string): number =>
    a < b ? -1 : a > b ? 1 : 0;
  const ordered = gaps
    .map((gap) => ({ gap, text: compactGapMessage(gap) }))
    .sort(
      (a, b) => compare(a.gap.reason, b.gap.reason) || compare(a.text, b.text),
    )
    .map(({ gap }) => gap);
  for (const gap of ordered) {
    const retry = gap.retryAt && compactRetryTime(gap.retryAt);
    if (!retry) {
      reasons.add(prose(compactGapMessage(gap)));
      steps.add(prose(gap.nextStep));
      continue;
    }
    const guidance = prose(`${compactGapMessage(gap)} ${gap.nextStep}`);
    retries.add(`${guidance.replace(/\.$/, "")} (retry after ${retry} UTC).`);
  }
  return [...reasons, ...steps, ...[...retries].sort()]
    .filter(Boolean)
    .join(" ");
}

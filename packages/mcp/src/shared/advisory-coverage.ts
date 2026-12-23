import type {
  VulnerabilityComponentCoverage,
  VulnerabilityCoverageGap,
} from "@githits/core-internal";
import { quoteCliArg } from "./shell-quote.js";
import { sanitizeTerminalText } from "./terminal-text.js";

type GapGuidance = Omit<
  VulnerabilityCoverageGap,
  "check" | "advisoryId" | "retryAt" | "progress" | "advisoryCount"
> & {
  advisoryId?: string | null;
  retryAt?: string | null;
  progress?: string | null;
  advisoryCount?: number | null;
};

type Progress = "CONTINUING" | "REQUEST_AGAIN" | "STOPPED";

/**
 * The backend's check state. Any unknown value means STOPPED; undefined means
 * the view did not select it, and a scheduled retry keeps its plain wording.
 */
export function coverageProgress(
  progress: string | null | undefined,
): Progress | undefined {
  if (progress == null) return undefined;
  const value = progress.toUpperCase();
  return value === "CONTINUING" || value === "REQUEST_AGAIN"
    ? value
    : "STOPPED";
}

/**
 * What the caller can do next, read from `progress` before `retryAt`.
 * CONTINUING: GitHits is still checking, so read again later. REQUEST_AGAIN:
 * `retryAt` is when a new request can help. STOPPED: no retry. Undefined when
 * progress was not selected.
 */
function progressNote(
  gap: Pick<GapGuidance, "progress" | "retryAt">,
  time: (retryAt: string) => string | undefined,
): string | undefined {
  const progress = coverageProgress(gap.progress);
  if (!progress) return undefined;
  const at = gap.retryAt ? time(gap.retryAt) : undefined;
  switch (progress) {
    case "CONTINUING":
      return `GitHits is still checking; read again ${at ? `after ${at}` : "later"}.`;
    case "REQUEST_AGAIN":
      return at
        ? `Request again after ${at}.`
        : "Request again to continue this check.";
    default:
      return "";
  }
}

/**
 * Verbose retry guidance for one gap: the exact time, worded by progress.
 * Empty when there is nothing to do.
 */
export function verboseRetryNote(
  gap: Pick<GapGuidance, "progress" | "retryAt">,
): string {
  const note = progressNote(gap, (retryAt) => retryAt);
  if (note !== undefined) return note;
  return gap.retryAt ? `Scheduled retry: ${gap.retryAt}.` : "";
}

/**
 * CLI lookup for advisory IDs named by unresolved checks. MCP has no
 * advisory lookup tool, so MCP callers pass no lookup.
 */
export function advisoryLookupCommand(ids: readonly string[]): string {
  const separator = ids.some((id) => id.startsWith("-")) ? "-- " : "";
  return `githits vulns ${separator}${ids.map(quoteCliArg).join(" ")}`;
}

/**
 * A separate row keeps the command whole on wide terminals. Compact rows name
 * at most `limit` advisories; a note after the command, not inside it, says
 * where the rest are, so the command stays whole and pastes as typed.
 */
function lookupLines(
  ids: readonly string[],
  lookup: boolean,
  indent: string,
  limit = Number.POSITIVE_INFINITY,
): string[] {
  if (!lookup || !ids.length) return [];
  const shown = ids.slice(0, limit);
  const hidden = ids.length - shown.length;
  return [
    `${indent}Details: ${advisoryLookupCommand(shown)}`,
    ...(hidden > 0
      ? [
          `${indent}${hidden} ${hidden === 1 ? "advisory" : "advisories"} not shown; --verbose lists all ${ids.length}.`,
        ]
      : []),
  ];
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
  return gaps.flatMap((gap) => {
    const retry =
      progressNote(gap, (retryAt) => retryAt) ??
      (gap.retryAt ? `Scheduled retry: ${gap.retryAt}` : "");
    return [
      `${gap.reason.toLowerCase()}: ${gap.advisoryId && !mentionsAdvisoryId(gap.message, gap.advisoryId) ? `${gap.advisoryId}. ` : ""}${gap.message} ${gap.nextStep}`,
      ...(retry ? [retry] : []),
      ...lookupLines(gap.advisoryId ? [gap.advisoryId] : [], lookup, ""),
    ];
  });
}

export const COMPACT_ADVISORY_ID_LIMIT = 3;
export function formatAdvisoryIds(ids: readonly string[]): string {
  const list = ids
    .slice(0, COMPACT_ADVISORY_ID_LIMIT)
    .map(sanitizeTerminalText)
    .join(", ");
  const hidden = ids.length - COMPACT_ADVISORY_ID_LIMIT;
  return hidden > 0 ? `${list} +${hidden} more` : list;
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
      // The lookup row after the guidance is the only place the IDs appear.
      lines.push(
        `  ${guidance}`,
        ...lookupLines(ids, lookup, "  ", COMPACT_ADVISORY_ID_LIMIT),
      );
      continue;
    }
    const list = formatAdvisoryIds(ids);
    const label =
      ids.length > COMPACT_ADVISORY_ID_LIMIT ? `${ids.length} (${list})` : list;
    lines.push(`  ${label}: ${guidance}`);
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

function compactRetryAt(value: string): string | undefined {
  const minute = compactRetryTime(value);
  return minute && `${minute} UTC`;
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
    const note = progressNote(gap, compactRetryAt);
    // Without selected progress, a scheduled retry keeps its plain wording.
    const retry =
      note === undefined && gap.retryAt && compactRetryTime(gap.retryAt);
    if (!note && !retry) {
      reasons.add(prose(compactGapMessage(gap)));
      steps.add(prose(gap.nextStep));
      continue;
    }
    const guidance = prose(`${compactGapMessage(gap)} ${gap.nextStep}`);
    retries.add(
      note
        ? `${guidance} ${note}`
        : `${guidance.replace(/\.$/, "")} (retry after ${retry} UTC).`,
    );
  }
  return [...reasons, ...steps, ...[...retries].sort()]
    .filter(Boolean)
    .join(" ");
}

/**
 * Compact text gaps a component row replaces: gaps about a bundled component
 * that name an advisory or count a group of them.
 */
export function replacedByComponentRow(gap: GapGuidance): boolean {
  return !!gap.component && (!!gap.advisoryId || gap.advisoryCount != null);
}

/**
 * One entry per bundled component, version and platform with unresolved
 * advisories. The backend's unresolved count stays independent of the gaps:
 * they can also cover advisories already reported as affected. The rows carry
 * no reason, so compact text points to verbose output for it and gives a
 * lookup for the sample IDs.
 */
export function formatComponentCoverage(
  rows: readonly VulnerabilityComponentCoverage[],
  surface: "cli" | "mcp",
  options: { verbose: boolean; replaced?: readonly GapGuidance[] },
): string[] {
  if (!rows.length) return [];
  const pointer = surface === "mcp" ? "verbose=true" : "--verbose";
  const lines = [
    options.verbose
      ? "Unresolved bundled advisories"
      : `Unresolved bundled advisories; ${pointer} shows why`,
  ];
  for (const row of rows) {
    // The platform names a row only when it tells two rows apart.
    const shared = rows.some(
      (other) =>
        other !== row &&
        other.component === row.component &&
        other.componentVersion === row.componentVersion,
    );
    const identity = sanitizeTerminalText(
      `${row.component} ${row.componentVersion}${shared ? ` (${row.platform})` : ""}`,
    );
    const total = row.unresolvedAdvisoryCount;
    const ids = row.sampleAdvisoryIds;
    const continuing = row.continuingAdvisoryCount
      ? `, ${row.continuingAdvisoryCount} still being checked`
      : "";
    const count = `${total} ${total === 1 ? "advisory" : "advisories"}`;
    if (surface === "mcp") {
      const hidden = total - ids.length;
      const list = ids.map(sanitizeTerminalText).join(", ");
      const sample = ids.length
        ? ` (${list}${hidden > 0 ? ` +${hidden} more` : ""})`
        : "";
      lines.push(`  ${identity}: ${count}${sample}${continuing}`);
      continue;
    }
    lines.push(`  ${identity}: ${count}${continuing}`);
    if (ids.length)
      lines.push(
        `    ${ids.length < total ? "Sample" : "Details"}: ${advisoryLookupCommand(ids)}`,
      );
  }
  if (options.verbose) return lines;
  // Verbose text lists each replaced gap with its own retry guidance; compact
  // text keeps their actions, each with its latest time.
  const replaced = options.replaced ?? [];
  const latest = (progress: Progress): string | undefined =>
    replaced
      .filter((gap) => coverageProgress(gap.progress) === progress)
      .flatMap((gap) => (gap.retryAt && compactRetryAt(gap.retryAt)) || [])
      .sort()
      .at(-1);
  if (
    rows.some((row) => row.continuingAdvisoryCount > 0) ||
    replaced.some((gap) => coverageProgress(gap.progress) === "CONTINUING")
  ) {
    const at = latest("CONTINUING");
    lines.push(
      `  GitHits is still checking; read again ${at ? `after ${at}` : "later"}.`,
    );
  }
  if (
    replaced.some((gap) => coverageProgress(gap.progress) === "REQUEST_AGAIN")
  ) {
    const at = latest("REQUEST_AGAIN");
    lines.push(
      at
        ? `  Request again after ${at} to continue some checks.`
        : "  Request again to continue some checks.",
    );
  }
  return lines;
}

/**
 * Compact coverage for a package report: the remaining gaps, then one row per
 * bundled component in place of the component-scoped advisory gaps.
 */
export function formatCompactCoverage(
  gaps: readonly GapGuidance[],
  rows: readonly VulnerabilityComponentCoverage[] | undefined,
  surface: "cli" | "mcp",
): string[] {
  const replaced = gaps.filter(replacedByComponentRow);
  return [
    ...formatCompactCoverageGaps(
      gaps.filter((gap) => !replacedByComponentRow(gap)),
      surface === "cli",
    ),
    ...formatComponentCoverage(rows ?? [], surface, {
      verbose: false,
      replaced,
    }),
  ];
}

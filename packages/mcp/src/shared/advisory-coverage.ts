import type {
  VulnerabilityComponentCoverage,
  VulnerabilityComponentReason,
  VulnerabilityCoverageGap,
} from "@githits/core-internal";
import {
  compactOriginLabels,
  coordinateKey,
  detailOriginLines,
  gapOriginLines,
} from "./distribution-origin.js";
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
  rows: readonly VulnerabilityComponentCoverage[] = [],
): string[] {
  return gaps.flatMap((gap) => {
    const retry =
      progressNote(gap, (retryAt) => retryAt) ??
      (gap.retryAt ? `Scheduled retry: ${gap.retryAt}` : "");
    return [
      `${gap.reason.toLowerCase()}: ${gap.advisoryId && !mentionsAdvisoryId(gap.message, gap.advisoryId) ? `${gap.advisoryId}. ` : ""}${gap.message} ${gap.nextStep}`,
      ...(retry ? [retry] : []),
      ...lookupLines(gap.advisoryId ? [gap.advisoryId] : [], lookup, ""),
      ...advisoryIdLines(groupedGapIds(gap, rows), lookup ? "cli" : "mcp", ""),
      ...gapOriginLines(gap.distributionOrigins, "  "),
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
  rows: readonly VulnerabilityComponentCoverage[] = [],
): string[] {
  const byAdvisory = new Map<string, GapGuidance[]>();
  const reportWide = new Set<string>();
  let advisoryChecks = 0;
  for (const gap of gaps) {
    if (!gap.advisoryId) {
      const ids = advisoryIdLines(
        groupedGapIds(gap, rows),
        lookup ? "cli" : "mcp",
        "  ",
      );
      reportWide.add([formatGapGuidance([gap]), ...ids].join("\n"));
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
 * The undecided IDs of a grouped gap that no component row lists: the
 * backend's `undecidedAdvisoryIds`, or every ID from a backend without them.
 * Empty for single-advisory gaps, report-wide checks and views without IDs.
 */
export function groupedGapIds(
  gap: GapGuidance,
  rows: readonly VulnerabilityComponentCoverage[],
): readonly string[] {
  if (gap.advisoryId || componentRowFor(gap, rows)) return [];
  return gap.undecidedAdvisoryIds !== undefined
    ? (gap.undecidedAdvisoryIds ?? [])
    : (gap.advisoryIds ?? []);
}

/** Whether a component gap is about this bundled component, version and platform. */
export function gapIsAbout(
  gap: Pick<GapGuidance, "component" | "componentVersion" | "platform">,
  component: { component: string; componentVersion: string; platform: string },
): boolean {
  return (
    gap.component === component.component &&
    gap.componentVersion === component.componentVersion &&
    gap.platform === component.platform
  );
}

/** The component row for a gap's bundled component, version and platform. */
export function componentRowFor(
  gap: GapGuidance,
  rows: readonly VulnerabilityComponentCoverage[],
): VulnerabilityComponentCoverage | undefined {
  if (!gap.component) return undefined;
  return rows.find((row) => gapIsAbout(gap, row));
}

/**
 * The gaps text prints. The backend decides which advisories are undecided,
 * ignoring scope and severity filters; a gap whose `undecidedAdvisoryIds` is
 * empty has none and is left out, because its message would present confirmed
 * advisories as undecided. A null list is a report-wide check. A backend
 * without the field keeps every gap.
 */
export function undecidedCoverageGaps<T extends GapGuidance>(
  gaps: readonly T[],
): T[] {
  return gaps.filter((gap) => gap.undecidedAdvisoryIds?.length !== 0);
}

/**
 * A check about the release as a whole: it names no advisory and counts none.
 * Package overviews print these verbatim and point to the vulnerability
 * report for the rest.
 */
export function isReportWideGap(
  gap: Pick<GapGuidance, "advisoryId" | "advisoryCount">,
): boolean {
  return !gap.advisoryId && gap.advisoryCount == null;
}

/**
 * Lookup rows stay whole, as `File:` rows do, so a command pastes as one line
 * however many IDs it names.
 */
export function isAdvisoryLookupRow(line: string): boolean {
  return line.trimStart().startsWith("Details: githits vulns ");
}

/** File rows keep each escaped path intact, including embedded spaces. */
export function isFileRow(line: string): boolean {
  return line.trimStart().startsWith("File: ");
}

/**
 * The backend's count of a row's members whose vendor patches were not
 * checked, as given: nothing when it counts none or is absent.
 */
function vendorPatchLines(
  row: VulnerabilityComponentCoverage,
  identity: string,
): string[] {
  const unchecked = row.uncheckedVendorPatchMemberCount;
  const members = row.memberCount;
  if (!unchecked || members === undefined) return [];
  const files =
    unchecked < members ? ` (${unchecked} of ${members} files)` : "";
  return [`    Vendor patches not checked for ${identity}${files}.`];
}

/**
 * Wrap coverage text but keep every lookup row whole. A component reason's
 * summary continues under a hanging indent, beside its IDs.
 */
export function wrapCoverageLines(
  text: string,
  wrap: (line: string, continuationIndent?: string) => string[],
): string[] {
  return text.split("\n").flatMap((line) => {
    if (isAdvisoryLookupRow(line) || isFileRow(line))
      return [sanitizeTerminalText(line)];
    const reason = /^(\s+)\d+(?:, still being checked)?: /.exec(line);
    return wrap(line, reason ? `${reason[1]}  ` : undefined);
  });
}

/**
 * Compact text gaps a component row replaces: gaps that name an advisory or
 * count a group of them, about a bundled component that has a row.
 */
export function replacedByComponentRow(
  gap: GapGuidance,
  rows: readonly VulnerabilityComponentCoverage[],
): boolean {
  return (
    (!!gap.advisoryId || gap.advisoryCount != null) &&
    !!componentRowFor(gap, rows)
  );
}

/**
 * Every ID on one row: the CLI as a `githits vulns` lookup, which callers
 * never wrap, and MCP, which has no lookup tool, as a list.
 */
export function advisoryIdLines(
  ids: readonly string[],
  surface: "cli" | "mcp",
  indent: string,
): string[] {
  if (!ids.length) return [];
  return surface === "cli"
    ? lookupLines(ids, true, indent)
    : [`${indent}${ids.map(sanitizeTerminalText).join(", ")}`];
}

function coverageProse(text: string): string {
  return sanitizeTerminalText(text.replace(/\s+/g, " ")).trim();
}

/**
 * One entry per bundled component, version and platform with unresolved
 * advisories, then each backend reason with every advisory it covers.
 * Reasons sharing a next step sit under it once, in the order the step first
 * appears; within a step they keep backend order. The row's unresolved count
 * stays independent of the reason counts, which can overlap, and of the gaps,
 * which can also cover advisories already reported as affected.
 */
export function formatComponentCoverage(
  rows: readonly VulnerabilityComponentCoverage[],
  surface: "cli" | "mcp",
  options: {
    verbose: boolean;
    replaced?: readonly GapGuidance[];
    /**
     * Coordinates shown with affected bundled groups, whose compact lines
     * name the row's origins; a compact row there names none.
     */
    withGroups?: ReadonlySet<string>;
  },
): string[] {
  if (!rows.length) return [];
  const pointer = surface === "mcp" ? "verbose=true" : "--verbose";
  const lines = [
    options.verbose
      ? "Unresolved bundled advisories"
      : `Unresolved bundled advisories; ${pointer} shows evidence`,
  ];
  let requestAgain = !!options.replaced?.some(
    (gap) => coverageProgress(gap.progress) === "REQUEST_AGAIN",
  );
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
    const continuing = row.continuingAdvisoryCount
      ? `, ${row.continuingAdvisoryCount} still being checked`
      : "";
    lines.push(
      `  ${identity}: ${total} ${total === 1 ? "advisory" : "advisories"}${continuing}`,
      // A row covers every member of its coordinate; groups can cover
      // fewer, so verbose rows keep their full list.
      ...(options.verbose
        ? detailOriginLines(row.distributionOrigins, "    ")
        : options.withGroups?.has(coordinateKey(row))
          ? []
          : compactOriginLabels(row.distributionOrigins).map(
              (label) => `    ${label}`,
            )),
      ...(options.verbose ? vendorPatchLines(row, identity) : []),
    );
    const bySteps = new Map<string, VulnerabilityComponentReason[]>();
    for (const reason of row.reasons) {
      const step = coverageProse(reason.nextStep);
      bySteps.set(step, [...(bySteps.get(step) ?? []), reason]);
    }
    for (const [step, reasons] of bySteps) {
      if (step) lines.push(`    ${step}`);
      for (const reason of reasons) {
        const progress = coverageProgress(reason.progress);
        if (progress === "REQUEST_AGAIN") requestAgain = true;
        const still = progress === "CONTINUING" ? ", still being checked" : "";
        lines.push(
          `      ${reason.advisoryCount}${still}: ${coverageProse(reason.summary)}`,
          ...advisoryIdLines(reason.advisoryIds, surface, "        "),
        );
      }
    }
  }
  // Verbose text gives each gap its own progress and time. Choosing one time
  // for several checks is the backend's judgment, so compact text names none.
  if (requestAgain && !options.verbose)
    lines.push(`  Some checks can be requested again; ${pointer} shows when.`);
  return lines;
}

/**
 * Compact coverage for a package report: the remaining gaps, then one row per
 * bundled component in place of the component-scoped advisory gaps. Callers
 * pass the gaps through `undecidedCoverageGaps` first.
 */
export function formatCompactCoverage(
  gaps: readonly GapGuidance[],
  rows: readonly VulnerabilityComponentCoverage[] | undefined,
  surface: "cli" | "mcp",
  withGroups?: ReadonlySet<string>,
): string[] {
  const all = rows ?? [];
  const replaced = gaps.filter((gap) => replacedByComponentRow(gap, all));
  return [
    ...formatCompactCoverageGaps(
      gaps.filter((gap) => !replacedByComponentRow(gap, all)),
      surface === "cli",
      all,
    ),
    ...formatComponentCoverage(all, surface, {
      verbose: false,
      replaced,
      withGroups,
    }),
  ];
}

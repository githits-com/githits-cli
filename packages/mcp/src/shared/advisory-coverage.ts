import type {
  VulnerabilityBatchAssessment,
  VulnerabilityComponentCounts,
  VulnerabilityComponentCoverage,
  VulnerabilityComponentReason,
  VulnerabilityCoverageGap,
} from "@githits/core-internal";
import {
  gapOriginLines,
  mergedOriginLines,
  originKey,
} from "./distribution-origin.js";
import {
  bundledPlatform,
  checkedPlatforms,
  foldedRowLine,
  foldRows,
  groupBy,
  mergePlatforms,
  perPlatformLines,
  platformNames,
} from "./platform-rows.js";
import { quoteCliArg } from "./shell-quote.js";
import { sanitizeTerminalText } from "./terminal-text.js";

type GapGuidance = Omit<
  VulnerabilityCoverageGap,
  | "check"
  | "advisoryId"
  | "retryAt"
  | "progress"
  | "advisoryCount"
  | "component"
  | "componentVersion"
  | "platform"
  | "divergedFixBoundary"
> & {
  advisoryId?: string | null;
  retryAt?: string | null;
  progress?: string | null;
  advisoryCount?: number | null;
  component?: string | null;
  componentVersion?: string | null;
  platform?: string | null;
};

type RetryGuidance = Pick<GapGuidance, "progress" | "retryAt"> & {
  nextStep?: string;
};

type Progress = "CONTINUING" | "REQUEST_AGAIN" | "STOPPED";

const PROGRESS_LABELS: Record<Progress, string> = {
  CONTINUING: "still being checked",
  REQUEST_AGAIN: "can be requested again",
  STOPPED: "stopped",
};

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
 * `retryAt` is when a new request can help. The backend's `nextStep` already
 * says so for both, so only a time is added to it. STOPPED: no retry.
 * Undefined when progress was not selected.
 */
function progressNote(
  gap: RetryGuidance,
  time: (retryAt: string) => string | undefined,
): string | undefined {
  const progress = coverageProgress(gap.progress);
  if (!progress) return undefined;
  const at = gap.retryAt ? time(gap.retryAt) : undefined;
  switch (progress) {
    case "CONTINUING":
      if (at) return `Read again after ${at}.`;
      return gap.nextStep?.trim()
        ? ""
        : "GitHits is still checking; read again later.";
    case "REQUEST_AGAIN":
      if (at) return `Request again after ${at}.`;
      return gap.nextStep?.trim()
        ? ""
        : "Request again to continue this check.";
    default:
      return "";
  }
}

/**
 * Verbose retry guidance for one gap: the exact time, worded by progress.
 * Empty when there is nothing to do.
 */
export function verboseRetryNote(gap: RetryGuidance): string {
  const note = progressNote(gap, (retryAt) => retryAt);
  if (note !== undefined) return note;
  return gap.retryAt ? `Scheduled retry: ${gap.retryAt}.` : "";
}

/** The backend's reason for an open upgrade result. */
export interface OpenResultReason {
  code: string;
  summary: string;
  nextStep: string;
  retryAt: string | null;
}

/**
 * What makes two reasons the same. Their text cannot tell: it rounds the retry
 * time and has no code.
 */
export function openResultKey(
  reason: OpenResultReason | null | undefined,
): unknown {
  return (
    reason && [reason.code, reason.summary, reason.nextStep, reason.retryAt]
  );
}

/** That reason with its next step, and when to read the result again. */
export function openResultText(
  { summary, nextStep, retryAt }: OpenResultReason,
  verbose = false,
  /** What the component rows already say of it; never when to read again. */
  listed: { summary?: boolean; step?: boolean } = {},
): string {
  const time = verbose ? (value: string): string => value : compactRetryAt;
  const retry =
    retryAt && progressNote({ progress: "CONTINUING", retryAt }, time);
  return [
    listed.summary ? undefined : summary,
    listed.step ? undefined : nextStep,
    retry,
  ]
    .map((text) => coverageProse(text ?? ""))
    .filter(Boolean)
    .join(" ");
}

/**
 * CLI lookup for advisory IDs named by unresolved checks. MCP has no
 * advisory lookup tool, so MCP callers pass no lookup.
 */
export function advisoryLookupCommand(ids: readonly string[]): string {
  const separator = ids.some((id) => id.startsWith("-")) ? "-- " : "";
  return `githits vulns ${separator}${ids.map(quoteCliArg).join(" ")}`;
}

const REASONS_LABEL = "Reasons and IDs: ";
/** When the text already lists every ID. */
const ONLY_REASONS_LABEL = "Reasons: ";
const FINDINGS_LABEL = "Advisories and fixes: ";

/** Callers never wrap a command row, as with `File:` rows, so it pastes whole. */
export function isCommandRow(line: string): boolean {
  const row = line.trimStart();
  return (
    row.startsWith("Details: githits vulns ") ||
    row.startsWith(REASONS_LABEL) ||
    row.startsWith(ONLY_REASONS_LABEL) ||
    row.startsWith(FINDINGS_LABEL)
  );
}

/** One advisory's lookup on a row of its own; MCP has no lookup tool. */
function lookupLines(
  id: string | null | undefined,
  lookup: boolean,
  indent: string,
): string[] {
  return lookup && id
    ? [`${indent}Details: ${advisoryLookupCommand([id])}`]
    : [];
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

/** Every advisory ID on one row, which wraps as a list. */
export function advisoryIdLines(
  ids: readonly string[],
  indent: string,
): string[] {
  return ids.length
    ? [`${indent}IDs: ${ids.map(sanitizeTerminalText).join(", ")}`]
    : [];
}

/** The IDs of one check: a single ID is a CLI lookup, several are a list. */
export function checkIdLines(
  ids: readonly string[],
  lookup: boolean,
  indent: string,
): string[] {
  return lookup && ids.length === 1
    ? lookupLines(ids[0], lookup, indent)
    : advisoryIdLines(ids, indent);
}

/**
 * Each distinct guidance once, with every member it is about: an advisory ID
 * or a list position. Guidance about the same members reads as one. The widest
 * comes first; equal widths keep the order of the members.
 */
function groupGuidance<T extends string | number>(
  checks: readonly { gap: GapGuidance; members: readonly T[] }[],
  verbose: boolean,
): { guidance: string; members: T[]; gaps: GapGuidance[] }[] {
  const uses = new Map<string, { gap: GapGuidance; members: Set<T> }>();
  for (const { gap, members } of checks) {
    // Verbose text lists the origins, so gaps with others stay apart.
    const key = JSON.stringify([
      formatGapGuidance([gap], verbose),
      verbose ? gapOriginLines(gap.distributionOrigins, "") : [],
    ]);
    const use = uses.get(key) ?? { gap, members: new Set<T>() };
    for (const member of members) use.members.add(member);
    uses.set(key, use);
  }
  const compare = (a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);
  const groups = new Map<
    string,
    { gaps: GapGuidance[]; members: T[]; first: T | undefined }
  >();
  for (const { gap, members } of uses.values()) {
    const sorted = [...members].sort(compare);
    const key = JSON.stringify(sorted);
    const group = groups.get(key) ?? {
      gaps: [],
      members: [...members],
      first: sorted[0],
    };
    group.gaps.push(gap);
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        b.members.length - a.members.length ||
        (a.first !== undefined && b.first !== undefined
          ? compare(a.first, b.first)
          : 0),
    )
    .map(({ gaps, members }) => ({
      guidance: formatGapGuidance(gaps, verbose),
      members,
      gaps,
    }));
}

/**
 * Checks grouped by guidance under the number of distinct advisories they
 * leave undecided. Checks overlap, so the header counts IDs, never rows or
 * row counts, and gives no number when a group's IDs were not selected.
 * Checks that name no advisory follow, uncounted. Verbose text adds exact
 * retry times and the details of each gap's origins.
 */
export function formatCoverageGaps(
  gaps: readonly GapGuidance[],
  lookup = false,
  rows: readonly VulnerabilityComponentCoverage[] = [],
  verbose = false,
): string[] {
  const origins = (entries: readonly GapGuidance[]): string[] =>
    verbose
      ? [
          ...new Set(
            entries.flatMap((gap) =>
              gapOriginLines(gap.distributionOrigins, "    "),
            ),
          ),
        ]
      : [];
  const checks: { gap: GapGuidance; members: readonly string[] }[] = [];
  const unnamed = new Map<string, string[]>();
  let countable = true;
  for (const gap of gaps) {
    const members = compactGapIds(gap, rows);
    if (members.length) {
      checks.push({ gap, members });
      continue;
    }
    unnamed.set(formatGapGuidance([gap], verbose), origins([gap]));
    if (gap.advisoryCount && !componentRowFor(gap, rows)) countable = false;
  }
  // Groups keep the backend's ID order; single advisories follow by ID.
  const id = ({ gap }: { gap: GapGuidance }): string => gap.advisoryId ?? "";
  checks.sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));
  const undecided = new Set(checks.flatMap(({ members }) => members));
  // A grouped message can name some of its advisories, so its IDs stay a row.
  const grouped = new Set(
    checks.flatMap(({ gap, members }) => (gap.advisoryId ? [] : members)),
  );
  const lines: string[] = [];
  if (undecided.size)
    lines.push(
      countable
        ? `${undecided.size} undecided ${undecided.size === 1 ? "advisory" : "advisories"}`
        : "Undecided advisories",
    );
  for (const { guidance, members, gaps: own } of groupGuidance(
    checks,
    verbose,
  )) {
    const [id] = members;
    if (lookup || members.length > 1 || !id || grouped.has(id))
      lines.push(`  ${guidance}`, ...checkIdLines(members, lookup, "  "));
    // Without a lookup, one ID labels its guidance unless that names it.
    else
      lines.push(
        mentionsAdvisoryId(guidance, id)
          ? `  ${guidance}`
          : `  ${sanitizeTerminalText(id)}: ${guidance}`,
      );
    lines.push(...origins(own));
  }
  return lines.concat(
    [...unnamed].sort(([a], [b]) => (a < b ? -1 : 1)).flat(2),
  );
}

/**
 * The backend message without its leading advisory ID, which the group's label
 * or lookup names instead: identical causes group only without it.
 */
function compactGapMessage({ advisoryId, message }: GapGuidance): string {
  const prefix = `${advisoryId} — `;
  return advisoryId && message.startsWith(prefix)
    ? message.slice(prefix.length)
    : message;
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
 * with its own gap. Verbose text keeps its exact time.
 */
function formatGapGuidance(
  gaps: readonly GapGuidance[],
  verbose = false,
): string {
  const time = verbose ? (value: string): string => value : compactRetryAt;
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
    const note = progressNote(gap, time);
    // Without selected progress, a scheduled retry keeps its plain wording.
    const retry = note === undefined && gap.retryAt && time(gap.retryAt);
    if (!note && !retry) {
      reasons.add(prose(compactGapMessage(gap)));
      steps.add(prose(gap.nextStep));
      continue;
    }
    const guidance = prose(`${compactGapMessage(gap)} ${gap.nextStep}`);
    retries.add(
      note
        ? `${guidance} ${note}`
        : `${guidance.replace(/\.$/, "")} (retry after ${retry}).`,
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

/** The undecided advisories compact text lists for a gap. */
function compactGapIds(
  gap: GapGuidance,
  rows: readonly VulnerabilityComponentCoverage[],
): readonly string[] {
  return gap.advisoryId ? [gap.advisoryId] : groupedGapIds(gap, rows);
}

/**
 * Whether a component gap is about this bundled component, version and
 * platform. The backend gives one gap without a platform for a check that is
 * the same on several, and its message names them.
 */
export function gapIsAbout(
  gap: Pick<GapGuidance, "component" | "componentVersion" | "platform">,
  component: { component: string; componentVersion: string; platform: string },
): boolean {
  return (
    gap.component === component.component &&
    gap.componentVersion === component.componentVersion &&
    (gap.platform == null || gap.platform === component.platform)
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
 * The component rows undecided views list. The backend can also send a row
 * with nothing unresolved, for the component's other facts; JSON keeps it.
 */
export function undecidedComponentRows<
  T extends { unresolvedAdvisoryCount: number },
>(rows: readonly T[]): T[] {
  return rows.filter((row) => row.unresolvedAdvisoryCount > 0);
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

const REPORT_CHECKS_HEADING = "Incomplete checks for this release";
const COMPONENT_CHECKS_HEADING = "Incomplete checks for bundled components";

/** A bundled component's row or affected group, or a check about one. */
interface ComponentIdentity {
  component: string;
  componentVersion: string;
  platform: string;
}

/**
 * The checks without an advisory that print with `own`: each goes to the
 * first of `entries` it is about, so it prints once. A check without a platform
 * is about all of its version. One without a version goes with no entry: only
 * the backend knows which version it is about, even when the report has one.
 */
export function checksOf<T extends GapGuidance>(
  checks: readonly T[],
  entries: readonly ComponentIdentity[],
  own: readonly ComponentIdentity[] = entries,
): T[] {
  return checks.filter((check) => {
    const { component, componentVersion, platform } = check;
    if (!component || !componentVersion) return false;
    const first = entries.find(
      (entry) =>
        sameComponent(entry, { component }) &&
        entry.componentVersion === componentVersion &&
        (!platform || entry.platform === platform),
    );
    return !!first && own.includes(first);
  });
}

/**
 * The checks of a row under it, with the backend's text as given. A check that
 * is not about every platform of the row (`entries`) names its own.
 */
export function componentCheckLines(
  checks: readonly GapGuidance[],
  verbose: boolean,
  entries: readonly { platform: string }[] = [],
): string[] {
  const row = checkedPlatforms(entries);
  const texts = groupBy(checks, (check) => [
    standaloneCheck(check, verbose),
    verbose ? gapOriginLines(check.distributionOrigins, "") : [],
  ]);
  return [...texts.values()].flatMap((same) => {
    const [check] = same;
    if (!check) return [];
    const own = same.flatMap(({ platform }) => (platform ? { platform } : []));
    const names =
      row.size > 1 && own.length === same.length ? platformNames(own, row) : "";
    const line = `    Check incomplete${names ? ` (${names})` : ""}: ${standaloneCheck(check, verbose)}`;
    return verbose ? withOrigins(line, check, "      ").split("\n") : [line];
  });
}

/** Verbose text adds the details of a check's own origins. */
function withOrigins(line: string, gap: GapGuidance, indent = "  "): string {
  return [line, ...gapOriginLines(gap.distributionOrigins, indent)].join("\n");
}

/** Verbose text keeps exact retry times. */
function standaloneCheck(gap: GapGuidance, verbose: boolean): string {
  return verbose
    ? coverageProse(
        [gap.message, gap.nextStep, verboseRetryNote(gap)].join(" "),
      )
    : formatGapGuidance([gap]);
}

/**
 * Where checks that name no advisory print. One about a bundled component
 * goes with that component. Verbose text puts it under the undecided row, else
 * the affected group. Compact text has no undecided rows: it puts the check
 * under the affected group, else leaves it to verbose text when the
 * component's undecided advisories are in the report's count. The rest,
 * including a check about a component the report covers nowhere or without its
 * version, stay for `formatReportChecks`.
 */
export function placeComponentChecks<T extends GapGuidance>(
  checks: readonly T[],
  rows: readonly VulnerabilityComponentCounts[],
  groups: readonly ComponentIdentity[],
  verbose: boolean,
): { undecided: T[]; affected: T[]; rest: T[] } {
  const all = verbose ? [] : checksOf(checks, groups);
  const undecided = checksOf(checks, undecidedComponentRows(rows)).filter(
    (check) => !all.includes(check),
  );
  const affected = verbose
    ? checksOf(
        checks.filter((check) => !undecided.includes(check)),
        groups,
      )
    : all;
  return {
    undecided,
    affected,
    rest: checks.filter(
      (check) => !undecided.includes(check) && !affected.includes(check),
    ),
  };
}

/**
 * Separate the checks that leave advisories undecided from the checks that
 * name no advisory: those about the release, and those about one component.
 */
export function splitReportChecks<T extends GapGuidance>(
  gaps: readonly T[],
): { advisoryGaps: T[]; reportChecks: T[] } {
  const isReportCheck = (gap: T): boolean =>
    isReportWideGap(gap) &&
    !gap.advisoryIds?.length &&
    !gap.undecidedAdvisoryIds?.length;
  return {
    advisoryGaps: gaps.filter((gap) => !isReportCheck(gap)),
    reportChecks: gaps.filter(isReportCheck),
  };
}

/** Guidance that several listed advisories have in common. */
interface SharedGuidance {
  guidance: string;
  /** The advisories it is about; empty when it is about every listed one. */
  ids: string[];
}

/**
 * Where the checks of undecided advisories print when a list shows them, so
 * that each appears once. `listed` holds each entry's names, its ID first. A
 * check goes under its entry; guidance that repeats for several is `shared`
 * and heads the list, widest first. `rest` keeps the checks of advisories the
 * report does not list, and in verbose text those with origins to detail.
 */
export function placeListedChecks<T extends GapGuidance>(
  gaps: readonly T[],
  listed: readonly (readonly string[])[],
  verbose = false,
): { shared: SharedGuidance[]; reasons: (string | undefined)[]; rest: T[] } {
  const rest: T[] = [];
  const checks: { gap: T; members: number[] }[] = [];
  for (const gap of gaps) {
    const ids =
      gap.component || (verbose && gap.distributionOrigins?.length)
        ? []
        : gap.advisoryId
          ? [gap.advisoryId]
          : groupedGapIds(gap, []);
    const entries = listed.flatMap((names, index) =>
      ids.some((id) => names.includes(id)) ? [index] : [],
    );
    const left = ids.filter(
      (id) => !listed.some((names) => names.includes(id)),
    );
    if (!entries.length) {
      rest.push(gap);
      continue;
    }
    if (left.length) rest.push({ ...gap, undecidedAdvisoryIds: left });
    checks.push({ gap, members: entries });
  }
  const reasons = listed.map((): string | undefined => undefined);
  const shared: SharedGuidance[] = [];
  for (const { guidance, members } of groupGuidance(checks, verbose)) {
    const [entry] = members;
    if (members.length === 1 && entry !== undefined) reasons[entry] = guidance;
    else
      shared.push({
        guidance,
        ids:
          members.length === listed.length
            ? []
            : members
                .sort((a, b) => a - b)
                .flatMap((index) => listed[index]?.[0] ?? []),
      });
  }
  return { shared, reasons, rest };
}

/**
 * Checks about the release as a whole, under a label of their own so they
 * never read as part of a component's advisories. Checks about a component
 * without an entry in the report come first, under theirs. Messages stay
 * verbatim.
 */
export function formatReportChecks(
  gaps: readonly GapGuidance[],
  verbose: boolean,
): string[] {
  const about = gaps.filter((gap) => gap.component);
  const release = gaps.filter((gap) => !gap.component);
  const checks = verbose
    ? release.map((gap) => withOrigins(standaloneCheck(gap, true), gap))
    : formatCoverageGaps(release);
  const section = (heading: string, lines: readonly string[]): string[] =>
    lines.length
      ? [
          heading,
          ...[...new Set(lines)].flatMap((line) =>
            line.split("\n").map((part) => `  ${part}`),
          ),
        ]
      : [];
  return separated(
    section(
      COMPONENT_CHECKS_HEADING,
      about.map((gap) => {
        const line = `${checkedComponent(gap)}: ${standaloneCheck(gap, verbose)}`;
        return verbose ? withOrigins(line, gap) : line;
      }),
    ),
    section(REPORT_CHECKS_HEADING, checks),
  );
}

/** Names a check's component, with the version and platform it gives. */
function checkedComponent({
  component,
  componentVersion,
  platform,
}: GapGuidance): string {
  return sanitizeTerminalText(
    `${component}${componentVersion ? ` ${componentVersion}` : ""}${platform ? ` (${bundledPlatform(platform)})` : ""}`,
  );
}

/** File rows keep each escaped path intact, including embedded spaces. */
export function isFileRow(line: string): boolean {
  return line.trimStart().startsWith("File: ");
}

/**
 * The backend's count of a row's members whose vendor patches were not
 * checked, as given: nothing when it counts none or is absent.
 */
function vendorPatchLines(row: VulnerabilityComponentCoverage): string[] {
  const unchecked = row.uncheckedVendorPatchMemberCount;
  const members = row.memberCount;
  if (!unchecked || members === undefined) return [];
  const files =
    unchecked < members ? ` (${unchecked} of ${members} files)` : "";
  // The row above names the platforms.
  return [
    `    Vendor patches not checked for ${sanitizeTerminalText(`${row.component} ${row.componentVersion}`)}${files}.`,
  ];
}

/**
 * Wrap coverage text but keep every command row whole. A component reason's
 * summary continues under a hanging indent, beside its IDs.
 */
export function wrapCoverageLines(
  text: string,
  wrap: (line: string, continuationIndent?: string) => string[],
): string[] {
  return text.split("\n").flatMap((line) => {
    if (isCommandRow(line) || isFileRow(line))
      return [sanitizeTerminalText(line)];
    const reason =
      /^(\s+)(?:\d+(?:, still being checked)?|Also(?: \([^)]*\))?): /.exec(
        line,
      );
    return wrap(line, reason ? `${reason[1]}  ` : undefined);
  });
}

/** The shared verdicts of an opening without a confirmed advisory to count. */
export const affectedVersion = "This version is affected.";
export const noneKnown = "No known advisories affect this version.";
export const noneConfirmed =
  "No advisories are confirmed to affect this version.";

/** Why the package itself has no verdict; `bundled` components can have one. */
export function uncheckedPackage(
  unsupported: boolean,
  bundled = false,
): string {
  if (unsupported)
    return `Advisory checks${bundled ? " of the package itself" : ""} are not supported for this registry.`;
  return `GitHits could not check ${bundled ? "the package itself" : "this version"} for advisories.`;
}

/**
 * The first sentence of a report or batch target with affected advisories or
 * undecided bundled ones, or none without them. It separates the package
 * itself from its bundled components only when those are involved. Their
 * counts can overlap, so each stands alone. A `direct` count of zero counts
 * only when `directChecked`, so that nothing claims a package that was not
 * assessed, or only partly selected, has no advisories. The undecided
 * advisories are part of the verdict only when nothing is confirmed;
 * otherwise they follow the findings. The same goes for the possibly affected.
 */
export function affectedOutcome(counts: {
  direct: number;
  directChecked: boolean;
  /** Severity counts of the `direct` advisories, such as `1 high`. */
  directSpread?: string;
  bundledIds: readonly string[];
  bundledSpread?: string;
  /** From `undecidedStatement`. */
  undecided?: string;
  /** The bundled advisories listed as possibly affecting. */
  possible?: number;
}): string | undefined {
  const { undecided, possible = 0 } = counts;
  const bundled = new Set(counts.bundledIds).size;
  const direct = counts.direct || (counts.directChecked ? 0 : undefined);
  const affect = (n: number, noun = true): string =>
    `${n}${noun ? (n === 1 ? " advisory" : " advisories") : ""} ${n === 1 ? "affects" : "affect"}`;
  const spread = (text: string | undefined): string =>
    text ? ` (${text})` : "";
  const affected: string[] = [];
  if (direct)
    affected.push(
      `${affect(direct)} ${bundled || undecided || possible ? "the package itself" : "this version"}${spread(counts.directSpread)}`,
    );
  if (bundled)
    affected.push(
      `${affect(bundled, !direct)} bundled components${spread(counts.bundledSpread)}`,
    );
  if (bundled && direct === 0)
    affected.push("none are known to affect the package itself");
  if (affected.length) return `${affected.join("; ")}.`;
  if (!undecided && !possible) return undefined;
  return withUndecided(direct === 0 ? noneConfirmed : "", undecided, {
    possible,
  });
}

/**
 * One verdict, empty without one, with how many bundled advisories are listed
 * as possibly affecting and what GitHits could not determine, as one sentence
 * if short.
 */
export function withUndecided(
  verdict: string,
  undecided: string | undefined,
  options: {
    possible?: number;
    /** A severity filter applies to the verdict and not to `possible`. */
    severityFiltered?: boolean;
  } = {},
): string {
  const { possible, severityFiltered } = options;
  const scope = severityFiltered ? " of any severity" : "";
  // Only that verdict counts the same advisories.
  const noun =
    verdict === noneConfirmed && !scope
      ? ""
      : possible === 1
        ? " advisory"
        : " advisories";
  const open = [
    possible
      ? `${possible}${noun}${scope} possibly ${possible === 1 ? "affects" : "affect"} bundled components.`
      : "",
    undecided,
  ]
    .filter(Boolean)
    .join(" ");
  if (!open || !verdict) return open || verdict;
  return /^[^.;]*\.$/.test(verdict)
    ? `${verdict.slice(0, -1)}; ${open}`
    : `${verdict} ${open}`;
}

/** Whether a release of the package itself was assessed, for a zero count. */
export function packageAssessed(
  version: string | null | undefined,
  status: string | null | undefined,
): boolean {
  return !!version && !/^(unsupported|not_assessed)$/i.test(status ?? "");
}

/** Every unresolved ID of a row, however the view selected them. */
export function rowAdvisoryIds(row: VulnerabilityComponentCoverage): string[] {
  return row.advisoryIds ?? row.reasons.flatMap((reason) => reason.advisoryIds);
}

/**
 * The undecided advisories no component row holds. A check about files GitHits
 * could not identify is among them, so they are not all the package's own.
 */
export function undecidedOutsideStatement(count: number): string {
  return `GitHits could not determine whether ${count} ${count === 1 ? "advisory applies" : "advisories apply"} to the package or to bundled files it could not identify.`;
}

/**
 * The heading for advisories that are undecided for the same bundled
 * components, versions and platforms, or nothing when no component row holds
 * the advisory. `names` has its ID and aliases.
 */
export function undecidedComponentsHeading(
  names: readonly string[],
  rows: readonly VulnerabilityComponentCoverage[],
): string | undefined {
  const own = rows.filter((row) =>
    rowAdvisoryIds(row).some((id) => names.includes(id)),
  );
  if (!own.length) return undefined;
  // Always with the platforms: no other line of a compact list names them.
  const components = mergePlatforms(own, () => null).map(
    (row) =>
      `${sanitizeTerminalText(`${row[0]?.component} ${row[0]?.componentVersion}`)} (${row.map(({ platform }) => bundledPlatform(platform)).join(", ")})`,
  );
  return `Undecided for bundled ${components.join("; ")}:`;
}

/**
 * The one statement about bundled advisories GitHits could not decide. It
 * counts each advisory once: rows for several platforms can share them. An
 * advisory confirmed for the package or another component, version or platform is
 * already counted as affected, and one in `listed` is already shown as
 * undecided, so neither is counted again. Where the checked platforms differ,
 * it ends with the count of each.
 */
export function undecidedStatement(
  rows: readonly VulnerabilityComponentCoverage[],
  options: {
    /** The IDs of every reported affected advisory. */
    confirmed?: Iterable<string>;
    /** Some confirmed advisory is not in `confirmed`, so the count can hold it. */
    unknownConfirmed?: boolean;
    /** Undecided advisories listed above the statement. */
    listed?: Iterable<string>;
    /** Unresolved advisories no row holds. */
    unlisted?: readonly UnlistedAdvisories[];
    /** The reported groups: a platform with a group and no row has none. */
    groups?: readonly { platform: string }[];
    /** The rows follow, so say how many affected advisories they hold too. */
    verbose?: boolean;
  } = {},
): string | undefined {
  const confirmed = new Set(options.confirmed);
  const listed = new Set(options.listed);
  const all = new Set([
    ...rows.flatMap(rowAdvisoryIds),
    ...(options.unlisted ?? []).flatMap((rest) => rest.ids),
  ]);
  const counted = new Set(
    [...all].filter((id) => !confirmed.has(id) && !listed.has(id)),
  );
  const both = [...all].filter((id) => confirmed.has(id)).length;
  const sentences: string[] = [];
  if (counted.size) {
    const kind = listed.size
      ? " other"
      : confirmed.size && !options.unknownConfirmed
        ? " more"
        : "";
    // A row without a counted advisory is not what this sentence is about.
    const pending = rows.filter(
      (row) =>
        row.continuingAdvisoryCount &&
        rowAdvisoryIds(row).some((id) => counted.has(id)),
    );
    const pendingIds = pending.flatMap((row) => [
      ...new Set(rowAdvisoryIds(row)),
    ]);
    // The backend counts these per row: rows that share advisories have no
    // sum, and a row with an advisory left out above has no count of its own.
    const continuing =
      new Set(pendingIds).size === pendingIds.length &&
      pendingIds.every((id) => counted.has(id))
        ? pending.reduce((sum, row) => sum + row.continuingAdvisoryCount, 0)
        : "some";
    sentences.push(
      undecidedSentence(
        counted.size,
        kind,
        continuing,
        options.unlisted?.length
          ? ""
          : undecidedByPlatform(rows, options.groups, counted),
      ),
    );
  }
  if (options.verbose && both)
    sentences.push(
      `${both} of the affected advisories ${both === 1 ? "is" : "are"} also undecided for another component, version or platform.`,
    );
  return sentences.join(" ") || undefined;
}

function undecidedSentence(
  count: number,
  kind: "" | " more" | " other",
  continuing: number | "some",
  platforms = "",
): string {
  return `GitHits could not determine whether ${count}${kind} bundled ${count === 1 ? "advisory applies" : "advisories apply"}${continuing ? ` (${continuing} still being checked; read again later)` : ""}${platforms}.`;
}

/**
 * The undecided statement from the backend's count for the release, which
 * leaves out every confirmed advisory. The rows can hold confirmed ones, so
 * they give no count per platform, and a running check is said apart: it can be
 * about an advisory that the count leaves out.
 */
export function undecidedCountStatement(
  count: number,
  rows: readonly VulnerabilityComponentCounts[],
  /** What the count adds to: affected advisories, or possibly affecting ones. */
  kind: " more" | " other",
): string | undefined {
  return (
    [
      ...(count ? [undecidedSentence(count, kind, 0)] : []),
      ...(rows.some((row) => row.continuingAdvisoryCount)
        ? ["Some bundled checks are still running; read again later."]
        : []),
    ].join(" ") || undefined
  );
}

/**
 * ` on a` when one row of platforms holds them all, `: 4 on a; 14 on b` when
 * they differ, or empty when every checked platform has the same. Only
 * `counted` advisories count.
 */
function undecidedByPlatform(
  rows: readonly VulnerabilityComponentCoverage[],
  groups: readonly { platform: string }[] | undefined,
  counted: ReadonlySet<string>,
): string {
  const ids = (entries: readonly VulnerabilityComponentCoverage[]): string[] =>
    distinctIds(entries).filter((id) => counted.has(id));
  const checked = checkedPlatforms(groups, rows);
  // A file for any platform is part of each platform's result.
  if (checked.has("any")) return "";
  const undecided = groupBy(
    [
      ...groupBy(undecidedComponentRows(rows), (row) => row.platform).values(),
    ].filter((entries) => ids(entries).length),
    ids,
  );
  const counts = [...undecided.values()].map((entries) => ({
    count: ids(entries[0] ?? []).length,
    names: platformNames(entries.flat(), checked),
  }));
  if (counts.length < 2)
    return counts[0]?.names ? ` on ${counts[0].names}` : "";
  return `: ${counts.map(({ count, names }) => `${count} on ${names}`).join("; ")}`;
}

function distinctIds(
  rows: readonly VulnerabilityComponentCoverage[],
): string[] {
  return [...new Set(rows.flatMap(rowAdvisoryIds))].sort();
}

/** A gap that names an advisory, or counts a group, of one bundled component. */
function isComponentAdvisoryGap(gap: GapGuidance): boolean {
  return !!gap.component && (!!gap.advisoryId || gap.advisoryCount != null);
}

/**
 * Compact text gaps a component row replaces: component advisory gaps about a
 * bundled component that has a row.
 */
export function replacedByComponentRow(
  gap: GapGuidance,
  rows: readonly VulnerabilityComponentCoverage[],
): boolean {
  return isComponentAdvisoryGap(gap) && !!componentRowFor(gap, rows);
}

/** The undecided advisories a gap names, whatever rows there are. */
function gapAdvisoryIds(gap: GapGuidance): readonly string[] {
  return compactGapIds(gap, []);
}

/**
 * The undecided rows a gap belongs to: they give a reason for each of its
 * advisories. A suggested upgrade's gaps can leave out the version and
 * platform; one that fits several versions belongs to none, since only the
 * backend knows which it is about.
 */
function rowsForGap(
  gap: GapGuidance,
  rows: readonly VulnerabilityComponentCoverage[],
): VulnerabilityComponentCoverage[] {
  const ids = gapAdvisoryIds(gap);
  const { component } = gap;
  if (!component || !ids.length) return [];
  const own = undecidedComponentRows(rows).filter((row) => {
    const about = {
      component,
      componentVersion: gap.componentVersion ?? row.componentVersion,
      platform: gap.platform,
    };
    const named = new Set(rowAdvisoryIds(row));
    return gapIsAbout(about, row) && ids.every((id) => named.has(id));
  });
  return new Set(own.map((row) => row.componentVersion)).size > 1 ? [] : own;
}

/** What a gap adds to the row it belongs to. */
interface RowNote {
  /** The gap's message and next step, where the row lacks them. */
  texts: string[];
  ids: readonly string[];
  /** The advisory of a gap about one, which its texts can name. */
  advisoryId?: string;
  /** In words, with the time of a retry. */
  progress: string;
  /** Identities of the gap's origins, whether or not text names them here. */
  scope: string[];
  /** Names the gap's origins when they are not exactly the row's. */
  origins: string[];
}

/** What makes a check of two releases the same fact. */
function noteKey({ texts, ids, progress, scope }: RowNote): string {
  return JSON.stringify([texts, [...ids].sort(), progress, scope]);
}

/** A note with the index of its reason and the platforms it is about. */
interface PlacedNote extends RowNote {
  at: number | undefined;
  platforms: string[];
}

/** The progress of a check in the words that its reason would have. */
function noteProgress(gap: GapGuidance): string {
  const progress = coverageProgress(gap.progress);
  const time = gap.retryAt && progress !== "STOPPED" && verboseRetryNote(gap);
  return [
    (progress === "CONTINUING" || !time) &&
      PROGRESS_LABELS[progress ?? "STOPPED"],
    time && time.charAt(0).toLowerCase() + time.slice(1).replace(/\.$/, ""),
  ]
    .filter(Boolean)
    .join(", ");
}

/** A reason as the text shows it, without the advisories a pointer covers. */
interface ShownReason {
  /** Its index in the row. */
  at: number;
  advisoryIds: readonly string[];
}

/** The most specific reason shown with every one of the advisories. */
function smallestReason(
  reasons: readonly ShownReason[],
  ids: readonly string[],
): ShownReason | undefined {
  return reasons
    .filter(({ advisoryIds }) => ids.every((id) => advisoryIds.includes(id)))
    .sort((a, b) => a.advisoryIds.length - b.advisoryIds.length)[0];
}

/**
 * The message and next step of a gap, each whole, unless its row has the same
 * text for every advisory of the gap. The backend leaves out of a message what
 * the reasons say, and other wording can hold another action or cause. Only reasons with the gap's progress count, since
 * the same words can be about a check that stopped and one that runs. A gap
 * whose progress or retry time the row lacks, or that is about other origins
 * than the row's, keeps all of its text, because these qualify it.
 */
function rowNote(
  gap: GapGuidance,
  row: VulnerabilityComponentCoverage,
): RowNote | undefined {
  const ids = gapAdvisoryIds(gap);
  const progress = coverageProgress(gap.progress) ?? "STOPPED";
  const matching = row.reasons.filter(
    (reason) => coverageProgress(reason.progress) === progress,
  );
  const covering = (id: string): VulnerabilityComponentReason[] =>
    matching.filter((reason) => reason.advisoryIds.includes(id));
  const scope = [
    ...new Set((gap.distributionOrigins ?? []).map(originKey)),
  ].sort();
  const listed = new Set((row.distributionOrigins ?? []).map(originKey));
  const wholeRow =
    !scope.length ||
    (scope.length === listed.size && scope.every((key) => listed.has(key)));
  const partial =
    !gap.retryAt && wholeRow && ids.every((id) => covering(id).length > 0);
  const stated = ids.map(
    (id) =>
      new Set(
        covering(id).flatMap((reason) => [
          coverageProse(reason.summary),
          coverageProse(reason.nextStep),
        ]),
      ),
  );
  const missing = [
    coverageProse(compactGapMessage(gap)),
    coverageProse(gap.nextStep),
  ].filter(
    (text) => text && !(partial && stated.every((texts) => texts.has(text))),
  );
  if (!missing.length) return undefined;
  return {
    texts: missing,
    ids,
    ...(gap.advisoryId && { advisoryId: gap.advisoryId }),
    progress: noteProgress(gap),
    scope,
    origins: wholeRow
      ? []
      : gapOriginLines(
          gap.distributionOrigins,
          "  ",
          row.distributionOrigins ?? [],
        ),
  };
}

/**
 * `Also:` lines with what the gaps of a merged row add to it, for each reason
 * they follow. Gaps that differ only in the advisory they name, their platforms
 * or their progress share a line, which says what each is about.
 */
function rowNoteLines(
  gaps: readonly GapGuidance[],
  /** The platforms of the row; the first holds the reasons it prints. */
  merged: readonly VulnerabilityComponentCoverage[],
  rows: readonly VulnerabilityComponentCoverage[],
  shown: readonly ShownReason[],
  /** Whether the text has a row's note elsewhere. */
  listed: (note: RowNote, row: VulnerabilityComponentCoverage) => boolean,
): (
  /** The index of the reason, or undefined for notes that follow none. */
  reason: number | undefined,
  indent: string,
  /** The rows that give a note its IDs, unless its text does. */
  idLines: (ids: readonly string[], indent: string) => string[],
  /** The line above says that its reason is still being checked. */
  running?: boolean,
) => string[] {
  const notes = new Map<string, PlacedNote>();
  for (const gap of gaps) {
    const own = rowsForGap(gap, rows);
    for (const row of merged.filter((entry) => own.includes(entry))) {
      const note = rowNote(gap, row);
      if (!note || listed(note, row)) continue;
      const at = smallestReason(shown, note.ids)?.at;
      const key = JSON.stringify([
        at,
        note.texts,
        note.ids,
        note.progress,
        note.origins,
      ]);
      const known = notes.get(key) ?? { ...note, at, platforms: [] };
      if (!known.platforms.includes(row.platform))
        known.platforms.push(row.platform);
      notes.set(key, known);
    }
  }
  // The same text about advisories of several reasons follows the smallest
  // that lists all of them, else every reason.
  for (const same of groupBy([...notes.values()], (note) => [
    note.texts,
    note.origins,
  ]).values())
    if (new Set(same.map(({ at }) => at)).size > 1) {
      const ids = same.flatMap(({ ids }) => ids);
      const at = smallestReason(shown, ids)?.at;
      for (const note of same) note.at = at;
    }
  return (reason, indent, idLines, running = false) => {
    const own = [...notes.values()].filter(({ at }) => at === reason);
    const groups = groupBy(own, (note) => [
      note.texts.map((text) =>
        note.advisoryId ? text.replaceAll(note.advisoryId, "\0") : text,
      ),
      note.origins,
    ]);
    return [...groups.values()].flatMap((group) => {
      const [first] = group;
      if (!first) return [];
      const text = first.texts
        .flatMap((_, index) => [
          ...new Set(group.map((note) => note.texts[index] ?? "")),
        ])
        .join(" ");
      const scopes = noteScopes(group, merged.length, running);
      const [scope, ...others] = scopes;
      const sameIds = others.every(
        ({ ids }) =>
          ids.length === scope?.ids.length &&
          ids.every((id) => scope.ids.includes(id)),
      );
      const label = sameIds
        ? scopes
            .map(({ label }) => label)
            .filter(Boolean)
            .join("; ")
        : "";
      const named = group.every(
        ({ advisoryId }) => advisoryId && mentionsAdvisoryId(text, advisoryId),
      );
      // Under its reason, a list that says nothing means all of its IDs.
      const ownIds = (ids: readonly string[], indent: string): string[] => {
        const listed = idLines(ids, indent);
        return listed.length ? listed : advisoryIdLines(ids, indent);
      };
      return [
        `${indent}Also${label && ` (${label})`}: ${text}`,
        ...(sameIds
          ? named
            ? []
            : idLines(scope?.ids ?? [], `${indent}  `)
          : scopes.flatMap(({ label, ids }) => [
              `${indent}  ${label}:`,
              ...ownIds(ids, `${indent}    `),
            ])),
        ...first.origins.map((line) => `${indent}${line}`),
      ];
    });
  };
}

/**
 * What the checks with one text are about: their advisories for each set of
 * platforms and progress. A label has what differs from the row, or from the
 * other checks.
 */
function noteScopes(
  notes: readonly PlacedNote[],
  /** How many platforms the row has. */
  platforms: number,
  /** The reason above says that it is still being checked. */
  running: boolean,
): { label: string; ids: string[] }[] {
  const scopes = [
    ...groupBy(notes, (note) => [
      [...note.platforms].sort(),
      note.progress,
    ]).values(),
  ];
  const usual = PROGRESS_LABELS[running ? "CONTINUING" : "STOPPED"];
  const sameProgress = notes.every(
    ({ progress }) => progress === notes[0]?.progress,
  );
  const everywhere = notes.every((note) => note.platforms.length === platforms);
  return scopes.flatMap((own) => {
    const [first] = own;
    if (!first) return [];
    const names =
      first.platforms.length < platforms
        ? first.platforms.map(bundledPlatform).join(", ")
        : !everywhere && "all platforms";
    const progress =
      !(sameProgress && first.progress === usual) && first.progress;
    return {
      label: sanitizeTerminalText([names, progress].filter(Boolean).join(", ")),
      ids: [...new Set(own.flatMap(({ ids }) => ids))],
    };
  });
}

/**
 * Whether the component reasons explain a gap completely, so that it has no
 * text of its own. The backend sends no message for it then. A retry time and
 * origins of its own are not among the reasons, so a gap with either stays.
 */
function explainedByReasons(gap: GapGuidance): boolean {
  return (
    !coverageProse(gap.message) &&
    !gap.retryAt &&
    !gap.distributionOrigins?.length
  );
}

/**
 * Verbose text of the gaps that belong to no component row; the others are
 * with their row in `formatComponentCoverage`. It lists their IDs even when
 * the component has a row.
 */
export function formatVerboseCoverage(
  gaps: readonly GapGuidance[],
  rows: readonly VulnerabilityComponentCoverage[],
  surface: "cli" | "mcp",
): string[] {
  return formatCoverageGaps(
    gaps.filter(
      (gap) => !explainedByReasons(gap) && !rowsForGap(gap, rows).length,
    ),
    surface === "cli",
    [],
    true,
  );
}

function coverageProse(text: string): string {
  return sanitizeTerminalText(text.replace(/\s+/g, " ")).trim();
}

/** Why a row leaves each of its advisories undecided, to compare rows. */
function reasonsById(row: VulnerabilityComponentCoverage): Map<string, string> {
  const reasons = new Map<string, string[]>(
    rowAdvisoryIds(row).map((id) => [id, []]),
  );
  for (const { summary, nextStep, progress, advisoryIds } of row.reasons)
    for (const id of advisoryIds)
      reasons
        .get(id)
        ?.push(JSON.stringify([summary, nextStep, coverageProgress(progress)]));
  return new Map(
    [...reasons]
      .map(([id, own]): [string, string] => [id, own.sort().join()])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/**
 * Component rows with the platforms that have the same undecided advisories
 * for the same reasons together. Origins, unchecked files and checks can
 * differ within a row.
 */
function mergeCoverageRows(
  rows: readonly VulnerabilityComponentCoverage[],
): VulnerabilityComponentCoverage[][] {
  return mergePlatforms(rows, (entries) =>
    entries.map((row) => [
      row.unresolvedAdvisoryCount,
      row.continuingAdvisoryCount,
      [...reasonsById(row)],
    ]),
  );
}

/** Names a coverage row, with its platforms in a report that has several. */
function rowIdentity(
  row: readonly VulnerabilityComponentCoverage[],
  checked: readonly { platform: string }[],
): string {
  const [first] = row;
  if (!first) return "";
  const names = row.map((entry) => bundledPlatform(entry.platform)).join(", ");
  return sanitizeTerminalText(
    `${first.component} ${first.componentVersion}${checkedPlatforms(checked).size > 1 ? ` (${names})` : ""}`,
  );
}

const advisoryCount = (n: number): string =>
  `${n} ${n === 1 ? "advisory" : "advisories"}`;

/** The row under an affected count, with the call that lists the findings. */
export function findingsRow(call: string): string {
  return `${FINDINGS_LABEL}${call}`;
}

/** The row under the undecided statement, with the call that lists them. */
export function reasonsRow(call: string): string {
  return `${REASONS_LABEL}${call}`;
}

/**
 * Compact text: the undecided statement and where its reasons and IDs are.
 * With every advisory listed above there is no statement, only the call for
 * the reasons. Verbose text gives each check its own progress and time.
 * Choosing one time for several checks is the backend's judgment, so compact
 * text names none.
 */
export function undecidedStatementLines(
  statement: string | undefined,
  call: string,
  /** The checks the statement stands for. */
  replaced: readonly GapGuidance[],
  surface: "cli" | "mcp",
  /** Undecided advisories listed above, with all of their IDs or some. */
  listed?: "all" | "some",
): { sentence?: string; command?: string } {
  if (!statement && !listed) return {};
  const again = replaced.some(
    (gap) => coverageProgress(gap.progress) === "REQUEST_AGAIN",
  )
    ? `Some checks can be requested again; ${surface === "mcp" ? "verbose=true" : "--verbose"} shows when.`
    : undefined;
  return {
    sentence: [statement, again].filter(Boolean).join(" ") || undefined,
    command:
      statement || listed === "some"
        ? reasonsRow(call)
        : `${ONLY_REASONS_LABEL}${call}`,
  };
}

/** A listing elsewhere in the text that a row can point to. */
interface ListedRelease {
  /** The release it is about, such as `lxml 5.3.0`. */
  name: string;
  where: "above" | "below";
  rows: readonly VulnerabilityComponentCoverage[];
  /** The checks its rows print. */
  gaps: readonly GapGuidance[];
}

/**
 * The advisories of a suggested upgrade's row that the installed release has
 * undecided for the same reasons, on every platform of the row and of those
 * under it: the lines that point to them, and the advisories that still need
 * their reasons. The first platform has all of the row's advisories.
 */
function sameAsInstalled(
  row: readonly VulnerabilityComponentCoverage[],
  { name, where, rows }: ListedRelease,
): { lines: string[]; rest: Set<string> } {
  const own = new Map(row[0] && reasonsById(row[0]));
  const installed = row.map((entry) => {
    const same = rows.find((other) => gapIsAbout(other, entry));
    return {
      upgrade: new Set(rowAdvisoryIds(entry)),
      ids: new Map(same && reasonsById(same)),
    };
  });
  const same = [...own].flatMap(([id, reasons]) =>
    installed.every(
      ({ upgrade, ids }) => !upgrade.has(id) || ids.get(id) === reasons,
    )
      ? id
      : [],
  );
  const rest = new Set([...own.keys()].filter((id) => !same.includes(id)));
  if (!same.length) return { lines: [], rest };
  const all = new Set(installed.flatMap(({ ids }) => [...ids.keys()]));
  const missing = [...all].filter((id) => !same.includes(id));
  const release = sanitizeTerminalText(name);
  if (!missing.length)
    return {
      lines: [
        rest.size
          ? `    The ${advisoryCount(all.size)} listed ${where} for ${release}, for the same reasons, and ${rest.size} more:`
          : `    The same advisories, for the same reasons, as in ${release}; they are listed ${where}.`,
      ],
      rest,
    };
  // Name whichever IDs are fewer.
  return {
    lines:
      missing.length < same.length
        ? [
            `    ${same.length} of the ${all.size} advisories listed ${where} for ${release}, for the same reasons: all but ${missing.map(sanitizeTerminalText).join(", ")}.`,
          ]
        : [
            `    ${same.length} for the same ${same.length === 1 ? "reason" : "reasons"} as in ${release}, listed ${where}.`,
            ...advisoryIdLines(same, "      "),
          ],
    rest,
  };
}

/** The checks that the installed release's row at a coordinate prints. */
function rowNoteKeys(
  { rows, gaps }: ListedRelease,
  at: VulnerabilityComponentCoverage,
): Set<string> {
  const row = rows.find((other) => gapIsAbout(other, at));
  return new Set(
    gaps.flatMap((gap) => {
      const note =
        row && rowsForGap(gap, rows).includes(row) && rowNote(gap, row);
      return note ? noteKey(note) : [];
    }),
  );
}

/**
 * The IDs of a reason. When they include every ID that the possibly affected
 * section lists for this component version, they point to that list, and when
 * an earlier reason of the row has the same ones (`printed`), to that one.
 */
function reasonIdLines(
  ids: readonly string[],
  possible: readonly string[],
  indent: string,
  /** The first ID of each list so far, by its sorted IDs. */
  printed: Map<string, string>,
): string[] {
  const listed = new Set(possible);
  const key = [...ids].sort().join();
  const first = printed.get(key);
  if (first && ids.length > 2)
    return [
      `${indent}The same ${ids.length} as above, from ${sanitizeTerminalText(first)} on.`,
    ];
  const rest = ids.filter((id) => !listed.has(id));
  if (listed.size < 3 || ids.length - rest.length < listed.size) {
    if (ids[0]) printed.set(key, ids[0]);
    return advisoryIdLines(ids, indent);
  }
  return [
    `${indent}All ${listed.size} listed above as possibly affecting it${rest.length ? `, and ${rest.map(sanitizeTerminalText).join(", ")}` : "."}`,
  ];
}

/** A note's IDs beside those of its reason, which the row has just above. */
function noteIdLines(
  ids: readonly string[],
  above: readonly string[],
  list: () => string[],
  indent: string,
): string[] {
  const own = new Set(ids);
  const missing = above.filter((id) => !own.has(id));
  if (above.length - missing.length !== own.size) return list();
  if (!missing.length) return [];
  return missing.length < own.size && missing.length <= 3
    ? [
        `${indent}The advisories above, all but ${missing.map(sanitizeTerminalText).join(", ")}.`,
      ]
    : list();
}

/** The one ID list of the possibly affected section for a component version. */
function possibleIdsOf(
  row: VulnerabilityComponentCoverage,
  rows: readonly VulnerabilityComponentCoverage[],
): readonly string[] {
  const lists = rows
    .filter(
      (other) =>
        sameComponent(other, row) &&
        other.componentVersion === row.componentVersion,
    )
    .map((other) => other.versionMatchedAdvisoryIds ?? [])
    .sort((a, b) => b.length - a.length);
  const [largest = []] = lists;
  // Without one that holds the others, the section has several.
  return lists.flat().every((id) => largest.includes(id)) ? largest : [];
}

/** Unresolved advisories of a component that no reason names. */
function unlistedLines({
  component,
  platforms,
  ids,
}: UnlistedAdvisories): string[] {
  return [
    `  ${sanitizeTerminalText(component)}${platforms ? ` (${platforms})` : ""}: ${advisoryCount(ids.length)} without a per-advisory check`,
    ...advisoryIdLines(ids, "    "),
  ];
}

interface ComponentCoverageOptions {
  /** Unresolved IDs per component that no reason names. */
  unlisted?: readonly UnlistedAdvisories[];
  /** Gaps: those that belong to a row, or to its component as a whole. */
  gaps?: readonly GapGuidance[];
  /** The report's undecided statement heads the rows. */
  statement?: string;
  /** Origins the text lists above with an affected group. */
  groupOrigins?: ReadonlySet<string>;
  /**
   * Origins the text lists with a gap; a row without unresolved advisories
   * does not repeat them.
   */
  gapOrigins?: ReadonlySet<string>;
  /** The affected groups, which name their own unchecked vendor patches. */
  groups?: readonly (ComponentIdentity & {
    uncertaintyFlags: readonly string[];
    memberPaths?: readonly string[];
  })[];
  /** The caveat above the affected groups names their unchecked patches. */
  patchCaveat?: boolean;
  /** Every platform with a result, also those without a row. */
  checked?: readonly { platform: string }[];
  /** The possibly affected section above lists its IDs. */
  possibleListed?: boolean;
  /** Where the installed release's own rows are, for a suggested upgrade. */
  installed?: ListedRelease;
}

/**
 * Verbose text: one entry per bundled component and version with unresolved
 * advisories, then each backend reason with every advisory it covers. A
 * platform with most of the same advisories for the same reasons is a line
 * under the larger entry, as in the affected section. Reasons sharing a next
 * step sit under it once, in the order the step first appears; within a step
 * they keep backend order. The row's unresolved count stays independent of the
 * reason counts, which can overlap, and of the gaps, which can also cover
 * advisories already reported as affected; what a gap adds to its row follows
 * the reason it is about. `unlisted` IDs follow the component's last row, or
 * stand alone when it has none.
 *
 * Nothing that the text already has is repeated: IDs in the possibly affected
 * section, origins of an affected group, and an upgrade's advisories that are
 * undecided for the installed release too become a pointer to them. An upgrade
 * with the installed component version does not repeat its unchecked patches.
 *
 * The backend also sends a row for a component without an undecided advisory,
 * for its origins and member counts. Those rows are listed apart from the
 * unresolved ones, with what the affected groups do not already say.
 */
export function formatComponentCoverage(
  all: readonly VulnerabilityComponentCoverage[],
  options: ComponentCoverageOptions = {},
): string[] {
  const {
    unlisted = [],
    gaps = [],
    groups = [],
    checked = all,
    groupOrigins,
    gapOrigins,
    patchCaveat,
    installed,
  } = options;
  const statement =
    "statement" in options
      ? options.statement
      : undecidedStatement(all, { unlisted });
  // A row counts every file of its coordinate and groups list only matching
  // ones, so the flagged groups say it for all only with as many paths.
  const patchesStated = (row: VulnerabilityComponentCoverage): boolean => {
    const same = installed?.rows.find((other) => gapIsAbout(other, row));
    if (same && vendorPatchLines(same).join() === vendorPatchLines(row).join())
      return true;
    if (patchCaveat && groups.some((group) => gapIsAbout(row, group)))
      return true;
    const flagged = new Set(
      groups
        .filter(
          (group) =>
            gapIsAbout(row, group) &&
            group.uncertaintyFlags.includes("DOWNSTREAM_PATCH_STATE"),
        )
        .flatMap((group) => group.memberPaths ?? []),
    );
    return (
      row.memberCount !== undefined &&
      row.uncheckedVendorPatchMemberCount === row.memberCount &&
      flagged.size >= row.memberCount
    );
  };
  const installedOrigins = new Set(
    installed?.rows.flatMap((row) =>
      (row.distributionOrigins ?? []).map(originKey),
    ),
  );
  /** The builds and vendor patches of a row. */
  const facts = (
    merged: readonly VulnerabilityComponentCoverage[],
    listed: (key: string) => boolean,
  ): string[] => {
    const origins = merged.flatMap((row) => row.distributionOrigins ?? []);
    return [
      ...mergedOriginLines(
        merged.map((row) => ({
          platform: row.platform,
          distributionOrigins: row.distributionOrigins?.filter(
            (origin) => !listed(originKey(origin)),
          ),
        })),
        "    ",
      ),
      ...(installed &&
      origins.some((origin) => installedOrigins.has(originKey(origin)))
        ? [
            `    From the same distribution builds as in ${sanitizeTerminalText(installed.name)}.`,
          ]
        : []),
      ...perPlatformLines(
        merged,
        (index) => {
          const row = merged[index];
          return row && !patchesStated(row) ? vendorPatchLines(row) : [];
        },
        "    ",
      ),
    ];
  };
  const rows = undecidedComponentRows(all);
  const settled = mergeCoverageRows(
    all.filter((row) => !rows.includes(row)),
  ).flatMap((merged) => {
    const lines = facts(
      merged,
      (key) => !!groupOrigins?.has(key) || !!gapOrigins?.has(key),
    );
    return lines.length ? [`  ${rowIdentity(merged, checked)}`, ...lines] : [];
  });
  const settledLines = settled.length
    ? ["Bundled components without undecided advisories", ...settled]
    : [];
  if (!rows.length && !unlisted.length) return settledLines;
  const lines = statement ? [statement] : [];
  const checks = gaps.filter(isReportWideGap);
  const entries = foldRows(mergeCoverageRows(rows), ([row]) => ({
    version: JSON.stringify([row?.component, row?.componentVersion]),
    advisories: new Map(row && reasonsById(row)),
  }));
  for (const [index, { row: merged, folded }] of entries.entries()) {
    const [row] = merged;
    if (!row) continue;
    const every = [...merged, ...folded.flat()];
    const total = row.unresolvedAdvisoryCount;
    const continuing = row.continuingAdvisoryCount
      ? `, ${row.continuingAdvisoryCount} still being checked`
      : "";
    const same = installed && sameAsInstalled(every, installed);
    const reasons = row.reasons.flatMap((reason, at) => {
      const ids = same
        ? reason.advisoryIds.filter((id) => same.rest.has(id))
        : reason.advisoryIds;
      const count =
        ids.length === reason.advisoryIds.length
          ? reason.advisoryCount
          : ids.length;
      return count ? { ...reason, at, advisoryIds: ids, count } : [];
    });
    const listed = reasons.reduce((sum, { count }) => sum + count, 0);
    const repeated =
      listed > (same?.rest.size ?? total) ? ", some with several reasons" : "";
    lines.push(
      `  ${rowIdentity(merged, checked)}: ${advisoryCount(total)}${continuing}${repeated}`,
      ...folded.map((smaller) => {
        const own = new Set(smaller[0] && rowAdvisoryIds(smaller[0]));
        return foldedRowLine({
          platforms: smaller,
          count: own.size,
          missing: rowAdvisoryIds(row).filter((id) => !own.has(id)),
        });
      }),
      ...facts(
        every,
        (key) => !!groupOrigins?.has(key) || installedOrigins.has(key),
      ),
      ...componentCheckLines(checksOf(checks, rows, every), true, every),
      ...(same?.lines ?? []),
    );
    // A pointer to the installed release stands for the reasons and for the
    // checks that are the same there, not for what this release adds to them.
    const notes = rowNoteLines(
      gaps,
      every,
      rows,
      reasons,
      (note, entry) =>
        !!installed &&
        !!same &&
        note.ids.every((id) => !same.rest.has(id)) &&
        rowNoteKeys(installed, entry).has(noteKey(note)),
    );
    const possible = options.possibleListed ? possibleIdsOf(row, all) : [];
    const printed = new Map<string, string>();
    const idLines = (ids: readonly string[], indent: string): string[] =>
      reasonIdLines(ids, possible, indent, printed);
    for (const own of groupBy(reasons, ({ nextStep }) =>
      coverageProse(nextStep),
    ).values()) {
      const step = coverageProse(own[0]?.nextStep ?? "");
      if (step) lines.push(`    ${step}`);
      for (const reason of own) {
        const running = coverageProgress(reason.progress) === "CONTINUING";
        const still = running ? `, ${PROGRESS_LABELS.CONTINUING}` : "";
        lines.push(
          `      ${reason.count}${still}: ${coverageProse(reason.summary)}`,
          ...idLines(reason.advisoryIds, "        "),
          ...notes(
            reason.at,
            "        ",
            (ids, indent) =>
              noteIdLines(
                ids,
                reason.advisoryIds,
                () => idLines(ids, indent),
                indent,
              ),
            running,
          ),
        );
      }
    }
    lines.push(...notes(undefined, "    ", idLines));
    if (
      entries
        .slice(index + 1)
        .some(({ row: [next] }) => next && sameComponent(next, row))
    )
      continue;
    for (const { ids } of unlisted.filter(
      (rest) => !rest.platforms && sameComponent(rest, row),
    ))
      lines.push(
        `    ${ids.length} more without a per-advisory check`,
        ...advisoryIdLines(ids, "      "),
      );
  }
  for (const rest of unlisted.filter(
    (rest) => rest.platforms || !rows.some((row) => sameComponent(rest, row)),
  ))
    lines.push(...unlistedLines(rest));
  return [...lines, ...settledLines];
}

/**
 * Compact undecided advisories of a package report outside its bundled
 * components: the gaps no component row covers. Callers pass the gaps through
 * `undecidedCoverageGaps` and `splitReportChecks` first.
 */
export function formatCompactCoverage(
  gaps: readonly GapGuidance[],
  rows: readonly VulnerabilityComponentCoverage[],
  surface: "cli" | "mcp",
): string[] {
  return formatCoverageGaps(
    gaps.filter((gap) => !replacedByComponentRow(gap, rows)),
    surface === "cli",
    rows,
  );
}

/** The advisories `formatCompactCoverage` lists. */
export function compactCoverageIds(
  gaps: readonly GapGuidance[],
  rows: readonly VulnerabilityComponentCoverage[],
): string[] {
  return gaps
    .filter((gap) => !replacedByComponentRow(gap, rows))
    .flatMap((gap) => compactGapIds(gap, rows));
}

/** Other checks, then the bundled section, with a blank line between them. */
function separated(checks: string[], bundled: string[]): string[] {
  return checks.length && bundled.length
    ? [...checks, "", ...bundled]
    : [...checks, ...bundled];
}

type CandidateComponent = Omit<
  NonNullable<
    VulnerabilityBatchAssessment["bundledUpgradeGuidance"]
  >["candidates"][number]["components"][number],
  "fixesComponent"
>;

/** Unresolved advisories of a suggested upgrade's component that nothing names. */
interface UnlistedAdvisories {
  component: string;
  ids: string[];
  /** Given when several platforms were compared; it then has a line of its own. */
  platforms?: string;
}

/** A candidate's component list and its coverage rows can differ in name case. */
function sameComponent(
  left: { component: string },
  right: { component: string },
): boolean {
  return left.component.toLowerCase() === right.component.toLowerCase();
}

function unlistedAdvisoryIds(
  components: readonly CandidateComponent[],
  named: (component: CandidateComponent) => Iterable<string>,
): UnlistedAdvisories[] {
  return components.flatMap((component) => {
    const listed = new Set(named(component));
    const unresolved = new Set([
      ...(component.unresolvedAdvisoryIds ?? []),
      ...(component.unresolvedCandidateAdvisoryIds ?? []),
    ]);
    const ids = [...unresolved].filter((id) => !listed.has(id));
    return ids.length ? [{ component: component.component, ids }] : [];
  });
}

/** The checks behind one comparison of a suggested upgrade. */
export interface CandidateCoverage {
  coverageGaps: readonly GapGuidance[];
  componentCoverage?: readonly VulnerabilityComponentCoverage[];
  components: readonly CandidateComponent[];
  packageCheck?: string;
  /** Given for a comparison on one platform. */
  reason?: OpenResultReason | null;
}

/**
 * Verbose coverage of one suggested upgrade, as for a package report. Without
 * the backend's component rows the unresolved IDs no gap names follow the
 * gaps.
 */
export function formatCandidateCoverage(
  candidate: CandidateCoverage,
  surface: "cli" | "mcp",
  installed?: ListedRelease,
): string[] {
  const { componentCoverage } = candidate;
  const gaps = openGaps(candidate);
  if (!componentCoverage) {
    // A gap can name an alias of a listed ID, which then appears twice:
    // repeating an advisory is better than hiding one.
    const gapIds = gaps.flatMap((gap) => gap.advisoryId ?? []);
    const unlisted = unlistedAdvisoryIds(candidate.components, () => gapIds);
    const statement = undecidedStatement([], { unlisted });
    return [
      ...formatVerboseCoverage(gaps, [], surface),
      ...(statement ? [statement] : []),
      // Without the rows, text cannot say whether a check covers them.
      ...unlisted.flatMap(({ component, ids }) => [
        `  ${sanitizeTerminalText(component)}: ${advisoryCount(ids.length)}`,
        ...advisoryIdLines(ids, "    "),
      ]),
    ];
  }
  const rows = undecidedComponentRows(componentCoverage);
  // Reasons and lists use the same backend IDs, so exact strings compare.
  const unlisted = unlistedAdvisoryIds(candidate.components, (component) =>
    rows.filter((row) => sameComponent(row, component)).flatMap(rowAdvisoryIds),
  );
  const about = gaps.filter((gap) => gap.component && isReportWideGap(gap));
  const { undecided: checks, rest } = placeComponentChecks(
    about,
    rows,
    [],
    true,
  );
  const others = gaps.filter(
    (gap) =>
      !about.includes(gap) &&
      !((rows.length || unlisted.length) && countsUnresolved(gap)),
  );
  const statement = undecidedStatement(rows, {
    unlisted,
    confirmed: confirmedAdvisoryIds(candidate),
    // The advisories of the upgrade's own package are not selected.
    unknownConfirmed: candidate.packageCheck === "AFFECTED",
    verbose: true,
  });
  return [
    ...formatComponentCoverage(rows, {
      unlisted,
      gaps: [...checks, ...others],
      statement,
      installed,
    }),
    ...formatVerboseCoverage(others, rows, surface),
    ...formatReportChecks(rest, true),
  ];
}

/**
 * A check that only counts the unresolved advisories of an upgrade. The
 * statement and rows of the upgrade give that count with the IDs.
 */
function countsUnresolved({ reason }: GapGuidance): boolean {
  return reason?.toLowerCase() === "upgrade_candidate_advisories_unresolved";
}

/**
 * The checks behind an upgrade's open results. A check on one advisory that
 * the comparison confirms, and leaves undecided nowhere, is settled: the
 * advisory is among the remaining or new ones. `undecidedAdvisoryIds`, which
 * marks such checks for the release itself, is always null here.
 */
function openGaps(candidate: CandidateCoverage): GapGuidance[] {
  const settled = new Set(confirmedAdvisoryIds(candidate));
  for (const { ids } of unlistedAdvisoryIds(candidate.components, () => []))
    for (const id of ids) settled.delete(id);
  return candidate.coverageGaps.filter(
    (gap) =>
      !explainedByReasons(gap) &&
      (!gap.advisoryId || !settled.has(gap.advisoryId)),
  );
}

function confirmedAdvisoryIds({ components }: CandidateCoverage): string[] {
  return components.flatMap((component) => [
    ...(component.remainingAdvisoryIds ?? []),
    ...(component.introducedAdvisoryIds ?? []),
  ]);
}

/** One suggested upgrade's checks on each platform, under the report's names. */
interface UpgradeCoverage {
  version: string;
  results: readonly (CandidateCoverage & { platform: string })[];
}

/** A check that no component row holds, on one platform of one upgrade. */
interface UpgradeCheck {
  gap: GapGuidance;
  platform: string;
}

/**
 * Verbose coverage of the suggested upgrades compared per platform. What they
 * have in common prints once: an upgrade's component rows fold over its
 * platforms as they do for the release itself, and any other check or
 * advisory without one over every platform and upgrade that has it. `own` has the lines of each upgrade and
 * `shared` those of several. `platform` is the name the report gives each,
 * since the upgrade's wheels can have other tags than the installed ones.
 */
export function formatUpgradeCoverage(
  upgrades: readonly UpgradeCoverage[],
  surface: "cli" | "mcp",
  installed?: ListedRelease,
): { own: string[][]; shared: { versions: string[]; lines: string[] }[] } {
  const evidence = upgrades.map(({ results }) => upgradeEvidence(results));
  const unlisted = groupBy(
    evidence.flatMap((part, index) =>
      part.unlisted.map((rest) => ({ rest, index })),
    ),
    ({ rest }) => rest,
  );
  const repeated = [...unlisted.values()].filter((uses) => uses.length > 1);
  const parts = evidence.map((part, index) => ({
    checks: part.checks,
    rows: part.rows(
      part.unlisted.filter(
        (rest) =>
          !repeated.some((uses) => uses.some((use) => use.rest === rest)),
      ),
      installed,
    ),
    statement: part.statement,
    results: upgrades[index]?.results ?? [],
  }));
  const own = parts.map(({ rows, statement, results }) => {
    const [first, ...rest] = rows;
    // Without advisories of its own, an upgrade has no statement to explain.
    if (first === undefined || first !== statement)
      return [...openResultLines(results).above, ...rows];
    const { above, below } = openResultLines(results, true);
    return [...above, first, ...below, ...rest];
  });
  const shared = new Map<string, { versions: string[]; lines: string[] }>();
  const share = (
    indexes: readonly number[],
    lines: readonly string[],
  ): void => {
    const key = indexes.join();
    const block = shared.get(key) ?? {
      versions: indexes.flatMap((index) => upgrades[index]?.version ?? []),
      lines: [],
    };
    block.lines.push(...lines);
    shared.set(key, block);
  };
  for (const uses of repeated)
    if (uses[0])
      share(
        uses.map(({ index }) => index),
        unlistedLines(uses[0].rest).map((line) => line.slice(2)),
      );
  // Every line of a check depends on these; its platform has a name here.
  const checks = groupBy(
    parts.flatMap(({ checks }, index) =>
      checks.map((check) => ({ ...check, index })),
    ),
    ({ gap }) => [
      gap.message,
      gap.nextStep,
      gap.progress ?? null,
      gap.retryAt ?? null,
      gap.advisoryId ?? null,
      gap.advisoryCount ?? null,
      gap.advisoryIds,
      gap.undecidedAdvisoryIds,
      gap.component ?? null,
      gap.componentVersion ?? null,
      gap.distributionOrigins,
    ],
  );
  const scopes = groupBy([...checks.values()], (uses) => [
    ...new Set(uses.map(({ index, platform }) => `${index} ${platform}`)),
  ]);
  for (const group of scopes.values()) {
    const gaps = group.flatMap(([use]) => use?.gap ?? []);
    const byUpgrade = [
      ...groupBy(group[0] ?? [], ({ index }) => index).values(),
    ].flatMap((uses) => {
      const index = uses[0]?.index ?? 0;
      const upgrade = upgrades[index];
      if (!upgrade) return [];
      return {
        index,
        version: upgrade.version,
        names: platformNames(uses, checkedPlatforms(upgrade.results)),
        platforms: [
          ...new Set(uses.map(({ platform }) => bundledPlatform(platform))),
        ].join(", "),
      };
    });
    const [first] = byUpgrade;
    if (!first) continue;
    const label = byUpgrade.every(({ names }) => names === first.names)
      ? first.names
      : byUpgrade
          .map(
            ({ version, platforms }) =>
              `${sanitizeTerminalText(version)} (${platforms})`,
          )
          .join("; ");
    const lines = labelled(label, upgradeCheckText(gaps, surface));
    if (byUpgrade.length === 1) {
      own[first.index]?.push(...lines);
      continue;
    }
    share(
      byUpgrade.map(({ index }) => index),
      lines,
    );
  }
  return { own, shared: [...shared.values()] };
}

/**
 * Why results are open, each reason once with the platforms it is for. One
 * that the component rows of its platform give is left to them, in the same
 * words or as the cause of each advisory, and so is a next step they have. They
 * do not have its retry time. With a `statement` of the undecided advisories,
 * the reason of a platform that has some goes `below` it, as its explanation.
 */
function openResultLines(
  results: UpgradeCoverage["results"],
  statement = false,
): { above: string[]; below: string[] } {
  const open = results.flatMap((result) => {
    const { platform, reason } = result;
    if (!reason) return [];
    const rows = undecidedComponentRows(result.componentCoverage ?? []);
    const same = rows
      .flatMap((row) => row.reasons)
      .filter(({ nextStep }) => nextStep === reason.nextStep);
    const listed = {
      summary:
        same.some(({ summary }) => summary === reason.summary) ||
        (same.length > 0 && detailedByRows(result, reason)),
      step: same.length > 0,
    };
    const explains =
      statement &&
      (rows.length > 0 ||
        unlistedAdvisoryIds(result.components, () => []).length > 0);
    return listed.summary && !reason.retryAt
      ? []
      : { platform, reason, listed, explains };
  });
  const lines = (explains: boolean): string[] =>
    [
      ...groupBy(
        open.filter((result) => result.explains === explains),
        ({ reason, listed }) => [openResultKey(reason), listed],
      ).values(),
    ].flatMap((own) => {
      const [first] = own;
      if (!first) return [];
      const names = platformNames(own, checkedPlatforms(results));
      const text = openResultText(first.reason, true, first.listed);
      return explains
        ? `  ${names ? `${names}: ` : ""}${text}`
        : `Undecided${names ? ` (${names})` : ""}: ${text}`;
    });
  return { above: lines(false), below: lines(true) };
}

/**
 * Whether the rows give the cause of each advisory behind the platform's
 * reason. The backend's reason is the general form of the checks with its code,
 * and those that the row reasons explain completely have no message of their own.
 */
function detailedByRows(
  { coverageGaps }: CandidateCoverage,
  { code, nextStep }: OpenResultReason,
): boolean {
  return coverageGaps.some(
    (gap) =>
      explainedByReasons(gap) &&
      gap.reason?.toLowerCase() === code.toLowerCase() &&
      gap.nextStep === nextStep,
  );
}

/**
 * Whether the platform's reason, which stands above the rows, says everything
 * a gap would. Only equal text counts: any other gap goes with its row as in a
 * report on the release itself, also what it repeats of the reason.
 */
function saidByReason(
  { message, nextStep, retryAt, distributionOrigins }: GapGuidance,
  reason: OpenResultReason | null | undefined,
): boolean {
  if (!reason || distributionOrigins?.length) return false;
  const own = coverageProse(message);
  const summary = coverageProse(reason.summary);
  const step = coverageProse(reason.nextStep);
  return (
    (own === summary || own === `${summary} ${step}`) &&
    ["", step].includes(coverageProse(nextStep)) &&
    (!retryAt || retryAt === reason.retryAt)
  );
}

/** Lines under the name of what they are about; as they are without one. */
function labelled(name: string, lines: readonly string[]): string[] {
  if (!name) return [...lines];
  return lines.length === 1
    ? [`${name}: ${lines[0]}`]
    : [`${name}:`, ...lines.map((line) => `  ${line}`)];
}

/** Checks of the comparison as a whole, then of advisories, then components. */
function upgradeCheckText(
  gaps: readonly GapGuidance[],
  surface: "cli" | "mcp",
): string[] {
  return [
    ...gaps
      .filter((gap) => isReportWideGap(gap) && !gap.component)
      .flatMap((gap) => formatVerboseCoverage([gap], [], surface)),
    // Guidance groups by its text, which need not name the component.
    ...[
      ...groupBy(
        gaps.filter((gap) => !isReportWideGap(gap)),
        (gap) => [gap.component ?? null, gap.componentVersion ?? null],
      ).values(),
    ].flatMap((own) =>
      labelled(
        own[0]?.component
          ? checkedComponent({ ...own[0], platform: null })
          : "",
        formatVerboseCoverage(own, [], surface),
      ),
    ),
    ...formatReportChecks(
      gaps.filter((gap) => isReportWideGap(gap) && gap.component),
      true,
    ),
  ];
}

/** One upgrade's component rows, and the checks that belong to none. */
function upgradeEvidence(results: UpgradeCoverage["results"]): {
  /** The rows, with the advisories without a check that go with them. */
  rows: (
    unlisted: readonly UnlistedAdvisories[],
    installed?: ListedRelease,
  ) => string[];
  /** The first line of `rows`, unless they have no advisories. */
  statement: string | undefined;
  unlisted: UnlistedAdvisories[];
  checks: UpgradeCheck[];
} {
  const parts = results.map((candidate) => {
    const { platform } = candidate;
    const rows = undecidedComponentRows(candidate.componentCoverage ?? []).map(
      (row) => ({ ...row, platform }),
    );
    const gaps = openGaps(candidate).map((gap) =>
      gap.component ? { ...gap, platform } : gap,
    );
    const unlisted = unlistedAdvisoryIds(candidate.components, (component) =>
      rows
        .filter((row) => sameComponent(row, component))
        .flatMap(rowAdvisoryIds),
    );
    const about = gaps.filter((gap) => gap.component && isReportWideGap(gap));
    const others = gaps.filter(
      (gap) =>
        !about.includes(gap) &&
        !((rows.length || unlisted.length) && countsUnresolved(gap)),
    );
    const { undecided, rest } = placeComponentChecks(about, rows, [], true);
    return {
      platform,
      rows,
      placed: [
        ...undecided,
        ...others.filter((gap) => !saidByReason(gap, candidate.reason)),
      ],
      checks: [
        ...others.filter((gap) => !rowsForGap(gap, rows).length),
        ...rest.map((gap) => ({ ...gap, platform: null })),
      ].map((gap) => ({ gap, platform })),
      unlisted,
    };
  });
  const rows = parts.flatMap((part) => part.rows);
  const unlisted = [
    ...groupBy(
      parts.flatMap((part) =>
        part.unlisted.map((rest) => ({ ...rest, platform: part.platform })),
      ),
      ({ component, ids }) => [component, ids],
    ).values(),
  ].flatMap((own) =>
    own.slice(0, 1).map(({ component, ids }) => ({
      component,
      ids,
      // One platform needs no name, as in the rows.
      ...(results.length > 1 && {
        platforms: own
          .map(({ platform }) => bundledPlatform(platform))
          .join(", "),
      }),
    })),
  );
  const statement = undecidedStatement(rows, {
    unlisted,
    confirmed: results.flatMap(confirmedAdvisoryIds),
    unknownConfirmed: results[0]?.packageCheck === "AFFECTED",
    groups: results,
    verbose: true,
  });
  return {
    rows: (own, installed) =>
      formatComponentCoverage(rows, {
        unlisted: own,
        gaps: parts.flatMap((part) => part.placed),
        statement,
        checked: results,
        installed,
      }),
    statement,
    unlisted,
    checks: parts.flatMap((part) => part.checks),
  };
}

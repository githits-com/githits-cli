import type {
  VulnerabilityBatchAssessment,
  VulnerabilityComponentCount,
  VulnerabilityComponentCoverage,
  VulnerabilityComponentReason,
  VulnerabilityCoverageGap,
} from "@githits/core-internal";
import {
  compactOriginLabels,
  coordinateKey,
  detailOriginLines,
  gapOriginLines,
  originKey,
} from "./distribution-origin.js";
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
 * `retryAt` is when a new request can help; without a time, the backend's
 * `nextStep` already says what to do. STOPPED: no retry. Undefined when
 * progress was not selected.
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
      return `GitHits is still checking; read again ${at ? `after ${at}` : "later"}.`;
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

/**
 * CLI lookup for advisory IDs named by unresolved checks. MCP has no
 * advisory lookup tool, so MCP callers pass no lookup.
 */
export function advisoryLookupCommand(ids: readonly string[]): string {
  const separator = ids.some((id) => id.startsWith("-")) ? "-- " : "";
  return `githits vulns ${separator}${ids.map(quoteCliArg).join(" ")}`;
}

const REASONS_LABEL = "Reasons and IDs: ";
const CHECKED_REASONS_LABEL = "Reasons and IDs of the checked advisories: ";

/** Callers never wrap a command row, as with `File:` rows, so it pastes whole. */
export function isCommandRow(line: string): boolean {
  const row = line.trimStart();
  return (
    row.startsWith("Details: githits vulns ") ||
    row.startsWith(REASONS_LABEL) ||
    row.startsWith(CHECKED_REASONS_LABEL)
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
      `${gap.advisoryId && !mentionsAdvisoryId(gap.message, gap.advisoryId) ? `${gap.advisoryId}. ` : ""}${gap.message} ${gap.nextStep}`,
      ...(retry ? [retry] : []),
      ...lookupLines(gap.advisoryId, lookup, ""),
      ...checkIdLines(groupedGapIds(gap, rows), lookup, ""),
      ...gapOriginLines(gap.distributionOrigins, "  "),
    ];
  });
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
 * Checks grouped by guidance under the number of distinct advisories they
 * leave undecided. Checks overlap, so the header counts IDs, never rows or
 * row counts, and gives no number when a group's IDs were not selected.
 * Checks that name no advisory follow, uncounted.
 */
export function formatCompactCoverageGaps(
  gaps: readonly GapGuidance[],
  lookup = false,
  rows: readonly VulnerabilityComponentCoverage[] = [],
): string[] {
  const byAdvisory = new Map<string, GapGuidance[]>();
  const undecided = new Set<string>();
  const grouped = new Set<string>();
  const unnamed = new Set<string>();
  let countable = true;
  for (const gap of gaps) {
    if (!gap.advisoryId) {
      const ids = groupedGapIds(gap, rows);
      const guidance = formatGapGuidance([gap]);
      if (ids.length)
        grouped.add(
          [`  ${guidance}`, ...checkIdLines(ids, lookup, "  ")].join("\n"),
        );
      else {
        unnamed.add(guidance);
        if (gap.advisoryCount && !componentRowFor(gap, rows)) countable = false;
      }
      for (const id of ids) undecided.add(id);
      continue;
    }
    undecided.add(gap.advisoryId);
    const checks = byAdvisory.get(gap.advisoryId) ?? [];
    checks.push(gap);
    byAdvisory.set(gap.advisoryId, checks);
  }
  const lines: string[] = [];
  if (undecided.size)
    lines.push(
      countable
        ? `${undecided.size} undecided ${undecided.size === 1 ? "advisory" : "advisories"}`
        : "Undecided advisories",
    );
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
    const [id] = ids;
    if (lookup || ids.length > 1 || !id)
      lines.push(`  ${guidance}`, ...checkIdLines(ids, lookup, "  "));
    // Without a lookup, one ID labels its guidance unless that names it.
    else
      lines.push(
        mentionsAdvisoryId(guidance, id)
          ? `  ${guidance}`
          : `  ${sanitizeTerminalText(id)}: ${guidance}`,
      );
  }
  return lines.concat([...grouped].sort(), [...unnamed].sort());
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
 * The component rows undecided views list. The backend can also send a row
 * with nothing unresolved, for the component's other facts; JSON keeps it.
 */
export function undecidedComponentRows<T extends VulnerabilityComponentCount>(
  rows: readonly T[],
): T[] {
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
 * first of `entries` it is about, so it prints once. A check without a version
 * or platform is about every one of its component.
 */
export function checksOf<T extends GapGuidance>(
  checks: readonly T[],
  entries: readonly ComponentIdentity[],
  own: readonly ComponentIdentity[] = entries,
): T[] {
  return checks.filter((check) => {
    const { component, componentVersion, platform } = check;
    if (!component) return false;
    const first = entries.find(
      (entry) =>
        sameComponent(entry, { component }) &&
        (!componentVersion || entry.componentVersion === componentVersion) &&
        (!platform || entry.platform === platform),
    );
    return !!first && own.includes(first);
  });
}

/** A check under its component's entry, with the backend's text as given. */
export function componentCheckLines(
  checks: readonly GapGuidance[],
  verbose: boolean,
  indent = "    ",
): string[] {
  const entries = checks.map((check) => {
    const line = `${indent}Check incomplete: ${standaloneCheck(check, verbose)}`;
    return verbose ? withOrigins(line, check, `${indent}  `) : line;
  });
  return [...new Set(entries)].flatMap((entry) => entry.split("\n"));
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
 * goes with that component: its undecided row, else its affected group. The
 * rest, including one about a component the report shows nowhere, stay for
 * `formatReportChecks`.
 */
export function placeComponentChecks<T extends GapGuidance>(
  checks: readonly T[],
  rows: readonly VulnerabilityComponentCoverage[],
  groups: readonly ComponentIdentity[],
): { undecided: T[]; affected: T[]; rest: T[] } {
  const undecided = checksOf(checks, undecidedComponentRows(rows));
  const others = checks.filter((check) => !undecided.includes(check));
  const affected = checksOf(others, groups);
  return {
    undecided,
    affected,
    rest: others.filter((check) => !affected.includes(check)),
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
    : formatCompactCoverageGaps(release);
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
        const line = `${checkedComponent(gap, about)}: ${standaloneCheck(gap, verbose)}`;
        return verbose ? withOrigins(line, gap) : line;
      }),
    ),
    section(REPORT_CHECKS_HEADING, checks),
  );
}

/** Names a check's component, with the platform only to tell two apart. */
function checkedComponent(
  gap: GapGuidance,
  all: readonly GapGuidance[],
): string {
  const { component, componentVersion, platform } = gap;
  const shared = all.some(
    (other) =>
      other.component === component &&
      other.componentVersion === componentVersion &&
      other.platform !== platform,
  );
  return sanitizeTerminalText(
    `${component}${componentVersion ? ` ${componentVersion}` : ""}${shared && platform ? ` (${platform})` : ""}`,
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
    const reason = /^(\s+)\d+(?:, still being checked)?: /.exec(line);
    return wrap(line, reason ? `${reason[1]}  ` : undefined);
  });
}

/**
 * The first sentence of a report or batch target that has bundled findings or
 * undecided bundled advisories, or none without them. The counts of the
 * package and of its components can overlap, so each stands alone. A `direct`
 * count of zero counts only when `directChecked`, so that nothing claims a
 * package that was not assessed, or only partly selected, has no advisories.
 */
export function bundledOutcome(counts: {
  direct: number;
  directChecked: boolean;
  bundledIds: readonly string[];
  rows: readonly VulnerabilityComponentCoverage[];
}): string | undefined {
  const bundled = new Set(counts.bundledIds).size;
  const undecided = undecidedBundledSentence(counts.rows);
  if (!bundled && !undecided) return undefined;
  const direct = counts.direct || (counts.directChecked ? 0 : undefined);
  const affect = (n: number, noun = true): string =>
    `${n}${noun ? (n === 1 ? " advisory" : " advisories") : ""} ${n === 1 ? "affects" : "affect"}`;
  const affected: string[] = [];
  if (direct) affected.push(`${affect(direct)} the package itself`);
  if (bundled) affected.push(`${affect(bundled, !direct)} bundled components`);
  if (bundled && direct === 0)
    affected.push("none are known to affect the package itself");
  if (!affected.length && direct === 0)
    affected.push("No confirmed vulnerabilities affect this version");
  return [affected.length ? `${affected.join("; ")}.` : undefined, undecided]
    .filter(Boolean)
    .join(" ");
}

/** Whether a release of the package itself was assessed, for a zero count. */
export function packageAssessed(
  version: string | null | undefined,
  status: string | null | undefined,
): boolean {
  return !!version && !/^(unsupported|not_assessed)$/i.test(status ?? "");
}

/** Every unresolved ID of a row, however the view selected them. */
function rowAdvisoryIds(row: VulnerabilityComponentCoverage): string[] {
  return row.advisoryIds ?? row.reasons.flatMap((reason) => reason.advisoryIds);
}

/** Counts each advisory once: a row's reasons together name all its IDs. */
export function undecidedBundledSentence(
  rows: readonly VulnerabilityComponentCoverage[],
): string | undefined {
  const count = new Set(rows.flatMap(rowAdvisoryIds)).size;
  return count
    ? `${count} bundled ${count === 1 ? "advisory is" : "advisories are"} undecided.`
    : undefined;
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

function coverageProse(text: string): string {
  return sanitizeTerminalText(text.replace(/\s+/g, " ")).trim();
}

/** Names a row; the platform only when it tells two rows apart. */
function rowIdentity(
  row: VulnerabilityComponentCoverage,
  rows: readonly VulnerabilityComponentCoverage[],
): string {
  const shared = rows.some(
    (other) =>
      other !== row &&
      other.component === row.component &&
      other.componentVersion === row.componentVersion,
  );
  return sanitizeTerminalText(
    `${row.component} ${row.componentVersion}${shared ? ` (${row.platform})` : ""}`,
  );
}

const advisoryCount = (n: number): string =>
  `${n} ${n === 1 ? "advisory" : "advisories"}`;

/**
 * Compact text: the number of undecided advisories per bundled component,
 * version and platform, then the call that gives their reasons and IDs.
 * `unlisted` holds a suggested upgrade's unresolved IDs that no check names.
 * That call does not show them, so the section also says what does.
 */
function formatComponentCounts(
  all: readonly VulnerabilityComponentCoverage[],
  surface: "cli" | "mcp",
  options: {
    replaced: readonly GapGuidance[];
    /**
     * Coordinates shown with affected bundled groups, whose compact lines
     * name the row's origins and unchecked vendor patches; a row there names
     * neither. A suggested upgrade has no such groups.
     */
    withGroups?: ReadonlySet<string>;
    /** Checks about a row's component that name no advisory. */
    checks?: readonly GapGuidance[];
    unlisted?: readonly UnlistedAdvisories[];
    /** The call that shows this release's reasons and IDs. */
    evidence?: string;
  },
): string[] {
  const { unlisted = [], checks = [], withGroups, evidence } = options;
  const rows = undecidedComponentRows(all);
  if (!rows.length && !unlisted.length) return [];
  const flag = surface === "mcp" ? "verbose=true" : "--verbose";
  const lines = [
    "Undecided bundled advisories (GitHits could not tell whether they apply)",
  ];
  for (const [index, row] of rows.entries()) {
    const identity = rowIdentity(row, rows);
    const continuing = row.continuingAdvisoryCount
      ? ` (${row.continuingAdvisoryCount} still being checked)`
      : "";
    lines.push(
      `  ${identity}: ${advisoryCount(row.unresolvedAdvisoryCount)}${continuing}`,
      ...(withGroups?.has(coordinateKey(row))
        ? []
        : [
            ...compactOriginLabels(row.distributionOrigins).map(
              (label) => `    ${label}`,
            ),
            ...vendorPatchLines(row, identity),
          ]),
      ...componentCheckLines(checksOf(checks, rows, [row]), false),
    );
    if (rows.slice(index + 1).some((next) => sameComponent(next, row)))
      continue;
    for (const { ids } of unlisted.filter((rest) => sameComponent(rest, row)))
      lines.push(`    ${ids.length} more without a per-advisory check`);
  }
  for (const { component, ids } of unlisted.filter(
    (rest) => !rows.some((row) => sameComponent(rest, row)),
  ))
    lines.push(
      `  ${sanitizeTerminalText(component)}: ${advisoryCount(ids.length)} without a per-advisory check`,
    );
  // Verbose text gives each gap its own progress and time. Choosing one time
  // for several checks is the backend's judgment, so compact text names none.
  if (
    options.replaced.some(
      (gap) => coverageProgress(gap.progress) === "REQUEST_AGAIN",
    )
  )
    lines.push(`  Some checks can be requested again; ${flag} shows when.`);
  if (evidence && rows.length)
    lines.push(
      `  ${unlisted.length ? CHECKED_REASONS_LABEL : REASONS_LABEL}${evidence}`,
    );
  if (unlisted.length) lines.push(`  ${allIdsHint(flag)}`);
  return lines;
}

/** Only the batch itself lists the advisories of an upgrade without a check. */
function allIdsHint(flag: string): string {
  return `All IDs: repeat this batch with ${flag}.`;
}

/**
 * Verbose text: one entry per bundled component, version and platform with
 * unresolved advisories, then each backend reason with every advisory it
 * covers. Reasons sharing a next step sit under it once, in the order the
 * step first appears; within a step they keep backend order. The row's
 * unresolved count stays independent of the reason counts, which can overlap,
 * and of the gaps, which can also cover advisories already reported as
 * affected. `unlisted` holds unresolved IDs per component that no reason
 * names; they follow the component's last row, or stand alone when it has
 * none.
 *
 * The backend also sends a row for a component without an undecided advisory,
 * for its origins and member counts. Those rows are listed apart from the
 * unresolved ones.
 */
export function formatComponentCoverage(
  all: readonly VulnerabilityComponentCoverage[],
  unlisted: readonly UnlistedAdvisories[] = [],
  /** Checks about a row's component that name no advisory. */
  checks: readonly GapGuidance[] = [],
  /**
   * Origins the text lists with a group or gap; a row without unresolved
   * advisories does not repeat them.
   */
  listedOrigins?: ReadonlySet<string>,
): string[] {
  const rows = undecidedComponentRows(all);
  const settled = all
    .filter((row) => !rows.includes(row))
    .flatMap((row) => {
      const identity = rowIdentity(row, all);
      const facts = [
        ...detailOriginLines(
          row.distributionOrigins?.filter(
            (origin) => !listedOrigins?.has(originKey(origin)),
          ),
          "    ",
        ),
        ...vendorPatchLines(row, identity),
      ];
      return facts.length ? [`  ${identity}`, ...facts] : [];
    });
  const settledLines = settled.length
    ? ["Bundled components without undecided advisories", ...settled]
    : [];
  if (!rows.length && !unlisted.length) return settledLines;
  const lines = ["Undecided bundled advisories"];
  for (const [index, row] of rows.entries()) {
    const identity = rowIdentity(row, all);
    const total = row.unresolvedAdvisoryCount;
    const continuing = row.continuingAdvisoryCount
      ? `, ${row.continuingAdvisoryCount} still being checked`
      : "";
    const listed = row.reasons.reduce((sum, r) => sum + r.advisoryCount, 0);
    const repeated = listed > total ? ", some with several reasons" : "";
    lines.push(
      `  ${identity}: ${advisoryCount(total)}${continuing}${repeated}`,
      // A row covers every member of its coordinate; groups can cover
      // fewer, so rows keep their full list.
      ...detailOriginLines(row.distributionOrigins, "    "),
      ...vendorPatchLines(row, identity),
      ...componentCheckLines(checksOf(checks, rows, [row]), true),
    );
    const bySteps = new Map<string, VulnerabilityComponentReason[]>();
    for (const reason of row.reasons) {
      const step = coverageProse(reason.nextStep);
      bySteps.set(step, [...(bySteps.get(step) ?? []), reason]);
    }
    for (const [step, reasons] of bySteps) {
      if (step) lines.push(`    ${step}`);
      for (const reason of reasons) {
        const still =
          coverageProgress(reason.progress) === "CONTINUING"
            ? ", still being checked"
            : "";
        lines.push(
          `      ${reason.advisoryCount}${still}: ${coverageProse(reason.summary)}`,
          ...advisoryIdLines(reason.advisoryIds, "        "),
        );
      }
    }
    if (rows.slice(index + 1).some((next) => sameComponent(next, row)))
      continue;
    for (const { ids } of unlisted.filter((rest) => sameComponent(rest, row)))
      lines.push(
        `    ${ids.length} more without a per-advisory check`,
        ...advisoryIdLines(ids, "      "),
      );
  }
  for (const { component, ids } of unlisted.filter(
    (rest) => !rows.some((row) => sameComponent(rest, row)),
  ))
    lines.push(
      `  ${sanitizeTerminalText(component)}: ${advisoryCount(ids.length)} without a per-advisory check`,
      ...advisoryIdLines(ids, "    "),
    );
  return [...lines, ...settledLines];
}

/**
 * Compact undecided advisories of a package report: the remaining gaps, then
 * one count per bundled component in place of the component-scoped advisory
 * gaps. Callers pass the gaps through `undecidedCoverageGaps` and
 * `splitReportChecks` first.
 */
export function formatCompactCoverage(
  gaps: readonly GapGuidance[],
  rows: readonly VulnerabilityComponentCoverage[] | undefined,
  surface: "cli" | "mcp",
  options: {
    withGroups?: ReadonlySet<string>;
    evidence?: string;
    checks?: readonly GapGuidance[];
  } = {},
): string[] {
  const all = rows ?? [];
  const replaced = gaps.filter((gap) => replacedByComponentRow(gap, all));
  return separated(
    formatCompactCoverageGaps(
      gaps.filter((gap) => !replacedByComponentRow(gap, all)),
      surface === "cli",
      all,
    ),
    formatComponentCounts(all, surface, { replaced, ...options }),
  );
}

/** Other checks, then the bundled section, with a blank line between them. */
function separated(checks: string[], bundled: string[]): string[] {
  return checks.length && bundled.length
    ? [...checks, "", ...bundled]
    : [...checks, ...bundled];
}

type CandidateComponent = NonNullable<
  VulnerabilityBatchAssessment["bundledUpgradeGuidance"]
>["candidates"][number]["components"][number];

/** Unresolved advisories of a suggested upgrade's component that nothing names. */
interface UnlistedAdvisories {
  component: string;
  ids: string[];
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

/**
 * Coverage of one suggested upgrade, as for a package report. Its component
 * advisory gaps are either in the backend's rows or about advisories already
 * confirmed for the candidate, so compact text prints only the other gaps.
 * Without the rows every gap stays, followed by the unresolved IDs no gap
 * names. `undecidedAdvisoryIds` is always null here, so it neither drops nor
 * narrows a gap.
 */
export function formatCandidateCoverage(
  candidate: {
    coverageGaps: readonly GapGuidance[];
    componentCoverage?: readonly VulnerabilityComponentCoverage[];
    components: readonly CandidateComponent[];
  },
  surface: "cli" | "mcp",
  verbose: boolean,
  evidence: string,
): string[] {
  const { coverageGaps: gaps, componentCoverage } = candidate;
  const lookup = surface === "cli";
  if (!componentCoverage) {
    // A gap can name an alias of a listed ID, which then appears twice:
    // repeating an advisory is better than hiding one.
    const gapIds = gaps.flatMap((gap) => gap.advisoryId ?? []);
    const unlisted = unlistedAdvisoryIds(candidate.components, () => gapIds);
    return [
      ...(verbose
        ? formatVerboseCoverageGaps(gaps, lookup)
        : formatCompactCoverageGaps(gaps, lookup)),
      ...unlisted.flatMap(({ component, ids }) => [
        `${sanitizeTerminalText(component)}: ${ids.length} undecided ${ids.length === 1 ? "advisory" : "advisories"}`,
        ...(verbose ? advisoryIdLines(ids, "  ") : []),
      ]),
      ...(unlisted.length && !verbose
        ? [allIdsHint(lookup ? "--verbose" : "verbose=true")]
        : []),
    ];
  }
  const rows = undecidedComponentRows(componentCoverage);
  // Reasons and lists use the same backend IDs, so exact strings compare.
  const unlisted = unlistedAdvisoryIds(candidate.components, (component) =>
    rows.filter((row) => sameComponent(row, component)).flatMap(rowAdvisoryIds),
  );
  const about = gaps.filter((gap) => gap.component && isReportWideGap(gap));
  const { undecided: checks, rest } = placeComponentChecks(about, rows, []);
  const others = gaps.filter((gap) => !about.includes(gap));
  const elsewhere = formatReportChecks(rest, verbose);
  if (verbose)
    return [
      ...formatComponentCoverage(rows, unlisted, checks),
      ...formatVerboseCoverageGaps(others, lookup, rows),
      ...elsewhere,
    ];
  return separated(
    separated(
      formatCompactCoverageGaps(
        others.filter((gap) => !isComponentAdvisoryGap(gap)),
        lookup,
      ),
      formatComponentCounts(rows, surface, {
        replaced: others.filter(isComponentAdvisoryGap),
        checks,
        unlisted,
        evidence,
      }),
    ),
    elsewhere,
  );
}

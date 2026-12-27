import type { OriginCoordinate } from "./distribution-origin.js";
import { sanitizeTerminalText } from "./terminal-text.js";

/**
 * How text combines the per-platform results of one bundled component. A
 * release can ship a wheel per platform, each with its own libraries, so a
 * row names several platforms only when its count is true for each of them.
 */

/** A platform as text names it. */
export function bundledPlatform(platform: string): string {
  switch (platform) {
    case "any":
      return "any platform";
    case "linux-x64":
      return "Linux x64";
    case "windows-x64":
      return "Windows x64";
    default:
      return sanitizeTerminalText(platform);
  }
}

/** Every platform with a result among these groups and coverage rows. */
export function checkedPlatforms(
  ...results: (readonly { platform: string }[] | undefined)[]
): Set<string> {
  return new Set(
    results.flatMap((rows) => (rows ?? []).map((r) => r.platform)),
  );
}

/**
 * Names the platforms of a row; empty when it covers every checked one. A
 * platform the report could not check has a line of its own.
 */
export function platformNames(
  entries: readonly { platform: string }[],
  checked: ReadonlySet<string>,
): string {
  const own = new Set(entries.map((entry) => entry.platform));
  return [...checked].every((platform) => own.has(platform))
    ? ""
    : [...own].map(bundledPlatform).join(", ");
}

/** Items with the same key together, in order of first appearance. */
export function groupBy<T>(
  items: readonly T[],
  key: (item: T) => unknown,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = JSON.stringify(key(item));
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  return groups;
}

/**
 * The entries of each component version, split into rows: platforms share a
 * row only when `result` of all their entries is the same. Rows keep the
 * order in which they first appear.
 */
export function mergePlatforms<T extends OriginCoordinate>(
  entries: readonly T[],
  result: (entries: readonly T[]) => unknown,
): T[][] {
  const scopes = groupBy(entries, (entry) => [
    entry.component,
    entry.componentVersion,
    entry.platform,
  ]);
  const rows = groupBy([...scopes.values()], (scope) => [
    scope[0]?.component,
    scope[0]?.componentVersion,
    result(scope),
  ]);
  return [...rows.values()].map((row) => row.flat());
}

/** What a row says, to tell whether another row of its version repeats it. */
interface RowResult {
  version: string;
  /** Each advisory with the flags it has in this row. */
  advisories: ReadonlyMap<string, string>;
  /** The checks that name the row's own platforms. */
  checks: readonly string[];
}

/**
 * Put a row under a larger one of the same version that lists all of its
 * advisories with the same flags, when naming the `missing` ones is shorter
 * than repeating the rest. A row with a check of its own stays apart; the
 * larger row can have one, which prints before the rows under it.
 */
export function foldRows<T>(
  rows: readonly T[],
  resultOf: (row: T) => RowResult,
): { row: T; folded: { row: T; missing: string[] }[] }[] {
  const kept: {
    row: T;
    result: RowResult;
    folded: { row: T; missing: string[] }[];
  }[] = [];
  const sized = rows
    .map((row) => ({ row, result: resultOf(row) }))
    .sort((a, b) => b.result.advisories.size - a.result.advisories.size);
  for (const { row, result } of sized) {
    const own = result.advisories;
    const whole = kept.find(
      ({ result: { version, advisories, checks } }) =>
        version === result.version &&
        advisories.size > own.size &&
        advisories.size - own.size < own.size &&
        [...own].every(([id, flags]) => advisories.get(id) === flags) &&
        result.checks.every((check) => checks.includes(check)),
    );
    if (whole)
      whole.folded.push({
        row,
        missing: [...whole.result.advisories.keys()].filter(
          (id) => !own.has(id),
        ),
      });
    else kept.push({ row, result, folded: [] });
  }
  return rows.flatMap((row) => {
    const entry = kept.find((candidate) => candidate.row === row);
    return entry ? [{ row, folded: entry.folded }] : [];
  });
}

/**
 * Lines each platform of a row has for itself: once when they are the same
 * on all, otherwise under each platform's name.
 */
export function perPlatformLines(
  entries: readonly { platform: string }[],
  lines: (index: number) => readonly string[],
  indent: string,
): string[] {
  const each = entries.map((entry, index) => ({
    name: bundledPlatform(entry.platform),
    own: lines(index),
  }));
  if (new Set(each.map(({ own }) => own.join("\n"))).size <= 1)
    return [...(each[0]?.own ?? [])];
  return each.flatMap(({ name, own }) =>
    own.length ? [`${indent}${name}:`, ...own.map((line) => `  ${line}`)] : [],
  );
}

import type { OriginCoordinate } from "./distribution-origin.js";
import { sanitizeProse, sanitizeTerminalText } from "./terminal-text.js";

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

const EVERY_PLATFORM = "A row without platforms covers every checked platform.";

/**
 * Explains the rows without platforms in a section where others name theirs.
 * A report says it once: `above` is the text it already has.
 */
export function everyPlatformLines(
  names: readonly string[],
  above = "",
): string[] {
  return names.some(Boolean) &&
    !names.every(Boolean) &&
    !above.replace(/\s+/g, " ").includes(EVERY_PLATFORM)
    ? [`  ${EVERY_PLATFORM}`]
    : [];
}

/** A section's heading, with the platform when all of its rows have one. */
export function bundledHeading(
  label: string,
  platforms: ReadonlySet<string>,
): string {
  const [platform] = platforms;
  return platforms.size === 1 && platform !== "any platform"
    ? `${label} (${platform})`
    : label;
}

/**
 * The first line of a component's row. Affected and possibly affected rows
 * share it, so that a reader can compare them.
 */
export function componentRowLine(row: {
  component: string;
  componentVersion: string;
  /** The row's platforms, when it does not cover every checked one. */
  platforms: string;
  count: number;
  /** What the count includes, such as `of any severity`. */
  qualifier?: string;
  /** Severity counts, such as `1 critical, 2 high`; empty when not known. */
  spread: string;
  highest?: number | null;
}): string {
  const { platforms, count, qualifier, spread, highest } = row;
  return `  ${sanitizeProse(row.component)} ${sanitizeTerminalText(row.componentVersion)}${platforms ? ` (${platforms})` : ""}: ${count} ${count === 1 ? "advisory" : "advisories"}${qualifier ? ` ${qualifier}` : ""}${spread ? `, ${spread}` : ""}${highest == null ? "" : ` (highest ${highest})`}`;
}

/** The line of platforms under a larger row that has all of their advisories. */
export function foldedRowLine(row: {
  platforms: readonly { platform: string }[];
  count: number;
  highest?: number | null;
  /** The advisories only the larger row has; empty leaves them unnamed. */
  missing: readonly string[];
}): string {
  const names = [
    ...new Set(row.platforms.map(({ platform }) => bundledPlatform(platform))),
  ].join(", ");
  const { count, highest, missing } = row;
  return `    ${names}: ${count} of these advisories${highest == null ? "" : ` (highest ${highest})`}${missing.length ? `, all but ${missing.map(sanitizeTerminalText).join(", ")}` : ""}`;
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
}

/**
 * Put a row under a larger one of the same version that lists all of its
 * advisories with the same flags, when naming the ones it lacks is shorter
 * than repeating the rest. A check of either row names its platforms, so it
 * keeps no row apart. Of several larger rows, the one with the fewest others
 * to name is used. Rows keep their order, also under a larger one.
 */
export function foldRows<T>(
  rows: readonly T[],
  resultOf: (row: T) => RowResult,
): { row: T; folded: T[] }[] {
  const results = rows.map((row, index) => ({ index, ...resultOf(row) }));
  /** The row each one prints under; itself when it stands alone. */
  const under = new Map<number, number>();
  for (const { index, version, advisories: own } of [...results].sort(
    (a, b) => b.advisories.size - a.advisories.size,
  )) {
    const [whole] = results
      .filter(
        ({ index: other, version: same, advisories }) =>
          under.get(other) === other &&
          same === version &&
          advisories.size > own.size &&
          advisories.size - own.size < own.size &&
          [...own].every(([id, flags]) => advisories.get(id) === flags),
      )
      .sort((a, b) => a.advisories.size - b.advisories.size);
    under.set(index, whole?.index ?? index);
  }
  return rows.flatMap((row, index) =>
    under.get(index) === index
      ? [
          {
            row,
            folded: rows.filter(
              (_, other) => other !== index && under.get(other) === index,
            ),
          },
        ]
      : [],
  );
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

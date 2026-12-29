import type { DistributionOrigin } from "@githits/core-internal";
import { checkedPlatforms, groupBy, platformNames } from "./platform-rows.js";
import { escapeLineValue, sanitizeTerminalText } from "./terminal-text.js";

/**
 * Presentation of where a shipped native member came from, shared by CLI and
 * MCP text for single reports and batches. An origin states evidence, never
 * a verdict: the backend's assessment and reasons decide applicability, and
 * text never compares releases or reads a fix into a build.
 */

/** Batch JSON lowercases enums, so kinds compare case-insensitively. */
function kind(origin: DistributionOrigin): string {
  return origin.evidenceKind.toUpperCase();
}

/** The distribution package as the evidence names it, release verbatim. */
function subject(origin: DistributionOrigin): string {
  return `${origin.stream ?? origin.distribution} ${origin.packageName} ${origin.release}`;
}

/**
 * Whether an evidence member's fix assessment used a verified build. Backend
 * contract for `member.distributionOrigins`: when the list contains a
 * `VERIFIED_BUILD`, the member's fix assessment used the verified build, and
 * any `DECLARED_SBOM` in the same list is the publisher's declaration kept
 * for reference. Only that one member's list is read.
 */
export function assessedWithVerifiedBuild(
  memberOrigins: readonly DistributionOrigin[],
): boolean {
  return memberOrigins.some((origin) => kind(origin) === "VERIFIED_BUILD");
}

/**
 * One line naming the origin. A verified build names the authenticated
 * stream and architecture; a declaration says it is one, and that GitHits has
 * not checked the declared package for fixes, unless it is kept for
 * `reference` beside the verified build an assessment used.
 */
export function originLabel(
  origin: DistributionOrigin,
  reference = false,
  /** Those of every origin the label stands for. */
  architectures: readonly (string | null | undefined)[] = [origin.architecture],
  /** Those of every verified build the label stands for. */
  releases: readonly string[] = [origin.release],
): string {
  const names = [...new Set(architectures.filter((name) => !!name))];
  const architecture = names.length ? ` (${names.join(", ")})` : "";
  let label: string;
  switch (kind(origin)) {
    case "VERIFIED_BUILD":
      label = `Verified distribution build${releases.length > 1 ? "s" : ""}: ${subject({ ...origin, release: releases.join(", ") })}${architecture}`;
      break;
    case "DECLARED_SBOM":
      label = reference
        ? `The SBOM declares ${origin.stream ?? origin.distribution} package ${origin.packageName} ${origin.release} (publisher declaration)`
        : `The SBOM declares a member from ${origin.stream ?? origin.distribution} package ${origin.packageName} ${origin.release}. GitHits has not checked whether that package includes the fix.`;
      break;
    default:
      label = `Distribution origin (${origin.evidenceKind.toLowerCase().replaceAll("_", " ")}): ${subject(origin)}${architecture}`;
  }
  return sanitizeTerminalText(label);
}

/**
 * Compact lines for one row's effective origins: each distinct label once.
 * Compact text omits member paths, so identical subjects of different
 * members read the same. The backend already leaves out declarations a
 * verified build supersedes.
 */
export function compactOriginLabels(
  origins: readonly DistributionOrigin[] | undefined,
  reference = false,
): string[] {
  return [
    ...new Set((origins ?? []).map((origin) => originLabel(origin, reference))),
  ];
}

/**
 * Compact origin lines for one component row: the origins of the coverage
 * rows at its groups' coordinates. The same release on several platforms is
 * one label with all of its architectures, and verified builds of one package
 * share one with all of their releases. A label names its platforms unless it
 * holds on every platform of the row, even where another has no coverage row.
 */
export function rowOriginLabels(
  groups: readonly OriginCoordinate[],
  rows:
    | readonly (OriginCoordinate & {
        distributionOrigins?: DistributionOrigin[];
      })[]
    | undefined,
): string[] {
  const platforms = checkedPlatforms(groups);
  return releaseLabels(placedOrigins(rowsAt(groups, rows)), platforms);
}

interface PlacedOrigin {
  platform: string;
  origin: DistributionOrigin;
}

function placedOrigins(
  entries: readonly {
    platform: string;
    distributionOrigins?: DistributionOrigin[];
  }[],
): PlacedOrigin[] {
  return entries.flatMap(({ platform, distributionOrigins }) =>
    (distributionOrigins ?? []).map((origin) => ({ platform, origin })),
  );
}

const packageKey = ({ origin }: PlacedOrigin): unknown => [
  kind(origin),
  origin.stream ?? origin.distribution,
  origin.packageName,
  origin.sourcePackage,
];

/** A member file on a platform: wheels of one row can have the same path. */
export function fileKey(platform: string, escapedPath: string): string {
  return JSON.stringify([platform, escapedPath]);
}

/** The files of these origins that only one package has, by `fileKey`. */
export function filesOfOnePackage(
  entries: Parameters<typeof placedOrigins>[0],
): Set<string> {
  const owners = new Map<string, Set<string>>();
  for (const placed of placedOrigins(entries))
    for (const path of placed.origin.memberPaths ?? []) {
      const key = fileKey(placed.platform, escapeLineValue(path));
      owners.set(
        key,
        (owners.get(key) ?? new Set()).add(JSON.stringify(packageKey(placed))),
      );
    }
  return new Set(
    [...owners].flatMap(([key, { size }]) => (size === 1 ? key : [])),
  );
}

/**
 * A label for each release. Verified builds of one package that are on the same
 * platforms, for the same architectures, differ only in the release and share
 * one label.
 */
function releaseLabels(
  origins: readonly PlacedOrigin[],
  platforms: ReadonlySet<string>,
): string[] {
  // Origins that read the same but for the architecture are one release.
  const releases = [
    ...groupBy(origins, ({ origin }) =>
      originLabel(origin, false, []),
    ).values(),
  ].flatMap((same) => {
    const [first] = same;
    if (!first) return [];
    const { origin } = first;
    return {
      origin,
      names: platformNames(same, platforms),
      architectures: [
        ...new Set(same.map(({ origin }) => origin.architecture)),
      ],
    };
  });
  const labels = groupBy(releases, ({ origin, names, architectures }) => [
    names,
    [...architectures].sort(),
    kind(origin),
    origin.stream ?? origin.distribution,
    origin.packageName,
    kind(origin) === "VERIFIED_BUILD" ? null : origin.release,
  ]);
  return [...labels.values()].flatMap((builds) => {
    const [first] = builds;
    if (!first) return [];
    const label = originLabel(
      first.origin,
      false,
      first.architectures,
      builds.map(({ origin }) => origin.release),
    );
    return first.names ? `${first.names}: ${label}` : label;
  });
}

/**
 * The origins of a row's platforms in full, each fact once: the releases of a
 * package, then its files and declaration details. A file or detail names its
 * platforms or releases only when it is not in all of them. `notes` holds what
 * else the text says about the files it lists, by `fileKey`: a file has a line
 * for each set of platforms with the same notes. One that several packages have
 * is left to that list.
 */
export function mergedOriginLines(
  entries: readonly {
    platform: string;
    distributionOrigins?: DistributionOrigin[];
  }[],
  indent: string,
  notes?: ReadonlyMap<string, readonly string[]>,
): string[] {
  const platforms = checkedPlatforms(entries);
  const packages = groupBy(placedOrigins(entries), packageKey);
  const single = filesOfOnePackage(entries);
  return [...packages.values()].flatMap((own) => {
    const checked = checkedPlatforms(own);
    // What only some of these builds have says which.
    const only = (having: readonly PlacedOrigin[]): string[] => {
      const names = platformNames(having, checked);
      const on = checkedPlatforms(having);
      const releases = new Set(having.map(({ origin }) => origin.release));
      const partial = own.some(
        ({ platform, origin }) =>
          on.has(platform) && !releases.has(origin.release),
      );
      return [names, partial ? [...releases].join(", ") : ""].filter(Boolean);
    };
    const files = groupBy(
      own.flatMap((placed) =>
        (placed.origin.memberPaths ?? []).flatMap((path) => {
          const key = fileKey(placed.platform, escapeLineValue(path));
          const more = notes?.get(key);
          return more && !single.has(key) ? [] : { ...placed, path, more };
        }),
      ),
      ({ path, more }) => [path, more ?? []],
    );
    const details = groupBy(
      own.flatMap((placed) =>
        originFacts(placed.origin).map(([label, value]) => ({
          ...placed,
          text: `${label}: ${value}`,
        })),
      ),
      ({ text }) => text,
    );
    const note = (
      having: readonly PlacedOrigin[],
      more: readonly string[] = [],
    ): string => {
      const all = [...only(having), ...more];
      return all.length ? ` (${sanitizeTerminalText(all.join("; "))})` : "";
    };
    return [
      ...releaseLabels(own, platforms).map((label) => `${indent}${label}`),
      ...[...files.values()].map(
        (having) =>
          `${indent}  File: ${escapeLineValue(having[0]?.path ?? "")}${note(having, having[0]?.more)}`,
      ),
      ...[...details.values()].map(
        (having) =>
          `${indent}  ${sanitizeTerminalText(having[0]?.text ?? "")}${note(having)}`,
      ),
    ];
  });
}

/**
 * Every origin with its member paths and declaration details. Only exact
 * duplicates collapse. `File:` rows are not wrapped, like other file rows.
 * Where the text already lists the files (`members`), an origin that covers
 * exactly those files omits its own rows; one that covers some keeps them.
 */
export function detailOriginLines(
  origins: readonly DistributionOrigin[] | undefined,
  indent: string,
  members?: readonly string[],
  reference = false,
): string[] {
  return originDetails(origins, indent, members, false, reference);
}

/**
 * Origin details under a coverage gap. The backend's gap message already
 * states its origin, so a single origin adds only its details, and several
 * are told apart by subject alone. For a gap under a row with other origins
 * (`row`) each is named, since the message need not say which it is about. Its
 * details follow unless the row lists them under a name of their own.
 */
export function gapOriginLines(
  origins: readonly DistributionOrigin[] | undefined,
  indent: string,
  row?: readonly DistributionOrigin[],
): string[] {
  if (!row) return originDetails(origins, indent, undefined, true, false);
  const named = groupBy(row, gapOriginName);
  return (origins ?? []).flatMap((origin) => {
    const name = gapOriginName(origin);
    const same = named.get(JSON.stringify(name)) ?? [];
    const plain =
      same.length === 1 && same[0] && originKey(same[0]) === originKey(origin);
    return [
      `${indent}${name}`,
      ...(plain
        ? []
        : originDetails([origin], `${indent}  `, undefined, true, false)),
    ];
  });
}

function gapOriginName(origin: DistributionOrigin): string {
  return sanitizeTerminalText(
    `Origin: ${subject(origin)}${origin.architecture ? ` (${origin.architecture})` : ""}`,
  );
}

function originDetails(
  origins: readonly DistributionOrigin[] | undefined,
  indent: string,
  members: readonly string[] | undefined,
  statedByMessage: boolean,
  reference: boolean,
): string[] {
  const seen = new Set<string>();
  const distinct = (origins ?? []).filter((origin) => {
    const key = originKey(origin);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const lines: string[] = [];
  const listed = new Set(members);
  const headed = !statedByMessage || distinct.length > 1;
  const inner = headed ? `${indent}  ` : indent;
  for (const origin of distinct) {
    if (headed)
      lines.push(
        `${indent}${statedByMessage ? gapOriginName(origin) : originLabel(origin, reference)}`,
      );
    const paths = new Set(origin.memberPaths);
    const repeats =
      paths.size === listed.size &&
      [...paths].every((path) => listed.has(path));
    if (!repeats)
      for (const path of paths)
        lines.push(`${inner}File: ${escapeLineValue(path)}`);
    for (const [label, value] of originFacts(origin))
      lines.push(`${inner}${label}: ${sanitizeTerminalText(value)}`);
  }
  return lines;
}

/** What an origin says besides its release and files. */
function originFacts(origin: DistributionOrigin): [string, string][] {
  const facts: [string, string | null | undefined][] = [
    ["Source package", origin.sourcePackage],
    ["Package URL", origin.purl],
    ["Declared in", origin.declarationPath],
    ["Original path", origin.originalPath],
  ];
  return facts.flatMap(([label, value]) => (value ? [[label, value]] : []));
}

/** Keys of the origins these groups, rows or gaps list in verbose text. */
export function detailedOrigins(
  entries: readonly { distributionOrigins?: DistributionOrigin[] }[],
): Set<string> {
  return new Set(
    entries.flatMap((entry) =>
      (entry.distributionOrigins ?? []).map(originKey),
    ),
  );
}

/** Exact identity of an origin, for collapsing duplicates. */
export function originKey(origin: DistributionOrigin): string {
  return JSON.stringify([
    origin.evidenceKind,
    origin.packageType,
    origin.distribution,
    origin.packageName,
    origin.release,
    origin.stream,
    origin.architecture,
    origin.memberPaths,
    origin.sourcePackage,
    origin.purl,
    origin.declarationPath,
    origin.originalPath,
  ]);
}

/** Component, version and platform: the coordinate of a row or group. */
export interface OriginCoordinate {
  component: string;
  componentVersion: string;
  platform: string;
}

export function coordinateKey(coordinate: OriginCoordinate): string {
  return JSON.stringify([
    coordinate.component,
    coordinate.componentVersion,
    coordinate.platform,
  ]);
}

/**
 * Groups with the origins of their coordinate's coverage row, which has those
 * of every file. A group has only the origins of its matching files.
 */
export function withRowOrigins<
  T extends OriginCoordinate & { distributionOrigins?: DistributionOrigin[] },
>(
  groups: readonly T[],
  rows:
    | readonly (OriginCoordinate & {
        distributionOrigins?: DistributionOrigin[];
      })[]
    | undefined,
): (OriginCoordinate & { distributionOrigins?: DistributionOrigin[] })[] {
  return groups.map(({ component, componentVersion, platform, ...group }) => {
    const at = { component, componentVersion, platform };
    const own = rowsAt([at], rows).flatMap(
      (row) => row.distributionOrigins ?? [],
    );
    return {
      ...at,
      distributionOrigins: own.length ? own : group.distributionOrigins,
    };
  });
}

/**
 * The component rows at the coordinates of these groups: the rows whose
 * origins and counts a group line shows.
 */
export function rowsAt<T extends OriginCoordinate>(
  groups: readonly OriginCoordinate[],
  rows: readonly T[] | undefined,
): T[] {
  const keys = new Set(groups.map(coordinateKey));
  return (rows ?? []).filter((row) => keys.has(coordinateKey(row)));
}

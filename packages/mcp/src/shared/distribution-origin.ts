import type { DistributionOrigin } from "@githits/core-internal";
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
): string {
  const architecture = origin.architecture ? ` (${origin.architecture})` : "";
  let label: string;
  switch (kind(origin)) {
    case "VERIFIED_BUILD":
      label = `Verified distribution build: ${subject(origin)}${architecture}`;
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

/** One version and platform of a component line. */
export interface OriginScope {
  version: string;
  platform: string;
}

/**
 * Entries of a component line by exact version and platform, in first
 * appearance order. A line can span several scopes.
 */
export function byScope<T extends OriginCoordinate>(
  entries: readonly T[],
  platformLabel: (platform: string) => string,
): (OriginScope & { entries: T[] })[] {
  const scopes = new Map<string, OriginScope & { entries: T[] }>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.componentVersion, entry.platform]);
    const scope = scopes.get(key) ?? {
      version: entry.componentVersion,
      platform: platformLabel(entry.platform),
      entries: [],
    };
    scope.entries.push(entry);
    scopes.set(key, scope);
  }
  return [...scopes.values()];
}

/**
 * Names a scope on its line: the version and the platform, each only when
 * the line spans more than one; empty when the line has a single scope.
 */
export function scopeName(
  scope: OriginScope,
  line: readonly OriginScope[],
): string {
  return [
    new Set(line.map((s) => s.version)).size > 1 ? scope.version : "",
    new Set(line.map((s) => s.platform)).size > 1 ? scope.platform : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Compact origin lines for one component line: the origins of the rows at
 * its groups' coordinates. Scopes come from the groups the line shows, so a
 * row's labels are prefixed with its version and platform whenever the line
 * spans several, even where other scopes have no row. Only identical lines
 * merge.
 */
export function scopedOriginLabels(
  groups: readonly OriginCoordinate[],
  rows:
    | readonly (OriginCoordinate & {
        distributionOrigins?: DistributionOrigin[];
      })[]
    | undefined,
  platformLabel: (platform: string) => string,
): string[] {
  const scopes = byScope(groups, platformLabel);
  const lines = new Set<string>();
  for (const scope of scopes) {
    const name = scopeName(scope, scopes);
    const at = scope.entries[0] && coordinateKey(scope.entries[0]);
    for (const row of rows ?? []) {
      if (coordinateKey(row) !== at) continue;
      for (const label of compactOriginLabels(row.distributionOrigins))
        lines.add(sanitizeTerminalText(name ? `${name}: ${label}` : label));
    }
  }
  return [...lines];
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
 * are told apart by subject alone.
 */
export function gapOriginLines(
  origins: readonly DistributionOrigin[] | undefined,
  indent: string,
): string[] {
  return originDetails(origins, indent, undefined, true, false);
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
        `${indent}${statedByMessage ? sanitizeTerminalText(`Origin: ${subject(origin)}${origin.architecture ? ` (${origin.architecture})` : ""}`) : originLabel(origin, reference)}`,
      );
    const paths = new Set(origin.memberPaths);
    const repeats =
      paths.size === listed.size &&
      [...paths].every((path) => listed.has(path));
    if (!repeats)
      for (const path of paths)
        lines.push(`${inner}File: ${escapeLineValue(path)}`);
    const rows: [string, string | null | undefined][] = [
      ["Source package", origin.sourcePackage],
      ["Package URL", origin.purl],
      ["Declared in", origin.declarationPath],
      ["Original path", origin.originalPath],
    ];
    for (const [label, value] of rows)
      if (value) lines.push(`${inner}${label}: ${sanitizeTerminalText(value)}`);
  }
  return lines;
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

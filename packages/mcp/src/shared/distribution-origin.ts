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

export function isVerifiedBuild(origin: DistributionOrigin): boolean {
  return kind(origin) === "VERIFIED_BUILD";
}

/** The distribution package as the evidence names it, release verbatim. */
function subject(origin: DistributionOrigin): string {
  return `${origin.stream ?? origin.distribution} ${origin.packageName} ${origin.release}`;
}

/**
 * One line naming the origin. A verified build names the authenticated
 * stream and architecture; a declaration says it is one, and that GitHits has
 * not checked the declared package for fixes.
 */
export function originLabel(origin: DistributionOrigin): string {
  const architecture = origin.architecture ? ` (${origin.architecture})` : "";
  let label: string;
  switch (kind(origin)) {
    case "VERIFIED_BUILD":
      label = `Verified distribution build: ${subject(origin)}${architecture}`;
      break;
    case "DECLARED_SBOM":
      label = `The SBOM declares a member from ${origin.stream ?? origin.distribution} package ${origin.packageName} ${origin.release}. GitHits has not checked whether that package includes the fix.`;
      break;
    default:
      label = `Distribution origin (${origin.evidenceKind.toLowerCase().replaceAll("_", " ")}): ${subject(origin)}${architecture}`;
  }
  return sanitizeTerminalText(label);
}

/**
 * Compact lines for one component, version and platform: each distinct
 * subject once. Compact text omits member paths, so identical subjects of
 * different members read the same. A declaration about members that all have
 * a verified build is left to verbose text and JSON.
 */
export function compactOriginLabels(
  origins: readonly DistributionOrigin[] | undefined,
): string[] {
  const list = origins ?? [];
  const verified = new Set(
    list.filter(isVerifiedBuild).flatMap((origin) => origin.memberPaths),
  );
  const labels = new Set<string>();
  for (const origin of list) {
    if (
      kind(origin) === "DECLARED_SBOM" &&
      origin.memberPaths.length &&
      origin.memberPaths.every((path) => verified.has(path))
    )
      continue;
    labels.add(originLabel(origin));
  }
  return [...labels];
}

/** One version and platform of a component line. */
export interface OriginScope {
  version: string;
  platform: string;
}

/**
 * The groups of a component line by exact version and platform, in first
 * appearance order. A line can span several scopes.
 */
export function groupsByScope<
  T extends Pick<OriginCoordinate, "componentVersion" | "platform">,
>(
  groups: readonly T[],
  platformLabel: (platform: string) => string,
): (OriginScope & { groups: T[] })[] {
  const scopes = new Map<string, OriginScope & { groups: T[] }>();
  for (const group of groups) {
    const platform = platformLabel(group.platform);
    const key = JSON.stringify([group.componentVersion, platform]);
    const scope = scopes.get(key) ?? {
      version: group.componentVersion,
      platform,
      groups: [],
    };
    scope.groups.push(group);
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
 * Compact lines for the groups under one component line. Each group is one
 * artifact's members, so its labels are worked out alone: another wheel's
 * verified copy of the same path does not stand in for this one. Labels are
 * then shown per exact scope, prefixed with the scope's name when the line
 * spans several; only identical subject and scope pairs merge.
 */
export function scopedOriginLabels(
  groups: readonly (OriginCoordinate & {
    distributionOrigins?: DistributionOrigin[];
  })[],
  platformLabel: (platform: string) => string,
): string[] {
  const scopes = groupsByScope(groups, platformLabel);
  const lines = new Set<string>();
  for (const scope of scopes) {
    const name = scopeName(scope, scopes);
    for (const group of scope.groups)
      for (const label of compactOriginLabels(group.distributionOrigins))
        lines.add(sanitizeTerminalText(name ? `${name}: ${label}` : label));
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
): string[] {
  return originDetails(origins, indent, members, false);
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
  return originDetails(origins, indent, undefined, true);
}

function originDetails(
  origins: readonly DistributionOrigin[] | undefined,
  indent: string,
  members: readonly string[] | undefined,
  statedByMessage: boolean,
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
        `${indent}${statedByMessage ? sanitizeTerminalText(`Origin: ${subject(origin)}${origin.architecture ? ` (${origin.architecture})` : ""}`) : originLabel(origin)}`,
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

/**
 * Member paths of a group without a verified distribution build: the
 * members the generic "vendor patches not checked" caveat still covers. The
 * backend assessed the others against the distribution's fix records; its
 * reasons say what remains undecided there.
 */
export function unverifiedMembers(group: {
  memberPaths?: string[];
  distributionOrigins?: DistributionOrigin[];
}): string[] {
  const verified = new Set(
    (group.distributionOrigins ?? [])
      .filter(isVerifiedBuild)
      .flatMap((origin) => origin.memberPaths),
  );
  return (group.memberPaths ?? []).filter((path) => !verified.has(path));
}

/**
 * The artifact a group's members belong to: wheels for different Python
 * versions on one platform ship the same member paths.
 */
export function artifactKey(group: {
  artifactDigest?: string | null;
  artifactPath?: string | null;
}): string {
  return group.artifactDigest ?? group.artifactPath ?? "";
}

/** Whether every member of the group has a verified distribution build. */
export function distributionAssessed(group: {
  memberPaths?: string[];
  distributionOrigins?: DistributionOrigin[];
}): boolean {
  return !!group.memberPaths?.length && !unverifiedMembers(group).length;
}

/** Whether some, but not all, members of the group have a verified build. */
export function partlyAssessed(group: {
  memberPaths?: string[];
  distributionOrigins?: DistributionOrigin[];
}): boolean {
  const unverified = unverifiedMembers(group).length;
  return unverified > 0 && unverified < (group.memberPaths?.length ?? 0);
}

/** Component, version and platform: where an origin is shown once. */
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
 * Origins already shown with affected bundled groups, by coordinate. A
 * component row shows only what its groups did not.
 */
export type ShownOrigins = ReadonlyMap<string, readonly DistributionOrigin[]>;

export function shownOrigins(
  groups: readonly (OriginCoordinate & {
    distributionOrigins?: DistributionOrigin[];
  })[],
): ShownOrigins {
  const shown = new Map<string, DistributionOrigin[]>();
  for (const group of groups) {
    if (!group.distributionOrigins) continue;
    const key = coordinateKey(group);
    shown.set(key, [...(shown.get(key) ?? []), ...group.distributionOrigins]);
  }
  return shown;
}

/**
 * Compact lines for a component row's origins that its groups did not show.
 * Row origins name no artifact, so among them a verified path still stands
 * for a declaration of the same path.
 */
export function remainingCompactLabels(
  row: OriginCoordinate & { distributionOrigins?: DistributionOrigin[] },
  shown: ShownOrigins | undefined,
): string[] {
  return compactOriginLabels(remainingOrigins(row, shown));
}

/** Verbose origins of a component row, without the ones its groups showed. */
export function remainingOrigins(
  row: OriginCoordinate & { distributionOrigins?: DistributionOrigin[] },
  shown: ShownOrigins | undefined,
): DistributionOrigin[] {
  const done = new Set((shown?.get(coordinateKey(row)) ?? []).map(originKey));
  return (row.distributionOrigins ?? []).filter(
    (origin) => !done.has(originKey(origin)),
  );
}

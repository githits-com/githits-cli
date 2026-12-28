import type { VulnerabilityReport } from "@githits/core-internal";
import { bundledPlatform } from "./platform-rows.js";
import { sanitizeProse, sanitizeTerminalText } from "./terminal-text.js";
import {
  compareVersionsAscending,
  isPrerelease,
  releaseDirection,
} from "./version-order.js";

type UpgradeCandidate = NonNullable<
  NonNullable<VulnerabilityReport["security"]>["bundledUpgradeGuidance"]
>["candidates"][number];

export const bundledUpgradeVerdicts = new Map([
  ["verified", "verified"],
  ["conditional_platform", "platform requirements apply"],
  ["partial", "partial fix"],
  ["still_affected", "still affected"],
]);
export const bundledUpgradeBlockers = new Map([
  ["incompatible_platform", "has no compatible build"],
  ["checks_in_progress", "checks in progress"],
  ["unverified", "unverified"],
]);

export function bundledUpgradePlatform(glibc: string | null): string {
  return glibc ? `requires glibc ${sanitizeTerminalText(glibc)}+` : "";
}

export function bundledUpgradeBlocker(status: string): string | undefined {
  const key = status.toLowerCase();
  return bundledUpgradeVerdicts.has(key)
    ? undefined
    : (bundledUpgradeBlockers.get(key) ?? "verdict unknown");
}

type BundledReplacementCheck = NonNullable<
  NonNullable<
    NonNullable<VulnerabilityReport["security"]>["bundledAdvisoryGroups"]
  >[number]["replacementCheck"]
>;

/** The profile whose wheel the backend compares upgrades with. */
const COMPARED_PROFILE = "linux-x64";

/**
 * Which affected groups the suggested upgrades were compared with. The
 * backend compares upgrades with the x86-64 glibc wheel alone; each PyPI
 * group's `replacementCheck` names the profiles its wheel covers and says why
 * the others have no result. Groups without one belong to the comparison.
 * One file can cover the compared profile and others, whose names then say
 * more than the file's platform.
 */
export function upgradeScope<
  G extends { platform: string; replacementCheck?: BundledReplacementCheck },
  C extends { version: string; status: string },
>(
  groups: readonly G[],
  guidance: { candidates: readonly C[] } | undefined,
): {
  compared: G[];
  candidates: C[];
  /** Backend text for the platforms outside the comparison. */
  notes: string[];
  /** The compared platforms, when other affected ones are not. */
  platforms: string;
} {
  const covers = ({ replacementCheck: check }: G, compared: boolean) =>
    !!check &&
    [...check.verifiedProfiles, ...check.unverifiedProfiles].some(
      (profile) => (profile === COMPARED_PROFILE) === compared,
    );
  const compared = groups.filter(
    (group) => !group.replacementCheck || covers(group, true),
  );
  const open = groups.filter(
    (group) => covers(group, false) || (!guidance && group.replacementCheck),
  );
  return {
    compared,
    // The backend lowers a verified status to partial while another platform
    // has no proof. The wheel it was compared with keeps its own.
    candidates: (guidance?.candidates ?? []).map((candidate) =>
      compared.length &&
      compared.every((group) =>
        group.replacementCheck?.verifiedVersions.includes(candidate.version),
      )
        ? { ...candidate, status: "VERIFIED" }
        : candidate,
    ),
    notes: [...new Set(open.flatMap((g) => g.replacementCheck?.message ?? []))],
    platforms: !open.length
      ? ""
      : compared.some((group) => open.includes(group))
        ? bundledPlatform(COMPARED_PROFILE)
        : [...new Set(compared.map((g) => bundledPlatform(g.platform)))].join(
            ", ",
          ),
  };
}

/** Older injected services can omit the comparison, and `packageCheck` with it. */
export function isComparedUpgrade<T extends { packageCheck?: string }>(
  candidate: T,
): candidate is T & UpgradeCandidate {
  return candidate.packageCheck !== undefined;
}

/**
 * How many of the `total` installed advisories the upgrade may or may not fix.
 * The upgrade can also have undecided advisories of its own, so this does not
 * call these undecided.
 */
export function unknownOutcome(count: number, total: number): string {
  if (total === 1) return "outcome unknown";
  return `outcome unknown for ${count === total ? "all" : `${count} of the`} ${total}`;
}

export function upgradeLabel(platforms: string): string {
  return platforms ? `Upgrade (${platforms})` : "Upgrade";
}

export interface UpgradeComparison {
  fixed: number;
  verified: boolean;
  added: string[];
  /** The verdict as a row of the evidence. */
  line: string;
  /** Advisories of the installed components, each once. */
  total: number;
  /** The upgrade is known to leave or add confirmed advisories and fix none. */
  worse: boolean;
  /** The verdict in the report's upgrade sentence; `noun` follows the count fixed. */
  phrase: (noun?: string) => string;
}

const blockedPhrases = new Map([
  ["checks in progress", "is still being checked"],
  ["unverified", "is unverified"],
  ["verdict unknown", "has an unknown verdict"],
  ["comparison incomplete", "could not be compared"],
]);

/**
 * Compare a suggested upgrade with the advisory IDs of each installed bundled
 * component. An upgrade clears an ID only if it clears every affected copy.
 * `added` holds confirmed advisories that no installed component has.
 */
export function compareUpgrade(
  name: string,
  installed: ReadonlyMap<string, ReadonlySet<string>>,
  candidate: UpgradeCandidate,
  /** The package itself is affected, so say if the upgrade clears it. */
  direct = false,
  /** The platforms compared, when other affected ones are not. */
  platforms = "",
): UpgradeComparison {
  const version = sanitizeTerminalText(candidate.version);
  const prefix = `  ${upgradeLabel(platforms)}: ${sanitizeTerminalText(name)} ${version}`;
  const glibc = candidate.requiredGlibcVersion;
  const platform = glibc ? `, ${bundledUpgradePlatform(glibc)}` : "";
  const ids = new Set([...installed.values()].flatMap((set) => [...set]));
  const introduced = candidate.components.flatMap(
    (row) => row.introducedAdvisoryIds,
  );
  const added = new Set(introduced.filter((id) => !ids.has(id)));
  const blocked = (reason: string) => ({
    fixed: 0,
    verified: false,
    added: [...added],
    line: `${prefix} ${reason}${platform}`,
    total: ids.size,
    worse: false,
    phrase: () =>
      `${version} ${blockedPhrases.get(reason) ?? reason}${platform}`,
  });
  const blocker = bundledUpgradeBlocker(candidate.status);
  if (blocker) return blocked(blocker);
  const remaining = new Set<string>();
  const unresolved = new Set<string>();
  for (const [component, current] of installed) {
    const row = candidate.components.find((r) => r.component === component);
    if (
      !row ||
      row.clearedAdvisoryCount +
        new Set([...row.remainingAdvisoryIds, ...row.unresolvedAdvisoryIds])
          .size !==
        current.size ||
      !row.remainingAdvisoryIds.every((id) => current.has(id)) ||
      !row.unresolvedAdvisoryIds.every((id) => current.has(id))
    )
      return blocked("comparison incomplete");
    for (const id of row.remainingAdvisoryIds) remaining.add(id);
    for (const id of row.unresolvedAdvisoryIds) unresolved.add(id);
  }
  for (const id of introduced) if (ids.has(id)) remaining.add(id);
  for (const row of candidate.components) {
    // Candidate-only is relative to one component. Another installed
    // component can carry that same ID, preventing package-wide clearance.
    for (const id of row.unresolvedCandidateAdvisoryIds ?? [])
      if (ids.has(id)) unresolved.add(id);
  }
  for (const id of remaining) unresolved.delete(id);
  const fixed = ids.size - remaining.size - unresolved.size;
  const versions = candidate.components[0];
  const bundle =
    fixed &&
    installed.size === 1 &&
    versions?.candidateVersions.length &&
    candidate.components.length === 1
      ? ` (${sanitizeProse(versions.component)} ${versions.candidateVersions.map((v) => sanitizeTerminalText(v)).join(", ")})`
      : "";
  const details: string[] = [];
  // The details other than what remains or is new, which the sentence states.
  const notes: string[] = [];
  const add = (text: string): void => {
    details.push(text);
    notes.push(text);
  };
  if (!fixed && remaining.size)
    details.push(
      `${remaining.size} still ${remaining.size === 1 ? "applies" : "apply"}`,
    );
  if (!fixed && added.size) details.push(`${added.size} new`);
  if (unresolved.size) add(unknownOutcome(unresolved.size, ids.size));
  if (fixed && added.size) details.push(`${added.size} new`);
  if (candidate.packageCheck && candidate.packageCheck !== "NON_AFFECTING")
    add(
      candidate.packageCheck === "AFFECTED"
        ? "package itself affected"
        : "package check incomplete",
    );
  else if (
    candidate.status === "STILL_AFFECTED" &&
    !remaining.size &&
    !added.size
  )
    add("still affected");
  else if (candidate.status === "PARTIAL" && fixed === ids.size && !added.size)
    add("other checks failed or incomplete");
  if (candidate.status === "CONDITIONAL_PLATFORM" && !platform)
    add("platform requirements apply");
  const verdict = fixed
    ? `fixes ${fixed} of ${ids.size}`
    : remaining.size || added.size
      ? "does not help"
      : "no confirmed fixes";
  const note = (parts: readonly string[]): string =>
    parts.length ? ` (${parts.join(", ")})` : "";
  const verified =
    candidate.status === "VERIFIED" && fixed === ids.size && !details.length;
  const worse = !fixed && remaining.size + added.size > 0;
  const outcome = [
    remaining.size ? `leaves ${remaining.size}` : "",
    added.size ? `adds ${added.size}` : "",
  ].filter(Boolean);
  // The sentence says what an upgrade fixes, leaves and adds, then the rest.
  const remarks = [
    ...(direct && candidate.packageCheck === "NON_AFFECTING"
      ? ["package itself not affected"]
      : []),
    ...(verified ? ["verified"] : []),
    ...notes,
  ];
  const result = (noun: string): string => {
    if (!fixed) return outcome.join(" and ") || "has no confirmed fixes";
    const every = fixed === 2 ? "both" : `all ${fixed}`;
    const all = fixed === 1 ? (noun ? "the" : "it") : every;
    const count = fixed === ids.size ? all : `${fixed} of ${ids.size}`;
    return `fixes ${count}${noun}${added.size ? ` and adds ${added.size}` : ""}`;
  };
  return {
    fixed,
    verified,
    added: [...added],
    line: `${prefix}${bundle} ${verdict}${note(details)}${platform}`,
    total: ids.size,
    worse,
    phrase: (noun = "") =>
      `${version}${bundle} ${result(noun)}${note(remarks)}${platform}`,
  };
}

export const bundledChecksPending =
  "GitHits has not finished checking newer package releases for these fixes.";

/** Why GitHits offers no upgrade yet, by the backend's reason code. */
const packageChecks = new Map([
  [
    "artifact_reader_refresh_pending",
    "GitHits still needs to recheck the files shipped in this package version.",
  ],
  [
    "upgrade_catalog_unavailable",
    "GitHits could not check which newer versions of this package are available.",
  ],
]);

interface UpgradeGuidance {
  status: string;
  candidates: readonly UpgradeCandidate[];
  /** Given where the report does not print these checks itself. */
  coverageGaps?: readonly { reason?: string }[];
}

export interface UpgradeOutcome {
  /** One sentence for the opening. */
  sentence: string;
  /** Some upgrade is verified to fix every bundled advisory. */
  verified: boolean;
  /** The sentence covers only some of the affected platforms. */
  scoped?: boolean;
  /** The one upgrade worth a review, if exactly one is. */
  reviewTarget?: string;
}

/**
 * The upgrade outcome of a report's bundled advisories, from the backend's
 * verdicts and counts. `direct` tells whether the package itself is affected.
 * An outcome that holds for some affected platforms names them, then says
 * why the others have none. Without guidance only that reason is known.
 */
export function scopedUpgradeOutcome<
  G extends {
    component: string;
    platform: string;
    replacementCheck?: BundledReplacementCheck;
  },
>(
  name: string,
  groups: readonly G[],
  idsOf: (group: G) => readonly string[],
  guidance: UpgradeGuidance | undefined,
  direct: boolean,
): UpgradeOutcome | undefined {
  if (!groups.length) return undefined;
  const scope = upgradeScope(groups, guidance);
  const reasons = sanitizeProse(scope.notes.join(" "));
  // A package without a newer release has none for any platform.
  const settled = guidance?.status.toLowerCase() === "no_newer_stable_release";
  if (!guidance || (!scope.compared.length && !settled))
    return reasons ? { sentence: reasons, verified: false } : undefined;
  const outcome = upgradeOutcome(
    name,
    advisoriesByComponent(scope.compared, idsOf),
    { ...guidance, candidates: scope.candidates },
    direct,
    !!scope.platforms,
  );
  if (settled || (!reasons && !scope.platforms)) return outcome;
  const only =
    scope.platforms && scope.candidates.length ? `${scope.platforms}: ` : "";
  return {
    ...outcome,
    sentence: `${only}${outcome.sentence} ${reasons}`.trimEnd(),
    verified: false,
    scoped: true,
  };
}

/** The distinct advisories of each bundled component. */
export function advisoriesByComponent<G extends { component: string }>(
  groups: readonly G[],
  idsOf: (group: G) => readonly string[],
): Map<string, Set<string>> {
  const installed = new Map<string, Set<string>>();
  for (const group of groups)
    installed.set(
      group.component,
      new Set([...(installed.get(group.component) ?? []), ...idsOf(group)]),
    );
  return installed;
}

/** The outcome where one comparison covers every affected platform. */
export function upgradeOutcome(
  name: string,
  installed: ReadonlyMap<string, ReadonlySet<string>>,
  guidance: UpgradeGuidance,
  direct: boolean,
  /** Other platforms are affected too, so "them" would be ambiguous. */
  partial = false,
): UpgradeOutcome {
  const choices = guidance.candidates.map((candidate) =>
    compareUpgrade(name, installed, candidate, direct),
  );
  const reviewable = guidance.candidates.filter(
    (candidate, index) =>
      (choices[index]?.fixed ?? 0) > 0 &&
      candidate.packageCheck === "NON_AFFECTING" &&
      (candidate.status === "VERIFIED" || candidate.status === "PARTIAL") &&
      !candidate.requiredGlibcVersion,
  );
  return {
    sentence: upgradeSentence(name, guidance, choices, direct || partial),
    verified: choices.some((choice) => choice.verified),
    ...(reviewable.length === 1 && { reviewTarget: reviewable[0]?.version }),
  };
}

/** Upgrades that fix something come first. */
function upgradeSentence(
  name: string,
  guidance: UpgradeGuidance,
  choices: readonly UpgradeComparison[],
  direct: boolean,
): string {
  const status = guidance.status.toLowerCase();
  const [check] = (guidance.coverageGaps ?? []).flatMap(
    ({ reason = "" }) => packageChecks.get(reason) ?? [],
  );
  const running =
    status === "checks_in_progress" &&
    !guidance.candidates.some(
      (candidate) => candidate.status.toLowerCase() === "checks_in_progress",
    );
  const pending = check ?? (running ? bundledChecksPending : undefined);
  // "Them" would be ambiguous after the package's own advisories.
  const them = direct ? "the bundled advisories" : "them";
  if (!choices.length) {
    if (status === "no_newer_stable_release")
      return `No upgrade is available: there is no newer stable ${sanitizeTerminalText(name)} release.`;
    return pending ?? `No upgrade is confirmed to fix ${them}.`;
  }
  const helpful = choices.filter((choice) => choice.fixed > 0);
  const others = choices.filter((choice) => !choice.fixed);
  const [first] = helpful;
  const noun = first?.total === 1 ? " bundled advisory" : " bundled advisories";
  const phrases = [...helpful, ...others]
    .map((choice) => choice.phrase(choice === first ? noun : ""))
    .join("; ");
  const definite =
    status === "no_verified_replacement" &&
    choices.every((choice) => choice.worse);
  const lead = first
    ? `Upgrade to ${phrases}`
    : `No upgrade ${definite ? "fixes" : "is confirmed to fix"} ${them}: ${phrases}`;
  return pending ? `${lead}. ${pending}` : `${lead}.`;
}

function list(versions: readonly string[], conjunction: "and" | "or"): string {
  const names = versions.map(sanitizeTerminalText);
  const last = names.pop() ?? "";
  return names.length ? `${names.join(", ")} ${conjunction} ${last}` : last;
}

/** Verified versions by what they are, in the order the sentence names them. */
function groupPaths(
  registry: string,
  version: string,
  paths: readonly string[],
): Record<"newer" | "unordered" | "prereleases" | "older", string[]> {
  const groups = {
    newer: [] as string[],
    unordered: [] as string[],
    prereleases: [] as string[],
    older: [] as string[],
  };
  for (const path of [...paths].sort(compareVersionsAscending)) {
    const direction = releaseDirection(registry, version, path);
    if (direction === "older") groups.older.push(path);
    else if (isPrerelease(registry, path)) groups.prereleases.push(path);
    else groups[direction ?? "unordered"].push(path);
  }
  return groups;
}

/**
 * The verified version a report names first, for its upgrade review. The
 * bundled sentence, which names `stated`, precedes `packageUpgradeSentence`.
 */
export function firstVerifiedVersion(
  registry: string,
  version: string,
  paths: readonly string[],
  stated: readonly string[] = [],
): string | undefined {
  const { newer, unordered, prereleases, older } = groupPaths(
    registry,
    version,
    paths,
  );
  return (
    stated.find((path) => paths.includes(path)) ??
    [...newer, ...unordered, ...prereleases, ...older][0]
  );
}

function named(noun: string, versions: readonly string[]): string[] {
  if (!versions.length) return [];
  const names = list(versions, "and");
  return [
    versions.length === 1 ? `${noun} ${names} fixes` : `${noun}s ${names} fix`,
  ];
}

/**
 * What the backend's `upgradePaths` do for the package. Each listed version is
 * verified as not affected by any known advisory of the package or by a
 * reported bundled one, so it fixes all of them. An empty list means that no
 * version was verified, not that no fix exists. Without a newer stable
 * release the backend can list a prerelease or an older version. A version
 * whose direction is unclear is called neither an upgrade nor a downgrade.
 */
export function packageUpgradeSentence(options: {
  registry: string;
  version: string | null;
  /** Absent when the backend did not say. */
  paths: readonly string[] | undefined;
  /** Versions another sentence already names. */
  stated?: readonly string[];
  /** The package's own affected advisories. */
  direct: number;
  /** Bundled components are affected too, so `direct` is not every advisory. */
  bundled: boolean;
}): string | undefined {
  const { registry, version, paths, stated = [], direct, bundled } = options;
  if (!paths || version === null || (!direct && !bundled)) return undefined;
  if (!paths.length)
    // The bundled sentence or rows say what an upgrade does for those.
    return bundled
      ? undefined
      : `No upgrade is confirmed to fix ${direct === 1 ? "it" : "them"}.`;
  const unstated = paths.filter((path) => !stated.includes(path));
  if (!unstated.length) return undefined;
  const { newer, unordered, prereleases, older } = groupPaths(
    registry,
    version,
    unstated,
  );
  const all = bundled
    ? "all of these advisories"
    : direct === 1
      ? "it"
      : direct === 2
        ? "both advisories"
        : `all ${direct} advisories`;
  const [first = "", ...others] = [
    ...(newer.length ? [`Upgrade to ${list(newer, "or")} fixes`] : []),
    ...named("Version", unordered),
    ...named("Prerelease", prereleases),
    ...(older.length ? [`Downgrade to ${list(older, "or")} fixes`] : []),
  ];
  return `${[
    `${first} ${all}`,
    ...others.map(
      (other) =>
        `${other.charAt(0).toLowerCase()}${other.slice(1)} ${!bundled && direct === 1 ? "it" : "them"} too`,
    ),
    ...(newer.length || unordered.length
      ? []
      : [
          older.length
            ? "no newer stable release is verified"
            : "no stable release is verified",
        ]),
  ].join("; ")}.`;
}

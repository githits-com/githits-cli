import type {
  UpgradePathDetail,
  VulnerabilityReport,
} from "@githits/core-internal";
import { openResultKey, openResultText } from "./advisory-coverage.js";
import { bundledPlatform, groupBy } from "./platform-rows.js";
import { sanitizeProse, sanitizeTerminalText } from "./terminal-text.js";
import {
  type UpgradePlatform,
  upgradePlatformNames,
  upgradePlatforms,
  type ViewComponent,
} from "./upgrade-profiles.js";

type UpgradeCandidate = NonNullable<
  NonNullable<VulnerabilityReport["security"]>["bundledUpgradeGuidance"]
>["candidates"][number];
/** The parts of a suggested upgrade, or of one platform's view, to compare. */
type ComparableUpgrade = Pick<
  UpgradeCandidate,
  "version" | "status" | "requiredGlibcVersion" | "packageCheck"
> & {
  requiredMuslVersion?: string | null;
  components: readonly (ComponentResult & Pick<ViewComponent, "ambiguous">)[];
};
type ComponentResult = UpgradeCandidate["components"][number];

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

/** The libc an upgrade's wheel needs; empty when it needs no newer one. */
export function bundledUpgradePlatform(candidate: {
  requiredGlibcVersion: string | null;
  requiredMuslVersion?: string | null;
}): string {
  const floors = [
    ["glibc", candidate.requiredGlibcVersion],
    ["musl", candidate.requiredMuslVersion],
  ].flatMap(([libc, version]) =>
    version ? `${libc} ${sanitizeTerminalText(version)}+` : [],
  );
  return floors.length ? `requires ${floors.join(" and ")}` : "";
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

/** The profile compared in a report without a comparison per platform. */
const COMPARED_PROFILE = "linux-x64";

/**
 * Which affected groups the suggested upgrades were compared with, for a
 * report without a comparison per platform (see `upgradePlatforms`). There the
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

interface PhraseOptions {
  /** Replaces the libc the upgrade needs. */
  platform?: string;
  /** Says that an unverified upgrade has no comparison on these platforms. */
  perPlatform?: boolean;
  /** Named where the phrase would otherwise claim an unqualified full fix. */
  platforms?: string;
  /** Advisories of every platform the phrase is about, when all are fixed. */
  total?: number;
}

export interface UpgradeComparison {
  fixed: number;
  /** Nothing of the comparison is confirmed either way. */
  undecided: boolean;
  /** Why there is no comparison, if there is none. */
  blocker?: string;
  /**
   * One installed library's share of this comparison, so that a row about it
   * agrees with the totals. Undefined without a comparison.
   */
  componentResult: (component: string) => ComponentResult | undefined;
  verified: boolean;
  added: string[];
  /** The verdict as a row of the evidence, naming the platforms it is for. */
  line: (platforms?: string) => string;
  /** Advisories of the installed components, each once. */
  total: number;
  /** The upgrade is known to leave or add confirmed advisories and fix none. */
  worse: boolean;
  /** The verdict in the report's upgrade sentence; `noun` follows the count fixed. */
  phrase: (noun?: string, options?: PhraseOptions) => string;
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
  candidate: ComparableUpgrade,
  /** The package itself is affected, so say if the upgrade clears it. */
  direct = false,
): UpgradeComparison {
  const version = sanitizeTerminalText(candidate.version);
  const line = (platforms = "", verdict: string) =>
    `  ${upgradeLabel(platforms)}: ${sanitizeTerminalText(name)} ${version}${verdict}`;
  const floor = bundledUpgradePlatform(candidate);
  const platform = floor && `, ${floor}`;
  const ids = new Set([...installed.values()].flatMap((set) => [...set]));
  const introduced = candidate.components.flatMap(
    (row) => row.introducedAdvisoryIds,
  );
  const added = new Set(introduced.filter((id) => !ids.has(id)));
  const blocked = (reason: string) => ({
    fixed: 0,
    undecided: true,
    blocker: reason,
    componentResult: () => undefined,
    verified: false,
    added: [...added],
    line: (platforms?: string) => line(platforms, ` ${reason}${platform}`),
    total: ids.size,
    worse: false,
    phrase: (_noun?: string, options: PhraseOptions = {}) =>
      `${version} ${blockedPhrases.get(options.perPlatform && reason === "unverified" ? "comparison incomplete" : reason) ?? reason}${options.platform ?? platform}`,
  });
  const blocker = bundledUpgradeBlocker(candidate.status);
  if (blocker) return blocked(blocker);
  const remaining = new Set<string>();
  const unresolved = new Set<string>();
  for (const [component, current] of installed) {
    const row = candidate.components.find((r) => r.component === component);
    if (row?.ambiguous) {
      for (const id of current)
        (row.remainingAdvisoryIds.includes(id) ? remaining : unresolved).add(
          id,
        );
      continue;
    }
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
  const result = (noun: string, options: PhraseOptions): string => {
    if (!fixed) return outcome.join(" and ") || "has no confirmed fixes";
    const total = options.total ?? fixed;
    const every = total === 2 ? "both" : `all ${total}`;
    const all = total === 1 ? (noun ? "the" : "it") : every;
    const count = fixed === ids.size ? all : `${fixed} of ${ids.size}`;
    const complete = fixed === ids.size && !added.size && !notes.length;
    const on =
      complete && !(options.platform ?? platform) && options.platforms
        ? ` on ${options.platforms}`
        : "";
    return `fixes ${count}${noun}${on}${added.size ? ` and adds ${added.size}` : ""}`;
  };
  return {
    fixed,
    undecided: !fixed && !remaining.size && !added.size,
    componentResult: (component) => {
      const row = candidate.components.find((r) => r.component === component);
      const current = [...(installed.get(component) ?? [])];
      if (!row) return undefined;
      const still = current.filter((id) => remaining.has(id));
      const unknown = current.filter((id) => unresolved.has(id));
      return {
        ...row,
        clearedAdvisoryCount: current.length - still.length - unknown.length,
        remainingAdvisoryIds: still,
        unresolvedAdvisoryIds: unknown,
        introducedAdvisoryIds: row.introducedAdvisoryIds.filter(
          (id) => !ids.has(id),
        ),
      };
    },
    verified,
    added: [...added],
    line: (platforms) =>
      line(platforms, `${bundle} ${verdict}${note(details)}${platform}`),
    total: ids.size,
    worse,
    phrase: (noun = "", options = {}) =>
      `${version}${bundle} ${result(noun, options)}${note(remarks)}${options.platform ?? platform}`,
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
  /** For the opening; one line for each set of platforms with its own result. */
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
  /** The backend's `upgradePaths`, proven on every platform. */
  paths: readonly string[] = [],
): UpgradeOutcome | undefined {
  if (!groups.length) return undefined;
  const platforms = upgradePlatforms(groups, guidance?.candidates ?? []);
  if (guidance && platforms.length)
    return platformUpgradeOutcome(
      name,
      groups,
      platforms,
      idsOf,
      guidance,
      direct,
      paths,
    );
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

/**
 * The outcome from the comparison per platform. Platforms on which every
 * upgrade has the same result share a line, which names them unless they are
 * all the affected ones. The libc an upgrade needs is part of no result: it
 * follows it, for the platforms it is about. Lines with the most helpful
 * upgrade come first.
 */
function platformUpgradeOutcome<
  G extends {
    component: string;
    platform: string;
    replacementCheck?: BundledReplacementCheck;
  },
>(
  name: string,
  groups: readonly G[],
  platforms: readonly UpgradePlatform<G, UpgradeCandidate>[],
  idsOf: (group: G) => readonly string[],
  guidance: UpgradeGuidance,
  direct: boolean,
  paths: readonly string[],
): UpgradeOutcome {
  const { candidates } = guidance;
  const results = platforms.map((platform) => {
    const installed = advisoriesByComponent(platform.groups, idsOf);
    return {
      platform,
      installed,
      choices: platform.candidates.map((view) => {
        const choice = compareUpgrade(name, installed, view, direct);
        return {
          ...choice,
          floor: bundledUpgradePlatform(view),
          // Counts say what they can; verbose text has the reason beside them.
          reason: choice.undecided ? view.reason : undefined,
        };
      }),
    };
  });
  const share = (total?: number) => [
    ...groupBy(results, ({ choices }) =>
      choices.map((choice) => [
        choice.phrase("", { platform: "", total }),
        openResultKey(choice.reason),
        total ?? choice.total,
      ]),
    ).values(),
  ];
  // Upgrades verified on every platform fix the distinct advisories of all.
  const every = results.every(({ choices }) =>
    choices.every((choice) => choice.verified),
  )
    ? new Set(
        results.flatMap(({ installed }) =>
          [...installed.values()].flatMap((ids) => [...ids]),
        ),
      ).size
    : undefined;
  const total = every && share(every).length === 1 ? every : undefined;
  const shared = share(total);
  // A platform outside the comparison has only the backend's reason.
  const compared = new Set(platforms.map(({ profile }) => profile));
  const notes = new Set(
    groups.flatMap(({ replacementCheck: check }) =>
      check?.unverifiedProfiles.some((profile) => !compared.has(profile))
        ? (check.message ?? [])
        : [],
    ),
  );
  const scoped = shared.length > 1 || notes.size > 0;
  const rank = ([first]: typeof results): number =>
    Math.max(
      ...(first?.choices ?? []).map((choice) =>
        choice.fixed
          ? choice.fixed === choice.total && !choice.added.length
            ? 3
            : 2
          : choice.undecided
            ? 0
            : 1,
      ),
    );
  const lines = [...shared]
    .sort((a, b) => rank(b) - rank(a))
    .map((members) => {
      const names = (own: typeof results) =>
        upgradePlatformNames(
          own.map(({ platform }) => platform),
          platforms,
        );
      const choices = (members[0]?.choices ?? []).map((choice, index) => {
        const floors = [
          ...groupBy(members, ({ choices }) => choices[index]?.floor).values(),
        ].flatMap((own) => {
          const floor = own[0]?.choices[index]?.floor;
          if (!floor) return [];
          return own.length === members.length
            ? floor
            : `${floor} on ${names(own)}`;
        });
        const options: PhraseOptions = {
          perPlatform: true,
          platform: floors.map((floor) => `, ${floor}`).join(""),
          // Only the backend can say that an upgrade fixes everything.
          ...(!scoped &&
            !paths.includes(candidates[index]?.version ?? "") && {
              platforms: names(members),
            }),
          total,
        };
        return {
          ...choice,
          ...(total !== undefined && { total }),
          floors,
          phrase: (noun?: string, own: PhraseOptions = {}) =>
            choice.phrase(noun, { ...options, ...own }),
        };
      });
      // An open result with a reason is a sentence of its own; upgrades with
      // the same result and reason share it. A libc floor stands with its
      // version, so that the reason follows the result it explains.
      const open = groupBy(
        choices.flatMap((choice, index) => {
          if (!choice.reason) return [];
          const version = sanitizeTerminalText(
            candidates[index]?.version ?? "",
          );
          return {
            version: `${version}${choice.floors.length ? ` (${choice.floors.join(", ")})` : ""}`,
            result: choice.phrase("", { platform: "" }).slice(version.length),
            reason: choice.reason,
          };
        }),
        ({ result, reason }) => [result, openResultKey(reason)],
      );
      const others = choices.filter((choice) => !choice.reason);
      return `${scoped ? `${names(members)}: ` : ""}${[
        ...(others.length || !open.size
          ? [
              upgradeSentence(
                name,
                // With an open result nobody can say that no upgrade helps.
                open.size ? "" : guidance.status,
                others,
                direct || scoped,
              ),
            ]
          : []),
        ...[...open.values()].flatMap(([first, ...rest]) =>
          first
            ? `${[first, ...rest].map(({ version }) => version).join(", ")}${first.result}: ${openResultText(first.reason)}`
            : [],
        ),
      ].join(" ")}`;
    });
  const pending = pendingCheck(guidance, [
    ...candidates,
    ...platforms.flatMap((platform) => platform.candidates),
  ]);
  const reviewable = candidates.filter(
    ({ packageCheck }, index) =>
      packageCheck === "NON_AFFECTING" &&
      results.some(({ choices, platform }) => {
        const [choice, view] = [choices[index], platform.candidates[index]];
        return (
          !!choice?.fixed &&
          !choice.floor &&
          (view?.status === "VERIFIED" || view?.status === "PARTIAL")
        );
      }),
  );
  return {
    sentence: [
      ...lines,
      ...(pending ? [pending] : []),
      ...[...notes].map((note) => sanitizeProse(note)),
    ].join("\n"),
    verified: candidates.some(
      ({ version }, index) =>
        paths.includes(version) &&
        results.every(({ choices }) => choices[index]?.verified),
    ),
    ...(scoped && { scoped }),
    ...(reviewable.length === 1 && { reviewTarget: reviewable[0]?.version }),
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
    sentence: upgradeSentence(
      name,
      guidance.status,
      choices,
      direct || partial,
      pendingCheck(guidance, guidance.candidates),
    ),
    verified: choices.some((choice) => choice.verified),
    ...(reviewable.length === 1 && { reviewTarget: reviewable[0]?.version }),
  };
}

/** Why GitHits can offer no upgrade yet, or not every one. */
function pendingCheck(
  { status, coverageGaps = [] }: UpgradeGuidance,
  candidates: readonly { status: string }[],
): string | undefined {
  const [check] = coverageGaps.flatMap(
    ({ reason = "" }) => packageChecks.get(reason) ?? [],
  );
  const running =
    status.toLowerCase() === "checks_in_progress" &&
    !candidates.some(
      (candidate) => candidate.status.toLowerCase() === "checks_in_progress",
    );
  return check ?? (running ? bundledChecksPending : undefined);
}

/** Upgrades that fix something come first. */
function upgradeSentence(
  name: string,
  guidanceStatus: string,
  choices: readonly Pick<
    UpgradeComparison,
    "fixed" | "total" | "worse" | "phrase"
  >[],
  direct: boolean,
  pending?: string,
): string {
  const status = guidanceStatus.toLowerCase();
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

/** A verified version; without evidence from an older service, only its name. */
type UpgradePath = Pick<UpgradePathDetail, "version"> &
  Partial<UpgradePathDetail>;

/** The versions of `upgradePaths` with the evidence the service gave. */
export function describedUpgradePaths(source: {
  upgradePaths?: readonly string[];
  upgradePathDetails?: readonly UpgradePathDetail[];
}): readonly UpgradePath[] | undefined {
  return source.upgradePaths?.map((version) => ({
    ...source.upgradePathDetails?.find((path) => path.version === version),
    version,
  }));
}

/** What the opening calls a verified version. */
function pathKind(
  path: UpgradePath,
): "newer" | "prerelease" | "unclassified" | "older" | "version" {
  if (path.direction === "DOWNGRADE") return "older";
  if (path.direction !== "UPGRADE") return "version";
  if (path.prerelease) return "prerelease";
  return path.prerelease === false ? "newer" : "unclassified";
}

/**
 * The verified version a report names first, for its upgrade review. The
 * bundled sentence, which names `stated`, precedes `packageUpgradeSentence`,
 * which follows the backend's order.
 */
export function firstVerifiedVersion(
  paths: readonly string[],
  stated: readonly string[] = [],
): string | undefined {
  return stated.find((path) => paths.includes(path)) ?? paths[0];
}

function named(noun: string, versions: readonly string[]): string {
  const names = list(versions, "and");
  return versions.length === 1
    ? `${noun} ${names} fixes`
    : `${noun}s ${names} fix`;
}

/**
 * What the backend's `upgradePaths` do for the package. Each listed version is
 * verified as not affected by any known advisory of the package or by a
 * reported bundled one, so it fixes all of them. An empty list means that no
 * version was verified, not that no fix exists. Without a newer stable
 * release the backend can list a prerelease or an older version. Versions keep
 * the backend's order, and only the backend says which kind each one is.
 */
export function packageUpgradeSentence(options: {
  version: string | null;
  /** Absent when the backend did not say. */
  paths: readonly UpgradePath[] | undefined;
  /**
   * Versions the bundled sentence already names as upgrades. One that is not
   * known to be newer and stable, or is another build of the release an
   * advisory names, is named again with what is known about it.
   */
  stated?: readonly string[];
  /** The package's own affected advisories. */
  direct: number;
  /** Bundled components are affected too, so `direct` is not every advisory. */
  bundled: boolean;
}): string | undefined {
  const { version, paths, stated = [], direct, bundled } = options;
  if (!paths || version === null || (!direct && !bundled)) return undefined;
  if (!paths.length)
    // The bundled sentence or rows say what an upgrade does for those.
    return bundled
      ? undefined
      : `No upgrade is confirmed to fix ${direct === 1 ? "it" : "them"}.`;
  // Only neighbours share a phrase, which keeps the backend's order.
  const groups: { kind: ReturnType<typeof pathKind>; group: UpgradePath[] }[] =
    [];
  for (const path of paths) {
    const kind = pathKind(path);
    if (
      stated.includes(path.version) &&
      (kind === "newer" || kind === "version") &&
      !path.sourceNamedVersion
    )
      continue;
    const last = groups.at(-1);
    if (last?.kind === kind) last.group.push(path);
    else groups.push({ kind, group: [path] });
  }
  if (!groups.length) return undefined;
  // Versions the bundled sentence names are left out above but still verified.
  const has = (...kinds: ReturnType<typeof pathKind>[]) =>
    paths.some((path) => kinds.includes(pathKind(path)));
  const all = bundled
    ? "all of these advisories"
    : direct === 1
      ? "it"
      : direct === 2
        ? "both advisories"
        : `all ${direct} advisories`;
  const shown = groups.flatMap(({ group }) => group);
  const builds = shown.filter((path) => path.sourceNamedVersion);
  const releases = [
    ...new Set(builds.flatMap((path) => path.sourceNamedVersion ?? [])),
  ];
  // The backend does not say which advisory names a release.
  const attribution =
    direct === 1 && !bundled
      ? "which the advisory names"
      : releases.length > 1
        ? "each named by an advisory"
        : "which an advisory names";
  const [first = "", ...others] = groups.map(({ kind, group }) => {
    const versions = group.map((path) => {
      const notes = [
        // The phrase for newer prereleases already says it.
        kind === "older" && path.prerelease ? "prerelease" : "",
        path.sourceNamedVersion && builds.length === 1
          ? `a build of ${path.sourceNamedVersion}, ${attribution}`
          : "",
      ].filter(Boolean);
      return notes.length
        ? `${path.version} (${notes.join("; ")})`
        : path.version;
    });
    if (kind === "newer") return `Upgrade to ${list(versions, "or")} fixes`;
    if (kind === "older") return `Downgrade to ${list(versions, "or")} fixes`;
    return named(
      kind === "prerelease"
        ? "Prerelease"
        : kind === "unclassified"
          ? "Newer version"
          : "Version",
      versions,
    );
  });
  // Several other builds share one clause instead of a note each.
  const buildClause =
    builds.length > 1
      ? [
          `${
            builds.length === shown.length
              ? "they"
              : list(
                  builds.map((path) => path.version),
                  "and",
                )
          } are builds of ${list(releases, "and")}, ${attribution}`,
        ]
      : [];
  const unclassified = shown
    .filter((path) => path.prerelease === null)
    .map((path) => path.version);
  const caveats = unclassified.length
    ? [
        `GitHits could not tell whether ${list(unclassified, "or")} is a prerelease`,
      ]
    : has("newer", "version")
      ? []
      : [
          has("older")
            ? "no newer stable release is verified"
            : "no stable release is verified",
        ];
  return `${[
    `${first} ${all}`,
    ...others.map(
      (other) =>
        `${other.charAt(0).toLowerCase()}${other.slice(1)} ${!bundled && direct === 1 ? "it" : "them"} too`,
    ),
    ...buildClause,
    ...caveats,
  ].join("; ")}.`;
}

/**
 * Says once per package that the backend listed its verified versions without
 * the registry's answer. A retry reads that answer once it is stored.
 */
export function unpublishedPathNotice(
  paths: readonly UpgradePath[] = [],
): string | undefined {
  const versions = paths
    .filter((path) => path.publication === "NOT_CHECKED")
    .map((path) => path.version);
  if (!versions.length) return undefined;
  return `GitHits has not finished checking whether ${list(versions, "and")} ${versions.length === 1 ? "is" : "are"} published. Try again shortly.`;
}

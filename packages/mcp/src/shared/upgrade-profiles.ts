import type { BundledUpgradeProfile } from "@githits/core-internal";
import { bundledPlatform, groupBy } from "./platform-rows.js";

/**
 * Which platform of a release each per-platform upgrade comparison is about.
 * The backend compares per profile, such as `linux-arm64`; reports name the
 * installed wheels. An upgrade can ship its wheel under another tag, so only
 * each affected group's `replacementCheck` links the two.
 */

interface ProfileCandidate {
  status: string;
  requiredGlibcVersion: string | null;
  profiles?: readonly BundledUpgradeProfile[];
}

type ProfileComponent = BundledUpgradeProfile["components"][number];

/** One library's result on one platform. */
export interface ViewComponent extends ProfileComponent {
  /**
   * The backend sent several rows that text cannot join, so what they do not
   * confirm is unknown. Their cleared counts can overlap.
   */
  ambiguous?: boolean;
}

/** One suggested upgrade as compared on one platform. */
export type ProfileView<C> = Omit<
  C,
  "status" | "requiredGlibcVersion" | "coverageGaps" | "components"
> &
  Omit<BundledUpgradeProfile, "profile" | "components"> & {
    components: ViewComponent[];
  };

/** One affected platform with every suggested upgrade's result on it. */
export interface UpgradePlatform<G, C> {
  profile: string;
  /** The affected groups of the wheel installed on this platform. */
  groups: G[];
  candidates: ProfileView<C>[];
}

/**
 * A platform an upgrade has no profile for. It replaces every field of the
 * candidate that describes the comparison on another platform.
 */
const NOT_COMPARED: Omit<BundledUpgradeProfile, "profile"> = {
  status: "UNVERIFIED",
  requiredGlibcVersion: null,
  requiredMuslVersion: null,
  platform: null,
  artifactPath: null,
  artifactDigest: null,
  coverageGaps: [],
  componentCoverage: [],
  components: [],
};

/**
 * One row per library. The backend can send one row for the installed version
 * and others for copies only the upgrade ships; what those copies have is then
 * added to the installed version's result. Rows of several installed versions
 * give no result for the library as a whole: each counts the advisories its
 * own version cleared, and one advisory can be in both.
 */
function joinComponentRows(rows: readonly ProfileComponent[]): ViewComponent[] {
  return [...groupBy(rows, (row) => row.component).values()].flatMap((own) => {
    const [first] = own;
    if (!first || own.length === 1) return own;
    const union = (list: (row: ProfileComponent) => readonly string[]) => [
      ...new Set(own.flatMap(list)),
    ];
    const installed = own.filter((row) => row.installedVersions.length);
    const [base] = installed;
    const joined = {
      ...first,
      installedVersions: union((row) => row.installedVersions),
      candidateVersions: union((row) => row.candidateVersions),
    };
    if (!base || installed.length > 1)
      return {
        ...joined,
        ambiguous: true,
        clearedAdvisoryCount: 0,
        remainingAdvisoryIds: union((row) => row.remainingAdvisoryIds),
        unresolvedAdvisoryIds: union((row) => row.unresolvedAdvisoryIds),
        introducedAdvisoryIds: union((row) => row.introducedAdvisoryIds),
        unresolvedCandidateAdvisoryIds: union(
          (row) => row.unresolvedCandidateAdvisoryIds,
        ),
      };
    const copies = own.filter((row) => row !== base);
    return {
      ...joined,
      clearedAdvisoryCount: base.clearedAdvisoryCount,
      remainingAdvisoryIds: base.remainingAdvisoryIds,
      unresolvedAdvisoryIds: base.unresolvedAdvisoryIds,
      // A copy has no installed advisories; one it shares with the installed
      // version keeps that from being cleared, as any introduced one does.
      introducedAdvisoryIds: [
        ...new Set([
          ...base.introducedAdvisoryIds,
          ...copies.flatMap((row) => [
            ...row.introducedAdvisoryIds,
            ...row.remainingAdvisoryIds,
          ]),
        ]),
      ],
      unresolvedCandidateAdvisoryIds: [
        ...new Set([
          ...base.unresolvedCandidateAdvisoryIds,
          ...copies.flatMap((row) => [
            ...row.unresolvedCandidateAdvisoryIds,
            ...row.unresolvedAdvisoryIds,
          ]),
        ]),
      ],
    };
  });
}

/**
 * The affected platforms in the backend's order; none when the report has no
 * comparison per platform. A platform that an upgrade's comparison leaves out
 * is unverified for it.
 */
export function upgradePlatforms<
  G extends {
    platform: string;
    replacementCheck?: {
      verifiedProfiles: string[];
      unverifiedProfiles: string[];
    };
  },
  C extends ProfileCandidate,
>(groups: readonly G[], candidates: readonly C[]): UpgradePlatform<G, C>[] {
  const names = new Set(
    candidates.flatMap(({ profiles = [] }) => profiles.map((p) => p.profile)),
  );
  return [...names].flatMap((profile) => {
    const own = groups.filter(
      ({ replacementCheck: check }) =>
        !check ||
        check.verifiedProfiles.includes(profile) ||
        check.unverifiedProfiles.includes(profile),
    );
    if (!own.length) return [];
    return {
      profile,
      groups: own,
      candidates: candidates.map((candidate) => {
        const view = {
          ...candidate,
          ...NOT_COMPARED,
          ...candidate.profiles?.find((p) => p.profile === profile),
        };
        return { ...view, components: joinComponentRows(view.components) };
      }),
    };
  });
}

/**
 * Names platforms by the tags of their installed wheels, as component rows
 * do. One wheel can cover several platforms; when another part of the text is
 * about the same wheel, the profile tells them apart.
 */
export function upgradePlatformNames(
  own: readonly UpgradePlatform<{ platform: string }, unknown>[],
  all: readonly UpgradePlatform<{ platform: string }, unknown>[],
): string {
  const others = new Set(
    all
      .filter((platform) => !own.includes(platform))
      .flatMap(({ groups }) => groups.map((group) => group.platform)),
  );
  const names = own.flatMap(({ profile, groups }) =>
    groups.some((group) => others.has(group.platform))
      ? bundledPlatform(profile)
      : groups.map((group) => bundledPlatform(group.platform)),
  );
  return [...new Set(names)].join(", ");
}

/** The backend's code for a libc floor, which text states with the upgrade. */
const PLATFORM_FLOOR = "upgrade_platform_floor_required";

/**
 * The checks that kept a platform from a result, leaving out those of single
 * advisories. Checks of the comparison as a whole come first.
 */
function platformBlockers(
  view: Pick<BundledUpgradeProfile, "coverageGaps">,
): BundledUpgradeProfile["coverageGaps"] {
  const gaps = view.coverageGaps.filter(
    (gap) => !gap.advisoryId && gap.reason !== PLATFORM_FLOOR,
  );
  return [
    ...gaps.filter((gap) => !gap.component),
    ...gaps.filter((gap) => gap.component),
  ];
}

/**
 * The backend's one reason why a platform has no result, for the opening;
 * empty where the view does not select it. The only place that decides where
 * this reason comes from.
 */
export function platformReason(
  view: Pick<BundledUpgradeProfile, "coverageGaps">,
): string {
  return platformBlockers(view)[0]?.message ?? "";
}

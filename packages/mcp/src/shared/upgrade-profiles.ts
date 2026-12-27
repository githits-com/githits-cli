import type { BundledUpgradeProfile } from "@githits/core-internal";
import { bundledPlatform } from "./platform-rows.js";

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

/** One suggested upgrade as compared on one platform. */
export type ProfileView<C> = Omit<
  C,
  "status" | "requiredGlibcVersion" | "coverageGaps" | "components"
> &
  Omit<BundledUpgradeProfile, "profile">;

/** One affected platform with every suggested upgrade's result on it. */
export interface UpgradePlatform<G, C> {
  profile: string;
  /** The affected groups of the wheel installed on this platform. */
  groups: G[];
  candidates: ProfileView<C>[];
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
      candidates: candidates.map((candidate) => ({
        ...candidate,
        ...(candidate.profiles?.find((p) => p.profile === profile) ?? {
          status: "UNVERIFIED",
          requiredGlibcVersion: null,
          requiredMuslVersion: null,
          coverageGaps: [],
          components: [],
        }),
      })),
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
 * advisories. Checks of the comparison as a whole come first. None in compact
 * text, which does not select them.
 */
export function platformBlockers(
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

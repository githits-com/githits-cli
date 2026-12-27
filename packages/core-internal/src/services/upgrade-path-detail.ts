import { z } from "zod";

/** The versions of `upgradePaths`, in the same order, with their evidence. */
export const UPGRADE_PATH_DETAILS =
  "upgradePathDetails { version direction prerelease publication sourceNamedVersion }";

/** What the backend knows about one version of `upgradePaths`. */
export interface UpgradePathDetail {
  version: string;
  /** `UPGRADE` or `DOWNGRADE`, by the registry's version ordering. */
  direction: string;
  /** Null when the backend cannot classify the version. */
  prerelease: boolean | null;
  /** `PUBLISHED`, or `NOT_CHECKED` when the registry check did not finish. */
  publication: string;
  /**
   * The version the source advisory names, when this one is a different build
   * of that release; null otherwise.
   */
  sourceNamedVersion: string | null;
}

export const upgradePathDetailsSchema: z.ZodType<UpgradePathDetail[]> = z.array(
  z.object({
    version: z.string(),
    direction: z.string(),
    prerelease: z.boolean().nullable(),
    publication: z.string(),
    sourceNamedVersion: z.string().nullable(),
  }),
);

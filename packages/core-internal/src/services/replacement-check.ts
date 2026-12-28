import { z } from "zod";

/**
 * Replacement proof for the exact wheel of a bundled advisory group. PyPI
 * only. `verifiedProfiles` and `unverifiedProfiles` together name every
 * platform profile the wheel covers.
 */
export interface BundledReplacementCheck {
  /** Versions verified for `verifiedProfiles`, package check included. */
  verifiedVersions: string[];
  verifiedProfiles: string[];
  unverifiedProfiles: string[];
  /** Why proof is missing for `unverifiedProfiles`; null when none is. */
  message: string | null;
}

export const replacementCheckSchema: z.ZodType<
  BundledReplacementCheck | undefined
> = z
  .object({
    verifiedVersions: z.array(z.string()),
    verifiedProfiles: z.array(z.string()),
    unverifiedProfiles: z.array(z.string()),
    message: z.string().nullable(),
  })
  .nullish()
  .transform((value) => value ?? undefined);

/** Selected by text, which scopes the upgrade comparison to its wheel. */
export const REPLACEMENT_CHECK_SELECTION =
  "replacementCheck { verifiedVersions verifiedProfiles unverifiedProfiles message }";

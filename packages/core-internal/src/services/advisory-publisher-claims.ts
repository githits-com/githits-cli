import { z } from "zod";
import {
  type AdvisoryVersionRule,
  advisoryVersionRulesSchema,
} from "./advisory-result.js";

/** A package-scoped original statement; no client-side version assessment. */
export interface PublisherClaimAffected {
  provider: string | null;
  packageName: string | null;
  product: string | null;
  defaultStatus: string | null;
  versionRules: AdvisoryVersionRule[];
}
export interface PublisherClaims {
  entries: Array<{
    originalId: string;
    sourcePublisher: string;
    url: string;
    affected: PublisherClaimAffected | null;
  }>;
  truncated: boolean;
}

export const publisherClaimsSchema: z.ZodType<PublisherClaims> = z.object({
  entries: z.array(
    z.object({
      originalId: z.string(),
      sourcePublisher: z.string(),
      url: z.string(),
      affected: z
        .object({
          provider: z.string().nullable(),
          packageName: z.string().nullable(),
          product: z.string().nullable(),
          defaultStatus: z.string().nullable(),
          versionRules: advisoryVersionRulesSchema,
        })
        .nullable(),
    }),
  ),
  truncated: z.boolean(),
});

/** One exact selection also identifies pre-execution compatibility failures. */
export const PUBLISHER_CLAIMS_FIELDS = `publisherClaims { entries {
  originalId sourcePublisher url affected { provider packageName product defaultStatus
    versionRules { version versionType status lessThan lessThanOrEqual changes { at status } }
  }
} truncated }`;

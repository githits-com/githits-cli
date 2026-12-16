import { z } from "zod";

/** First-page vcpkg evidence. Git status never changes the port assessment. */
export const UPSTREAM_ADVISORIES = `upstreamAdvisories {
  truncated entries {
    osvId ghsaId sourceUrl summary descriptionExcerpt descriptionTruncated
    repositoryUrl commitSha commitStatus complete
    components { name ecosystem vulnerableVersionRange patchedVersions }
  }
}`;

export interface UpstreamAdvisories {
  truncated: boolean;
  entries: {
    osvId: string;
    ghsaId: string;
    sourceUrl: string;
    summary: string;
    descriptionExcerpt: string | null;
    descriptionTruncated: boolean;
    repositoryUrl: string;
    commitSha: string;
    commitStatus: "AFFECTED" | "NON_AFFECTING" | "UNKNOWN";
    complete: boolean;
    components: {
      name: string | null;
      ecosystem: string | null;
      vulnerableVersionRange: string | null;
      patchedVersions: string | null;
    }[];
  }[];
}

export const upstreamAdvisoriesSchema: z.ZodType<UpstreamAdvisories | null> = z
  .object({
    truncated: z.boolean(),
    entries: z.array(
      z.object({
        osvId: z.string(),
        ghsaId: z.string(),
        sourceUrl: z.string(),
        summary: z.string(),
        descriptionExcerpt: z.string().nullable(),
        descriptionTruncated: z.boolean(),
        repositoryUrl: z.string(),
        commitSha: z.string(),
        commitStatus: z.enum(["AFFECTED", "NON_AFFECTING", "UNKNOWN"]),
        complete: z.boolean(),
        components: z.array(
          z.object({
            name: z.string().nullable(),
            ecosystem: z.string().nullable(),
            vulnerableVersionRange: z.string().nullable(),
            patchedVersions: z.string().nullable(),
          }),
        ),
      }),
    ),
  })
  .nullable();

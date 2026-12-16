import { z } from "zod";

/** First-page vcpkg evidence. Git status never changes the port assessment. */
export const UPSTREAM_ADVISORIES = `upstreamAdvisories {
  truncated entries {
    osvId ghsaId sourceUrl summary descriptionExcerpt descriptionTruncated
    repositoryUrl commitSha commitStatus complete
    components { name ecosystem vulnerableVersionRange patchedVersions }
  }
}`;

export const upstreamAdvisoriesSchema = z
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

export type UpstreamAdvisories = z.infer<typeof upstreamAdvisoriesSchema>;

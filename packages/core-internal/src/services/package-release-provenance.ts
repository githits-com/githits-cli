import { z } from "zod";

/** Source identity of the selected release, independent of evidence coverage. */
export type PackageReleaseProvenance =
  | { kind: "REGISTRY"; repoUrl?: null; gitRef?: null; commitSha?: null }
  | {
      kind: "REPOSITORY_TAG";
      repoUrl: string;
      gitRef: string;
      commitSha: string;
    };

export const packageReleaseProvenanceSchema: z.ZodType<PackageReleaseProvenance> =
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("REGISTRY"),
      repoUrl: z.null().optional(),
      gitRef: z.null().optional(),
      commitSha: z.null().optional(),
    }),
    z.object({
      kind: z.literal("REPOSITORY_TAG"),
      repoUrl: z.string().min(1),
      gitRef: z.string().min(1),
      commitSha: z.string().min(1),
    }),
  ]);

export const PACKAGE_RELEASE_PROVENANCE_FIELDS =
  "{ kind repoUrl gitRef commitSha }";

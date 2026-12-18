import { z } from "zod";

/** Source identity of the selected release, independent of evidence coverage. */
export const packageReleaseProvenanceSchema = z.discriminatedUnion("kind", [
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

export type PackageReleaseProvenance = z.infer<
  typeof packageReleaseProvenanceSchema
>;

export const PACKAGE_RELEASE_PROVENANCE_FIELDS =
  "{ kind repoUrl gitRef commitSha }";

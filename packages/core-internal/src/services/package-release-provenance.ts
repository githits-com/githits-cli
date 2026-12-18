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

const registrySchema = z.object({
  kind: z.literal("REGISTRY"),
  repoUrl: z.null().optional(),
  gitRef: z.null().optional(),
  commitSha: z.null().optional(),
});
const repositoryTagSchema = z.object({
  kind: z.literal("REPOSITORY_TAG"),
  repoUrl: z.string().min(1),
  gitRef: z.string().min(1),
  commitSha: z.string().min(1),
});

export const packageReleaseProvenanceSchema: z.ZodType<PackageReleaseProvenance> =
  z.discriminatedUnion("kind", [registrySchema, repositoryTagSchema]);

export const changelogReleaseEvidenceSchema = z.object({
  releaseProvenance: z
    .discriminatedUnion("kind", [
      registrySchema,
      repositoryTagSchema.partial({ repoUrl: true }),
    ])
    .nullish(),
  releaseProvenanceUnavailableReason: z
    .enum(["TAG_UNAVAILABLE", "AMBIGUOUS_TAG"])
    .nullish(),
  projectTagUnavailableReason: z
    .enum(["TAG_UNAVAILABLE", "PUBLICATION_UNVERIFIED", "DIFFERENT_CHECKOUT"])
    .nullish(),
});

type WireChangelogReleaseEvidence = z.infer<
  typeof changelogReleaseEvidenceSchema
>;
export type ChangelogReleaseEvidence = {
  [Field in keyof WireChangelogReleaseEvidence]: NonNullable<
    WireChangelogReleaseEvidence[Field]
  >;
};

export function changelogReleaseEvidenceFields(json: boolean): string {
  return `releaseProvenance { kind gitRef commitSha ${json ? "repoUrl" : ""} }
    releaseProvenanceUnavailableReason projectTagUnavailableReason`;
}

export const PACKAGE_RELEASE_PROVENANCE_FIELDS =
  "{ kind repoUrl gitRef commitSha }";

import { z } from "zod";

const itemSchema = z.object({
  kind: z.string(),
  sourcePublisher: z.string().optional(),
  sourceId: z.string(),
  sourceUrl: z.string().optional(),
  referenceUrl: z.string().optional(),
  referenceRole: z.string(),
  linkedCommitSha: z.string(),
  containedCommitSha: z.string(),
  commitUrl: z.string().optional(),
  backportUrl: z.string().nullish(),
});

const checkSchema = z.object({
  sourcePublisher: z.string().optional(),
  sourceId: z.string().optional(),
  referenceUrl: z.string().nullish(),
  linkedCommitSha: z.string().nullish(),
  code: z.string(),
  retryAt: z.string().nullish(),
});

export const advisoryContainedChangesSchema = z
  .object({
    inspectedCommitSha: z.string().nullish(),
    items: z.array(itemSchema).optional(),
    openChecks: z.array(checkSchema).optional(),
  })
  .nullish();

export type AdvisoryContainedChanges = NonNullable<
  z.infer<typeof advisoryContainedChangesSchema>
>;

/** Select only the fields used by the text or JSON projection. */
export function containedChangesSelection(
  field:
    | "containedChanges"
    | "currentContainedChanges"
    | "targetContainedChanges",
  view: "compact" | "verbose" | "json",
): string {
  const detailed = view !== "compact";
  return `${field} {
    ${view === "json" ? "inspectedCommitSha" : ""}
    items {
      kind sourceId referenceRole linkedCommitSha containedCommitSha
      ${detailed ? "sourceUrl referenceUrl commitUrl backportUrl" : ""}
      ${view === "json" ? "sourcePublisher" : ""}
    }
    openChecks {
      code retryAt
      ${view === "json" ? "sourcePublisher sourceId referenceUrl linkedCommitSha" : ""}
    }
  }`;
}

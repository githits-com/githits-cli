import { z } from "zod";
import type { PackageIntelligenceGraphQLResponseError } from "./package-intelligence-service.js";

interface ContainedChangeItem {
  kind: string;
  sourcePublisher?: string;
  sourceId: string;
  sourceUrl?: string;
  referenceUrl?: string;
  referenceRole: string;
  linkedCommitSha: string;
  containedCommitSha: string;
  commitUrl?: string;
  backportUrl?: string | null;
}

interface ContainedChangeCheck {
  sourcePublisher?: string;
  sourceId?: string;
  referenceUrl?: string | null;
  linkedCommitSha?: string | null;
  code: string;
  retryAt?: string | null;
}

/** A finding's release-bound observations in the requested projection. */
export interface AdvisoryContainedChanges {
  inspectedCommitSha?: string | null;
  items?: ContainedChangeItem[];
  openChecks?: ContainedChangeCheck[];
}

const itemSchema: z.ZodType<ContainedChangeItem> = z.object({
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

const checkSchema: z.ZodType<ContainedChangeCheck> = z.object({
  sourcePublisher: z.string().optional(),
  sourceId: z.string().optional(),
  referenceUrl: z.string().nullish(),
  linkedCommitSha: z.string().nullish(),
  code: z.string(),
  retryAt: z.string().nullish(),
});

export const advisoryContainedChangesSchema: z.ZodType<
  AdvisoryContainedChanges | null | undefined
> = z
  .object({
    inspectedCommitSha: z.string().nullish(),
    items: z.array(itemSchema).optional(),
    openChecks: z.array(checkSchema).optional(),
  })
  .nullish();

/**
 * Select only the fields used by the text or JSON projection. Text names the
 * inspected commit; compact text omits open checks, which only verbose shows.
 */
export function containedChangesSelection(
  field:
    | "containedChanges"
    | "currentContainedChanges"
    | "targetContainedChanges",
  view: "compact" | "verbose" | "compact-json" | "json",
): string {
  const detailed = view === "verbose" || view === "json";
  const links = detailed || view === "compact-json";
  return `${field} {
    ${view !== "compact-json" ? "inspectedCommitSha" : ""}
    items {
      kind sourceId referenceRole linkedCommitSha containedCommitSha
      ${links ? "commitUrl backportUrl" : ""}
      ${detailed ? "sourceUrl referenceUrl" : ""}
      ${view === "json" ? "sourcePublisher" : ""}
    }
    ${
      view === "compact"
        ? ""
        : `openChecks {
      code retryAt
      ${view !== "verbose" ? "sourceId" : ""}
      ${detailed ? "referenceUrl" : ""}
      ${view === "json" ? "sourcePublisher linkedCommitSha" : ""}
    }`
    }
  }`;
}

/** An operational read failure on a nullable observation leaves its finding intact. */
export function isUnavailableContainedChange(
  error: PackageIntelligenceGraphQLResponseError,
  root: string,
  data: unknown,
): boolean {
  const { path, extensions } = error;
  if (
    extensions?.code !== "UPSTREAM_ERROR" ||
    extensions.retryable !== true ||
    path?.[0] !== root ||
    ![
      "containedChanges",
      "currentContainedChanges",
      "targetContainedChanges",
    ].includes(String(path.at(-1)))
  )
    return false;
  for (const key of path.slice(1)) {
    if (data === null || typeof data !== "object" || !Object.hasOwn(data, key))
      return false;
    data = Reflect.get(data, key);
  }
  return data === null;
}

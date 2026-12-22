import { z } from "zod";
import {
  type PkgseerErrorDetails,
  parsePkgseerErrorDetails,
} from "../shared/pkgseer-error-details.js";

/**
 * One source's statement about the inspected package version. Fields absent
 * from the selected projection are undefined; the backend sends null for
 * facts that do not apply.
 */
export interface VulnerabilityClaim {
  id?: string;
  sourcePublisher: string;
  sourceId: string;
  sourceUrl?: string;
  /** PUBLISHED by the source or DERIVED by a converter. */
  origin: string;
  kind: string;
  versionRange?: string | null;
  commitSha?: string | null;
  commitUrl?: string | null;
  /** What this claim alone says about the inspected package version. */
  implies: string;
  fixCheck?: string | null;
  containedInSource?: boolean | null;
  containedCommitSha?: string | null;
  containedCommitUrl?: string | null;
  backportUrl?: string | null;
}

export interface VulnerabilityConflict {
  kind?: string;
  /** The disagreeing claims in full. */
  claims: VulnerabilityClaim[];
  /** Claim in `claims` that decided the result; null when unresolved. */
  decidedByClaimId?: string | null;
  reason: string;
}

export interface VulnerabilityAnalysisCheck {
  code: string;
  retryAt?: string | null;
  sourceId?: string | null;
  sourcePublisher?: string | null;
  referenceUrl?: string | null;
  linkedCommitSha?: string | null;
}

/**
 * The backend's conclusion for one finding on an inspected package version,
 * with the claims and conflicts behind it. Clients render it; they do not
 * re-judge the evidence.
 */
export interface VulnerabilityFindingAnalysis {
  packageVersion?: string | null;
  sourceCommitSha?: string | null;
  sourceCommitUrl?: string | null;
  /** AFFECTED, NOT_AFFECTED or UNRESOLVED. */
  conclusion: string;
  reasonCode: string;
  /** Backend-authored sentences: what was concluded and why. */
  reason: string;
  claims?: VulnerabilityClaim[];
  /** Empty when the sources agree. */
  conflicts: VulnerabilityConflict[];
  openChecks: VulnerabilityAnalysisCheck[];
}

const text = z.string().nullish();

const claimSchema: z.ZodType<VulnerabilityClaim> = z.object({
  id: z.string().optional(),
  sourcePublisher: z.string(),
  sourceId: z.string(),
  sourceUrl: z.string().optional(),
  origin: z.string(),
  kind: z.string(),
  versionRange: text,
  commitSha: text,
  commitUrl: text,
  implies: z.string(),
  fixCheck: text,
  containedInSource: z.boolean().nullish(),
  containedCommitSha: text,
  containedCommitUrl: text,
  backportUrl: text,
});

export const findingAnalysisSchema: z.ZodType<
  VulnerabilityFindingAnalysis | null | undefined
> = z
  .object({
    packageVersion: text,
    sourceCommitSha: text,
    sourceCommitUrl: text,
    conclusion: z.string(),
    reasonCode: z.string(),
    reason: z.string(),
    claims: z.array(claimSchema).optional(),
    conflicts: z.array(
      z.object({
        kind: z.string().optional(),
        claims: z.array(claimSchema),
        decidedByClaimId: text,
        reason: z.string(),
      }),
    ),
    openChecks: z.array(
      z.object({
        code: z.string(),
        retryAt: text,
        sourceId: text,
        sourcePublisher: text,
        referenceUrl: text,
        linkedCommitSha: text,
      }),
    ),
  })
  .nullish();

const CLAIM_FIELDS =
  "id sourcePublisher sourceId sourceUrl origin kind versionRange commitSha commitUrl implies fixCheck containedInSource containedCommitSha containedCommitUrl backportUrl";

const CHECK_FIELDS =
  "code retryAt sourceId sourcePublisher referenceUrl linkedCommitSha";

/**
 * Select only what each projection renders. Compact text names each
 * conflicting source and what it says; verbose text adds claim links and
 * every open check. Compact JSON keeps the conclusion, conflicts and checks
 * without the per-finding claim list, which full JSON preserves.
 */
export function findingAnalysisSelection(
  view: "compact" | "verbose" | "compact-json" | "json",
): string {
  switch (view) {
    case "json":
      return `analysis { packageVersion sourceCommitSha sourceCommitUrl conclusion reasonCode reason
      claims { ${CLAIM_FIELDS} }
      conflicts { kind decidedByClaimId reason claims { ${CLAIM_FIELDS} } }
      openChecks { ${CHECK_FIELDS} } }`;
    case "compact-json":
      return `analysis { conclusion reasonCode reason
      conflicts { kind decidedByClaimId reason claims { ${CLAIM_FIELDS} } }
      openChecks { ${CHECK_FIELDS} } }`;
    case "verbose":
      return `analysis { packageVersion sourceCommitSha conclusion reasonCode reason
      conflicts { decidedByClaimId reason claims { ${CLAIM_FIELDS} } }
      openChecks { code retryAt sourceId referenceUrl linkedCommitSha } }`;
    case "compact":
      return `analysis { packageVersion sourceCommitSha conclusion reasonCode reason
      conflicts { decidedByClaimId reason claims { id sourcePublisher sourceId origin kind versionRange commitSha implies fixCheck containedInSource containedCommitSha } }
      openChecks { code retryAt } }`;
  }
}

/**
 * The backend could not read a finding's analysis. The field is null and a
 * GraphQL error names its exact path; the finding and its assessment stand.
 */
export interface FindingAnalysisError extends PkgseerErrorDetails {
  message: string;
  code?: string;
  retryable?: boolean;
}

/**
 * Accept an error only at an exact selected `analysis` field whose value is
 * null; return its lossless description, or undefined for any other error.
 */
export function analysisFieldError(
  error: {
    path?: Array<string | number>;
    message: string;
    extensions?: Record<string, unknown>;
  },
  findingPath: readonly (string | number)[],
  finding: { analysis?: unknown } | null | undefined,
): FindingAnalysisError | undefined {
  const path = error.path;
  if (
    !finding ||
    finding.analysis !== null ||
    path?.length !== findingPath.length + 1 ||
    path.at(-1) !== "analysis" ||
    findingPath.some((key, i) => path[i] !== key)
  )
    return undefined;
  const { code, retryable } = error.extensions ?? {};
  return {
    message: error.message,
    ...(typeof code === "string" && { code }),
    ...(typeof retryable === "boolean" && { retryable }),
    ...parsePkgseerErrorDetails(error.extensions),
  };
}

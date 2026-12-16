import { z } from "zod";

export type PackageLifecycleKind =
  | "DEPRECATED"
  | "RETIRED"
  | "ABANDONED"
  | "DISCONTINUED"
  | "YANKED"
  | "PARTIALLY_YANKED"
  | "RETRACTED"
  | "UNLISTED"
  | (string & {});
export type PackageLifecycleScope =
  | "PACKAGE"
  | "RELEASE"
  | "FILES"
  | (string & {});
/** A native fact, not a vulnerability or a client-selected upgrade policy. */
export interface PackageLifecycleFinding {
  kind: PackageLifecycleKind;
  scope: PackageLifecycleScope;
  source: string;
  /** Authority release, which may differ from the affected/selected release. */
  sourceVersion?: string | null;
  /** Collection time, not a status-change time or freshness guarantee. */
  observedAt?: string | null;
  reason?: string | null;
  reasonCodes: string[];
  /** Publisher advice, not a resolved upgrade recommendation. */
  replacement?: string | null;
}

export interface PackageLifecycleRetainedWarning {
  classification: "LEGACY_UNCLASSIFIED" | (string & {});
  reason: string;
}

/** Compact text omits per-claim details. Upgrade reviews also request schedule gaps. */
export interface UpstreamSupport {
  product: string;
  line: string;
  version?: string;
  scope?: string;
  status: string;
  endsOn: string | null;
  stale: boolean;
  securityEvidence: {
    source: string;
    observedAt: string;
    endsOn?: string;
    authority?: string;
    method?: string;
  }[];
  statusEvidence?: {
    source: string;
    observedAt: string;
    status?: string;
    authority?: string;
    method?: string;
  }[];
  gaps?: { source: string; reason: string }[];
}

const upstreamSupportSchema: z.ZodType<UpstreamSupport> = z.object({
  product: z.string(),
  line: z.string(),
  version: z.string().optional(),
  scope: z.string().optional(),
  status: z.string(),
  endsOn: z.string().nullable(),
  stale: z.boolean(),
  securityEvidence: z.array(
    z.object({
      source: z.string(),
      observedAt: z.string(),
      endsOn: z.string().optional(),
      authority: z.string().optional(),
      method: z.string().optional(),
    }),
  ),
  statusEvidence: z
    .array(
      z.object({
        source: z.string(),
        observedAt: z.string(),
        status: z.string().optional(),
        authority: z.string().optional(),
        method: z.string().optional(),
      }),
    )
    .optional(),
  gaps: z
    .array(z.object({ source: z.string(), reason: z.string() }))
    .optional(),
});

/** Request evidence for this release only. Compact JSON retains support provenance. */
export function lifecycleSelection(view: "text" | "json" | "verbose"): string {
  return `lifecycle { ${lifecycleFields(view)} }`;
}

export function lifecycleFields(
  view: "text" | "json" | "verbose" | "review",
): string {
  return `
    findings { kind scope reason replacement ${view === "verbose" ? "source reasonCodes sourceVersion observedAt" : ""} }
    retainedWarnings { classification reason }
    contentSafety { filtered }
    ${supportSelection(view)}`;
}

export function supportSelection(
  view: "text" | "json" | "verbose" | "review",
): string {
  const fullSupport = view === "json" || view === "verbose";
  return `upstreamSupport {
      product line status endsOn stale
      statusEvidence { source observedAt ${view === "verbose" ? "status authority method" : view === "json" ? "status" : ""} }
      securityEvidence { source observedAt ${fullSupport ? "endsOn authority method" : ""} }
      ${fullSupport ? "version scope gaps { source reason }" : view === "review" ? "gaps { source reason }" : ""}
    }`;
}

/** Native findings and publisher/source evidence for the selected release. */
export interface PackageLifecycle {
  upstreamSupport?: UpstreamSupport | null;
  findings: PackageLifecycleFinding[];
  retainedWarnings: PackageLifecycleRetainedWarning[];
  contentSafety: { filtered: boolean };
}

/** Validate structure without rejecting future backend categorical values. */
const lifecycleSchema = z.object({
  upstreamSupport: upstreamSupportSchema.nullish(),
  findings: z.array(
    z.object({
      kind: z.string(),
      scope: z.string(),
      source: z.string(),
      sourceVersion: z.string().nullish(),
      observedAt: z.string().nullish(),
      reason: z.string().nullish(),
      reasonCodes: z.array(z.string()),
      replacement: z.string().nullish(),
    }),
  ),
  retainedWarnings: z.array(
    z.object({
      classification: z.string(),
      reason: z.string(),
    }),
  ),
  contentSafety: z.object({ filtered: z.boolean() }),
});

export const packageLifecycleSchema: z.ZodType<PackageLifecycle> =
  lifecycleSchema;

/** Compact vulnerability reports omit native provenance until verbose mode. */
export interface ReportLifecycle extends Omit<PackageLifecycle, "findings"> {
  findings: Array<
    Omit<PackageLifecycleFinding, "source" | "reasonCodes"> & {
      source?: string;
      reasonCodes?: string[];
    }
  >;
}

export const reportLifecycleSchema: z.ZodType<ReportLifecycle> =
  lifecycleSchema.extend({
    findings: z.array(
      lifecycleSchema.shape.findings.element.partial({
        source: true,
        reasonCodes: true,
      }),
    ),
  });

import { z } from "zod";
import type { AdvisoryRange } from "./advisory-lookup-schema.js";

const strings = z.array(z.string());
const nullable = z.string().nullable();
const range = z.object({
  type: z.string(),
  repo: nullable,
  events: z.array(
    z.object({
      introduced: nullable,
      fixed: nullable,
      lastAffected: nullable,
      limit: nullable,
    }),
  ),
});
/** Original publisher rules, shared by publication and package-scoped claims. */
export const advisoryVersionRulesSchema: z.ZodType<AdvisoryVersionRule[]> =
  z.array(
    z.object({
      version: nullable,
      versionType: nullable,
      status: nullable,
      lessThan: nullable,
      lessThanOrEqual: nullable,
      changes: z.array(z.object({ at: nullable, status: nullable })),
    }),
  );
const affected = z.object({
  provider: nullable,
  package: z
    .object({ name: z.string(), ecosystem: z.string(), purl: nullable })
    .nullable(),
  packageName: nullable,
  vendor: nullable,
  product: nullable,
  collectionUrl: nullable,
  repository: nullable,
  defaultStatus: nullable,
  vulnerableVersionRange: nullable,
  patchedVersions: nullable,
  ranges: z.array(range),
  versions: strings,
  versionRules: advisoryVersionRulesSchema,
});
const publication = z.object({
  originalId: z.string(),
  sourcePublisher: z.string(),
  url: z.string(),
  state: z.string(),
  representative: z.boolean(),
});
const detailedPublication = publication.extend({
  severity: z.array(
    z.object({
      type: z.string(),
      score: z.string(),
      source: nullable,
      provider: nullable,
    }),
  ),
  references: z.array(z.object({ type: z.string(), url: nullable })),
  affected: z.array(affected),
  severityTruncated: z.boolean(),
  referencesTruncated: z.boolean(),
  affectedTruncated: z.boolean(),
});
const advisory = z.object({
  id: z.string(),
  aliases: strings,
  aliasesTruncated: z.boolean(),
  summary: nullable,
  details: nullable.optional(),
  detailsTruncated: z.boolean().optional(),
  publishedAt: nullable.optional(),
  modifiedAt: nullable.optional(),
  advisoryPublications: z.object({
    entries: z.array(detailedPublication.partial().extend(publication.shape)),
    truncated: z.boolean(),
  }),
});
const outcome = z.object({
  status: z.string(),
  advisory: advisory.nullable(),
});
export const advisoryResultSchema: z.ZodType<AdvisoryResult> = outcome;
export const detailedAdvisoryResultSchema: z.ZodType<AdvisoryResult> =
  outcome.extend({
    advisory: advisory
      .extend({
        details: nullable,
        detailsTruncated: z.boolean(),
        publishedAt: nullable,
        modifiedAt: nullable,
        advisoryPublications: z.object({
          entries: z.array(detailedPublication),
          truncated: z.boolean(),
        }),
      })
      .nullable(),
  });

/** Source declarations stay attached to their publisher original, without range evaluation. */
export interface AdvisoryResult {
  status: string;
  advisory: {
    id: string;
    aliases: string[];
    aliasesTruncated: boolean;
    summary: string | null;
    details?: string | null;
    detailsTruncated?: boolean;
    publishedAt?: string | null;
    modifiedAt?: string | null;
    advisoryPublications: {
      entries: AdvisoryResultPublication[];
      truncated: boolean;
    };
  } | null;
}
export interface AdvisoryResultPublication {
  originalId: string;
  sourcePublisher: string;
  url: string;
  state: string;
  representative: boolean;
  severity?: Array<{
    type: string;
    score: string;
    source: string | null;
    provider: string | null;
  }>;
  references?: Array<{ type: string; url: string | null }>;
  affected?: AdvisoryReportedAffected[];
  severityTruncated?: boolean;
  referencesTruncated?: boolean;
  affectedTruncated?: boolean;
}
export interface AdvisoryReportedAffected {
  provider: string | null;
  package: { name: string; ecosystem: string; purl: string | null } | null;
  packageName: string | null;
  vendor: string | null;
  product: string | null;
  collectionUrl: string | null;
  repository: string | null;
  defaultStatus: string | null;
  vulnerableVersionRange: string | null;
  patchedVersions: string | null;
  ranges: AdvisoryRange[];
  versions: string[];
  versionRules: AdvisoryVersionRule[];
}
export interface AdvisoryVersionRule {
  version: string | null;
  versionType: string | null;
  status: string | null;
  lessThan: string | null;
  lessThanOrEqual: string | null;
  changes: Array<{ at: string | null; status: string | null }>;
}

/** Canonical metadata is useful in every mode; original publication detail is verbose-only. */
export function advisoryResultFields(detailed: boolean): string {
  return `advisoryResult { status advisory {
    id aliases aliasesTruncated summary
    ${detailed ? "details detailsTruncated publishedAt modifiedAt" : ""}
    advisoryPublications { truncated entries {
      originalId sourcePublisher url state representative
      ${
        detailed
          ? `severityTruncated referencesTruncated affectedTruncated
      severity { type score source provider } references { type url }
      affected { provider package { ecosystem name purl } packageName vendor product
        collectionUrl repository defaultStatus vulnerableVersionRange patchedVersions
        ranges { type repo events { introduced fixed lastAffected limit } } versions
        versionRules { version versionType status lessThan lessThanOrEqual changes { at status } }
      }`
          : ""
      }
    } }
  } }`;
}

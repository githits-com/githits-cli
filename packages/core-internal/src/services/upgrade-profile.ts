import { z } from "zod";
import {
  VULNERABILITY_COMPONENT_COVERAGE_JSON,
  VULNERABILITY_COMPONENT_COVERAGE_VERBOSE,
  type VulnerabilityComponentCoverage,
} from "./vulnerability-coverage-gap.js";

/**
 * How one suggested upgrade compares on one platform profile, such as
 * `linux-arm64`. Its verdict, counts and checks are about that platform's
 * wheels alone. Selected by PyPI text and full JSON. A report stored before
 * the backend compared every platform has no profiles.
 */
export interface BundledUpgradeProfile {
  profile: string;
  status: string;
  requiredGlibcVersion: string | null;
  requiredMuslVersion: string | null;
  /** The upgrade's wheel; its tag can differ from the installed one's. JSON only. */
  platform?: string | null;
  artifactPath?: string | null;
  artifactDigest?: string | null;
  /**
   * `component` is null for a check about the comparison as a whole. Empty in
   * compact text: most entries are about one advisory each, and selecting them
   * multiplies the response.
   */
  coverageGaps: {
    reason: string;
    message: string;
    nextStep: string;
    advisoryId: string | null;
    component: string | null;
    retryAt?: string | null;
    progress?: string | null;
    /** Verbose batches and JSON only. */
    advisoryCount?: number | null;
    componentVersion?: string | null;
    platform?: string | null;
    /** JSON only. */
    check?: string;
    sampleAdvisoryIds?: string[] | null;
    divergedFixBoundary?: { subject: string; fixes: string[] } | null;
  }[];
  /** Verbose batches and JSON only, as `fixesComponent`. */
  componentCoverage?: VulnerabilityComponentCoverage[];
  /**
   * A component can have several rows, for example one for the version it
   * replaces and one for a copy only the upgrade ships.
   */
  components: {
    component: string;
    fixesComponent?: boolean;
    /** JSON only. */
    installedVersions?: string[];
    candidateVersions: string[];
    clearedAdvisoryCount: number;
    remainingAdvisoryIds: string[];
    unresolvedAdvisoryIds: string[];
    introducedAdvisoryIds: string[];
    unresolvedCandidateAdvisoryIds: string[];
  }[];
}

const count = z.number().int().nonnegative();
const nullableString = z.string().nullable();

/** `coverage` decodes component rows as the rest of the report does. */
export function upgradeProfilesSchema(
  coverage: z.ZodType<VulnerabilityComponentCoverage[]>,
): z.ZodType<BundledUpgradeProfile[] | undefined> {
  return z
    .array(
      z.object({
        profile: z.string(),
        platform: nullableString.optional(),
        status: z.string(),
        artifactPath: nullableString.optional(),
        artifactDigest: nullableString.optional(),
        requiredGlibcVersion: nullableString,
        requiredMuslVersion: nullableString,
        coverageGaps: z
          .array(
            z.object({
              reason: z.string(),
              message: z.string(),
              nextStep: z.string(),
              retryAt: nullableString.optional(),
              progress: nullableString.optional(),
              advisoryId: nullableString,
              advisoryCount: count.nullable().optional(),
              sampleAdvisoryIds: z.array(z.string()).nullable().optional(),
              component: nullableString,
              componentVersion: nullableString.optional(),
              platform: nullableString.optional(),
              check: z.string().optional(),
              divergedFixBoundary: z
                .object({ subject: z.string(), fixes: z.array(z.string()) })
                .nullish(),
            }),
          )
          .default([]),
        componentCoverage: coverage.optional(),
        components: z.array(
          z.object({
            component: z.string(),
            fixesComponent: z.boolean().optional(),
            installedVersions: z.array(z.string()).optional(),
            candidateVersions: z.array(z.string()),
            clearedAdvisoryCount: count,
            remainingAdvisoryIds: z.array(z.string()),
            unresolvedAdvisoryIds: z.array(z.string()),
            introducedAdvisoryIds: z.array(z.string()),
            unresolvedCandidateAdvisoryIds: z.array(z.string()),
          }),
        ),
      }),
    )
    .nullish()
    .transform((value) => value ?? undefined);
}

const GAP = "reason message nextStep retryAt progress advisoryId component";
const LOCATED_GAP = `${GAP} advisoryCount componentVersion platform`;
/** What each view selects beside the verdict, the libc floors and the counts. */
const VIEWS: Record<
  "compact" | "verbose" | "verbose-batch" | "json",
  { fields: string; component: string }
> = {
  compact: { fields: "", component: "" },
  verbose: { fields: `coverageGaps { ${GAP} }`, component: "" },
  "verbose-batch": {
    fields: `coverageGaps { ${LOCATED_GAP} } ${VULNERABILITY_COMPONENT_COVERAGE_VERBOSE}`,
    component: " fixesComponent",
  },
  json: {
    fields: `platform artifactPath artifactDigest coverageGaps { check ${LOCATED_GAP} sampleAdvisoryIds divergedFixBoundary { subject fixes } } ${VULNERABILITY_COMPONENT_COVERAGE_JSON}`,
    component: " fixesComponent installedVersions",
  },
};

/**
 * Compact text gives the results and leaves the checks behind them to verbose
 * text. Verbose batches list each upgrade's own checks. JSON selects
 * everything.
 */
export function upgradeProfilesSelection(
  view: "compact" | "verbose" | "verbose-batch" | "json",
): string {
  const { fields, component } = VIEWS[view];
  return `profiles { profile status requiredGlibcVersion requiredMuslVersion${fields && ` ${fields}`} components { component${component} candidateVersions clearedAdvisoryCount remainingAdvisoryIds unresolvedAdvisoryIds introducedAdvisoryIds unresolvedCandidateAdvisoryIds } }`;
}

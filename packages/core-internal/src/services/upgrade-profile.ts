import { z } from "zod";
import {
  VULNERABILITY_COMPONENT_COVERAGE_VERBOSE,
  type VulnerabilityComponentCoverage,
} from "./vulnerability-coverage-gap.js";

/**
 * How one suggested upgrade compares on one platform profile, such as
 * `linux-arm64`. Its verdict, counts and checks are about that platform's
 * wheels alone. Selected by PyPI text; JSON keeps the candidate-level
 * comparison. A report stored before the backend compared every platform has
 * no profiles.
 */
export interface BundledUpgradeProfile {
  profile: string;
  status: string;
  requiredGlibcVersion: string | null;
  requiredMuslVersion: string | null;
  /** `component` is null for a check about the comparison as a whole. */
  coverageGaps: {
    reason: string;
    message: string;
    advisoryId: string | null;
    component: string | null;
    /** Empty in compact text, which selects none of the rest. */
    nextStep: string;
    retryAt?: string | null;
    progress?: string | null;
    /** Verbose batches only, as `componentCoverage` and `fixesComponent`. */
    advisoryCount?: number | null;
    componentVersion?: string | null;
    platform?: string | null;
  }[];
  componentCoverage?: VulnerabilityComponentCoverage[];
  /**
   * A component can have several rows, for example one for the version it
   * replaces and one for a copy only the upgrade ships.
   */
  components: {
    component: string;
    fixesComponent?: boolean;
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
        status: z.string(),
        requiredGlibcVersion: nullableString,
        requiredMuslVersion: nullableString,
        coverageGaps: z.array(
          z.object({
            reason: z.string(),
            message: z.string(),
            advisoryId: nullableString,
            component: nullableString,
            nextStep: z.string().default(""),
            retryAt: nullableString.optional(),
            progress: nullableString.optional(),
            advisoryCount: count.nullable().optional(),
            componentVersion: nullableString.optional(),
            platform: nullableString.optional(),
          }),
        ),
        componentCoverage: coverage.optional(),
        components: z.array(
          z.object({
            component: z.string(),
            fixesComponent: z.boolean().optional(),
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

/**
 * Compact text needs only the reason a platform has no result, verbose text
 * also the next step. Verbose batches list each upgrade's own checks.
 */
export function upgradeProfilesSelection(
  view: "compact" | "verbose" | "verbose-batch",
): string {
  const batch = view === "verbose-batch";
  const gap = `reason message advisoryId component${view === "compact" ? "" : " nextStep retryAt progress"}${batch ? " advisoryCount componentVersion platform" : ""}`;
  return `profiles { profile status requiredGlibcVersion requiredMuslVersion coverageGaps { ${gap} }${batch ? ` ${VULNERABILITY_COMPONENT_COVERAGE_VERBOSE}` : ""} components { component${batch ? " fixesComponent" : ""} candidateVersions clearedAdvisoryCount remainingAdvisoryIds unresolvedAdvisoryIds introducedAdvisoryIds unresolvedCandidateAdvisoryIds } }`;
}

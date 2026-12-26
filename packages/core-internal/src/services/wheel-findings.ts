import { z } from "zod";
import type { PackageSecurityOverview } from "./package-intelligence-service.js";
import {
  VULNERABILITY_COMPONENT_COVERAGE_IDS,
  vulnerabilityComponentCoverageSchema,
} from "./vulnerability-coverage-gap.js";

/**
 * The release's findings over every checked wheel. A package overview counts
 * one reference wheel and serves no IDs, so its text reads these from the
 * vulnerability report. They are only what a count of distinct IDs needs.
 */
export const WHEEL_FINDINGS_QUERY = `query PackageWheelFindings($targets: [PackageVulnerabilityTargetInput!]!) {
  packageVulnerabilitiesBatch(targets: $targets) {
    assessment {
      assessmentStatus assessmentComplete
      findings { osvId aliases assessmentStatus }
      bundledAdvisoryGroups { advisoryIds }
      ${VULNERABILITY_COMPONENT_COVERAGE_IDS}
    }
  }
}`;

export const wheelFindingsSchema = z.object({
  assessmentStatus: z.string(),
  assessmentComplete: z.boolean(),
  findings: z.array(
    z.object({
      osvId: z.string(),
      aliases: z.array(z.string()),
      assessmentStatus: z.string(),
    }),
  ),
  bundledAdvisoryGroups: z.array(
    z.object({ advisoryIds: z.array(z.string()) }),
  ),
  componentCoverage: z.array(vulnerabilityComponentCoverageSchema),
});

/** Count each affected advisory once, for the package and all its wheels. */
export function withWheelFindings(
  security: PackageSecurityOverview,
  report: z.infer<typeof wheelFindingsSchema>,
): PackageSecurityOverview {
  const bundled = new Set(
    report.bundledAdvisoryGroups.flatMap((group) => group.advisoryIds),
  );
  const own = report.findings.filter(
    ({ osvId, aliases, assessmentStatus }) =>
      assessmentStatus === "AFFECTED" &&
      ![osvId, ...aliases].some((id) => bundled.has(id)),
  );
  const count = bundled.size + own.length;
  return {
    ...security,
    vulnerabilityCount: count,
    hasCurrentVulnerabilities: count > 0,
    assessmentStatus: report.assessmentStatus,
    assessmentComplete: report.assessmentComplete,
    componentCoverage: report.componentCoverage,
  };
}

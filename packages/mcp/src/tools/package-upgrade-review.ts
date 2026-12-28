import type { PackageIntelligenceService } from "@githits/core-internal";
import { PKGSEER_REGISTRY_LIST } from "@githits/core-internal";
import { z } from "zod";
import { mapPackageIntelligenceError } from "../shared/package-intelligence-error-map.js";
import {
  buildPackageUpgradeReviewRequest,
  expandUpgradeReviewTarget,
  hasUpgradeReviewRows,
  PACKAGE_UPGRADE_REVIEW_MAX_PACKAGES,
} from "../shared/package-upgrade-review-request.js";
import { renderUpgradeReview } from "../shared/package-upgrade-review-response.js";
import { PKG_UPGRADE_REVIEW_GUARDRAIL } from "./guardrails.js";
import { mcpMappedErrorResult, throwIfCallerCancellation } from "./shared.js";
import {
  OPEN_WORLD_READ_ONLY_TOOL_ANNOTATIONS,
  type ToolDefinition,
  textResult,
  type ZodRawShape,
} from "./types.js";

export interface PackageUpgradeReviewArgs {
  target?: string;
  from?: string;
  to?: string;
  registry?: string;
  package_name?: string;
  current_version?: string;
  target_version?: string;
  packages?: Array<{
    registry: string;
    package_name: string;
    current_version: string;
    target_version: string;
  }>;
  skip_transitive_security?: boolean;
  include_dependency_issues?: boolean;
  min_severity?: string;
  changes?: string;
  verbose?: boolean;
  format?: "text" | "json";
}

const VERSION_FORMS =
  "exact, latest, short such as 5 or 0.9, or a wildcard such as 5.x";

const packageSchema = z.object({
  registry: z
    .string()
    .describe("Registry; see top-level registry for supported values."),
  package_name: z.string().describe("Package name, scoped names ok."),
  current_version: z
    .string()
    .describe(
      "Current version; see top-level current_version for accepted forms.",
    ),
  target_version: z
    .string()
    .describe(
      "Target version; see top-level target_version for accepted forms.",
    ),
});

const schema: ZodRawShape = {
  target: z
    .string()
    .optional()
    .describe(
      "Package such as npm:zod with from and to, or a range such as npm:zod@4.3.6..4.4.3. An alternative to registry/package_name/current_version/target_version.",
    ),
  from: z
    .string()
    .optional()
    .describe(`Current version, with target: ${VERSION_FORMS}.`),
  to: z
    .string()
    .optional()
    .describe(`Target version, with target: ${VERSION_FORMS}.`),
  registry: z
    .string()
    .optional()
    .describe(
      `Package registry for single-package mode. Supported: ${PKGSEER_REGISTRY_LIST}.`,
    ),
  package_name: z
    .string()
    .optional()
    .describe("Package name for single-package mode."),
  current_version: z
    .string()
    .optional()
    .describe(
      `Currently used version for single-package mode: ${VERSION_FORMS}.`,
    ),
  target_version: z
    .string()
    .optional()
    .describe(`Target version for single-package mode: ${VERSION_FORMS}.`),
  packages: z
    .array(packageSchema)
    .optional()
    .describe(
      `Batch mode with at most ${PACKAGE_UPGRADE_REVIEW_MAX_PACKAGES} upgrades after blank rows are removed. Mutually exclusive with single-package fields.`,
    ),
  skip_transitive_security: z
    .boolean()
    .optional()
    .describe(
      "When true, skip current-vs-target transitive vulnerability summary diffs. Defaults false, so transitive security evidence is included unless explicitly skipped.",
    ),
  include_dependency_issues: z
    .boolean()
    .optional()
    .describe(
      "When true, diff current vs target transitive deprecated/outdated/duplicate/conflict summaries. Defaults false.",
    ),
  min_severity: z
    .string()
    .optional()
    .describe(
      "Minimum severity for direct and dependency findings. Use medium, high, or critical. Set low or omit the filter to include unrated findings.",
    ),
  changes: z
    .string()
    .optional()
    .describe(
      "Filter statement previews and detailed quotes: actionable (MUST_ACT), important (MUST_ACT + SHOULD_KNOW), or all parsed units, including no-impact and unclassified. Omit or pass blank to use focused (MUST_ACT + SHOULD_KNOW + too-long-to-classify and unclassified statements). Whole-range counters and batch ranking do not change.",
    ),
  verbose: z
    .boolean()
    .optional()
    .describe(
      "Omit for comparisons. Single reviews preview two prioritized changes and batches show counts. Set true only for full reports, which can be very large.",
    ),
  format: z
    .enum(["text", "json"])
    .default("text")
    .describe(
      "Omit for text. Use json only when code consumes raw fields or text lacks a required field. JSON defaults to a summary. Set verbose=true for full JSON with statement sources and classifier provenance.",
    ),
};

const DESCRIPTION =
  "Compare package releases for advisories, breaking changes and upstream support. " +
  "Start with one summary call. Compare current and target releases for direct exposure, action counts and evidence gaps without verbose. Text warns on ended support. Summary JSON also includes ordinary support schedules when available. " +
  "Review vulnerabilities, deprecation, peer requirements, dependency changes and optional transitive evidence. " +
  "Reports facts only: changelog statements in source order with nearby URLs and coverage, not package-level risk or an accept decision. Use this instead of inferring acceptability from semver, including patch bumps; start assessments here and add pkg_changelog or code_diff only for missing details. If GitHits hasn't finished checking the notes or commits, keep any returned unclassified statements and retry pkg_changelog with the exact target. Keep commit-based analysis and its availability distinct from publisher notes. Only expand individual pairs with verbose=true when you need all matching quotes or detailed findings. Single mode: target with from/to (as in code_diff), a target range (as in pkg_changelog), or registry/package_name/current_version/target_version; batch: packages[] (at most " +
  PACKAGE_UPGRADE_REVIEW_MAX_PACKAGES +
  "). Versions can be exact, latest, short (5 or 0.9) or wildcards (5.x), not semver ranges. Reports name the release each one resolved to." +
  `\n\n${PKG_UPGRADE_REVIEW_GUARDRAIL}`;

export function createPackageUpgradeReviewTool(
  service: PackageIntelligenceService,
): ToolDefinition<PackageUpgradeReviewArgs, typeof schema> {
  return {
    name: "pkg_upgrade_review",
    description: DESCRIPTION,
    schema,
    annotations: OPEN_WORLD_READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args, context) => {
      try {
        const targeted = expandUpgradeReviewTarget({
          target: args.target,
          from: args.from,
          to: args.to,
          registry: args.registry,
          packageName: args.package_name,
          currentVersion: args.current_version,
          targetVersion: args.target_version,
          hasPackages: hasUpgradeReviewRows(args.packages),
        });
        const request = buildPackageUpgradeReviewRequest(
          {
            ...(targeted ?? {
              registry: args.registry,
              packageName: args.package_name,
              currentVersion: args.current_version,
              targetVersion: args.target_version,
            }),
            packages: args.packages?.map((pkg) => ({
              registry: pkg.registry,
              packageName: pkg.package_name,
              currentVersion: pkg.current_version,
              targetVersion: pkg.target_version,
            })),
            includeTransitiveSecurity: args.skip_transitive_security !== true,
            includeDependencyIssues: args.include_dependency_issues,
            minSeverity: args.min_severity,
            changes: args.changes,
            format: args.format,
            verbose: args.verbose === true,
          },
          targeted ? { current: "from", target: "to" } : undefined,
        );
        return textResult(
          await renderUpgradeReview(
            service,
            request,
            { json: args.format === "json", surface: "mcp" },
            context?.signal,
          ),
        );
      } catch (error) {
        throwIfCallerCancellation(error, context?.signal);
        const mapped = mapPackageIntelligenceError(error);
        return mcpMappedErrorResult(mapped, context, args.format, {
          recovery: { syntax: "mcp", tool: "pkg_upgrade_review", args },
        });
      }
    },
  };
}

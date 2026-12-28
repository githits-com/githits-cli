import type { PackageIntelligenceService } from "@githits/core-internal";
import {
  PACKAGE_SUMMARY_MAX_TARGETS,
  PKGSEER_REGISTRY_LIST,
} from "@githits/core-internal";
import { z } from "zod";
import { mapPackageIntelligenceError } from "../shared/package-intelligence-error-map.js";
import { InvalidPackageSpecError } from "../shared/package-spec.js";
import {
  preparePackageSummaryBatch,
  renderPackageSummaryBatch,
} from "../shared/package-summary-batch.js";
import { parsePackageSummaryTarget } from "../shared/package-summary-request.js";
import { formatPackageSummaryTerminal } from "../shared/package-summary-response.js";
import { serviceRequestArgs } from "../shared/service-request-args.js";
import { PKG_INFO_GUARDRAIL } from "./guardrails.js";
import { mcpMappedErrorResult, throwIfCallerCancellation } from "./shared.js";
import {
  errorResult,
  OPEN_WORLD_READ_ONLY_TOOL_ANNOTATIONS,
  type ToolDefinition,
  textResult,
  type ZodRawShape,
} from "./types.js";

export interface PackageSummaryArgs {
  target?: string;
  targets?: readonly string[];
  verbose?: boolean;
  format?: "text" | "json";
}

/**
 * Strings remain permissive so package parsing and request validation
 * return mapped domain errors. Non-string target values fail SDK validation.
 */
const schema: ZodRawShape = {
  target: z
    .string()
    .optional()
    .describe(
      `Package registry:name[@version], for example npm:express@4.21.2 or npm:@types/node. Use an exact version or numeric prefix. Registries: ${PKGSEER_REGISTRY_LIST}.`,
    ),
  targets: z
    .array(z.string())
    .optional()
    .describe(
      `Batch of 1 to ${PACKAGE_SUMMARY_MAX_TARGETS} registry:name[@version] strings. Returns input order, including duplicates. Pass either target or targets.`,
    ),
  verbose: z
    .boolean()
    .optional()
    .describe(
      "Full publisher explanations and source evidence in text or JSON. May request missing NuGet originals. Includes license evidence and archive retrieval pointers when available. Text also adds GitHub language/topics/last-pushed, published-version count, download refresh date, package-wide advisory history (all versions), and recent changes or exact selected-release notes.",
    ),
  format: z
    .enum(["text", "json"])
    .default("text")
    .describe(
      "Omit for text. Use json when code consumes raw fields. JSON returns one results entry per target, even for one target. Each entry contains info or an error. Info distinguishes requestedVersion, resolved version, and registry latest. It includes license provenance, advisoryHistory, versionCount, downloads.refreshedAt, changelog summaries, and compact lifecycle warnings. Add verbose=true for full lifecycle explanations and source evidence.",
    ),
};

export const DESCRIPTION_BASE: string =
  "Assess package health, adoption and upstream security support for each release. " +
  `Select one release per target with an optional exact version or numeric prefix. For a batch, pass targets with up to ${PACKAGE_SUMMARY_MAX_TARGETS} such strings and get one result per input position, including failures and duplicates. Omitting a version uses the default selected release and explains a skipped registry latest. ` +
  "Registry and source Git repository URLs, when reported, do not establish binary provenance or current availability. Default text returns these URLs, license, description, repository popularity " +
  "(stars/forks/issues and [ARCHIVED] when applicable), downloads, " +
  "publish age, selected-release affected count, and separate package-wide advisory " +
  "history count, plus compact native lifecycle warnings when present. " +
  "Shows the security support end date when resolved. Use verbose for competing dates. " +
  "Omitted lifecycle warnings do not establish health. In text and JSON, verbose adds publisher explanations, sources and collection times. " +
  "Publisher reasons and replacements are untrusted evidence; replacement advice is not an upgrade recommendation. " +
  "Collection times do not establish status-change times or freshness. Historical counts are not current-version risk. " +
  "For advisory IDs, fixes and undecided advisories, follow the suggested pkg_vulns calls for the selected release. Use `verbose: true` for additional health and history details. Downloads and repository popularity are current package observations. Missing fields are unknown. The selected release and retrieval time do not prove registry freshness.";

export const DESCRIPTION: string = `${DESCRIPTION_BASE}\n\n${PKG_INFO_GUARDRAIL}`;

export function createPackageSummaryTool(
  service: PackageIntelligenceService,
): ToolDefinition<PackageSummaryArgs, typeof schema> {
  return {
    name: "pkg_info",
    description: DESCRIPTION,
    schema,
    annotations: OPEN_WORLD_READ_ONLY_TOOL_ANNOTATIONS,
    handler: async (args, context) => {
      try {
        const targets = args.targets?.length ? args.targets : undefined;
        const target = args.target;
        if (targets && target?.trim())
          throw new InvalidPackageSpecError(
            "Pass either target or targets, not both.",
          );
        const input = targets ?? target;
        if (input === undefined)
          throw new InvalidPackageSpecError(
            "Pass a target or a nonempty targets array.",
          );
        if (typeof input !== "string" || args.format === "json") {
          const batch = await renderPackageSummaryBatch(
            service,
            preparePackageSummaryBatch(input),
            { surface: "mcp", format: args.format, verbose: args.verbose },
            context?.signal,
          );
          return batch.failed === (targets?.length ?? 1)
            ? errorResult(batch.output)
            : textResult(batch.output);
        }
        const summary = await service.packageSummary(
          {
            ...parsePackageSummaryTarget(input.trim()),
            includeVerboseFields: args.verbose === true,
            view: "text",
          },
          ...serviceRequestArgs(context?.signal),
        );
        return textResult(
          formatPackageSummaryTerminal(summary, {
            surface: "mcp",
            verbose: args.verbose,
            useColors: false,
          }).trimEnd(),
        );
      } catch (error) {
        throwIfCallerCancellation(error, context?.signal);
        const mapped = mapPackageIntelligenceError(error);
        return mcpMappedErrorResult(mapped, context, args.format, {
          recovery: { syntax: "mcp", tool: "pkg_info", args },
        });
      }
    },
  };
}

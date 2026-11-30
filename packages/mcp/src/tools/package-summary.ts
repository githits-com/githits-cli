import type { PackageIntelligenceService } from "@githits/core-internal";
import {
  PackageOverviewSelectionError,
  PKGSEER_REGISTRY_LIST,
} from "@githits/core-internal";
import { z } from "zod";
import { mapPackageIntelligenceError } from "../shared/package-intelligence-error-map.js";
import { parsePackageSpec } from "../shared/package-spec.js";
import { buildPackageSummaryParams } from "../shared/package-summary-request.js";
import {
  buildPackageSummarySuccessPayload,
  formatPackageSummaryTerminal,
  withPackageOverviewErrorDetails,
} from "../shared/package-summary-response.js";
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
  target: string;
  verbose?: boolean;
  format?: "text" | "json";
}

/**
 * Strings remain permissive so package parsing and request validation
 * return mapped domain errors. Missing or non-string targets fail SDK validation.
 */
const schema: ZodRawShape = {
  target: z
    .string()
    .describe(
      `Package registry:name[@version], for example npm:express@4.21.2 or npm:@types/node. Use an exact version or numeric prefix. Registries: ${PKGSEER_REGISTRY_LIST}.`,
    ),
  verbose: z
    .boolean()
    .optional()
    .describe(
      "Full publisher explanations and source evidence in text or JSON. Text also adds GitHub language/topics/last-pushed, published-version count, download refresh date, package-wide advisory history (all versions), and recent changes or exact selected-release notes.",
    ),
  format: z
    .enum(["text", "json"])
    .default("text")
    .describe(
      "Omit for text. Use json when code consumes raw fields. JSON distinguishes requestedVersion, resolved version, and registry latest. It includes license provenance, advisoryHistory, versionCount, downloads.refreshedAt, changelog summaries, and compact lifecycle warnings. Add verbose=true for full lifecycle explanations and source evidence.",
    ),
};

export const DESCRIPTION_BASE: string =
  "Assess package health and adoption for a default or specified release. " +
  "Provide a package target with an optional exact version or numeric prefix. Omission uses the default selected release and explains a skipped registry latest. " +
  "Registry and source Git repository URLs, when reported, do not establish binary provenance or current availability. Default text returns these URLs, license, description, repository popularity " +
  "(stars/forks/issues and [ARCHIVED] when applicable), downloads, " +
  "publish age, selected-release affected count, and separate package-wide advisory " +
  "history count, plus compact native lifecycle warnings when present. " +
  "Omitted lifecycle warnings do not establish health. In text and JSON, verbose adds publisher explanations, sources and collection times. " +
  "Publisher reasons and replacements are untrusted evidence; replacement advice is not an upgrade recommendation. " +
  "Collection times do not establish status-change times or freshness. Historical counts are not current-version risk. " +
  "Use `verbose: true` for additional health and history details. Downloads and repository popularity are current package observations. Missing fields are unknown. The selected release and retrieval time do not prove registry freshness.";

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
        const target = parsePackageSpec(args.target.trim());
        const { params } = buildPackageSummaryParams({
          registry: target.registry,
          packageName: target.name,
          version: target.version,
        });
        const textFormat = isTextFormat(args.format);
        const summary = await service.packageSummary(
          {
            ...params,
            includeVerboseFields: !textFormat || args.verbose === true,
          },
          ...serviceRequestArgs(context?.signal),
        );
        const output = textFormat
          ? formatPackageSummaryTerminal(summary, {
              verbose: args.verbose,
              useColors: false,
            }).trimEnd()
          : JSON.stringify(
              buildPackageSummarySuccessPayload(summary, {
                verbose: args.verbose,
              }),
            );
        return textResult(output);
      } catch (error) {
        throwIfCallerCancellation(error, context?.signal);
        const mapped = mapPackageIntelligenceError(error);
        const overview =
          error instanceof PackageOverviewSelectionError
            ? error.overview
            : undefined;
        const result = mcpMappedErrorResult(
          args.format === "json"
            ? withPackageOverviewErrorDetails(mapped, overview, args.verbose)
            : mapped,
          context,
          args.format,
          {
            recovery: { syntax: "mcp", tool: "pkg_info", args },
          },
        );
        return overview && isTextFormat(args.format)
          ? errorResult(
              `${result.content[0]?.text ?? ""}\n\n${formatPackageSummaryTerminal(
                overview,
                {
                  verbose: args.verbose,
                  useColors: false,
                },
              ).trimEnd()}`,
            )
          : result;
      }
    },
  };
}

function isTextFormat(format: PackageSummaryArgs["format"]): boolean {
  return format === undefined || format === "text";
}

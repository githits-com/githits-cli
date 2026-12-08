import type { PackageIntelligenceService } from "@githits/core-internal";
import { PKGSEER_REGISTRY_LIST } from "@githits/core-internal";
import {
  buildPackageSummaryParams,
  buildPackageSummarySuccessPayload,
  formatPackageSummaryTerminal,
  InvalidPackageSpecError,
  parsePackageSpec,
  requireAuth,
  shouldUseColors,
} from "@githits/mcp/internal";
import type { Command } from "commander";
import { createContainer } from "../../container.js";
import { mapPackageIntelligenceErrorForCli } from "../../shared/cli-error-diagnostics.js";
import {
  buildCliMappedErrorPayload,
  formatMappedErrorForTerminal,
} from "../format-mapped-error.js";

export interface PkgInfoCommandOptions {
  verbose?: boolean;
  json?: boolean;
}

export interface PkgInfoCommandDependencies {
  packageIntelligenceService: PackageIntelligenceService | undefined;
  codeNavigationUrl: string | undefined;
  hasValidToken: boolean;
  mcpUrl: string;
}

/**
 * Core `pkg info` action. Uses the shared package selector and overview formatter.
 */
export async function pkgInfoAction(
  spec: string,
  options: PkgInfoCommandOptions,
  deps: PkgInfoCommandDependencies,
): Promise<void> {
  try {
    requireAuth(deps);
  } catch (error) {
    if (options.json) handlePkgInfoCommandError(error, options);
    throw error;
  }

  try {
    if (!deps.codeNavigationUrl || !deps.packageIntelligenceService) {
      throw new InvalidPackageSpecError(
        "Package intelligence is not configured for this environment.",
      );
    }

    const parsed = parsePackageSpec(spec);

    const { params } = buildPackageSummaryParams({
      registry: parsed.registry,
      packageName: parsed.name,
      version: parsed.version,
    });
    const summary = await deps.packageIntelligenceService.packageSummary({
      ...params,
      includeVerboseFields: options.json === true || options.verbose === true,
    });

    if (
      summary.package.githubRepositoryError ||
      summary.package.registryRepositoryError ||
      summary.securityError ||
      summary.advisoryHistoryError ||
      summary.changelogError
    )
      process.exitCode = 1;

    if (options.json) {
      const payload = buildPackageSummarySuccessPayload(summary, {
        verbose: options.verbose,
      });
      console.log(JSON.stringify(payload));
      return;
    }

    const output = formatPackageSummaryTerminal(summary, {
      syntax: "cli",
      verbose: options.verbose,
      useColors: shouldUseColors(),
    });
    process.stdout.write(output);
  } catch (error) {
    handlePkgInfoCommandError(error, options);
  }
}

function handlePkgInfoCommandError(
  error: unknown,
  options: PkgInfoCommandOptions,
): never {
  const mapped = mapPackageIntelligenceErrorForCli(error);
  if (options.json) {
    console.error(JSON.stringify(buildCliMappedErrorPayload(mapped)));
    process.exit(1);
  }

  console.error(formatMappedErrorForTerminal(mapped));
  process.exit(1);
}

const PKG_INFO_DESCRIPTION = `Package overview for dependency triage.

Default output shows license, description, repository popularity
(stars/forks/issues and [ARCHIVED] when applicable), downloads,
publish age, selected-release affected count, and separate package-wide advisory
history count, plus compact lifecycle warnings when present. Omitted warnings do
not establish health. Licensing JSON always contains the full selected assessment and evidence,
independent of --verbose. --verbose expands licensing originals and inspection
routes in text, and separately expands lifecycle explanations and source
evidence in text and JSON. Publisher replacements are advice, not upgrade
recommendations. Verbose text also adds GitHub language/topics/last-pushed,
published-version count, download refresh date, package-wide advisory history
(all versions), and recent changes or exact selected-release notes.
Inspect package history with:
githits pkg vulns <registry>:<name> --scope all.

Package spec: <registry>:<name>[@<version>]. Supported registries: ${PKGSEER_REGISTRY_LIST}.

Examples: githits pkg info npm:express
          githits pkg info npm:express@4.21.2

Use an exact published version or a numeric prefix for the newest stable match.
Omit the version for the default selected release and any skipped registry latest.`;

export function registerPkgInfoCommand(pkgCommand: Command): Command {
  return pkgCommand
    .command("info")
    .summary("Show a package overview")
    .description(PKG_INFO_DESCRIPTION)
    .argument("<spec>", "Package spec, e.g. npm:express or npm:express@4.21.2")
    .option(
      "-v, --verbose",
      "Expand licensing originals and inspection routes in text; add lifecycle sources, collection times and publisher details in text and JSON, plus GitHub metadata, published-version count, download refresh date, package-wide advisory history (all versions), and recent changes or exact selected-release notes",
    )
    .option(
      "--json",
      "Emit JSON with requested and resolved versions, registry latest, full licensing assessment and original evidence independent of --verbose, advisory history, changelog summaries, and compact lifecycle warnings. Add --verbose for lifecycle explanations and source evidence",
    )
    .action(async (spec: string, options: PkgInfoCommandOptions) => {
      const deps = await createContainer();
      await pkgInfoAction(spec, options, {
        packageIntelligenceService: deps.packageIntelligenceService,
        codeNavigationUrl: deps.codeNavigationUrl,
        hasValidToken: deps.hasValidToken,
        mcpUrl: deps.mcpUrl,
      });
    });
}

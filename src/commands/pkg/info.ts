import type { PackageIntelligenceService } from "@githits/core-internal";
import {
  PackageOverviewSelectionError,
  PKGSEER_REGISTRY_LIST,
} from "@githits/core-internal";
import {
  buildPackageSummaryParams,
  buildPackageSummarySuccessPayload,
  formatPackageSummaryTerminal,
  InvalidPackageSpecError,
  parsePackageSpec,
  requireAuth,
  shouldUseColors,
  withPackageOverviewErrorDetails,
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
      summary.releaseDetailsError?.code === "RATE_LIMITED" ||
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
  const overview =
    error instanceof PackageOverviewSelectionError ? error.overview : undefined;

  if (options.json) {
    console.error(
      JSON.stringify(
        buildCliMappedErrorPayload(
          withPackageOverviewErrorDetails(mapped, overview, options.verbose),
        ),
      ),
    );
    process.exit(1);
  }

  const message = formatMappedErrorForTerminal(mapped);
  console.error(
    overview
      ? `${message}\n\n${formatPackageSummaryTerminal(overview, {
          verbose: options.verbose,
          useColors: shouldUseColors(),
        }).trimEnd()}`
      : message,
  );
  process.exit(1);
}

const PKG_INFO_DESCRIPTION = `Package overview for dependency triage.

Default output shows license, description, repository popularity
(stars/forks/issues and [ARCHIVED] when applicable), downloads,
publish age, selected-release affected count, and separate package-wide advisory
history count, plus compact lifecycle warnings when present. Omitted warnings do
not establish health. --verbose adds full publisher explanations and source
evidence in text or JSON. Publisher replacements are advice, not upgrade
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
      "Show lifecycle sources, collection times and publisher details, plus GitHub metadata, published-version count, download refresh date, package-wide advisory history (all versions), and recent changes or exact selected-release notes",
    )
    .option(
      "--json",
      "Emit JSON with requested and resolved versions, registry latest, license provenance, advisory history, changelog summaries, and compact lifecycle warnings. Add --verbose for publisher explanations and source evidence",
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

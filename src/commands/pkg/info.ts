import type { PackageIntelligenceService } from "@githits/core-internal";
import {
  PACKAGE_SUMMARY_MAX_TARGETS,
  PKGSEER_REGISTRY_LIST,
} from "@githits/core-internal";
import {
  formatPackageSummaryTerminal,
  hasPackageSummaryThrottle,
  InvalidPackageSpecError,
  parsePackageSummaryTarget,
  preparePackageSummaryBatch,
  renderPackageSummaryBatch,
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
  package?: string[];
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
  spec: string | undefined,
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

    const input = preparePkgInfo(spec, options);
    if ("parsed" in input) {
      const batch = await renderPackageSummaryBatch(
        deps.packageIntelligenceService,
        input,
        {
          format: options.json ? "json" : "text",
          surface: "cli",
          verbose: options.verbose,
          useColors: !options.json && shouldUseColors(),
          terminalWidth: process.stdout.columns,
          mapError: mapPackageIntelligenceErrorForCli,
        },
      );
      if (options.json) console.log(batch.output);
      else process.stdout.write(`${batch.output}\n`);
      if (batch.failed || batch.throttled) process.exitCode = 1;
      return;
    }

    const summary = await deps.packageIntelligenceService.packageSummary({
      ...input,
      includeVerboseFields: options.verbose === true,
      view: "text",
    });

    if (hasPackageSummaryThrottle(summary)) process.exitCode = 1;

    const output = formatPackageSummaryTerminal(summary, {
      surface: "cli",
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
history count. When available, it shows upstream security support dates and
registry notices for the selected release. Missing evidence does not establish health. --verbose adds full publisher explanations and source
evidence in text or JSON. Publisher replacements are advice, not upgrade
recommendations. Verbose text also adds GitHub language/topics/last-pushed,
published-version count, download refresh date, package-wide advisory history
(all versions), and recent changes or exact selected-release notes.
Inspect package history with:
githits pkg vulns <registry>:<name> --scope all.

Package spec: <registry>:<name>[@<version>]. Supported registries: ${PKGSEER_REGISTRY_LIST}.

Examples: githits pkg info npm:express
          githits pkg info npm:express@4.21.2
          githits pkg info --package npm:express@4.21.2 --package pypi:requests@2.32

Use a positional spec or up to ${PACKAGE_SUMMARY_MAX_TARGETS} repeatable --package entries.

Use an exact published version or a numeric prefix for the newest stable match.
Omit the version for the default selected release and any skipped registry latest.`;

export function registerPkgInfoCommand(pkgCommand: Command): Command {
  return pkgCommand
    .command("info")
    .summary("Show a package overview")
    .description(PKG_INFO_DESCRIPTION)
    .argument("[spec]", "Package spec, e.g. npm:express or npm:express@4.21.2")
    .option(
      "--package <spec>",
      `Repeatable batch entry (maximum ${PACKAGE_SUMMARY_MAX_TARGETS}): <registry>:<name>[@<version>]`,
      (value: string, packages: string[]): string[] => [...packages, value],
      [] as string[],
    )
    .option(
      "-v, --verbose",
      "Show license evidence (may request missing NuGet originals), lifecycle sources, collection times and publisher details, plus GitHub metadata, published-version count, download refresh date, package-wide advisory history (all versions), and recent changes or exact selected-release notes",
    )
    .option(
      "--json",
      "Emit a results array with one entry per target. Each entry contains an overview or a lookup error. Add --verbose for publisher explanations and source evidence",
    )
    .action(
      async (
        spec: string | undefined,
        options: PkgInfoCommandOptions,
        command: Command,
      ) => {
        requirePackageSelection(command, spec, options);
        const deps = await createContainer();
        await pkgInfoAction(spec, options, {
          packageIntelligenceService: deps.packageIntelligenceService,
          codeNavigationUrl: deps.codeNavigationUrl,
          hasValidToken: deps.hasValidToken,
          mcpUrl: deps.mcpUrl,
        });
      },
    );
}

function preparePkgInfo(
  spec: string | undefined,
  options: PkgInfoCommandOptions,
):
  | ReturnType<typeof preparePackageSummaryBatch>
  | ReturnType<typeof parsePackageSummaryTarget> {
  const packages = options.package?.length ? options.package : undefined;
  if (packages && spec !== undefined)
    throw new InvalidPackageSpecError(
      "Pass a positional package spec or repeatable --package entries, not both.",
    );
  const input = packages ?? spec;
  if (input === undefined)
    throw new InvalidPackageSpecError(
      "Pass a positional package spec or repeatable --package entries.",
    );
  return typeof input === "string" && !options.json
    ? parsePackageSummaryTarget(input)
    : preparePackageSummaryBatch(input);
}

export function validatePkgInfoBeforeAction(command: Command): void {
  const [spec] = command.processedArgs as [string | undefined];
  const options = command.opts<PkgInfoCommandOptions>();
  requirePackageSelection(command, spec, options);
  try {
    preparePkgInfo(spec, options);
  } catch (error) {
    handlePkgInfoCommandError(error, options);
  }
}

function requirePackageSelection(
  command: Command,
  spec: string | undefined,
  options: PkgInfoCommandOptions,
): void {
  // Missing input still uses Commander's pre-auth argument error.
  if (spec === undefined && !options.package?.length)
    command.error("error: missing required argument 'spec'", {
      code: "commander.missingArgument",
    });
}

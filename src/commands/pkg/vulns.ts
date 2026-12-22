import type { PackageIntelligenceService } from "@githits/core-internal";
import {
  buildPackageVulnerabilitiesParams,
  buildPackageVulnerabilitiesSuccessPayload,
  formatPackageVulnerabilitiesTerminal,
  InvalidPackageSpecError,
  parsePackageSpec,
  prepareVulnerabilityBatch,
  renderVulnerabilityBatch,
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

export interface PkgVulnsCommandOptions {
  details?: boolean;
  severity?: string;
  scope?: string;
  includeWithdrawn?: boolean;
  transitive?: boolean;
  verbose?: boolean;
  json?: boolean;
}

export interface PkgVulnsCommandDependencies {
  packageIntelligenceService: PackageIntelligenceService | undefined;
  codeNavigationUrl: string | undefined;
  hasValidToken: boolean;
  mcpUrl: string;
}

/**
 * Core `pkg vulns` action. Accepts `<spec>@<version>` (unlike `pkg
 * info`, which selects the default release). Version flows through to the
 * backend; `minSeverity`, `includeWithdrawn`, and opt-in `includeTransitive`
 * likewise go to the wire. No client-side filtering — backend is single
 * source of truth.
 */
export async function pkgVulnsAction(
  input: string | readonly string[],
  options: PkgVulnsCommandOptions,
  deps: PkgVulnsCommandDependencies,
): Promise<void> {
  try {
    requireAuth(deps);
  } catch (error) {
    if (options.json) handlePkgVulnsCommandError(error, true);
    throw error;
  }

  try {
    if (!deps.codeNavigationUrl || !deps.packageIntelligenceService) {
      throw new InvalidPackageSpecError(
        "Package intelligence is not configured for this environment.",
      );
    }

    const request = preparePkgVulnsRequest(input, options);
    if ("labels" in request) {
      const { output, failed } = await renderVulnerabilityBatch(
        deps.packageIntelligenceService,
        request,
        {
          surface: "cli",
          width: process.stdout.columns,
          mapError: mapPackageIntelligenceErrorForCli,
        },
      );
      process.stdout.write(`${output}\n`);
      if (failed) process.exitCode = 1;
      return;
    }
    const { params: builtParams, filter } = request;
    const compactJson =
      options.json === true && !options.verbose && !options.details;
    const params = {
      ...builtParams,
      bundledGuidanceView: options.json ? ("json" as const) : ("text" as const),
      ...(options.json &&
        options.details &&
        !options.verbose && {
          containedChangesView: "compact-json" as const,
        }),
      includeVulnerabilityEvidence:
        options.verbose === true ||
        (options.json === true && options.details === true),
      ...(compactJson ? { compactJson } : {}),
      ...(options.verbose !== true && options.details !== true
        ? { compactEvidence: true }
        : {}),
      includeTransitiveAdvisoryDetails:
        options.json === true ||
        (options.verbose === true &&
          (builtParams.advisoryScope ?? "AFFECTED") !== "AFFECTED"),
    };
    const report =
      await deps.packageIntelligenceService.packageVulnerabilities(params);

    if (
      report.paginationComplete === false ||
      [
        ...(report.sourceDetails ?? []),
        ...(report.bundled?.sourceDetails ?? []),
        ...(report.related?.sourceDetails ?? []),
      ].some((entry) => entry.error)
    )
      process.exitCode = 1;

    if (options.json) {
      const payload = buildPackageVulnerabilitiesSuccessPayload(report, {
        verbose: options.verbose,
        requestedVersion: params.version,
        filter,
        compactJson,
      });
      console.log(JSON.stringify(payload));
      return;
    }

    const output = formatPackageVulnerabilitiesTerminal(report, {
      verbose: options.verbose,
      useColors: shouldUseColors(),
      requestedVersion: params.version,
      filter,
      surface: "cli",
      terminalWidth: process.stdout.columns,
    });
    process.stdout.write(output);
  } catch (error) {
    handlePkgVulnsCommandError(error, options.json ?? false);
  }
}

function preparePkgVulnsRequest(
  input: string | readonly string[],
  options: PkgVulnsCommandOptions,
):
  | ReturnType<typeof buildPackageVulnerabilitiesParams>
  | ReturnType<typeof prepareVulnerabilityBatch> {
  if (typeof input !== "string" && input.length !== 1)
    return prepareVulnerabilityBatch(input, options);
  const parsed = parsePackageSpec(
    typeof input === "string" ? input : (input[0] as string),
  );
  return buildPackageVulnerabilitiesParams({
    includeSourceDetails: options.details,
    registry: parsed.registry,
    packageName: parsed.name,
    version: parsed.version,
    minSeverity: options.severity,
    includeWithdrawn: options.includeWithdrawn,
    includeTransitive: options.transitive,
    advisoryScope: options.scope,
  });
}

/** Reject invalid request arguments before the CLI can start signing in. */
export function validatePkgVulnsBeforeAction(command: Command): void {
  if (command.name() !== "vulns" || command.parent?.name() !== "pkg") return;
  const [spec] = command.processedArgs as [string[]];
  const options = command.opts<PkgVulnsCommandOptions>();
  try {
    preparePkgVulnsRequest(spec, options);
  } catch (error) {
    handlePkgVulnsCommandError(error, options.json ?? false);
  }
}

function handlePkgVulnsCommandError(error: unknown, json: boolean): never {
  const mapped = mapPackageIntelligenceErrorForCli(error);

  if (json) {
    console.error(JSON.stringify(buildCliMappedErrorPayload(mapped)));
    process.exit(1);
  }

  console.error(formatMappedErrorForTerminal(mapped));
  process.exit(1);
}

const PKG_VULNS_DESCRIPTION = `Show known vulnerabilities for a package, with severity, affected ranges and fix evidence.
Pass 2 to 30 exact versions for direct findings and bundled component summaries
in one request. Only --verbose and --json apply to batches. Each position costs
one lookup, including duplicates.
Each finding includes its title and source-reported fixes when known. Fixes can span branches. Verified upgrades apply to the package.
Failed lookups set exit status 1 and keep other results in order.
Example: githits pkg vulns npm:express@4.18.2 npm:lodash@4.17.21

For one package, CLI text shows every selected direct and transitive advisory row. --verbose expands
assessment fields without changing the advisory row count. --json returns compact
structured assessments. Add --verbose in either mode for bundled evidence and
full coverage gaps with recovery steps and retry times when available.

Registry warnings and upstream security support apply to the selected release.
An end-of-support warning can appear even with zero matching advisories.
Use --verbose for sources and dates. Missing evidence does not establish support.

Use --details to include full advisory text and source metadata from OSV for every
selected direct advisory. This adds live source reads and can produce long output;
pipe to a pager or redirect as needed. --verbose and --json alone do not request
source reports. Source reports do not recompute the assessment or recommend
upgrades. Source failures retain assessments and exit nonzero.
For one advisory report, including dependency advisories: githits vulns <id> --verbose --json.

Package spec: <registry>:<name>[@<version>]. Supported registries:
npm, pypi, hex, crates, nuget, maven, vcpkg, packagist, rubygems, go, swift, pub.
vcpkg advisory coverage is partial. Compare upstream ranges and advisory
excerpts with local build settings and patches. A Git match alone cannot
establish build exposure. Zig is unsupported.
Omit @<version> to check the latest release.
Version: exact published version, or numeric prefix (5, 1.43) selecting the newest eligible stable match; no ranges.
Example: githits pkg vulns npm:lodash@4.17.20 --severity high
vcpkg port revision: githits pkg vulns 'vcpkg:openssl@3.6.1#2'

--severity and --include-withdrawn are passed through to the backend; active
filters are echoed in text and JSON. Use --scope non_affecting for advisories
that do not affect this version, --scope unknown for unevaluated advisories with
reasons, or --scope all for all package advisory assessments.

Use --transitive for vulnerabilities in versions resolved by the dependency graph.
Transitive vulnerability analysis is unavailable for vcpkg.
This adds graph-analysis cost and is separate from package-wide advisory history.
--severity and --scope apply to direct and transitive rows. --include-withdrawn
affects direct rows only; transitive withdrawn advisories remain excluded.`;

export function registerPkgVulnsCommand(pkgCommand: Command): Command {
  return pkgCommand
    .command("vulns")
    .summary("List known vulnerabilities for a package")
    .description(PKG_VULNS_DESCRIPTION)
    .argument(
      "<spec...>",
      "Package spec, e.g. npm:express or npm:express@4.18.0",
    )
    .option(
      "-s, --severity <level>",
      "Only show advisories at or above this severity (low, medium, high, critical). Omit to see all.",
    )
    .option(
      "--scope <scope>",
      "Advisory rows to return: affected, non_affecting, unknown, all (default: affected)",
    )
    .option(
      "--include-withdrawn",
      "Include retracted advisories (default: off)",
    )
    .option(
      "--transitive",
      "Audit vulnerabilities in versions resolved by the dependency graph (opt-in; adds graph-analysis cost)",
    )
    .option(
      "-v, --verbose",
      "Show complete range/fix evidence, bundled evidence and coverage gap recovery steps in text or JSON",
    )
    .option(
      "--details",
      "Include full advisory text and source metadata from OSV (selected direct advisories; extra source reads)",
    )
    .option(
      "--json",
      "Emit structured assessment data; combine with --details for source reports",
    )
    .action(async (spec: string[], options: PkgVulnsCommandOptions) => {
      const deps = await createContainer();
      await pkgVulnsAction(spec, options, {
        packageIntelligenceService: deps.packageIntelligenceService,
        codeNavigationUrl: deps.codeNavigationUrl,
        hasValidToken: deps.hasValidToken,
        mcpUrl: deps.mcpUrl,
      });
    });
}

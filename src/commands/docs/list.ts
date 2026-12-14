import type { PackageIntelligenceService } from "@githits/core-internal";
import {
  buildListPackageDocsParams,
  buildListPackageDocsSuccessPayload,
  formatListPackageDocsTerminal,
  InvalidPackageSpecError,
  parsePackageSpec,
  requireAuth,
  shouldUseColors,
} from "@githits/mcp/internal";
import type { Command } from "commander";
import { createContainer } from "../../container.js";
import { mapPackageIntelligenceErrorForCli } from "../../shared/cli-error-diagnostics.js";
import { startSpinner } from "../../shared/spinner.js";
import { SPINNER_MESSAGES } from "../../shared/spinner-messages.js";
import {
  buildCliMappedErrorPayload,
  formatMappedErrorForTerminal,
} from "../format-mapped-error.js";

export interface DocsListCommandOptions {
  limit?: string;
  after?: string;
  verbose?: boolean;
  json?: boolean;
}

export interface DocsListCommandDependencies {
  packageIntelligenceService: PackageIntelligenceService | undefined;
  codeNavigationUrl: string | undefined;
  hasValidToken: boolean;
  mcpUrl: string;
}

export async function docsListAction(
  spec: string,
  options: DocsListCommandOptions,
  deps: DocsListCommandDependencies,
): Promise<void> {
  try {
    requireAuth(deps);
  } catch (error) {
    if (options.json) handleDocsListError(error, true);
    throw error;
  }

  try {
    if (!deps.codeNavigationUrl || !deps.packageIntelligenceService) {
      throw new InvalidPackageSpecError(
        "Package intelligence is not configured for this environment.",
      );
    }

    const build = prepareDocsList(spec, options);
    const spinner = startSpinner(SPINNER_MESSAGES.docs, !options.json);
    const result = await deps.packageIntelligenceService
      .listPackageDocs(build.params)
      .finally(() => spinner.stop());
    const payload = buildListPackageDocsSuccessPayload(result, {
      limitExplicit: build.limitExplicit,
      afterExplicit: build.afterExplicit,
      limit: build.params.limit,
      after: build.params.after,
    });

    if (options.json) {
      console.log(JSON.stringify(payload));
      return;
    }

    process.stdout.write(
      formatListPackageDocsTerminal(payload, {
        verbose: options.verbose ?? false,
        useColors: shouldUseColors(),
      }),
    );
  } catch (error) {
    handleDocsListError(error, options.json ?? false);
  }
}

function parseLimitOption(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
    throw new InvalidPackageSpecError(
      "--limit must be an integer between 1 and 500.",
    );
  }
  return parsed;
}

function handleDocsListError(error: unknown, json: boolean): never {
  const mapped = mapPackageIntelligenceErrorForCli(error);

  if (json) {
    console.error(JSON.stringify(buildCliMappedErrorPayload(mapped)));
  } else {
    console.error(formatMappedErrorForTerminal(mapped));
  }

  process.exit(1);
}

const DOCS_LIST_DESCRIPTION = `Hosted documentation pages require an explicit site target with \`githits list site:<host[/path]>\`. Package-local documentation files are listed from the package target with \`githits list <package-target> [paths...]\`.

This legacy command retains its existing behavior for compatibility.

Docs are mixed by default: hosted/crawled docs and repository-backed docs
appear together. Every entry shows its compatible page ID, source badge,
provenance, and a ready-to-run command using the preferred docsReadTarget.
Hosted/crawled HTTP(S) targets address mutable current content; repository-backed
targets are snapshot-addressed. JSON retains the target, page ID, and source URL.
Repo-backed docs also carry exact file follow-up metadata.

Package spec: <registry>:<name>[@version]. Go accepts exact versions with or
without the canonical v prefix.`;

export function registerDocsListCommand(docsCommand: Command): Command {
  return docsCommand
    .command("list")
    .summary("List documentation pages for a package")
    .description(DOCS_LIST_DESCRIPTION)
    .argument("<spec>", "Package spec, e.g. npm:express@5.2.1")
    .option("--limit <n>", "Max pages (1-500, default 100)")
    .option("--after <cursor>", "Pagination cursor from a prior response")
    .option("-v, --verbose", "Show updated timestamps when available")
    .option("--json", "Emit the JSON envelope")
    .action(async (spec: string, options: DocsListCommandOptions) => {
      const deps = await createContainer();
      await docsListAction(spec, options, {
        packageIntelligenceService: deps.packageIntelligenceService,
        codeNavigationUrl: deps.codeNavigationUrl,
        hasValidToken: deps.hasValidToken,
        mcpUrl: deps.mcpUrl,
      });
    });
}

function prepareDocsList(
  spec: string,
  options: DocsListCommandOptions,
): ReturnType<typeof buildListPackageDocsParams> {
  const parsed = parsePackageSpec(spec);
  const limit = parseLimitOption(options.limit);
  return buildListPackageDocsParams({
    registry: parsed.registry,
    packageName: parsed.name,
    version: parsed.version,
    limit,
    after: options.after,
  });
}

export function validateDocsListBeforeAction(command: Command): void {
  const [spec] = command.processedArgs as [string];
  const options = command.opts<DocsListCommandOptions>();
  try {
    prepareDocsList(spec, options);
  } catch (error) {
    handleDocsListError(error, options.json ?? false);
  }
}

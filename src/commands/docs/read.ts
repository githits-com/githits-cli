import type { PackageIntelligenceService } from "@githits/core-internal";
import {
  buildReadPackageDocParams,
  buildReadPackageDocSuccessPayload,
  formatReadPackageDocTerminal,
  InvalidPackageSpecError,
  parseLinesOption,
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

export interface DocsReadCommandOptions {
  verbose?: boolean;
  json?: boolean;
  lines?: string;
}

export interface DocsReadCommandDependencies {
  packageIntelligenceService:
    | Pick<PackageIntelligenceService, "readPackageDoc">
    | undefined;
  codeNavigationUrl: string | undefined;
  hasValidToken: boolean;
  mcpUrl: string;
}

export async function docsReadAction(
  pageId: string,
  options: DocsReadCommandOptions,
  deps: DocsReadCommandDependencies,
): Promise<void> {
  try {
    requireAuth(deps);
  } catch (error) {
    if (options.json) handleDocsReadError(error, true);
    throw error;
  }

  try {
    if (!deps.codeNavigationUrl || !deps.packageIntelligenceService) {
      throw new InvalidPackageSpecError(
        "Package intelligence is not configured for this environment.",
      );
    }

    const build = prepareDocsRead(pageId, options);
    const spinner = startSpinner(SPINNER_MESSAGES.docs, !options.json);
    const result = await deps.packageIntelligenceService
      .readPackageDoc(build.params)
      .finally(() => spinner.stop());
    const payload = buildReadPackageDocSuccessPayload(
      result,
      build.params.pageId,
    );

    if (options.json) {
      console.log(JSON.stringify(payload));
      return;
    }

    process.stdout.write(
      formatReadPackageDocTerminal(payload, {
        verbose: options.verbose ?? false,
        useColors: shouldUseColors(),
      }),
    );
  } catch (error) {
    handleDocsReadError(error, options.json ?? false);
  }
}

function handleDocsReadError(error: unknown, json: boolean): never {
  const mapped = mapPackageIntelligenceErrorForCli(error);

  if (json) {
    console.error(JSON.stringify(buildCliMappedErrorPayload(mapped)));
  } else {
    console.error(formatMappedErrorForTerminal(mapped));
  }

  process.exit(1);
}

const DOCS_READ_DESCRIPTION = `Read a documentation page by emitted target or page ID.

Pass the displayed [docs page] target from githits search or docsReadTarget from
githits docs list unchanged. Hosted/crawled HTTP(S) targets read mutable current
content; repository docs are snapshot-addressed. Historical page IDs remain
accepted. Default output is content-only for easy piping; pass --verbose for a
metadata header.

HTTP(S) fragments read heading subtrees; --lines overrides with page-relative bounds.`;

export function registerDocsReadCommand(docsCommand: Command): Command {
  return docsCommand
    .command("read")
    .summary("Deprecated: use githits read <target>")
    .description(
      `Deprecated: use githits read <target>.\n\n${DOCS_READ_DESCRIPTION}`,
    )
    .argument(
      "<target>",
      "Emitted docsReadTarget or historical page ID from docs/search results",
    )
    .option("--lines <range>", "N, N-M, N-, or -M (1-based, inclusive)")
    .option("-v, --verbose", "Show metadata header before content")
    .option("--json", "Emit the JSON envelope")
    .action(async (pageId: string, options: DocsReadCommandOptions) => {
      const deps = await createContainer();
      await docsReadAction(pageId, options, {
        packageIntelligenceService: deps.packageIntelligenceService,
        codeNavigationUrl: deps.codeNavigationUrl,
        hasValidToken: deps.hasValidToken,
        mcpUrl: deps.mcpUrl,
      });
    });
}

function prepareDocsRead(
  pageId: string,
  options: DocsReadCommandOptions,
): ReturnType<typeof buildReadPackageDocParams> {
  const range =
    options.lines !== undefined ? parseLinesOption(options.lines) : undefined;

  return buildReadPackageDocParams({
    pageId,
    startLine: range?.startLine,
    endLine: range?.endLine,
  });
}

export function validateDocsReadBeforeAction(command: Command): void {
  const [pageId] = command.processedArgs as [string];
  const options = command.opts<DocsReadCommandOptions>();
  try {
    prepareDocsRead(pageId, options);
  } catch (error) {
    handleDocsReadError(error, options.json ?? false);
  }
}

import {
  PKGSEER_REGISTRY_LIST,
  type ResolveTargetService,
} from "@githits/core-internal";
import {
  buildResolveTargetParams,
  buildResolveTargetSuccessPayload,
  formatResolveTargetTerminal,
  InvalidPackageSpecError,
  RESOLVE_TARGET_DEFAULT_LIMIT,
  RESOLVE_TARGET_MAX_LIMIT,
  requireAuth,
  sanitizeTerminalText,
  shouldUseColors,
} from "@githits/mcp/internal";
import type { Command } from "commander";
import { createContainer } from "../container.js";
import { mapPackageIntelligenceErrorForCli } from "../shared/cli-error-diagnostics.js";
import { parseIntCliOption } from "../shared/cli-options.js";
import {
  buildCliMappedErrorPayload,
  formatMappedErrorForTerminal,
} from "./format-mapped-error.js";

export interface ResolveCommandOptions {
  query?: string;
  registry?: string;
  preferKind?: string;
  intentHint?: string[];
  limit?: string;
  verbose?: boolean;
  json?: boolean;
}

export interface ResolveCommandDependencies {
  resolveTargetService: ResolveTargetService;
  hasValidToken: boolean;
  mcpUrl: string;
}

export async function resolveAction(
  name: string,
  options: ResolveCommandOptions,
  deps: ResolveCommandDependencies,
): Promise<void> {
  try {
    requireAuth(deps);
  } catch (error) {
    if (options.json) handleResolveError(error, true);
    throw error;
  }

  try {
    const params = prepareResolve(name, options);
    const result = await deps.resolveTargetService.resolveTarget(params);

    if (options.json) {
      console.log(JSON.stringify(buildResolveTargetSuccessPayload(result)));
    } else {
      process.stdout.write(
        formatResolveTargetTerminal(result, {
          name: params.name,
          query: params.query,
          verbose: options.verbose,
          useColors: shouldUseColors(),
          width: process.stdout.columns,
        }),
      );
    }
    if (!result.best) process.exitCode = 1;
  } catch (error) {
    handleResolveError(error, options.json === true);
  }
}

function buildCliResolveTargetParams(
  input: Parameters<typeof buildResolveTargetParams>[0],
): ReturnType<typeof buildResolveTargetParams> {
  try {
    return buildResolveTargetParams(input);
  } catch (error) {
    if (!(error instanceof InvalidPackageSpecError)) throw error;
    const rewritten = error.message.replace(
      /^Preferred kind/,
      "`--prefer-kind`",
    );
    if (rewritten === error.message) throw error;
    throw new InvalidPackageSpecError(rewritten);
  }
}

function handleResolveError(error: unknown, json: boolean): never {
  const mapped = mapPackageIntelligenceErrorForCli(error);
  // Package-intelligence mappings never set `details.hint`, and their update
  // command is local. Sanitize any new terminal-visible mapped text here too.
  console.error(
    json
      ? JSON.stringify(buildCliMappedErrorPayload(mapped))
      : formatMappedErrorForTerminal({
          ...mapped,
          message: sanitizeTerminalText(mapped.message),
        }),
  );
  process.exit(1);
}

function collectIntentHint(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

const DESCRIPTION = `Resolve unclear names; use canonical targets directly. Narrow with known \`--registry\`, \`--query\`, \`--prefer-kind\`, or \`--intent-hint\`. Query and intent-hint values rank retrieved candidates and do not expand candidate retrieval. Never include credentials, personal data, private code, or proprietary content. Follow returned confidence, malicious-content, and ambiguity rules; never choose by popularity alone.`;

export function registerResolveCommand(program: Command): Command {
  return program
    .command("resolve")
    .summary("Resolve a package, repository, or documentation-site name")
    .description(DESCRIPTION)
    .argument(
      "<name>",
      "Package, public repository, or documentation-site name",
    )
    .option("-q, --query <text>", "Task context used as a soft ranking hint")
    .option(
      "--registry <list>",
      `Comma-separated filter that constrains package candidates only: ${PKGSEER_REGISTRY_LIST}`,
    )
    .option(
      "--prefer-kind <kind>",
      "Soft preference: package, repository, or site",
    )
    .option(
      "--intent-hint <text>",
      "Soft intent hint (repeatable)",
      collectIntentHint,
    )
    .option(
      "-n, --limit <n>",
      `Direct ranked matches (1-${RESOLVE_TARGET_MAX_LIMIT}, default ${RESOLVE_TARGET_DEFAULT_LIMIT}); protected exact and related targets may be additional`,
    )
    .option(
      "-v, --verbose",
      "Include coarse lexical name-similarity evidence in human output",
    )
    .option("--json", "Emit structured diagnostic JSON")
    .action(async (name: string, options: ResolveCommandOptions) => {
      const deps = await createContainer();
      await resolveAction(name, options, {
        resolveTargetService: deps.resolveTargetService,
        hasValidToken: deps.hasValidToken,
        mcpUrl: deps.mcpUrl,
      });
    });
}

function prepareResolve(
  name: string,
  options: ResolveCommandOptions,
): ReturnType<typeof buildCliResolveTargetParams> {
  return buildCliResolveTargetParams({
    name,
    query: options.query,
    registry: options.registry,
    preferKind: options.preferKind,
    intentHints: options.intentHint,
    limit: parseIntCliOption(
      options.limit,
      "--limit",
      1,
      RESOLVE_TARGET_MAX_LIMIT,
    ),
    includeDetailedFields: options.json === true,
    includeNameSimilarity: options.verbose === true || options.json === true,
  });
}

export function validateResolveBeforeAction(command: Command): void {
  const [name] = command.processedArgs as [string];
  const options = command.opts<ResolveCommandOptions>();
  try {
    prepareResolve(name, options);
  } catch (error) {
    handleResolveError(error, options.json === true);
  }
}

import type { ListParams, ListService } from "@githits/core-internal";
import {
  buildListParams,
  DEFAULT_WAIT_TIMEOUT_MS,
  formatListText,
  formatMappedErrorText,
  InvalidListRequestError,
  type ListRequestField,
  MAX_INDEXING_RETRY_WAIT_MS,
  MAX_WAIT_TIMEOUT_MS,
  projectListResult,
  requireAuth,
  sanitizeTerminalText,
  shouldUseColors,
  withIndexingRetryAction,
  withListScopeRecovery,
} from "@githits/mcp/internal";
import type { Command } from "commander";
import { createContainer } from "../container.js";
import { mapListErrorForCli } from "../shared/cli-error-diagnostics.js";
import type { Spinner } from "../shared/spinner.js";
import { startSpinner } from "../shared/spinner.js";
import { SPINNER_MESSAGES } from "../shared/spinner-messages.js";
import {
  buildCliMappedErrorPayload,
  formatMappedErrorForTerminal,
} from "./format-mapped-error.js";

export interface ListCommandOptions {
  recursive?: boolean;
  fileType?: string[];
  language?: string[];
  intent?: string[];
  limit?: string;
  after?: string;
  wait?: string;
  json?: boolean;
  silent?: boolean;
}

export interface ListCommandDependencies {
  listService: ListService;
  hasValidToken: boolean;
  mcpUrl: string;
  createSpinner?: () => Spinner;
}

export type ListCommandDependenciesFactory =
  () => Promise<ListCommandDependencies>;

const LIST_CLI_FIELD_LABELS = {
  target: "<target>",
  paths: "[paths...]",
  recursive: "--recursive",
  fileTypes: "--file-type",
  languages: "--language",
  intents: "--intent",
  limit: "--limit",
  after: "--after",
  waitTimeoutMs: "--wait",
  includeDetailedFields: "internal detail-field selection",
} satisfies Record<ListRequestField, string>;

/** List a single package, repository, or documentation-site inventory. */
export async function listAction(
  target: string,
  paths: string[] | undefined,
  options: ListCommandOptions,
  deps: ListCommandDependencies,
): Promise<void> {
  let params: ListParams | undefined;
  try {
    requireAuth(deps);
    params = prepareList(target, paths, options);
    const spinner =
      deps.createSpinner?.() ??
      startSpinner(SPINNER_MESSAGES.list, !options.json && !options.silent);
    const result = await deps.listService
      .list(params)
      .finally(() => spinner.stop());
    const projected = projectListResult(result);

    if (options.json) {
      console.log(JSON.stringify(projected));
    } else {
      const output = formatListText(projected, {
        useColors: shouldUseColors(),
        includeHeader: !options.silent,
        syntax: "cli",
        hasAfter: params.after !== undefined,
        width: process.stdout.columns,
      });
      if (output.length > 0) process.stdout.write(`${output}\n`);
    }
  } catch (error) {
    handleListError(
      error,
      options.json === true,
      hasNonemptyAfter(options.after),
      target,
      params,
    );
  }
}

function parseNumericOption(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  return /^\d+$/.test(raw.trim()) ? Number(raw) : Number.NaN;
}

function hasNonemptyAfter(after: string | undefined): boolean {
  return after !== undefined && after.trim().length > 0;
}

function handleListError(
  error: unknown,
  json: boolean,
  hasAfter: boolean,
  target: string,
  params?: ListParams,
): never {
  const sharedMapped = withListScopeRecovery(
    mapListErrorForCli(error, { hasAfter }),
    "cli",
    params,
  );
  const mapped = withIndexingRetryAction(
    error instanceof InvalidListRequestError
      ? {
          ...sharedMapped,
          message: rewriteListRequestFieldLabel(
            sharedMapped.message,
            error.field,
          ),
        }
      : sharedMapped,
    "list",
    "cli",
    { maxWaitMs: MAX_INDEXING_RETRY_WAIT_MS, hasAfter },
  );
  if (json) {
    console.error(JSON.stringify(buildCliMappedErrorPayload(mapped)));
  } else {
    const safeMapped = {
      ...mapped,
      message: sanitizeTerminalText(mapped.message),
      ...(mapped.details?.hint
        ? {
            details: {
              ...mapped.details,
              hint: sanitizeTerminalText(mapped.details.hint),
            },
          }
        : {}),
    };
    console.error(
      mapped.code === "INDEXING" ||
        mapped.code === "SOURCE_INVENTORY_SCOPE_UNAVAILABLE"
        ? formatMappedErrorText(safeMapped, {
            indexingTarget: target,
            indexingOutcome: target.startsWith("site:")
              ? "No pages available yet."
              : "No files available yet.",
            width: process.stderr.columns,
          })
        : formatMappedErrorForTerminal(safeMapped),
    );
  }
  process.exit(1);
}

function rewriteListRequestFieldLabel(
  message: string,
  field: ListRequestField,
): string {
  const label = LIST_CLI_FIELD_LABELS[field];
  return message.replace(/`?[A-Za-z][A-Za-z0-9_]*`?/g, (token) =>
    token.replaceAll("`", "") === field ? label : token,
  );
}

function collectOption(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

export function registerListCommand(
  program: Command,
  dependenciesFactory: ListCommandDependenciesFactory = createContainer,
): Command {
  return program
    .command("list")
    .summary("List files and documentation in a target")
    .description(
      `Browse names and structure. Skip listing when a usable path/symbol is known. Restrict recursion and pagination to needed paths. Reuse returned target-relative locations.`,
    )
    .addHelpText(
      "after",
      "\nExamples:\n  githits list npm:express\n  githits list lp:~ubuntu-core-dev/software-properties/+git/software-properties",
    )
    .argument("<target>", "Package, repository, or site target")
    .argument("[paths...]", "Literal path selectors or glob patterns")
    .option("-R, --recursive", "Traverse matched directories recursively")
    .option(
      "--file-type <type>",
      "Filter by classification, such as source or doc (case-insensitive, repeatable)",
      collectOption,
    )
    .option(
      "--language <language>",
      "Filter by language, such as javascript (case-insensitive, repeatable)",
      collectOption,
    )
    .option(
      "--intent <intent>",
      "Filter by file intent (repeatable)",
      collectOption,
    )
    .option("--limit <n>", "Maximum entries to return (1-500)")
    .option("--after <cursor>", "Continue from a prior opaque cursor")
    .option(
      "--wait <ms>",
      `Wait for source indexing (0-${MAX_WAIT_TIMEOUT_MS} ms, default ${DEFAULT_WAIT_TIMEOUT_MS})`,
    )
    .option("-s, --silent", "Emit only paths in text mode")
    .option("--json", "Emit the lossless JSON result")
    .action(
      async (
        target: string,
        paths: string[] | undefined,
        options: ListCommandOptions,
      ) => {
        const deps = await dependenciesFactory();
        await listAction(target, paths, options, deps);
      },
    );
}

function prepareList(
  target: string,
  paths: string[] | undefined,
  options: ListCommandOptions,
): ReturnType<typeof buildListParams> {
  return buildListParams({
    target,
    paths,
    recursive: options.recursive,
    fileTypes: options.fileType,
    languages: options.language,
    intents: options.intent,
    limit: parseNumericOption(options.limit),
    after: options.after,
    waitTimeoutMs: parseNumericOption(options.wait),
    includeDetailedFields: options.json === true,
    includeTargetProvenance: !options.silent,
  });
}

export function validateListBeforeAction(command: Command): void {
  const [target, paths] = command.processedArgs as [
    string,
    string[] | undefined,
  ];
  const options = command.opts<ListCommandOptions>();
  try {
    prepareList(target, paths, options);
  } catch (error) {
    handleListError(
      error,
      options.json === true,
      hasNonemptyAfter(options.after),
      target,
    );
  }
}

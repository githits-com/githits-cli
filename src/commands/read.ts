import {
  MalformedCodeNavigationResponseError,
  type ReadService,
  toPkgseerRegistryLowercase,
} from "@githits/core-internal";
import {
  buildReadFileSuccessPayload,
  buildSourceCorrespondenceNotes,
  DEFAULT_WAIT_TIMEOUT_MS,
  formatReadFileTerminal,
  formatReadResult,
  InvalidPackageSpecError,
  isSiteReadTarget,
  MAX_READ_LINE,
  MAX_READ_RETRY_WAIT_MS,
  MAX_WAIT_TIMEOUT_MS,
  mapCodeNavigationError,
  mapPackageIntelligenceError,
  normalizeReadWaitTimeoutMs,
  parseLinesOption,
  parseRepositoryTargetSpec,
  requireAuth,
  resolveReadLocator,
  shouldUseColors,
  validateReadRange,
  withIndexingRetryAction,
  wrapTerminalProse,
} from "@githits/mcp/internal";
import type { Command } from "commander";
import { createContainer } from "../container.js";
import { recordCliErrorClassification } from "../shared/cli-error-diagnostics.js";
import { startSpinner } from "../shared/spinner.js";
import {
  formatFileErrorWithFilesHint,
  formatIndexingError,
  handleCodeNavCommandError,
  parseIntCliOption,
  resolveCliCodeNavTarget,
  withCliReadFileRecovery,
} from "./code/code-nav-cli-helpers.js";
import {
  buildCliReadFileParams,
  type PkgReadCommandDependencies,
  type PkgReadCommandOptions,
  parsePathWithOptionalRange,
  pkgReadAction,
  resolveLineRange,
  validatePkgReadBeforeAction,
} from "./code/read.js";
import {
  buildCliMappedErrorPayload,
  formatMappedErrorForTerminal,
} from "./format-mapped-error.js";

export interface ReadCommandDependencies extends PkgReadCommandDependencies {
  readService: ReadService;
}

/** Dispatch CLI reads without imposing the MCP output caps on piped content. */
export async function readAction(
  firstArg: string | undefined,
  secondArg: string | undefined,
  options: PkgReadCommandOptions,
  deps: ReadCommandDependencies,
): Promise<void> {
  try {
    requireAuth(deps);
  } catch (error) {
    if (options.json)
      handleCodeNavCommandError(error, true, formatMappedErrorForTerminal);
    throw error;
  }

  if (options.selector !== undefined || !options.repoUrl) {
    let request: ReturnType<typeof prepareRead> | undefined;
    try {
      request = prepareRead(firstArg, secondArg, options);
      const {
        locator,
        selector,
        range,
        wait,
        exactRequest,
        requestedFilePath,
      } = request;
      const spinner = startSpinner("Reading indexed content...", !options.json);
      const response = await deps.readService
        .read({
          target: locator.target,
          ...(locator.path
            ? { path: exactRequest?.filePath ?? locator.path }
            : {}),
          ...(selector !== undefined ? { selector } : {}),
          ...(range.startLine !== undefined
            ? { startLine: range.startLine }
            : {}),
          ...(range.endLine !== undefined ? { endLine: range.endLine } : {}),
          waitTimeoutMs: wait,
        })
        .finally(() => spinner.stop());
      if (exactRequest) {
        if (response.source !== "code") {
          throw new MalformedCodeNavigationResponseError(
            "Malformed response from code navigation service.",
          );
        }
        const servedSha = response.result.targetResolution?.served?.commitSha;
        // Current repository-page IDs append the file path to a pinned SHA.
        // The code-target parser treats that suffix as part of the ref.
        const snapshotPageId =
          /@[a-f0-9]{40}\//i.test(locator.target) &&
          locator.target.endsWith(`/${requestedFilePath}`);
        const payload = buildReadFileSuccessPayload(response.result, {
          registry: exactRequest.target.registry
            ? toPkgseerRegistryLowercase(exactRequest.target.registry)
            : undefined,
          name: exactRequest.target.packageName,
          repoUrl: exactRequest.target.repoUrl,
          gitRef: snapshotPageId ? servedSha : exactRequest.target.gitRef,
          requestedFilePath,
        });
        if (options.json) console.log(JSON.stringify(payload));
        else {
          if (!options.verbose)
            for (const note of buildSourceCorrespondenceNotes(
              payload.targetResolution,
            ))
              console.error(
                wrapTerminalProse(note, process.stderr.columns).join("\n"),
              );
          process.stdout.write(
            formatReadFileTerminal(payload, {
              width: process.stdout.columns,
              useColors: shouldUseColors(),
              verbose: options.verbose,
            }),
          );
        }
        return;
      }
      const rendered = formatReadResult(
        response,
        {
          target: locator.target,
          width: process.stdout.columns,
          selector,
          path: locator.path,
          verbose: options.verbose,
          useColors: shouldUseColors(),
          endLine: range.endLine,
        },
        options.json ? "cli-json" : "cli-text",
      );
      if (options.json) console.log(rendered);
      else {
        if (!options.verbose && response.source === "code")
          for (const note of buildSourceCorrespondenceNotes(
            response.result.targetResolution,
          ))
            console.error(
              wrapTerminalProse(note, process.stderr.columns).join("\n"),
            );
        process.stdout.write(rendered);
      }
      return;
    } catch (error) {
      handleReadError(error, options, request);
    }
  }

  // Explicit repo mode keeps the existing single-path positional contract.
  return pkgReadAction(firstArg, secondArg, options, deps);
}

export function registerReadCommand(program: Command): Command {
  return program
    .command("read")
    .summary("Read an indexed file, code symbol, or docs section")
    .description(
      `Read known symbols directly with \`--selector\`. Compact targets also support \`target#symbol\`; HTTPS URL fragments without a selector or path select docs. For code symbols, include only a known declaration file. Follow helpers/re-exports when their behavior matters; reuse definitions. After failed resolution, read a returned range or literal-grep the exact identifier. Bounds do not disambiguate symbols.

Use \`--lines N\` for one line or \`N-M\` for a range. Cover the needed declaration/section rather than repeatedly extending small windows. Hosted docs are mutable; repository docs address snapshots. Preserve docs locators. Docs URL fragments select the full subtree; explicit bounds override heading selection. Use list for directories.`,
    )
    .argument(
      "[target-or-path]",
      "Docs/site target, page ID, or package/repository target; with --repo-url, the file path",
    )
    .argument(
      "[path]",
      "Exact file path within a package/repository, or page path within a site",
    )
    .option("--repo-url <url>", "Repository URL addressing")
    .option("--git-ref <ref>", "Git ref for --repo-url (code only)")
    .option(
      "--selector <name>",
      "Code symbol or logical documentation heading ID",
    )
    .option(
      "--literal-path",
      "Treat the entire path as literal; do not parse a :line suffix",
    )
    .option("--lines <range>", "N, N-M, N-, or -M (1-based, inclusive)")
    .option("--start <n>", "Starting line (alternative to --lines)")
    .option("--end <n>", "Ending line (alternative to --lines)")
    .option(
      "--wait <ms>",
      `Indexing wait in ms (0-${MAX_WAIT_TIMEOUT_MS}, default ${DEFAULT_WAIT_TIMEOUT_MS})`,
    )
    .option("-v, --verbose", "Show metadata and line numbers")
    .option("--json", "Emit the JSON envelope")
    .action(
      async (
        target: string | undefined,
        path: string | undefined,
        options: PkgReadCommandOptions,
      ) => {
        const deps = await createContainer();
        await readAction(target, path, options, deps);
      },
    );
}

function prepareRead(
  firstArg: string | undefined,
  secondArg: string | undefined,
  options: PkgReadCommandOptions,
): {
  locator: ReturnType<typeof resolveReadLocator>;
  selector: string | undefined;
  range: ReturnType<typeof resolveLineRange>;
  wait: number;
  exactRequest: ReturnType<typeof buildCliReadFileParams>["params"] | undefined;
  exactFile: boolean;
  requestedFilePath: string;
} {
  let requestedFilePath = "";

  let exactRequest:
    | ReturnType<typeof buildCliReadFileParams>["params"]
    | undefined;

  const selector = options.selector;
  if (selector !== undefined && !selector.trim())
    throw new InvalidPackageSpecError("--selector must be nonblank.");
  if (!options.repoUrl && options.gitRef !== undefined) {
    throw new InvalidPackageSpecError(
      "Provide either a compact target or --repo-url with optional --git-ref, not both.",
    );
  }
  if (options.repoUrl && secondArg !== undefined) {
    throw new InvalidPackageSpecError(
      "In --repo-url mode, pass at most one <path> positional.",
    );
  }
  if (options.repoUrl !== undefined) parseRepositoryTargetSpec(options.repoUrl);
  const target = options.repoUrl
    ? `${options.repoUrl}${options.gitRef ? `@${options.gitRef}` : ""}`
    : (firstArg ?? "");
  const path = options.repoUrl ? firstArg : secondArg;
  const locator = resolveReadLocator(target, path);
  if (selector !== undefined) {
    if (/\p{Cc}/u.test(selector))
      throw new InvalidPackageSpecError(
        "Selector cannot contain control characters.",
      );
    if (locator.target.includes("#"))
      throw new InvalidPackageSpecError(
        "Provide selector or a target fragment, not both.",
      );
  }

  const exactFile =
    selector === undefined &&
    locator.path !== undefined &&
    !locator.target.includes("#") &&
    !isSiteReadTarget(locator.target);
  const pathWithRange =
    exactFile && locator.path
      ? options.literalPath
        ? { filePath: locator.path }
        : parsePathWithOptionalRange(locator.path)
      : undefined;
  if (pathWithRange) requestedFilePath = pathWithRange.filePath;
  if (
    !exactFile &&
    options.lines !== undefined &&
    (options.start !== undefined || options.end !== undefined)
  ) {
    throw new InvalidPackageSpecError(
      "Use --lines or --start / --end, not both.",
    );
  }
  const range = pathWithRange
    ? resolveLineRange(options, pathWithRange)
    : options.lines !== undefined
      ? parseLinesOption(options.lines)
      : {
          startLine: parseIntCliOption(
            options.start,
            "--start",
            1,
            MAX_READ_LINE,
          ),
          endLine: parseIntCliOption(options.end, "--end", 1, MAX_READ_LINE),
        };
  if (!exactFile) validateReadRange(range.startLine, range.endLine);
  const wait = normalizeReadWaitTimeoutMs(
    parseIntCliOption(options.wait, "--wait", 0, MAX_WAIT_TIMEOUT_MS),
  );
  if (pathWithRange) {
    const exactTarget = resolveCliCodeNavTarget(locator.target, {});
    const build = buildCliReadFileParams({
      target: exactTarget,
      filePath: pathWithRange.filePath,
      startLine: range.startLine,
      endLine: range.endLine,
      waitTimeoutMs: wait,
    });
    exactRequest = build.params;
    requestedFilePath = exactRequest.filePath;
  }
  return {
    locator,
    selector,
    range,
    wait,
    exactRequest,
    exactFile,
    requestedFilePath,
  };
}

function handleReadError(
  error: unknown,
  options: PkgReadCommandOptions,
  request?: ReturnType<typeof prepareRead>,
): never {
  const requestedTarget = request?.locator.target;
  const requestedFilePath = request?.requestedFilePath ?? "";
  const exactFile = request?.exactFile;
  if (exactFile) {
    handleCodeNavCommandError(
      error,
      options.json ?? false,
      (mapped) =>
        formatFileErrorWithFilesHint(mapped, {
          target: requestedTarget,
          operation: "read",
        }),
      1,
      (mapped) =>
        withIndexingRetryAction(
          withCliReadFileRecovery(mapped, requestedFilePath),
          "read",
          "cli",
          { maxWaitMs: MAX_READ_RETRY_WAIT_MS },
        ),
    );
  }
  const docsError = mapPackageIntelligenceError(error);
  const mapped = withIndexingRetryAction(
    docsError.code !== "UNKNOWN" ? docsError : mapCodeNavigationError(error),
    "read",
    "cli",
    { maxWaitMs: MAX_READ_RETRY_WAIT_MS },
  );
  recordCliErrorClassification(
    docsError.code !== "UNKNOWN" ? "pkg-intel" : "code-nav",
    error,
    mapped,
  );
  if (options.json)
    console.error(JSON.stringify(buildCliMappedErrorPayload(mapped)));
  else
    console.error(
      mapped.code === "INDEXING"
        ? formatIndexingError(mapped, {
            target: requestedTarget,
            operation: "read",
          })
        : formatMappedErrorForTerminal(mapped),
    );
  process.exit(1);
}

export function validateReadBeforeAction(command: Command): void {
  const [first, second] = command.processedArgs as [
    string | undefined,
    string | undefined,
  ];
  const options = command.opts<PkgReadCommandOptions>();
  if (options.selector === undefined && options.repoUrl) {
    validatePkgReadBeforeAction(command);
    return;
  }
  try {
    prepareRead(first, second, options);
  } catch (error) {
    handleReadError(error, options);
  }
}

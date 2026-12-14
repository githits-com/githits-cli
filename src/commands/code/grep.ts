import type { CodeNavigationService } from "@githits/core-internal";
import { toPkgseerRegistryLowercase } from "@githits/core-internal";
import {
  buildGrepRepoParams,
  buildGrepRepoSuccessPayload,
  DEFAULT_WAIT_TIMEOUT_MS,
  formatGrepRepoTerminal,
  GREP_REPO_PATTERN_NOTE,
  GREP_REPO_SYMBOL_FIELDS_NOTE,
  type GrepRepoRequestBuildResult,
  type GrepRepoRequestInput,
  InvalidPackageSpecError,
  MAX_WAIT_TIMEOUT_MS,
  requireAuth,
  shouldUseColors,
} from "@githits/mcp/internal";
import type { Command } from "commander";
import { startSpinner } from "../../shared/spinner.js";
import { SPINNER_MESSAGES } from "../../shared/spinner-messages.js";
import {
  formatFileErrorWithFilesHint,
  handleCodeNavCommandError,
  parseIntCliOption,
  resolveCliCodeNavTarget,
  withCliGrepFileRecovery,
} from "./code-nav-cli-helpers.js";

export interface PkgGrepCommandOptions {
  repoUrl?: string;
  gitRef?: string;
  path?: string;
  glob?: string[];
  ext?: string[];
  regex?: boolean;
  caseSensitive?: boolean;
  context?: string;
  beforeContext?: string;
  afterContext?: string;
  limit?: string;
  perFileLimit?: string;
  excludeDocs?: boolean;
  excludeTests?: boolean;
  cursor?: string;
  symbolField?: string[];
  wait?: string;
  verbose?: boolean;
  json?: boolean;
}

export interface PkgGrepCommandDependencies {
  codeNavigationService: CodeNavigationService | undefined;
  codeNavigationUrl: string | undefined;
  hasValidToken: boolean;
  mcpUrl: string;
}

export async function pkgGrepAction(
  first: string | undefined,
  second: string | undefined,
  third: string | undefined,
  options: PkgGrepCommandOptions,
  deps: PkgGrepCommandDependencies,
): Promise<void> {
  let requestedTarget: string | undefined;

  try {
    requireAuth(deps);
  } catch (error) {
    if (options.json) {
      handleCodeNavCommandError(error, true, formatFileErrorWithFilesHint, 2);
    }
    throw error;
  }

  try {
    if (!deps.codeNavigationUrl || !deps.codeNavigationService) {
      throw new InvalidPackageSpecError(
        "Code navigation is not configured for this environment.",
      );
    }

    const prepared = preparePkgGrep(first, second, third, options);
    const { target, build, pathPrefix, contextLines } = prepared;
    requestedTarget = prepared.requestedTarget;
    const spinner = startSpinner(SPINNER_MESSAGES.code, !options.json);
    const result = await deps.codeNavigationService
      .grepRepo(build.params)
      .finally(() => spinner.stop());

    const payload = buildGrepRepoSuccessPayload(result, {
      contextClamping: build.contextClamping,
      registry: target.registry
        ? toPkgseerRegistryLowercase(target.registry)
        : undefined,
      name: target.packageName,
      repoUrl: target.repoUrl,
      gitRef: target.gitRef,
      pattern: build.params.pattern,
      patternType: build.params.patternType === "REGEX" ? "regex" : "literal",
      caseSensitive: build.params.caseSensitive ?? false,
      path: options.path,
      pathPrefix,
      globs: options.glob,
      extensions: options.ext,
      contextLines,
      contextLinesBefore: build.params.contextLinesBefore ?? 0,
      contextLinesAfter: build.params.contextLinesAfter ?? 0,
      maxMatches: build.params.maxMatches ?? 50,
      maxMatchesPerFile: build.params.maxMatchesPerFile,
      cursor: options.cursor,
      symbolFields: build.params.symbolFields,
      excludeDocFiles: build.params.excludeDocFiles,
      excludeTestFiles: build.params.excludeTestFiles,
      explicit: build.explicit,
    });

    if (options.json) {
      console.log(JSON.stringify(payload));
      if (payload.totalMatches === 0) process.exitCode = 1;
      return;
    }

    const rendered = formatGrepRepoTerminal(payload, {
      width: process.stderr.columns,
      useColors: shouldUseColors(),
      verbose: options.verbose ?? false,
      headingStyle:
        (process.stdout.isTTY ?? false) && !(options.verbose ?? false),
      withContext:
        (build.params.contextLinesBefore ?? 0) > 0 ||
        (build.params.contextLinesAfter ?? 0) > 0,
    });
    process.stdout.write(rendered.stdout);
    if (rendered.stderr) process.stderr.write(rendered.stderr);
    if (payload.totalMatches === 0) process.exitCode = 1;
  } catch (error) {
    handleCodeNavCommandError(
      error,
      options.json ?? false,
      (mapped) =>
        formatFileErrorWithFilesHint(mapped, { target: requestedTarget }),
      2,
      withCliGrepFileRecovery,
    );
  }
}

function resolvePositionals(
  first: string | undefined,
  second: string | undefined,
  third: string | undefined,
  hasRepoUrl: boolean,
): {
  spec: string | undefined;
  pattern: string | undefined;
  pathPrefix: string | undefined;
} {
  if (hasRepoUrl) {
    if (third !== undefined) {
      throw new InvalidPackageSpecError(
        "In --repo-url mode, pass only <pattern> [path-prefix] — the package spec is replaced by --repo-url.",
      );
    }
    return { spec: undefined, pattern: first, pathPrefix: second };
  }
  if (first !== undefined && second === undefined) {
    throw new InvalidPackageSpecError(
      "In spec mode, pass at least <spec> <pattern>. If you meant to target a repository instead, pass --repo-url <url> with optional --git-ref <ref>.",
    );
  }
  return { spec: first, pattern: second, pathPrefix: third };
}

function collectRepeatable(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

/**
 * Translate CLI-reachable MCP validation wording. Anchored and exact
 * replacements leave user values echoed after `Got:` unchanged.
 */
function buildCliGrepParams(
  input: GrepRepoRequestInput,
): GrepRepoRequestBuildResult {
  try {
    return buildGrepRepoParams(input);
  } catch (error) {
    if (!(error instanceof InvalidPackageSpecError)) throw error;
    const rewritten = error.message
      .replace(/^`pattern`/, "`<pattern>`")
      .replace(/`globs`/g, "`--glob`")
      .replace(/`extensions`/g, "`--ext`")
      .replace(/^`symbol_fields`/, "`--symbol-field`")
      .replace("use `list` instead.", "use `githits list <target>` instead.");
    if (rewritten === error.message) throw error;
    throw new InvalidPackageSpecError(rewritten);
  }
}

const CLI_GREP_PATTERN_NOTE = GREP_REPO_PATTERN_NOTE.replace(
  "pass case_sensitive: true",
  "pass --case-sensitive",
)
  .replace(
    "(`path`, `path_prefix`, `globs`)",
    "(--path, [path-prefix], --glob)",
  )
  .replace(
    "Use `extensions` to intersect further.",
    "Use --ext to intersect further.",
  );

const PKG_GREP_DESCRIPTION = `Deterministic text grep over indexed dependency and repository source files.

${CLI_GREP_PATTERN_NOTE}
Use \`githits search\` for discovery; use \`githits code grep\` when you know the text or regex to match.

Addressing: <target> accepts registry:name[@version], github:org/repo[@ref], codeberg:owner/repo[@ref], gitlab:group[/subgroup...]/project[@ref],
launchpad:~owner/+git/repo[@ref], launchpad:~owner/project/+git/repo[@ref],
or launchpad:~owner/distro/+source/source/+git/repo[@ref] (lp:PROJECT also accepted).
Full HTTPS repository URLs are accepted on github.com, codeberg.org, gitlab.com, git.launchpad.net, code.launchpad.net, git.kernel.org or public *.googlesource.com hosts.
For kernel.org use https://git.kernel.org/pub/scm/<namespace...>/<project>.git with optional @ref.
Googlesource uses full HTTPS targets only; project case is preserved and ports are rejected.
Launchpad also accepts lp:PROJECT and owner-scoped or distribution-source defaults.
HTTPS code.launchpad.net and git.launchpad.net accept the same paths;
git://git.launchpad.net requires a complete owner-qualified path.
GitHub also accepts github.com/org/repo and HTTP. Alternatively, use --repo-url
<url> [--git-ref <ref>]. Omitted package version means latest release.
In target mode pass <target> <pattern> [path-prefix]; in --repo-url mode pass only <pattern> [path-prefix].

[path-prefix] matches the same literal prefix semantics as \`githits code files\`.
Use --path for one exact file, repeatable --glob for glob narrowing, and
repeatable --ext for extension filtering.

If an exact --path is missing, excluded, or cannot be verified by the source
inventory, use \`githits list <target>\` to inspect the indexed paths.

Default output is \`file:line:text\`, pipe-friendly like grep. Use -C / -A / -B
for context, --verbose for grouped output, and --cursor to continue a paginated
grep run. --symbol-field hydrates enclosing symbol metadata (appears under each
match in --verbose output; full payload in --json).`;

export function registerCodeGrepCommand(pkgCommand: Command): Command {
  return pkgCommand
    .command("grep")
    .summary("Deterministic text grep over indexed dependency source")
    .description(PKG_GREP_DESCRIPTION)
    .argument(
      "[spec-or-pattern]",
      "Target mode: package spec or repo shorthand. With --repo-url: the pattern.",
    )
    .argument(
      "[pattern-or-prefix]",
      "Spec mode: the pattern. Repo mode: optional path-prefix.",
    )
    .argument(
      "[path-prefix]",
      "Spec mode only: optional path-prefix. Ignored with --repo-url.",
    )
    .option(
      "--repo-url <url>",
      "Repository URL addressing (defaults to the repo default branch)",
    )
    .option(
      "--git-ref <ref>",
      "Optional tag, commit, branch, or HEAD for --repo-url.",
    )
    .option("--path <path>", "Exact file path to grep")
    .option(
      "--glob <glob>",
      "Glob scope (repeatable)",
      collectRepeatable,
      [] as string[],
    )
    .option(
      "--ext <ext>",
      "Extension filter without leading dot (repeatable)",
      collectRepeatable,
      [] as string[],
    )
    .option("--regex", "Interpret the pattern as RE2 regex")
    .option("--case-sensitive", "Enable exact case-sensitive matching")
    .option(
      "-C, --context <n>",
      "Context lines before and after each match (nonnegative integer; capped at 10)",
    )
    .option(
      "-B, --before-context <n>",
      "Context lines before each match (nonnegative integer; capped at 10)",
    )
    .option(
      "-A, --after-context <n>",
      "Context lines after each match (nonnegative integer; capped at 10)",
    )
    .option("--exclude-docs", "Skip files classified as documentation")
    .option("--exclude-tests", "Skip files classified as tests")
    .option(
      "--limit <n>",
      "Max matches to return on this page (1-1000, default 50)",
    )
    .option(
      "--per-file-limit <n>",
      "Cap matches per file within this page (0-1000, defaults to --limit; 0 = unlimited)",
    )
    .option(
      "--cursor <cursor>",
      "Opaque nextCursor from a previous grep result",
    )
    .option(
      "--symbol-field <field>",
      `Repeatable; surfaces in --json and under each --verbose match. ${GREP_REPO_SYMBOL_FIELDS_NOTE}`,
      collectRepeatable,
      [] as string[],
    )
    .option(
      "--wait <ms>",
      `Indexing wait in ms (0-${MAX_WAIT_TIMEOUT_MS}, default ${DEFAULT_WAIT_TIMEOUT_MS})`,
    )
    .option("-v, --verbose", "Render grouped output with file headers")
    .option("--json", "Emit the JSON envelope")
    .action(
      async (
        arg1: string | undefined,
        arg2: string | undefined,
        arg3: string | undefined,
        options: PkgGrepCommandOptions,
      ) => {
        const { createContainer } = await import("../../container.js");
        const deps = await createContainer();
        await pkgGrepAction(arg1, arg2, arg3, options, {
          codeNavigationService: deps.codeNavigationService,
          codeNavigationUrl: deps.codeNavigationUrl,
          hasValidToken: deps.hasValidToken,
          mcpUrl: deps.mcpUrl,
        });
      },
    );
}

function preparePkgGrep(
  first: string | undefined,
  second: string | undefined,
  third: string | undefined,
  options: PkgGrepCommandOptions,
): {
  target: ReturnType<typeof resolveCliCodeNavTarget>;
  build: ReturnType<typeof buildCliGrepParams>;
  pathPrefix: string | undefined;
  contextLines: number | undefined;
  requestedTarget: string | undefined;
} {
  const hasRepoUrl = Boolean(options.repoUrl);
  const { spec, pattern, pathPrefix } = resolvePositionals(
    first,
    second,
    third,
    hasRepoUrl,
  );

  if (pattern === undefined) {
    throw new InvalidPackageSpecError(
      "A <pattern> argument is required — pass the text to search for.",
    );
  }

  const target = resolveCliCodeNavTarget(spec, options);
  const contextLines = parseIntCliOption(
    options.context,
    "--context",
    0,
    Number.MAX_SAFE_INTEGER,
  );
  const beforeContext = parseIntCliOption(
    options.beforeContext,
    "--before-context",
    0,
    Number.MAX_SAFE_INTEGER,
  );
  const afterContext = parseIntCliOption(
    options.afterContext,
    "--after-context",
    0,
    Number.MAX_SAFE_INTEGER,
  );
  const maxMatches = parseIntCliOption(options.limit, "--limit", 1, 1000);
  const maxMatchesPerFile = parseIntCliOption(
    options.perFileLimit,
    "--per-file-limit",
    0,
    1000,
  );
  const wait = parseIntCliOption(
    options.wait,
    "--wait",
    0,
    MAX_WAIT_TIMEOUT_MS,
  );

  const build = buildCliGrepParams({
    target,
    pattern,
    path: options.path,
    pathPrefix,
    globs: options.glob,
    extensions: options.ext,
    patternType: options.regex ? "regex" : undefined,
    caseSensitive: options.caseSensitive,
    excludeDocFiles: options.excludeDocs,
    excludeTestFiles: options.excludeTests,
    contextLines,
    contextLinesBefore: beforeContext,
    contextLinesAfter: afterContext,
    maxMatches,
    maxMatchesPerFile,
    cursor: options.cursor,
    symbolFields: options.symbolField,
    waitTimeoutMs: wait,
  });
  return {
    target,
    build,
    pathPrefix,
    contextLines,
    requestedTarget: spec ?? options.repoUrl,
  };
}

export function validatePkgGrepBeforeAction(command: Command): void {
  const [first, second, third] = command.processedArgs as [
    string | undefined,
    string | undefined,
    string | undefined,
  ];
  const options = command.opts<PkgGrepCommandOptions>();
  try {
    preparePkgGrep(first, second, third, options);
  } catch (error) {
    handleCodeNavCommandError(
      error,
      options.json ?? false,
      formatFileErrorWithFilesHint,
      2,
      withCliGrepFileRecovery,
    );
  }
}

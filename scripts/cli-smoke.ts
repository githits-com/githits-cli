import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildCliDocsReadCommand,
  shellQuoteExact,
} from "@githits/mcp/internal";
import {
  assertSinglePackageOverview,
  isResolveDirectTargetUnwarned,
} from "@githits/mcp/smoke-test";
import exampleDisplayContract from "../packages/core-internal/src/services/fixtures/example-display-contract.json";
import { advisoryRecordUrl } from "../packages/mcp/src/shared/package-vulnerabilities-response.js";
import { runAuthLifecycleSmoke } from "./cli-smoke-auth.ts";
import { runLoginSmoke } from "./cli-smoke-login.ts";
import { readMcpContract, withMcpClient } from "./mcp-call.ts";
import {
  createIsolatedSmokeEnvironment,
  createScopedSmokeEnvironment,
  smokeApiUrls,
  writeSmokeConfig,
} from "./smoke-environment.ts";
import {
  appendCliArgs,
  type CliLaunchTarget,
  formatCliLaunchTarget,
  forwardedCliEntryArgs,
  parseCliLaunchTarget,
  SOURCE_CLI_LAUNCH_TARGET,
} from "./smoke-launch-target.ts";
import {
  formatCliCommand,
  mapWithConcurrency,
  printSmokeTimingSummary,
  trackSmokeStep,
} from "./smoke-telemetry.ts";

interface CommandResult {
  command: string[];
  exitCode: number;
  stdout: string;
  stderr: string;
}

interface ErrorEnvelope {
  error: string;
  code: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

export interface CliSmokeOptions {
  mode: "live" | "unauthenticated";
  target: CliLaunchTarget;
  caseName?:
    | "pkg_info"
    | "pkg_deps"
    | "pkg_vulns"
    | "pkg_changelog"
    | "pkg_upgrade_review"
    | "resolve_target"
    | "get_example"
    | "grep"
    | "read"
    | "list"
    | "search"
    | "code_diff"
    | "auth";
  compare?: CliLaunchTarget;
}

export type CliLiveCohortStatus = "passed" | "skipped";

export function formatCliLiveCohortSummary(
  stable: CliLiveCohortStatus,
): string {
  return stable === "passed"
    ? "CLI smoke passed: stable live cohort passed"
    : "CLI smoke skipped: stable live cohort skipped (AUTH_REQUIRED)";
}

interface JsonParityFixture {
  name: string;
  cliArgs: string[];
  mcpTool: string;
  mcpArgs: Record<string, unknown>;
  expectedStatus?: string;
  pinnedTarget?: string;
}

const DEFAULT_TEXT_LIMIT = 20_000;
const TARGET_DETAIL_STATE_PATTERN =
  /^ {2}(?:(?:indexing|searched|available|unavailable|using):|(?:ready|pending|provisional|older snapshot)$|(?:not found|unresolved|version unavailable|repository ref unresolved|(?:package|repository|site|target) (?:not found|unresolved)):)/;
const JSON_PARITY_CONCURRENCY = 2;
const SMOKE_PACKAGE_SPEC = "npm:express@5.2.1";
const SMOKE_TRANSITIVE_VULNERABILITY_SPEC = "npm:express@4.17.1";
let cliLaunchTarget = SOURCE_CLI_LAUNCH_TARGET;

export const EXPECTED_STABLE_TOP_LEVEL_COMMANDS = [
  "init",
  "uninstall",
  "login",
  "logout",
  "mcp",
  "example",
  "research",
  "resolve",
  "doctor",
  "settings",
  "read",
  "list",
  "grep",
  "vulns",
  "search",
  "search-status",
  "code",
  "pkg",
  "docs",
  "auth",
] as const;

export const EXPECTED_NATIVE_TOP_LEVEL_COMMANDS =
  EXPECTED_STABLE_TOP_LEVEL_COMMANDS.filter((name) => name !== "docs");

/** Backwards-compatible name for the exact stable baseline command set. */
export const EXPECTED_TOP_LEVEL_COMMANDS = EXPECTED_STABLE_TOP_LEVEL_COMMANDS;

export const JSON_PARITY_FIXTURES: JsonParityFixture[] = [
  {
    name: "resolve_target",
    cliArgs: ["resolve", "express", "--json"],
    mcpTool: "resolve_target",
    mcpArgs: { name: "express", format: "json" },
  },
  {
    name: "pkg_info",
    cliArgs: ["pkg", "info", "npm:express", "--json"],
    mcpTool: "pkg_info",
    mcpArgs: { target: "npm:express", format: "json" },
    pinnedTarget: SMOKE_PACKAGE_SPEC,
  },
  {
    name: "pkg_info_selected_release",
    cliArgs: ["pkg", "info", "npm:express@4.21.2", "--json"],
    mcpTool: "pkg_info",
    mcpArgs: { target: "npm:express@4.21.2", format: "json" },
    pinnedTarget: "npm:express@4.21.2",
  },
  {
    name: "pkg_info_cargo",
    cliArgs: ["pkg", "info", "cargo:serde", "--json"],
    mcpTool: "pkg_info",
    mcpArgs: { target: "cargo:serde", format: "json" },
    pinnedTarget: "cargo:serde@1.0.228",
  },
  {
    name: "pkg_deps",
    cliArgs: ["pkg", "deps", "npm:express", "--json"],
    mcpTool: "pkg_deps",
    mcpArgs: { target: "npm:express", format: "json" },
  },
  {
    name: "pkg_deps_issues",
    cliArgs: ["pkg", "deps", "npm:express", "--issues", "--json"],
    mcpTool: "pkg_deps",
    mcpArgs: {
      target: "npm:express",
      include_issues: true,
      format: "json",
    },
  },
  {
    name: "pkg_vulns",
    cliArgs: ["pkg", "vulns", "npm:express", "--json"],
    mcpTool: "pkg_vulns",
    mcpArgs: { target: "npm:express", format: "json" },
  },
  {
    name: "pkg_changelog",
    cliArgs: ["pkg", "changelog", "npm:express", "--limit", "1", "--json"],
    mcpTool: "pkg_changelog",
    mcpArgs: {
      target: "npm:express",
      limit: 1,
      format: "json",
    },
  },
  {
    name: "pkg_upgrade_review",
    cliArgs: [
      "pkg",
      "upgrade-review",
      "npm:express@5.0.0",
      "--to",
      "5.2.1",
      "--no-transitive-security",
      "--json",
    ],
    mcpTool: "pkg_upgrade_review",
    mcpArgs: {
      registry: "npm",
      package_name: "express",
      current_version: "5.0.0",
      target_version: "5.2.1",
      skip_transitive_security: true,
      format: "json",
    },
  },
  {
    name: "list_package",
    cliArgs: [
      "list",
      SMOKE_PACKAGE_SPEC,
      "package.json",
      "--limit",
      "1",
      "--json",
    ],
    mcpTool: "list",
    mcpArgs: {
      target: SMOKE_PACKAGE_SPEC,
      paths: ["package.json"],
      limit: 1,
      format: "json",
    },
  },
  {
    name: "list_site",
    cliArgs: [
      "list",
      "site:expressjs.com",
      "en/resources/",
      "--limit",
      "20",
      "--json",
    ],
    mcpTool: "list",
    mcpArgs: {
      target: "site:expressjs.com",
      paths: ["en/resources/"],
      limit: 20,
      format: "json",
    },
  },
  {
    name: "read",
    cliArgs: [
      "read",
      SMOKE_PACKAGE_SPEC,
      "package.json",
      "--lines",
      "1-5",
      "--json",
    ],
    mcpTool: "read",
    mcpArgs: {
      target: SMOKE_PACKAGE_SPEC,
      path: "package.json",
      start_line: 1,
      end_line: 5,
      format: "json",
    },
  },
  {
    name: "read_single_line",
    cliArgs: [
      "read",
      SMOKE_PACKAGE_SPEC,
      "package.json",
      "--lines",
      "2",
      "--json",
    ],
    mcpTool: "read",
    mcpArgs: {
      target: SMOKE_PACKAGE_SPEC,
      path: "package.json",
      start_line: 2,
      end_line: 2,
      format: "json",
    },
  },
  {
    name: "read_selector_code_miss",
    expectedStatus: "NOT_FOUND",
    cliArgs: [
      "read",
      SMOKE_PACKAGE_SPEC,
      "package.json",
      "--selector",
      "main",
      "--json",
    ],
    mcpTool: "read",
    mcpArgs: {
      target: SMOKE_PACKAGE_SPEC,
      path: "package.json",
      selector: "main",
      format: "json",
    },
  },
  {
    name: "read_symbol_fragment",
    cliArgs: ["read", `${SMOKE_PACKAGE_SPEC}#createApplication`, "--json"],
    mcpTool: "read",
    mcpArgs: {
      target: `${SMOKE_PACKAGE_SPEC}#createApplication`,
      format: "json",
    },
  },
  {
    name: "read_symbol_selector",
    cliArgs: [
      "read",
      SMOKE_PACKAGE_SPEC,
      "--selector",
      "createApplication",
      "--json",
    ],
    mcpTool: "read",
    mcpArgs: {
      target: SMOKE_PACKAGE_SPEC,
      selector: "createApplication",
      format: "json",
    },
  },
  {
    name: "read_docs_fragment",
    cliArgs: [
      "read",
      "https://expressjs.com/en/5x/starter/basic-routing/#overview",
      "--json",
    ],
    mcpTool: "read",
    mcpArgs: {
      target: "https://expressjs.com/en/5x/starter/basic-routing/#overview",
      format: "json",
    },
  },
  {
    name: "read_site_path",
    cliArgs: [
      "read",
      "site:expressjs.com",
      "en/resources",
      "--lines",
      "1-5",
      "--json",
    ],
    mcpTool: "read",
    mcpArgs: {
      target: "site:expressjs.com",
      path: "en/resources",
      start_line: 1,
      end_line: 5,
      format: "json",
    },
  },
  {
    name: "read_selector_docs",
    cliArgs: [
      "read",
      "https://expressjs.com/llms/api-5x.txt",
      "--selector",
      "expressjson",
      "--json",
    ],
    mcpTool: "read",
    mcpArgs: {
      target: "https://expressjs.com/llms/api-5x.txt",
      selector: "expressjson",
      format: "json",
    },
  },
  {
    name: "grep",
    cliArgs: [
      "grep",
      "express",
      SMOKE_PACKAGE_SPEC,
      "--path",
      "package.json",
      "--limit",
      "1",
      "--json",
    ],
    mcpTool: "grep",
    mcpArgs: {
      targets: [
        {
          target: SMOKE_PACKAGE_SPEC,
          path_selectors: [{ kind: "exact", value: "package.json" }],
        },
      ],
      pattern: "express",
      max_matches: 1,
      format: "json",
    },
  },
];

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

export function parseCliSmokeArgs(
  argv: readonly string[],
  cwd = process.cwd(),
): CliSmokeOptions {
  const parsed = parseCliLaunchTarget(argv, cwd);
  let mode: CliSmokeOptions["mode"] = "live";
  let modeSpecified = false;
  let caseName: CliSmokeOptions["caseName"];
  let compare: CliLaunchTarget | undefined;

  for (let index = 0; index < parsed.remainingArgs.length; index += 1) {
    const value = parsed.remainingArgs[index];
    if (value === "--case") {
      const requested = parsed.remainingArgs[index + 1];
      if (
        caseName ||
        (requested !== "auth" &&
          requested !== "pkg_info" &&
          requested !== "pkg_deps" &&
          requested !== "pkg_vulns" &&
          requested !== "pkg_changelog" &&
          requested !== "pkg_upgrade_review" &&
          requested !== "resolve_target" &&
          requested !== "get_example" &&
          requested !== "code_diff" &&
          requested !== "grep" &&
          requested !== "read" &&
          requested !== "list" &&
          requested !== "search")
      ) {
        throw new Error(
          "--case must specify auth, pkg_info, pkg_deps, pkg_vulns, pkg_changelog, pkg_upgrade_review, resolve_target, get_example, code_diff, grep, read, list, or search once",
        );
      }
      caseName = requested;
      index += 1;
      continue;
    }
    if (value === "--compare-cli-entry") {
      if (compare)
        throw new Error("--compare-cli-entry may only be specified once");
      const entry = parsed.remainingArgs[index + 1] ?? "";
      compare = parseCliLaunchTarget(["--cli-entry", entry], cwd).target;
      index += 1;
      continue;
    }
    if (value !== "--mode") {
      throw new Error(`Unknown CLI smoke option: ${value}`);
    }
    if (modeSpecified) throw new Error("--mode may only be specified once");
    const requestedMode = parsed.remainingArgs[index + 1];
    if (requestedMode !== "live" && requestedMode !== "unauthenticated") {
      throw new Error("--mode must be live or unauthenticated");
    }
    mode = requestedMode;
    modeSpecified = true;
    index += 1;
  }

  if (compare && (!caseName || parsed.target.kind !== "native")) {
    throw new Error(
      "--compare-cli-entry requires --case auth, pkg_info, pkg_deps, pkg_vulns, pkg_changelog, pkg_upgrade_review, resolve_target, get_example, code_diff, grep, read, list, or search and --cli-bin",
    );
  }
  return {
    mode:
      caseName === "get_example" && !modeSpecified ? "unauthenticated" : mode,
    target: parsed.target,
    ...(caseName && { caseName }),
    ...(compare && { compare }),
  };
}

export function buildMcpParityCommand(
  target: CliLaunchTarget,
  toolName: string,
  args: Record<string, unknown>,
): string[] {
  return [
    "bun",
    "run",
    fileURLToPath(new URL("./mcp-call.ts", import.meta.url)),
    ...forwardedCliEntryArgs(target),
    toolName,
    JSON.stringify(args),
  ];
}

export function parseRootHelpCommands(helpText: string): string[] {
  const commands: string[] = [];
  let inCommands = false;
  for (const line of helpText.split(/\r?\n/)) {
    if (!inCommands) {
      inCommands = line.trim() === "Commands:";
      continue;
    }
    if (line.trim() === "") break;
    const match = /^ {2}(\S+)/.exec(line);
    // Aliases count as commands so a reintroduced alias fails the exact set.
    for (const command of match?.[1]?.split("|") ?? []) {
      if (command && command !== "help") commands.push(command);
    }
  }
  return commands;
}

export function assertRootHelpStructure(
  helpText: string,
  expectedCommands: readonly string[] = EXPECTED_STABLE_TOP_LEVEL_COMMANDS,
): void {
  const actual = new Set(parseRootHelpCommands(helpText));
  const expected = new Set<string>(expectedCommands);
  const missing = [...expected].filter((command) => !actual.has(command));
  const unexpected = [...actual].filter((command) => !expected.has(command));
  assert(
    missing.length === 0 && unexpected.length === 0,
    `root help command mismatch; missing: ${missing.join(", ") || "none"}; unexpected: ${unexpected.join(", ") || "none"}`,
  );
}

function parseJson(text: string, context: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    throw new Error(`${context}: expected parseable JSON (${message})`);
  }
}

function assertRecord(
  value: unknown,
  context: string,
): asserts value is Record<string, unknown> {
  assert(
    value !== null && typeof value === "object" && !Array.isArray(value),
    `${context}: expected object`,
  );
}

function assertNotJson(text: string, context: string): void {
  try {
    JSON.parse(text);
  } catch {
    return;
  }
  throw new Error(`${context}: terminal output unexpectedly parsed as JSON`);
}

function assertCleanErrorEnvelope(
  text: string,
  context: string,
): ErrorEnvelope {
  const jsonLine = text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("{") && line.endsWith("}"));
  assert(jsonLine, `${context}: missing JSON error envelope`);
  const payload = parseJson(jsonLine, context);
  assertRecord(payload, context);
  assert(
    typeof payload.error === "string" && payload.error.length > 0,
    `${context}: missing error`,
  );
  assert(
    typeof payload.code === "string" && payload.code.length > 0,
    `${context}: missing code`,
  );
  assert(
    typeof payload.retryable === "boolean",
    `${context}: missing retryable`,
  );
  return payload as unknown as ErrorEnvelope;
}

function listTextFirstFile(text: string, context: string): string {
  const lines = text.split("\n");
  assert(
    lines[0] === "Sources:" && lines[1]?.startsWith("  - "),
    `${context}: missing Sources row`,
  );
  const actionIndex = lines.findIndex((line) =>
    line.startsWith("Read files: githits read --literal-path -- "),
  );
  assert(actionIndex > 1, `${context}: missing native read recipe`);
  const path = lines[actionIndex + 1];
  assert(path !== undefined && path.length > 0, `${context}: missing path`);
  return path;
}

function assertTerminalOutput(result: CommandResult, context: string): string {
  const text = assertCompleteTerminalOutput(result, context);
  assert(
    text.length < DEFAULT_TEXT_LIMIT,
    `${context}: terminal output too large (${text.length} chars)`,
  );
  return text;
}

function assertCompleteTerminalOutput(
  result: CommandResult,
  context: string,
): string {
  assert(
    result.exitCode === 0,
    `${context}: command failed (${result.exitCode})\n${result.stderr}`,
  );
  const text = result.stdout.trim();
  assert(text.length > 0, `${context}: expected stdout`);
  assertNotJson(text, context);
  return text;
}

export function assertSearchTerminalText(text: string, context: string): void {
  const sources =
    text.split("\nSources:\n")[1]?.split("\n\n")[0]?.replace(/\s+/g, " ") ?? "";
  assert(
    !/(?:\(|, )(?:code|symbols|docs|repository docs|hosted documentation|no results(?: on this page)?)(?:,|\))/.test(
      sources,
    ),
    `${context}: Sources contains redundant category or zero-hit qualifiers`,
  );

  const lines = text.split("\n");
  let pathOnlyBlock = false;
  for (const line of lines) {
    if (/^\[\d+\] /.test(line)) {
      pathOnlyBlock = /\[repo (?:code|doc), path match\]$/.test(line);
    } else if (pathOnlyBlock) {
      assert(
        !/^\s*>?\s*\d+ \|/.test(line),
        `${context}: path-only hit contains an arbitrary source snippet`,
      );
    }
  }
  const formatterLines = searchFormatterLines(lines);
  const formatterText = formatterLines.join("\n");
  const firstLine = lines[0]?.trim() ?? "";
  assert(firstLine.length > 0, `${context}: missing outcome first line`);
  assert(
    !firstLine.startsWith("Warning:") &&
      !firstLine.startsWith("search |") &&
      !firstLine.startsWith("search_status |"),
    `${context}: non-outcome text precedes search outcome`,
  );
  assert(
    /^(?:Found \d+ |No results? )/.test(firstLine),
    `${context}: missing outcome headline`,
  );
  assert(
    !formatterLines.some((line) => /^status\s*:/i.test(line.trim())),
    `${context}: duplicated lifecycle status line`,
  );
  assert(
    !formatterLines.some((line) => /^Search\s+\S+\s+\|/.test(line)),
    `${context}: separate Search <ref> session summary`,
  );
  const outcomeLines = formatterLines.filter((line) =>
    /^(?:Found \d+ |No results? )/.test(line),
  );
  assert(outcomeLines.length === 1, `${context}: duplicate outcome lines`);
  assert(
    !formatterText.includes("searchRef:") &&
      !formatterText.includes("searchRef="),
    `${context}: leaked searchRef detail`,
  );
  assert(
    !formatterText.includes("indexingRef"),
    `${context}: leaked indexingRef`,
  );
  assert(
    !formatterText.includes("freshnessReason"),
    `${context}: leaked freshnessReason`,
  );

  const forbiddenSections = [
    "Ready:",
    "Waiting:",
    "Available but not searched:",
    "Indexed alternatives:",
  ];
  for (const section of forbiddenSections) {
    assert(
      !formatterLines.some((line) => line.startsWith(section)),
      `${context}: legacy flat section ${section}`,
    );
  }
  assert(
    !formatterLines.some((line) => line === "Evidence may change."),
    `${context}: vague evidence policy prose`,
  );
  assert(
    !formatterLines.some((line) => line.startsWith("Do not repeat")),
    `${context}: repeat policy prose`,
  );
  assert(
    !formatterLines.some((line) => line.startsWith("Do not poll")),
    `${context}: poll policy prose`,
  );

  const footerLabels = ["Read:", "More results:", "Follow-up:"];
  const presentFooters = formatterLines.filter((line) =>
    footerLabels.includes(line),
  );
  assert(
    new Set(presentFooters).size === presentFooters.length,
    `${context}: duplicated footer section`,
  );
  assert(
    presentFooters.join() ===
      footerLabels.filter((label) => presentFooters.includes(label)).join(),
    `${context}: footer sections out of order`,
  );
  assert(
    !firstLine.includes("|") && !/partial|interim|ready|offset/.test(firstLine),
    `${context}: headline must contain only the outcome`,
  );
  const hasReadinessText = formatterLines.some((line) =>
    TARGET_DETAIL_STATE_PATTERN.test(line),
  );
  if (hasReadinessText) {
    assert(
      formatterLines.some((line) => /^-\s+\S/.test(line)),
      `${context}: readiness details must be grouped under a target`,
    );
  }

  const statusActions = formatterLines.filter((line) =>
    line.startsWith("  githits search-status "),
  );
  assert(
    statusActions.length <= 1,
    `${context}: expected at most one search-status action`,
  );
  const statusAction = statusActions[0];
  if (statusAction) {
    assert(
      formatterLines.includes("Follow-up:") &&
        formatterLines.indexOf("Follow-up:") <
          formatterLines.indexOf(statusAction),
      `${context}: status action must be in Follow-up`,
    );
    assert(
      /^ {2}githits search-status \S+ --wait \d+$/.test(statusAction),
      `${context}: invalid native status action`,
    );
  }
  assert(
    !formatterText.includes("search_ref="),
    `${context}: MCP search_ref syntax leaked into CLI output`,
  );
  assert(
    hasHumanSearchHitLocator(lines) ||
      hasTargetRecovery(formatterLines) ||
      formatterLines.includes("Follow-up:") ||
      formatterLines.includes("More results:"),
    `${context}: missing result follow-up or next action`,
  );
}

function hasTargetRecovery(lines: string[]): boolean {
  return lines.some((line, index) => {
    if (!/^ {2}(?:Fix|Try):\s+\S/.test(line)) return false;
    for (
      let previousIndex = index - 1;
      previousIndex >= 0;
      previousIndex -= 1
    ) {
      const previous = lines[previousIndex];
      if (!previous || previous.trim() === "") continue;
      if (/^-\s+\S/.test(previous)) return true;
      if (previous.startsWith("  ")) continue;
      return false;
    }
    return false;
  });
}

function hasHumanSearchHitLocator(lines: string[]): boolean {
  return lines.some((line, index) => {
    const docsMatch = /^\[\d+\]\s+(\S+)\s+\[docs page\]\s+(.+)$/.exec(line);
    if (docsMatch) {
      const pageId = docsMatch[1];
      const docsDetails = docsMatch[2];
      if (!pageId || pageId === "page ID unavailable" || !docsDetails) {
        return false;
      }
      const firstDivider = docsDetails.indexOf(" - ");
      if (firstDivider <= 0) return false;
      const sourceAndTitle = docsDetails.slice(firstDivider + 3);
      const secondDivider = sourceAndTitle.indexOf(" - ");
      if (secondDivider > 0) {
        const source = sourceAndTitle.slice(0, secondDivider).trim();
        const title = sourceAndTitle.slice(secondDivider + 3).trim();
        return (
          source.length > 0 &&
          (title.length > 0 || hasWrappedHitTitle(lines, index))
        );
      }
      if (!sourceAndTitle.endsWith(" -")) return false;
      const source = sourceAndTitle.slice(0, -2).trim();
      return source.length > 0 && hasWrappedHitTitle(lines, index);
    }
    const match =
      /^\[\d+\]\s+(.+?)\s+\[(repo doc|repo code|repo symbol)(?:, path match)?\](?: -(?: (.*))?)?$/.exec(
        line,
      );
    if (!match) return false;
    const locatorText = match[1];
    if (!locatorText) return false;
    const locator = locatorText.trim().split(/\s+/);
    if (
      locator.length >= 2 &&
      !locatorText.trim().endsWith("location unavailable") &&
      locator.every((part) => part.length > 0)
    ) {
      const title = match[3];
      return title === undefined
        ? !line.endsWith(" -") || hasWrappedHitTitle(lines, index)
        : title.trim().length > 0 || hasWrappedHitTitle(lines, index);
    }
    return false;
  });
}

function hasWrappedHitTitle(lines: string[], index: number): boolean {
  const titleLine = lines[index + 1];
  return titleLine?.startsWith("  ") === true && titleLine.trim().length > 0;
}

function searchFormatterLines(lines: string[]): string[] {
  let inHit = false;
  return lines.filter((line) => {
    if (/^\[\d+\]\s/.test(line)) {
      inHit = true;
      return true;
    }
    if (inHit && line.length > 0 && !line.startsWith("  ")) inHit = false;
    return !inHit;
  });
}

function assertJsonOutput(result: CommandResult, context: string): unknown {
  assert(
    result.exitCode === 0,
    `${context}: command failed (${result.exitCode})\n${result.stderr}`,
  );
  assert(result.stdout.trim().length > 0, `${context}: expected stdout`);
  return parseJson(result.stdout, context);
}

export function assertTransitiveVulnerabilityText(
  text: string,
  context: string,
): void {
  const resolvedIndex = text.indexOf("Resolved dependencies");
  assert(
    resolvedIndex >= 0,
    `${context}: missing resolved-dependencies section`,
  );
  assert(
    !text.includes("use verbose=true or format=json"),
    `${context}: MCP-native transitive hint leaked into CLI output`,
  );
  const resolvedText = text.slice(resolvedIndex);
  const summaryMatch = resolvedText.match(
    /(?:^|\n)\s*(\d+)\s+(?:(?:affected|non-affecting|unknown)\s+)?advisory\s+occurrences?\b/,
  );
  const headlinePattern =
    /^ {2}(?:MALWARE(?: \| (?:critical|high|medium|low|unrated))?|critical|high|medium|low|unrated)\s+\S+@\S+(?:\s+\[(?:affected|non-affecting|unknown)\])?/gm;
  const renderedRows = [...resolvedText.matchAll(headlinePattern)].length;
  if (summaryMatch !== null) {
    const expectedRows = Number(summaryMatch[1]);
    assert(
      renderedRows === expectedRows,
      `${context}: expected ${expectedRows} transitive rows from summary, rendered ${renderedRows}`,
    );
    return;
  }

  assert(
    /(?:^|\n)\s*No\s+(?:(?:affected|non-affecting|unknown)\s+advisory\s+occurrences\s+found;|advisory\s+occurrences\s+found\.)\s+\d+\s+resolved\s+package\s+versions?\s+checked\./.test(
      resolvedText,
    ),
    `${context}: missing recognized advisory occurrence summary`,
  );
  assert(
    renderedRows === 0,
    `${context}: expected zero transitive rows from clean summary, rendered ${renderedRows}`,
  );
}

function assertTransitiveVulnerabilityJson(
  value: unknown,
  context: string,
): void {
  assertRecord(value, context);
  assertRecord(value.transitive, `${context}.transitive`);
  assert(
    value.transitive.scope === "resolved_dependencies",
    `${context}: unexpected transitive scope`,
  );
  assert(
    ["affected", "non_affecting", "unknown", "all"].includes(
      value.transitive.advisoryScope as string,
    ),
    `${context}: unexpected transitive advisory scope`,
  );
  assert(
    value.transitive.withdrawnAdvisoriesIncluded === false,
    `${context}: transitive withdrawn-advisory flag must be false`,
  );
  assertRecord(value.transitive.summary, `${context}.transitive.summary`);
  for (const key of [
    "totalPackagesAnalyzed",
    "packageCount",
    "occurrenceCount",
  ]) {
    assert(
      typeof value.transitive.summary[key] === "number",
      `${context}: transitive summary missing numeric ${key}`,
    );
  }
  assert(
    Array.isArray(value.transitive.packages),
    `${context}: transitive packages must be an array`,
  );
}

function assertJsonErrorCode(
  result: CommandResult,
  context: string,
  code: string,
): void {
  assert(result.exitCode !== 0, `${context}: expected command failure`);
  const envelope = assertCleanErrorEnvelope(result.stderr, context);
  assert(
    envelope.code === code,
    `${context}: expected ${code}, got ${envelope.code}`,
  );
}

function assertInlineSearchSuccess(
  value: unknown,
  expectedQuery: string,
  context: string,
): void {
  assertRecord(value, context);
  assertRecord(value.query, `${context}: query`);
  assert(value.query.raw === expectedQuery, `${context}: raw query mismatch`);
  assert(
    Array.isArray(value.results) && value.results.length > 0,
    `${context}: missing ranked results`,
  );
  for (const [index, result] of value.results.entries()) {
    assertRecord(result, `${context}: results[${index}]`);
    assertRecord(result.locator, `${context}: results[${index}].locator`);
    const filePath = result.locator.filePath;
    assert(
      typeof filePath === "string" &&
        filePath.startsWith("lib/") &&
        filePath.endsWith(".js"),
      `${context}: result escaped JavaScript lib/ scope`,
    );
  }

  if ("warnings" in value) {
    assert(
      Array.isArray(value.warnings),
      `${context}: warnings must be an array`,
    );
  }
  if (!("sourceStatus" in value)) return;

  assert(
    Array.isArray(value.sourceStatus),
    `${context}: sourceStatus must be an array`,
  );
  const unsupportedFeatures: string[] = [];
  for (const [index, entry] of value.sourceStatus.entries()) {
    assertRecord(entry, `${context}: sourceStatus[${index}] must be an object`);
    for (const field of ["ignoredQueryFeatures", "incompatibleQueryFeatures"]) {
      const features = entry[field];
      if (features === undefined) continue;
      assert(
        Array.isArray(features),
        `${context}: sourceStatus[${index}].${field} must be an array`,
      );
      for (const feature of features) {
        assert(
          typeof feature === "string",
          `${context}: sourceStatus[${index}].${field} must contain strings`,
        );
        unsupportedFeatures.push(feature);
      }
    }
  }

  if (unsupportedFeatures.length === 0) return;
  assert(
    Array.isArray(value.warnings),
    `${context}: unsupported qualifiers must be surfaced in warnings`,
  );
  const warningText = value.warnings.join(" ").toLowerCase();
  for (const feature of unsupportedFeatures) {
    assert(
      warningText.includes(feature.toLowerCase()),
      `${context}: qualifier ${feature} was lost without a warning`,
    );
  }
}

function assertInlineSearchError(result: CommandResult, context: string): void {
  assert(result.exitCode !== 0, `${context}: expected command failure`);
  const envelope = assertCleanErrorEnvelope(result.stderr, context);
  assert(
    envelope.code === "INVALID_ARGUMENT",
    `${context}: expected INVALID_ARGUMENT, got ${envelope.code}`,
  );
  assert(
    envelope.retryable === false,
    `${context}: error must not be retryable`,
  );
  for (const field of ["searchRef", "search_ref", "continuation"]) {
    assert(!(field in envelope), `${context}: error exposed ${field}`);
  }
}

async function runCliWithEnv(
  args: string[],
  baseEnv: NodeJS.ProcessEnv | Record<string, string | undefined>,
  target = cliLaunchTarget,
): Promise<CommandResult> {
  return trackSmokeStep(`cli ${formatCliCommand(args)}`, async () => {
    const proc = Bun.spawn(appendCliArgs(target, args), {
      stdout: "pipe",
      stderr: "pipe",
      cwd: baseEnv.HOME,
      env: {
        ...baseEnv,
        NO_COLOR: "1",
      },
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { command: args, exitCode, stdout, stderr };
  });
}

async function runMcpOutput(
  toolName: string,
  args: Record<string, unknown>,
  env: Record<string, string>,
  target = cliLaunchTarget,
  expectedExit = 0,
): Promise<string> {
  return trackSmokeStep(`mcp parity ${toolName}`, async () => {
    const proc = Bun.spawn(buildMcpParityCommand(target, toolName, args), {
      stdout: "pipe",
      stderr: "pipe",
      cwd: env.HOME,
      env,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    assert(
      exitCode === expectedExit,
      `${toolName} MCP parity call failed (${exitCode})\n${stderr}`,
    );
    return expectedExit === 0 ? stdout : stderr;
  });
}

async function assertMcpContractComparison(
  native: CliLaunchTarget,
  baseline: CliLaunchTarget,
): Promise<void> {
  const isolated = createIsolatedSmokeEnvironment("githits-mcp-contract-");
  const env = {
    ...isolated.env,
    GITHITS_API_TOKEN: "dummy-probe",
    ...smokeApiUrls("http://127.0.0.1:1"),
  };
  try {
    const launch = { env, cwd: isolated.root };
    const expected = await withMcpClient(baseline, launch, readMcpContract);
    const actual = await withMcpClient(native, launch, readMcpContract);
    assertDeepEqual(
      actual.tools.map(({ name }) => name).sort(),
      [
        "code_diff",
        "get_example",
        "grep",
        "list",
        "pkg_changelog",
        "pkg_deps",
        "pkg_info",
        "pkg_upgrade_review",
        "pkg_vulns",
        "quick_start",
        "read",
        "research",
        "resolve_target",
        "search",
        "search_status",
      ],
      "Native MCP tool names",
    );
    for (const tool of actual.tools) {
      const match = expected.tools.find(({ name }) => name === tool.name);
      assert(match, `Missing TypeScript MCP descriptor for ${tool.name}`);
      if (tool.name === "search" || tool.name === "search_status") {
        reportToolComparison(
          `MCP descriptor ${tool.name}`,
          compareSearchDescriptor(tool, match),
        );
      } else {
        assertDeepEqual(tool, match, `MCP descriptor ${tool.name}`);
      }
    }
    assertDeepEqual(actual.guide, expected.guide, "MCP quick_start guide");
    assertDeepEqual(
      actual.instructions,
      expected.instructions,
      "MCP server instructions",
    );
    console.log(
      "Matched MCP tool descriptors, quick_start guide and server instructions",
    );
  } finally {
    isolated.cleanup();
  }
}

function assertDeepEqual(
  actual: unknown,
  expected: unknown,
  context: string,
): void {
  const actualText = JSON.stringify(actual);
  const expectedText = JSON.stringify(expected);
  assert(
    actualText === expectedText,
    `${context}: JSON parity mismatch\nCLI: ${expectedText}\nMCP: ${actualText}`,
  );
}

function jsonContractShape(value: unknown): unknown {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    const uniqueShapes = new Map<string, unknown>();
    for (const item of value) {
      const shape = jsonContractShape(item);
      uniqueShapes.set(JSON.stringify(shape), shape);
    }
    return [...uniqueShapes.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, shape]) => shape);
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      out[key] = jsonContractShape(record[key]);
    }
    return out;
  }
  return typeof value;
}

async function assertJsonParity(
  env: Record<string, string> = inheritedEnv(),
  fixtures = JSON_PARITY_FIXTURES,
): Promise<void> {
  const runCli = (args: string[]): Promise<CommandResult> =>
    runCliWithEnv(args, env);
  await mapWithConcurrency(
    fixtures,
    JSON_PARITY_CONCURRENCY,
    async (fixture) => {
      await trackSmokeStep(`json parity ${fixture.name}`, async () => {
        const [cliPayload, mcpPayload] = await Promise.all([
          runCli(fixture.cliArgs).then((result) =>
            assertJsonOutput(result, `${fixture.name} CLI parity`),
          ),
          runMcpOutput(fixture.mcpTool, fixture.mcpArgs, env).then((output) =>
            parseJson(output, `${fixture.mcpTool} MCP parity`),
          ),
        ]);
        // Dev endpoints may return stale cached data first and refresh in the
        // background, so concurrent CLI/MCP calls can legitimately see different
        // values. Parity still verifies both surfaces expose the same JSON contract.
        assertDeepEqual(
          jsonContractShape(mcpPayload),
          jsonContractShape(cliPayload),
          `${fixture.name} CLI/MCP JSON shape`,
        );
        if (fixture.expectedStatus !== undefined) {
          assertRecord(cliPayload, `${fixture.name} CLI status`);
          assertRecord(mcpPayload, `${fixture.name} MCP status`);
          assert(
            cliPayload.status === fixture.expectedStatus &&
              mcpPayload.status === fixture.expectedStatus,
            `${fixture.name} CLI/MCP status should be ${fixture.expectedStatus}; got CLI ${String(cliPayload.status)}, MCP ${String(mcpPayload.status)}`,
          );
        }
      });
    },
  );
}

const PKG_INFO_PARITY_FIXTURES = JSON_PARITY_FIXTURES.filter(
  (fixture) => fixture.mcpTool === "pkg_info",
);

const PUBLIC_API_PKG_INFO_GAPS = new Set([
  "licenseInfo.publisherEvidence",
  "licenseInfo.repositoryInspectionAttempt",
  "licenseInfo.repositoryEvidence",
  "licenseInfo.publishedArtifacts",
  "vulnerabilities.corpusChecks",
]);

const REFRESHING_PKG_INFO_FIELDS = [
  "downloads.lastMonth",
  "downloads.total",
  "downloads.refreshedAt",
  "github.stars",
  "github.forks",
  "github.openIssues",
] as const;

function asComparisonRecord(
  value: unknown,
): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function normalizePkgInfoComparisonJson(value: unknown): unknown {
  const result = structuredClone(value);
  const items = asComparisonRecord(result)?.results;
  if (!Array.isArray(items)) return result;
  for (const item of items) {
    const info = asComparisonRecord(item)?.info;
    for (const path of REFRESHING_PKG_INFO_FIELDS) {
      const [group, field] = path.split(".") as [string, string];
      const owner = asComparisonRecord(asComparisonRecord(info)?.[group]);
      if (owner && Object.hasOwn(owner, field)) {
        owner[field] = owner[field] === null ? null : typeof owner[field];
      }
    }
  }
  return result;
}

interface PackageComparison {
  known: string[];
  unexpected: string[];
}

function compareJsonFields(
  actual: unknown,
  expected: unknown,
  isKnownGap: (path: string) => boolean,
): PackageComparison {
  const diff: PackageComparison = { known: [], unexpected: [] };
  function compare(left: unknown, right: unknown, path: string): void {
    if (Bun.deepEquals(left, right)) return;
    if (left === undefined && right !== undefined && isKnownGap(path)) {
      diff.known.push(path);
      return;
    }
    if (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length
    ) {
      for (const [i, value] of left.entries()) {
        compare(value, right[i], `${path}.${i}`);
      }
      return;
    }
    const leftRecord = asComparisonRecord(left);
    const rightRecord = asComparisonRecord(right);
    if (leftRecord && rightRecord) {
      for (const key of new Set([
        ...Object.keys(rightRecord),
        ...Object.keys(leftRecord),
      ])) {
        compare(
          leftRecord[key],
          rightRecord[key],
          path ? `${path}.${key}` : key,
        );
      }
      return;
    }
    diff.unexpected.push(path || "response");
  }
  compare(actual, expected, "");
  return diff;
}

export function comparePkgInfoJson(
  actual: unknown,
  expected: unknown,
  route: "single" | "batch" = "single",
): PackageComparison {
  const native = normalizePkgInfoComparisonJson(actual);
  const items = asComparisonRecord(native)?.results;
  const extras: string[] = [];
  if (Array.isArray(items)) {
    for (const [index, item] of items.entries()) {
      const license = asComparisonRecord(
        asComparisonRecord(asComparisonRecord(item)?.info)?.licenseInfo,
      );
      if (
        license &&
        typeof license.explanation === "string" &&
        license.explanation.trim()
      ) {
        extras.push(`results.${index}.info.licenseInfo.explanation`);
        delete license.explanation;
      }
    }
  }
  const diff = compareJsonFields(
    native,
    normalizePkgInfoComparisonJson(expected),
    (path) => {
      const field = /^results\.\d+\.info\.(.+)$/.exec(path)?.[1];
      if (field === "vulnerabilities.coverageGaps") return route === "single";
      return field !== undefined && PUBLIC_API_PKG_INFO_GAPS.has(field);
    },
  );
  diff.known.push(...extras);
  return diff;
}

const PUBLIC_API_GREP_GAPS = new Set([
  "targetResolutions",
  "pathWarnings",
  "indexingEstimates",
  "details.indexingEstimate",
]);

export function compareGrepJson(
  actual: unknown,
  expected: unknown,
): PackageComparison {
  return compareJsonFields(actual, expected, (path) =>
    PUBLIC_API_GREP_GAPS.has(path),
  );
}

function normalizePkgInfoComparisonText(text: string): string {
  return text
    .trimEnd()
    .split("\n")
    .map((line) => {
      if (line.startsWith("Downloads ")) {
        return line
          .replace(/\b\d+(?:\.\d+)?[kMB]?(?= (?:\/ month|total)\b)/, "<count>")
          .replace(/; refreshed \d{4}-\d{2}-\d{2}$/, "; refreshed <date>");
      }
      if (/^(?:Repository|GitHub) +/.test(line)) {
        return line.replace(
          /\b\d+(?:\.\d+)?[kMB]?(?= (?:stars|forks|issues)\b)/g,
          "<count>",
        );
      }
      return line;
    })
    .join("\n");
}

// Native REST has no per-corpus observations. Match only the GraphQL
// formatter's scoped rows, keeping verdicts, actions and other evidence.
function withoutCorpusRows(
  actual: string,
  expected: string,
  known: string[],
): string {
  const row =
    /^(?:OSV registry|CVE compatible import|GitHub project poll|OSV repository): [^\n]+(?:\n {2}(?:full |success |\d{4}-)[^\n]*)?(?:\n|$)/gm;
  // Wrapped evidence continues at two spaces. Require corpus vocabulary
  // throughout each continuation so an indented action still compares.
  const compact =
    /^(?:Records|Empty|Partial|Unavailable|Not checked): (?:OSV registry|CVE|GitHub project|OSV repo|vcpkg ports)\b[^\n]*(?:\n {2}(?:(?:OSV|registry|repo|CVE|GitHub|project|vcpkg|ports|Records|Empty|Partial|Unavailable|Not|checked|untracked|refresh|failed|partial|running|history|unavailable|no|poll|yet)\b|[ (),:|])+(?=$))*(?:\n|$)/gm;
  if (!actual.match(compact) && expected.match(compact)) {
    known.push("advisory corpus checks");
    return expected.replace(compact, "").replace(/\n{3,}/g, "\n\n");
  }
  if (actual.match(row) || !expected.match(row)) return expected;
  known.push("advisory corpus checks");
  return expected.replace(row, "").replace(/\n{3,}/g, "\n\n");
}

export function comparePkgInfoText(
  actual: string,
  expected: string,
): PackageComparison {
  const diff: PackageComparison = { known: [], unexpected: [] };
  const baseline = normalizePkgInfoComparisonText(
    withoutCorpusRows(actual, expected, diff.known),
  );
  const native = normalizePkgInfoComparisonText(actual).split("\n");
  let index = 0;
  for (const line of baseline.split("\n")) {
    if (native[index] === line) {
      index++;
      continue;
    }
    if (!/^ {2}Publisher [^ ]+ \([^)]+\):/.test(line)) {
      diff.unexpected.push("terminal text");
      return diff;
    }
    diff.known.push("publisher observations");
  }
  if (index !== native.length) diff.unexpected.push("terminal text");
  return diff;
}

async function assertPkgInfoComparison(
  baseline: CliLaunchTarget,
  env: Record<string, string>,
): Promise<void> {
  const pinned = PKG_INFO_PARITY_FIXTURES.map((fixture) => {
    assert(
      fixture.pinnedTarget,
      `${fixture.name} needs a pinned comparison target`,
    );
    return fixture.pinnedTarget;
  });
  const cases = [
    ...pinned.map((target) => ({
      label: target,
      cli: [target],
      mcp: { target },
    })),
    {
      label: "batch with duplicate targets",
      cli: [...pinned, ...pinned.slice(0, 1)].flatMap((target) => [
        "--package",
        target,
      ]),
      mcp: { targets: [...pinned, ...pinned.slice(0, 1)] },
    },
  ];
  const mismatches: string[] = [];
  for (const fixture of cases) {
    for (const [format, verbose] of [
      ["text", false],
      ["json", false],
      ["text", true],
      ["json", true],
    ] as const) {
      const cliArgs = ["pkg", "info", ...fixture.cli];
      if (verbose) cliArgs.push("--verbose");
      if (format === "json") cliArgs.push("--json");
      const mcpArgs = { ...fixture.mcp, format, verbose };
      for (const surface of ["CLI", "MCP"] as const) {
        const context = `${fixture.label} ${surface} ${verbose ? "verbose " : ""}${format}`;
        const run = async (target: CliLaunchTarget): Promise<unknown> => {
          if (surface === "CLI") {
            const result = await runCliWithEnv(cliArgs, env, target);
            return format === "json"
              ? assertJsonOutput(result, context)
              : assertTerminalOutput(result, context);
          }
          const output = await runMcpOutput("pkg_info", mcpArgs, env, target);
          return format === "json" ? parseJson(output, context) : output;
        };
        const expected = await run(baseline);
        const actual = await run(cliLaunchTarget);
        const diff =
          format === "json"
            ? comparePkgInfoJson(
                actual,
                expected,
                "targets" in fixture.mcp ? "batch" : "single",
              )
            : comparePkgInfoText(String(actual), String(expected));
        if (diff.known.length) {
          console.log(
            `Known public API differences for ${context}: ${diff.known.join(", ")}`,
          );
        }
        if (diff.unexpected.length) {
          mismatches.push(
            `${context}: ${diff.unexpected.join(", ")}\nTypeScript: ${JSON.stringify(expected)}\nRust: ${JSON.stringify(actual)}`,
          );
        } else if (diff.known.length === 0) {
          console.log(`Matched ${context}`);
        }
      }
    }
  }
  assert(mismatches.length === 0, mismatches.join("\n"));
}

async function assertPkgInfoAuthComparison(
  baseline: CliLaunchTarget,
  env: Record<string, string>,
): Promise<void> {
  const target = "npm:express@4.21.2";
  for (const format of ["text", "json"] as const) {
    const args = ["pkg", "info", target];
    if (format === "json") args.push("--json");
    const expected = await runCliWithEnv(args, env, baseline);
    const actual = await runCliWithEnv(args, env);
    assert(
      expected.exitCode === 1 && actual.exitCode === 1,
      "pkg info auth should exit 1",
    );
    assert(
      expected.stdout === "" && actual.stdout === "",
      "pkg info auth should keep stdout empty",
    );
    const authOutput = (text: string): unknown =>
      format === "json"
        ? parseJson(text, "pkg_info auth comparison")
        : text.trimEnd();
    assertDeepEqual(
      authOutput(actual.stderr),
      authOutput(expected.stderr),
      `CLI unauthenticated ${format}`,
    );

    const mcpArgs = { target, format };
    const expectedMcp = await runMcpOutput(
      "pkg_info",
      mcpArgs,
      env,
      baseline,
      1,
    );
    const actualMcp = await runMcpOutput(
      "pkg_info",
      mcpArgs,
      env,
      cliLaunchTarget,
      1,
    );
    assertDeepEqual(
      authOutput(actualMcp),
      authOutput(expectedMcp),
      `MCP unauthenticated ${format}`,
    );
    console.log(`Matched unauthenticated CLI and MCP ${format}`);
  }
}

async function runPkgInfoCliSubset(options: CliSmokeOptions): Promise<void> {
  const isolated = createIsolatedSmokeEnvironment("githits-cli-pkg-info-");
  const args = ["pkg", "info", "npm:express"];
  try {
    for (const invalid of [
      ["pkg", "info", "--json"],
      [...args, "--unknown-option", "--json"],
    ]) {
      assertJsonErrorCode(
        await runCliWithEnv(invalid, isolated.env),
        "pkg info parser error",
        "INVALID_ARGUMENT",
      );
    }
    assertJsonErrorCode(
      await runCliWithEnv([...args, "--json"], isolated.env),
      "pkg info auth",
      "AUTH_REQUIRED",
    );
    const text = await runCliWithEnv(args, isolated.env);
    assert(
      text.exitCode !== 0 && text.stderr.includes("githits login"),
      "pkg info text must include the login action",
    );
    if (options.compare)
      await assertPkgInfoAuthComparison(options.compare, isolated.env);
    console.log("CLI pkg_info unauthenticated smoke passed");
  } finally {
    isolated.cleanup();
  }
  if (options.mode === "unauthenticated") return;
  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  if (options.compare) {
    await assertPkgInfoComparison(options.compare, env);
    return;
  }
  const probe = await runCliWithEnv([...args, "--json"], env);
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "pkg info auth probe").code ===
      "AUTH_REQUIRED"
  ) {
    console.log("AUTH_REQUIRED: live pkg_info smoke skipped");
    return;
  }
  assertJsonOutput(probe, "pkg info auth probe");
  await assertPkgInfoCli(env, options.target.kind === "native");
  const target = "npm:express@99999.0.0";
  const missing = await runCliWithEnv(["pkg", "info", target, "--json"], env);
  assert(missing.exitCode === 1, "pkg info missing version should fail");
  const payload = parseJson(missing.stdout, "pkg info missing version");
  assertRecord(payload, "pkg info missing version");
  assert(
    Array.isArray(payload.results) &&
      payload.results.length === 1 &&
      payload.results[0]?.target === target &&
      payload.results[0]?.code === "VERSION_NOT_FOUND",
    "expected a per-target VERSION_NOT_FOUND result",
  );
  await assertJsonParity(env, PKG_INFO_PARITY_FIXTURES);
  console.log("CLI pkg_info live smoke passed");
}

const GREP_PINNED_REPOSITORY =
  "github:expressjs/express@dbac741a49a5a64336b70c06e85c2e2706e36336";

async function runGrepCliSubset(options: CliSmokeOptions): Promise<void> {
  const isolate = createIsolatedSmokeEnvironment("githits-cli-grep-");
  const input = [
    "grep",
    "router",
    SMOKE_PACKAGE_SPEC,
    "--path",
    "lib/express.js",
    "--limit",
    "1",
    "--wait",
    "0",
  ];
  try {
    assertJsonErrorCode(
      await runCliWithEnv([...input, "--json"], isolate.env),
      "grep auth",
      "AUTH_REQUIRED",
    );
    console.log("CLI grep unauthenticated smoke passed");
  } finally {
    isolate.cleanup();
  }
  if (options.mode === "unauthenticated") return;
  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  const probe = await runCliWithEnv([...input, "--json"], env);
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "grep auth probe").code ===
      "AUTH_REQUIRED"
  ) {
    assert(!options.compare, "Authenticated grep comparison requires a login");
    console.log("AUTH_REQUIRED: live grep smoke skipped");
    return;
  }
  const first = assertJsonOutput(probe, "grep first page");
  assertRecord(first, "grep first page");
  assert(
    typeof first.nextCursor === "string" &&
      Array.isArray(first.hits) &&
      first.hits.length === 1,
    "grep first page must return one hit and a cursor",
  );
  const cursor = first.nextCursor;
  const args = { pattern: "router", max_matches: 1, wait_timeout_ms: 0 };
  for (const [label, target, path, next] of [
    ["package", SMOKE_PACKAGE_SPEC, "lib/express.js", undefined],
    ["repository", GREP_PINNED_REPOSITORY, "lib/express.js", undefined],
    ["hosted docs", "site:expressjs.com/en", undefined, undefined],
    ["continuation", SMOKE_PACKAGE_SPEC, "lib/express.js", cursor],
  ] as const) {
    const cli = ["grep", args.pattern, target, "--limit", "1", "--wait", "0"];
    if (path) cli.push("--path", path);
    if (next) cli.push("--cursor", next);
    const mcp = {
      ...args,
      targets: [
        {
          target,
          ...(path && { path_selectors: [{ kind: "exact", value: path }] }),
        },
      ],
      ...(next && { cursor: next }),
    };
    for (const format of ["text", "json"] as const) {
      for (const surface of ["CLI", "MCP"] as const) {
        const context = `grep ${label} ${surface} ${format}`;
        const run = async (target: CliLaunchTarget): Promise<unknown> => {
          if (surface === "CLI") {
            const result = await runCliWithEnv(
              format === "json" ? [...cli, "--json"] : cli,
              env,
              target,
            );
            return format === "json"
              ? assertJsonOutput(result, context)
              : assertTerminalOutput(result, context);
          }
          const output = await runMcpOutput(
            "grep",
            { ...mcp, format },
            env,
            target,
          );
          return format === "json"
            ? parseJson(output, context)
            : output.trimEnd();
        };
        const expected = options.compare
          ? await run(options.compare)
          : undefined;
        const actual = await run(options.target);
        if (format === "json") {
          assertRecord(actual, context);
          assert(
            Array.isArray(actual.hits) &&
              actual.hits.length > 0 &&
              Array.isArray(actual.targets),
            `${context}: missing hit and target evidence`,
          );
        } else {
          assert(
            typeof actual === "string" &&
              actual.includes("Sources:") &&
              actual.includes("Read:"),
            `${context}: missing sources or read locators`,
          );
        }
        if (!options.compare) continue;
        const diff =
          format === "json"
            ? compareGrepJson(actual, expected)
            : {
                known: [],
                unexpected: actual === expected ? [] : ["terminal text"],
              };
        assert(
          diff.unexpected.length === 0,
          `${context}: unexpected differences: ${diff.unexpected.join(", ")}`,
        );
        console.log(
          diff.known.length
            ? `Known public API differences for ${context}: ${diff.known.join(", ")}`
            : `Matched ${context}`,
        );
      }
    }
  }
  console.log("CLI grep live smoke passed");
}

const PUBLIC_API_READ_GAPS = new Set([
  "indexingEstimates",
  "targetResolution.availableVersions",
  "targetResolution.availableRefs",
  "targetResolution.suggestedRefs",
  ...["requested", "resolvedRequested", "served"].map(
    (side) => `targetResolution.${side}.releaseCorrespondence`,
  ),
]);

export function compareReadJson(
  actual: unknown,
  expected: unknown,
): PackageComparison {
  const symbolResolution = Array.isArray(
    asComparisonRecord(expected)?.candidates,
  );
  return compareJsonFields(
    actual,
    expected,
    (path) =>
      PUBLIC_API_READ_GAPS.has(path) ||
      (symbolResolution && (path === "suggestions" || path === "message")),
  );
}

export function compareReadText(
  actual: string,
  expected: string,
): PackageComparison {
  return { known: [], unexpected: actual === expected ? [] : ["read text"] };
}

function compareSourceDateText(
  actual: string,
  expected: string,
  label: string,
): PackageComparison {
  if (actual === expected) return { known: [], unexpected: [] };
  const expectedLines = expected.split("\n");
  const sourceIndex = expectedLines.indexOf("Sources:");
  const sourceLine = expectedLines[sourceIndex + 1];
  if (sourceIndex >= 0 && sourceLine?.startsWith("  - ")) {
    expectedLines[sourceIndex + 1] = sourceLine.replace(
      / \(committed \d{4}-\d{2}-\d{2}\)$|committed \d{4}-\d{2}-\d{2}, /,
      "",
    );
    if (actual === expectedLines.join("\n")) {
      return { known: ["Sources date (committedAt)"], unexpected: [] };
    }
  }
  return { known: [], unexpected: [label] };
}

export function compareListJson(
  actual: unknown,
  expected: unknown,
): PackageComparison {
  return compareJsonFields(actual, expected, () => false);
}

async function runListCliSubset(options: CliSmokeOptions): Promise<void> {
  const packageList = [
    "list",
    SMOKE_PACKAGE_SPEC,
    "--limit",
    "1",
    "--wait",
    "0",
  ];
  const isolated = createIsolatedSmokeEnvironment("githits-cli-list-");
  try {
    assertJsonErrorCode(
      await runCliWithEnv([...packageList, "--json"], isolated.env),
      "list auth",
      "AUTH_REQUIRED",
    );
    const overCap = ["list", SMOKE_PACKAGE_SPEC, "--wait", "210001", "--json"];
    assertJsonErrorCode(
      await runCliWithEnv(overCap, isolated.env),
      "list wait validation before auth",
      "INVALID_ARGUMENT",
    );
    const validationEnv = {
      ...isolated.env,
      GITHITS_API_TOKEN: "dummy-probe",
      ...smokeApiUrls("http://127.0.0.1:1"),
    };
    const invalid = await runCliWithEnv(overCap, validationEnv);
    assertJsonErrorCode(invalid, "list wait 210001", "INVALID_ARGUMENT");
    assert(
      assertCleanErrorEnvelope(invalid.stderr, "list wait 210001").error ===
        "--wait must be an integer from 0 to 210000.",
      "list wait validation must include the supported range",
    );
    console.log("CLI list unauthenticated smoke passed");
  } finally {
    isolated.cleanup();
  }
  if (options.mode === "unauthenticated") return;

  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  const probe = await runCliWithEnv([...packageList, "--json"], env);
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "list auth probe").code ===
      "AUTH_REQUIRED"
  ) {
    assert(!options.compare, "Authenticated list comparison requires a login");
    console.log("AUTH_REQUIRED: live list smoke skipped");
    return;
  }
  const first = assertJsonOutput(probe, "first list page");
  assertRecord(first, "first list page");
  assert(
    first.hasMore === true &&
      typeof first.nextCursor === "string" &&
      first.nextCursor.length > 0,
    "first list page must offer a continuation cursor",
  );
  const cursor = first.nextCursor;
  const cases = [
    {
      label: "package",
      cli: packageList,
      mcp: { target: SMOKE_PACKAGE_SPEC, limit: 1 },
    },
    {
      label: "continuation",
      cli: [...packageList, "--after", cursor],
      mcp: { target: SMOKE_PACKAGE_SPEC, limit: 1, after: cursor },
    },
    {
      label: "repository",
      cli: [
        "list",
        "--wait",
        "0",
        "--recursive",
        "--file-type",
        "source",
        "--limit",
        "2",
        "--",
        GREP_PINNED_REPOSITORY,
        "lib/**",
      ],
      mcp: {
        target: GREP_PINNED_REPOSITORY,
        paths: ["lib/**"],
        recursive: true,
        file_types: ["source"],
        limit: 2,
      },
    },
    {
      label: "hosted docs",
      cli: [
        "list",
        "--wait",
        "0",
        "--limit",
        "2",
        "--",
        "site:expressjs.com",
        "/en/resources/",
      ],
      mcp: {
        target: "site:expressjs.com",
        paths: ["/en/resources/"],
        limit: 2,
      },
    },
    {
      label: "no match",
      cli: [
        "list",
        "--wait",
        "0",
        "--",
        GREP_PINNED_REPOSITORY,
        "no-such-githits-smoke-path",
      ],
      mcp: {
        target: GREP_PINNED_REPOSITORY,
        paths: ["no-such-githits-smoke-path"],
      },
    },
  ];
  const pages = new Map<string, Record<string, unknown>[]>();
  for (const { label, cli, mcp } of cases) {
    for (const [surface, format] of [
      ["CLI", "text"],
      ["CLI", "silent"],
      ["CLI", "json"],
      ["MCP", "text"],
      ["MCP", "json"],
    ] as const) {
      const context = `list ${label} ${surface} ${format}`;
      const run = async (target: CliLaunchTarget): Promise<unknown> => {
        if (surface === "CLI") {
          const flags = format === "text" ? [] : [`--${format}`];
          const result = await runCliWithEnv(
            ["list", ...flags, ...cli.slice(1)],
            env,
            target,
          );
          if (format === "json") return assertJsonOutput(result, context);
          assert(result.exitCode === 0, `${context} failed: ${result.stderr}`);
          return result.stdout;
        }
        const result = await runMcpOutput(
          "list",
          { ...mcp, wait_timeout_ms: 0, format },
          env,
          target,
        );
        return format === "json" ? parseJson(result, context) : result;
      };
      const actual = await run(options.target);
      if (format === "json") {
        assertRecord(actual, context);
        assert(
          Array.isArray(actual.entries),
          `${context}: inventory is missing entries`,
        );
        assert(
          (actual.entries.length === 0) === (label === "no match"),
          `${context}: unexpected empty/nonempty inventory`,
        );
        if (surface === "CLI") pages.set(label, actual.entries);
      }
      if (!options.compare) continue;
      const expected = await run(options.compare);
      const diff =
        format === "json"
          ? compareListJson(actual, expected)
          : { known: [], unexpected: actual === expected ? [] : ["list text"] };
      reportToolComparison(context, diff);
    }
  }
  assert(
    pages.get("package")?.[0]?.path === firstEntryPath(first),
    "first list page changed",
  );
  assert(
    pages.get("continuation")?.[0]?.path !== firstEntryPath(first),
    "list continuation repeated the first entry",
  );
  if (options.target.kind === "native") {
    for (const [label, kind] of [
      ["repository", "FILE"],
      ["hosted docs", "PAGE"],
    ] as const) {
      const entry = pages.get(label)?.find((item) => item.kind === kind);
      assert(entry, `list read replay: no ${label} ${kind} entry`);
      assertRecord(entry.read, "list read action");
      await assertNativeReadReplay(
        entry.read,
        1,
        1,
        kind === "FILE",
        `list ${label} read replay`,
        env,
        options.target,
      );
    }
  }
  console.log("CLI list live smoke passed");
}

const SEARCH_WAIT_LIMIT = 210000;

function compareSearchDescriptor(
  actual: unknown,
  expected: unknown,
): PackageComparison {
  const baseline = structuredClone(expected);
  assertRecord(baseline, "search descriptor baseline");
  const schema = baseline.inputSchema;
  assertRecord(schema, "search input schema");
  const properties = schema.properties;
  assertRecord(properties, "search input properties");
  const known: string[] = [];
  if (properties.offset) {
    assertRecord(properties.offset, "search offset property");
    if (
      typeof properties.offset.maximum === "number" &&
      properties.offset.maximum > 2147483647
    ) {
      properties.offset.maximum = 2147483647;
      known.push("offset maximum");
    }
  }
  const { unexpected } = compareJsonFields(actual, baseline, () => false);
  return { known, unexpected };
}

export function compareSearchJson(
  actual: unknown,
  expected: unknown,
  sameRef = false,
): PackageComparison {
  const stable = (value: unknown): unknown => {
    const result = structuredClone(value);
    const record = asComparisonRecord(result);
    if (!record) return result;
    if (!sameRef && typeof record.searchRef === "string")
      record.searchRef = "<ref>";
    const progress = asComparisonRecord(record.progress);
    if (progress) {
      if (typeof progress.elapsedMs === "number")
        progress.elapsedMs = "<elapsed>";
      if (typeof progress.expiresAt === "string")
        progress.expiresAt = "<expiry>";
      if (!sameRef && typeof progress.next === "string") {
        progress.next = progress.next.replace(
          /search_ref="(?:[^"\\]|\\.)*"/,
          'search_ref="<ref>"',
        );
      }
      if (Array.isArray(progress.targets)) {
        for (const target of progress.targets) {
          const detail = asComparisonRecord(target);
          if (
            detail &&
            (detail.freshness === "PENDING" || detail.freshness === "INDEXING")
          ) {
            detail.freshness = "<preparing>";
          }
        }
      }
    }
    return result;
  };
  const actualStable = stable(actual);
  const expectedStable = stable(expected);
  return compareJsonFields(actualStable, expectedStable, () => false);
}

export function compareSearchText(
  actual: string,
  expected: string,
): PackageComparison {
  // The reference can repeat a site URL as an empty group immediately
  // before the first hit. Only accept its omission for a named source.
  if (actual === expected) return { known: [], unexpected: [] };
  const [header] = expected.split("\n\n[1] ", 1);
  const duplicate = header?.match(/\n\n- https:\/\/([a-z0-9.-]+)$/);
  if (
    duplicate &&
    header?.includes("\nSources:\n") &&
    header
      .split("\n")
      .some(
        (line) =>
          line === `  - site:${duplicate[1]}` ||
          line.startsWith(`  - site:${duplicate[1]} (`),
      ) &&
    actual === expected.replace(`${duplicate[0]}\n\n[1] `, "\n\n[1] ")
  ) {
    return { known: ["duplicate site URL without details"], unexpected: [] };
  }
  return { known: [], unexpected: ["search text"] };
}

function searchHelpChoices(help: string, option: string): string {
  const flag = new RegExp(
    `^ *--${option} <[^>]+>[^\\r\\n]*(?:\\r?\\n {8,}[^\\r\\n]+)*`,
    "m",
  ).exec(help)?.[0];
  const values = flag?.match(
    /\[possible values: ([^\]]+)\]|\(choices: ([^)]+)\)/,
  );
  const choices = values?.[1] ?? values?.[2];
  assert(choices, `search help should list --${option} choices`);
  return choices.replace(/[\s"]/g, "");
}

async function runSearchCliSubset(options: CliSmokeOptions): Promise<void> {
  const executable = options.target;
  const isolated = createIsolatedSmokeEnvironment("githits-cli-search-");
  const valid = [
    "search",
    "createApplication",
    "--in",
    SMOKE_PACKAGE_SPEC,
    "--source",
    "code",
    "--limit",
    "3",
  ];
  try {
    if (options.compare) {
      const help = async (target: CliLaunchTarget): Promise<string> => {
        const result = await runCliWithEnv(
          ["search", "--help"],
          isolated.env,
          target,
        );
        assert(result.exitCode === 0, "search help should succeed");
        return result.stdout;
      };
      const [observed, baseline] = await Promise.all([
        help(executable),
        help(options.compare),
      ]);
      for (const option of ["kind", "category", "intent"]) {
        assert(
          searchHelpChoices(observed, option) ===
            searchHelpChoices(baseline, option),
          `search --${option} choices differ from TypeScript`,
        );
      }
    }
    for (const args of [
      valid,
      ["search-status", "00000000-0000-4000-8000-000000000001"],
    ]) {
      assertJsonErrorCode(
        await runCliWithEnv(
          [...args, "--wait", "0", "--json"],
          isolated.env,
          executable,
        ),
        `${args[0]} auth`,
        "AUTH_REQUIRED",
      );
      if (executable.kind === "native") {
        const invalid = await runCliWithEnv(
          [...args, "--wait", `${SEARCH_WAIT_LIMIT + 1}`, "--json"],
          {
            ...isolated.env,
            GITHITS_API_TOKEN: "dummy-probe",
            ...smokeApiUrls("http://127.0.0.1:1"),
          },
          executable,
        );
        assertJsonErrorCode(invalid, `${args[0]} wait`, "INVALID_ARGUMENT");
        assert(
          invalid.stderr.includes(
            `--wait expects an integer between 0 and ${SEARCH_WAIT_LIMIT}. Got '${SEARCH_WAIT_LIMIT + 1}'.`,
          ),
          `${args[0]} should report the wait limit`,
        );
      }
    }
    console.log("CLI search unauthenticated smoke passed");
  } finally {
    isolated.cleanup();
  }
  if (options.mode === "unauthenticated") return;

  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
  };
  const probe = await runCliWithEnv(
    [...valid, "--wait", "0", "--json"],
    env,
    executable,
  );
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "search live probe").code ===
      "AUTH_REQUIRED"
  ) {
    assert(
      !options.compare,
      "Authenticated search comparison requires a login",
    );
    console.log("AUTH_REQUIRED: live search smoke skipped");
    return;
  }
  assertJsonOutput(probe, "search live probe");
  const cases = [
    {
      label: "package code",
      query: "createApplication",
      targets: [SMOKE_PACKAGE_SPEC],
      source: "code",
      limit: 3,
    },
    {
      label: "pinned symbol",
      query: "name:createApplication",
      targets: [GREP_PINNED_REPOSITORY],
      source: "symbol",
      limit: 3,
    },
    {
      label: "mixed docs",
      query: "routing middleware",
      targets: [SMOKE_PACKAGE_SPEC, "site:expressjs.com"],
      source: "docs",
      limit: 3,
    },
    {
      label: "next mixed page",
      query: "routing middleware",
      targets: [SMOKE_PACKAGE_SPEC, "site:expressjs.com"],
      source: "docs",
      limit: 3,
      offset: 3,
    },
    {
      label: "no results",
      query: "unlikelyGithitsTestMatch445996",
      targets: [SMOKE_PACKAGE_SPEC],
      source: "code",
      limit: 3,
    },
  ];
  for (const { label, query, targets, source, limit, offset } of cases) {
    const wait = label === "pinned symbol" ? 1000 : 0;
    const cli = [
      "search",
      query,
      ...targets.flatMap((target) => ["--in", target]),
      "--source",
      source,
      "--wait",
      `${wait}`,
      "--limit",
      `${limit}`,
      ...(offset === undefined ? [] : ["--offset", `${offset}`]),
    ];
    const mcp = {
      query,
      targets,
      source,
      wait_timeout_ms: wait,
      limit,
      ...(offset === undefined ? {} : { offset }),
    };
    for (const surface of ["CLI", "MCP"] as const) {
      const json = async (target: CliLaunchTarget): Promise<unknown> =>
        surface === "CLI"
          ? assertJsonOutput(
              await runCliWithEnv([...cli, "--json"], env, target),
              label,
            )
          : parseJson(
              await runMcpOutput(
                "search",
                { ...mcp, format: "json" },
                env,
                target,
              ),
              label,
            );
      const actual = await json(executable);
      assertRecord(actual, label);
      assert(Array.isArray(actual.results), `${label}: missing search results`);
      assert(
        (actual.results.length === 0) === (label === "no results"),
        `${label}: unexpected result count`,
      );
      if (label === "mixed docs") {
        assert(
          actual.hasMore === true && actual.nextOffset === limit,
          "the first mixed search page did not return the next offset used by the second page",
        );
      }
      if (options.compare)
        reportToolComparison(
          `search ${label} ${surface} JSON`,
          compareSearchJson(actual, await json(options.compare)),
        );
      const text = async (target: CliLaunchTarget): Promise<string> =>
        surface === "CLI"
          ? assertTerminalOutput(
              await runCliWithEnv(cli, env, target),
              label,
            ).trimEnd()
          : (
              await runMcpOutput(
                "search",
                { ...mcp, format: "text" },
                env,
                target,
              )
            ).trimEnd();
      const rendered = await text(executable);
      assert(
        rendered.startsWith(
          label === "no results" ? "No results found." : "Found ",
        ),
        `${label}: unexpected headline`,
      );
      if (options.compare) {
        reportToolComparison(
          `search ${label} ${surface} text`,
          compareSearchText(rendered, await text(options.compare)),
        );
      }
    }
  }

  const cold = assertJsonOutput(
    await runCliWithEnv(
      [
        "search",
        "cache",
        "--in",
        "npm:lodash@4.12.0",
        "--source",
        "code",
        "--wait",
        "0",
        "--json",
      ],
      env,
      executable,
    ),
    "cold search",
  );
  assertRecord(cold, "cold search");
  const coldProgress = asComparisonRecord(cold.progress);
  if (
    cold.completed === false &&
    typeof cold.searchRef === "string" &&
    ["PENDING", "INDEXING", "SEARCHING"].includes(String(coldProgress?.status))
  ) {
    const reference = cold.searchRef;
    for (const surface of ["CLI", "MCP"] as const) {
      const poll = async (target: CliLaunchTarget): Promise<unknown> =>
        surface === "CLI"
          ? assertJsonOutput(
              await runCliWithEnv(
                ["search-status", reference, "--wait", "0", "--json"],
                env,
                target,
              ),
              "search status",
            )
          : parseJson(
              await runMcpOutput(
                "search_status",
                { search_ref: reference, wait_timeout_ms: 0, format: "json" },
                env,
                target,
              ),
              "search status",
            );
      const [actual, expected] = await Promise.all([
        poll(executable),
        options.compare ? poll(options.compare) : undefined,
      ]);
      assertRecord(actual, "search status");
      assert(
        actual.searchRef === reference,
        "status did not retain the original search reference",
      );
      if (options.compare)
        reportToolComparison(
          `same-ref ${surface} status JSON`,
          compareSearchJson(actual, expected, true),
        );
      const progress = asComparisonRecord(actual.progress);
      if (progress && !actual.completed) {
        const statusText = async (target: CliLaunchTarget): Promise<string> =>
          surface === "CLI"
            ? assertTerminalOutput(
                await runCliWithEnv(
                  ["search-status", reference, "--wait", "0"],
                  env,
                  target,
                ),
                "search status",
              ).trimEnd()
            : (
                await runMcpOutput(
                  "search_status",
                  { search_ref: reference, wait_timeout_ms: 0, format: "text" },
                  env,
                  target,
                )
              ).trimEnd();
        const [rendered, baseline] = await Promise.all([
          statusText(executable),
          options.compare ? statusText(options.compare) : undefined,
        ]);
        assert(
          rendered.includes(reference),
          "active status text must preserve its exact polling reference",
        );
        if (baseline !== undefined)
          reportToolComparison(
            `same-ref ${surface} status text`,
            compareSearchText(rendered, baseline),
          );
      }
    }
  } else {
    console.log(
      "Pinned cold search did not return an active reference to poll",
    );
  }
  assertJsonErrorCode(
    await runCliWithEnv(
      [
        "search-status",
        "00000000-0000-4000-8000-000000000001",
        "--wait",
        "0",
        "--json",
      ],
      env,
      executable,
    ),
    "missing search status",
    "NOT_FOUND",
  );
  console.log("CLI search live smoke passed");
}

function firstEntryPath(result: Record<string, unknown>): unknown {
  assert(
    Array.isArray(result.entries) && result.entries.length === 1,
    "expected one list entry",
  );
  assertRecord(result.entries[0], "first list entry");
  return result.entries[0].path;
}

function reportToolComparison(context: string, diff: PackageComparison): void {
  assert(
    diff.unexpected.length === 0,
    `${context}: unexpected differences: ${diff.unexpected.join(", ")}`,
  );
  console.log(
    diff.known.length
      ? `Known comparison differences for ${context}: ${diff.known.join(", ")}`
      : `Matched ${context}`,
  );
}

const UPGRADE_REVIEW_JSON_GAPS =
  /^reviews\.\d+\.(?:latestVersion|changelog\.(?:sampledEntries|statements\.(?:items\.\d+\.(?:commits|commitsOmitted)|coverage\.\d+\.generation))|security\.(?:(?:added|removed|notAddressed|fixed|introduced|unchanged)\.\d+|(?:current|target)\.advisories\.\d+|transitive\.(?:introduced|fixed|stillAffected)PackageDetails\.\d+)\.(?:assessmentStatus|assessmentReasons))$/;

export function compareUpgradeReviewJson(
  actual: unknown,
  expected: unknown,
): PackageComparison {
  return compareJsonFields(actual, expected, (path) => {
    if (UPGRADE_REVIEW_JSON_GAPS.test(path)) return true;
    const analysis = /^reviews\.(\d+)\.changelog\.analysis$/.exec(path);
    const reviews = asComparisonRecord(expected)?.reviews;
    if (!analysis || !Array.isArray(reviews)) return false;
    const changelog = asComparisonRecord(
      reviews[Number(analysis[1])],
    )?.changelog;
    const notices = asComparisonRecord(changelog)?.analysis;
    return (
      Array.isArray(notices) &&
      notices.every((notice) => {
        const kind = asComparisonRecord(notice)?.kind;
        return (
          kind === "commit_analysis_incomplete" ||
          kind === "commit_analysis_unavailable"
        );
      })
    );
  });
}

export function compareUpgradeReviewText(
  actual: string,
  expected: string,
): PackageComparison {
  if (actual.trimEnd() === expected.trimEnd())
    return { known: [], unexpected: [] };
  actual = `${actual.trimEnd()}\n`;
  expected = `${expected.trimEnd()}\n`;
  const known = new Set<string>();
  // The aggregate omits commit-generation evidence.
  expected = expected.replace(
    /^(?: {4}|[^\s]+ |\d+ releases \(\S+ \.\.\. \S+\): )Commit-based changelog analysis\s+was\s+unavailable\s+\([a-z_]+\)\.\n/gm,
    () => {
      known.add("commit-based changelog generation");
      return "";
    },
  );
  const comparable = (value: string): string => {
    // Fold only the sections where native text wraps rows or quotes differently.
    // Keep order, wording, counts, guides, quoted content and other sections intact.
    const normalized = value
      .replace(
        /^Changelog statements\n(?:(?:[ \t][^\n]*)?\n)*/gm,
        (section) => {
          const words = section.trimEnd().replace(/\s+/g, " ");
          if (
            words ===
            "Changelog statements 0 require action | 0 should know | 0 too long to classify Classification coverage: 0 classified | 0 not assessed | 0 without notes in this review | 0 statements labeled no impact Selection: focused | 0 matching statements of 0 parsed. Filter excludes 0 no-impact statements. ! requires action | kind tags: should know | plain: no impact identified"
          ) {
            return "Changelog statements No release coverage available.\n\n";
          }
          return words + "\n\n";
        },
      )
      .replace(
        /^Batch triage - statement totals\n(?:(?:[ \t][^\n]*)?\n)*/gm,
        (section) => {
          const hasDetails = value.includes("\nChangelog statements\n");
          const words = section
            .replace(/(\(\w+\))\n {4}(\d+ act)/g, "$1 | $2")
            .replace(/(labeled\s+no\s+impact)\n {4}/g, "$1 | ")
            .trimEnd()
            .replace(/\s+/g, " ");
          return (
            (hasDetails
              ? words.replace(
                  / Use verbose for full per-package quotes and evidence\.$/,
                  "",
                )
              : words) + "\n\n"
          );
        },
      );
    return normalized.trimEnd();
  };
  return {
    known: [...known],
    unexpected:
      comparable(actual) === comparable(expected) ? [] : ["terminal text"],
  };
}

async function runUpgradeReviewCliSubset(
  options: CliSmokeOptions,
): Promise<void> {
  const name = "pkg_upgrade_review";
  const pair = (
    packageName: string,
    currentVersion: string,
    targetVersion: string,
  ) => ({
    registry: "npm",
    package_name: packageName,
    current_version: currentVersion,
    target_version: targetVersion,
  });
  const express = pair("express", "5.0.0", "5.2.1");
  const lodash = pair("lodash", "4.17.15", "4.17.21");
  const cliPrefix = ["pkg", "upgrade-review"];
  const minor = [
    "npm:express@5.0.0",
    "--to",
    "5.2.1",
    "--no-transitive-security",
  ];
  const isolated = createIsolatedSmokeEnvironment(
    "githits-cli-upgrade-review-",
  );
  try {
    assertJsonErrorCode(
      await runCliWithEnv(
        [...cliPrefix, ...minor, "--json"],
        isolated.env,
        options.target,
      ),
      "upgrade review CLI auth",
      "AUTH_REQUIRED",
    );
    const mcpError = await runMcpOutput(
      name,
      { ...express, format: "json" },
      isolated.env,
      options.target,
      1,
    );
    assert(
      assertCleanErrorEnvelope(mcpError, "upgrade review MCP auth").code ===
        "AUTH_REQUIRED",
      "upgrade review MCP requires an authenticated login",
    );
    console.log("CLI upgrade review unauthenticated smoke passed");
  } finally {
    isolated.cleanup();
  }
  if (options.mode === "unauthenticated") return;
  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  const probe = await runCliWithEnv(
    [...cliPrefix, ...minor, "--json"],
    env,
    options.target,
  );
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "upgrade review probe").code ===
      "AUTH_REQUIRED"
  ) {
    assert(
      !options.compare,
      "Authenticated upgrade review comparison requires a login",
    );
    console.log("AUTH_REQUIRED: live upgrade review smoke skipped");
    return;
  }
  assertJsonOutput(probe, "upgrade review probe");

  const batch = [express, lodash, express];
  const batchCli = batch.flatMap((item) => [
    "--package",
    `npm:${item.package_name}@${item.current_version}..${item.target_version}`,
  ]);
  const cases: {
    label: string;
    cli: string[];
    mcp: Record<string, unknown>;
    identities: string[];
  }[] = [
    {
      label: "separate target",
      cli: minor,
      mcp: { ...express, skip_transitive_security: true },
      identities: ["express"],
    },
    {
      label: "major with issues",
      cli: [
        "npm:express@4.21.2..5.2.1",
        "--dependency-issues",
        "--changes",
        "important",
      ],
      mcp: {
        ...pair("express", "4.21.2", "5.2.1"),
        include_dependency_issues: true,
        changes: "important",
      },
      identities: ["express"],
    },
    {
      label: "direct advisory evidence",
      cli: ["npm:lodash@4.17.15..4.17.21"],
      mcp: lodash,
      identities: ["lodash"],
    },
    {
      label: "batch",
      cli: [...batchCli, "--no-transitive-security"],
      mcp: { packages: batch, skip_transitive_security: true },
      identities: ["express", "lodash", "express"],
    },
    {
      label: "verbose batch",
      cli: [...batchCli, "--no-transitive-security", "--verbose"],
      mcp: { packages: batch, skip_transitive_security: true, verbose: true },
      identities: ["express", "lodash", "express"],
    },
    {
      label: "unknown version",
      cli: ["npm:express@5.0.0..999.999.999", "--no-transitive-security"],
      mcp: {
        ...pair("express", "5.0.0", "999.999.999"),
        skip_transitive_security: true,
      },
      identities: ["express"],
    },
  ];
  for (const { label, cli, mcp, identities } of cases) {
    for (const [surface, format] of [
      ["CLI", "text"],
      ["CLI", "json"],
      ["MCP", "text"],
      ["MCP", "json"],
    ] as const) {
      const context = `upgrade review ${label} ${surface} ${format}`;
      const run = async (target: CliLaunchTarget): Promise<unknown> => {
        if (surface === "MCP") {
          const output = await runMcpOutput(
            name,
            { ...mcp, format },
            env,
            target,
          );
          return format === "json" ? parseJson(output, context) : output;
        }
        const output = await runCliWithEnv(
          [...cliPrefix, ...cli, ...(format === "json" ? ["--json"] : [])],
          env,
          target,
        );
        return format === "json"
          ? assertJsonOutput(output, context)
          : assertCompleteTerminalOutput(output, context);
      };
      const actual = await run(options.target);
      if (format === "json") {
        assertRecord(actual, context);
        assertRecord(actual.summary, context);
        assert(Array.isArray(actual.reviews), `${context}: missing reviews`);
        assertDeepEqual(
          actual.reviews.map(
            (value: unknown) => asComparisonRecord(value)?.name,
          ),
          identities,
          `${context}: pair order or duplicates changed`,
        );
        assert(
          actual.summary.total === identities.length,
          `${context}: incorrect review count`,
        );
        if (!mcp.verbose) {
          assert(actual.view === "summary", context);
          for (const row of actual.reviews) {
            assertRecord(row, context);
            assertRecord(row.security, context);
            const examples = row.security.targetExamples;
            if (examples !== undefined) {
              assert(Array.isArray(examples) && examples.length <= 2, context);
              for (const example of examples) {
                assertRecord(example, context);
                if (example.summary !== undefined) {
                  assert(
                    typeof example.summary === "string" &&
                      example.summary.trim() !== "" &&
                      Array.from(example.summary).length <= 140,
                    `${context}: invalid compact advisory title`,
                  );
                }
              }
            }
            assertRecord(row.changelog, context);
            const e = row.changelog.statements;
            assertRecord(e, context);
            assert(
              e.selection === (mcp.changes ?? "focused") &&
                typeof e.matchingCount === "number" &&
                !("items" in e) &&
                (identities.length > 1
                  ? !("changeExamples" in e)
                  : Array.isArray(e.changeExamples) &&
                    e.changeExamples.length <= 2),
              context,
            );
          }
        } else if (options.target.kind === "native") {
          for (const review of actual.reviews) {
            assertRecord(review, context);
            assertRecord(review.changelog, context);
            assertRecord(review.changelog.riskCoverage, context);
            assert(Array.isArray(review.migrationGuides), context);
            const statements = review.changelog.statements;
            assertRecord(statements, context);
            assert(
              statements.selection === (mcp.changes ?? "focused") &&
                Array.isArray(statements.coverage) &&
                Array.isArray(statements.items) &&
                statements.items.length === statements.matchingCount,
              `${context}: incomplete statement selection`,
            );
          }
        }
        if (label === "unknown version") {
          const details = asComparisonRecord(actual.reviews[0])?.unknownDetails;
          assert(
            Array.isArray(details) &&
              details.some(
                (detail: unknown) =>
                  asComparisonRecord(detail)?.code === "version_not_found",
              ),
            `${context}: missing version evidence`,
          );
        }
      } else {
        assert(
          typeof actual === "string" &&
            (mcp.verbose
              ? actual.startsWith("Upgrade review - ")
              : actual.includes("Changes:") &&
                actual.includes("Full evidence:")),
          `${context}: missing report headline`,
        );
        if (!mcp.verbose && identities.length > 1) {
          const rows = [
            ...actual.matchAll(
              /^#(\d+) npm:([^ ]+) .*?\n[\s\S]*?(\d+) require action/gm,
            ),
          ];
          assertDeepEqual(
            rows.map((m) => m[2]).sort(),
            [...identities].sort(),
            context,
          );
          const counts = rows.map((m) => Number(m[3]));
          assertDeepEqual(
            counts,
            [...counts].sort((a, b) => b - a),
            context,
          );
        }
        if (mcp.verbose && options.target.kind === "native") {
          assert(
            actual.includes("Batch triage - statement totals") ||
              actual.includes("Selection:") ||
              actual.includes("No release coverage available."),
            `${context}: missing coverage guidance`,
          );
          if (identities.length > 1) {
            const rows = [
              ...actual.matchAll(
                /^ {2}[^ :]+:([^ ]+) [^\n]+? \(\w+\)\n {4}(\d+) act/gm,
              ),
            ];
            assertDeepEqual(
              rows.map((match) => match[1]).sort(),
              [...identities].sort(),
              `${context}: triage pairs or duplicates changed`,
            );
            const counts = rows.map((match) => Number(match[2]));
            assertDeepEqual(
              counts,
              [...counts].sort((a, b) => b - a),
              `${context}: incorrect ranking`,
            );
          }
        }
      }
      if (options.compare) {
        const expected = await run(options.compare);
        if (format === "json") {
          reportToolComparison(
            context,
            compareUpgradeReviewJson(actual, expected),
          );
        } else {
          assert(
            typeof actual === "string" && typeof expected === "string",
            context,
          );
          reportToolComparison(
            context,
            compareUpgradeReviewText(actual, expected),
          );
        }
      }
    }
  }

  if (options.target.kind === "native") {
    const pub = ["pub:http@1.1.0..1.2.0", "--no-transitive-security", "--json"];
    assertJsonErrorCode(
      await runCliWithEnv([...cliPrefix, ...pub], env, options.target),
      "upgrade review Pub admission",
      "INVALID_ARGUMENT",
    );
    if (options.compare) {
      assertJsonOutput(
        await runCliWithEnv([...cliPrefix, ...pub], env, options.compare),
        "TypeScript upgrade review Pub admission",
      );
      console.log(
        "Known public API differences for upgrade review registry admission: pub",
      );
    }
  }
  console.log("CLI upgrade review live smoke passed");
}

interface ResolveTargetComparison extends PackageComparison {
  locators: Map<string, string>;
}

export function compareResolveTargetJson(
  actual: unknown,
  expected: unknown,
): ResolveTargetComparison {
  const reference = structuredClone(expected);
  const known: string[] = [];
  const locators = new Map<string, string>();
  const record = asComparisonRecord(reference);
  const actualRecord = asComparisonRecord(actual);
  const left = actualRecord?.candidates;
  const right = record?.candidates;
  if (record && actualRecord && Array.isArray(left) && Array.isArray(right)) {
    for (const [index, item] of right.entries()) {
      const provided = asComparisonRecord(left[index]);
      const requested = asComparisonRecord(item);
      if (!provided || !requested) continue;
      const canonical = requested.canonicalKey;
      const replay = requested.target;
      if (
        typeof canonical === "string" &&
        typeof replay === "string" &&
        canonical !== replay &&
        provided.target === canonical &&
        provided.canonicalKey === undefined
      ) {
        locators.set(replay, canonical);
        requested.target = canonical;
        delete requested.canonicalKey;
        known.push(
          `candidates.${index}.target (distinct public replay locator unavailable)`,
        );
      }
      for (const field of ["score", "nameSimilarity"] as const) {
        const a = provided[field];
        const b = requested[field];
        if (
          typeof a === "number" &&
          typeof b === "number" &&
          a !== b &&
          Math.abs(a - b) <=
            Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b))
        ) {
          requested[field] = a;
          known.push(`candidates.${index}.${field} (wire rounding)`);
        }
      }
    }
    const replay =
      typeof record.best === "string" ? locators.get(record.best) : undefined;
    if (replay && replay === actualRecord.best) {
      record.best = replay;
      known.push("best (distinct public replay locator unavailable)");
    }
    if (
      Array.isArray(record.protectedMatches) &&
      Array.isArray(actualRecord.protectedMatches)
    ) {
      record.protectedMatches = record.protectedMatches.map((target, index) => {
        const canonical =
          typeof target === "string" ? locators.get(target) : undefined;
        if (
          canonical &&
          canonical === (actualRecord.protectedMatches as unknown[])[index]
        ) {
          known.push(
            `protectedMatches.${index} (distinct public replay locator unavailable)`,
          );
          return canonical;
        }
        return target;
      });
    }
  }
  return {
    ...compareJsonFields(actual, reference, () => false),
    known,
    locators,
  };
}

export function compareResolveTargetText(
  actual: string,
  expected: string,
  locators: ReadonlyMap<string, string>,
): PackageComparison {
  const known: string[] = [];
  const reference = expected.replace(
    /^( {2}\d+\. | {7})(\S+)(?= (?:\[|·))/gm,
    (line: string, indent: string, locator: string): string => {
      const canonical = locators.get(locator);
      if (!canonical) return line;
      known.push(
        `target ${locator} (distinct public replay locator unavailable)`,
      );
      return `${indent}${canonical}`;
    },
  );
  return {
    known,
    unexpected: actual === reference ? [] : ["terminal text"],
  };
}

const EXAMPLE_QUERY = "Read a JSON file in Rust with serde_json";
const EXAMPLE_TOOL = "get_example";

async function runExampleCliSubset(options: CliSmokeOptions): Promise<void> {
  const isolated = createIsolatedSmokeEnvironment("githits-cli-example-");
  try {
    assertJsonErrorCode(
      await runCliWithEnv(
        ["example", EXAMPLE_QUERY, "--json"],
        isolated.env,
        options.target,
      ),
      "example CLI auth",
      "AUTH_REQUIRED",
    );
    const auth = await runMcpOutput(
      EXAMPLE_TOOL,
      { query: EXAMPLE_QUERY, format: "json" },
      isolated.env,
      options.target,
      1,
    );
    assert(
      assertCleanErrorEnvelope(auth, "example MCP auth").code ===
        "AUTH_REQUIRED",
      "example MCP requires login",
    );
    if (options.target.kind === "native") {
      await assertExampleFixture(options.target, options.compare, isolated.env);
    }
  } finally {
    isolated.cleanup();
  }
  if (options.mode === "live") await runLiveExampleComparison(options);
}

async function assertExampleFixture(
  native: CliLaunchTarget,
  baseline: CliLaunchTarget | undefined,
  isolatedEnv: Record<string, string>,
): Promise<void> {
  const solutionId = "01900000-0000-7000-8000-000000000012";
  const earlier =
    "[Earlier example](https://app.githits.com/solutions/01900000-0000-7000-8000-000000000001)\n\n";
  const source = earlier + exampleDisplayContract.url;
  const markdown = source.replace(
    'print("example")',
    '\tprint("\u001b[31mexample\u001b[0m")\r\n\t# comment',
  );
  const clean = source.replace(
    'print("example")',
    '\tprint("example")\n\t# comment',
  );
  const requestCounts = { public: 0, legacy: 0 };
  let failure: { status: number; code: string } | undefined;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request): Promise<Response> {
      const path = new URL(request.url).pathname;
      if (
        request.method !== "POST" ||
        (path !== "/search" && path !== "/v1/examples/search")
      ) {
        return new Response(null, { status: 404 });
      }
      const isPublic = path === "/v1/examples/search";
      requestCounts[isPublic ? "public" : "legacy"]++;
      const body: unknown = await request.json();
      assertRecord(body, "example request body");
      assert(
        body.query === EXAMPLE_QUERY && body.language === "rust",
        "example request changed the query or language",
      );
      assert(
        body.license_mode === "custom",
        "example request changed the license mode",
      );
      if (isPublic) {
        assertDeepEqual(
          Object.keys(body).sort(),
          ["language", "license_mode", "query"],
          "public example request keys",
        );
      } else {
        assert(
          body.source_format === "cli" || body.source_format === "mcp",
          "TypeScript example requests native source syntax",
        );
        assert(
          body.include_explanation === false,
          "fixture comparison requests the default explanation mode",
        );
      }
      if (failure) {
        return Response.json(
          {
            code: failure.code,
            detail: "Fixture example request was rejected.",
          },
          {
            status: failure.status,
            headers: failure.status === 429 ? { "Retry-After": "12" } : {},
          },
        );
      }
      return isPublic
        ? Response.json({
            result: markdown,
            solution_id: solutionId,
            search_status: "complete",
          })
        : new Response(markdown, {
            headers: { "Content-Type": "text/markdown" },
          });
    },
  });
  try {
    const env = {
      ...isolatedEnv,
      GITHITS_API_TOKEN: "local-example-smoke-token",
      ...smokeApiUrls(server.url.origin),
    };
    const cli = [
      "example",
      EXAMPLE_QUERY,
      "--lang",
      "rust",
      "--license",
      "custom",
    ];
    const mcp = {
      query: EXAMPLE_QUERY,
      language: "rust",
      license_mode: "custom",
    };
    const explain = await runCliWithEnv(
      [...cli, "--explain", "--json"],
      env,
      native,
    );
    assertJsonErrorCode(explain, "example CLI --explain", "UNSUPPORTED_OPTION");
    assert(
      explain.stderr.includes("--explain"),
      "unsupported example option must name --explain",
    );
    assert(
      requestCounts.public === 0,
      "--explain submitted a generation request",
    );
    const invalidExampleCalls = [
      {
        args: ["example", "--json"],
        error: "error: missing required argument 'query'",
      },
      {
        args: ["example", EXAMPLE_QUERY, "--license", "bad-mode", "--json"],
        error:
          "error: option '--license <mode>' argument 'bad-mode' is invalid. Allowed choices are strict, yolo, custom.",
      },
    ];
    const expectedJson = JSON.stringify({
      result: markdown,
      solution_id: solutionId,
    });
    for (const target of baseline ? [native, baseline] : [native]) {
      for (const { args, error } of invalidExampleCalls) {
        const invalid = await runCliWithEnv(args, env, target);
        assertJsonErrorCode(
          invalid,
          "example CLI parse error",
          "INVALID_ARGUMENT",
        );
        assertDeepEqual(
          assertCleanErrorEnvelope(invalid.stderr, "example CLI parse error"),
          { error, code: "INVALID_ARGUMENT", retryable: false },
          "example CLI parse error",
        );
      }
      const text = await runCliWithEnv(cli, env, target);
      assert(
        text.exitCode === 0 && text.stdout === `${clean}\n`,
        "example CLI changed sanitized Markdown or its final newline",
      );
      const json = await runCliWithEnv([...cli, "--json"], env, target);
      assert(
        json.exitCode === 0 && json.stdout === `${expectedJson}\n`,
        "example CLI JSON changed generated Markdown or the solution ID",
      );
      const mcpText = await runMcpOutput(EXAMPLE_TOOL, mcp, env, target);
      assert(
        mcpText === `${markdown.trimEnd()}\n\nsolution_id: ${solutionId}`,
        "example MCP text changed Markdown or its solution ID trailer",
      );
      const mcpJson = await runMcpOutput(
        EXAMPLE_TOOL,
        { ...mcp, format: "json" },
        env,
        target,
      );
      assert(
        mcpJson === expectedJson,
        "example MCP JSON changed generated Markdown or the solution ID",
      );

      failure = { status: 429, code: "RATE_LIMITED" };
      const quota = await runCliWithEnv([...cli, "--json"], env, target);
      assertJsonErrorCode(quota, "example CLI quota", "RATE_LIMITED");
      const parsed = assertCleanErrorEnvelope(
        quota.stderr,
        "example CLI quota",
      );
      assert(
        parsed.retryable &&
          parsed.details?.retryAfterSeconds === 12 &&
          parsed.details?.status === 429,
        "example quota recovery lost Retry-After or status",
      );
      failure = { status: 401, code: "REAUTH_REQUIRED" };
      const reauth = await runMcpOutput(
        EXAMPLE_TOOL,
        { ...mcp, format: "json" },
        env,
        target,
        1,
      );
      assertDeepEqual(
        assertCleanErrorEnvelope(reauth, "example MCP provider reauth"),
        {
          error: "Please sign in again to continue.",
          code: "REAUTH_REQUIRED",
          retryable: false,
          details: {
            action:
              "Sign in again in the GitHits app, then retry your request.",
          },
        },
        "example MCP provider reauth",
      );
      failure = { status: 403, code: "TERMS_ACCEPTANCE_REQUIRED" };
      const terms = await runCliWithEnv([...cli, "--json"], env, target);
      assertJsonErrorCode(
        terms,
        "example CLI terms",
        "TERMS_ACCEPTANCE_REQUIRED",
      );
      const termsError = assertCleanErrorEnvelope(
        terms.stderr,
        "example CLI terms",
      );
      assert(
        !termsError.retryable &&
          termsError.details?.action === "githits settings terms accept",
        "example terms recovery lost the acceptance action",
      );
      failure = { status: 504, code: "TIMEOUT" };
      for (const [preset, appUrl] of [
        ["prod", "https://app.githits.com/"],
        ["dev", "https://dev.githits.com/"],
      ] as const) {
        const presetEnv = { ...env, GITHITS_ENV: preset, NO_COLOR: "1" };
        const summary =
          "Failed to get example: The request timed out. A result may already have been saved.";
        const cliMessage = `${summary} Open Agent sessions at ${appUrl} and allow 5-10 minutes for the example to appear before running again.`;
        const mcpMessage = `${summary} Do not resubmit automatically. Ask the user to check Agent sessions at ${appUrl}; the example can take 5-10 minutes to appear.`;
        const cliContext = `example CLI ${preset} uncertain timeout`;
        const mcpContext = `example MCP ${preset} uncertain timeout`;

        const cliText = await runCliWithEnv(cli, presetEnv, target);
        assert(cliText.exitCode === 1, `${cliContext}: expected failure`);
        assertDeepEqual(
          cliText.stderr.trim().replace(/\s+/g, " "),
          cliMessage,
          cliContext,
        );
        const cliJson = await runCliWithEnv(
          [...cli, "--json"],
          presetEnv,
          target,
        );
        assertJsonErrorCode(cliJson, cliContext, "TIMEOUT");
        assertDeepEqual(
          assertCleanErrorEnvelope(cliJson.stderr, cliContext),
          { error: cliMessage, code: "TIMEOUT", retryable: false },
          cliContext,
        );
        const mcpText = await runMcpOutput(
          EXAMPLE_TOOL,
          mcp,
          presetEnv,
          target,
          1,
        );
        assertDeepEqual(
          mcpText.trim().replace(/\s+/g, " "),
          mcpMessage,
          mcpContext,
        );
        const mcpJson = await runMcpOutput(
          EXAMPLE_TOOL,
          { ...mcp, format: "json" },
          presetEnv,
          target,
          1,
        );
        assertDeepEqual(
          assertCleanErrorEnvelope(mcpJson, mcpContext),
          { error: mcpMessage, code: "TIMEOUT", retryable: false },
          mcpContext,
        );
      }
      failure = undefined;
    }
    failure = { status: 400, code: "VALIDATION_ERROR" };
    const validation = await runCliWithEnv([...cli, "--json"], env, native);
    assertJsonErrorCode(
      validation,
      "example CLI rejected language",
      "INVALID_ARGUMENT",
    );
    const validationError = assertCleanErrorEnvelope(
      validation.stderr,
      "example CLI rejected language",
    );
    assert(
      !validationError.retryable &&
        validationError.details?.apiCode === "VALIDATION_ERROR",
      "example validation lost the public error code",
    );
    failure = { status: 503, code: "UPSTREAM_UNAVAILABLE" };
    const unavailable = await runCliWithEnv([...cli, "--json"], env, native);
    assertJsonErrorCode(
      unavailable,
      "example CLI uncertain server error",
      "BACKEND_ERROR",
    );
    const serverError = assertCleanErrorEnvelope(
      unavailable.stderr,
      "example CLI uncertain server error",
    );
    assert(
      !serverError.retryable &&
        serverError.error.includes("may already have been saved") &&
        serverError.error.includes(
          "Open Agent sessions at https://app.githits.com/",
        ),
      "an example server error must not recommend immediate resubmission",
    );
    const mcpUnavailable = await runMcpOutput(
      EXAMPLE_TOOL,
      { ...mcp, format: "json" },
      env,
      native,
      1,
    );
    const mcpServerError = assertCleanErrorEnvelope(
      mcpUnavailable,
      "example MCP uncertain server error",
    );
    assert(
      mcpServerError.code === "BACKEND_ERROR" &&
        !mcpServerError.retryable &&
        mcpServerError.error.includes(
          "Do not resubmit automatically. Ask the user to check Agent sessions at https://app.githits.com/; the example can take 5-10 minutes to appear.",
        ),
      "MCP must ask the user to check Agent sessions after an uncertain server error",
    );
    assertDeepEqual(
      requestCounts,
      { public: 18, legacy: baseline ? 15 : 0 },
      "one fixture submission per example call",
    );
    console.log(
      "Example fixture passed: CLI/MCP Markdown and JSON, unsupported option, quota, authorization recovery, validation, uncertain timeout, single submission",
    );
  } finally {
    server.stop(true);
  }
}

async function runLiveExampleComparison(
  options: CliSmokeOptions,
): Promise<void> {
  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  const cli = ["example", EXAMPLE_QUERY, "--lang", "rust", "--json"];
  const mcp = { query: EXAMPLE_QUERY, language: "rust", format: "json" };
  let submissions = 0;
  for (const [label, target] of [
    ["target", options.target],
    ["TypeScript baseline", options.compare],
  ] as const) {
    if (!target) continue;
    submissions++;
    console.log(`Submitting generation ${submissions} (${label} CLI)`);
    const cliResult = await runCliWithEnv(cli, env, target);
    const cliMetadata = exampleLiveMetadata(
      assertJsonOutput(cliResult, "live example CLI"),
      "live example CLI",
    );
    console.log(`Completed ${label} CLI: ${JSON.stringify(cliMetadata)}`);
    submissions++;
    console.log(`Submitting generation ${submissions} (${label} MCP)`);
    const mcpMetadata = await trackSmokeStep("mcp example generation", () =>
      withMcpClient(target, { env }, async (client) => {
        const result = await client.callTool(
          { name: EXAMPLE_TOOL, arguments: mcp },
          undefined,
          { timeout: 260_000 },
        );
        assert(
          !result.isError &&
            Array.isArray(result.content) &&
            result.content.length === 1,
          "live example MCP must return one successful text block",
        );
        const content: unknown = result.content[0];
        assertRecord(content, "live example MCP content");
        assert(
          content.type === "text" && typeof content.text === "string",
          "live example MCP expected JSON text",
        );
        return exampleLiveMetadata(
          parseJson(content.text, "live example MCP"),
          "live example MCP",
        );
      }),
    );
    console.log(`Completed ${label} MCP: ${JSON.stringify(mcpMetadata)}`);
  }
  console.log(
    `Checked ${submissions} separate generations. Generated prose, source evidence, citation syntax and saved IDs may differ. The exact output comparison uses the loopback fixture.`,
  );
}

function exampleLiveMetadata(
  value: unknown,
  context: string,
): { markdownBytes: number; sourceLinks: number; nativeReadCalls: number } {
  assertRecord(value, context);
  assertDeepEqual(
    Object.keys(value).sort(),
    ["result", "solution_id"],
    `${context} envelope`,
  );
  const { result, solution_id } = value;
  assert(
    typeof result === "string" && typeof solution_id === "string",
    `${context} missing Markdown or solution ID`,
  );
  assert(
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(solution_id),
    `${context} invalid solution ID`,
  );
  assert(
    result.trimEnd().endsWith(`/solutions/${solution_id})`),
    `${context} saved link and solution ID disagree`,
  );
  const sourceLinks = [
    ...result.matchAll(/^\s*- \[Source \d+\]\(https?:\/\//gm),
  ].length;
  assert(
    sourceLinks > 0,
    `${context} expected at least one source link for the pinned query`,
  );
  return {
    markdownBytes: Buffer.byteLength(result),
    sourceLinks,
    nativeReadCalls: [
      ...result.matchAll(/^\s+(?:npx githits@latest read |read\(\{)/gm),
    ].length,
  };
}

async function runResolveTargetCliSubset(
  options: CliSmokeOptions,
): Promise<void> {
  const tool = "resolve_target";
  const isolated = createIsolatedSmokeEnvironment("githits-cli-resolve-");
  try {
    assertJsonErrorCode(
      await runCliWithEnv(
        ["resolve", "express", "--json"],
        isolated.env,
        options.target,
      ),
      "resolve CLI auth",
      "AUTH_REQUIRED",
    );
    const mcpError = await runMcpOutput(
      tool,
      { name: "express", format: "json" },
      isolated.env,
      options.target,
      1,
    );
    assert(
      assertCleanErrorEnvelope(mcpError, "resolve MCP auth").code ===
        "AUTH_REQUIRED",
      "resolve MCP requires an authenticated login",
    );
    console.log("CLI resolve unauthenticated smoke passed");
  } finally {
    isolated.cleanup();
  }
  if (options.mode === "unauthenticated") return;
  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  const probe = await runCliWithEnv(
    ["resolve", "express", "--json"],
    env,
    options.target,
  );
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "resolve probe").code ===
      "AUTH_REQUIRED"
  ) {
    assert(
      !options.compare,
      "Authenticated resolve comparison requires a login",
    );
    console.log("AUTH_REQUIRED: live resolve smoke skipped");
    return;
  }
  assertJsonOutput(probe, "resolve probe");
  const cases: {
    label: string;
    args: string[];
    input: Record<string, unknown>;
    empty?: boolean;
  }[] = [
    {
      label: "exact",
      args: [
        "express",
        "--registry",
        "npm",
        "--prefer-kind",
        "package",
        "--limit",
        "3",
      ],
      input: {
        name: "express",
        registries: ["npm"],
        preferred_kind: "package",
        limit: 3,
      },
    },
    {
      label: "ambiguous",
      args: ["phoenix", "--limit", "1"],
      input: { name: "phoenix", limit: 1 },
    },
    {
      label: "sparse",
      args: ["lodahs", "--registry", "npm", "--limit", "1", "--verbose"],
      input: { name: "lodahs", registries: ["npm"], limit: 1, verbose: true },
    },
    {
      label: "unknown",
      args: ["ghphasefourresolvemissingzzqx32596", "--limit", "3"],
      input: { name: "ghphasefourresolvemissingzzqx32596", limit: 3 },
      empty: true,
    },
    {
      label: "replay locator",
      args: ["golang.org/x/time", "--registry", "go", "--limit", "3"],
      input: { name: "golang.org/x/time", registries: ["go"], limit: 3 },
    },
    {
      label: "docs preference",
      args: ["pydantic docs", "--prefer-kind", "site", "--limit", "3"],
      input: { name: "pydantic docs", preferred_kind: "site", limit: 3 },
    },
  ];
  for (const fixture of cases) {
    for (const surface of ["CLI", "MCP"] as const) {
      let locators = new Map<string, string>();
      for (const format of ["json", "text"] as const) {
        const context = `resolve ${fixture.label} ${surface} ${format}`;
        const run = async (target: CliLaunchTarget): Promise<string> => {
          if (surface === "MCP") {
            return runMcpOutput(
              tool,
              { ...fixture.input, format },
              env,
              target,
            );
          }
          const result = await runCliWithEnv(
            [
              "resolve",
              ...fixture.args,
              ...(format === "json" ? ["--json"] : []),
            ],
            env,
            target,
          );
          assert(
            result.exitCode === (fixture.empty ? 1 : 0),
            `${context}: exit ${result.exitCode}\n${result.stderr}`,
          );
          assert(
            result.stdout.trim().length > 0,
            `${context}: expected stdout`,
          );
          return result.stdout;
        };
        const actual = await run(options.target);
        if (format === "json") {
          assert(
            actual.endsWith("\n") === (surface === "CLI"),
            `${context}: unexpected JSON line ending`,
          );
          const value = parseJson(actual, context);
          assertRecord(value, context);
          assert(
            Array.isArray(value.candidates) &&
              Array.isArray(value.protectedMatches),
            `${context}: expected resolver lists`,
          );
          if (fixture.empty) {
            assert(
              value.candidates.length === 0 && value.best === undefined,
              `${context}: expected empty result`,
            );
          } else if (fixture.label === "ambiguous") {
            assert(
              value.ambiguous === true &&
                value.ambiguousReason === "duplicate_exact_name",
              `${context}: expected exact-name ambiguity`,
            );
          } else {
            assert(
              typeof value.best === "string" && value.candidates.length > 0,
              `${context}: expected identity evidence`,
            );
          }
          if (options.compare) {
            const comparison = compareResolveTargetJson(
              value,
              parseJson(await run(options.compare), context),
            );
            locators = comparison.locators;
            reportToolComparison(context, comparison);
          }
        } else {
          assertNotJson(actual, context);
          if (fixture.empty) {
            assert(
              actual.startsWith("No targets found for "),
              `${context}: expected no-target guidance`,
            );
          } else {
            assert(
              actual.includes("Targets:"),
              `${context}: expected candidate groups`,
            );
          }
          if (options.compare) {
            reportToolComparison(
              context,
              compareResolveTargetText(
                actual,
                await run(options.compare),
                locators,
              ),
            );
          }
        }
      }
    }
  }

  if (options.target.kind === "native") {
    const cli = [
      "resolve",
      "http",
      "--registry",
      "pub",
      "--prefer-kind",
      "package",
      "--limit",
      "1",
      "--json",
    ];
    const mcp = {
      name: "http",
      registries: ["pub"],
      preferred_kind: "package",
      limit: 1,
      format: "json",
    };
    const failure = await runCliWithEnv(cli, env, options.target);
    assertJsonErrorCode(failure, "resolve Pub CLI", "INVALID_ARGUMENT");
    for (const failureJson of [
      failure.stderr,
      await runMcpOutput(tool, mcp, env, options.target, 1),
    ]) {
      const issue = assertCleanErrorEnvelope(failureJson, "resolve Pub filter");
      assert(
        issue.code === "INVALID_ARGUMENT" &&
          issue.details?.apiCode === "VALIDATION_ERROR",
        "expected the typed public Pub filter rejection",
      );
    }
    if (options.compare) {
      const reference = assertJsonOutput(
        await runCliWithEnv(cli, env, options.compare),
        "TypeScript resolve Pub",
      );
      const referenceMcp = parseJson(
        await runMcpOutput(tool, mcp, env, options.compare),
        "TypeScript MCP resolve Pub",
      );
      assert(
        asComparisonRecord(reference)?.best === "pub:http" &&
          asComparisonRecord(referenceMcp)?.best === "pub:http",
        "expected the reference hosts to accept the Pub filter",
      );
      console.log(
        "Known public API differences for resolve registry admission: pub",
      );
    }
  }
  console.log("CLI resolve live smoke passed");
}

export function compareDependencyJson(
  actual: unknown,
  expected: unknown,
): PackageComparison {
  const record = asComparisonRecord(actual);
  const details = asComparisonRecord(record?.details);
  return compareJsonFields(actual, expected, (path) => {
    if (
      path === "registryRepository" &&
      record?.registryRepository === undefined
    )
      return true;
    if (
      record?.code === "VERSION_NOT_FOUND" &&
      details?.availablePackageVersions === undefined
    ) {
      return (
        path === "details.availablePackageVersions" || path === "details.action"
      );
    }
    return false;
  });
}

export function compareCodeDiffJson(
  actual: unknown,
  expected: unknown,
): PackageComparison {
  return compareJsonFields(
    actual,
    expected,
    (path) =>
      path === "from.releaseCorrespondence" ||
      path === "to.releaseCorrespondence" ||
      path === "details.codeDiffResolution",
  );
}

export function compareVulnerabilityJson(
  actual: unknown,
  expected: unknown,
): PackageComparison {
  // REST only has a record locator. Verify that locator, even when GraphQL
  // has an original publication URL instead.
  const reference = structuredClone(expected);
  const summary = asComparisonRecord(asComparisonRecord(reference)?.summary);
  if (
    summary?.total === 0 &&
    summary.corpusChecks &&
    !asComparisonRecord(asComparisonRecord(actual)?.summary)?.corpusChecks
  ) {
    summary.sourceCoverage = "unknown";
    summary.feedFreshness = "unknown";
  }
  for (const section of [undefined, "related"]) {
    const owner = (report: unknown): Record<string, unknown> | undefined =>
      section
        ? asComparisonRecord(asComparisonRecord(report)?.[section])
        : asComparisonRecord(report);
    const nativeRows = owner(actual)?.advisories;
    const rows = owner(reference)?.advisories;
    if (Array.isArray(nativeRows) && Array.isArray(rows)) {
      for (const [index, row] of rows.entries()) {
        if (
          row.sourcePublisher &&
          !nativeRows[index]?.sourcePublisher &&
          typeof row.id === "string"
        )
          row.advisoryUrl = advisoryRecordUrl(row.id);
      }
    }
  }
  return compareJsonFields(actual, reference, (path) =>
    /^(?:related\.advisories\.\d+\.(?:sourcePublisher|sourceId)|summary\.(?:corpusChecks|assessmentComplete|latestAdvisoryModifiedAt|samplePublishers|nonAffectingExamples)|registryRepository|sourceDetails|bundledSourceDetails|bundledUpgradeGuidance\.(?:candidates\.\d+\.components\.\d+\.installedVersions|(?:candidates\.\d+\.)?coverageGaps\.\d+\.divergedFixBoundary)|advisories\.\d+\.(?:advisoryPublications|sourcePublisher|sourceId|relationship|assessmentComplete|evidence|verifiedSourceFix)|bundledAdvisoryGroups\.\d+\.(?:artifactDigest|advisories\.\d+\.(?:advisoryPublications|matches)))$/.test(
      path,
    ),
  );
}

export function compareVulnerabilityText(
  actual: string,
  expected: string,
): PackageComparison {
  const known: string[] = [];
  expected = withoutCorpusRows(actual, expected, known);
  if (
    known.length &&
    /^No known direct vulnerabilities found(?:\.| \(.*\)\.)$/m.test(expected)
  ) {
    expected = expected.replace(
      /^No known direct vulnerabilities found.*$/m,
      "$&\nSource coverage and feed freshness unavailable.",
    );
  }
  // REST lacks the whole sample. Its optional publishers and prose may wrap
  // without indentation. Keep the edit date and coverage caveat independent.
  const sampleHeading = /^(?:Excluded example:|Non-affecting examples:)/m;
  if (!sampleHeading.test(actual) && sampleHeading.test(expected)) {
    const stripped = expected.replace(
      /^(?:Excluded example:|Non-affecting examples:)[\s\S]*?\n(?=Latest advisory edit:|Source coverage and feed freshness)/m,
      "",
    );
    if (stripped !== expected) {
      known.push("excluded advisory sample");
      expected = stripped;
    }
  }
  if (
    !actual.includes("Details: ") &&
    /^Details: (?:--details|details=true)$/m.test(expected)
  ) {
    known.push("direct report details action");
    expected = expected.replace(/^Details: (?:--details|details=true)\n/m, "");
  }
  const inlinePublication =
    /^ {4}[A-Z_]+(?: [^\s]+)?(?: +|\n +)https?:\/\/\S+\n/gm;
  if (!actual.match(inlinePublication) && expected.match(inlinePublication)) {
    known.push("inline advisory publications");
    expected = expected.replace(inlinePublication, "");
  }
  if (
    !actual.includes("Latest advisory edit:") &&
    expected.includes("Latest advisory edit:")
  ) {
    known.push("latest advisory edit");
    expected = expected.replace(/^Latest advisory edit:\s+\S+\n/m, "");
  }
  if (
    !actual.includes("Advisory sources\n") &&
    expected.includes("Advisory sources\n")
  ) {
    known.push("advisory publications");
    expected = expected
      .replace(/\n\nAdvisory sources\n[\s\S]*?(?=\n\n|$)/, "")
      .replace(
        /^([^\n]+?\S) \[\d+(?:,\d+)*\](?= {2}(?:\[|\d{4}-\d{2}-\d{2}))/gm,
        "$1",
      )
      .replace(/^( {4}\S+) \[\d+(?:,\d+)*\](?= \S|$)/gm, "$1");
  }
  if (!actual.includes("      File:") && expected.includes("      File:")) {
    known.push("individual bundled file matches and verified fixes");
    // Native lists paths per group. TypeScript repeats them per advisory.
    const paths = new Set(
      Array.from(expected.matchAll(/^ {6}File: .*$/gm), ([line]) =>
        line
          .slice("      File: ".length)
          .replace(/ \(\d+ matching symbols?\)$/, ""),
      ),
    );
    actual = actual.replace(
      /\n {4}File: ([^\n]*)/g,
      (line: string, path: string) => (paths.has(path) ? "" : line),
    );
    expected = expected.replace(
      /\n {6}(?:File:|Verified fix for this advisory)[^\n]*(?:\n {6}[^\n]*)*/g,
      "",
    );
  }
  const directSource =
    /^Full advisory report: githits vulns --verbose --json -- [^\n]+$/m;
  if (!directSource.test(actual) && directSource.test(expected)) {
    known.push("standalone advisory report action");
    expected = expected.replace(
      /\nFull advisory report: githits vulns --verbose --json -- [^\n]+/,
      "",
    );
  }
  const sourceGuidance = [
    "Full reports: add --details for selected package advisories.",
    "Full reports: add --details for selected package and Related advisories.",
    "Full advisory report: use details=true for selected package advisories.",
    "Full advisory report: use details=true for selected package and Related\nadvisories.",
  ];
  for (const guidance of sourceGuidance) {
    if (!actual.includes(guidance) && expected.includes(guidance)) {
      known.push("full source report guidance");
      expected = expected.replace(`\n${guidance}`, "");
    }
  }
  return {
    known,
    unexpected:
      actual.trimEnd() === expected.trimEnd() ? [] : ["terminal text"],
  };
}

export function compareChangelogJson(
  actual: unknown,
  expected: unknown,
): PackageComparison {
  const report = asComparisonRecord(expected);
  const entries = asComparisonRecord(report?.entries)?.items;
  const entry =
    Array.isArray(entries) && entries.length === 1
      ? asComparisonRecord(entries[0])
      : undefined;
  const statements = asComparisonRecord(report?.statements);
  const coverage = statements?.coverage;
  const release =
    Array.isArray(coverage) && coverage.length === 1
      ? asComparisonRecord(coverage[0])
      : undefined;
  const emptyGeneration =
    report?.mode === "exact" &&
    entry?.hasChangelog === false &&
    release?.version === entry.version &&
    release?.status === "without_notes" &&
    statements?.count === 0 &&
    statements.totalCount === 0 &&
    statements.matchingCount === 0 &&
    Array.isArray(statements.items) &&
    statements.items.length === 0;
  const analysis = report?.analysis;
  const onlyCommitAnalysis =
    Array.isArray(analysis) &&
    analysis.every((item) => {
      const notice = asComparisonRecord(item);
      return (
        notice?.version === entry?.version &&
        (notice?.kind === "commit_analysis_incomplete" ||
          notice?.kind === "commit_analysis_unavailable")
      );
    });
  return compareJsonFields(
    actual,
    expected,
    (path) =>
      /^(?:statements\.items\.\d+\.(?:commits|commitsOmitted)|statements\.coverage\.\d+\.generation)$/.test(
        path,
      ) ||
      (emptyGeneration &&
        (path === "statements" || (path === "analysis" && onlyCommitAnalysis))),
  );
}

export function compareChangelogText(
  actual: string,
  expected: string,
): PackageComparison {
  const known: string[] = [];
  const noNotes = "Upstream release notes aren't available to this request.";
  if (actual.includes(noNotes) && expected.includes(noNotes)) {
    const summary =
      /\n\nChangelog statements\n {2}0 statements of 0 parsed \| versions: 0 classified \| 0 not assessed \| 1 without\n {2}notes in this response \| 0 without parsed statements\n {2}Missing or unparseable notes are not evidence of no risk\./;
    if (!actual.includes("Changelog statements\n") && summary.test(expected)) {
      expected = expected.replace(summary, "");
      known.push("empty statement coverage");
    }
    const notice =
      /\n {2}Commit-based changelog analysis was unavailable \([a-z_]+\)\./;
    if (!notice.test(actual) && notice.test(expected)) {
      expected = expected.replace(notice, "");
      known.push("commit-based changelog generation");
    }
  }
  return {
    known,
    unexpected:
      actual.trimEnd() === expected.trimEnd() ? [] : ["terminal text"],
  };
}

async function runChangelogCliSubset(options: CliSmokeOptions): Promise<void> {
  const latest = ["pkg", "changelog", "npm:express", "--limit", "2", "--json"];
  const isolated = createIsolatedSmokeEnvironment("githits-cli-changelog-");
  try {
    assertJsonErrorCode(
      await runCliWithEnv(latest, isolated.env, options.target),
      "changelog auth",
      "AUTH_REQUIRED",
    );
    const mcpError = await runMcpOutput(
      "pkg_changelog",
      { target: "npm:express", limit: 2, format: "json" },
      isolated.env,
      options.target,
      1,
    );
    assert(
      assertCleanErrorEnvelope(mcpError, "changelog MCP auth").code ===
        "AUTH_REQUIRED",
      "changelog MCP auth requires an authenticated login",
    );
    console.log("CLI changelog unauthenticated smoke passed");
  } finally {
    isolated.cleanup();
  }
  if (options.mode === "unauthenticated") return;
  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  const probe = await runCliWithEnv(latest, env, options.target);
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "changelog probe").code ===
      "AUTH_REQUIRED"
  ) {
    assert(
      !options.compare,
      "Authenticated changelog comparison requires a login",
    );
    console.log("AUTH_REQUIRED: live changelog smoke skipped");
    return;
  }
  assertJsonOutput(probe, "changelog probe");

  const express = "npm:express@4.20.0";
  const range = "npm:express@4.19.2..4.20.0";
  const cases = [
    {
      label: "latest",
      target: "npm:express",
      mode: "latest",
      view: "statements",
      cli: ["--limit", "2"],
      mcp: { limit: 2 },
    },
    {
      label: "capped",
      target: "npm:express@..4.20.0",
      mode: "latest",
      view: "statements",
      cli: ["--limit", "2"],
      mcp: { limit: 2 },
    },
    {
      label: "exact",
      target: express,
      mode: "exact",
      view: "statements",
      cli: [],
      mcp: { from_version: "4.19.2", to_version: "4.20.0" },
    },
    {
      label: "exact GitHub release",
      target: "crates:serde@1.0.200",
      mode: "exact",
      view: "statements",
      cli: [],
      mcp: {},
    },
    {
      label: "verbatim",
      target: express,
      mode: "exact",
      view: "body",
      cli: ["--verbatim"],
      mcp: { verbatim: true },
    },
    {
      label: "important range",
      target: range,
      mode: "range",
      view: "statements",
      cli: ["--changes", "important"],
      mcp: { changes: "important" },
    },
    {
      label: "timeline range",
      target: range,
      mode: "range",
      view: "timeline",
      cli: ["--no-body"],
      mcp: { omit_bodies: true },
    },
    {
      label: "without notes",
      target: "npm:@types/node@22.0.0",
      mode: "exact",
      view: "no notes",
      cli: [],
      mcp: {},
    },
    {
      label: "body preview",
      target: express,
      mode: "exact",
      view: "statements",
      cli: null,
      mcp: { body_lines: 2 },
    },
  ];
  for (const { label, target, mode, view, cli, mcp } of cases) {
    for (const [surface, format] of [
      ["CLI", "text"],
      ["CLI", "json"],
      ["MCP", "text"],
      ["MCP", "json"],
    ] as const) {
      if (surface === "CLI" && cli === null) continue;
      const context = `changelog ${label} ${surface} ${format}`;
      const run = async (launch: CliLaunchTarget): Promise<unknown> => {
        if (surface === "MCP") {
          const output = await runMcpOutput(
            "pkg_changelog",
            { target, ...mcp, format },
            env,
            launch,
          );
          return format === "json" ? parseJson(output, context) : output;
        }
        const output = await runCliWithEnv(
          [
            "pkg",
            "changelog",
            target,
            ...(cli ?? []),
            ...(format === "json" ? ["--json"] : []),
          ],
          env,
          launch,
        );
        return format === "json"
          ? assertJsonOutput(output, context)
          : assertCompleteTerminalOutput(output, context);
      };
      const actual = await run(options.target);
      if (format === "json") {
        assertRecord(actual, context);
        assertRecord(actual.entries, context);
        const { items } = actual.entries;
        assert(
          actual.mode === mode && Array.isArray(items) && items.length > 0,
          `${context}: missing release evidence`,
        );
        if (view === "statements") {
          assertRecord(actual.statements, context);
          assert(
            Array.isArray(actual.statements.items) &&
              actual.statements.items.length > 0,
            `${context}: missing statements`,
          );
        } else if (view !== "no notes") {
          assert(
            actual.statements === undefined,
            `${context}: unexpected statement selection`,
          );
        }
        assert(
          view === "body"
            ? typeof items[0].body === "string"
            : items.every((entry) => entry.body === undefined),
          `${context}: invalid body selection`,
        );
        if (view === "no notes") {
          assert(
            items[0].hasChangelog === false,
            `${context}: missing upstream note status`,
          );
        }
      } else {
        assert(
          typeof actual === "string" && actual.includes(`| ${mode}`),
          `${context}: missing selection context`,
        );
      }
      if (!options.compare) continue;
      const expected = await run(options.compare);
      reportToolComparison(
        context,
        format === "json"
          ? compareChangelogJson(actual, expected)
          : compareChangelogText(String(actual), String(expected)),
      );
    }
  }
  await assertChangelogVersionRecovery(options, env);
  console.log("CLI changelog live smoke passed");
}

async function assertChangelogVersionRecovery(
  options: CliSmokeOptions,
  env: Record<string, string>,
): Promise<void> {
  const missing = "npm:express@9999.0.0";
  for (const surface of ["CLI", "MCP"] as const) {
    const context = `changelog ${surface} version recovery`;
    const run = async (launch: CliLaunchTarget): Promise<ErrorEnvelope> => {
      if (surface === "MCP") {
        const output = await runMcpOutput(
          "pkg_changelog",
          { target: missing, omit_bodies: true, format: "json" },
          env,
          launch,
          1,
        );
        return assertCleanErrorEnvelope(output, context);
      }
      const output = await runCliWithEnv(
        ["pkg", "changelog", missing, "--no-body", "--json"],
        env,
        launch,
      );
      assert(output.exitCode !== 0, `${context}: expected command failure`);
      return assertCleanErrorEnvelope(output.stderr, context);
    };
    const actual = await run(options.target);
    assert(
      actual.code === "VERSION_NOT_FOUND",
      `${context}: missing error code`,
    );
    const versions = actual.details?.availablePackageVersions;
    assert(
      Array.isArray(versions) && typeof versions[0] === "string",
      `${context}: no available version`,
    );
    const target = `npm:express@${versions[0]}`;
    const args = ["pkg", "changelog", target, "--no-body", "--json"];
    const action =
      surface === "CLI"
        ? `Try: githits ${args.join(" ")}`
        : `Retry pkg_changelog with target=${JSON.stringify(target)}.`;
    assert(
      actual.details?.action === action,
      `${context}: wrong replay action`,
    );
    if (options.compare) {
      reportToolComparison(
        context,
        compareChangelogJson(actual, await run(options.compare)),
      );
    }
    const replay =
      surface === "CLI"
        ? assertJsonOutput(
            await runCliWithEnv(args, env, options.target),
            context,
          )
        : parseJson(
            await runMcpOutput(
              "pkg_changelog",
              { target, omit_bodies: true, format: "json" },
              env,
              options.target,
            ),
            context,
          );
    assertRecord(replay, context);
    assertRecord(replay.entries, context);
    assert(
      Array.isArray(replay.entries.items) &&
        replay.entries.items[0]?.version === versions[0],
      `${context}: wrong recovered version`,
    );
    console.log(`Replayed ${context}`);
  }
}

async function runVulnerabilityCliSubset(
  options: CliSmokeOptions,
): Promise<void> {
  const direct = ["pkg", "vulns", "npm:lodash@4.17.20"];
  const isolated = createIsolatedSmokeEnvironment("githits-cli-vulnerability-");
  try {
    assertJsonErrorCode(
      await runCliWithEnv([...direct, "--json"], isolated.env, options.target),
      "vulnerability auth",
      "AUTH_REQUIRED",
    );
    console.log("CLI vulnerability unauthenticated smoke passed");
  } finally {
    isolated.cleanup();
  }
  if (options.mode === "unauthenticated") return;
  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  const probe = await runCliWithEnv([...direct, "--json"], env, options.target);
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "vulnerability probe").code ===
      "AUTH_REQUIRED"
  ) {
    assert(
      !options.compare,
      "Authenticated vulnerability comparison requires a login",
    );
    console.log("AUTH_REQUIRED: live vulnerability smoke skipped");
    return;
  }
  assertJsonOutput(probe, "vulnerability probe");

  const bundled = "npm:@bufbuild/buf-linux-x64@1.49.0";
  const cases = [
    { label: "bundled", spec: bundled, cli: [], mcp: {} },
    {
      label: "bundled expanded",
      spec: bundled,
      cli: ["--verbose"],
      mcp: { verbose: true },
    },
    {
      label: "regular",
      spec: "npm:lodash@4.17.20",
      cli: [],
      mcp: {},
    },
    {
      label: "scoped",
      spec: "npm:express@4.17.1",
      cli: ["--scope", "all", "--severity", "medium"],
      mcp: { advisory_scope: "all", min_severity: "medium" },
    },
    {
      label: "non-npm",
      spec: "pypi:requests@2.31.0",
      cli: [],
      mcp: {},
    },
    {
      label: "unknown scope",
      spec: "npm:lodash@4.17.20",
      cli: ["--scope", "unknown"],
      mcp: { advisory_scope: "unknown" },
    },
    {
      label: "empty",
      spec: "npm:is-number@7.0.0",
      cli: [],
      mcp: {},
    },
    {
      label: "missing version",
      spec: "npm:express@9999.0.0",
      cli: ["--severity", "medium"],
      mcp: { min_severity: "medium" },
      error: "VERSION_NOT_FOUND",
    },
  ];
  for (const sample of cases) {
    for (const format of ["text", "json"] as const) {
      if (format === "text" && sample.error) continue;
      for (const surface of ["CLI", "MCP"] as const) {
        const context = `vulnerabilities ${sample.label} ${surface} ${format}`;
        const expectedStatus = sample.error ? 1 : 0;
        const argv = [
          "pkg",
          "vulns",
          sample.spec,
          ...sample.cli,
          ...(format === "json" ? ["--json"] : []),
        ];
        const args = { target: sample.spec, ...sample.mcp, format };
        const execute = async (target: CliLaunchTarget): Promise<unknown> => {
          if (surface === "MCP") {
            const output = await runMcpOutput(
              "pkg_vulns",
              args,
              env,
              target,
              expectedStatus,
            );
            return format === "json" ? JSON.parse(output) : output;
          }
          const output = await runCliWithEnv(argv, env, target);
          assert(
            output.exitCode === expectedStatus,
            `${context}: unexpected command status ${output.exitCode}`,
          );
          if (format === "text") return output.stdout;
          return sample.error
            ? assertCleanErrorEnvelope(output.stderr, context)
            : assertJsonOutput(output, context);
        };
        const observed = await execute(options.target);
        if (sample.error) {
          assertRecord(observed, context);
          assert(
            observed.code === sample.error,
            `${context}: unexpected lookup error`,
          );
          assertRecord(observed.details, context);
          const versions = observed.details.availablePackageVersions;
          const action = observed.details.action;
          assert(
            Array.isArray(versions) && versions.length > 0,
            `${context}: no typed version alternatives`,
          );
          assert(
            typeof action === "string",
            `${context}: no typed version action`,
          );
          const next = `npm:express@${versions[0]}`;
          if (surface === "CLI") {
            const command =
              /^Try: githits (pkg vulns [A-Za-z0-9_:@%=,./ -]+)$/.exec(
                action,
              )?.[1];
            const retryArgs = command?.split(" ");
            assert(
              retryArgs !== undefined && retryArgs.includes(next),
              `${context}: malformed CLI action`,
            );
            const replay = assertJsonOutput(
              await runCliWithEnv(retryArgs, env, options.target),
              context,
            );
            assertRecord(replay, context);
            assert(
              replay.name === "express",
              `${context}: retry did not yield a report`,
            );
          } else {
            assert(
              action === `Retry pkg_vulns with target=${JSON.stringify(next)}.`,
              `${context}: malformed MCP action`,
            );
            const replay = JSON.parse(
              await runMcpOutput(
                "pkg_vulns",
                { ...args, target: next },
                env,
                options.target,
              ),
            );
            assertRecord(replay, context);
            assert(
              replay.name === "express",
              `${context}: retry did not yield a report`,
            );
          }
          console.log(`Replayed ${context}`);
        } else if (format === "json") {
          assertRecord(observed, context);
          assertRecord(observed.summary, context);
          if (sample.spec === bundled) {
            assert(
              observed.summary.regularAffectedVulnerabilityCount === 0,
              `${context}: bundled evidence counted as a regular finding`,
            );
            assert(
              Array.isArray(observed.bundledAdvisoryGroups) &&
                observed.bundledAdvisoryGroups.length > 0,
              `${context}: missing bundled group`,
            );
            for (const group of observed.bundledAdvisoryGroups) {
              assertRecord(group, context);
              assert(
                Array.isArray(group.memberPaths) &&
                  group.memberPaths.length > 0 &&
                  group.memberPaths.every((path) => typeof path === "string"),
                `${context}: missing bundled member paths`,
              );
            }
            {
              const guidance = observed.bundledUpgradeGuidance;
              assertRecord(guidance, context);
              assert(
                typeof guidance.status === "string" &&
                  Array.isArray(guidance.candidates) &&
                  Array.isArray(guidance.upstreamReleases) &&
                  Array.isArray(guidance.coverageGaps),
                `${context}: missing bundled upgrade checks`,
              );
            }
          }
        }
        if (!options.compare) continue;
        const expected = await execute(options.compare);
        const diff =
          format === "json"
            ? compareVulnerabilityJson(observed, expected)
            : compareVulnerabilityText(String(observed), String(expected));
        const known = [
          ...new Set(
            diff.known.map((path) => path.replace(/\.\d+(?=\.|$)/g, ".*")),
          ),
        ];
        reportToolComparison(context, { ...diff, known });
      }
    }
  }
  const pins = [
    "npm:express@4.17.1",
    "pypi:lxml@5.3.0",
    "npm:express@99.99.99",
  ];
  for (const surface of ["CLI", "MCP"] as const) {
    const context = `vulnerability batch ${surface}`;
    const run = async (target: CliLaunchTarget, format: "text" | "json") => {
      if (surface === "MCP")
        return runMcpOutput(
          "pkg_vulns",
          { targets: pins, format },
          env,
          target,
        );
      const result = await runCliWithEnv(
        ["pkg", "vulns", ...pins, ...(format === "json" ? ["--json"] : [])],
        env,
        target,
      );
      assert(
        result.exitCode === 1 && !result.stderr,
        `${context}: expected partial success`,
      );
      return result.stdout;
    };
    const text = await run(options.target, "text");
    assert(
      pins.every((pin, index) => text.includes(`[${index + 1}] ${pin}`)) &&
        text.includes("Version not found:"),
      `${context}: missing assessment, publication or recovery`,
    );
    const report = JSON.parse(await run(options.target, "json"));
    assert(
      pins.every((pin, index) => report.results?.[index]?.target === pin) &&
        report.results.length === pins.length &&
        Array.isArray(report.results[0].assessment?.findings) &&
        Array.isArray(report.results[1].assessment?.findings) &&
        report.results[2].code === "VERSION_NOT_FOUND",
      `${context}: missing ordered batch results`,
    );
    for (const { assessment } of report.results.slice(0, 2)) {
      if (
        assessment.coverageGaps.some(
          (gap: { advisoryId?: string }) => gap.advisoryId,
        )
      )
        assert(
          text.includes("unresolved advisory check"),
          `${context}: missing unresolved check`,
        );
      for (const finding of assessment.findings) {
        const urls = finding.advisoryPublications.map(
          (p: { url: string }) => p.url,
        );
        assert(
          text.includes(finding.osvId) &&
            [...urls, finding.sourceUrl].some((url) => text.includes(url)),
          `${context}: missing finding or publication`,
        );
      }
    }
    if (options.compare) {
      const expected = JSON.parse(await run(options.compare, "json"));
      // Native keeps the indexed HTTP problem metadata alongside the recovery action.
      for (const key of ["type", "title", "status", "instance"]) {
        if (!(key in expected.results[2].details))
          delete report.results[2].details[key];
      }
      const diff = compareJsonFields(report, expected, (path) =>
        /^results\.\d+\.assessment\.findings\.\d+\.(?:summary|fixedInVersions)$/.test(
          path,
        ),
      );
      reportToolComparison(context, {
        ...diff,
        known: [
          ...new Set(diff.known.map((path) => path.replace(/\.\d+/g, ".*"))),
        ],
      });
    }
  }
  console.log("CLI vulnerability live smoke passed");
}

async function runCodeDiffCliSubset(options: CliSmokeOptions): Promise<void> {
  const target = options.target;
  const isolated = createIsolatedSmokeEnvironment("githits-cli-code-diff-");
  const pkg = "npm:express";
  const repo = "https://github.com/expressjs/express";
  const packageEndpoints = { target: pkg, from: "4.18.1", to: "4.18.2" };
  const repositoryEndpoints = { ...packageEndpoints, target: repo };
  const direct = [
    "code",
    "diff",
    pkg,
    "4.18.1..4.18.2",
    "--name-only",
    "--max-files",
    "1",
  ];
  try {
    assertJsonErrorCode(
      await runCliWithEnv([...direct, "--json"], isolated.env, target),
      "code diff auth",
      "AUTH_REQUIRED",
    );
    console.log("CLI code diff unauthenticated smoke passed");
  } finally {
    isolated.cleanup();
  }
  if (options.mode === "unauthenticated") return;

  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  const probe = await runCliWithEnv([...direct, "--json"], env, target);
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "code diff probe").code ===
      "AUTH_REQUIRED"
  ) {
    assert(
      !options.compare,
      "Authenticated code diff comparison requires a login",
    );
    console.log("AUTH_REQUIRED: live code diff smoke skipped");
    return;
  }
  assertJsonOutput(probe, "code diff probe");

  const missingRepo =
    "https://github.com/expressjs/githits-diff-parity-nonexistent-20472";
  const cases = [
    {
      label: "package inventory",
      cli: direct,
      mcp: { ...packageEndpoints, view: "name-only", max_files: 1 },
    },
    {
      label: "default MCP inventory",
      cli: [
        "code",
        "diff",
        pkg,
        "4.18.1..4.18.2",
        "--name-status",
        "--max-files",
        "1",
      ],
      mcp: { ...packageEndpoints, max_files: 1 },
    },
    {
      label: "repository stats",
      cli: [
        "code",
        "diff",
        "--repo-url",
        repo,
        "4.18.1..4.18.2",
        "--stat",
        "--verbose",
        "--max-files",
        "2",
      ],
      mcp: { ...repositoryEndpoints, view: "stat", max_files: 2 },
    },
    {
      label: "package patch",
      cli: [
        "code",
        "diff",
        pkg,
        "4.18.1..4.18.2",
        "--max-files",
        "1",
        "--",
        "lib/**",
      ],
      mcp: {
        ...packageEndpoints,
        view: "patch",
        max_files: 1,
        path_glob: "lib/**",
      },
    },
    {
      label: "missing version",
      cli: [
        "code",
        "diff",
        pkg,
        "4.18.1..9999.99.99",
        "--name-only",
        "--max-files",
        "1",
      ],
      mcp: {
        ...packageEndpoints,
        to: "9999.99.99",
        view: "name-only",
        max_files: 1,
      },
      error: "VERSION_NOT_FOUND",
      side: "to",
    },
    {
      label: "missing ref",
      cli: [
        "code",
        "diff",
        "--repo-url",
        repo,
        "v99.99.99-nope..4.18.2",
        "--name-only",
        "--max-files",
        "1",
      ],
      mcp: {
        ...repositoryEndpoints,
        from: "v99.99.99-nope",
        view: "name-only",
        max_files: 1,
      },
      error: "REF_NOT_FOUND",
      side: "from",
    },
    {
      label: "missing repository",
      cli: [
        "code",
        "diff",
        "--repo-url",
        missingRepo,
        "4.18.1..4.18.2",
        "--name-only",
      ],
      mcp: { ...repositoryEndpoints, target: missingRepo, view: "name-only" },
      error: "NOT_FOUND",
      side: "from",
    },
  ];
  for (const sample of cases) {
    for (const format of ["text", "json"] as const) {
      for (const surface of ["CLI", "MCP"] as const) {
        const context = `code diff ${sample.label} ${surface} ${format}`;
        const execute = async (launch: CliLaunchTarget): Promise<unknown> => {
          if (surface === "MCP") {
            const output = await runMcpOutput(
              "code_diff",
              { ...sample.mcp, format },
              env,
              launch,
              sample.error ? 1 : 0,
            );
            return format === "json" ? JSON.parse(output) : output;
          }
          const separator = sample.cli.indexOf("--");
          const split = separator === -1 ? sample.cli.length : separator;
          const argv =
            format === "json"
              ? [
                  ...sample.cli.slice(0, split),
                  "--json",
                  ...sample.cli.slice(split),
                ]
              : sample.cli;
          const result = await runCliWithEnv(argv, env, launch);
          assert(
            result.exitCode === (sample.error ? 1 : 0),
            `${context}: unexpected command status ${result.exitCode}`,
          );
          if (format === "text")
            return { stdout: result.stdout, stderr: result.stderr };
          return sample.error
            ? assertCleanErrorEnvelope(result.stderr, context)
            : assertJsonOutput(result, context);
        };
        const observed = await execute(target);
        if (format === "json") {
          assertRecord(observed, context);
          if (sample.error) {
            assert(
              observed.code === sample.error,
              `${context}: unexpected error code`,
            );
            assertRecord(observed.details, context);
            assert(
              observed.details.side === sample.side,
              `${context}: missing failed comparison side`,
            );
            if (sample.error !== "NOT_FOUND")
              assert(
                typeof observed.details.action === "string",
                `${context}: missing typed retry action`,
              );
          } else {
            assert(
              Array.isArray(observed.files) && observed.files.length > 0,
              `${context}: missing file evidence`,
            );
          }
        }
        if (options.compare) {
          reportToolComparison(
            context,
            compareCodeDiffJson(observed, await execute(options.compare)),
          );
        }
        if (
          format === "json" &&
          (sample.error === "VERSION_NOT_FOUND" ||
            sample.error === "REF_NOT_FOUND")
        ) {
          assertRecord(observed, context);
          assertRecord(observed.details, context);
          const action = observed.details.action;
          assert(
            typeof action === "string",
            `${context}: expected a typed retry`,
          );
          let replayed: unknown;
          if (surface === "CLI") {
            // These pinned targets, ranges and options are shell-safe words.
            const command =
              /^Try: githits (code diff [A-Za-z0-9_:@%+=,./ -]+)$/.exec(
                action,
              )?.[1];
            assert(command, `${context}: malformed replay command`);
            replayed = assertJsonOutput(
              await runCliWithEnv(command.split(" "), env, target),
              context,
            );
          } else {
            const prefix = `Retry code_diff with ${sample.side}=`;
            assert(
              action.startsWith(prefix) && action.endsWith("."),
              `${context}: malformed replay action`,
            );
            const replacement: unknown = JSON.parse(
              action.slice(prefix.length, -1),
            );
            assert(
              typeof replacement === "string" && sample.side,
              `${context}: invalid replay endpoint`,
            );
            replayed = JSON.parse(
              await runMcpOutput(
                "code_diff",
                { ...sample.mcp, [sample.side]: replacement, format },
                env,
                target,
              ),
            );
          }
          assertRecord(replayed, context);
          assert(
            Array.isArray(replayed.files),
            `${context}: replay did not return an inventory`,
          );
          console.log(`Replayed code diff ${sample.label} ${surface}`);
        }
      }
    }
  }
  console.log("CLI code diff live smoke passed");
}

async function runDependencyCliSubset(options: CliSmokeOptions): Promise<void> {
  const target = options.target;
  const isolated = createIsolatedSmokeEnvironment("githits-cli-dependency-");
  const direct = ["pkg", "deps", SMOKE_PACKAGE_SPEC];
  try {
    assertJsonErrorCode(
      await runCliWithEnv([...direct, "--json"], isolated.env, target),
      "dependency auth",
      "AUTH_REQUIRED",
    );
    console.log("CLI dependency unauthenticated smoke passed");
  } finally {
    isolated.cleanup();
  }
  if (options.mode === "unauthenticated") return;

  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  const probe = await runCliWithEnv([...direct, "--json"], env, target);
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "dependency probe").code ===
      "AUTH_REQUIRED"
  ) {
    assert(
      !options.compare,
      "Authenticated dependency comparison requires a login",
    );
    console.log("AUTH_REQUIRED: live dependency smoke skipped");
    return;
  }
  assertJsonOutput(probe, "dependency probe");

  const cases = [
    { label: "runtime", spec: SMOKE_PACKAGE_SPEC, cli: [], mcp: {} },
    { label: "hidden groups", spec: "npm:react-dom@19.2.0", cli: [], mcp: {} },
    {
      label: "concrete lifecycle filter",
      spec: "npm:express@5.1.0",
      cli: ["--lifecycle", "runtime,development"],
      mcp: { lifecycle: ["runtime", "development"] },
    },
    {
      label: "groups, graph and issues",
      spec: "npm:react-dom@19.2.0",
      cli: ["--lifecycle", "all", "--depth", "2", "--verbose", "--issues"],
      mcp: {
        lifecycle: ["all"],
        max_depth: 2,
        include_importers: true,
        include_issues: true,
      },
    },
  ];
  for (const { label, spec, cli, mcp } of cases) {
    for (const format of ["text", "json"] as const) {
      for (const surface of ["CLI", "MCP"] as const) {
        const context = `dependency ${label} ${surface} ${format}`;
        const execute = async (launch: CliLaunchTarget): Promise<unknown> => {
          if (surface === "MCP") {
            const output = await runMcpOutput(
              "pkg_deps",
              { target: spec, ...mcp, format },
              env,
              launch,
            );
            return format === "json" ? JSON.parse(output) : output;
          }
          const args = [
            "pkg",
            "deps",
            spec,
            ...cli,
            ...(format === "json" ? ["--json"] : []),
          ];
          const result = await runCliWithEnv(args, env, launch);
          return format === "json"
            ? assertJsonOutput(result, context)
            : assertTerminalOutput(result, context);
        };
        const observed = await execute(target);
        if (format === "json") {
          assertRecord(observed, context);
          assertRecord(observed.runtime, context);
          assert(
            typeof observed.runtime.count === "number",
            `${context}: missing direct count`,
          );
        } else {
          assert(
            String(observed).includes("direct runtime"),
            `${context}: missing runtime summary`,
          );
        }
        if (!options.compare) continue;
        const expected = await execute(options.compare);
        const diff =
          format === "json"
            ? compareDependencyJson(observed, expected)
            : {
                known: [],
                unexpected: observed === expected ? [] : ["dependency text"],
              };
        reportToolComparison(context, diff);
      }
    }
  }
  const missing = "npm:express@9999.0.0";
  for (const surface of ["CLI", "MCP"] as const) {
    const context = `dependency version recovery ${surface}`;
    const execute = async (launch: CliLaunchTarget): Promise<unknown> => {
      if (surface === "MCP") {
        const output = await runMcpOutput(
          "pkg_deps",
          { target: missing, format: "json", max_depth: 2 },
          env,
          launch,
          1,
        );
        return assertCleanErrorEnvelope(output, context);
      }
      const result = await runCliWithEnv(
        ["pkg", "deps", missing, "--depth", "2", "--json"],
        env,
        launch,
      );
      assert(result.exitCode !== 0, `${context}: expected command failure`);
      return assertCleanErrorEnvelope(result.stderr, context);
    };
    const observed = await execute(target);
    assertRecord(observed, context);
    assert(
      observed.code === "VERSION_NOT_FOUND",
      `${context}: expected missing-version error`,
    );
    if (options.compare) {
      reportToolComparison(
        context,
        compareDependencyJson(observed, await execute(options.compare)),
      );
    }
    const details = asComparisonRecord(observed.details);
    const suggestions = details?.availablePackageVersions;
    if (Array.isArray(suggestions) && suggestions.length > 0) {
      const version = suggestions[0];
      assert(
        typeof version === "string" && typeof details?.package === "string",
        `${context}: invalid typed version suggestion`,
      );
      const retryTarget = `${details.package}@${version}`;
      const retryArgs = ["pkg", "deps", retryTarget, "--depth", "2", "--json"];
      const expectedAction =
        surface === "CLI"
          ? `Try: githits ${retryArgs.join(" ")}`
          : `Retry pkg_deps with target=${JSON.stringify(retryTarget)}.`;
      assert(
        details.action === expectedAction,
        `${context}: wrong replay action`,
      );
      const retried =
        surface === "CLI"
          ? assertJsonOutput(
              await runCliWithEnv(retryArgs, env, target),
              context,
            )
          : JSON.parse(
              await runMcpOutput(
                "pkg_deps",
                { target: retryTarget, format: "json", max_depth: 2 },
                env,
                target,
              ),
            );
      assertRecord(retried, context);
      assert(
        retried.version === version,
        `${context}: replay resolved the wrong release`,
      );
      console.log(`Replayed dependency version recovery ${surface}`);
    }
  }
  console.log("CLI dependency live smoke passed");
}

async function runReadCliSubset(options: CliSmokeOptions): Promise<void> {
  const isolate = createIsolatedSmokeEnvironment("githits-cli-read-");
  const packageRead = [
    "read",
    SMOKE_PACKAGE_SPEC,
    "lib/express.js",
    "--lines",
    "10-12",
    "--wait",
    "0",
  ];
  try {
    assertJsonErrorCode(
      await runCliWithEnv([...packageRead, "--json"], isolate.env),
      "read auth",
      "AUTH_REQUIRED",
    );
    console.log("CLI read unauthenticated smoke passed");
  } finally {
    isolate.cleanup();
  }
  if (options.mode === "unauthenticated") return;

  const env = {
    ...inheritedEnv(),
    GITHITS_DISABLE_UPDATE_CHECK: "1",
    GITHITS_DISABLE_SKILL_UPDATE: "1",
    NO_COLOR: "1",
  };
  const probe = await runCliWithEnv([...packageRead, "--json"], env);
  if (
    probe.exitCode !== 0 &&
    assertCleanErrorEnvelope(probe.stderr, "read auth probe").code ===
      "AUTH_REQUIRED"
  ) {
    assert(!options.compare, "Authenticated read comparison requires a login");
    console.log("AUTH_REQUIRED: live read smoke skipped");
    return;
  }
  assertJsonOutput(probe, "read auth probe");

  for (const [label, target, path, start, end] of [
    ["package", SMOKE_PACKAGE_SPEC, "lib/express.js", 10, 12],
    ["repository", GREP_PINNED_REPOSITORY, "lib/express.js", 10, 12],
    ["hosted docs", "https://expressjs.com/en/4x/api/", undefined, 1, 3],
    ["scoped site", "site:expressjs.com/en", "/4x/api/", 1, 3],
  ] as const) {
    const cliArgs = [
      "read",
      "--literal-path",
      "--lines",
      `${start}-${end}`,
      "--wait",
      "0",
      "--",
      target,
      ...(path === undefined ? [] : [path]),
    ];
    const mcpArgs = {
      target,
      ...(path === undefined ? {} : { path }),
      start_line: start,
      end_line: end,
      wait_timeout_ms: 0,
    };
    for (const [surface, format] of [
      ["CLI", "text"],
      ["CLI", "verbose"],
      ["CLI", "json"],
      ["MCP", "text"],
      ["MCP", "json"],
    ] as const) {
      const context = `read ${label} ${surface} ${format}`;
      const run = async (target: CliLaunchTarget): Promise<unknown> => {
        if (surface === "CLI") {
          const flags =
            format === "json"
              ? ["--json"]
              : format === "verbose"
                ? ["--verbose"]
                : [];
          const result = await runCliWithEnv(
            [cliArgs[0]!, ...flags, ...cliArgs.slice(1)],
            env,
            target,
          );
          if (format === "json") return assertJsonOutput(result, context);
          assert(result.exitCode === 0, `${context} failed: ${result.stderr}`);
          assert(
            result.stdout.length > 0,
            `${context}: missing file or page body`,
          );
          return result.stdout;
        }
        const output = await runMcpOutput(
          "read",
          { ...mcpArgs, format },
          env,
          target,
        );
        return format === "json" ? parseJson(output, context) : output;
      };
      const actual = await run(options.target);
      if (format === "json") {
        assertRecord(actual, context);
        assert(
          actual.startLine === start &&
            actual.endLine === end &&
            typeof actual.content === "string",
          `${context}: missing returned range or body`,
        );
      }
      if (!options.compare) continue;
      const expected = await run(options.compare);
      const diff =
        format === "json"
          ? compareReadJson(actual, expected)
          : compareReadText(String(actual), String(expected));
      assert(
        diff.unexpected.length === 0,
        `${context}: unexpected differences: ${diff.unexpected.join(", ")}`,
      );
      console.log(
        diff.known.length
          ? `Known public API differences for ${context}: ${diff.known.join(", ")}`
          : `Matched ${context}`,
      );
    }
  }
  await assertReadSymbolOutcomes(options, env);
  if (options.target.kind === "native")
    await assertNativeGrepReadReplay(env, options.target);
  console.log("CLI read live smoke passed");
}

async function assertReadSymbolOutcomes(
  options: CliSmokeOptions,
  env: Record<string, string>,
): Promise<void> {
  const lodash =
    "github:lodash/lodash@c6e281b878b315c7a10d90f9c2af4cdb112d9625";
  const cases = [
    {
      label: "full GitHub URL",
      status: "AMBIGUOUS",
      target:
        "https://github.com/lodash/lodash@c6e281b878b315c7a10d90f9c2af4cdb112d9625",
      selector: "map",
      count: 4,
    },
    {
      label: "literal selector",
      status: "NOT_FOUND",
      target: lodash,
      selector: "__githits_read_missing_symbol__%20#name",
      count: 0,
    },
    {
      label: "target fragment",
      status: "NOT_FOUND",
      target: `${lodash}#__githits_read_missing_symbol__`,
      selector: undefined,
      count: 0,
    },
  ];
  for (const { label, status, target, selector, count } of cases) {
    for (const surface of ["CLI", "MCP"] as const) {
      for (const format of ["text", "json"] as const) {
        const context = `read ${status} ${surface} ${format} (${label})`;
        const run = async (launch: CliLaunchTarget): Promise<unknown> => {
          if (surface === "MCP") {
            const result = await runMcpOutput(
              "read",
              { target, selector, wait_timeout_ms: 0, format },
              env,
              launch,
            );
            return format === "json" ? parseJson(result, context) : result;
          }
          const result = await runCliWithEnv(
            [
              "read",
              "--wait",
              "0",
              ...(selector === undefined ? [] : ["--selector", selector]),
              ...(format === "json" ? ["--json"] : []),
              "--",
              target,
            ],
            env,
            launch,
          );
          return format === "json"
            ? assertJsonOutput(result, context)
            : assertTerminalOutput(result, context);
        };
        const actual = await run(options.target);
        if (format === "json") {
          assertRecord(actual, context);
          assert(
            actual.status === status &&
              Array.isArray(actual.candidates) &&
              actual.candidates.length === count,
            `${context}: missing symbol resolution evidence`,
          );
        } else {
          assert(
            typeof actual === "string" && actual.startsWith(`${status}: `),
            `${context}: missing symbol resolution status`,
          );
          if (status === "NOT_FOUND") {
            assert(
              actual.includes("Search related names with "),
              `${context}: missing search guidance`,
            );
          }
        }
        if (!options.compare) continue;
        const expected = await run(options.compare);
        reportToolComparison(
          context,
          format === "json"
            ? compareReadJson(actual, expected)
            : compareReadText(
                String(actual).trimEnd(),
                String(expected).trimEnd(),
              ),
        );
      }
    }
  }
}

async function assertNativeGrepReadReplay(
  env: Record<string, string>,
  native: CliLaunchTarget,
): Promise<void> {
  const result = assertJsonOutput(
    await runCliWithEnv(
      [
        "grep",
        "router",
        SMOKE_PACKAGE_SPEC,
        "--limit",
        "2",
        "--wait",
        "60000",
        "--json",
      ],
      env,
      native,
    ),
    "grep read replay",
  );
  assertRecord(result, "grep read replay");
  assert(Array.isArray(result.hits), "grep read replay: expected hits");
  for (const kind of ["GrepRepositoryHit", "GrepSiteHit"]) {
    const hit = result.hits.find((hit) => hit.__typename === kind);
    assert(hit, `grep read replay: no ${kind} hit`);
    assertRecord(hit.read, "grep read action");
    const { startLine, endLine } = hit.read;
    assert(
      typeof startLine === "number" && typeof endLine === "number",
      `grep read replay: invalid ${kind} range`,
    );
    await assertNativeReadReplay(
      hit.read,
      startLine,
      endLine,
      kind === "GrepRepositoryHit",
      `grep read replay ${kind}`,
      env,
      native,
    );
  }
}

async function assertNativeReadReplay(
  action: Record<string, unknown>,
  startLine: number,
  endLine: number,
  sourceFile: boolean,
  context: string,
  env: Record<string, string>,
  native: CliLaunchTarget,
): Promise<void> {
  const { target, path } = action;
  assert(
    typeof target === "string" &&
      (path === null || path === undefined || typeof path === "string"),
    `${context}: invalid read locator`,
  );
  const cli = assertJsonOutput(
    await runCliWithEnv(
      [
        "read",
        "--json",
        "--literal-path",
        "--lines",
        `${startLine}-${endLine}`,
        "--wait",
        "0",
        "--",
        target,
        ...(typeof path === "string" ? [path] : []),
      ],
      env,
      native,
    ),
    context,
  );
  const mcp = parseJson(
    await runMcpOutput(
      "read",
      {
        target,
        ...(typeof path === "string" ? { path } : {}),
        start_line: startLine,
        end_line: endLine,
        wait_timeout_ms: 0,
        format: "json",
      },
      env,
      native,
    ),
    context,
  );
  assertRecord(cli, context);
  assert(
    cli.startLine === startLine &&
      cli.endLine === endLine &&
      typeof cli.content === "string",
    `${context}: CLI changed the requested span`,
  );
  if (sourceFile)
    assert(cli.path === path, `${context}: CLI changed the requested path`);
  assertDeepEqual(mcp, cli, context);
  console.log(`Replayed ${context} through native CLI and MCP read`);
}

async function assertUnauthenticatedBehavior(): Promise<void> {
  const isolated = createIsolatedSmokeEnvironment("githits-cli-smoke-home-");
  const { env } = isolated;
  try {
    writeSmokeConfig(env, "[experimental]\ntools = false\n");
    for (const args of [
      ["pkg", "info", "--json"],
      ["pkg", "info", "npm:express", "--unknown-option", "--json"],
      ["unknown-command", "--json"],
    ]) {
      const result = await runCliWithEnv(args, env);
      const context = `JSON parser failure: ${args.join(" ")}`;
      assert(result.exitCode === 1, `${context}: expected exit 1`);
      assert(result.stdout === "", `${context}: expected empty stdout`);
      const payload = JSON.parse(result.stderr) as ErrorEnvelope;
      assert(payload.code === "INVALID_ARGUMENT", `${context}: wrong code`);
      assert(payload.retryable === false, `${context}: must not retry`);
      assert(payload.error.length > 0, `${context}: missing message`);
    }
    const startupFailure = await runCliWithEnv(["example", "test", "--json"], {
      ...env,
      GITHITS_API_TOKEN: "synthetic-smoke-token",
      ...smokeApiUrls("http://invalid.test"),
    });
    assert(
      startupFailure.exitCode === 1,
      "JSON startup failure: expected exit 1",
    );
    assert(
      startupFailure.stdout === "",
      "JSON startup failure: stdout not empty",
    );
    const startupPayload = JSON.parse(startupFailure.stderr) as ErrorEnvelope;
    assert(
      startupPayload.code === "INVALID_ARGUMENT",
      "JSON startup failure: wrong code",
    );
    assert(
      startupPayload.retryable === false,
      "JSON startup failure: must not retry",
    );
    const apiVariable =
      cliLaunchTarget.kind === "native"
        ? "GITHITS_PUBLIC_API_URL"
        : "GITHITS_API_URL";
    assert(
      startupPayload.error.includes(`Invalid ${apiVariable}`),
      "JSON startup failure: missing message",
    );
    const helpResult = await runCliWithEnv(["--help"], env);
    assert(helpResult.exitCode === 0, "root help should succeed");
    assert(
      helpResult.stdout.trim().length > 0,
      "root help should produce stdout",
    );
    assertRootHelpStructure(
      helpResult.stdout,
      cliLaunchTarget.kind === "native"
        ? EXPECTED_NATIVE_TOP_LEVEL_COMMANDS
        : EXPECTED_STABLE_TOP_LEVEL_COMMANDS,
    );
    assert(
      helpResult.stdout.includes('githits research npm:express "How?"'),
      "stable root help should expose research",
    );
    assert(
      helpResult.stdout.includes("resolve"),
      "stable root help should expose resolve",
    );

    const removedFeedback = await runCliWithEnv(["feedback", "--accept"], env);
    assert(
      removedFeedback.exitCode !== 0,
      "removed feedback command should fail",
    );
    assert(
      removedFeedback.stderr.includes("unknown command 'feedback'"),
      "feedback must fail as an unknown command before auth",
    );

    const codeHelp = await runCliWithEnv(["code", "--help"], env);
    if (cliLaunchTarget.kind === "native") {
      assert(
        !/^\s+(files|grep|read)\b/m.test(codeHelp.stdout),
        "native code help must omit retired commands",
      );
    }
    assert(
      codeHelp.exitCode === 0 && codeHelp.stdout.includes("diff"),
      "stable code help should expose diff",
    );

    {
      const commandHelp = await runCliWithEnv(["research", "--help"], env);
      assert(
        commandHelp.exitCode === 0 &&
          commandHelp.stdout.includes("Usage: githits research") &&
          commandHelp.stdout.includes("[target] <question>") &&
          /omit it for\s+identification/.test(commandHelp.stdout) &&
          commandHelp.stdout.includes("--thread <UUID>") &&
          commandHelp.stdout.includes("--source-format <format>") &&
          commandHelp.stdout.includes('choices: "cli", "url"') &&
          commandHelp.stdout.includes("--json"),
        "stable research help should expose the research CLI contract",
      );
    }

    const malformedResearchJson = await runCliWithEnv(
      [
        "research",
        "--json",
        "--thread",
        "018f47a6-7b32-7b1e-8f45-6a2d39c81720",
      ],
      env,
    );
    assertJsonErrorCode(
      malformedResearchJson,
      "malformed research",
      "INVALID_ARGUMENT",
    );
    assert(
      malformedResearchJson.stdout.trim() === "",
      "malformed research should keep stdout empty",
    );

    const researchJson = await runCliWithEnv(
      ["research", "npm:express", "How is routing implemented?", "--json"],
      env,
    );
    assertJsonErrorCode(
      researchJson,
      "stable unauthenticated research",
      "AUTH_REQUIRED",
    );
    const targetlessResearchJson = await runCliWithEnv(
      ["research", "How does Express routing work?", "--json"],
      env,
    );
    assertJsonErrorCode(
      targetlessResearchJson,
      "stable unauthenticated targetless research",
      "AUTH_REQUIRED",
    );

    const advisoryHelp = await runCliWithEnv(["vulns", "--help"], env);
    assert(
      advisoryHelp.exitCode === 0 &&
        advisoryHelp.stdout.includes("<ids...>") &&
        advisoryHelp.stdout.includes("--verbose") &&
        advisoryHelp.stdout.includes("coverage"),
      "advisory help should expose ID and evidence semantics",
    );
    const advisoryAuth = await runCliWithEnv(
      ["vulns", "CVE-2026-26996", "GHSA-3ppc-4f35-3m26", "--json"],
      env,
    );
    assert(
      advisoryAuth.exitCode !== 0,
      "advisory unauthenticated probe must fail",
    );
    const advisoryEnvelope = parseJson(
      advisoryAuth.stdout,
      "advisory auth probe",
    );
    assertRecord(advisoryEnvelope, "advisory auth probe");
    assert(
      Array.isArray(advisoryEnvelope.results) &&
        advisoryEnvelope.results.length === 2,
      "advisory auth must preserve both inputs",
    );
    for (const item of advisoryEnvelope.results as unknown[]) {
      assertRecord(item, "advisory auth item");
      assert(Array.isArray(item.diagnostics), "advisory auth diagnostics");
      const diagnostic = (item.diagnostics as unknown[])[0];
      assertRecord(diagnostic, "advisory auth error");
      assert(
        item.status === "error" &&
          diagnostic.code === "AUTH_REQUIRED" &&
          diagnostic.action === "githits login",
        "advisory auth result must retain auth guidance",
      );
    }

    const pubHelp = await runCliWithEnv(["pkg", "info", "--help"], env);
    assert(
      pubHelp.exitCode === 0 && /\bpub\b/.test(pubHelp.stdout),
      "package help should advertise the Pub registry",
    );
    const pubAuth = await runCliWithEnv(
      ["pkg", "info", "pub:path", "--json"],
      env,
    );
    assertJsonErrorCode(pubAuth, "Pub package auth probe", "AUTH_REQUIRED");

    const resolveHelp = await runCliWithEnv(["resolve", "--help"], env);
    assert(
      resolveHelp.exitCode === 0 &&
        resolveHelp.stdout.includes("Usage: githits resolve"),
      "stable resolver help should be available",
    );
    const resolveJson = await runCliWithEnv(
      ["resolve", "express", "--json"],
      env,
    );
    assertJsonErrorCode(
      resolveJson,
      "stable resolve auth probe",
      "AUTH_REQUIRED",
    );
    assert(
      resolveJson.stdout.trim() === "",
      "stable resolver auth error should keep stdout clean",
    );

    const stableDiffHelp = await runCliWithEnv(["code", "diff", "--help"], env);
    assert(
      stableDiffHelp.exitCode === 0 &&
        stableDiffHelp.stdout.includes("<from>..<to>"),
      "stable diff help should explain both endpoints",
    );
    const stableDiff = await runCliWithEnv(
      ["code", "diff", "npm:express", "5.2.0..5.2.1", "--json"],
      env,
    );
    assertJsonErrorCode(
      stableDiff,
      "stable unauthenticated code diff",
      "AUTH_REQUIRED",
    );
    assert(
      stableDiff.stdout === "",
      "stable diff auth failure should keep stdout empty",
    );

    for (const command of ["init", "login"] as const) {
      const commandHelp = await runCliWithEnv([command, "--help"], env);
      assert(commandHelp.exitCode === 0, `${command} help should succeed`);
      assert(
        commandHelp.stdout.includes("--port <port>"),
        `${command} help should expose the callback port option`,
      );
      assert(
        commandHelp.stdout.includes("--no-browser"),
        `${command} help should expose the manual browser option`,
      );
      if (command === "init") {
        assert(
          commandHelp.stdout.includes("--remote") &&
            commandHelp.stdout.includes("--local"),
          "init help should expose both setup profiles",
        );
      }

      const invalidPort = await runCliWithEnv(
        [command, "--port", "8765extra"],
        env,
      );
      assert(
        invalidPort.exitCode !== 0,
        `${command} should reject a partially numeric callback port`,
      );
      assert(
        `${invalidPort.stderr}\n${invalidPort.stdout}`.includes(
          "Port must be an integer between 1 and 65535.",
        ),
        `${command} should explain the valid callback port range`,
      );
    }

    const conflictingProfiles = await runCliWithEnv(
      ["init", "--remote", "--local", "--detect-agents", "--json"],
      env,
    );
    assert(
      conflictingProfiles.exitCode !== 0 &&
        conflictingProfiles.stdout.trim() === "",
      "conflicting init profiles should fail before detection with clean stdout",
    );
    assert(
      JSON.parse(conflictingProfiles.stderr).code === "INVALID_ARGUMENT",
      "conflicting init profiles should return a staged argument envelope",
    );
    // Keep every host-owned override inside the existing disposable smoke home.
    const initEnv = {
      ...env,
      CODEX_HOME: join(isolated.root, ".codex"),
      CLAUDE_CONFIG_DIR: isolated.root,
      GEMINI_CLI_HOME: isolated.root,
      HERMES_HOME: join(isolated.root, ".hermes"),
      PI_CODING_AGENT_DIR: join(isolated.root, ".pi", "agent"),
    };
    const projectHelp = await runCliWithEnv(
      ["init", "--project", "--remote", "--no-guidance"],
      initEnv,
    );
    const projectCommands = projectHelp.stdout
      .split("\n")
      .filter((line) => line.includes("npx -y githits@latest init"));
    assert(
      projectHelp.exitCode === 0 &&
        projectCommands.length === 3 &&
        projectCommands.every(
          (line) =>
            line.includes("init --project ") &&
            line.includes("--remote --no-guidance"),
        ),
      "non-interactive init should retain project scope through detection, installation and verification",
    );
    const remoteDetection = await runCliWithEnv(
      ["init", "--remote", "--no-guidance", "--detect-agents", "--json"],
      initEnv,
    );
    assert(
      remoteDetection.exitCode === 0,
      "remote init detection should be local-only and unauthenticated",
    );
    const detected = JSON.parse(remoteDetection.stdout);
    assert(
      detected.mode === "detect-agents" &&
        detected.setupProfile === "remote" &&
        detected.guidanceRequested === false,
      "remote init should preserve profile and guidance intent in staged JSON",
    );
    assert(
      Array.isArray(detected.manualActionIds) &&
        Array.isArray(detected.installableIds) &&
        Array.isArray(detected.actionableIds),
      "remote init should separate manual and automatic targets",
    );
    assert(
      !detected.installableIds.includes("claude-desktop") &&
        !detected.actionableIds.includes("claude-desktop"),
      "Desktop directory setup must not count as automatic installation",
    );
    if (detected.suggestedCommand)
      assert(
        detected.suggestedCommand.includes("--remote --no-guidance"),
        "remote staged follow-up should retain selectors",
      );

    for (const args of [
      ["read", SMOKE_PACKAGE_SPEC, "package.json"],
      [
        "read",
        SMOKE_PACKAGE_SPEC,
        "src/example:12",
        "--literal-path",
        "--lines",
        "5-10",
      ],
      ["read", SMOKE_PACKAGE_SPEC, "--selector", "main"],
      ["read", "https://docs.example.test/guide#section"],
      ...(cliLaunchTarget.kind === "native"
        ? []
        : [
            ["code", "read", SMOKE_PACKAGE_SPEC, "package.json"],
            [
              "code",
              "read",
              SMOKE_PACKAGE_SPEC,
              "src/example:12",
              "--literal-path",
            ],
            ["docs", "read", "docs-id"],
          ]),
    ]) {
      const read = await runCliWithEnv([...args, "--json"], env);
      assert(
        read.exitCode !== 0 && read.stdout.trim() === "",
        "unauthenticated read must keep stdout clean",
      );
      assert(
        assertCleanErrorEnvelope(read.stderr, args.join(" ")).code ===
          "AUTH_REQUIRED",
        "read must require authentication",
      );
    }
    const listJson = await runCliWithEnv(
      ["list", SMOKE_PACKAGE_SPEC, "--json"],
      env,
    );
    assert(
      listJson.exitCode !== 0 && listJson.stdout.trim() === "",
      "unauthenticated list JSON must keep stdout clean",
    );
    assertJsonErrorCode(listJson, "unauthenticated list JSON", "AUTH_REQUIRED");
    const grepJson = await runCliWithEnv(
      ["grep", "router", SMOKE_PACKAGE_SPEC, "--json"],
      env,
    );
    assert(
      grepJson.exitCode !== 0 && grepJson.stdout.trim() === "",
      "unauthenticated grep JSON must keep stdout clean",
    );
    assertJsonErrorCode(grepJson, "unauthenticated grep JSON", "AUTH_REQUIRED");
    const grepHelp = await runCliWithEnv(["grep", "--help"], env);
    assert(
      grepHelp.exitCode === 0 &&
        grepHelp.stdout.includes("--fixed-strings") &&
        grepHelp.stdout.includes("global page cap") &&
        grepHelp.stdout.includes("capped at 10") &&
        grepHelp.stdout.includes("--path lib/express.js") &&
        grepHelp.stdout.includes("--path-prefix lib/"),
      "grep help must expose defaults, context caps and file/directory selectors",
    );
    const grepHelpCases: [string, CommandResult][] = [["grep", grepHelp]];
    if (cliLaunchTarget.kind !== "native") {
      grepHelpCases.push([
        "code grep",
        await runCliWithEnv(["code", "grep", "--help"], env),
      ]);
    }
    for (const [name, result] of grepHelpCases) {
      const prose = result.stdout.replace(/\s+/g, " ");
      assert(
        result.exitCode === 0 &&
          prose.includes(
            "foo|bar alternates; foo\\|bar matches a literal pipe.",
          ) &&
          prose.includes("Content-index regex needs literal text") &&
          prose.includes("a single exact-file route accepts anchorless regex"),
        `${name} help must preserve escaped-pipe syntax and route-specific regex requirements`,
      );
    }
    const readHelp = await runCliWithEnv(["read", "--help"], env);
    assert(
      readHelp.exitCode === 0 &&
        readHelp.stdout.includes("N, N-M, N-, or -M (1-based, inclusive)"),
      "read help must expose exact single-line selections",
    );
    if (cliLaunchTarget.kind === "native") {
      for (const [command, replacement] of [
        ["list", "githits list site:"],
        ["read", "githits read <target>"],
      ] as const) {
        const result = await runCliWithEnv(
          ["docs", command, SMOKE_PACKAGE_SPEC, "--json"],
          env,
        );
        assertJsonErrorCode(result, "retired docs command", "INVALID_ARGUMENT");
        assert(
          result.stderr.includes(replacement),
          "missing docs migration command",
        );
      }
    }
    for (const group of cliLaunchTarget.kind === "native"
      ? []
      : ["code", "docs"]) {
      const help = await runCliWithEnv([group, "read", "--help"], env);
      assert(
        help.exitCode === 0 &&
          help.stdout.includes("Deprecated: use githits read"),
        "legacy read help must explain migration",
      );
    }

    const result = await runCliWithEnv(["example", "python", "--json"], env);
    assert(result.exitCode !== 0, "unauthenticated example should fail");
    assert(
      result.stdout.trim() === "",
      "unauthenticated JSON probe should keep stdout clean",
    );
    const payload = assertCleanErrorEnvelope(
      result.stderr,
      "unauthenticated example",
    );
    assertDeepEqual(
      payload,
      {
        error: "No local GitHits authentication token found.",
        code: "AUTH_REQUIRED",
        retryable: false,
        details: { authSource: "local" },
      },
      "unauthenticated example JSON envelope",
    );

    const terminalResult = await runCliWithEnv(["example", "python"], env);
    assert(
      terminalResult.exitCode !== 0,
      "unauthenticated terminal probe should fail",
    );
    const authGuidance = `${terminalResult.stderr}\n${terminalResult.stdout}`;
    assertNotJson(
      authGuidance.trim(),
      "unauthenticated terminal auth guidance",
    );
    assert(
      authGuidance.includes("No local GitHits authentication token found"),
      "unauthenticated terminal probe missing auth guidance",
    );
    assert(
      authGuidance.includes("githits login"),
      "unauthenticated terminal probe missing login guidance",
    );
    assert(
      !authGuidance.includes("tool call"),
      "unauthenticated terminal probe used MCP-style auth guidance",
    );
  } finally {
    isolated.cleanup();
  }
}

/** A legacy `[experimental] tools = true` config must change nothing. */
async function assertLegacyExperimentalOptInIgnored(): Promise<void> {
  const isolated = createIsolatedSmokeEnvironment(
    "githits-cli-legacy-experimental-smoke-home-",
  );
  const { env } = isolated;
  try {
    writeSmokeConfig(env, "[experimental]\ntools = true\n");
    const helpResult = await runCliWithEnv(["--help"], env);
    assert(
      helpResult.exitCode === 0,
      "root help with legacy opt-in should succeed",
    );
    assertRootHelpStructure(
      helpResult.stdout,
      cliLaunchTarget.kind === "native"
        ? EXPECTED_NATIVE_TOP_LEVEL_COMMANDS
        : EXPECTED_STABLE_TOP_LEVEL_COMMANDS,
    );
    const researchJson = await runCliWithEnv(
      ["research", "npm:express", "How is routing implemented?", "--json"],
      env,
    );
    assertJsonErrorCode(
      researchJson,
      "research auth probe with legacy opt-in",
      "AUTH_REQUIRED",
    );
  } finally {
    isolated.cleanup();
  }
}

async function assertLiveOrAuthRequired(
  env: Record<string, string> = inheritedEnv(),
): Promise<boolean> {
  const packageResult = await runCliWithEnv(
    ["pkg", "info", "npm:express", "--json"],
    env,
  );
  if (packageResult.exitCode === 0) {
    const payload = assertSinglePackageOverview(
      parseJson(packageResult.stdout, "package auth probe"),
      "npm:express",
      "package auth probe",
    );
    assert(payload.name === "express", "package auth probe: expected express");
    return true;
  }

  assert(
    packageResult.exitCode !== 0,
    "package auth probe: expected non-zero auth failure",
  );
  const jsonAuthPayload = assertCleanErrorEnvelope(
    packageResult.stderr,
    "package auth probe",
  );
  if (jsonAuthPayload.code === "AUTH_REQUIRED") {
    console.log("AUTH_REQUIRED: live CLI smoke skipped");
    return false;
  }

  const authGuidance =
    `${packageResult.stderr}\n${packageResult.stdout}`.trim();
  assert(
    authGuidance.includes("Authentication required"),
    "package auth probe missing authentication guidance",
  );
  assert(
    authGuidance.includes("githits login"),
    "package auth probe missing login guidance",
  );
  console.log("AUTH_REQUIRED: live CLI smoke skipped");
  return false;
}

export function assertCliResolveText(resolveText: string): void {
  assert(
    resolveText.includes("Targets:") &&
      /\n\s+\d+\. (?:npm|github|site):\S+/.test(resolveText),
    "resolve text should include canonical target groups",
  );
  const directTarget = resolveText.match(
    /Next: githits search .+ --in '((?:npm|github|site):[^']+)'/,
  )?.[1];
  if (directTarget) {
    assert(
      isResolveDirectTargetUnwarned(resolveText, directTarget),
      "direct resolve action should target a listed direct candidate without a warning",
    );
    return;
  }
  if (resolveText.includes("Warning:")) {
    assert(
      !resolveText.includes("Next:") &&
        !resolveText.includes("Next after choosing:"),
      "malicious-blocked resolve text should omit the normal next action",
    );
  } else if (resolveText.includes("Ambiguous:")) {
    assert(
      resolveText.includes("Next after choosing:"),
      "ambiguous resolve text should require an explicit choice",
    );
  } else {
    assert(
      resolveText.includes("explicitly choose a candidate") &&
        resolveText.includes("--in '<target>'"),
      "unconfirmed resolve text should require an explicit choice",
    );
  }
}

async function runResolveLiveSmoke(env: Record<string, string>): Promise<void> {
  const resolveText = assertTerminalOutput(
    await runCliWithEnv(["resolve", "express"], env),
    "resolve terminal",
  );
  assertCliResolveText(resolveText);
  for (const expected of [
    "npm:express",
    "github:expressjs/express",
    "site:expressjs.com",
    "Related targets:",
  ]) {
    assert(
      resolveText.includes(expected),
      `express resolution missing ${expected}`,
    );
  }

  const siteResolveText = assertTerminalOutput(
    await runCliWithEnv(["resolve", "expressjs.com"], env),
    "site resolve terminal",
  );
  assertCliResolveText(siteResolveText);
  assert(
    /\n {2}1\. site:expressjs\.com \[(?:exact|high)\] · site/.test(
      siteResolveText,
    ) &&
      siteResolveText.includes("Related targets:") &&
      siteResolveText.includes("npm:express · related package") &&
      siteResolveText.includes("github:expressjs/express · related repository"),
    "expressjs.com resolution should directly match the site and group related package/repository targets",
  );

  const fuzzyResolveText = assertTerminalOutput(
    await runCliWithEnv(["resolve", "lodahs", "--prefer-kind", "package"], env),
    "fuzzy resolve terminal",
  );
  assert(
    !fuzzyResolveText.includes("name similarity") &&
      !fuzzyResolveText.includes("coarse lexical support") &&
      fuzzyResolveText.includes("indexed package snapshot") &&
      !fuzzyResolveText.includes("readiness") &&
      !fuzzyResolveText.includes("no code") &&
      !fuzzyResolveText.includes("no docs"),
    "fuzzy resolve default text should omit lexical and negative availability detail",
  );

  const fuzzyResolveVerbose = assertTerminalOutput(
    await runCliWithEnv(
      ["resolve", "lodahs", "--prefer-kind", "package", "--verbose"],
      env,
    ),
    "fuzzy resolve verbose terminal",
  );
  assert(
    /\d+% name similarity/.test(fuzzyResolveVerbose) &&
      fuzzyResolveVerbose
        .replace(/\s+/g, " ")
        .includes(
          "Name similarity is coarse lexical support; candidate order follows broader backend policy.",
        ),
    "fuzzy resolve verbose text should qualify lexical evidence",
  );

  const resolveJson = assertJsonOutput(
    await runCliWithEnv(
      [
        "resolve",
        "express",
        "--registry",
        "npm",
        "--prefer-kind",
        "package",
        "--intent-hint",
        "web server",
        "--query",
        "web framework",
        "--limit",
        "3",
        "--json",
      ],
      env,
    ),
    "resolve json",
  );
  assertRecord(resolveJson, "resolve json");
  assert(
    typeof resolveJson.best === "string" &&
      resolveJson.best === "npm:express" &&
      Array.isArray(resolveJson.candidates) &&
      resolveJson.candidates.some(
        (candidate) =>
          candidate !== null &&
          typeof candidate === "object" &&
          candidate.target === "npm:express" &&
          typeof candidate.latestVersionMaliciousStatus === "string",
      ) &&
      Array.isArray(resolveJson.protectedMatches) &&
      typeof resolveJson.targetsTruncated === "boolean",
    "resolve JSON missing structured candidate facts",
  );

  const fuzzyResolveJson = assertJsonOutput(
    await runCliWithEnv(
      ["resolve", "lodahs", "--prefer-kind", "package", "--json"],
      env,
    ),
    "fuzzy resolve json",
  );
  assertRecord(fuzzyResolveJson, "fuzzy resolve json");
  assert(
    Array.isArray(fuzzyResolveJson.candidates) &&
      fuzzyResolveJson.candidates.some(
        (candidate) =>
          candidate !== null &&
          typeof candidate === "object" &&
          candidate.target === "npm:lodash" &&
          typeof candidate.nameSimilarity === "number",
      ),
    "fuzzy resolve JSON should preserve numeric name similarity for npm:lodash",
  );
}

async function assertPkgInfoCli(
  env: Record<string, string>,
  publicApi = false,
): Promise<void> {
  const runCli = (args: string[]): Promise<CommandResult> =>
    runCliWithEnv(args, env);
  if (!publicApi) {
    // Only the live GraphQL endpoint enforces the full batch complexity budget.
    const targets = Array.from({ length: 30 }, (_, i) => [
      "--package",
      i % 2 ? "npm:express" : "npm:express@4.21.2",
    ]).flat();
    const batch = assertJsonOutput(
      await runCli(["pkg", "info", ...targets, "--verbose", "--json"]),
      "pkg info maximum batch",
    );
    assertRecord(batch, "pkg info maximum batch");
    assert(
      Array.isArray(batch.results) && batch.results.length === 30,
      "expected all 30 package positions",
    );
    for (const result of batch.results) {
      const license = result.info?.licenseInfo;
      assert(
        license &&
          "identifiedExpression" in license &&
          Array.isArray(license.publishedArtifacts),
        "verbose pkg info must retain license conclusions and archive metadata",
      );
    }
  }
  const pkgInfoText = assertTerminalOutput(
    await runCli(["pkg", "info", "npm:express"]),
    "pkg info terminal",
  );
  assert(
    pkgInfoText.includes("express"),
    "pkg info terminal missing package name",
  );
  assert(
    pkgInfoText.includes("Repository") && pkgInfoText.includes("stars"),
    "pkg info terminal missing repository popularity",
  );
  assert(
    pkgInfoText.includes("Vulnerabilities"),
    "pkg info terminal missing vulnerability status",
  );
  assert(
    pkgInfoText.includes("Latest:"),
    "pkg info terminal missing latest vulnerability scope",
  );
  assert(
    pkgInfoText.includes("Native history:"),
    "pkg info terminal missing package-wide vulnerability history scope",
  );
  assert(
    !pkgInfoText.includes("Install") && !pkgInfoText.includes("Usage"),
    "pkg info terminal should not include quickstart fields",
  );

  const pkgInfoJson = assertSinglePackageOverview(
    assertJsonOutput(
      await runCli(["pkg", "info", "npm:express", "--json"]),
      "pkg info json",
    ),
    "npm:express",
    "pkg info json",
  );
  if (!publicApi) {
    assertRecord(pkgInfoJson.licenseInfo, "pkg info license evidence");
    assert(
      "identifiedExpression" in pkgInfoJson.licenseInfo &&
        !("publishedArtifacts" in pkgInfoJson.licenseInfo),
      "pkg info JSON must show the conclusion without requesting originals",
    );
  }
  let rustVersion: string | undefined;
  for (const target of ["crates:serde", "cargo:serde"]) {
    const context = `pkg info ${target}`;
    const metadata = assertSinglePackageOverview(
      assertJsonOutput(
        await runCli(["pkg", "info", target, "--json"]),
        context,
      ),
      target,
      context,
    );
    assert(
      metadata.registry === "crates" && metadata.name === "serde",
      `${context}: expected canonical crates identity`,
    );
    assert(typeof metadata.version === "string", `${context}: missing version`);
    if (rustVersion !== undefined)
      assert(
        metadata.version === rustVersion,
        `${context}: alias version mismatch`,
      );
    rustVersion = metadata.version;
  }
  assert(pkgInfoJson.registry === "npm", "pkg info json registry mismatch");
  assert(pkgInfoJson.name === "express", "pkg info json name mismatch");
  assert(
    typeof pkgInfoJson.version === "string",
    "pkg info json missing version",
  );
  assert(
    typeof pkgInfoJson.latestVersion === "string",
    "pkg info json missing registry latest version",
  );
  assert(
    typeof pkgInfoJson.versionCount === "number",
    "pkg info json missing version count",
  );
  assertRecord(pkgInfoJson.downloads, "pkg info json downloads");
  assert(
    typeof pkgInfoJson.downloads.refreshedAt === "string",
    "pkg info json missing download refresh date",
  );
  assertRecord(pkgInfoJson.advisoryHistory, "pkg info json advisory history");
  assert(
    typeof pkgInfoJson.advisoryHistory.total === "number",
    "pkg info json missing advisory history count",
  );
  if (pkgInfoJson.vulnerabilities !== undefined) {
    assertRecord(
      pkgInfoJson.vulnerabilities,
      "overview selected vulnerabilities",
    );
    if (!publicApi) {
      assert(
        typeof pkgInfoJson.vulnerabilities.assessmentComplete === "boolean",
        "overview missing combined completeness",
      );
    }
    assert(
      JSON.stringify(pkgInfoJson.vulnerabilities.recent) ===
        JSON.stringify(pkgInfoJson.advisoryHistory.recent),
      "deprecated history alias differs from canonical history",
    );
  }

  assert(
    !("install" in pkgInfoJson) && !("usage" in pkgInfoJson),
    "pkg info json should not include quickstart fields",
  );
}

async function assertLegacyCode(
  runCli: (args: string[]) => Promise<CommandResult>,
  unifiedCodeReadJson: Record<string, unknown>,
): Promise<void> {
  const codeFilesText = assertTerminalOutput(
    await runCli([
      "code",
      "files",
      SMOKE_PACKAGE_SPEC,
      "package.json",
      "--limit",
      "1",
    ]),
    "code files terminal",
  );
  assert(
    codeFilesText.includes("package.json"),
    "code files terminal missing package.json",
  );

  const codeFilesJson = assertJsonOutput(
    await runCli([
      "code",
      "files",
      SMOKE_PACKAGE_SPEC,
      "package.json",
      "--limit",
      "1",
      "--json",
    ]),
    "code files json",
  );
  assertRecord(codeFilesJson, "code files json");
  assert(
    Array.isArray(codeFilesJson.files),
    "code files json missing files array",
  );

  const codeReadText = assertTerminalOutput(
    await runCli([
      "code",
      "read",
      SMOKE_PACKAGE_SPEC,
      "package.json",
      "--lines",
      "1-5",
    ]),
    "code read terminal",
  );
  assert(
    codeReadText.includes('"name"'),
    "code read terminal missing file content",
  );

  const codeReadJson = assertJsonOutput(
    await runCli([
      "code",
      "read",
      SMOKE_PACKAGE_SPEC,
      "package.json",
      "--lines",
      "1-5",
      "--json",
    ]),
    "code read json",
  );
  assertRecord(codeReadJson, "code read json");
  assert(codeReadJson.path === "package.json", "code read json path mismatch");
  assert(
    typeof codeReadJson.content === "string",
    "code read json missing content",
  );

  assert(
    unifiedCodeReadJson.path === codeReadJson.path &&
      unifiedCodeReadJson.content === codeReadJson.content &&
      unifiedCodeReadJson.registry === codeReadJson.registry &&
      unifiedCodeReadJson.name === codeReadJson.name,
    "unified read exact file changed legacy content or target identity",
  );

  const codeReadInvalid = await runCli([
    "code",
    "read",
    SMOKE_PACKAGE_SPEC,
    "lib/",
    "--json",
  ]);
  const codeReadInvalidEnvelope = assertCleanErrorEnvelope(
    codeReadInvalid.stderr,
    "code read invalid json",
  );
  assert(
    codeReadInvalid.exitCode !== 0 &&
      codeReadInvalidEnvelope.code === "INVALID_ARGUMENT" &&
      codeReadInvalidEnvelope.error.includes("githits list") &&
      codeReadInvalidEnvelope.error.includes("githits read") &&
      !codeReadInvalidEnvelope.error.includes("code_files"),
    "code read invalid json missing CLI-native recovery",
  );

  const codeGrepText = assertTerminalOutput(
    await runCli([
      "code",
      "grep",
      SMOKE_PACKAGE_SPEC,
      "express",
      "package.json",
      "--limit",
      "1",
    ]),
    "code grep terminal",
  );
  assert(
    codeGrepText.includes("package.json"),
    "code grep terminal missing package.json",
  );

  const codeGrepJson = assertJsonOutput(
    await runCli([
      "code",
      "grep",
      SMOKE_PACKAGE_SPEC,
      "express",
      "package.json",
      "--limit",
      "1",
      "--after-context",
      "12",
      "--json",
    ]),
    "code grep json",
  );
  assertRecord(codeGrepJson, "code grep json");
  assert(
    "matches" in codeGrepJson || "totalMatches" in codeGrepJson,
    "code grep json missing matches",
  );
  assertRecord(
    codeGrepJson.contextClamping,
    "legacy code grep context clamping",
  );
  assert(
    codeGrepJson.contextClamping.requestedAfter === 12 &&
      codeGrepJson.contextClamping.effectiveAfter === 10,
    "legacy code grep context clamping changed",
  );

  const codeGrepInvalid = await runCli([
    "code",
    "grep",
    SMOKE_PACKAGE_SPEC,
    " ",
    "--json",
  ]);
  const codeGrepInvalidEnvelope = assertCleanErrorEnvelope(
    codeGrepInvalid.stderr,
    "code grep invalid json",
  );
  assert(
    codeGrepInvalid.exitCode !== 0 &&
      codeGrepInvalidEnvelope.code === "INVALID_ARGUMENT" &&
      codeGrepInvalidEnvelope.error.includes("<pattern>") &&
      codeGrepInvalidEnvelope.error.includes("githits list") &&
      !codeGrepInvalidEnvelope.error.includes("code_files"),
    "code grep invalid json missing CLI-native recovery",
  );
}

async function assertLegacyDocs(
  runCli: (args: string[]) => Promise<CommandResult>,
): Promise<void> {
  const docsJson = assertJsonOutput(
    await runCli([
      "docs",
      "list",
      SMOKE_PACKAGE_SPEC,
      "--limit",
      "500",
      "--json",
    ]),
    "docs list json",
  );
  assertRecord(docsJson, "docs list json");
  assert(Array.isArray(docsJson.pages), "docs list json missing pages array");
  const docsPages = docsJson.pages as unknown[];
  const crawledPage = docsPages.find(
    (page) =>
      typeof page === "object" &&
      page !== null &&
      (page as Record<string, unknown>).sourceKind === "crawled" &&
      typeof (page as Record<string, unknown>).docsReadTarget === "string" &&
      /^https?:\/\//.test(
        (page as Record<string, unknown>).docsReadTarget as string,
      ),
  ) as Record<string, unknown> | undefined;
  const repoPage = docsPages.find(
    (page) =>
      typeof page === "object" &&
      page !== null &&
      (page as Record<string, unknown>).sourceKind === "repo",
  ) as Record<string, unknown> | undefined;
  assert(
    crawledPage &&
      typeof crawledPage.docsReadTarget === "string" &&
      typeof crawledPage.pageId === "string" &&
      typeof crawledPage.sourceUrl === "string",
    "docs list json missing crawled URL target, stable page ID, or source URL",
  );
  assert(
    repoPage &&
      typeof repoPage.docsReadTarget === "string" &&
      typeof repoPage.pageId === "string" &&
      typeof repoPage.sourceUrl === "string",
    "docs list json missing repo-backed target, stable page ID, or source URL",
  );
  assert(
    repoPage.docsReadTarget === repoPage.pageId,
    "docs list json repo-backed docsReadTarget should remain snapshot-pinned",
  );

  const crawledPageIndex = docsPages.indexOf(crawledPage);
  let crawledPageAfter: string | undefined;
  if (crawledPageIndex > 0) {
    const precedingDocs = assertJsonOutput(
      await runCli([
        "docs",
        "list",
        SMOKE_PACKAGE_SPEC,
        "--limit",
        String(crawledPageIndex),
        "--json",
      ]),
      "docs list crawled target cursor",
    );
    assertRecord(precedingDocs, "docs list crawled target cursor");
    assert(
      typeof precedingDocs.nextCursor === "string",
      "docs list crawled target cursor missing nextCursor",
    );
    crawledPageAfter = precedingDocs.nextCursor;
  }
  const docsListArgs = ["docs", "list", SMOKE_PACKAGE_SPEC, "--limit", "1"];
  if (crawledPageAfter) docsListArgs.push("--after", crawledPageAfter);
  const docsText = assertTerminalOutput(
    await runCli(docsListArgs),
    "docs list crawled target terminal",
  );
  assert(
    docsText.includes(buildCliDocsReadCommand(crawledPage.docsReadTarget)),
    "docs list terminal missing shell-quoted crawled URL follow-up",
  );

  const docsReadText = assertTerminalOutput(
    await runCli(["read", crawledPage.docsReadTarget, "--lines", "1-5"]),
    "docs read crawled URL terminal",
  );
  assert(
    docsReadText.length > 0,
    "docs read crawled URL terminal missing content",
  );

  const docsReadJson = assertJsonOutput(
    await runCli([
      "read",
      crawledPage.docsReadTarget,
      "--lines",
      "1-5",
      "--json",
    ]),
    "docs read crawled URL json",
  );
  assertRecord(docsReadJson, "docs read crawled URL json");
  assert(
    docsReadJson.docsReadTarget === crawledPage.docsReadTarget &&
      docsReadJson.pageId === crawledPage.pageId &&
      docsReadJson.sourceUrl === crawledPage.sourceUrl &&
      typeof docsReadJson.content === "string" &&
      docsReadJson.startLine === 1 &&
      typeof docsReadJson.endLine === "number" &&
      docsReadJson.endLine >= 1 &&
      docsReadJson.endLine <= 5 &&
      typeof docsReadJson.totalLines === "number" &&
      docsReadJson.totalLines >= docsReadJson.endLine,
    "docs read crawled URL json missing locators, content, or backend range",
  );

  const legacyCrawledRead = assertJsonOutput(
    await runCli([
      "docs",
      "read",
      crawledPage.pageId,
      "--lines",
      "1-5",
      "--json",
    ]),
    "docs read legacy crawled ID json",
  );
  assertRecord(legacyCrawledRead, "docs read legacy crawled ID json");
  assert(
    legacyCrawledRead.pageId === docsReadJson.pageId &&
      legacyCrawledRead.content === docsReadJson.content,
    "docs read URL and legacy crawled ID returned different ranged content",
  );

  const repoRead = assertJsonOutput(
    await runCli(["docs", "read", repoPage.docsReadTarget, "--json"]),
    "docs read repo-backed ID json",
  );
  assertRecord(repoRead, "docs read repo-backed ID json");
  assert(
    repoRead.docsReadTarget === repoPage.docsReadTarget &&
      repoRead.pageId === repoPage.pageId &&
      typeof repoRead.content === "string" &&
      typeof repoRead.totalLines === "number" &&
      (repoRead.totalLines === 0 ||
        (typeof repoRead.startLine === "number" &&
          typeof repoRead.endLine === "number")),
    "docs read repo-backed ID json missing snapshot locators, content, or range",
  );

  const snapshotPath = /@[a-f0-9]{40}\/(.+)$/i.exec(
    repoPage.docsReadTarget as string,
  )?.[1];
  assert(snapshotPath, "repo-backed target must contain a snapshot file path");
  const snapshotFileRead = assertJsonOutput(
    await runCli([
      "read",
      repoPage.docsReadTarget as string,
      snapshotPath,
      "--json",
    ]),
    "unified read repo-backed ID plus path json",
  );
  assertRecord(snapshotFileRead, "unified read repo-backed ID plus path json");
  assert(
    snapshotFileRead.path === snapshotPath &&
      typeof snapshotFileRead.content === "string" &&
      snapshotFileRead.gitRef ===
        /@([a-f0-9]{40})\//i.exec(repoPage.docsReadTarget as string)?.[1],
    "unified read repo-backed ID plus path lost snapshot file identity",
  );

  assertJsonErrorCode(
    await runCli([
      "docs",
      "read",
      "https://docs.example.invalid/githits-smoke-unknown",
      "--json",
    ]),
    "docs read unknown URL",
    "NOT_FOUND",
  );
}

async function runLiveSmoke(env: Record<string, string>): Promise<void> {
  for (const probe of [
    {
      argv: ["pkg", "deps", "npm:express@99.99.99"],
      code: "VERSION_NOT_FOUND",
      fact: "availablePackageVersions",
      operand: "npm:express@",
    },
    {
      argv: ["list", "github:expressjs/express@v99.99.99-nope"],
      code: "REF_NOT_FOUND",
      fact: "suggestedRefs",
      operand: "github:expressjs/express@",
    },
  ]) {
    const text = await runCliWithEnv(probe.argv, env);
    assert(
      text.exitCode !== 0,
      "recovery probe must fail for the original target",
    );
    assert(
      text.stderr.includes("Try: githits") &&
        text.stderr.includes(probe.operand),
      "recovery probe missing native retry command",
    );
    const json = await runCliWithEnv([...probe.argv, "--json"], env);
    const envelope = assertCleanErrorEnvelope(
      json.stderr,
      "version/ref recovery JSON",
    );
    assert(
      envelope.code === probe.code,
      "recovery probe lost backend error code",
    );
    const details = (envelope as { details?: Record<string, unknown> }).details;
    const alternatives = details?.[probe.fact];
    assert(
      Array.isArray(alternatives) && alternatives.length > 0,
      "recovery probe dropped structured alternatives",
    );
    assert(
      typeof details?.action === "string" &&
        details.action.startsWith(`Try: githits `),
      "recovery probe JSON missing native action",
    );
  }
  await runResolveLiveSmoke(env);
  const scopedDiffArgs = [
    "code",
    "diff",
    "npm:express",
    "5.2.0..5.2.1",
    "--max-files",
    "1",
  ];
  const defaultDiff = assertTerminalOutput(
    await runCliWithEnv([...scopedDiffArgs, "--", "lib/utils.js"], env),
    "stable diff default patch",
  );
  assert(
    defaultDiff.startsWith("diff --git") &&
      defaultDiff.includes("lib/utils.js"),
    "stable CLI diff default should emit the scoped unified patch",
  );
  const defaultDiffJson = assertJsonOutput(
    await runCliWithEnv(
      [...scopedDiffArgs, "--json", "--", "lib/utils.js"],
      env,
    ),
    "stable diff default JSON",
  );
  assertRecord(defaultDiffJson, "stable diff default JSON");
  assert(
    defaultDiffJson.view === "patch" &&
      Array.isArray(defaultDiffJson.files) &&
      defaultDiffJson.files.length === 1,
    "stable CLI diff JSON default should be a scoped patch",
  );

  const codeDiffText = assertTerminalOutput(
    await runCliWithEnv(
      [
        "code",
        "diff",
        "npm:express",
        "5.2.0..5.2.1",
        "--name-status",
        "--max-files",
        "2",
      ],
      env,
    ),
    "stable code diff terminal",
  );
  assert(
    /^[AMDRT?]\t\S.+$/m.test(codeDiffText),
    "stable code diff text should include CLI-native status/path evidence",
  );

  const codeDiffJson = assertJsonOutput(
    await runCliWithEnv(
      [
        "code",
        "diff",
        "npm:express",
        "5.2.0..5.2.1",
        "--name-status",
        "--max-files",
        "2",
        "--json",
      ],
      env,
    ),
    "stable code diff json",
  );
  assertRecord(codeDiffJson, "stable code diff json");
  assert(
    codeDiffJson.view === "name-status" &&
      Array.isArray(codeDiffJson.files) &&
      typeof codeDiffJson.from === "object" &&
      typeof codeDiffJson.to === "object",
    "stable code diff JSON missing exact resolutions",
  );

  const runCli = (args: string[]): Promise<CommandResult> =>
    runCliWithEnv(args, env);
  const exampleText = assertTerminalOutput(
    await runCli(["example", "express hello world", "--lang", "javascript"]),
    "example terminal",
  );
  assert(exampleText.length > 20, "example terminal unexpectedly short");

  const exampleJson = assertJsonOutput(
    await runCli([
      "example",
      "express hello world",
      "--lang",
      "javascript",
      "--json",
    ]),
    "example json",
  );
  assertRecord(exampleJson, "example json");
  assert(typeof exampleJson.result === "string", "example json missing result");

  await assertPkgInfoCli(env);

  const depsText = assertTerminalOutput(
    await runCli(["pkg", "deps", "npm:express"]),
    "pkg deps terminal",
  );
  assert(
    depsText.includes("Runtime dependencies:"),
    "pkg deps terminal missing runtime deps",
  );

  const depsAllText = assertTerminalOutput(
    await runCli(["pkg", "deps", "npm:express", "--lifecycle", "all"]),
    "pkg deps lifecycle all terminal",
  );
  assert(
    depsAllText.includes("Dependency groups:"),
    "pkg deps lifecycle all terminal missing groups heading",
  );
  assert(
    depsAllText.includes("development") ||
      depsAllText.includes("peer") ||
      depsAllText.includes("optional"),
    "pkg deps lifecycle all terminal missing non-runtime groups",
  );

  const depsJson = assertJsonOutput(
    await runCli(["pkg", "deps", "npm:express", "--json"]),
    "pkg deps json",
  );
  assertRecord(depsJson, "pkg deps json");
  assertRecord(depsJson.runtime, "pkg deps json runtime");

  const depsIssuesText = assertTerminalOutput(
    await runCli(["pkg", "deps", "npm:express", "--issues"]),
    "pkg deps issues terminal",
  );
  assert(
    depsIssuesText.includes("Dependency issues"),
    "pkg deps issues terminal missing issue heading",
  );

  const depsIssuesJson = assertJsonOutput(
    await runCli(["pkg", "deps", "npm:express", "--issues", "--json"]),
    "pkg deps issues json",
  );
  assertRecord(depsIssuesJson, "pkg deps issues json");
  assert(
    !("transitive" in depsIssuesJson),
    "pkg deps issues json should not expose ordinary transitive output",
  );
  assertRecord(depsIssuesJson.issues, "pkg deps issues json issues");
  assertRecord(depsIssuesJson.issues.scope, "pkg deps issues json scope");
  assert(
    depsIssuesJson.issues.scope.mode === "full",
    "pkg deps issues json should report full scope",
  );
  for (const category of [
    "deprecated",
    "outdated",
    "duplicates",
    "conflicts",
  ]) {
    assertRecord(
      depsIssuesJson.issues[category],
      `pkg deps issues json ${category}`,
    );
    assert(
      typeof depsIssuesJson.issues[category].count === "number",
      `pkg deps issues json ${category} missing count`,
    );
    assert(
      Array.isArray(depsIssuesJson.issues[category].items),
      `pkg deps issues json ${category} missing items`,
    );
  }

  const vulnsText = assertTerminalOutput(
    await runCli(["pkg", "vulns", "npm:express"]),
    "pkg vulns terminal",
  );
  assert(
    vulnsText.includes("express") || vulnsText.includes("vulnerab"),
    "pkg vulns terminal missing context",
  );

  const filteredVulnsText = assertTerminalOutput(
    await runCli(["pkg", "vulns", "npm:lodash@4.17.20", "--severity", "high"]),
    "pkg vulns filtered terminal",
  );
  assert(
    filteredVulnsText.includes("Filter  severity >= high"),
    "pkg vulns filtered terminal missing filter echo",
  );

  const pins = ["npm:express@4.18.2", "npm:lodash@4.17.21"];
  const batchVulns = assertJsonOutput(
    await runCli(["pkg", "vulns", ...pins, "--json"]),
    "pkg vulns batch",
  );
  assertRecord(batchVulns, "vulnerability batch");
  assert(
    Array.isArray(batchVulns.results) &&
      batchVulns.results.length === pins.length,
    "missing batch results",
  );
  for (const [index, row] of batchVulns.results.entries()) {
    assertRecord(row, "batch result");
    assertRecord(row.assessment, "batch assessment");
    assert(Array.isArray(row.assessment.findings), "missing batch findings");
    for (const finding of row.assessment.findings) {
      assertRecord(finding, "batch finding");
      assert(
        (finding.summary === null || typeof finding.summary === "string") &&
          (finding.fixedInVersions === null ||
            Array.isArray(finding.fixedInVersions)),
        "missing advisory title or source fixes",
      );
    }
    assert(
      row.target === pins[index] &&
        typeof row.assessment.assessmentComplete === "boolean",
      "missing ordered vulnerability assessment",
    );
  }

  const vulnsJson = assertJsonOutput(
    await runCli(["pkg", "vulns", "npm:express", "--json"]),
    "pkg vulns json",
  );
  assertRecord(vulnsJson, "pkg vulns json");
  assertRecord(vulnsJson.summary, "vulnerability summary");
  assert(
    typeof vulnsJson.summary.assessmentComplete === "boolean",
    "missing assessment completeness",
  );
  const django = assertJsonOutput(
    await runCli([
      "pkg",
      "vulns",
      "pypi:Django@4.2.30",
      "--severity",
      "critical",
      "--json",
    ]),
    "Django lifecycle",
  );
  assertRecord(django, "Django report");
  assertRecord(django.lifecycle, "Django lifecycle");
  const support = django.lifecycle.upstreamSupport;
  assertRecord(support, "Django upstream support");
  assert(
    support.version === "4.2.30" &&
      support.line === "4.2" &&
      typeof support.status === "string" &&
      typeof support.stale === "boolean" &&
      Array.isArray(support.securityEvidence) &&
      (!("statusEvidence" in support) ||
        (Array.isArray(support.statusEvidence) &&
          support.statusEvidence.length > 0)) &&
      Array.isArray(support.gaps),
    "missing selected release support evidence",
  );
  const verboseVulns = assertJsonOutput(
    await runCli(["pkg", "vulns", "npm:express", "--verbose", "--json"]),
    "pkg vulns verbose json",
  );
  assertRecord(verboseVulns, "verbose vulnerabilities");
  assertRecord(verboseVulns.related, "related vulnerabilities");
  assert(
    Array.isArray(verboseVulns.related.advisories),
    "missing Related advisory rows",
  );
  assert(
    typeof verboseVulns.related.totalCount === "number",
    "missing Related advisory count",
  );

  const filteredVulnsJson = assertJsonOutput(
    await runCli([
      "pkg",
      "vulns",
      "npm:lodash@4.17.20",
      "--severity",
      "high",
      "--json",
    ]),
    "pkg vulns filtered json",
  );
  assertRecord(filteredVulnsJson, "pkg vulns filtered json");
  assertRecord(filteredVulnsJson.filter, "pkg vulns filtered json filter");
  assert(
    filteredVulnsJson.filter.minSeverity === "high",
    "pkg vulns filtered json missing severity filter echo",
  );

  const transitiveVulnsText = assertTerminalOutput(
    await runCli([
      "pkg",
      "vulns",
      SMOKE_TRANSITIVE_VULNERABILITY_SPEC,
      "--transitive",
    ]),
    "pkg vulns transitive terminal",
  );
  assertTransitiveVulnerabilityText(
    transitiveVulnsText,
    "pkg vulns transitive terminal",
  );

  const transitiveVulnsJson = assertJsonOutput(
    await runCli([
      "pkg",
      "vulns",
      SMOKE_TRANSITIVE_VULNERABILITY_SPEC,
      "--transitive",
      "--scope",
      "all",
      "--json",
    ]),
    "pkg vulns transitive json",
  );
  assertTransitiveVulnerabilityJson(
    transitiveVulnsJson,
    "pkg vulns transitive json",
  );
  assertRecord(transitiveVulnsJson, "pkg vulns transitive json");
  assert(
    (transitiveVulnsJson.transitive as Record<string, unknown>)
      .advisoryScope === "all",
    "pkg vulns transitive json did not apply all advisory scope",
  );

  const scopedVulnsText = assertTerminalOutput(
    await runCli(["pkg", "vulns", "npm:express", "--scope", "non_affecting"]),
    "pkg vulns scoped terminal",
  );
  assert(
    scopedVulnsText.includes("Scope   non-affecting advisories only"),
    "pkg vulns scoped terminal missing scope echo",
  );
  assert(
    scopedVulnsText.includes("No known direct vulnerabilities found"),
    "pkg vulns scoped terminal missing current-risk statement",
  );

  const scopedVulnsJson = assertJsonOutput(
    await runCli([
      "pkg",
      "vulns",
      "npm:express",
      "--scope",
      "non_affecting",
      "--json",
    ]),
    "pkg vulns scoped json",
  );
  assertRecord(scopedVulnsJson, "pkg vulns scoped json");
  assertRecord(scopedVulnsJson.filter, "pkg vulns scoped json filter");
  assert(
    scopedVulnsJson.filter.advisoryScope === "non_affecting",
    "pkg vulns scoped json missing advisory scope echo",
  );

  const unknownVulnsText = assertTerminalOutput(
    await runCli(["pkg", "vulns", "npm:lodash@4.17.20", "--scope", "unknown"]),
    "pkg vulns unknown scope",
  );
  assert(
    unknownVulnsText.includes("Scope   unknown"),
    "pkg vulns unknown scope missing scope echo",
  );
  const unknownVulnsJson = assertJsonOutput(
    await runCli([
      "pkg",
      "vulns",
      "npm:lodash@4.17.20",
      "--scope",
      "unknown",
      "--json",
    ]),
    "pkg vulns unknown json",
  );
  assertRecord(unknownVulnsJson, "pkg vulns unknown json");
  assertRecord(unknownVulnsJson.summary, "pkg vulns unknown summary");
  assert(
    typeof unknownVulnsJson.summary.unknownVulnerabilityCount === "number",
    "pkg vulns missing unknown count",
  );
  assert(
    typeof unknownVulnsJson.summary.assessmentStatus === "string",
    "pkg vulns missing assessment status in JSON",
  );
  const transitiveUnknown = assertJsonOutput(
    await runCli([
      "pkg",
      "vulns",
      "pypi:torchvision@0.20.1",
      "--scope",
      "unknown",
      "--transitive",
      "--json",
    ]),
    "pkg vulns transitive unknown",
  );
  assertRecord(transitiveUnknown, "pkg vulns transitive unknown");
  assertRecord(
    transitiveUnknown.transitive,
    "pkg vulns transitive unknown audit",
  );
  assertRecord(
    transitiveUnknown.transitive.summary,
    "pkg vulns transitive unknown summary",
  );
  assert(
    typeof transitiveUnknown.transitive.summary.unknownCount === "number",
    "pkg vulns missing transitive unknown count",
  );
  assert(
    transitiveUnknown.transitive.advisoryScope === "unknown",
    "pkg vulns missing transitive unknown scope",
  );
  assertTransitiveVulnerabilityJson(
    transitiveUnknown,
    "pkg vulns transitive unknown",
  );
  assert(
    Array.isArray(transitiveUnknown.transitive.packages),
    "pkg vulns missing packages",
  );
  for (const pkg of transitiveUnknown.transitive.packages) {
    assertRecord(pkg, "pkg vulns unknown package");
    assert(Array.isArray(pkg.occurrences), "pkg vulns missing occurrences");
    for (const row of pkg.occurrences) {
      assertRecord(row, "pkg vulns unknown occurrence");
      assert(
        row.affectsResolvedVersion === false,
        "pkg vulns unknown row claims a match",
      );
      assert(
        typeof row.assessmentStatus === "string",
        "pkg vulns missing occurrence status",
      );
      assert(
        Array.isArray(row.assessmentReasons),
        "pkg vulns missing occurrence reasons",
      );
    }
  }

  const changelogText = assertCompleteTerminalOutput(
    await runCli(["pkg", "changelog", "npm:express", "--limit", "1"]),
    "pkg changelog terminal",
  );
  assert(
    changelogText.includes("express") || changelogText.includes("changelog"),
    "pkg changelog terminal missing context",
  );
  assert(
    !/[·…—–→]/.test(changelogText.split("\n")[0] ?? ""),
    "pkg changelog summary contains non-ASCII punctuation",
  );

  const changelogJson = assertJsonOutput(
    await runCli(["pkg", "changelog", "npm:express", "--limit", "1", "--json"]),
    "pkg changelog json",
  );
  assertRecord(changelogJson, "pkg changelog json");
  assertRecord(changelogJson.entries, "pkg changelog json entries");
  assertRecord(changelogJson.statements, "pkg changelog json statements");
  assert(
    Array.isArray(changelogJson.statements.items) &&
      Array.isArray(changelogJson.statements.coverage),
    "pkg changelog missing statements or coverage",
  );
  assert(
    Array.isArray(changelogJson.entries.items) &&
      changelogJson.entries.items.every(
        (entry: unknown) =>
          typeof entry === "object" && entry !== null && !("body" in entry),
      ),
    "pkg changelog default JSON over-fetched raw bodies",
  );

  const changelogExact = assertJsonOutput(
    await runCli(["pkg", "changelog", "npm:express@5.2.1", "--json"]),
    "pkg changelog exact json",
  );
  assertRecord(changelogExact, "pkg changelog exact json");
  assert(changelogExact.mode === "exact", "pkg changelog exact json mode");
  const exactEntries = changelogExact.entries as
    | { items?: Array<{ hasChangelog?: unknown; version?: unknown }> }
    | undefined;
  assert(
    exactEntries?.items?.[0]?.version === "5.2.1",
    "pkg changelog exact json resolved version",
  );
  assert(
    typeof exactEntries?.items?.[0]?.hasChangelog === "boolean",
    "pkg changelog exact json missing hasChangelog",
  );

  const upgradeReviewText = assertCompleteTerminalOutput(
    await runCli([
      "pkg",
      "upgrade-review",
      "npm:express@5.0.0..5.2.1",
      "--no-transitive-security",
    ]),
    "pkg upgrade-review terminal",
  );
  const upgradeReviewFirstLine = upgradeReviewText.split("\n")[0]?.trim();
  assert(
    upgradeReviewFirstLine?.startsWith("npm:express 5.0.0 -> 5.2.1") === true,
    "pkg upgrade-review terminal missing outcome headline",
  );
  assert(
    upgradeReviewText.includes("npm:express 5.0.0 -> 5.2.1") &&
      upgradeReviewText.includes("Direct:") &&
      upgradeReviewText.includes("Changes:"),
    "pkg upgrade-review terminal missing grouped evidence",
  );
  assert(
    !upgradeReviewText.includes("pkg_upgrade_review") &&
      !/\b(?:recommendation|risk level|assessment)\b/i.test(upgradeReviewText),
    "pkg upgrade-review terminal leaked assessment language",
  );

  assert(
    upgradeReviewText.includes("classified") &&
      upgradeReviewText.includes("match focused") &&
      upgradeReviewText.includes("Full evidence:"),
    "pkg upgrade-review text missing classification coverage or selection",
  );

  const compactUpgrade = assertJsonOutput(
    await runCli([
      "pkg",
      "upgrade-review",
      "npm:express@5.0.0",
      "--to",
      "5.2.1",
      "--no-transitive-security",
      "--json",
    ]),
    "pkg upgrade-review json",
  );
  assertRecord(compactUpgrade, "compact upgrade");
  assert(
    compactUpgrade.view === "summary" && Array.isArray(compactUpgrade.reviews),
    "expected summary view",
  );
  const compactRow = compactUpgrade.reviews[0];
  assertRecord(compactRow, "compact review");
  assertRecord(compactRow.changelog, "compact changes");
  const compactStatements = compactRow.changelog.statements;
  assertRecord(compactStatements, "compact statements");
  assert(
    typeof compactStatements.matchingCount === "number" &&
      !("items" in compactStatements) &&
      Array.isArray(compactStatements.changeExamples) &&
      compactStatements.changeExamples.length <= 2,
    "expected bounded statement preview",
  );
  const upgradeReviewJson = assertJsonOutput(
    await runCli([
      "pkg",
      "upgrade-review",
      "npm:express@5.0.0",
      "--to",
      "5.2.1",
      "--no-transitive-security",
      "--verbose",
      "--json",
    ]),
    "pkg upgrade-review json",
  );
  assertRecord(upgradeReviewJson, "pkg upgrade-review json");
  assertRecord(upgradeReviewJson.summary, "pkg upgrade-review json summary");
  assert(
    Array.isArray(upgradeReviewJson.reviews),
    "pkg upgrade-review json missing reviews array",
  );
  const firstUpgradeReview = upgradeReviewJson.reviews[0] as
    | Record<string, unknown>
    | undefined;
  assert(firstUpgradeReview, "pkg upgrade-review json missing first review");
  assertRecord(firstUpgradeReview.changelog, "pkg upgrade-review changelog");
  assert(
    !("riskItems" in firstUpgradeReview.changelog),
    "pkg upgrade-review returned deprecated riskItems",
  );
  const upgradeStatements = firstUpgradeReview.changelog.statements;
  assertRecord(upgradeStatements, "pkg upgrade-review statements");
  assert(
    upgradeStatements.selection === "focused",
    "pkg upgrade-review statements selection must be focused",
  );
  assert(
    Array.isArray(upgradeStatements.items),
    "pkg upgrade-review statements missing items array",
  );
  assert(
    Array.isArray(upgradeStatements.coverage),
    "pkg upgrade-review statements missing coverage array",
  );
  assert(
    typeof upgradeStatements.count === "number" &&
      upgradeStatements.count === upgradeStatements.items.length,
    "pkg upgrade-review statements count does not match items",
  );
  assert(
    typeof upgradeStatements.totalCount === "number",
    "pkg upgrade-review statements missing totalCount",
  );
  assert(
    typeof upgradeStatements.matchingCount === "number",
    "pkg upgrade-review statements missing matchingCount",
  );
  for (const item of upgradeStatements.items) {
    assertRecord(item, "pkg upgrade-review statement item");
    assert(
      typeof item.text === "string",
      "pkg upgrade-review missing statement text",
    );
    assert(
      item.fullText === undefined || typeof item.fullText === "string",
      "pkg upgrade-review invalid statement fullText",
    );
    assert(
      typeof item.sourcePosition === "number",
      "pkg upgrade-review missing statement sourcePosition",
    );
    assert(
      item.url === undefined || typeof item.url === "string",
      "pkg upgrade-review invalid statement URL",
    );
    if (item.classification !== null) {
      assertRecord(item.classification, "pkg upgrade-review classification");
      assert(
        typeof item.classification.tier === "string",
        "pkg upgrade-review missing classification tier",
      );
      assert(
        typeof item.classification.ambiguous === "boolean",
        "pkg upgrade-review missing classification ambiguous flag",
      );
      assert(
        typeof item.classification.model === "string",
        "pkg upgrade-review missing classification model",
      );
      assert(
        typeof item.classification.formulation === "string",
        "pkg upgrade-review missing classification formulation",
      );
    }
  }
  const riskCoverage = firstUpgradeReview.changelog.riskCoverage;
  assertRecord(riskCoverage, "pkg upgrade-review riskCoverage");
  assert(
    !("itemsOmitted" in riskCoverage),
    "pkg upgrade-review returned deprecated itemsOmitted counter",
  );
  for (const counter of [
    "versionsClassified",
    "versionsNotAssessed",
    "versionsWithoutNotes",
    "versionsUnparseable",
    "unitsNoImpact",
    "itemsMustActConfident",
    "itemsMustActAmbiguous",
    "itemsShouldKnowConfident",
    "itemsShouldKnowAmbiguous",
    "itemsUnclassified",
  ]) {
    assert(
      typeof riskCoverage[counter] === "number",
      `pkg upgrade-review missing coverage counter ${counter}`,
    );
  }
  for (const forbidden of [
    "risk",
    "riskLevel",
    "recommendation",
    "findings",
    "verification",
  ]) {
    assert(
      !(forbidden in firstUpgradeReview),
      `pkg upgrade-review json leaked judgment field ${forbidden}`,
    );
  }

  const grepPage = assertJsonOutput(
    await runCli([
      "grep",
      "router",
      SMOKE_PACKAGE_SPEC,
      "--path",
      "lib/express.js",
      "--limit",
      "1",
      "--json",
    ]),
    "unified grep source JSON",
  );
  assertRecord(grepPage, "unified grep source JSON");
  assert(
    Array.isArray(grepPage.pathWarnings) &&
      grepPage.pathWarnings.every((warning) => typeof warning === "string"),
    "unified grep must retain pathWarnings",
  );
  assert(
    Array.isArray(grepPage.hits) &&
      grepPage.hits.length === 1 &&
      Array.isArray(grepPage.targets),
    "unified grep must return a bounded source match and statuses",
  );
  const selectedSite = (grepPage.targets as unknown[]).find(
    (target) =>
      typeof target === "object" &&
      target !== null &&
      "kind" in target &&
      target.kind === "SITE",
  );
  assertRecord(selectedSite, "unified grep retained selected site");
  assert(
    Array.isArray(selectedSite.requestedInputIndices) &&
      selectedSite.requestedInputIndices.includes(0),
    "unified grep must retain selected-site input attribution",
  );
  if (selectedSite.readiness === "UNSPECIFIED")
    assert(
      selectedSite.traversal === "RESUMABLE_LIMIT" &&
        selectedSite.errorCode === null &&
        typeof grepPage.nextCursor === "string",
      "unvisited grep scope must retain resumable traversal without failure",
    );
  const grepHit = grepPage.hits[0] as unknown;
  assertRecord(grepHit, "unified grep source hit");
  assert(
    grepHit.__typename === "GrepRepositoryHit" &&
      grepHit.filePath === "lib/express.js" &&
      typeof grepHit.sourceMatchStartByte === "number",
    "unified grep must retain source identities and physical coordinates",
  );
  assertRecord(grepHit.read, "unified grep exact read");
  const grepRead = grepHit.read;
  assert(
    typeof grepRead.target === "string" &&
      typeof grepRead.path === "string" &&
      typeof grepRead.startLine === "number" &&
      typeof grepRead.endLine === "number",
    "unified grep read action must be complete",
  );
  assertJsonOutput(
    await runCli([
      "read",
      grepRead.target,
      grepRead.path,
      "--lines",
      `${grepRead.startLine}-${grepRead.endLine}`,
      "--json",
    ]),
    "unified grep exact read replay",
  );
  const grepText = assertTerminalOutput(
    await runCli([
      "grep",
      "router",
      SMOKE_PACKAGE_SPEC,
      "--path",
      "lib/express.js",
      "--limit",
      "1",
    ]),
    "unified grep source text",
  );
  assert(
    grepText.includes("Found 1 match on 1 line in 1 file.") &&
      grepText.includes("Sources:") &&
      grepText
        .split("\n")
        .includes(`[1] ${grepRead.target} ${grepRead.path}`) &&
      grepText.includes("lib/express.js") &&
      /^\s*\d+: .*router/m.test(grepText) &&
      grepText.includes(
        'Files: githits read --literal-path --lines $start-$end -- "$target" "$path"',
      ) &&
      !grepText.includes("# source [") &&
      !grepText.includes("Read recipes") &&
      !grepText.includes("Hosted page reads") &&
      !grepText.includes("CURRENT / RESUMABLE_LIMIT") &&
      !grepText.includes("retryable false"),
    "unified grep text must show grouped evidence and read guidance without a protocol dump",
  );

  const packageListText = assertTerminalOutput(
    await runCli(["list", SMOKE_PACKAGE_SPEC, "--limit", "2"]),
    "list package terminal",
  );
  assert(
    packageListText.startsWith("Sources:\n  - ") &&
      packageListText.includes("Read files: githits read --literal-path -- "),
    "list package terminal missing source header or paths",
  );

  const packageListSilent = assertTerminalOutput(
    await runCli(["list", SMOKE_PACKAGE_SPEC, "--limit", "2", "--silent"]),
    "list package silent",
  );
  const silentPaths = packageListSilent.split("\n");
  assert(
    silentPaths.length === 2 &&
      silentPaths.every(
        (path) =>
          path.length > 0 &&
          !path.startsWith("Sources:") &&
          !path.startsWith("Read files:"),
      ),
    "list package silent must contain only result paths",
  );

  const packageListJson = assertJsonOutput(
    await runCli(["list", SMOKE_PACKAGE_SPEC, "--limit", "1", "--json"]),
    "list package json",
  );
  assertRecord(packageListJson, "list package json");
  assert(
    Array.isArray(packageListJson.entries) &&
      packageListJson.entries.length === 1 &&
      packageListJson.hasMore === true &&
      typeof packageListJson.nextCursor === "string",
    "list package json missing bounded page or continuation cursor",
  );
  const firstPackageEntry = packageListJson.entries[0] as unknown;
  assertRecord(firstPackageEntry, "list package first entry");

  const packageListFirstText = assertTerminalOutput(
    await runCli(["list", SMOKE_PACKAGE_SPEC, "--limit", "1"]),
    "list package first page text",
  );
  assert(
    packageListFirstText.includes(
      `  --after ${shellQuoteExact(packageListJson.nextCursor)}`,
    ),
    "list package first page text missing exact continuation cursor",
  );
  const firstPackagePath = listTextFirstFile(
    packageListFirstText,
    "list first page",
  );
  assert(
    typeof firstPackagePath === "string" &&
      firstPackagePath.length > 0 &&
      firstPackagePath === firstPackageEntry.path,
    "list package first page text missing path",
  );

  const packageListNext = assertTerminalOutput(
    await runCli([
      "list",
      SMOKE_PACKAGE_SPEC,
      "--limit",
      "1",
      "--after",
      packageListJson.nextCursor,
    ]),
    "list package continuation text",
  );
  const nextPackagePath = listTextFirstFile(packageListNext, "list next page");
  assert(
    typeof nextPackagePath === "string" &&
      nextPackagePath.length > 0 &&
      nextPackagePath !== firstPackagePath,
    "list package text continuation repeated the first entry",
  );

  const siteListText = assertTerminalOutput(
    await runCli(["list", "site:expressjs.com", "--limit", "20"]),
    "list site terminal",
  );
  assert(
    siteListText.startsWith("Sources:\n  - site:expressjs.com") &&
      siteListText
        .split("\n")
        .some((line) => line === "/" || line === "https://expressjs.com/"),
    "list site terminal missing source or root page",
  );

  const siteListJson = assertJsonOutput(
    await runCli([
      "list",
      "site:expressjs.com",
      "/en/resources/",
      "--limit",
      "20",
      "--json",
    ]),
    "list site json",
  );
  assertRecord(siteListJson, "list site json");
  assert(Array.isArray(siteListJson.entries), "list site json missing entries");
  const sitePage = siteListJson.entries.find((entry) => {
    if (typeof entry !== "object" || entry === null) return false;
    const record = entry as Record<string, unknown>;
    if (typeof record.read !== "object" || record.read === null) return false;
    const read = record.read as Record<string, unknown>;
    return (
      record.kind === "PAGE" &&
      typeof read.target === "string" &&
      read.target.startsWith("site:") &&
      typeof read.path === "string"
    );
  }) as Record<string, unknown> | undefined;
  assert(sitePage, "list site json missing readable page");
  assertRecord(sitePage.read, "list site page read action");
  assert(
    typeof sitePage.read.target === "string" &&
      typeof sitePage.read.path === "string",
    "list site page missing target/path read action",
  );
  const listedSiteRead = assertJsonOutput(
    await runCli([
      "read",
      sitePage.read.target,
      sitePage.read.path,
      "--lines",
      "1-5",
      "--json",
    ]),
    "list site read action",
  );
  assertRecord(listedSiteRead, "list site read action");
  assert(
    typeof listedSiteRead.content === "string" &&
      listedSiteRead.content.length > 0,
    "list site read action returned no content",
  );

  const descendantSiteTarget =
    "site:reference.langchain.com/python/langchain/agents";
  const descendantSiteJson = assertJsonOutput(
    await runCli(["list", descendantSiteTarget, "--json"]),
    "list descendant site json",
  );
  assertRecord(descendantSiteJson, "list descendant site json");
  assert(
    Array.isArray(descendantSiteJson.entries),
    "descendant site missing entries",
  );
  const descendantDirectories = descendantSiteJson.entries.filter(
    (entry) =>
      typeof entry === "object" && entry !== null && entry.kind === "DIRECTORY",
  );
  assert(
    descendantDirectories.length > 0,
    "descendant site missing directories",
  );
  const descendantSiteText = assertTerminalOutput(
    await runCli(["list", descendantSiteTarget]),
    "list descendant site terminal",
  );
  const descendantLines = descendantSiteText.trimEnd().split("\n");
  assert(
    descendantLines[0] === "Sources:" &&
      descendantLines[1]?.startsWith(`  - ${descendantSiteTarget}`),
    "descendant site header must use the requested path base",
  );
  for (const directory of descendantDirectories) {
    assertRecord(directory, "descendant site directory");
    assert(
      typeof directory.path === "string",
      "descendant site directory missing path",
    );
    const renderedPath = directory.path.endsWith("/")
      ? directory.path
      : `${directory.path}/`;
    assert(
      descendantLines.includes(renderedPath),
      "descendant site text must preserve the JSON directory path",
    );
  }

  const unifiedCodeReadJson = assertJsonOutput(
    await runCli([
      "read",
      SMOKE_PACKAGE_SPEC,
      "package.json",
      "--lines",
      "1-5",
      "--json",
    ]),
    "unified read exact file json",
  );
  assertRecord(unifiedCodeReadJson, "unified read exact file json");
  assert(
    unifiedCodeReadJson.path === "package.json" &&
      typeof unifiedCodeReadJson.content === "string" &&
      unifiedCodeReadJson.content.includes('"name"') &&
      unifiedCodeReadJson.registry === "npm" &&
      unifiedCodeReadJson.name === "express",
    "unified read exact file lost content or target identity",
  );

  if (cliLaunchTarget.kind !== "native") {
    await assertLegacyDocs(runCli);
    await assertLegacyCode(runCli, unifiedCodeReadJson);
  }

  const searchInvalidPrefix = await runCli([
    "search",
    "router",
    "--in",
    SMOKE_PACKAGE_SPEC,
    "--source",
    "docs",
    "--path-prefix",
    "docs/",
    "--json",
  ]);
  const searchInvalidPrefixEnvelope = assertCleanErrorEnvelope(
    searchInvalidPrefix.stderr,
    "search unsupported path prefix",
  );
  assert(
    searchInvalidPrefix.exitCode !== 0 &&
      searchInvalidPrefixEnvelope.code === "INVALID_ARGUMENT",
    "search must reject unsupported path prefixes",
  );

  const inlineSearchQuery =
    "application path:lib/ intent:production lang:javascript";
  const inlineSearchJson = assertJsonOutput(
    await runCli([
      "search",
      inlineSearchQuery,
      "--in",
      SMOKE_PACKAGE_SPEC,
      "--source",
      "code",
      "--limit",
      "1",
      "--json",
    ]),
    "search inline qualifiers",
  );
  assertInlineSearchSuccess(
    inlineSearchJson,
    inlineSearchQuery,
    "search inline qualifiers",
  );

  for (const [qualifier, source] of [
    ["kind:bogus", "symbol"],
    ["category:bogus", "symbol"],
    ["intent:bogus", "code"],
  ] as const) {
    assertInlineSearchError(
      await runCli([
        "search",
        `router ${qualifier}`,
        "--in",
        SMOKE_PACKAGE_SPEC,
        "--source",
        source,
        "--json",
      ]),
      `search invalid inline qualifier ${qualifier}`,
    );
  }

  const searchText = assertTerminalOutput(
    await runCli([
      "search",
      "router",
      "--in",
      SMOKE_PACKAGE_SPEC,
      "--limit",
      "1",
    ]),
    "search terminal",
  );
  assertSearchTerminalText(searchText, "search terminal");

  const searchJson = assertJsonOutput(
    await runCli([
      "search",
      "router",
      "--in",
      SMOKE_PACKAGE_SPEC,
      "--limit",
      "1",
      "--json",
    ]),
    "search json",
  );
  assertRecord(searchJson, "search json");
  assert(
    "results" in searchJson || "searchRef" in searchJson,
    "search json missing results/searchRef",
  );
  if (typeof searchJson.searchRef === "string") {
    const statusJson = assertJsonOutput(
      await runCli([
        "search-status",
        searchJson.searchRef,
        "--wait",
        "0",
        "--json",
      ]),
      "search-status json",
    );
    assertRecord(statusJson, "search-status json");
    assert(
      "completed" in statusJson || "progress" in statusJson,
      "search-status json missing status data",
    );
  } else {
    assertJsonErrorCode(
      await runCli([
        "search-status",
        "smoke-invalid-search-ref",
        "--wait",
        "0",
        "--json",
      ]),
      "search-status invalid json error",
      "NOT_FOUND",
    );
  }

  const invalidJson = await runCli(["pkg", "info", "npm:express@", "--json"]);
  assertJsonErrorCode(
    invalidJson,
    "pkg info invalid json error",
    "INVALID_ARGUMENT",
  );
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const options = parseCliSmokeArgs(argv);
  cliLaunchTarget = options.target;
  process.stderr.write(
    `[smoke] CLI launch target: ${formatCliLaunchTarget(options.target)}\n`,
  );
  if (options.caseName === "auth") {
    assert(
      options.target.kind === "native" && options.compare,
      "Auth smoke requires a release binary and a built TypeScript comparison",
    );
    await runAuthLifecycleSmoke(options.target, options.compare);
    await runLoginSmoke(options.target, options.compare);
    return;
  }
  if (options.compare) {
    await assertMcpContractComparison(options.target, options.compare);
  }
  if (options.caseName === "code_diff") {
    await runCodeDiffCliSubset(options);
    return;
  }
  if (options.caseName === "pkg_deps") {
    await runDependencyCliSubset(options);
    return;
  }
  if (options.caseName === "pkg_vulns") {
    await runVulnerabilityCliSubset(options);
    return;
  }
  if (options.caseName === "pkg_upgrade_review") {
    await runUpgradeReviewCliSubset(options);
    return;
  }
  if (options.caseName === "get_example") {
    await runExampleCliSubset(options);
    return;
  }
  if (options.caseName === "resolve_target") {
    await runResolveTargetCliSubset(options);
    return;
  }
  if (options.caseName === "pkg_changelog") {
    await runChangelogCliSubset(options);
    return;
  }
  if (options.caseName === "search") {
    await runSearchCliSubset(options);
    return;
  }
  if (options.caseName === "list") {
    await runListCliSubset(options);
    return;
  }
  if (options.caseName === "read") {
    await runReadCliSubset(options);
    return;
  }
  if (options.caseName === "grep") {
    await runGrepCliSubset(options);
    return;
  }
  if (options.caseName === "pkg_info") {
    await runPkgInfoCliSubset(options);
    return;
  }
  await assertUnauthenticatedBehavior();
  await assertLegacyExperimentalOptInIgnored();
  if (options.mode === "unauthenticated") {
    console.log("CLI stable unauthenticated smoke passed");
    return;
  }
  const stableLive = createScopedSmokeEnvironment(
    "githits-cli-live-stable-home-",
  );
  let stableStatus: CliLiveCohortStatus = "skipped";
  try {
    writeSmokeConfig(stableLive.env, "[experimental]\ntools = false\n");
    if (await assertLiveOrAuthRequired(stableLive.env)) {
      await runLiveSmoke(stableLive.env);
      await assertJsonParity(stableLive.env);
      stableStatus = "passed";
    }
  } finally {
    stableLive.cleanup();
  }

  console.log(formatCliLiveCohortSummary(stableStatus));
}

function inheritedEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

if (import.meta.main) {
  try {
    await main();
  } finally {
    printSmokeTimingSummary();
  }
}

import { DEFAULT_MCP_URL } from "@githits/core-internal";
import { getNodeValue, type ParseError, parseTree } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import {
  type Document,
  isMap,
  isScalar,
  parseDocument,
  parse as parseYaml,
  type YAMLMap,
  YAMLParseError,
} from "yaml";
import { version } from "../../../package.json";
import {
  invalidConfig,
  invalidToml,
} from "../../services/config-diagnostics.js";
import type { ExecResult, ExecService } from "../../services/exec-service.js";
import {
  type FileSystemService,
  InvalidUtf8Error,
} from "../../services/filesystem-service.js";
import {
  isManagedSkillCurrent,
  renderManagedSkillContent,
} from "../../services/mcp-skill-content.js";
import type {
  CliCommand,
  CliSetup,
  CliUninstall,
  CompositeSetup,
  CompositeUninstall,
  ConfigFileFormat,
  ConfigFileSetup,
  ManagedBlockSetup,
  SetupConfig,
  SkillSetup,
  UninstallStep,
} from "./agent-definitions.js";
import {
  GITHITS_MCP_SKILL_NAME,
  readSkillSourceFiles,
} from "./guidance-assets.js";
import {
  hasManagedBlock,
  mergeManagedBlock,
  removeManagedBlock,
} from "./guidance-block.js";

export {
  type ManagedBlockMergeResult,
  type ManagedBlockRemoveResult,
  mergeManagedBlock,
  removeManagedBlock,
} from "./guidance-block.js";

import { hasInstructionLink, removableSkillFiles } from "./guidance-paths.js";
import { traceProbeEnd, traceProbeStart } from "./init-trace.js";
import { editJsonServer, jsonServerNames } from "./json-server-edit.js";
import {
  describeConfigAsUnchanged,
  formatCliCommand,
  formatConfigPath,
  type SetupChange,
  type UninstallChange,
} from "./setup-format.js";
import { editTomlServer } from "./toml-server-edit.js";
import { editYamlServer } from "./yaml-server-edit.js";

/** Shared fields for a read-only command setup check. */
interface CommandSetupCheckFields {
  /** Host-owned child environment overrides, never logged by probe tracing. */
  env?: Record<string, string>;
  /** Command to execute (e.g., "claude") */
  command: string;
  /** Command arguments (e.g., ["plugin", "list"]) */
  args: string[];
  /**
   * Pattern to search for in combined stdout+stderr. If found, agent is configured.
   * Optional when using a negative-only check via notConfiguredPattern.
   */
  configuredPattern?: RegExp;
  /**
   * Pattern indicating the agent is definitely not configured.
   * Checked before configuredPattern.
   */
  notConfiguredPattern?: RegExp;
  /** Require exitCode=0 for the check command to be considered valid. */
  requireExitCodeZero?: boolean;
  /** Per-command probe timeout. Defaults to five seconds. */
  timeoutMs?: number;
  /** Run the probe from a unique temporary directory to hide project config. */
  useIsolatedCwd?: boolean;
  /** Interpret structured or host-specific command output. */
  evaluateResult?: (result: ExecResult) => SetupCheckStatus;
}

/** A read-only command setup check. */
export type CommandSetupCheck = CommandSetupCheckFields & {
  kind: "command";
};

/** Compatibility shape for existing command-check callers. */
export type CliCheckCommand = CommandSetupCheckFields;

interface ServerSelection {
  preserve: boolean;
  onDuplicates: (problem: FileProblem) => void;
  onAlias?: (key: string, exact: boolean) => void;
}

/** A read-only file setup check with a pure content evaluator. */
export interface FileSetupCheck {
  kind: "file";
  path: string;
  evaluateContent: (
    content: string,
    onInvalid?: (detail: string) => void,
    selection?: ServerSelection,
  ) => SetupCheckStatus;
}

/** The two supported setup-check variants. */
export type SetupCheck = CommandSetupCheck | FileSetupCheck;

/** Only structured diagnostics cross the check boundary, never process output or file contents. */
export type FailedCheck =
  | { kind: "command"; command: string }
  | { kind: "file"; path: string; detail?: string };
type ReportProblem = (problem: FileProblem | FailedCheck) => void;

export type SetupCheckStatus =
  | "configured"
  | "not_configured"
  | "non_canonical"
  | "disabled"
  | "probe_failed";
export type CliCheckStatus = SetupCheckStatus;

/** Result of merging server config into an existing config file */
export type MergeResult =
  | { status: "duplicates"; keys: string[] }
  | { status: "added" | "updated"; content: string }
  | { status: "already_configured" }
  | { status: "parse_error"; error: string };

/** Result of removing server config from an existing config file */
export type RemoveResult =
  | { status: "removed"; content: string }
  | { status: "not_configured" }
  | { status: "parse_error"; error: string };

/** Result of checking whether a config file has a removable server entry. */
export type ConfigUninstallCheckResult =
  | { status: "configured" }
  | { status: "not_configured" }
  | { status: "failed"; message: string; invalidUtf8?: boolean };

export type ConfigFormat = "json" | "jsonc" | "invalid";

type ParsedConfigResult =
  | {
      format: "json" | "jsonc";
      value: Record<string, unknown>;
    }
  | {
      format: "invalid";
      error: string;
    };

type ParsedConfigObjectResult =
  | {
      value: Record<string, unknown>;
    }
  | {
      error: string;
    };

type ParsedYamlDocumentResult =
  | {
      status: "ok";
      doc: Document.Parsed;
      root: YAMLMap<unknown, unknown>;
    }
  | {
      status: "error";
      error: string;
    };

type ParsedYamlServersMapResult =
  | {
      status: "ok";
      serversMap: YAMLMap<unknown, unknown>;
    }
  | {
      status: "not_configured";
    }
  | {
      status: "error";
      error: string;
    };

function normalizeConfigContent(content: string): string {
  if (content.charCodeAt(0) === 0xfeff) {
    return content.slice(1);
  }
  return content;
}

function configParseFailure(
  path: string,
  detail: string,
  fs: FileSystemService,
  command: "setup" | "uninstall",
): string {
  return `\`${formatConfigPath(path, fs)}\` ${detail}. It was left unchanged. Fix the file, then run ${command} again.`;
}

function parseConfigObject(content: string): ParsedConfigResult {
  const normalizedContent = normalizeConfigContent(content);

  const trimmed = normalizedContent.trim();
  if (trimmed === "") {
    return {
      format: "json",
      value: {},
    };
  }

  try {
    const parsed = JSON.parse(normalizedContent);
    if (!isPlainObject(parsed)) {
      return {
        format: "invalid",
        error: "is not a JSON object",
      };
    }
    return {
      format: "json",
      value: parsed,
    };
  } catch {
    const parseErrors: ParseError[] = [];
    const tree = parseTree(normalizedContent, parseErrors, {
      allowTrailingComma: true,
      disallowComments: false,
      allowEmptyContent: false,
    });

    if (!tree || parseErrors.length > 0) {
      const offset = parseErrors[0]?.offset;
      const lines =
        offset === undefined
          ? undefined
          : normalizedContent.slice(0, offset).split(/\r\n|\r|\n/);
      const lastLine = lines?.at(-1);
      return {
        format: "invalid",
        error: invalidConfig(
          "JSON or JSONC",
          lines?.length,
          lastLine === undefined ? undefined : lastLine.length + 1,
        ),
      };
    }

    // A literal __proto__ is a setting, not a prototype assignment.
    const parsed: unknown = getNodeValue(tree);
    if (!isPlainObject(parsed)) {
      return {
        format: "invalid",
        error: "is not a JSON object",
      };
    }

    return {
      format: "jsonc",
      value: parsed,
    };
  }
}

function parseYamlConfigObject(content: string): ParsedConfigObjectResult {
  const normalizedContent = normalizeConfigContent(content);
  if (normalizedContent.trim() === "") {
    return { value: {} };
  }

  try {
    const parsed = parseYaml(normalizedContent, { logLevel: "error" });
    if (parsed === null || parsed === undefined) {
      return { value: {} };
    }
    if (!isPlainObject(parsed)) {
      return { error: "is not a YAML object" };
    }
    return { value: parsed as Record<string, unknown> };
  } catch (err) {
    return {
      error: formatYamlError(err),
    };
  }
}

function parseTomlConfigObject(content: string): ParsedConfigObjectResult {
  const normalizedContent = normalizeConfigContent(content);
  if (normalizedContent.trim() === "") {
    return { value: {} };
  }

  try {
    const parsed = parseToml(normalizedContent);
    if (!isPlainObject(parsed)) {
      return { error: "is not a TOML object" };
    }
    return { value: parsed as Record<string, unknown> };
  } catch (err) {
    return {
      error: invalidToml(err),
    };
  }
}

function formatYamlError(error: unknown): string {
  const position =
    error instanceof YAMLParseError ? error.linePos?.[0] : undefined;
  return invalidConfig("YAML", position?.line, position?.col);
}

function parseYamlConfigDocument(content: string): ParsedYamlDocumentResult {
  const normalizedContent = normalizeConfigContent(content);
  const source = normalizedContent.trim() === "" ? "{}\n" : normalizedContent;

  let doc: Document.Parsed;
  try {
    doc = parseDocument(source, { keepSourceTokens: true, logLevel: "error" });
  } catch (err) {
    return {
      status: "error",
      error: formatYamlError(err),
    };
  }

  if (doc.errors.length > 0) {
    const firstError = doc.errors[0];
    return {
      status: "error",
      error: formatYamlError(firstError),
    };
  }

  const contents = doc.contents;
  if (!contents || !isMap(contents)) {
    return {
      status: "error",
      error: "is not a YAML object",
    };
  }

  return {
    status: "ok",
    doc,
    root: contents,
  };
}

function toYamlConfigShapeError(serversKey: string): string {
  return `has a "${serversKey}" entry that is not a YAML object`;
}

function toYamlKeyString(key: unknown): string | null {
  if (typeof key === "string") {
    return key;
  }
  if (!isScalar(key) || typeof key.value !== "string") {
    return null;
  }
  return key.value;
}

function getYamlMatchingServerKeys(
  serversMap: YAMLMap<unknown, unknown>,
  serverName: string,
): string[] {
  const normalizedTarget = serverName.toLowerCase();
  return serversMap.items
    .map((pair) => toYamlKeyString(pair.key))
    .filter(
      (key): key is string =>
        typeof key === "string" && key.toLowerCase() === normalizedTarget,
    );
}

function yamlNodeToJsValue(value: unknown): unknown {
  if (
    typeof value === "object" &&
    value !== null &&
    "toJSON" in value &&
    typeof value.toJSON === "function"
  ) {
    return value.toJSON();
  }
  return value;
}

function getYamlServersMap(
  root: YAMLMap<unknown, unknown>,
  serversKey: string,
): ParsedYamlServersMapResult {
  const existingServers = root.get(serversKey, true);
  if (
    existingServers === undefined ||
    existingServers === null ||
    (isScalar(existingServers) && existingServers.value === null)
  ) {
    return { status: "not_configured" };
  }
  if (!isMap(existingServers)) {
    return {
      status: "error",
      error: toYamlConfigShapeError(serversKey),
    };
  }
  return {
    status: "ok",
    serversMap: existingServers,
  };
}

function conflictingNames(names: string[], preserve: boolean): boolean {
  return names.length > 1 && (preserve || new Set(names).size !== names.length);
}

function mergeYamlServerConfig(
  existingContent: string,
  serversKey: string,
  serverName: string,
  serverConfig: Record<string, unknown>,
  preserve: boolean,
): MergeResult {
  const parsed = parseYamlConfigDocument(existingContent);
  if (parsed.status === "error") {
    return { status: "parse_error", error: parsed.error };
  }

  const serversResult = getYamlServersMap(parsed.root, serversKey);
  if (serversResult.status === "error")
    return { status: "parse_error", error: serversResult.error };
  const serversMap =
    serversResult.status === "ok" ? serversResult.serversMap : undefined;
  const matchingKeys = serversMap
    ? getYamlMatchingServerKeys(serversMap, serverName)
    : [];
  if (conflictingNames(matchingKeys, preserve))
    return { status: "duplicates", keys: matchingKeys.sort() };
  if (
    serversMap &&
    matchingKeys.length === 1 &&
    matchingKeys[0] === serverName
  ) {
    const existingValue = yamlNodeToJsValue(serversMap.get(serverName, true));
    if (isEquivalentConfiguredValue(existingValue, serverConfig)) {
      return { status: "already_configured" };
    }
  }

  return {
    status: matchingKeys.length ? "updated" : "added",
    content: editYamlServer(
      existingContent,
      parsed.doc,
      serversKey,
      serverName,
      serverConfig,
    ),
  };
}

function removeYamlServerConfig(
  existingContent: string,
  serversKey: string,
  serverName: string,
): RemoveResult {
  const parsed = parseYamlConfigDocument(existingContent);
  if (parsed.status === "error") {
    return { status: "parse_error", error: parsed.error };
  }

  const serversResult = getYamlServersMap(parsed.root, serversKey);
  if (serversResult.status === "not_configured") {
    return { status: "not_configured" };
  }
  if (serversResult.status === "error") {
    return {
      status: "parse_error",
      error: serversResult.error,
    };
  }

  const matchingKeys = getYamlMatchingServerKeys(
    serversResult.serversMap,
    serverName,
  );
  if (matchingKeys.length === 0) {
    return { status: "not_configured" };
  }

  return {
    status: "removed",
    content: editYamlServer(
      existingContent,
      parsed.doc,
      serversKey,
      serverName,
      undefined,
    ),
  };
}

export function parseConfigObjectForFormat(
  content: string,
  format: ConfigFileFormat = "json",
): ParsedConfigObjectResult {
  if (format === "yaml") {
    return parseYamlConfigObject(content);
  }
  if (format === "toml") {
    return parseTomlConfigObject(content);
  }

  const parsed = parseConfigObject(content);
  if (parsed.format === "invalid") {
    return { error: parsed.error };
  }
  return { value: parsed.value };
}

function getConfigObjectFormatName(format: ConfigFileFormat = "json"): string {
  if (format === "yaml") return "YAML";
  if (format === "toml") return "TOML";
  return "JSON";
}

/**
 * Detect whether config content is strict JSON, JSONC, or invalid.
 *
 * Used by tests and diagnostics to assert parser behavior independently from
 * merge/check flows.
 */
export function detectConfigFormat(content: string): ConfigFormat {
  const parsed = parseConfigObject(content);
  return parsed.format;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }

  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) {
      return false;
    }
    for (let i = 0; i < left.length; i++) {
      if (!deepEqual(left[i], right[i])) {
        return false;
      }
    }
    return true;
  }

  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    if (!deepEqual(leftKeys, rightKeys)) {
      return false;
    }
    for (const key of leftKeys) {
      if (!deepEqual(left[key], right[key])) {
        return false;
      }
    }
    return true;
  }

  return false;
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function isGitHitsPackageToken(token: string): boolean {
  return token.toLowerCase() === "githits@latest";
}

function isLocalGitHitsInvocation(invocation: string[]): boolean {
  if (invocation.length === 5) {
    const [command, yesFlag, packageToken, subcommand, action] = invocation;
    return (
      command === "npx" &&
      yesFlag === "-y" &&
      typeof packageToken === "string" &&
      isGitHitsPackageToken(packageToken) &&
      subcommand === "mcp" &&
      action === "start"
    );
  }

  return false;
}

function extractInvocation(config: unknown): string[] | null {
  if (!isPlainObject(config)) {
    return null;
  }

  const command = config.command;
  if (typeof command === "string") {
    const args = config.args;
    if (!isStringArray(args)) {
      return null;
    }
    return [command, ...args];
  }

  if (isStringArray(command)) {
    return [...command];
  }
  if (
    isPlainObject(command) &&
    typeof command.path === "string" &&
    isStringArray(command.args)
  )
    return [command.path, ...command.args];

  return null;
}

function nonCommandFieldsEqual(
  existing: Record<string, unknown>,
  expected: Record<string, unknown>,
): boolean {
  for (const [key, value] of Object.entries(expected)) {
    if (key === "command" || key === "args") {
      continue;
    }
    if (!deepEqual(existing[key], value)) {
      return false;
    }
  }
  return true;
}

function hasLegacyRemoteIndicators(
  existing: Record<string, unknown>,
  expected: Record<string, unknown>,
): boolean {
  if (
    ["url", "serverUrl", "httpUrl"].some(
      (key) => existing[key] !== undefined && existing[key] !== "",
    )
  ) {
    return true;
  }

  if (
    "type" in existing &&
    !("type" in expected) &&
    (existing.type === "http" || existing.type === "streamableHttp")
  ) {
    return true;
  }

  return false;
}

export function isEquivalentConfiguredValue(
  existing: unknown,
  expected: Record<string, unknown>,
): boolean {
  if (deepEqual(existing, expected)) {
    return true;
  }

  if (!isPlainObject(existing)) {
    return false;
  }

  const urlKeys = ["url", "serverUrl", "httpUrl"] as const;
  const remoteKey = urlKeys.find(
    (key) => typeof expected[key] === "string" && expected[key] !== "",
  );
  if (remoteKey) {
    if (
      (isPlainObject(existing.command) &&
        (existing.command.path !== "" ||
          (Array.isArray(existing.command.args) &&
            existing.command.args.length > 0))) ||
      (typeof existing.command === "string" && existing.command !== "") ||
      (Array.isArray(existing.command) && existing.command.length > 0) ||
      (Array.isArray(existing.args) && existing.args.length > 0)
    )
      return false;
    if (
      urlKeys.some(
        (key) =>
          existing[key] !== undefined &&
          existing[key] !== "" &&
          existing[key] !== expected[remoteKey],
      )
    )
      return false;
    if (existing.type !== undefined && existing.type !== expected.type)
      return false;
    return Object.entries(expected).every(([key, value]) =>
      deepEqual(existing[key], value),
    );
  }

  const expectedInvocation = extractInvocation(expected);
  const existingInvocation = extractInvocation(existing);
  if (!expectedInvocation || !existingInvocation) {
    return false;
  }

  if (
    !isLocalGitHitsInvocation(expectedInvocation) ||
    !isLocalGitHitsInvocation(existingInvocation)
  ) {
    return false;
  }

  if (hasLegacyRemoteIndicators(existing, expected)) {
    return false;
  }

  return nonCommandFieldsEqual(existing, expected);
}

export function getMatchingServerKeys(
  servers: Record<string, unknown>,
  serverName: string,
): string[] {
  const normalizedTarget = serverName.toLowerCase();
  return Object.keys(servers).filter(
    (key) => key.toLowerCase() === normalizedTarget,
  );
}

/** Result of executing a setup operation */
export interface SetupResult {
  repairFailure?: { removed: boolean; restore?: string };
  retrySetup?: true | "if_missing";
  failedCheck?: FailedCheck;
  unconfirmed?: boolean;
  status: "success" | "already_configured" | "failed";
  /** Human-readable message describing the outcome */
  message: string;
  /**
   * Per-target changes for display (paths written, commands run). Present on
   * success/already_configured; carried through verification failure so the
   * user can still see what was written.
   */
  changes?: SetupChange[];
}

/** Result of executing an uninstall operation */
export interface UninstallResult {
  failedPath?: string;
  invalidUtf8?: boolean;
  status: "removed" | "not_configured" | "failed";
  /** Human-readable message describing the outcome */
  message: string;
  /** Non-fatal cleanup or verification warnings. */
  warnings?: string[];
  /** Per-target changes for display (paths/commands removed or already absent). */
  changes?: UninstallChange[];
}

function editJsonConfig(
  source: string,
  serversKey: string,
  serverName: string,
  replacement: Record<string, unknown> | undefined,
  expected: Record<string, unknown>,
): string {
  const content = editJsonServer(
    source,
    serversKey,
    serverName,
    replacement,
    expected,
  );
  // Read back with the same strict JSON and JSONC semantics as preflight.
  const actual = parseConfigObject(content);
  if (actual.format === "invalid" || !deepEqual(actual.value, expected)) {
    throw new Error(
      "Cannot edit the GitHits JSON entry while preserving other settings. File left unchanged.",
    );
  }
  return content;
}

/**
 * Merge a new MCP server entry into existing JSON config content.
 * Pure function — no IO, no side effects.
 *
 * Handles edge cases:
 * - Empty or missing content (starts from {})
 * - Existing config with other servers (preserves them)
 * - Server already configured (returns already_configured)
 * - Malformed JSON (returns parse_error, never destroys content)
 * - BOM prefix (strips before parsing)
 */
export function mergeServerConfig(
  existingContent: string,
  serversKey: string,
  serverName: string,
  serverConfig: Record<string, unknown>,
  format: ConfigFileFormat = "json",
  preserve = false,
): MergeResult {
  if (format === "yaml") {
    return mergeYamlServerConfig(
      existingContent,
      serversKey,
      serverName,
      serverConfig,
      preserve,
    );
  }

  const parsedConfig = parseConfigObjectForFormat(existingContent, format);
  if ("error" in parsedConfig) {
    return {
      status: "parse_error",
      error: parsedConfig.error,
    };
  }
  const config = parsedConfig.value;

  const conflict = duplicateServers(
    existingContent,
    format,
    serversKey,
    serverName,
    config[serversKey],
    preserve,
  );
  if (conflict) return { status: "duplicates", keys: conflict };

  // Get or create the servers section
  if (!(serversKey in config)) {
    config[serversKey] = {};
  }

  const servers = config[serversKey];
  if (
    typeof servers !== "object" ||
    servers === null ||
    Array.isArray(servers)
  ) {
    return {
      status: "parse_error",
      error: `has a "${serversKey}" entry that is not a ${getConfigObjectFormatName(format)} object`,
    };
  }

  // Check if already configured
  const serversObj = servers as Record<string, unknown>;
  const matchingKeys = getMatchingServerKeys(serversObj, serverName);
  if (
    matchingKeys.length === 1 &&
    matchingKeys[0] === serverName &&
    isEquivalentConfiguredValue(serversObj[serverName], serverConfig)
  ) {
    return { status: "already_configured" };
  }

  // Add or migrate server entry; collapse case-variant duplicates.
  for (const key of matchingKeys) {
    delete serversObj[key];
  }

  const hadExisting = matchingKeys.length > 0;
  serversObj[serverName] = serverConfig;

  return {
    status: hadExisting ? "updated" : "added",
    content: (format === "toml" ? editTomlServer : editJsonConfig)(
      existingContent,
      serversKey,
      serverName,
      serverConfig,
      config,
    ),
  };
}

/**
 * Remove GitHits MCP server entries from existing JSON/JSONC config content.
 * Pure function — no IO, no side effects.
 */
export function removeServerConfig(
  existingContent: string,
  serversKey: string,
  serverName: string,
  format: ConfigFileFormat = "json",
): RemoveResult {
  if (format === "yaml") {
    return removeYamlServerConfig(existingContent, serversKey, serverName);
  }

  const parsedConfig = parseConfigObjectForFormat(existingContent, format);
  if ("error" in parsedConfig) {
    return {
      status: "parse_error",
      error: parsedConfig.error,
    };
  }

  const config = parsedConfig.value;
  const servers = config[serversKey];
  if (servers === undefined) {
    return { status: "not_configured" };
  }
  if (
    typeof servers !== "object" ||
    servers === null ||
    Array.isArray(servers)
  ) {
    return {
      status: "parse_error",
      error: `has a "${serversKey}" entry that is not a ${getConfigObjectFormatName(format)} object`,
    };
  }

  const serversObj = servers as Record<string, unknown>;
  const matchingKeys = getMatchingServerKeys(serversObj, serverName);
  if (matchingKeys.length === 0) {
    return { status: "not_configured" };
  }

  for (const key of matchingKeys) {
    delete serversObj[key];
  }

  return {
    status: "removed",
    content: (format === "toml" ? editTomlServer : editJsonConfig)(
      existingContent,
      serversKey,
      serverName,
      undefined,
      config,
    ),
  };
}

/**
 * Check whether config content contains any case-insensitive GitHits server key.
 * Used by uninstall so legacy or non-current GitHits entries can be removed.
 */
export function hasServerConfigEntry(
  existingContent: string,
  serversKey: string,
  serverName: string,
  format: ConfigFileFormat = "json",
): boolean {
  const parsedConfig = parseConfigObjectForFormat(existingContent, format);
  if ("error" in parsedConfig) {
    return false;
  }

  const servers = parsedConfig.value[serversKey];
  if (
    typeof servers !== "object" ||
    servers === null ||
    Array.isArray(servers)
  ) {
    return false;
  }

  return (
    getMatchingServerKeys(servers as Record<string, unknown>, serverName)
      .length > 0
  );
}

/**
 * Check if GitHits is already configured in a config file.
 * Read-only — never writes. Returns false on any error (file missing, parse failure).
 */
export async function isAlreadyConfigured(
  config: ConfigFileSetup,
  fs: FileSystemService,
): Promise<boolean> {
  try {
    const content = await fs.readFile(config.configPath, "strict");
    const parsedConfig = parseConfigObjectForFormat(content, config.format);
    if ("error" in parsedConfig) {
      return false;
    }
    const parsed = parsedConfig.value;

    const servers = parsed[config.serversKey];
    if (
      typeof servers !== "object" ||
      servers === null ||
      Array.isArray(servers)
    ) {
      return false;
    }

    const serversObj = servers as Record<string, unknown>;
    const matchingKeys = getMatchingServerKeys(serversObj, config.serverName);
    if (matchingKeys.length !== 1 || matchingKeys[0] !== config.serverName) {
      return false;
    }

    return isEquivalentConfiguredValue(
      serversObj[config.serverName],
      config.serverConfig,
    );
  } catch {
    return false;
  }
}

export function configFileCheck(
  config: ConfigFileSetup,
  {
    alternate,
  }: {
    alternate?: Record<string, unknown>;
  } = {},
): FileSetupCheck {
  return {
    kind: "file",
    path: config.configPath,
    evaluateContent: (content, onInvalid, selection) => {
      const status = classifyConfigSetupContent(
        config,
        content,
        onInvalid,
        selection,
      );
      return status === "non_canonical" && alternate
        ? classifyConfigSetupContent(
            { ...config, serverConfig: alternate },
            content,
          )
        : status;
    },
  };
}

/** File and Claude user probes check enablement before comparing transports. */
export function entryBlocker(
  entry: Record<string, unknown>,
): "disabled" | "probe_failed" | undefined {
  for (const field of ["enabled", "disabled"]) {
    if (entry[field] !== undefined && typeof entry[field] !== "boolean")
      return "probe_failed";
  }
  return entry.enabled === false || entry.disabled === true
    ? "disabled"
    : undefined;
}

// Use the original JSON members even when a later section masks them.
// Setup checks both the initial scan and the bytes about to be edited.
function duplicateServers(
  content: string,
  format: ConfigFileFormat | undefined,
  section: string,
  name: string,
  servers: unknown,
  preserve: boolean,
): string[] | undefined {
  const keys =
    format === "yaml" || format === "toml"
      ? isPlainObject(servers)
        ? getMatchingServerKeys(servers, name)
        : []
      : jsonServerNames(content, section, name);
  return conflictingNames(keys, preserve) ? keys.sort() : undefined;
}

/** Shared pure probe for config-file installs and native CLI configuration checks. */
export function classifyConfigSetupContent(
  config: ConfigFileSetup,
  content: string,
  onInvalid?: (detail: string) => void,
  selection?: ServerSelection,
): SetupCheckStatus {
  const parsed = parseConfigObjectForFormat(content, config.format);
  if ("error" in parsed) {
    onInvalid?.(parsed.error);
    return "probe_failed";
  }
  const servers = parsed.value[config.serversKey];
  if (selection) {
    const conflict = duplicateServers(
      content,
      config.format,
      config.serversKey,
      config.serverName,
      servers,
      selection.preserve,
    );
    if (conflict) {
      selection.onDuplicates({
        kind: "duplicates",
        path: config.configPath,
        keys: conflict,
      });
      return "probe_failed";
    }
  }
  if (servers === undefined) return "not_configured";
  if (!isPlainObject(servers)) return "probe_failed";
  const keys = getMatchingServerKeys(servers, config.serverName);
  // An exact-name CLI miss must still respect a disabled or malformed alias.
  const [key] = keys;
  if (keys.length === 1 && key && key !== config.serverName)
    selection?.onAlias?.(key, deepEqual(servers[key], config.serverConfig));
  if (keys.length === 0) return "not_configured";
  for (const key of keys) {
    const entry = servers[key];
    if (!isPlainObject(entry)) return "probe_failed";
    const blocked = entryBlocker(entry);
    if (blocked) return blocked;
    for (const field of ["url", "httpUrl", "serverUrl", "type"])
      if (entry[field] !== undefined && typeof entry[field] !== "string")
        return "probe_failed";
    if (
      entry.command !== undefined &&
      typeof entry.command !== "string" &&
      !isStringArray(entry.command) &&
      !(
        isPlainObject(entry.command) &&
        typeof entry.command.path === "string" &&
        isStringArray(entry.command.args)
      )
    )
      return "probe_failed";
    if (entry.args !== undefined && !isStringArray(entry.args))
      return "probe_failed";
  }
  if (keys.length !== 1 || key !== config.serverName) return "non_canonical";
  return isEquivalentConfiguredValue(servers[key], config.serverConfig)
    ? "configured"
    : "non_canonical";
}

/**
 * Check if GitHits has any removable config entry in a config file.
 * Read-only — never writes. Returns false on missing or malformed files.
 */
export async function isConfiguredForUninstall(
  config: ConfigFileSetup,
  fs: FileSystemService,
): Promise<boolean> {
  return (
    (await getConfigUninstallCheckStatus(config, fs)).status === "configured"
  );
}

// A lossy read may establish absence, never supply content to an editor.
export async function absentForRemoval(
  fs: FileSystemService,
  check: ConfigFileSetup | ManagedBlockSetup | FileSetupCheck,
): Promise<boolean> {
  try {
    const path =
      "kind" in check
        ? check.path
        : check.method === "managed-block"
          ? check.targetPath
          : check.configPath;
    const text = await fs.readFile(path);
    if ("kind" in check)
      return check.evaluateContent(text) === "not_configured";
    if (check.method === "managed-block") {
      // UTF-16 adds NULs between ASCII marker bytes and its BOM decodes
      // as replacement characters. Strip these only for the absence check.
      const probe = text.replaceAll("\0", "").replace(/^\uFFFD+/, "");
      return !hasManagedBlock(probe, check.marker);
    }
    return inspectRemovalContent(check, text, fs).status === "not_configured";
  } catch {
    return false;
  }
}

/**
 * Inspect config file uninstallability without writing.
 * Preserves read/parse failures so callers can surface them to users.
 */
export async function getConfigUninstallCheckStatus(
  config: ConfigFileSetup,
  fs: FileSystemService,
  retryCommand?: string,
): Promise<ConfigUninstallCheckResult> {
  try {
    const content = await fs.readFile(config.configPath, "strict");
    return inspectRemovalContent(config, content, fs);
  } catch (err) {
    if (err instanceof InvalidUtf8Error && (await absentForRemoval(fs, config)))
      return { status: "not_configured" };
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return { status: "not_configured" };
    }
    return {
      status: "failed",
      invalidUtf8: err instanceof InvalidUtf8Error,
      message:
        err instanceof InvalidUtf8Error
          ? removalEncodingMessage(err.path, fs, retryCommand)
          : `Cannot read ${config.configPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function inspectRemovalContent(
  config: ConfigFileSetup,
  content: string,
  fs: FileSystemService,
): ConfigUninstallCheckResult {
  const parsedConfig = parseConfigObjectForFormat(content, config.format);
  if ("error" in parsedConfig) {
    return {
      status: "failed",
      message: configParseFailure(
        config.configPath,
        parsedConfig.error,
        fs,
        "uninstall",
      ),
    };
  }

  const servers = parsedConfig.value[config.serversKey];
  if (servers === undefined || servers === null) {
    return { status: "not_configured" };
  }
  if (
    typeof servers !== "object" ||
    servers === null ||
    Array.isArray(servers)
  ) {
    return {
      status: "failed",
      message: configParseFailure(
        config.configPath,
        `has a "${config.serversKey}" entry that is not a ${getConfigObjectFormatName(config.format)} object`,
        fs,
        "uninstall",
      ),
    };
  }

  const hasEntry =
    getMatchingServerKeys(servers as Record<string, unknown>, config.serverName)
      .length > 0;
  return { status: hasEntry ? "configured" : "not_configured" };
}

/**
 * Check whether a setup is fully configured without mutating user state.
 * Composite setups are configured only when every child step is configured.
 */
export async function isSetupAlreadyConfigured(
  config: SetupConfig,
  fs: FileSystemService,
  execService: ExecService,
  trace?: { agentId: string; phase: string },
): Promise<boolean> {
  return (
    (await getSetupCheckStatus(config, fs, execService, trace)) === "configured"
  );
}

/**
 * Inspect a complete setup without collapsing probe failures or disabled entries.
 * Composite precedence preserves the most actionable child state.
 */
export async function getSetupCheckStatus(
  config: SetupConfig,
  fs: FileSystemService,
  execService: ExecService,
  trace?: { agentId: string; phase: string },
  onProblem?: ReportProblem,
  selection?: ServerSelection,
): Promise<SetupCheckStatus> {
  if (config.method === "config-file") {
    return dispatchSetupCheck(
      configFileCheck(config),
      fs,
      execService,
      trace,
      onProblem,
      selection,
    );
  }
  if (config.method === "cli") {
    return config.check
      ? dispatchSetupCheck(
          config.check,
          fs,
          execService,
          trace,
          onProblem,
          selection,
        )
      : "not_configured";
  }

  if (config.method === "skill") {
    return (await isSkillAlreadyConfigured(config, fs))
      ? "configured"
      : "not_configured";
  }

  if (config.method === "managed-block") {
    return (await isManagedBlockAlreadyConfigured(config, fs))
      ? "configured"
      : "not_configured";
  }

  const statuses: SetupCheckStatus[] = [];
  for (const step of config.steps) {
    statuses.push(
      await getSetupCheckStatus(
        step,
        fs,
        execService,
        trace,
        onProblem,
        selection,
      ),
    );
  }
  return combineSetupStatuses(statuses);
}

/** Combine steps only after selecting the transport used by the file. */
export function combineSetupStatuses(
  statuses: SetupCheckStatus[],
): SetupCheckStatus {
  if (statuses.some((status) => status === "probe_failed")) {
    return "probe_failed";
  }
  if (statuses.some((status) => status === "disabled")) {
    return "disabled";
  }
  if (statuses.some((status) => status === "non_canonical")) {
    return "non_canonical";
  }
  return statuses.every((status) => status === "configured")
    ? "configured"
    : "not_configured";
}

async function isSkillAlreadyConfigured(
  setup: SkillSetup,
  fs: FileSystemService,
): Promise<boolean> {
  try {
    const files = await readSkillSourceFiles(setup, fs);
    for (const file of files) {
      const target = await fs.readFile(
        fs.joinPath(
          fs.getDirname(setup.targetPath),
          ...file.relativePath.split("/"),
        ),
      );
      const current =
        file.relativePath === "SKILL.md" &&
        setup.skillName === GITHITS_MCP_SKILL_NAME
          ? isManagedSkillCurrent(target, file.content)
          : target === file.content;
      if (!current) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function isManagedBlockAlreadyConfigured(
  setup: ManagedBlockSetup,
  fs: FileSystemService,
): Promise<boolean> {
  try {
    const content = await fs.readFile(setup.targetPath, "strict");
    return (
      mergeManagedBlock(
        content,
        setup.marker,
        setup.blockContent,
        setup.fileHeader,
      ).status === "already_configured"
    );
  } catch {
    return false;
  }
}

/**
 * Check if a CLI agent is already configured by running a read-only check command.
 * Checks pattern against combined stdout+stderr regardless of exit code.
 * Returns false on ENOENT or when pattern does not match.
 */
export async function isCliAlreadyConfigured(
  check: CliCheckCommand,
  execService: ExecService,
  trace?: { agentId: string; phase: string },
): Promise<boolean> {
  return (
    (await getCliCheckStatus(check, execService, undefined, trace)) ===
    "configured"
  );
}

/**
 * Check CLI configuration status without collapsing disabled entries or probe
 * failures into a definitive "not configured" result.
 */
export async function getCliCheckStatus(
  check: CliCheckCommand,
  execService: ExecService,
  fs?: FileSystemService,
  trace?: { agentId: string; phase: string },
): Promise<CliCheckStatus> {
  const startedAt = Date.now();
  if (trace) {
    traceProbeStart({
      agentId: trace.agentId,
      phase: trace.phase,
      command: check.command,
      args: check.args,
    });
  }
  let isolatedCwd: string | undefined;
  try {
    if (check.useIsolatedCwd) {
      if (!fs) {
        return "probe_failed";
      }
      isolatedCwd = await fs.createTempDir("githits-init-probe-");
    }
    const result = await execService.exec(check.command, check.args, {
      timeoutMs: check.timeoutMs ?? 5_000,
      ...(check.env && { env: check.env }),
      ...(isolatedCwd !== undefined && { cwd: isolatedCwd }),
    });
    if (trace) {
      traceProbeEnd({
        agentId: trace.agentId,
        phase: trace.phase,
        startedAt,
        status: "end",
        exitCode: result.exitCode,
      });
    }
    if (check.evaluateResult) {
      return check.evaluateResult(result);
    }
    const combined = `${result.stdout} ${result.stderr}`;
    if (check.notConfiguredPattern?.test(combined)) {
      return "not_configured";
    }
    if (check.requireExitCodeZero && result.exitCode !== 0) {
      return "probe_failed";
    }
    if (check.configuredPattern) {
      return check.configuredPattern.test(combined)
        ? "configured"
        : "not_configured";
    }
    if (check.notConfiguredPattern) {
      return "configured";
    }
    return "not_configured";
  } catch (err) {
    if (trace) {
      traceProbeEnd({
        agentId: trace.agentId,
        phase: trace.phase,
        startedAt,
        status:
          err instanceof Error && err.name === "ExecTimeoutError"
            ? "timeout"
            : "error",
      });
    }
    return "probe_failed";
  } finally {
    if (isolatedCwd && fs) {
      try {
        await fs.deleteDirIfEmpty(isolatedCwd);
      } catch {
        // A timed-out Windows wrapper may leave a child holding the directory.
        // Cleanup is best-effort and must never change the probe outcome.
      }
    }
  }
}

/** Dispatch a discriminated setup check without exposing file details. */
export async function dispatchSetupCheck(
  check: SetupCheck,
  fileSystem: FileSystemService,
  execService: ExecService,
  trace?: { agentId: string; phase: string },
  onProblem?: ReportProblem,
  selection?: ServerSelection,
): Promise<SetupCheckStatus> {
  if (check.kind === "command") {
    const status = await getCliCheckStatus(
      check,
      execService,
      fileSystem,
      trace,
    );
    if (status === "probe_failed")
      onProblem?.({ kind: "command", command: check.command });
    return status;
  }

  const startedAt = Date.now();
  if (trace) {
    traceProbeStart({
      agentId: trace.agentId,
      phase: trace.phase,
      path: check.path,
    });
  }

  let content: string;
  try {
    content = await fileSystem.readFile(check.path, "strict");
  } catch (error) {
    const status = await fileReadStatus(
      error,
      check.path,
      fileSystem,
      onProblem,
    );
    if (trace) {
      traceProbeEnd({
        agentId: trace.agentId,
        phase: trace.phase,
        startedAt,
        status: status === "not_configured" ? "end" : "error",
        result: status,
      });
    }
    return status;
  }

  try {
    let detail: string | undefined;
    const status = check.evaluateContent(
      content,
      (reason) => {
        detail = reason;
      },
      selection,
    );
    if (status === "probe_failed")
      onProblem?.({ kind: "file", path: check.path, detail });
    if (trace) {
      traceProbeEnd({
        agentId: trace.agentId,
        phase: trace.phase,
        startedAt,
        status: "end",
        result: status,
      });
    }
    return status;
  } catch {
    onProblem?.({ kind: "file", path: check.path });
    const status = "probe_failed";
    if (trace) {
      traceProbeEnd({
        agentId: trace.agentId,
        phase: trace.phase,
        startedAt,
        status: "error",
        result: status,
      });
    }
    return status;
  }
}

// A missing target is absent for removal, but setup must stop before auth or CLI cleanup.
async function fileReadStatus(
  error: unknown,
  path: string,
  fs: FileSystemService,
  onProblem?: ReportProblem,
): Promise<SetupCheckStatus> {
  if (error instanceof InvalidUtf8Error) {
    onProblem?.({ path: error.path, kind: "encoding" });
    return "probe_failed";
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  ) {
    if (onProblem) {
      try {
        const missing = await fs.danglingLink(path);
        if (missing) onProblem({ path, kind: "link", missing });
      } catch {
        onProblem({ kind: "file", path });
        return "probe_failed";
      }
    }
    return "not_configured";
  }
  onProblem?.({ kind: "file", path });
  return "probe_failed";
}

/** Patterns in CLI output that indicate the server was already configured */
const ALREADY_EXISTS_PATTERNS = [
  /already exists/i,
  /already configured/i,
  /already added/i,
  /extension\s+"githits"\s+is\s+already\s+installed/i,
];

/** Patterns in CLI output that indicate GitHits was already absent */
const ALREADY_ABSENT_PATTERNS = [
  /no matching package found for npm:pi-mcp-adapter\b/i,
  /(?:plugin|extension|server|mcp server)\s+["']?githits["']?\s+(?:was\s+)?not\s+found/i,
  /["']?githits["']?\s+(?:plugin|extension|server)?\s*(?:does\s+not\s+exist|is\s+not\s+installed|not\s+installed)/i,
  /(?:package\s+)?["']?pi-mcp-adapter["']?\s+(?:(?:is\s+)?not\s+installed|not\s+found)/i,
  /unknown\s+(?:plugin|extension|server)\s+["']?githits["']?/i,
  /marketplace\s+["']?githits-plugins["']?\s+(?:was\s+)?not\s+found/i,
];

/** Check if CLI output indicates the server is already configured */
function isAlreadyConfiguredOutput(output: string): boolean {
  return ALREADY_EXISTS_PATTERNS.some((pattern) => pattern.test(output));
}

/** Check if CLI output indicates GitHits is already absent */
function isAlreadyAbsentOutput(output: string): boolean {
  return ALREADY_ABSENT_PATTERNS.some((pattern) => pattern.test(output));
}

/**
 * Execute a single CLI command step.
 * Returns a result object — does not throw on failure.
 */
async function getCliPreconditionStatus(
  cmd: CliCommand,
  fileSystem: FileSystemService,
  execService: ExecService,
): Promise<SetupCheckStatus> {
  if (!cmd.precondition) return "configured";
  return dispatchSetupCheck(cmd.precondition, fileSystem, execService);
}

function commandFailure(cmd: CliCommand, result: ExecResult): string {
  const detail = result.stderr.trim() || result.stdout.trim();
  return `\`${formatCliCommand(cmd)}\` failed (exit code ${result.exitCode})${detail ? `: ${detail}` : ""}`;
}

async function executeCliCommand(
  cmd: CliCommand,
  fileSystem: FileSystemService,
  execService: ExecService,
): Promise<SetupResult> {
  const preconditionStatus = await getCliPreconditionStatus(
    cmd,
    fileSystem,
    execService,
  );
  if (preconditionStatus === "not_configured") {
    return {
      status: "already_configured",
      message: "Command skipped because its precondition is not configured",
    };
  }
  if (preconditionStatus !== "configured") {
    return {
      status: "failed",
      message: "Command skipped because its precondition check failed",
    };
  }

  try {
    const result = await execService.exec(cmd.command, cmd.args);
    const combined = `${result.stdout} ${result.stderr}`;

    if (cmd.allowAlreadyAbsent && isAlreadyAbsentOutput(combined)) {
      return {
        status: "already_configured",
        message: `Previous GitHits configuration already absent via ${cmd.command}`,
      };
    }

    // Check for "already exists" in output regardless of exit code
    if (isAlreadyConfiguredOutput(combined)) {
      return {
        status: "already_configured",
        message: `GitHits already configured via ${cmd.command}`,
      };
    }

    if (result.exitCode === 0) {
      return { status: "success", message: "Configured successfully" };
    }
    return { status: "failed", message: commandFailure(cmd, result) };
  } catch (err) {
    // ENOENT means the CLI binary is not installed/on PATH
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return {
        status: "failed",
        message: `"${cmd.command}" not found on PATH. Install it or configure manually.`,
      };
    }
    return {
      status: "failed",
      message: `Failed to run command: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Execute a single CLI uninstall command step. */
async function executeCliUninstallCommand(
  cmd: CliCommand,
  fileSystem: FileSystemService,
  execService: ExecService,
): Promise<UninstallResult> {
  const preconditionStatus = await getCliPreconditionStatus(
    cmd,
    fileSystem,
    execService,
  );
  if (preconditionStatus === "not_configured") {
    return {
      status: "not_configured",
      message: "Command skipped because its precondition is not configured",
    };
  }
  if (preconditionStatus !== "configured") {
    return {
      status: "failed",
      message: "Command skipped because its precondition check failed",
    };
  }

  try {
    const result = await execService.exec(cmd.command, cmd.args);
    const combined = `${result.stdout} ${result.stderr}`;

    // Codex remove prints this on stdout and succeeds even for a missing server.
    const codexAbsent =
      cmd.command === "codex" &&
      cmd.args.join(" ") === "mcp remove githits" &&
      result.exitCode === 0 &&
      result.stdout.trim() === "No MCP server named 'githits' found.";
    if (codexAbsent || isAlreadyAbsentOutput(combined)) {
      return {
        status: "not_configured",
        message: `GitHits not configured via ${cmd.command}`,
      };
    }

    if (result.exitCode === 0) {
      return { status: "removed", message: "Removed successfully" };
    }

    return { status: "failed", message: commandFailure(cmd, result) };
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return {
        status: "failed",
        message: `"${cmd.command}" not found on PATH. Install it or remove GitHits manually.`,
      };
    }
    return {
      status: "failed",
      message: `Failed to run command: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export interface HostedAlias {
  key: string;
  shape: "http" | "httpUrl";
}

type CommandEntry =
  | HostedAlias
  | { keys: string[] }
  | { nonExact: string }
  | { syntax: string }
  | { issue: string }
  | "missing"
  | "canonical"
  | "other"
  | "unreadable";

/** The host addresses exact keys. Only replace a single, unmodified hosted entry. */
export function commandEntry(content: string, gemini: boolean): CommandEntry {
  const parsed = parseConfigObject(content);
  if (parsed.format === "invalid") return { syntax: parsed.error };
  if (!gemini && !content.trim()) return "unreadable";
  const servers = parsed.value.mcpServers;
  const keys = jsonServerNames(content, "mcpServers", "githits");
  if (keys.length > 1) return { keys };
  if (servers === undefined && !keys.length) return "missing";
  if (!isPlainObject(servers)) return "other";
  if (!keys.length)
    return getMatchingServerKeys(servers, "githits").length
      ? "other"
      : "missing";
  const [key] = keys;
  if (!key || !(key in servers)) return "other";
  if (key === "githits") return "canonical";
  if (deepEqual(servers[key], { type: "http", url: DEFAULT_MCP_URL }))
    return { key, shape: "http" };
  if (gemini && deepEqual(servers[key], { httpUrl: DEFAULT_MCP_URL }))
    return { key, shape: "httpUrl" };
  return { nonExact: key };
}

async function currentEntry(
  repair: NonNullable<CliSetup["repair"]>,
  fs: FileSystemService,
): Promise<CommandEntry> {
  try {
    return commandEntry(
      await fs.readFile(repair.path, "strict"),
      repair.gemini,
    );
  } catch (error) {
    let issue: string | undefined;
    const state = await fileReadStatus(error, repair.path, fs, (problem) => {
      if (problem.kind !== "command" && problem.kind !== "file")
        issue = fileProblemMessage(problem, fs, "check");
    });
    if (issue) return { issue };
    return state === "not_configured" ? "missing" : "unreadable";
  }
}

function repairFailure(
  repair: NonNullable<CliSetup["repair"]>,
  cmd: CliCommand,
  current: CommandEntry,
  fs: FileSystemService,
  changes: SetupChange[],
  result?: SetupResult,
): SetupResult {
  const { key } = repair.alias;
  const detail = result?.status === "failed" ? `${result.message}\n` : "";
  const failure: SetupResult = {
    status: "failed",
    changes,
    repairFailure: { removed: cmd.args[1] === "add" },
    unconfirmed: result?.status === "success" && cmd.args[1] === "add",
    message: detail,
  };
  if (current === "missing") {
    failure.message += result
      ? `The hosted \`${key}\` entry was removed, but setup did not finish. To restore it:`
      : `The hosted \`${key}\` entry is no longer listed, and setup did not finish. To restore it:`;
    failure.repairFailure = {
      removed: true,
      restore: `${cmd.command} mcp add --transport http --scope user ${key} ${DEFAULT_MCP_URL}`,
    };
  } else if (current === "unreadable") {
    failure.message += `Could not read \`${formatConfigPath(repair.path, fs)}\`. Make sure the file is readable, then run setup again:`;
  } else if (typeof current === "object" && "syntax" in current) {
    failure.message += `\`${formatConfigPath(repair.path, fs)}\` ${current.syntax}. Fix the file, then run setup again:`;
  } else if (typeof current === "object" && "issue" in current) {
    failure.message += `${current.issue}, then run setup again:`;
  } else if (typeof current === "object" && "keys" in current) {
    const names = current.keys.map((name) => `\`${name}\``).join(", ");
    const action =
      current.keys.length === 2
        ? "Remove the extra one"
        : "Keep only one GitHits entry";
    failure.message += `\`${formatConfigPath(repair.path, fs)}\` now lists more than one GitHits entry (${names}). ${action}, then run setup again:`;
  } else if (!result) {
    failure.message += `The \`${key}\` entry changed while setup was running, so it was left as it is. Run setup again:`;
  } else if (cmd.args[1] === "remove" && deepEqual(current, repair.alias)) {
    failure.message += `\`${key}\` is still listed after \`${cmd.command} mcp remove\`. Remove it in ${repair.name} MCP settings, then run setup again:`;
  } else {
    failure.message +=
      "Could not confirm a single `githits` entry. Check the MCP settings, then run setup again:";
  }
  return failure;
}

/**
 * Execute a CLI-based setup with one or more sequential commands.
 * Returns a result object — does not throw on failure.
 *
 * For multi-step setups (e.g., legacy cleanup followed by MCP add),
 * commands run sequentially and stop on first failure.
 * The overall result is "success" if any command actually ran (made a change),
 * and "already_configured" only when every command was already configured.
 */
export async function executeCliSetup(
  setup: CliSetup,
  fileSystem: FileSystemService,
  execService: ExecService,
): Promise<SetupResult> {
  let anyRan = false;
  // One change per command so multi-step replacement setups report each
  // command's individual outcome.
  const changes: SetupChange[] = [];

  const { repair } = setup;
  for (const cmd of setup.commands) {
    const step = repair && cmd.args[0] === "mcp" ? cmd.args[1] : undefined;
    if (repair && step === "remove") {
      const current = await currentEntry(repair, fileSystem);
      if (!deepEqual(current, repair.alias))
        return repairFailure(repair, cmd, current, fileSystem, changes);
    }
    const result = await executeCliCommand(cmd, fileSystem, execService);
    if (repair && step) {
      const current = await currentEntry(repair, fileSystem);
      const removing = step === "remove";
      if (
        result.status === "failed" ||
        current !== (removing ? "missing" : "canonical")
      ) {
        if (result.status === "success")
          changes.push({
            kind: "command",
            command: formatCliCommand(cmd),
            change: "ran",
          });
        return repairFailure(repair, cmd, current, fileSystem, changes, result);
      }
    }

    if (result.status === "failed") {
      // Keep the commands that already ran visible on failure.
      return { ...result, changes };
    }
    const wasAlreadyConfigured = result.status === "already_configured";
    if (!wasAlreadyConfigured) {
      anyRan = true;
    }
    changes.push({
      kind: "command",
      command: formatCliCommand(cmd),
      change: wasAlreadyConfigured ? "unchanged" : "ran",
    });
  }

  if (!anyRan) {
    return {
      status: "already_configured",
      message: `GitHits already configured via ${setup.commands[0]?.command}`,
      changes,
    };
  }

  return { status: "success", message: "Configured successfully", changes };
}

/** Execute a CLI-based uninstall with one or more sequential commands. */
export async function executeCliUninstall(
  uninstall: CliUninstall,
  fileSystem: FileSystemService,
  execService: ExecService,
): Promise<UninstallResult> {
  if (uninstall.commands.length === 0) {
    return {
      status: "failed",
      message: "No uninstall commands configured.",
    };
  }

  let anyRemoved = false;
  let anyNotConfigured = false;
  const warnings: string[] = [];
  const changes: UninstallChange[] = [];

  for (const cmd of uninstall.commands) {
    const result = await executeCliUninstallCommand(
      cmd,
      fileSystem,
      execService,
    );

    if (result.status === "failed") {
      if (anyRemoved) {
        warnings.push(result.message);
        continue;
      }
      return { ...result, changes };
    }
    changes.push({
      kind: "command",
      command: formatCliCommand(cmd),
      change: result.status === "removed" ? "ran" : "unchanged",
    });
    if (result.status === "removed") {
      anyRemoved = true;
    }
    if (result.status === "not_configured") {
      anyNotConfigured = true;
    }
  }

  if (anyRemoved) {
    return {
      status: "removed",
      message: "Removed successfully",
      warnings: warnings.length > 0 ? warnings : undefined,
      changes,
    };
  }
  if (anyNotConfigured) {
    return {
      status: "not_configured",
      message: `GitHits not configured via ${uninstall.commands[0]?.command}`,
      changes,
    };
  }
  return { status: "removed", message: "Removed successfully", changes };
}

/** Execute an uninstall made from ordered CLI/config-file cleanup steps. */
export async function executeCompositeUninstall(
  uninstall: CompositeUninstall,
  fs: FileSystemService,
  execService: ExecService,
): Promise<UninstallResult> {
  let anyRemoved = false;
  let anyNotConfigured = false;
  const warnings: string[] = [];
  const changes: UninstallChange[] = [];

  for (const { step, failureMode } of uninstall.steps) {
    const result = await executeUninstallStep(step, fs, execService);

    if (result.changes) {
      changes.push(...result.changes);
    }

    if (result.status === "removed") {
      anyRemoved = true;
      warnings.push(...(result.warnings ?? []));
      continue;
    }

    if (result.status === "not_configured") {
      anyNotConfigured = true;
      continue;
    }

    if (failureMode === "best-effort" && anyRemoved) {
      warnings.push(result.message);
      continue;
    }
    return { ...result, changes };
  }

  if (anyRemoved) {
    return {
      status: "removed",
      message: "Removed successfully",
      warnings: warnings.length > 0 ? warnings : undefined,
      changes,
    };
  }

  if (anyNotConfigured) {
    return {
      status: "not_configured",
      message: "GitHits not configured",
      changes,
    };
  }

  return {
    status: "not_configured",
    message: "GitHits not configured",
    changes,
  };
}

async function executeUninstallStep(
  step: UninstallStep,
  fs: FileSystemService,
  execService: ExecService,
): Promise<UninstallResult> {
  if (step.method === "cli") {
    return executeCliUninstall(step, fs, execService);
  }
  if (step.method === "config-file") {
    return executeConfigFileUninstall(step, fs);
  }
  if (step.method === "skill") {
    return executeSkillUninstall(step, fs);
  }
  return executeManagedBlockUninstall(step, fs);
}

/** Keep the probe result separate from the recovery text for each command. */
export type FileProblem =
  | { path: string; kind: "duplicates"; keys: string[] }
  | { path: string; kind: "alias"; key: string }
  | { path: string; kind: "encoding" }
  | { path: string; kind: "link"; missing: { link: string; target: string } };

export function fileProblemMessage(
  problem: FileProblem,
  fs: FileSystemService,
  action: "check" | "configure" = "configure",
  unchanged = "Nothing was changed.",
): string {
  const { path } = problem;
  const config = formatConfigPath(path, fs);
  const detail = action === "configure" ? `${unchanged} ` : "";
  if (problem.kind === "alias")
    return `\`${config}\` already contains an entry named \`${problem.key}\`. ${detail}Rename \`${problem.key}\` to \`githits\` or remove it`;
  if (problem.kind === "duplicates") {
    const [first, second] = problem.keys;
    if (problem.keys.length > 2)
      return `\`${config}\` lists multiple GitHits entries (${problem.keys.map((key) => `\`${key}\``).join(", ")}). ${detail}Keep only one GitHits entry`;
    const conflict =
      first === second
        ? `lists \`${first}\` twice`
        : `contains both \`${first}\` and \`${second}\``;
    return `\`${config}\` ${conflict}. ${detail}Remove one GitHits entry`;
  }
  if (problem.kind === "encoding")
    return `\`${config}\` is not valid UTF-8 text. ${detail}Save it as UTF-8`;
  const { missing } = problem;
  const target = formatConfigPath(missing.target, fs);
  const link = formatConfigPath(missing.link, fs);
  const context =
    path === missing.link ? "" : `Cannot ${action} \`${config}\`. `;
  const restore =
    path === missing.link ? `\`${target}\`` : `the \`${target}\` folder`;
  return `${context}The link \`${link}\` points to \`${target}\`, which is missing. ${detail}Restore ${restore} or remove the link`;
}

function encodingMessage(
  path: string,
  fs: FileSystemService,
  unchanged?: string,
): string {
  return fileProblemMessage(
    { path, kind: "encoding" },
    fs,
    "configure",
    unchanged,
  );
}

function removalEncodingMessage(
  path: string,
  fs: FileSystemService,
  projectRetry?: string,
): string {
  // Project summaries already prefix each failure with its path.
  if (projectRetry)
    return `This file is not valid UTF-8 text. It was left unchanged. Save it as UTF-8, then run \`${projectRetry}\` again.`;
  return encodingMessage(path, fs);
}

export async function linkProblem(
  path: string,
  fs: FileSystemService,
  unchanged = "Nothing was changed.",
): Promise<string | undefined> {
  const missing = await fs.danglingLink(path);
  if (missing)
    return fileProblemMessage(
      { path, kind: "link", missing },
      fs,
      "configure",
      unchanged,
    );
}

/** Preserve linked agent config/instruction documents; credential writes are separate. */
async function writeAgentFile(
  path: string,
  content: string,
  fs: FileSystemService,
): Promise<void> {
  let target = path;
  try {
    target = await fs.realpath(path);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
  }
  await fs.atomicWriteFile(target, content);
}

/**
 * Execute a config-file-based setup (read/merge/atomic-write).
 * Returns a result object — does not throw on failure.
 */
export async function executeConfigFileSetup(
  setup: ConfigFileSetup,
  fs: FileSystemService,
  selection?: ServerSelection,
): Promise<SetupResult> {
  try {
    // Read existing content or start fresh
    let existingContent = "";
    let fileExisted = true;
    try {
      existingContent = await fs.readFile(setup.configPath, "strict");
    } catch (err) {
      if (err instanceof InvalidUtf8Error)
        return {
          status: "failed",
          message: encodingMessage(err.path, fs),
          retrySetup: true,
        };
      // ENOENT is expected for new files
      if (
        !(err instanceof Error) ||
        !("code" in err) ||
        err.code !== "ENOENT"
      ) {
        return {
          status: "failed",
          message: `Cannot read ${setup.configPath}: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      const problem = await linkProblem(setup.configPath, fs);
      if (problem)
        return { status: "failed", retrySetup: true, message: problem };
      await fs.ensureDir(fs.getDirname(setup.configPath));
      fileExisted = false;
    }

    // Merge config
    const result = mergeServerConfig(
      existingContent,
      setup.serversKey,
      setup.serverName,
      setup.serverConfig,
      setup.format,
      selection?.preserve,
    );
    if (result.status === "duplicates") {
      const problem: FileProblem = {
        kind: "duplicates",
        path: setup.configPath,
        keys: result.keys,
      };
      selection?.onDuplicates(problem);
      return {
        status: "failed",
        message: fileProblemMessage(problem, fs),
        retrySetup: true,
        changes: [],
      };
    }

    if (result.status === "already_configured") {
      return {
        status: "already_configured",
        message: `GitHits already configured in ${setup.configPath}`,
        changes: [
          { kind: "config-file", path: setup.configPath, change: "unchanged" },
        ],
      };
    }

    if (result.status === "parse_error") {
      return {
        status: "failed",
        message: configParseFailure(
          setup.configPath,
          result.error,
          fs,
          "setup",
        ),
      };
    }

    // Atomic write — result.status is "added" or "updated" here. A pre-existing
    // (even if empty) file counts as "updated"; only a missing file is "created".
    await writeAgentFile(setup.configPath, result.content, fs);

    return {
      status: "success",
      message: "Configured successfully",
      changes: [
        {
          kind: "config-file",
          path: setup.configPath,
          change: fileExisted ? "updated" : "created",
          ...(fileExisted &&
            setup.replacedKey && { replacedKey: setup.replacedKey }),
        },
      ],
    };
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "EACCES") {
      return {
        status: "failed",
        message: `Permission denied writing to ${setup.configPath}. Check file permissions.`,
      };
    }
    return {
      status: "failed",
      message: `Failed to configure: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Install packaged guidance, adding managed metadata only to the MCP skill. */
export async function executeSkillSetup(
  setup: SkillSetup,
  fs: FileSystemService,
): Promise<SetupResult> {
  const changes: SetupChange[] = [];
  try {
    const files = await readSkillSourceFiles(setup, fs);
    const pending: { path: string; content: string; existed: boolean }[] = [];
    for (const file of files) {
      const path = fs.joinPath(
        fs.getDirname(setup.targetPath),
        ...file.relativePath.split("/"),
      );
      const managed =
        file.relativePath === "SKILL.md" &&
        setup.skillName === GITHITS_MCP_SKILL_NAME;
      let existed = true;
      let current = false;
      try {
        const existing = await fs.readFile(path);
        current = managed
          ? isManagedSkillCurrent(existing, file.content)
          : existing === file.content;
      } catch (err) {
        if (
          !(err instanceof Error) ||
          !("code" in err) ||
          err.code !== "ENOENT"
        ) {
          throw err;
        }
        const problem = await linkProblem(
          path,
          fs,
          "This file was left unchanged.",
        );
        if (problem)
          return { status: "failed", retrySetup: true, message: problem };
        existed = false;
      }
      if (!current) {
        pending.push({
          path,
          existed,
          content: managed
            ? renderManagedSkillContent(file.content, version)
            : file.content,
        });
      }
    }
    if (pending.length === 0) {
      return {
        status: "already_configured",
        message: `${setup.skillName} skill already installed`,
        changes: [
          { kind: "skill", path: setup.targetPath, change: "unchanged" },
        ],
      };
    }
    for (const file of pending) {
      await fs.ensureDir(fs.getDirname(file.path));
      await writeAgentFile(file.path, file.content, fs);
      if (!changes.length)
        changes.push({
          kind: "skill",
          path: file.path,
          change: file.existed ? "updated" : "created",
        });
    }
    return {
      status: "success",
      message: "Skill installed successfully",
      changes,
    };
  } catch (err) {
    return {
      status: "failed",
      ...(changes.length ? { changes } : {}),
      message: `Failed to install ${setup.skillName} skill: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Execute a managed instruction-block install. */
export async function executeManagedBlockSetup(
  setup: ManagedBlockSetup,
  fs: FileSystemService,
): Promise<SetupResult> {
  try {
    let existingContent = "";
    let fileExisted = true;
    try {
      existingContent = await fs.readFile(setup.targetPath, "strict");
    } catch (err) {
      if (err instanceof InvalidUtf8Error)
        return {
          status: "failed",
          retrySetup: true,
          message: encodingMessage(
            err.path,
            fs,
            "This file was left unchanged.",
          ),
        };
      if (
        !(err instanceof Error) ||
        !("code" in err) ||
        err.code !== "ENOENT"
      ) {
        return {
          status: "failed",
          message: `Cannot read ${setup.targetPath}: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      const problem = await linkProblem(
        setup.targetPath,
        fs,
        "This file was left unchanged.",
      );
      if (problem)
        return { status: "failed", retrySetup: true, message: problem };
      await fs.ensureDir(fs.getDirname(setup.targetPath));
      fileExisted = false;
    }

    const result = mergeManagedBlock(
      existingContent,
      setup.marker,
      setup.blockContent,
      setup.fileHeader,
    );
    if (result.status === "already_configured") {
      return {
        status: "already_configured",
        message: `GitHits guidance already configured in ${setup.targetPath}`,
        changes: [
          {
            kind: "managed-block",
            path: setup.targetPath,
            change: "unchanged",
          },
        ],
      };
    }

    await writeAgentFile(setup.targetPath, result.content, fs);
    return {
      status: "success",
      message: "Guidance configured successfully",
      changes: [
        {
          kind: "managed-block",
          path: setup.targetPath,
          change: fileExisted ? "updated" : "created",
        },
      ],
    };
  } catch (err) {
    return {
      status: "failed",
      message: `Failed to configure guidance: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Execute a composite setup by skipping already configured child steps and
 * applying missing steps in order. Stops on the first failure.
 */
export async function executeCompositeSetup(
  setup: CompositeSetup,
  fs: FileSystemService,
  execService: ExecService,
  selection?: ServerSelection,
): Promise<SetupResult> {
  let changedAny = false;
  const changes: SetupChange[] = [];

  for (const step of setup.steps) {
    let problem: FailedCheck | FileProblem | undefined;
    const status = await getSetupCheckStatus(
      step,
      fs,
      execService,
      undefined,
      (value) => {
        problem ??= value;
      },
      selection && {
        ...selection,
        onDuplicates: (issue) => {
          problem = issue;
          selection.onDuplicates(issue);
        },
      },
    );
    if (problem && problem.kind !== "file" && problem.kind !== "command") {
      return {
        status: "failed",
        message: fileProblemMessage(
          problem,
          fs,
          "configure",
          changedAny ? "The MCP configuration was left unchanged." : undefined,
        ),
        retrySetup: true,
        changes,
      };
    }
    if (status === "probe_failed" || status === "disabled") {
      return {
        status: "failed",
        message:
          status === "disabled"
            ? "The GitHits entry is disabled."
            : "Could not check the settings.",
        failedCheck: problem,
        changes,
      };
    }
    if (status === "configured") {
      // Skipped steps still contribute an "unchanged" row so a partially
      // configured composite (e.g. Pi) shows all of its sub-steps.
      changes.push(...describeConfigAsUnchanged(step));
      continue;
    }

    const result =
      step.method === "cli"
        ? await executeCliSetup(step, fs, execService)
        : step.method === "config-file"
          ? await executeConfigFileSetup(step, fs, selection)
          : step.method === "skill"
            ? await executeSkillSetup(step, fs)
            : await executeManagedBlockSetup(step, fs);

    if (result.changes) {
      changes.push(...result.changes);
    }
    if (
      result.status === "success" &&
      (!result.changes ||
        result.changes.some((change) => change.change !== "unchanged"))
    ) {
      changedAny = true;
    }
    if (result.status === "failed") {
      // Keep prior steps (and any partial changes from the failing step)
      // visible on failure.
      return { ...result, changes };
    }
  }

  if (!changedAny) {
    return {
      status: "already_configured",
      message: "GitHits already configured",
      changes,
    };
  }

  return { status: "success", message: "Configured successfully", changes };
}

/** Execute a config-file-based uninstall (read/remove/atomic-write). */
export async function executeConfigFileUninstall(
  setup: ConfigFileSetup,
  fs: FileSystemService,
  retryCommand?: string,
): Promise<UninstallResult> {
  try {
    let existingContent = "";
    try {
      existingContent = await fs.readFile(setup.configPath, "strict");
    } catch (err) {
      if (
        (err instanceof Error && "code" in err && err.code === "ENOENT") ||
        (err instanceof InvalidUtf8Error && (await absentForRemoval(fs, setup)))
      ) {
        return {
          status: "not_configured",
          message: `GitHits not configured in ${setup.configPath}`,
          changes: [
            {
              kind: "config-file",
              path: setup.configPath,
              change: "unchanged",
            },
          ],
        };
      }
      if (err instanceof InvalidUtf8Error)
        return {
          status: "failed",
          invalidUtf8: true,
          message: removalEncodingMessage(err.path, fs, retryCommand),
        };
      return {
        status: "failed",
        message: `Cannot read ${setup.configPath}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const result = removeServerConfig(
      existingContent,
      setup.serversKey,
      setup.serverName,
      setup.format,
    );

    if (result.status === "not_configured") {
      return {
        status: "not_configured",
        message: `GitHits not configured in ${setup.configPath}`,
        changes: [
          { kind: "config-file", path: setup.configPath, change: "unchanged" },
        ],
      };
    }

    if (result.status === "parse_error") {
      return {
        status: "failed",
        message: configParseFailure(
          setup.configPath,
          result.error,
          fs,
          "uninstall",
        ),
      };
    }

    // The file is rewritten with the GitHits entry stripped — the file itself
    // is updated, not deleted.
    await writeAgentFile(setup.configPath, result.content, fs);

    return {
      status: "removed",
      message: "Removed successfully",
      changes: [
        { kind: "config-file", path: setup.configPath, change: "updated" },
      ],
    };
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "EACCES") {
      return {
        status: "failed",
        message: `Permission denied writing to ${setup.configPath}. Check file permissions.`,
      };
    }
    return {
      status: "failed",
      message: `Failed to uninstall: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Remove catalog-owned skill files while preserving unrelated files. */
export async function executeSkillUninstall(
  setup: SkillSetup,
  fs: FileSystemService,
): Promise<UninstallResult> {
  const removed: UninstallChange[] = [];
  let failedPath = setup.targetPath;
  try {
    const root = fs.getDirname(setup.targetPath);
    const paths = await removableSkillFiles(setup, fs);
    for (const path of paths) {
      failedPath = path;
      await fs.deleteFile(path);
      removed.push({ kind: "skill", path, change: "removed" });
      const parent = fs.getDirname(path);
      if (
        path !== root &&
        parent !== root &&
        !(await fs.isSymbolicLink(parent))
      )
        await fs.deleteDirIfEmpty(parent);
    }
    if (!removed.length) {
      return {
        status: "not_configured",
        message: `${setup.skillName} skill not installed`,
        changes: [
          { kind: "skill", path: setup.targetPath, change: "unchanged" },
        ],
      };
    }
    if (!paths.includes(root)) await fs.deleteDirIfEmpty(root);
    return {
      status: "removed",
      message: "Skill removed successfully",
      changes: [
        {
          kind: "skill",
          path: paths.includes(setup.targetPath) ? setup.targetPath : paths[0]!,
          change: "removed",
        },
      ],
    };
  } catch (err) {
    return {
      status: "failed",
      failedPath:
        err instanceof Error && "path" in err && typeof err.path === "string"
          ? err.path
          : failedPath,
      ...(removed.length ? { changes: removed } : {}),
      message: `Failed to remove ${setup.skillName} skill: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Remove a GitHits-managed instruction block. */
export async function executeManagedBlockUninstall(
  setup: ManagedBlockSetup,
  fs: FileSystemService,
): Promise<UninstallResult> {
  try {
    let existingContent = "";
    try {
      existingContent = await fs.readFile(setup.targetPath, "strict");
    } catch (err) {
      if (
        (err instanceof Error && "code" in err && err.code === "ENOENT") ||
        (err instanceof InvalidUtf8Error && (await absentForRemoval(fs, setup)))
      ) {
        return {
          status: "not_configured",
          message: `GitHits guidance not configured in ${setup.targetPath}`,
          changes: [
            {
              kind: "managed-block",
              path: setup.targetPath,
              change: "unchanged",
            },
          ],
        };
      }
      if (err instanceof InvalidUtf8Error)
        return {
          status: "failed",
          invalidUtf8: true,
          message:
            encodingMessage(err.path, fs, "This file was left unchanged.") +
            ".",
        };
      return {
        status: "failed",
        message: `Cannot read ${setup.targetPath}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const result = removeManagedBlock(
      existingContent,
      setup.marker,
      setup.fileHeader,
    );
    if (result.status === "not_configured") {
      return {
        status: "not_configured",
        message: `GitHits guidance not configured in ${setup.targetPath}`,
        changes: [
          {
            kind: "managed-block",
            path: setup.targetPath,
            change: "unchanged",
          },
        ],
      };
    }

    if (
      result.content.trim().length === 0 &&
      !(await fs.isSymbolicLink(setup.targetPath)) &&
      !(await hasInstructionLink(setup.targetPath, fs))
    ) {
      await fs.deleteFile(setup.targetPath);
    } else {
      await writeAgentFile(setup.targetPath, result.content, fs);
    }
    return {
      status: "removed",
      message: "Guidance removed successfully",
      changes: [
        {
          kind: "managed-block",
          path: setup.targetPath,
          change: "removed",
        },
      ],
    };
  } catch (err) {
    return {
      status: "failed",
      message: `Failed to remove guidance: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

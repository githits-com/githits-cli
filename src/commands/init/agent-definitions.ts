import { posix, win32 } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { DEFAULT_MCP_URL } from "@githits/core-internal";
import catalog from "../../../crates/githits/data/init-hosts.json";
import type { ExecResult, ExecService } from "../../services/exec-service.js";
import type { FileSystemService } from "../../services/filesystem-service.js";
import { findClaudeGitHitsPlugin } from "./claude-plugin.js";
import {
  parseClaudeUserMcpState,
  resolveClaudeUserConfigPath,
} from "./claude-user-config.js";
import { checkCodexGitHitsPlugin } from "./codex-plugin.js";
import {
  getAppDataPath,
  getClinePath,
  getCodexHome,
  getGeminiHome,
  getVSCodeHome,
  getXdgAgentHome,
  getZedHome,
} from "./config-homes.js";
import { traceInit, traceProbeEnd, traceProbeStart } from "./init-trace.js";
import { supportsNativePiMcp } from "./pi-native.js";
import { formatPiExecutable } from "./setup-format.js";
import {
  combineSetupStatuses,
  commandEntry,
  configFileCheck,
  type FailedCheck,
  type FileProblem,
  type FileSetupCheck,
  getConfigUninstallCheckStatus,
  getSetupCheckStatus,
  type HostedAlias,
  type SetupCheck,
  type SetupCheckStatus,
} from "./setup-handlers.js";

/** A single CLI command step (command + arguments). */
export interface CliCommand {
  /** Command to execute (e.g., "claude") */
  command: string;
  /** Command arguments */
  args: string[];
  /** Optional read-only state check evaluated immediately before execution. */
  precondition?: SetupCheck;
  /** Treat a recognized already-absent result as success during replacement. */
  allowAlreadyAbsent?: boolean;
}

export type NonEmptyCliCommands = [CliCommand, ...CliCommand[]];

/**
 * Setup configuration for agents that use CLI commands.
 * Supports multi-step installs (e.g., legacy cleanup followed by MCP add).
 */
export interface CliSetup {
  repair?: { path: string; name: string; gemini: boolean; alias: HostedAlias };
  /** Config location for recovery when the host CLI owns the probe. */
  configPath?: string;
  method: "cli";
  /** One or more commands to execute sequentially */
  commands: CliCommand[];
  /** Optional read-only check for existing configuration. */
  check?: SetupCheck;
}

/**
 * Uninstall configuration for agents that remove GitHits via CLI commands.
 */
export interface CliUninstall {
  method: "cli";
  /** One or more commands to execute sequentially */
  commands: NonEmptyCliCommands;
}

export type ConfigFileFormat = "json" | "yaml" | "toml";

export type InitSetupScope = "user" | "project";
export type InitSetupProfile = "remote" | "local";
export type InitSetupMode = InitSetupProfile | "preserve";

/**
 * Setup configuration for agents that need config file editing.
 */
export interface ConfigFileSetup {
  replacedKey?: string;
  method: "config-file";
  /** Absolute path to the config file */
  configPath: string;
  conflictingPath?: string;
  /** Config file format. Omitted means JSON/JSONC for backward compatibility. */
  format?: ConfigFileFormat;
  /** Key in the config where MCP servers live (e.g., "mcpServers") */
  serversKey: string;
  /** Server name to add */
  serverName: string;
  /** Server config value to add */
  serverConfig: Record<string, unknown>;
}

/** Setup for copying a packaged Agent Skill into a user/project skill folder. */
export interface SkillSetup {
  method: "skill";
  /** Skill display/name identifier, e.g. githits-mcp. */
  skillName: string;
  /** Absolute path to the packaged SKILL.md source. */
  sourcePath: string;
  /** Alternate absolute paths for source and bundled runtimes. */
  sourcePathCandidates?: string[];
  /** Absolute target path for the installed SKILL.md file. */
  targetPath: string;
}

/** Setup for a small managed text block inside an agent instruction file. */
export interface ManagedBlockSetup {
  method: "managed-block";
  /** Absolute path to the instruction file. */
  targetPath: string;
  /** Optional file header kept before the GitHits-managed block. */
  fileHeader?: string;
  /** Marker used for both opening and closing lines. */
  marker: string;
  /** Body text written between marker lines. */
  blockContent: string;
  /** Keep an existing block unless it is a CLI-only GitHits block. */
  keepNonCliBlock?: boolean;
}

/** A setup made from multiple existing setup primitives. */
export interface CompositeSetup {
  method: "composite";
  /** Ordered setup steps. Later steps only run when earlier steps succeed. */
  steps: SetupStep[];
}

export type SetupStep =
  | CliSetup
  | ConfigFileSetup
  | SkillSetup
  | ManagedBlockSetup;
export type SetupConfig = SetupStep | CompositeSetup;

export type UninstallConfig =
  | CliUninstall
  | ConfigFileSetup
  | SkillSetup
  | ManagedBlockSetup;

export const GITHITS_SERVER_NAME = "GitHits";
const GITHITS_MCP_COMMAND = "npx";
const GITHITS_MCP_ARGS = ["-y", "githits@latest", "mcp", "start"] as const;
/** The canonical GitHits MCP launch invocation, e.g. for setup summaries. */
export const GITHITS_MCP_INVOCATION = [
  GITHITS_MCP_COMMAND,
  ...GITHITS_MCP_ARGS,
] as const;
/** Setup installs the pinned third-party Pi adapter; removal matches by name. */
export const PI_ADAPTER_INSTALL = `${catalog.piAdapter.package}@${catalog.piAdapter.version}`;
const BINARY_LOOKUP_TIMEOUT_MS = catalog.lookupTimeoutMs;
const GLOBAL_BIN_PROBE_TIMEOUT_MS = catalog.globalTimeoutMs;
const CODEX_MCP_CHECK_TIMEOUT_MS = 10_000;

function getClaudeUserMcpCheck(fs: FileSystemService): FileSetupCheck {
  return {
    kind: "file",
    path: resolveClaudeUserConfigPath(fs),
    evaluateContent: (contents, onInvalid) =>
      parseClaudeUserMcpState(
        contents,
        {
          command: GITHITS_MCP_COMMAND,
          args: GITHITS_MCP_ARGS,
        },
        onInvalid,
      ).status,
  };
}

function getClaudeUserMcpPresenceCheck(fs: FileSystemService): FileSetupCheck {
  const check = getClaudeUserMcpCheck(fs);
  return {
    ...check,
    evaluateContent: (contents) => {
      const status = check.evaluateContent(contents);
      return status === "non_canonical" || status === "disabled"
        ? "configured"
        : status;
    },
  };
}

function evaluateCodexMcpGet(result: {
  exitCode: number;
  stdout: string;
  stderr: string;
}): SetupCheckStatus {
  const output = `${result.stdout}\n${result.stderr}`;
  if (result.exitCode !== 0) {
    if (
      output
        .split(/\r?\n/)
        .some((line) =>
          /^Error:\s*No MCP server named ['"]githits['"] found(?:\.|$)/i.test(
            line.trim(),
          ),
        )
    ) {
      return "not_configured";
    }
    return "probe_failed";
  }
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("name" in parsed) ||
      parsed.name !== "githits" ||
      ("enabled" in parsed && typeof parsed.enabled !== "boolean")
    ) {
      return "probe_failed";
    }
    if ("enabled" in parsed && parsed.enabled === false) return "disabled";
    if (
      !("transport" in parsed) ||
      !parsed.transport ||
      typeof parsed.transport !== "object" ||
      !("type" in parsed.transport)
    )
      return "probe_failed";
    return parsed.transport.type === "stdio" ? "configured" : "non_canonical";
  } catch {
    return "probe_failed";
  }
}

/** How an agent is considered present on the machine. */
type DetectionMethod = "binary" | "path" | "hybrid";

interface ResolvedAgentCommand {
  command: string;
}

export interface AgentSetupContext {
  command?: string;
  /** Pi reads MCP servers itself, so setup needs no pi-mcp-adapter. */
  piNative?: boolean;
}

export type ProjectSetupSupport =
  | {
      supported: true;
      getSetupConfig: (
        fs: FileSystemService,
        context?: AgentSetupContext,
      ) => SetupConfig;
    }
  | {
      supported: false;
      reason: string;
    };

/**
 * Represents a coding agent that can be configured with GitHits MCP server.
 * Each definition knows how to detect whether the agent is available
 * and how to configure it.
 */
export interface AgentDefinition {
  /** Effective connection and guidance policy resolved by init. */
  setupProfile?: InitSetupProfile;
  mcpTransport?: "stdio" | "http";
  directoryUrl?: string;
  projectSharedConfigNotice?: string;
  legacyDesktopConfigured?: boolean;
  remoteInstructions?: string[];
  preserveTransport?: boolean;
  /**
   * Enabled host plugin that already provides GitHits. Init
   * reuses it: no direct MCP entry, no native CLI sign-in, plugin untouched.
   */
  mcpPlugin?: string;
  /** Display name shown to the user (e.g., "Claude Code") */
  name: string;
  /** Unique identifier (e.g., "claude-code") */
  id: string;
  /** Detection contract for the agent. */
  detectionMethod: DetectionMethod;
  /** Directories to check for path/hybrid detection. */
  detectPaths?: (fs: FileSystemService) => string[];
  /** Executable detection for binary/hybrid agents. */
  detectBinary?: (exec: ExecService) => Promise<boolean>;
  /** Resolve a runnable command when PATH lookup alone is insufficient. */
  detectCommand?: (
    exec: ExecService,
    fs: FileSystemService,
  ) => Promise<ResolvedAgentCommand | null>;
  /** How this agent is configured */
  setupMethod: "cli" | "config-file" | "composite";
  /** Returns the setup config for this agent. Uses FileSystemService for path resolution. */
  getSetupConfig: (
    fs: FileSystemService,
    context?: AgentSetupContext,
  ) => SetupConfig;
  /** User-level setup support override for project-only agents. */
  userSetup?: ProjectSetupSupport;
  /** Project-local MCP setup support, when the agent auto-loads repository config. */
  projectSetup?: ProjectSetupSupport;
  /** Setup config resolved during scan, including any detected command path. */
  resolvedSetupConfig?: SetupConfig;
  /** Non-collapsed setup status captured by the scan's single config probe. */
  resolvedSetupCheckStatus?: SetupCheckStatus;
  /** File-specific recovery guidance captured during the same probe. */
  resolvedFileError?: FileProblem;
  failedCheck?: FailedCheck | { kind: "codex-plugin-timeout" };
  /** Returns CLI uninstall config when the agent cannot be removed via config editing. */
  getUninstallConfig?: (
    fs: FileSystemService,
    context?: AgentSetupContext,
  ) => UninstallConfig;
  /** Setup context resolved during scan, including any detected command path. */
  resolvedSetupContext?: AgentSetupContext;
  /** Uninstall config resolved during uninstall scan for special cases. */
  resolvedUninstallConfig?: UninstallConfig;
  /** A single host selection covers all inspected settings files. */
  removalFiles?: ConfigFileSetup[];
  /** Skip generic scan-based verification when uninstall scan used config-only fallback cleanup. */
  skipUninstallVerification?: boolean;
}

/**
 * Returns platform-specific user data directory root.
 * macOS: ~/Library/Application Support
 * Windows: %APPDATA% (or ~/AppData/Roaming fallback)
 * Linux: $XDG_DATA_HOME (or ~/.local/share fallback)
 */
function getUserDataRoot(fs: FileSystemService): string {
  const home = fs.getHomeDir();
  switch (process.platform) {
    case "win32":
      return process.env.APPDATA ?? fs.joinPath(home, "AppData", "Roaming");
    case "darwin":
      return fs.joinPath(home, "Library", "Application Support");
    default:
      return process.env.XDG_DATA_HOME ?? fs.joinPath(home, ".local", "share");
  }
}

function expandHomePath(fs: FileSystemService, path: string): string {
  if (path === "~") {
    return fs.getHomeDir();
  }
  if (path.startsWith("~/")) {
    return fs.joinPath(fs.getHomeDir(), path.slice(2));
  }
  return path;
}

export function getPiAgentDir(fs: FileSystemService): string {
  const configuredDir = process.env.PI_CODING_AGENT_DIR?.trim();
  if (configuredDir) {
    return expandHomePath(fs, configuredDir);
  }
  return fs.joinPath(fs.getHomeDir(), ".pi", "agent");
}

function getHermesHomeDir(fs: FileSystemService): string {
  const configuredDir = process.env.HERMES_HOME?.trim();
  if (configuredDir) {
    return expandHomePath(fs, configuredDir);
  }
  return fs.joinPath(fs.getHomeDir(), ".hermes");
}

export function getStandardMcpServerConfig(): Record<string, unknown> {
  return {
    command: GITHITS_MCP_COMMAND,
    args: [...GITHITS_MCP_ARGS],
  };
}

interface HostFields {
  name: string;
  binary?: string;
  paths?: string[];
  markerFiles?: string[];
  windowsPaths?: string[];
  probe?: string;
  alternative?: string;
  alternativeVersionPrefix?: string;
  user: string;
  userAlternatives?: string[];
  windowsLegacy?: string[];
  projectAlternatives?: string[];
  projectLayer?: "fallback" | "override";

  local: string;
  remote: string;
  projectLocal?: string;
  projectRemote?: string;
  method?: AgentDefinition["setupMethod"];
  remoteMethod?: AgentDefinition["setupMethod"];
  key?: string;
  format?: ConfigFileFormat;
  serverName?: string;
  userServerName?: string;
  directoryUrl?: string;
}

type HostSpec = HostFields &
  (
    | { project: string; unsupported?: never }
    | { project?: never; unsupported: string }
  );

const hosts = catalog.hosts as Record<keyof typeof catalog.hosts, HostSpec>;

/** Resolve only the requested template, using the caller's filesystem and environment. */
function userPath(fs: FileSystemService, template: string): string {
  const [base, ...parts] = template.split("/");
  let root: string;
  switch (base) {
    case "claude":
      return resolveClaudeUserConfigPath(fs);
    case "home":
      root = fs.getHomeDir();
      break;
    case "data":
      root = getUserDataRoot(fs);
      break;
    case "app":
      root = getAppDataPath(fs);
      break;
    case "local":
      root =
        process.env.LOCALAPPDATA ??
        fs.joinPath(fs.getHomeDir(), "AppData", "Local");
      break;
    case "zed":
      root = getZedHome(fs);
      break;
    case "devin":
      root =
        process.platform === "win32"
          ? fs.joinPath(getAppDataPath(fs), "devin")
          : fs.joinPath(fs.getHomeDir(), ".config", "devin");
      break;
    case "copilot":
      root = process.env.COPILOT_HOME
        ? (process.platform === "win32" ? win32 : posix).resolve(
            fs.getCwd(),
            process.env.COPILOT_HOME,
          )
        : fs.joinPath(fs.getHomeDir(), ".copilot");
      break;
    case "cline":
    case "clineSettings":
      root = getClinePath(fs, base);
      break;
    case "vscode":
    case "vscodeInsiders":
      root = getVSCodeHome(fs, base === "vscodeInsiders");
      break;
    case "opencode":
    case "kilo":
      root = getXdgAgentHome(fs, base);
      break;
    case "codex":
      root = getCodexHome(fs);
      break;
    case "pi":
      root = getPiAgentDir(fs);
      break;
    case "hermes":
      root = getHermesHomeDir(fs);
      break;
    case "gemini":
      root = getGeminiHome(fs);
      break;
    default:
      throw new Error(`Unknown init path root: ${base}`);
  }
  return parts.length ? fs.joinPath(root, ...parts) : root;
}

function serverValue(shape: string): Record<string, unknown> {
  const url = DEFAULT_MCP_URL;
  switch (shape) {
    case "stdio":
      return getStandardMcpServerConfig();
    case "typed":
      return { type: "stdio", ...getStandardMcpServerConfig() };
    case "array":
      return {
        type: "local",
        command: [...GITHITS_MCP_INVOCATION],
        enabled: true,
      };
    case "zed":
      return {
        source: "custom",
        command: { path: GITHITS_MCP_COMMAND, args: [...GITHITS_MCP_ARGS] },
      };
    case "pi":
      return {
        ...getStandardMcpServerConfig(),
        lifecycle: "eager",
        directTools: true,
      };
    case "url":
      return { url };
    case "http":
    case "streamableHttp":
      return { type: shape, url };
    case "devinHttp":
      return { transport: "http", url };
    case "serverUrl":
    case "httpUrl":
      return { [shape]: url };
    case "remote":
      return { type: "remote", url, enabled: true };
    case "oauth":
      return { url, auth: "oauth" };
    case "piHttp":
      return { url, lifecycle: "eager", directTools: true };
    case "piNative":
      return { ...getStandardMcpServerConfig(), exposure: "direct" };
    case "piNativeHttp":
      return { url, exposure: "direct" };
    default:
      throw new Error(`Unknown init server shape: ${shape}`);
  }
}

function serverName(host: HostSpec, scope: InitSetupScope): string {
  return (
    (scope === "user" ? host.userServerName : undefined) ??
    host.serverName ??
    GITHITS_SERVER_NAME
  );
}

export function agentServerName(id: string, scope: InitSetupScope): string {
  return serverName(hosts[id as keyof typeof hosts], scope);
}

/** Include the backing file even for hosts normally managed by a CLI. */
export function userConfigFile(
  agent: AgentDefinition,
  fs: FileSystemService,
): ConfigFileSetup {
  return fileConfig(fs, hosts[agent.id as keyof typeof hosts], "user");
}

/** All potential user files, including those hidden by a location conflict. */
export function userConfigPaths(
  agent: Pick<AgentDefinition, "id">,
  fs: FileSystemService,
): Set<string> {
  const host = hosts[agent.id as keyof typeof hosts];
  return new Set(
    [host.user, ...(host.userAlternatives ?? [])].map((path) =>
      userPath(fs, path),
    ),
  );
}

/** Old Windows paths are removal-only. Never treat them as active setup. */
export function userRemovalPaths(
  agent: AgentDefinition,
  fs: FileSystemService,
): Set<string> {
  const paths = userConfigPaths(agent, fs);
  if (
    process.platform === "win32" &&
    !(agent.id === "opencode" && process.env.OPENCODE_CONFIG_DIR)
  ) {
    for (const legacy of hosts[agent.id as keyof typeof hosts].windowsLegacy ??
      [])
      paths.add(userPath(fs, legacy));
  }
  return paths;
}

/** Include every project location for removal, independent of setup precedence. */
export function projectConfigFiles(
  id: string,
  fs: FileSystemService,
  config: ConfigFileSetup,
): ConfigFileSetup[] {
  const host = hosts[id as keyof typeof hosts];
  const alternatives = (host?.projectAlternatives ?? []).map((path) => ({
    ...config,
    configPath: fs.joinPath(fs.getCwd(), ...path.split("/")),
  }));
  return host?.projectLayer === "override"
    ? [...alternatives, config]
    : [config, ...alternatives];
}

/** Reuse the file defining GitHits. Unrelated settings may coexist in other files. */
export async function resolveConfigLocation(
  id: string,
  fs: FileSystemService,
  scope: InitSetupScope,
  config: ConfigFileSetup,
): Promise<ConfigFileSetup> {
  const host = hosts[id as keyof typeof hosts];
  const project = scope === "project";
  if (!(project ? host?.projectAlternatives : host?.userAlternatives))
    return config;
  const layer = project && host.projectLayer;
  const primary =
    project && host.project
      ? {
          ...config,
          configPath: fs.joinPath(fs.getCwd(), ...host.project.split("/")),
        }
      : config;
  const candidates = project
    ? projectConfigFiles(id, fs, primary)
    : Array.from(userConfigPaths({ id }, fs), (configPath) => ({
        ...config,
        configPath,
      }));
  const existing: ConfigFileSetup[] = [];
  for (const candidate of candidates) {
    if (!(await fs.exists(candidate.configPath))) {
      if (await fs.isSymbolicLink(candidate.configPath).catch(() => true))
        return candidate;
      continue;
    }
    // Copilot selects one file. Devin applies overrides per server.
    if (layer === "fallback") return candidate;
    if (
      layer &&
      (await getConfigUninstallCheckStatus(candidate, fs)).status !==
        "not_configured"
    )
      return candidate;
    existing.push(candidate);
  }
  const fallback = existing[0] ?? primary;
  if (layer || existing.length < 2) return fallback;
  let found: ConfigFileSetup | undefined;
  for (const candidate of existing) {
    const { status } = await getConfigUninstallCheckStatus(candidate, fs);
    if (status === "failed") return candidate;
    if (status !== "configured") continue;
    if (found) return { ...found, conflictingPath: candidate.configPath };
    found = candidate;
  }
  return found ?? fallback;
}

function fileConfig(
  fs: FileSystemService,
  host: HostSpec,
  scope: InitSetupScope,
  remote = false,
): ConfigFileSetup {
  const project = scope === "project";
  let configPath: string;
  if (project) {
    if (host.project === undefined) throw new Error(host.unsupported);
    configPath = fs.joinPath(fs.getCwd(), ...host.project.split("/"));
  } else {
    configPath = userPath(fs, host.user);
  }
  const shape = remote
    ? ((project ? host.projectRemote : undefined) ?? host.remote)
    : ((project ? host.projectLocal : undefined) ?? host.local);
  return {
    method: "config-file",
    ...(host.format && { format: host.format }),
    configPath,
    serversKey: host.key ?? "mcpServers",
    serverName: serverName(host, scope),
    serverConfig: serverValue(shape),
  };
}

export function getAgentSetupConfig(
  agent: AgentDefinition,
  fs: FileSystemService,
  scope: InitSetupScope = "user",
  context?: AgentSetupContext,
): SetupConfig | null {
  if (scope === "user" && agent.userSetup) {
    if (agent.userSetup.supported) {
      return agent.userSetup.getSetupConfig(fs, context);
    }
    return null;
  }
  if (scope === "project") {
    if (agent.projectSetup?.supported) {
      return agent.projectSetup.getSetupConfig(fs, context);
    }
    return null;
  }
  return agent.getSetupConfig(fs, context);
}

export function getProjectSetupUnsupportedReason(
  agent: AgentDefinition,
): string | null {
  if (agent.projectSetup?.supported) {
    return null;
  }
  return agent.projectSetup?.reason ?? "project-level MCP config not verified";
}

export function getSetupUnsupportedReason(
  agent: AgentDefinition,
  scope: InitSetupScope,
): string | null {
  if (scope === "user" && agent.userSetup) {
    return agent.userSetup.supported ? null : agent.userSetup.reason;
  }
  return getProjectSetupUnsupportedReason(agent);
}

/**
 * Detect whether an executable is available on PATH.
 * This is the install signal for CLI-configured agents.
 */
async function isExecutableAvailable(
  exec: ExecService,
  executable: string,
): Promise<boolean> {
  try {
    const lookupCommand = process.platform === "win32" ? "where" : "which";
    const result = await exec.exec(lookupCommand, [executable], {
      timeoutMs: BINARY_LOOKUP_TIMEOUT_MS,
    });
    return result.exitCode === 0;
  } catch {
    return false;
  }
}

const PI_GLOBAL_BIN_PROBES = catalog.globalBins;

type PiGlobalBinProbe = (typeof PI_GLOBAL_BIN_PROBES)[number];

const PI_ADAPTER_CONFIGURED_PATTERN =
  /^[ \t]*(?:npm:)?pi-mcp-adapter(?:@\S+)?(?: \(filtered\))?[ \t]*\r?$/im;

const PI_GLOBAL_SETTINGS_WARNING =
  "Warning (package command, global settings):";

// Pi prints user packages first. Its warnings can quote names from invalid settings.
function evaluatePiList(
  { stdout, stderr, exitCode }: ExecResult,
  scope: InitSetupScope,
): SetupCheckStatus {
  // Match headings and package rows, never fragments of local paths.
  for (const line of stripVTControlCharacters(stdout).split(/\r?\n/)) {
    if (scope === "user" && line === "Project packages:") break;
    if (PI_ADAPTER_CONFIGURED_PATTERN.test(line)) return "configured";
  }
  const projectError = stderr.includes(
    "Warning (package command, project settings):",
  );
  if (
    stderr.includes(PI_GLOBAL_SETTINGS_WARNING) ||
    (scope === "project" && projectError)
  )
    return "probe_failed";
  if (!projectError && PI_ADAPTER_CONFIGURED_PATTERN.test(stderr))
    return "configured";
  return exitCode === 0 ? "not_configured" : "probe_failed";
}

function getPiExecutableNames(): string[] {
  return process.platform === "win32"
    ? catalog.windowsPi
    : [catalog.hosts.pi.binary];
}

async function runGlobalBinProbe(
  exec: ExecService,
  probe: PiGlobalBinProbe,
): Promise<string | null> {
  try {
    const result = await exec.exec(probe.command, [...probe.args], {
      timeoutMs: GLOBAL_BIN_PROBE_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      return null;
    }
    const probePath = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (!probePath) {
      return null;
    }
    if (probe.output === "prefix" && process.platform !== "win32") {
      return fsJoinPathLike(probePath, "bin");
    }
    return probePath;
  } catch {
    return null;
  }
}

function fsJoinPathLike(base: string, child: string): string {
  return base.endsWith("/") ? `${base}${child}` : `${base}/${child}`;
}

async function detectPiExecutable(
  exec: ExecService,
  fs: FileSystemService,
): Promise<ResolvedAgentCommand | null> {
  if (await isExecutableAvailable(exec, catalog.hosts.pi.binary)) {
    return { command: catalog.hosts.pi.binary };
  }

  for (const probe of PI_GLOBAL_BIN_PROBES) {
    const binDir = await runGlobalBinProbe(exec, probe);
    if (!binDir) {
      continue;
    }
    for (const executableName of getPiExecutableNames()) {
      const candidate = fs.joinPath(binDir, executableName);
      if (await fs.exists(candidate)) {
        return { command: candidate };
      }
    }
  }

  return null;
}

// Only command adapters have executable checks and ordered cleanup steps.
type CommandAdapter = Pick<
  AgentDefinition,
  "getSetupConfig" | "getUninstallConfig"
>;
const claudeCode: CommandAdapter = {
  getSetupConfig: (fs) => ({
    method: "cli",
    commands: [
      {
        command: catalog.hosts["claude-code"].binary,
        args: ["mcp", "remove", "githits", "--scope", "user"],
        precondition: getClaudeUserMcpPresenceCheck(fs),
        allowAlreadyAbsent: true,
      },
      {
        command: catalog.hosts["claude-code"].binary,
        args: [
          "mcp",
          "add",
          "--transport",
          "stdio",
          "--scope",
          "user",
          "githits",
          "--",
          ...GITHITS_MCP_INVOCATION,
        ],
      },
    ],
    check: getClaudeUserMcpCheck(fs),
  }),
  getUninstallConfig: (fs) => ({
    method: "cli",
    commands: [
      {
        command: catalog.hosts["claude-code"].binary,
        args: ["mcp", "remove", "githits", "--scope", "user"],
        precondition: getClaudeUserMcpPresenceCheck(fs),
      },
    ],
  }),
};

const codexCli: CommandAdapter = {
  getSetupConfig: (fs) => ({
    method: "cli",
    configPath: userPath(fs, catalog.hosts["codex-cli"].user),
    commands: [
      {
        command: catalog.hosts["codex-cli"].binary,
        args: ["mcp", "add", "githits", "--", ...GITHITS_MCP_INVOCATION],
      },
    ],
    check: {
      kind: "command",
      command: catalog.hosts["codex-cli"].binary,
      args: ["mcp", "get", "githits", "--json"],
      timeoutMs: CODEX_MCP_CHECK_TIMEOUT_MS,
      useIsolatedCwd: true,
      ...(process.env.CODEX_HOME && {
        env: { CODEX_HOME: getCodexHome(fs) },
      }),
      evaluateResult: evaluateCodexMcpGet,
    },
  }),
  getUninstallConfig: () => ({
    method: "cli",
    commands: [
      {
        command: catalog.hosts["codex-cli"].binary,
        args: ["mcp", "remove", "githits"],
      },
    ],
  }),
};

const geminiCli: CommandAdapter = {
  getSetupConfig: (fs) => ({
    method: "cli",
    commands: [
      {
        command: catalog.hosts["gemini-cli"].binary,
        args: ["extensions", "uninstall", "githits"],
        allowAlreadyAbsent: true,
      },
      {
        command: catalog.hosts["gemini-cli"].binary,
        args: ["mcp", "remove", "--scope", "user", "githits"],
        allowAlreadyAbsent: true,
      },
      {
        command: catalog.hosts["gemini-cli"].binary,
        args: [
          "mcp",
          "add",
          "--transport",
          "stdio",
          "--scope",
          "user",
          "githits",
          GITHITS_MCP_INVOCATION[0],
          "--",
          ...GITHITS_MCP_INVOCATION.slice(1),
        ],
      },
    ],
    check: configFileCheck(getGeminiConfig(fs)),
  }),
  getUninstallConfig: () => ({
    method: "cli",
    commands: [
      {
        command: catalog.hosts["gemini-cli"].binary,
        args: ["mcp", "remove", "--scope", "user", "githits"],
      },
      {
        command: catalog.hosts["gemini-cli"].binary,
        args: ["extensions", "uninstall", "githits"],
        allowAlreadyAbsent: true,
      },
    ],
  }),
};

const amazonQCli: CommandAdapter = {
  getSetupConfig: (fs, context) => {
    const command = context?.command ?? catalog.hosts["amazon-q-cli"].binary;
    return {
      method: "cli",
      commands: [
        {
          command,
          args: [
            "mcp",
            "add",
            "--name",
            "githits",
            "--force",
            "--command",
            GITHITS_MCP_INVOCATION[0],
            ...GITHITS_MCP_INVOCATION.slice(1).flatMap((arg) => [
              "--args",
              arg,
            ]),
          ],
        },
      ],
      check: {
        ...configFileCheck(getAmazonQConfig(fs)),
      },
    };
  },
  getUninstallConfig: (_fs, context) => ({
    method: "cli",
    commands: [
      {
        command: context?.command ?? catalog.hosts["amazon-q-cli"].binary,
        args: ["mcp", "remove", "--name", "githits"],
      },
    ],
  }),
};

const pi: CommandAdapter = {
  getSetupConfig: (fs, context) => piSetup(fs, "user", context),
  // Other servers can use pi-mcp-adapter, so uninstall leaves the package.
  getUninstallConfig: (fs) => fileConfig(fs, hosts.pi, "user"),
};

const commandAdapters: Record<string, CommandAdapter> = {
  "claude-code": claudeCode,
  "codex-cli": codexCli,
  "gemini-cli": geminiCli,
  "amazon-q-cli": amazonQCli,
  pi: pi,
};

/** Pi 0.99 and later read these files without pi-mcp-adapter. */
export function piNativeConfig(
  fs: FileSystemService,
  scope: InitSetupScope,
  remote = false,
): ConfigFileSetup {
  const { name, user } = catalog.hosts.pi;
  const { project, local, remote: hosted } = catalog.piNative;
  return fileConfig(
    fs,
    { name, user, project, local, remote: hosted },
    scope,
    remote,
  );
}

function piSetup(
  fs: FileSystemService,
  scope: InitSetupScope,
  context?: AgentSetupContext,
): CompositeSetup | ConfigFileSetup {
  if (context?.piNative) return piNativeConfig(fs, scope);
  const command = context?.command ?? catalog.hosts.pi.binary;
  return {
    method: "composite",
    steps: [
      {
        method: "cli",
        commands: [{ command, args: ["install", PI_ADAPTER_INSTALL] }],
        check: {
          kind: "command",
          command,
          args: ["list"],
          evaluateResult: (result) => evaluatePiList(result, scope),
        },
      },
      fileConfig(fs, hosts.pi, scope),
    ],
  };
}

// The remote launcher has the same version output but omits --user-data-dir.
function isVSCodeDesktop(help: string, insiders: boolean): boolean {
  const [header, ...lines] = help.split(/\r?\n/);
  const edition = insiders
    ? /^Visual Studio Code - Insiders \d+\.\d+\.\d+-insider$/
    : /^Visual Studio Code \d+\.\d+\.\d+$/;
  return (
    edition.test(header?.trim() ?? "") &&
    lines.some((line) => /^\s*--user-data-dir(?:\s|$)/.test(line))
  );
}

function availability(
  host: HostSpec,
): Pick<
  AgentDefinition,
  "detectionMethod" | "detectPaths" | "detectBinary" | "detectCommand"
> {
  const { binary, paths, alternative } = host;
  const result: Pick<
    AgentDefinition,
    "detectionMethod" | "detectPaths" | "detectBinary" | "detectCommand"
  > = {
    detectionMethod: paths ? (binary ? "hybrid" : "path") : "binary",
  };
  if (paths)
    result.detectPaths = (fs) =>
      host.probe === "vscode" && process.env.VSCODE_PORTABLE
        ? []
        : [
            ...paths,
            ...(process.platform === "win32" ? (host.windowsPaths ?? []) : []),
          ].map((path) => userPath(fs, path));
  if (!binary) return result;
  if (host.probe === "global") result.detectCommand = detectPiExecutable;
  else if (alternative && !paths)
    result.detectCommand = async (exec) => {
      for (const command of [binary, alternative])
        if (await isExecutableAvailable(exec, command)) return { command };
      return null;
    };
  else
    result.detectBinary = async (exec) => {
      if (host.probe === "vscode") {
        // Under WSL even --help can start installing VS Code Server.
        if (
          process.platform === "linux" &&
          (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP)
        )
          return false;
        // cmd.exe searches the working directory before PATH. Never run
        // a launcher's help probe from the checkout being configured.
        const help = await exec
          .exec(binary, ["--help"], {
            cwd:
              process.platform === "win32"
                ? process.env.SystemRoot || "C:\\Windows"
                : "/",
            timeoutMs: BINARY_LOOKUP_TIMEOUT_MS,
          })
          .catch(() => undefined);
        return (
          help?.exitCode === 0 &&
          isVSCodeDesktop(help.stdout, binary === "code-insiders")
        );
      }
      if (!(await isExecutableAvailable(exec, binary))) {
        if (!alternative || !(await isExecutableAvailable(exec, alternative)))
          return false;
        const prefix = host.alternativeVersionPrefix;
        if (!prefix) return true;
        try {
          const version = await exec.exec(alternative, ["--version"], {
            timeoutMs: BINARY_LOOKUP_TIMEOUT_MS,
          });
          return (
            version.exitCode === 0 &&
            version.stdout.split("\n").some((line) => line.startsWith(prefix))
          );
        } catch {
          return false;
        }
      }
      if (host.probe !== "version") return true;
      try {
        return (
          (
            await exec.exec(binary, ["--version"], {
              timeoutMs: BINARY_LOOKUP_TIMEOUT_MS,
            })
          ).exitCode === 0
        );
      } catch {
        return false;
      }
    };
  return result;
}

/** Preserve catalog order for prompts, detection and staged responses. */
export const agentDefinitions: AgentDefinition[] = Object.entries(hosts).map(
  ([id, host]): AgentDefinition => ({
    id,
    name: host.name,
    ...availability(host),
    setupMethod: host.method ?? "config-file",
    ...(commandAdapters[id] ?? {
      getSetupConfig: (fs: FileSystemService) => fileConfig(fs, host, "user"),
    }),
    projectSetup:
      host.project !== undefined
        ? {
            supported: true,
            getSetupConfig: (fs, context) =>
              host.method === "composite"
                ? piSetup(fs, "project", context)
                : fileConfig(fs, host, "project"),
          }
        : { supported: false, reason: host.unsupported },
  }),
);

/** Shared directories can also exist because another client installed guidance. */
async function hasHostDirectory(
  agent: AgentDefinition,
  fs: FileSystemService,
  path: string,
): Promise<boolean> {
  if (!(await fs.isDirectory(path))) return false;
  const markers = hosts[agent.id as keyof typeof hosts]?.markerFiles;
  if (!markers) return true;
  for (const marker of markers) {
    if (await fs.exists(fs.joinPath(path, marker))) return true;
  }
  return false;
}

/**
 * Detect agents that expose directory probes (path + hybrid) by checking if
 * their detection directories exist. Binary checks are intentionally skipped
 * here and only performed by scanAgents().
 * @deprecated Use scanAgents() instead, which also checks configuration status.
 */
export async function detectAgents(
  definitions: AgentDefinition[],
  fs: FileSystemService,
): Promise<string[]> {
  const detected: string[] = [];
  for (const agent of definitions) {
    if (
      (agent.detectionMethod !== "path" &&
        agent.detectionMethod !== "hybrid") ||
      !agent.detectPaths
    ) {
      continue;
    }
    const paths = agent.detectPaths(fs);
    for (const path of paths) {
      if (await hasHostDirectory(agent, fs, path)) {
        detected.push(agent.id);
        break;
      }
    }
  }
  return detected;
}

/** Result of scanning all agents for install and configuration status */
export interface ScanResult {
  manualSetup?: AgentDefinition[];
  /** Detected and not yet configured */
  needsSetup: AgentDefinition[];
  /** Detected and already configured */
  alreadyConfigured: AgentDefinition[];
  /** Not installed */
  notDetected: AgentDefinition[];
  /** Detected but not supported for the selected setup scope. */
  unsupported: Array<{ agent: AgentDefinition; reason: string }>;
}

export interface ScanProgress {
  completed: number;
  total: number;
  agent: AgentDefinition;
}

export interface ScanAgentsOptions {
  onProgress?: (progress: ScanProgress) => void;
  scope?: InitSetupScope;
  /**
   * Consult all hosts by default. Staged installs limit plugin queries to
   * selected hosts. Post-setup verification checks the direct entry only.
   */
  reusePlugins?: boolean | readonly string[];
}

type AgentScanOutcome =
  | { status: "manual_action_required"; agent: AgentDefinition }
  | { status: "needs_setup"; agent: AgentDefinition }
  | { status: "already_configured"; agent: AgentDefinition }
  | { status: "not_detected"; agent: AgentDefinition }
  | { status: "unsupported"; agent: AgentDefinition; reason: string };

export interface AgentAvailability {
  detected: boolean;
  setupContext?: AgentSetupContext;
}

/** Detect an agent without reading or probing its MCP configuration. */
export async function detectAgentAvailability(
  agent: AgentDefinition,
  fs: FileSystemService,
  execService: ExecService,
): Promise<AgentAvailability> {
  // Check if available using the agent's declared detection contract.
  let detected = false;
  let setupContext: AgentSetupContext | undefined;

  if (agent.detectCommand) {
    const startedAt = Date.now();
    try {
      traceProbeStart({ agentId: agent.id, phase: "detectCommand" });
      const resolvedCommand = await agent.detectCommand(execService, fs);
      traceProbeEnd({
        agentId: agent.id,
        phase: "detectCommand",
        startedAt,
        status: "end",
      });
      if (resolvedCommand) {
        detected = true;
        setupContext = { command: resolvedCommand.command };
      }
    } catch {
      traceProbeEnd({
        agentId: agent.id,
        phase: "detectCommand",
        startedAt,
        status: "error",
      });
      detected = false;
    }
  } else if (agent.detectionMethod === "binary" && agent.detectBinary) {
    const startedAt = Date.now();
    try {
      traceProbeStart({ agentId: agent.id, phase: "binary" });
      detected = await agent.detectBinary(execService);
      traceProbeEnd({
        agentId: agent.id,
        phase: "binary",
        startedAt,
        status: "end",
      });
    } catch {
      traceProbeEnd({
        agentId: agent.id,
        phase: "binary",
        startedAt,
        status: "error",
      });
      detected = false;
    }
  } else if (agent.detectionMethod === "path" && agent.detectPaths) {
    const paths = agent.detectPaths(fs);
    for (const path of paths) {
      if (await hasHostDirectory(agent, fs, path)) {
        detected = true;
        break;
      }
    }
  } else if (agent.detectionMethod === "hybrid") {
    // Avoid starting the editor launcher when its profile already exists.
    const editor = hosts[agent.id as keyof typeof hosts]?.probe === "vscode";
    if (editor && agent.detectPaths) {
      if (process.env.VSCODE_PORTABLE) {
        const portable = fs.getDirname(getVSCodeHome(fs, false));
        if (!(await fs.isDirectory(portable))) return { detected: false };
      }
      for (const path of agent.detectPaths(fs)) {
        if (await fs.isDirectory(path)) return { detected: true };
      }
    }
    let binaryDetected = false;
    let pathDetected = false;

    if (agent.detectBinary) {
      const startedAt = Date.now();
      try {
        traceProbeStart({ agentId: agent.id, phase: "binary" });
        binaryDetected = await agent.detectBinary(execService);
        traceProbeEnd({
          agentId: agent.id,
          phase: "binary",
          startedAt,
          status: "end",
        });
      } catch {
        traceProbeEnd({
          agentId: agent.id,
          phase: "binary",
          startedAt,
          status: "error",
        });
        binaryDetected = false;
      }
    }

    if (!editor && !binaryDetected && agent.detectPaths) {
      const paths = agent.detectPaths(fs);
      for (const path of paths) {
        if (await hasHostDirectory(agent, fs, path)) {
          pathDetected = true;
          break;
        }
      }
    }

    detected = binaryDetected || pathDetected;
  }

  // These hosts can keep settings outside their usual detection directories.
  if (!detected && (agent.id === "cline" || agent.id === "opencode")) {
    for (const path of userConfigPaths(agent, fs)) {
      if (await fs.exists(path)) {
        detected = true;
        break;
      }
    }
  }
  return { detected, setupContext };
}

/** Why init left the connection to an enabled host plugin. */
export function hostPluginReason(id: string, plugin: string): string {
  if (id === "codex-cli") return "The GitHits plugin is enabled in Codex CLI.";
  return `The ${plugin} Claude Code plugin provides the GitHits MCP server.`;
}

/** Shown instead of native CLI sign-in when a plugin provides the server. */
export const CLAUDE_PLUGIN_AUTH_INSTRUCTION =
  "Open /mcp in Claude Code and authenticate the GitHits plugin server.";

/**
 * Init reuses an enabled GitHits plugin for user-level hosted MCP
 * unless `--local` explicitly requests direct stdio. Raw definitions (used by
 * uninstall) never reuse it, so uninstall verification checks only the
 * direct entry it removes.
 */
function allowsPlugin(agent: AgentDefinition, scope: InitSetupScope): boolean {
  return (
    scope === "user" &&
    agent.setupProfile !== undefined &&
    (agent.setupProfile === "remote" || agent.preserveTransport === true)
  );
}

/** Match a hosted entry whichever Pi integration wrote its other options. */
async function hasHostedPiEntry(
  config: SetupConfig,
  fs: FileSystemService,
  exec: ExecService,
): Promise<boolean> {
  const file =
    config.method === "composite"
      ? config.steps.find((step) => step.method === "config-file")
      : config;
  return (
    file?.method === "config-file" &&
    (await getSetupCheckStatus(
      { ...file, serverConfig: serverValue("url") },
      fs,
      exec,
    )) === "configured"
  );
}

/** A new .mcp.json entry shadows Copilot's committed entry even for teammates. */
async function hasHostedCopilotProjectEntry(
  fs: FileSystemService,
  exec: ExecService,
): Promise<boolean> {
  const id = "github-copilot-cli";
  const config = await resolveConfigLocation(
    id,
    fs,
    "project",
    fileConfig(fs, hosts[id], "project", true),
  );
  let exactAlias = false;
  const status = await getSetupCheckStatus(
    config,
    fs,
    exec,
    undefined,
    undefined,
    {
      preserve: true,
      onDuplicates: () => {},
      onAlias: (_key, exact) => {
        exactAlias = exact;
      },
    },
  );
  return status === "configured" || (status === "non_canonical" && exactAlias);
}

function reportProblem(
  agent: AgentDefinition,
): (problem: FileProblem | FailedCheck) => void {
  return (problem) => {
    if (problem.kind === "command" || problem.kind === "file")
      agent.failedCheck ??= problem;
    else agent.resolvedFileError = problem;
  };
}

/** A different project layer needs its own check, including file diagnostics. */
export async function recheckProjectFile(
  agent: AgentDefinition,
  config: ConfigFileSetup,
  fs: FileSystemService,
  exec: ExecService,
): Promise<void> {
  agent.resolvedFileError = undefined;
  agent.failedCheck = undefined;
  const onProblem = reportProblem(agent);
  agent.resolvedSetupCheckStatus = await getSetupCheckStatus(
    config,
    fs,
    exec,
    { agentId: agent.id, phase: "check" },
    onProblem,
    { preserve: agent.preserveTransport === true, onDuplicates: onProblem },
  );
}

async function scanSingleAgent(
  agent: AgentDefinition,
  fs: FileSystemService,
  execService: ExecService,
  scope: InitSetupScope,
  reusePlugins: boolean,
): Promise<AgentScanOutcome> {
  const scanStartedAt = Date.now();
  traceInit(`agent:start agent=${agent.id} scope=${scope}`);
  const availability = await detectAgentAvailability(agent, fs, execService);
  const { detected } = availability;
  let { setupContext } = availability;
  if (!detected) {
    traceInit(
      `agent:end agent=${agent.id} status=not_detected elapsedMs=${Date.now() - scanStartedAt}`,
    );
    return { status: "not_detected", agent };
  }

  if (agent.directoryUrl && scope === "user") {
    const legacy = getAgentSetupConfig(agent, fs, scope, setupContext)!;
    const status = await getSetupCheckStatus(legacy, fs, execService);
    return {
      status: "manual_action_required",
      agent: {
        ...agent,
        legacyDesktopConfigured:
          status === "configured" ||
          status === "non_canonical" ||
          status === "disabled",
      },
    };
  }
  // Raw definitions serve uninstall, which only edits Pi's config file.
  let config =
    agent.id === "pi" &&
    scope === "user" &&
    agent.preserveTransport === undefined
      ? userConfigFile(agent, fs)
      : getAgentSetupConfig(agent, fs, scope, setupContext);
  if (config?.method === "config-file")
    config = await resolveConfigLocation(agent.id, fs, scope, config);
  const consultPlugins = reusePlugins && allowsPlugin(agent, scope);
  if (config && consultPlugins && agent.id === "claude-code") {
    const plugin = await findClaudeGitHitsPlugin(
      execService,
      setupContext?.command ?? catalog.hosts["claude-code"].binary,
    );
    if (plugin) {
      traceInit(
        `agent:end agent=${agent.id} status=already_configured source=plugin elapsedMs=${Date.now() - scanStartedAt}`,
      );
      return {
        status: "already_configured",
        agent: {
          ...agent,
          mcpPlugin: plugin,
          setupProfile: "remote",
          mcpTransport: "http",
          remoteInstructions: [
            CLAUDE_PLUGIN_AUTH_INSTRUCTION,
            REMOTE_MCP_VERIFICATION_INSTRUCTION,
          ],
          resolvedSetupConfig: config,
          resolvedSetupContext: setupContext,
          resolvedSetupCheckStatus: "configured",
        },
      };
    }
  }
  if (!config) {
    return {
      status: "unsupported",
      agent,
      reason:
        getSetupUnsupportedReason(agent, scope) ??
        `${scope}-level MCP config not verified`,
    };
  }
  const scannedAgent: AgentDefinition = {
    ...agent,
    resolvedSetupConfig: config,
    resolvedSetupContext: setupContext,
  };
  const onProblem = reportProblem(scannedAgent);
  // Pi shares the adapter between transports. Its absence affects readiness,
  // but must not cause a working hosted file to be rewritten as local.
  const trace = { agentId: agent.id, phase: "check" };
  const adapter =
    agent.preserveTransport !== undefined && config.method === "composite"
      ? config.steps.find((step) => step.method === "cli")
      : undefined;
  let adapterStatus =
    adapter &&
    (await getSetupCheckStatus(adapter, fs, execService, trace, onProblem));
  // An installed adapter keeps its config. Without one, Pi 0.99 and later need
  // only a config entry; older versions still get the adapter.
  if (
    agent.id === "pi" &&
    adapterStatus === "not_configured" &&
    (await supportsNativePiMcp(
      execService,
      setupContext?.command ?? catalog.hosts.pi.binary,
    ))
  ) {
    adapterStatus = undefined;
    setupContext = { ...setupContext, piNative: true };
    config = piNativeConfig(fs, scope, agent.setupProfile === "remote");
    scannedAgent.resolvedSetupConfig = config;
    scannedAgent.resolvedSetupContext = setupContext;
  }
  const transport = (setup: SetupConfig): SetupConfig =>
    adapter && setup.method === "composite"
      ? { ...setup, steps: setup.steps.filter((step) => step.method !== "cli") }
      : setup;
  // Raw definitions also serve uninstall. Only setup chooses a transport.
  let alias: string | undefined;
  const selection =
    agent.preserveTransport === undefined ||
    (config.method === "cli" && agent.id !== "amazon-q-cli")
      ? undefined
      : {
          preserve: agent.preserveTransport,
          onDuplicates: onProblem,
          onAlias: (name: string) => {
            alias = name;
          },
        };
  // Reuse the user probe bytes for the two exact-name host commands.
  let repair: CliSetup["repair"];
  let initial = transport(config);
  if (
    agent.preserveTransport !== undefined &&
    scope === "user" &&
    (agent.id === "claude-code" || agent.id === "gemini-cli") &&
    config.method === "cli" &&
    config.check?.kind === "file"
  ) {
    const check = config.check;
    const gemini = agent.id === "gemini-cli";
    initial = {
      ...config,
      check: {
        ...check,
        evaluateContent(content, onInvalid) {
          const entry = commandEntry(content, gemini);
          if (typeof entry === "object" && "keys" in entry) {
            onProblem({
              kind: "duplicates",
              path: check.path,
              keys: entry.keys.sort(),
            });
            return "probe_failed";
          }
          if (typeof entry === "object" && "nonExact" in entry) {
            onProblem({ kind: "alias", path: check.path, key: entry.nonExact });
            return "probe_failed";
          }
          if (typeof entry === "object" && "key" in entry)
            repair = {
              path: check.path,
              name: agent.name,
              gemini,
              alias: entry,
            };
          return check.evaluateContent(content, onInvalid);
        },
      },
    };
  }
  let checkStatus = await getSetupCheckStatus(
    initial,
    fs,
    execService,
    trace,
    onProblem,
    selection,
  );
  if (
    scope === "project" &&
    agent.preserveTransport &&
    !setupContext?.piNative &&
    (agent.id === "claude-code" || agent.id === "pi") &&
    checkStatus === "not_configured" &&
    !scannedAgent.resolvedFileError &&
    (await hasHostedCopilotProjectEntry(fs, execService))
  ) {
    const remote = resolveInitAgent(agent, "remote");
    Object.assign(scannedAgent, remote, {
      preserveTransport: true,
      resolvedSetupConfig: getAgentSetupConfig(remote, fs, scope, setupContext),
    });
  }
  // Codex only checks the exact user key. A successful lookup can hide
  // a duplicate, and an absent key can hide a repairable hosted entry.
  const codexLookup =
    agent.id === "codex-cli" &&
    scope === "user" &&
    (checkStatus === "not_configured" || checkStatus === "configured");
  const codexMiss = codexLookup && checkStatus === "not_configured";
  if (
    agent.preserveTransport !== undefined &&
    agent.mcpTransport !== "http" &&
    !repair &&
    (codexMiss ||
      (agent.preserveTransport &&
        (checkStatus === "non_canonical" || codexLookup)))
  ) {
    const remote = resolveInitAgent(
      agentDefinitions.find((candidate) => candidate.id === agent.id)!,
      "remote",
    );
    const remoteConfig = getAgentSetupConfig(remote, fs, scope, setupContext);
    if (remoteConfig) {
      if (
        remoteConfig.method === "config-file" &&
        config.method === "config-file"
      ) {
        remoteConfig.configPath = config.configPath;
        remoteConfig.conflictingPath = config.conflictingPath;
      }
      let repairKey = false;
      const remoteStatus = await getSetupCheckStatus(
        transport(remoteConfig),
        fs,
        execService,
        trace,
        codexLookup ? undefined : onProblem,
        remoteConfig.method === "cli"
          ? undefined
          : {
              preserve: agent.preserveTransport,
              onDuplicates: onProblem,
              onAlias: (key, exact) => {
                alias = key;
                repairKey = exact;
              },
            },
      );
      if (scannedAgent.resolvedFileError?.kind === "duplicates")
        checkStatus = "probe_failed";
      else if (
        (agent.preserveTransport &&
          repairKey &&
          checkStatus !== "configured") ||
        (!codexLookup && remoteStatus === "configured")
      ) {
        Object.assign(scannedAgent, remote, {
          preserveTransport: true,
          resolvedSetupConfig: remoteConfig,
          resolvedSetupContext: setupContext,
        });
        checkStatus = remoteStatus;
      } else if (
        agent.id === "pi" &&
        remoteStatus === "non_canonical" &&
        (scope === "user" || setupContext?.piNative) &&
        (await hasHostedPiEntry(remoteConfig, fs, execService))
      ) {
        // The adapter and native forms add different options to a hosted entry.
        Object.assign(scannedAgent, remote, {
          preserveTransport: true,
          resolvedSetupConfig: remoteConfig,
          resolvedSetupContext: setupContext,
        });
      } else if (
        (!codexLookup || (codexMiss && alias)) &&
        (remoteStatus === "disabled" || remoteStatus === "probe_failed")
      ) {
        checkStatus = remoteStatus;
        if (
          codexMiss &&
          remoteStatus === "probe_failed" &&
          remoteConfig.method === "config-file"
        )
          scannedAgent.failedCheck = {
            kind: "file",
            path: remoteConfig.configPath,
          };
      }
    }
  }
  if (repair && config.method === "cli") {
    if (agent.preserveTransport) {
      const remote = resolveInitAgent(agent, "remote");
      Object.assign(scannedAgent, remote, {
        preserveTransport: true,
        resolvedSetupConfig: getAgentSetupConfig(
          remote,
          fs,
          scope,
          setupContext,
        ),
      });
    }
    const selected = scannedAgent.resolvedSetupConfig;
    if (selected?.method === "cli") {
      const { key } = repair.alias;
      scannedAgent.resolvedSetupConfig = {
        ...selected,
        repair,
        commands: selected.commands.map((cmd) =>
          cmd.args[0] === "mcp" && cmd.args[1] === "remove"
            ? {
                command: cmd.command,
                args: cmd.args.map((arg) => (arg === "githits" ? key : arg)),
              }
            : cmd,
        ),
      };
      checkStatus = "non_canonical";
    }
  }
  // The host add commands address exact names. Use the same user file as
  // hosted setup to replace a single alias instead of adding a second server.
  if (
    alias &&
    scannedAgent.resolvedSetupConfig?.method === "cli" &&
    ((agent.id === "codex-cli" && codexMiss) || agent.id === "amazon-q-cli") &&
    (checkStatus === "non_canonical" || checkStatus === "not_configured")
  ) {
    scannedAgent.resolvedSetupConfig = {
      ...fileConfig(fs, hosts[agent.id], "user"),
      replacedKey: alias,
    };
    checkStatus = "non_canonical";
  }
  if (adapterStatus)
    checkStatus = combineSetupStatuses([adapterStatus, checkStatus]);
  // Keep direct entries, migrations and diagnostics authoritative. Codex may
  // contact its marketplace, so only ask for installed plugins on a miss.
  if (
    consultPlugins &&
    agent.id === "codex-cli" &&
    !scannedAgent.resolvedFileError &&
    checkStatus === "not_configured"
  ) {
    const plugin = await checkCodexGitHitsPlugin(
      execService,
      fs,
      process.env.CODEX_HOME ? getCodexHome(fs) : undefined,
    );
    if (plugin === "timeout") {
      scannedAgent.failedCheck = { kind: "codex-plugin-timeout" };
      checkStatus = "probe_failed";
    } else if (plugin === "configured") {
      scannedAgent.mcpPlugin = "GitHits";
      scannedAgent.setupProfile = "remote";
      scannedAgent.mcpTransport = "http";
      scannedAgent.remoteInstructions = [
        "Open the GitHits plugin in ChatGPT and choose Connect if prompted.",
        REMOTE_MCP_VERIFICATION_INSTRUCTION,
      ];
      checkStatus = "configured";
    }
  }
  if (
    agent.id === "github-copilot-cli" &&
    scope === "project" &&
    config.method === "config-file" &&
    config.configPath !== fs.joinPath(fs.getCwd(), ".mcp.json")
  ) {
    scannedAgent.projectSharedConfigNotice = undefined;
  }
  if (setupContext?.piNative) {
    const command = formatPiExecutable(
      setupContext.command ?? catalog.hosts.pi.binary,
      process.platform,
    );
    scannedAgent.remoteInstructions = [
      `Run \`${command} mcp login GitHits\`.`,
      REMOTE_MCP_VERIFICATION_INSTRUCTION,
    ];
    // Native project setup writes .pi/mcp.json instead of the shared file.
    scannedAgent.projectSharedConfigNotice = undefined;
  }
  scannedAgent.resolvedSetupCheckStatus = checkStatus;
  if (checkStatus === "configured") {
    traceInit(
      `agent:end agent=${agent.id} status=already_configured elapsedMs=${Date.now() - scanStartedAt}`,
    );
    return { status: "already_configured", agent: scannedAgent };
  }
  const status = scannedAgent.resolvedFileError
    ? "probe_failed"
    : checkStatus === "disabled" || checkStatus === "probe_failed"
      ? checkStatus
      : "needs_setup";
  traceInit(
    `agent:end agent=${agent.id} status=${status} elapsedMs=${Date.now() - scanStartedAt}`,
  );
  return { status: "needs_setup", agent: scannedAgent };
}

/**
 * Scan all agents: detect availability and check configuration status.
 * Config-file agents get a pre-check via isAlreadyConfigured().
 * CLI agents with a check retain their detailed setup check result.
 * CLI agents without a check are treated as needsSetup.
 * Agent probes run in parallel while output order remains definition order.
 */
export async function scanAgents(
  definitions: AgentDefinition[],
  fs: FileSystemService,
  execService: ExecService,
  options: ScanAgentsOptions = {},
): Promise<ScanResult> {
  const result: ScanResult = {
    needsSetup: [],
    alreadyConfigured: [],
    notDetected: [],
    unsupported: [],
  };
  let completed = 0;
  const startedAt = Date.now();
  traceInit(
    `scan:start scope=${options.scope ?? "user"} total=${definitions.length}`,
  );

  const outcomes = await Promise.all(
    definitions.map((agent) =>
      scanSingleAgent(
        agent,
        fs,
        execService,
        options.scope ?? "user",
        typeof options.reusePlugins === "boolean"
          ? options.reusePlugins
          : (options.reusePlugins?.includes(agent.id) ?? true),
      ).then((outcome) => {
        completed += 1;
        options.onProgress?.({
          completed,
          total: definitions.length,
          agent: outcome.agent,
        });
        return outcome;
      }),
    ),
  );

  for (const outcome of outcomes) {
    if (outcome.status === "manual_action_required") {
      result.manualSetup ??= [];
      result.manualSetup.push(outcome.agent);
    } else if (outcome.status === "already_configured") {
      result.alreadyConfigured.push(outcome.agent);
    } else if (outcome.status === "needs_setup") {
      result.needsSetup.push(outcome.agent);
    } else if (outcome.status === "unsupported") {
      result.unsupported.push({
        agent: outcome.agent,
        reason: outcome.reason,
      });
    } else {
      result.notDetected.push(outcome.agent);
    }
  }

  traceInit(`scan:end elapsedMs=${Date.now() - startedAt}`);
  return result;
}

/**
 * Build checkbox choices for the agent selection prompt.
 * Detected agents are pre-checked.
 * @deprecated Use scanAgents() instead, which checks configuration status during detection.
 */
export function buildCheckboxChoices(
  definitions: AgentDefinition[],
  detectedIds: string[],
): { name: string; value: string; checked: boolean }[] {
  return definitions.map((agent) => ({
    name: detectedIds.includes(agent.id)
      ? `${agent.name}  (detected)`
      : agent.name,
    value: agent.id,
    checked: detectedIds.includes(agent.id),
  }));
}

function getAmazonQConfig(fs: FileSystemService): ConfigFileSetup {
  return fileConfig(fs, hosts["amazon-q-cli"], "user");
}
function getGeminiConfig(
  fs: FileSystemService,
  remote = false,
): ConfigFileSetup {
  return fileConfig(fs, hosts["gemini-cli"], "user", remote);
}

function remoteSetup(
  agent: AgentDefinition,
  fs: FileSystemService,
  scope: InitSetupScope,
  context?: AgentSetupContext,
): SetupConfig {
  if (agent.id === "pi" && context?.piNative)
    return piNativeConfig(fs, scope, true);
  const host = hosts[agent.id as keyof typeof hosts];
  if (
    (scope === "project" && host.method !== "composite") ||
    (scope === "user" &&
      (host.remoteMethod ?? host.method ?? "config-file") === "config-file")
  )
    return fileConfig(fs, host, scope, true);
  const local = getAgentSetupConfig(agent, fs, scope, context);

  if (local?.method === "composite")
    return {
      ...local,
      steps: local.steps.map((step) =>
        step.method === "config-file"
          ? fileConfig(fs, host, scope, true)
          : step,
      ),
    };
  if (local?.method !== "cli")
    throw new Error("Unsupported remote setup descriptor");
  const commands = local.commands.map((command) => {
    if (command.args[0] !== "mcp" || command.args[1] !== "add") return command;
    return {
      ...command,
      args: [
        "mcp",
        "add",
        "--transport",
        "http",
        "--scope",
        "user",
        "githits",
        DEFAULT_MCP_URL,
      ],
    };
  });
  const check: SetupCheck =
    agent.id === "claude-code"
      ? {
          kind: "file",
          path: resolveClaudeUserConfigPath(fs),
          evaluateContent: (content, onInvalid) =>
            parseClaudeUserMcpState(
              content,
              {
                type: "http",
                url: DEFAULT_MCP_URL,
              },
              onInvalid,
            ).status,
        }
      : configFileCheck(getGeminiConfig(fs, true), {
          alternate: { type: "http", url: DEFAULT_MCP_URL },
        });
  return { ...local, commands, check };
}

/** Shared remote verification step retained in each host's structured metadata. */
export const REMOTE_MCP_VERIFICATION_INSTRUCTION =
  "Open a new agent session and verify that GitHits tools are available.";

/** Grok Build shares Cursor's configuration path and legacy CLI commands. */
export const CURSOR_MCP_UI_INSTRUCTION =
  "On desktop, open Customize > MCPs, select GitHits and follow the sign-in prompts.";
export const GROK_TUI_INSTRUCTION =
  "For the TUI, run `grok inspect` in your shell. If GitHits comes from .cursor/mcp.json, open /mcps, select GitHits and press i to sign in.";
export const CURSOR_MCP_LOGIN_COMMAND = "agent mcp login GitHits";
export const CURSOR_MCP_VERIFICATION_COMMANDS = [
  "agent mcp list",
  "agent mcp list-tools GitHits",
] as const;
export const CURSOR_REMOTE_VERIFICATION_INSTRUCTIONS = [
  `Grok Build manages sign-in for hosted GitHits at ${DEFAULT_MCP_URL}.`,
  CURSOR_MCP_UI_INSTRUCTION,
  GROK_TUI_INSTRUCTION,
  `For the legacy Cursor CLI, sign in with \`${CURSOR_MCP_LOGIN_COMMAND}\` and verify with \`${CURSOR_MCP_VERIFICATION_COMMANDS[0]}\` and \`${CURSOR_MCP_VERIFICATION_COMMANDS[1]}\`.`,
  REMOTE_MCP_VERIFICATION_INSTRUCTION,
] as const;

/** Hosts own native config shapes and the OAuth action shown after configuration. */
function resolveInitAgent(
  agent: AgentDefinition,
  mode: InitSetupMode,
): AgentDefinition {
  const remote = mode === "remote";
  const host = hosts[agent.id as keyof typeof hosts];
  const actions: Record<string, string> = {
    "claude-code": "Open /mcp in Claude Code and authenticate githits.",
    cursor: `${CURSOR_MCP_UI_INSTRUCTION} ${GROK_TUI_INSTRUCTION} For the legacy Cursor CLI, run \`${CURSOR_MCP_LOGIN_COMMAND}\`.`,
    cline:
      "Run `cline mcp` and choose Authorize OAuth for GitHits, or authorize GitHits in the Cline extension under MCP Servers.",
    devin:
      "Run `devin mcp login GitHits` or sign in from Devin Local MCP settings.",
    "github-copilot-cli":
      "Open `/mcp` in GitHub Copilot CLI and sign in to GitHits.",
    "codex-cli": "Run `codex mcp login githits`.",
    "gemini-cli": "Run `/mcp auth githits` in Gemini CLI.",
    "google-antigravity":
      "Open `/mcp` in agy or MCP settings in the Antigravity app and sign in to GitHits.",
    pi: "Run `/mcp-auth GitHits` in Pi.",
    opencode: "Run `opencode mcp auth GitHits`.",
    "kilo-code": "Run `kilo mcp auth GitHits`.",
  };
  const result: AgentDefinition = {
    ...agent,
    setupProfile: remote ? "remote" : "local",
    mcpTransport: remote || host.local === "url" ? "http" : "stdio",
    preserveTransport: mode === "preserve",
    remoteInstructions: [
      actions[agent.id] ??
        `Open ${agent.name}'s MCP settings and use Authenticate/Authorize for GitHits.`,
      REMOTE_MCP_VERIFICATION_INSTRUCTION,
    ],
  };
  if (["claude-code", "github-copilot-cli", "pi"].includes(agent.id))
    result.projectSharedConfigNotice =
      "Claude Code, GitHub Copilot CLI and Pi with pi-mcp-adapter can share .mcp.json. Changes affect every tool using it. When this file exists, Copilot CLI ignores .github/mcp.json in the same folder.";
  if (host.directoryUrl) result.directoryUrl = host.directoryUrl;
  if (remote && !host.directoryUrl) {
    if (host.remoteMethod) result.setupMethod = host.remoteMethod;
    result.getSetupConfig = (fs, context) =>
      remoteSetup(agent, fs, "user", context);
    if (agent.projectSetup?.supported)
      result.projectSetup = {
        supported: true,
        getSetupConfig: (fs, context) =>
          remoteSetup(agent, fs, "project", context),
      };
  }
  return result;
}

/** Resolve init policy without changing legacy definitions used by uninstall. */
export function getInitAgentDefinitions(
  mode: InitSetupMode,
): AgentDefinition[] {
  return agentDefinitions.map((agent) => resolveInitAgent(agent, mode));
}

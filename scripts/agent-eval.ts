import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  chmodSync,
  cpSync,
  existsSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { pathToFileURL } from "node:url";
import {
  GITHITS_GUIDANCE_BLOCK,
  GITHITS_GUIDANCE_MARKER,
} from "../src/commands/init/guidance-assets.ts";
import { mergeManagedBlock } from "../src/commands/init/setup-handlers.ts";
import {
  type CodexEvalConfig,
  loadCodexEvalConfig,
} from "./agent-eval-codex-config.ts";
import {
  type McpProtocolObservation,
  readProtocolObservations,
} from "./agent-eval-mcp-observer.ts";
import {
  type AgentEvalFinalStatus,
  type AgentEvalMetrics,
  type AgentEvalRecordInput,
  adaptAgentUsage,
  buildAgentEvalMetrics,
  deriveEvalScenario,
  type EvalScenario,
  GITHITS_INTENT_FRAGMENT,
  GITHITS_INTENT_FRAGMENT_HASH,
  type IntentProfile,
  LUNA_MODEL,
  type PersistedToolCall,
  unknownAgentUsage,
} from "./agent-eval-metrics.ts";
import {
  killProcessTree,
  PROCESS_KILL_GRACE_MS,
} from "./agent-eval-process.ts";
import {
  assertUniqueWorkloadIds,
  buildRunReportFromMetadata,
  describeEvalBackend,
  evalServiceOrigin,
  formatRunReport,
  workloadIdFromPath,
  writeReportJson,
} from "./agent-eval-report.ts";
import { CANONICAL_SKILL_NAMES } from "./generate-plugin-assets.ts";

export type AgentName = "claude" | "codex" | "opencode";
export type ServerMode = "local" | "published";
export type EvalSurface = "mcp" | "skills";
export type McpProtocol = "legacy" | "modern";
export type GuidanceProfile = "descriptors" | "full";
export type { EvalScenario, IntentProfile } from "./agent-eval-metrics.ts";
export {
  GITHITS_INTENT_FRAGMENT,
  GITHITS_INTENT_FRAGMENT_HASH,
} from "./agent-eval-metrics.ts";
export type CodexReasoningEffort =
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra";
export const CODEX_REPORT_FORMATS = ["json-schema", "prompt-json"] as const;
export type CodexReportFormat = (typeof CODEX_REPORT_FORMATS)[number];
export const DEFAULT_CODEX_MODEL = LUNA_MODEL;
export const DEFAULT_CODEX_REASONING_EFFORT: CodexReasoningEffort = "high";
type RunStatus = "dry-run" | "success" | "failed" | "timeout";

export interface AgentEvalOptions {
  agent: AgentName;
  model?: string;
  codexReportFormat?: CodexReportFormat;
  codexConfigPath?: string;
  codexConfig?: CodexEvalConfig;
  surface: EvalSurface;
  server: ServerMode;
  cliBin?: string;
  mcpProtocol?: McpProtocol;
  guidanceProfile?: GuidanceProfile;
  intentProfile: IntentProfile;
  reasoningEffort?: CodexReasoningEffort;
  experimentalTools: boolean;
  workloads: string[];
  workloadConcurrency: number;
  outDir: string;
  timeoutSeconds: number;
  publishedPackage: string;
  dryRun: boolean;
  repoRoot: string;
  targetRoot: string;
  schemaPath: string;
  reportingPath: string;
}

interface AgentEvalDependencies {
  baseEnv?: NodeJS.ProcessEnv;
  runCommand?: typeof runWithTimeout;
  assertAgentAvailable(agent: AgentName): Promise<void>;
  collectAgentVersions(): Promise<
    [string | undefined, string | undefined, string | undefined]
  >;
}

export interface McpServerConfig {
  mcpServers: {
    githits: {
      command: string;
      args: string[];
      env?: Record<string, string>;
    };
  };
}

type McpLaunch = McpServerConfig["mcpServers"]["githits"];

interface McpProtocolResult {
  requested: McpProtocol;
  observed: McpProtocolObservation[];
  matched: boolean;
}

export interface OpenCodeConfig {
  permission?: {
    task: "deny";
  };
  mcp?: {
    githits?: {
      type: "local";
      command: string[];
      environment?: Record<string, string>;
      enabled: true;
      timeout: number;
    };
  };
}

interface WorkloadRunMetadata {
  id: string;
  path: string;
  status: RunStatus;
  exitCode?: number;
  startupError?: string;
  durationMs?: number;
  timedOut?: boolean;
  startedAt?: string;
  completedAt?: string;
  finalStatus?: AgentEvalFinalStatus;
  scenario?: EvalScenario | null;
  intentProfile: IntentProfile;
  intentFragmentHash: string | null;
  command: string[];
  workspaceDir: string;
  workloadDir: string;
  toolCallCount?: number;
  isolation?: WorkloadIsolationMetadata;
  validationViolations?: EvalValidationViolation[];
  mcpProtocol?: McpProtocolResult;
  experimentalTools: boolean;
  skillInstallation?: SkillInstallationMetadata | EvalSkillInstallationMetadata;
  guidanceInstallation?:
    | GuidanceInstallationMetadata
    | EvalGuidanceInstallationMetadata;
}

export interface GitMetadata {
  branch: string | null;
  sha: string | null;
  dirty: boolean | null;
}

export interface CommandProbeResult {
  stdout: string;
  exitCode: number;
}

export type CommandProbe = (
  command: string,
  args: string[],
  cwd: string,
) => Promise<CommandProbeResult | undefined>;

interface WorkloadRunExecution {
  metadata: WorkloadRunMetadata;
  stdout?: string;
  toolCalls: PersistedToolCall[];
  artifacts: Record<string, string>;
}

export interface ObservedStdoutLine {
  line: string;
  observedAt: string;
}

export interface AgentEvalMetricsExecutionInput
  extends Omit<AgentEvalRecordInput, "usage"> {
  stdout?: string;
  dryRun: boolean;
}

export interface AgentEvalMetricsRunInput {
  runId: string;
  startedAt: string;
  completedAt: string;
  records: AgentEvalMetricsExecutionInput[];
}

const MCP_CONFIG_ENV_KEYS = [
  "GITHITS_API_URL",
  "GITHITS_PUBLIC_API_URL",
  "GITHITS_MCP_URL",
  "GITHITS_CODE_NAV_URL",
  "GITHITS_ENV",
  "GITHITS_AUTH_STORAGE",
  "GITHITS_DISABLE_SKILL_UPDATE",
  "HOME",
  "USERPROFILE",
  "XDG_CONFIG_HOME",
  "APPDATA",
] as const;

interface ExtractedToolCall {
  agent: AgentName;
  server?: string;
  tool: string;
  providerCallId?: string;
  status?: string;
  arguments?: unknown;
  error?: unknown;
  observedAt?: string;
}

export type DiscoveryObservation = "observed" | "not_observed" | "not_exposed";

export interface DiscoveryEvent {
  type: "request" | "result";
  tool: "ToolSearch";
  toolUseId?: string;
  query?: unknown;
  result?: unknown;
}

export interface DiscoveryArtifact {
  status: DiscoveryObservation;
  events: DiscoveryEvent[];
}

interface SkillInstallationMetadataBase {
  sourceDir: string;
  installedDirs: string[];
  cliShim?: string;
  cliMode?: ServerMode;
}

export interface SkillInstallationMetadata
  extends SkillInstallationMetadataBase {
  cliShim: string;
  cliMode: ServerMode;
}

export interface EvalSkillInstallationMetadata
  extends SkillInstallationMetadataBase {}

export interface GuidanceInstallationMetadata {
  instructionPaths: string[];
  skillInstallation: SkillInstallationMetadata;
}

export interface EvalGuidanceInstallationMetadata {
  instructionPaths: string[];
  skillInstallation: EvalSkillInstallationMetadata;
}

interface SkillWorkspacePlan extends SkillInstallationMetadataBase {
  sourceChildren: string[];
}

export interface WorkloadIsolationMetadata {
  root: "<ephemeral>";
  workspace: "workspace";
  home: "home";
  userprofile: "home";
  xdgConfigHome: "config";
  appdata: "appdata";
  temp: "tmp";
}

export type EvalValidationViolation =
  | { category: "external-guidance-read"; path: string }
  | { category: "descriptor-guidance-read"; path: string }
  | { category: "mcp-cli-fallback"; tool: string };

/**
 * Per-workload disposable execution roots. The creator owns directory setup;
 * the caller owns cleanup of `rootDir` after the workload exits.
 */
export interface WorkloadIsolation {
  rootDir: string;
  workspaceDir: string;
  env: Record<string, string>;
  metadata: WorkloadIsolationMetadata;
}

interface ProjectGuidancePlan {
  instructionPaths: string[];
  writes: Array<{ path: string; content: string }>;
}

const PASSTHROUGH_ENV_KEYS = [
  "GITHITS_API_URL",
  "GITHITS_PUBLIC_API_URL",
  "GITHITS_MCP_URL",
  "GITHITS_CODE_NAV_URL",
  "GITHITS_ENV",
  "GITHITS_API_TOKEN",
  "GITHITS_AUTH_STORAGE",
] as const;

const BASE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "XDG_CONFIG_HOME",
  "APPDATA",
  "CODEX_HOME",
  "USER",
  "LOGNAME",
  "USERNAME",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SHELL",
  "LANG",
  "LC_ALL",
  "SECURITYSESSIONID",
  "XPC_FLAGS",
  "XPC_SERVICE_NAME",
  "__CF_USER_TEXT_ENCODING",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "AWS_PROFILE",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "GOOGLE_APPLICATION_CREDENTIALS",
] as const;

const SECRET_PATTERN = /(TOKEN|API_KEY|SECRET|PASSWORD|CREDENTIAL)/i;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function defaultOutDir(repoRoot: string): string {
  return join(repoRoot, ".agent-eval", "runs", timestamp());
}

type TargetRootOptions = Pick<AgentEvalOptions, "repoRoot"> & {
  targetRoot?: string;
};

type CliLaunchOptions = TargetRootOptions &
  Pick<AgentEvalOptions, "server" | "publishedPackage" | "cliBin">;

type McpLaunchOptions = CliLaunchOptions &
  Partial<
    Pick<
      AgentEvalOptions,
      "agent" | "experimentalTools" | "guidanceProfile" | "mcpProtocol"
    >
  >;

function effectiveTargetRoot(options: TargetRootOptions): string {
  return options.targetRoot ?? options.repoRoot;
}

function parsePositiveInteger(value: string, flag: string): number {
  const parsed = Number(value);
  assert(
    Number.isInteger(parsed) && parsed > 0,
    `${flag} must be a positive integer`,
  );
  return parsed;
}

export function parseArgs(
  argv: string[],
  repoRoot = process.cwd(),
): AgentEvalOptions {
  const options: AgentEvalOptions = {
    agent: "claude",
    surface: "mcp",
    server: "local",
    guidanceProfile: undefined,
    intentProfile: "neutral",
    experimentalTools: false,
    workloads: [],
    workloadConcurrency: 1,
    outDir: defaultOutDir(repoRoot),
    timeoutSeconds: 300,
    publishedPackage: "githits@latest",
    dryRun: false,
    repoRoot,
    targetRoot: repoRoot,
    schemaPath: join(repoRoot, "eval", "agentic", "result.schema.json"),
    reportingPath: join(
      repoRoot,
      "eval",
      "agentic",
      "workloads",
      "REPORTING.md",
    ),
  };

  let guidanceProfileExplicit = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--agent": {
        const value = argv[++i];
        assert(
          value === "claude" || value === "codex" || value === "opencode",
          "--agent must be claude, codex, or opencode",
        );
        options.agent = value;
        break;
      }
      case "--server": {
        const value = argv[++i];
        assert(
          value === "local" || value === "published",
          "--server must be local or published",
        );
        options.server = value;
        break;
      }
      case "--cli-bin": {
        const value = argv[++i];
        assert(value && !value.startsWith("--"), "--cli-bin requires a path");
        options.cliBin = resolve(repoRoot, value);
        break;
      }
      case "--surface": {
        const value = argv[++i];
        assert(
          value === "mcp" || value === "skills",
          "--surface must be mcp or skills",
        );
        options.surface = value;
        break;
      }
      case "--mcp-protocol": {
        const value = argv[++i];
        assert(
          value === "legacy" || value === "modern",
          "--mcp-protocol must be legacy or modern",
        );
        options.mcpProtocol = value;
        break;
      }
      case "--model": {
        const value = argv[++i];
        assert(value, "--model requires a model name");
        options.model = value;
        break;
      }
      case "--codex-config": {
        const value = argv[++i];
        assert(
          value && !value.startsWith("--"),
          "--codex-config requires a Codex config file",
        );
        options.codexConfigPath = resolve(repoRoot, value);
        break;
      }
      case "--codex-report-format": {
        const value = argv[++i];
        assert(
          value === "json-schema" || value === "prompt-json",
          "--codex-report-format must be json-schema or prompt-json",
        );
        options.codexReportFormat = value;
        break;
      }
      case "--guidance-profile": {
        const value = argv[++i];
        assert(
          value === "descriptors" || value === "full",
          "--guidance-profile must be descriptors or full",
        );
        options.guidanceProfile = value;
        guidanceProfileExplicit = true;
        break;
      }
      case "--intent-profile": {
        const value = argv[++i];
        assert(
          value === "neutral" || value === "githits",
          "--intent-profile must be neutral or githits",
        );
        options.intentProfile = value;
        break;
      }
      case "--reasoning-effort": {
        const value = argv[++i];
        assert(
          value === "minimal" ||
            value === "low" ||
            value === "medium" ||
            value === "high" ||
            value === "xhigh" ||
            value === "max" ||
            value === "ultra",
          "--reasoning-effort must be minimal, low, medium, high, xhigh, max, or ultra",
        );
        options.reasoningEffort = value;
        break;
      }
      case "--workload": {
        const value = argv[++i];
        assert(value, "--workload requires a path");
        options.workloads.push(value);
        break;
      }
      case "--concurrency": {
        const value = argv[++i];
        assert(
          value !== undefined && !value.startsWith("--"),
          "--concurrency requires a value",
        );
        options.workloadConcurrency = parsePositiveInteger(
          value,
          "--concurrency",
        );
        break;
      }
      case "--out": {
        const value = argv[++i];
        assert(value, "--out requires a path");
        options.outDir = resolve(repoRoot, value);
        break;
      }
      case "--target-root": {
        const value = argv[++i];
        assert(value, "--target-root requires a path");
        options.targetRoot = resolve(repoRoot, value);
        break;
      }
      case "--timeout": {
        const value = argv[++i];
        assert(value, "--timeout requires seconds");
        options.timeoutSeconds = parsePositiveInteger(value, "--timeout");
        break;
      }
      case "--published-package": {
        const value = argv[++i];
        assert(value, "--published-package requires a package spec");
        options.publishedPackage = value;
        break;
      }
      case "--schema": {
        const value = argv[++i];
        assert(value, "--schema requires a path");
        options.schemaPath = resolve(repoRoot, value);
        break;
      }
      case "--reporting": {
        const value = argv[++i];
        assert(value, "--reporting requires a path");
        options.reportingPath = resolve(repoRoot, value);
        break;
      }
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--experimental-tools":
        options.experimentalTools = true;
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (options.workloads.length === 0) {
    options.workloads.push(
      join(repoRoot, "eval", "agentic", "workloads", "express-router.md"),
    );
  }
  validateExperimentalToolsScope(options);
  validateCliBinaryScope(options);
  assert(
    options.mcpProtocol === undefined ||
      (options.surface === "mcp" &&
        options.server === "local" &&
        (options.agent === "claude" || options.agent === "codex")),
    "--mcp-protocol requires --surface mcp --server local and --agent claude or codex",
  );
  if (options.surface === "mcp" && options.guidanceProfile === undefined) {
    options.guidanceProfile = "descriptors";
  }
  validateGuidanceProfileScope(options, guidanceProfileExplicit);
  validateScenarioScope(options);
  assert(
    (!options.codexConfigPath && !options.codexReportFormat) ||
      options.agent === "codex",
    "Codex config/report options require --agent codex",
  );
  if (options.agent === "codex") {
    if (!options.codexConfigPath) {
      options.model ??= DEFAULT_CODEX_MODEL;
      options.reasoningEffort ??= DEFAULT_CODEX_REASONING_EFFORT;
    }
  } else {
    assert(
      options.reasoningEffort === undefined,
      "--reasoning-effort requires --agent codex",
    );
  }
  options.workloads = options.workloads.map((path) => resolve(repoRoot, path));
  return options;
}

function validateCliBinaryScope(
  options: Pick<AgentEvalOptions, "cliBin" | "server" | "experimentalTools">,
): void {
  if (options.cliBin === undefined) return;
  assert(options.server === "local", "--cli-bin requires --server local");
  assert(
    !options.experimentalTools,
    "--experimental-tools requires the TypeScript launcher",
  );
}

export function validateExperimentalToolsScope(
  options: Pick<AgentEvalOptions, "surface" | "server" | "experimentalTools">,
): void {
  assert(
    !options.experimentalTools ||
      (options.surface === "mcp" && options.server === "local"),
    "--experimental-tools requires --surface mcp --server local",
  );
}

export function validateGuidanceProfileScope(
  options: {
    surface: EvalSurface;
    server: ServerMode;
    guidanceProfile?: GuidanceProfile;
  },
  explicit = false,
): void {
  const profile = options.guidanceProfile ?? "descriptors";
  assert(
    options.surface !== "skills" || !explicit,
    "--guidance-profile cannot be used with --surface skills",
  );
  assert(
    profile === "descriptors" ||
      (options.surface === "mcp" && options.server === "local"),
    `--guidance-profile ${profile} requires --surface mcp --server local`,
  );
}

export function validateScenarioScope(options: {
  surface: EvalSurface;
  guidanceProfile?: GuidanceProfile;
  intentProfile?: IntentProfile | null;
}): EvalScenario | null {
  const intentProfile = options.intentProfile ?? "neutral";
  return deriveEvalScenario(
    options.surface,
    options.guidanceProfile,
    intentProfile,
  );
}

function printHelp(): void {
  console.log(`Usage: bun run agent:e2e [options]

Options:
  --agent claude|codex|opencode   Agent to run (default: claude)
  --codex-config <file>       Model settings from a main config; explicit model/effort override defaults
  --codex-report-format <fmt> json-schema (default) or prompt-json; both validate final JSON
  --model <name>                  Agent model name or alias, e.g. sonnet, haiku, gpt-5.4-mini
  --guidance-profile descriptors|full  MCP guidance profile (default: descriptors)
  --intent-profile neutral|githits  Prompt intent profile (default: neutral)
  --reasoning-effort minimal|low|medium|high|xhigh|max|ultra  Codex reasoning effort
  --surface mcp|skills            GitHits access surface under test (default: mcp)
  --server local|published        GitHits source mode: local checkout or published package (default: local)
  --cli-bin <path>                Use a release-built Rust binary in local mode
  --mcp-protocol legacy|modern    Select the local MCP protocol for Claude or Codex
  --workload <path>               Workload markdown path, repeatable
  --concurrency <positive integer> Maximum workloads to run concurrently (default: 1)
  --out <dir>                     Output directory
  --target-root <path>             Target checkout under test (default: measurement root)
  --timeout <seconds>             Per-workload timeout (default: 300)
  --published-package <spec>      Package for published mode (default: githits@latest)
  --experimental-tools            Enable local experimental MCP tools for this run
  --schema <path>                 Result JSON schema path
  --reporting <path>              Reporting contract markdown path
  --dry-run                       Generate artifacts without invoking the agent
`);
}

export function buildMcpConfig(
  options: McpLaunchOptions,
  baseEnv: NodeJS.ProcessEnv = process.env,
): McpServerConfig {
  const command = buildMcpCommand(options, baseEnv);
  return {
    mcpServers: {
      githits: command,
    },
  };
}

function buildGitHitsLaunch(options: CliLaunchOptions): Omit<McpLaunch, "env"> {
  if (options.server === "published") {
    return { command: "npx", args: ["-y", options.publishedPackage] };
  }
  if (options.cliBin !== undefined)
    return { command: options.cliBin, args: [] };
  return {
    command: "bun",
    args: ["run", "--cwd", effectiveTargetRoot(options), "dev"],
  };
}

function buildMcpCommand(
  options: McpLaunchOptions,
  baseEnv: NodeJS.ProcessEnv = process.env,
): McpServerConfig["mcpServers"]["githits"] {
  const env = { ...(buildMcpServerEnv(baseEnv) ?? {}) };
  if (
    options.server === "local" &&
    options.agent === "codex" &&
    options.mcpProtocol === "modern"
  ) {
    env.CODEX_MCP_PROTOCOL_VERSION = "2026-07-28";
  }
  const { command, args } = buildGitHitsLaunch(options);
  return {
    command,
    args: [
      ...args,
      "mcp",
      "start",
      ...(options.server === "local" && options.experimentalTools
        ? ["--experimental-tools"]
        : []),
    ],
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
}

function buildMcpServerEnv(
  baseEnv: NodeJS.ProcessEnv,
): Record<string, string> | undefined {
  const env: Record<string, string> = {};
  for (const key of MCP_CONFIG_ENV_KEYS) {
    const value = baseEnv[key];
    if (value !== undefined) env[key] = value;
  }
  Object.assign(env, effectiveMcpConfigRoots(baseEnv));
  env.GITHITS_DISABLE_SKILL_UPDATE = "1";
  return Object.keys(env).length > 0 ? env : undefined;
}

function effectiveMcpConfigRoots(
  baseEnv: Record<string, string | undefined>,
): Record<string, string> {
  const roots: Record<string, string> = {};
  const xdgConfigHome =
    baseEnv.XDG_CONFIG_HOME ??
    (process.platform === "win32" || baseEnv.HOME === undefined
      ? undefined
      : join(baseEnv.HOME, ".config"));
  if (xdgConfigHome !== undefined) roots.XDG_CONFIG_HOME = xdgConfigHome;

  const appdata =
    baseEnv.APPDATA ??
    (process.platform !== "win32" || baseEnv.USERPROFILE === undefined
      ? undefined
      : join(baseEnv.USERPROFILE, "AppData", "Roaming"));
  if (appdata !== undefined) roots.APPDATA = appdata;
  return roots;
}

function buildCodexMcpEnvVars(
  baseEnv: NodeJS.ProcessEnv,
): string[] | undefined {
  return baseEnv.GITHITS_API_TOKEN === undefined
    ? undefined
    : ["GITHITS_API_TOKEN"];
}

export function buildCodexConfig(
  options: McpLaunchOptions & Pick<AgentEvalOptions, "reasoningEffort">,
  baseEnv: NodeJS.ProcessEnv = process.env,
  command: McpLaunch = buildMcpCommand({ ...options, agent: "codex" }, baseEnv),
): string {
  const envVars = buildCodexMcpEnvVars(baseEnv);
  const lines = options.reasoningEffort
    ? [
        `model_reasoning_effort = ${JSON.stringify(options.reasoningEffort)}`,
        "",
      ]
    : [];
  lines.push(
    "[mcp_servers.githits]",
    "required = true",
    `command = ${JSON.stringify(command.command)}`,
    `args = ${JSON.stringify(command.args)}`,
  );
  if (envVars) lines.push(`env_vars = ${JSON.stringify(envVars)}`);
  if (command.env && Object.keys(command.env).length > 0) {
    lines.push("", "[mcp_servers.githits.env]");
    for (const [key, value] of Object.entries(command.env)) {
      lines.push(`${key} = ${JSON.stringify(value)}`);
    }
  }
  if (options.mcpProtocol) {
    lines.push(
      "",
      "[features]",
      "mcp_connection_sharing = false",
      `mcp_2026_07_28 = ${options.mcpProtocol === "modern"}`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export function buildCodexConfigArgs(
  options: McpLaunchOptions & Pick<AgentEvalOptions, "reasoningEffort">,
  baseEnv: NodeJS.ProcessEnv = process.env,
  command: McpLaunch = buildMcpCommand({ ...options, agent: "codex" }, baseEnv),
): string[] {
  const envVars = buildCodexMcpEnvVars(baseEnv);
  const args = [
    // MCP workloads require GitHits before the first model request. Optional
    // startup can omit its tools when a catalog-backed provider starts quickly.
    "-c",
    "mcp_servers.githits.required=true",
    "-c",
    `mcp_servers.githits.command=${JSON.stringify(command.command)}`,
    "-c",
    `mcp_servers.githits.args=${JSON.stringify(command.args)}`,
  ];
  if (envVars) {
    args.push("-c", `mcp_servers.githits.env_vars=${JSON.stringify(envVars)}`);
  }
  if (options.reasoningEffort) {
    args.push(
      "-c",
      `model_reasoning_effort=${JSON.stringify(options.reasoningEffort)}`,
    );
  }
  if (options.mcpProtocol) {
    args.push(
      "-c",
      "features.mcp_connection_sharing=false",
      "-c",
      `features.mcp_2026_07_28=${options.mcpProtocol === "modern"}`,
    );
  }
  if (command.env) {
    for (const [key, value] of Object.entries(command.env)) {
      args.push(
        "-c",
        `mcp_servers.githits.env.${key}=${JSON.stringify(value)}`,
      );
    }
  }
  return args;
}

export function buildOpenCodeConfig(
  options: McpLaunchOptions,
  baseEnv: NodeJS.ProcessEnv = process.env,
): OpenCodeConfig {
  const command = buildMcpCommand(options, baseEnv);
  return {
    permission: {
      task: "deny",
    },
    mcp: {
      githits: {
        type: "local",
        command: [command.command, ...command.args],
        ...(command.env ? { environment: command.env } : {}),
        enabled: true,
        timeout: 90_000,
      },
    },
  };
}

export function buildOpenCodeSkillsConfig(): OpenCodeConfig {
  return {
    permission: {
      task: "deny",
    },
  };
}

function shQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function writeGitHitsShim(options: CliLaunchOptions, binDir: string): string {
  mkdirSync(binDir, { recursive: true });
  const isWindows = process.platform === "win32";
  const shimPath = join(binDir, isWindows ? "githits.cmd" : "githits");
  const { command, args } = buildGitHitsLaunch(options);
  if (isWindows) {
    const cmdQuote = (value: string): string =>
      `"${value.replaceAll("%", "%%")}"`;
    const cmdLaunch = [command, ...args].map(cmdQuote).join(" ");
    writeFileSync(shimPath, `@echo off\r\n${cmdLaunch} %*\r\n`);
    const psQuote = (value: string): string =>
      `'${value.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
    const psLaunch = [command, ...args].map(psQuote).join(" ");
    writeFileSync(
      join(binDir, "githits.ps1"),
      `\uFEFFif (-not (Get-Command ${psQuote(command)} -ErrorAction SilentlyContinue)) { exit 127 }\r\n& ${psLaunch} @args\r\nexit $LASTEXITCODE\r\n`,
    );
    return shimPath;
  }
  const shLaunch = [command, ...args].map(shQuote).join(" ");
  writeFileSync(shimPath, `#!/bin/sh\nexec ${shLaunch} "$@"\n`);
  chmodSync(shimPath, 0o755);
  return shimPath;
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function assertDirectoryOrAbsent(path: string, description: string): void {
  if (!pathExists(path)) return;
  if (!lstatSync(path).isDirectory()) {
    throw new Error(`Refusing to overwrite ${description}: ${path}`);
  }
}

function assertMissing(path: string, description: string): void {
  if (pathExists(path)) {
    throw new Error(`Refusing to overwrite ${description}: ${path}`);
  }
}

function planSkillsWorkspace(
  options: CliLaunchOptions,
  workspaceDir: string,
  requestedSourceChildren?: string[],
  includeCliShim = true,
): SkillWorkspacePlan {
  const sourceDir = join(effectiveTargetRoot(options), "skills");
  assert(existsSync(sourceDir), `Skills directory not found: ${sourceDir}`);
  const sourceChildren = requestedSourceChildren ?? readdirSync(sourceDir);
  if (requestedSourceChildren) {
    for (const child of requestedSourceChildren) {
      const sourcePath = join(sourceDir, child);
      assert(existsSync(sourcePath), `Skill source not found: ${sourcePath}`);
    }
  }
  const installedDirs = [
    join(workspaceDir, "skills"),
    join(workspaceDir, ".opencode", "skills"),
    join(workspaceDir, ".agents", "skills"),
    join(workspaceDir, ".claude", "skills"),
    join(workspaceDir, ".codex", "skills"),
  ];
  assertDirectoryOrAbsent(workspaceDir, "skill workspace");
  for (const installedDir of installedDirs) {
    assertDirectoryOrAbsent(dirname(installedDir), "skill directory parent");
    assertDirectoryOrAbsent(installedDir, "skill directory");
    for (const child of sourceChildren) {
      assertMissing(join(installedDir, child), "existing GitHits skill path");
    }
  }
  const cliShim = includeCliShim
    ? join(
        workspaceDir,
        ".agent-eval-bin",
        process.platform === "win32" ? "githits.cmd" : "githits",
      )
    : undefined;
  if (cliShim) {
    assertDirectoryOrAbsent(dirname(cliShim), "CLI shim directory");
    assertMissing(cliShim, "existing GitHits CLI shim");
    if (process.platform === "win32") {
      assertMissing(
        join(dirname(cliShim), "githits.ps1"),
        "existing GitHits CLI shim",
      );
    }
  }
  return {
    sourceDir,
    installedDirs,
    ...(cliShim ? { cliShim } : {}),
    ...(includeCliShim ? { cliMode: options.server } : {}),
    sourceChildren,
  };
}

function applySkillWorkspacePlan(
  options: CliLaunchOptions,
  plan: SkillWorkspacePlan,
): SkillInstallationMetadataBase {
  for (const installedDir of plan.installedDirs) {
    mkdirSync(installedDir, { recursive: true });
    for (const child of plan.sourceChildren) {
      cpSync(join(plan.sourceDir, child), join(installedDir, child), {
        recursive: true,
      });
    }
  }
  const cliShim = plan.cliShim
    ? writeGitHitsShim(options, dirname(plan.cliShim))
    : undefined;
  return {
    sourceDir: plan.sourceDir,
    installedDirs: plan.installedDirs,
    ...(cliShim ? { cliShim } : {}),
    ...(plan.cliMode ? { cliMode: plan.cliMode } : {}),
  };
}

export function prepareSkillsWorkspace(
  options: CliLaunchOptions,
  workspaceDir: string,
): SkillInstallationMetadata {
  const installation = applySkillWorkspacePlan(
    options,
    planSkillsWorkspace(options, workspaceDir),
  );
  assert(
    installation.cliShim !== undefined && installation.cliMode !== undefined,
    "Skills workspace plan unexpectedly omitted its CLI shim",
  );
  return installation as SkillInstallationMetadata;
}

function planProjectGuidance(
  workspaceDir: string,
  guidanceBlock: string,
): ProjectGuidancePlan {
  const instructionPaths = [
    join(workspaceDir, "CLAUDE.md"),
    join(workspaceDir, "AGENTS.md"),
  ];
  const writes: Array<{ path: string; content: string }> = [];
  for (const instructionPath of instructionPaths) {
    if (pathExists(instructionPath) && !lstatSync(instructionPath).isFile()) {
      throw new Error(
        `Refusing to overwrite existing project guidance path: ${instructionPath}`,
      );
    }
    const existing = pathExists(instructionPath)
      ? readFileSync(instructionPath, "utf8")
      : "";
    const merged = mergeManagedBlock(
      existing,
      GITHITS_GUIDANCE_MARKER,
      guidanceBlock,
    );
    if (merged.status !== "already_configured") {
      writes.push({ path: instructionPath, content: merged.content });
    }
  }
  return { instructionPaths, writes };
}

export async function loadTargetGuidanceBlock(
  targetRoot: string,
): Promise<string> {
  const modulePath = resolve(
    targetRoot,
    "src",
    "commands",
    "init",
    "guidance-assets.ts",
  );
  assert(
    existsSync(modulePath),
    `Target guidance module not found: ${modulePath}`,
  );
  let guidanceModule: unknown;
  try {
    guidanceModule = await import(pathToFileURL(modulePath).href);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Target guidance module failed to load: ${message}`);
  }
  const guidanceBlock =
    guidanceModule !== null && typeof guidanceModule === "object"
      ? (guidanceModule as { GITHITS_GUIDANCE_BLOCK?: unknown })
          .GITHITS_GUIDANCE_BLOCK
      : undefined;
  assert(
    typeof guidanceBlock === "string" && guidanceBlock.trim().length > 0,
    `Target guidance module has invalid GITHITS_GUIDANCE_BLOCK export: ${modulePath}`,
  );
  return guidanceBlock;
}

function applyProjectGuidance(plan: ProjectGuidancePlan): void {
  for (const write of plan.writes) {
    writeFileSync(write.path, write.content);
  }
}

export function prepareFullGuidanceWorkspace(
  options: Pick<
    AgentEvalOptions,
    "server" | "repoRoot" | "publishedPackage"
  > & { targetRoot?: string },
  workspaceDir: string,
  guidanceBlock?: string,
): GuidanceInstallationMetadata;
export function prepareFullGuidanceWorkspace(
  options: Pick<
    AgentEvalOptions,
    "server" | "repoRoot" | "publishedPackage"
  > & { targetRoot?: string },
  workspaceDir: string,
  guidanceBlock: string | undefined,
  includeCliShim: false,
): EvalGuidanceInstallationMetadata;
export function prepareFullGuidanceWorkspace(
  options: Pick<
    AgentEvalOptions,
    "server" | "repoRoot" | "publishedPackage"
  > & { targetRoot?: string },
  workspaceDir: string,
  guidanceBlock?: string,
  includeCliShim = true,
): GuidanceInstallationMetadata | EvalGuidanceInstallationMetadata {
  const resolvedGuidanceBlock = guidanceBlock ?? GITHITS_GUIDANCE_BLOCK;
  const skillPlan = planSkillsWorkspace(
    options,
    workspaceDir,
    ["githits-mcp"],
    includeCliShim,
  );
  const guidancePlan = planProjectGuidance(workspaceDir, resolvedGuidanceBlock);
  applyProjectGuidance(guidancePlan);
  const installation = {
    instructionPaths: guidancePlan.instructionPaths,
    skillInstallation: applySkillWorkspacePlan(options, skillPlan),
  };
  return installation as
    | GuidanceInstallationMetadata
    | EvalGuidanceInstallationMetadata;
}

export function buildEvalEnv(
  baseEnv: NodeJS.ProcessEnv,
  providerEnvKeys: readonly string[] = [],
  protocolSelection?: Pick<AgentEvalOptions, "agent" | "mcpProtocol">,
): Record<string, string> {
  const env: Record<string, string> = {};

  for (const key of [
    ...BASE_ENV_KEYS,
    ...PASSTHROUGH_ENV_KEYS,
    ...providerEnvKeys,
  ]) {
    const value = baseEnv[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }

  if (protocolSelection?.agent === "claude" && protocolSelection.mcpProtocol) {
    env.MCP_SDK_GENERATION = "v2";
    env.MCP_PROTOCOL_NEGOTIATION =
      protocolSelection.mcpProtocol === "modern" ? "auto" : "legacy";
  }

  env.NO_COLOR = "1";
  return env;
}

const CODEX_HOME_GLOBAL_INSTRUCTION_FILES = [
  "AGENTS.override.md",
  "AGENTS.md",
] as const;

function findCodexHomeGlobalInstruction(directory: string): string | undefined {
  return CODEX_HOME_GLOBAL_INSTRUCTION_FILES.find((name) =>
    pathExists(join(directory, name)),
  );
}

function validateCodexEvalSkills(codexHome: string): void {
  const skillsDir = join(codexHome, "skills");
  if (!existsSync(skillsDir)) return;

  let entries: string[];
  try {
    entries = readdirSync(skillsDir);
  } catch {
    throw new Error("CODEX_HOME skills directory could not be read");
  }
  const unsupportedEntry = entries.find((entry) => entry !== ".system");
  assert(
    unsupportedEntry === undefined,
    `CODEX_HOME skills contains unsupported entry: ${unsupportedEntry}`,
  );
}

export function validateCodexEvalHome(
  baseEnv: NodeJS.ProcessEnv | Record<string, string | undefined>,
): void {
  const codexHome = baseEnv.CODEX_HOME;
  assert(
    codexHome !== undefined && codexHome.length > 0,
    "Codex evals require CODEX_HOME pointing to a dedicated eval home",
  );
  assert(
    isAbsolute(codexHome),
    `CODEX_HOME must be an absolute directory: ${codexHome}`,
  );
  assert(
    existsSync(codexHome) && statSync(codexHome).isDirectory(),
    `CODEX_HOME must be an existing directory: ${codexHome}`,
  );
  const globalInstruction = findCodexHomeGlobalInstruction(codexHome);
  assert(
    globalInstruction === undefined,
    `CODEX_HOME contains global instructions: ${globalInstruction}`,
  );
  validateCodexEvalSkills(codexHome);
}

export function createWorkloadIsolation(
  baseEnv: Record<string, string>,
): WorkloadIsolation {
  const rootDir = mkdtempSync(join(tmpdir(), "githits-agent-eval-isolation-"));
  const workspaceDir = join(rootDir, "workspace");
  const home = join(rootDir, "home");
  const config = join(rootDir, "config");
  const appdata = join(rootDir, "appdata");
  const temp = join(rootDir, "tmp");
  for (const path of [workspaceDir, home, config, appdata, temp]) {
    mkdirSync(path, { recursive: true });
  }
  return {
    rootDir,
    workspaceDir,
    env: {
      ...baseEnv,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: config,
      APPDATA: appdata,
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
    },
    metadata: {
      root: "<ephemeral>",
      workspace: "workspace",
      home: "home",
      userprofile: "home",
      xdgConfigHome: "config",
      appdata: "appdata",
      temp: "tmp",
    },
  };
}

function relativeWorkspacePath(workspaceDir: string, path: string): string {
  return relative(workspaceDir, path).replaceAll("\\", "/") || ".";
}

function persistSkillInstallationMetadata(
  installation: SkillInstallationMetadataBase,
  workspaceDir: string,
): SkillInstallationMetadataBase {
  return {
    sourceDir: "<target>/skills",
    installedDirs: installation.installedDirs.map((path) =>
      relativeWorkspacePath(workspaceDir, path),
    ),
    ...(installation.cliShim
      ? { cliShim: relativeWorkspacePath(workspaceDir, installation.cliShim) }
      : {}),
    ...(installation.cliMode ? { cliMode: installation.cliMode } : {}),
  };
}

function persistGuidanceInstallationMetadata(
  installation: GuidanceInstallationMetadata | EvalGuidanceInstallationMetadata,
  workspaceDir: string,
): EvalGuidanceInstallationMetadata {
  return {
    instructionPaths: installation.instructionPaths.map((path) =>
      relativeWorkspacePath(workspaceDir, path),
    ),
    skillInstallation: persistSkillInstallationMetadata(
      installation.skillInstallation,
      workspaceDir,
    ),
  };
}

export function isolateOpenCodeSkills(env: Record<string, string>): void {
  env.OPENCODE_DISABLE_EXTERNAL_SKILLS = "1";
  env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS = "1";
}

export function collectSecretValues(
  env: Record<string, string>,
  providerEnvKeys: readonly string[] = [],
): string[] {
  const values = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    if (
      (SECRET_PATTERN.test(key) && value.length >= 8) ||
      (providerEnvKeys.includes(key) && value.length > 0) ||
      (key.endsWith("_URL") && /[@?#]/.test(value))
    ) {
      values.add(value);
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

export function collectHostHomeValues(env: Record<string, string>): string[] {
  const values = new Set<string>();
  for (const key of ["HOME", "USERPROFILE"] as const) {
    const value = env[key];
    if (value !== undefined && value.length > 1) values.add(value);
  }
  for (const value of Object.values(effectiveMcpConfigRoots(env))) {
    if (value.length > 1) values.add(value);
  }
  return [...values].sort((a, b) => b.length - a.length);
}

function combineRedactionValues(...valueLists: string[][]): string[] {
  const values = [...new Set(valueLists.flat())];
  const escapedValues = values
    .map((value) => JSON.stringify(value).slice(1, -1))
    .filter((value) => value.length > 0);
  return [...new Set([...values, ...escapedValues])].sort(
    (a, b) => b.length - a.length,
  );
}

export function redactText(text: string, secretValues: string[]): string {
  let redacted = text;
  for (const secret of secretValues) {
    redacted = redacted.split(secret).join("<redacted>");
  }
  return redacted;
}

export function sanitizedEnvSummary(
  env: Record<string, string>,
): Record<string, string> {
  const summary: Record<string, string> = {};
  for (const key of PASSTHROUGH_ENV_KEYS) {
    const value = env[key];
    if (value === undefined) {
      continue;
    }
    if (key.endsWith("_URL")) summary[key] = evalServiceOrigin(value);
    else summary[key] = SECRET_PATTERN.test(key) ? "<redacted>" : value;
  }
  if (env.HOME) summary.HOME = "<inherited>";
  if (env.USERPROFILE) summary.USERPROFILE = "<inherited>";
  if (env.XDG_CONFIG_HOME) summary.XDG_CONFIG_HOME = "<inherited>";
  if (env.APPDATA) summary.APPDATA = "<inherited>";
  return summary;
}

function workloadId(workloadPath: string): string {
  return workloadIdFromPath(workloadPath);
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function redactValue(value: unknown, secretValues: string[]): unknown {
  if (typeof value === "string") {
    return redactText(value, secretValues);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, secretValues));
  }
  if (value !== null && typeof value === "object") {
    const redacted: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      redacted[key] = redactValue(item, secretValues);
    }
    return redacted;
  }
  return value;
}

function redactCommand(command: string[], redactionValues: string[]): string[] {
  return command.map((argument) => redactText(argument, redactionValues));
}

async function commandProbe(
  command: string,
  args: string[],
  cwd: string,
): Promise<CommandProbeResult | undefined> {
  try {
    const proc = Bun.spawn([command, ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    return { stdout, exitCode };
  } catch {
    return undefined;
  }
}

async function commandOutput(
  command: string,
  args: string[],
  cwd: string,
): Promise<string | undefined> {
  const result = await commandProbe(command, args, cwd);
  if (result === undefined || result.exitCode !== 0) return undefined;
  return result.stdout.trim() || undefined;
}

export async function collectGitMetadata(
  repoRoot: string,
  probe: CommandProbe = commandProbe,
): Promise<GitMetadata> {
  const [branch, sha, status] = await Promise.all([
    probe("git", ["branch", "--show-current"], repoRoot),
    probe("git", ["rev-parse", "HEAD"], repoRoot),
    probe("git", ["status", "--porcelain", "--untracked-files=all"], repoRoot),
  ]);
  return {
    branch: branch?.exitCode === 0 ? branch.stdout.trim() || null : null,
    sha: sha?.exitCode === 0 ? sha.stdout.trim() || null : null,
    dirty:
      status === undefined || status.exitCode !== 0
        ? null
        : status.stdout.trim().length > 0,
  };
}

async function claudeVersion(): Promise<string | undefined> {
  return commandOutput("claude", ["--version"], process.cwd());
}

async function codexVersion(): Promise<string | undefined> {
  return commandOutput("codex", ["--version"], process.cwd());
}

async function opencodeVersion(): Promise<string | undefined> {
  return commandOutput("opencode", ["--version"], process.cwd());
}

async function assertClaudeAvailable(): Promise<void> {
  const version = await claudeVersion();
  assert(
    version,
    "claude CLI not found or not executable. Install Claude Code before running live agent evals.",
  );
}

async function assertCodexAvailable(): Promise<void> {
  const version = await codexVersion();
  assert(
    version,
    "codex CLI not found or not executable. Install Codex before running live agent evals.",
  );
}

async function assertOpenCodeAvailable(): Promise<void> {
  const version = await opencodeVersion();
  assert(
    version,
    "opencode CLI not found or not executable. Install OpenCode before running live agent evals.",
  );
}

async function assertAgentAvailable(agent: AgentName): Promise<void> {
  if (agent === "claude") {
    await assertClaudeAvailable();
  } else if (agent === "codex") {
    await assertCodexAvailable();
  } else {
    await assertOpenCodeAvailable();
  }
}

async function collectAgentVersions(): Promise<
  [string | undefined, string | undefined, string | undefined]
> {
  return Promise.all([claudeVersion(), codexVersion(), opencodeVersion()]);
}

const DEFAULT_AGENT_EVAL_DEPENDENCIES: AgentEvalDependencies = {
  assertAgentAvailable,
  collectAgentVersions,
};

function extractFinalJson(stdout: string): unknown | undefined {
  const lines = stdout.split("\n").filter((line) => line.trim().length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line) continue;
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      const message = event.message;
      if (message !== null && typeof message === "object") {
        const text = extractTextFromContent(
          (message as Record<string, unknown>).content,
        );
        if (text) {
          const parsed = parseJsonFromText(text);
          if (parsed !== undefined) return parsed;
        }
      }
      const candidates = [
        event.result,
        event.message,
        event.content,
        event.text,
        event.part,
      ];
      for (const candidate of candidates) {
        if (typeof candidate === "string") {
          const parsed = parseJsonFromText(candidate);
          if (parsed !== undefined) return parsed;
        }
        if (candidate !== null && typeof candidate === "object") {
          const text = (candidate as Record<string, unknown>).text;
          if (typeof text === "string") {
            const parsed = parseJsonFromText(text);
            if (parsed !== undefined) return parsed;
          }
        }
      }
      if (event.status || event.answer) {
        return event;
      }
    } catch {
      try {
        return JSON.parse(line);
      } catch {
        // Continue scanning older lines.
      }
    }
  }
  return undefined;
}

function extractTextFromContent(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts = content.flatMap((item): string[] => {
    if (item === null || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    return record.type === "text" && typeof record.text === "string"
      ? [record.text]
      : [];
  });
  return parts.length > 0 ? parts.join("\n") : undefined;
}

function extractClaudeToolCalls(
  event: Record<string, unknown>,
  observedAt?: string,
): ExtractedToolCall[] {
  const message = event.message;
  if (message === null || typeof message !== "object") return [];
  const content = (message as Record<string, unknown>).content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((item): ExtractedToolCall[] => {
    if (item === null || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (record.type !== "tool_use" || typeof record.name !== "string")
      return [];
    const match = record.name.match(/^mcp__(.+)__(.+)$/);
    if (!match) return [];
    const server = match[1];
    const tool = match[2];
    if (!server || !tool) return [];
    return [
      {
        agent: "claude",
        server,
        tool,
        status: "started",
        arguments: record.input,
        ...(observedAt ? { observedAt } : {}),
      },
    ];
  });
}

function extractCodexToolCall(
  event: Record<string, unknown>,
  observedAt?: string,
): ExtractedToolCall | undefined {
  const item = event.item;
  if (item === null || typeof item !== "object") return undefined;
  const record = item as Record<string, unknown>;
  if (record.type !== "mcp_tool_call" || typeof record.tool !== "string") {
    return undefined;
  }
  const providerCallId =
    typeof record.id === "string" && record.id.length > 0
      ? record.id
      : undefined;
  return {
    agent: "codex",
    server: typeof record.server === "string" ? record.server : undefined,
    tool: record.tool,
    ...(providerCallId ? { providerCallId } : {}),
    status: typeof record.status === "string" ? record.status : undefined,
    arguments: record.arguments,
    error: record.error,
    ...(observedAt ? { observedAt } : {}),
  };
}

function extractOpenCodeToolCall(
  event: Record<string, unknown>,
  observedAt?: string,
): ExtractedToolCall | undefined {
  if (event.type !== "tool_use") return undefined;
  const part = event.part;
  if (part === null || typeof part !== "object") return undefined;
  const record = part as Record<string, unknown>;
  if (record.type !== "tool" || typeof record.tool !== "string") {
    return undefined;
  }
  const match = record.tool.match(/^githits_(.+)$/);
  if (!match?.[1]) return undefined;
  const state =
    record.state !== null && typeof record.state === "object"
      ? (record.state as Record<string, unknown>)
      : undefined;
  const outputError = extractJsonEnvelopeError(state?.output);
  return {
    agent: "opencode",
    server: "githits",
    tool: match[1],
    status: typeof state?.status === "string" ? state.status : undefined,
    arguments: state?.input,
    error: state?.error ?? outputError,
    ...(observedAt ? { observedAt } : {}),
  };
}

function extractJsonEnvelopeError(output: unknown): unknown | undefined {
  if (typeof output !== "string") return undefined;
  const parsed = parseJsonFromText(output);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  return typeof record.error === "string" && typeof record.code === "string"
    ? record
    : undefined;
}

function commandStringFromArgv(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  const parts = value.filter(
    (item): item is string => typeof item === "string",
  );
  if (parts.length === 0) return undefined;
  return parts.join(" ");
}

function collectCommandStrings(value: unknown): string[] {
  if (value === null || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectCommandStrings(item));
  }
  const commands: string[] = [];
  for (const [key, item] of Object.entries(value)) {
    if (
      (key === "command" || key === "cmd" || key === "shell_command") &&
      typeof item === "string"
    ) {
      commands.push(item);
    }
    if ((key === "argv" || key === "args") && Array.isArray(item)) {
      const command = commandStringFromArgv(item);
      if (command) commands.push(command);
    }
    commands.push(...collectCommandStrings(item));
  }
  return commands;
}

function stripShellQuoting(value: string): string {
  return value.replace(/["']/g, "");
}

function commandPartsAfterGitHits(command: string): string[] | undefined {
  const normalized = stripShellQuoting(command).replace(/\s+/g, " ").trim();
  const githits = normalized.match(/(?:^|\s)githits\s+(.+)$/);
  if (githits?.[1]) return githits[1].split(" ");
  const windowsLauncher = normalized.match(
    /(?:^|\s|[/\\])githits\.(?:[cC][mM][dD]|[pP][sS]1|[eE][xX][eE])\s+(.+)$/,
  );
  if (windowsLauncher?.[1]) return windowsLauncher[1].split(" ");
  const npx = normalized.match(/(?:^|\s)npx\s+-y\s+githits(?:@\S+)?\s+(.+)$/);
  if (npx?.[1]) return npx[1].split(" ");
  const bunDev = normalized.match(/(?:^|\s)bun\s+run\s+.*\s+dev\s+(.+)$/);
  if (bunDev?.[1]) return bunDev[1].split(" ");
  return undefined;
}

function cliToolNameFromCommand(command: string): string | undefined {
  const parts = commandPartsAfterGitHits(command);
  if (!parts) return undefined;
  const positional = parts.filter((part) => !part.startsWith("-"));
  const [first, second] = positional;
  if (!first) return undefined;
  if (first === "example") return "get_example";
  if (first === "feedback") return "feedback";
  if (first === "search") return "search";
  if (first === "search-status") return "search_status";
  if (first === "resolve") return "resolve_target";
  if (["list", "read", "grep", "research", "vulns"].includes(first))
    return first;
  if (first === "code" && second) return `code_${second.replace(/-/g, "_")}`;
  if (first === "docs" && second) return `docs_${second.replace(/-/g, "_")}`;
  if (first === "pkg" && second) return `pkg_${second.replace(/-/g, "_")}`;
  return undefined;
}

function extractCliToolCalls(
  event: Record<string, unknown>,
  agent: AgentName,
  observedAt?: string,
): ExtractedToolCall[] {
  const commands = collectCommandStrings(event);
  const item = event.item;
  const providerCallId =
    agent === "codex" &&
    item !== null &&
    typeof item === "object" &&
    typeof (item as Record<string, unknown>).id === "string" &&
    ((item as Record<string, unknown>).id as string).length > 0
      ? ((item as Record<string, unknown>).id as string)
      : undefined;
  const itemStatus =
    agent === "codex" &&
    item !== null &&
    typeof item === "object" &&
    typeof (item as Record<string, unknown>).status === "string"
      ? ((item as Record<string, unknown>).status as string)
      : undefined;
  const seen = new Set<string>();
  return commands.flatMap((command): ExtractedToolCall[] => {
    const tool = cliToolNameFromCommand(command);
    if (!tool) return [];
    const key = `${tool}\0${command}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [
      {
        agent,
        server: "githits-cli",
        tool,
        ...(providerCallId ? { providerCallId } : {}),
        status: itemStatus ?? "started",
        arguments: { command },
        ...(observedAt ? { observedAt } : {}),
      },
    ];
  });
}

export function extractToolCalls(
  stdout: string | readonly ObservedStdoutLine[],
  agent: AgentName,
): ExtractedToolCall[] {
  const calls: ExtractedToolCall[] = [];
  const lines: Array<{ line: string; observedAt?: string }> =
    typeof stdout === "string"
      ? stdout.split("\n").map((line) => ({ line }))
      : stdout.map(({ line, observedAt }) => ({ line, observedAt }));
  for (const { line, observedAt } of lines) {
    if (line.trim().length === 0) continue;
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (agent === "claude") {
        calls.push(...extractCliToolCalls(event, agent, observedAt));
        calls.push(...extractClaudeToolCalls(event, observedAt));
      } else if (agent === "codex") {
        calls.push(...extractCliToolCalls(event, agent, observedAt));
        const call = extractCodexToolCall(event, observedAt);
        if (call) calls.push(call);
      } else {
        calls.push(...extractCliToolCalls(event, agent, observedAt));
        const call = extractOpenCodeToolCall(event, observedAt);
        if (call) calls.push(call);
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return calls;
}

const GUIDANCE_REFERENCE_KEYS = new Set([
  "command",
  "cmd",
  "shell_command",
  "argv",
  "args",
  "path",
  "file",
  "file_path",
  "filename",
  "target",
]);

function collectGuidanceReferenceStrings(
  value: unknown,
  key?: string,
): string[] {
  if (typeof value === "string") {
    return key !== undefined && GUIDANCE_REFERENCE_KEYS.has(key) ? [value] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectGuidanceReferenceStrings(item, key));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([entryKey, item]) =>
      collectGuidanceReferenceStrings(item, entryKey),
    );
  }
  return [];
}

function redactExternalGuidancePath(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const segments = normalized
    .split("/")
    .filter(
      (segment) => segment.length > 0 && segment !== "." && segment !== "..",
    );
  const guidanceRootIndex = segments.findIndex(
    (segment) =>
      segment === "skills" ||
      segment === ".agents" ||
      segment === ".claude" ||
      segment === ".codex",
  );
  const suffix =
    guidanceRootIndex >= 0
      ? segments.slice(guidanceRootIndex).join("/")
      : segments.at(-1);
  return suffix ? `<external>/.../${suffix}` : "<external>/unknown";
}

function externalGuidancePaths(value: string): string[] {
  const paths: string[] = [];
  const pattern =
    /(?:[A-Za-z]:[\\/]|\\\\|\/|~\/|\$[A-Za-z_][A-Za-z0-9_]*\/|\.\.?[\\/]|(?:[A-Za-z0-9_.-]+[\\/])+)[^"'`\s),;]*?(?:AGENTS|CLAUDE|GEMINI|SKILL)\.md|(?:^|[\s"'`(=])(?:AGENTS|CLAUDE|GEMINI|SKILL)\.md/gi;
  for (const match of value.matchAll(pattern)) {
    const path = match[0]?.replace(/^[\s"'`(=]+/, "");
    // rg --files globs select filenames without reading guidance contents.
    // Stop at shell operators/substitutions so subsequent reads remain checked.
    const prefix = value.slice(0, match.index + match[0].length - path.length);
    if (
      /(?:^|[\s"'])rg\s+--files(?=\s)[^;&|()`\n$<>]*\s(?:-g\s+|--glob(?:\s+|=))["']?$/.test(
        prefix,
      )
    )
      continue;
    if (path) paths.push(path);
  }
  return paths;
}

function pathInsideDirectory(path: string, directory: string): boolean {
  const isWindowsAbsolutePath = /^[A-Za-z]:[\\/]|^\\\\/.test(path);
  if (
    /^~[\\/]|^\$[A-Za-z_][A-Za-z0-9_]*[\\/]/.test(path) ||
    (isWindowsAbsolutePath && process.platform !== "win32")
  )
    return false;
  const { resolvedPath, resolvedDirectory } = resolveGuidancePaths(
    path,
    directory,
  );
  const relativePath = relative(resolvedDirectory, resolvedPath);
  return (
    relativePath !== "" &&
    !relativePath.startsWith("..") &&
    !isAbsolute(relativePath) &&
    !/^[A-Za-z]:[\\/]/.test(relativePath)
  );
}

function resolveGuidancePaths(
  path: string,
  directory: string,
): { resolvedPath: string; resolvedDirectory: string } {
  const normalizedPath = path.replaceAll("\\", "/");
  const resolvedDirectory = resolve(directory);
  const resolvedPath = isAbsolute(normalizedPath)
    ? resolve(normalizedPath)
    : resolve(directory, normalizedPath);
  try {
    return {
      resolvedDirectory: realpathSync(resolvedDirectory),
      resolvedPath: realpathSync(resolvedPath),
    };
  } catch {
    return { resolvedDirectory, resolvedPath };
  }
}

function relativeGuidancePath(path: string, directory: string): string {
  const { resolvedPath, resolvedDirectory } = resolveGuidancePaths(
    path,
    directory,
  );
  return relative(resolvedDirectory, resolvedPath)
    .replaceAll("\\", "/")
    .replace(/^\.\//, "");
}

export function extractEvalValidationViolations(
  stdout: string,
  options: Pick<AgentEvalOptions, "surface" | "guidanceProfile">,
  workspaceDir: string,
  agent: AgentName,
): EvalValidationViolation[] {
  const violations: EvalValidationViolation[] = [];
  const externalPaths = new Set<string>();
  const descriptorPaths = new Set<string>();
  for (const line of stdout.split("\n")) {
    if (line.trim().length === 0) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    for (const value of collectGuidanceReferenceStrings(event)) {
      for (const path of externalGuidancePaths(value)) {
        if (!pathInsideDirectory(path, workspaceDir)) {
          externalPaths.add(path);
        } else if (
          options.surface === "mcp" &&
          (options.guidanceProfile ?? "descriptors") === "descriptors"
        ) {
          descriptorPaths.add(path);
        }
      }
    }
  }
  for (const path of [...externalPaths].sort()) {
    violations.push({
      category: "external-guidance-read",
      path: redactExternalGuidancePath(path),
    });
  }
  for (const path of [...descriptorPaths].sort()) {
    violations.push({
      category: "descriptor-guidance-read",
      path: `<workspace>/${relativeGuidancePath(path, workspaceDir)}`,
    });
  }
  if (options.surface === "mcp") {
    const cliTools = new Set<string>();
    for (const call of extractToolCalls(stdout, agent)) {
      if (call.server === "githits-cli") cliTools.add(call.tool);
    }
    for (const tool of [...cliTools].sort()) {
      violations.push({ category: "mcp-cli-fallback", tool });
    }
  }
  return violations;
}

function claudeMessageContent(event: Record<string, unknown>): unknown[] {
  const message = event.message;
  if (message === null || typeof message !== "object") return [];
  const content = (message as Record<string, unknown>).content;
  return Array.isArray(content) ? content : [];
}

export function extractDiscoveryEvents(
  stdout: string,
  agent: AgentName,
): DiscoveryArtifact {
  if (agent !== "claude") {
    return { status: "not_exposed", events: [] };
  }

  const events: DiscoveryEvent[] = [];
  const toolSearchIds = new Set<string>();
  for (const line of stdout.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      for (const item of claudeMessageContent(event)) {
        if (item === null || typeof item !== "object") continue;
        const record = item as Record<string, unknown>;
        if (record.type === "tool_use" && record.name === "ToolSearch") {
          const toolUseId =
            typeof record.id === "string" ? record.id : undefined;
          if (toolUseId) toolSearchIds.add(toolUseId);
          events.push({
            type: "request",
            tool: "ToolSearch",
            ...(toolUseId ? { toolUseId } : {}),
            query: record.input,
          });
          continue;
        }
        if (
          record.type === "tool_result" &&
          typeof record.tool_use_id === "string" &&
          toolSearchIds.has(record.tool_use_id)
        ) {
          events.push({
            type: "result",
            tool: "ToolSearch",
            toolUseId: record.tool_use_id,
            result: record.content,
          });
        }
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return {
    status: events.length > 0 ? "observed" : "not_observed",
    events,
  };
}

function parseJsonFromText(text: string): unknown | undefined {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Continue to fenced JSON extraction.
  }

  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (!fence?.[1]) {
    return undefined;
  }
  try {
    return JSON.parse(fence[1].trim());
  } catch {
    return undefined;
  }
}

export function isValidAgentReport(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const report = value as Record<string, unknown>;
  const allowedKeys = new Set(["status", "answer", "confidence"]);
  if (Object.keys(report).some((key) => !allowedKeys.has(key))) {
    return false;
  }
  return (
    (report.status === "success" ||
      report.status === "failure" ||
      report.status === "inconclusive") &&
    typeof report.answer === "string" &&
    (report.confidence === "high" ||
      report.confidence === "medium" ||
      report.confidence === "low")
  );
}

export async function readObservedStdout(
  stream: ReadableStream<Uint8Array>,
  observe: () => string = () => new Date().toISOString(),
): Promise<{ stdout: string; lines: ObservedStdoutLine[] }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const lines: ObservedStdoutLine[] = [];
  let stdout = "";
  let pending = "";

  const consume = (text: string): void => {
    stdout += text;
    pending += text;
    while (true) {
      const newline = pending.indexOf("\n");
      if (newline < 0) return;
      lines.push({
        line: pending.slice(0, newline),
        observedAt: observe(),
      });
      pending = pending.slice(newline + 1);
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      consume(decoder.decode(value, { stream: true }));
    }
    consume(decoder.decode());
    if (pending.length > 0) {
      lines.push({ line: pending, observedAt: observe() });
    }
    return { stdout, lines };
  } finally {
    reader.releaseLock();
  }
}

export async function runWithTimeout(
  command: string[],
  cwd: string,
  env: Record<string, string>,
  timeoutSeconds: number,
): Promise<{
  stdout: string;
  stderr: string;
  exitCode?: number;
  timedOut: boolean;
  observedStdoutLines?: ObservedStdoutLine[];
}> {
  const proc = Bun.spawn(command, {
    cwd,
    env,
    detached: process.platform !== "win32",
    stdout: "pipe",
    stderr: "pipe",
  });
  let timedOut = false;
  let cleanupPromise: Promise<void> | undefined;
  const signalHandlers = new Map<"SIGINT" | "SIGTERM", () => void>();
  const removeSignalHandlers = (): void => {
    for (const [signal, handler] of signalHandlers) {
      process.removeListener(signal, handler);
    }
    signalHandlers.clear();
  };
  const forwardSignal = (signal: "SIGINT" | "SIGTERM"): void => {
    removeSignalHandlers();
    void killProcessTree(proc, signal).finally(() => {
      process.kill(process.pid, signal);
    });
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const handler = (): void => forwardSignal(signal);
    signalHandlers.set(signal, handler);
    process.once(signal, handler);
  }

  const timer = setTimeout(() => {
    timedOut = true;
    cleanupPromise = (async () => {
      await killProcessTree(proc, "SIGTERM");
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          void killProcessTree(proc, "SIGKILL").finally(resolve);
        }, PROCESS_KILL_GRACE_MS);
      });
    })();
  }, timeoutSeconds * 1_000);

  try {
    const [observed, stderr, exitCode] = await Promise.all([
      readObservedStdout(proc.stdout),
      new Response(proc.stderr).text(),
      proc.exited.catch(() => undefined),
    ]);
    clearTimeout(timer);
    if (cleanupPromise !== undefined) await cleanupPromise;
    return {
      stdout: observed.stdout,
      stderr,
      exitCode,
      timedOut,
      observedStdoutLines: observed.lines,
    };
  } finally {
    clearTimeout(timer);
    if (cleanupPromise !== undefined) await cleanupPromise;
    removeSignalHandlers();
  }
}

export function buildClaudeCommand(
  prompt: string,
  mcpConfigPath: string | undefined,
  model?: string,
  surface: EvalSurface = "mcp",
  guidanceProfile: GuidanceProfile = "descriptors",
): string[] {
  const command = [
    "claude",
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "bypassPermissions",
    "--no-session-persistence",
  ];
  if (surface === "mcp" || surface === "skills") {
    assert(mcpConfigPath, `${surface} surface requires an MCP config path`);
    command.splice(3, 0, "--mcp-config", mcpConfigPath, "--strict-mcp-config");
  }
  if (surface === "mcp") {
    if (guidanceProfile === "full") {
      command.push("--setting-sources", "project");
    } else {
      command.push("--disable-slash-commands");
    }
  } else if (surface === "skills") {
    command.push("--setting-sources", "project");
  }
  if (model) command.push("--model", model);
  return command;
}

/**
 * Codex on Windows discovers the real profile's `~/.agents/skills` even with
 * an isolated HOME/USERPROFILE. Descriptor-only runs must not load installed
 * GitHits guidance, so they disable the canonical skills by name. Workspace
 * skill installs for full-guidance and skills-surface runs stay enabled.
 */
export const CODEX_DISABLED_GITHITS_SKILLS = `skills.config=[${CANONICAL_SKILL_NAMES.map(
  (name) => `{name=${JSON.stringify(name)},enabled=false}`,
).join(",")}]`;

export function buildCodexCommand(
  prompt: string,
  workspaceDir: string,
  finalMessagePath: string,
  schemaPath: string,
  options: McpLaunchOptions &
    Pick<
      AgentEvalOptions,
      | "model"
      | "reasoningEffort"
      | "codexConfig"
      | "codexReportFormat"
      | "guidanceProfile"
    > & { surface?: EvalSurface },
  baseEnv: NodeJS.ProcessEnv = process.env,
  mcpLaunch?: McpLaunch,
): string[] {
  const command = [
    "codex",
    "exec",
    "--cd",
    workspaceDir,
    "--skip-git-repo-check",
    "--ephemeral",
    "--json",
    "--output-last-message",
    finalMessagePath,
  ];
  if (options.codexReportFormat !== "prompt-json") {
    command.push("--output-schema", schemaPath);
  }
  command.push("--dangerously-bypass-approvals-and-sandbox");
  for (const feature of ["apps", "plugins", "remote_plugin"] as const) {
    command.push("--disable", feature);
  }
  if (options.codexConfig) command.push(...options.codexConfig.configArgs);
  if (options.surface !== "skills") {
    if ((options.guidanceProfile ?? "descriptors") === "descriptors") {
      // Codex otherwise probes absent skill files via shell even when disabled by name.
      command.push(
        "--disable",
        "shell_tool",
        "-c",
        CODEX_DISABLED_GITHITS_SKILLS,
      );
    }
    command.splice(2, 0, ...buildCodexConfigArgs(options, baseEnv, mcpLaunch));
    command.push("--ignore-rules");
    command.push("--ignore-user-config");
  } else {
    command.push("--ignore-user-config");
    if (options.reasoningEffort) {
      command.push(
        "-c",
        `model_reasoning_effort=${JSON.stringify(options.reasoningEffort)}`,
      );
    }
  }
  if (options.model) command.push("-m", options.model);
  command.push(prompt);
  return command;
}

export function buildOpenCodeCommand(
  prompt: string,
  workspaceDir: string,
  options: Pick<AgentEvalOptions, "model"> & { surface?: EvalSurface },
): string[] {
  const command = [
    "opencode",
    "run",
    "--format",
    "json",
    "--dangerously-skip-permissions",
    "--dir",
    workspaceDir,
  ];
  if (options.model) command.push("--model", options.model);
  command.push(prompt);
  return command;
}

function buildAgentCommand(
  options: AgentEvalOptions,
  prompt: string,
  workspaceDir: string,
  mcpConfigPath: string,
  codexFinalPath: string,
  baseEnv: NodeJS.ProcessEnv,
  mcpLaunch: McpLaunch,
): string[] {
  if (options.agent === "claude") {
    return buildClaudeCommand(
      prompt,
      mcpConfigPath,
      options.model,
      options.surface,
      options.guidanceProfile,
    );
  }
  if (options.agent === "codex") {
    return buildCodexCommand(
      prompt,
      workspaceDir,
      codexFinalPath,
      options.schemaPath,
      options,
      baseEnv,
      mcpLaunch,
    );
  }
  return buildOpenCodeCommand(prompt, workspaceDir, options);
}

export function buildAgentEvalMetricsArtifact(
  input: AgentEvalMetricsRunInput,
): AgentEvalMetrics {
  const records: AgentEvalRecordInput[] = input.records.map(
    ({ stdout, dryRun, ...record }) => {
      const resolvedModel =
        record.agent === "claude" && !dryRun
          ? observedClaudeModel(stdout ?? "")
          : record.resolvedModel;
      const model = resolvedModel ?? record.requestedModel ?? undefined;
      return {
        ...record,
        resolvedModel,
        usage: dryRun
          ? unknownAgentUsage(record.agent, model, "dry_run_no_telemetry")
          : adaptAgentUsage(stdout ?? "", record.agent, model),
      };
    },
  );
  return buildAgentEvalMetrics({
    runId: input.runId,
    startedAt: input.startedAt,
    completedAt: input.completedAt,
    records,
  });
}

/** Claude's init event identifies the model selected for the session. */
function observedClaudeModel(stdout: string): string | null {
  const models = new Set<string>();
  for (const line of stdout.split("\n")) {
    try {
      const event = JSON.parse(line) as Record<string, unknown> | null;
      if (
        event?.type === "system" &&
        event.subtype === "init" &&
        typeof event.model === "string" &&
        /^[\w.:/-]+$/.test(event.model)
      ) {
        models.add(event.model);
      }
    } catch {
      // Ignore non-JSON lines emitted by the CLI.
    }
  }
  return models.size === 1 ? ([...models][0] ?? null) : null;
}

const WORKLOAD_ARTIFACTS = [
  ["prompt", "prompt.md"],
  ["mcpConfig", "mcp.json"],
  ["codexConfig", "codex-config.toml"],
  ["codexFinal", "codex-final.txt"],
  ["openCodeConfig", "opencode.json"],
  ["stdout", "stdout.json"],
  ["stderr", "stderr.txt"],
  ["toolCalls", "tool-calls.json"],
  ["discoveryEvents", "discovery-events.json"],
  ["mcpProtocol", "mcp-protocol.json"],
  ["final", "final.json"],
  ["invalidFinal", "invalid-final.json"],
  ["dryRun", "dry-run.json"],
  ["skillInstallation", "skill-installation.json"],
  ["guidanceInstallation", "guidance-installation.json"],
  ["isolationViolations", "isolation-violations.json"],
] as const;

function existingWorkloadArtifacts(
  runDir: string,
  workloadDir: string,
): Record<string, string> {
  const artifacts: Record<string, string> = {};
  for (const [key, name] of WORKLOAD_ARTIFACTS) {
    const path = join(workloadDir, name);
    if (existsSync(path) && lstatSync(path).isFile()) {
      artifacts[key] = relative(runDir, path).replaceAll("\\", "/");
    }
  }
  return artifacts;
}

function redactPersistedRuntimeConfigs(
  paths: string[],
  redactionValues: string[],
): void {
  for (const path of paths) {
    if (existsSync(path) && lstatSync(path).isFile()) {
      writeFileSync(
        path,
        redactText(readFileSync(path, "utf8"), redactionValues),
      );
    }
  }
}

export function buildEvalPrompt(
  workloadText: string,
  reportingText: string,
  intentProfile: IntentProfile = "neutral",
): string {
  const workloadPrompt = workloadText.trimEnd();
  const reportingPrompt = reportingText.trim();
  const intentPrompt =
    intentProfile === "githits" ? `\n\n${GITHITS_INTENT_FRAGMENT}` : "";
  return `${workloadPrompt}${intentPrompt}\n\n${reportingPrompt}\n`;
}

/** Codex reports provider failures on JSONL stdout and launch failures on stderr. */
function codexStartupError(
  result: Awaited<ReturnType<typeof runWithTimeout>>,
  redactions: string[],
): string {
  let message: string | undefined;
  for (const line of result.stdout.split("\n")) {
    const event = parseJsonFromText(line) as
      | { type?: string; error?: { message?: unknown }; message?: unknown }
      | undefined;
    const detail =
      event?.type === "turn.failed"
        ? event.error?.message
        : event?.type === "error"
          ? event.message
          : undefined;
    if (typeof detail === "string" && detail.trim()) message = detail;
  }
  const reason = result.timedOut
    ? "timed out"
    : `exit ${result.exitCode ?? "unknown"}`;
  const stderr = result.stderr
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line && !line.startsWith("Reading additional input from stdin."),
    )
    .at(-1);
  const detail = redactText(message ?? stderr ?? "", redactions)
    .replace(/\bBearer\s+\S+|\bsk-[\w-]+|https?:\/\/\S+/gi, "<redacted>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
  return detail ? `${reason}: ${detail}` : reason;
}

async function runWorkload(
  options: AgentEvalOptions,
  workloadPath: string,
  runDir: string,
  env: Record<string, string>,
  mcpConfig: McpServerConfig,
  secretValues: string[],
  hostHomeValues: string[],
  targetGit: GitMetadata,
  runCommand: typeof runWithTimeout,
  guidanceBlock?: string,
): Promise<WorkloadRunExecution> {
  assert(existsSync(workloadPath), `Workload not found: ${workloadPath}`);
  assert(
    existsSync(options.reportingPath),
    `Reporting contract not found: ${options.reportingPath}`,
  );
  const id = workloadId(workloadPath);
  const workloadDir = join(runDir, "workloads", id);
  const isolation = createWorkloadIsolation(env);
  const workspaceDir = isolation.workspaceDir;
  const observationPath = join(isolation.rootDir, "mcp-protocol.jsonl");
  const originalLaunch = mcpConfig.mcpServers.githits;
  const mcpLaunch: McpLaunch = options.mcpProtocol
    ? {
        ...originalLaunch,
        command: "bun",
        args: [
          "run",
          join(options.repoRoot, "scripts", "agent-eval-mcp-observer.ts"),
          observationPath,
          originalLaunch.command,
          ...originalLaunch.args,
        ],
      }
    : originalLaunch;
  const mcpConfigPath = join(workloadDir, "mcp.json");
  const codexConfigPath = join(workloadDir, "codex-config.toml");
  const openCodeConfigPath = join(workloadDir, "opencode.json");
  const runtimeConfigRedactionValues = combineRedactionValues(
    secretValues,
    hostHomeValues,
  );

  try {
    mkdirSync(workloadDir, { recursive: true });
    const prompt = buildEvalPrompt(
      readFileSync(workloadPath, "utf8"),
      readFileSync(options.reportingPath, "utf8"),
      options.intentProfile,
    );
    const codexFinalPath = join(workloadDir, "codex-final.txt");
    const workspaceOpenCodeConfigPath = join(workspaceDir, "opencode.json");
    writeFileSync(
      join(workloadDir, "prompt.md"),
      redactText(prompt, secretValues),
    );
    const guidanceInstallation =
      options.guidanceProfile === "full"
        ? prepareFullGuidanceWorkspace(
            options,
            workspaceDir,
            guidanceBlock,
            false,
          )
        : undefined;
    const skillInstallation =
      options.surface === "skills"
        ? prepareSkillsWorkspace(options, workspaceDir)
        : guidanceInstallation?.skillInstallation;
    if (options.surface === "mcp") {
      writeJson(mcpConfigPath, { mcpServers: { githits: mcpLaunch } });
      writeFileSync(codexConfigPath, buildCodexConfig(options, env, mcpLaunch));
      const openCodeConfig = buildOpenCodeConfig(options, env);
      writeJson(openCodeConfigPath, openCodeConfig);
      writeJson(workspaceOpenCodeConfigPath, openCodeConfig);
    } else {
      writeJson(mcpConfigPath, { mcpServers: {} });
      const openCodeConfig = buildOpenCodeSkillsConfig();
      writeJson(openCodeConfigPath, openCodeConfig);
      writeJson(workspaceOpenCodeConfigPath, openCodeConfig);
    }
    if (skillInstallation) {
      writeJson(
        join(workloadDir, "skill-installation.json"),
        persistSkillInstallationMetadata(skillInstallation, workspaceDir),
      );
    }
    if (guidanceInstallation) {
      writeJson(
        join(workloadDir, "guidance-installation.json"),
        persistGuidanceInstallationMetadata(guidanceInstallation, workspaceDir),
      );
    }

    const command = buildAgentCommand(
      options,
      prompt,
      workspaceDir,
      mcpConfigPath,
      codexFinalPath,
      env,
      mcpLaunch,
    );
    const workloadEnv = { ...isolation.env };
    if (options.agent === "opencode") {
      isolateOpenCodeSkills(workloadEnv);
    }
    if (skillInstallation?.cliShim) {
      workloadEnv.PATH = `${dirname(skillInstallation.cliShim)}${workloadEnv.PATH ? `${delimiter}${workloadEnv.PATH}` : ""}`;
    }
    const metadataBase = {
      id,
      path: workloadPath,
      guidanceProfile: options.guidanceProfile,
      scenario: validateScenarioScope(options),
      intentProfile: options.intentProfile,
      intentFragmentHash:
        options.intentProfile === "githits"
          ? GITHITS_INTENT_FRAGMENT_HASH
          : null,
      model: options.model,
      reasoningEffort: options.reasoningEffort,
      ...(options.agent === "codex"
        ? { codexReportFormat: options.codexReportFormat ?? "json-schema" }
        : {}),
      ...(options.codexConfig
        ? { codexConfig: options.codexConfig.metadata }
        : {}),
      command,
      workspaceDir: "<ephemeral>",
      isolation: isolation.metadata,
      workloadDir,
      measurementRoot: options.repoRoot,
      targetRoot: effectiveTargetRoot(options),
      targetGit,
      experimentalTools: options.experimentalTools,
      ...(skillInstallation
        ? {
            skillInstallation: persistSkillInstallationMetadata(
              skillInstallation,
              workspaceDir,
            ),
          }
        : {}),
      ...(guidanceInstallation
        ? {
            guidanceInstallation: persistGuidanceInstallationMetadata(
              guidanceInstallation,
              workspaceDir,
            ),
          }
        : {}),
    };
    const persistedMetadata = {
      ...metadataBase,
      command: redactCommand(
        metadataBase.command,
        runtimeConfigRedactionValues,
      ),
    };

    if (options.dryRun) {
      writeJson(
        join(workloadDir, "dry-run.json"),
        redactValue(persistedMetadata, secretValues),
      );
      writeJson(join(workloadDir, "discovery-events.json"), {
        status: options.agent === "claude" ? "not_observed" : "not_exposed",
        events: [],
      });
      return {
        metadata: { ...metadataBase, status: "dry-run" },
        toolCalls: [],
        artifacts: existingWorkloadArtifacts(runDir, workloadDir),
      };
    }

    const startedAt = new Date().toISOString();
    const started = Date.now();
    const result = await runCommand(
      command,
      workspaceDir,
      workloadEnv,
      options.timeoutSeconds,
    );
    const durationMs = Date.now() - started;
    const completedAt = new Date().toISOString();
    let mcpProtocol: McpProtocolResult | undefined;
    if (options.mcpProtocol) {
      const observed = existsSync(observationPath)
        ? readProtocolObservations(readFileSync(observationPath, "utf8"))
        : [];
      mcpProtocol = {
        requested: options.mcpProtocol,
        observed,
        matched:
          observed.length === 1 && observed[0]?.mode === options.mcpProtocol,
      };
      writeJson(join(workloadDir, "mcp-protocol.json"), mcpProtocol);
    }

    writeFileSync(
      join(workloadDir, "stdout.json"),
      redactText(result.stdout, secretValues),
    );
    writeFileSync(
      join(workloadDir, "stderr.txt"),
      redactText(result.stderr, secretValues),
    );

    const toolCalls = extractToolCalls(
      result.observedStdoutLines ?? result.stdout,
      options.agent,
    );
    writeJson(
      join(workloadDir, "tool-calls.json"),
      redactValue(toolCalls, secretValues),
    );
    writeJson(
      join(workloadDir, "discovery-events.json"),
      redactValue(
        extractDiscoveryEvents(result.stdout, options.agent),
        secretValues,
      ),
    );
    const validationViolations = extractEvalValidationViolations(
      result.stdout,
      options,
      workspaceDir,
      options.agent,
    );
    if (validationViolations.length > 0) {
      writeJson(
        join(workloadDir, "isolation-violations.json"),
        redactValue(validationViolations, secretValues),
      );
    }

    const finalJson = extractFinalJson(result.stdout);
    const codexFinalText = existsSync(codexFinalPath)
      ? readFileSync(codexFinalPath, "utf8")
      : undefined;
    if (codexFinalText !== undefined) {
      writeFileSync(
        join(workloadDir, "codex-final.txt"),
        redactText(codexFinalText, secretValues),
      );
    }
    const reportJson =
      options.agent === "codex" && codexFinalText !== undefined
        ? parseJsonFromText(codexFinalText)
        : finalJson;
    const validFinalJson = isValidAgentReport(reportJson);
    if (validFinalJson) {
      writeJson(
        join(workloadDir, "final.json"),
        redactValue(reportJson, secretValues),
      );
    } else if (reportJson !== undefined) {
      writeJson(
        join(workloadDir, "invalid-final.json"),
        redactValue(reportJson, secretValues),
      );
    }

    const status: RunStatus = result.timedOut
      ? "timeout"
      : result.exitCode === 0 &&
          validFinalJson &&
          validationViolations.length === 0 &&
          (mcpProtocol?.matched ?? true)
        ? "success"
        : "failed";

    const finalStatus =
      validFinalJson &&
      reportJson !== null &&
      typeof reportJson === "object" &&
      !Array.isArray(reportJson) &&
      typeof (reportJson as Record<string, unknown>).status === "string"
        ? ((reportJson as Record<string, unknown>)
            .status as AgentEvalFinalStatus)
        : undefined;

    return {
      metadata: {
        ...metadataBase,
        status,
        exitCode: result.exitCode,
        ...(options.agent === "codex" &&
        status !== "success" &&
        toolCalls.length === 0
          ? {
              startupError: codexStartupError(
                result,
                runtimeConfigRedactionValues,
              ),
            }
          : {}),
        durationMs,
        timedOut: result.timedOut,
        startedAt,
        completedAt,
        ...(finalStatus ? { finalStatus } : {}),
        toolCallCount: toolCalls.length,
        ...(mcpProtocol ? { mcpProtocol } : {}),
        ...(validationViolations.length > 0 ? { validationViolations } : {}),
      },
      stdout: result.stdout,
      toolCalls: toolCalls.map(
        ({ tool, server, providerCallId, status, error, observedAt }) => ({
          tool,
          server,
          ...(providerCallId ? { providerCallId } : {}),
          status,
          error,
          ...(observedAt ? { observedAt } : {}),
        }),
      ),
      artifacts: existingWorkloadArtifacts(runDir, workloadDir),
    };
  } finally {
    redactPersistedRuntimeConfigs(
      [mcpConfigPath, codexConfigPath, openCodeConfigPath],
      runtimeConfigRedactionValues,
    );
    rmSync(isolation.rootDir, { recursive: true, force: true });
  }
}

async function runWorkloadsWithConcurrency(
  workloads: readonly string[],
  concurrency: number,
  execute: (workload: string) => Promise<WorkloadRunExecution>,
): Promise<WorkloadRunExecution[]> {
  const results = new Array<WorkloadRunExecution>(workloads.length);
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < workloads.length) {
      const index = nextIndex;
      nextIndex += 1;
      const workload = workloads[index];
      assert(workload, "missing workload");
      results[index] = await execute(workload);
    }
  };
  const workers = Array.from(
    { length: Math.min(concurrency, workloads.length) },
    () => worker(),
  );
  await Promise.all(workers);
  return results;
}

export async function runAgentEval(
  options: AgentEvalOptions,
  dependencies: AgentEvalDependencies = DEFAULT_AGENT_EVAL_DEPENDENCIES,
): Promise<void> {
  validateCliBinaryScope(options);
  let cliBinSha256: string | undefined;
  if (options.cliBin !== undefined) {
    assert(
      isAbsolute(options.cliBin) &&
        statSync(options.cliBin, { throwIfNoEntry: false })?.isFile(),
      "--cli-bin must point to an existing executable file",
    );
    try {
      accessSync(options.cliBin, fsConstants.X_OK);
    } catch {
      throw new Error("--cli-bin must point to an executable file");
    }
    cliBinSha256 = createHash("sha256")
      .update(readFileSync(options.cliBin))
      .digest("hex");
  }
  if (options.codexConfigPath) {
    options = {
      ...options,
      codexConfig: loadCodexEvalConfig(options.codexConfigPath),
    };
  }
  if (options.codexConfig) {
    assert(options.agent === "codex", "--codex-config requires --agent codex");
    const profile = options.codexConfig;
    options = {
      ...options,
      codexConfig: profile,
      model: options.model ?? profile.model,
      reasoningEffort:
        options.reasoningEffort ??
        profile.reasoningEffort ??
        DEFAULT_CODEX_REASONING_EFFORT,
    };
  }
  assert(
    Number.isInteger(options.workloadConcurrency) &&
      options.workloadConcurrency > 0,
    "workloadConcurrency must be a positive integer",
  );
  validateScenarioScope(options);
  assert(
    existsSync(options.schemaPath),
    `Schema not found: ${options.schemaPath}`,
  );
  mkdirSync(options.outDir, { recursive: true });
  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  assertUniqueWorkloadIds(options.workloads);
  if (options.surface === "mcp" && options.guidanceProfile === undefined) {
    options.guidanceProfile = "descriptors";
  }
  validateGuidanceProfileScope(options);
  if (options.agent !== "codex") {
    assert(
      options.reasoningEffort === undefined,
      "reasoning effort is only supported for Codex evals",
    );
  }
  const providerEnvKeys = options.codexConfig
    ? [options.codexConfig.envKey]
    : [];
  const env = buildEvalEnv(
    dependencies.baseEnv ?? process.env,
    providerEnvKeys,
    { agent: options.agent, mcpProtocol: options.mcpProtocol },
  );
  if (
    options.agent === "codex" &&
    (!options.dryRun || env.CODEX_HOME !== undefined)
  ) {
    validateCodexEvalHome(env);
  }
  const secretValues = combineRedactionValues(
    collectSecretValues(env, providerEnvKeys),
  );
  const hostHomeValues = collectHostHomeValues(env);
  const runtimeConfigRedactionValues = combineRedactionValues(
    secretValues,
    hostHomeValues,
  );
  const guidanceBlock =
    options.guidanceProfile === "full"
      ? await loadTargetGuidanceBlock(effectiveTargetRoot(options))
      : undefined;
  const mcpConfig = buildMcpConfig(options, env);

  if (!options.dryRun) {
    await dependencies.assertAgentAvailable(options.agent);
  }

  const versionsPromise: Promise<
    [string | undefined, string | undefined, string | undefined]
  > = options.dryRun
    ? Promise.resolve([undefined, undefined, undefined])
    : dependencies.collectAgentVersions();
  const [git, [claude, codex, opencode]] = await Promise.all([
    collectGitMetadata(effectiveTargetRoot(options)),
    versionsPromise,
  ]);
  const claudeSkills =
    options.agent === "claude" &&
    options.surface === "skills" &&
    options.server === "local"
      ? {
          provider:
            env.CLAUDE_CODE_USE_BEDROCK || env.CLAUDE_CODE_USE_VERTEX
              ? "other"
              : "anthropic",
          measurementGit: await collectGitMetadata(options.repoRoot),
          reportingContractSha256: createHash("sha256")
            .update(readFileSync(options.reportingPath))
            .digest("hex"),
          resultSchemaSha256: createHash("sha256")
            .update(readFileSync(options.schemaPath))
            .digest("hex"),
        }
      : undefined;

  const workloadExecutions = await runWorkloadsWithConcurrency(
    options.workloads,
    options.workloadConcurrency,
    (workload) =>
      runWorkload(
        options,
        workload,
        options.outDir,
        env,
        mcpConfig,
        secretValues,
        hostHomeValues,
        git,
        dependencies.runCommand ?? runWithTimeout,
        guidanceBlock,
      ),
  );
  const completedAt = new Date().toISOString();
  const workloadResults = workloadExecutions.map(
    (execution) => execution.metadata,
  );

  const envSummary = sanitizedEnvSummary(env);
  const backend = describeEvalBackend({
    server: options.server,
    cliBin: options.cliBin,
    env: envSummary,
  });
  const runMetadata = {
    runId,
    startedAt,
    completedAt,
    agent: options.agent,
    model: options.model,
    ...(options.agent === "codex"
      ? { codexReportFormat: options.codexReportFormat ?? "json-schema" }
      : {}),
    ...(options.codexConfig
      ? { codexConfig: options.codexConfig.metadata }
      : {}),
    surface: options.surface,
    server: options.server,
    ...(options.cliBin !== undefined
      ? {
          cliBin: redactText(options.cliBin, runtimeConfigRedactionValues),
          cliBinSha256,
        }
      : {}),
    ...(options.mcpProtocol ? { mcpProtocol: options.mcpProtocol } : {}),
    guidanceProfile: options.guidanceProfile,
    scenario: validateScenarioScope(options),
    intentProfile: options.intentProfile,
    intentFragmentHash:
      options.intentProfile === "githits" ? GITHITS_INTENT_FRAGMENT_HASH : null,
    reasoningEffort: options.reasoningEffort,
    experimentalTools: options.experimentalTools,
    ...(claudeSkills ? { claudeSkills } : {}),
    publishedPackage: options.publishedPackage,
    dryRun: options.dryRun,
    timeoutSeconds: options.timeoutSeconds,
    workloadConcurrency: options.workloadConcurrency,
    repoRoot: options.repoRoot,
    measurementRoot: options.repoRoot,
    targetRoot: effectiveTargetRoot(options),
    schemaPath: options.schemaPath,
    reportingPath: options.reportingPath,
    git,
    claudeVersion: claude,
    codexVersion: codex,
    opencodeVersion: opencode,
    env: envSummary,
    ...(backend ? { backend } : {}),
    workloads: workloadResults,
  };

  const persistedRunMetadata = {
    ...runMetadata,
    workloads: runMetadata.workloads.map((workload) => ({
      ...workload,
      command: redactCommand(workload.command, runtimeConfigRedactionValues),
    })),
  };
  writeJson(
    join(options.outDir, "run.json"),
    redactValue(persistedRunMetadata, secretValues),
  );

  writeJson(join(options.outDir, "summary.json"), {
    status: workloadResults.some(
      (result) => result.status === "failed" || result.status === "timeout",
    )
      ? "failed"
      : options.dryRun
        ? "dry-run"
        : "success",
    workloads: workloadResults.map(
      ({ id, status, exitCode, durationMs, timedOut }) => ({
        id,
        status,
        exitCode,
        durationMs,
        timedOut,
      }),
    ),
  });

  const agentVersion =
    options.agent === "claude"
      ? claude
      : options.agent === "codex"
        ? codex
        : opencode;
  const metrics = buildAgentEvalMetricsArtifact({
    runId,
    startedAt,
    completedAt,
    records: workloadExecutions.map(
      ({ metadata, stdout, toolCalls, artifacts }) => ({
        workloadId: metadata.id,
        requestedModel: options.model ?? null,
        resolvedModel: null,
        agent: options.agent,
        agentVersion: agentVersion ?? null,
        reasoningEffort: options.reasoningEffort ?? null,
        surface: options.surface,
        server: options.server,
        guidanceProfile: options.guidanceProfile ?? null,
        scenario: validateScenarioScope(options),
        intentProfile: options.intentProfile,
        intentFragmentHash:
          options.intentProfile === "githits"
            ? GITHITS_INTENT_FRAGMENT_HASH
            : null,
        experimentalTools: options.experimentalTools,
        publishedPackage:
          options.server === "local" ? null : options.publishedPackage,
        targetGit: git,
        startedAt: metadata.startedAt ?? null,
        completedAt: metadata.completedAt ?? null,
        durationMs: metadata.durationMs ?? null,
        processStatus: metadata.status,
        finalStatus: metadata.finalStatus ?? null,
        exitCode: metadata.exitCode ?? null,
        timedOut: metadata.timedOut ?? null,
        toolCalls,
        artifacts,
        stdout,
        dryRun: options.dryRun,
      }),
    ),
  });
  writeJson(
    join(options.outDir, "metrics.json"),
    redactValue(metrics, secretValues),
  );
  const report = buildRunReportFromMetadata(options.outDir, {
    ...runMetadata,
    git,
  });
  writeReportJson(options.outDir, report);
  console.log(formatRunReport(report).trimEnd());
}

async function main(): Promise<void> {
  const repoRoot = process.cwd();
  const options = parseArgs(process.argv.slice(2), repoRoot);
  if (!isAbsolute(options.outDir)) {
    options.outDir = resolve(repoRoot, options.outDir);
  }
  await runAgentEval(options);
}

if (import.meta.main) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  });
}

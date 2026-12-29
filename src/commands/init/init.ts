import { ServiceUrlConfigError } from "@githits/core-internal";
import {
  colorize,
  colorizeBrand,
  colorizeTerminal,
  error as errorFmt,
  shouldUseColors,
  success,
  type TerminalColor,
  warning,
} from "@githits/mcp/internal";
import { ExitPromptError } from "@inquirer/core";
import type { Command } from "commander";
import {
  createInitAuthDependencies,
  type InitAuthOptions,
  readStagedSignIn,
  type StagedSignIn,
} from "../../container.js";
import {
  AuthConfigError,
  invalidStorageMessage,
  overrideProblem,
  overrideStatus,
} from "../../services/auth-config.js";
import { formatSettingsPath } from "../../services/config-diagnostics.js";
import type { ExecService } from "../../services/exec-service.js";
import { ExecServiceImpl } from "../../services/exec-service.js";
import type { FileSystemService } from "../../services/filesystem-service.js";
import { FileSystemServiceImpl } from "../../services/filesystem-service.js";
import {
  KeychainReadTimeoutError,
  rethrowKeychainReadTimeout,
} from "../../services/keyring-service.js";
import { AuthStoragePolicyError } from "../../services/mode-aware-file-auth-storage.js";
import type {
  CheckboxChoice,
  PromptService,
  SelectChoice,
} from "../../services/prompt-service.js";
import { PromptServiceImpl } from "../../services/prompt-service.js";
import type {
  LoginDependencies,
  LoginFlowResult,
  LoginOutput,
} from "../login.js";
import { loginFlow } from "../login.js";
import {
  addOAuthCallbackOptions,
  type OAuthCallbackOptions,
} from "../oauth-callback-options.js";
import {
  type AgentDefinition,
  agentDefinitions,
  agentServerName,
  type CompositeSetup,
  type ConfigFileSetup,
  CURSOR_MCP_LOGIN_COMMAND,
  CURSOR_MCP_UI_INSTRUCTION,
  CURSOR_MCP_VERIFICATION_COMMANDS,
  CURSOR_REMOTE_VERIFICATION_INSTRUCTIONS,
  detectAgentAvailability,
  GITHITS_MCP_INVOCATION,
  GROK_TUI_INSTRUCTION,
  getAgentSetupConfig,
  getInitAgentDefinitions,
  hostPluginReason,
  type InitSetupMode,
  type InitSetupScope,
  type ManagedBlockSetup,
  piNativeConfig,
  projectConfigFiles,
  REMOTE_MCP_VERIFICATION_INSTRUCTION,
  recheckProjectFile,
  resolveConfigLocation,
  type ScanProgress,
  type ScanResult,
  type SetupConfig,
  type SetupStep,
  type SkillSetup,
  scanAgents,
  userConfigFile,
  userRemovalPaths,
} from "./agent-definitions.js";
import { findClaudeGitHitsPlugin } from "./claude-plugin.js";
import { CODEX_PLUGIN_LIST_COMMAND } from "./codex-plugin.js";
import { getVSCodeHome, relativeCodexHome } from "./config-homes.js";
import {
  GITHITS_CLI_GUIDANCE_BLOCK,
  GITHITS_CLI_VSCODE_INSTRUCTIONS_HEADER,
  GITHITS_GUIDANCE_BLOCK,
  GITHITS_GUIDANCE_MARKER,
  GITHITS_MCP_SKILL_NAME,
  GITHITS_SKILL_CATALOG,
  GITHITS_SKILL_SOURCE_PATHS,
  GITHITS_VSCODE_INSTRUCTIONS_HEADER,
  GUIDANCE_SKILL_TARGETS,
  getSkillFilePaths,
  HISTORICAL_GUIDANCE_SKILL_TARGETS,
  SHARED_AGENTS_SKILL_ROOT,
} from "./guidance-assets.js";
import {
  codexOverrideNotice,
  containsGuidance,
  guidanceBase,
  partitionGuidance,
  removableSkillFiles,
  resolveGuidanceInstructionPath,
  unprotectedGuidance,
} from "./guidance-paths.js";
import { runHostAuthentication } from "./host-auth.js";
import {
  CHANGE_VERB_WIDTH,
  type ChangeRow,
  changeRowColumnWidths,
  DEFAULT_INIT_PROSE_WIDTH,
  describeConfigAsUnchanged,
  formatCliCommand,
  formatConfigPath,
  formatPiExecutable,
  type RemovalRecovery,
  renderChangeRows,
  restoreHomePrefix,
  type SetupChange,
  type UninstallChange,
  wrapInitProse,
} from "./setup-format.js";
import {
  absentForRemoval,
  dispatchSetupCheck,
  executeCliSetup,
  executeCliUninstall,
  executeCompositeSetup,
  executeConfigFileSetup,
  executeConfigFileUninstall,
  executeManagedBlockSetup,
  executeManagedBlockUninstall,
  executeSkillSetup,
  executeSkillUninstall,
  type FileProblem,
  fileProblemMessage,
  getConfigUninstallCheckStatus,
  isSetupAlreadyConfigured,
  linkProblem,
  type SetupResult,
} from "./setup-handlers.js";

/** Options for the init command */
export interface InitOptions extends OAuthCallbackOptions {
  /** Skip all prompts, configure all detected agents */
  yes?: boolean;
  remote?: boolean;
  local?: boolean;
  /** Skip the login step */
  skipLogin?: boolean;
  /** Scan supported agents without installing anything */
  detectAgents?: boolean;
  /** Comma-separated agent IDs to install non-interactively */
  installAgents?: string;
  /** Emit machine-readable output for staged non-interactive modes */
  json?: boolean;
  /** Configure GitHits for the current project */
  project?: boolean;
  /** Install supporting GitHits skill and instruction guidance */
  guidance?: boolean;
}

/** Options for the init uninstall command */
export interface InitUninstallOptions {
  /** Skip all prompts, uninstall from all configured agents */
  yes?: boolean;
  /** Remove project-level MCP from the current directory */
  project?: boolean;
  /** Keep GitHits skill and managed instruction guidance */
  keepGuidance?: boolean;
}

export interface InitLoginDependencies extends LoginDependencies {
  hasValidToken?: boolean;
  envApiToken?: string;
  unsavedRefresh?: string;
}

export interface InitLoginDependencyOptions {
  refreshFailureMode?: InitAuthOptions["refreshFailureMode"];
}

type InitContainerFactory = (
  options?: InitAuthOptions,
) => Promise<InitLoginDependencies>;

/**
 * Create the policy-bearing container used only by the immediately following
 * init login flow. Do not reuse these dependencies for later authenticated API
 * work because interactive init may intentionally treat a stored refresh
 * failure as unauthenticated.
 */
export async function createInitLoginDependencies(
  options: InitLoginDependencyOptions = {},
  containerFactory: InitContainerFactory = createInitAuthDependencies,
): Promise<InitLoginDependencies> {
  let unsavedRefresh: string | undefined;
  const deps = await containerFactory({
    ...options,
    onUnsavedRefresh: (reason) => {
      unsavedRefresh = reason;
    },
  });
  return unsavedRefresh ? { ...deps, unsavedRefresh } : deps;
}

/** Dependencies for the init command */
export interface InitDependencies {
  fileSystemService: FileSystemService;
  promptService: PromptService;
  execService: ExecService;
  readStagedSignIn?: () => Promise<StagedSignIn>;
  /** Factory to create auth deps for the login step. Omit to skip login. */
  createLoginDeps?: (
    options?: InitLoginDependencyOptions,
  ) => Promise<InitLoginDependencies>;
  /** Whether this invocation can safely prompt on stdin/stdout. */
  isInteractive?: boolean;
}

/** Tracks per-agent setup outcome for the summary */
interface AgentOutcome {
  unconfirmed?: boolean;
  retryCommand?: string;
  id: string;
  name: string;
  status:
    | "success"
    | "already_configured"
    | "failed"
    | "skipped"
    | "manual_action_required";
  manualAction?: { url: string; instructions: string[] };
  message?: string;
  /** Why an already configured tool needed no setup, such as a plugin. */
  reason?: string;
  /** Paths written / commands run, for display and `--json` auditing. */
  changes?: SetupChange[];
}

interface GuidanceOutcome {
  notice?: string;
  retryCommand?: string;
  status: "success" | "already_configured" | "failed" | "skipped";
  message?: string;
  changes?: SetupChange[];
}

type StagedAgentStatus =
  | "disabled"
  | "probe_failed"
  | "manual_action_required"
  | "needs_setup"
  | "already_configured"
  | "unsupported_project_config"
  | "not_detected";

type StagedGuidanceStatus =
  | "needs_setup"
  | "already_configured"
  | "not_supported"
  | "not_requested"
  | "not_applicable";

interface StagedAgentEntry {
  setupProfile?: "remote" | "local";
  transport?: "stdio" | "http";
  manualAction?: { url: string; instructions: string[] };
  verificationInstructions?: string[];
  sharedConfigNotice?: string;
  id: string;
  name: string;
  status: StagedAgentStatus;
  guidanceStatus: StagedGuidanceStatus;
  reason?: string;
}

interface StagedDetection {
  setupProfile: InitSetupMode;
  manualActionIds: string[];
  entries: StagedAgentEntry[];
  installableIds: string[];
  actionableIds: string[];
  guidanceRequested: boolean;
}

/** Tracks per-agent uninstall outcome for the summary */
interface AgentUninstallOutcome {
  checkRecovery?: "before" | "after" | "listed" | RemovalRecovery;
  invalidUtf8?: boolean;
  id: string;
  name: string;
  status: "removed" | "not_configured" | "failed";
  message?: string;
  warnings?: string[];
  /** Paths/commands removed or found already absent, for display. */
  changes?: UninstallChange[];
}

interface GuidanceUninstallOutcome {
  removedTargets: number;
  status: "removed" | "not_configured" | "failed" | "skipped";
  changes?: UninstallChange[];
  failures?: GuidanceUninstallFailure[];
  /** Selected target paths skipped because tools may still need them. */
  protectedCount?: number;
  keptLinks?: string[];
}

interface GuidanceUninstallFailure {
  manual?: boolean;
  reason: string;
}

type UninstallInspectionResult =
  | "configured"
  | "not_configured"
  | {
      status: "failed";
      message: string;
      invalidUtf8?: boolean;
    };

interface UninstallScanResult {
  configured: (typeof agentDefinitions)[number][];
  notConfigured: (typeof agentDefinitions)[number][];
  failed: AgentUninstallOutcome[];
}

interface ProjectUninstallPlan {
  configRemovals: UninstallEntry[];
}

interface ProjectUninstallFailure {
  retry?: boolean;
  path: string;
  reason: string;
}

interface ProjectUninstallSummary {
  removed: number;
  failed: ProjectUninstallFailure[];
}

const PROJECT_CONFIG_ROW_LABEL = "GitHits project config";
const LEGACY_PROJECT_MARKER_ROW_LABEL = "Legacy project setup marker";
const PROJECT_UNINSTALL_LABEL_WIDTH = Math.max(
  PROJECT_CONFIG_ROW_LABEL.length,
  LEGACY_PROJECT_MARKER_ROW_LABEL.length,
);

type InitIntent = "remote-guided" | "mcp-guided" | "skills" | "later";

type InitScopeChoice = InitSetupScope;

type InitAuthStartChoice = "sign_in" | "skip" | "cancel";

type InitAuthRecoveryChoice = "retry" | "continue_without_auth" | "cancel";

type InitRecovery =
  | { kind: "storage"; setting: string; login: string }
  | { kind: "override" }
  | { kind: "keychain"; path?: string }
  | { kind: "expired"; browser?: boolean; port?: number }
  | { kind: "unsaved" };

type InitAuthStatus =
  | InitRecovery
  | "authenticated"
  | "skipped"
  | "unavailable"
  | "failed_continue"
  | "cancelled";

type StagedInstallAuthStatus =
  | StagedSignIn
  | "not_checked"
  | { configuration: string };

const INSTALL_REVIEW_ITEMS = [
  "GitHits queries and public package, repository, and documentation targets are sent to GitHits services for processing.",
  "Setup does not upload your local workspace.",
  "After setup, open a new coding agent session to load any changes. You do not need to restart the terminal or machine.",
] as const;

const CURSOR_REMOTE_MCP_URL = "https://mcp.githits.com";
const TROUBLESHOOTING_URL =
  "https://github.com/githits-com/githits-cli/blob/main/TROUBLESHOOTING.md";

type SafeScanResult =
  | { ok: true; scan: ScanResult }
  | { ok: false; error: Error };

interface ScanProgressReporter {
  onProgress(progress: ScanProgress): void;
  finish(): void;
}

interface InstallTaskReporter {
  start(label: string): () => void;
}

function createInitLoginOutput(): LoginOutput {
  return {
    write: (message) => {
      const lines = message.replace(/\n$/, "").split("\n");
      for (const line of lines) {
        console.log(line.length > 0 ? `    ${line}` : "");
      }
    },
  };
}

function getResolvedSetupConfig(
  agent: AgentDefinition,
  fileSystemService: FileSystemService,
): SetupConfig {
  return (
    agent.resolvedSetupConfig ??
    agent.getSetupConfig(fileSystemService, agent.resolvedSetupContext)
  );
}

function getSetupCheckDetail(
  config: SetupConfig,
  fileSystemService: FileSystemService,
): string | undefined {
  const compositeCheckStep =
    config.method === "composite"
      ? config.steps.find(
          (step): step is Extract<SetupStep, { method: "cli" }> =>
            step.method === "cli" && step.check !== undefined,
        )
      : undefined;
  const check =
    config.method === "cli" ? config.check : compositeCheckStep?.check;
  if (!check) return undefined;
  return check.kind === "command"
    ? `checked via ${formatCliCommand(check)}`
    : `checked via ${formatConfigPath(check.path, fileSystemService)}`;
}

function getLegacyProjectSetupStatePath(
  fileSystemService: FileSystemService,
): string {
  return fileSystemService.joinPath(
    fileSystemService.getCwd(),
    ".githits",
    "init",
    "project-setup.json",
  );
}

/** Style a CLI command so it stands out from surrounding text. */
function formatCommand(command: string, useColors: boolean): string {
  return colorizeBrand(command, "secondary", useColors, { bold: true });
}

const AGENT_SAFE_CLI = "npx -y githits@latest";
const UNINSTALL_COMMAND = `${AGENT_SAFE_CLI} uninstall`;
const AGENT_LOGIN_COMMAND = `${AGENT_SAFE_CLI} login`;
const INTERACTIVE_CLI = "npx githits@latest";
const INTERACTIVE_LOGIN_FORCE_COMMAND = `${AGENT_LOGIN_COMMAND} --force`;
const INTERACTIVE_LOGOUT_COMMAND = `${INTERACTIVE_CLI} logout`;
const AGENTIC_INIT_YES_WARNING =
  "Do not run `githits init -y` or `githits init --yes` unless the user explicitly asks to configure every detected tool.";

function uninstallCommand({
  project,
  yes,
  keepGuidance,
}: InitUninstallOptions): string {
  return `${UNINSTALL_COMMAND}${project ? " --project" : ""}${yes ? " --yes" : ""}${keepGuidance ? " --keep-guidance" : ""}`;
}

function projectRemovalInstruction(keepGuidance?: boolean): string {
  return `To remove GitHits from this project's MCP files${keepGuidance ? "" : " and guidance"}, run:`;
}

interface StagedCommandOptions {
  setupProfile?: InitSetupMode;
  guidanceRequested: boolean;
}

function guidanceCommandSuffix(options: StagedCommandOptions): string {
  return `${options.setupProfile && options.setupProfile !== "preserve" ? ` --${options.setupProfile}` : ""}${options.guidanceRequested ? "" : " --no-guidance"}`;
}

function getAgentDetectCommand(
  scope: InitSetupScope,
  options: StagedCommandOptions,
): string {
  return `${AGENT_SAFE_CLI} init ${scope === "project" ? "--project " : ""}--detect-agents${guidanceCommandSuffix(options)}`;
}

function getAgentInstallCommand(scope: InitSetupScope): string {
  return `${AGENT_SAFE_CLI} init ${scope === "project" ? "--project " : ""}--install-agents`;
}

function getAgenticVerifyCommand(
  scope: InitSetupScope,
  options: StagedCommandOptions,
): string {
  return `${getAgentDetectCommand(scope, options)} --json`;
}

function getAgenticVerifyInstruction(
  scope: InitSetupScope,
  options: StagedCommandOptions,
): string {
  return `After a successful --install-agents run, verify with ${getAgenticVerifyCommand(scope, options)} instead of running init again.`;
}

function getAgenticJsonVerifyInstruction(
  scope: InitSetupScope,
  options: StagedCommandOptions,
): string {
  return `Do not run init again after a successful --install-agents run; verify with ${getAgenticVerifyCommand(scope, options)} instead.`;
}

function formatInstallCommand(
  ids: string[],
  scope: InitSetupScope,
  options: StagedCommandOptions,
): string {
  return `${getAgentInstallCommand(scope)} ${ids.join(",")}${guidanceCommandSuffix(options)}`;
}

function printReadyNextSteps(): void {
  printInitProse("  GitHits is now connected to your coding agents.");
  console.log();
  printInitProse(
    "  Here are some examples of the new abilities that your agent just got:",
  );
  console.log();
  printInitProse("  • Find usage examples");
  printInitProse(
    "      -> “Find an example of using Azure Speech SDK TranscribeDefinition”",
  );
  console.log();
  printInitProse(
    "  • Search public dependency source code and read exact lines",
  );
  printInitProse(
    "      -> “How does Next.js implement route prefetching internally?”",
  );
  console.log();
  printInitProse(
    "  • Inspect dependency versions, changelogs, and upgrade changes",
  );
  printInitProse("      -> “What changed between pydantic-ai 1.95 and 1.99?”");
  console.log();
  printInitProse(
    '  In your normal workflow, your agent will call GitHits automatically depending on the task, but you can prompt it to use GitHits explicitly by adding "use GitHits".',
  );
  console.log();
  printInitProse(
    "  See docs for more use cases and trigger guides: https://docs.githits.com",
  );
}

function printAuthRequiredNextSteps(useColors: boolean): void {
  printInitProse("  GitHits MCP is configured, but sign-in is still needed.");
  console.log();
  printInitProse("  Sign in when you're ready:");
  console.log(`    ${formatCommand(AGENT_LOGIN_COMMAND, useColors)}`);
}

function printAuthNotCheckedNextSteps(useColors: boolean): void {
  printInitProse("  GitHits MCP is configured. Sign-in was not checked.");
  console.log();
  printInitProse("  If your agent asks you to sign in, run:");
  console.log(`    ${formatCommand(AGENT_LOGIN_COMMAND, useColors)}`);
}

function printProjectAuthRequiredNextSteps(useColors: boolean): void {
  printInitProse(
    "  GitHits MCP is configured for this project, but sign-in is still needed.",
  );
  console.log();
  printInitProse("  Sign in when you're ready:");
  console.log(`    ${formatCommand(AGENT_LOGIN_COMMAND, useColors)}`);
}

function printProjectAuthNotCheckedNextSteps(useColors: boolean): void {
  printInitProse(
    "  GitHits MCP is configured for this project. Sign-in was not checked.",
  );
  console.log();
  printInitProse("  If your agent asks you to sign in, run:");
  console.log(`    ${formatCommand(AGENT_LOGIN_COMMAND, useColors)}`);
}

function loginCommands(status: StagedInstallAuthStatus): {
  command: string;
  noBrowserCommand: string;
} {
  const command =
    status === "unsaved"
      ? `${AGENT_LOGIN_COMMAND} --force`
      : AGENT_LOGIN_COMMAND;
  return { command, noBrowserCommand: `${command} --no-browser` };
}

const CHECK_SIGN_IN = "npx -y githits@latest auth status";

function configurationAdvice(reason: string): string {
  const suffix = ", then run the command again.";
  return reason.endsWith(suffix)
    ? `${reason.slice(0, -suffix.length)}, then check your sign-in:`
    : `${reason} After fixing it, check your sign-in:`;
}

function signInProblem(status: StagedInstallAuthStatus): string | undefined {
  if (typeof status === "object")
    return `${configurationAdvice(status.configuration)}\n${CHECK_SIGN_IN}`;
  if (status !== "empty_override" && status !== "invalid_override") return;
  return overrideProblem(status);
}

function printAgenticLoginInstructions(
  useColors: boolean,
  status: StagedInstallAuthStatus,
): void {
  const { command, noBrowserCommand } = loginCommands(status);
  printInitProse(
    "  Authentication is still required before agents can use GitHits.",
  );
  console.log();
  printInitProse("  Agent instruction:");
  console.log();
  printInitProse("  Ask the user:");
  printInitProse(
    `    "GitHits needs to open a browser sign-in page. The sign-in happens in your browser, not in this chat or terminal. I will not see or handle your credentials. Should I run \`${command}\` now?"`,
  );
  console.log();
  printInitProse("  If the user approves, run:");
  console.log(`    ${formatCommand(command, useColors)}`);
  console.log();
  printInitProse("  If the browser cannot open, run:");
  console.log(`    ${formatCommand(noBrowserCommand, useColors)}`);
}

function printAgenticAuthNotChecked(useColors: boolean): void {
  printInitProse("  GitHits MCP is installed. Sign-in status was not checked.");
  console.log();
  printInitProse("  If the user is not already signed in, ask before running:");
  console.log(`    ${formatCommand(AGENT_LOGIN_COMMAND, useColors)}`);
}

function printNonInteractiveInitGuidance(
  scopes: InitSetupScope[],
  useColors: boolean,
  commandOptions: StagedCommandOptions,
): void {
  printInitProse(
    "  This setup is interactive. Because this session is non-interactive, no changes were made.",
  );
  console.log();
  printInitProse(
    "  If you are an AI coding agent helping a user install GitHits:",
  );
  console.log();
  if (scopes.length === 1) {
    printInitProse("  1. Use project-level config as requested.");
  } else {
    printInitProse(
      "  1. Ask the user whether GitHits should be installed for:",
    );
    printInitProse("     - this user account on this machine, or");
    printInitProse(
      "     - only this project/repo via project-local MCP files.",
    );
  }
  console.log();
  printInitProse("  2. Detect tools for the chosen scope:");
  for (const scope of scopes) {
    if (scopes.length > 1)
      printInitProse(`     For ${scope}-level install, run:`);
    console.log(
      `     ${formatCommand(getAgentDetectCommand(scope, commandOptions), useColors)}`,
    );
  }
  console.log();
  printInitProse("  3. Show the detected tools to the user.");
  console.log();
  printInitProse("  4. Show this install review to the user:");
  for (const item of INSTALL_REVIEW_ITEMS) {
    printInitProse(`     - ${item}`);
  }
  console.log();
  printInitProse("  5. Ask which tools should receive the GitHits MCP server.");
  console.log();
  printInitProse(
    "     For project-level install, explain that config files are written into this repo and may be committed.",
  );
  console.log();
  printInitProse("  6. Only after approval, run the matching install command:");
  for (const scope of scopes)
    console.log(
      `     ${formatCommand(`${getAgentInstallCommand(scope)} <ids>${guidanceCommandSuffix(commandOptions)}`, useColors)}`,
    );
  console.log();
  printInitProse(
    commandOptions.guidanceRequested
      ? "     Supporting GitHits skill and instruction guidance is installed by default; add --no-guidance only if the user asks for plain MCP."
      : "     Plain MCP was requested, so every staged command preserves --no-guidance.",
  );
  console.log();
  console.log(`  ${AGENTIC_INIT_YES_WARNING}`);
  for (const scope of scopes)
    console.log(`  ${getAgenticVerifyInstruction(scope, commandOptions)}`);
}

function printNonInteractiveYesRejected(
  scopes: InitSetupScope[],
  useColors: boolean,
  commandOptions: StagedCommandOptions,
): void {
  console.error(
    "Non-interactive `githits init --yes` is not supported because it can configure tools without explicit per-tool approval.",
  );
  console.error();
  console.error("Use the agent-safe staged flow instead:");
  for (const scope of scopes) {
    console.error(
      `  ${formatCommand(getAgentDetectCommand(scope, commandOptions), useColors)}`,
    );
    console.error(
      `  ${formatCommand(`${getAgentInstallCommand(scope)} <ids>${guidanceCommandSuffix(commandOptions)}`, useColors)}`,
    );
    console.error(`  ${getAgenticVerifyInstruction(scope, commandOptions)}`);
  }
  process.exitCode = 1;
}

const GITHITS_ASCII_LOGO = String.raw`
   ____ _ _   _   _ _ _       
  / ___(_) |_| | | (_) |_ ___ 
 | |  _| | __| |_| | | __/ __|
 | |_| | | |_|  _  | | |_\__ \
  \____|_|\__|_| |_|_|\__|___/
`;

/** Per-column color stops for the logo's warm gradient. */
const LOGO_GRADIENT: ReadonlyArray<{ until: number; color: TerminalColor }> = [
  {
    until: 13,
    color: {
      hex: "#FF4FAE",
      rgb: [255, 79, 174],
      ansi256: 205,
      ansi16: "magenta",
    },
  },
  {
    until: 19,
    color: {
      hex: "#FF5D8E",
      rgb: [255, 93, 142],
      ansi256: 204,
      ansi16: "magenta",
    },
  },
  {
    until: 21,
    color: {
      hex: "#FF6B6F",
      rgb: [255, 107, 111],
      ansi256: 203,
      ansi16: "red",
    },
  },
  {
    until: 25,
    color: { hex: "#FF794F", rgb: [255, 121, 79], ansi256: 209, ansi16: "red" },
  },
  {
    until: 30,
    color: {
      hex: "#FF872F",
      rgb: [255, 135, 47],
      ansi256: 208,
      ansi16: "yellow",
    },
  },
];

/** Apply the column-based gradient to each row of the ASCII logo. */
function colorizeLogo(logo: string, useColors: boolean): string {
  if (!useColors) {
    return logo;
  }
  return logo
    .split("\n")
    .map((line) => {
      if (line.length === 0) {
        return line;
      }
      let cursor = 0;
      let colored = "";
      for (const { until, color } of LOGO_GRADIENT) {
        if (cursor >= line.length) {
          break;
        }
        colored += colorizeTerminal(
          line.slice(cursor, until),
          color,
          useColors,
        );
        cursor = until;
      }
      return cursor < line.length ? colored + line.slice(cursor) : colored;
    })
    .join("\n");
}

const INIT_INTENT_CHOICES: SelectChoice<InitIntent>[] = [
  {
    name: "Connect via remote MCP (recommended)",
    short: "Remote MCP",
    value: "remote-guided",
    description: "Use hosted GitHits. Sign in through your agent.",
  },
  {
    name: "Run MCP locally (supports experimental features)",
    short: "Local MCP",
    value: "mcp-guided",
    description:
      "Local where supported, remote otherwise. Experiments are opt-in.",
  },
  {
    name: "Use the CLI with supporting skills",
    short: "CLI with supporting skills",
    value: "skills",
    description: "Install CLI skills for your agents and sign in to GitHits.",
  },
  {
    name: "Exit",
    value: "later",
    description: "Close setup.",
  },
];

const GUIDANCE_CHOICES: SelectChoice<"install" | "mcp-only">[] = [
  {
    name: "Install skills and instructions (recommended)",
    short: "Skills and instructions",
    value: "install",
    description: "Help your agent know when and how to use GitHits.",
  },
  {
    name: "Configure MCP only",
    short: "MCP only",
    value: "mcp-only",
    description: "Connect without skills or instruction files.",
  },
];

const INIT_SCOPE_CHOICES: SelectChoice<InitScopeChoice>[] = [
  {
    name: "User-level config",
    value: "user",
    description: "Configure GitHits for your detected tools on this machine.",
  },
  {
    name: "Project-level config",
    value: "project",
    description: "Set up GitHits in this project where supported.",
  },
];

function uninstallScopeChoices(
  keepGuidance?: boolean,
): SelectChoice<InitSetupScope>[] {
  return [
    {
      name: "User-level config",
      value: "user",
      description: keepGuidance
        ? "Remove GitHits MCP config from your tools."
        : "Remove GitHits MCP config, skills and instructions from your tools.",
    },
    {
      name: "Project-level config",
      value: "project",
      description: keepGuidance
        ? "Remove GitHits from this project's MCP files."
        : "Remove GitHits from this project's MCP files, skills and instructions.",
    },
  ];
}

const AUTH_RECOVERY_CHOICES: SelectChoice<InitAuthRecoveryChoice>[] = [
  { name: "Retry sign in", value: "retry" },
  {
    name: "Continue setup without signing in",
    value: "continue_without_auth",
    description: `Sign in later with\n\`${AGENT_LOGIN_COMMAND}\`.`,
  },
  { name: "Cancel setup", value: "cancel" },
];

const AUTH_START_CHOICES: SelectChoice<InitAuthStartChoice>[] = [
  {
    name: "Sign in now",
    value: "sign_in",
    description: "Connect this CLI to GitHits.",
  },
  {
    name: "Skip for now",
    value: "skip",
    description: `Sign in later with\n\`${AGENT_LOGIN_COMMAND}\`.`,
  },
  { name: "Cancel setup", value: "cancel" },
];

function printSection(title: string, useColors: boolean): void {
  console.log();
  console.log(
    `  ${colorizeBrand(title, "primary", useColors, { bold: true })}`,
  );
  console.log(`  ${colorize("-".repeat(title.length), "dim", useColors)}`);
}

const hostNames = agentDefinitions.map((agent) => agent.name);

/** Print natural-language init output at the current terminal width. */
function printInitProse(text: string): void {
  const columns = process.stdout.columns ?? DEFAULT_INIT_PROSE_WIDTH;
  for (const line of wrapInitProse(text, columns, hostNames)) {
    console.log(line);
  }
}

function printTask(
  status: "success" | "warning" | "skipped" | "failed",
  label: string,
  detail: string | undefined,
  useColors: boolean,
): void {
  const width = process.stdout.columns ?? DEFAULT_INIT_PROSE_WIDTH;
  const [first = "", ...rest] = wrapInitProse(
    `      ${label}`,
    width,
    hostNames,
  );
  label = first.trimStart();
  const below =
    detail && (rest.length || 8 + label.length + detail.length > width);
  const suffix =
    detail && !below ? `  ${colorize(detail, "dim", useColors)}` : "";
  if (status === "success") {
    console.log(`    ${success(label, useColors)}${suffix}`);
  } else if (status === "failed") {
    console.log(`    ${errorFmt(label, useColors)}${suffix}`);
  } else if (status === "warning") {
    console.log(`    ${warning(label, useColors)}${suffix}`);
  } else {
    console.log(`    ${colorize("○", "dim", useColors)} ${label}${suffix}`);
  }
  for (const line of rest) console.log(line);
  if (below) {
    for (const line of wrapInitProse(`      ${detail}`, width, hostNames))
      console.log(colorize(line, "dim", useColors));
  }
}

function printInitIntro(useColors: boolean): void {
  console.log(colorizeLogo(GITHITS_ASCII_LOGO, useColors));
  printInitProse(
    "  GitHits helps your agent explore the open-source dependencies your app uses.",
  );
  console.log();
  console.log(
    `  ${colorizeBrand("With GitHits, your agent can:", "primary", useColors)}`,
  );
  printInitProse(
    "  • Find implementation examples from open-source code, issues, discussions, and pull requests",
  );
  printInitProse(
    "  • Search public dependency source code and read exact lines",
  );
  printInitProse(
    "  • Inspect dependency internals, versions, changelogs, and upgrade changes",
  );
  printInitProse("  • Access package documentation");
  console.log();
  printInitProse("  No cloning or local indexing required.");
  console.log();
  printInitProse(
    "  Works with Grok Build (Cursor), Claude Code, Codex, OpenCode, Pi, VS Code, Windsurf, and more.",
  );
  console.log();
  printInitProse("  More info: https://docs.githits.com");
  console.log();
}

function printInstallReview(
  useColors: boolean,
  scope?: InitSetupScope,
  mcpAgents?: AgentDefinition[],
  guidanceAgents?: AgentDefinition[],
  printTitle: boolean = true,
  unchangedAgents: AgentDefinition[] = [],
): void {
  if (printTitle) {
    console.log(`  ${colorizeBrand("Install review", "primary", useColors)}`);
  }
  if (scope) {
    console.log(`    Scope: ${scope === "project" ? "Project" : "User"}`);
  }
  if (mcpAgents) {
    printInitProse(
      `    MCP tools to configure: ${mcpAgents.length > 0 ? mcpAgents.map((agent) => agent.name).join(", ") : "none"}`,
    );
    if (mcpAgents.length > 0) {
      printInitProse(
        `    MCP transport: ${describeMcpTransport(mcpAgents, "review")}`,
      );
      for (const agent of mcpAgents)
        if (agent.resolvedSetupCheckStatus === "disabled")
          printInitProse(
            `    ${agent.name} is disabled. Setup will fail for this tool and leave its entry unchanged.`,
          );
      const replacements = mcpAgents.filter(
        (agent) => agent.resolvedSetupCheckStatus === "non_canonical",
      );
      if (replacements.length)
        printInitProse(
          `    Replaces existing GitHits settings: ${replacements.map((agent) => agent.name).join(", ")}. Custom settings on those entries will be removed; other servers are kept.`,
        );
    }
  }
  if (guidanceAgents) {
    printInitProse(
      `    Skills and instructions: ${guidanceAgents.map((agent) => agent.name).join(", ") || "none"}`,
    );
  }
  if (unchangedAgents.length > 0) {
    printInitProse(
      `    Already configured: ${unchangedAgents.map((agent) => agent.name).join(", ")}`,
    );
  }
  if (scope || mcpAgents || guidanceAgents) console.log();
  for (const item of INSTALL_REVIEW_ITEMS) {
    printInitProse(`    • ${item}`);
  }
  console.log();
}

function getGuidanceSkillSetups(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
  skillNames?: readonly string[],
): SkillSetup[] {
  const seen = new Set<string>();
  const setups: SkillSetup[] = [];

  for (const agent of agents) {
    const basePath = guidanceBase(agent.id, scope, fileSystemService);
    const relativeTargets = GUIDANCE_SKILL_TARGETS[agent.id]?.[scope] ?? [];
    for (const relativeTarget of relativeTargets) {
      for (const skill of GITHITS_SKILL_CATALOG.filter((skill) =>
        skillNames
          ? skillNames.includes(skill.name)
          : agent.setupProfile !== "remote" ||
            skill.name === GITHITS_MCP_SKILL_NAME,
      )) {
        const targetPath = fileSystemService.joinPath(
          basePath,
          ...relativeTarget,
          skill.name,
          "SKILL.md",
        );
        if (seen.has(targetPath)) continue;
        seen.add(targetPath);
        const source = GITHITS_SKILL_SOURCE_PATHS[skill.name];
        setups.push({
          method: "skill",
          skillName: skill.name,
          sourcePath: source.sourcePath,
          sourcePathCandidates: source.sourcePathCandidates,
          targetPath,
        });
      }
    }
  }

  return setups;
}

function getHistoricalGuidanceSkillSetups(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): SkillSetup[] {
  const seen = new Set<string>();
  const setups: SkillSetup[] = [];
  for (const agent of agents) {
    const basePath = guidanceBase(agent.id, scope, fileSystemService);
    const relativeTargets =
      HISTORICAL_GUIDANCE_SKILL_TARGETS[agent.id]?.[scope] ?? [];
    for (const relativeTarget of relativeTargets) {
      const targetPath = fileSystemService.joinPath(
        basePath,
        ...relativeTarget,
        GITHITS_MCP_SKILL_NAME,
        "SKILL.md",
      );
      if (seen.has(targetPath)) continue;
      seen.add(targetPath);
      setups.push({
        method: "skill",
        skillName: GITHITS_MCP_SKILL_NAME,
        sourcePath:
          GITHITS_SKILL_SOURCE_PATHS[GITHITS_MCP_SKILL_NAME].sourcePath,
        sourcePathCandidates:
          GITHITS_SKILL_SOURCE_PATHS[GITHITS_MCP_SKILL_NAME]
            .sourcePathCandidates,
        targetPath,
      });
    }
  }
  return setups;
}

function historicalCleanupTargets(
  agents: AgentDefinition[],
  fs: FileSystemService,
  scope: InitSetupScope,
): Promise<SkillSetup[]> {
  return unprotectedGuidance(
    getHistoricalGuidanceSkillSetups(agents, fs, scope),
    getGuidanceSkillSetups(agents, fs, scope),
    fs,
  );
}

async function hasHistoricalGuidanceSkills(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): Promise<boolean> {
  for (const setup of await historicalCleanupTargets(
    agents,
    fileSystemService,
    scope,
  )) {
    try {
      if ((await removableSkillFiles(setup, fileSystemService)).length)
        return true;
    } catch {
      // A failed probe is actionable so the selected cleanup can report it.
      return true;
    }
  }
  return false;
}

async function hasGuidanceToUninstall(
  steps: Array<SkillSetup | ManagedBlockSetup>,
  fileSystemService: FileSystemService,
): Promise<boolean> {
  for (const step of steps) {
    try {
      if (step.method === "skill") {
        if ((await removableSkillFiles(step, fileSystemService)).length)
          return true;
        continue;
      }
      if (!(await fileSystemService.exists(step.targetPath))) continue;
    } catch {
      return true;
    }
    if (!(await absentForRemoval(fileSystemService, step))) {
      return true;
    }
  }
  return false;
}

function getInstructionTargetPath(
  agentId: string,
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): string | null {
  return (
    getInstructionTargetSetup(agentId, fileSystemService, scope)?.targetPath ??
    null
  );
}

function getInstructionTargetSetup(
  agentId: string,
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
  variant: GuidanceBlockVariant = "mcp",
): ManagedBlockSetup | null {
  const targetPath = resolveGuidanceInstructionPath(
    agentId,
    scope,
    fileSystemService,
  );
  if (!targetPath) return null;
  const cli = variant === "cli";
  return getGuidanceManagedBlock(
    targetPath,
    scope === "user" && (agentId === "vscode" || agentId === "vscode-insiders")
      ? cli
        ? GITHITS_CLI_VSCODE_INSTRUCTIONS_HEADER
        : GITHITS_VSCODE_INSTRUCTIONS_HEADER
      : undefined,
    variant,
  );
}

/**
 * Which managed instruction block a setup writes. MCP setups write the MCP
 * block and replace a CLI block. CLI-only setups write the CLI block only
 * where no other GitHits block exists, so a configured MCP block wins.
 */
type GuidanceBlockVariant = "mcp" | "cli";

function getGuidanceManagedBlock(
  targetPath: string,
  fileHeader?: string,
  variant: GuidanceBlockVariant = "mcp",
): ManagedBlockSetup {
  return {
    method: "managed-block",
    targetPath,
    ...(fileHeader ? { fileHeader } : {}),
    marker: GITHITS_GUIDANCE_MARKER,
    ...(variant === "cli"
      ? { blockContent: GITHITS_CLI_GUIDANCE_BLOCK, keepNonCliBlock: true }
      : { blockContent: GITHITS_GUIDANCE_BLOCK }),
  };
}

function getGuidanceInstructionSetups(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
  variant: GuidanceBlockVariant = "mcp",
): ManagedBlockSetup[] {
  const seen = new Set<string>();
  const setups: ManagedBlockSetup[] = [];
  for (const agent of agents) {
    const setup = getInstructionTargetSetup(
      agent.id,
      fileSystemService,
      scope,
      variant,
    );
    if (!setup || seen.has(setup.targetPath)) continue;
    seen.add(setup.targetPath);
    setups.push(setup);
  }
  return setups;
}

function buildGuidanceSetupConfig(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): CompositeSetup | null {
  if (agents.length === 0) return null;
  const steps: SetupStep[] = [
    ...getGuidanceSkillSetups(agents, fileSystemService, scope),
    ...getGuidanceInstructionSetups(agents, fileSystemService, scope),
  ];
  if (steps.length === 0) return null;
  return { method: "composite", steps };
}

function getGuidanceTargetAgents(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): AgentDefinition[] {
  return agents.filter(
    (agent) =>
      buildGuidanceSetupConfig([agent], fileSystemService, scope) !== null,
  );
}

function getGuidanceUninstallSteps(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): Array<SkillSetup | ManagedBlockSetup> {
  if (agents.length === 0) return [];
  const setup = buildGuidanceSetupConfig(agents, fileSystemService, scope);
  const activeSteps =
    setup?.method === "composite"
      ? setup.steps.filter(
          (step): step is SkillSetup | ManagedBlockSetup =>
            step.method === "skill" || step.method === "managed-block",
        )
      : [];
  return [
    ...activeSteps,
    ...getHistoricalGuidanceSkillSetups(agents, fileSystemService, scope),
  ];
}

function shouldInstallGuidanceForStaged(options: InitOptions): boolean {
  return options.guidance !== false;
}

function shouldInstallGuidanceForYes(options: InitOptions): boolean {
  return options.guidance !== false;
}

function startSafeInitScan(
  fileSystemService: FileSystemService,
  execService: ExecService,
  scope: InitSetupScope = "user",
  onProgress?: (progress: ScanProgress) => void,
  setupProfile: InitSetupMode = "preserve",
): Promise<SafeScanResult> {
  return scanAgents(
    getInitAgentDefinitions(setupProfile),
    fileSystemService,
    execService,
    {
      scope,
      onProgress,
    },
  )
    .then((scan) => ({ ok: true as const, scan }))
    .catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error : new Error(String(error)),
    }));
}

function createScanProgressReporter(useColors: boolean): ScanProgressReporter {
  if (!process.stdout.isTTY) {
    return { onProgress: () => {}, finish: () => {} };
  }

  const longestName = Math.max(...hostNames.map((name) => name.length));
  let wrote = false;
  return {
    onProgress: (progress) => {
      const count = `${progress.completed}/${progress.total}`;
      const columns = process.stdout.columns ?? DEFAULT_INIT_PROSE_WIDTH;
      const fixed = `  Scanning tools [] ${progress.total}/${progress.total} `
        .length;
      const width = Math.max(0, Math.min(20, columns - fixed - longestName));
      const filled = Math.round((progress.completed / progress.total) * width);
      const bar = `${colorizeBrand("#".repeat(filled), "primary", useColors)}${"-".repeat(width - filled)}`;
      const line = `  Scanning ${width ? `tools [${bar}] ` : ""}${count} ${progress.agent.name}`;
      process.stdout.write(`\r\x1b[2K${line}`);
      wrote = true;
    },
    finish: () => {
      if (wrote) {
        process.stdout.write("\r\x1b[2K");
      }
    },
  };
}

function createInstallTaskReporter(useColors: boolean): InstallTaskReporter {
  if (!process.stdout.isTTY) {
    return {
      start: (label) => {
        printTask("skipped", label, "installing...", useColors);
        return () => {};
      },
    };
  }

  const frames = ["-", "\\", "|", "/"];
  return {
    start: (label) => {
      let frame = 0;
      const render = () => {
        const spinner = colorizeBrand(
          frames[frame % frames.length] ?? "-",
          "primary",
          useColors,
        );
        frame += 1;
        process.stdout.write(`\r\x1b[2K    ${spinner} ${label}  installing...`);
      };
      render();
      const interval = setInterval(render, 80);
      return () => {
        clearInterval(interval);
        process.stdout.write("\r\x1b[2K");
      };
    },
  };
}

async function unwrapSafeScan(
  scanPromise: Promise<SafeScanResult>,
): Promise<ScanResult> {
  const result = await scanPromise;
  if (!result.ok) {
    throw result.error;
  }
  return result.scan;
}

function formatAgentNames(agents: { name: string }[]): string {
  if (agents.length === 0) return "none";
  if (agents.length === 1) return agents[0]?.name ?? "unknown";
  if (agents.length === 2) {
    return `${agents[0]?.name ?? "unknown"} and ${agents[1]?.name ?? "unknown"}`;
  }
  const names = agents.map((agent) => agent.name);
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

function describeMcpTransport(
  agents: AgentDefinition[],
  context: "review" | "summary",
): string {
  const remoteAgents = agents.filter(usesHostedMcp);
  const localAgents = agents.filter((agent) => !usesHostedMcp(agent));
  const tools = (group: AgentDefinition[]): string =>
    context === "review" && group.length === agents.length
      ? ""
      : ` for ${formatAgentNames(group)}`;
  return [
    localAgents.length
      ? `local stdio MCP command \`${GITHITS_MCP_INVOCATION.join(" ")}\`${tools(localAgents)}`
      : "",
    remoteAgents.length
      ? `remote MCP at ${CURSOR_REMOTE_MCP_URL}${tools(remoteAgents)}`
      : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function buildInitAgentChoices(
  detection: StagedDetection,
  scan: ScanResult,
): CheckboxChoice<string>[] {
  return detection.entries
    .filter((entry) => entry.status !== "not_detected")
    .map((entry) => {
      if (entry.status === "unsupported_project_config") {
        return {
          name: entry.name,
          value: entry.id,
          short: entry.name,
          disabled: entry.reason ?? "unsupported project configuration",
        };
      }
      if (entry.status === "manual_action_required")
        return {
          name: entry.name,
          description: "Connect through the Claude directory.",
          value: entry.id,
          short: entry.name,
          checked: true,
        };
      if (entry.status === "needs_setup") {
        const blocked = scan.needsSetup.find(
          (agent) => agent.id === entry.id && isSetupBlocked(agent),
        );
        const label =
          blocked?.resolvedSetupCheckStatus === "disabled"
            ? "disabled"
            : (setupBlocker(blocked) ?? "settings unreadable");
        return {
          name: blocked ? `${entry.name} (${label})` : entry.name,
          value: entry.id,
          short: entry.name,
          checked: !blocked,
          ...(entry.reason ? { description: entry.reason } : {}),
        };
      }
      if (entry.guidanceStatus === "needs_setup") {
        return {
          name: entry.name,
          description: "Add missing skills and instructions.",
          value: entry.id,
          short: entry.name,
          checked: true,
        };
      }
      return {
        name: entry.name,
        value: entry.id,
        short: entry.name,
        disabled: "already configured",
      };
    });
}

interface InteractiveInitSelection {
  selectedEntries: StagedAgentEntry[];
  mcpAgents: AgentDefinition[];
  guidanceAgents: AgentDefinition[];
  unchangedAgents: AgentDefinition[];
}

function getInteractiveInitSelection(
  detection: StagedDetection,
  scan: ScanResult,
  selectedIds: string[],
  installSupportingGuidance: boolean,
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): InteractiveInitSelection {
  const selectedIdSet = new Set(selectedIds);
  const scannedAgents = [
    ...scan.needsSetup,
    ...scan.alreadyConfigured,
    ...(scan.manualSetup ?? []),
    ...scan.unsupported.map(({ agent }) => agent),
  ];
  const findAgent = (id: string): AgentDefinition | undefined =>
    scannedAgents.find((agent) => agent.id === id) ??
    agentDefinitions.find((agent) => agent.id === id);
  const selectedEntries = detection.entries.filter(
    (entry) =>
      selectedIdSet.has(entry.id) &&
      entry.status !== "unsupported_project_config" &&
      entry.status !== "not_detected",
  );
  const selectedAgents = selectedEntries
    .map((entry) => findAgent(entry.id))
    .filter((agent): agent is AgentDefinition => Boolean(agent));
  const mcpAgents = selectedEntries
    .filter((entry) => entry.status === "needs_setup")
    .map((entry) => findAgent(entry.id))
    .filter((agent): agent is AgentDefinition => Boolean(agent));
  const guidanceAgents = installSupportingGuidance
    ? getGuidanceTargetAgents(
        selectedAgents.filter((agent) => !setupBlocker(agent)),
        fileSystemService,
        scope,
      )
    : [];
  const guidanceAgentIds = new Set(guidanceAgents.map((agent) => agent.id));
  // With no selectable changes, the no-op report covers the detected setup.
  const noSelectionNeeded =
    detection.actionableIds.length + detection.manualActionIds.length === 0;
  const unchangedAgents = detection.entries
    .filter(
      (entry) =>
        entry.status === "already_configured" &&
        (selectedIdSet.has(entry.id) || noSelectionNeeded) &&
        !guidanceAgentIds.has(entry.id),
    )
    .map((entry) => findAgent(entry.id))
    .filter((agent): agent is AgentDefinition => Boolean(agent));

  return {
    selectedEntries,
    mcpAgents,
    guidanceAgents,
    unchangedAgents,
  };
}

function printScanSummary(
  scan: ScanResult,
  useColors: boolean,
  scope: InitSetupScope = "user",
): void {
  const detected =
    scan.needsSetup.length +
    (scan.manualSetup?.length ?? 0) +
    scan.alreadyConfigured.length +
    scan.unsupported.length;
  const projectSupported =
    scan.needsSetup.length + scan.alreadyConfigured.length;
  for (const agent of scan.alreadyConfigured) {
    printTask("success", agent.name, "already configured", useColors);
  }
  for (const agent of scan.needsSetup) {
    printTask(
      "warning",
      agent.name,
      agent.resolvedSetupCheckStatus === "disabled"
        ? "disabled"
        : (setupBlocker(agent) ??
            (isSetupBlocked(agent) ? "unreadable" : "needs setup")),
      useColors,
    );
  }
  for (const agent of scan.manualSetup ?? [])
    printTask(
      "warning",
      agent.name,
      "connect through Claude directory",
      useColors,
    );
  for (const { agent, reason } of scan.unsupported) {
    printTask(
      "skipped",
      agent.name,
      scope === "project" ? "no project-level config" : reason,
      useColors,
    );
  }
  if (scan.notDetected.length > 0) {
    printTask(
      "skipped",
      `${scan.notDetected.length} supported tool${scan.notDetected.length !== 1 ? "s" : ""} not found`,
      formatAgentNames(scan.notDetected),
      useColors,
    );
  }
  if (detected > 0) {
    console.log();
    if (scope === "project") {
      printInitProse(
        `    Found ${detected} tool${detected !== 1 ? "s" : ""}. ${projectSupported} support${projectSupported === 1 ? "s" : ""} project-level config.`,
      );
    } else {
      printInitProse(
        `    Found ${detected} supported tool${detected !== 1 ? "s" : ""}.`,
      );
    }
  }
}

function printProjectScopeExplanation(useColors: boolean): void {
  console.log();
  for (const [index, line] of wrapInitProse(
    "    Project-level config is available for some tools.",
    process.stdout.columns,
  ).entries())
    console.log(
      index === 0 ? `  ${warning(line.trimStart(), useColors)}` : line,
    );
  printInitProse(
    "  Tools without project-level config are shown below but won't be selected.",
  );
}

async function buildStagedDetection(
  scan: ScanResult,
  guidanceRequested: boolean,
  fileSystemService: FileSystemService,
  execService: ExecService,
  scope: InitSetupScope,
  setupProfile: InitSetupMode,
  purpose: "detect" | "select",
): Promise<StagedDetection> {
  const statuses = new Map<
    string,
    { status: StagedAgentStatus; reason?: string }
  >();
  for (const agent of scan.needsSetup) {
    // Terminal selection (including --yes) still allows an explicit attempt
    // and reports the installer's scoped failure. Detection recommends only viable writes.
    const status = agent.resolvedFileError
      ? "probe_failed"
      : agent.resolvedSetupCheckStatus;
    if (status === "disabled" || status === "probe_failed") {
      const config = getResolvedSetupConfig(agent, fileSystemService);
      const recovery =
        status === "disabled"
          ? disabledEntryMessage(config, fileSystemService)
          : agent.resolvedFileError
            ? `${fileProblemMessage(agent.resolvedFileError, fileSystemService, "check")}.`
            : checkFailure(agent, fileSystemService) + ".";
      statuses.set(agent.id, {
        status: purpose === "detect" ? status : "needs_setup",
        reason:
          purpose !== "detect"
            ? recovery
            : hasServerConflict(agent)
              ? `${recovery.slice(0, -1)}, then run detection again.`
              : `${recovery} Rerun detection after resolving it.`,
      });
    } else {
      statuses.set(agent.id, { status: "needs_setup" });
    }
  }
  for (const agent of scan.alreadyConfigured) {
    statuses.set(
      agent.id,
      agent.mcpPlugin
        ? {
            status: "already_configured",
            reason: hostPluginReason(agent.id, agent.mcpPlugin),
          }
        : { status: "already_configured" },
    );
  }
  for (const agent of scan.notDetected) {
    statuses.set(agent.id, { status: "not_detected" });
  }
  for (const { agent, reason } of scan.unsupported) {
    statuses.set(agent.id, {
      status: "unsupported_project_config",
      reason,
    });
  }

  for (const agent of scan.manualSetup ?? [])
    statuses.set(agent.id, { status: "manual_action_required" });
  const resolved = new Map(
    [
      ...scan.needsSetup,
      ...scan.alreadyConfigured,
      ...(scan.manualSetup ?? []),
    ].map((agent) => [agent.id, agent]),
  );
  const checkCache = new Map<string, Promise<boolean>>();
  const entries = await Promise.all(
    getInitAgentDefinitions(setupProfile).map(
      async (definition): Promise<StagedAgentEntry> => {
        const agent = resolved.get(definition.id) ?? definition;
        const entry = statuses.get(agent.id);
        const status = entry?.status ?? "not_detected";
        let guidanceStatus: StagedGuidanceStatus;
        if (
          status === "not_detected" ||
          status === "manual_action_required" ||
          status === "unsupported_project_config"
        ) {
          guidanceStatus = "not_applicable";
        } else if (!guidanceRequested) {
          guidanceStatus = "not_requested";
        } else {
          const config = buildGuidanceSetupConfig(
            [agent],
            fileSystemService,
            scope,
          );
          if (!config) {
            guidanceStatus = "not_supported";
          } else {
            const configured = await areGuidanceStepsConfigured(
              config.steps,
              fileSystemService,
              execService,
              checkCache,
            );
            const historicalSkills =
              configured &&
              (await hasHistoricalGuidanceSkills(
                [agent],
                fileSystemService,
                scope,
              ));
            guidanceStatus =
              configured && !historicalSkills
                ? "already_configured"
                : "needs_setup";
          }
        }
        return {
          id: agent.id,
          name: agent.name,
          status,
          guidanceStatus,
          setupProfile: agent.setupProfile,
          ...(scope === "project" && agent.projectSharedConfigNotice
            ? { sharedConfigNotice: agent.projectSharedConfigNotice }
            : {}),
          ...(agent.directoryUrl
            ? { manualAction: directoryAction(agent) }
            : { transport: agent.mcpTransport }),
          ...(usesHostedMcp(agent) && !isSetupBlocked(agent)
            ? { verificationInstructions: remoteInstructions([agent]) }
            : {}),
          ...(entry?.reason ? { reason: entry.reason } : {}),
        };
      },
    ),
  );
  const installableIds = entries
    .filter((entry) => entry.status === "needs_setup")
    .map((entry) => entry.id);
  const actionableIds = entries
    .filter(
      (entry) =>
        entry.status === "needs_setup" ||
        (entry.status === "already_configured" &&
          entry.guidanceStatus === "needs_setup"),
    )
    .map((entry) => entry.id);
  return {
    entries,
    installableIds,
    actionableIds,
    guidanceRequested,
    setupProfile,
    manualActionIds: entries
      .filter((entry) => entry.status === "manual_action_required")
      .map((entry) => entry.id),
  };
}

async function areGuidanceStepsConfigured(
  steps: SetupStep[],
  fileSystemService: FileSystemService,
  execService: ExecService,
  cache: Map<string, Promise<boolean>>,
): Promise<boolean> {
  for (const step of steps) {
    const key = guidanceStepKey(step);
    let check = cache.get(key);
    if (!check) {
      check = isSetupAlreadyConfigured(step, fileSystemService, execService);
      cache.set(key, check);
    }
    if (!(await check)) return false;
  }
  return true;
}

function guidanceStepKey(step: SetupStep): string {
  if (step.method === "skill") {
    return `skill:${step.sourcePath}:${step.targetPath}`;
  }
  if (step.method === "managed-block") {
    return `managed-block:${step.targetPath}:${step.marker}`;
  }
  return JSON.stringify(step);
}

function needsRecovery(entry: StagedAgentEntry): boolean {
  return entry.status === "disabled" || entry.status === "probe_failed";
}

function hasPendingSteps(entries: StagedAgentEntry[]): boolean {
  return entries.some(
    (entry) =>
      needsRecovery(entry) || entry.status === "manual_action_required",
  );
}

function configuredTools(entries: StagedAgentEntry[]): string {
  const names = entries
    .filter((entry) => entry.status === "already_configured")
    .map((entry) => entry.name);
  return `Tell the user that GitHits MCP is already configured for ${names.join(", ")}.`;
}

function buildConfiguredDetectionInstructions(
  entries: StagedAgentEntry[],
): string[] {
  const detectedEntries = entries.filter(
    (entry) => entry.status === "already_configured",
  );
  const guidanceStatuses = new Set(
    detectedEntries.map((entry) => entry.guidanceStatus),
  );
  const instructions = [
    hasPendingSteps(entries)
      ? configuredTools(entries)
      : "Tell the user that GitHits MCP is already configured for detected tools.",
  ];

  if (guidanceStatuses.has("not_requested")) {
    instructions.push(
      "Tell the user that supporting guidance was not requested.",
    );
  }
  if (guidanceStatuses.has("already_configured")) {
    instructions.push(
      "Tell the user that requested supporting guidance is already configured for tools with verified guidance targets.",
    );
  }
  if (guidanceStatuses.has("not_supported")) {
    instructions.push(
      "Tell the user that some detected tools do not have a verified supporting-guidance target.",
    );
  }

  return instructions;
}

function hasConfiguredCursor(entries: StagedAgentEntry[]): boolean {
  return entries.some(
    (entry) => entry.id === "cursor" && entry.status === "already_configured",
  );
}

function printAgenticDetectSummary(
  detection: StagedDetection,
  useColors: boolean,
  scope: InitSetupScope,
  scan: ScanResult,
): void {
  const configuredAgents = scan.alreadyConfigured;
  const { entries, actionableIds, guidanceRequested, setupProfile } = detection;
  const commandOptions = { guidanceRequested, setupProfile };
  const detected = entries.filter((entry) => entry.status !== "not_detected");
  const actionable = entries.filter((entry) =>
    actionableIds.includes(entry.id),
  );
  const unsupported = entries.filter(
    (entry) => entry.status === "unsupported_project_config",
  );
  const configured = entries.filter(
    (entry) => entry.status === "already_configured",
  );
  const notDetected = entries.filter(
    (entry) => entry.status === "not_detected",
  );

  console.log(
    `Detected tools (${scope === "project" ? "project-level" : "user-level"} install):`,
  );
  console.log();
  if (scope === "project") {
    printInitProse(
      "  Project-level install writes MCP config files into this repo. These files may be committed.",
    );
    printInitProse(
      "  Tools without verified project config are shown as unsupported and cannot be installed with --project.",
    );
    console.log();
  }
  if (detected.length === 0) {
    console.log("  None detected.");
  } else {
    console.log(
      "  ID                 Tool                  MCP status          Guidance status",
    );
    for (const entry of detected) {
      const status =
        entry.status === "probe_failed"
          ? (setupBlocker(
              scan.needsSetup.find((agent) => agent.id === entry.id),
            ) ?? "unreadable")
          : entry.status.replaceAll("_", " ");
      console.log(
        `  ${entry.id.padEnd(18)} ${entry.name.padEnd(21)} ${status.padEnd(19)} ${entry.guidanceStatus.replaceAll("_", " ")}`,
      );
      if (entry.status === "needs_setup" && entry.sharedConfigNotice)
        printInitProse(`  ${entry.sharedConfigNotice}`);
      if (needsRecovery(entry)) printInitProse(`  ${entry.reason}`);
      else if (entry.reason) {
        console.log(`  ${"".padEnd(18)} ${"".padEnd(21)} ${entry.reason}`);
      }
    }
  }

  for (const entry of entries) {
    for (const instruction of entry.status === "manual_action_required"
      ? (entry.manualAction?.instructions ?? [])
      : [])
      printInitProse(`  ${instruction}`);
  }
  if (printRemoteInstructions(configuredAgents)) printTroubleshootingLink();
  console.log();
  console.log("Not detected:");
  printInitProse(
    `  ${notDetected.length > 0 ? notDetected.map((entry) => entry.id).join(", ") : "none"}`,
  );
  console.log();

  if (detected.length === 0) {
    console.log("No supported AI coding tools detected.");
    console.log();
    console.log("Next step for agents:");
    printInitProse(
      "  Tell the user to install a supported coding tool, then run detection again.",
    );
    return;
  }

  if (actionable.length === 0) {
    const pending = hasPendingSteps(detected);
    if (pending && configured.length === 0 && unsupported.length === 0) return;
    if (scope === "project" && unsupported.length > 0) {
      printInitProse(
        pending
          ? "Resolve the reported configuration problems before retrying project setup."
          : "No detected tools can be installed with project-level config.",
      );
      console.log();
      if (configured.length > 0) {
        printInstallReview(useColors);
      }
      console.log("Next step for agents:");
      if (configured.length > 0) {
        printInitProse(
          pending
            ? `  ${configuredTools(entries)}`
            : "  Tell the user GitHits is already configured for the detected project-configurable tools.",
        );
      }
      printInitProse(
        pending
          ? "  Only tools marked unsupported project config lack verified project support."
          : "  Tell the user the other detected tools do not have verified project-level MCP support.",
      );
      console.log(
        `  Offer user-level install with ${getAgentDetectCommand("user", commandOptions)} if they want GitHits for those tools.`,
      );
      console.log(`  ${AGENTIC_INIT_YES_WARNING}`);
      console.log(
        `  Do not run init again as a verification step; use ${getAgenticVerifyCommand(scope, commandOptions)} if verification is needed.`,
      );
      return;
    }
    printInstallReview(useColors);
    if (!pending)
      printInitProse("No detected tools need MCP or guidance setup.");
    console.log();
    console.log("Next step for agents:");
    for (const instruction of buildConfiguredDetectionInstructions(entries)) {
      printInitProse(`  ${instruction}`);
    }
    console.log(`  ${AGENTIC_INIT_YES_WARNING}`);
    console.log(
      `  Do not run init again as a verification step; use ${getAgenticVerifyCommand(scope, commandOptions)} if verification is needed.`,
    );
    return;
  }

  printInstallReview(useColors);
  console.log("Next step for agents:");
  console.log();
  console.log("  Ask the user:");
  const [question, approval] =
    actionable.length === 1
      ? ["Should I configure it?", "If the user approves, run:"]
      : [
          "Which should I configure?",
          "If the user approves all detected tools needing setup, run:",
        ];
  printInitProse(
    `    "GitHits setup is available for ${actionable.map((entry) => entry.name).join(", ")}. ${question}"`,
  );
  console.log();
  console.log(`  ${approval}`);
  console.log(
    `    ${formatCommand(formatInstallCommand(actionableIds, scope, commandOptions), useColors)}`,
  );
  if (scope === "project") {
    console.log();
    printInitProse(
      "  Before running it, tell the user this writes project-local MCP files into the current repo and only configures tools with verified project support.",
    );
  }
  console.log();
  console.log(`  ${AGENTIC_INIT_YES_WARNING}`);
  console.log(`  ${getAgenticVerifyInstruction(scope, commandOptions)}`);
}

function printAgenticDetectJson(
  detection: StagedDetection,
  scope: InitSetupScope,
): void {
  const {
    entries,
    installableIds,
    actionableIds,
    guidanceRequested,
    setupProfile,
    manualActionIds,
  } = detection;
  const configured = entries.filter(
    (entry) => entry.status === "already_configured",
  );
  const unsupported = entries.filter(
    (entry) => entry.status === "unsupported_project_config",
  );
  const instructions = buildAgenticDetectJsonInstructions({
    scope,
    entries,
    actionableCount: actionableIds.length,
    configuredCount: configured.length,
    unsupportedCount: unsupported.length,
    guidanceRequested,
    setupProfile,
  });
  console.log(
    JSON.stringify(
      {
        mode: "detect-agents",
        scope,
        setupProfile,
        manualActionIds,
        agents: entries,
        installableIds,
        actionableIds,
        guidanceRequested,
        suggestedCommand:
          actionableIds.length > 0
            ? `${formatInstallCommand(actionableIds, scope, {
                guidanceRequested,
                setupProfile,
              })} --json`
            : null,
        instructions: [
          ...new Set([
            ...entries
              .filter((entry) => entry.status === "needs_setup")
              .flatMap((entry) =>
                entry.sharedConfigNotice ? [entry.sharedConfigNotice] : [],
              ),
            ...entries
              .filter(needsRecovery)
              .map((entry) => `${entry.name}: ${entry.reason}`),
            ...instructions,
            ...entries.flatMap((entry) =>
              entry.status === "manual_action_required"
                ? (entry.manualAction?.instructions ?? [])
                : entry.status === "already_configured"
                  ? (entry.verificationInstructions ?? [])
                  : [],
            ),
          ]),
        ],
      },
      null,
      2,
    ),
  );
}

function buildAgenticDetectJsonInstructions(input: {
  scope: InitSetupScope;
  entries: StagedAgentEntry[];
  actionableCount: number;
  configuredCount: number;
  unsupportedCount: number;
  guidanceRequested: boolean;
  setupProfile?: InitSetupMode;
}): string[] {
  const {
    scope,
    entries,
    actionableCount,
    configuredCount,
    unsupportedCount,
    guidanceRequested,
    setupProfile,
  } = input;
  const detectedCount = entries.filter(
    (entry) => entry.status !== "not_detected",
  ).length;
  const commandOptions = { guidanceRequested, setupProfile };
  if (detectedCount === 0) {
    return [
      "No supported AI coding tools were detected.",
      "Tell the user to install a supported coding tool, then run detection again.",
    ];
  }
  if (actionableCount === 0 && configuredCount === 0 && unsupportedCount === 0)
    return []; // Manual and recovery instructions are added per host.
  if (actionableCount === 0) {
    if (scope === "project" && unsupportedCount > 0) {
      return [
        "Show detected tools to the user.",
        ...(configuredCount > 0
          ? [
              "Before authentication, show the user this install review:",
              ...INSTALL_REVIEW_ITEMS,
              entries.some(needsRecovery)
                ? configuredTools(entries)
                : "Explain that GitHits is already configured for detected project-configurable tools.",
            ]
          : entries.some(needsRecovery)
            ? []
            : [
                "Explain that no detected tools have verified project-level MCP support.",
              ]),
        "Explain that tools with unsupported_project_config status cannot be installed with --project.",
        "Do not ask the user to choose project install IDs.",
        `Offer user-level detection with ${getAgentDetectCommand("user", commandOptions)} if they want GitHits for unsupported project tools.`,
        AGENTIC_INIT_YES_WARNING,
        getAgenticJsonVerifyInstruction(scope, commandOptions),
      ];
    }
    return [
      "Show detected tools to the user.",
      "Before authentication, show the user this install review:",
      ...INSTALL_REVIEW_ITEMS,
      ...buildConfiguredDetectionInstructions(entries),
      ...(hasConfiguredCursor(entries)
        ? [...CURSOR_REMOTE_VERIFICATION_INSTRUCTIONS]
        : []),
      "Do not ask the user to choose actionable IDs.",
      AGENTIC_INIT_YES_WARNING,
      getAgenticJsonVerifyInstruction(scope, commandOptions),
    ];
  }
  return [
    "Show detected tools to the user.",
    ...(scope === "project"
      ? [
          "Explain that project-level install writes MCP config files into the current repo and those files may be committed.",
          "Do not offer agent IDs with unsupported_project_config status for project install.",
        ]
      : []),
    "Before asking for install approval, show the user this install review:",
    ...INSTALL_REVIEW_ITEMS,
    "Ask which actionable tools should receive GitHits MCP setup or guidance repair.",
    "Only run --install-agents with user-approved IDs.",
    AGENTIC_INIT_YES_WARNING,
    getAgenticJsonVerifyInstruction(scope, commandOptions),
  ];
}

function getStagedModeCount(options: InitOptions): number {
  return [
    options.detectAgents === true,
    options.installAgents !== undefined,
  ].filter(Boolean).length;
}

function failInitArgument(
  message: string,
  json: boolean | undefined,
  detectedIds?: string[],
): void {
  if (json) {
    console.error(
      JSON.stringify({
        error: message,
        code: "INVALID_ARGUMENT",
        retryable: false,
        detectedIds,
      }),
    );
  } else {
    console.error(message);
  }
  process.exitCode = 1;
}

function validateInitModeOptions(options: InitOptions): boolean {
  if (options.remote && options.local) {
    failInitArgument(
      "Use only one setup profile: --remote or --local.",
      options.json,
    );
    return false;
  }
  const stagedModeCount = getStagedModeCount(options);
  if (stagedModeCount > 1) {
    failInitArgument(
      "Use only one staged init mode: --detect-agents or --install-agents.",
      options.json,
    );
    return false;
  }
  if (options.yes && stagedModeCount > 0) {
    failInitArgument(
      "--yes cannot be combined with --detect-agents or --install-agents.",
      options.json,
    );
    return false;
  }
  if (options.json && stagedModeCount === 0) {
    failInitArgument(
      "--json is only supported with --detect-agents or --install-agents.",
      options.json,
    );
    return false;
  }
  return true;
}

function parseAgentIdList(value: string | undefined): string[] {
  if (!value) return [];
  const ids = value
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return [...new Set(ids)];
}

function findAgentsByIds(scan: ScanResult, ids: string[]): AgentDefinition[] {
  const detected = [
    ...scan.needsSetup,
    ...scan.alreadyConfigured,
    ...(scan.manualSetup ?? []),
  ];
  return ids
    .map((id) => detected.find((agent) => agent.id === id))
    .filter((agent): agent is AgentDefinition => Boolean(agent));
}

function validateInstallAgentIds(
  scan: ScanResult,
  ids: string[],
): { ok: true } | { ok: false; message: string; detectedIds: string[] } {
  const supportedIds = new Set(agentDefinitions.map((agent) => agent.id));
  const installableAgents = [
    ...scan.needsSetup,
    ...scan.alreadyConfigured,
    ...(scan.manualSetup ?? []),
  ];
  const detectedIds = installableAgents.map((agent) => agent.id);
  const detectedIdSet = new Set(detectedIds);
  const unsupported = new Map(
    scan.unsupported.map(({ agent, reason }) => [agent.id, reason]),
  );
  if (ids.length === 0) {
    return {
      ok: false,
      message:
        detectedIds.length > 0
          ? `Provide at least one agent ID. Detected IDs: ${detectedIds.join(", ")}.`
          : "Provide at least one agent ID. No supported agents are currently detected.",
      detectedIds,
    };
  }

  const unknown = ids.filter((id) => !supportedIds.has(id));
  if (unknown.length > 0) {
    return {
      ok: false,
      message: `Unsupported agent ID${unknown.length !== 1 ? "s" : ""}: ${unknown.join(", ")}.`,
      detectedIds,
    };
  }

  const unsupportedIds = ids.filter((id) => unsupported.has(id));
  if (unsupportedIds.length > 0) {
    const details = unsupportedIds
      .map((id) => `${id}: ${unsupported.get(id)}`)
      .join("; ");
    return {
      ok: false,
      message: `Agent ID${unsupportedIds.length !== 1 ? "s" : ""} cannot use project-level install: ${details}.`,
      detectedIds,
    };
  }

  const undetected = ids.filter((id) => !detectedIdSet.has(id));
  if (undetected.length > 0) {
    return {
      ok: false,
      message: `Agent ID${undetected.length !== 1 ? "s" : ""} not detected: ${undetected.join(", ")}. Detected IDs: ${detectedIds.length > 0 ? detectedIds.join(", ") : "none"}.`,
      detectedIds,
    };
  }

  return { ok: true };
}

function failWithUninstallCommand(
  reason: string,
  options: InitUninstallOptions,
  json?: boolean,
): void {
  const message = json
    ? reason
    : wrapInitProse(reason, process.stderr.columns).join("\n");
  failInitArgument(`${message}\n  ${uninstallCommand(options)}`, json);
}

interface ProjectSetupScope {
  projectPath: string;
}

async function resolveProjectSetupScope(
  options: { json?: boolean },
  fileSystemService: FileSystemService,
): Promise<ProjectSetupScope | null> {
  const projectPath = fileSystemService.getCwd();
  if (!(await fileSystemService.isDirectory(projectPath))) {
    failInitArgument(
      `Current directory does not exist or is not a directory: ${projectPath}`,
      options.json,
    );
    return null;
  }
  return { projectPath };
}

async function getStagedInstallAuthStatus(
  read: InitDependencies["readStagedSignIn"],
): Promise<StagedInstallAuthStatus | KeychainReadTimeoutError> {
  if (!read) return "not_checked";
  try {
    return await read();
  } catch (error) {
    if (error instanceof KeychainReadTimeoutError) return error;
    if (
      error instanceof ServiceUrlConfigError ||
      error instanceof AuthConfigError
    )
      return { configuration: error.message };
    return "not_checked";
  }
}

function buildAgenticInstallAuthPayload(
  authStatus: StagedInstallAuthStatus,
  cursorOnly: boolean,
): Record<string, unknown> {
  if (cursorOnly) {
    return {
      required: null,
      status: "managed_by_cursor",
      loginCommand: CURSOR_MCP_LOGIN_COMMAND,
      verificationCommands: [...CURSOR_MCP_VERIFICATION_COMMANDS],
    };
  }
  if (authStatus === "authenticated") {
    return { required: false, status: "authenticated" };
  }
  const reason = signInProblem(authStatus);
  if (reason) return { required: null, status: "not_checked", reason };
  const required = authStatus === "required" || authStatus === "unsaved";
  return {
    required: required ? true : null,
    status: required ? "required" : "not_checked",
    ...loginCommands(authStatus),
  };
}

function buildAgenticInstallInstructions(
  authStatus: StagedInstallAuthStatus,
  scope: InitSetupScope,
  guidance: GuidanceOutcome | null,
  changesMade: boolean,
  guidanceRequested: boolean,
  cursorConfigured: boolean,
  setupProfile: InitSetupMode,
): string[] {
  const commandOptions = { guidanceRequested, setupProfile };
  const guidanceInstruction = buildAgenticGuidanceInstruction(
    guidanceRequested,
    guidance,
  );
  const reloadInstructions = changesMade
    ? [getAgenticReloadInstruction(scope)]
    : [];
  const cursorInstructions = cursorConfigured
    ? [...CURSOR_REMOTE_VERIFICATION_INSTRUCTIONS]
    : [];
  const reason = signInProblem(authStatus);
  const signIn =
    authStatus === "authenticated"
      ? []
      : reason
        ? [reason]
        : authStatus === "required" || authStatus === "unsaved"
          ? [
              `Ask the user before running ${loginCommands(authStatus).command}.`,
              "Browser sign-in happens outside chat and terminal input.",
              "Do not ask the user to paste passwords, tokens, cookies, or GitHits sign-in codes into chat.",
            ]
          : [
              "Sign-in status was not checked.",
              `If the user is not already signed in, ask before running ${AGENT_LOGIN_COMMAND}.`,
            ];
  return [
    ...reloadInstructions,
    ...cursorInstructions,
    ...signIn,
    guidanceInstruction,
    getAgenticJsonVerifyInstruction(scope, commandOptions),
  ];
}

function getAgenticReloadInstruction(scope: InitSetupScope): string {
  return scope === "project"
    ? "Open a new coding agent session in this project so it reloads project MCP configuration and any supporting instructions."
    : "Open a new coding agent session so it reloads MCP configuration and any supporting instructions.";
}

const PLUGIN_TIMEOUT_GUIDANCE =
  "Guidance was skipped because the Codex plugin check timed out. Run setup again to install it.";
const CONFLICT_GUIDANCE =
  "Skipped until the GitHits entry above is fixed. Running setup again installs it.";

function buildAgenticGuidanceInstruction(
  guidanceRequested: boolean,
  guidance: GuidanceOutcome | null,
): string {
  if (!guidanceRequested) {
    return "Supporting instructions were intentionally not installed. If the user later asks for them, rerun staged install without --no-guidance.";
  }
  if (!guidance) {
    return "Supporting instruction status is unavailable. Review the installation result before retrying guidance setup.";
  }
  switch (guidance.status) {
    case "success":
      return "GitHits supporting instructions were installed or updated.";
    case "already_configured":
      return "GitHits supporting instructions were already configured.";
    case "skipped":
      if (
        guidance.message === CONFLICT_GUIDANCE ||
        guidance.message === PLUGIN_TIMEOUT_GUIDANCE
      )
        return guidance.message;
      return `No verified guidance target exists for the selected tools${guidance.message ? `: ${guidance.message}` : ""}. Rerunning the same command will not install supporting instructions.`;
    case "failed":
      if (guidance.retryCommand)
        return `Supporting instruction installation failed: ${guidance.message}\n${guidance.retryCommand} --json`;
      return `Supporting instruction installation failed${guidance.message ? `: ${guidance.message}` : ""}. Resolve the reported guidance failure before retrying.`;
  }
}

interface StagedConnections {
  copilotNotice?: string;
  usable: AgentDefinition[];
  targets: AgentDefinition[];
  requested: boolean;
  hostedOnly: boolean;
}

function failedSignInAdvice(outcomes: AgentOutcome[]): string {
  const failed = outcomes.filter((o) => o.status === "failed");
  const uncertain = failed.filter((o) => o.unconfirmed);
  const blocked = failed.filter((o) => !o.unconfirmed);
  const advice: string[] = [];
  if (blocked.length) {
    const names = formatAgentNames(blocked);
    advice.push(
      blocked.length === 1
        ? `${names} was not set up. Fix the error above and retry, then sign in.`
        : `${names} were not set up. Fix the errors above and retry, then sign in.`,
    );
  }
  if (uncertain.length)
    advice.push(
      `Could not confirm setup in ${formatAgentNames(uncertain)}. Check the result above before signing in.`,
    );
  return advice.join(" ");
}

// Verification can fail after a command ran or a file was written.
function setupChanged(
  outcomes: AgentOutcome[],
  guidance: GuidanceOutcome | null,
): boolean {
  return [...outcomes, guidance].some(
    (outcome) =>
      outcome?.changes?.some(({ change }) => change !== "unchanged") ??
      outcome?.status === "success",
  );
}

function printAgenticInstallJson(
  outcomes: AgentOutcome[],
  guidance: GuidanceOutcome | null,
  authStatus: StagedInstallAuthStatus,
  scope: InitSetupScope,
  guidanceRequested: boolean,
  connections: StagedConnections,
  setupProfile: InitSetupMode,
): void {
  const {
    usable,
    targets,
    requested: mcpSetupRequested,
    hostedOnly: hostManagedOnly,
  } = connections;
  const canAuthenticate =
    targets.length > 0 && (mcpSetupRequested || hostManagedOnly);
  const usableRemoteAgents = usable.filter(usesHostedMcp);

  const changesMade = setupChanged(outcomes, guidance);
  const cursorOnly = targets.length === 1 && targets[0]?.id === "cursor";
  const cursorConfigured = usable.some((agent) => agent.id === "cursor");
  let auth: Record<string, unknown> = {
    required: false,
    status: "not_applicable",
    reason: mcpSetupRequested
      ? failedSignInAdvice(outcomes)
      : "No MCP changes were needed; sign-in was not checked.",
  };
  if (canAuthenticate)
    auth =
      hostManagedOnly && !cursorOnly
        ? { required: null, status: "managed_by_host" }
        : buildAgenticInstallAuthPayload(
            authStatus,
            cursorOnly && hostManagedOnly,
          );
  const instructions =
    canAuthenticate && !hostManagedOnly
      ? buildAgenticInstallInstructions(
          authStatus,
          scope,
          guidance,
          changesMade,
          guidanceRequested,
          cursorConfigured,
          setupProfile,
        )
      : [
          ...(changesMade ? [getAgenticReloadInstruction(scope)] : []),
          buildAgenticGuidanceInstruction(guidanceRequested, guidance),
          ...(mcpSetupRequested && !targets.length
            ? [failedSignInAdvice(outcomes)]
            : []),
        ];
  if (guidance?.notice) instructions.unshift(guidance.notice);
  if (connections.copilotNotice)
    instructions.unshift(connections.copilotNotice);
  if (canAuthenticate && outcomes.some((o) => o.unconfirmed))
    instructions.unshift(
      failedSignInAdvice(outcomes.filter((o) => o.unconfirmed)),
    );
  instructions.push(
    ...remoteInstructions(usableRemoteAgents),
    ...outcomes.flatMap((outcome) => outcome.manualAction?.instructions ?? []),
    ...(!mcpSetupRequested || targets.length
      ? [
          getAgenticJsonVerifyInstruction(scope, {
            guidanceRequested,
            setupProfile,
          }),
        ]
      : []),
  );
  console.log(
    JSON.stringify(
      {
        mode: "install-agents",
        scope,
        setupProfile,
        outcomes: outcomes.map(({ unconfirmed: _, ...outcome }) => outcome),
        guidance: guidance
          ? {
              status: guidance.status,
              changes: guidance.changes,
              message: guidance.retryCommand
                ? `${guidance.message}\n${guidance.retryCommand} --json`
                : guidance.message,
            }
          : null,
        auth,
        remoteAuth: usableRemoteAgents.map((agent) => ({
          id: agent.id,
          instructions: remoteInstructions([agent]),
        })),
        instructions: [...new Set(instructions)],
      },
      null,
      2,
    ),
  );
}

async function runDetectAgentsMode(
  options: InitOptions,
  fileSystemService: FileSystemService,
  execService: ExecService,
  useColors: boolean,
): Promise<void> {
  const scope: InitSetupScope = options.project ? "project" : "user";
  const scan = await scanAgents(
    getInitAgentDefinitions(initSetupMode(options)),
    fileSystemService,
    execService,
    { scope },
  );
  const detection = await buildStagedDetection(
    scan,
    shouldInstallGuidanceForStaged(options),
    fileSystemService,
    execService,
    scope,
    initSetupMode(options),
    "detect",
  );
  if (options.json) {
    printAgenticDetectJson(detection, scope);
    return;
  }

  printAgenticDetectSummary(detection, useColors, scope, scan);
}

async function runInstallAgentsMode(
  options: InitOptions,
  fileSystemService: FileSystemService,
  execService: ExecService,
  readSignIn: InitDependencies["readStagedSignIn"],
  useColors: boolean,
): Promise<void> {
  const scope: InitSetupScope = options.project ? "project" : "user";
  const guidanceRequested = shouldInstallGuidanceForStaged(options);
  const setupProfile = initSetupMode(options);
  const commandOptions = { guidanceRequested, setupProfile };
  const requestedIds = parseAgentIdList(options.installAgents);
  const scan = await scanAgents(
    getInitAgentDefinitions(initSetupMode(options)),
    fileSystemService,
    execService,
    { scope, reusePlugins: requestedIds },
  );
  const validation = validateInstallAgentIds(scan, requestedIds);
  if (!validation.ok) {
    // A broken config directory can itself be the missing availability signal.
    for (const agent of scan.notDetected) {
      if (!requestedIds.includes(agent.id)) continue;
      const config = getAgentSetupConfig(agent, fileSystemService, scope);
      if (!config || agent.directoryUrl) continue;
      for (const file of getConfigFileSetups(config)) {
        const problem = await linkProblem(
          file.configPath,
          fileSystemService,
        ).catch(() => undefined);
        if (!problem) continue;
        const retry = formatInstallCommand(
          requestedIds.filter(
            (id) => id === agent.id || validation.detectedIds.includes(id),
          ),
          scope,
          commandOptions,
        );
        const detail = `${problem}, then run setup again:`;
        validation.message += options.json
          ? `\n${detail}\n${retry} --json`
          : `\n${wrapInitProse(detail).join("\n")}\n\n  ${retry}`;
      }
    }
    failInitArgument(validation.message, options.json, validation.detectedIds);
    return;
  }

  const selectedAgents = findAgentsByIds(scan, requestedIds);
  const manualAgents = selectedAgents.filter((agent) => agent.directoryUrl);
  const agents = selectedAgents.filter((agent) => !agent.directoryUrl);
  const mcpTargets = agents.filter((agent) =>
    scan.needsSetup.some((candidate) => candidate.id === agent.id),
  );
  const mcpTargetIds = new Set(mcpTargets.map((agent) => agent.id));
  const mcpSetupRequested = mcpTargets.length > 0;
  if (!options.json && agents.length) {
    console.log("Installing GitHits MCP:");
    console.log();
  }

  const outcomes = await installSelectedAgents(
    agents,
    scan,
    fileSystemService,
    execService,
    useColors,
    false,
    scope,
    commandOptions,
    options.json ? "json" : "text",
  );
  outcomes.push(...manualAgents.map(manualOutcome));
  const guidanceAgents = agents.filter((agent) => !setupBlocker(agent));
  const guidance = guidanceRequested
    ? await installGuidance(
        guidanceAgents,
        fileSystemService,
        execService,
        scope,
        setupProfile,
      )
    : null;
  explainSkippedGuidance(guidance, agents, fileSystemService, scope);
  const usableIds = new Set(
    outcomes
      .filter(
        (o) => o.status === "success" || o.status === "already_configured",
      )
      .map((o) => o.id),
  );
  const usableAgents = agents.filter((a) => usableIds.has(a.id));
  const targets = mcpSetupRequested
    ? usableAgents.filter((a) => mcpTargetIds.has(a.id))
    : usableAgents;
  const hostManagedOnly = targets.length > 0 && targets.every(usesHostedMcp);
  if (!options.json) {
    printInstallOutcomeSections(
      outcomes,
      agents,
      guidance,
      fileSystemService,
      useColors,
      scope,
      guidanceAgents,
    );
  }

  const failed = outcomes.filter((outcome) => outcome.status === "failed");
  if (guidance?.status === "failed") {
    failed.push({
      id: "githits-guidance",
      name: "GitHits guidance",
      status: "failed",
      message: guidance.message,
      changes: guidance.changes,
    });
  }
  const authCheck =
    mcpSetupRequested && targets.length && !hostManagedOnly
      ? await getStagedInstallAuthStatus(readSignIn)
      : "not_checked";
  const authStatus =
    authCheck instanceof KeychainReadTimeoutError ? "not_checked" : authCheck;
  if (failed.length > 0) {
    process.exitCode = 1;
  }

  const copilotNotice =
    scope === "project" &&
    outcomes.some((outcome) =>
      outcome.changes?.some(
        (change) =>
          change.kind === "config-file" &&
          change.change === "created" &&
          change.path ===
            fileSystemService.joinPath(fileSystemService.getCwd(), ".mcp.json"),
      ),
    ) &&
    (await fileSystemService.exists(
      fileSystemService.joinPath(
        fileSystemService.getCwd(),
        ".github",
        "mcp.json",
      ),
    ))
      ? "Copilot CLI now reads .mcp.json instead of .github/mcp.json. Check the shared file for other servers you still need."
      : undefined;
  if (options.json) {
    printAgenticInstallJson(
      outcomes,
      guidance,
      authStatus,
      scope,
      guidanceRequested,
      {
        usable: usableAgents,
        copilotNotice,
        targets,
        requested: mcpSetupRequested,
        hostedOnly: hostManagedOnly,
      },
      setupProfile,
    );
    rethrowKeychainReadTimeout(authCheck);
    return;
  }

  printManualActions(manualAgents, agents.length > 0);
  if (agents.length === 0) return;
  const installedAny = outcomes.some((outcome) => outcome.status === "success");
  const changesMade = setupChanged(outcomes, guidance);
  const pluginOnly =
    targets.length === 1 &&
    targets[0]?.id === "codex-cli" &&
    targets[0].mcpPlugin;
  console.log();
  if (failed.length === 0) {
    console.log(
      installedAny
        ? "GitHits MCP installation complete."
        : "GitHits MCP was already configured.",
    );
    if (targets.length && !pluginOnly) {
      console.log();
      printMcpServerSummary(useColors, installedAny, targets, scope);
    }
  } else {
    console.log("GitHits MCP installation completed with errors.");
  }
  console.log();
  if (copilotNotice) {
    printInitProse(`  ${copilotNotice}`);
    console.log();
  }
  const sharedGuidanceReady = hasSharedGuidanceOutcome(
    guidance,
    fileSystemService,
    scope,
  );
  if (sharedGuidanceReady) {
    printSharedGuidanceVisibility(scope);
  }
  if (changesMade) {
    printInitProse(`  ${getAgenticReloadInstruction(scope)}`);
    console.log();
  }
  if (mcpSetupRequested && !targets.length) {
    printInitProse(failedSignInAdvice(outcomes));
    printRemoteInstructions(usableAgents);
  } else {
    if (outcomes.some((o) => o.unconfirmed))
      printInitProse(failedSignInAdvice(outcomes.filter((o) => o.unconfirmed)));
    if (mcpSetupRequested && !hostManagedOnly) {
      const reason = signInProblem(authStatus);
      if (typeof authStatus === "object") {
        printInitProse(`  ${configurationAdvice(authStatus.configuration)}`);
        console.log(`\n    ${formatCommand(CHECK_SIGN_IN, useColors)}\n`);
      } else if (reason) printInitProse(`  ${reason}`);
      else if (authStatus === "authenticated") {
        printInitProse(
          `  GitHits MCP is installed${scope === "project" ? " for this project" : ""}. Local GitHits CLI authentication is active.`,
        );
      } else if (authStatus === "required" || authStatus === "unsaved") {
        printAgenticLoginInstructions(useColors, authStatus);
      } else printAgenticAuthNotChecked(useColors);
    }
    // Plugin-only setup already separates the banner and guidance from sign-in.
    printRemoteInstructions(usableAgents, !pluginOnly);
    if (!mcpSetupRequested)
      printInitProse("No MCP changes were needed; sign-in was not checked.");
    printInitProse("  Verify the setup without running init again:");
    console.log(`    ${getAgenticVerifyCommand(scope, commandOptions)}`);
  }
  printTroubleshootingLink();
  console.log();
  rethrowKeychainReadTimeout(authCheck);
}

function printAuthExplanation(options: InitOptions): void {
  printInitProse(
    "    GitHits authentication is required before your agent can use GitHits tools.",
  );
  console.log();
  if (options.browser === false) {
    printInitProse("    We'll print a sign-in URL to open in your browser.");
  } else {
    printInitProse(
      "    We'll open your browser to connect your account and print the sign-in URL in case the browser does not open.",
    );
  }
  printInitProse("    Credentials are stored on this machine.");
  console.log();
  printInitProse(
    "    Credentials are not added to your agent's configuration.",
  );
  console.log();
}

async function runInitAuthentication(
  options: InitOptions,
  promptService: PromptService,
  createLoginDeps: InitDependencies["createLoginDeps"],
  useColors: boolean,
  target: "skills" | "mcp" | "mcp-with-cursor",
  fs: FileSystemService,
): Promise<InitAuthStatus> {
  if (options.skipLogin) {
    console.log("  Skipping authentication (--skip-login).\n");
    return "skipped";
  }
  if (!createLoginDeps) {
    printTask(
      "warning",
      "Sign-in unavailable",
      `sign in later with \`${AGENT_LOGIN_COMMAND}\``,
      useColors,
    );
    return "unavailable";
  }

  const cancel = (): "cancelled" => {
    printInitProse("\n  Setup cancelled. No changes made to your tools.\n");
    return "cancelled";
  };
  while (true) {
    let loginResult: LoginFlowResult;
    let correction: InitRecovery | undefined;
    try {
      const loginDeps = await createLoginDeps({
        refreshFailureMode: "return-undefined",
      });
      if (loginDeps.envApiToken) {
        const problem = signInProblem(overrideStatus(loginDeps.envApiToken));
        if (problem) {
          printTask("warning", problem, undefined, useColors);
          return { kind: "override" };
        }
      }
      if (loginDeps.unsavedRefresh) {
        printTask(
          "warning",
          `Could not save your refreshed GitHits sign-in: ${loginDeps.unsavedRefresh}.`,
          undefined,
          useColors,
        );
        return { kind: "unsaved" };
      }
      if (loginDeps.hasValidToken) {
        printTask(
          "success",
          target === "mcp-with-cursor"
            ? "Already signed in (local CLI auth only)"
            : "Already signed in",
          undefined,
          useColors,
        );
        return "authenticated";
      }

      printAuthExplanation(options);
      if (!options.yes) {
        let authChoice: InitAuthStartChoice;
        try {
          authChoice = await promptService.select(
            options.browser === false
              ? "  Continue with sign-in and print the URL?"
              : "  Continue with browser sign-in?",
            AUTH_START_CHOICES,
            "sign_in",
          );
        } catch (err) {
          if (err instanceof ExitPromptError) {
            return cancel();
          }
          throw err;
        }

        if (authChoice === "skip") {
          printTask(
            "warning",
            "Sign-in skipped",
            `sign in later with \`${AGENT_LOGIN_COMMAND}\``,
            useColors,
          );
          return "skipped";
        }
        if (authChoice === "cancel") {
          return cancel();
        }
      }

      const loginOptions: OAuthCallbackOptions = {
        ...(options.browser !== undefined ? { browser: options.browser } : {}),
        ...(options.port !== undefined ? { port: options.port } : {}),
      };
      loginResult = await loginFlow(
        loginOptions,
        loginDeps,
        createInitLoginOutput(),
      );
    } catch (error) {
      if (
        error instanceof KeychainReadTimeoutError ||
        error instanceof ServiceUrlConfigError
      )
        throw error;
      if (error instanceof AuthConfigError && error.invalidStorageSetting) {
        const setting = error.invalidStorageSetting;
        const login = callbackLogin(options);
        printTask(
          "warning",
          `Sign-in skipped: ${invalidStorageMessage(setting)}`,
          undefined,
          useColors,
        );
        printInitProse('      Set it to "keychain" or "file", then sign in:');
        console.log(`\n        ${formatCommand(login, useColors)}`);
        return { kind: "storage", setting, login };
      }
      const message = error instanceof Error ? error.message : String(error);
      loginResult = { status: "failed", message };
      if (error instanceof AuthStoragePolicyError && error.keychainSettingsPath)
        loginResult.recovery = {
          kind: "keychain",
          path: error.keychainSettingsPath,
        };
    }

    if (loginResult.status === "already_authenticated") {
      printTask(
        "success",
        target === "mcp-with-cursor"
          ? "Already signed in (local CLI auth only)"
          : "Already signed in",
        undefined,
        useColors,
      );
      return "authenticated";
    }
    if (loginResult.status === "success") {
      printTask(
        "success",
        target === "mcp-with-cursor"
          ? "Signed in successfully (local CLI auth only)"
          : "Signed in successfully",
        undefined,
        useColors,
      );
      return "authenticated";
    }

    if (loginResult.recovery?.kind === "expired") {
      correction = {
        kind: "expired",
        browser: options.browser,
        port: options.port,
      };
      printTask(
        "warning",
        "Sign-in timed out after 5 minutes. The browser link has expired.",
        undefined,
        useColors,
      );
    } else if (loginResult.recovery?.kind === "unsaved") {
      correction = { kind: "unsaved" };
      printTask(
        "warning",
        `Sign-in completed, but GitHits could not save it. ${loginResult.recovery.reason}`,
        undefined,
        useColors,
      );
    } else if (loginResult.recovery?.kind === "keychain") {
      correction = {
        kind: "keychain",
        path: process.env.GITHITS_AUTH_STORAGE?.trim()
          ? undefined
          : formatSettingsPath(loginResult.recovery.path, fs),
      };
      printTask(
        "warning",
        "Could not read your saved GitHits sign-in: the system keychain is unavailable.",
        undefined,
        useColors,
      );
    } else {
      const loginError = loginResult.message.replaceAll("\n", "\n    ");
      const warning = /^Could not (?:start|finish) sign-in: /.test(loginError)
        ? loginError
        : `Login failed: ${loginError}`;
      printTask("warning", warning, undefined, useColors);
      console.log();
      if (loginResult.action) printInitProse(`    ${loginResult.action}\n`);
      else printAuthRecoveryHint(useColors, target === "skills");
    }
    if (options.yes) {
      if (correction) return correction;
      console.log("    Continuing without authentication...\n");
      return "failed_continue";
    }

    let choice: InitAuthRecoveryChoice;
    try {
      choice = await promptService.select(
        correction
          ? "  What would you like to do?"
          : "  Authentication failed. What would you like to do?",
        correction
          ? AUTH_RECOVERY_CHOICES.map(({ name, value }) => ({ name, value }))
          : AUTH_RECOVERY_CHOICES,
        loginResult.action && !loginResult.retryable
          ? "continue_without_auth"
          : "retry",
      );
    } catch (err) {
      if (err instanceof ExitPromptError) {
        return cancel();
      }
      throw err;
    }

    if (choice === "retry") {
      console.log();
      continue;
    }
    if (choice === "cancel") {
      return cancel();
    }

    if (correction) return correction;
    console.log("    Continuing without authentication...\n");
    return "failed_continue";
  }
}

function shouldPrintReady(authStatus: InitAuthStatus): boolean {
  return authStatus === "authenticated";
}

function hasSharedGuidanceOutcome(
  outcome: GuidanceOutcome | null,
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): boolean {
  if (
    !outcome ||
    (outcome.status !== "success" && outcome.status !== "already_configured")
  ) {
    return false;
  }
  const basePath =
    scope === "project"
      ? fileSystemService.getCwd()
      : fileSystemService.getHomeDir();
  const sharedRoot = fileSystemService.joinPath(
    basePath,
    ...SHARED_AGENTS_SKILL_ROOT,
  );
  return (outcome.changes ?? []).some(
    (change) =>
      change.kind === "skill" && isSharedGuidancePath(change.path, sharedRoot),
  );
}

function isSharedGuidancePath(path: string, sharedRoot: string): boolean {
  return (
    path === sharedRoot ||
    path.startsWith(`${sharedRoot}/`) ||
    path.startsWith(`${sharedRoot}\\`)
  );
}

function getSharedGuidanceRoot(
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): string {
  const basePath =
    scope === "project"
      ? fileSystemService.getCwd()
      : fileSystemService.getHomeDir();
  return fileSystemService.joinPath(basePath, ...SHARED_AGENTS_SKILL_ROOT);
}

function hasSharedGuidanceRemoval(
  outcome: GuidanceUninstallOutcome | null,
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): boolean {
  if (!outcome) return false;
  const sharedRoot = getSharedGuidanceRoot(fileSystemService, scope);
  return (outcome.changes ?? []).some(
    (change) =>
      change.kind === "skill" &&
      change.change === "removed" &&
      isSharedGuidancePath(change.path, sharedRoot) &&
      (fileSystemService.getDirname(change.path) === sharedRoot ||
        change.path ===
          fileSystemService.joinPath(
            fileSystemService.getDirname(change.path),
            "SKILL.md",
          )),
  );
}

function hasSharedGuidanceDetection(
  detection: StagedDetection,
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): boolean {
  if (!detection.guidanceRequested) return false;
  const sharedRoot = getSharedGuidanceRoot(fileSystemService, scope);
  return detection.entries.some((entry) => {
    if (entry.guidanceStatus !== "already_configured") return false;
    const agent = getInitAgentDefinitions(entry.setupProfile ?? "local").find(
      (candidate) => candidate.id === entry.id,
    );
    return (
      agent !== undefined &&
      getGuidanceSkillSetups([agent], fileSystemService, scope).some((setup) =>
        isSharedGuidancePath(setup.targetPath, sharedRoot),
      )
    );
  });
}

function printSharedGuidanceVisibility(scope: InitSetupScope): void {
  printInitProse(
    scope === "project"
      ? "  GitHits skills in .agents/skills/ are discovered by every compatible agent that reads that directory."
      : "  GitHits skills in ~/.agents/skills/ are discovered by every compatible agent that reads that directory.",
  );
  console.log();
}

function printSharedGuidanceRemovalVisibility(scope: InitSetupScope): void {
  printInitProse(
    scope === "project"
      ? "  `./.agents/skills` is shared, so other tools that read it no longer see these skills."
      : "  `~/.agents/skills` is shared, so other tools that read it no longer see these skills.",
  );
  if (scope === "project") console.log();
}

function printTerminalReload(scope: InitSetupScope): void {
  printInitProse(
    scope === "project"
      ? "  Open a new coding agent session in this project so it loads the project config and any supporting instructions."
      : `  ${getAgenticReloadInstruction(scope)}`,
  );
}

function callbackLogin({ browser, port }: OAuthCallbackOptions): string {
  const manual = browser === false ? " --no-browser" : "";
  return `${AGENT_LOGIN_COMMAND}${manual}${port === undefined ? "" : ` --port ${port}`}`;
}

function printSignInRecovery(
  recovery: InitRecovery,
  useColors: boolean,
  prefix = "",
  hosted = false,
): void {
  if (hosted)
    console.log(
      `  ${colorize("GitHits CLI (local integrations)", "bold", useColors)}`,
    );
  const indent = hosted ? "    " : "  ";
  const prose = (text: string) => printInitProse(indent + text);
  const command = (cmd: string) => formatCommand(cmd, useColors);
  switch (recovery.kind) {
    case "storage":
      prose(`Set ${recovery.setting} to "keychain" or "file", then sign in:`);
      console.log(`\n${indent}  ${command(recovery.login)}`);
      return;
    case "unsaved":
      prose("Once credential storage works, sign in again:");
      console.log(`\n${indent}  ${command(loginCommands("unsaved").command)}`);
      return;
    case "override":
      prose(
        `${prefix}Fix GITHITS_API_TOKEN as shown above, then check your sign-in:`,
      );
      console.log(`\n${indent}  ${command(CHECK_SIGN_IN)}`);
      return;
    case "expired": {
      prose(`${prefix}To get a new sign-in link, run:`);
      if (recovery.browser !== false) {
        console.log(`\n${indent}  ${command(callbackLogin(recovery))}\n`);
        prose("If the browser did not open or you are using SSH, run:");
      }
      console.log(
        `\n${indent}  ${command(callbackLogin({ ...recovery, browser: false }))}`,
      );
      return;
    }
    case "keychain":
      prose(
        `${prefix}GitHits can sign in once it can store your sign-in. Choose one:`,
      );
      console.log();
      prose("1. Unlock or fix your system keychain, then sign in:");
      console.log(`\n${indent}     ${command(AGENT_LOGIN_COMMAND)}\n`);
      prose("2. For CI or automation, set GITHITS_API_TOKEN.");
      console.log();
      if (recovery.path) {
        prose(
          `3. To store your sign-in unencrypted on disk, set \`storage\` in the \`[auth]\` section of \`${recovery.path}\` as shown below, then sign in. If the section already exists, update it.`,
        );
        console.log(`\n${indent}     [auth]\n${indent}     storage = "file"\n`);
      } else {
        prose(
          "3. To store your sign-in unencrypted on disk, set GITHITS_AUTH_STORAGE=file in your shell, then sign in.",
        );
        console.log();
      }
      prose(
        "   File storage is plaintext; use it only where local file access is trusted.",
      );
  }
}

function printScopedNextSteps(
  scope: InitSetupScope,
  authStatus: InitAuthStatus,
  useColors: boolean,
  changesMade: boolean,
  localAuthApplicable: boolean,
  remoteAgents: AgentDefinition[] = [],
  hostedAuthCompleted = false,
): void {
  const hostedReady =
    hostedAuthCompleted && !remoteAgents.length && !localAuthApplicable;
  const ready = shouldPrintReady(authStatus);
  printSection(
    hostedReady || (!remoteAgents.length && ready) ? "Ready" : "Next Steps",
    useColors,
  );
  if (changesMade) {
    printTerminalReload(scope);
    if (!remoteAgents.length) console.log();
  }
  if (typeof authStatus === "object") {
    const hosted = printRemoteInstructions(remoteAgents);
    printSignInRecovery(
      authStatus,
      useColors,
      hosted
        ? ""
        : scope === "project"
          ? "GitHits MCP is configured for this project. "
          : "GitHits MCP is configured. ",
      hosted,
    );
    if (hosted) {
      console.log();
      printTroubleshootingLink();
    }
    return;
  }
  if (hostedReady) {
    printInitProse("  GitHits sign-in is complete for the checked tools.");
    printTroubleshootingLink();
    return;
  }
  if (remoteAgents.length > 0) {
    printRemoteInstructions(remoteAgents);
    if (localAuthApplicable) {
      console.log(
        `  ${colorize("GitHits CLI (local integrations)", "bold", useColors)}`,
      );
      if (shouldPrintReady(authStatus)) {
        printInitProse("    Already signed in.");
      } else {
        printInitProse(
          authStatus === "failed_continue"
            ? "    Sign-in is required. Run:"
            : "    Sign-in was not checked. If needed, run:",
        );
        console.log(`      ${formatCommand(AGENT_LOGIN_COMMAND, useColors)}`);
      }
      console.log();
    }
    printTroubleshootingLink();
    return;
  }
  if (!localAuthApplicable) {
    printInitProse(
      scope === "project"
        ? "  GitHits MCP was unchanged for this project; supporting guidance was repaired."
        : "  GitHits MCP was unchanged; supporting guidance was repaired.",
    );
  } else if (ready) {
    printReadyNextSteps();
  } else if (authStatus === "failed_continue") {
    if (scope === "project") printProjectAuthRequiredNextSteps(useColors);
    else printAuthRequiredNextSteps(useColors);
  } else if (scope === "project") {
    printProjectAuthNotCheckedNextSteps(useColors);
  } else {
    printAuthNotCheckedNextSteps(useColors);
  }
}

function getConfigFileSetups(setup: SetupConfig): ConfigFileSetup[] {
  if (setup.method === "config-file") {
    return [setup];
  }
  if (setup.method === "composite") {
    return setup.steps.filter(
      (step): step is ConfigFileSetup => step.method === "config-file",
    );
  }
  return [];
}

interface UninstallEntry {
  name: string;
  setup: ConfigFileSetup;
}

async function sharedUninstallEntry(
  selected: UninstallEntry[],
  retained: AgentDefinition[],
  fs: FileSystemService,
): Promise<
  | { selected: string; retained: string; path: string; userPath: string }
  | undefined
> {
  if (!selected.length || !retained.length) return;
  const resolve = (path: string): Promise<string> =>
    fs.realpath(path).catch(() => path);
  const users = await Promise.all(
    retained.flatMap((agent) => {
      const setup = userConfigFile(agent, fs);
      return Array.from(userRemovalPaths(agent, fs), async (configPath) => ({
        name: agent.name,
        setup,
        configPath,
        path: await resolve(configPath),
      }));
    }),
  );
  for (const { name, setup } of selected) {
    const path = await resolve(setup.configPath);
    const other = users.find(
      (user) =>
        user.path === path &&
        setup.serversKey === user.setup.serversKey &&
        setup.serverName.toLowerCase() === user.setup.serverName.toLowerCase(),
    );
    if (other)
      return {
        selected: name,
        retained: other.name,
        path,
        userPath: other.configPath,
      };
  }
}

function rejectUninstall(
  reason: string,
  action: string,
  options: InitUninstallOptions,
  useColors: boolean,
): void {
  process.exitCode = 1;
  printInitProse(`  ${reason}`);
  printInitProse(`  ${action}`);
  console.log(
    `    ${formatCommand(uninstallCommand({ ...options, yes: false }), useColors)}`,
  );
  printInitProse("  No changes made.");
}

async function getProjectUninstallPlan(
  fileSystemService: FileSystemService,
): Promise<ProjectUninstallPlan> {
  const seenConfig = new Set<string>();
  const plan: ProjectUninstallPlan = {
    configRemovals: [],
  };
  for (const agent of agentDefinitions) {
    const setup = getAgentSetupConfig(agent, fileSystemService, "project");
    if (!setup) continue;
    const files = getConfigFileSetups(setup);
    // Pi's file depends on whether it used pi-mcp-adapter at setup time.
    if (agent.id === "pi")
      files.push(piNativeConfig(fileSystemService, "project"));
    for (const configSetup of files.flatMap((file) =>
      projectConfigFiles(agent.id, fileSystemService, file),
    )) {
      const key = `${configSetup.configPath}\0${configSetup.serversKey}\0${configSetup.serverName.toLowerCase()}`;
      if (seenConfig.has(key)) continue;
      seenConfig.add(key);
      plan.configRemovals.push({ name: agent.name, setup: configSetup });
    }
  }
  return plan;
}

async function cleanupLegacyProjectSetupState(
  fileSystemService: FileSystemService,
): Promise<{ removed: string[]; failed: ProjectUninstallFailure[] }> {
  const statePath = getLegacyProjectSetupStatePath(fileSystemService);
  try {
    if (!(await fileSystemService.exists(statePath))) {
      return { removed: [], failed: [] };
    }
    await fileSystemService.deleteFile(statePath);
    return { removed: [statePath], failed: [] };
  } catch (err) {
    return {
      removed: [],
      failed: [
        {
          path: statePath,
          reason: `Could not remove legacy project setup marker: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
    };
  }
}

function projectConfigFailure(
  path: string,
  failure: { message: string; invalidUtf8?: boolean },
): ProjectUninstallFailure {
  const repair = failure.message.replace(/, then run uninstall again\.$/, ".");
  return {
    path,
    retry: failure.invalidUtf8 || repair !== failure.message,
    reason: failure.invalidUtf8
      ? "This file is not valid UTF-8 text. It was left unchanged. Save it as UTF-8."
      : repair,
  };
}

function projectFailureDetail(
  path: string,
  message: string,
  fs: FileSystemService,
): string {
  const display = formatConfigPath(path, fs);
  return message.startsWith(`\`${display}\``)
    ? message
    : `${display}: ${message}`;
}

function printGuidanceRepairs(
  failures: GuidanceUninstallFailure[],
  retry?: string,
): void {
  const single = failures.length === 1 && retry !== undefined;
  for (const { reason } of failures) {
    printInitProse(`    - ${reason}${single ? ", then run this again:" : "."}`);
  }
  if (!retry) return;
  if (!single) printInitProse("    Then run this again:");
  console.log(`${single ? "        " : "      "}${retry}`);
}

function printProjectUninstallSummary(
  summary: ProjectUninstallSummary,
  fs: FileSystemService,
  retry: string,
  guidance?: GuidanceUninstallFailure[],
): void {
  const totalRemoved = summary.removed;
  const count = `${totalRemoved} item${totalRemoved === 1 ? "" : "s"}`;
  if (guidance) {
    printInitProse(`  Removed ${count}. Could not finish:`);
    printGuidanceRepairs(guidance, retry);
  } else if (!summary.failed.length) {
    printInitProse(
      totalRemoved
        ? `  Done! Removed ${count} from this project.`
        : "  Nothing to uninstall in this project.",
    );
  } else {
    printInitProse("  Project uninstall completed with errors.");
    printInitProse(`  Removed ${count}.`);
    printInitProse(
      `  Failed to remove ${summary.failed.length} item${summary.failed.length !== 1 ? "s" : ""}:`,
    );
    for (const failure of summary.failed) {
      console.log(
        `    - ${projectFailureDetail(failure.path, failure.reason, fs)}`,
      );
    }
    if (summary.failed.some((failure) => failure.retry)) {
      printInitProse("    Then run this again:");
      console.log(`      ${retry}`);
    }
  }
  console.log();
}

function printProjectUninstallRow(
  label: string,
  tone: ChangeRow["tone"],
  verb: string,
  path: string,
  fileSystemService: FileSystemService,
  useColors: boolean,
  message?: string,
): void {
  const detail = message
    ? projectFailureDetail(path, message, fileSystemService)
    : formatConfigPath(path, fileSystemService);
  const lines = renderChangeRows([{ tone, label, verb, detail }], {
    useColors,
    labelWidth: PROJECT_UNINSTALL_LABEL_WIDTH,
    verbWidth: CHANGE_VERB_WIDTH,
  });
  for (const line of lines) {
    console.log(line);
  }
}

async function runProjectMcpUninstall(
  options: InitUninstallOptions,
  deps: InitDependencies,
  useColors: boolean,
): Promise<void> {
  const { fileSystemService, promptService } = deps;
  const isInteractive = deps.isInteractive ?? true;
  const scope = await resolveProjectSetupScope({}, fileSystemService);
  if (!scope) return;
  const home = fileSystemService.getHomeDir();
  const resolve = (path: string): Promise<string> =>
    fileSystemService.realpath(path).catch(() => path);
  if ((await resolve(home)) === (await resolve(scope.projectPath))) {
    return rejectUninstall(
      "Your home folder is not a project: its config files are your user config.",
      "To remove GitHits from your tools, run in a terminal:",
      { keepGuidance: options.keepGuidance },
      useColors,
    );
  }
  const projectPlan = await getProjectUninstallPlan(fileSystemService);

  const retryCommand = uninstallCommand({ ...options, project: true });
  const checks = await Promise.all(
    projectPlan.configRemovals.map(async ({ name, setup }) => ({
      name,
      setup,
      check: await getConfigUninstallCheckStatus(setup, fileSystemService),
    })),
  );
  const configured = checks.filter(
    (entry) => entry.check.status === "configured",
  );
  const shared = await sharedUninstallEntry(
    checks.filter(({ check }) => check.status !== "not_configured"),
    agentDefinitions,
    fileSystemService,
  );
  if (shared) {
    return rejectUninstall(
      `This project's ${shared.selected} config is the same file as your user ${shared.retained} config (\`${formatConfigPath(shared.userPath, fileSystemService)}\`), so removing GitHits here would remove it everywhere.`,
      "Give the project its own config file, then run in a terminal:",
      { ...options, project: true },
      useColors,
    );
  }
  console.log(`  Project: ${scope.projectPath}`);

  const failedChecks = checks.flatMap(({ setup, check }) =>
    check.status === "failed"
      ? [projectConfigFailure(setup.configPath, check)]
      : [],
  );
  for (const failure of failedChecks) {
    printProjectUninstallRow(
      PROJECT_CONFIG_ROW_LABEL,
      "error",
      "failed",
      failure.path,
      fileSystemService,
      useColors,
      failure.reason,
    );
  }
  const legacyStatePath = getLegacyProjectSetupStatePath(fileSystemService);
  const legacyProbeFailures: ProjectUninstallFailure[] = [];
  let hasLegacyState = false;
  try {
    hasLegacyState = await fileSystemService.exists(legacyStatePath);
  } catch (err) {
    legacyProbeFailures.push({
      path: legacyStatePath,
      reason: `Could not inspect legacy project setup marker: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
  const summary: ProjectUninstallSummary = {
    removed: 0,
    failed: failedChecks.concat(legacyProbeFailures),
  };

  if (!configured.length && !hasLegacyState) {
    const guidance = options.keepGuidance
      ? null
      : await planGuidanceUninstall(
          agentDefinitions,
          fileSystemService,
          "project",
        );
    if (
      !guidance ||
      !(await hasGuidanceToUninstall(guidance.steps, fileSystemService))
    ) {
      for (const line of guidance?.retained.keptLinks ?? [])
        printInitProse(`    ${line}`);
      if (summary.failed.length) process.exitCode = 1;
      printProjectUninstallSummary(summary, fileSystemService, retryCommand);
      return;
    }
  }

  if (!isInteractive && !options.yes) {
    printInitProse(
      "  Project uninstall needs confirmation. Because this session is non-interactive, no changes were made.",
    );
    console.log();
    printInitProse(`  ${projectRemovalInstruction(options.keepGuidance)}`);
    console.log(
      `    ${formatCommand(uninstallCommand({ ...options, project: true, yes: true }), useColors)}`,
    );
    console.log();
    return;
  }

  if (!options.yes) {
    for (const { setup } of configured)
      console.log(
        `    Config: ${formatConfigPath(setup.configPath, fileSystemService)}`,
      );
    let accepted: boolean;
    try {
      accepted = await promptService.confirm(
        options.keepGuidance
          ? "Remove GitHits MCP config from this project?"
          : "Remove GitHits MCP config and guidance from this project?",
        false,
      );
    } catch (err) {
      if (err instanceof ExitPromptError) {
        printInitProse("\n  Uninstall cancelled. No changes made.\n");
        return;
      }
      throw err;
    }
    if (!accepted) {
      printInitProse("  Project uninstall skipped. No changes made.");
      console.log();
      return;
    }
  }

  for (const { setup } of configured) {
    const result = await executeConfigFileUninstall(setup, fileSystemService);
    if (result.status === "removed") {
      summary.removed++;
      printProjectUninstallRow(
        PROJECT_CONFIG_ROW_LABEL,
        "ok",
        "updated",
        setup.configPath,
        fileSystemService,
        useColors,
      );
    } else if (result.status === "failed") {
      const failure = projectConfigFailure(setup.configPath, result);
      summary.failed.push(failure);
      printProjectUninstallRow(
        PROJECT_CONFIG_ROW_LABEL,
        "error",
        "failed",
        setup.configPath,
        fileSystemService,
        useColors,
        failure.reason,
      );
    }
  }

  if (legacyProbeFailures.length === 0) {
    const legacyCleanup =
      await cleanupLegacyProjectSetupState(fileSystemService);
    for (const path of legacyCleanup.removed) {
      summary.removed++;
      printProjectUninstallRow(
        LEGACY_PROJECT_MARKER_ROW_LABEL,
        "ok",
        "removed",
        path,
        fileSystemService,
        useColors,
      );
    }
    for (const failure of legacyCleanup.failed) {
      summary.failed.push(failure);
      printProjectUninstallRow(
        LEGACY_PROJECT_MARKER_ROW_LABEL,
        "error",
        "failed",
        failure.path,
        fileSystemService,
        useColors,
        failure.reason,
      );
    }
  }

  const guidanceOutcome = options.keepGuidance
    ? null
    : await uninstallGuidance(agentDefinitions, fileSystemService, "project");
  if (guidanceOutcome) {
    printGuidanceUninstallOutcome(
      guidanceOutcome,
      fileSystemService,
      useColors,
      PROJECT_UNINSTALL_LABEL_WIDTH,
    );
    summary.removed += guidanceOutcome.removedTargets;
    if (
      hasSharedGuidanceRemoval(guidanceOutcome, fileSystemService, "project")
    ) {
      printSharedGuidanceRemovalVisibility("project");
    }
  }

  const failures = guidanceOutcome?.failures;
  if (summary.failed.length || failures) process.exitCode = 1;
  // Config and cleanup errors already have rows, but a failed marker probe
  // would otherwise only appear in the summary replaced by repair steps.
  if (failures) {
    for (const failure of legacyProbeFailures)
      printInitProse(
        `    - ${projectFailureDetail(failure.path, failure.reason, fileSystemService)}`,
      );
  }
  printProjectUninstallSummary(
    summary,
    fileSystemService,
    retryCommand,
    failures,
  );
}

function printNonInteractiveUninstallGuidance(
  options: InitUninstallOptions,
  useColors: boolean,
): void {
  printInitProse(
    "  Uninstall is interactive. Because this session is non-interactive, no changes were made.",
  );
  console.log();
  printInitProse(
    "  To remove GitHits from all configured tools for your user account, run:",
  );
  console.log(
    `    ${formatCommand(uninstallCommand({ ...options, yes: true }), useColors)}`,
  );
  console.log();
  printInitProse("  To remove project-level GitHits MCP config, run:");
  console.log(
    `    ${formatCommand(uninstallCommand({ ...options, project: true, yes: true }), useColors)}`,
  );
  console.log();
}

/** Build the deselect-to-keep checkbox for the uninstall flow. */
function buildUninstallAgentChoices(
  scan: UninstallScanResult,
): CheckboxChoice<AgentDefinition>[] {
  return [
    ...scan.configured.map((agent) => ({
      name: `${agent.name} (configured)`,
      value: agent,
      checked: true,
    })),
    ...scan.notConfigured.map((agent) => ({
      name: `${agent.name} (not configured)`,
      value: agent,
      disabled: "not configured" as const,
    })),
  ];
}

/**
 * Map an uninstall change to a display row for the given agent. Both "removed"
 * and "unchanged" use the ok tone (green ✓): for uninstall the desired end
 * state is "GitHits absent", which holds in both cases. This matches install,
 * where "unchanged" is likewise a ✓ rather than a warning.
 */
function uninstallChangeToRow(
  name: string,
  change: UninstallChange,
  fileSystemService: FileSystemService,
): ChangeRow {
  switch (change.kind) {
    case "config-file":
    case "skill":
    case "managed-block":
      return {
        tone: "ok",
        label: name,
        verb: change.change,
        detail: formatConfigPath(change.path, fileSystemService),
      };
    case "command":
      return {
        tone: "ok",
        label: name,
        verb: change.change,
        detail: change.command,
      };
  }
}

function visibleChangeRows<T extends SetupChange | UninstallChange>(
  name: string,
  changes: T[] | undefined,
  fileSystemService: FileSystemService,
  unchangedCommandDetail: string | undefined,
  showSyntheticUnchanged: boolean,
  toRow: (
    name: string,
    change: T,
    fileSystemService: FileSystemService,
  ) => ChangeRow,
): ChangeRow[] {
  const allChanges = changes ?? [];
  const visibleChanges = allChanges.filter(
    (change) => change.kind !== "command" || change.change === "ran",
  );
  const hiddenCommandChanges = allChanges.filter(
    (change) => change.kind === "command" && change.change === "unchanged",
  );
  const hasVisibleCommandChange = visibleChanges.some(
    (change) => change.kind === "command",
  );
  const rows: ChangeRow[] = [];

  if (
    showSyntheticUnchanged &&
    hiddenCommandChanges.length > 0 &&
    !hasVisibleCommandChange &&
    unchangedCommandDetail
  ) {
    rows.push({
      tone: "ok",
      label: name,
      verb: "unchanged",
      detail: unchangedCommandDetail,
    });
  } else if (
    showSyntheticUnchanged &&
    visibleChanges.length === 0 &&
    hiddenCommandChanges.length > 0
  ) {
    rows.push({ tone: "ok", label: name, verb: "unchanged", detail: "" });
  }

  let commandRows = 0;
  for (const change of visibleChanges) {
    if (change.kind === "command") {
      const commandChange = change as Extract<T, { kind: "command" }>;
      rows.push(
        commandRows === 0
          ? toRow(name, commandChange, fileSystemService)
          : { tone: "ok", label: "", verb: "", detail: commandChange.command },
      );
      commandRows += 1;
    } else {
      rows.push(toRow(name, change, fileSystemService));
    }
  }

  return rows;
}

/**
 * Build display rows for one agent's uninstall outcome. Config-file changes
 * show their paths; CLI command rows show only commands that actually ran, or
 * the read-only check command when every CLI command was already unnecessary.
 */
function uninstallOutcomeRows(
  outcome: AgentUninstallOutcome,
  fileSystemService: FileSystemService,
  unchangedCommandDetail?: string,
): ChangeRow[] {
  const rows = visibleChangeRows(
    outcome.name,
    outcome.changes,
    fileSystemService,
    unchangedCommandDetail,
    outcome.status !== "failed",
    uninstallChangeToRow,
  );
  if (outcome.status === "failed") {
    rows.push({
      tone: "error",
      label: outcome.name,
      verb: "failed",
      detail:
        typeof outcome.checkRecovery === "object"
          ? "still configured"
          : outcome.checkRecovery
            ? "could not confirm removal"
            : (outcome.message ?? "uninstall failed"),
    });
  } else if (rows.length === 0) {
    rows.push({
      tone: "ok",
      label: outcome.name,
      verb: outcome.status === "removed" ? "removed" : "unchanged",
      detail: "",
    });
  }
  return rows;
}

/** Render an uninstall outcome's rows and any warnings. */
function printUninstallOutcome(
  outcome: AgentUninstallOutcome,
  fileSystemService: FileSystemService,
  useColors: boolean,
  labelWidth: number,
  unchangedCommandDetail?: string,
): void {
  const lines = renderChangeRows(
    uninstallOutcomeRows(outcome, fileSystemService, unchangedCommandDetail),
    { useColors, labelWidth, verbWidth: CHANGE_VERB_WIDTH },
  );
  for (const line of lines) {
    console.log(line);
  }
  for (const warn of outcome.warnings ?? []) {
    console.log(`    ${warning(`Warning: ${warn}`, useColors)}`);
  }
}

/**
 * Remove GitHits from the selected agents, verifying each removal. Mirrors
 * installSelectedAgents: no per-agent prompt (the selection is the consent).
 */
async function uninstallSelectedAgents(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  execService: ExecService,
  useColors: boolean,
  labelWidth: number,
): Promise<AgentUninstallOutcome[]> {
  const outcomes: AgentUninstallOutcome[] = [];

  for (const agent of agents) {
    const setupConfig = getResolvedSetupConfig(agent, fileSystemService);
    const uninstallConfig =
      agent.resolvedUninstallConfig ??
      (setupConfig.method === "config-file"
        ? setupConfig
        : agent.getUninstallConfig?.(
            fileSystemService,
            agent.resolvedSetupContext,
          ));

    if (!uninstallConfig) {
      const outcome: AgentUninstallOutcome = {
        id: agent.id,
        name: agent.name,
        status: "failed",
        message: `${agent.name} does not have a verified uninstall command.`,
      };
      outcomes.push(outcome);
      printUninstallOutcome(outcome, fileSystemService, useColors, labelWidth);
      continue;
    }

    let result =
      uninstallConfig.method === "cli"
        ? await executeCliUninstall(
            uninstallConfig,
            fileSystemService,
            execService,
          )
        : uninstallConfig.method === "config-file"
          ? await executeConfigFileUninstall(uninstallConfig, fileSystemService)
          : uninstallConfig.method === "skill"
            ? await executeSkillUninstall(uninstallConfig, fileSystemService)
            : await executeManagedBlockUninstall(
                uninstallConfig,
                fileSystemService,
              );

    let checkRecovery: AgentUninstallOutcome["checkRecovery"];
    if (
      // A CLI can report absence while its effective settings still list GitHits.
      (result.status === "removed" ||
        (uninstallConfig.method === "cli" &&
          result.status === "not_configured")) &&
      !agent.skipUninstallVerification
    ) {
      const verification = await verifyAgentUnconfigured(
        agent,
        fileSystemService,
        execService,
      );
      if (!verification.ok) {
        checkRecovery = verification.checkRecovery;
        result = {
          status: "failed",
          message:
            verification.message ??
            `${agent.name} verification failed after uninstall.`,
          warnings: result.warnings,
          changes: result.changes,
        };
      }
    }

    const outcome: AgentUninstallOutcome = {
      id: agent.id,
      name: agent.name,
      status: result.status,
      message: result.status === "failed" ? result.message : undefined,
      invalidUtf8: result.invalidUtf8,
      checkRecovery,
      warnings: result.warnings,
      changes: result.changes,
    };
    outcomes.push(outcome);
    if (outcome.status !== "not_configured" || outcome.warnings?.length) {
      printUninstallOutcome(
        outcome,
        fileSystemService,
        useColors,
        labelWidth,
        getSetupCheckDetail(setupConfig, fileSystemService),
      );
    }
  }

  return outcomes;
}

async function runUserMcpUninstall(
  options: InitUninstallOptions,
  deps: InitDependencies,
  useColors: boolean,
): Promise<void> {
  // A cancelled, rejected or empty selection changed nothing; skip the note.
  if ((await removeUserMcp(options, deps, useColors)) === "stopped") return;
  // Uninstall never removes plugins; say so when one still provides GitHits.
  const plugin = await findClaudeGitHitsPlugin(deps.execService);
  if (plugin) {
    printInitProse(
      `  The ${plugin} Claude Code plugin still provides GitHits. To remove it, use /plugin in Claude Code.`,
    );
    console.log();
  }
}

async function removeUserMcp(
  options: InitUninstallOptions,
  deps: InitDependencies,
  useColors: boolean,
): Promise<"stopped" | undefined> {
  const { fileSystemService, promptService, execService } = deps;

  const userAgents = userRemovalAgents();
  const scan = await scanAgentsForUninstall(
    userAgents,
    fileSystemService,
    execService,
  );
  if (!scan.configured.length && !scan.failed.length && options.keepGuidance) {
    printInitProse("  Nothing to uninstall.");
    return;
  }

  // Select which configured tools to remove from. The selection is the
  // consent — no per-agent confirmation. All configured tools are pre-checked;
  // deselect the ones to keep. --yes removes from all. (initUninstallAction
  // already routes non-interactive-without-yes to guidance, so reaching the
  // checkbox below always means an interactive session.)
  let toRemove: AgentDefinition[];
  if (options.yes || scan.configured.length === 0) {
    toRemove = scan.configured;
  } else {
    for (const outcome of scan.failed) {
      console.log(
        `    ${errorFmt(`${outcome.name} — cannot inspect config`, useColors)}`,
      );
    }
    try {
      toRemove = await promptService.checkbox(
        "  Select which tools to remove GitHits from:",
        buildUninstallAgentChoices(scan),
      );
    } catch (err) {
      if (err instanceof ExitPromptError) {
        console.log("\n  Uninstall cancelled. No changes made.\n");
        return "stopped";
      }
      throw err;
    }
  }

  if (
    toRemove.length === 0 &&
    scan.failed.length === 0 &&
    (options.keepGuidance || scan.configured.length > 0)
  ) {
    printTask("skipped", "Uninstall skipped", "no tools selected", useColors);
    console.log();
    return "stopped";
  }

  const selectedIds = new Set(toRemove.map((agent) => agent.id));
  // One choice per host, one transaction and verification per file.
  const removals = toRemove.flatMap(
    (agent) =>
      agent.removalFiles?.map((file) => ({
        ...agent,
        resolvedSetupConfig: file,
        resolvedUninstallConfig: file,
      })) ?? [agent],
  );
  const shared = await sharedUninstallEntry(
    removals.map((agent) => ({
      name: agent.name,
      setup:
        agent.resolvedSetupConfig?.method === "config-file"
          ? agent.resolvedSetupConfig
          : userConfigFile(agent, fileSystemService),
    })),
    options.yes ? [] : userAgents.filter((agent) => !selectedIds.has(agent.id)),
    fileSystemService,
  );
  if (shared) {
    rejectUninstall(
      `${shared.selected} and ${shared.retained} share the GitHits entry in \`${formatConfigPath(await restoreHomePrefix(shared.path, fileSystemService), fileSystemService)}\`.`,
      "To remove GitHits from only one tool, give them separate config files.\n  To choose again, run:",
      options,
      useColors,
    );
    return "stopped";
  }
  const labelWidth = toRemove.reduce(
    (width, agent) => Math.max(width, agent.name.length),
    options.keepGuidance ? 0 : "GitHits guidance".length,
  );
  const selectedOutcomes = await uninstallSelectedAgents(
    removals,
    fileSystemService,
    execService,
    useColors,
    labelWidth,
  );
  const outcomes = [...scan.failed, ...selectedOutcomes];
  // Interactive checkbox consent scopes guidance cleanup too. Scope-wide
  // modes still clean orphaned guidance, while retained/failed agents protect
  // any guidance path they share with a selected agent.
  const cleanupAllGuidance =
    Boolean(options.yes) || scan.configured.length === 0;
  const protectedGuidanceIds = new Set([
    ...scan.configured
      .filter((agent) => !selectedIds.has(agent.id))
      .map((agent) => agent.id),
    ...scan.notConfigured.map((agent) => agent.id),
    ...outcomes
      .filter((outcome) => outcome.status === "failed")
      .map((outcome) => outcome.id),
  ]);
  const guidanceOutcome = options.keepGuidance
    ? null
    : await uninstallGuidance(
        cleanupAllGuidance ? agentDefinitions : toRemove,
        fileSystemService,
        "user",
        cleanupAllGuidance
          ? undefined
          : agentDefinitions.filter((agent) =>
              protectedGuidanceIds.has(agent.id),
            ),
      );
  if (guidanceOutcome) {
    printGuidanceUninstallOutcome(
      guidanceOutcome,
      fileSystemService,
      useColors,
      labelWidth,
    );
    if (hasSharedGuidanceRemoval(guidanceOutcome, fileSystemService, "user")) {
      printSharedGuidanceRemovalVisibility("user");
    }
  }

  // Multiple files can belong to one selected tool. A partial failure counts once.
  const failedIds = new Set(
    outcomes.filter((o) => o.status === "failed").map((o) => o.id),
  );
  const failed = failedIds.size;
  const removed = new Set(
    outcomes
      .filter((o) => o.status === "removed" && !failedIds.has(o.id))
      .map((o) => o.id),
  ).size;
  const guidanceRemoved = guidanceOutcome?.status === "removed";
  const guidanceFailed = guidanceOutcome?.status === "failed";
  const manualRepair = guidanceOutcome?.failures?.some(
    (failure) => failure.manual,
  );

  if (
    selectedOutcomes.some(
      (o) => o.status !== "not_configured" || o.warnings?.length,
    ) ||
    guidanceOutcome?.removedTargets ||
    manualRepair ||
    guidanceOutcome?.protectedCount
  )
    console.log();
  if (failed > 0 || guidanceFailed) {
    process.exitCode = 1;
  } else if (removed > 0) {
    console.log("  Done! GitHits MCP configuration was removed.");
  } else if (guidanceRemoved) {
    console.log("  Done! GitHits guidance was removed.");
  } else if (!guidanceOutcome?.protectedCount) {
    printInitProse("  Nothing to uninstall.");
    return;
  }

  if (removed > 0) {
    printInitProse(
      `  Removed GitHits from ${removed} tool${removed !== 1 ? "s" : ""}.`,
    );
  }
  if (failed > 0) {
    printInitProse(
      `  Could not remove GitHits from ${failed} tool${failed !== 1 ? "s" : ""}:`,
    );
    const retry = uninstallCommand(
      manualRepair ? { ...options, keepGuidance: true } : options,
    );
    const sharedRetry =
      guidanceFailed ||
      outcomes.filter((o) => o.checkRecovery || o.invalidUtf8).length > 1;
    for (const outcome of outcomes.filter((o) => o.status === "failed")) {
      const recovery = outcome.invalidUtf8
        ? sharedRetry
          ? "."
          : `, then run \`${retry}\` again.`
        : "";
      const detail = outcome.message ?? "Unknown error";
      const message =
        outcome.invalidUtf8 &&
        (removed > 0 ||
          guidanceOutcome?.changes?.some(
            (change) => change.change === "removed",
          ))
          ? detail.replace(
              "Nothing was changed.",
              "This file was left unchanged.",
            )
          : detail;
      if (typeof outcome.checkRecovery === "object") {
        const { check } = outcome.checkRecovery;
        printInitProse(`    - ${message}`);
        printInitProse(
          `      ${check}${sharedRetry ? "." : ", then run this again:"}`,
        );
        if (!sharedRetry) console.log(`        ${retry}`);
      } else if (outcome.checkRecovery) {
        const next = sharedRetry
          ? "."
          : outcome.checkRecovery === "listed"
            ? ". If it is still listed, run uninstall again:"
            : ", then run uninstall again:";
        printInitProse(`    - ${message}${next}`);
        if (!sharedRetry) console.log(`\n        ${retry}`);
      } else if (guidanceFailed) {
        printInitProse(
          `    - ${outcome.name}: ${message.replace(/, then run uninstall again\.$/, ".")}${recovery}`,
        );
      } else {
        console.log(`    - ${outcome.name}: ${message}${recovery}`);
      }
      for (const warn of outcome.warnings ?? []) {
        console.log(`      Warning: ${warn}`);
      }
    }
    if (sharedRetry) {
      if (guidanceOutcome?.failures && !manualRepair)
        printGuidanceRepairs(guidanceOutcome.failures);
      printInitProse("    Then run this again:");
      console.log(`      ${retry}`);
    }
  } else if (guidanceOutcome?.failures && !manualRepair) {
    printGuidanceRepairs(guidanceOutcome.failures, uninstallCommand(options));
  }

  if (failed > 0 || guidanceFailed) {
    console.log("  Uninstall completed with errors.");
  }
  console.log();
}

async function verifyAgentConfigured(
  agent: (typeof agentDefinitions)[number],
  fileSystemService: FileSystemService,
  execService: ExecService,
  scope: InitSetupScope,
): Promise<{
  ok: boolean;
  message?: string;
  retrySetup?: SetupResult["retrySetup"];
}> {
  const postCheck = await scanAgents([agent], fileSystemService, execService, {
    scope,
    reusePlugins: false,
  });
  const checkedAgent = [
    ...postCheck.alreadyConfigured,
    ...postCheck.needsSetup,
  ].find((candidate) => candidate.id === agent.id);
  if (checkedAgent?.resolvedSetupCheckStatus === "configured") {
    return { ok: true };
  }
  if (checkedAgent?.resolvedSetupCheckStatus === "disabled") {
    return {
      ok: false,
      message: `${agent.name} verification failed: the githits entry is disabled. Re-enable or remove it, then run init again.`,
    };
  }
  if (checkedAgent?.resolvedSetupCheckStatus === "probe_failed") {
    if (hasServerConflict(checkedAgent))
      agent.resolvedFileError = checkedAgent.resolvedFileError;
    return {
      ok: false,
      message: checkFailure(
        checkedAgent,
        fileSystemService,
        "setup",
        checkedAgent.failedCheck,
        scope,
      ),
      retrySetup:
        checkedAgent.failedCheck?.kind === "command" ? "if_missing" : true,
    };
  }
  if (checkedAgent?.resolvedSetupCheckStatus === "non_canonical") {
    return {
      ok: false,
      message: `${agent.name} verification failed: the githits entry is present but does not match the expected setup.`,
    };
  }
  if (checkedAgent?.resolvedSetupCheckStatus === "not_configured") {
    return {
      ok: false,
      message: `${agent.name} verification failed: not configured after setup.`,
    };
  }
  return {
    ok: false,
    message: `${agent.name} verification failed: agent not detected after setup.`,
  };
}

/** These probe outcomes stop setup before any MCP writes. */
function isSetupBlocked(agent: AgentDefinition): boolean {
  return (
    !!agent.resolvedFileError ||
    agent.resolvedSetupCheckStatus === "disabled" ||
    agent.resolvedSetupCheckStatus === "probe_failed"
  );
}

function setupConfigPaths(
  config: SetupConfig,
  fs: FileSystemService,
): string[] {
  const paths = getConfigFileSetups(config).map((setup) => setup.configPath);
  if (config.method === "cli") {
    if (config.check?.kind === "file") paths.push(config.check.path);
    else if (config.configPath) paths.push(config.configPath);
  }
  return paths.map((path) => `\`${formatConfigPath(path, fs)}\``);
}

function disabledEntryMessage(
  config: SetupConfig,
  fs: FileSystemService,
): string {
  const paths = setupConfigPaths(config, fs);
  const location = paths.length ? ` in ${paths.join(", ")}` : "";
  return `Re-enable or remove the disabled \`githits\` entry${location}.`;
}

// The JSON form can print private headers and environment values.
function codexCheckCommand(
  fs: FileSystemService,
  command = "codex mcp get githits",
): string {
  const home = relativeCodexHome(fs);
  return `From your home folder,${home ? ` with \`CODEX_HOME\` set to \`${home}\`,` : ""} run \`${command}\``;
}

/** Describe the actual failed check, including a failed alternate transport. */
export function checkFailure(
  agent: AgentDefinition,
  fs: FileSystemService,
  phase: "before" | "setup" | "uninstall" = "before",
  check: AgentDefinition["failedCheck"] = agent.failedCheck,
  scope: InitSetupScope = "user",
): string {
  const lead =
    phase === "setup"
      ? `Could not confirm GitHits setup in ${agent.name}.`
      : phase === "uninstall"
        ? `Could not confirm GitHits removal from ${agent.name}.`
        : `Could not check ${agent.name}.`;
  if (check?.kind === "codex-plugin-timeout")
    return `The Codex plugin check timed out. ${codexCheckCommand(fs, CODEX_PLUGIN_LIST_COMMAND)} and wait for it to finish`;
  if (check?.kind === "command") {
    const action =
      agent.id === "codex-cli"
        ? codexCheckCommand(fs)
        : `Run \`${formatPiExecutable(check.command, process.platform)} list\``;
    const purpose =
      phase === "before"
        ? "to see the error"
        : agent.id === "pi"
          ? scope === "user"
            ? "to check whether pi-mcp-adapter is listed under User packages"
            : "to check whether pi-mcp-adapter is listed"
          : "to check the GitHits entry";
    return `${lead} ${action} ${purpose}`;
  }
  if (agent.resolvedFileError)
    return `${lead} ${fileProblemMessage(agent.resolvedFileError, fs, "check")}`;
  if (check?.detail)
    return `${lead} \`${formatConfigPath(check.path, fs)}\` ${check.detail}. Fix the file`;
  const path = check?.path;
  return `${lead} Check permissions, syntax and the GitHits entry${path ? ` in \`${formatConfigPath(path, fs)}\`` : ""}`;
}

async function executeAgentSetupWithVerification(
  agent: AgentDefinition,
  fileSystemService: FileSystemService,
  execService: ExecService,
  scope: InitSetupScope,
): Promise<SetupResult> {
  const config = getResolvedSetupConfig(agent, fileSystemService);
  if (agent.resolvedSetupCheckStatus === "disabled") {
    return {
      status: "failed",
      message: disabledEntryMessage(config, fileSystemService),
      changes: [],
    };
  }
  if (agent.resolvedFileError) {
    return {
      status: "failed",
      retrySetup: true,
      message: fileProblemMessage(agent.resolvedFileError, fileSystemService),
      changes:
        agent.resolvedSetupCheckStatus === "probe_failed" ? [] : undefined,
    };
  }
  if (agent.resolvedSetupCheckStatus === "probe_failed") {
    return {
      status: "failed",
      message: checkFailure(agent, fileSystemService),
      retrySetup: true,
      changes: [],
    };
  }
  const selection = {
    preserve: agent.preserveTransport === true,
    onDuplicates: (problem: FileProblem) => {
      agent.resolvedFileError = problem;
    },
  };
  let result =
    config.method === "cli"
      ? await executeCliSetup(config, fileSystemService, execService)
      : config.method === "config-file"
        ? await executeConfigFileSetup(config, fileSystemService, selection)
        : config.method === "skill"
          ? await executeSkillSetup(config, fileSystemService)
          : config.method === "managed-block"
            ? await executeManagedBlockSetup(config, fileSystemService)
            : await executeCompositeSetup(
                config,
                fileSystemService,
                execService,
                selection,
              );

  if (result.failedCheck) {
    return {
      ...result,
      message: checkFailure(
        agent,
        fileSystemService,
        "before",
        result.failedCheck,
      ),
      retrySetup: true,
    };
  }
  if (result.status === "success" || result.status === "already_configured") {
    const verification = await verifyAgentConfigured(
      agent,
      fileSystemService,
      execService,
      scope,
    );
    if (!verification.ok) {
      result = {
        status: "failed",
        message:
          verification.message ??
          `${agent.name} verification failed after setup.`,
        retrySetup: verification.retrySetup,
        unconfirmed: !!verification.retrySetup,
        // Preserve what was written so the user can still locate/fix it.
        changes: result.changes,
      };
    }
  }

  return result;
}

/** Map a single setup change to a display row for the given agent. */
function changeToRow(
  name: string,
  change: SetupChange,
  fileSystemService: FileSystemService,
): ChangeRow {
  switch (change.kind) {
    case "config-file":
    case "skill":
    case "managed-block":
      return {
        tone: "ok",
        label: name,
        verb: change.change,
        detail:
          formatConfigPath(change.path, fileSystemService) +
          (change.kind === "config-file" && change.replacedKey
            ? ` (replaced \`${change.replacedKey}\`)`
            : ""),
      };
    case "command":
      return {
        tone: "ok",
        label: name,
        verb: change.change,
        detail: change.command,
      };
  }
}

function guidanceTargetKey(kind: SetupChange["kind"], path: string): string {
  return `${kind}:${path}`;
}

function addGuidanceTargetLabel(
  labels: Map<string, AgentDefinition[]>,
  kind: "skill" | "managed-block",
  path: string,
  agent: AgentDefinition,
): void {
  const key = guidanceTargetKey(kind, path);
  const existing = labels.get(key);
  if (existing) {
    existing.push(agent);
  } else {
    labels.set(key, [agent]);
  }
}

function formatGuidanceLabel(
  kind: "skill" | "managed-block",
  agents: AgentDefinition[],
): string {
  if (kind === "skill") {
    return agents.length > 1
      ? "Shared Agent Skill"
      : `${agents[0]?.name ?? "GitHits"} skill`;
  }
  return agents.length > 1
    ? "Shared agent guidance"
    : `${agents[0]?.name ?? "GitHits"} guidance`;
}

function buildGuidanceTargetLabels(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): Map<string, string> {
  const labelsByTarget = new Map<string, AgentDefinition[]>();

  for (const agent of agents) {
    const basePath = guidanceBase(agent.id, scope, fileSystemService);
    const relativeSkillTargets =
      GUIDANCE_SKILL_TARGETS[agent.id]?.[scope] ?? [];
    for (const relativeTarget of relativeSkillTargets) {
      for (const skill of GITHITS_SKILL_CATALOG.filter(
        (skill) =>
          agent.setupProfile !== "remote" ||
          skill.name === GITHITS_MCP_SKILL_NAME,
      )) {
        for (const relativePath of getSkillFilePaths(skill.name)) {
          addGuidanceTargetLabel(
            labelsByTarget,
            "skill",
            fileSystemService.joinPath(
              basePath,
              ...relativeTarget,
              skill.name,
              ...relativePath.split("/"),
            ),
            agent,
          );
        }
      }
    }

    const instructionTarget = getInstructionTargetPath(
      agent.id,
      fileSystemService,
      scope,
    );
    if (instructionTarget) {
      addGuidanceTargetLabel(
        labelsByTarget,
        "managed-block",
        instructionTarget,
        agent,
      );
    }
  }

  return new Map(
    [...labelsByTarget.entries()].map(([key, targetAgents]) => [
      key,
      formatGuidanceLabel(
        key.startsWith("skill:") ? "skill" : "managed-block",
        targetAgents,
      ),
    ]),
  );
}

/**
 * Build display rows for one agent's install outcome. Config-file changes show
 * their paths; CLI command rows show only commands that actually ran, or the
 * read-only check command when every CLI command was already unnecessary. A
 * failed outcome keeps visible changes plus a trailing error row.
 */
function agentOutcomeRows(
  outcome: AgentOutcome,
  fileSystemService: FileSystemService,
  unchangedCommandDetail?: string,
): ChangeRow[] {
  const rows = visibleChangeRows(
    outcome.name,
    outcome.changes,
    fileSystemService,
    unchangedCommandDetail,
    outcome.status !== "failed",
    changeToRow,
  );
  if (outcome.status === "failed") {
    rows.push({
      tone: "error",
      label: outcome.name,
      verb: "failed",
      detail:
        outcome.retryCommand && outcome.message
          ? outcome.message.replaceAll("\n", "\n      ")
          : (outcome.message ?? "verification failed"),
      retryCommand: outcome.retryCommand,
    });
  } else if (rows.length === 0) {
    rows.push({
      tone: "ok",
      label: outcome.name,
      verb: "configured",
      detail: outcome.reason ?? "",
    });
  }
  return rows;
}

/**
 * Confirm the MCP server and its configured transport. The wording reflects
 * whether anything was actually installed this run versus already being
 * configured, so we never claim to have installed when nothing changed. Local
 * stdio commands are shown inline (the agent runs them, not the user), so they
 * do not read as copy-paste instructions. Callers supply the surrounding
 * blank lines.
 */
function printMcpServerSummary(
  useColors: boolean,
  installed: boolean,
  agents: AgentDefinition[],
  scope: InitSetupScope,
): void {
  // A plugin names its own server; describe it by the plugin instead.
  const groups = new Map<string, AgentDefinition[]>();
  for (const agent of agents) {
    // The outcome already reports plugin enablement. Codex exposes no endpoint.
    if (agent.id === "codex-cli" && agent.mcpPlugin) continue;
    const key = agent.mcpPlugin
      ? `plugin:${agent.mcpPlugin}`
      : agentServerName(agent.id, scope);
    const group = groups.get(key) ?? [];
    group.push(agent);
    groups.set(key, group);
  }
  for (const [key, group] of groups) {
    const plugin = group[0]?.mcpPlugin;
    const verb = plugin
      ? `MCP server from the ${plugin} plugin already configured`
      : installed
        ? `Configured MCP server "${key}"`
        : `MCP server "${key}" already configured`;
    const transport = describeMcpTransport(group, "summary");
    const columns = process.stdout.columns ?? DEFAULT_INIT_PROSE_WIDTH;
    // Reserve two columns for the success prefix while keeping continuations
    // aligned under the first line's text.
    const lines = wrapInitProse(
      `    ${verb}: ${transport}`,
      columns,
      hostNames,
    );
    for (const [lineIndex, line] of lines.entries()) {
      console.log(
        lineIndex === 0 ? `  ${success(line.slice(4), useColors)}` : line,
      );
    }
  }
}

async function installSelectedAgents(
  agents: AgentDefinition[],
  scan: ScanResult,
  fileSystemService: FileSystemService,
  execService: ExecService,
  useColors: boolean,
  printResults: boolean,
  scope: InitSetupScope,
  commandOptions: StagedCommandOptions,
  stagedOutput?: "json" | "text",
): Promise<AgentOutcome[]> {
  const alreadyConfiguredIds = new Set(
    scan.alreadyConfigured.map((agent) => agent.id),
  );
  const outcomes: AgentOutcome[] = [];
  const installTasks = createInstallTaskReporter(useColors);

  // Column widths are fixed up front (agent names are known; verbs are a closed
  // set) so rows align even though they print one agent at a time.
  const labelWidth = agents.reduce(
    (width, agent) => Math.max(width, agent.name.length),
    0,
  );
  const printRows = (
    outcome: AgentOutcome,
    unchangedCommandDetail?: string,
  ): void => {
    if (!printResults) return;
    const lines = renderChangeRows(
      agentOutcomeRows(outcome, fileSystemService, unchangedCommandDetail),
      {
        useColors,
        labelWidth,
        verbWidth: CHANGE_VERB_WIDTH,
      },
    );
    for (const line of lines) {
      console.log(line);
    }
  };

  // Create the checkout entry before Copilot resolves its committed fallback.
  // Leave the relative order of unrelated targets unchanged.
  const ordered = agents.map((agent, index) => ({ agent, index }));
  if (scope === "project") {
    const copilot = ordered.findIndex(
      ({ agent }) => agent.id === "github-copilot-cli",
    );
    const writer = ordered.findLastIndex(
      ({ agent }) =>
        agent.id === "claude-code" ||
        (agent.id === "pi" && !agent.resolvedSetupContext?.piNative),
    );
    if (copilot >= 0 && copilot < writer) {
      const moved = ordered.splice(copilot, 1);
      ordered.splice(writer, 0, ...moved);
    }
  }
  // Keep the requested order in reports and sign-in instructions.
  for (const { agent, index } of ordered) {
    // Recheck file locations after confirmation and any earlier host writes.
    const configAtScan = agent.resolvedSetupConfig;
    const copilotProject =
      scope === "project" && agent.id === "github-copilot-cli";
    if (
      (!agent.resolvedFileError || copilotProject) &&
      configAtScan?.method === "config-file"
    ) {
      const config = await resolveConfigLocation(
        agent.id,
        fileSystemService,
        scope,
        configAtScan,
      );
      agent.resolvedSetupConfig = config;
      if (copilotProject && config.configPath !== configAtScan.configPath) {
        await recheckProjectFile(agent, config, fileSystemService, execService);
        if (agent.resolvedSetupCheckStatus === "configured")
          alreadyConfiguredIds.add(agent.id);
        else alreadyConfiguredIds.delete(agent.id);
      } else if (config.conflictingPath) {
        agent.resolvedFileError = {
          kind: "locations",
          path: config.configPath,
          other: config.conflictingPath,
        };
        agent.resolvedSetupCheckStatus = "probe_failed";
        alreadyConfiguredIds.delete(agent.id);
      }
    }
    if (alreadyConfiguredIds.has(agent.id)) {
      const config = getResolvedSetupConfig(agent, fileSystemService);
      const outcome: AgentOutcome = {
        id: agent.id,
        name: agent.name,
        status: "already_configured",
        changes: unchangedSetupChanges(agent, config),
        ...pluginReason(agent),
      };
      outcomes[index] = outcome;
      printRows(outcome, getSetupCheckDetail(config, fileSystemService));
      continue;
    }

    const config = getResolvedSetupConfig(agent, fileSystemService);
    const finishTask = printResults ? installTasks.start(agent.name) : () => {};
    let result: SetupResult;
    try {
      result = await executeAgentSetupWithVerification(
        agent,
        fileSystemService,
        execService,
        scope,
      );
    } finally {
      finishTask();
    }

    const outcome: AgentOutcome = {
      id: agent.id,
      name: agent.name,
      status: result.status,
      message: result.status === "failed" ? result.message : undefined,
      changes: result.changes,
      unconfirmed: result.unconfirmed,
    };
    if (result.repairFailure) {
      const { removed, restore } = result.repairFailure;
      const retry = formatInstallCommand(
        [agent.id],
        scope,
        removed
          ? {
              ...commandOptions,
              setupProfile: agent.setupProfile,
            }
          : commandOptions,
      );
      if (stagedOutput === "json") {
        if (restore) outcome.message += `\n${restore}\nOr run setup again:`;
        outcome.message += `\n${retry} --json`;
      } else
        outcome.retryCommand = restore
          ? `${restore}\n\n      Or run setup again:\n\n        ${retry}`
          : retry;
    } else if (result.retrySetup) {
      if (
        result.changes?.some((change) => change.change === "ran") ||
        (commandOptions.guidanceRequested && !setupBlocker(agent)) ||
        agents.length > 1
      ) {
        outcome.message = result.message.replace(
          "Nothing was changed.",
          "The MCP configuration was left unchanged.",
        );
      }
      const retry = formatInstallCommand([agent.id], scope, commandOptions);
      outcome.message +=
        result.retrySetup === "if_missing"
          ? ". If it is missing, run setup again:"
          : ", then run setup again:";
      if (stagedOutput === "json") outcome.message += `\n${retry} --json`;
      else outcome.retryCommand = retry;
    } else if (stagedOutput && isSetupBlocked(agent)) {
      const retry = formatInstallCommand([agent.id], scope, commandOptions);
      outcome.message += ` Retry with \`${retry}${stagedOutput === "json" ? " --json" : ""}\`.`;
    }
    outcomes[index] = outcome;
    printRows(outcome, getSetupCheckDetail(config, fileSystemService));
  }

  return outcomes;
}

function guidanceRowsForKind(
  outcome: GuidanceOutcome,
  fileSystemService: FileSystemService,
  kind: "skill" | "managed-block",
  targetLabels: Map<string, string>,
): ChangeRow[] {
  return visibleChangeRows(
    "GitHits guidance",
    outcome.changes?.filter((change) => change.kind === kind),
    fileSystemService,
    undefined,
    outcome.status !== "failed",
    (name, change, fs) =>
      changeToRow(
        "path" in change
          ? (targetLabels.get(guidanceTargetKey(change.kind, change.path)) ??
              name)
          : name,
        change,
        fs,
      ),
  );
}

function guidanceStatusRows(
  outcome: GuidanceOutcome,
  hasGuidanceRows: boolean,
): ChangeRow[] {
  if (outcome.status === "failed") {
    return [
      {
        tone: "error",
        label: "GitHits guidance",
        verb: "failed",
        detail: outcome.message ?? "guidance setup failed",
        retryCommand: outcome.retryCommand,
      },
    ];
  }
  if (outcome.status === "skipped") {
    return [
      {
        tone: "warn",
        label: "GitHits guidance",
        verb: "skipped",
        detail: outcome.message ?? "",
      },
    ];
  }
  if (!hasGuidanceRows) {
    return [
      {
        tone: "ok",
        label: "GitHits guidance",
        verb: outcome.status === "success" ? "updated" : "unchanged",
        detail: "",
      },
    ];
  }
  return [];
}

function describeAlreadyConfiguredAgents(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
): AgentOutcome[] {
  return agents.map((agent) => {
    const config = getResolvedSetupConfig(agent, fileSystemService);
    return {
      id: agent.id,
      name: agent.name,
      status: "already_configured",
      changes: unchangedSetupChanges(agent, config),
      ...pluginReason(agent),
    };
  });
}

/** Why init left an already configured tool to its plugin. */
function pluginReason(agent: AgentDefinition): { reason?: string } {
  return agent.mcpPlugin
    ? { reason: hostPluginReason(agent.id, agent.mcpPlugin) }
    : {};
}

/** A plugin-provided server has no direct setup commands to report. */
function unchangedSetupChanges(
  agent: AgentDefinition,
  config: SetupConfig,
): AgentOutcome["changes"] {
  return agent.mcpPlugin ? [] : describeConfigAsUnchanged(config);
}

function printChangeRowsSection(
  title: string,
  rows: ChangeRow[],
  useColors: boolean,
): void {
  if (rows.length === 0) return;
  const widths = changeRowColumnWidths(rows);
  console.log(`  ${colorize(title, "bold", useColors)}`);
  const lines = renderChangeRows(rows, {
    useColors,
    labelWidth: widths.labelWidth,
    verbWidth: CHANGE_VERB_WIDTH,
    columns: process.stdout.columns ?? DEFAULT_INIT_PROSE_WIDTH,
  });
  for (const line of lines) {
    console.log(line);
  }
  console.log();
}

function printInstallOutcomeSections(
  outcomes: AgentOutcome[],
  agents: AgentDefinition[],
  guidance: GuidanceOutcome | null,
  fileSystemService: FileSystemService,
  useColors: boolean,
  scope: InitSetupScope,
  guidanceAgents: AgentDefinition[],
): void {
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
  const mcpRows = outcomes.flatMap((outcome) => {
    if (outcome.manualAction) return [];
    const agent = agentsById.get(outcome.id);
    const config = agent
      ? getResolvedSetupConfig(agent, fileSystemService)
      : undefined;
    return agentOutcomeRows(
      outcome,
      fileSystemService,
      config ? getSetupCheckDetail(config, fileSystemService) : undefined,
    );
  });
  const guidanceTargetLabels = guidance
    ? buildGuidanceTargetLabels(guidanceAgents, fileSystemService, scope)
    : new Map<string, string>();
  const skillRows = guidance
    ? guidanceRowsForKind(
        guidance,
        fileSystemService,
        "skill",
        guidanceTargetLabels,
      )
    : [];
  const instructionRows = guidance
    ? guidanceRowsForKind(
        guidance,
        fileSystemService,
        "managed-block",
        guidanceTargetLabels,
      )
    : [];
  const guidanceRows = guidance
    ? guidanceStatusRows(
        guidance,
        skillRows.length > 0 || instructionRows.length > 0,
      )
    : [];

  printChangeRowsSection("MCP", mcpRows, useColors);
  printChangeRowsSection("Skills", skillRows, useColors);
  printChangeRowsSection("Agent guidance files", instructionRows, useColors);
  printChangeRowsSection("Guidance", guidanceRows, useColors);
  if (guidance?.notice) printInitProse(`  ${guidance.notice}`);
}

function printGuidanceUninstallOutcome(
  outcome: GuidanceUninstallOutcome,
  fileSystemService: FileSystemService,
  useColors: boolean,
  labelWidth: number,
): void {
  if (
    outcome.status === "skipped" &&
    !outcome.protectedCount &&
    !outcome.keptLinks?.length
  )
    return;
  const rows: ChangeRow[] = [];
  const changes = outcome.changes ?? [];
  for (const change of changes) {
    if (change.change === "removed") {
      rows.push(
        uninstallChangeToRow("GitHits guidance", change, fileSystemService),
      );
    }
  }
  for (const line of renderChangeRows(rows, {
    useColors,
    labelWidth,
    verbWidth: CHANGE_VERB_WIDTH,
  })) {
    console.log(line);
  }
  for (const failure of outcome.failures ?? []) {
    if (failure.manual) printInitProse(`    - ${failure.reason}`);
  }
  for (const line of outcome.keptLinks ?? []) printInitProse(`    ${line}`);
  if (outcome.protectedCount) {
    printInitProse(
      `    Kept GitHits guidance in ${outcome.protectedCount} place${outcome.protectedCount === 1 ? "" : "s"} other tools may still use.`,
    );
  }
}

/** These failures leave the intended guidance profile or target unresolved. */
function setupBlocker(
  agent: AgentDefinition | undefined,
): "plugin timeout" | "conflict" | undefined {
  if (!agent) return undefined;
  if (agent.failedCheck?.kind === "codex-plugin-timeout")
    return "plugin timeout";
  return hasServerConflict(agent) ? "conflict" : undefined;
}

function explainSkippedGuidance(
  guidance: GuidanceOutcome | null,
  agents: AgentDefinition[],
  fs: FileSystemService,
  scope: InitSetupScope,
): void {
  if (guidance?.status !== "skipped") return;
  const blocked = getGuidanceTargetAgents(
    agents.filter(setupBlocker),
    fs,
    scope,
  );
  if (blocked.length)
    guidance.message = blocked.some(
      (agent) => agent.failedCheck?.kind === "codex-plugin-timeout",
    )
      ? PLUGIN_TIMEOUT_GUIDANCE
      : CONFLICT_GUIDANCE;
}

function hasServerConflict(agent: AgentDefinition): boolean {
  return (
    agent.resolvedFileError?.kind === "locations" ||
    agent.resolvedFileError?.kind === "duplicates" ||
    agent.resolvedFileError?.kind === "alias"
  );
}

async function installGuidance(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  execService: ExecService,
  scope: InitSetupScope,
  setupProfile: InitSetupMode,
): Promise<GuidanceOutcome> {
  const config = buildGuidanceSetupConfig(agents, fileSystemService, scope);
  if (!config) {
    return {
      status: "skipped",
      message: "no selected tools need guidance",
    };
  }
  const result = await executeCompositeSetup(
    config,
    fileSystemService,
    execService,
  );
  if (result.status === "failed") {
    const outcome: GuidanceOutcome = {
      status: "failed",
      message: result.message,
      changes: result.changes,
    };
    if (result.retrySetup) {
      const command = formatInstallCommand(
        agents.map((agent) => agent.id),
        scope,
        { setupProfile, guidanceRequested: true },
      );
      outcome.message += ", then run setup again:";
      outcome.retryCommand = command;
    }
    return outcome;
  }
  if (
    !(await isSetupAlreadyConfigured(config, fileSystemService, execService))
  ) {
    return {
      status: "failed",
      message:
        "Guidance verification failed; historical skill files were left unchanged.",
      changes: result.changes,
    };
  }

  const migration = await removeHistoricalGuidanceSkills(
    agents,
    fileSystemService,
    scope,
  );
  const changes = [...(result.changes ?? []), ...migration.changes];
  if (migration.failures.length > 0) {
    return {
      status: "failed",
      message: `Active guidance is ready, but historical skill cleanup failed: ${migration.failures.join(", ")}`,
      changes,
    };
  }
  const changed = changes.some((change) => change.change !== "unchanged");
  return {
    notice: await codexOverrideNotice(agents, scope, fileSystemService),
    status: changed ? "success" : "already_configured",
    message: changed
      ? "Guidance installed successfully"
      : "GitHits guidance already configured",
    changes,
  };
}

async function removeHistoricalGuidanceSkills(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
): Promise<{ changes: SetupChange[]; failures: string[] }> {
  const changes: SetupChange[] = [];
  const failures: string[] = [];
  for (const setup of await historicalCleanupTargets(
    agents,
    fileSystemService,
    scope,
  )) {
    const result = await executeSkillUninstall(setup, fileSystemService);
    for (const row of result.changes ?? [])
      if (row.kind === "skill") changes.push(row);
    if (result.status === "failed")
      failures.push(
        `${result.failedPath ?? setup.targetPath}: guidance cleanup failed`,
      );
  }
  return { changes, failures };
}

async function keptProjectLink(
  path: string,
  owner: string,
  fs: FileSystemService,
): Promise<string> {
  for (
    let at = path;
    at !== fs.getCwd() && fs.getDirname(at) !== at;
    at = fs.getDirname(at)
  ) {
    if (!(await fs.isSymbolicLink(at))) continue;
    const target = await restoreHomePrefix(await fs.realpath(at), fs);
    const kind = (await fs.isDirectory(at)) ? "folder" : "file";
    return `Kept \`${formatConfigPath(at, fs)}\`: it links to your user ${kind} \`${formatConfigPath(target, fs)}\`.`;
  }
  return `Kept \`${formatConfigPath(path, fs)}\`: your user file \`${formatConfigPath(owner, fs)}\` links to it.`;
}

/**
 * Identify removable guidance for the requested agents, retaining any target path
 * also owned by a protected agent. Protection is path-based because multiple
 * agents can share one skill root or managed instruction file.
 */
async function planGuidanceUninstall(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
  protectedAgents: AgentDefinition[] = [],
): Promise<{
  steps: Array<SkillSetup | ManagedBlockSetup>;
  retained: { protectedCount: number; keptLinks: string[] };
}> {
  const selectedSteps = getGuidanceUninstallSteps(
    agents,
    fileSystemService,
    scope,
  );
  const { removable: steps, protectedBy } = await partitionGuidance(
    selectedSteps,
    getGuidanceUninstallSteps(
      scope === "project" ? agentDefinitions : protectedAgents,
      fileSystemService,
      "user",
    ),
    fileSystemService,
  );
  let protectedCount = 0;
  const keptLinks = new Set<string>();
  for (const [step, { path, owner }] of protectedBy) {
    if (!(await containsGuidance(step, fileSystemService))) continue;
    if (scope === "project")
      keptLinks.add(await keptProjectLink(path, owner, fileSystemService));
    else protectedCount++;
  }
  const retained = { protectedCount, keptLinks: [...keptLinks] };
  return { steps, retained };
}

async function uninstallGuidance(
  agents: AgentDefinition[],
  fileSystemService: FileSystemService,
  scope: InitSetupScope,
  selectionProtections?: AgentDefinition[],
): Promise<GuidanceUninstallOutcome> {
  const { steps, retained } = await planGuidanceUninstall(
    agents,
    fileSystemService,
    scope,
    selectionProtections,
  );
  if (steps.length === 0) {
    return {
      status: "skipped",
      removedTargets: 0,
      ...retained,
    };
  }

  let removedTargets = 0;
  let anyNotConfigured = false;
  const changes: UninstallChange[] = [];
  const failures: GuidanceUninstallFailure[] = [];
  for (const step of steps) {
    const result =
      step.method === "skill"
        ? await executeSkillUninstall(step, fileSystemService)
        : await executeManagedBlockUninstall(step, fileSystemService);
    if (result.changes) {
      changes.push(...result.changes);
      // A partial skill cleanup reports each deleted file separately.
      if (result.changes.some((change) => change.change === "removed"))
        removedTargets++;
    }
    if (result.status === "failed") {
      const path = result.failedPath ?? step.targetPath;
      const name = formatConfigPath(path, fileSystemService);
      // Even the last configured tool can leave orphaned guidance outside
      // the selection. A subsequent run without the picker would remove it.
      if (selectionProtections) {
        let reason: string;
        if (step.method === "managed-block") {
          const cause = result.invalidUtf8
            ? `\`${name}\` is not valid UTF-8 text.`
            : `Could not ${result.readFailed ? "read" : "update"} \`${name}\`. Check file permissions.`;
          const action = result.readFailed
            ? "If you find a GitHits block, remove only that block"
            : "Remove only the GitHits block";
          reason = `${cause} ${action} and the two \`${GITHITS_GUIDANCE_MARKER}\` lines around it. Keep all other text.`;
        } else if (result.failedSkillOperation === "unlink") {
          reason = `Could not remove the link at \`${name}\`. Check file permissions, then remove only the link. Keep its destination.`;
        } else if (result.failedSkillOperation === "prune") {
          reason = `Could not remove \`${name}\`. Check file permissions, then remove the folder only if it is empty.`;
        } else {
          // A reference failure can leave SKILL.md installed.
          const folder = fileSystemService.getDirname(step.targetPath);
          const target =
            path === step.targetPath
              ? name
              : formatConfigPath(folder, fileSystemService);
          reason = `Could not clean up GitHits guidance in \`${target}\`. Check file permissions and remove only the GitHits guidance manually.`;
        }
        failures.push({ manual: true, reason });
      } else {
        failures.push({
          reason: result.invalidUtf8
            ? `\`${name}\` is not valid UTF-8 text. Save it as UTF-8`
            : `Could not ${result.readFailed ? "read" : "update"} \`${name}\`. Check file permissions`,
        });
      }
      continue;
    }
    if (result.status !== "removed") anyNotConfigured = true;
  }

  if (failures.length > 0) {
    return {
      status: "failed",
      changes,
      removedTargets,
      failures,
      ...retained,
    };
  }

  if (removedTargets) {
    return {
      status: "removed",
      changes,
      removedTargets,
      ...retained,
    };
  }
  return {
    status: anyNotConfigured ? "not_configured" : "skipped",
    changes,
    removedTargets,
    ...retained,
  };
}

// Initial discovery and post-removal verification use the same read-only
// absence check. An unrelated encoding error need not hide a missing entry.
async function uninstallCheckStatus(
  agent: AgentDefinition,
  fileSystemService: FileSystemService,
  config = getResolvedSetupConfig(agent, fileSystemService),
): Promise<AgentDefinition["resolvedSetupCheckStatus"]> {
  const knownStatus = agent.resolvedSetupCheckStatus;
  if (
    knownStatus === "probe_failed" &&
    agent.resolvedFileError &&
    config.method === "cli" &&
    config.check?.kind === "file" &&
    (await absentForRemoval(fileSystemService, config.check))
  )
    return "not_configured";
  return knownStatus;
}

async function verifyAgentUnconfigured(
  agent: (typeof agentDefinitions)[number],
  fileSystemService: FileSystemService,
  execService: ExecService,
): Promise<{
  ok: boolean;
  message?: string;
  checkRecovery?: AgentUninstallOutcome["checkRecovery"];
}> {
  // Verify the exact file just edited, even if another layer still has GitHits.
  if (agent.id === "pi" || agent.removalFiles) {
    const config =
      agent.resolvedUninstallConfig?.method === "config-file"
        ? agent.resolvedUninstallConfig
        : userConfigFile(agent, fileSystemService);
    const check = await getConfigUninstallCheckStatus(
      config,
      fileSystemService,
    );
    if (check.status === "not_configured") return { ok: true };
    return {
      ok: false,
      message:
        check.status === "failed"
          ? `Could not confirm GitHits removal from ${agent.name}. ${check.message}`
          : `${agent.name} still lists GitHits after removal.`,
      checkRecovery: {
        check: `Check ${setupConfigPaths(config, fileSystemService).join(", ")} for the GitHits entry`,
      },
    };
  }
  const postCheck = await scanAgents([agent], fileSystemService, execService);
  const checkedAgent = [
    ...postCheck.alreadyConfigured,
    ...postCheck.needsSetup,
  ].find((candidate) => candidate.id === agent.id);
  if (
    checkedAgent &&
    (await uninstallCheckStatus(checkedAgent, fileSystemService)) ===
      "not_configured"
  ) {
    return { ok: true };
  }
  if (postCheck.notDetected.some((a) => a.id === agent.id)) {
    return {
      ok: false,
      message: `${agent.name} verification failed: agent was not detected after uninstall, so removal could not be confirmed.`,
    };
  }
  if (checkedAgent?.resolvedSetupCheckStatus === "probe_failed") {
    return {
      ok: false,
      message: checkFailure(checkedAgent, fileSystemService, "uninstall"),
      checkRecovery:
        checkedAgent.failedCheck?.kind === "command" ? "listed" : "after",
    };
  }
  const check =
    agent.id === "codex-cli"
      ? `${codexCheckCommand(fileSystemService)} to check the GitHits entry`
      : `Check ${setupConfigPaths(getResolvedSetupConfig(agent, fileSystemService), fileSystemService).join(", ")} for the GitHits entry`;
  return {
    ok: false,
    message: `${agent.name} still lists GitHits after removal.`,
    checkRecovery: { check },
  };
}

async function inspectSetupForUninstall(
  agent: (typeof agentDefinitions)[number],
  config: ReturnType<(typeof agentDefinitions)[number]["getSetupConfig"]>,
  fileSystemService: FileSystemService,
  execService: ExecService,
): Promise<UninstallInspectionResult> {
  if (config.method === "config-file") {
    const check = await getConfigUninstallCheckStatus(
      config,
      fileSystemService,
    );
    if (check.status === "configured") return "configured";
    if (check.status === "not_configured") return "not_configured";
    return check;
  }

  if (config.method === "cli") {
    if (!config.check) {
      return {
        status: "failed",
        message: `${agent.name} does not have a verified uninstall check.`,
      };
    }
    const check = config.check;
    const checkStatus = await dispatchSetupCheck(
      check,
      fileSystemService,
      execService,
    );
    if (
      checkStatus === "configured" ||
      checkStatus === "disabled" ||
      checkStatus === "non_canonical"
    ) {
      return "configured";
    }
    if (checkStatus === "not_configured") return "not_configured";
    return {
      status: "failed",
      message: checkFailure(agent, fileSystemService, "uninstall", check),
    };
  }

  if (config.method === "skill" || config.method === "managed-block") {
    return "not_configured";
  }

  return {
    status: "failed",
    message: `${agent.name} does not have a verified uninstall check.`,
  };
}

/** Portable VS Code shares a single settings file and guidance across editions. */
function userRemovalAgents(): AgentDefinition[] {
  if (!process.env.VSCODE_PORTABLE) return agentDefinitions;
  return agentDefinitions
    .filter((agent) => agent.id !== "vscode-insiders")
    .map(
      (agent): AgentDefinition =>
        agent.id === "vscode"
          ? {
              ...agent,
              name: "VS Code portable (shared profile)",
              detectionMethod: "path",
              detectPaths: (fs) => [getVSCodeHome(fs, false)],
            }
          : agent,
    );
}

async function scanAgentsForUninstall(
  userAgents: AgentDefinition[],
  fileSystemService: FileSystemService,
  execService: ExecService,
): Promise<UninstallScanResult> {
  const setupScan = await scanAgents(
    userAgents,
    fileSystemService,
    execService,
  );
  const result: UninstallScanResult = {
    configured: [],
    notConfigured: [],
    failed: [],
  };

  for (const agent of [
    ...setupScan.alreadyConfigured,
    ...setupScan.needsSetup,
    ...setupScan.notDetected,
  ]) {
    const missing = setupScan.notDetected.includes(agent);
    const paths = userRemovalPaths(agent, fileSystemService);
    if (paths.size > 1) {
      const removalFiles: ConfigFileSetup[] = [];
      const config = userConfigFile(agent, fileSystemService);
      for (const configPath of paths) {
        const file = { ...config, configPath };
        const check = await getConfigUninstallCheckStatus(
          file,
          fileSystemService,
        );
        if (check.status === "configured") removalFiles.push(file);
        if (check.status === "failed") {
          result.failed.push({ id: agent.id, name: agent.name, ...check });
        }
      }
      if (removalFiles.length)
        result.configured.push({ ...agent, removalFiles });
      else if (!missing && !result.failed.some((item) => item.id === agent.id))
        result.notConfigured.push(agent);
      continue;
    }
    if (missing) continue;
    const config = getResolvedSetupConfig(agent, fileSystemService);
    const knownStatus = await uninstallCheckStatus(
      agent,
      fileSystemService,
      config,
    );
    const check: UninstallInspectionResult =
      config.method === "cli" && knownStatus
        ? knownStatus === "configured" ||
          knownStatus === "disabled" ||
          knownStatus === "non_canonical"
          ? "configured"
          : knownStatus === "not_configured"
            ? "not_configured"
            : {
                status: "failed",
                invalidUtf8: agent.resolvedFileError?.kind === "encoding",
                message: agent.resolvedFileError
                  ? fileProblemMessage(
                      agent.resolvedFileError,
                      fileSystemService,
                    )
                  : checkFailure(agent, fileSystemService),
              }
        : await inspectSetupForUninstall(
            agent,
            config,
            fileSystemService,
            execService,
          );
    if (check === "configured") {
      result.configured.push(agent);
    } else if (check === "not_configured") {
      result.notConfigured.push(agent);
    } else {
      result.failed.push({
        id: agent.id,
        name: agent.name,
        status: "failed",
        message: check.message,
        checkRecovery:
          config.method === "cli" && !agent.resolvedFileError
            ? "before"
            : undefined,
        invalidUtf8: check.invalidUtf8,
      });
    }
  }

  for (const agent of setupScan.notDetected) {
    // Remote Codex setup owns a direct TOML entry even after the binary disappears.
    // Pi setup also leaves its entry in a file.
    if (agent.id !== "codex-cli" && agent.id !== "pi") continue;
    const config = userConfigFile(agent, fileSystemService);
    const check = await getConfigUninstallCheckStatus(
      config,
      fileSystemService,
    );
    if (check.status === "configured") {
      result.configured.push({
        ...agent,
        resolvedUninstallConfig: config,
        skipUninstallVerification: true,
      });
    } else if (check.status === "failed") {
      result.failed.push({
        id: agent.id,
        name: agent.name,
        status: "failed",
        message: check.message,
        invalidUtf8: check.invalidUtf8,
      });
    }
  }

  return result;
}

/** Install direct-CLI skills without probing or changing MCP configuration. */
async function runCliSkillsSetup(
  options: InitOptions,
  scope: InitSetupScope,
  fs: FileSystemService,
  prompts: PromptService,
  exec: ExecService,
  createLoginDeps: InitDependencies["createLoginDeps"],
  useColors: boolean,
): Promise<void> {
  if (scope === "project" && !(await resolveProjectSetupScope({}, fs))) return;
  printSection("Choose agents", useColors);
  const available = await Promise.all(
    agentDefinitions
      .filter((agent) => GUIDANCE_SKILL_TARGETS[agent.id]?.[scope]?.length)
      .map(async (agent) =>
        (await detectAgentAvailability(agent, fs, exec)).detected
          ? agent
          : null,
      ),
  );
  const agents = available.filter(
    (agent): agent is AgentDefinition => agent !== null,
  );
  if (agents.length === 0) {
    console.log(
      "  No coding agents with supported skill folders were detected.",
    );
    console.log("  To install skills manually, run:");
    console.log(
      `    ${formatCommand("npx skills add githits-com/githits-cli", useColors)}`,
    );
    console.log("  Choose githits-code and githits-package, then sign in:");
    console.log(`    ${formatCommand(AGENT_LOGIN_COMMAND, useColors)}`);
    return;
  }
  const ids = await prompts.checkbox(
    "  Select which agents should use the CLI skills:",
    agents.map((agent) => ({
      name: agent.name,
      value: agent.id,
      checked: true,
    })),
  );
  const selected = agents.filter((agent) => ids.includes(agent.id));
  if (selected.length === 0) {
    console.log("  Nothing selected, no changes made.");
    return;
  }
  const skillSteps = getGuidanceSkillSetups(selected, fs, scope, [
    "githits-code",
    "githits-package",
  ]);
  const blockSteps = getGuidanceInstructionSetups(selected, fs, scope, "cli");
  const steps = [...skillSteps, ...blockSteps];
  const config: CompositeSetup = { method: "composite", steps };
  const alreadyInstalled = await isSetupAlreadyConfigured(config, fs, exec);
  if (!alreadyInstalled) {
    printSection("Review and confirm", useColors);
    console.log(`    Scope: ${scope === "project" ? "Project" : "User"}`);
    printInitProse(
      `    Agents: ${selected.map((agent) => agent.name).join(", ")}`,
    );
    printInitProse(
      "    Install githits-code and githits-package, including their reference files:",
    );
    for (const step of skillSteps)
      for (const relativePath of getSkillFilePaths(step.skillName))
        console.log(
          `      ${formatConfigPath(fs.joinPath(fs.getDirname(step.targetPath), ...relativePath.split("/")), fs)}`,
        );
    if (blockSteps.length) {
      printInitProse(
        "    Add GitHits CLI instructions unless a GitHits block is already present:",
      );
      for (const step of blockSteps)
        console.log(`      ${formatConfigPath(step.targetPath, fs)}`);
    }
    printInitProse(
      "    These skills use the GitHits CLI or npx; a global CLI install is not required.",
    );
    printInitProse("    Existing MCP settings and other skills are kept.");
    if (scope === "project")
      printInitProse(
        "    Skills are written into this project and may be committed.",
      );
    for (const item of INSTALL_REVIEW_ITEMS) printInitProse(`    • ${item}`);
    if (
      !(await prompts.confirm("Install CLI skills for these agents?", true))
    ) {
      console.log("\n  Setup cancelled. No changes made.\n");
      return;
    }
  }
  printSection("Sign in", useColors);
  const auth = await runInitAuthentication(
    options,
    prompts,
    createLoginDeps,
    useColors,
    "skills",
    fs,
  );
  if (auth === "cancelled") return;
  printSection("Install and verify", useColors);
  const result: SetupResult = alreadyInstalled
    ? {
        status: "already_configured",
        message: "CLI skills already installed",
        changes: steps.map((step) => ({
          kind: step.method === "managed-block" ? "managed-block" : "skill",
          path: step.targetPath,
          change: "unchanged",
        })),
      }
    : await executeCompositeSetup(config, fs, exec);
  const verified =
    result.status !== "failed" &&
    (await isSetupAlreadyConfigured(config, fs, exec));
  const guidance: GuidanceOutcome = {
    notice: verified
      ? await codexOverrideNotice(selected, scope, fs)
      : undefined,
    status: verified
      ? result.status === "already_configured"
        ? "already_configured"
        : "success"
      : "failed",
    message:
      verified || result.status === "failed"
        ? result.message
        : "CLI skill or instruction verification failed.",
    changes: result.changes,
  };
  if (result.retrySetup) {
    guidance.message += ", then run setup again:";
    guidance.retryCommand = interactiveRetry(options, scope);
  }
  printInstallOutcomeSections([], [], guidance, fs, useColors, scope, selected);
  const reload = setupChanged([], guidance);
  const reminder =
    "  Open a new coding agent session to load the CLI skills.\n";
  if (typeof auth === "object") {
    if (!verified) process.exitCode = 1;
    else if (hasSharedGuidanceOutcome(guidance, fs, scope))
      printSharedGuidanceVisibility(scope);
    printSection("Next Steps", useColors);
    if (reload) printInitProse(reminder);
    printSignInRecovery(auth, useColors);
    return;
  }
  if (!verified) {
    process.exitCode = 1;
    if (reload) {
      printSection("Next Steps", useColors);
      printInitProse(reminder);
    }
    return;
  }
  if (hasSharedGuidanceOutcome(guidance, fs, scope))
    printSharedGuidanceVisibility(scope);
  if (auth === "authenticated")
    printTask(
      "success",
      "CLI skills installed. You are signed in to GitHits.",
      undefined,
      useColors,
    );
  else {
    printTask(
      "warning",
      options.skipLogin || auth === "unavailable"
        ? "CLI skills installed; sign-in was not checked"
        : "CLI skills installed; sign-in is still required",
      undefined,
      useColors,
    );
    console.log(`\n      ${formatCommand(AGENT_LOGIN_COMMAND, useColors)}`);
  }
  if (reload) {
    console.log();
    printInitProse(reminder);
  }
}

function interactiveRetry(
  options: InitOptions,
  scope: InitSetupScope,
  profile?: InitSetupMode,
): string {
  const retry = [AGENT_SAFE_CLI, "init"];
  if (scope === "project") retry.push("--project");
  if (profile && profile !== "preserve") retry.push(`--${profile}`);
  if (options.guidance === false) retry.push("--no-guidance");
  if (options.skipLogin) retry.push("--skip-login");
  if (options.browser === false) retry.push("--no-browser");
  if (options.port !== undefined) retry.push("--port", String(options.port));
  return retry.join(" ");
}

/**
 * Core init logic, separated from CLI registration for testability.
 * Scans for available agents, prompts for selection, configures each sequentially.
 */
export async function initAction(
  options: InitOptions,
  deps: InitDependencies,
): Promise<void> {
  const useColors = shouldUseColors();
  const { fileSystemService, promptService, execService, createLoginDeps } =
    deps;
  const isInteractive = deps.isInteractive ?? true;

  if (!validateInitModeOptions(options)) {
    return;
  }

  if (options.detectAgents) {
    await runDetectAgentsMode(
      options,
      fileSystemService,
      execService,
      useColors,
    );
    return;
  }

  if (options.installAgents !== undefined) {
    await runInstallAgentsMode(
      options,
      fileSystemService,
      execService,
      deps.readStagedSignIn,
      useColors,
    );
    return;
  }

  printInitIntro(useColors);

  if (!isInteractive) {
    const commandOptions = {
      guidanceRequested: shouldInstallGuidanceForStaged(options),
      setupProfile: initSetupMode(options),
    };
    const scopes: InitSetupScope[] = options.project
      ? ["project"]
      : ["user", "project"];
    if (options.yes) {
      printNonInteractiveYesRejected(scopes, useColors, commandOptions);
      return;
    }
    printNonInteractiveInitGuidance(scopes, useColors, commandOptions);
    console.log();
    return;
  }

  let setupScope: InitSetupScope = options.project ? "project" : "user";
  let installSupportingGuidance = shouldInstallGuidanceForYes(options);
  let setupProfile = initSetupMode(options);

  if (!options.yes) {
    let intent: InitIntent;
    try {
      intent = options.remote
        ? "remote-guided"
        : options.local
          ? "mcp-guided"
          : await promptService.select(
              "  How would you like to set up GitHits?",
              INIT_INTENT_CHOICES,
              "remote-guided",
            );
    } catch (err) {
      if (err instanceof ExitPromptError) {
        console.log("\n  Setup cancelled. No changes made.\n");
        return;
      }
      throw err;
    }

    if (intent === "skills" && options.guidance === false) {
      failInitArgument(
        "CLI setup requires supporting skills. Run init without --no-guidance.",
        options.json,
      );
      return;
    }
    if (intent === "later") {
      console.log(
        "\n  No changes made. Run `npx -y githits@latest init` whenever you're ready.\n",
      );
      return;
    }
    installSupportingGuidance = options.guidance !== false;
    setupProfile = intent === "remote-guided" ? "remote" : "local";

    if (!options.project) {
      try {
        setupScope = await promptService.select(
          "  Where should GitHits be configured?",
          INIT_SCOPE_CHOICES,
          "user",
        );
      } catch (err) {
        if (err instanceof ExitPromptError) {
          console.log("\n  Setup cancelled. No changes made.\n");
          return;
        }
        throw err;
      }
    }
    if (intent === "skills") {
      try {
        await runCliSkillsSetup(
          options,
          setupScope,
          fileSystemService,
          promptService,
          execService,
          createLoginDeps,
          useColors,
        );
      } catch (err) {
        if (!(err instanceof ExitPromptError)) throw err;
        console.log("\n  Setup cancelled. No changes made.\n");
      }
      return;
    }
  }

  if (setupScope === "project") {
    const scope = await resolveProjectSetupScope({}, fileSystemService);
    if (!scope) return;
    printProjectScopeExplanation(useColors);
  }

  printSection("Detect tools", useColors);
  console.log("    Scanning for compatible AI coding tools...");
  const progress = createScanProgressReporter(useColors);
  const scanPromise = startSafeInitScan(
    fileSystemService,
    execService,
    setupScope,
    (scanProgress) => progress.onProgress(scanProgress),
    setupProfile,
  );
  let scan: ScanResult;
  try {
    scan = await unwrapSafeScan(scanPromise);
  } finally {
    progress.finish();
  }
  printScanSummary(scan, useColors, setupScope);

  if (
    scan.needsSetup.length === 0 &&
    scan.alreadyConfigured.length === 0 &&
    !scan.manualSetup?.length
  ) {
    printTask(
      "warning",
      setupScope === "project"
        ? "No project-configurable tools detected"
        : "No supported AI coding tools detected",
      setupScope === "project"
        ? "choose user-level config or install a project-configurable tool"
        : "install a supported tool and run `githits init` again",
      useColors,
    );
    console.log();
    return;
  }

  const detection = await buildStagedDetection(
    scan,
    installSupportingGuidance,
    fileSystemService,
    execService,
    setupScope,
    setupProfile,
    "select",
  );
  let selectedIds = options.yes
    ? [...detection.actionableIds, ...detection.manualActionIds]
    : [];
  printSection("Choose tools", useColors);
  if (
    !options.yes &&
    detection.actionableIds.length + detection.manualActionIds.length > 0
  ) {
    try {
      selectedIds = await promptService.checkbox(
        "  Select which tools should use GitHits:",
        buildInitAgentChoices(detection, scan),
      );
    } catch (err) {
      if (err instanceof ExitPromptError) {
        console.log("\n  Setup cancelled. No changes made.\n");
        return;
      }
      throw err;
    }
  } else if (detection.actionableIds.length === 0) {
    printTask(
      "success",
      "No tool changes needed",
      detection.manualActionIds.length
        ? "connect manual targets through the directory"
        : "all detected tools are configured",
      useColors,
    );
  } else {
    printTask("success", "Selected tools needing setup", "--yes", useColors);
  }

  for (const entry of detection.entries) {
    if (
      entry.status === "needs_setup" &&
      entry.reason &&
      !selectedIds.includes(entry.id)
    ) {
      const prefix = `Could not check ${entry.name}. `;
      const detail = entry.reason.startsWith(prefix)
        ? entry.reason.slice(prefix.length)
        : entry.reason;
      printInitProse(
        `  Skipped ${entry.name}: ${detail.replace(/\.$/, "")}, then run setup again:`,
      );
      console.log(
        `\n    ${formatCommand(interactiveRetry(options, setupScope, setupProfile), useColors)}\n`,
      );
    }
  }
  let selection = getInteractiveInitSelection(
    detection,
    scan,
    selectedIds,
    installSupportingGuidance,
    fileSystemService,
    setupScope,
  );
  const manualAgents = (scan.manualSetup ?? []).filter((agent) =>
    selectedIds.includes(agent.id),
  );
  printManualActions(manualAgents);
  if (
    manualAgents.length &&
    selection.mcpAgents.length === 0 &&
    selection.guidanceAgents.length === 0 &&
    selection.unchangedAgents.length === 0
  )
    return;
  if (
    detection.actionableIds.length + detection.manualActionIds.length > 0 &&
    selection.mcpAgents.length === 0 &&
    selection.guidanceAgents.length === 0
  ) {
    console.log("  Nothing selected, no changes made.");
    if (selection.unchangedAgents.length === 0) {
      console.log();
      return;
    }
  }

  if (
    selection.guidanceAgents.length > 0 &&
    options.guidance === undefined &&
    !options.yes
  ) {
    try {
      installSupportingGuidance =
        (await promptService.select(
          "  Install supporting skills and instructions?",
          GUIDANCE_CHOICES.map((choice) =>
            setupScope === "project" && choice.value === "install"
              ? {
                  ...choice,
                  description:
                    "Help your agent use GitHits. Files may be committed.",
                }
              : choice,
          ),
          "install",
        )) === "install";
    } catch (err) {
      if (err instanceof ExitPromptError) {
        console.log("\n  Setup cancelled. No changes made.\n");
        return;
      }
      throw err;
    }
    selection = getInteractiveInitSelection(
      detection,
      scan,
      selectedIds,
      installSupportingGuidance,
      fileSystemService,
      setupScope,
    );
    if (
      selection.mcpAgents.length === 0 &&
      selection.guidanceAgents.length === 0 &&
      selection.unchangedAgents.length === 0
    ) {
      console.log("  Nothing selected, no changes made.");
      console.log();
      return;
    }
  }

  if (setupScope === "project")
    for (const notice of new Set(
      selection.mcpAgents.flatMap((agent) =>
        agent.projectSharedConfigNotice
          ? [agent.projectSharedConfigNotice]
          : [],
      ),
    ))
      printInitProse(`  ${notice}`);
  printSection("Review and confirm", useColors);
  printInstallReview(
    useColors,
    setupScope,
    selection.mcpAgents,
    selection.guidanceAgents,
    false,
    selection.unchangedAgents,
  );
  const noActions =
    selection.mcpAgents.length === 0 && selection.guidanceAgents.length === 0;
  if (noActions) {
    printTask("success", "Nothing to change", "verification only", useColors);
  } else if (options.yes) {
    printTask("success", "Setup acknowledged", "--yes", useColors);
  } else {
    let accepted: boolean;
    try {
      accepted = await promptService.confirm(
        "Continue with GitHits setup?",
        true,
      );
    } catch (err) {
      if (err instanceof ExitPromptError) {
        console.log("\n  Setup cancelled. No changes made.\n");
        return;
      }
      throw err;
    }
    if (!accepted) {
      console.log("\n  Setup cancelled. No changes made.\n");
      return;
    }
  }

  let authStatus: InitAuthStatus = "unavailable";
  if (
    selection.mcpAgents.some(
      (agent) => !usesHostedMcp(agent) && !isSetupBlocked(agent),
    )
  ) {
    printSection("Sign in", useColors);
    authStatus = await runInitAuthentication(
      options,
      promptService,
      createLoginDeps,
      useColors,
      selection.mcpAgents.some((agent) => agent.id === "cursor")
        ? "mcp-with-cursor"
        : "mcp",
      fileSystemService,
    );
    if (authStatus === "cancelled") {
      return;
    }
  }

  printSection("Install and verify", useColors);
  const mcpOutcomes = noActions
    ? []
    : await installSelectedAgents(
        selection.mcpAgents,
        scan,
        fileSystemService,
        execService,
        useColors,
        false,
        setupScope,
        { setupProfile, guidanceRequested: installSupportingGuidance },
      );
  const reportingOutcomes = describeAlreadyConfiguredAgents(
    selection.unchangedAgents,
    fileSystemService,
  );
  const outcomes = [...mcpOutcomes, ...reportingOutcomes];
  const guidanceAgents = selection.guidanceAgents.filter(
    (agent) => !setupBlocker(agent),
  );
  const guidanceOutcome =
    !noActions && installSupportingGuidance
      ? await installGuidance(
          guidanceAgents,
          fileSystemService,
          execService,
          setupScope,
          setupProfile,
        )
      : null;
  explainSkippedGuidance(
    guidanceOutcome,
    selection.mcpAgents,
    fileSystemService,
    setupScope,
  );
  printInstallOutcomeSections(
    outcomes,
    [...selection.mcpAgents, ...selection.unchangedAgents],
    guidanceOutcome,
    fileSystemService,
    useColors,
    setupScope,
    guidanceAgents,
  );

  const configured = mcpOutcomes.filter((o) => o.status === "success").length;
  const alreadyDone = mcpOutcomes.filter(
    (o) => o.status === "already_configured",
  ).length;
  const reportingAlreadyDone = reportingOutcomes.length;
  const failedTools = mcpOutcomes.filter((o) => o.status === "failed").length;
  const setupFailed = failedTools > 0 || guidanceOutcome?.status === "failed";

  const configuredMcpAgents = mcpOutcomes
    .filter(
      (outcome) =>
        outcome.status === "success" || outcome.status === "already_configured",
    )
    .map((outcome) =>
      selection.mcpAgents.find((agent) => agent.id === outcome.id),
    )
    .filter((agent): agent is AgentDefinition => Boolean(agent));
  const localAuthApplicable = [
    ...selection.mcpAgents,
    ...selection.unchangedAgents,
  ].some((agent) => !usesHostedMcp(agent));
  const sharedGuidanceReady =
    hasSharedGuidanceOutcome(guidanceOutcome, fileSystemService, setupScope) ||
    (!guidanceOutcome &&
      installSupportingGuidance &&
      hasSharedGuidanceDetection(detection, fileSystemService, setupScope));
  const summaryMcpAgents = noActions
    ? reportingOutcomes
        .map((outcome) =>
          selection.unchangedAgents.find((agent) => agent.id === outcome.id),
        )
        .filter((agent): agent is AgentDefinition => Boolean(agent))
    : configuredMcpAgents;

  if (configured > 0) {
    console.log(
      `  ${configured} tool${configured !== 1 ? "s" : ""} configured.`,
    );
  }
  if (alreadyDone + reportingAlreadyDone > 0) {
    console.log(
      `  ${alreadyDone + reportingAlreadyDone} tool${alreadyDone + reportingAlreadyDone !== 1 ? "s" : ""} already configured.`,
    );
  }
  if (sharedGuidanceReady) printSharedGuidanceVisibility(setupScope);

  // Use the existing completion target set, including useful no-change reruns.
  // A failed MCP installation must never become a new authentication target.
  const remoteCompletionAgents = [
    ...(setupFailed ? configuredMcpAgents : summaryMcpAgents),
    ...selection.unchangedAgents,
    ...selection.guidanceAgents.filter(
      (agent) =>
        !selection.mcpAgents.some((candidate) => candidate.id === agent.id) ||
        configuredMcpAgents.some((candidate) => candidate.id === agent.id),
    ),
  ].filter(usesHostedMcp);

  if (failedTools > 0) {
    console.log(
      `  ${failedTools} tool${failedTools !== 1 ? "s" : ""} failed to configure.`,
    );
  }
  if (setupFailed) {
    process.exitCode = 1;
    console.log("  Setup completed with errors.");
  }
  if (!setupFailed && summaryMcpAgents.length > 0) {
    printMcpServerSummary(
      useColors,
      configured > 0,
      summaryMcpAgents,
      setupScope,
    );
  }
  const hostedAuth =
    !options.skipLogin && !options.yes
      ? await runHostAuthentication(
          remoteCompletionAgents,
          setupScope,
          deps,
          useColors,
        )
      : {
          remaining: remoteCompletionAgents,
          authenticatedIds: [],
          cancelled: false,
        };

  const changesMade = setupChanged(outcomes, guidanceOutcome);
  if (setupFailed) {
    const correction = typeof authStatus === "object" ? authStatus : undefined;
    if (changesMade || hostedAuth.remaining.length || correction)
      printSection("Next Steps", useColors);
    if (changesMade) printTerminalReload(setupScope);
    const hosted = printRemoteInstructions(hostedAuth.remaining);
    if (correction) {
      if (changesMade && !hosted) console.log();
      printSignInRecovery(correction, useColors, "", hosted);
      if (hosted) console.log();
    }
    if (hosted) printTroubleshootingLink();
  } else if (
    configured > 0 ||
    alreadyDone > 0 ||
    reportingAlreadyDone > 0 ||
    guidanceOutcome?.status === "success" ||
    guidanceOutcome?.status === "already_configured"
  ) {
    printScopedNextSteps(
      setupScope,
      authStatus,
      useColors,
      changesMade,
      localAuthApplicable,
      hostedAuth.remaining,
      hostedAuth.authenticatedIds.length > 0,
    );
  }

  console.log();
}

/**
 * Core init uninstall logic, separated from CLI registration for testability.
 * Scans for configured agents and removes GitHits MCP setup with confirmation.
 */
export async function initUninstallAction(
  options: InitUninstallOptions,
  deps: InitDependencies,
): Promise<void> {
  const useColors = shouldUseColors();
  const { promptService } = deps;
  const isInteractive = deps.isInteractive ?? true;

  if (options.project) {
    await runProjectMcpUninstall(options, deps, useColors);
    return;
  }

  if (!isInteractive && !options.yes) {
    printNonInteractiveUninstallGuidance(options, useColors);
    return;
  }

  if (!options.yes) {
    let scope: InitSetupScope;
    try {
      scope = await promptService.select(
        "  What should GitHits be removed from?",
        uninstallScopeChoices(options.keepGuidance),
        "user",
      );
    } catch (err) {
      if (err instanceof ExitPromptError) {
        console.log("\n  Uninstall cancelled. No changes made.\n");
        return;
      }
      throw err;
    }

    if (scope === "project") {
      await runProjectMcpUninstall(options, deps, useColors);
      return;
    }
  }

  await runUserMcpUninstall(options, deps, useColors);
}

function printAuthRecoveryHint(useColors: boolean, skills: boolean): void {
  printInitProse(
    skills
      ? "    You can still install the CLI skills, but GitHits commands will require sign-in."
      : "    You can still configure MCP, but GitHits tools will require auth.",
  );
  printInitProse("    Recovery steps:");
  console.log(`      ${formatCommand(CHECK_SIGN_IN, useColors)}`);
  console.log(
    `      ${formatCommand(INTERACTIVE_LOGIN_FORCE_COMMAND, useColors)}`,
  );
  printInitProse("    For CI or locked-down machines, set GITHITS_API_TOKEN.");
  printInitProse(
    "    If your system keychain is unavailable, set GITHITS_AUTH_STORAGE=file after accepting plaintext storage.\n",
  );
}

const INIT_DESCRIPTION = `Connect GitHits to your coding agents.

Choose remote MCP, local MCP with opt-in experimental features, or direct CLI
use with supporting skills. MCP setup then asks whether to install supporting
skills and instructions. Select your agents, review the changes, and follow
their sign-in steps.
Claude Desktop connects through the GitHits directory.`;

const INIT_UNINSTALL_DESCRIPTION = `Remove GitHits MCP server configuration from your coding agents.

In interactive mode, asks whether to remove user-level coding-agent config or
project-level MCP config. Removes only GitHits MCP entries with your
confirmation. Claude Code and Codex plugins stay installed.
Interactive uninstall removes guidance only for the tools you select
and keeps guidance that other detected tools still use. With --yes,
it covers the whole chosen scope.
Project uninstall leaves your user-level tool config and guidance unchanged.
Cleanup includes all four canonical skills even after remote setup.
Pass \`--keep-guidance\` to leave all guidance in place.
Claude connector disconnection is managed in Claude; uninstall removes only
legacy Desktop local configuration.
Authentication tokens are not removed; use \`${INTERACTIVE_LOGOUT_COMMAND}\` to remove stored
credentials.`;

// Commander accepts parent options on either side of the subcommand. Only
// --yes and --project carry over. Never discard a selector before removal.
function setupOnlyFlag(init: Command): string | undefined {
  return init.options.find((option) => {
    const key = option.attributeName();
    return (
      key !== "yes" &&
      key !== "project" &&
      init.getOptionValueSource(key) === "cli" &&
      option.negate === (init.getOptionValue(key) === false)
    );
  })?.long;
}

function registerUninstallCommand(parent: Command): Command {
  return parent
    .command("uninstall")
    .summary("Remove MCP server from coding agents or project config")
    .description(INIT_UNINSTALL_DESCRIPTION)
    .option("-y, --yes", "Skip prompts, uninstall user-level config", false)
    .option(
      "--project",
      "Remove project-level MCP from the current directory",
      false,
    )
    .option(
      "--keep-guidance",
      "Keep GitHits skill and managed instruction guidance",
      false,
    )
    .action(async (options: InitUninstallOptions) => {
      const init = parent.name() === "init" ? parent : undefined;
      const parentOptions = init?.opts<InitOptions>() ?? {};
      const resolvedOptions: InitUninstallOptions = {
        ...options,
        yes: options.yes || parentOptions.yes,
        project: options.project || parentOptions.project,
        keepGuidance: options.keepGuidance,
      };
      const flag = init && setupOnlyFlag(init);
      if (flag) {
        const { project, keepGuidance } = resolvedOptions;
        const next = project
          ? projectRemovalInstruction(keepGuidance)
          : "To choose which tools to remove GitHits from, run in a terminal:";
        const reason = `${flag} only applies to setup. No changes made.\n${next}`;
        failWithUninstallCommand(
          reason,
          { project, keepGuidance },
          parentOptions.json,
        );
        return;
      }
      const fileSystemService = new FileSystemServiceImpl();
      const promptService = new PromptServiceImpl();
      const execService = new ExecServiceImpl();
      await initUninstallAction(resolvedOptions, {
        fileSystemService,
        promptService,
        execService,
        isInteractive:
          process.stdin.isTTY === true && process.stdout.isTTY === true,
      });
    });
}

/**
 * Register the init command on the given program.
 * Creates lightweight dependencies for tool setup, plus auth deps for login.
 */
export function registerInitCommand(program: Command): void {
  const initCommand = program
    .command("init")
    .argument("[action]", "Compatibility action; use uninstall with --project")
    .summary("Connect GitHits to your coding agents")
    .description(INIT_DESCRIPTION)
    .option("-y, --yes", "Skip prompts, configure all detected tools")
    .option("--skip-login", "Skip authentication step");

  addOAuthCallbackOptions(initCommand)
    .option("--project", "Set up GitHits for the current project")
    .option("--remote", "Use hosted MCP")
    .option("--local", "Use local MCP where supported, remote otherwise")
    .option("--guidance", "Install supporting GitHits skill and instructions")
    .option("--no-guidance", "Install plain MCP without supporting guidance")
    .option("--detect-agents", "Scan supported agents without installing")
    .option(
      "--install-agents <ids>",
      "Install MCP server for comma-separated agent IDs from --detect-agents",
    )
    .option("--json", "Emit JSON for --detect-agents or --install-agents")
    .action(async (action: string | undefined, options: InitOptions) => {
      const fileSystemService = new FileSystemServiceImpl();
      const promptService = new PromptServiceImpl();
      const execService = new ExecServiceImpl();
      const deps = {
        fileSystemService,
        promptService,
        execService,
        createLoginDeps: createInitLoginDependencies,
        readStagedSignIn,
        isInteractive:
          process.stdin.isTTY === true && process.stdout.isTTY === true,
      };
      if (action !== undefined) {
        failWithUninstallCommand(
          `Unknown init action: ${action}.\nTo remove GitHits from your tools, run:`,
          { project: options.project },
          options.json,
        );
        return;
      }
      await initAction(options, {
        ...deps,
      });
    });

  registerUninstallCommand(program);
  registerUninstallCommand(initCommand);
}

function initSetupMode(options: InitOptions): InitSetupMode {
  return options.remote ? "remote" : options.local ? "local" : "preserve";
}
function usesHostedMcp(agent: AgentDefinition): boolean {
  return (
    !agent.directoryUrl &&
    (agent.mcpTransport === "http" || agent.id === "cursor")
  );
}
function remoteInstructions(agents: AgentDefinition[]): string[] {
  const remote = [
    ...new Map(
      agents.filter(usesHostedMcp).map((agent) => [agent.id, agent]),
    ).values(),
  ];
  return remote.flatMap((agent) => {
    if (agent.id === "cursor")
      return [...CURSOR_REMOTE_VERIFICATION_INSTRUCTIONS];
    const steps = agent.remoteInstructions ?? [];
    if (agent.id === "codex-cli" && agent.mcpPlugin) return steps;
    return [
      `${agent.name} connects to ${CURSOR_REMOTE_MCP_URL} and handles GitHits sign-in itself.`,
      ...steps,
    ];
  });
}
/** Human completion focuses on sign-in; structured instructions retain verification. */
function printRemoteInstructions(
  agents: AgentDefinition[],
  leadingBlank = true,
): boolean {
  const remote = [
    ...new Map(
      agents.filter(usesHostedMcp).map((agent) => [agent.id, agent]),
    ).values(),
  ];
  if (!remote.length) return false;
  const useColors = shouldUseColors();
  const signInHost = (agent: AgentDefinition): string =>
    agent.id === "codex-cli" && agent.mcpPlugin ? "ChatGPT" : agent.name;
  const target = remote.length === 1 ? signInHost(remote[0]!) : "each tool";
  if (leadingBlank) console.log();
  printInitProse(`  Complete sign-in in ${target}:\n`);
  for (const agent of remote) {
    if (remote.length > 1)
      console.log(`  ${colorize(signInHost(agent), "bold", useColors)}`);
    if (agent.id === "cursor") {
      printInitProse(`    ${CURSOR_MCP_UI_INSTRUCTION}`);
      printInitProse(`    ${GROK_TUI_INSTRUCTION}`);
      printInitProse("    For the legacy Cursor CLI:");
      console.log(
        `      ${formatCommand(CURSOR_MCP_LOGIN_COMMAND, useColors)}`,
      );
    } else {
      for (const instruction of agent.remoteInstructions ?? []) {
        if (instruction === REMOTE_MCP_VERIFICATION_INSTRUCTION) continue;
        const command = instruction.match(/^Run `([^`]+)`\.$/)?.[1];
        if (command) console.log(`    ${formatCommand(command, useColors)}`);
        else printInitProse(`    ${instruction}`);
      }
    }
    console.log();
  }
  return true;
}

function printTroubleshootingLink(): void {
  printInitProse(`  Troubleshooting: ${TROUBLESHOOTING_URL}`);
}

function directoryAction(agent: AgentDefinition): {
  url: string;
  instructions: string[];
} {
  return {
    url: agent.directoryUrl!,
    instructions: [
      `${agent.name}: connect through the Claude directory: ${agent.directoryUrl}`,
      "Open this page, choose Connect or Install, and complete sign-in in Claude. Then verify GitHits tools in a new Claude conversation.",
      ...(agent.legacyDesktopConfigured
        ? [
            `Existing Claude Desktop local GitHits configuration was retained; legacy cleanup is available through ${UNINSTALL_COMMAND}.`,
          ]
        : []),
      "The connector needs action in Claude; do not retry CLI installation to activate it. To remove GitHits later, disconnect it in Claude's connector settings.",
    ],
  };
}
function manualOutcome(agent: AgentDefinition): AgentOutcome {
  return {
    id: agent.id,
    name: agent.name,
    status: "manual_action_required",
    manualAction: directoryAction(agent),
  };
}
function printManualActions(agents: AgentDefinition[], afterRows = true): void {
  if (!agents.length) return;
  console.log(
    afterRows ? "\n  External action required:" : "  External action required:",
  );
  for (const agent of agents)
    for (const instruction of directoryAction(agent).instructions)
      printInitProse(`  ${instruction}`);
  console.log();
}

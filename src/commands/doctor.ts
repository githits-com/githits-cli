import { realpath } from "node:fs/promises";
import {
  type GitHitsEnvironment,
  getGitHitsEnvironment,
  getMcpStorageKeyUrl,
  getServiceUrlDefaults,
  ServiceUrlConfigError,
  validateServiceUrl,
} from "@githits/core-internal";
import type { Command } from "commander";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { version } from "../../package.json";
import {
  getAppConfigDirForEnv,
  getAuthConfigPathForEnv,
  getAuthFileStorageDirForEnv,
  getLegacyAuthStorageDirForEnv,
  getLegacyMacAuthConfigPathForEnv,
  getLegacyMacAuthFileStorageDirForEnv,
} from "../services/app-config-paths.js";
import {
  AuthConfigError,
  type AuthStorageMode,
  parseAuthConfigStorage,
  parseAuthStorageMode,
} from "../services/auth-config.js";
import { isAuthClearReason } from "../services/auth-diagnostics-storage.js";
import {
  type ClientRegistration,
  normalizeBaseUrl,
  type TokenData,
} from "../services/auth-storage.js";
import {
  type FileSystemService,
  FileSystemServiceImpl,
} from "../services/filesystem-service.js";
import {
  getAccountsUrl,
  validateAccountsUrl,
} from "../services/settings-service.js";

type ProbeStatus =
  | "present"
  | "missing"
  | "unreadable"
  | "invalid"
  | "skipped"
  | "error";

type ProbeSource = "config" | "default" | "env" | "file" | "legacy" | "runtime";

interface Probe<T> {
  status: ProbeStatus;
  value?: T;
  source?: ProbeSource;
  error?: { code?: string; message: string };
}

interface ServiceProbe {
  source: "default" | "env";
  value?: string;
  environment?: GitHitsEnvironment;
  error?: { message: string };
}

interface AuthFileProbe {
  dir: string;
  source: "file" | "legacy";
  authFile: Probe<string>;
  clientFile: Probe<string>;
  metadataFile: Probe<string>;
  token: Probe<{ createdAt: string; expiresAt: string | null }>;
  client: Probe<{ registeredAt: string }>;
  metadata: Probe<{
    createdAt: string;
    expiresAt: string | null;
    updatedAt: string;
  }>;
  lastClear: Probe<{ reason: string; at: string }>;
}

export interface DoctorReport {
  schemaVersion: 1;
  version: string;
  currentTime: string;
  platform: {
    platform: NodeJS.Platform;
    arch: string;
  };
  runtime: {
    kind: "bun" | "node";
    nodeVersion: string;
    bunVersion?: string;
    execPath: string;
    argv1: Probe<string>;
    argv1Realpath: Probe<string>;
    cwd: string;
    pathGithits: Probe<string>;
    npmExecPath: Probe<string>;
    npmUserAgent: Probe<string>;
    bunInstall: Probe<string>;
  };
  environment: {
    backendEnvironment: Probe<GitHitsEnvironment>;
    home: Probe<string>;
    userProfile: Probe<string>;
    xdgConfigHome: Probe<string>;
    appData: Probe<string>;
    authStorageOverride: Probe<string>;
    envApiToken: Probe<"set">;
    httpProxy: Probe<"set">;
    httpsProxy: Probe<"set">;
    noProxy: Probe<"set">;
    nodeTlsRejectUnauthorized: Probe<"set">;
  };
  services: {
    mcpUrl: ServiceProbe;
    apiUrl: ServiceProbe;
    accountsUrl: ServiceProbe;
    codeNavigationUrl: ServiceProbe;
  };
  config: {
    appConfigDir: string;
    configPath: string;
    configFile: Probe<string>;
    authStorageMode: Probe<AuthStorageMode>;
  };
  auth: {
    storageMode: Probe<AuthStorageMode>;
    activeFileStorageDir: string;
    files: AuthFileProbe[];
  };
  recommendations: string[];
}

export interface DoctorOptions {
  json?: boolean;
}

export interface DoctorDependencies {
  fs: FileSystemService;
  env: NodeJS.ProcessEnv;
  argv: string[];
  execPath: string;
  cwd: string;
  platform: NodeJS.Platform;
  arch: string;
  nodeVersion: string;
  bunVersion?: string;
  version: string;
  now: () => Date;
  realpath: (path: string) => Promise<string>;
}

interface StoredAuthFile {
  version: 1;
  tokens: Record<string, TokenData>;
}

interface StoredClientFile {
  version: 1;
  clients: Record<string, ClientRegistration>;
}

interface StoredMetadataFile {
  version: 1;
  sessions: Record<
    string,
    { createdAt: string; expiresAt: string | null; updatedAt: string }
  >;
}

interface StoredDiagnosticsFile {
  version: 1;
  events: Record<string, { reason: string; at: string }>;
}

interface ResolvedAuthConfig {
  configPath: string;
  configFile: Probe<string>;
  authStorageMode: Probe<AuthStorageMode>;
}

export function createDoctorDependencies(): DoctorDependencies {
  return {
    fs: new FileSystemServiceImpl(),
    env: process.env,
    argv: process.argv,
    execPath: process.execPath,
    cwd: process.cwd(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    bunVersion: process.versions.bun,
    version,
    now: () => new Date(),
    realpath,
  };
}

export async function doctorAction(
  options: DoctorOptions,
  deps: DoctorDependencies = createDoctorDependencies(),
): Promise<void> {
  const report = await buildDoctorReport(deps);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(formatDoctorReport(report));
}

export async function buildDoctorReport(
  deps: DoctorDependencies,
): Promise<DoctorReport> {
  const fs = deps.fs;
  const config = await resolveAuthConfig(fs, deps.env, deps.platform);
  const activeFileStorageDir = getAuthFileStorageDirForEnv(
    fs,
    deps.env,
    deps.platform,
  );
  const authFiles = await probeAuthFiles(fs, deps.env, activeFileStorageDir, [
    ...(deps.platform === "darwin"
      ? [getLegacyMacAuthFileStorageDirForEnv(fs, deps.env)]
      : []),
    getLegacyAuthStorageDirForEnv(fs, deps.env, deps.platform),
  ]);
  const report: DoctorReport = {
    schemaVersion: 1,
    version: deps.version,
    currentTime: deps.now().toISOString(),
    platform: {
      platform: deps.platform,
      arch: deps.arch,
    },
    runtime: await buildRuntimeReport(deps),
    environment: buildEnvironmentReport(deps.env, config.authStorageMode),
    services: buildServicesReport(deps.env),
    config: {
      appConfigDir: getAppConfigDirForEnv(fs, deps.env, deps.platform),
      configPath: config.configPath,
      configFile: config.configFile,
      authStorageMode: config.authStorageMode,
    },
    auth: {
      storageMode: config.authStorageMode,
      activeFileStorageDir,
      files: authFiles,
    },
    recommendations: [],
  };
  report.recommendations = buildRecommendations(report);
  return report;
}

function buildEnvironmentReport(
  env: NodeJS.ProcessEnv,
  authStorageMode: Probe<AuthStorageMode>,
): DoctorReport["environment"] {
  return {
    backendEnvironment: backendEnvironmentProbe(env),
    home: envProbe(env.HOME),
    userProfile: envProbe(env.USERPROFILE),
    xdgConfigHome: envProbe(env.XDG_CONFIG_HOME),
    appData: envProbe(env.APPDATA),
    authStorageOverride:
      authStorageMode.source === "env" && authStorageMode.status === "invalid"
        ? authStorageMode
        : envProbe(env.GITHITS_AUTH_STORAGE),
    envApiToken: secretEnvProbe(env.GITHITS_API_TOKEN),
    httpProxy: secretEnvProbe(env.HTTP_PROXY ?? env.http_proxy),
    httpsProxy: secretEnvProbe(env.HTTPS_PROXY ?? env.https_proxy),
    noProxy: secretEnvProbe(env.NO_PROXY ?? env.no_proxy),
    nodeTlsRejectUnauthorized: secretEnvProbe(env.NODE_TLS_REJECT_UNAUTHORIZED),
  };
}

async function buildRuntimeReport(
  deps: DoctorDependencies,
): Promise<DoctorReport["runtime"]> {
  const argv1 = deps.argv[1];
  return {
    kind: deps.bunVersion ? "bun" : "node",
    nodeVersion: deps.nodeVersion,
    bunVersion: deps.bunVersion,
    execPath: deps.execPath,
    argv1: argv1 ? { status: "present", value: argv1 } : { status: "missing" },
    argv1Realpath: argv1
      ? await realpathProbe(argv1, deps.realpath)
      : { status: "skipped", error: { message: "process.argv[1] is missing" } },
    cwd: deps.cwd,
    pathGithits: await resolvePathExecutable("githits", deps),
    npmExecPath: envProbe(deps.env.npm_execpath),
    npmUserAgent: envProbe(deps.env.npm_config_user_agent),
    bunInstall: envProbe(deps.env.BUN_INSTALL),
  };
}

function buildServicesReport(env: NodeJS.ProcessEnv): DoctorReport["services"] {
  const environment = backendEnvironmentProbe(env);
  const selected = environment.value ?? "prod";
  const defaults = getServiceUrlDefaults(selected);
  return {
    mcpUrl: serviceProbe(env, "GITHITS_MCP_URL", defaults.mcpUrl, environment),
    apiUrl: serviceProbe(env, "GITHITS_API_URL", defaults.apiUrl, environment),
    accountsUrl: serviceProbe(
      env,
      "GITHITS_ACCOUNTS_URL",
      getAccountsUrl({ GITHITS_ENV: selected }),
      environment,
    ),
    codeNavigationUrl: serviceProbe(
      env,
      "GITHITS_CODE_NAV_URL",
      defaults.codeNavigationUrl,
      environment,
    ),
  };
}

async function resolveAuthConfig(
  fs: FileSystemService,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<ResolvedAuthConfig> {
  const configPath = getAuthConfigPathForEnv(fs, env, platform);
  const envMode = env.GITHITS_AUTH_STORAGE;
  if (envMode !== undefined && envMode.trim() !== "") {
    return {
      configPath,
      configFile: await filePresenceProbe(fs, configPath),
      authStorageMode: storageModeProbe(envMode, "env"),
    };
  }

  const primaryConfig = await readOptionalTextFile(fs, configPath);
  if (primaryConfig.status === "present" && primaryConfig.value !== undefined) {
    return parseConfigStorageMode(configPath, primaryConfig.value, "config");
  }
  if (primaryConfig.status !== "missing") {
    return {
      configPath,
      configFile: primaryConfig,
      authStorageMode: {
        status: "skipped",
        source: "config",
        error: { message: "Config file could not be read" },
      },
    };
  }

  if (platform === "darwin") {
    const legacyConfigPath = getLegacyMacAuthConfigPathForEnv(fs, env);
    const legacyConfig = await readOptionalTextFile(fs, legacyConfigPath);
    if (legacyConfig.status === "present" && legacyConfig.value !== undefined) {
      return parseConfigStorageMode(
        legacyConfigPath,
        legacyConfig.value,
        "legacy",
      );
    }
    if (legacyConfig.status !== "missing") {
      return {
        configPath: legacyConfigPath,
        configFile: legacyConfig,
        authStorageMode: {
          status: "skipped",
          source: "legacy",
          error: { message: "Legacy macOS config file could not be read" },
        },
      };
    }
  }

  return {
    configPath,
    configFile: primaryConfig,
    authStorageMode: {
      status: "present",
      value: "keychain",
      source: "default",
    },
  };
}

function parseConfigStorageMode(
  configPath: string,
  contents: string,
  source: "config" | "legacy",
): ResolvedAuthConfig {
  let parsed: unknown;
  try {
    parsed = parseToml(contents);
  } catch {
    return invalidAuthConfig(
      configPath,
      source,
      "Invalid TOML in GitHits config",
    );
  }
  let storage: string | undefined;
  try {
    storage = parseAuthConfigStorage(parsed);
  } catch (error) {
    if (!(error instanceof AuthConfigError)) throw error;
    return invalidAuthConfig(configPath, source, error.message);
  }
  const authStorageMode: Probe<AuthStorageMode> = storage?.trim()
    ? storageModeProbe(storage, source)
    : { status: "present", value: "keychain", source: "default" };
  return {
    configPath,
    configFile: { status: authStorageMode.status, value: configPath, source },
    authStorageMode,
  };
}

function invalidAuthConfig(
  configPath: string,
  source: "config" | "legacy",
  message: string,
): ResolvedAuthConfig {
  return {
    configPath,
    configFile: { status: "invalid", value: configPath, source },
    authStorageMode: { status: "invalid", source, error: { message } },
  };
}

function storageModeProbe(
  value: string,
  source: ProbeSource,
): Probe<AuthStorageMode> {
  try {
    return { status: "present", value: parseAuthStorageMode(value), source };
  } catch {
    return {
      status: "invalid",
      source,
      error: {
        message: 'Invalid auth storage mode. Use "keychain" or "file".',
      },
    };
  }
}

async function probeAuthFiles(
  fs: FileSystemService,
  env: NodeJS.ProcessEnv,
  activeDir: string,
  legacyDirs: string[],
): Promise<AuthFileProbe[]> {
  const uniqueDirs = [activeDir, ...legacyDirs].filter(
    (dir, index, dirs) => dirs.indexOf(dir) === index,
  );
  return Promise.all(
    uniqueDirs.map((dir, index) =>
      probeAuthFileDir(fs, env, dir, index === 0 ? "file" : "legacy"),
    ),
  );
}

async function probeAuthFileDir(
  fs: FileSystemService,
  env: NodeJS.ProcessEnv,
  dir: string,
  source: "file" | "legacy",
): Promise<AuthFileProbe> {
  const authPath = fs.joinPath(dir, "auth.json");
  const clientPath = fs.joinPath(dir, "client.json");
  const metadataPath = fs.joinPath(dir, "metadata.json");
  const diagnosticsPath = fs.joinPath(dir, "diagnostics.json");
  const normalizedMcpUrl = normalizeBaseUrl(getMcpStorageKeyUrl(env));
  const authFile = await readJsonFile<StoredAuthFile>(
    fs,
    authPath,
    isStoredAuthFile,
  );
  const clientFile = await readJsonFile<StoredClientFile>(
    fs,
    clientPath,
    isStoredClientFile,
  );
  const metadataFile = await readJsonFile<StoredMetadataFile>(
    fs,
    metadataPath,
    isStoredMetadataFile,
  );
  const diagnosticsFile = await readJsonFile<StoredDiagnosticsFile>(
    fs,
    diagnosticsPath,
    isStoredDiagnosticsFile,
  );
  const token =
    authFile.status === "present" && authFile.value !== undefined
      ? tokenProbe(authFile.value.tokens[normalizedMcpUrl])
      : dependentProbe<{ createdAt: string; expiresAt: string | null }>(
          authFile,
          "auth.json could not be read",
        );
  const client =
    clientFile.status === "present" && clientFile.value !== undefined
      ? clientProbe(clientFile.value.clients[normalizedMcpUrl])
      : dependentProbe<{ registeredAt: string }>(
          clientFile,
          "client.json could not be read",
        );
  const metadata =
    metadataFile.status === "present" && metadataFile.value !== undefined
      ? metadataProbe(metadataFile.value.sessions[normalizedMcpUrl])
      : dependentProbe<{
          createdAt: string;
          expiresAt: string | null;
          updatedAt: string;
        }>(metadataFile, "metadata.json could not be read");
  const lastClear =
    diagnosticsFile.status === "present" && diagnosticsFile.value !== undefined
      ? lastClearProbe(diagnosticsFile.value.events[normalizedMcpUrl])
      : dependentProbe<{ reason: string; at: string }>(
          diagnosticsFile,
          "diagnostics.json could not be read",
        );

  return {
    dir,
    source,
    authFile: fileProbeFromRead(authFile, authPath, source),
    clientFile: fileProbeFromRead(clientFile, clientPath, source),
    metadataFile: fileProbeFromRead(metadataFile, metadataPath, source),
    token,
    client,
    metadata,
    lastClear,
  };
}

function tokenProbe(
  token: TokenData | undefined,
): Probe<{ createdAt: string; expiresAt: string | null }> {
  if (token === undefined) return { status: "missing", source: "file" };
  if (
    !isRecord(token) ||
    !isDiagnosticTime(token.createdAt) ||
    !(token.expiresAt === null || isDiagnosticTime(token.expiresAt))
  ) {
    return invalidTimestamps();
  }
  return {
    status: "present",
    source: "file",
    value: { createdAt: token.createdAt, expiresAt: token.expiresAt },
  };
}

function clientProbe(
  client: ClientRegistration | undefined,
): Probe<{ registeredAt: string }> {
  if (client === undefined) return { status: "missing", source: "file" };
  if (!isRecord(client) || !isDiagnosticTime(client.registeredAt)) {
    return invalidTimestamps();
  }
  return {
    status: "present",
    source: "file",
    value: { registeredAt: client.registeredAt },
  };
}

function metadataProbe(
  metadata: StoredMetadataFile["sessions"][string] | undefined,
): Probe<{ createdAt: string; expiresAt: string | null; updatedAt: string }> {
  if (metadata === undefined) return { status: "missing", source: "file" };
  if (
    !isRecord(metadata) ||
    !isDiagnosticTime(metadata.createdAt) ||
    !isDiagnosticTime(metadata.updatedAt) ||
    !(metadata.expiresAt === null || isDiagnosticTime(metadata.expiresAt))
  ) {
    return invalidTimestamps();
  }
  const { createdAt, expiresAt, updatedAt } = metadata;
  return {
    status: "present",
    source: "file",
    value: { createdAt, expiresAt, updatedAt },
  };
}

const DIAGNOSTIC_TIME = z.iso.datetime({ offset: true });

function isDiagnosticTime(value: unknown): value is string {
  return DIAGNOSTIC_TIME.safeParse(value).success;
}

function invalidTimestamps<T>(): Probe<T> {
  return {
    status: "invalid",
    source: "file",
    error: { message: "Unexpected timestamp data" },
  };
}

function lastClearProbe(event: unknown): Probe<{ reason: string; at: string }> {
  if (event === undefined) return { status: "missing", source: "file" };
  if (!isRecord(event)) return invalidLastClearProbe();
  const { reason, at } = event as { reason?: unknown; at?: unknown };
  if (!isAuthClearReason(reason) || !isDiagnosticTime(at)) {
    return invalidLastClearProbe();
  }
  return { status: "present", source: "file", value: { reason, at } };
}

function invalidLastClearProbe(): Probe<{ reason: string; at: string }> {
  return {
    status: "invalid",
    source: "file",
    error: { message: "diagnostics.json has an unrecognized last-clear event" },
  };
}

function dependentProbe<T>(file: Probe<unknown>, message: string): Probe<T> {
  if (file.status === "missing") return { status: "missing", source: "file" };
  return {
    status: "skipped",
    source: "file",
    error: file.error ?? { message },
  };
}

function fileProbeFromRead<T>(
  file: Probe<T>,
  path: string,
  source: "file" | "legacy",
): Probe<string> {
  return {
    status: file.status,
    value: file.status === "missing" ? undefined : path,
    source,
    error: file.error,
  };
}

function buildRecommendations(report: DoctorReport): string[] {
  const recommendations: string[] = [];
  if (report.environment.backendEnvironment.status === "invalid") {
    recommendations.push(
      "Fix GITHITS_ENV before using network commands: use prod or dev.",
    );
  }
  if (report.environment.xdgConfigHome.status === "present") {
    recommendations.push(
      "XDG_CONFIG_HOME is set. Compare `githits doctor --json` between the working and failing environments.",
    );
  }
  if (report.environment.appData.status === "present") {
    recommendations.push(
      "APPDATA is set. Compare `githits doctor --json` between the working and failing environments.",
    );
  }
  const activeAuth = report.auth.files[0];
  if (
    activeAuth &&
    (report.auth.storageMode.value === "keychain" ||
      activeAuth.token.status === "missing") &&
    activeAuth.lastClear.status === "present" &&
    activeAuth.lastClear.value &&
    !clearSupersededBySession(activeAuth.lastClear.value, activeAuth.metadata)
  ) {
    recommendations.push(lastClearRecommendation(activeAuth.lastClear.value));
  }
  if (report.auth.storageMode.value === "file") {
    const active = report.auth.files[0];
    const activeMissing = active?.token.status === "missing";
    const staleSessionEvidence =
      active?.client.status === "present" ||
      active?.metadata.status === "present";
    const legacyPresent = report.auth.files
      .slice(1)
      .some((entry) => entry.token.status === "present");
    if (activeMissing && staleSessionEvidence) {
      recommendations.push(
        "File auth token is missing but client/session metadata remains. Run `githits login` in this environment.",
      );
    }
    if (activeMissing && legacyPresent) {
      recommendations.push(
        "The active file auth location has no token, but a legacy auth location has one.",
      );
    }
  }
  if (report.auth.storageMode.status === "invalid") {
    recommendations.push(
      "Fix the auth storage configuration before logging in again.",
    );
  }
  if (report.environment.envApiToken.status === "present") {
    recommendations.push(
      "GITHITS_API_TOKEN is set and takes precedence over stored OAuth credentials.",
    );
  }
  return recommendations;
}

function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push("GitHits Doctor", "");
  lines.push(`Version: ${report.version}`);
  lines.push(`Current time: ${report.currentTime}`);
  lines.push(
    `Platform: ${report.platform.platform} ${report.platform.arch}`,
    "",
  );
  lines.push("Runtime:");
  lines.push(`  Runtime: ${report.runtime.kind}`);
  lines.push(`  Node: ${report.runtime.nodeVersion}`);
  if (report.runtime.bunVersion)
    lines.push(`  Bun: ${report.runtime.bunVersion}`);
  lines.push(`  Executable: ${report.runtime.execPath}`);
  lines.push(`  CLI entrypoint: ${formatProbe(report.runtime.argv1)}`);
  lines.push(
    `  CLI entrypoint realpath: ${formatProbe(report.runtime.argv1Realpath)}`,
  );
  lines.push(`  PATH githits: ${formatProbe(report.runtime.pathGithits)}`);
  lines.push(`  Working directory: ${report.runtime.cwd}`, "");
  lines.push("Environment:");
  lines.push(
    `  GITHITS_ENV: ${formatProbe(report.environment.backendEnvironment)}`,
  );
  lines.push(`  HOME: ${formatProbe(report.environment.home)}`);
  lines.push(`  USERPROFILE: ${formatProbe(report.environment.userProfile)}`);
  lines.push(
    `  XDG_CONFIG_HOME: ${formatProbe(report.environment.xdgConfigHome)}`,
  );
  lines.push(`  APPDATA: ${formatProbe(report.environment.appData)}`);
  lines.push(
    `  GITHITS_AUTH_STORAGE: ${formatProbe(report.environment.authStorageOverride)}`,
  );
  lines.push(
    `  GITHITS_API_TOKEN: ${formatProbe(report.environment.envApiToken)}`,
  );
  lines.push(`  HTTP_PROXY: ${formatProbe(report.environment.httpProxy)}`);
  lines.push(`  HTTPS_PROXY: ${formatProbe(report.environment.httpsProxy)}`);
  lines.push(`  NO_PROXY: ${formatProbe(report.environment.noProxy)}`);
  lines.push(
    `  NODE_TLS_REJECT_UNAUTHORIZED: ${formatProbe(report.environment.nodeTlsRejectUnauthorized)}`,
    "",
  );
  lines.push("Services:");
  lines.push(`  MCP URL: ${formatServiceProbe(report.services.mcpUrl)}`);
  lines.push(`  API URL: ${formatServiceProbe(report.services.apiUrl)}`);
  lines.push(
    `  Accounts URL: ${formatServiceProbe(report.services.accountsUrl)}`,
  );
  lines.push(
    `  Code navigation URL: ${formatServiceProbe(report.services.codeNavigationUrl)}`,
    "",
  );
  lines.push("Config:");
  lines.push(`  App config dir: ${report.config.appConfigDir}`);
  lines.push(`  Config file: ${formatProbe(report.config.configFile)}`);
  lines.push(
    `  Auth storage mode: ${formatProbe(report.config.authStorageMode)}`,
    "",
  );
  lines.push("Auth:");
  lines.push(`  Active file storage dir: ${report.auth.activeFileStorageDir}`);
  for (const entry of report.auth.files) {
    if (entry.source === "legacy" && !hasLegacyAuthEvidence(entry)) continue;
    lines.push(
      `  ${entry.source === "file" ? "Active" : "Legacy"} auth dir: ${entry.dir}`,
    );
    lines.push(`    auth.json: ${formatProbe(entry.authFile)}`);
    lines.push(`    client.json: ${formatProbe(entry.clientFile)}`);
    lines.push(`    metadata.json: ${formatProbe(entry.metadataFile)}`);
    lines.push(`    token: ${formatTimedProbe(entry.token)}`);
    lines.push(`    client: ${formatTimedProbe(entry.client)}`);
    lines.push(`    metadata: ${formatTimedProbe(entry.metadata)}`);
    lines.push(`    last clear: ${formatTimedProbe(entry.lastClear)}`);
  }
  if (report.recommendations.length > 0) {
    lines.push("", "Recommendations:");
    for (const recommendation of report.recommendations) {
      lines.push(
        formatRecommendation(recommendation, process.stdout.columns || 80),
      );
    }
  }
  return lines.join("\n");
}

// Doctor authors ASCII prose and timestamps. Keep each backticked command together.
function formatRecommendation(text: string, width: number): string {
  const lines: string[] = [];
  let line = "  ";
  for (let word of text.match(/`[^`]+`\S*|\S+/g) ?? []) {
    if (!line.endsWith(" ")) {
      if (line.length + 1 + word.length > width) {
        lines.push(line);
        line = "    ";
      } else {
        line += " ";
      }
    }
    if (line.length + word.length > width) {
      if (word.startsWith("`")) {
        line = line.slice(0, Math.max(0, width - word.length));
      } else {
        line = line.slice(0, width - 1);
        while (word.length > width - line.length) {
          const available = width - line.length;
          lines.push(line + word.slice(0, available));
          word = word.slice(available);
          line = "    ".slice(0, width - 1);
        }
      }
    }
    line += word;
  }
  lines.push(line);
  return lines.join("\n");
}

function lastClearRecommendation(event: {
  reason: string;
  at: string;
}): string {
  const when = `(last clear: ${event.reason} at ${event.at})`;
  switch (event.reason) {
    case "terminal_invalid_refresh_token":
      return `Auth was cleared after the server rejected the refresh credentials ${when}. Run \`githits login\`.`;
    case "terminal_invalid_client":
      return `Auth was cleared after the OAuth client registration was rejected ${when}. Run \`githits login\` to re-register.`;
    case "logout":
      return `Credentials were removed by \`githits logout\` ${when}. Run \`githits login\` to sign back in.`;
    default:
      return `Auth was last cleared ${when}. Run \`githits login\` if commands report authentication is required.`;
  }
}

/**
 * Whether session metadata indicates a login newer than the recorded clear.
 *
 * File tokens say nothing about the active keychain session. A newer session
 * means the user has already re-authenticated since the retained clear.
 */
function clearSupersededBySession(
  lastClear: { at: string },
  metadata: Probe<{
    createdAt: string;
    expiresAt: string | null;
    updatedAt: string;
  }>,
): boolean {
  if (metadata.status !== "present" || !metadata.value) return false;
  const clearMs = Date.parse(lastClear.at);
  if (Number.isNaN(clearMs)) return false;
  const sessionTimes = [metadata.value.createdAt, metadata.value.updatedAt]
    .map((value) => Date.parse(value))
    .filter((ms) => !Number.isNaN(ms));
  if (sessionTimes.length === 0) return false;
  return Math.max(...sessionTimes) > clearMs;
}

function hasLegacyAuthEvidence(entry: AuthFileProbe): boolean {
  return (
    entry.authFile.status !== "missing" ||
    entry.clientFile.status !== "missing" ||
    entry.metadataFile.status !== "missing" ||
    entry.token.status !== "missing" ||
    entry.client.status !== "missing" ||
    entry.metadata.status !== "missing" ||
    entry.lastClear.status !== "missing"
  );
}

function formatServiceProbe(probe: ServiceProbe): string {
  if (probe.error) {
    return probe.source === "env"
      ? probe.error.message
      : `invalid environment: ${probe.error.message}`;
  }
  if (probe.source === "default" && probe.environment === "dev") {
    return `default development: ${probe.value}`;
  }
  return probe.source === "default"
    ? "default production"
    : `overridden: ${probe.value}`;
}

function formatProbe<T>(probe: Probe<T>): string {
  if (probe.status === "present") return String(probe.value ?? "present");
  if (probe.status === "missing") return "unset/missing";
  if (probe.error) return `${probe.status}: ${probe.error.message}`;
  return probe.status;
}

function formatTimedProbe<T>(probe: Probe<T>): string {
  if (
    probe.status !== "present" ||
    !probe.value ||
    typeof probe.value !== "object"
  ) {
    return formatProbe(probe);
  }
  const entries = Object.entries(probe.value)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");
  return `present (${entries})`;
}

function envProbe(value: string | undefined): Probe<string> {
  const trimmed = value?.trim();
  return trimmed
    ? { status: "present", value: trimmed, source: "env" }
    : { status: "missing", source: "env" };
}

function secretEnvProbe(value: string | undefined): Probe<"set"> {
  const trimmed = value?.trim();
  return trimmed
    ? { status: "present", value: "set", source: "env" }
    : { status: "missing", source: "env" };
}

function serviceProbe(
  env: NodeJS.ProcessEnv,
  name: string,
  defaultValue: string,
  environment: Probe<GitHitsEnvironment>,
): ServiceProbe {
  const value = env[name];
  if (value !== undefined) {
    try {
      if (name === "GITHITS_ACCOUNTS_URL") {
        return { source: "env", value: validateAccountsUrl(value) };
      }
      const url = new URL(validateServiceUrl(value, name));
      if (url.username || url.password || url.search || url.hash) {
        url.username = "";
        url.password = "";
        url.search = "";
        url.hash = "";
        return { source: "env", value: url.href };
      }
      return { source: "env", value };
    } catch (error) {
      if (!(error instanceof ServiceUrlConfigError)) throw error;
      return { source: "env", error: { message: error.message } };
    }
  }
  if (environment.error) return { source: "default", error: environment.error };
  return environment.value === "dev"
    ? { source: "default", environment: "dev", value: defaultValue }
    : { source: "default" };
}

function backendEnvironmentProbe(
  env: NodeJS.ProcessEnv,
): Probe<GitHitsEnvironment> {
  try {
    return {
      status: "present",
      value: getGitHitsEnvironment(env),
      source: env.GITHITS_ENV?.trim() ? "env" : "default",
    };
  } catch (error) {
    return { ...toErrorProbe(error, "env"), status: "invalid" };
  }
}

async function filePresenceProbe(
  fs: FileSystemService,
  path: string,
): Promise<Probe<string>> {
  try {
    return (await fs.exists(path))
      ? { status: "present", value: path, source: "file" }
      : { status: "missing", source: "file" };
  } catch (error) {
    return toErrorProbe(error, "file");
  }
}

async function readOptionalTextFile(
  fs: FileSystemService,
  path: string,
): Promise<Probe<string>> {
  try {
    if (!(await fs.exists(path))) return { status: "missing", source: "file" };
    return {
      status: "present",
      value: await fs.readFile(path),
      source: "file",
    };
  } catch (error) {
    return toFileReadErrorProbe(error);
  }
}

async function readJsonFile<T>(
  fs: FileSystemService,
  path: string,
  isValid: (value: unknown) => value is T,
): Promise<Probe<T>> {
  const file = await readOptionalTextFile(fs, path);
  if (file.status !== "present" || file.value === undefined)
    return file as Probe<T>;
  try {
    const parsed = JSON.parse(file.value);
    if (!isValid(parsed)) {
      return {
        status: "invalid",
        source: "file",
        error: { message: "Unexpected JSON shape" },
      };
    }
    return { status: "present", value: parsed, source: "file" };
  } catch {
    return {
      status: "invalid",
      source: "file",
      error: { message: "Invalid JSON" },
    };
  }
}

function toFileReadErrorProbe<T>(error: unknown): Probe<T> {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : undefined;
  return {
    status: code === "EACCES" || code === "EPERM" ? "unreadable" : "error",
    source: "file",
    error: {
      code,
      message: error instanceof Error ? error.message : String(error),
    },
  };
}

function toErrorProbe<T>(
  error: unknown,
  source: ProbeSource,
  status: ProbeStatus = "invalid",
): Probe<T> {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : undefined;
  return {
    status,
    source,
    error: {
      code,
      message: error instanceof Error ? error.message : String(error),
    },
  };
}

async function realpathProbe(
  path: string,
  resolveRealpath: (path: string) => Promise<string>,
): Promise<Probe<string>> {
  try {
    return {
      status: "present",
      value: await resolveRealpath(path),
      source: "runtime",
    };
  } catch (error) {
    return toErrorProbe(error, "runtime", "error");
  }
}

async function resolvePathExecutable(
  name: string,
  deps: DoctorDependencies,
): Promise<Probe<string>> {
  const pathValue = deps.env.PATH;
  if (!pathValue) return { status: "missing", source: "env" };
  const pathDelimiter = deps.platform === "win32" ? ";" : ":";
  for (const dir of pathValue.split(pathDelimiter)) {
    if (!dir) continue;
    for (const candidate of getPathExecutableCandidates(name, dir, deps)) {
      try {
        if (await deps.fs.exists(candidate)) {
          return { status: "present", value: candidate, source: "env" };
        }
      } catch (error) {
        return toErrorProbe(error, "env", "error");
      }
    }
  }
  return { status: "missing", source: "env" };
}

function getPathExecutableCandidates(
  name: string,
  dir: string,
  deps: DoctorDependencies,
): string[] {
  if (deps.platform !== "win32") return [deps.fs.joinPath(dir, name)];

  const names = new Set([name]);
  for (const ext of (deps.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((ext) => ext.trim())
    .filter((ext) => ext.length > 0)) {
    names.add(`${name}${ext}`);
    names.add(`${name}${ext.toLowerCase()}`);
  }
  return Array.from(names, (candidate) => deps.fs.joinPath(dir, candidate));
}

function isStoredAuthFile(value: unknown): value is StoredAuthFile {
  return hasVersionOne(value) && isRecord((value as StoredAuthFile).tokens);
}

function isStoredClientFile(value: unknown): value is StoredClientFile {
  return hasVersionOne(value) && isRecord((value as StoredClientFile).clients);
}

function isStoredMetadataFile(value: unknown): value is StoredMetadataFile {
  return (
    hasVersionOne(value) && isRecord((value as StoredMetadataFile).sessions)
  );
}

function isStoredDiagnosticsFile(
  value: unknown,
): value is StoredDiagnosticsFile {
  return (
    hasVersionOne(value) && isRecord((value as StoredDiagnosticsFile).events)
  );
}

function hasVersionOne(value: unknown): value is { version: 1 } {
  return isRecord(value) && (value as { version?: unknown }).version === 1;
}

/** Plain object check that rejects `null` (which `typeof` reports as object) and arrays. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const DOCTOR_DESCRIPTION = `Print redacted diagnostics for GitHits configuration and authentication.

Doctor is intended for comparing environments when GitHits works in one
terminal or agent but fails in another. It never prints token values or client
secrets.`;

export function registerDoctorCommand(program: Command): void {
  program
    .command("doctor")
    .summary("Diagnose GitHits configuration and auth state")
    .description(DOCTOR_DESCRIPTION)
    .option("--json", "Output diagnostics as JSON")
    .action(async (options: DoctorOptions) => {
      await doctorAction(options);
    });
}

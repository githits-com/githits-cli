import {
  type AdvisoryService,
  AdvisoryServiceImpl,
  AGENTIC_ASK_REQUEST_TIMEOUT_MS,
  type AgentInfo,
  type AgenticAskService,
  AgenticAskServiceImpl,
  type ClientHeaderBuilder,
  type CodeDiffService,
  type CodeNavigationService,
  CodeNavigationServiceImpl,
  createLocalClientHeaderBuilder,
  createStaticTokenProvider,
  type GitHitsService,
  GitHitsServiceImpl,
  type GrepService,
  GrepServiceImpl,
  getApiUrl,
  getCodeNavigationUrl,
  getEnvApiToken,
  getGitHitsEnvironment,
  getMcpStorageKeyUrl,
  getMcpUrl,
  getServiceUrlDefaults,
  type ListService,
  ListServiceImpl,
  type PackageIntelligenceService,
  PackageIntelligenceServiceImpl,
  type ReadService,
  ReadServiceImpl,
  RefreshingGitHitsService,
  type ResolveTargetService,
  ResolveTargetServiceImpl,
  type ServiceDiagnostics,
  type TokenProvider,
} from "@githits/core-internal";
import {
  type LocalMcpToolServices,
  wrapTerminalProse,
} from "@githits/mcp/internal";
import { version } from "../package.json";
import {
  getAuthConfigPath,
  getAuthFileStorageDir,
  getLegacyAuthStorageDir,
  getLegacyMacAuthFileStorageDir,
} from "./services/app-config-paths.js";
import {
  AuthConfigError,
  type AuthStorageMode,
  loadAuthConfig,
  overrideStatus,
} from "./services/auth-config.js";
import {
  AuthDiagnosticsStorage,
  type AuthDiagnosticsStore,
} from "./services/auth-diagnostics-storage.js";
import { type AuthService, AuthServiceImpl } from "./services/auth-service.js";
import {
  type AuthSessionMetadata,
  AuthSessionMetadataStorage,
} from "./services/auth-session-metadata-storage.js";
import { AuthStorageImpl } from "./services/auth-storage.js";
import {
  type BrowserService,
  BrowserServiceImpl,
} from "./services/browser-service.js";
import {
  ChunkingKeyringService,
  WINDOWS_MAX_ENTRY_SIZE,
} from "./services/chunking-keyring-service.js";
import {
  type FileSystemService,
  FileSystemServiceImpl,
} from "./services/filesystem-service.js";
import { KeychainAuthStorage } from "./services/keychain-auth-storage.js";
import { KeyringServiceImpl } from "./services/keyring-service.js";
import {
  LockedAuthStorage,
  type LockingAuthStorage,
} from "./services/locked-auth-storage.js";
import { MigratingAuthStorage } from "./services/migrating-auth-storage.js";
import { ModeAwareFileAuthStorage } from "./services/mode-aware-file-auth-storage.js";
import { createProviderRecoveryHandler } from "./services/provider-reauthentication.js";
import { createCliFetch, createLazyCliFetch } from "./services/proxy-fetch.js";
import { getTerminalSession } from "./services/terminal-session.js";
import {
  TokenManager,
  type TokenManagerDeps,
} from "./services/token-manager.js";
import { debugLog, isDebugAreaEnabled } from "./shared/debug-log.js";
import {
  endTelemetrySpan,
  startTelemetrySpan,
  withTelemetrySpan,
} from "./shared/telemetry.js";

const BASE_CLIENT_NAME = "githits-cli";
const USER_AGENT = `${BASE_CLIENT_NAME}/${version}`;

/**
 * Create an AuthStorage instance using the configured auth storage mode.
 * Keychain mode never silently downgrades writes to plaintext files.
 */
async function createAuthStorage(
  fileSystemService: FileSystemService,
): Promise<LockingAuthStorage> {
  return withTelemetrySpan("container.create-auth-storage", async () => {
    const authConfig = await loadAuthConfig(fileSystemService);
    recordAuthFingerprint(authConfig.storage);
    return createAuthStorageForMode(
      fileSystemService,
      authConfig.storage,
      authConfig.configPath,
    );
  });
}

/**
 * Emit a one-shot telemetry fingerprint of the resolved auth configuration so
 * lockout reports can be segmented by storage mode and config-scope divergence.
 *
 * Records only the storage mode, platform, and which scope-determining env vars
 * are set — never their values, paths, usernames, or credentials. Does not probe
 * the keychain, so it cannot trigger an OS unlock prompt on startup.
 */
export function recordAuthFingerprint(
  mode: AuthStorageMode,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const handle = startTelemetrySpan("auth.fingerprint", {
    mode,
    platform: process.platform,
    homeSet: Boolean(env.HOME),
    xdgConfigHomeSet: Boolean(env.XDG_CONFIG_HOME),
    appDataSet: Boolean(env.APPDATA),
    userProfileSet: Boolean(env.USERPROFILE),
  });
  endTelemetrySpan(handle);
}

function createAuthStorageForMode(
  fileSystemService: FileSystemService,
  mode: AuthStorageMode,
  configPath = "your GitHits config.toml",
): LockingAuthStorage {
  const fileStorage = new ModeAwareFileAuthStorage(
    new AuthStorageImpl(
      fileSystemService,
      getAuthFileStorageDir(fileSystemService),
    ),
    mode,
    configPath,
  );
  const legacyStorage = new AuthStorageImpl(
    fileSystemService,
    getLegacyAuthStorageDir(fileSystemService),
  );
  const additionalLegacyStores =
    process.platform === "darwin"
      ? [
          new AuthStorageImpl(
            fileSystemService,
            getLegacyMacAuthFileStorageDir(fileSystemService),
          ),
        ]
      : [];

  const rawKeyring = new KeyringServiceImpl();
  // Windows Credential Manager limits entries to 2560 UTF-16 chars.
  // Wrap with chunking decorator to split large values across multiple entries.
  const keyring =
    process.platform === "win32"
      ? new ChunkingKeyringService(rawKeyring, WINDOWS_MAX_ENTRY_SIZE)
      : rawKeyring;
  const keychainStorage = new KeychainAuthStorage(keyring);
  const metadataStorage = new AuthSessionMetadataStorage(fileSystemService);

  return new LockedAuthStorage(
    new MigratingAuthStorage(
      keychainStorage,
      fileStorage,
      legacyStorage,
      mode,
      configPath,
      (message) =>
        console.error(
          wrapTerminalProse(message, process.stderr.columns).join("\n"),
        ),
      metadataStorage,
      additionalLegacyStores,
      process.platform === "linux"
        ? (baseUrl) => keychainStorage.clearInactiveLinuxSession(baseUrl)
        : undefined,
    ),
    fileSystemService,
  );
}

export async function loadAutoLoginAuthSessionMetadata(): Promise<AuthSessionMetadata | null> {
  const envToken = getEnvApiToken();
  if (envToken) {
    const now = new Date().toISOString();
    return { createdAt: now, expiresAt: null, updatedAt: now };
  }

  const fileSystemService = new FileSystemServiceImpl();
  const metadataStorage = new AuthSessionMetadataStorage(fileSystemService);
  return metadataStorage.load(getMcpStorageKeyUrl());
}

export async function clearAutoLoginAuthSessionMetadata(): Promise<void> {
  const fileSystemService = new FileSystemServiceImpl();
  const metadataStorage = new AuthSessionMetadataStorage(fileSystemService);
  await metadataStorage.clear(getMcpStorageKeyUrl());
}

export interface AuthCommandDependencies {
  authStorage: LockingAuthStorage;
  authService: AuthService;
  browserService: BrowserService;
  fileSystemService: FileSystemService;
  authDiagnostics: AuthDiagnosticsStore;
  mcpUrl: string;
  envApiToken: string | undefined;
}

/** Keep local auth paths available while validating presets before auth fetches. */
function createAuthFetch(): typeof fetch {
  const fetchFn = createLazyCliFetch();
  return (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    getGitHitsEnvironment();
    return fetchFn(input, init);
  }) as typeof fetch;
}

export async function createAuthCommandDependencies(): Promise<AuthCommandDependencies> {
  return withTelemetrySpan("container.create-auth-command", async () => {
    const fileSystemService = new FileSystemServiceImpl();
    return {
      authStorage: await createAuthStorage(fileSystemService),
      authService: new AuthServiceImpl(createAuthFetch()),
      browserService: new BrowserServiceImpl(),
      fileSystemService,
      authDiagnostics: new AuthDiagnosticsStorage(fileSystemService),
      mcpUrl: getMcpStorageKeyUrl(),
      envApiToken: getEnvApiToken(),
    };
  });
}

/** Resolve the active storage mode while allowing logout with malformed config. */
export async function createLogoutCommandDependencies(): Promise<
  Pick<
    AuthCommandDependencies,
    "authStorage" | "authDiagnostics" | "mcpUrl"
  > & { storageMode: AuthStorageMode }
> {
  return withTelemetrySpan("container.create-logout-command", async () => {
    const fileSystemService = new FileSystemServiceImpl();
    const config = await loadAuthConfig(fileSystemService).catch(
      (error: unknown) => {
        if (!(error instanceof AuthConfigError)) throw error;
        return {
          storage: "keychain" as const,
          configPath: getAuthConfigPath(fileSystemService),
        };
      },
    );
    return {
      storageMode: config.storage,
      authStorage: createAuthStorageForMode(
        fileSystemService,
        config.storage,
        config.configPath,
      ),
      authDiagnostics: new AuthDiagnosticsStorage(fileSystemService),
      mcpUrl: getMcpStorageKeyUrl(),
    };
  });
}

type LocalDependencies = Pick<
  AuthCommandDependencies,
  | "authStorage"
  | "fileSystemService"
  | "browserService"
  | "envApiToken"
  | "authDiagnostics"
>;

async function createLocalDependencies(): Promise<LocalDependencies> {
  const fileSystemService = new FileSystemServiceImpl();
  const envApiToken = getEnvApiToken();
  return {
    authStorage: envApiToken
      ? createAuthStorageForMode(fileSystemService, "keychain")
      : await createAuthStorage(fileSystemService),
    browserService: new BrowserServiceImpl(),
    fileSystemService,
    authDiagnostics: new AuthDiagnosticsStorage(fileSystemService),
    envApiToken,
  };
}

export async function createAuthStatusDependencies(): Promise<AuthCommandDependencies> {
  return withTelemetrySpan("container.create-auth-status", async () => ({
    ...(await createLocalDependencies()),
    authService: new AuthServiceImpl(createAuthFetch()),
    mcpUrl: getMcpStorageKeyUrl(),
  }));
}

export type StagedSignIn =
  | "authenticated"
  | "required"
  | "unsaved"
  | "empty_override"
  | "invalid_override";

/** Local status only. The existing auth fetch binds network settings on refresh. */
export async function readStagedSignIn(): Promise<StagedSignIn> {
  getGitHitsEnvironment();
  const deps = await createAuthStatusDependencies();
  if (deps.envApiToken) return overrideStatus(deps.envApiToken);
  const status = await new TokenManager(deps).savedSignInStatus();
  if (status === "required") {
    await new AuthSessionMetadataStorage(deps.fileSystemService).clear(
      deps.mcpUrl,
    );
  }
  return status;
}

/**
 * Dependencies required by the application.
 */
export interface Dependencies {
  authStorage: LockingAuthStorage;
  authService: AuthService;
  browserService: BrowserService;
  fileSystemService: FileSystemService;
  mcpUrl: string;
  apiUrl: string;
  /** Resolved API token (OAuth JWT or env API token) */
  apiToken: string | undefined;
  /** Whether a valid (non-expired) API token is available */
  hasValidToken: boolean;
  /** Raw GITHITS_API_TOKEN env var value (for auth status display) */
  envApiToken: string | undefined;
  /** Code navigation backend URL */
  codeNavigationUrl: string;
  /** Code navigation service used by CLI/MCP paths */
  codeNavigationService: CodeNavigationService & CodeDiffService;
  /**
   * Package intelligence service — reads registry metadata,
   * vulnerabilities, dependencies, and changelogs from the
   * package/source service endpoint shared with the code-navigation
   * service.
   */
  packageIntelligenceService: PackageIntelligenceService;
  /** CLI-only multi-ID advisory and grouped package reader. */
  advisoryService: AdvisoryService;
  /** Unified source/site inventory service used by `githits list`. */
  listService: ListService;
  /** Unified source/site grep service used by `githits grep`. */
  grepService: GrepService;
  /** Unified compact code/documentation read service. */
  readService: ReadService;
  /** Resolves fuzzy package, repository, and documentation-site names. */
  resolveTargetService: ResolveTargetService;
  /** Research service used by the CLI research command and MCP. */
  agenticAskService: AgenticAskService;
  /** GitHits REST API service */
  githitsService: GitHitsService;
  /** Request attribution shared by tool services and local progress relays. */
  clientHeaders: ClientHeaderBuilder;
  /** Active credential provider shared by CLI-only account services. */
  tokenProvider: TokenProvider;
  /** OAuth only. Reports whether the refreshed sign-in was persisted. */
  refreshSignIn?: TokenManager["refreshSignIn"];
}

export type InitAuthOptions = Pick<
  TokenManagerDeps,
  "refreshFailureMode" | "onUnsavedRefresh"
>;

export interface CreateContainerOptions {
  /** Observe CLI Research dispatch, response headers, and rejected-attempt refresh. */
  onResearchAttempt?: (event: "dispatch" | "refresh" | Response) => void;
  /** Enabled only by interactive CLI commands and local stdio MCP. */
  openProviderRecovery?: boolean;
  /** Resolve stored OAuth immediately. Disable for MCP startup to avoid keychain prompts until first tool use. */
  resolveStoredToken?: boolean;
  /** Client name for telemetry headers. Defaults to direct CLI mode. */
  clientName?: string;
  /** Optional per-request/client agent identity provider. */
  agentProvider?: () => AgentInfo | undefined;
}

type ApiClients = Pick<
  Dependencies,
  | "apiUrl"
  | "githitsService"
  | "agenticAskService"
  | "clientHeaders"
  | "tokenProvider"
>;
type SourceClients = Pick<
  Dependencies,
  | "codeNavigationUrl"
  | "codeNavigationService"
  | "advisoryService"
  | "readService"
  | "listService"
  | "grepService"
  | "resolveTargetService"
> & { packageIntelligenceService: PackageIntelligenceServiceImpl };

interface NetworkClients {
  api(): ApiClients;
  source(): SourceClients;
}

/** One credential provider and transport per host, shared by both endpoints. */
function networkClients(
  local: LocalDependencies,
  options: CreateContainerOptions & InitAuthOptions,
): NetworkClients &
  Pick<Dependencies, "mcpUrl" | "authService" | "tokenProvider"> {
  const fetchFn = createCliFetch();
  const authService = new AuthServiceImpl(fetchFn);
  const { authStorage, browserService, authDiagnostics, envApiToken } = local;
  const mcpUrl = getMcpUrl();
  const tokenProvider = envApiToken
    ? createStaticTokenProvider(envApiToken)
    : new TokenManager({
        authService,
        authStorage,
        mcpUrl,
        refreshFailureMode: options.refreshFailureMode,
        onUnsavedRefresh: options.onUnsavedRefresh,
        authDiagnostics,
      });
  const recoverProvider = createProviderRecoveryHandler(
    browserService,
    options.openProviderRecovery ?? false,
  );
  const clientHeaders = createLocalClientHeaderBuilder(
    {
      clientName: options.clientName ?? BASE_CLIENT_NAME,
      clientVersion: version,
      agentProvider: options.agentProvider,
    },
    getTerminalSession,
  );
  const diagnostics: ServiceDiagnostics = {
    withOperation: withTelemetrySpan,
    isEnabled: isDebugAreaEnabled,
    debug: debugLog,
  };
  const serviceRuntime = {
    appUrl: getServiceUrlDefaults(getGitHitsEnvironment()).appUrl,
    clientHeaders,
    userAgent: USER_AGENT,
    clientVersion: version,
    diagnostics,
  };

  return {
    mcpUrl,
    authService,
    tokenProvider,
    api() {
      const apiUrl = getApiUrl();
      const { onResearchAttempt } = options;
      const askFetch = onResearchAttempt
        ? ((async (...args: Parameters<typeof fetch>): Promise<Response> => {
            onResearchAttempt("dispatch");
            const response = await fetchFn(...args);
            onResearchAttempt(response);
            return response;
          }) as typeof fetch)
        : fetchFn;
      const askTokens = onResearchAttempt
        ? {
            getToken: () => tokenProvider.getToken(),
            forceRefresh: () => {
              onResearchAttempt("refresh");
              return tokenProvider.forceRefresh();
            },
          }
        : tokenProvider;
      const ask = new AgenticAskServiceImpl(apiUrl, askTokens, askFetch, {
        ...serviceRuntime,
        timeoutMs: AGENTIC_ASK_REQUEST_TIMEOUT_MS,
      });
      const createService = (url: string, token: string): GitHitsService =>
        new GitHitsServiceImpl(url, token, fetchFn, undefined, serviceRuntime);
      const examples = envApiToken
        ? createService(apiUrl, envApiToken)
        : new RefreshingGitHitsService(
            apiUrl,
            tokenProvider,
            createService,
            serviceRuntime,
          );
      return {
        apiUrl,
        clientHeaders,
        tokenProvider,
        agenticAskService: {
          ask: (...args) => ask.ask(...args).catch(recoverProvider),
        },
        githitsService: {
          search: (...args) => examples.search(...args).catch(recoverProvider),
        },
      };
    },
    source() {
      const codeNavigationUrl = getCodeNavigationUrl();
      const args = [
        codeNavigationUrl,
        tokenProvider,
        fetchFn,
        serviceRuntime,
      ] as const;
      return {
        codeNavigationUrl,
        codeNavigationService: new CodeNavigationServiceImpl(...args),
        packageIntelligenceService: new PackageIntelligenceServiceImpl(...args),
        advisoryService: new AdvisoryServiceImpl(...args),
        readService: new ReadServiceImpl(...args),
        listService: new ListServiceImpl(...args),
        grepService: new GrepServiceImpl(...args),
        resolveTargetService: new ResolveTargetServiceImpl(...args),
      };
    },
  };
}

/** Validate local storage at startup. Bind network clients only on first use. */
export async function createLocalMcpClients(
  agentProvider: () => AgentInfo | undefined,
): Promise<{ services: LocalMcpToolServices; api(): ApiClients }> {
  const local = await createLocalDependencies();
  let network: NetworkClients | undefined;
  let api: ApiClients | undefined;
  let source: SourceClients | undefined;
  const clients = (): NetworkClients =>
    (network ??= networkClients(local, {
      openProviderRecovery: true,
      clientName: "githits-cli/mcp",
      agentProvider,
    }));
  const getApi = (): ApiClients => (api ??= clients().api());
  const getSource = (): SourceClients => (source ??= clients().source());
  // Factories inspect services before tool input validation. Defer endpoint
  // selection to method calls so local errors and guidance need no network.
  const services: LocalMcpToolServices = {
    githitsService: {
      search: async (...args) => getApi().githitsService.search(...args),
    },
    agenticAskService: {
      ask: async (...args) => getApi().agenticAskService.ask(...args),
    },
    codeNavigationService: {
      search: async (...args) =>
        getSource().codeNavigationService.search(...args),
      searchStatus: async (...args) =>
        getSource().codeNavigationService.searchStatus(...args),
      listFiles: async (...args) =>
        getSource().codeNavigationService.listFiles(...args),
      readFile: async (...args) =>
        getSource().codeNavigationService.readFile(...args),
      grepRepo: async (...args) =>
        getSource().codeNavigationService.grepRepo(...args),
      codeDiff: async (...args) =>
        getSource().codeNavigationService.codeDiff(...args),
    },
    packageIntelligenceService: {
      packageSummary: async (...args) =>
        getSource().packageIntelligenceService.packageSummary(...args),
      packageSummaryBatch: async (...args) =>
        getSource().packageIntelligenceService.packageSummaryBatch(...args),
      packageVulnerabilitiesBatch: async (...args) =>
        getSource().packageIntelligenceService.packageVulnerabilitiesBatch(
          ...args,
        ),
      packageVulnerabilities: async (...args) =>
        getSource().packageIntelligenceService.packageVulnerabilities(...args),
      packageDependencies: async (...args) =>
        getSource().packageIntelligenceService.packageDependencies(...args),
      packageUpgradeDependencyProbe: async (...args) =>
        getSource().packageIntelligenceService.packageUpgradeDependencyProbe(
          ...args,
        ),
      packageUpgradeSummary: async (...args) =>
        getSource().packageIntelligenceService.packageUpgradeSummary(...args),
      packageUpgradeReview: async (...args) =>
        getSource().packageIntelligenceService.packageUpgradeReview(...args),
      packageChangelog: async (...args) =>
        getSource().packageIntelligenceService.packageChangelog(...args),
      listPackageDocs: async (...args) =>
        getSource().packageIntelligenceService.listPackageDocs(...args),
      readPackageDoc: async (...args) =>
        getSource().packageIntelligenceService.readPackageDoc(...args),
    },
    listService: {
      list: async (...args) => getSource().listService.list(...args),
    },
    grepService: {
      grep: async (...args) => getSource().grepService.grep(...args),
    },
    readService: {
      read: async (...args) => getSource().readService.read(...args),
    },
    resolveTargetService: {
      resolveTarget: async (...args) =>
        getSource().resolveTargetService.resolveTarget(...args),
    },
  };
  return { services, api: getApi };
}

async function resolveApiToken(
  local: LocalDependencies,
  clients: Pick<Dependencies, "mcpUrl" | "tokenProvider">,
  resolveStoredToken = true,
): Promise<string | undefined> {
  if (local.envApiToken) return local.envApiToken;
  if (!resolveStoredToken) return undefined;
  const token = await withTelemetrySpan("container.token.get", () =>
    clients.tokenProvider.getToken(),
  );
  if (token === undefined)
    await new AuthSessionMetadataStorage(local.fileSystemService).clear(
      clients.mcpUrl,
    );
  return token;
}

/** Terminal MCP and CLI skills setup use sign-in without search or source clients. */
export async function createInitAuthDependencies(
  options: InitAuthOptions = {},
): Promise<
  Pick<
    Dependencies,
    | "authStorage"
    | "authService"
    | "browserService"
    | "mcpUrl"
    | "envApiToken"
    | "hasValidToken"
  >
> {
  return withTelemetrySpan("container.create-init-auth", async () => {
    const local = await createLocalDependencies();
    const clients = networkClients(local, options);
    return {
      authStorage: local.authStorage,
      browserService: local.browserService,
      authService: clients.authService,
      mcpUrl: clients.mcpUrl,
      envApiToken: local.envApiToken || undefined,
      hasValidToken: (await resolveApiToken(local, clients)) !== undefined,
    };
  });
}

/** Direct CLI requests validate the network before token resolution or login. */
export async function createContainer(
  options: CreateContainerOptions = {},
): Promise<Dependencies> {
  return withTelemetrySpan("container.create", async () => {
    const local = await createLocalDependencies();
    const clients = networkClients(local, options);
    const api = clients.api();
    const tokenManager = api.tokenProvider;
    const source = clients.source();
    const apiToken = await resolveApiToken(
      local,
      clients,
      options.resolveStoredToken,
    );
    return {
      ...local,
      authService: clients.authService,
      mcpUrl: clients.mcpUrl,
      envApiToken: local.envApiToken || undefined,
      ...api,
      ...source,
      apiToken,
      hasValidToken: apiToken !== undefined,
      refreshSignIn:
        tokenManager instanceof TokenManager
          ? () => tokenManager.refreshSignIn()
          : undefined,
    };
  });
}

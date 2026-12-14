import { AsyncLocalStorage } from "node:async_hooks";
import {
  type AgentInfo,
  DEFAULT_MCP_URL,
  getEnvSessionId,
} from "@githits/core-internal";
import {
  loadGitHitsSkill,
  type McpServerMetadata,
  type McpToolExecutionHook,
} from "@githits/mcp";
import {
  createLocalMcpServer,
  dim,
  highlight,
  type LocalExperimentalMcpPolicy,
  type LocalMcpToolServices,
  RelayReceiver,
  shouldUseColors,
  type ToolTermsRemediation,
} from "@githits/mcp/internal";
import {
  StdioServerTransport,
  serveStdio,
} from "@modelcontextprotocol/server/stdio";
import { type Command, Option } from "commander";
import { version } from "../../package.json";
import { createLocalMcpClients } from "../container.js";
import { loadExperimentalSettings } from "../services/experimental-config.js";
import { FileSystemServiceImpl } from "../services/filesystem-service.js";
import { keychainWaitNotice } from "../services/keyring-service.js";
import { updateInstalledMcpSkill } from "../services/mcp-skill-update.js";
import {
  GITHITS_MCP_INVOCATION,
  getStandardMcpServerConfig,
} from "./init/agent-definitions.js";

const LOCAL_MCP_SERVER_METADATA = { name: "githits", version };

const DISABLED_LOCAL_MCP_POLICY: LocalExperimentalMcpPolicy = {
  tools: false,
};

const OVERRIDE_LOCAL_MCP_POLICY: LocalExperimentalMcpPolicy = {
  tools: true,
};

const LOCAL_TERMS_REMEDIATION: ToolTermsRemediation = {
  message:
    "Terms acceptance required. Run `githits settings terms accept`, then retry.",
  action: "githits settings terms accept",
};

export interface StartMcpServerOptions {
  transport?: StdioServerTransport;
  experimentalPolicy?: LocalExperimentalMcpPolicy;
  termsRemediation?: ToolTermsRemediation;
  traceTool?: McpToolExecutionHook;
  /** Best-effort progress for long tools; closed when the transport closes. */
  progress?: Pick<RelayReceiver, "begin" | "close">;
}

export interface CreateMcpCommandStartupOptions {
  experimentalTools?: boolean;
}

/**
 * Start the MCP server. Exported for testability.
 *
 * The SDK selects the protocol after the first request. A modern discovery
 * probe can create an instance that is later discarded before a legacy open.
 */
export async function startMcpServer(
  services: LocalMcpToolServices,
  options: StartMcpServerOptions = {},
): Promise<void> {
  const skill = await loadGitHitsSkill();
  const transport = options.transport ?? new StdioServerTransport();
  serveStdio(
    ({ era }) => {
      const server = createLocalMcpServer({
        services,
        metadata: LOCAL_MCP_SERVER_METADATA,
        policy: options.experimentalPolicy ?? DISABLED_LOCAL_MCP_POLICY,
        termsRemediation: options.termsRemediation ?? LOCAL_TERMS_REMEDIATION,
        progress: options.progress,
        traceTool: options.traceTool,
        withToolNotices: (report, run) => keychainWaitNotice.run(report, run),
      });
      if (era === "modern") skill.attach(server);
      return server;
    },
    { transport },
  );
  // The relay belongs to the entire connection, including any discarded probe.
  const onClose = transport.onclose;
  transport.onclose = () => {
    onClose?.();
    options.progress?.close();
  };
}

function mcpAgentInfo(
  clientInfo: McpServerMetadata | undefined,
): AgentInfo | undefined {
  const name = clientInfo?.name.trim();
  return name
    ? { name, version: clientInfo?.version.trim() || undefined }
    : undefined;
}

export interface McpCommandStartup {
  services: LocalMcpToolServices;
  progress?: Pick<RelayReceiver, "begin" | "close">;
  experimentalPolicy: LocalExperimentalMcpPolicy;
  traceTool: McpToolExecutionHook;
}

export interface McpCommandStartupDependencies {
  updateSkill?: typeof updateInstalledMcpSkill;
  warn?: (message: string) => void;
}

export async function createMcpCommandStartup(
  options: CreateMcpCommandStartupOptions = {},
  dependencies: McpCommandStartupDependencies = {},
): Promise<McpCommandStartup> {
  getEnvSessionId();
  const fs = new FileSystemServiceImpl();
  const experimentalPolicy = options.experimentalTools
    ? OVERRIDE_LOCAL_MCP_POLICY
    : await loadExperimentalSettings(fs).then(
        (settings): LocalExperimentalMcpPolicy => ({
          tools: settings.tools,
        }),
      );
  const requestAgent = new AsyncLocalStorage<AgentInfo | undefined>();
  const { api, source } = await createLocalMcpClients(() =>
    requestAgent.getStore(),
  );
  // Factories inspect services before tool input validation. Defer endpoint
  // selection to method calls so local errors and guidance need no network.
  const services: LocalMcpToolServices = {
    githitsService: {
      search: async (...args) => api().githitsService.search(...args),
    },
    agenticAskService: {
      get appUrl() {
        return api().agenticAskService.appUrl;
      },
      ask: async (...args) => api().agenticAskService.ask(...args),
    },
    codeNavigationService: {
      search: async (...args) => source().codeNavigationService.search(...args),
      searchStatus: async (...args) =>
        source().codeNavigationService.searchStatus(...args),
      listFiles: async (...args) =>
        source().codeNavigationService.listFiles(...args),
      readFile: async (...args) =>
        source().codeNavigationService.readFile(...args),
      grepRepo: async (...args) =>
        source().codeNavigationService.grepRepo(...args),
      codeDiff: async (...args) =>
        source().codeNavigationService.codeDiff(...args),
    },
    packageIntelligenceService: {
      packageSummary: async (...args) =>
        source().packageIntelligenceService.packageSummary(...args),
      packageSummaryBatch: async (...args) =>
        source().packageIntelligenceService.packageSummaryBatch(...args),
      packageVulnerabilities: async (...args) =>
        source().packageIntelligenceService.packageVulnerabilities(...args),
      packageDependencies: async (...args) =>
        source().packageIntelligenceService.packageDependencies(...args),
      packageUpgradeDependencyProbe: async (...args) =>
        source().packageIntelligenceService.packageUpgradeDependencyProbe(
          ...args,
        ),
      packageUpgradeReview: async (...args) =>
        source().packageIntelligenceService.packageUpgradeReview(...args),
      packageChangelog: async (...args) =>
        source().packageIntelligenceService.packageChangelog(...args),
      listPackageDocs: async (...args) =>
        source().packageIntelligenceService.listPackageDocs(...args),
      readPackageDoc: async (...args) =>
        source().packageIntelligenceService.readPackageDoc(...args),
    },
    listService: {
      list: async (...args) => source().listService.list(...args),
    },
    grepService: {
      grep: async (...args) => source().grepService.grep(...args),
    },
    readService: {
      read: async (...args) => source().readService.read(...args),
    },
    resolveTargetService: {
      resolveTarget: async (...args) =>
        source().resolveTargetService.resolveTarget(...args),
    },
  };
  const warn = (message: string): void => {
    try {
      (dependencies.warn ?? console.error)(message);
    } catch {
      // Best-effort maintenance diagnostics must not prevent server startup.
    }
  };
  try {
    await (dependencies.updateSkill ?? updateInstalledMcpSkill)({
      fs,
      version,
      env: {
        GITHITS_DISABLE_SKILL_UPDATE: process.env.GITHITS_DISABLE_SKILL_UPDATE,
      },
      warn,
    });
  } catch {
    warn("GitHits MCP skill maintenance failed; continuing startup.");
  }
  // Caller relay: authorized by the user's own token, which is resolved lazily
  // on the first tool call that asks for progress, never at startup.
  let relay: RelayReceiver | undefined;
  const progress: Pick<RelayReceiver, "begin" | "close"> = {
    async begin(notify) {
      if (!relay) {
        const { apiUrl, clientHeaders, tokenProvider } = api();
        relay = new RelayReceiver({
          apiUrl,
          clientHeaders,
          auth: { kind: "caller", getToken: () => tokenProvider.getToken() },
        });
      }
      return relay.begin(notify);
    },
    close() {
      relay?.close();
    },
  };
  return {
    services,
    progress,
    experimentalPolicy,
    traceTool: (_toolName, runHandler, clientInfo) =>
      requestAgent.run(mcpAgentInfo(clientInfo), runHandler),
  };
}

/**
 * Show setup instructions when running in TTY mode.
 */
function showMcpSetupInstructions(): void {
  const useColors = shouldUseColors();

  console.log("MCP Server Setup");
  console.log("Guided setup adds MCP and skills.");
  console.log("  npx githits@latest init\n");

  console.log(highlight("Claude Code", useColors));
  console.log(
    `  claude mcp add --transport stdio githits -- ${GITHITS_MCP_INVOCATION.join(" ")}\n`,
  );

  console.log(highlight("Cursor", useColors));
  console.log("  User: ~/.cursor/mcp.json");
  console.log("  Project: .cursor/mcp.json");
  console.log(
    dim(
      `  { "mcpServers": { "GitHits": { "url": "${DEFAULT_MCP_URL}" } } }`,
      useColors,
    ),
  );
  console.log("  Sign in under Customize > MCPs.\n");

  console.log(highlight("VS Code", useColors));
  console.log("  Project: .vscode/mcp.json");
  const server = { type: "stdio", ...getStandardMcpServerConfig() };
  console.log(
    dim(`  ${JSON.stringify({ servers: { GitHits: server } })}`, useColors),
  );
  console.log("");
  console.log("Troubleshooting:");
  console.log(
    "  https://github.com/githits-com/githits-cli/blob/main/TROUBLESHOOTING.md",
  );
}

/**
 * Register the mcp command on the given program.
 * Uses lazy container creation so `--help` doesn't trigger auth.
 */
export interface McpCommandRegistrationDependencies {
  createStartup?: typeof createMcpCommandStartup;
  startServer?: typeof startMcpServer;
}

export function registerMcpCommand(
  program: Command,
  dependencies: McpCommandRegistrationDependencies = {},
) {
  const createStartup = dependencies.createStartup ?? createMcpCommandStartup;
  const startServer = dependencies.startServer ?? startMcpServer;
  const mcpCommand = program
    .command("mcp")
    .summary("Show MCP setup instructions or start the local MCP server")
    .description(
      `Start the Model Context Protocol (MCP) server using STDIO transport.

When run interactively (TTY), shows setup instructions.
When run via stdio (non-TTY), starts the MCP server.

Authenticated tool calls require a valid GitHits token.`,
    )
    .action(async () => {
      if (process.stdout.isTTY && process.stdin.isTTY) {
        showMcpSetupInstructions();
        return;
      }
      const startup = await createStartup();
      await startServer(startup.services, {
        experimentalPolicy: startup.experimentalPolicy,
        traceTool: startup.traceTool,
        progress: startup.progress,
      });
    });

  mcpCommand
    .command("start")
    .summary("Start MCP server (stdio mode)")
    .description(
      `Start the MCP server using STDIO transport.

This command explicitly starts the server and is intended for use
in MCP configuration files. Use 'githits mcp' for interactive setup.`,
    )
    .addOption(new Option("--experimental-tools").hideHelp())
    .action(async (options: CreateMcpCommandStartupOptions) => {
      const startup = await createStartup(
        options.experimentalTools ? { experimentalTools: true } : undefined,
      );
      await startServer(startup.services, {
        experimentalPolicy: startup.experimentalPolicy,
        traceTool: startup.traceTool,
        progress: startup.progress,
      });
    });
}

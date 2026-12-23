import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
} from "bun:test";
import { posix, win32 } from "node:path";
import type { ExecResult } from "../../services/exec-service.js";
import {
  createMockExecService,
  createMockFileSystemService,
  createPlatformMockFileSystemService,
  withTestPlatform,
} from "../../services/test-helpers.js";
import {
  type AgentDefinition,
  agentDefinitions,
  buildCheckboxChoices,
  type ConfigFileSetup,
  detectAgentAvailability,
  detectAgents,
  getAgentSetupConfig,
  getInitAgentDefinitions,
  PI_ADAPTER_INSTALL,
  type SetupConfig,
  scanAgents,
} from "./agent-definitions.js";

import { getCliCheckStatus } from "./setup-handlers.js";

import { isolateInitHomes } from "./test-helpers.js";

let restoreHomes: () => void;
beforeEach(() => {
  restoreHomes = isolateInitHomes();
});
afterEach(() => restoreHomes());

const REMOTE_MCP_URL = "https://mcp.githits.com";

interface RemoteConfigCase {
  agentId: string;
  scope: "user" | "project";
  configPath: string;
  serversKey: string;
  serverName: string;
  serverConfig: Record<string, unknown>;
  format?: "toml" | "yaml";
  setupMethod?: "config-file" | "composite";
  compareLegacyLocation?: boolean;
}

function getAgentDefinition(
  definitions: readonly AgentDefinition[],
  agentId: string,
): AgentDefinition {
  const agent = definitions.find((definition) => definition.id === agentId);
  if (!agent) throw new Error(`Missing agent definition: ${agentId}`);
  return agent;
}

function getConfigFileSteps(setup: SetupConfig | null): ConfigFileSetup[] {
  if (!setup) return [];
  if (setup.method === "config-file") return [setup];
  if (setup.method === "composite") {
    return setup.steps.filter(
      (step): step is ConfigFileSetup => step.method === "config-file",
    );
  }
  return [];
}

function configFileLocations(
  setup: SetupConfig | null,
): Array<Pick<ConfigFileSetup, "configPath" | "serversKey" | "serverName">> {
  return getConfigFileSteps(setup).map(
    ({ configPath, serversKey, serverName }) => ({
      configPath,
      serversKey,
      serverName,
    }),
  );
}

function expectRemoteConfigCase(
  setup: SetupConfig | null,
  testCase: RemoteConfigCase,
): void {
  expect(setup?.method).toBe(testCase.setupMethod ?? "config-file");
  const configFiles = getConfigFileSteps(setup);
  expect(configFiles).toHaveLength(1);
  expect(configFiles[0]).toEqual({
    method: "config-file",
    configPath: testCase.configPath,
    ...(testCase.format === undefined ? {} : { format: testCase.format }),
    serversKey: testCase.serversKey,
    serverName: testCase.serverName,
    serverConfig: testCase.serverConfig,
  });

  if (testCase.setupMethod === "composite") {
    if (setup?.method !== "composite") {
      throw new Error("Expected composite remote setup");
    }
    expect(setup.steps[0]).toMatchObject({
      method: "cli",
      commands: [{ command: "pi", args: ["install", PI_ADAPTER_INSTALL] }],
    });
  }
}

function withEnvironmentOverrides(
  overrides: Readonly<Record<string, string | undefined>>,
  run: () => void,
): void {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(overrides)) {
    previous.set(name, process.env[name]);
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }

  try {
    run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
}

function withRemoteNativeTestEnvironment(run: () => void): void {
  withEnvironmentOverrides(
    {
      APPDATA: undefined,
      CLAUDE_CONFIG_DIR: undefined,
      CODEX_HOME: undefined,
      GEMINI_CLI_HOME: undefined,
      HERMES_HOME: undefined,
      PI_CODING_AGENT_DIR: undefined,
      XDG_DATA_HOME: undefined,
    },
    () => withTestPlatform("linux", run),
  );
}

const REMOTE_NATIVE_CONFIG_CASES: readonly RemoteConfigCase[] = [
  {
    agentId: "cursor",
    scope: "user",
    configPath: "/home/test/.cursor/mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { url: REMOTE_MCP_URL },
  },
  {
    agentId: "windsurf",
    scope: "user",
    configPath: "/home/test/.codeium/windsurf/mcp_config.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { serverUrl: REMOTE_MCP_URL },
  },
  {
    agentId: "vscode",
    scope: "user",
    configPath: "/home/test/.config/Code/User/mcp.json",
    serversKey: "servers",
    serverName: "GitHits",
    serverConfig: { type: "http", url: REMOTE_MCP_URL },
  },
  {
    agentId: "cline",
    scope: "user",
    configPath: "/home/test/.cline/data/settings/cline_mcp_settings.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { type: "streamableHttp", url: REMOTE_MCP_URL },
  },
  {
    agentId: "pi",
    scope: "user",
    configPath: "/home/test/.pi/agent/mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: {
      url: REMOTE_MCP_URL,
      lifecycle: "eager",
      directTools: true,
    },
    setupMethod: "composite",
  },
  {
    agentId: "google-antigravity",
    scope: "user",
    configPath: "/home/test/.gemini/config/mcp_config.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { serverUrl: REMOTE_MCP_URL },
  },
  {
    agentId: "opencode",
    scope: "user",
    configPath: "/home/test/.config/opencode/opencode.json",
    serversKey: "mcp",
    serverName: "GitHits",
    serverConfig: { type: "remote", url: REMOTE_MCP_URL, enabled: true },
  },
  {
    agentId: "hermes-agent",
    scope: "user",
    configPath: "/home/test/.hermes/config.yaml",
    format: "yaml",
    serversKey: "mcp_servers",
    serverName: "GitHits",
    serverConfig: { url: REMOTE_MCP_URL, auth: "oauth" },
  },
  {
    agentId: "zed",
    scope: "user",
    configPath: "/home/test/.config/zed/settings.json",
    serversKey: "context_servers",
    serverName: "GitHits",
    serverConfig: { url: REMOTE_MCP_URL },
  },
  {
    agentId: "junie",
    scope: "user",
    configPath: "/home/test/.junie/mcp/mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { url: REMOTE_MCP_URL },
  },
  {
    agentId: "qwen-code",
    scope: "user",
    configPath: "/home/test/.qwen/settings.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { httpUrl: REMOTE_MCP_URL },
  },
  {
    agentId: "kiro",
    scope: "user",
    configPath: "/home/test/.kiro/settings/mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { url: REMOTE_MCP_URL },
  },
  {
    agentId: "kilo-code",
    scope: "user",
    configPath: "/home/test/.config/kilo/kilo.jsonc",
    serversKey: "mcp",
    serverName: "GitHits",
    serverConfig: { type: "remote", url: REMOTE_MCP_URL, enabled: true },
  },
  {
    agentId: "factory-droid",
    scope: "user",
    configPath: "/home/test/.factory/mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { type: "http", url: REMOTE_MCP_URL },
  },
  {
    agentId: "amazon-q-cli",
    scope: "user",
    configPath: "/home/test/.aws/amazonq/mcp.json",
    serversKey: "mcpServers",
    serverName: "githits",
    serverConfig: { type: "http", url: REMOTE_MCP_URL },
    compareLegacyLocation: false,
  },
  {
    agentId: "claude-code",
    scope: "project",
    configPath: "/workspace/repo/.mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { type: "http", url: REMOTE_MCP_URL },
  },
  {
    agentId: "cursor",
    scope: "project",
    configPath: "/workspace/repo/.cursor/mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { url: REMOTE_MCP_URL },
  },
  {
    agentId: "vscode",
    scope: "project",
    configPath: "/workspace/repo/.vscode/mcp.json",
    serversKey: "servers",
    serverName: "GitHits",
    serverConfig: { type: "http", url: REMOTE_MCP_URL },
  },
  {
    agentId: "codex-cli",
    scope: "project",
    configPath: "/workspace/repo/.codex/config.toml",
    format: "toml",
    serversKey: "mcp_servers",
    serverName: "githits",
    serverConfig: { url: REMOTE_MCP_URL },
  },
  {
    agentId: "pi",
    scope: "project",
    configPath: "/workspace/repo/.mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { type: "http", url: REMOTE_MCP_URL },
    setupMethod: "composite",
  },
  {
    agentId: "gemini-cli",
    scope: "project",
    configPath: "/workspace/repo/.gemini/settings.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { httpUrl: REMOTE_MCP_URL },
  },
  {
    agentId: "google-antigravity",
    scope: "project",
    configPath: "/workspace/repo/.agents/mcp_config.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { serverUrl: REMOTE_MCP_URL },
  },
  {
    agentId: "opencode",
    scope: "project",
    configPath: "/workspace/repo/opencode.json",
    serversKey: "mcp",
    serverName: "GitHits",
    serverConfig: { type: "remote", url: REMOTE_MCP_URL, enabled: true },
  },
  {
    agentId: "zed",
    scope: "project",
    configPath: "/workspace/repo/.zed/settings.json",
    serversKey: "context_servers",
    serverName: "GitHits",
    serverConfig: { url: REMOTE_MCP_URL },
  },
  {
    agentId: "junie",
    scope: "project",
    configPath: "/workspace/repo/.junie/mcp/mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { url: REMOTE_MCP_URL },
  },
  {
    agentId: "qwen-code",
    scope: "project",
    configPath: "/workspace/repo/.qwen/settings.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { httpUrl: REMOTE_MCP_URL },
  },
  {
    agentId: "kiro",
    scope: "project",
    configPath: "/workspace/repo/.kiro/settings/mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { url: REMOTE_MCP_URL },
  },
  {
    agentId: "kilo-code",
    scope: "project",
    configPath: "/workspace/repo/.kilo/kilo.jsonc",
    serversKey: "mcp",
    serverName: "GitHits",
    serverConfig: { type: "remote", url: REMOTE_MCP_URL, enabled: true },
  },
  {
    agentId: "factory-droid",
    scope: "project",
    configPath: "/workspace/repo/.factory/mcp.json",
    serversKey: "mcpServers",
    serverName: "GitHits",
    serverConfig: { type: "http", url: REMOTE_MCP_URL },
  },
];

function createWindowsFileSystemService(
  impl: Parameters<typeof createMockFileSystemService>[0] = {},
) {
  return createPlatformMockFileSystemService("win32", impl);
}

function lookupCommandFor(platform: string = process.platform): string {
  return platform === "win32" ? "where" : "which";
}

describe("agentDefinitions", () => {
  it("defines 22 agents", () => {
    expect(agentDefinitions).toHaveLength(22);
  });

  it("has unique ids", () => {
    const ids = agentDefinitions.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has unique names", () => {
    const names = agentDefinitions.map((a) => a.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("detection configuration", () => {
  it("claude-code uses binary detection only", () => {
    const agent = agentDefinitions.find((a) => a.id === "claude-code")!;
    expect(agent.detectBinary).toBeDefined();
    expect(agent.detectPaths).toBeUndefined();
  });

  it("cursor uses ~/.cursor/", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "cursor")!;
    const paths = agent.detectPaths?.(fs);
    expect(paths).toEqual(["/home/test/.cursor"]);
  });

  it("codex-cli uses binary detection only", () => {
    const agent = agentDefinitions.find((a) => a.id === "codex-cli")!;
    expect(agent.detectBinary).toBeDefined();
    expect(agent.detectPaths).toBeUndefined();
  });

  it("windsurf detects via ~/.codeium/windsurf/ directory", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "windsurf")!;
    const paths = agent.detectPaths?.(fs);
    expect(paths).toEqual(["/home/test/.codeium/windsurf"]);
  });

  it("uses Cline and editor overrides with Windows path semantics", async () => {
    await withTestPlatform("win32", () => {
      const fs = createPlatformMockFileSystemService("win32");
      const config = (id: string): string | undefined =>
        getConfigFileSteps(
          getAgentSetupConfig(
            getAgentDefinition(agentDefinitions, id),
            fs,
            "user",
          ),
        )[0]?.configPath;
      process.env.CLINE_DIR = "profile";
      process.env.CLINE_DATA_DIR = " data ";
      process.env.CLINE_MCP_SETTINGS_PATH = "  ";
      process.env.VSCODE_CWD = "launcher";
      process.env.VSCODE_APPDATA = "editors";
      expect(config("cline")).toBe(
        win32.join(fs.getCwd(), "data", "settings", "cline_mcp_settings.json"),
      );
      expect(config("vscode-insiders")).toBe(
        win32.join(
          fs.getCwd(),
          "launcher",
          "editors",
          "Code - Insiders",
          "User",
          "mcp.json",
        ),
      );
      process.env.CLINE_MCP_SETTINGS_PATH = "override.json";
      process.env.VSCODE_PORTABLE = "portable";
      expect(config("cline")).toBe(win32.join(fs.getCwd(), "override.json"));
      expect(config("vscode")).toBe(
        win32.join(
          fs.getCwd(),
          "launcher",
          "portable",
          "user-data",
          "User",
          "mcp.json",
        ),
      );
    });
  });

  it("cline uses ~/.cline/", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "cline")!;
    const paths = agent.detectPaths?.(fs);
    expect(paths).toEqual(["/home/test/.cline"]);
  });

  it("gemini-cli uses binary detection only", () => {
    const agent = agentDefinitions.find((a) => a.id === "gemini-cli")!;
    expect(agent.detectBinary).toBeDefined();
    expect(agent.detectPaths).toBeUndefined();
  });

  it("pi uses binary detection only", () => {
    const agent = agentDefinitions.find((a) => a.id === "pi")!;
    expect(agent.detectCommand).toBeDefined();
    expect(agent.detectPaths).toBeUndefined();
  });

  it("google-antigravity falls back to the app and CLI directories", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "google-antigravity")!;
    const paths = agent.detectPaths?.(fs);
    expect(paths).toEqual([
      "/home/test/.gemini/antigravity",
      "/home/test/.gemini/antigravity-cli",
    ]);
  });

  it("opencode uses hybrid detection", () => {
    const agent = agentDefinitions.find((a) => a.id === "opencode")!;
    expect(agent.detectBinary).toBeDefined();
    expect(agent.detectPaths).toBeDefined();
  });

  it("hermes-agent uses hybrid detection", () => {
    const agent = agentDefinitions.find((a) => a.id === "hermes-agent")!;
    expect(agent.detectBinary).toBeDefined();
    expect(agent.detectPaths).toBeDefined();
  });

  it("hermes-agent detects default ~/.hermes directory", () => {
    const originalHermesHome = process.env.HERMES_HOME;
    delete process.env.HERMES_HOME;
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "hermes-agent")!;
      const paths = agent.detectPaths?.(fs);
      expect(paths).toEqual(["/home/test/.hermes"]);
    } finally {
      if (originalHermesHome !== undefined) {
        process.env.HERMES_HOME = originalHermesHome;
      }
    }
  });

  it("hermes-agent respects HERMES_HOME for detection", () => {
    const originalHermesHome = process.env.HERMES_HOME;
    process.env.HERMES_HOME = "~/custom-hermes";
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "hermes-agent")!;
      const paths = agent.detectPaths?.(fs);
      expect(paths).toEqual(["/home/test/custom-hermes"]);
    } finally {
      if (originalHermesHome !== undefined) {
        process.env.HERMES_HOME = originalHermesHome;
      } else {
        delete process.env.HERMES_HOME;
      }
    }
  });

  it("opencode includes desktop and config detection paths on linux", () => {
    const originalPlatform = process.platform;
    const originalXdgDataHome = process.env.XDG_DATA_HOME;
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    });
    process.env.XDG_DATA_HOME = "/home/test/.local/share";
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "opencode")!;
      const paths = agent.detectPaths?.(fs);
      expect(paths).toEqual([
        "/home/test/.local/share/ai.opencode.desktop",
        "/home/test/.local/share/ai.opencode.desktop.beta",
        "/home/test/.local/share/ai.opencode.desktop.dev",
        "/home/test/.config/opencode",
      ]);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalXdgDataHome !== undefined) {
        process.env.XDG_DATA_HOME = originalXdgDataHome;
      } else {
        delete process.env.XDG_DATA_HOME;
      }
    }
  });

  it("opencode includes desktop and config detection paths on darwin", () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "darwin",
      configurable: true,
    });
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "opencode")!;
      const paths = agent.detectPaths?.(fs);
      expect(paths).toEqual([
        "/home/test/Library/Application Support/ai.opencode.desktop",
        "/home/test/Library/Application Support/ai.opencode.desktop.beta",
        "/home/test/Library/Application Support/ai.opencode.desktop.dev",
        "/home/test/.config/opencode",
      ]);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("opencode includes desktop and config detection paths on win32", () => {
    const originalPlatform = process.platform;
    const originalAppdata = process.env.APPDATA;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    process.env.APPDATA = "C:\\Users\\test\\AppData\\Roaming";
    try {
      const fs = createWindowsFileSystemService();
      const agent = agentDefinitions.find((a) => a.id === "opencode")!;
      const paths = agent.detectPaths?.(fs);
      expect(paths).toEqual([
        win32.join("C:\\Users\\test\\AppData\\Roaming", "ai.opencode.desktop"),
        win32.join(
          "C:\\Users\\test\\AppData\\Roaming",
          "ai.opencode.desktop.beta",
        ),
        win32.join(
          "C:\\Users\\test\\AppData\\Roaming",
          "ai.opencode.desktop.dev",
        ),
        win32.join("C:\\Users\\test", ".config", "opencode"),
      ]);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalAppdata !== undefined) {
        process.env.APPDATA = originalAppdata;
      } else {
        delete process.env.APPDATA;
      }
    }
  });

  it("claude-desktop checks multiple Windows paths on win32", () => {
    const originalPlatform = process.platform;
    const originalAppdata = process.env.APPDATA;
    const originalLocalAppdata = process.env.LOCALAPPDATA;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    process.env.APPDATA = "C:\\Users\\test\\AppData\\Roaming";
    process.env.LOCALAPPDATA = "C:\\Users\\test\\AppData\\Local";
    try {
      const fs = createWindowsFileSystemService();
      const agent = agentDefinitions.find((a) => a.id === "claude-desktop")!;
      const paths = agent.detectPaths?.(fs);
      expect(paths).toBeDefined();
      if (!paths) throw new Error("expected claude-desktop paths");
      expect(paths).toHaveLength(3);
      expect(paths[0]).toContain("Roaming");
      expect(paths[1]).toContain(win32.join("Local", "Claude"));
      expect(paths[2]).toContain(win32.join("Local", "Programs", "Claude"));
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalAppdata !== undefined) {
        process.env.APPDATA = originalAppdata;
      } else {
        delete process.env.APPDATA;
      }
      if (originalLocalAppdata !== undefined) {
        process.env.LOCALAPPDATA = originalLocalAppdata;
      } else {
        delete process.env.LOCALAPPDATA;
      }
    }
  });

  it("claude-desktop returns single path on non-Windows", () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "darwin",
      configurable: true,
    });
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "claude-desktop")!;
      const paths = agent.detectPaths?.(fs);
      expect(paths).toBeDefined();
      if (!paths) throw new Error("expected claude-desktop paths");
      expect(paths).toHaveLength(1);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("claude-desktop falls back to AppData/Local when LOCALAPPDATA is unset on win32", () => {
    const originalPlatform = process.platform;
    const originalLocalAppdata = process.env.LOCALAPPDATA;
    const originalAppdata = process.env.APPDATA;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    process.env.APPDATA = "C:\\Users\\test\\AppData\\Roaming";
    delete process.env.LOCALAPPDATA;
    try {
      const fs = createWindowsFileSystemService();
      const agent = agentDefinitions.find((a) => a.id === "claude-desktop")!;
      const paths = agent.detectPaths?.(fs);
      expect(paths).toBeDefined();
      if (!paths) throw new Error("expected claude-desktop paths");
      expect(paths).toHaveLength(3);
      expect(paths[1]).toBe(
        win32.join("C:\\Users\\test", "AppData", "Local", "Claude"),
      );
      expect(paths[2]).toBe(
        win32.join("C:\\Users\\test", "AppData", "Local", "Programs", "Claude"),
      );
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalLocalAppdata !== undefined) {
        process.env.LOCALAPPDATA = originalLocalAppdata;
      } else {
        delete process.env.LOCALAPPDATA;
      }
      if (originalAppdata !== undefined) {
        process.env.APPDATA = originalAppdata;
      } else {
        delete process.env.APPDATA;
      }
    }
  });

  it("opencode detectBinary returns true when binary found", async () => {
    const exec = createMockExecService({
      exec: mock(async () => ({
        exitCode: 0,
        stdout: "/usr/bin/opencode\n",
        stderr: "",
      })),
    });
    const agent = agentDefinitions.find((a) => a.id === "opencode")!;
    expect(await agent.detectBinary!(exec)).toBe(true);
  });

  it("opencode detectBinary returns false when binary not found", async () => {
    const exec = createMockExecService({
      exec: mock(async () => ({ exitCode: 1, stdout: "", stderr: "" })),
    });
    const agent = agentDefinitions.find((a) => a.id === "opencode")!;
    expect(await agent.detectBinary!(exec)).toBe(false);
  });

  it("opencode detectBinary returns false on exec error", async () => {
    const exec = createMockExecService({
      exec: mock(async () => {
        throw new Error("spawn ENOENT");
      }),
    });
    const agent = agentDefinitions.find((a) => a.id === "opencode")!;
    expect(await agent.detectBinary!(exec)).toBe(false);
  });

  it("claude-code detectBinary returns true when binary found", async () => {
    const lookupCommand = lookupCommandFor();
    const exec = createMockExecService({
      exec: mock(async () => ({
        exitCode: 0,
        stdout: "/usr/bin/claude\n",
        stderr: "",
      })),
    });
    const agent = agentDefinitions.find((a) => a.id === "claude-code")!;
    expect(await agent.detectBinary!(exec)).toBe(true);
    expect(exec.exec).toHaveBeenCalledWith(lookupCommand, ["claude"], {
      timeoutMs: 2_000,
    });
    expect(exec.exec).not.toHaveBeenCalledWith("claude", ["--version"], {
      timeoutMs: 2_000,
    });
  });

  it("codex detection verifies that the located binary launches", async () => {
    const lookupCommand = lookupCommandFor();
    const exec = createMockExecService({
      exec: mock(async (command: string, args: string[]) => {
        if (command === lookupCommand && args[0] === "codex") {
          return { exitCode: 0, stdout: "/usr/bin/codex\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "codex 1.0.0\n", stderr: "" };
      }),
    });
    const agent = agentDefinitions.find((a) => a.id === "codex-cli")!;

    expect(await agent.detectBinary!(exec)).toBe(true);
    expect(exec.exec).toHaveBeenCalledWith(lookupCommand, ["codex"], {
      timeoutMs: 2_000,
    });
    expect(exec.exec).toHaveBeenCalledWith("codex", ["--version"], {
      timeoutMs: 2_000,
    });
  });

  it("codex detection rejects a nonzero version probe", async () => {
    const lookupCommand = lookupCommandFor();
    const exec = createMockExecService({
      exec: mock(async (command: string, args: string[]) =>
        command === lookupCommand && args[0] === "codex"
          ? { exitCode: 0, stdout: "/usr/bin/codex\n", stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "broken binary" },
      ),
    });
    const agent = agentDefinitions.find((a) => a.id === "codex-cli")!;

    expect(await agent.detectBinary!(exec)).toBe(false);
  });

  it("codex detection rejects thrown and timed-out version probes", async () => {
    const lookupCommand = lookupCommandFor();
    const timeout = new Error("timed out");
    timeout.name = "ExecTimeoutError";
    for (const failure of [new Error("spawn failed"), timeout]) {
      const exec = createMockExecService({
        exec: mock(async (command: string, args: string[]) => {
          if (command === lookupCommand && args[0] === "codex") {
            return { exitCode: 0, stdout: "/usr/bin/codex\n", stderr: "" };
          }
          throw failure;
        }),
      });
      const agent = agentDefinitions.find((a) => a.id === "codex-cli")!;

      expect(await agent.detectBinary!(exec)).toBe(false);
    }
  });

  it("codex detection does not launch a missing PATH entry", async () => {
    const lookupCommand = lookupCommandFor();
    const exec = createMockExecService({
      exec: mock(async (command: string, args: string[]) =>
        command === lookupCommand && args[0] === "codex"
          ? { exitCode: 1, stdout: "", stderr: "not found" }
          : { exitCode: 0, stdout: "codex 1.0.0\n", stderr: "" },
      ),
    });
    const agent = agentDefinitions.find((a) => a.id === "codex-cli")!;

    expect(await agent.detectBinary!(exec)).toBe(false);
    expect(exec.exec).not.toHaveBeenCalledWith("codex", ["--version"], {
      timeoutMs: 2_000,
    });
  });

  it("binary detectors use correct command and binary name on linux", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    });

    try {
      const testCases = [
        { id: "claude-code", binary: "claude" },
        { id: "codex-cli", binary: "codex" },
        { id: "gemini-cli", binary: "gemini" },
        { id: "opencode", binary: "opencode" },
      ];

      for (const testCase of testCases) {
        const exec = createMockExecService({
          exec: mock(async () => ({
            exitCode: 0,
            stdout: "/usr/bin/mock\n",
            stderr: "",
          })),
        });
        const agent = agentDefinitions.find((a) => a.id === testCase.id)!;
        expect(await agent.detectBinary!(exec)).toBe(true);
        expect(exec.exec).toHaveBeenCalledWith("which", [testCase.binary], {
          timeoutMs: 2_000,
        });
      }
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("binary detectors use where on win32", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });

    try {
      const exec = createMockExecService({
        exec: mock(async () => ({
          exitCode: 0,
          stdout: "C:\\Program Files\\Claude\\claude.exe\n",
          stderr: "",
        })),
      });
      const agent = agentDefinitions.find((a) => a.id === "claude-code")!;
      expect(await agent.detectBinary!(exec)).toBe(true);
      expect(exec.exec).toHaveBeenCalledWith("where", ["claude"], {
        timeoutMs: 2_000,
      });
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("claude-code detectBinary returns false when binary not found", async () => {
    const exec = createMockExecService({
      exec: mock(async () => ({ exitCode: 1, stdout: "", stderr: "" })),
    });
    const agent = agentDefinitions.find((a) => a.id === "claude-code")!;
    expect(await agent.detectBinary!(exec)).toBe(false);
  });

  it("claude-code detectBinary returns false on exec error", async () => {
    const exec = createMockExecService({
      exec: mock(async () => {
        throw new Error("spawn ENOENT");
      }),
    });
    const agent = agentDefinitions.find((a) => a.id === "claude-code")!;
    expect(await agent.detectBinary!(exec)).toBe(false);
  });

  it("path/hybrid-detected agents use FileSystemService.getHomeDir (not hardcoded)", () => {
    const originalPlatform = process.platform;
    const originalAppdata = process.env.APPDATA;
    const originalXdgDataHome = process.env.XDG_DATA_HOME;
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    });
    delete process.env.APPDATA;
    delete process.env.XDG_DATA_HOME;
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/custom/home"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      for (const agent of agentDefinitions) {
        const paths = agent.detectPaths?.(fs);
        if (!paths) {
          continue;
        }
        for (const path of paths) {
          expect(path).toContain("/custom/home");
        }
      }
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalAppdata !== undefined) {
        process.env.APPDATA = originalAppdata;
      } else {
        delete process.env.APPDATA;
      }
      if (originalXdgDataHome !== undefined) {
        process.env.XDG_DATA_HOME = originalXdgDataHome;
      } else {
        delete process.env.XDG_DATA_HOME;
      }
    }
  });
});

describe("getSetupConfig", () => {
  it("claude-code replaces its direct entry with stdio MCP and keeps plugins", () => {
    const fs = createMockFileSystemService();
    const agent = agentDefinitions.find((a) => a.id === "claude-code")!;
    const config = agent.getSetupConfig(fs);
    expect(config.method).toBe("cli");
    if (config.method === "cli") {
      expect(config.commands).toHaveLength(2);
      expect(config.commands[0]!.command).toBe("claude");
      expect(config.commands[0]!.args).toEqual([
        "mcp",
        "remove",
        "githits",
        "--scope",
        "user",
      ]);
      expect(config.commands[0]!.precondition).toMatchObject({
        kind: "file",
        path: "/home/test/.claude.json",
      });
      expect(config.commands[0]!.allowAlreadyAbsent).toBe(true);
      expect(config.commands[1]!.args).toEqual([
        "mcp",
        "add",
        "--transport",
        "stdio",
        "--scope",
        "user",
        "githits",
        "--",
        "npx",
        "-y",
        "githits@latest",
        "mcp",
        "start",
      ]);
      expect(config.check).toMatchObject({
        kind: "file",
        path: "/home/test/.claude.json",
      });
    }
  });

  it("claude-code uninstall removes only its direct MCP entry", () => {
    const fs = createMockFileSystemService();
    const agent = agentDefinitions.find((a) => a.id === "claude-code")!;
    const config = agent.getUninstallConfig?.(fs);
    expect(config?.method).toBe("cli");
    if (config?.method !== "cli") throw new Error("expected cli uninstall");
    expect(config.commands[0]?.args).toEqual([
      "mcp",
      "remove",
      "githits",
      "--scope",
      "user",
    ]);
    expect(config.commands[0]?.precondition).toMatchObject({
      kind: "file",
      path: "/home/test/.claude.json",
    });
    expect(config.commands).toHaveLength(1);
  });

  it("treats a disabled Claude user entry as present for uninstall", () => {
    const fs = createMockFileSystemService();
    const config = agentDefinitions
      .find((a) => a.id === "claude-code")!
      .getUninstallConfig?.(fs);
    const check =
      config?.method === "cli" ? config.commands[0]?.precondition : undefined;
    if (check?.kind !== "file") throw new Error("expected file precondition");
    expect(
      check.evaluateContent(
        '{/* user */ "mcpServers":{"githits":{"disabled":true}}}',
      ),
    ).toBe("configured");
  });

  it("cursor returns config-file setup with the remote MCP URL", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "cursor")!;
    const config = agent.getSetupConfig(fs);
    expect(config.method).toBe("config-file");
    if (config.method === "config-file") {
      expect(config.configPath).toBe("/home/test/.cursor/mcp.json");
      expect(config.serversKey).toBe("mcpServers");
      expect(config.serverName).toBe("GitHits");
      expect(config.serverConfig).toEqual({
        url: "https://mcp.githits.com",
      });
    }
  });

  it("cursor uses the remote MCP URL for project config", () => {
    const fs = createMockFileSystemService({
      getCwd: mock(() => "/workspace/repo"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "cursor")!;
    const config = getAgentSetupConfig(agent, fs, "project");
    expect(config?.method).toBe("config-file");
    if (config?.method === "config-file") {
      expect(config.configPath).toBe("/workspace/repo/.cursor/mcp.json");
      expect(config.serverConfig).toEqual({
        url: "https://mcp.githits.com",
      });
    }
  });

  it("windsurf returns config-file setup with npm MCP command", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "windsurf")!;
    const config = agent.getSetupConfig(fs);
    expect(config.method).toBe("config-file");
    if (config.method === "config-file") {
      expect(config.configPath).toBe(
        "/home/test/.codeium/windsurf/mcp_config.json",
      );
      expect(config.serversKey).toBe("mcpServers");
      expect(config.serverName).toBe("GitHits");
      expect(config.serverConfig).toEqual({
        command: "npx",
        args: ["-y", "githits@latest", "mcp", "start"],
      });
    }
  });

  it("claude-desktop returns config-file setup with npm MCP command", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "claude-desktop")!;
    const config = agent.getSetupConfig(fs);
    expect(config.method).toBe("config-file");
    if (config.method === "config-file") {
      expect(config.configPath).toContain("claude_desktop_config.json");
      expect(config.serversKey).toBe("mcpServers");
      expect(config.serverName).toBe("GitHits");
      expect(config.serverConfig).toEqual({
        command: "npx",
        args: ["-y", "githits@latest", "mcp", "start"],
      });
    }
  });

  it("claude-desktop uses Library/Application Support on darwin", () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "darwin",
      configurable: true,
    });
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "claude-desktop")!;
      const config = agent.getSetupConfig(fs);
      if (config.method === "config-file") {
        expect(config.configPath).toBe(
          "/home/test/Library/Application Support/Claude/claude_desktop_config.json",
        );
      }
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("claude-desktop uses .config on linux", () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    });
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "claude-desktop")!;
      const config = agent.getSetupConfig(fs);
      if (config.method === "config-file") {
        expect(config.configPath).toBe(
          "/home/test/.config/Claude/claude_desktop_config.json",
        );
      }
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("claude-desktop uses APPDATA on win32", () => {
    const originalPlatform = process.platform;
    const originalAppdata = process.env.APPDATA;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    process.env.APPDATA = "C:\\Users\\test\\AppData\\Roaming";
    try {
      const fs = createWindowsFileSystemService();
      const agent = agentDefinitions.find((a) => a.id === "claude-desktop")!;
      const config = agent.getSetupConfig(fs);
      if (config.method === "config-file") {
        expect(config.configPath).toBe(
          win32.join(
            "C:\\Users\\test\\AppData\\Roaming",
            "Claude",
            "claude_desktop_config.json",
          ),
        );
      }
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalAppdata !== undefined) {
        process.env.APPDATA = originalAppdata;
      } else {
        delete process.env.APPDATA;
      }
    }
  });

  it("claude-desktop falls back to AppData/Roaming on win32 without APPDATA", () => {
    const originalPlatform = process.platform;
    const originalAppdata = process.env.APPDATA;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    delete process.env.APPDATA;
    try {
      const fs = createWindowsFileSystemService();
      const agent = agentDefinitions.find((a) => a.id === "claude-desktop")!;
      const config = agent.getSetupConfig(fs);
      if (config.method === "config-file") {
        expect(config.configPath).toBe(
          win32.join(
            "C:\\Users\\test",
            "AppData",
            "Roaming",
            "Claude",
            "claude_desktop_config.json",
          ),
        );
      }
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalAppdata !== undefined) {
        process.env.APPDATA = originalAppdata;
      } else {
        delete process.env.APPDATA;
      }
    }
  });

  it("codex-cli returns CLI setup with npm MCP command", () => {
    const fs = createMockFileSystemService();
    const agent = agentDefinitions.find((a) => a.id === "codex-cli")!;
    const config = agent.getSetupConfig(fs);
    expect(config.method).toBe("cli");
    if (config.method === "cli") {
      expect(config.commands).toHaveLength(1);
      expect(config.commands[0]!.command).toBe("codex");
      expect(config.commands[0]!.args).toContain("mcp");
      expect(config.commands[0]!.args).toContain("add");
      expect(config.commands[0]!.args).toContain("npx");
      expect(config.commands[0]!.args).toContain("githits@latest");
      expect(config.commands[0]!.args).toContain("githits");
    }
  });

  it("amazon-q-cli returns documented q mcp add command shape", () => {
    const fs = createMockFileSystemService();
    const agent = agentDefinitions.find((a) => a.id === "amazon-q-cli")!;
    const config = agent.getSetupConfig(fs, { command: "qchat" });

    expect(config.method).toBe("cli");
    if (config.method === "cli") {
      expect(config.commands).toEqual([
        {
          command: "qchat",
          args: [
            "mcp",
            "add",
            "--name",
            "githits",
            "--force",
            "--command",
            "npx",
            "--args",
            "-y",
            "--args",
            "githits@latest",
            "--args",
            "mcp",
            "--args",
            "start",
          ],
        },
      ]);
      expect(config.check).toEqual({
        kind: "file",
        path: "/home/test/.aws/amazonq/mcp.json",
        evaluateContent: expect.any(Function),
      });
    }
  });

  it("vscode returns config-file setup with servers key and stdio MCP command", () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "darwin",
      configurable: true,
    });
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "vscode")!;
      const config = agent.getSetupConfig(fs);
      expect(config.method).toBe("config-file");
      if (config.method === "config-file") {
        expect(config.configPath).toBe(
          "/home/test/Library/Application Support/Code/User/mcp.json",
        );
        expect(config.serversKey).toBe("servers");
        expect(config.serverName).toBe("GitHits");
        expect(config.serverConfig).toEqual({
          type: "stdio",
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        });
      }
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("vscode project setup includes required stdio type", () => {
    const fs = createMockFileSystemService({
      getCwd: mock(() => "/repo"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "vscode")!;
    const config = agent.projectSetup?.supported
      ? agent.projectSetup.getSetupConfig(fs)
      : null;

    expect(config?.method).toBe("config-file");
    if (config?.method === "config-file") {
      expect(config.configPath).toBe("/repo/.vscode/mcp.json");
      expect(config.serversKey).toBe("servers");
      expect(config.serverConfig).toEqual({
        type: "stdio",
        command: "npx",
        args: ["-y", "githits@latest", "mcp", "start"],
      });
    }
  });

  it("cline returns config-file setup with npm MCP command", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "cline")!;
    const config = agent.getSetupConfig(fs);
    expect(config.method).toBe("config-file");
    if (config.method === "config-file") {
      expect(config.configPath).toBe(
        "/home/test/.cline/data/settings/cline_mcp_settings.json",
      );
      expect(config.serversKey).toBe("mcpServers");
      expect(config.serverName).toBe("GitHits");
      expect(config.serverConfig).toEqual({
        command: "npx",
        args: ["-y", "githits@latest", "mcp", "start"],
      });
    }
  });

  it("gemini-cli returns CLI setup with stdio MCP migration commands", () => {
    const fs = createMockFileSystemService();
    const agent = agentDefinitions.find((a) => a.id === "gemini-cli")!;
    const config = agent.getSetupConfig(fs);
    expect(config.method).toBe("cli");
    if (config.method === "cli") {
      expect(config.commands).toHaveLength(3);
      expect(config.commands[0]!.command).toBe("gemini");
      expect(config.commands[0]!.args).toContain("extensions");
      expect(config.commands[0]!.args).toContain("uninstall");
      expect(config.commands[0]!.allowAlreadyAbsent).toBe(true);
      expect(config.commands[1]).toEqual({
        command: "gemini",
        args: ["mcp", "remove", "--scope", "user", "githits"],
        allowAlreadyAbsent: true,
      });
      expect(config.commands[2]).toEqual({
        command: "gemini",
        args: [
          "mcp",
          "add",
          "--transport",
          "stdio",
          "--scope",
          "user",
          "githits",
          "npx",
          "--",
          "-y",
          "githits@latest",
          "mcp",
          "start",
        ],
      });
    }
  });

  it("does not infer Pi adapter absence from an incomplete package list", async () => {
    const agent = agentDefinitions.find((a) => a.id === "pi")!;
    const config = agent.getSetupConfig(createMockFileSystemService());
    const step = config.method === "composite" ? config.steps[0] : undefined;
    if (step?.method !== "cli" || step.check?.kind !== "command")
      throw new Error("expected Pi command check");
    const warning =
      "\x1b[33mWarning (package command, global settings): failed to read\x1b[39m";
    const project = "Project packages:\n  npm:other\n";
    for (const [stdout, stderr, expected] of [
      [project, warning, "probe_failed"],
      [
        "No packages installed.",
        "Warning (package command, project settings): invalid JSON",
        "not_configured",
      ],
      [project, `${warning} npm:pi-mcp-adapter`, "probe_failed"],
      ["Project packages:\n  npm:pi-mcp-adapter\n", warning, "probe_failed"],
      ["User packages:\n  npm:pi-mcp-adapter\n", warning, "configured"],
      [project, "Warning: update available", "not_configured"],
    ] as const) {
      const exec = createMockExecService({
        exec: mock(async () => ({ exitCode: 0, stdout, stderr })),
      });
      expect(await getCliCheckStatus(step.check, exec)).toBe(expected);
    }
  });
  it("pi returns composite setup with adapter install and Pi-owned MCP config", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "pi")!;
    const config = agent.getSetupConfig(fs);
    expect(config.method).toBe("composite");
    if (config.method === "composite") {
      expect(config.steps).toHaveLength(2);
      const installStep = config.steps[0]!;
      const configStep = config.steps[1]!;
      expect(installStep.method).toBe("cli");
      if (installStep.method === "cli") {
        expect(installStep.commands).toEqual([
          { command: "pi", args: ["install", PI_ADAPTER_INSTALL] },
        ]);
        expect(installStep.check).toEqual(
          expect.objectContaining({
            kind: "command",
            command: "pi",
            args: ["list"],
          }),
        );
      }
      expect(configStep.method).toBe("config-file");
      if (configStep.method === "config-file") {
        expect(configStep.configPath).toBe("/home/test/.pi/agent/mcp.json");
        expect(configStep.serversKey).toBe("mcpServers");
        expect(configStep.serverName).toBe("GitHits");
        expect(configStep.serverConfig).toEqual({
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
          lifecycle: "eager",
          directTools: true,
        });
      }
    }
  });

  it("keeps Pi project MCP config transport-standard without direct tools", () => {
    const fs = createMockFileSystemService({
      getCwd: mock(() => "/repo"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "pi")!;
    const config = getAgentSetupConfig(agent, fs, "project");
    expect(config?.method).toBe("composite");
    if (config?.method !== "composite") {
      throw new Error("expected Pi composite project setup");
    }
    const configStep = config.steps[1]!;
    expect(configStep.method).toBe("config-file");
    if (configStep.method === "config-file") {
      expect(configStep.serverConfig).toEqual({
        command: "npx",
        args: ["-y", "githits@latest", "mcp", "start"],
      });
      expect(configStep.serverConfig).not.toHaveProperty("directTools");
      expect(configStep.serverConfig).not.toHaveProperty("lifecycle");
    }
  });

  it("pi respects PI_CODING_AGENT_DIR for MCP config path", () => {
    const originalPiDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = "~/custom-pi";
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "pi")!;
      const config = agent.getSetupConfig(fs);
      if (config.method !== "composite") {
        throw new Error("expected pi composite setup");
      }
      const configStep = config.steps[1]!;
      if (configStep.method !== "config-file") {
        throw new Error("expected config-file setup step");
      }
      expect(configStep.configPath).toBe("/home/test/custom-pi/mcp.json");
    } finally {
      if (originalPiDir !== undefined) {
        process.env.PI_CODING_AGENT_DIR = originalPiDir;
      } else {
        delete process.env.PI_CODING_AGENT_DIR;
      }
    }
  });

  it("pi uninstall edits only the Pi-owned config", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "pi")!;
    expect(agent.getUninstallConfig?.(fs)).toMatchObject({
      method: "config-file",
      configPath: "/home/test/.pi/agent/mcp.json",
      serversKey: "mcpServers",
      serverName: "GitHits",
    });
  });

  for (const scope of ["user", "project"] as const) {
    it(`pi uses its built-in MCP file for native ${scope} setup`, () => {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        getCwd: mock(() => "/repo"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      for (const [mode, entry] of [
        [
          "local",
          { command: "npx", args: ["-y", "githits@latest", "mcp", "start"] },
        ],
        ["remote", { url: REMOTE_MCP_URL }],
      ] as const) {
        const agent = getInitAgentDefinitions(mode).find((a) => a.id === "pi")!;
        expect(
          getAgentSetupConfig(agent, fs, scope, { piNative: true }),
        ).toEqual({
          method: "config-file",
          configPath:
            scope === "user"
              ? "/home/test/.pi/agent/mcp.json"
              : "/repo/.pi/mcp.json",
          serversKey: "mcpServers",
          serverName: "GitHits",
          serverConfig: { ...entry, exposure: "direct" },
        });
      }
    });
  }

  it("pi uninstall respects PI_CODING_AGENT_DIR for MCP config path", () => {
    const originalPiDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = "~/custom-pi";
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "pi")!;
      const config = agent.getUninstallConfig?.(fs);
      expect(config).toMatchObject({
        method: "config-file",
        configPath: "/home/test/custom-pi/mcp.json",
      });
    } finally {
      if (originalPiDir !== undefined) {
        process.env.PI_CODING_AGENT_DIR = originalPiDir;
      } else {
        delete process.env.PI_CODING_AGENT_DIR;
      }
    }
  });

  it("google-antigravity returns config-file setup with npm MCP command", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "google-antigravity")!;
    const config = agent.getSetupConfig(fs);
    expect(config.method).toBe("config-file");
    if (config.method === "config-file") {
      expect(config.configPath).toBe(
        "/home/test/.gemini/config/mcp_config.json",
      );
      expect(config.serversKey).toBe("mcpServers");
      expect(config.serverName).toBe("GitHits");
      expect(config.serverConfig).toEqual({
        command: "npx",
        args: ["-y", "githits@latest", "mcp", "start"],
      });
    }
  });

  it("google-antigravity uses the current workspace MCP config path", () => {
    const fs = createMockFileSystemService({
      getCwd: mock(() => "/workspace/repo"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const agent = agentDefinitions.find((a) => a.id === "google-antigravity")!;
    const config = getAgentSetupConfig(agent, fs, "project");

    expect(config?.method).toBe("config-file");
    if (config?.method === "config-file") {
      expect(config.configPath).toBe("/workspace/repo/.agents/mcp_config.json");
      expect(config.serversKey).toBe("mcpServers");
      expect(config.serverConfig).toEqual({
        command: "npx",
        args: ["-y", "githits@latest", "mcp", "start"],
      });
    }
  });

  it("opencode returns config-file setup with mcp serversKey and array command", async () => {
    await withTestPlatform("linux", () => {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "opencode")!;
      const config = agent.getSetupConfig(fs);
      expect(config.method).toBe("config-file");
      if (config.method === "config-file") {
        expect(config.configPath).toBe(
          "/home/test/.config/opencode/opencode.json",
        );
        expect(config.serversKey).toBe("mcp");
        expect(config.serverName).toBe("GitHits");
        expect(config.serverConfig).toEqual({
          type: "local",
          command: ["npx", "-y", "githits@latest", "mcp", "start"],
          enabled: true,
        });
      }
    });
  });

  it("opencode uses the home config directory on win32", () => {
    const originalPlatform = process.platform;
    const originalAppdata = process.env.APPDATA;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    process.env.APPDATA = "C:\\Users\\test\\AppData\\Roaming";
    try {
      const fs = createWindowsFileSystemService();
      const agent = agentDefinitions.find((a) => a.id === "opencode")!;
      const config = agent.getSetupConfig(fs);
      expect(config.method).toBe("config-file");
      if (config.method === "config-file") {
        expect(config.configPath).toBe(
          win32.join("C:\\Users\\test", ".config", "opencode", "opencode.json"),
        );
      }
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalAppdata !== undefined) {
        process.env.APPDATA = originalAppdata;
      } else {
        delete process.env.APPDATA;
      }
    }
  });

  it("hermes-agent returns YAML config-file setup with mcp_servers key", () => {
    const originalHermesHome = process.env.HERMES_HOME;
    delete process.env.HERMES_HOME;
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "hermes-agent")!;
      const config = agent.getSetupConfig(fs);
      expect(config.method).toBe("config-file");
      if (config.method === "config-file") {
        expect(config.format).toBe("yaml");
        expect(config.configPath).toBe("/home/test/.hermes/config.yaml");
        expect(config.serversKey).toBe("mcp_servers");
        expect(config.serverName).toBe("GitHits");
        expect(config.serverConfig).toEqual({
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        });
      }
    } finally {
      if (originalHermesHome !== undefined) {
        process.env.HERMES_HOME = originalHermesHome;
      }
    }
  });

  it("hermes-agent respects HERMES_HOME for config path", () => {
    const originalHermesHome = process.env.HERMES_HOME;
    process.env.HERMES_HOME = "~/custom-hermes";
    try {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = agentDefinitions.find((a) => a.id === "hermes-agent")!;
      const config = agent.getSetupConfig(fs);
      expect(config.method).toBe("config-file");
      if (config.method === "config-file") {
        expect(config.configPath).toBe("/home/test/custom-hermes/config.yaml");
      }
    } finally {
      if (originalHermesHome !== undefined) {
        process.env.HERMES_HOME = originalHermesHome;
      } else {
        delete process.env.HERMES_HOME;
      }
    }
  });

  it("config-file agents use their verified local or remote MCP shape", () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
    });
    const configFileAgents = agentDefinitions.filter(
      (a) => a.setupMethod === "config-file",
    );
    for (const agent of configFileAgents) {
      const config = agent.getSetupConfig(fs);
      if (config.method === "config-file") {
        if (agent.id === "cursor") {
          expect(config.serverConfig).toEqual({
            url: "https://mcp.githits.com",
          });
        } else if (agent.id === "opencode" || agent.id === "kilo-code") {
          expect(config.serverConfig).toEqual({
            type: "local",
            command: ["npx", "-y", "githits@latest", "mcp", "start"],
            enabled: true,
          });
        } else if (agent.id === "zed") {
          expect(config.serverConfig).toEqual({
            source: "custom",
            command: {
              path: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          });
        } else if (
          ["vscode", "vscode-insiders", "github-copilot-cli"].includes(agent.id)
        ) {
          expect(config.serverConfig).toEqual({
            type: "stdio",
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          });
        } else if (agent.id === "hermes-agent") {
          expect(config.format).toBe("yaml");
          expect(config.serversKey).toBe("mcp_servers");
          expect(config.serverConfig).toEqual({
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          });
        } else {
          expect(config.serverConfig).toEqual({
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          });
        }
      }
    }
  });
});

describe("remote MCP native configuration", () => {
  const remoteDefinitions = getInitAgentDefinitions("remote");

  it("selects all 21 automatic agents for remote setup", () => {
    const expectedAgentIds = [
      "amazon-q-cli",
      "claude-code",
      "cline",
      "codex-cli",
      "cursor",
      "devin",
      "factory-droid",
      "gemini-cli",
      "github-copilot-cli",
      "google-antigravity",
      "hermes-agent",
      "junie",
      "kilo-code",
      "kiro",
      "opencode",
      "pi",
      "qwen-code",
      "vscode",
      "vscode-insiders",
      "windsurf",
      "zed",
    ];
    const automaticAgents = remoteDefinitions.filter(
      (agent) => agent.id !== "claude-desktop",
    );

    expect(automaticAgents.map((agent) => agent.id).sort()).toEqual(
      expectedAgentIds,
    );
    for (const agent of automaticAgents) {
      expect(agent.setupProfile).toBe("remote");
      expect(agent.mcpTransport).toBe("http");
    }
  });

  for (const testCase of REMOTE_NATIVE_CONFIG_CASES) {
    it(`${testCase.agentId} ${testCase.scope} uses its exact native entry`, () => {
      withRemoteNativeTestEnvironment(() => {
        const fs = createMockFileSystemService({
          getHomeDir: mock(() => "/home/test"),
          getCwd: mock(() => "/workspace/repo"),
          joinPath: mock((...segments: string[]) => segments.join("/")),
        });
        const remoteAgent = getAgentDefinition(
          remoteDefinitions,
          testCase.agentId,
        );
        expect(remoteAgent.setupProfile).toBe("remote");
        expect(remoteAgent.mcpTransport).toBe("http");
        const remoteSetup = getAgentSetupConfig(
          remoteAgent,
          fs,
          testCase.scope,
        );

        expectRemoteConfigCase(remoteSetup, testCase);

        if (testCase.compareLegacyLocation !== false) {
          const legacyAgent = getAgentDefinition(
            agentDefinitions,
            testCase.agentId,
          );
          const legacySetup = getAgentSetupConfig(
            legacyAgent,
            fs,
            testCase.scope,
          );
          expect(configFileLocations(remoteSetup)).toEqual(
            configFileLocations(legacySetup),
          );
        }
      });
    });
  }

  it("claude-code user replaces its direct entry with HTTP MCP and keeps plugins", () => {
    withRemoteNativeTestEnvironment(() => {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        getCwd: mock(() => "/workspace/repo"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = getAgentDefinition(remoteDefinitions, "claude-code");
      const setup = getAgentSetupConfig(agent, fs, "user");

      expect(setup?.method).toBe("cli");
      if (setup?.method !== "cli") {
        throw new Error("Expected Claude Code CLI setup");
      }
      expect(
        setup.commands.map(({ command, args }) => ({ command, args })),
      ).toEqual([
        {
          command: "claude",
          args: ["mcp", "remove", "githits", "--scope", "user"],
        },
        {
          command: "claude",
          args: [
            "mcp",
            "add",
            "--transport",
            "http",
            "--scope",
            "user",
            "githits",
            REMOTE_MCP_URL,
          ],
        },
      ]);
      expect(setup.check).toMatchObject({
        kind: "file",
        path: "/home/test/.claude.json",
      });
    });
  });

  it("gemini-cli user adds HTTP MCP after legacy cleanup", () => {
    withRemoteNativeTestEnvironment(() => {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        getCwd: mock(() => "/workspace/repo"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = getAgentDefinition(remoteDefinitions, "gemini-cli");
      const setup = getAgentSetupConfig(agent, fs, "user");

      expect(setup?.method).toBe("cli");
      if (setup?.method !== "cli") {
        throw new Error("Expected Gemini CLI setup");
      }
      expect(
        setup.commands.map(({ command, args }) => ({ command, args })),
      ).toEqual([
        {
          command: "gemini",
          args: ["extensions", "uninstall", "githits"],
        },
        {
          command: "gemini",
          args: ["mcp", "remove", "--scope", "user", "githits"],
        },
        {
          command: "gemini",
          args: [
            "mcp",
            "add",
            "--transport",
            "http",
            "--scope",
            "user",
            "githits",
            REMOTE_MCP_URL,
          ],
        },
      ]);
      expect(setup.check).toMatchObject({
        kind: "file",
        path: "/home/test/.gemini/settings.json",
      });
    });
  });

  const codexUserPathCases = [
    {
      name: "absent CODEX_HOME",
      value: undefined,
      configPath: "/home/test/.codex/config.toml",
    },
    {
      name: "empty CODEX_HOME",
      value: "",
      configPath: "/home/test/.codex/config.toml",
    },
    {
      name: "absolute CODEX_HOME",
      value: "/custom/codex-home",
      configPath: "/custom/codex-home/config.toml",
    },
    {
      name: "relative CODEX_HOME",
      value: "codex-home",
      configPath: "/workspace/repo/codex-home/config.toml",
    },
  ] as const;

  for (const testCase of codexUserPathCases) {
    it(`codex-cli user honors ${testCase.name}`, () => {
      withRemoteNativeTestEnvironment(() => {
        withEnvironmentOverrides({ CODEX_HOME: testCase.value }, () => {
          const fs = createMockFileSystemService({
            getHomeDir: mock(() => "/home/test"),
            getCwd: mock(() => "/workspace/repo"),
            joinPath: mock((...segments: string[]) => segments.join("/")),
          });
          const agent = getAgentDefinition(remoteDefinitions, "codex-cli");
          const setup = getAgentSetupConfig(agent, fs, "user");

          expectRemoteConfigCase(setup, {
            agentId: "codex-cli",
            scope: "user",
            configPath: testCase.configPath,
            format: "toml",
            serversKey: "mcp_servers",
            serverName: "githits",
            serverConfig: { url: REMOTE_MCP_URL },
          });
        });
      });
    });
  }

  it("amazon-q-cli user retains native uninstall by server name", () => {
    withRemoteNativeTestEnvironment(() => {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        getCwd: mock(() => "/workspace/repo"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = getAgentDefinition(remoteDefinitions, "amazon-q-cli");
      const uninstall = agent.getUninstallConfig?.(fs);

      expect(uninstall?.method).toBe("cli");
      if (uninstall?.method !== "cli") {
        throw new Error("Expected Amazon Q CLI uninstall");
      }
      expect(
        uninstall.commands.map(({ command, args }) => ({ command, args })),
      ).toEqual([
        { command: "q", args: ["mcp", "remove", "--name", "githits"] },
      ]);
    });
  });

  for (const agentId of ["windsurf", "cline", "hermes-agent", "amazon-q-cli"]) {
    it(`${agentId} keeps project setup unsupported`, () => {
      withRemoteNativeTestEnvironment(() => {
        const fs = createMockFileSystemService({
          getHomeDir: mock(() => "/home/test"),
          getCwd: mock(() => "/workspace/repo"),
          joinPath: mock((...segments: string[]) => segments.join("/")),
        });
        const remoteAgent = getAgentDefinition(remoteDefinitions, agentId);
        const legacyAgent = getAgentDefinition(agentDefinitions, agentId);

        expect(remoteAgent.projectSetup?.supported).toBe(false);
        expect(getAgentSetupConfig(remoteAgent, fs, "project")).toBeNull();
        expect(getAgentSetupConfig(legacyAgent, fs, "project")).toBeNull();
      });
    });
  }

  it("claude-desktop uses the directory URL and has no project setup", () => {
    withRemoteNativeTestEnvironment(() => {
      const fs = createMockFileSystemService({
        getHomeDir: mock(() => "/home/test"),
        getCwd: mock(() => "/workspace/repo"),
        joinPath: mock((...segments: string[]) => segments.join("/")),
      });
      const agent = getAgentDefinition(remoteDefinitions, "claude-desktop");

      expect(agent.directoryUrl).toBe("https://claude.ai/directory/githits");
      expect(agent.projectSetup?.supported).toBe(false);
      expect(getAgentSetupConfig(agent, fs, "project")).toBeNull();
    });
  });
});

describe("Gemini user settings home override", () => {
  const profiles = [
    {
      name: "local",
      mode: "local",
      userEntry: {
        command: "npx",
        args: ["-y", "githits@latest", "mcp", "start"],
      },
    },
    {
      name: "remote",
      mode: "remote",
      userEntry: { type: "http", url: REMOTE_MCP_URL },
    },
  ] as const;

  const posixCases = [
    {
      name: "unset override falls back to the home directory",
      envValue: undefined,
      homeDir: "/home/test",
      cwd: "/workspace/repo",
      expectedUserPath: "/home/test/.gemini/settings.json",
    },
    {
      name: "empty override falls back to the home directory",
      envValue: "",
      homeDir: "/home/test",
      cwd: "/workspace/repo",
      expectedUserPath: "/home/test/.gemini/settings.json",
    },
    {
      name: "default home fallback uses the filesystem home directory",
      envValue: undefined,
      homeDir: "/home/default-user",
      cwd: "/workspace/repo",
      expectedUserPath: "/home/default-user/.gemini/settings.json",
    },
    {
      name: "absolute override uses its configured directory",
      envValue: "/custom/gemini-home",
      homeDir: "/home/test",
      cwd: "/workspace/repo",
      expectedUserPath: "/custom/gemini-home/.gemini/settings.json",
    },
    {
      name: "relative override resolves from the working directory",
      envValue: "gemini-home",
      homeDir: "/home/test",
      cwd: "/workspace/repo",
      expectedUserPath: "/workspace/repo/gemini-home/.gemini/settings.json",
    },
  ] as const;

  for (const profile of profiles) {
    for (const testCase of posixCases) {
      it(`${profile.name} profile: ${testCase.name}`, () => {
        withRemoteNativeTestEnvironment(() => {
          if (testCase.envValue === undefined) {
            delete process.env.GEMINI_CLI_HOME;
          } else {
            process.env.GEMINI_CLI_HOME = testCase.envValue;
          }

          const fs = createMockFileSystemService({
            getHomeDir: mock(() => testCase.homeDir),
            getCwd: mock(() => testCase.cwd),
            joinPath: mock((...segments: string[]) => posix.join(...segments)),
          });
          const agent = getAgentDefinition(
            getInitAgentDefinitions(profile.mode),
            "gemini-cli",
          );
          const userSetup = getAgentSetupConfig(agent, fs, "user");

          expect(userSetup?.method).toBe("cli");
          if (userSetup?.method !== "cli" || userSetup.check?.kind !== "file") {
            throw new Error("Expected Gemini user file probe");
          }
          expect(userSetup.check.path).toBe(testCase.expectedUserPath);
          expect(
            userSetup.check.evaluateContent(
              JSON.stringify({ mcpServers: { githits: profile.userEntry } }),
            ),
          ).toBe("configured");

          const projectSetup = getAgentSetupConfig(agent, fs, "project");
          expect(projectSetup?.method).toBe("config-file");
          if (projectSetup?.method !== "config-file") {
            throw new Error("Expected Gemini project config-file setup");
          }
          expect(projectSetup.configPath).toBe(
            posix.join(testCase.cwd, ".gemini", "settings.json"),
          );
        });
      });
    }
  }

  it("local and remote profiles use win32 resolution for relative overrides", async () => {
    const previousGeminiHome = process.env.GEMINI_CLI_HOME;
    process.env.GEMINI_CLI_HOME = "gemini-home";

    try {
      await withTestPlatform("win32", () => {
        const cwd = "C:\\workspace\\repo";
        const fs = createWindowsFileSystemService({
          getHomeDir: mock(() => "C:\\Users\\test"),
          getCwd: mock(() => cwd),
        });

        for (const profile of profiles) {
          const agent = getAgentDefinition(
            getInitAgentDefinitions(profile.mode),
            "gemini-cli",
          );
          const userSetup = getAgentSetupConfig(agent, fs, "user");

          expect(userSetup?.method).toBe("cli");
          if (userSetup?.method !== "cli" || userSetup.check?.kind !== "file") {
            throw new Error("Expected Gemini user file probe");
          }
          expect(userSetup.check.path).toBe(
            win32.join(cwd, "gemini-home", ".gemini", "settings.json"),
          );
          expect(
            userSetup.check.evaluateContent(
              JSON.stringify({ mcpServers: { githits: profile.userEntry } }),
            ),
          ).toBe("configured");

          const projectSetup = getAgentSetupConfig(agent, fs, "project");
          expect(projectSetup?.method).toBe("config-file");
          if (projectSetup?.method !== "config-file") {
            throw new Error("Expected Gemini project config-file setup");
          }
          expect(projectSetup.configPath).toBe(
            win32.join(cwd, ".gemini", "settings.json"),
          );
        }
      });
    } finally {
      if (previousGeminiHome === undefined) {
        delete process.env.GEMINI_CLI_HOME;
      } else {
        process.env.GEMINI_CLI_HOME = previousGeminiHome;
      }
    }
  });
});

describe("detectAgents", () => {
  it("returns ids of agents whose directories exist", async () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
      isDirectory: mock(async (path: string) => {
        return path === "/home/test/.claude" || path === "/home/test/.cursor";
      }),
    });
    const detected = await detectAgents(agentDefinitions, fs);
    expect(detected).toContain("cursor");
    expect(detected).not.toContain("windsurf");
    expect(detected).not.toContain("claude-desktop");
    expect(detected).not.toContain("codex-cli");
  });

  it("returns empty array when no agents detected", async () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
      isDirectory: mock(() => Promise.resolve(false)),
    });
    const detected = await detectAgents(agentDefinitions, fs);
    expect(detected).toEqual([]);
  });

  it("returns ids of all directory-detectable agents when all dirs exist", async () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/test"),
      joinPath: mock((...segments: string[]) => segments.join("/")),
      isDirectory: mock(() => Promise.resolve(true)),
      exists: mock(async () => true),
    });
    const detected = await detectAgents(agentDefinitions, fs);
    // detectAgents (deprecated) checks path and hybrid agents
    expect(detected).toHaveLength(17);
    expect(detected).not.toContain("claude-code");
    expect(detected).not.toContain("codex-cli");
    expect(detected).not.toContain("pi");
    expect(detected).not.toContain("gemini-cli");
    expect(detected).toContain("opencode");
    expect(detected).toContain("hermes-agent");
  });
});

describe("scanAgents", () => {
  function createPathOnlyAgent(id: string): AgentDefinition {
    return {
      id,
      name: id,
      detectionMethod: "path",
      setupMethod: "config-file",
      detectPaths: () => [`/agents/${id}`],
      getSetupConfig: () => ({
        method: "config-file",
        configPath: `/agents/${id}/mcp.json`,
        serversKey: "mcpServers",
        serverName: "GitHits",
        serverConfig: {},
      }),
    };
  }

  /** Helper to create fs + exec mocks for scan tests */
  function createScanMocks(opts: {
    detectedDirs?: string[];
    configFiles?: Record<string, string>;
    existingFiles?: string[];
    execResults?: Record<string, ExecResult | Error>;
    pathPlatform?: "posix" | "win32";
  }) {
    const isWin32 = opts.pathPlatform === "win32";
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => (isWin32 ? "C:\\Users\\test" : "/home/test")),
      joinPath: mock((...segments: string[]) =>
        isWin32 ? win32.join(...segments) : segments.join("/"),
      ),
      isDirectory: mock(async (path: string) =>
        (opts.detectedDirs ?? []).includes(path),
      ),
      readFile: mock(async (path: string) => {
        if (opts.configFiles && path in opts.configFiles) {
          return opts.configFiles[path]!;
        }
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      }),
      exists: mock(async (path: string) =>
        (opts.existingFiles ?? []).includes(path),
      ),
    });
    const execService = createMockExecService({
      exec: mock(async (cmd: string, args: string[], _options?: unknown) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (opts.execResults && key in opts.execResults) {
          const val = opts.execResults[key]!;
          if (val instanceof Error) throw val;
          return val;
        }
        if (key === "codex --version") {
          return { exitCode: 0, stdout: "codex 1.0.0\n", stderr: "" };
        }
        return { exitCode: 1, stdout: "", stderr: "" };
      }),
    });
    return { fs, execService };
  }

  describe("Claude Code with an enabled GitHits plugin", () => {
    const pluginList = (enabled: boolean): ExecResult => ({
      exitCode: 0,
      stdout: JSON.stringify([
        {
          id: "githits@claude-plugins-official",
          scope: "user",
          enabled,
          mcpServers: {
            githits: { type: "http", url: "https://mcp.githits.com" },
          },
        },
      ]),
      stderr: "",
    });
    const claudeMocks = (enabled: boolean) =>
      createScanMocks({
        execResults: {
          [`${lookupCommandFor()} claude`]: {
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          },
          "claude plugin list --json": pluginList(enabled),
        },
      });
    const pluginProbes = (exec: { exec: unknown }): number =>
      (exec.exec as ReturnType<typeof mock>).mock.calls.filter(
        ([, args]) => (args as string[]).join(" ") === "plugin list --json",
      ).length;

    for (const mode of ["preserve", "remote"] as const) {
      it(`reuses the plugin MCP server in ${mode} mode`, async () => {
        const { fs, execService } = claudeMocks(true);
        const result = await scanAgents(
          [getAgentDefinition(getInitAgentDefinitions(mode), "claude-code")],
          fs,
          execService,
          { scope: "user" },
        );
        expect(result.needsSetup).toHaveLength(0);
        expect(result.alreadyConfigured[0]).toMatchObject({
          id: "claude-code",
          mcpPlugin: "githits@claude-plugins-official",
          setupProfile: "remote",
          mcpTransport: "http",
          resolvedSetupCheckStatus: "configured",
        });
        expect(result.alreadyConfigured[0]?.remoteInstructions?.[0]).toContain(
          "/mcp",
        );
      });
    }

    it("sets up the direct entry when the plugin is disabled", async () => {
      const { fs, execService } = claudeMocks(false);
      const result = await scanAgents(
        [getAgentDefinition(getInitAgentDefinitions("remote"), "claude-code")],
        fs,
        execService,
        { scope: "user" },
      );
      expect(result.alreadyConfigured).toHaveLength(0);
      expect(result.needsSetup[0]).toMatchObject({ id: "claude-code" });
      expect(result.needsSetup[0]?.mcpPlugin).toBeUndefined();
    });

    it("keeps explicit --local setup direct without probing plugins", async () => {
      const { fs, execService } = claudeMocks(true);
      const result = await scanAgents(
        [getAgentDefinition(getInitAgentDefinitions("local"), "claude-code")],
        fs,
        execService,
        { scope: "user" },
      );
      expect(result.needsSetup[0]).toMatchObject({ id: "claude-code" });
      expect(pluginProbes(execService)).toBe(0);
    });

    it("does not consult plugins for project scope or uninstall scans", async () => {
      const project = claudeMocks(true);
      await scanAgents(
        [getAgentDefinition(getInitAgentDefinitions("remote"), "claude-code")],
        project.fs,
        project.execService,
        { scope: "project" },
      );
      expect(pluginProbes(project.execService)).toBe(0);

      const raw = claudeMocks(true);
      const result = await scanAgents(
        [getAgentDefinition(agentDefinitions, "claude-code")],
        raw.fs,
        raw.execService,
      );
      expect(pluginProbes(raw.execService)).toBe(0);
      expect(result.alreadyConfigured).toHaveLength(0);
    });
  });

  for (const scope of ["user", "project"] as const) {
    it(`preserves exact hosted values with differently cased keys for every ${scope} file route`, async () => {
      for (const remote of getInitAgentDefinitions("remote")) {
        const files: Record<string, string> = {};
        const { fs, execService } = createScanMocks({ configFiles: files });
        const [file] = getConfigFileSteps(
          getAgentSetupConfig(remote, fs, scope),
        );
        if (!file || remote.directoryUrl) continue;
        fs.isDirectory = mock(async () => true);
        execService.exec = mock(async (_command: string, args: string[]) =>
          args[1] === "get"
            ? {
                exitCode: 1,
                stdout: "",
                stderr: "Error: No MCP server named 'githits' found.",
              }
            : { exitCode: 0, stdout: "ok", stderr: "" },
        );
        const alias = file.serverName === "GitHits" ? "githits" : "GitHits";
        files[file.configPath] =
          file.format === "toml"
            ? `[${file.serversKey}.${alias}]\nurl = "${REMOTE_MCP_URL}"\n`
            : JSON.stringify({
                [file.serversKey]: { [alias]: file.serverConfig },
              });
        const result = await scanAgents(
          [getAgentDefinition(getInitAgentDefinitions("preserve"), remote.id)],
          fs,
          execService,
          { scope },
        );
        expect(result.needsSetup[0]).toMatchObject({
          id: remote.id,
          setupProfile: remote.id === "cursor" ? "local" : "remote",
          mcpTransport: "http",
          resolvedSetupCheckStatus: "non_canonical",
        });
      }
    });
  }

  it("detects duplicate Codex user keys even when the exact lookup succeeds", async () => {
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCommandFor()} codex`]: {
          exitCode: 0,
          stdout: "codex",
          stderr: "",
        },
        "codex mcp get githits --json": {
          exitCode: 0,
          stdout: '{"name":"githits","transport":{"type":"stdio"}}',
          stderr: "",
        },
      },
    });
    fs.readFile = mock(
      async () =>
        '[mcp_servers.githits]\ncommand="npx"\n[mcp_servers.GitHits]\nurl="https://mcp.githits.com"\n',
    );
    const result = await scanAgents(
      [getAgentDefinition(getInitAgentDefinitions("preserve"), "codex-cli")],
      fs,
      execService,
    );
    expect(result.needsSetup[0]).toMatchObject({
      resolvedFileError: { kind: "duplicates", keys: ["GitHits", "githits"] },
      resolvedSetupCheckStatus: "probe_failed",
    });
  });

  it("keeps Codex command failure and clean absence independent of unrelated file errors", async () => {
    for (const missing of [true, false]) {
      const { fs, execService } = createScanMocks({
        execResults: {
          [`${lookupCommandFor()} codex`]: {
            exitCode: 0,
            stdout: "codex",
            stderr: "",
          },
          "codex mcp get githits --json": {
            exitCode: 1,
            stdout: "",
            stderr: missing
              ? "Error: No MCP server named 'githits' found."
              : "failed",
          },
        },
      });
      fs.danglingLink = mock(async (link: string) => ({
        link,
        target: "missing",
      }));
      const result = await scanAgents(
        [getAgentDefinition(getInitAgentDefinitions("preserve"), "codex-cli")],
        fs,
        execService,
      );
      const agent = result.needsSetup[0]!;
      expect(agent.resolvedFileError).toBeUndefined();
      expect(agent.resolvedSetupCheckStatus).toBe(
        missing ? "not_configured" : "probe_failed",
      );
      expect(fs.readFile).toHaveBeenCalledTimes(missing ? 1 : 0);
    }
  });

  it("does not infer hosted Q from extra defaults, duplicates or disabled entries", async () => {
    const exact = { type: "http", url: REMOTE_MCP_URL };
    for (const [entries, expected] of [
      [
        {
          GitHits: {
            ...exact,
            command: "",
            args: [],
            headers: {},
            oauthScopes: [],
            timeout: 60000,
          },
        },
        "non_canonical",
      ],
      [{ GitHits: exact, GITHITS: exact }, "probe_failed"],
      [{ GitHits: { ...exact, disabled: true } }, "disabled"],
      [{ GitHits: { ...exact, url: 42 } }, "probe_failed"],
    ] as const) {
      const { fs, execService } = createScanMocks({
        execResults: {
          [`${lookupCommandFor()} q`]: { exitCode: 0, stdout: "q", stderr: "" },
        },
      });
      fs.readFile = mock(async () => JSON.stringify({ mcpServers: entries }));
      const result = await scanAgents(
        [
          getAgentDefinition(
            getInitAgentDefinitions("preserve"),
            "amazon-q-cli",
          ),
        ],
        fs,
        execService,
      );
      expect(result.needsSetup[0]).toMatchObject({
        setupProfile: "local",
        resolvedSetupCheckStatus: expected,
      });
    }
  });

  it("scans agents in parallel and reports progress", async () => {
    let activeChecks = 0;
    let maxActiveChecks = 0;
    const fs = createMockFileSystemService({
      isDirectory: mock(async () => {
        activeChecks += 1;
        maxActiveChecks = Math.max(maxActiveChecks, activeChecks);
        await new Promise((resolve) => setTimeout(resolve, 10));
        activeChecks -= 1;
        return false;
      }),
    });
    const execService = createMockExecService();
    const progress: number[] = [];

    const result = await scanAgents(
      [createPathOnlyAgent("one"), createPathOnlyAgent("two")],
      fs,
      execService,
      {
        onProgress: ({ completed }) => progress.push(completed),
      },
    );

    expect(result.notDetected.map((agent) => agent.id)).toEqual(["one", "two"]);
    expect(maxActiveChecks).toBe(2);
    expect(progress).toEqual([1, 2]);
  });

  it("categorizes config-file agent as alreadyConfigured when config has GitHits", async () => {
    const { fs, execService } = createScanMocks({
      detectedDirs: ["/home/test/.cursor"],
      configFiles: {
        "/home/test/.claude.json": JSON.stringify({
          mcpServers: {
            githits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        }),
        "/home/test/.cursor/mcp.json": JSON.stringify({
          mcpServers: {
            GitHits: {
              url: "https://mcp.githits.com",
            },
          },
        }),
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.alreadyConfigured.some((a) => a.id === "cursor")).toBe(true);
    expect(result.needsSetup.some((a) => a.id === "cursor")).toBe(false);
  });

  it("categorizes legacy local Cursor stdio config as needsSetup", async () => {
    const { fs, execService } = createScanMocks({
      detectedDirs: ["/home/test/.cursor"],
      configFiles: {
        "/home/test/.cursor/mcp.json": JSON.stringify({
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        }),
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.needsSetup.some((a) => a.id === "cursor")).toBe(true);
    expect(result.alreadyConfigured.some((a) => a.id === "cursor")).toBe(false);
  });

  it("categorizes config-file agent as needsSetup when config file is missing", async () => {
    const { fs, execService } = createScanMocks({
      detectedDirs: ["/home/test/.cursor"],
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.needsSetup.some((a) => a.id === "cursor")).toBe(true);
    expect(result.alreadyConfigured.some((a) => a.id === "cursor")).toBe(false);
  });

  it("categorizes Claude Code as alreadyConfigured for the stdio CLI entry", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCmd} claude`]: {
          exitCode: 0,
          stdout: "/usr/bin/claude\n",
          stderr: "",
        },
      },
      configFiles: {
        "/home/test/.claude.json": JSON.stringify({
          mcpServers: {
            githits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        }),
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.alreadyConfigured.some((a) => a.id === "claude-code")).toBe(
      true,
    );
    expect(result.needsSetup.some((a) => a.id === "claude-code")).toBe(false);
  });

  it("categorizes the remote Claude plugin as needing stdio CLI setup", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCmd} claude`]: {
          exitCode: 0,
          stdout: "/usr/bin/claude\n",
          stderr: "",
        },
      },
      configFiles: {
        "/home/test/.claude.json": JSON.stringify({
          mcpServers: {
            githits: { url: "https://mcp.githits.com" },
          },
        }),
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.needsSetup.some((a) => a.id === "claude-code")).toBe(true);
    expect(result.alreadyConfigured.some((a) => a.id === "claude-code")).toBe(
      false,
    );
    expect(
      result.needsSetup.find((a) => a.id === "claude-code")
        ?.resolvedSetupCheckStatus,
    ).toBe("non_canonical");
  });

  it("classifies a missing Claude user config as not configured", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCmd} claude`]: {
          exitCode: 0,
          stdout: "/usr/bin/claude\n",
          stderr: "",
        },
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(
      result.needsSetup.find((a) => a.id === "claude-code")
        ?.resolvedSetupCheckStatus,
    ).toBe("not_configured");
  });

  it("does not categorize Claude Code as configured for a non-stdio MCP row", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      configFiles: {
        "/home/test/.claude.json": JSON.stringify({
          mcpServers: { githits: { url: "https://mcp.githits.com" } },
        }),
      },
      execResults: {
        [`${lookupCmd} claude`]: {
          exitCode: 0,
          stdout: "/usr/bin/claude\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.needsSetup.some((a) => a.id === "claude-code")).toBe(true);
    expect(result.alreadyConfigured.some((a) => a.id === "claude-code")).toBe(
      false,
    );
  });

  it("does not categorize Claude Code as configured for incidental githits output", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      configFiles: {
        "/home/test/.claude.json": JSON.stringify({
          note: "No githits MCP server installed",
        }),
      },
      execResults: {
        [`${lookupCmd} claude`]: {
          exitCode: 0,
          stdout: "/usr/bin/claude\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.needsSetup.some((a) => a.id === "claude-code")).toBe(true);
    expect(result.alreadyConfigured.some((a) => a.id === "claude-code")).toBe(
      false,
    );
  });

  it("categorizes Gemini CLI from native config independently of connection health", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      configFiles: {
        "/home/test/.gemini/settings.json": JSON.stringify({
          mcpServers: {
            githits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        }),
      },
      execResults: {
        [`${lookupCmd} gemini`]: {
          exitCode: 0,
          stdout: "/usr/bin/gemini\n",
          stderr: "",
        },
        "gemini mcp list": {
          exitCode: 0,
          stdout:
            "✓ githits: npx -y githits@latest mcp start (stdio) - Connected\n",
          stderr: "",
        },
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.alreadyConfigured.some((a) => a.id === "gemini-cli")).toBe(
      true,
    );
    expect(result.needsSetup.some((a) => a.id === "gemini-cli")).toBe(false);
  });

  it("categorizes CLI agent as needsSetup when check command does not match", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      configFiles: {
        "/home/test/.claude.json": JSON.stringify({
          mcpServers: { githits: { url: "https://mcp.githits.com" } },
        }),
      },
      detectedDirs: [],
      execResults: {
        [`${lookupCmd} claude`]: {
          exitCode: 0,
          stdout: "/usr/bin/claude\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.needsSetup.some((a) => a.id === "claude-code")).toBe(true);
    expect(result.alreadyConfigured.some((a) => a.id === "claude-code")).toBe(
      false,
    );
  });

  it("detects agent via detectBinary when directory does not exist", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      execResults: {
        [`${lookupCmd} opencode`]: {
          exitCode: 0,
          stdout: "/usr/bin/opencode\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.needsSetup.some((a) => a.id === "opencode")).toBe(true);
    expect(result.notDetected.some((a) => a.id === "opencode")).toBe(false);
  });

  it("detects Hermes Agent via hermes-agent binary when directory does not exist", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      execResults: {
        [`${lookupCmd} hermes-agent`]: {
          exitCode: 0,
          stdout: "/usr/bin/hermes-agent\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.needsSetup.some((a) => a.id === "hermes-agent")).toBe(true);
    expect(result.notDetected.some((a) => a.id === "hermes-agent")).toBe(false);
  });

  it.each([
    ["hermes", "hermes-agent"],
    ["kiro-cli", "kiro"],
  ])("detects the %s CLI before first launch", async (binary, id) => {
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      execResults: {
        [`${lookupCommandFor()} ${binary}`]: {
          exitCode: 0,
          stdout: binary,
          stderr: "",
        },
        "hermes --version": {
          exitCode: 0,
          stdout: "Hermes Agent v1.0.0 (2026-01-01)",
          stderr: "",
        },
      },
    });
    const scan = await scanAgents(agentDefinitions, fs, execService);
    expect(scan.needsSetup.some((agent) => agent.id === id)).toBe(true);
  });

  it("ignores a Copilot folder created only for VS Code instructions", async () => {
    const { fs, execService } = createScanMocks({
      detectedDirs: ["/home/test/.copilot"],
      existingFiles: [
        "/home/test/.copilot/instructions/githits.instructions.md",
      ],
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(
      result.notDetected.some((agent) => agent.id === "github-copilot-cli"),
    ).toBe(true);
  });

  it("does not detect Hermes Agent from generic hermes binary alone", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      execResults: {
        [`${lookupCmd} hermes`]: {
          exitCode: 0,
          stdout: "/usr/bin/hermes\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.notDetected.some((a) => a.id === "hermes-agent")).toBe(true);
    expect(result.needsSetup.some((a) => a.id === "hermes-agent")).toBe(false);
  });

  it("detects codex via detectBinary when directory does not exist", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      execResults: {
        [`${lookupCmd} codex`]: {
          exitCode: 0,
          stdout: "/usr/bin/codex\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.needsSetup.some((a) => a.id === "codex-cli")).toBe(true);
    expect(result.notDetected.some((a) => a.id === "codex-cli")).toBe(false);
  });

  it("passes timeout option to binary lookup probes", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({ detectedDirs: [] });

    await scanAgents(agentDefinitions, fs, execService);

    expect(execService.exec).toHaveBeenCalledWith(lookupCmd, ["codex"], {
      timeoutMs: 2_000,
    });
  });

  it("detects pi via detectBinary and requires adapter plus Pi-owned config", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      execResults: {
        [`${lookupCmd} pi`]: {
          exitCode: 0,
          stdout: "/usr/bin/pi\n",
          stderr: "",
        },
        "pi list": {
          exitCode: 0,
          stdout: "npm:pi-mcp-adapter\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.needsSetup.some((a) => a.id === "pi")).toBe(true);
    expect(result.notDetected.some((a) => a.id === "pi")).toBe(false);
  });

  it("categorizes Codex CLI as alreadyConfigured when githits is a listed server row", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      execResults: {
        [`${lookupCmd} codex`]: {
          exitCode: 0,
          stdout: "/usr/bin/codex\n",
          stderr: "",
        },
        "codex mcp get githits --json": {
          exitCode: 0,
          stdout:
            '{"name":"githits","enabled":true,"transport":{"type":"stdio","command":"custom","args":[]}}',
          stderr: "",
        },
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.alreadyConfigured.some((a) => a.id === "codex-cli")).toBe(
      true,
    );
    expect(result.needsSetup.some((a) => a.id === "codex-cli")).toBe(false);
  });

  it("keeps Codex CLI installable when config check times out", async () => {
    const lookupCmd = lookupCommandFor();
    const timeout = new Error("timed out");
    timeout.name = "ExecTimeoutError";
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      execResults: {
        [`${lookupCmd} codex`]: {
          exitCode: 0,
          stdout: "/usr/bin/codex\n",
          stderr: "",
        },
        "codex mcp get githits --json": timeout,
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);

    expect(result.needsSetup.some((a) => a.id === "codex-cli")).toBe(true);
    expect(result.alreadyConfigured.some((a) => a.id === "codex-cli")).toBe(
      false,
    );
  });

  it("preserves an enabled customized Codex entry", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCmd} codex`]: {
          exitCode: 0,
          stdout: "/usr/bin/codex\n",
          stderr: "",
        },
        "codex mcp get githits --json": {
          exitCode: 0,
          stdout: JSON.stringify({
            name: "githits",
            enabled: true,
            transport: { type: "stdio", command: "custom", args: ["--pinned"] },
            future_field: { accepted: true },
          }),
          stderr: "",
        },
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.alreadyConfigured.some((a) => a.id === "codex-cli")).toBe(
      true,
    );
  });

  it("preserves Codex entries from versions without an enabled field", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCmd} codex`]: {
          exitCode: 0,
          stdout: "/usr/bin/codex\n",
          stderr: "",
        },
        "codex mcp get githits --json": {
          exitCode: 0,
          stdout: JSON.stringify({
            name: "githits",
            transport: {
              type: "stdio",
              command: "custom",
              args: ["--pinned"],
            },
          }),
          stderr: "",
        },
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.alreadyConfigured.some((a) => a.id === "codex-cli")).toBe(
      true,
    );
    expect(result.needsSetup.some((a) => a.id === "codex-cli")).toBe(false);
  });

  it("rejects a non-boolean Codex enabled field", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCmd} codex`]: {
          exitCode: 0,
          stdout: "/usr/bin/codex\n",
          stderr: "",
        },
        "codex mcp get githits --json": {
          exitCode: 0,
          stdout: JSON.stringify({ name: "githits", enabled: "yes" }),
          stderr: "",
        },
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(
      result.needsSetup.find((a) => a.id === "codex-cli")
        ?.resolvedSetupCheckStatus,
    ).toBe("probe_failed");
  });

  it("carries a disabled Codex entry as an installable but distinct state", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCmd} codex`]: {
          exitCode: 0,
          stdout: "/usr/bin/codex\n",
          stderr: "",
        },
        "codex mcp get githits --json": {
          exitCode: 0,
          stdout: JSON.stringify({
            name: "githits",
            enabled: false,
            disabled_reason: "disabled in config",
          }),
          stderr: "",
        },
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(
      result.needsSetup.find((a) => a.id === "codex-cli")
        ?.resolvedSetupCheckStatus,
    ).toBe("disabled");
    expect(execService.exec).toHaveBeenCalledWith(
      "codex",
      ["mcp", "get", "githits", "--json"],
      {
        timeoutMs: 10_000,
        cwd: "/tmp/githits-init-probe-test",
      },
    );
  });

  it("treats malformed Codex get JSON as a probe failure", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCmd} codex`]: {
          exitCode: 0,
          stdout: "/usr/bin/codex\n",
          stderr: "",
        },
        "codex mcp get githits --json": {
          exitCode: 0,
          stdout: "not-json",
          stderr: "",
        },
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(
      result.needsSetup.find((a) => a.id === "codex-cli")
        ?.resolvedSetupCheckStatus,
    ).toBe("probe_failed");
  });

  it("recognizes Codex's missing-server diagnostic among extra output", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCmd} codex`]: {
          exitCode: 0,
          stdout: "/usr/bin/codex\n",
          stderr: "",
        },
        "codex mcp get githits --json": {
          exitCode: 1,
          stdout: "Update available\n",
          stderr:
            "Warning: using existing config\nError: No MCP server named 'githits' found. Run `codex mcp add` to add one.\n",
        },
      },
    });

    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(
      result.needsSetup.find((a) => a.id === "codex-cli")
        ?.resolvedSetupCheckStatus,
    ).toBe("not_configured");
  });

  it("does not categorize Codex CLI as configured for incidental githits text", async () => {
    const lookupCmd = lookupCommandFor();
    const outputs = ["try githits docs\n", "not-githits\n"];

    for (const output of outputs) {
      const { fs, execService } = createScanMocks({
        detectedDirs: [],
        execResults: {
          [`${lookupCmd} codex`]: {
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          },
          "codex mcp get githits --json": {
            exitCode: 0,
            stdout: output,
            stderr: "",
          },
        },
      });

      const result = await scanAgents(agentDefinitions, fs, execService);
      expect(result.needsSetup.some((a) => a.id === "codex-cli")).toBe(true);
      expect(result.alreadyConfigured.some((a) => a.id === "codex-cli")).toBe(
        false,
      );
    }
  });

  it("detects pi from npm global bin when not on PATH", async () => {
    await withTestPlatform("linux", async () => {
      const lookupCmd = lookupCommandFor();
      const { fs, execService } = createScanMocks({
        detectedDirs: [],
        existingFiles: ["/npm-global/bin/pi"],
        execResults: {
          [`${lookupCmd} pi`]: { exitCode: 1, stdout: "", stderr: "" },
          "npm prefix -g": {
            exitCode: 0,
            stdout: "/npm-global\n",
            stderr: "",
          },
        },
      });
      const result = await scanAgents(
        getInitAgentDefinitions("local"),
        fs,
        execService,
      );
      const piAgent = result.needsSetup.find((a) => a.id === "pi");
      expect(piAgent).toBeDefined();
      const config = piAgent?.resolvedSetupConfig;
      expect(config?.method).toBe("composite");
      if (config?.method === "composite") {
        const installStep = config.steps[0]!;
        expect(installStep.method).toBe("cli");
        if (installStep.method === "cli") {
          expect(installStep.commands[0]!.command).toBe("/npm-global/bin/pi");
          expect(installStep.check?.kind).toBe("command");
          if (installStep.check?.kind === "command") {
            expect(installStep.check.command).toBe("/npm-global/bin/pi");
          }
        }
      }
    });
  });

  it("passes timeout option to Pi global bin probes", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      execResults: {
        [`${lookupCmd} pi`]: { exitCode: 1, stdout: "", stderr: "" },
      },
    });

    await scanAgents(agentDefinitions, fs, execService);

    expect(execService.exec).toHaveBeenCalledWith("npm", ["prefix", "-g"], {
      timeoutMs: 3_000,
    });
  });

  it("detects pi from pnpm global bin when npm candidate is missing", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      existingFiles: ["/pnpm-global/bin/pi"],
      execResults: {
        [`${lookupCmd} pi`]: { exitCode: 1, stdout: "", stderr: "" },
        "npm prefix -g": {
          exitCode: 0,
          stdout: "/npm-global\n",
          stderr: "",
        },
        "pnpm bin -g": {
          exitCode: 0,
          stdout: "/pnpm-global/bin\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(
      getInitAgentDefinitions("local"),
      fs,
      execService,
    );
    const piAgent = result.needsSetup.find((a) => a.id === "pi");
    expect(piAgent).toBeDefined();
    const config = piAgent?.resolvedSetupConfig;
    if (config?.method !== "composite") {
      throw new Error("expected pi composite setup");
    }
    const installStep = config.steps[0]!;
    if (installStep.method !== "cli") {
      throw new Error("expected pi cli setup step");
    }
    expect(installStep.commands[0]!.command).toBe("/pnpm-global/bin/pi");
  });

  it("detects pi from bun global bin when earlier candidates are missing", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      existingFiles: ["/bun-global/bin/pi"],
      execResults: {
        [`${lookupCmd} pi`]: { exitCode: 1, stdout: "", stderr: "" },
        "npm prefix -g": {
          exitCode: 0,
          stdout: "/npm-global\n",
          stderr: "",
        },
        "pnpm bin -g": {
          exitCode: 0,
          stdout: "/pnpm-global/bin\n",
          stderr: "",
        },
        "bun pm bin -g": {
          exitCode: 0,
          stdout: "/bun-global/bin\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(
      getInitAgentDefinitions("local"),
      fs,
      execService,
    );
    const piAgent = result.needsSetup.find((a) => a.id === "pi");
    expect(piAgent).toBeDefined();
    const config = piAgent?.resolvedSetupConfig;
    if (config?.method !== "composite") {
      throw new Error("expected pi composite setup");
    }
    const installStep = config.steps[0]!;
    if (installStep.method !== "cli") {
      throw new Error("expected pi cli setup step");
    }
    expect(installStep.commands[0]!.command).toBe("/bun-global/bin/pi");
  });

  it("does not detect pi when global bin candidates are missing", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      execResults: {
        [`${lookupCmd} pi`]: { exitCode: 1, stdout: "", stderr: "" },
        "npm prefix -g": {
          exitCode: 0,
          stdout: "/npm-global\n",
          stderr: "",
        },
        "pnpm bin -g": {
          exitCode: 0,
          stdout: "/pnpm-global/bin\n",
          stderr: "",
        },
        "bun pm bin -g": {
          exitCode: 0,
          stdout: "/bun-global/bin\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.notDetected.some((a) => a.id === "pi")).toBe(true);
  });

  it("detects pi.cmd from npm global bin on win32", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    try {
      const piCmd = win32.join("C:\\npm", "pi.cmd");
      const { fs, execService } = createScanMocks({
        pathPlatform: "win32",
        detectedDirs: [],
        existingFiles: [piCmd],
        execResults: {
          "where pi": { exitCode: 1, stdout: "", stderr: "" },
          "npm prefix -g": {
            exitCode: 0,
            stdout: "C:\\npm\n",
            stderr: "",
          },
        },
      });
      const result = await scanAgents(
        getInitAgentDefinitions("local"),
        fs,
        execService,
      );
      const piAgent = result.needsSetup.find((a) => a.id === "pi");
      expect(piAgent).toBeDefined();
      const config = piAgent?.resolvedSetupConfig;
      if (config?.method !== "composite") {
        throw new Error("expected pi composite setup");
      }
      const installStep = config.steps[0]!;
      if (installStep.method !== "cli") {
        throw new Error("expected pi cli setup step");
      }
      expect(installStep.commands[0]!.command).toBe(piCmd);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("detects pi.cmd from npm global bin path with spaces on win32", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    try {
      const piCmd = win32.join(
        "C:\\Users\\Jane Doe\\AppData\\Roaming\\npm",
        "pi.cmd",
      );
      const { fs, execService } = createScanMocks({
        pathPlatform: "win32",
        existingFiles: [piCmd],
        execResults: {
          "where pi": { exitCode: 1, stdout: "", stderr: "" },
          "npm prefix -g": {
            exitCode: 0,
            stdout: "C:\\Users\\Jane Doe\\AppData\\Roaming\\npm\n",
            stderr: "",
          },
        },
      });

      const result = await scanAgents(
        getInitAgentDefinitions("local"),
        fs,
        execService,
      );
      const piAgent = result.needsSetup.find((a) => a.id === "pi");
      const config = piAgent?.resolvedSetupConfig;
      if (config?.method !== "composite") {
        throw new Error("expected pi composite setup");
      }
      const installStep = config.steps[0]!;
      if (installStep.method !== "cli") {
        throw new Error("expected pi cli setup step");
      }
      expect(installStep.commands[0]!.command).toBe(piCmd);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("categorizes pi as alreadyConfigured when adapter and Pi-owned config exist", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      configFiles: {
        "/home/test/.pi/agent/mcp.json": JSON.stringify({
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
              lifecycle: "eager",
              directTools: true,
            },
          },
        }),
        [win32.join("C:\\Users\\test", ".pi", "agent", "mcp.json")]:
          JSON.stringify({
            mcpServers: {
              GitHits: {
                command: "npx",
                args: ["-y", "githits@latest", "mcp", "start"],
                lifecycle: "eager",
                directTools: true,
              },
            },
          }),
      },
      execResults: {
        [`${lookupCmd} pi`]: {
          exitCode: 0,
          stdout: "/usr/bin/pi\n",
          stderr: "",
        },
        "pi list": {
          exitCode: 0,
          stdout: "npm:pi-mcp-adapter@1.0.0\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(
      getInitAgentDefinitions("local"),
      fs,
      execService,
    );
    expect(result.alreadyConfigured.some((a) => a.id === "pi")).toBe(true);
    expect(result.needsSetup.some((a) => a.id === "pi")).toBe(false);
  });

  for (const [stdout, expected] of [
    ["pi-mcp-adapter@1.0.0\n", true],
    [
      "User packages:\n  /home/me/Project packages: shared/tools\n  npm:pi-mcp-adapter@1.2.0 (filtered)\n",
      true,
    ],
    [
      "User packages:\n  /home/me/my pi-mcp-adapter\n\x1b[1mProject packages:\x1b[22m\n  npm:pi-mcp-adapter\n",
      false,
    ],
  ] as const) {
    it(`recognizes Pi user package rows in ${JSON.stringify(stdout)}`, async () => {
      const lookupCmd = lookupCommandFor();
      const { fs, execService } = createScanMocks({
        detectedDirs: [],
        configFiles: {
          "/home/test/.pi/agent/mcp.json": JSON.stringify({
            mcpServers: {
              GitHits: {
                command: "npx",
                args: ["-y", "githits@latest", "mcp", "start"],
                lifecycle: "eager",
                directTools: true,
              },
            },
          }),
        },
        execResults: {
          [`${lookupCmd} pi`]: {
            exitCode: 0,
            stdout: "/usr/bin/pi\n",
            stderr: "",
          },
          "pi list": {
            exitCode: 0,
            stdout,
            stderr: "",
          },
        },
      });
      const result = await scanAgents(
        getInitAgentDefinitions("local"),
        fs,
        execService,
      );
      expect(result.alreadyConfigured.some((a) => a.id === "pi")).toBe(
        expected,
      );
    });
  }

  for (const scope of ["user", "project"] as const) {
    for (const [mode, entryProfile, adapter, profile, expected] of [
      ["preserve", "remote", "absent", "remote", "not_configured"],
      ["preserve", "remote", "present", "remote", "configured"],
      ["preserve", "remote", "failed", "remote", "probe_failed"],
      ["preserve", "local", "absent", "local", "not_configured"],
      ["preserve", "disabled", "absent", "local", "disabled"],
      ["preserve", "invalid", "absent", "local", "probe_failed"],
      ["local", "remote", "absent", "local", "non_canonical"],
      ["remote", "local", "absent", "remote", "non_canonical"],
    ] as const) {
      it(`scans Pi ${scope} ${entryProfile} with ${adapter} adapter in ${mode} mode`, async () => {
        const path =
          scope === "project"
            ? "/current/dir/.mcp.json"
            : "/home/test/.pi/agent/mcp.json";
        const entry = {
          ...(entryProfile === "local"
            ? { command: "npx", args: ["-y", "githits@latest", "mcp", "start"] }
            : {
                url: REMOTE_MCP_URL,
                ...(scope === "project" && { type: "http" }),
              }),
          ...(scope === "user" && { lifecycle: "eager", directTools: true }),
          ...(entryProfile === "disabled" && { disabled: true }),
        };
        const { fs, execService } = createScanMocks({
          configFiles: {
            [path]:
              entryProfile === "invalid"
                ? "{"
                : JSON.stringify({ mcpServers: { GitHits: entry } }),
          },
          execResults: {
            [`${lookupCommandFor()} pi`]: {
              exitCode: 0,
              stdout: "pi",
              stderr: "",
            },
            "pi list": {
              exitCode: adapter === "failed" ? 1 : 0,
              stdout: adapter === "present" ? "npm:pi-mcp-adapter" : "",
              stderr: "",
            },
          },
        });
        const scan = await scanAgents(
          getInitAgentDefinitions(mode).filter((a) => a.id === "pi"),
          fs,
          execService,
          { scope },
        );
        const [agent] = [...scan.alreadyConfigured, ...scan.needsSetup];
        expect(agent).toMatchObject({
          setupProfile: profile,
          resolvedSetupCheckStatus: expected,
          resolvedSetupConfig: { method: "composite" },
        });
        // Only a missing adapter needs the version check.
        expect(execService.exec).toHaveBeenCalledTimes(
          adapter === "absent" ? 3 : 2,
        );
      });
    }

    for (const [mode, entry, adapter, version, profile, status, method] of [
      ["local", undefined, false, "0.99.0", "local", "not_configured", "file"],
      [
        "remote",
        undefined,
        false,
        "pi 1.2.3",
        "remote",
        "not_configured",
        "file",
      ],
      [
        "preserve",
        undefined,
        false,
        "0.99.0",
        "local",
        "not_configured",
        "file",
      ],
      ["preserve", "native", false, "0.99.0", "remote", "configured", "file"],
      [
        "preserve",
        "adapter",
        false,
        "0.99.0",
        "remote",
        "non_canonical",
        "file",
      ],
      [
        "local",
        undefined,
        false,
        "0.98.9",
        "local",
        "not_configured",
        "composite",
      ],
      [
        "local",
        undefined,
        false,
        "unknown",
        "local",
        "not_configured",
        "composite",
      ],
      [
        "remote",
        undefined,
        true,
        "1.0.0",
        "remote",
        "not_configured",
        "composite",
      ],
    ] as const) {
      it(`selects ${method} setup for Pi ${version} at ${scope} scope in ${mode} mode with ${entry ?? "no"} entry and adapter=${adapter}`, async () => {
        const path =
          scope === "project"
            ? "/current/dir/.pi/mcp.json"
            : "/home/test/.pi/agent/mcp.json";
        const { fs, execService } = createScanMocks({
          configFiles: entry && {
            [path]: JSON.stringify({
              mcpServers: {
                GitHits: {
                  url: REMOTE_MCP_URL,
                  ...(entry === "native"
                    ? { exposure: "direct" }
                    : { lifecycle: "eager", directTools: true }),
                },
              },
            }),
          },
          execResults: {
            [`${lookupCommandFor()} pi`]: {
              exitCode: 0,
              stdout: "pi",
              stderr: "",
            },
            "pi list": {
              exitCode: 0,
              stdout: adapter ? "npm:pi-mcp-adapter" : "",
              stderr: "",
            },
            "pi --version": { exitCode: 0, stdout: version, stderr: "" },
          },
        });
        const scan = await scanAgents(
          getInitAgentDefinitions(mode).filter((a) => a.id === "pi"),
          fs,
          execService,
          { scope },
        );
        const [agent] = [...scan.alreadyConfigured, ...scan.needsSetup];
        const native = method === "file";
        expect(agent).toMatchObject({
          setupProfile: profile,
          resolvedSetupCheckStatus: status,
          resolvedSetupConfig: native
            ? { method: "config-file", configPath: path }
            : { method: "composite" },
        });
        expect(agent?.remoteInstructions?.[0]).toBe(
          native
            ? "Run `pi mcp login GitHits`."
            : "Run `/mcp-auth GitHits` in Pi.",
        );
        expect(agent?.projectSharedConfigNotice === undefined).toBe(native);
      });
    }
  }

  it("keeps a hosted native Pi entry when the adapter is installed", async () => {
    const { fs, execService } = createScanMocks({
      configFiles: {
        "/home/test/.pi/agent/mcp.json": JSON.stringify({
          mcpServers: { GitHits: { url: REMOTE_MCP_URL, exposure: "direct" } },
        }),
      },
      execResults: {
        [`${lookupCommandFor()} pi`]: { exitCode: 0, stdout: "pi", stderr: "" },
        "pi list": { exitCode: 0, stdout: "npm:pi-mcp-adapter", stderr: "" },
      },
    });
    const scan = await scanAgents(
      getInitAgentDefinitions("preserve").filter((a) => a.id === "pi"),
      fs,
      execService,
    );
    expect(scan.needsSetup[0]).toMatchObject({
      setupProfile: "remote",
      resolvedSetupCheckStatus: "non_canonical",
      resolvedSetupConfig: { method: "composite" },
    });
  });

  it("scans Pi for uninstall without running Pi", async () => {
    const { fs, execService } = createScanMocks({
      execResults: {
        [`${lookupCommandFor()} pi`]: { exitCode: 0, stdout: "pi", stderr: "" },
      },
    });
    const scan = await scanAgents(
      agentDefinitions.filter((a) => a.id === "pi"),
      fs,
      execService,
    );
    expect(scan.needsSetup[0]?.resolvedSetupConfig?.method).toBe("config-file");
    expect(execService.exec).toHaveBeenCalledTimes(1);
  });

  it("does not categorize pi as configured for similarly named adapter output", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: [],
      configFiles: {
        "/home/test/.pi/agent/mcp.json": JSON.stringify({
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
              lifecycle: "eager",
            },
          },
        }),
      },
      execResults: {
        [`${lookupCmd} pi`]: {
          exitCode: 0,
          stdout: "/usr/bin/pi\n",
          stderr: "",
        },
        "pi list": {
          exitCode: 0,
          stdout: "pi-mcp-adapter-extra\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(
      getInitAgentDefinitions("local"),
      fs,
      execService,
    );
    expect(result.needsSetup.some((a) => a.id === "pi")).toBe(true);
    expect(result.alreadyConfigured.some((a) => a.id === "pi")).toBe(false);
  });
  it("detects opencode from config directory when binary is missing", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    });
    try {
      const { fs, execService } = createScanMocks({
        detectedDirs: ["/home/test/.config/opencode"],
        configFiles: {
          "/home/test/.config/opencode/opencode.json": JSON.stringify({
            mcp: {},
          }),
        },
      });
      const result = await scanAgents(agentDefinitions, fs, execService);
      expect(result.notDetected.some((a) => a.id === "opencode")).toBe(false);
      expect(result.needsSetup.some((a) => a.id === "opencode")).toBe(true);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("detects opencode from desktop app data directory when binary is missing", async () => {
    const originalPlatform = process.platform;
    const originalXdgDataHome = process.env.XDG_DATA_HOME;
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    });
    process.env.XDG_DATA_HOME = "/home/test/.local/share";
    try {
      const { fs, execService } = createScanMocks({
        detectedDirs: ["/home/test/.local/share/ai.opencode.desktop"],
      });
      const result = await scanAgents(agentDefinitions, fs, execService);
      expect(result.notDetected.some((a) => a.id === "opencode")).toBe(false);
      expect(result.needsSetup.some((a) => a.id === "opencode")).toBe(true);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalXdgDataHome !== undefined) {
        process.env.XDG_DATA_HOME = originalXdgDataHome;
      } else {
        delete process.env.XDG_DATA_HOME;
      }
    }
  });

  it("detects opencode from desktop app data directory on darwin when binary is missing", async () => {
    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "darwin",
      configurable: true,
    });
    try {
      const { fs, execService } = createScanMocks({
        detectedDirs: [
          "/home/test/Library/Application Support/ai.opencode.desktop",
        ],
      });
      const result = await scanAgents(agentDefinitions, fs, execService);
      expect(result.notDetected.some((a) => a.id === "opencode")).toBe(false);
      expect(result.needsSetup.some((a) => a.id === "opencode")).toBe(true);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });

  it("detects opencode from desktop app data directory on win32 when binary is missing", async () => {
    const originalPlatform = process.platform;
    const originalAppdata = process.env.APPDATA;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    process.env.APPDATA = "C:\\Users\\test\\AppData\\Roaming";
    try {
      const opencodeDesktopDir = win32.join(
        "C:\\Users\\test\\AppData\\Roaming",
        "ai.opencode.desktop",
      );
      const { fs, execService } = createScanMocks({
        pathPlatform: "win32",
        detectedDirs: [opencodeDesktopDir],
      });
      const result = await scanAgents(agentDefinitions, fs, execService);
      expect(result.notDetected.some((a) => a.id === "opencode")).toBe(false);
      expect(result.needsSetup.some((a) => a.id === "opencode")).toBe(true);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
      if (originalAppdata !== undefined) {
        process.env.APPDATA = originalAppdata;
      } else {
        delete process.env.APPDATA;
      }
    }
  });

  it("detects Hermes Agent from default config directory when binary is missing", async () => {
    const originalHermesHome = process.env.HERMES_HOME;
    delete process.env.HERMES_HOME;
    try {
      const { fs, execService } = createScanMocks({
        detectedDirs: ["/home/test/.hermes"],
      });
      const result = await scanAgents(agentDefinitions, fs, execService);
      expect(result.notDetected.some((a) => a.id === "hermes-agent")).toBe(
        false,
      );
      expect(result.needsSetup.some((a) => a.id === "hermes-agent")).toBe(true);
    } finally {
      if (originalHermesHome !== undefined) {
        process.env.HERMES_HOME = originalHermesHome;
      }
    }
  });

  it("categorizes Hermes Agent as alreadyConfigured when YAML config has GitHits", async () => {
    const originalHermesHome = process.env.HERMES_HOME;
    delete process.env.HERMES_HOME;
    try {
      const { fs, execService } = createScanMocks({
        detectedDirs: ["/home/test/.hermes"],
        configFiles: {
          "/home/test/.hermes/config.yaml": [
            "mcp_servers:",
            "  GitHits:",
            '    command: "npx"',
            '    args: ["-y", "githits@latest", "mcp", "start"]',
            "",
          ].join("\n"),
        },
      });
      const result = await scanAgents(agentDefinitions, fs, execService);
      expect(
        result.alreadyConfigured.some((a) => a.id === "hermes-agent"),
      ).toBe(true);
      expect(result.needsSetup.some((a) => a.id === "hermes-agent")).toBe(
        false,
      );
    } finally {
      if (originalHermesHome !== undefined) {
        process.env.HERMES_HOME = originalHermesHome;
      }
    }
  });

  it("categorizes undetected agent as notDetected", async () => {
    const { fs, execService } = createScanMocks({ detectedDirs: [] });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.notDetected).toHaveLength(agentDefinitions.length);
    expect(result.needsSetup).toHaveLength(0);
    expect(result.alreadyConfigured).toHaveLength(0);
  });

  it("handles mixed scenario correctly", async () => {
    const lookupCmd = lookupCommandFor();
    const { fs, execService } = createScanMocks({
      detectedDirs: ["/home/test/.cursor", "/home/test/.codeium/windsurf"],
      configFiles: {
        "/home/test/.claude.json": JSON.stringify({
          mcpServers: {
            githits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        }),
        "/home/test/.cursor/mcp.json": JSON.stringify({
          mcpServers: {
            GitHits: {
              url: "https://mcp.githits.com",
            },
          },
        }),
      },
      execResults: {
        [`${lookupCmd} claude`]: {
          exitCode: 0,
          stdout: "/usr/bin/claude\n",
          stderr: "",
        },
      },
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    // claude-code: CLI + check matches -> alreadyConfigured
    expect(result.alreadyConfigured.some((a) => a.id === "claude-code")).toBe(
      true,
    );
    // cursor: config-file + configured -> alreadyConfigured
    expect(result.alreadyConfigured.some((a) => a.id === "cursor")).toBe(true);
    // windsurf: config-file + not configured -> needsSetup
    expect(result.needsSetup.some((a) => a.id === "windsurf")).toBe(true);
    // others: notDetected
    expect(result.notDetected.length).toBeGreaterThan(0);
  });

  it("does not detect CLI agents from stale dot-directories when binaries are missing", async () => {
    const { fs, execService } = createScanMocks({
      detectedDirs: [
        "/home/test/.claude",
        "/home/test/.codex",
        "/home/test/.pi",
        "/home/test/.gemini",
      ],
    });
    const result = await scanAgents(agentDefinitions, fs, execService);
    expect(result.notDetected.some((a) => a.id === "claude-code")).toBe(true);
    expect(result.notDetected.some((a) => a.id === "codex-cli")).toBe(true);
    expect(result.notDetected.some((a) => a.id === "pi")).toBe(true);
    expect(result.notDetected.some((a) => a.id === "gemini-cli")).toBe(true);
    expect(result.needsSetup.some((a) => a.id === "claude-code")).toBe(false);
    expect(result.needsSetup.some((a) => a.id === "codex-cli")).toBe(false);
    expect(result.needsSetup.some((a) => a.id === "pi")).toBe(false);
    expect(result.needsSetup.some((a) => a.id === "gemini-cli")).toBe(false);
  });

  /**
   * Generates the 5 comprehensive test cases for a given platform.
   * Platform-dependent paths (VS Code, Claude Desktop) vary; all others are home-relative dotdirs.
   */
  function defineComprehensiveTests(opts: {
    platform: string;
    appDataPrefix: string;
    envSetup?: () => void;
    envTeardown?: () => void;
  }) {
    const { platform, appDataPrefix } = opts;
    const isWin32 = platform === "win32";
    const homeDir = isWin32 ? "C:\\Users\\test" : "/home/test";
    const joinPath = (...segments: string[]) =>
      isWin32 ? win32.join(...segments) : segments.join("/");

    const zedPath = isWin32
      ? joinPath(appDataPrefix, "Zed")
      : joinPath(homeDir, ".config", "zed");
    const homeDirs = [
      joinPath(homeDir, ".cursor"),
      joinPath(homeDir, ".codeium", "windsurf"),
      joinPath(homeDir, ".cline"),
      joinPath(homeDir, ".gemini", "antigravity"),
      joinPath(homeDir, ".hermes"),
      zedPath,
      joinPath(homeDir, ".junie"),
      joinPath(homeDir, ".qwen"),
      joinPath(homeDir, ".kiro"),
      joinPath(homeDir, ".config", "kilo"),
      joinPath(homeDir, ".factory"),
    ];
    // Platform-dependent detect dirs
    const vscodePath = joinPath(appDataPrefix, "Code");
    const claudeDesktopPath = joinPath(appDataPrefix, "Claude");
    const opencodePath = joinPath(homeDir, ".config", "opencode");
    const insiders = joinPath(appDataPrefix, "Code - Insiders");
    const devin = isWin32
      ? joinPath(appDataPrefix, "devin")
      : joinPath(homeDir, ".config", "devin");
    const copilot = joinPath(homeDir, ".copilot");
    const allDetectDirs = [
      insiders,
      devin,
      copilot,
      ...homeDirs,
      vscodePath,
      claudeDesktopPath,
      opencodePath,
    ];

    // Config files for all config-file agents with GitHits configured
    const localServer = {
      command: "npx",
      args: ["-y", "githits@latest", "mcp", "start"],
    };
    const typed = { GitHits: { type: "stdio", ...localServer } };
    const allConfiguredFiles: Record<string, string> = {
      [joinPath(insiders, "User", "mcp.json")]: JSON.stringify({
        servers: typed,
      }),
      [joinPath(devin, "mcp_config.json")]: JSON.stringify({
        mcpServers: { GitHits: localServer },
      }),
      [joinPath(copilot, "mcp-config.json")]: JSON.stringify({
        mcpServers: typed,
      }),
      [joinPath(homeDir, ".gemini", "settings.json")]: JSON.stringify({
        mcpServers: {
          githits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      [joinPath(homeDir, ".aws", "amazonq", "mcp.json")]: JSON.stringify({
        mcpServers: {
          githits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      [joinPath(homeDir, ".claude.json")]: JSON.stringify({
        mcpServers: {
          githits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      [joinPath(homeDir, ".cursor", "mcp.json")]: JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
      [joinPath(homeDir, ".codeium", "windsurf", "mcp_config.json")]:
        JSON.stringify({
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
              lifecycle: "eager",
            },
          },
        }),
      [joinPath(vscodePath, "User", "mcp.json")]: JSON.stringify({
        servers: {
          GitHits: {
            type: "stdio",
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      [joinPath(
        homeDir,
        ".cline",
        "data",
        "settings",
        "cline_mcp_settings.json",
      )]: JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      [joinPath(claudeDesktopPath, "claude_desktop_config.json")]:
        JSON.stringify({
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        }),
      [joinPath(homeDir, ".pi", "agent", "mcp.json")]: JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
            lifecycle: "eager",
            directTools: true,
          },
        },
      }),
      [joinPath(homeDir, ".gemini", "config", "mcp_config.json")]:
        JSON.stringify({
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        }),
      [joinPath(opencodePath, "opencode.json")]: JSON.stringify({
        mcp: {
          GitHits: {
            type: "local",
            command: ["npx", "-y", "githits@latest", "mcp", "start"],
            enabled: true,
          },
        },
      }),
      [joinPath(homeDir, ".hermes", "config.yaml")]: [
        "mcp_servers:",
        "  GitHits:",
        '    command: "npx"',
        '    args: ["-y", "githits@latest", "mcp", "start"]',
        "",
      ].join("\n"),
      [joinPath(zedPath, "settings.json")]: JSON.stringify({
        context_servers: {
          GitHits: {
            source: "custom",
            command: {
              path: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        },
      }),
      [joinPath(homeDir, ".junie", "mcp", "mcp.json")]: JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      [joinPath(homeDir, ".qwen", "settings.json")]: JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      [joinPath(homeDir, ".kiro", "settings", "mcp.json")]: JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      [joinPath(homeDir, ".config", "kilo", "kilo.jsonc")]: JSON.stringify({
        mcp: {
          GitHits: {
            type: "local",
            command: ["npx", "-y", "githits@latest", "mcp", "start"],
            enabled: true,
          },
        },
      }),
      [joinPath(homeDir, ".factory", "mcp.json")]: JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
    };

    // Binary detection command varies by platform
    const whichCmd = platform === "win32" ? "where" : "which";

    // Exec results for CLI-like agents reporting configured + binary detection
    const allCliConfigured: Record<string, ExecResult> = {
      [`${whichCmd} claude`]: {
        exitCode: 0,
        stdout: "/usr/bin/claude\n",
        stderr: "",
      },
      [`${whichCmd} codex`]: {
        exitCode: 0,
        stdout: "/usr/bin/codex\n",
        stderr: "",
      },
      "codex mcp get githits --json": {
        exitCode: 0,
        stdout:
          '{"name":"githits","enabled":true,"transport":{"type":"stdio","command":"custom","args":[]}}',
        stderr: "",
      },
      [`${whichCmd} pi`]: {
        exitCode: 0,
        stdout: "/usr/bin/pi\n",
        stderr: "",
      },
      "pi list": {
        exitCode: 0,
        stdout: "npm:pi-mcp-adapter\n",
        stderr: "",
      },
      [`${whichCmd} gemini`]: {
        exitCode: 0,
        stdout: "/usr/bin/gemini\n",
        stderr: "",
      },
      "gemini mcp list": {
        exitCode: 0,
        stdout:
          "✓ githits: npx -y githits@latest mcp start (stdio) - Connected\n",
        stderr: "",
      },
      [`${whichCmd} opencode`]: {
        exitCode: 0,
        stdout: "/usr/bin/opencode\n",
        stderr: "",
      },
      [`${whichCmd} hermes-agent`]: {
        exitCode: 0,
        stdout: "/usr/bin/hermes-agent\n",
        stderr: "",
      },
      [`${whichCmd} q`]: {
        exitCode: 0,
        stdout: "/usr/bin/q\n",
        stderr: "",
      },
      "q mcp list": {
        exitCode: 0,
        stdout: "githits\n",
        stderr: "",
      },
    };

    describe(`comprehensive all-agents scenarios (${platform})`, () => {
      const pathPlatform = platform === "win32" ? "win32" : "posix";
      const createScenarioScanMocks = (
        scenarioOpts: Parameters<typeof createScanMocks>[0],
      ) => createScanMocks({ ...scenarioOpts, pathPlatform });
      const originalPlatform = process.platform;
      beforeAll(() => {
        Object.defineProperty(process, "platform", {
          value: platform,
          configurable: true,
        });
        opts.envSetup?.();
      });
      afterAll(() => {
        Object.defineProperty(process, "platform", {
          value: originalPlatform,
          configurable: true,
        });
        opts.envTeardown?.();
      });

      it("all agents configured", async () => {
        const { fs, execService } = createScenarioScanMocks({
          detectedDirs: allDetectDirs,
          existingFiles: [joinPath(copilot, "config.json")],
          configFiles: allConfiguredFiles,
          execResults: allCliConfigured,
        });
        const result = await scanAgents(agentDefinitions, fs, execService);
        expect(
          result.needsSetup.map((agent) => ({
            id: agent.id,
            status: agent.resolvedSetupCheckStatus,
          })),
        ).toEqual([]);
        expect(result.alreadyConfigured).toHaveLength(22);
        expect(result.needsSetup).toHaveLength(0);
        expect(result.notDetected).toHaveLength(0);
      });

      it("all agents detected but none configured", async () => {
        const unconfiguredFiles: Record<string, string> = {
          [joinPath(homeDir, ".cursor", "mcp.json")]: JSON.stringify({
            mcpServers: {},
          }),
          [joinPath(homeDir, ".codeium", "windsurf", "mcp_config.json")]:
            JSON.stringify({ mcpServers: {} }),
          [joinPath(vscodePath, "User", "mcp.json")]: JSON.stringify({
            servers: {},
          }),
          [joinPath(
            homeDir,
            ".cline",
            "data",
            "settings",
            "cline_mcp_settings.json",
          )]: JSON.stringify({ mcpServers: {} }),
          [joinPath(claudeDesktopPath, "claude_desktop_config.json")]:
            JSON.stringify({ mcpServers: {} }),
          [joinPath(homeDir, ".claude.json")]: JSON.stringify({
            mcpServers: {},
          }),
          [joinPath(homeDir, ".gemini", "config", "mcp_config.json")]:
            JSON.stringify({ mcpServers: {} }),
          [joinPath(opencodePath, "opencode.json")]: JSON.stringify({
            mcp: {},
          }),
          [joinPath(homeDir, ".hermes", "config.yaml")]: "mcp_servers: {}\n",
          [joinPath(zedPath, "settings.json")]: JSON.stringify({
            context_servers: {},
          }),
          [joinPath(homeDir, ".junie", "mcp", "mcp.json")]: JSON.stringify({
            mcpServers: {},
          }),
          [joinPath(homeDir, ".qwen", "settings.json")]: JSON.stringify({
            mcpServers: {},
          }),
          [joinPath(homeDir, ".kiro", "settings", "mcp.json")]: JSON.stringify({
            mcpServers: {},
          }),
          [joinPath(homeDir, ".config", "kilo", "kilo.jsonc")]: JSON.stringify({
            mcp: {},
          }),
          [joinPath(homeDir, ".factory", "mcp.json")]: JSON.stringify({
            mcpServers: {},
          }),
        };
        const { fs, execService } = createScenarioScanMocks({
          detectedDirs: allDetectDirs,
          existingFiles: [joinPath(copilot, "config.json")],
          configFiles: unconfiguredFiles,
          execResults: {
            [`${whichCmd} claude`]: {
              exitCode: 0,
              stdout: "/usr/bin/claude\n",
              stderr: "",
            },
            [`${whichCmd} codex`]: {
              exitCode: 0,
              stdout: "/usr/bin/codex\n",
              stderr: "",
            },
            [`${whichCmd} gemini`]: {
              exitCode: 0,
              stdout: "/usr/bin/gemini\n",
              stderr: "",
            },
            [`${whichCmd} pi`]: {
              exitCode: 0,
              stdout: "/usr/bin/pi\n",
              stderr: "",
            },
            [`${whichCmd} opencode`]: {
              exitCode: 0,
              stdout: "/usr/bin/opencode\n",
              stderr: "",
            },
            [`${whichCmd} hermes-agent`]: {
              exitCode: 0,
              stdout: "/usr/bin/hermes-agent\n",
              stderr: "",
            },
            [`${whichCmd} q`]: {
              exitCode: 0,
              stdout: "/usr/bin/q\n",
              stderr: "",
            },
            "q mcp list": { exitCode: 0, stdout: "", stderr: "" },
          },
        });
        const result = await scanAgents(agentDefinitions, fs, execService);
        expect(result.alreadyConfigured).toHaveLength(0);
        expect(result.needsSetup).toHaveLength(22);
        expect(result.notDetected).toHaveLength(0);
      });

      it("no agents detected", async () => {
        const { fs, execService } = createScenarioScanMocks({
          detectedDirs: [],
        });
        const result = await scanAgents(agentDefinitions, fs, execService);
        expect(result.alreadyConfigured).toHaveLength(0);
        expect(result.needsSetup).toHaveLength(0);
        expect(result.notDetected).toHaveLength(22);
      });

      it("mixed: 3 configured, 4 unconfigured, 5 not detected", async () => {
        const { fs, execService } = createScenarioScanMocks({
          detectedDirs: [
            // Configured: cursor, claude-desktop, claude-code
            joinPath(homeDir, ".cursor"),
            claudeDesktopPath,
            // Unconfigured: windsurf, vscode
            joinPath(homeDir, ".codeium", "windsurf"),
            vscodePath,
            // CLI tools are detected via binary checks below
            // Not detected: cline, pi, gemini-cli, google-antigravity, hermes-agent
          ],
          configFiles: {
            [joinPath(homeDir, ".cursor", "mcp.json")]: JSON.stringify({
              mcpServers: {
                GitHits: {
                  url: "https://mcp.githits.com",
                },
              },
            }),
            [joinPath(claudeDesktopPath, "claude_desktop_config.json")]:
              JSON.stringify({
                mcpServers: {
                  GitHits: {
                    command: "npx",
                    args: ["-y", "githits@latest", "mcp", "start"],
                  },
                },
              }),
            [joinPath(homeDir, ".claude.json")]: JSON.stringify({
              mcpServers: {
                githits: {
                  command: "npx",
                  args: ["-y", "githits@latest", "mcp", "start"],
                },
              },
            }),
          },
          execResults: {
            [`${whichCmd} claude`]: {
              exitCode: 0,
              stdout: "/usr/bin/claude\n",
              stderr: "",
            },
            [`${whichCmd} codex`]: {
              exitCode: 0,
              stdout: "/usr/bin/codex\n",
              stderr: "",
            },
            "codex mcp get githits --json": {
              exitCode: 0,
              stdout: "",
              stderr: "",
            },
            [`${whichCmd} opencode`]: {
              exitCode: 0,
              stdout: "/usr/bin/opencode\n",
              stderr: "",
            },
          },
        });
        const result = await scanAgents(agentDefinitions, fs, execService);
        expect(result.alreadyConfigured).toHaveLength(3);
        expect(result.needsSetup).toHaveLength(4);
        expect(result.notDetected).toHaveLength(15);

        expect(result.alreadyConfigured.map((a) => a.id).sort()).toEqual(
          ["claude-code", "claude-desktop", "cursor"].sort(),
        );
        expect(result.needsSetup.map((a) => a.id).sort()).toEqual(
          ["codex-cli", "opencode", "vscode", "windsurf"].sort(),
        );
        expect(result.notDetected.map((a) => a.id).sort()).toEqual(
          [
            "cline",
            "devin",
            "github-copilot-cli",
            "vscode-insiders",
            "gemini-cli",
            "google-antigravity",
            "hermes-agent",
            "amazon-q-cli",
            "factory-droid",
            "junie",
            "kilo-code",
            "kiro",
            "pi",
            "qwen-code",
            "zed",
          ].sort(),
        );
      });

      it("CLI agent with ENOENT on check falls to needsSetup", async () => {
        const enoent = Object.assign(new Error("spawn ENOENT"), {
          code: "ENOENT",
        });
        const { fs, execService } = createScenarioScanMocks({
          detectedDirs: [],
          execResults: {
            [`${whichCmd} claude`]: {
              exitCode: 0,
              stdout: "/usr/bin/claude\n",
              stderr: "",
            },
            [`${whichCmd} codex`]: {
              exitCode: 0,
              stdout: "/usr/bin/codex\n",
              stderr: "",
            },
            [`${whichCmd} gemini`]: {
              exitCode: 0,
              stdout: "/usr/bin/gemini\n",
              stderr: "",
            },
            "codex mcp get githits --json": enoent,
            "gemini mcp list": enoent,
          },
        });
        const result = await scanAgents(agentDefinitions, fs, execService);
        expect(result.needsSetup.some((a) => a.id === "claude-code")).toBe(
          true,
        );
        expect(result.needsSetup.some((a) => a.id === "codex-cli")).toBe(true);
        expect(result.needsSetup.some((a) => a.id === "gemini-cli")).toBe(true);
        expect(result.alreadyConfigured).toHaveLength(0);
      });

      it("does not treat an extension install as direct stdio configuration", async () => {
        const enoent = Object.assign(new Error("spawn ENOENT"), {
          code: "ENOENT",
        });
        const { fs, execService } = createScenarioScanMocks({
          detectedDirs: [joinPath(homeDir, ".gemini", "extensions", "githits")],
          existingFiles: [
            joinPath(
              homeDir,
              ".gemini",
              "extensions",
              "githits",
              "gemini-extension.json",
            ),
          ],
          execResults: {
            [`${whichCmd} gemini`]: {
              exitCode: 0,
              stdout: "/usr/bin/gemini\n",
              stderr: "",
            },
            "gemini mcp list": enoent,
          },
        });
        const result = await scanAgents(agentDefinitions, fs, execService);
        expect(
          result.alreadyConfigured.some((a) => a.id === "gemini-cli"),
        ).toBe(false);
        expect(result.needsSetup.some((a) => a.id === "gemini-cli")).toBe(true);
      });

      it("gemini remote MCP output is not direct stdio configuration", async () => {
        const { fs, execService } = createScenarioScanMocks({
          detectedDirs: [],
          execResults: {
            [`${whichCmd} gemini`]: {
              exitCode: 0,
              stdout: "/usr/bin/gemini\n",
              stderr: "",
            },
            "gemini mcp list": {
              exitCode: 0,
              stdout: "✓ githits: https://mcp.githits.com (http) - Connected\n",
              stderr: "",
            },
          },
        });
        const result = await scanAgents(agentDefinitions, fs, execService);
        expect(result.needsSetup.some((a) => a.id === "gemini-cli")).toBe(true);
      });

      it("gemini ignores incidental MCP output", async () => {
        const { fs, execService } = createScenarioScanMocks({
          detectedDirs: [joinPath(homeDir, ".gemini", "extensions", "githits")],
          existingFiles: [
            joinPath(
              homeDir,
              ".gemini",
              "extensions",
              "githits",
              "gemini-extension.json",
            ),
          ],
          execResults: {
            [`${whichCmd} gemini`]: {
              exitCode: 0,
              stdout: "/usr/bin/gemini\n",
              stderr: "",
            },
            "gemini mcp list": {
              exitCode: 0,
              stdout: "No githits MCP server installed\n",
              stderr: "",
            },
          },
        });
        const result = await scanAgents(agentDefinitions, fs, execService);
        expect(result.needsSetup.some((a) => a.id === "gemini-cli")).toBe(true);
        expect(
          result.alreadyConfigured.some((a) => a.id === "gemini-cli"),
        ).toBe(false);
      });
    });
  }

  // macOS: ~/Library/Application Support/<app>
  defineComprehensiveTests({
    platform: "darwin",
    appDataPrefix: "/home/test/Library/Application Support",
  });

  // Linux: ~/.config/<app>
  defineComprehensiveTests({
    platform: "linux",
    appDataPrefix: "/home/test/.config",
  });

  // Windows: %APPDATA%\<app>
  let originalAppdata: string | undefined;
  defineComprehensiveTests({
    platform: "win32",
    appDataPrefix: "C:\\Users\\test\\AppData\\Roaming",
    envSetup: () => {
      originalAppdata = process.env.APPDATA;
      process.env.APPDATA = "C:\\Users\\test\\AppData\\Roaming";
    },
    envTeardown: () => {
      if (originalAppdata !== undefined) {
        process.env.APPDATA = originalAppdata;
      } else {
        delete process.env.APPDATA;
      }
    },
  });
});

describe("buildCheckboxChoices", () => {
  it("marks detected agents as checked", () => {
    const choices = buildCheckboxChoices(agentDefinitions, [
      "claude-code",
      "cursor",
    ]);
    const claudeChoice = choices.find((c) => c.value === "claude-code")!;
    const cursorChoice = choices.find((c) => c.value === "cursor")!;
    const windsurfChoice = choices.find((c) => c.value === "windsurf")!;
    expect(claudeChoice.checked).toBe(true);
    expect(cursorChoice.checked).toBe(true);
    expect(windsurfChoice.checked).toBe(false);
  });

  it("appends (detected) to detected agent names", () => {
    const choices = buildCheckboxChoices(agentDefinitions, ["claude-code"]);
    const claudeChoice = choices.find((c) => c.value === "claude-code")!;
    const cursorChoice = choices.find((c) => c.value === "cursor")!;
    expect(claudeChoice.name).toContain("(detected)");
    expect(cursorChoice.name).not.toContain("(detected)");
  });

  it("returns one choice per agent definition", () => {
    const choices = buildCheckboxChoices(agentDefinitions, []);
    expect(choices).toHaveLength(agentDefinitions.length);
  });
});

it("keeps unsupported project rows on one 80-column line", () => {
  for (const agent of agentDefinitions) {
    const project = agent.projectSetup;
    if (project && !project.supported) {
      expect(agent.name.length + project.reason.length + 4).toBeLessThanOrEqual(
        80,
      );
    }
  }
});

describe("agent availability without MCP probes", () => {
  it.each([
    ["Visual Studio Code 1.151.0", "--user-data-dir", true],
    ["Visual Studio Code 1.151.0", "--folder-uri", false],
    ["Code - OSS 1.151.0", "--user-data-dir", false],
    ["Visual Studio Code - Insiders 1.152.0-insider", "--user-data-dir", false],
  ] as const)(
    "checks the desktop product and options for %s %s",
    async (banner, option, expected) => {
      const exec = createMockExecService({
        exec: mock(async () => ({
          exitCode: 0,
          stdout: `${banner}\r\n  ${option} <dir>\r\n`,
          stderr: "",
        })),
      });
      const editor = getAgentDefinition(agentDefinitions, "vscode");
      expect(await editor.detectBinary?.(exec)).toBe(expected);
      expect(exec.exec).toHaveBeenCalledWith(
        "code",
        ["--help"],
        expect.objectContaining({
          cwd:
            process.platform === "win32"
              ? process.env.SystemRoot || "C:\\Windows"
              : "/",
        }),
      );
    },
  );
  it("recognizes desktop Insiders help", async () => {
    const exec = createMockExecService({
      exec: mock(async () => ({
        exitCode: 0,
        stdout:
          "Visual Studio Code - Insiders 1.152.0-insider\n  --user-data-dir <dir>",
        stderr: "",
      })),
    });
    const editor = getAgentDefinition(agentDefinitions, "vscode-insiders");
    expect(await editor.detectBinary?.(exec)).toBe(true);
  });

  it("skips launcher probes for missing portable directories", async () => {
    process.env.VSCODE_PORTABLE = "missing";
    const fs = createMockFileSystemService({
      isDirectory: mock(async () => false),
    });
    const exec = createMockExecService();
    const editor = getAgentDefinition(agentDefinitions, "vscode");
    expect((await detectAgentAvailability(editor, fs, exec)).detected).toBe(
      false,
    );
    expect(exec.exec).not.toHaveBeenCalled();
  });

  it.each(["WSL_DISTRO_NAME", "WSL_INTEROP"])(
    "uses existing profiles only under %s without launching VS Code",
    async (key) => {
      await withTestPlatform("linux", async () => {
        process.env[key] = "present";
        const exec = createMockExecService();
        for (const id of ["vscode", "vscode-insiders"]) {
          const editor = getAgentDefinition(agentDefinitions, id);
          for (const exists of [true, false]) {
            const fs = createMockFileSystemService({
              isDirectory: mock(async () => exists),
            });
            expect(
              (await detectAgentAvailability(editor, fs, exec)).detected,
            ).toBe(exists);
          }
        }
        expect(exec.exec).not.toHaveBeenCalled();
      });
    },
  );

  for (const detectionMethod of ["binary", "path", "hybrid"] as const) {
    it(`detects ${detectionMethod} availability without resolving setup`, async () => {
      const fs = createMockFileSystemService({
        isDirectory: mock(async () => true),
      });
      const setup = mock(() => {
        throw new Error("MCP setup must not be resolved");
      });
      const agent: AgentDefinition = {
        id: "test",
        name: "Test",
        detectionMethod,
        detectBinary: mock(async () => detectionMethod !== "hybrid"),
        detectPaths: () => ["/agent"],
        setupMethod: "config-file",
        getSetupConfig: setup,
      };
      expect(
        await detectAgentAvailability(agent, fs, createMockExecService()),
      ).toEqual({ detected: true, setupContext: undefined });
      expect(setup).not.toHaveBeenCalled();
      expect(fs.readFile).not.toHaveBeenCalled();
      if (detectionMethod === "hybrid")
        expect(fs.isDirectory).toHaveBeenCalledWith("/agent");
    });
  }
  it("retains a resolved executable as setup context without probing MCP", async () => {
    const fs = createMockFileSystemService();
    const setup = mock(() => {
      throw new Error("MCP setup must not be resolved");
    });
    const agent: AgentDefinition = {
      id: "test",
      name: "Test",
      detectionMethod: "binary",
      detectCommand: async () => ({ command: "/custom/bin/agent" }),
      setupMethod: "cli",
      getSetupConfig: setup,
    };
    expect(
      await detectAgentAvailability(agent, fs, createMockExecService()),
    ).toEqual({
      detected: true,
      setupContext: { command: "/custom/bin/agent" },
    });
    expect(setup).not.toHaveBeenCalled();
    expect(fs.readFile).not.toHaveBeenCalled();
  });
});

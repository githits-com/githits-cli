import { describe, expect, it, mock, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import {
  type AgenticAskService,
  AuthenticationError,
  KeychainReadTimeoutError,
  TermsAcceptanceRequiredError,
} from "@githits/core-internal";
import {
  createMcpServer,
  getMcpToolDescriptors,
  MCP_SERVER_INSTRUCTIONS,
  type McpToolExecutionHook,
  RelayReceiver,
  registerMcpTools,
} from "@githits/mcp";
import {
  getMcpToolDefinitions,
  type LocalMcpToolServices,
  type ToolResult,
} from "@githits/mcp/internal";
import { McpServer, type ServerContext } from "@modelcontextprotocol/server";
import type {
  GetSkillResult,
  ListSkillsResult,
} from "@modelcontextprotocol/server/ext/skills";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { Command } from "commander";
import { FileSystemServiceImpl } from "../services/filesystem-service.js";
import history from "../services/fixtures/mcp-skill-history.json";
import { keychainWaitNotice } from "../services/keyring-service.js";
import {
  inspectSkillContent,
  renderManagedSkillContent,
} from "../services/mcp-skill-content.js";
import type { McpSkillUpdateDependencies } from "../services/mcp-skill-update.js";
import {
  createMockCodeNavigationService,
  createMockGitHitsService,
  createMockGrepService,
  createMockListService,
  createMockPackageIntelligenceService,
  createMockReadService,
  createMockResolveTargetService,
  withTestEnvVar,
} from "../services/test-helpers.js";
import {
  flushTelemetry,
  resetTelemetryCollectorForTests,
} from "../shared/telemetry.js";
import {
  agentDefinitions,
  getAgentSetupConfig,
} from "./init/agent-definitions.js";
import { classifyConfigSetupContent } from "./init/setup-handlers.js";
import {
  type CreateMcpCommandStartupOptions,
  createMcpCommandStartup,
  type McpCommandRegistrationDependencies,
  registerMcpCommand,
  startMcpServer,
} from "./mcp.js";

async function withConfigHome<T>(
  configHome: string,
  fn: () => Promise<T>,
): Promise<T> {
  const configHomeEnvKey =
    process.platform === "win32" ? "APPDATA" : "XDG_CONFIG_HOME";
  const alternateConfigHomeEnvKey =
    configHomeEnvKey === "APPDATA" ? "XDG_CONFIG_HOME" : "APPDATA";
  const previous = process.env[configHomeEnvKey];
  const previousAlternate = process.env[alternateConfigHomeEnvKey];
  const previousHome = process.env.HOME;
  const previousProfile = process.env.USERPROFILE;
  const previousCwd = process.cwd();
  // Bun may cache os.homedir(); maintenance must only inspect this fixture's home.
  const homeSpy = spyOn(
    FileSystemServiceImpl.prototype,
    "getHomeDir",
  ).mockReturnValue(configHome);
  process.env.HOME = configHome;
  process.env.USERPROFILE = configHome;
  process.chdir(configHome);
  process.env[configHomeEnvKey] = configHome;
  delete process.env[alternateConfigHomeEnvKey];
  try {
    return await withTestEnvVar("GEMINI_CLI_HOME", undefined, fn);
  } finally {
    homeSpy.mockRestore();
    process.chdir(previousCwd);
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousProfile;
    if (previous === undefined) delete process.env[configHomeEnvKey];
    else process.env[configHomeEnvKey] = previous;
    if (previousAlternate === undefined)
      delete process.env[alternateConfigHomeEnvKey];
    else process.env[alternateConfigHomeEnvKey] = previousAlternate;
  }
}

function createTestServices(
  overrides: Partial<LocalMcpToolServices> = {},
): LocalMcpToolServices {
  return {
    agenticAskService: {
      ask: mock(() =>
        Promise.reject(new Error("unused")),
      ) as unknown as AgenticAskService["ask"],
    },
    codeNavigationService: createMockCodeNavigationService(),
    packageIntelligenceService: createMockPackageIntelligenceService(),
    githitsService: createMockGitHitsService(),
    listService: createMockListService(),
    readService: createMockReadService(),
    grepService: createMockGrepService(),
    resolveTargetService: createMockResolveTargetService(),
    ...overrides,
  };
}

const EXPECTED_TOOL_NAMES = [
  "quick_start",
  "get_example",
  "search",
  "search_status",
  "list",
  "read",
  "grep",
  "resolve_target",
  "code_diff",
  "pkg_info",
  "pkg_vulns",
  "pkg_deps",
  "pkg_changelog",
  "pkg_upgrade_review",
  "research",
] as const;

const TEST_MCP_SERVER_METADATA = { name: "githits-test", version: "0.0.0" };

interface TestRegisteredTool {
  handler: (
    args: unknown,
    extra: ServerContext | undefined,
  ) => Promise<ToolResult>;
}

function registeredTool(server: McpServer, name: string): TestRegisteredTool {
  return (
    server as unknown as {
      _registeredTools: Record<string, TestRegisteredTool>;
    }
  )._registeredTools[name]!;
}

describe("createMcpServer", () => {
  it("constructs tools from service-only dependencies", () => {
    const services = createTestServices();

    const tools = getMcpToolDefinitions(services);

    expect(tools.map((tool) => tool.name)).toEqual([...EXPECTED_TOOL_NAMES]);
    expect(tools.map((tool) => tool.name)).toHaveLength(15);
    expect(tools.map((tool) => tool.name)).toContain("read");
    expect(tools.map((tool) => tool.name)).toContain("list");
    expect(tools.map((tool) => tool.name)).not.toContain("code_files");
    expect(tools.map((tool) => tool.name)).not.toContain("docs_list");
    expect(tools.map((tool) => tool.name)).not.toContain("code_read");
    expect(tools.map((tool) => tool.name)).not.toContain("docs_read");
  });

  it("creates server with default tools registered", () => {
    const services = createTestServices();
    const server = createMcpServer({
      services,
      metadata: TEST_MCP_SERVER_METADATA,
    });

    // McpServer should be created without error
    expect(server).toBeDefined();
  });

  it("publishes default server instructions", () => {
    const services = createTestServices();
    const server = createMcpServer({
      services,
      metadata: TEST_MCP_SERVER_METADATA,
    });

    expect(
      (server.server as unknown as { _instructions?: string })._instructions,
    ).toBe(MCP_SERVER_INSTRUCTIONS);
  });

  it("preserves explicit caller-owned server instructions", () => {
    const server = createMcpServer({
      services: createTestServices(),
      metadata: TEST_MCP_SERVER_METADATA,
      instructions: "caller guidance",
    });

    expect(
      (server.server as unknown as { _instructions?: string })._instructions,
    ).toBe("caller guidance");
  });

  it("configures quick_start without changing server instructions", async () => {
    const server = createMcpServer({
      services: createTestServices(),
      metadata: TEST_MCP_SERVER_METADATA,
      quickStartOptions: { includeExternalContentPosture: false },
    });

    const result = await registeredTool(server, "quick_start").handler(
      {},
      undefined,
    );
    expect(result.content[0]?.text).not.toContain("External-content posture");
    expect(
      (server.server as unknown as { _instructions?: string })._instructions,
    ).toBe(MCP_SERVER_INSTRUCTIONS);
  });

  it("exposes descriptors without concrete services", () => {
    expect(getMcpToolDescriptors().map((tool) => tool.name)).toEqual([
      ...EXPECTED_TOOL_NAMES,
    ]);
  });

  it("resolves function providers per tool call and passes extra", async () => {
    const server = new McpServer(TEST_MCP_SERVER_METADATA);
    const search = mock(() => Promise.resolve("provider result"));
    const provider = mock(() =>
      createTestServices({
        githitsService: createMockGitHitsService({ search }),
      }),
    );
    registerMcpTools(server, { services: provider });

    const extra = { requestId: 1 } as unknown as ServerContext;
    const result = await registeredTool(server, "get_example").handler(
      { query: "hello" },
      extra,
    );

    expect(result.content[0]?.text).toBe("provider result");
    expect(provider).toHaveBeenCalledWith({ extra });
  });

  it("runs a configured tool execution hook once around a simple public tool handler", async () => {
    const server = new McpServer(TEST_MCP_SERVER_METADATA);
    const events: string[] = [];
    const search = mock(() => Promise.resolve("hooked result"));
    const traceTool: McpToolExecutionHook = mock(
      async (toolName, runHandler) => {
        events.push(`start:${toolName}`);
        const result = await runHandler();
        events.push(`end:${toolName}`);
        return result;
      },
    );

    registerMcpTools(server, {
      services: createTestServices({
        githitsService: createMockGitHitsService({ search }),
      }),
      traceTool,
    });

    const result = await registeredTool(server, "get_example").handler(
      { query: "hello" },
      undefined,
    );

    expect(result.content[0]?.text).toBe("hooked result");
    expect(traceTool).toHaveBeenCalledTimes(1);
    expect(traceTool).toHaveBeenCalledWith(
      "get_example",
      expect.any(Function),
      undefined,
    );
    expect(events).toEqual(["start:get_example", "end:get_example"]);
  });

  it("runs one tool execution hook around pkg_upgrade_review aggregate call", async () => {
    const services = createTestServices();
    const traceTool: McpToolExecutionHook = mock(
      async (toolName, runHandler) => {
        expect(toolName).toBe("pkg_upgrade_review");
        return runHandler();
      },
    );
    const server = createMcpServer({
      services,
      metadata: TEST_MCP_SERVER_METADATA,
      traceTool,
    });

    const result = await registeredTool(server, "pkg_upgrade_review").handler(
      {
        registry: "npm",
        package_name: "express",
        current_version: "4.18.1",
        target_version: "4.18.2",
        format: "json",
      },
      undefined,
    );

    expect(result.isError).toBeUndefined();
    expect(traceTool).toHaveBeenCalledTimes(1);
    expect(
      services.packageIntelligenceService.packageUpgradeReview,
    ).toHaveBeenCalledTimes(1);
    expect(
      services.packageIntelligenceService.packageSummary,
    ).not.toHaveBeenCalled();
    expect(
      services.packageIntelligenceService.packageVulnerabilities,
    ).not.toHaveBeenCalled();
    expect(
      services.packageIntelligenceService.packageUpgradeDependencyProbe,
    ).not.toHaveBeenCalled();
  });

  it("function providers receive undefined extra deterministically", async () => {
    const server = new McpServer(TEST_MCP_SERVER_METADATA);
    const provider = mock(() => createTestServices());
    registerMcpTools(server, { services: provider });

    await registeredTool(server, "get_example").handler(
      { query: "python", format: "json" },
      undefined,
    );

    expect(provider).toHaveBeenCalledWith({ extra: undefined });
  });

  it("returns structured errors when function providers throw", async () => {
    const server = new McpServer(TEST_MCP_SERVER_METADATA);
    registerMcpTools(server, {
      services: () => {
        throw new Error("provider failed");
      },
    });

    const result = await registeredTool(server, "get_example").handler(
      { query: "python", format: "json" },
      undefined,
    );

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]?.text ?? "{}")).toEqual({
      error: "Failed to resolve MCP services: provider failed",
      code: "UNKNOWN",
      retryable: false,
    });
  });

  it("returns auth envelopes when function providers reject auth", async () => {
    const server = new McpServer(TEST_MCP_SERVER_METADATA);
    registerMcpTools(server, {
      services: () => Promise.reject(new AuthenticationError()),
    });

    const result = await registeredTool(server, "get_example").handler(
      { query: "python", format: "json" },
      undefined,
    );

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]?.text ?? "{}")).toEqual({
      error: "Authentication required.",
      code: "AUTH_REQUIRED",
      retryable: false,
      details: {
        action:
          "Run `githits login`, or set GITHITS_API_TOKEN, then retry this tool call.",
        authSource: "local",
      },
    });
  });

  it("adds unified search tools by default", () => {
    const services = createTestServices();

    const tools = getMcpToolDefinitions(services);
    const names = tools.map((tool) => tool.name);
    for (const name of [
      "get_example",
      "search",
      "search_status",
      "list",
      "read",
      "grep",
      "code_diff",
    ]) {
      expect(names).toContain(name);
    }
  });

  it("adds package_summary by default", () => {
    const services = createTestServices();

    const tools = getMcpToolDefinitions(services);
    expect(tools.map((tool) => tool.name)).toContain("list");
    expect(tools.map((tool) => tool.name)).not.toContain("code_files");
    expect(tools.map((tool) => tool.name)).not.toContain("docs_list");
    expect(tools.map((tool) => tool.name)).toContain("read");
    expect(tools.map((tool) => tool.name)).not.toContain("code_read");
    expect(tools.map((tool) => tool.name)).not.toContain("docs_read");
    expect(tools.map((tool) => tool.name)).toContain("pkg_info");
  });

  it("advertises package_summary with unified search", () => {
    const services = createTestServices();

    const names = getMcpToolDefinitions(services).map((t) => t.name);
    if (names.includes("pkg_info")) {
      expect(names).toContain("search");
      expect(names).toContain("search_status");
    }
  });

  it("adds package_vulnerabilities by default", () => {
    const services = createTestServices();

    const tools = getMcpToolDefinitions(services);
    expect(tools.map((tool) => tool.name)).toContain("pkg_vulns");
  });

  it("advertises package_summary and package_vulnerabilities together (shared predicate)", () => {
    const services = createTestServices();

    const names = getMcpToolDefinitions(services).map((t) => t.name);
    if (names.includes("pkg_info")) {
      expect(names).toContain("pkg_vulns");
    }
  });

  it("adds package_dependencies by default", () => {
    const services = createTestServices();

    const tools = getMcpToolDefinitions(services);
    expect(tools.map((tool) => tool.name)).toContain("pkg_deps");
  });

  it("advertises every package tool together (shared predicate covers deps too)", () => {
    const services = createTestServices();

    const names = getMcpToolDefinitions(services).map((t) => t.name);
    if (names.includes("pkg_info")) {
      expect(names).toContain("pkg_vulns");
      expect(names).toContain("pkg_deps");
    }
  });
});

describe("startMcpServer over stdio", () => {
  const modern = "2026-07-28";
  function wire(protocol: string) {
    const input = new PassThrough();
    const outputStream = new PassThrough();
    const output = createInterface({ input: outputStream });
    const clientInfo = { name: "test-client", version: "1.0.0" };
    const callClientInfo = { name: "request-client", version: "1.0.1" };
    let id = 0;
    async function call(
      method: string,
      params: Record<string, unknown> = {},
    ): Promise<{
      isError?: boolean;
      protocolVersion: string;
      capabilities: Record<string, unknown>;
      tools: { name: string }[];
      content: { text: string }[];
      skills: ListSkillsResult["skills"];
      skill: GetSkillResult["skill"];
      contents: { uri: string; mimeType: string; text: string }[];
    }> {
      const requestId = ++id;
      const reply = once(output, "line");
      input.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: requestId,
          method,
          params: {
            ...params,
            ...(protocol === modern
              ? {
                  _meta: {
                    ...(params._meta as object),
                    "io.modelcontextprotocol/protocolVersion": modern,
                    "io.modelcontextprotocol/clientCapabilities": {},
                    "io.modelcontextprotocol/clientInfo":
                      method === "tools/call" ? callClientInfo : clientInfo,
                  },
                }
              : {}),
          },
        })}\n`,
      );
      const [line] = await reply;
      const response = JSON.parse(line);
      expect(response.id).toBe(requestId);
      expect(response.error).toBeUndefined();
      return response.result;
    }

    return { input, outputStream, output, clientInfo, callClientInfo, call };
  }

  it.each([
    ["GITHITS_ENV", "invalid"],
    ["GITHITS_MCP_URL", "bad"],
    ["GITHITS_API_URL", "bad"],
    ["GITHITS_CODE_NAV_URL", "bad"],
    ["https_proxy", "proxy.corp:8080"],
  ] as const)(
    "keeps discovery and the local guide available with invalid %s",
    async (key, value) => {
      await withTestEnvVar("GITHITS_API_TOKEN", "test-mcp-token", () =>
        withTestEnvVar("https_proxy", "", () =>
          withTestEnvVar(key, value, async () => {
            const { input, outputStream, output, call } = wire(modern);
            const request = spyOn(globalThis, "fetch").mockRejectedValue(
              new Error("Unexpected request"),
            );
            try {
              const startup = await createMcpCommandStartup(
                { experimentalTools: true },
                { updateSkill: async () => {} },
              );
              await startMcpServer(startup.services, {
                ...startup,
                transport: new StdioServerTransport(input, outputStream),
              });
              expect(
                (await call("server/discover")).capabilities,
              ).toHaveProperty("tools");
              expect(
                (await call("tools/list")).tools.map((tool) => tool.name),
              ).toContain("get_example");
              const guide = await call("tools/call", {
                name: "quick_start",
                arguments: {},
              });
              expect(guide.content[0]?.text).toContain("## Choose a tool");
              const result = await call(
                "tools/call",
                key === "GITHITS_CODE_NAV_URL"
                  ? {
                      name: "pkg_info",
                      arguments: { target: "npm:express", format: "json" },
                    }
                  : {
                      name: "get_example",
                      arguments: { query: "fixture", format: "json" },
                    },
              );
              expect(result.isError).toBe(true);
              expect(JSON.parse(result.content[0]!.text).error).toContain(key);
              if (key !== "GITHITS_CODE_NAV_URL") {
                for (const progressToken of [undefined, 0]) {
                  const research = await call("tools/call", {
                    _meta: { progressToken },
                    name: "research",
                    arguments: { question: "fixture", format: "json" },
                  });
                  expect(research.isError).toBe(true);
                  expect(JSON.parse(research.content[0]!.text)).toMatchObject({
                    error: expect.stringContaining(key),
                    retryable: false,
                    code: "INVALID_ARGUMENT",
                  });
                }
              }
              expect(JSON.parse(result.content[0]!.text).code).toBe(
                "INVALID_ARGUMENT",
              );
              expect(request).not.toHaveBeenCalled();
            } finally {
              request.mockRestore();
              input.end();
              output.close();
            }
          }),
        ),
      );
    },
  );

  it.each([
    "2024-10-07",
    "2024-11-05",
    "2025-03-26",
    "2025-06-18",
    "2025-11-25",
    modern,
  ])("lists and calls tools with %s", async (protocol) => {
    const { input, outputStream, output, clientInfo, callClientInfo, call } =
      wire(protocol);
    const search = mock(async () => {
      throw new TermsAcceptanceRequiredError();
    });
    const traceTool: McpToolExecutionHook = mock(async (_name, run) => run());
    await startMcpServer(
      createTestServices({
        githitsService: createMockGitHitsService({ search }),
      }),
      {
        transport: new StdioServerTransport(input, outputStream),
        traceTool,
      },
    );
    try {
      if (protocol === modern) {
        const discover = await call("server/discover");
        expect(discover.capabilities).toHaveProperty("tools");
        expect(discover.capabilities.extensions).toMatchObject({
          "io.modelcontextprotocol/skills": {},
        });
        const canonical = await readFile(
          new URL("../../skills/githits-mcp/SKILL.md", import.meta.url),
        );
        const uri = "skill://githits-mcp/SKILL.md";
        const { skills } = await call("skills/list");
        expect(skills).toEqual([
          {
            uri,
            frontmatter: {
              name: "githits-mcp",
              description: expect.any(String),
            },
            resources: [
              {
                uri,
                digest: `sha256:${createHash("sha256").update(canonical).digest("hex")}`,
                size: canonical.length,
              },
            ],
          },
        ]);
        const { skill } = await call("skills/get", { uri });
        expect(skill).toEqual(skills[0]!);
        const { contents } = await call("resources/read", { uri });
        expect(contents).toEqual([
          { uri, mimeType: "text/markdown", text: canonical.toString("utf8") },
        ]);
        expect(traceTool).not.toHaveBeenCalled();
      } else {
        const initialized = await call("initialize", {
          protocolVersion: protocol,
          capabilities: {},
          clientInfo,
        });
        expect(initialized.protocolVersion).toBe(protocol);
        expect(initialized.capabilities).not.toHaveProperty("extensions");
        input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      }

      const catalog = await call("tools/list");
      expect(catalog.tools.map(({ name }) => name)).toEqual([
        ...EXPECTED_TOOL_NAMES,
      ]);
      const guide = await call("tools/call", {
        name: "quick_start",
        arguments: {},
      });
      expect(guide.content[0]?.text).toContain("## Choose a tool");
      const result = await call("tools/call", {
        name: "get_example",
        arguments: { query: "python", format: "json" },
      });
      expect(JSON.parse(result.content[0]?.text ?? "{}")).toEqual({
        error:
          "Terms acceptance required. Run `githits settings terms accept`, then retry.",
        code: "TERMS_ACCEPTANCE_REQUIRED",
        retryable: false,
        details: {
          action: "githits settings terms accept",
          termsUrl: "https://githits.com/legal/terms-of-service/",
          acceptanceUrl: "https://app.githits.com/settings/privacy",
        },
      });
      expect(search).toHaveBeenCalledTimes(1);
      expect(traceTool).toHaveBeenCalledWith(
        "get_example",
        expect.any(Function),
        protocol === modern ? callClientInfo : clientInfo,
      );
    } finally {
      input.end();
      output.close();
    }
  });

  it.each(
    [modern, "2025-11-25"].flatMap((protocol) =>
      [
        {
          progressToken: undefined,
          logLevel: undefined,
          expectNotice: protocol !== modern,
        },
        { progressToken: 0, logLevel: undefined, expectNotice: true },
        { progressToken: undefined, logLevel: "warning", expectNotice: false },
        { progressToken: 0, logLevel: "warning", expectNotice: true },
        { progressToken: undefined, logLevel: "info", expectNotice: true },
        { progressToken: undefined, logLevel: "error", expectNotice: false },
      ].map((scenario) => ({ protocol, ...scenario })),
    ),
  )(
    "delivers the typed timeout and appropriate keychain notice for %j",
    async ({ protocol, progressToken, logLevel, expectNotice }) => {
      const input = new PassThrough();
      const outputStream = new PassThrough();
      const output = createInterface({ input: outputStream });
      const lines = output[Symbol.asyncIterator]();
      const receive = async () => {
        const { done, value } = await lines.next();
        if (done) throw new Error("MCP server closed before replying.");
        return JSON.parse(value);
      };
      const services = createTestServices({
        packageIntelligenceService: createMockPackageIntelligenceService({
          packageVulnerabilities: async () => {
            const report = keychainWaitNotice.getStore();
            if (!report) throw new Error("Missing keychain notice scope.");
            report("Waiting for the fixture keychain. Approve the prompt.");
            report("Duplicate notice");
            report("Could not save the refreshed sign-in.", "warning");
            throw new KeychainReadTimeoutError();
          },
        }),
      });
      const meta =
        protocol === modern
          ? {
              "io.modelcontextprotocol/protocolVersion": modern,
              "io.modelcontextprotocol/clientCapabilities": {},
              ...(logLevel
                ? { "io.modelcontextprotocol/logLevel": logLevel }
                : {}),
            }
          : {};
      const send = (method: string, params: object, id: number): void => {
        input.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
        );
      };
      await startMcpServer(services, {
        transport: new StdioServerTransport(input, outputStream),
      });
      try {
        if (protocol === modern) {
          send("server/discover", { _meta: meta }, 1);
        } else {
          send(
            "initialize",
            {
              protocolVersion: protocol,
              capabilities: {},
              clientInfo: { name: "test", version: "1.0.0" },
            },
            1,
          );
        }
        expect((await receive()).result.capabilities.logging).toEqual({});
        if (protocol !== modern) {
          input.write(
            '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
          );
        }
        if (logLevel && protocol !== modern) {
          send("logging/setLevel", { _meta: meta, level: logLevel }, 2);
          expect((await receive()).result).toEqual({});
        }
        send(
          "tools/call",
          {
            name: "pkg_vulns",
            arguments: { target: "pypi:apsw@3.50.1.0", format: "json" },
            _meta: { ...meta, progressToken },
          },
          3,
        );
        if (expectNotice) {
          const notice = await receive();
          const message =
            "Waiting for the fixture keychain. Approve the prompt.";
          if (progressToken === undefined) {
            expect(notice.method).toBe("notifications/message");
            expect(notice.params).toMatchObject({
              level: "info",
              logger: "githits.keychain",
              data: message,
            });
          } else {
            expect(notice.method).toBe("notifications/progress");
            expect(notice.params).toMatchObject({
              progressToken,
              progress: 0,
              message,
            });
          }
        }
        if (logLevel !== "error" && (protocol !== modern || logLevel)) {
          expect(await receive()).toMatchObject({
            method: "notifications/message",
            params: {
              level: "warning",
              logger: "githits.auth",
              data: "Could not save the refreshed sign-in.",
            },
          });
        }
        const { id, result } = await receive();
        expect(id).toBe(3);
        expect(result.isError).toBe(true);
        expect(JSON.parse(result.content[0].text)).toMatchObject({
          code: "KEYCHAIN_TIMEOUT",
          error: expect.stringContaining("unlock the keychain, then retry"),
          retryable: true,
        });
      } finally {
        input.end();
        output.close();
      }
    },
  );

  it("sends modern progress and forwards cancellation to the service", async () => {
    const input = new PassThrough();
    const outputStream = new PassThrough();
    const output = createInterface({ input: outputStream });
    const entered = Promise.withResolvers<AbortSignal>();
    const finished = Promise.withResolvers<void>();
    const progress = new RelayReceiver({
      apiUrl: "https://fixture.invalid",
      auth: { kind: "caller", getToken: async () => undefined },
    });
    spyOn(progress, "begin").mockResolvedValue({
      headers: {},
      rejected: () => {},
      end: () => finished.resolve(),
    });
    const closeProgress = spyOn(progress, "close");
    const services = createTestServices({
      githitsService: createMockGitHitsService({
        search: async (_query, options) => {
          const signal = options?.signal;
          if (!signal) throw new Error("Missing request signal.");
          return new Promise((resolve) => {
            signal.addEventListener("abort", () => resolve("cancelled"), {
              once: true,
            });
            entered.resolve(signal);
          });
        },
      }),
    });
    const meta = {
      "io.modelcontextprotocol/protocolVersion": modern,
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const send = (method: string, params: object, id?: number): void => {
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    };
    await startMcpServer(services, {
      transport: new StdioServerTransport(input, outputStream),
      progress,
    });
    try {
      const discovery = once(output, "line");
      send("server/discover", { _meta: meta }, 1);
      expect(
        JSON.parse((await discovery)[0]).result.capabilities.tools,
      ).toBeDefined();
      const notification = once(output, "line");
      send(
        "tools/call",
        {
          name: "get_example",
          arguments: { query: "python" },
          _meta: { ...meta, progressToken: 0 },
        },
        2,
      );
      const event = JSON.parse((await notification)[0]);
      expect(event.method).toBe("notifications/progress");
      expect(event.params.progressToken).toBe(0);

      const signal = await entered.promise;
      send("notifications/cancelled", { requestId: 2, _meta: meta });
      await finished.promise;
      expect(signal.aborted).toBe(true);
    } finally {
      const eof = once(input, "end");
      input.end();
      await eof;
      output.close();
    }
    expect(closeProgress).toHaveBeenCalledTimes(1);
  });
});

describe("createMcpCommandStartup", () => {
  it.each(["", "Bad/value", " value ", "x".repeat(65), "value\n"])(
    "rejects an invalid session before dependency creation (%j)",
    async (value) => {
      const updateSkill = mock(async () => {});
      const previousSession = process.env.GITHITS_SESSION_ID;
      try {
        process.env.GITHITS_SESSION_ID = value;
        await expect(
          createMcpCommandStartup({}, { updateSkill }),
        ).rejects.toThrow(
          "Invalid GITHITS_SESSION_ID: expected [A-Za-z0-9_-]{1,64}.",
        );
        expect(updateSkill).not.toHaveBeenCalled();
      } finally {
        if (previousSession === undefined)
          delete process.env.GITHITS_SESSION_ID;
        else process.env.GITHITS_SESSION_ID = previousSession;
      }
    },
  );

  it("refreshes an unchanged existing skill before returning startup services", async () => {
    const isolated = await mkdtemp(join(tmpdir(), "githits-mcp-skill-start-"));
    const skillDir = join(isolated, ".agents", "skills", "githits-mcp");
    await mkdir(skillDir, { recursive: true });
    const target = join(skillDir, "SKILL.md");
    const profile = join(isolated, "gemini-profile");
    const customDir = join(profile, ".agents", "skills", "githits-mcp");
    await mkdir(customDir, { recursive: true });
    const custom = join(customDir, "SKILL.md");
    await writeFile(custom, history[0]?.content ?? "");
    await writeFile(target, history[0]?.content ?? "");
    try {
      await withTestEnvVar("GITHITS_API_TOKEN", "test-startup-token", () =>
        withTestEnvVar("GITHITS_DISABLE_SKILL_UPDATE", undefined, () =>
          withConfigHome(isolated, async () => {
            const startup = await withTestEnvVar(
              "GEMINI_CLI_HOME",
              profile,
              () => createMcpCommandStartup(),
            );
            expect(startup.services).toBeDefined();
            for (const path of [target, custom]) {
              expect(
                inspectSkillContent(await readFile(path, "utf8")),
              ).toMatchObject({ kind: "managed" });
            }
          }),
        ),
      );
    } finally {
      await rm(isolated, { recursive: true, force: true });
    }
  });

  it.each(["environment", "config"])(
    "%s opt-out preserves a legacy installed skill during startup",
    async (policy) => {
      const isolated = await mkdtemp(join(tmpdir(), "githits-mcp-opt-out-"));
      const skillDir = join(isolated, ".agents", "skills", "githits-mcp");
      await mkdir(skillDir, { recursive: true });
      const target = join(skillDir, "SKILL.md");
      const original = history[0]?.content ?? "";
      await writeFile(target, original);
      await mkdir(join(isolated, "githits"));
      await writeFile(
        join(isolated, "githits", "config.toml"),
        `[skills]\nauto_update = ${policy === "config" ? "false" : "true"}\n`,
      );
      const warnings: string[] = [];
      try {
        await withTestEnvVar("GITHITS_API_TOKEN", "test-startup-token", () =>
          withTestEnvVar(
            "GITHITS_DISABLE_SKILL_UPDATE",
            policy === "environment" ? "1" : undefined,
            () =>
              withConfigHome(isolated, async () => {
                await createMcpCommandStartup(
                  {},
                  { warn: (message) => warnings.push(message) },
                );
                expect(await readFile(target, "utf8")).toBe(original);
                expect(warnings).toEqual([]);
              }),
          ),
        );
      } finally {
        await rm(isolated, { recursive: true, force: true });
      }
    },
  );

  it("a maintenance policy parse failure never breaks env-token experimental startup", async () => {
    const isolated = await mkdtemp(join(tmpdir(), "githits-mcp-skill-policy-"));
    await mkdir(join(isolated, "githits"));
    await writeFile(join(isolated, "githits", "config.toml"), "[skills\n");
    const warnings: string[] = [];
    try {
      await withTestEnvVar("GITHITS_API_TOKEN", "test-startup-token", () =>
        withTestEnvVar("GITHITS_DISABLE_SKILL_UPDATE", undefined, () =>
          withConfigHome(isolated, async () => {
            const startup = await createMcpCommandStartup(
              { experimentalTools: true },
              { warn: (message) => warnings.push(message) },
            );
            expect(startup.experimentalPolicy.tools).toBe(true);
            expect(warnings).toEqual([
              "GitHits MCP skill maintenance skipped: cannot read skill update policy.",
            ]);
          }),
        ),
      );
    } finally {
      await rm(isolated, { recursive: true, force: true });
    }
  });

  it("warns on newer different guidance and stays silent on identical newer guidance", async () => {
    const isolated = await mkdtemp(join(tmpdir(), "githits-mcp-newer-"));
    const skillDir = join(isolated, ".agents", "skills", "githits-mcp");
    await mkdir(skillDir, { recursive: true });
    const target = join(skillDir, "SKILL.md");
    const source = await readFile(
      new URL("../../skills/githits-mcp/SKILL.md", import.meta.url),
      "utf8",
    );
    const warnings: string[] = [];
    try {
      await withTestEnvVar("GITHITS_API_TOKEN", "test-startup-token", () =>
        withTestEnvVar("GITHITS_DISABLE_SKILL_UPDATE", undefined, () =>
          withConfigHome(isolated, async () => {
            for (const payload of [history[0]?.content ?? "", source]) {
              const installed = renderManagedSkillContent(payload, "99.0.0");
              await writeFile(target, installed);
              await createMcpCommandStartup(
                {},
                { warn: (message) => warnings.push(message) },
              );
              expect(await readFile(target, "utf8")).toBe(installed);
            }
            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain("99.0.0");
            expect(warnings[0]).toContain("preserving the newer shared skill");
          }),
        ),
      );
    } finally {
      await rm(isolated, { recursive: true, force: true });
    }
  });

  it("validates ordinary startup before attempting skill maintenance", async () => {
    const isolated = await mkdtemp(
      join(tmpdir(), "githits-mcp-before-update-"),
    );
    await mkdir(join(isolated, "githits"));
    await writeFile(
      join(isolated, "githits", "config.toml"),
      "[experimental\n",
    );
    const updateSkill = mock(async () => {});
    try {
      await withConfigHome(isolated, async () => {
        await expect(
          createMcpCommandStartup({}, { updateSkill }),
        ).rejects.toThrow("is not valid TOML");
        expect(updateSkill).not.toHaveBeenCalled();
      });
    } finally {
      await rm(isolated, { recursive: true, force: true });
    }
  });

  it.each(["success", "throw", "reject", "warning-failure"])(
    "both startup routes connect after maintenance outcome %s",
    async (outcome) => {
      const isolated = await mkdtemp(join(tmpdir(), "githits-mcp-routes-"));
      const stdoutTTY = Object.getOwnPropertyDescriptor(
        process.stdout,
        "isTTY",
      );
      const events: string[] = [];
      const warnings: string[] = [];
      const warn = mock((message: string) => {
        warnings.push(message);
        if (outcome === "warning-failure") throw new Error("warning failed");
      });
      try {
        Object.defineProperty(process.stdout, "isTTY", {
          configurable: true,
          value: false,
        });
        await withTestEnvVar("GITHITS_API_TOKEN", "test-startup-token", () =>
          withConfigHome(isolated, async () => {
            for (const args of [["mcp", "start"], ["mcp"]]) {
              const program = new Command();
              registerMcpCommand(program, {
                createStartup: (options) =>
                  createMcpCommandStartup(options, {
                    updateSkill: (dependencies: McpSkillUpdateDependencies) => {
                      events.push("maintenance");
                      if (outcome === "throw")
                        throw new Error("private failure");
                      if (outcome === "reject")
                        return Promise.reject(new Error("private failure"));
                      if (outcome === "warning-failure")
                        dependencies.warn("Maintenance warning");
                      return Promise.resolve();
                    },
                    warn,
                  }),
                startServer: async () => {
                  events.push("connect");
                },
              });
              await program.parseAsync(["node", "test", ...args]);
            }
          }),
        );
        expect(events).toEqual([
          "maintenance",
          "connect",
          "maintenance",
          "connect",
        ]);
        expect(warn).toHaveBeenCalledTimes(outcome === "success" ? 0 : 2);
        expect(warnings.join(" ")).not.toContain("private failure");
      } finally {
        if (stdoutTTY)
          Object.defineProperty(process.stdout, "isTTY", stdoutTTY);
        else delete (process.stdout as { isTTY?: boolean }).isTTY;
        await rm(isolated, { recursive: true, force: true });
      }
    },
  );

  it("help and TTY instructions create no startup or maintenance", async () => {
    const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    const createStartup = mock(async () => {
      throw new Error("startup must not run");
    });
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      Object.defineProperty(process.stdout, "isTTY", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(process.stdin, "isTTY", {
        configurable: true,
        value: true,
      });
      for (const args of [
        ["mcp"],
        ["mcp", "--help"],
        ["mcp", "start", "--help"],
      ]) {
        const program = new Command()
          .exitOverride()
          .configureOutput({ writeOut: () => {}, writeErr: () => {} });
        registerMcpCommand(program, { createStartup });
        if (args.includes("--help"))
          await expect(
            program.parseAsync(["node", "test", ...args]),
          ).rejects.toMatchObject({ code: "commander.helpDisplayed" });
        else await program.parseAsync(["node", "test", ...args]);
      }
      const lines = stripVTControlCharacters(
        log.mock.calls.map(([line]) => line).join("\n"),
      ).split("\n");
      function example(host: string): unknown {
        const heading = lines.indexOf(host);
        expect(heading).toBeGreaterThan(-1);
        const json = lines
          .slice(heading + 1)
          .find((line) => line.trim().startsWith("{"));
        return JSON.parse(json ?? "");
      }
      expect(lines).toContain("  npx githits@latest init");
      expect(lines).toContain("  User: ~/.cursor/mcp.json");
      expect(lines).toContain("  Project: .cursor/mcp.json");
      expect(lines).toContain("  Sign in on desktop under Customize > MCPs.");
      expect(lines).toContain(
        "  For the TUI, check `grok inspect` for the server source before using /mcps.",
      );
      expect(lines).toContain(
        "  claude mcp add --transport stdio githits -- npx -y githits@latest mcp start",
      );
      expect(example("Grok Build (Cursor)")).toEqual({
        mcpServers: { GitHits: { url: "https://mcp.githits.com" } },
      });
      for (const [id, label] of [
        ["cursor", "Grok Build (Cursor)"],
        ["vscode", "VS Code"],
      ] as const) {
        const agent = agentDefinitions.find((entry) => entry.id === id);
        if (!agent) throw new Error(`Missing host ${id}`);
        const config = getAgentSetupConfig(
          agent,
          new FileSystemServiceImpl(),
          "project",
        );
        if (config?.method !== "config-file")
          throw new Error(`Missing project config for ${id}`);
        expect(
          classifyConfigSetupContent(config, JSON.stringify(example(label))),
        ).toBe("configured");
      }
      expect(lines).toContain("  Project: .vscode/mcp.json");
      expect(createStartup).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      for (const [stream, descriptor] of [
        [process.stdout, stdoutTTY],
        [process.stdin, stdinTTY],
      ] as const) {
        if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
        else delete (stream as { isTTY?: boolean }).isTTY;
      }
    }
  });

  it("policy warnings use stderr and still allow connection", async () => {
    const isolated = await mkdtemp(join(tmpdir(), "githits-mcp-warn-"));
    await mkdir(join(isolated, "githits"));
    await writeFile(
      join(isolated, "githits", "config.toml"),
      '[skills]\nauto_update = "private-value"\n',
    );
    const stderr = spyOn(console, "error").mockImplementation(() => {});
    const stdout = spyOn(console, "log").mockImplementation(() => {});
    const startServer = mock(async () => {});
    try {
      await withTestEnvVar("GITHITS_API_TOKEN", "test-startup-token", () =>
        withTestEnvVar("GITHITS_DISABLE_SKILL_UPDATE", undefined, () =>
          withConfigHome(isolated, async () => {
            const program = new Command();
            registerMcpCommand(program, { startServer });
            await program.parseAsync(["node", "test", "mcp", "start"]);
          }),
        ),
      );
      expect(startServer).toHaveBeenCalledTimes(1);
      expect(stderr).toHaveBeenCalledWith(
        "GitHits MCP skill maintenance skipped: cannot read skill update policy.",
      );
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
      stdout.mockRestore();
      await rm(isolated, { recursive: true, force: true });
    }
  });

  it("maps strict host settings into the neutral local policy", async () => {
    const xdgConfigHome = await mkdtemp(join(tmpdir(), "githits-mcp-policy-"));
    const configDir = join(xdgConfigHome, "githits");
    await mkdir(configDir, { recursive: true });
    await writeFile(
      join(configDir, "config.toml"),
      '[experimental]\ntools = true\nreport_tool_issues = "all"\n',
    );
    const previousToken = process.env.GITHITS_API_TOKEN;

    try {
      process.env.GITHITS_API_TOKEN = "test-mcp-startup-token";
      await withConfigHome(xdgConfigHome, async () => {
        const startup = await createMcpCommandStartup();
        expect(startup.experimentalPolicy).toEqual({
          tools: true,
        });
        expect(startup.services.resolveTargetService).toBeDefined();
        expect(startup.services.codeNavigationService.codeDiff).toBeDefined();
        expect(startup.services.agenticAskService).toBeDefined();
      });
    } finally {
      if (previousToken === undefined) delete process.env.GITHITS_API_TOKEN;
      else process.env.GITHITS_API_TOKEN = previousToken;
      await rm(xdgConfigHome, { recursive: true, force: true });
    }
  });

  it("consumes malformed config strictly only when local startup is created", async () => {
    const xdgConfigHome = await mkdtemp(join(tmpdir(), "githits-mcp-start-"));
    const configDir = join(xdgConfigHome, "githits");
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, "config.toml"), "[experimental\n");

    try {
      await withConfigHome(xdgConfigHome, async () => {
        await expect(createMcpCommandStartup()).rejects.toThrow(
          `Your GitHits settings file \`${join("~", "githits", "config.toml")}\` is not valid TOML`,
        );
      });
    } finally {
      await rm(xdgConfigHome, { recursive: true, force: true });
    }
  });

  it("keeps malformed shared TOML as an auth startup error under the override", async () => {
    const xdgConfigHome = await mkdtemp(
      join(tmpdir(), "githits-mcp-override-"),
    );
    const configDir = join(xdgConfigHome, "githits");
    await mkdir(configDir, { recursive: true });
    const configPath = join(configDir, "config.toml");
    const originalConfig = "[experimental\n";
    await writeFile(configPath, originalConfig);
    const previousToken = process.env.GITHITS_API_TOKEN;
    const previousStorage = process.env.GITHITS_AUTH_STORAGE;

    try {
      delete process.env.GITHITS_API_TOKEN;
      delete process.env.GITHITS_AUTH_STORAGE;
      await withConfigHome(xdgConfigHome, async () => {
        await expect(
          createMcpCommandStartup({ experimentalTools: true }),
        ).rejects.toThrow(
          `Your GitHits settings file \`${join("~", "githits", "config.toml")}\` is not valid TOML`,
        );
        expect(await Bun.file(configPath).text()).toBe(originalConfig);
      });
    } finally {
      if (previousToken === undefined) delete process.env.GITHITS_API_TOKEN;
      else process.env.GITHITS_API_TOKEN = previousToken;
      if (previousStorage === undefined)
        delete process.env.GITHITS_AUTH_STORAGE;
      else process.env.GITHITS_AUTH_STORAGE = previousStorage;
      await rm(xdgConfigHome, { recursive: true, force: true });
    }
  });

  it("bypasses only experimental validation while preserving file auth mode", async () => {
    const xdgConfigHome = await mkdtemp(
      join(tmpdir(), "githits-mcp-override-auth-"),
    );
    const configDir = join(xdgConfigHome, "githits");
    await mkdir(configDir, { recursive: true });
    const configPath = join(configDir, "config.toml");
    await writeFile(
      configPath,
      '[experimental]\ntools = "invalid"\n[auth]\nstorage = "file"\n',
    );
    const previousToken = process.env.GITHITS_API_TOKEN;
    const previousStorage = process.env.GITHITS_AUTH_STORAGE;

    try {
      delete process.env.GITHITS_API_TOKEN;
      delete process.env.GITHITS_AUTH_STORAGE;
      const telemetry: string[] = [];
      resetTelemetryCollectorForTests({
        env: { GITHITS_TELEMETRY: "1" },
        now: () => 0,
        write: (text) => telemetry.push(text),
      });
      await withConfigHome(xdgConfigHome, async () => {
        await expect(createMcpCommandStartup()).rejects.toThrow(
          `Invalid GitHits config at ${configPath}`,
        );
        const startup = await createMcpCommandStartup({
          experimentalTools: true,
        });
        expect(startup.experimentalPolicy).toEqual({
          tools: true,
        });
        expect(process.env.GITHITS_AUTH_STORAGE).toBeUndefined();
      });
      flushTelemetry(0);
      expect(telemetry.join(" ")).toContain("mode=file");

      process.env.GITHITS_AUTH_STORAGE = "invalid";
      await withConfigHome(xdgConfigHome, async () => {
        await expect(
          createMcpCommandStartup({ experimentalTools: true }),
        ).rejects.toThrow("`GITHITS_AUTH_STORAGE` must be");
      });
      expect(process.env.GITHITS_AUTH_STORAGE).toBe("invalid");
    } finally {
      if (previousToken === undefined) delete process.env.GITHITS_API_TOKEN;
      else process.env.GITHITS_API_TOKEN = previousToken;
      if (previousStorage === undefined)
        delete process.env.GITHITS_AUTH_STORAGE;
      else process.env.GITHITS_AUTH_STORAGE = previousStorage;
      resetTelemetryCollectorForTests({ env: {} });
      await rm(xdgConfigHome, { recursive: true, force: true });
    }
  });

  it("does not inherit a disabled host policy or retired reporting key", async () => {
    const xdgConfigHome = await mkdtemp(
      join(tmpdir(), "githits-mcp-override-policy-"),
    );
    const configDir = join(xdgConfigHome, "githits");
    await mkdir(configDir, { recursive: true });
    await writeFile(
      join(configDir, "config.toml"),
      '[experimental]\ntools = false\nreport_tool_issues = "all"\n',
    );
    const previousToken = process.env.GITHITS_API_TOKEN;
    const previousStorage = process.env.GITHITS_AUTH_STORAGE;

    try {
      delete process.env.GITHITS_API_TOKEN;
      delete process.env.GITHITS_AUTH_STORAGE;
      await withConfigHome(xdgConfigHome, async () => {
        const startup = await createMcpCommandStartup({
          experimentalTools: true,
        });
        expect(startup.experimentalPolicy).toEqual({
          tools: true,
        });
      });
    } finally {
      if (previousToken === undefined) delete process.env.GITHITS_API_TOKEN;
      else process.env.GITHITS_API_TOKEN = previousToken;
      if (previousStorage === undefined)
        delete process.env.GITHITS_AUTH_STORAGE;
      else process.env.GITHITS_AUTH_STORAGE = previousStorage;
      await rm(xdgConfigHome, { recursive: true, force: true });
    }
  });

  it("maps the hidden experimental override through mcp start", async () => {
    const startupOptions: Array<CreateMcpCommandStartupOptions | undefined> =
      [];
    const dependencies: McpCommandRegistrationDependencies = {
      createStartup: async (options) => {
        startupOptions.push(options);
        return {
          services: createTestServices(),
          experimentalPolicy: {
            tools: options?.experimentalTools === true,
          },
          traceTool: (_tool, run) => run(),
        };
      },
      startServer: async () => {},
    };

    const explicit = new Command();
    let explicitHelp = "";
    explicit.configureOutput({
      writeOut: (value) => {
        explicitHelp += value;
      },
      writeErr: (value) => {
        explicitHelp += value;
      },
    });
    explicit.exitOverride();
    registerMcpCommand(explicit, dependencies);
    await explicit.parseAsync([
      "node",
      "test",
      "mcp",
      "start",
      "--experimental-tools",
    ]);
    expect(startupOptions).toEqual([{ experimentalTools: true }]);
    expect(explicitHelp).not.toContain("experimental-tools");

    const normal = new Command();
    let normalHelp = "";
    normal.configureOutput({
      writeOut: (value) => {
        normalHelp += value;
      },
      writeErr: (value) => {
        normalHelp += value;
      },
    });
    normal.exitOverride();
    registerMcpCommand(normal, dependencies);
    await normal.parseAsync(["node", "test", "mcp", "start"]);
    expect(startupOptions).toEqual([{ experimentalTools: true }, undefined]);
    expect(normalHelp).not.toContain("experimental-tools");
  });

  it("does not advertise the session override in mcp or root help", async () => {
    for (const args of [
      ["mcp", "--help"],
      ["mcp", "start", "--help"],
      ["--help"],
    ]) {
      const program = new Command();
      let output = "";
      program.configureOutput({
        writeOut: (value) => {
          output += value;
        },
        writeErr: (value) => {
          output += value;
        },
      });
      program.exitOverride();
      registerMcpCommand(program);
      await expect(
        program.parseAsync(["node", "test", ...args]),
      ).rejects.toMatchObject({ code: "commander.helpDisplayed" });
      expect(output).not.toContain("experimental-tools");
      expect(output).not.toContain("instruction-mode");
    }
  });

  it("keeps mcp help from creating local startup dependencies", async () => {
    const xdgConfigHome = await mkdtemp(join(tmpdir(), "githits-mcp-help-"));
    const configDir = join(xdgConfigHome, "githits");
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, "config.toml"), "[experimental\n");

    try {
      await withConfigHome(xdgConfigHome, async () => {
        const program = new Command();
        program.configureOutput({
          writeOut: () => {},
          writeErr: () => {},
        });
        program.exitOverride();
        registerMcpCommand(program);

        await expect(
          program.parseAsync(["node", "test", "mcp", "--help"]),
        ).rejects.toMatchObject({ code: "commander.helpDisplayed" });
      });
    } finally {
      await rm(xdgConfigHome, { recursive: true, force: true });
    }
  });
});

describe("MCP session validation in a real CLI process", () => {
  it.each([
    { args: ["mcp"], startsServer: true },
    { args: ["mcp", "start"], startsServer: true },
    { args: ["--help"], startsServer: false },
    { args: ["mcp", "start", "--help"], startsServer: false },
  ])(
    "validates configuration only when starting MCP (%j)",
    async ({ args, startsServer }) => {
      const configHome = await mkdtemp(
        join(tmpdir(), "githits-session-start-"),
      );
      const configHomeKey =
        process.platform === "win32" ? "APPDATA" : "XDG_CONFIG_HOME";
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        [configHomeKey]: configHome,
        GITHITS_SESSION_ID: "ShouldNeverBeEchoed/bad",
        GITHITS_ENV: "invalid-selector",
        GITHITS_AUTH_STORAGE: "file",
        GITHITS_DISABLE_UPDATE_CHECK: "1",
        GITHITS_DEBUG: "",
        NO_COLOR: "1",
      };
      delete env.GITHITS_API_TOKEN;
      const child = Bun.spawn(
        [process.execPath, "run", "src/cli.ts", ...args],
        {
          cwd: process.cwd(),
          env,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      try {
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        if (startsServer) {
          expect(exitCode).toBe(1);
          expect(stdout).toBe("");
          expect(stderr.trim()).toBe(
            "Invalid GITHITS_SESSION_ID: expected [A-Za-z0-9_-]{1,64}.",
          );
        } else {
          expect(exitCode).toBe(0);
          expect(stdout).toContain("Usage:");
          expect(stderr).toBe("");
        }
      } finally {
        await rm(configHome, { recursive: true, force: true });
      }
    },
  );
});

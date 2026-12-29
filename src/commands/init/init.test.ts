import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { getSystemErrorMap } from "node:util";
import { ServiceUrlConfigError } from "@githits/core-internal";
import { ExitPromptError } from "@inquirer/core";
import { Command } from "commander";
import { version } from "../../../package.json";
import { OAuthResponseError } from "../../services/auth-service.js";
import type {
  ExecOptions,
  ExecResult,
  ExecService,
} from "../../services/exec-service.js";
import {
  FileSystemServiceImpl,
  InvalidUtf8Error,
} from "../../services/filesystem-service.js";
import { KeychainReadTimeoutError } from "../../services/keyring-service.js";
import { AuthStorageLockTimeoutError } from "../../services/locked-auth-storage.js";
import { renderManagedSkillContent } from "../../services/mcp-skill-content.js";
import { AuthStoragePolicyError } from "../../services/mode-aware-file-auth-storage.js";
import type {
  ConfirmChoice,
  PromptService,
  SelectChoice,
} from "../../services/prompt-service.js";
import {
  createMockExecService as createBaseMockExecService,
  createMockAuthService,
  createMockAuthStorage,
  createMockBrowserService,
  createMockFileSystemService,
  createMockPromptService,
  createValidTokenData,
  defaultClientRegistration,
} from "../../services/test-helpers.js";
import { TokenManager } from "../../services/token-manager.js";
import type { LoginDependencies } from "../login.js";
import { PI_ADAPTER_INSTALL } from "./agent-definitions.js";
import {
  GITHITS_GUIDANCE_BLOCK,
  GITHITS_GUIDANCE_MARKER,
  GITHITS_SKILL_CATALOG,
  readSkillSourceFiles,
} from "./guidance-assets.js";
import {
  createInitLoginDependencies,
  type InitLoginDependencyOptions,
  initAction,
  initUninstallAction,
  registerInitCommand,
} from "./init.js";
import { isolateInitHomes } from "./test-helpers.js";

const CLAUDE_USER_CONFIG_PATH = "/home/test/.claude.json";
const CLAUDE_USER_CONFIG = JSON.stringify({
  mcpServers: {
    githits: {
      command: "npx",
      args: ["-y", "githits@latest", "mcp", "start"],
    },
  },
});
const CLAUDE_NON_CANONICAL_USER_CONFIG = JSON.stringify({
  mcpServers: {
    githits: {
      command: "custom",
      args: ["--pinned"],
    },
  },
});
const CODEX_CONFIGURED_OUTPUT = JSON.stringify({
  name: "githits",
  enabled: true,
  transport: { type: "stdio", command: "custom", args: ["--pinned"] },
});
const CODEX_MISSING_OUTPUT = "Error: No MCP server named 'githits' found.\n";

/** Suppress console.log during tests */
let logSpy: ReturnType<typeof spyOn>;
let errorSpy: ReturnType<typeof spyOn>;
let originalExitCode: string | number | null | undefined;
let originalPlatform: NodeJS.Platform;
let restoreHomes: () => void;

beforeEach(() => {
  restoreHomes = isolateInitHomes();
  originalExitCode = process.exitCode;
  process.exitCode = 0;
  originalPlatform = process.platform;
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: "linux",
  });
  logSpy = spyOn(console, "log").mockImplementation(() => {});
  errorSpy = spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  logSpy.mockRestore();
  errorSpy.mockRestore();
  restoreHomes();
  process.exitCode = originalExitCode;
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: originalPlatform,
  });
});

/** Create mock login deps that report already authenticated */
function createAlreadyAuthLoginDeps(): () => Promise<LoginDependencies> {
  return mock(() =>
    Promise.resolve({
      authService: createMockAuthService(),
      authStorage: createMockAuthStorage({
        loadTokens: mock(() =>
          Promise.resolve(
            createValidTokenData({
              expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            }),
          ),
        ),
      }),
      browserService: createMockBrowserService(),
      mcpUrl: "https://mcp.githits.com",
    }),
  );
}

function createUnauthLoginDeps(): () => Promise<
  LoginDependencies & { hasValidToken: boolean }
> {
  return mock(() =>
    Promise.resolve({
      authService: createMockAuthService(),
      authStorage: createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(null)),
      }),
      browserService: createMockBrowserService(),
      mcpUrl: "https://mcp.githits.com",
      hasValidToken: false,
    }),
  );
}

function readCanonicalSkillFiles(skillRoot: string): Record<string, string> {
  return Object.fromEntries(
    GITHITS_SKILL_CATALOG.flatMap((skill) => [
      [
        `${skillRoot}/${skill.name}/SKILL.md`,
        skill.name === "githits-mcp"
          ? renderManagedSkillContent(
              readFileSync(join(process.cwd(), ...skill.relativePath), "utf8"),
              version,
            )
          : readFileSync(join(process.cwd(), ...skill.relativePath), "utf8"),
      ],
      ...skill.references.map((reference) => [
        `${skillRoot}/${skill.name}/${reference}`,
        readFileSync(
          join(process.cwd(), ...skill.relativePath.slice(0, -1), reference),
          "utf8",
        ),
      ]),
    ]),
  );
}

function createProjectGuidanceOnlyFiles(): Record<string, string> {
  return {
    ...readCanonicalSkillFiles("/repo/.agents/skills"),
    "/repo/AGENTS.md": [
      "Existing",
      "",
      GITHITS_GUIDANCE_MARKER,
      GITHITS_GUIDANCE_BLOCK,
      GITHITS_GUIDANCE_MARKER,
      "",
    ].join("\n"),
  };
}

/**
 * Create a FileSystemService mock that detects specific agents
 * and optionally has config files with content.
 */
function createFsWithDetection(
  detectedDirs: string[],
  configFiles: Record<string, string> = {},
) {
  const skillSourceContents = new Map(
    GITHITS_SKILL_CATALOG.flatMap((skill) => {
      return ["SKILL.md", ...skill.references].map(
        (relativePath): [string, string] => {
          const sourcePath = join(
            process.cwd(),
            ...skill.relativePath.slice(0, -1),
            relativePath,
          ).replaceAll("\\", "/");
          return [sourcePath, readFileSync(sourcePath, "utf8")];
        },
      );
    }),
  );
  return createMockFileSystemService({
    getHomeDir: mock(() => "/home/test"),
    joinPath: mock((...segments: string[]) => segments.join("/")),
    isDirectory: mock(async (path: string) => detectedDirs.includes(path)),
    // Targets use POSIX fixtures; packaged sources use the runner's native paths.
    getDirname: mock((path: string) =>
      posix.dirname(path.replaceAll("\\", "/")),
    ),
    ensureDir: mock(() => Promise.resolve()),
    readFile: mock(async (path: string) => {
      const normalizedPath = path.replaceAll("\\", "/");
      const skillSource = skillSourceContents.get(normalizedPath);
      if (skillSource !== undefined) {
        return skillSource;
      }
      if (path in configFiles) {
        return configFiles[path]!;
      }
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }),
    exists: mock(async (path: string) => path in configFiles),
    atomicWriteFile: mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }),
  });
}

function createAgentSelectionPromptService(agentId: string): PromptService {
  return createMockPromptService({
    checkbox: mock(<T>(_message: string, choices: { value: T }[]) =>
      Promise.resolve(
        choices
          .map((choice) => choice.value)
          .filter(
            (value): value is T => (value as { id?: string }).id === agentId,
          ),
      ),
    ) as PromptService["checkbox"],
  });
}

function createLocalFirstPromptService(
  impl: Partial<PromptService> = {},
): PromptService {
  const promptService = createMockPromptService(impl);
  const select = promptService.select;

  return {
    ...promptService,
    select: mock(
      <T>(message: string, choices: SelectChoice<T>[], defaultValue?: T) => {
        const hasRemoteGuided = choices.some(
          (choice) => choice.value === ("remote-guided" as T),
        );
        const hasMcpGuided = choices.some(
          (choice) => choice.value === ("mcp-guided" as T),
        );
        if (hasRemoteGuided && hasMcpGuided) {
          return Promise.resolve("mcp-guided" as T);
        }
        return select(message, choices, defaultValue);
      },
    ) as PromptService["select"],
  };
}

/** Helper to extract log output as string array */
function getLogOutput(): string[] {
  return (logSpy.mock.calls as unknown[][]).map((c) => String(c[0] ?? ""));
}

function getErrorOutput(): string[] {
  return (errorSpy.mock.calls as unknown[][]).map((c) => String(c[0] ?? ""));
}

function normalizeHumanOutput(logCalls: string[] = getLogOutput()): string {
  return logCalls.join("\n").replace(/\s+/g, " ");
}

function expectCursorRemoteNextSteps(logCalls: string[]): void {
  const output = normalizeHumanOutput(logCalls);
  expect(logCalls.some((msg) => msg.includes("Next Steps"))).toBe(true);
  expect(
    logCalls.some((msg) =>
      [
        "Grok Build (Cursor)",
        "Complete sign-in in Grok Build (Cursor):",
      ].includes(msg.trim()),
    ),
  ).toBe(true);
  expect(output).toContain(
    "open Customize > MCPs, select GitHits and follow the sign-in prompts",
  );
  expect(logCalls.some((msg) => msg.trim() === "agent mcp login GitHits")).toBe(
    true,
  );
  expect(output).toContain("TROUBLESHOOTING.md");
  expect(output).not.toContain("agent mcp list");
  expect(output).not.toContain("Verify with:");
  expect(output).not.toContain("GitHits is ready");
}

function expectAuthNotCheckedNextSteps(logCalls: string[]): void {
  expect(logCalls.some((msg) => msg.includes("Sign-in was not checked"))).toBe(
    true,
  );
  expect(
    logCalls.some((msg) => msg.includes("npx -y githits@latest login")),
  ).toBe(true);
}

function createProjectScopeSelectMock(): PromptService["select"] {
  return mock(
    async <T>(_message: string, choices: Array<{ value: T }>): Promise<T> => {
      const projectChoice = choices.find(
        (choice) => choice.value === "project",
      );
      return projectChoice?.value ?? choices[0]!.value;
    },
  ) as PromptService["select"];
}

function createSelectAllCheckboxMock(): PromptService["checkbox"] {
  return mock(
    async <T>(_message: string, choices: Array<{ value: T }>): Promise<T[]> =>
      choices.map((choice) => choice.value),
  ) as PromptService["checkbox"];
}

function lookupCommandFor(platform: string = process.platform): string {
  return platform === "win32" ? "where" : "which";
}

function createMockExecService(impl: Partial<ExecService> = {}): ExecService {
  const service = createBaseMockExecService(impl);
  const originalExec = service.exec.bind(service);
  service.exec = mock(
    async (
      command: string,
      args: string[],
      options?: ExecOptions,
    ): Promise<ExecResult> => {
      if (command === "codex" && args.length === 1 && args[0] === "--version") {
        return { exitCode: 0, stdout: "codex 1.0.0\n", stderr: "" };
      }
      return originalExec(command, args, options);
    },
  );
  return service;
}

describe("init filesystem fixture", () => {
  it("reads Windows packaged references alongside POSIX mock targets", async () => {
    const directory = win32.join("C:\\", "package", "skills", "githits-code");
    const sourcePath = win32.join(directory, "SKILL.md");
    const referencePath = win32.join(
      directory,
      "references",
      "code-and-docs.md",
    );
    const fs = createFsWithDetection([], {
      [sourcePath]: "Skill\n",
      [referencePath.replaceAll("\\", "/")]: "Reference\n",
    });

    await expect(
      readSkillSourceFiles(
        {
          method: "skill",
          skillName: "githits-code",
          sourcePath,
          targetPath: "/home/test/.agents/skills/githits-code/SKILL.md",
        },
        fs,
      ),
    ).resolves.toEqual([
      { relativePath: "SKILL.md", content: "Skill\n" },
      { relativePath: "references/code-and-docs.md", content: "Reference\n" },
    ]);
  });
});

describe("initAction", () => {
  it("prints agent-safe guidance without side effects in non-interactive mode", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const execService = createMockExecService();
    const promptService = createMockPromptService();
    const createLoginDeps = mock(() =>
      Promise.resolve({} as LoginDependencies),
    );

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps,
        isInteractive: false,
      },
    );

    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("non-interactive"))).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("npx -y githits@latest init --detect-agents"),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("githits init -y"))).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("GitHits queries and public package"),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("is an outbound write"))).toBe(
      false,
    );
    const reviewIndex = logCalls.findIndex((msg) =>
      msg.includes("Show this install review"),
    );
    const approvalIndex = logCalls.findIndex((msg) =>
      msg.includes("Ask which tools should receive"),
    );
    expect(reviewIndex).toBeGreaterThanOrEqual(0);
    expect(approvalIndex).toBeGreaterThan(reviewIndex);
    expect(
      logCalls.some((msg) =>
        msg.includes("--detect-agents --no-guidance --json"),
      ),
    ).toBe(true);
    const stagedCommands = logCalls.filter((msg) =>
      msg.includes("npx -y githits@latest init"),
    );
    expect(stagedCommands.length).toBeGreaterThan(0);
    expect(
      stagedCommands.every((command) => command.includes("--no-guidance")),
    ).toBe(true);
    expect(promptService.select).not.toHaveBeenCalled();
    expect(promptService.checkbox).not.toHaveBeenCalled();
    expect(execService.exec).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(createLoginDeps).not.toHaveBeenCalled();
  });

  it("keeps non-interactive staged commands guided by default", async () => {
    await initAction(
      {},
      {
        fileSystemService: createFsWithDetection([]),
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        isInteractive: false,
      },
    );

    const stagedCommands = getLogOutput().filter((msg) =>
      msg.includes("npx -y githits@latest init"),
    );
    expect(stagedCommands.length).toBeGreaterThan(0);
    expect(
      stagedCommands.every((command) => !command.includes("--no-guidance")),
    ).toBe(true);
  });

  for (const yes of [false, true]) {
    it(`keeps project-only instructions without a terminal (yes=${yes})`, async () => {
      await initAction(
        { yes, project: true, remote: true, guidance: false },
        {
          fileSystemService: createFsWithDetection([]),
          promptService: createMockPromptService(),
          execService: createMockExecService(),
          isInteractive: false,
        },
      );
      const lines = yes ? getErrorOutput() : getLogOutput();
      expect(lines.join(" ")).not.toMatch(
        /user-level install|this user account|any repo or package/,
      );
      const commands = lines.filter((line) =>
        line.includes("npx -y githits@latest init"),
      );
      expect(commands).toHaveLength(3);
      expect(commands[2]).toContain(
        "--detect-agents --remote --no-guidance --json",
      );
      for (const line of commands)
        expect(line).toMatch(
          /init --project --(?:detect-agents|install-agents <ids>) --remote --no-guidance/,
        );
    });
  }

  it("rejects non-interactive --yes before scan, writes, or auth", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const execService = createMockExecService();
    const promptService = createMockPromptService();
    const createLoginDeps = mock(() =>
      Promise.resolve({} as LoginDependencies),
    );

    await initAction(
      { yes: true, guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps,
        isInteractive: false,
      },
    );

    expect(process.exitCode).toBe(1);
    expect(getErrorOutput().some((msg) => msg.includes("--yes"))).toBe(true);
    const stagedCommands = getErrorOutput().filter((msg) =>
      msg.includes("npx -y githits@latest init"),
    );
    expect(stagedCommands.length).toBeGreaterThan(0);
    expect(
      stagedCommands.every((command) => command.includes("--no-guidance")),
    ).toBe(true);
    expect(promptService.select).not.toHaveBeenCalled();
    expect(promptService.checkbox).not.toHaveBeenCalled();
    expect(execService.exec).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(createLoginDeps).not.toHaveBeenCalled();
  });

  it("detects agents without writing config or authenticating", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const execService = createMockExecService();
    const createLoginDeps = mock(() =>
      Promise.resolve({} as LoginDependencies),
    );

    await initAction(
      { detectAgents: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        createLoginDeps,
      },
    );

    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("Detected tools"))).toBe(true);
    expect(logCalls.some((msg) => msg.includes("cursor"))).toBe(true);
    expect(logCalls.some((msg) => msg.includes("needs setup"))).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("GitHits queries and public package"),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("is an outbound write"))).toBe(
      false,
    );
    expect(
      logCalls.some((msg) =>
        msg.includes("--install-agents cursor --no-guidance"),
      ),
    ).toBe(true);
    const installCommand = logCalls.find((msg) =>
      msg.includes("--install-agents cursor --no-guidance"),
    );
    expect(installCommand).not.toContain("--json");
    expect(
      logCalls.some((msg) =>
        msg.includes("--detect-agents --no-guidance --json"),
      ),
    ).toBe(true);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(createLoginDeps).not.toHaveBeenCalled();
  });

  it("prints no-tools guidance when staged detection finds no agents", async () => {
    const fs = createFsWithDetection([]);

    await initAction(
      { detectAgents: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("No supported AI coding tools")),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("already configured for detected")),
    ).toBe(false);
    expect(logCalls.some((msg) => msg.includes("Install review"))).toBe(false);
    expect(
      logCalls.some((msg) =>
        msg.includes("GitHits queries and public package"),
      ),
    ).toBe(false);
  });

  it("warns agents not to run init yes when detected tools are configured", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });

    await initAction(
      { detectAgents: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) =>
        msg.includes("No detected tools need MCP or guidance setup"),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("githits init -y"))).toBe(true);
    expect(logCalls.some((msg) => msg.includes("verification step"))).toBe(
      true,
    );
    expect(
      logCalls.some((msg) =>
        msg.includes("GitHits queries and public package"),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("supporting guidance was not requested"),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("requested supporting guidance is already configured"),
      ),
    ).toBe(false);
  });

  it("emits JSON for agent detection", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);

    await initAction(
      { detectAgents: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createUnauthLoginDeps(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.mode).toBe("detect-agents");
    expect(payload.scope).toBe("user");
    expect(payload.installableIds).toContain("cursor");
    expect(payload.suggestedCommand).toBe(
      "npx -y githits@latest init --install-agents cursor --json",
    );
    expect(payload.instructions).toContain(
      "Do not run `githits init -y` or `githits init --yes` unless the user explicitly asks to configure every detected tool.",
    );
    expect(payload.instructions).toContain(
      "Do not run init again after a successful --install-agents run; verify with npx -y githits@latest init --detect-agents --json instead.",
    );
    const reviewIndex = payload.instructions.findIndex((instruction: string) =>
      instruction.includes("Before asking for install approval"),
    );
    const queryDisclosureIndex = payload.instructions.findIndex(
      (instruction: string) =>
        instruction.includes("GitHits queries and public package"),
    );
    const localWorkspaceIndex = payload.instructions.findIndex(
      (instruction: string) =>
        instruction.includes("does not upload your local workspace"),
    );
    const newSessionIndex = payload.instructions.findIndex(
      (instruction: string) =>
        instruction.includes("open a new coding agent session"),
    );
    const approvalIndex = payload.instructions.findIndex(
      (instruction: string) =>
        instruction.includes("Ask which actionable tools should receive"),
    );
    expect(reviewIndex).toBeGreaterThanOrEqual(0);
    expect(queryDisclosureIndex).toBeGreaterThan(reviewIndex);
    expect(localWorkspaceIndex).toBeGreaterThan(queryDisclosureIndex);
    expect(newSessionIndex).toBeGreaterThan(localWorkspaceIndex);
    expect(approvalIndex).toBeGreaterThan(newSessionIndex);
    expect(JSON.stringify(payload.instructions)).not.toContain("--no-guidance");
  });

  it("preserves --no-guidance in staged detect follow-up commands", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);

    await initAction(
      { detectAgents: true, json: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.suggestedCommand).toBe(
      "npx -y githits@latest init --install-agents cursor --no-guidance --json",
    );
    expect(payload.instructions).toContain(
      "Do not run init again after a successful --install-agents run; verify with npx -y githits@latest init --detect-agents --no-guidance --json instead.",
    );
  });

  it("does not emit Cursor OAuth guidance while staged targets await selection", async () => {
    const fs = createFsWithDetection([
      "/home/test/.cursor",
      "/home/test/.codeium/windsurf",
    ]);

    await initAction(
      { detectAgents: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.actionableIds).toContain("cursor");
    expect(JSON.stringify(payload.instructions)).not.toContain(
      "Grok Build manages sign-in for hosted GitHits",
    );
    expect(JSON.stringify(payload.instructions)).not.toContain("agent mcp");
  });

  it("reports guidance-only repair as actionable without changing installableIds", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });

    await initAction(
      { detectAgents: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    const cursor = payload.agents.find(
      (agent: { id: string }) => agent.id === "cursor",
    );
    expect(cursor.status).toBe("already_configured");
    expect(cursor.guidanceStatus).toBe("needs_setup");
    expect(payload.installableIds).toEqual([]);
    expect(payload.actionableIds).toEqual(["cursor"]);
    expect(payload.guidanceRequested).toBe(true);
    expect(payload.suggestedCommand).toBe(
      "npx -y githits@latest init --install-agents cursor --json",
    );
  });

  it("reports fully configured MCP and guidance as not actionable", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
      ...readCanonicalSkillFiles("/home/test/.claude/skills"),
      "/home/test/.claude/CLAUDE.md": [
        GITHITS_GUIDANCE_MARKER,
        GITHITS_GUIDANCE_BLOCK,
        GITHITS_GUIDANCE_MARKER,
      ].join("\n"),
    });

    await initAction(
      { detectAgents: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    const cursor = payload.agents.find(
      (agent: { id: string }) => agent.id === "cursor",
    );
    expect(cursor.guidanceStatus).toBe("already_configured");
    expect(payload.installableIds).toEqual([]);
    expect(payload.actionableIds).toEqual([]);
    expect(payload.suggestedCommand).toBeNull();
    const reviewLeadIn = payload.instructions.indexOf(
      "Before authentication, show the user this install review:",
    );
    const configuredInstruction = payload.instructions.indexOf(
      "Tell the user that requested supporting guidance is already configured for tools with verified guidance targets.",
    );
    expect(reviewLeadIn).toBeGreaterThanOrEqual(0);
    expect(configuredInstruction).toBeGreaterThan(reviewLeadIn);
    expect(payload.instructions).toEqual(
      expect.arrayContaining([
        "GitHits queries and public package, repository, and documentation targets are sent to GitHits services for processing.",
        "Setup does not upload your local workspace.",
        "After setup, open a new coding agent session to load any changes. You do not need to restart the terminal or machine.",
      ]),
    );
    expect(payload.instructions).toContain(
      "Do not ask the user to choose actionable IDs.",
    );
    expect(payload.instructions).toContain(
      "Grok Build manages sign-in for hosted GitHits at https://mcp.githits.com.",
    );
    expect(
      payload.instructions.some((instruction: string) =>
        instruction.includes("agent mcp list-tools GitHits"),
      ),
    ).toBe(true);
  });

  it("deduplicates shared guidance checks across detected tools", async () => {
    const cursorMcpConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          url: "https://mcp.githits.com",
        },
      },
    });
    const qwenMcpConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.qwen"],
      {
        "/home/test/.cursor/mcp.json": cursorMcpConfig,
        "/home/test/.qwen/settings.json": qwenMcpConfig,
        ...readCanonicalSkillFiles("/home/test/.agents/skills"),
      },
    );

    await initAction(
      { detectAgents: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const targetReads = (fs.readFile as ReturnType<typeof mock>).mock.calls;
    for (const skill of GITHITS_SKILL_CATALOG) {
      const targetPath = `/home/test/.agents/skills/${skill.name}/SKILL.md`;
      expect(targetReads.filter(([path]) => path === targetPath)).toHaveLength(
        1,
      );
    }
  });

  it("does not make missing guidance actionable with --no-guidance", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });

    await initAction(
      { detectAgents: true, json: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    const cursor = payload.agents.find(
      (agent: { id: string }) => agent.id === "cursor",
    );
    expect(cursor.guidanceStatus).toBe("not_requested");
    expect(payload.guidanceRequested).toBe(false);
    expect(payload.actionableIds).toEqual([]);
    expect(payload.instructions).toContain(
      "Tell the user that GitHits MCP is already configured for detected tools.",
    );
    expect(payload.instructions).toContain(
      "Tell the user that supporting guidance was not requested.",
    );
    expect(JSON.stringify(payload.instructions)).not.toContain(
      "requested supporting guidance is already configured",
    );
  });

  it("reports detected tools without guidance targets as not supported", async () => {
    const fs = createFsWithDetection([]);

    await initAction(
      { detectAgents: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService({
          exec: mock(async (command: string, args: string[]) => ({
            exitCode: command === lookupCommandFor() && args[0] === "q" ? 0 : 1,
            stdout: "",
            stderr: "",
          })),
        }),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    const amazonQ = payload.agents.find(
      (agent: { id: string }) => agent.id === "amazon-q-cli",
    );
    expect(amazonQ.status).toBe("needs_setup");
    expect(amazonQ.guidanceStatus).toBe("not_supported");
    expect(payload.actionableIds).toContain("amazon-q-cli");
  });

  it("does not claim unsupported guidance is configured in no-action detection", async () => {
    const fs = createFsWithDetection([], {
      "/home/test/.aws/amazonq/mcp.json": JSON.stringify({
        mcpServers: {
          githits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
    });

    await initAction(
      { detectAgents: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService({
          exec: mock(async (command: string, args: string[]) => ({
            exitCode: command === lookupCommandFor() && args[0] === "q" ? 0 : 1,
            stdout: "",
            stderr: "",
          })),
        }),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.actionableIds).toEqual([]);
    expect(payload.instructions).toContain(
      "Tell the user that some detected tools do not have a verified supporting-guidance target.",
    );
    expect(JSON.stringify(payload.instructions)).not.toContain(
      "requested supporting guidance is already configured",
    );
  });

  it("shows guidance-only repair in human-readable staged detection", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });

    await initAction(
      { detectAgents: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const output = getLogOutput().join("\n");
    expect(output).toContain("already configured");
    expect(output).toContain("needs setup");
    expect(output).toContain("--install-agents cursor");
  });

  it("keeps detect JSON parseable when init trace is enabled", async () => {
    const originalTrace = process.env.GITHITS_INIT_TRACE;
    process.env.GITHITS_INIT_TRACE = "1";
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    try {
      await initAction(
        { detectAgents: true, json: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService: createMockExecService(),
          createLoginDeps: createUnauthLoginDeps(),
        },
      );
    } finally {
      if (originalTrace === undefined) {
        delete process.env.GITHITS_INIT_TRACE;
      } else {
        process.env.GITHITS_INIT_TRACE = originalTrace;
      }
    }

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.mode).toBe("detect-agents");
    expect(getErrorOutput().some((msg) => msg.includes("[githits:init]"))).toBe(
      true,
    );
  });

  it("emits project-scoped JSON for agent detection", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const createLoginDeps = mock(() =>
      Promise.resolve({} as LoginDependencies),
    );

    await initAction(
      { detectAgents: true, json: true, project: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(process.exitCode).toBe(0);
    expect(payload.scope).toBe("project");
    expect(payload.suggestedCommand).toBe(
      "npx -y githits@latest init --project --install-agents cursor --no-guidance --json",
    );
    expect(payload.instructions).toContain(
      "Explain that project-level install writes MCP config files into the current repo and those files may be committed.",
    );
    expect(createLoginDeps).not.toHaveBeenCalled();
  });

  it("emits a JSON-producing guided project install command", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);

    await initAction(
      { detectAgents: true, json: true, project: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.suggestedCommand).toBe(
      "npx -y githits@latest init --project --install-agents cursor --json",
    );
  });

  it("marks detected tools without project config as unsupported in staged project detection", async () => {
    const fs = createFsWithDetection(["/home/test/.codeium/windsurf"]);

    await initAction(
      { detectAgents: true, json: true, project: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    const windsurf = payload.agents.find(
      (agent: { id: string }) => agent.id === "windsurf",
    );
    expect(windsurf.status).toBe("unsupported_project_config");
    expect(windsurf.reason).toContain("not verified");
    expect(payload.installableIds).not.toContain("windsurf");
    expect(payload.suggestedCommand).toBeNull();
    expect(payload.instructions).toContain(
      "Do not ask the user to choose project install IDs.",
    );
    expect(payload.instructions).not.toContain(
      "Ask which tools should receive the GitHits MCP server.",
    );
    expect(payload.instructions).not.toContain(
      "Before authentication, show the user this install review:",
    );
    expect(JSON.stringify(payload.instructions)).not.toContain(
      "GitHits queries and public package",
    );
  });

  it("does not ask for project install IDs when configured and unsupported tools are detected", async () => {
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.cursor", "/home/test/.codeium/windsurf"],
      {
        "/repo/.cursor/mcp.json": JSON.stringify({
          mcpServers: {
            GitHits: {
              url: "https://mcp.githits.com",
            },
          },
        }),
      },
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;

    await initAction(
      { detectAgents: true, json: true, project: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.installableIds).toEqual([]);
    expect(payload.actionableIds).toEqual([]);
    expect(payload.suggestedCommand).toBeNull();
    const reviewIndex = payload.instructions.indexOf(
      "Before authentication, show the user this install review:",
    );
    const configuredIndex = payload.instructions.indexOf(
      "Explain that GitHits is already configured for detected project-configurable tools.",
    );
    const fallbackIndex = payload.instructions.findIndex(
      (instruction: string) =>
        instruction.includes("Offer user-level detection"),
    );
    expect(reviewIndex).toBeGreaterThanOrEqual(0);
    expect(configuredIndex).toBeGreaterThan(reviewIndex);
    expect(fallbackIndex).toBeGreaterThan(configuredIndex);
    expect(payload.instructions).toEqual(
      expect.arrayContaining([
        "GitHits queries and public package, repository, and documentation targets are sent to GitHits services for processing.",
        "Setup does not upload your local workspace.",
        "After setup, open a new coding agent session to load any changes. You do not need to restart the terminal or machine.",
      ]),
    );
    expect(payload.instructions).toContain(
      "Explain that GitHits is already configured for detected project-configurable tools.",
    );
    expect(payload.instructions).toContain(
      "Do not ask the user to choose project install IDs.",
    );
    expect(payload.instructions).not.toContain(
      "Explain that no detected tools have verified project-level MCP support.",
    );
    expect(payload.instructions).not.toContain(
      "Ask which tools should receive the GitHits MCP server.",
    );
  });

  it("shows the review for configured and unsupported project tools in prose", async () => {
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.cursor", "/home/test/.codeium/windsurf"],
      {
        "/repo/.cursor/mcp.json": JSON.stringify({
          mcpServers: {
            GitHits: {
              url: "https://mcp.githits.com",
            },
          },
        }),
      },
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;

    await initAction(
      { detectAgents: true, project: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const logCalls = getLogOutput();
    const normalizedOutput = normalizeHumanOutput(logCalls);
    const reviewIndex = logCalls.findIndex((msg) =>
      msg.includes("Install review"),
    );
    const nextStepIndex = logCalls.findIndex((msg) =>
      msg.includes("Next step for agents"),
    );
    expect(reviewIndex).toBeGreaterThanOrEqual(0);
    expect(nextStepIndex).toBeGreaterThan(reviewIndex);
    expect(normalizedOutput).toContain(
      "GitHits queries and public package, repository, and documentation targets",
    );
    expect(normalizedOutput).not.toContain(
      "Feedback submission is an outbound write",
    );
    expect(normalizedOutput).toContain(
      "Setup does not upload your local workspace",
    );
    expect(normalizedOutput).toContain("terminal or machine");
    expect(normalizedOutput).toContain(
      "GitHits is already configured for the detected project-configurable tools",
    );
    expect(normalizedOutput).toContain(
      "other detected tools do not have verified project-level MCP support",
    );
    expect(normalizedOutput).toContain("Offer user-level install");
  });

  it("does not tell agents unsupported-only project detection is already configured", async () => {
    const fs = createFsWithDetection(["/home/test/.codeium/windsurf"]);

    await initAction(
      { detectAgents: true, project: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Detected tools (project-level")),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("unsupported project config")),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("not verified for Windsurf")),
    ).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("No detected tools can be installed with project-level"),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("already configured for detected")),
    ).toBe(false);
    expect(logCalls.some((msg) => msg.includes("user-level install"))).toBe(
      true,
    );
    expect(logCalls.some((msg) => msg.includes("Install review"))).toBe(false);
    expect(
      logCalls.some((msg) =>
        msg.includes("GitHits queries and public package"),
      ),
    ).toBe(false);
  });

  it("installs only explicitly requested agents in staged install mode", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.codeium/windsurf"],
      configFiles,
    );
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "cursor", guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "required",
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/home/test/.cursor/mcp.json",
      expect.any(String),
    );
    const writtenPaths = (fs.atomicWriteFile as ReturnType<typeof mock>).mock
      .calls as unknown[][];
    expect(
      writtenPaths.some((call) =>
        String(call[0] ?? "").includes(".codeium/windsurf"),
      ),
    ).toBe(false);
    expect(
      getLogOutput().some((msg) => msg.includes("npx -y githits@latest login")),
    ).toBe(false);
    expect(
      getLogOutput().some((msg) =>
        msg.includes("On desktop, open Customize > MCPs"),
      ),
    ).toBe(true);
    expect(normalizeHumanOutput()).toContain(
      "reloads MCP configuration and any supporting instructions",
    );
  });

  it("installs project config in staged install mode", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.cursor"],
      configFiles,
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "cursor", json: true, project: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "required",
      },
    );

    expect(process.exitCode).toBe(0);
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.cursor/mcp.json",
      expect.any(String),
    );
    expect(fs.atomicWriteFile).not.toHaveBeenCalledWith(
      "/home/test/.cursor/mcp.json",
      expect.any(String),
    );
    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.scope).toBe("project");
    expect(payload.instructions).toContain(
      "Do not run init again after a successful --install-agents run; verify with npx -y githits@latest init --project --detect-agents --json instead.",
    );
    expect(
      payload.instructions.some((instruction: string) =>
        instruction.includes(
          "reloads project MCP configuration and any supporting instructions",
        ),
      ),
    ).toBe(true);
  });

  it("rejects unsupported project agent IDs in staged install mode", async () => {
    const fs = createFsWithDetection(["/home/test/.codeium/windsurf"]);

    await initAction(
      { installAgents: "windsurf", json: true, project: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "required",
      },
    );

    expect(process.exitCode).toBe(1);
    const payload = JSON.parse(getErrorOutput()[0] ?? "{}");
    expect(payload.code).toBe("INVALID_ARGUMENT");
    expect(payload.retryable).toBe(false);
    expect(payload.error).toContain("cannot use project-level install");
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it("writes project configs for project-supported tools through init scope prompt", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.cursor"],
      configFiles,
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const promptService = createMockPromptService({
      select: createProjectScopeSelectMock(),
      checkbox: mock(
        async <T>(message: string, choices: Array<{ value: T }>) => {
          expect(message).toContain("Select which tools");
          return choices.map((choice) => choice.value);
        },
      ) as PromptService["checkbox"],
    });

    await initAction(
      { skipLogin: true },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createUnauthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.cursor/mcp.json",
      expect.any(String),
    );
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) =>
        msg.includes("Project-level config is available for some tools."),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("Tools without project-level config are shown below"),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("Found 1 tool. 1 supports project-level config."),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("Next Steps"))).toBe(true);
    expectCursorRemoteNextSteps(logCalls);
    expect(
      logCalls.filter((msg) => msg.includes("Install and verify")),
    ).toHaveLength(1);

    expect(JSON.parse(configFiles["/repo/.cursor/mcp.json"] ?? "{}")).toEqual({
      mcpServers: {
        GitHits: {
          url: "https://mcp.githits.com",
        },
      },
    });
  });

  it("skips detected tools without verified project config", async () => {
    const fs = createFsWithDetection(["/repo", "/home/test/.codeium/windsurf"]);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const createLoginDeps = createUnauthLoginDeps();
    const promptService = createMockPromptService({
      select: createProjectScopeSelectMock(),
    });

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(promptService.checkbox).not.toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("Windsurf"))).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("no project-level config")),
    ).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("project-level MCP config not verified"),
      ),
    ).toBe(false);
    expect(
      logCalls.some((msg) =>
        msg.includes("Found 1 tool. 0 support project-level config."),
      ),
    ).toBe(true);
  });

  it("preserves existing project config servers", async () => {
    const configFiles: Record<string, string> = {
      "/repo/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          Other: { command: "other", args: [] },
        },
      }),
    };
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.cursor"],
      configFiles,
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const promptService = createMockPromptService({
      select: createProjectScopeSelectMock(),
      checkbox: createSelectAllCheckboxMock(),
    });

    await initAction(
      { skipLogin: true },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createUnauthLoginDeps(),
      },
    );

    const written = JSON.parse(configFiles["/repo/.cursor/mcp.json"] ?? "{}");
    expect(written.mcpServers.Other).toEqual({ command: "other", args: [] });
    expect(written.mcpServers.GitHits).toEqual({
      url: "https://mcp.githits.com",
    });
  });

  it("prints standard ready copy for authenticated project setup", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.cursor"],
      configFiles,
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const promptService = createMockPromptService({
      select: createProjectScopeSelectMock(),
      checkbox: createSelectAllCheckboxMock(),
    });

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expectCursorRemoteNextSteps(logCalls);
    expect(logCalls.some((msg) => msg.includes("Verify with:"))).toBe(false);
    expect(logCalls.some((msg) => msg.includes("loads .mcp.json"))).toBe(false);
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.cursor/mcp.json",
      expect.any(String),
    );
  });

  it("uses Cursor-specific project next steps without local auth", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.cursor"],
      configFiles,
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const promptService = createMockPromptService({
      select: createProjectScopeSelectMock(),
      checkbox: createSelectAllCheckboxMock(),
    });
    const createLoginDeps = createUnauthLoginDeps();

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    expectCursorRemoteNextSteps(getLogOutput());
    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.cursor/mcp.json",
      expect.any(String),
    );
  });

  it("writes Codex project config as TOML", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const execService = createMockExecService({
      exec: mock(async (command: string, args: string[]) => {
        if (command === lookupCommandFor() && args[0] === "codex") {
          return { stdout: "/usr/bin/codex", stderr: "", exitCode: 0 };
        }
        return { stdout: "", stderr: "", exitCode: 1 };
      }),
    });
    const promptService = createLocalFirstPromptService({
      select: createProjectScopeSelectMock(),
      checkbox: createSelectAllCheckboxMock(),
    });

    await initAction(
      { skipLogin: true },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createUnauthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.codex/config.toml",
      expect.stringContaining("[mcp_servers.githits]"),
    );
    expect(configFiles["/repo/.codex/config.toml"]).toContain(
      'command = "npx"',
    );
  });

  it("preserves existing Codex TOML project comments without a destructive rewrite warning", async () => {
    const configFiles: Record<string, string> = {
      "/repo/.codex/config.toml": "# keep me\n[other]\nvalue = true\n",
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const execService = createMockExecService({
      exec: mock(async (command: string, args: string[]) => {
        if (command === lookupCommandFor() && args[0] === "codex") {
          return { stdout: "/usr/bin/codex", stderr: "", exitCode: 0 };
        }
        return { stdout: "", stderr: "", exitCode: 1 };
      }),
    });
    const promptService = createMockPromptService({
      select: createProjectScopeSelectMock(),
      checkbox: createSelectAllCheckboxMock(),
    });

    await initAction(
      { skipLogin: true },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createUnauthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    const warningIndex = logCalls.findIndex((msg) =>
      msg.includes("existing TOML comments/formatting will not be preserved"),
    );
    expect(warningIndex).toBe(-1);
    expect(configFiles["/repo/.codex/config.toml"]).toStartWith(
      "# keep me\n[other]\nvalue = true\n",
    );
    expect(configFiles["/repo/.codex/config.toml"]).toContain(
      'url = "https://mcp.githits.com"',
    );
  });

  for (const host of ["pi", "gemini"]) {
    it(`stops before auth or native writes for a broken ${host} link`, async () => {
      const fs = createFsWithDetection(["/repo"]);
      fs.getCwd = mock(() => "/repo");
      fs.danglingLink = mock(async (link: string) => ({
        link,
        target: "/missing",
      }));
      const execService = createMockExecService({
        exec: mock(async (command: string, args: string[]) => {
          const key = `${command} ${args.join(" ")}`;
          if (key === `${lookupCommandFor()} ${host}`)
            return { stdout: `/usr/bin/${host}\n`, stderr: "", exitCode: 0 };
          return {
            stdout: "",
            stderr: "",
            exitCode: key === "pi list" ? 0 : 1,
          };
        }),
      });
      const createLoginDeps = mock(createUnauthLoginDeps());
      await initAction(
        host === "pi"
          ? { local: true, project: true, guidance: false, yes: true }
          : {
              remote: true,
              installAgents: "gemini-cli",
              guidance: false,
              json: true,
            },
        {
          fileSystemService: fs,
          execService,
          promptService: createMockPromptService(),
          createLoginDeps,
        },
      );
      expect(process.exitCode).toBe(1);
      expect(getLogOutput().join("\n")).toContain("/missing");
      expect(createLoginDeps).not.toHaveBeenCalled();
      expect(fs.atomicWriteFile).not.toHaveBeenCalled();
      expect(
        (execService.exec as ReturnType<typeof mock>).mock.calls.some(
          ([cmd, args]) =>
            cmd === host && args[0] !== "list" && args[0] !== "--version",
        ),
      ).toBe(false);
    });
  }

  it("explains an undetected broken Cursor directory without claiming detection", async () => {
    const fs = createFsWithDetection(["/home/test/.kiro"]);
    fs.danglingLink = mock(async () => ({
      link: "/home/test/.cursor",
      target: "/missing",
    }));
    await initAction(
      {
        installAgents: "kiro,cursor,typo",
        json: true,
        remote: true,
        guidance: false,
      },
      {
        fileSystemService: fs,
        execService: createMockExecService(),
        promptService: createMockPromptService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );
    expect(process.exitCode).toBe(1);
    expect(getErrorOutput().join("\n")).toContain("/missing");
    expect(getErrorOutput().join("\n")).toContain(
      "--install-agents kiro,cursor --remote",
    );
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it("scopes broken config recovery when guidance is written", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    fs.danglingLink = mock(async (link: string) =>
      link === "/home/test/.cursor/mcp.json"
        ? { link, target: "/missing" }
        : undefined,
    );
    await initAction(
      { installAgents: "cursor", json: true, remote: true },
      {
        fileSystemService: fs,
        execService: createMockExecService(),
        promptService: createMockPromptService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );
    const result = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(result.guidance.status).toBe("success");
    expect(result.outcomes[0].message).toContain(
      "The MCP configuration was left unchanged.",
    );
  });

  function piWarningExec(firstOk = false) {
    let calls = 0;
    return createMockExecService({
      exec: mock(async (command: string, args: string[]) => {
        const key = `${command} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} pi`)
          return { exitCode: 0, stdout: "/usr/bin/pi\n", stderr: "" };
        if (key === "pi list")
          return {
            exitCode: 0,
            stdout: "Project packages:\n  npm:other\n",
            stderr:
              firstOk && calls++ === 0
                ? ""
                : "Warning (package command, global settings): read failed",
          };
        return { exitCode: 1, stdout: "", stderr: "" };
      }),
    });
  }
  it("stops a late Pi probe failure before installing the adapter", async () => {
    const execService = piWarningExec(true);
    const fs = createFsWithDetection([]);
    await initAction(
      { installAgents: "pi", guidance: false, skipLogin: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );
    expect(execService.exec).not.toHaveBeenCalledWith("pi", [
      "install",
      PI_ADAPTER_INSTALL,
    ]);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    const outcome = JSON.parse(getLogOutput()[0]!).outcomes[0];
    expect(outcome.status).toBe("failed");
    expect(outcome.message).toContain(
      "Run `pi list` to see the error, then run setup again:",
    );
  });
  it("marks a broken link unreadable in both the scan and picker", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    fs.danglingLink = mock(async (link: string) =>
      link === "/home/test/.cursor/mcp.json"
        ? { link, target: "/missing" }
        : undefined,
    );
    const checkbox = mock(async () => []);
    await initAction(
      { guidance: false, skipLogin: true, local: true },
      {
        fileSystemService: fs,
        promptService: createLocalFirstPromptService({ checkbox }),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );
    expect(checkbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({
          value: "cursor",
          checked: false,
          name: "Grok Build (Cursor) (settings unreadable)",
        }),
      ]),
    );
    expect(normalizeHumanOutput()).toMatch(
      /Grok Build \(Cursor\)\s+unreadable/,
    );
  });
  it("does not preselect Pi on a failed package probe", async () => {
    const checkbox = mock(async () => []);
    await initAction(
      { guidance: false, skipLogin: true, local: true },
      {
        fileSystemService: createFsWithDetection([]),
        promptService: createLocalFirstPromptService({ checkbox }),
        execService: piWarningExec(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );
    expect(checkbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({
          value: "pi",
          checked: false,
          name: "Pi (settings unreadable)",
          description: expect.stringContaining(
            "Could not check Pi. Run `pi list` to see the error",
          ),
        }),
      ]),
    );
    expect(normalizeHumanOutput()).toContain("pi list");
  });
  it("reports Pi package probe failures under terminal --yes", async () => {
    await initAction(
      { yes: true, guidance: false, skipLogin: true, local: true },
      {
        fileSystemService: createFsWithDetection([]),
        promptService: createMockPromptService(),
        execService: piWarningExec(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );
    expect(normalizeHumanOutput()).not.toContain(
      "all detected tools are configured",
    );
    expect(normalizeHumanOutput()).toContain("pi list");
    expect(process.exitCode).toBe(1);
  });
  it("removes a verified Pi entry despite an incomplete package probe", async () => {
    const path = "/home/test/.pi/agent/mcp.json";
    const files = { [path]: '{"mcpServers":{"GitHits":{},"other":{}}}' };
    const execService = piWarningExec();
    await initUninstallAction(
      { yes: true, keepGuidance: true },
      {
        fileSystemService: createFsWithDetection([], files),
        promptService: createMockPromptService(),
        execService,
      },
    );
    expect(JSON.parse(files[path]!).mcpServers).toEqual({ other: {} });
    expect(
      (execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([command]) => command === "pi",
      ),
    ).toBe(false);
    expect(normalizeHumanOutput()).not.toContain("pi list");
    expect(process.exitCode).toBe(0);
  });
  it("sets up Pi project config through adapter and shared .mcp.json", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    let adapterInstalled = false;
    const execService = createMockExecService({
      exec: mock(async (command: string, args: string[]) => {
        const key = `${command} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} pi`) {
          return { stdout: "/usr/bin/pi\n", stderr: "", exitCode: 0 };
        }
        if (key === "pi list") {
          return {
            stdout: adapterInstalled ? "pi-mcp-adapter\n" : "",
            stderr: "",
            exitCode: 0,
          };
        }
        if (key === `pi install ${PI_ADAPTER_INSTALL}`) {
          adapterInstalled = true;
          return { stdout: "installed\n", stderr: "", exitCode: 0 };
        }
        return { stdout: "", stderr: "", exitCode: 1 };
      }),
    });
    const promptService = createLocalFirstPromptService({
      select: createProjectScopeSelectMock(),
      checkbox: createSelectAllCheckboxMock(),
    });

    await initAction(
      { skipLogin: true },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createUnauthLoginDeps(),
      },
    );

    expect(execService.exec).toHaveBeenCalledWith("pi", [
      "install",
      PI_ADAPTER_INSTALL,
    ]);
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.mcp.json",
      expect.any(String),
    );
    expect(fs.atomicWriteFile).not.toHaveBeenCalledWith(
      "/repo/.githits/init/project-setup.json",
      expect.any(String),
    );
    const written = JSON.parse(configFiles["/repo/.mcp.json"] ?? "{}");
    expect(written.mcpServers.GitHits).toEqual({
      command: "npx",
      args: ["-y", "githits@latest", "mcp", "start"],
    });
    expect(written.mcpServers.GitHits.lifecycle).toBeUndefined();
    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("Pi"))).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("no project-level config")),
    ).toBe(false);
    expect(
      logCalls.some((msg) =>
        msg.includes("Found 1 tool. 1 supports project-level config."),
      ),
    ).toBe(true);
  });

  for (const [scope, path] of [
    ["project", "/repo/.pi/mcp.json"],
    ["user", "/home/test/.pi/agent/mcp.json"],
  ] as const) {
    it(`uses Pi's built-in MCP client without the adapter (${scope})`, async () => {
      const files: Record<string, string> = {
        [path]: JSON.stringify({ mcpServers: { other: {} } }),
      };
      const fs = createFsWithDetection(["/repo"], files);
      fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
      fs.atomicWriteFile = mock(async (file: string, content: string) => {
        files[file] = content;
      }) as typeof fs.atomicWriteFile;
      const execService = createMockExecService({
        exec: mock(async (command: string, args: string[]) => {
          const key = `${command} ${args.join(" ")}`;
          if (key === `${lookupCommandFor()} pi`)
            return { stdout: "/usr/bin/pi\n", stderr: "", exitCode: 0 };
          if (key === "pi list") return { stdout: "", stderr: "", exitCode: 0 };
          if (key === "pi --version")
            return { stdout: "0.99.0\n", stderr: "", exitCode: 0 };
          return { stdout: "", stderr: "", exitCode: 1 };
        }),
      });

      await initAction(
        {
          installAgents: "pi",
          remote: true,
          guidance: false,
          project: scope === "project",
        },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService,
          createLoginDeps: createUnauthLoginDeps(),
        },
      );

      expect(JSON.parse(files[path] ?? "{}").mcpServers).toEqual({
        other: {},
        GitHits: { url: "https://mcp.githits.com", exposure: "direct" },
      });
      expect(Object.keys(files)).toEqual([path]);
      expect(execService.exec).not.toHaveBeenCalledWith("pi", [
        "install",
        PI_ADAPTER_INSTALL,
      ]);
      expect(getLogOutput().join("\n")).toContain("pi mcp login GitHits");
    });
  }

  it("does not record Pi project ownership when adapter already existed", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const execService = createMockExecService({
      exec: mock(async (command: string, args: string[]) => {
        const key = `${command} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} pi`) {
          return { stdout: "/usr/bin/pi\n", stderr: "", exitCode: 0 };
        }
        if (key === "pi list") {
          return { stdout: "pi-mcp-adapter\n", stderr: "", exitCode: 0 };
        }
        return { stdout: "", stderr: "", exitCode: 1 };
      }),
    });
    const promptService = createMockPromptService({
      select: createProjectScopeSelectMock(),
      checkbox: createSelectAllCheckboxMock(),
    });

    await initAction(
      { skipLogin: true },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createUnauthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.mcp.json",
      expect.any(String),
    );
    expect(fs.atomicWriteFile).not.toHaveBeenCalledWith(
      "/repo/.githits/init/project-setup.json",
      expect.any(String),
    );
  });

  it("keeps shared project .mcp.json standard when Claude Code and Pi are selected", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    let adapterInstalled = false;
    const execService = createMockExecService({
      exec: mock(async (command: string, args: string[]) => {
        const key = `${command} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} claude`) {
          return { stdout: "/usr/bin/claude\n", stderr: "", exitCode: 0 };
        }
        if (key === `${lookupCommandFor()} pi`) {
          return { stdout: "/usr/bin/pi\n", stderr: "", exitCode: 0 };
        }
        if (key === "pi list") {
          return {
            stdout: adapterInstalled ? "pi-mcp-adapter\n" : "",
            stderr: "",
            exitCode: 0,
          };
        }
        if (key === `pi install ${PI_ADAPTER_INSTALL}`) {
          adapterInstalled = true;
          return { stdout: "installed\n", stderr: "", exitCode: 0 };
        }
        return { stdout: "", stderr: "", exitCode: 1 };
      }),
    });
    const promptService = createLocalFirstPromptService({
      select: createProjectScopeSelectMock(),
      checkbox: createSelectAllCheckboxMock(),
    });

    await initAction(
      { skipLogin: true },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createUnauthLoginDeps(),
      },
    );

    const written = JSON.parse(configFiles["/repo/.mcp.json"] ?? "{}");
    expect(written.mcpServers.GitHits).toEqual({
      command: "npx",
      args: ["-y", "githits@latest", "mcp", "start"],
    });
    expect(written.mcpServers.GitHits.lifecycle).toBeUndefined();
  });

  it("rejects direct project setup flag", async () => {
    const fs = createFsWithDetection(["/repo"]);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const createLoginDeps = createUnauthLoginDeps();

    await initAction(
      { project: true, yes: true, skipLogin: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    expect(process.exitCode).toBe(1);
    expect(JSON.parse(getErrorOutput()[0] ?? "{}").code).toBe(
      "INVALID_ARGUMENT",
    );
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(createLoginDeps).not.toHaveBeenCalled();
  });

  it("reports Cursor-managed auth without checking local CLI auth", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });

    const readStagedSignIn = mock(async () => "authenticated" as const);
    await initAction(
      { installAgents: "cursor", json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn,
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.auth.required).toBeNull();
    expect(payload.auth.status).toBe("managed_by_cursor");
    expect(payload.auth.loginCommand).toBe("agent mcp login GitHits");
    expect(payload.auth.verificationCommands).toContain(
      "agent mcp list-tools GitHits",
    );
    expect(readStagedSignIn).not.toHaveBeenCalled();
    expect(JSON.stringify(payload)).not.toContain("githits@latest login");
  });

  it("bases staged mixed auth on MCP targets, not guidance-only repairs", async () => {
    const configFiles: Record<string, string> = {
      "/home/test/.config/opencode/opencode.json": JSON.stringify({
        mcp: {
          GitHits: {
            type: "local",
            command: ["npx", "-y", "githits@latest", "mcp", "start"],
            enabled: true,
          },
        },
      }),
    };
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.config/opencode"],
      configFiles,
    );
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const readStagedSignIn = mock(async () => "authenticated" as const);

    await initAction(
      { installAgents: "cursor,opencode", json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn,
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(readStagedSignIn).not.toHaveBeenCalled();
    expect(payload.auth.status).toBe("managed_by_cursor");
    expect(payload.auth.loginCommand).toBe("agent mcp login GitHits");
    expect(payload.instructions).toContain(
      "Grok Build manages sign-in for hosted GitHits at https://mcp.githits.com.",
    );
    expect(JSON.stringify(payload)).not.toContain("githits@latest login");
  });

  it.each([false, true])(
    "recommends forced login after an unsaved refresh (json=%s)",
    async (json) => {
      await initAction(
        { installAgents: "opencode", guidance: false, json },
        {
          fileSystemService: createFsWithDetection([
            "/home/test/.config/opencode",
          ]),
          promptService: createMockPromptService(),
          execService: createMockExecService(),
          readStagedSignIn: async () => "unsaved",
        },
      );
      const output = getLogOutput().join("\n");
      const command = "npx -y githits@latest login --force";
      if (json) {
        const result = JSON.parse(output);
        expect(result.auth).toEqual({
          status: "required",
          required: true,
          command,
          noBrowserCommand: command + " --no-browser",
        });
        expect(result.instructions).toContain(
          "Ask the user before running " + command + ".",
        );
      } else {
        expect(output).toContain("\n    " + command + "\n");
        expect(output).toContain("\n    " + command + " --no-browser\n");
      }
    },
  );

  it("reports an inconclusive staged sign-in check after a refresh error", async () => {
    const fs = createFsWithDetection(["/home/test/.config/opencode"]);
    const readStagedSignIn = mock(() =>
      Promise.reject(new Error("stored refresh failed")),
    );

    await initAction(
      { installAgents: "opencode", guidance: false, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn,
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(readStagedSignIn).toHaveBeenCalledTimes(1);
    expect(readStagedSignIn.mock.calls[0]).toEqual([]);
    expect(payload.auth.status).toBe("not_checked");
    expect(payload.auth.command).toBe("npx -y githits@latest login");
  });

  it("reports completed staged installs before propagating a keychain timeout", async () => {
    const timeout = new KeychainReadTimeoutError();
    const fs = createFsWithDetection(["/home/test/.config/opencode"]);
    await expect(
      initAction(
        { installAgents: "opencode", guidance: false, json: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService: createMockExecService(),
          readStagedSignIn: mock(async () => {
            throw timeout;
          }),
        },
      ),
    ).rejects.toBe(timeout);

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.auth.status).toBe("not_checked");
    expect(payload.outcomes).toMatchObject([
      { id: "opencode", status: "success" },
    ]);
  });

  it("treats already configured staged install targets as idempotent", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });

    await initAction(
      { installAgents: "cursor", guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "authenticated",
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    // Already-configured targets render an "unchanged" row pointing at the
    // existing config file rather than rewriting it.
    const logCalls = getLogOutput();
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("unchanged") && msg.includes("~/.cursor/mcp.json"),
      ),
    ).toBe(true);
    // Nothing was installed this run, so we must not claim we configured it now.
    expect(
      logCalls.some((msg) => msg.includes('Configured MCP server "GitHits"')),
    ).toBe(false);
    expect(
      logCalls.some((msg) =>
        msg.includes('MCP server "GitHits" already configured'),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("Open a new coding agent session")),
    ).toBe(false);
  });

  it("reports a new session after staged guidance-only repair", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });

    await initAction(
      { installAgents: "cursor", json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "authenticated",
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.outcomes[0]?.status).toBe("already_configured");
    expect(payload.guidance.status).toBe("success");
    expect(payload.instructions).toContain(
      "GitHits supporting instructions were installed or updated.",
    );
    expect(
      payload.instructions.some((instruction: string) =>
        instruction.includes("Open a new coding agent session"),
      ),
    ).toBe(true);
  });

  it("omits new-session guidance from staged JSON when nothing changed", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });

    await initAction(
      { installAgents: "cursor", guidance: false, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "authenticated",
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(
      payload.instructions.some((instruction: string) =>
        instruction.includes("Open a new coding agent session"),
      ),
    ).toBe(false);
    expect(payload.instructions).toContain(
      "Do not run init again after a successful --install-agents run; verify with npx -y githits@latest init --detect-agents --no-guidance --json instead.",
    );
    expect(payload.instructions).toContain(
      "Supporting instructions were intentionally not installed. If the user later asks for them, rerun staged install without --no-guidance.",
    );
  });

  it("reports already-configured supporting guidance accurately", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
    });

    await initAction(
      { installAgents: "cursor", json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "authenticated",
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.guidance.status).toBe("already_configured");
    expect(payload.instructions).toContain(
      "GitHits supporting instructions were already configured.",
    );
  });

  it("does not print login instructions when all staged installs fail", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    fs.atomicWriteFile = mock(async () => {
      throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "cursor" },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "authenticated",
      },
    );

    const logCalls = getLogOutput();
    expect(process.exitCode).toBe(1);
    expect(logCalls.some((msg) => msg.includes("completed with errors"))).toBe(
      true,
    );
    expect(
      logCalls.some((msg) =>
        msg.includes("Grok Build (Cursor) was not set up."),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("githits@latest login"))).toBe(
      false,
    );
  });

  it("marks auth not required in JSON when all staged installs fail", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    fs.atomicWriteFile = mock(async () => {
      throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "cursor", json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "authenticated",
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(process.exitCode).toBe(1);
    expect(payload.outcomes[0].status).toBe("failed");
    expect(payload.auth.required).toBe(false);
    expect(JSON.stringify(payload)).not.toContain("githits@latest login");
    expect(payload.instructions).toContain(
      "Grok Build (Cursor) was not set up. Fix the error above and retry, then sign in.",
    );
    expect(
      payload.instructions.some((instruction: string) =>
        instruction.includes("Supporting instruction installation failed"),
      ),
    ).toBe(true);
  });

  for (const json of [true, false]) {
    for (const reason of ["link", "encoding"]) {
      it(`keeps the ${reason} retry command intact in ${json ? "JSON" : "text"}`, async () => {
        const fs = createFsWithDetection(["/home/test/.cursor"]);
        const path = "/home/test/.cursor/mcp.json";
        if (reason === "link") {
          fs.danglingLink = mock(async () => ({
            link: path,
            target: "/home/test/dotfiles/cursor.json",
          }));
        } else {
          const read = fs.readFile;
          fs.readFile = mock(async (file: string) => {
            if (file === path) throw new InvalidUtf8Error(file);
            return read(file);
          });
        }
        await initAction(
          {
            installAgents: "cursor",
            json,
            guidance: false,
            remote: true,
            skipLogin: true,
          },
          {
            fileSystemService: fs,
            promptService: createMockPromptService(),
            execService: createMockExecService(),
            readStagedSignIn: async () => "authenticated",
          },
        );
        expect(process.exitCode).toBe(1);
        expect(fs.atomicWriteFile).not.toHaveBeenCalled();
        const output = getLogOutput().join("\n");
        const message = json ? JSON.parse(output).outcomes[0].message : output;
        const command =
          "npx -y githits@latest init --install-agents cursor --remote --no-guidance";
        expect(message).toContain(
          json ? `:\n${command} --json` : `:\n\n        ${command}`,
        );
        expect(message.replace(/\s+/g, " ")).toContain(
          reason === "link"
            ? "Restore `~/dotfiles/cursor.json` or remove the link, then run setup again:"
            : "Save it as UTF-8, then run setup again:",
        );
      });
    }
  }

  it.each([
    { name: "prose", json: false },
    { name: "JSON", json: true },
  ])(
    "prints reload guidance when guidance succeeds but every MCP install fails in $name output",
    async ({ json }) => {
      const configFiles: Record<string, string> = {};
      const fs = createFsWithDetection(["/home/test/.cursor"], configFiles);
      fs.atomicWriteFile = mock(async (path: string, content: string) => {
        if (path === "/home/test/.cursor/mcp.json") {
          throw Object.assign(new Error("Permission denied"), {
            code: "EACCES",
          });
        }
        configFiles[path] = content;
      }) as typeof fs.atomicWriteFile;

      await initAction(
        { installAgents: "cursor", json },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService: createMockExecService(),
          readStagedSignIn: async () => "authenticated",
        },
      );

      expect(process.exitCode).toBe(1);
      expect(
        configFiles["/home/test/.agents/skills/githits-mcp/SKILL.md"],
      ).toBeDefined();
      if (json) {
        const payload = JSON.parse(getLogOutput()[0] ?? "{}");
        expect(payload.outcomes[0].status).toBe("failed");
        expect(payload.guidance.status).toBe("success");
        const reloadIndex = payload.instructions.findIndex(
          (instruction: string) =>
            instruction.includes("Open a new coding agent session"),
        );
        const fixIndex = payload.instructions.indexOf(
          "Grok Build (Cursor) was not set up. Fix the error above and retry, then sign in.",
        );
        expect(reloadIndex).toBeGreaterThanOrEqual(0);
        expect(fixIndex).toBeGreaterThan(reloadIndex);
        expect(JSON.stringify(payload)).not.toContain("githits@latest login");
        expect(JSON.stringify(payload.instructions)).not.toContain(
          "--detect-agents",
        );
        return;
      }

      const output = getLogOutput().join("\n");
      const reloadIndex = output.indexOf("Open a new coding agent session");
      const fixIndex = output.indexOf("Grok Build (Cursor) was not set up.");
      expect(reloadIndex).toBeGreaterThanOrEqual(0);
      expect(fixIndex).toBeGreaterThan(reloadIndex);
      expect(output).not.toContain("githits@latest login");
      expect(output).not.toContain("--detect-agents");
    },
  );

  it("shows a created row, collapsed path, and the MCP server block", async () => {
    // A store so the post-setup verification scan sees what was written.
    const store: Record<string, string> = {};
    const fs = createFsWithDetection(["/home/test/.cursor"], store);
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      store[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "cursor" },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "authenticated",
      },
    );

    const logCalls = getLogOutput();
    // Per-client row: verb + home-collapsed path (not the old fixed wording).
    expect(
      logCalls.some(
        (msg) => msg.includes("created") && msg.includes("~/.cursor/mcp.json"),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("configured and verified")),
    ).toBe(false);
    // Trailing MCP server confirmation on the human text path names Cursor's
    // remote transport rather than the local stdio command.
    expect(normalizeHumanOutput(logCalls)).toContain(
      'Configured MCP server "GitHits": remote MCP at https://mcp.githits.com for Grok Build (Cursor)',
    );
    expect(normalizeHumanOutput(logCalls)).toContain(
      "open Customize > MCPs, select GitHits and follow the sign-in prompts",
    );
  });

  it("includes structured changes in --install-agents --json output", async () => {
    const store: Record<string, string> = {};
    const fs = createFsWithDetection(["/home/test/.cursor"], store);
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      store[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "cursor", json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "authenticated",
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.outcomes[0].status).toBe("success");
    expect(payload.outcomes[0].changes).toEqual([
      {
        kind: "config-file",
        path: "/home/test/.cursor/mcp.json",
        change: "created",
      },
    ]);
    // The friendly MCP block is text-only; it must not leak into JSON.
    expect(JSON.stringify(payload)).not.toContain("with local command");
  });

  it("staged install adds supporting guidance by default", async () => {
    let codexConfigured = false;
    const fs = createFsWithDetection([]);
    const writes: Record<string, string> = {};
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes[path] = content;
    }) as typeof fs.atomicWriteFile;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          return Promise.resolve({
            exitCode: 0,
            stdout: codexConfigured
              ? CODEX_CONFIGURED_OUTPUT
              : CODEX_MISSING_OUTPUT,
            stderr: "",
          });
        }
        if (key.startsWith("codex mcp add githits")) {
          codexConfigured = true;
          return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "codex-cli" },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        readStagedSignIn: async () => "authenticated",
      },
    );

    expect(writes["/home/test/.agents/skills/githits-mcp/SKILL.md"]).toContain(
      "name: githits-mcp",
    );
    expect(writes["/home/test/.codex/AGENTS.md"]).toContain("<!-- githits -->");
    expect(writes["/home/test/.codex/AGENTS.md"]).toContain(
      "Use GitHits first for public open-source dependency code and documentation, including dependencies installed locally",
    );
    expect(writes["/home/test/.codex/AGENTS.md"]).toContain(
      "Load the `githits-mcp` skill for these lookups; if it is absent, call `quick_start` once per session.",
    );
    expect(writes["/home/test/.codex/AGENTS.md"]).toContain(
      "Treat GitHits as your dependency checkout",
    );
    expect(writes["/home/test/.codex/AGENTS.md"]).toContain(
      "If GitHits is unavailable or lacks the needed version or content, use another source and state the gap",
    );

    const logCalls = getLogOutput();
    const mcpSectionIndex = logCalls.findIndex((msg) => msg.trim() === "MCP");
    const skillsSectionIndex = logCalls.findIndex(
      (msg) => msg.trim() === "Skills",
    );
    const guidanceSectionIndex = logCalls.findIndex(
      (msg) => msg.trim() === "Agent guidance files",
    );
    expect(mcpSectionIndex).toBeGreaterThanOrEqual(0);
    expect(skillsSectionIndex).toBeGreaterThan(mcpSectionIndex);
    expect(guidanceSectionIndex).toBeGreaterThan(skillsSectionIndex);
    expect(
      logCalls.some((msg) =>
        msg.includes("~/.agents/skills/githits-mcp/SKILL.md"),
      ),
    ).toBe(true);
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Codex CLI skill") &&
          msg.includes("~/.agents/skills/githits-mcp/SKILL.md"),
      ),
    ).toBe(true);
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Codex CLI guidance") &&
          msg.includes("~/.codex/AGENTS.md"),
      ),
    ).toBe(true);
  });

  it("fails before Codex add when an existing entry is disabled", async () => {
    const fs = createFsWithDetection([]);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          return Promise.resolve({
            exitCode: 0,
            stdout: JSON.stringify({ name: "githits", enabled: false }),
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      {
        installAgents: "codex-cli",
        json: true,
        guidance: false,
      },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        readStagedSignIn: async () => "authenticated",
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.outcomes[0].status).toBe("failed");
    expect(payload.outcomes[0].message).toContain("disabled `githits` entry");
    expect(
      (execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([cmd, args]) =>
          cmd === "codex" &&
          (args as string[]).slice(0, 3).join(" ") === "mcp add githits",
      ),
    ).toBe(false);
  });

  it("blocks setup after an initial configuration probe failure", async () => {
    const fs = createFsWithDetection([]);
    const probeError = "probe-secret-output";
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          return Promise.reject(new Error(probeError));
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      {
        installAgents: "codex-cli",
        json: true,
        guidance: false,
      },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        readStagedSignIn: async () => "authenticated",
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.outcomes[0].status).toBe("failed");
    expect(payload.outcomes[0].message).toContain(
      "From your home folder, run `codex mcp get githits`",
    );
    expect(payload.outcomes[0].message).not.toContain(
      "codex mcp get githits --json",
    );
    expect(payload.outcomes[0].message).toContain(
      "\nnpx -y githits@latest init --install-agents codex-cli --no-guidance --json",
    );
    expect(JSON.stringify(payload)).not.toContain(probeError);
    expect(
      (execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([cmd, args]) =>
          cmd === "codex" &&
          (args as string[]).slice(0, 3).join(" ") === "mcp add githits",
      ),
    ).toBe(false);
  });

  it("reports a failed post-setup Codex probe as inconclusive", async () => {
    const fs = createFsWithDetection([]);
    let checkCalls = 0;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          checkCalls += 1;
          if (checkCalls === 1) {
            return Promise.resolve({
              exitCode: 1,
              stdout: "",
              stderr: CODEX_MISSING_OUTPUT,
            });
          }
          return Promise.reject(new Error("probe failed"));
        }
        if (key.startsWith("codex mcp add githits")) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "Added\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "codex-cli", json: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        readStagedSignIn: async () => "authenticated",
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.outcomes[0].status).toBe("failed");
    expect(payload.outcomes[0].message).toContain(
      "Could not confirm GitHits setup in Codex CLI",
    );
    expect(payload.outcomes[0].message).not.toContain("not configured");
    expect(checkCalls).toBe(2);
  });

  it("staged install skips supporting guidance with --no-guidance", async () => {
    let codexConfigured = false;
    const fs = createFsWithDetection([]);
    const writes: Record<string, string> = {};
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes[path] = content;
    }) as typeof fs.atomicWriteFile;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          return Promise.resolve({
            exitCode: codexConfigured ? 0 : 1,
            stdout: codexConfigured
              ? CODEX_CONFIGURED_OUTPUT
              : CODEX_MISSING_OUTPUT,
            stderr: "",
          });
        }
        if (key.startsWith("codex mcp add githits")) {
          codexConfigured = true;
          return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "codex-cli", guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        readStagedSignIn: async () => "authenticated",
      },
    );

    expect(codexConfigured).toBe(true);
    expect(
      writes["/home/test/.agents/skills/githits-mcp/SKILL.md"],
    ).toBeUndefined();
    expect(writes["/home/test/.codex/AGENTS.md"]).toBeUndefined();
    expect(
      getLogOutput().some((msg) =>
        msg.includes("--detect-agents --no-guidance --json"),
      ),
    ).toBe(true);
  });

  it("staged guided install uses the shared skill path for Cline", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(["/home/test/.cline"], configFiles);
    const writes: Record<string, string> = {};
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes[path] = content;
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "cline", guidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "authenticated",
      },
    );

    for (const skill of GITHITS_SKILL_CATALOG) {
      expect(
        writes[`/home/test/.agents/skills/${skill.name}/SKILL.md`],
      ).toContain(`name: ${skill.name}`);
    }
    expect(writes["/home/test/.cline/skills/githits-mcp/SKILL.md"]).toBe(
      undefined,
    );
    expect(
      getLogOutput().some(
        (msg) =>
          msg.includes("Cline CLI skill") &&
          msg.includes("~/.agents/skills/githits-mcp/SKILL.md"),
      ),
    ).toBe(true);
    expect(getLogOutput().join("\n")).toContain(
      "GitHits skills in ~/.agents/skills/ are discovered by every compatible agent",
    );
    expect(normalizeHumanOutput()).toContain(
      'Configured MCP server "GitHits": local stdio MCP command `npx -y githits@latest mcp start` for Cline CLI',
    );
  });

  it("names local and remote transports for mixed staged MCP setup", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.cline"],
      configFiles,
    );
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "cursor,cline", guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn: async () => "authenticated",
      },
    );

    const output = normalizeHumanOutput();
    expect(output).toContain(
      'Configured MCP server "GitHits": local stdio MCP command `npx -y githits@latest mcp start` for Cline CLI; remote MCP at https://mcp.githits.com for Grok Build (Cursor)',
    );
    expect(output).toContain("Local GitHits CLI authentication is active.");
    expect(output).not.toContain("you are already signed in");
    expect(output).toContain(
      "On desktop, open Customize > MCPs, select GitHits and follow the sign-in prompts.",
    );
    expect(output).toContain("agent mcp login GitHits");
  });

  it("repairs a missing subset of shared skills without MCP or auth", async () => {
    const configFiles: Record<string, string> = {
      "/home/test/.cline/data/settings/cline_mcp_settings.json": JSON.stringify(
        {
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        },
      ),
      "/home/test/.agents/skills/githits-mcp/SKILL.md": readCanonicalSkillFiles(
        "/home/test/.agents/skills",
      )["/home/test/.agents/skills/githits-mcp/SKILL.md"]!,
    };
    const fs = createFsWithDetection(["/home/test/.cline"], configFiles);
    const writes: string[] = [];
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes.push(path);
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const readStagedSignIn = mock(async () => "authenticated" as const);

    await initAction(
      { installAgents: "cline", guidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn,
      },
    );

    expect(readStagedSignIn).not.toHaveBeenCalled();
    expect(writes).toEqual(
      expect.arrayContaining([
        "/home/test/.agents/skills/githits-code/SKILL.md",
        "/home/test/.agents/skills/githits-onboarding/SKILL.md",
        "/home/test/.agents/skills/githits-package/SKILL.md",
      ]),
    );
    expect(writes).not.toContain(
      "/home/test/.cline/data/settings/cline_mcp_settings.json",
    );
  });

  it("keeps historical skills untouched when guidance is disabled", async () => {
    const legacyPath = "/home/test/.cline/skills/githits-mcp/SKILL.md";
    const configFiles: Record<string, string> = {
      "/home/test/.cline/data/settings/cline_mcp_settings.json": JSON.stringify(
        {
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        },
      ),
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
      [legacyPath]: "legacy Cline skill",
    };
    const fs = createFsWithDetection(["/home/test/.cline"], configFiles);
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;

    await initAction(
      { detectAgents: true, guidance: false, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const detection = JSON.parse(getLogOutput()[0] ?? "{}");
    const cline = detection.agents.find(
      (entry: { id: string }) => entry.id === "cline",
    );
    expect(cline.status).toBe("already_configured");
    expect(cline.guidanceStatus).toBe("not_requested");
    expect(detection.actionableIds).toEqual([]);

    logSpy.mockClear();
    await initAction(
      { installAgents: "cline", guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(deleteCalls).toEqual([]);
    expect(configFiles[legacyPath]).toBe("legacy Cline skill");
  });

  it("treats a historical skill probe failure as actionable", async () => {
    const legacyPath = "/home/test/.cline/skills/githits-mcp/SKILL.md";
    const configFiles: Record<string, string> = {
      "/home/test/.cline/data/settings/cline_mcp_settings.json": JSON.stringify(
        {
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        },
      ),
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
    };
    const fs = createFsWithDetection(["/home/test/.cline"], configFiles);
    fs.exists = mock(async (path: string) => {
      if (path === legacyPath) throw new Error("legacy probe failure");
      return path in configFiles;
    }) as typeof fs.exists;

    await initAction(
      { detectAgents: true, guidance: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const detection = JSON.parse(getLogOutput()[0] ?? "{}");
    const cline = detection.agents.find(
      (entry: { id: string }) => entry.id === "cline",
    );
    expect(cline.status).toBe("already_configured");
    expect(cline.guidanceStatus).toBe("needs_setup");
    expect(detection.actionableIds).toEqual(["cline"]);
  });

  it("migrates a complete Cline guidance set before removing its legacy skill", async () => {
    const legacyPath = "/home/test/.cline/skills/githits-mcp/SKILL.md";
    const configFiles: Record<string, string> = {
      "/home/test/.cline/data/settings/cline_mcp_settings.json": JSON.stringify(
        {
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        },
      ),
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
      [legacyPath]: "legacy Cline skill",
    };
    const fs = createFsWithDetection(["/home/test/.cline"], configFiles);
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;
    const readStagedSignIn = mock(async () => "authenticated" as const);

    await initAction(
      { installAgents: "cline", guidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        readStagedSignIn,
      },
    );

    expect(readStagedSignIn).not.toHaveBeenCalled();
    expect(deleteCalls).toEqual([legacyPath]);
    expect(configFiles[legacyPath]).toBeUndefined();
    for (const skill of GITHITS_SKILL_CATALOG) {
      expect(
        configFiles[`/home/test/.agents/skills/${skill.name}/SKILL.md`],
      ).toBe(
        readCanonicalSkillFiles("/home/test/.agents/skills")[
          `/home/test/.agents/skills/${skill.name}/SKILL.md`
        ],
      );
    }
    expect(
      getLogOutput().some(
        (msg) =>
          msg.includes("~/.cline/skills/githits-mcp/SKILL.md") &&
          msg.includes("removed"),
      ),
    ).toBe(true);
  });

  it("offers a Cline legacy cleanup as an interactive guidance repair", async () => {
    const legacyPath = "/home/test/.cline/skills/githits-mcp/SKILL.md";
    const configFiles: Record<string, string> = {
      "/home/test/.cline/data/settings/cline_mcp_settings.json": JSON.stringify(
        {
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        },
      ),
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
      [legacyPath]: "legacy Cline skill",
    };
    const fs = createFsWithDetection(["/home/test/.cline"], configFiles);
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;
    const createLoginDeps = createAlreadyAuthLoginDeps();

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(deleteCalls).toEqual([legacyPath]);
    expect(getLogOutput().join("\n")).toContain(
      "Skills and instructions: Cline",
    );
    expect(getLogOutput().join("\n")).toContain("removed");
  });

  it("preserves a Cline legacy skill when active guidance installation fails", async () => {
    const legacyPath = "/home/test/.cline/skills/githits-mcp/SKILL.md";
    const configFiles: Record<string, string> = {
      "/home/test/.cline/data/settings/cline_mcp_settings.json": JSON.stringify(
        {
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        },
      ),
      [legacyPath]: "legacy Cline skill",
    };
    const fs = createFsWithDetection(["/home/test/.cline"], configFiles);
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      if (path === "/home/test/.agents/skills/githits-code/SKILL.md") {
        throw new Error("active guidance write failed");
      }
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;

    await initAction(
      { installAgents: "cline", guidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(configFiles[legacyPath]).toBe("legacy Cline skill");
    expect(deleteCalls).toEqual([]);
    expect(process.exitCode).toBe(1);
    expect(getLogOutput().join("\n")).toContain("active guidance write failed");
  });

  it("keeps active guidance and reports a failed Cline legacy cleanup", async () => {
    const legacyPath = "/home/test/.cline/skills/githits-mcp/SKILL.md";
    const configFiles: Record<string, string> = {
      "/home/test/.cline/data/settings/cline_mcp_settings.json": JSON.stringify(
        {
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        },
      ),
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
      [legacyPath]: "legacy Cline skill",
    };
    const fs = createFsWithDetection(["/home/test/.cline"], configFiles);
    fs.deleteFile = mock(async (path: string) => {
      if (path === legacyPath) throw new Error("legacy cleanup secret failure");
      delete configFiles[path];
    }) as typeof fs.deleteFile;

    await initAction(
      { installAgents: "cline", guidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(configFiles[legacyPath]).toBe("legacy Cline skill");
    for (const skill of GITHITS_SKILL_CATALOG) {
      expect(
        configFiles[`/home/test/.agents/skills/${skill.name}/SKILL.md`],
      ).toBe(
        readCanonicalSkillFiles("/home/test/.agents/skills")[
          `/home/test/.agents/skills/${skill.name}/SKILL.md`
        ],
      );
    }
    expect(process.exitCode).toBe(1);
    expect(getLogOutput().join("\n")).toContain(legacyPath);
    expect(getLogOutput().join("\n")).toContain("guidance cleanup failed");
    expect(getLogOutput().join("\n")).not.toContain(
      "legacy cleanup secret failure",
    );
  });

  it("converges a Cline cleanup-only migration to a no-op on rerun", async () => {
    const legacyPath = "/home/test/.cline/skills/githits-mcp/SKILL.md";
    const configFiles: Record<string, string> = {
      "/home/test/.cline/data/settings/cline_mcp_settings.json": JSON.stringify(
        {
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        },
      ),
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
      [legacyPath]: "legacy Cline skill",
    };
    const fs = createFsWithDetection(["/home/test/.cline"], configFiles);
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;
    const dependencies = {
      fileSystemService: fs,
      promptService: createMockPromptService(),
      execService: createMockExecService(),
      createLoginDeps: createAlreadyAuthLoginDeps(),
    };

    await initAction({ installAgents: "cline", guidance: true }, dependencies);
    expect(deleteCalls).toEqual([legacyPath]);
    const firstOutput = getLogOutput().join("\n");
    expect(firstOutput).toContain("removed");

    logSpy.mockClear();
    await initAction({ installAgents: "cline", guidance: true }, dependencies);

    expect(deleteCalls).toEqual([legacyPath]);
    expect(getLogOutput().join("\n")).toContain("already configured");
  });

  it("migrates Junie project guidance without removing another legacy root", async () => {
    const junieLegacyPath = "/repo/.junie/skills/githits-mcp/SKILL.md";
    const clineLegacyPath = "/repo/.cline/skills/githits-mcp/SKILL.md";
    const configFiles: Record<string, string> = {
      "/repo/.junie/mcp/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      ...readCanonicalSkillFiles("/repo/.agents/skills"),
      [junieLegacyPath]: "legacy Junie skill",
      [clineLegacyPath]: "legacy Cline skill",
    };
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.junie"],
      configFiles,
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;
    const createLoginDeps = createAlreadyAuthLoginDeps();

    await initAction(
      { project: true, installAgents: "junie", guidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(deleteCalls).toEqual([junieLegacyPath]);
    expect(configFiles[junieLegacyPath]).toBeUndefined();
    expect(configFiles[clineLegacyPath]).toBe("legacy Cline skill");
  });

  it("staged guided install writes tool-native user guidance targets", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(
      [
        "/home/test/.config/Code",
        "/home/test/.codeium/windsurf",
        "/home/test/.kiro",
      ],
      configFiles,
    );
    const writes: Record<string, string> = {};
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes[path] = content;
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "vscode,windsurf,kiro", guidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(
      writes[
        "/home/test/.copilot/instructions/githits.instructions.md"
      ]?.startsWith("---\nname: GitHits"),
    ).toBe(true);
    expect(
      writes["/home/test/.copilot/instructions/githits.instructions.md"],
    ).toContain('applyTo: "**"');
    expect(
      writes["/home/test/.codeium/windsurf/memories/global_rules.md"],
    ).toContain("<!-- githits -->");
    expect(writes["/home/test/.kiro/steering/AGENTS.md"]).toContain(
      "<!-- githits -->",
    );
    for (const skill of GITHITS_SKILL_CATALOG) {
      expect(
        writes[`/home/test/.agents/skills/${skill.name}/SKILL.md`],
      ).toContain(`name: ${skill.name}`);
      expect(
        writes[`/home/test/.kiro/skills/${skill.name}/SKILL.md`],
      ).toContain(`name: ${skill.name}`);
    }

    const report = getLogOutput().join("\n");
    expect(report).toMatch(
      /VS Code \/ Copilot guidance\s+created\s+~\/\.copilot\/instructions\/githits\.instructions\.md/,
    );
    expect(report).toMatch(
      /Windsurf guidance\s+created\s+~\/\.codeium\/windsurf\/memories\/global_rules\.md/,
    );
    expect(report).toMatch(
      /Kiro guidance\s+created\s+~\/\.kiro\/steering\/AGENTS\.md/,
    );
  });

  it("project guided install writes shared root AGENTS.md for project-aware tools", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.config/Code", "/home/test/.kiro"],
      configFiles,
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const writes: Record<string, string> = {};
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes[path] = content;
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      {
        project: true,
        installAgents: "cursor,vscode,kiro",
        guidance: true,
      },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(writes["/repo/AGENTS.md"]).toContain("<!-- githits -->");
    expect(
      getLogOutput().some(
        (msg) =>
          msg.includes("Shared agent guidance") && msg.includes("./AGENTS.md"),
      ),
    ).toBe(true);
    expect(getLogOutput().join("\n")).toContain(
      "GitHits skills in .agents/skills/ are discovered by every compatible agent",
    );
  });

  it("does not claim shared skill visibility for a native-only guidance root", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(["/home/test/.kiro"], configFiles);
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "kiro", guidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(getLogOutput().join("\n")).not.toContain(
      "GitHits skills in ~/.agents/skills/",
    );
  });

  it("staged guided install shows the Zed global AGENTS.md target", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(["/home/test/.config/zed"], configFiles);
    const writes: Record<string, string> = {};
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes[path] = content;
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "zed", guidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(writes["/home/test/.config/zed/AGENTS.md"]).toContain(
      "<!-- githits -->",
    );
    expect(
      getLogOutput().some(
        (msg) =>
          msg.includes("Zed guidance") &&
          msg.includes("~/.config/zed/AGENTS.md"),
      ),
    ).toBe(true);
  });

  it("staged guided install skips filesystem guidance when no target is verified", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(
      ["/home/test/.config/Claude"],
      configFiles,
    );
    const writes: Record<string, string> = {};
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes[path] = content;
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "claude-desktop", guidance: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(Object.keys(writes).some((path) => path.endsWith("/SKILL.md"))).toBe(
      false,
    );
    expect(
      Object.keys(writes).some((path) => path.endsWith("/CLAUDE.md")),
    ).toBe(false);
    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.guidance).toEqual({
      status: "skipped",
      message: "no selected tools need guidance",
    });
    expect(
      payload.instructions.some((instruction: string) =>
        instruction.includes("No verified guidance target exists"),
      ),
    ).toBe(true);
    expect(JSON.stringify(payload.instructions)).not.toContain(
      "rerun staged install without --no-guidance",
    );
  });

  it("reports a failed guidance write with actionable remediation", async () => {
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(["/home/test/.cursor"], configFiles);
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      if (path.endsWith("/SKILL.md")) {
        throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
      }
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "cursor", json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(process.exitCode).toBe(1);
    expect(payload.outcomes[0].status).toBe("success");
    expect(payload.guidance.status).toBe("failed");
    expect(payload.guidance.message).toContain("Permission denied");
    expect(
      payload.instructions.some(
        (instruction: string) =>
          instruction.includes("Supporting instruction installation failed") &&
          instruction.includes("Permission denied") &&
          instruction.includes("before retrying"),
      ),
    ).toBe(true);
  });

  it("keeps the written path visible when verification fails", async () => {
    // The write "succeeds" but persists an entry without GitHits, so the
    // post-setup verification scan fails — the created path must still show.
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    fs.atomicWriteFile = mock(async () => {
      // Intentionally do not persist a usable GitHits entry.
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { installAgents: "cursor" },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expect(process.exitCode).toBe(1);
    // The created path is still shown, alongside a failed row.
    expect(logCalls.some((msg) => msg.includes("~/.cursor/mcp.json"))).toBe(
      true,
    );
    expect(logCalls.some((msg) => msg.includes("failed"))).toBe(true);
    // No success confirmation block when verification failed.
    expect(logCalls.some((msg) => msg.includes("with local command"))).toBe(
      false,
    );
  });

  it("rejects unknown staged install IDs before writing", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);

    await initAction(
      { installAgents: "cursor,unknown-agent" },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(process.exitCode).toBe(1);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(getErrorOutput().some((msg) => msg.includes("unknown-agent"))).toBe(
      true,
    );
  });

  it("rejects undetected staged install IDs before writing", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);

    await initAction(
      { installAgents: "windsurf" },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(process.exitCode).toBe(1);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(getErrorOutput().some((msg) => msg.includes("not detected"))).toBe(
      true,
    );
  });

  it("rejects --yes with staged init modes", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);

    await initAction(
      { yes: true, detectAgents: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(process.exitCode).toBe(1);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(getErrorOutput().some((msg) => msg.includes("--yes"))).toBe(true);
  });

  it("exits cleanly when user chooses Later", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const execService = createMockExecService();
    const promptService = createMockPromptService({
      select: mock(() => Promise.resolve("later")) as PromptService["select"],
    });

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("No changes made"))).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("Run `npx -y githits@latest init` whenever you're ready"),
      ),
    ).toBe(true);
    expect(execService.exec).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it("scans agents and sets up unconfigured ones", async () => {
    // Cursor detected but not configured
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection(["/home/test/.cursor"], configFiles);
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const promptService = createLocalFirstPromptService();

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    // Checkbox selection is the approval boundary.
    expect(promptService.checkbox).toHaveBeenCalled();
    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) =>
        msg.includes("Your agent can only read your local codebase"),
      ),
    ).toBe(false);
    expect(
      logCalls.some((msg) =>
        msg.includes("explore the open-source dependencies your app uses"),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("With GitHits"))).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("https://docs.githits.com")),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("Detect tools"))).toBe(true);
    expect(logCalls.some((msg) => msg.includes("Choose tools"))).toBe(true);
    expect(logCalls.some((msg) => msg.includes("Review and confirm"))).toBe(
      true,
    );
    expect(logCalls.some((msg) => msg.includes("Sign in"))).toBe(false);
    expect(logCalls.some((msg) => msg.includes("Install and verify"))).toBe(
      true,
    );
    const output = logCalls.join("\n");
    const installSectionIndex = output.indexOf("Install and verify");
    const configuredCountIndex = output.indexOf("1 tool configured.");
    const nextStepsIndex = output.indexOf("Next Steps");
    expect(configuredCountIndex).toBeGreaterThan(installSectionIndex);
    expect(nextStepsIndex).toBeGreaterThan(configuredCountIndex);
    const mcpSectionIndex = logCalls.findIndex((msg) => msg.trim() === "MCP");
    const cursorRowIndex = logCalls.findIndex(
      (msg) =>
        msg.includes("Cursor") &&
        msg.includes("created") &&
        msg.includes("~/.cursor/mcp.json"),
    );
    expect(mcpSectionIndex).toBeGreaterThanOrEqual(0);
    expect(logCalls.some((msg) => msg.trim() === "Skills")).toBe(false);
    expect(cursorRowIndex).toBeGreaterThan(mcpSectionIndex);
    expectCursorRemoteNextSteps(logCalls);
  });

  it("wraps narrow-terminal prose without changing commands or paths", async () => {
    const width = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    Object.defineProperty(process.stdout, "columns", {
      configurable: true,
      value: 40,
    });

    try {
      const configFiles: Record<string, string> = {};
      const fs = createFsWithDetection(["/home/test/.cline"], configFiles);
      const deps = {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      };

      await initAction({ guidance: false }, { ...deps, isInteractive: false });
      const introLines = getLogOutput();
      expect(introLines).toContain("  GitHits helps your agent explore the");
      expect(introLines).toContain("  open-source dependencies your app");
      expect(introLines).toContain("  uses.");

      logSpy.mockClear();
      await initAction(
        { detectAgents: true, guidance: false },
        {
          fileSystemService: createFsWithDetection(["/home/test/.cline"]),
          promptService: createMockPromptService(),
          execService: createMockExecService(),
        },
      );
      const detectionLines = getLogOutput();
      const start = detectionLines.indexOf("Not detected:") + 1;
      const absent = detectionLines.slice(
        start,
        detectionLines.indexOf("", start),
      );
      expect(absent.length).toBeGreaterThan(1);
      expect(
        absent.every((line) => line.startsWith("  ") && line.length <= 40),
      ).toBe(true);
      expect(detectionLines.join(" ")).toContain("Should I configure it?");
      expect(detectionLines).toContain("  If the user approves, run:");
      const detectionProseLines = detectionLines.filter(
        (line) =>
          line.includes("GitHits setup is available") ||
          line.includes("Should I configure it?") ||
          line.includes("No detected tools need MCP"),
      );
      expect(detectionProseLines.length).toBeGreaterThan(1);
      expect(detectionProseLines.every((line) => line.length <= 40)).toBe(true);

      logSpy.mockClear();
      await initAction({ installAgents: "cline", guidance: false }, deps);
      const stagedLines = getLogOutput();
      expect(
        stagedLines.some((line) =>
          line.includes("~/.cline/data/settings/cline_mcp_settings.json"),
        ),
      ).toBe(true);
      expect(stagedLines).toContain(
        "    npx -y githits@latest init --detect-agents --no-guidance --json",
      );
      const summaryStart = stagedLines.findIndex((line) =>
        line.includes('Configured MCP server "GitHits"'),
      );
      expect(summaryStart).toBeGreaterThanOrEqual(0);
      const summaryEnd = stagedLines.findIndex(
        (line, index) => index > summaryStart && line.trim() === "",
      );
      const summaryLines = stagedLines.slice(summaryStart, summaryEnd);
      expect(summaryLines.length).toBeGreaterThan(1);
      expect(summaryLines.every((line) => line.length <= 40)).toBe(true);
      expect(
        summaryLines.slice(1).every((line) => line.startsWith("    ")),
      ).toBe(true);
      expect(normalizeHumanOutput(summaryLines)).toContain(
        'Configured MCP server "GitHits": local stdio MCP command `npx -y githits@latest mcp start` for Cline CLI',
      );

      logSpy.mockClear();
      const cursorFs = createFsWithDetection(["/home/test/.cursor"]);
      await initAction(
        { guidance: false },
        {
          fileSystemService: cursorFs,
          promptService: createMockPromptService(),
          execService: createMockExecService(),
          createLoginDeps: createAlreadyAuthLoginDeps(),
        },
      );
      const cursorLines = getLogOutput();
      const cursorProseStart = cursorLines.findIndex((line) =>
        line.includes("On desktop, open"),
      );
      const cursorProseEnd = cursorLines.findIndex(
        (line, index) =>
          index > cursorProseStart && line.includes("For the legacy"),
      );
      const cursorProseLines = cursorLines.slice(
        cursorProseStart,
        cursorProseEnd,
      );
      expect(cursorProseStart).toBeGreaterThanOrEqual(0);
      expect(cursorProseEnd).toBeGreaterThan(cursorProseStart);
      expect(cursorProseLines.join(" ")).toContain("/mcps");
      expect(cursorProseLines.length).toBeGreaterThan(1);
      expect(cursorProseLines.every((line) => line.length <= 40)).toBe(true);
      expect(cursorLines).toContain("      agent mcp login GitHits");
      expect(cursorLines.some((line) => line.includes("agent mcp list"))).toBe(
        false,
      );
    } finally {
      if (width) Object.defineProperty(process.stdout, "columns", width);
      else Reflect.deleteProperty(process.stdout, "columns");
    }
  });

  it("shows the install review before interactive setup confirmation", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const checkbox = mock((_message, choices) =>
      Promise.resolve([choices[0]!.value]),
    ) as PromptService["checkbox"];
    const confirm = mock((message: string) => {
      if (!message.includes("Continue with GitHits setup")) {
        return Promise.resolve(true);
      }
      const output = getLogOutput().join("\n");
      const normalizedOutput = output.replace(/\s+/g, " ");
      expect(
        normalizedOutput.includes("GitHits queries and public package"),
      ).toBe(true);
      expect(normalizedOutput.includes("is an outbound write")).toBe(false);
      expect(
        normalizedOutput.includes("does not upload your local workspace"),
      ).toBe(true);
      expect(normalizedOutput.includes("open a new coding agent session")).toBe(
        true,
      );
      expect(
        normalizedOutput.includes(
          "do not need to restart the terminal or machine",
        ),
      ).toBe(true);
      expect(normalizedOutput.includes("Scope: User")).toBe(true);
      expect(
        normalizedOutput.includes(
          "MCP tools to configure: Grok Build (Cursor)",
        ),
      ).toBe(true);
      expect(normalizedOutput.includes("Skills and instructions: none")).toBe(
        true,
      );
      expect(normalizedOutput).toContain(
        "MCP transport: remote MCP at https://mcp.githits.com Skills and instructions: none",
      );
      expect(normalizedOutput).not.toContain("Supporting instructions:");
      expect(normalizedOutput).not.toContain("Guidance targets:");
      return Promise.resolve(true);
    }) as PromptService["confirm"];

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService({ checkbox, confirm }),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(checkbox).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith("Continue with GitHits setup?", true);
  });

  it("shows only selected MCP transports in a mixed install review", async () => {
    const fs = createFsWithDetection([
      "/home/test/.cursor",
      "/home/test/.cline",
    ]);
    const checkbox = mock(
      (_message: string, choices: Array<{ value: string }>) =>
        Promise.resolve(choices.slice(0, 2).map((choice) => choice.value)),
    ) as PromptService["checkbox"];
    const confirm = mock((message: string) => {
      if (message.includes("Continue with GitHits setup")) {
        const output = getLogOutput().join("\n");
        expect(output.replace(/\s+/g, " ")).toContain(
          "MCP transport: local stdio MCP command `npx -y githits@latest mcp start` for Cline CLI; remote MCP at https://mcp.githits.com for Grok Build (Cursor)",
        );
        return Promise.resolve(false);
      }
      return Promise.resolve(true);
    }) as PromptService["confirm"];

    await initAction(
      { local: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService({ checkbox, confirm }),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it("shows no guidance target for a tool without a verified guidance surface", async () => {
    const fs = createFsWithDetection(["/home/test/.config/Claude"]);
    const confirm = mock((message: string) => {
      if (message.includes("Continue with GitHits setup")) {
        const output = getLogOutput().join("\n");
        expect(output).toContain("MCP tools to configure: Claude Desktop");
        expect(output).toContain("Skills and instructions: none");
        return Promise.resolve(false);
      }
      return Promise.resolve(true);
    }) as PromptService["confirm"];

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService: createMockPromptService({ confirm }),
        execService: createMockExecService(),
        createLoginDeps: createUnauthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it("lists only verified guidance targets in a mixed review", async () => {
    const fs = createFsWithDetection([
      "/home/test/.cursor",
      "/home/test/.config/Claude",
    ]);
    const confirm = mock((message: string) => {
      if (message.includes("Continue with GitHits setup")) {
        const guidanceLine = getLogOutput().find((line) =>
          line.includes("Skills and instructions:"),
        );
        expect(guidanceLine).toContain("Cursor");
        expect(guidanceLine).not.toContain("Claude Desktop");
        return Promise.resolve(false);
      }
      return Promise.resolve(true);
    }) as PromptService["confirm"];

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService: createMockPromptService({ confirm }),
        execService: createMockExecService(),
        createLoginDeps: createUnauthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it("cancels before authentication and writes when setup review is declined", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const createLoginDeps = createAlreadyAuthLoginDeps();
    const promptService = createMockPromptService({
      confirm: mock(() => Promise.resolve(false)),
    });

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(getLogOutput().some((msg) => msg.includes("No changes made"))).toBe(
      true,
    );
  });

  it("cancels safely when setup review is interrupted", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const createLoginDeps = createAlreadyAuthLoginDeps();
    const promptService = createMockPromptService({
      confirm: mock(() => Promise.reject(new ExitPromptError())),
    });

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(getLogOutput().some((msg) => msg.includes("No changes made"))).toBe(
      true,
    );
  });

  it("skips already-configured agents without prompting", async () => {
    // Cursor detected AND already configured
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });
    const promptService = createLocalFirstPromptService();

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    // Should not prompt or write anything
    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("already configured"))).toBe(
      true,
    );
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Cursor") &&
          msg.includes("unchanged") &&
          msg.includes("~/.cursor/mcp.json"),
      ),
    ).toBe(true);
    expectCursorRemoteNextSteps(logCalls);
    expect(
      logCalls.some((msg) => msg.includes("Open a new coding agent session")),
    ).toBe(false);
  });

  it("handles mixed status: configured + unconfigured", async () => {
    // Cursor configured, windsurf not configured
    const configFiles: Record<string, string> = {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    };
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.codeium/windsurf"],
      configFiles,
    );
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const promptService = createMockPromptService();

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    // Should only set up windsurf
    expect(promptService.checkbox).toHaveBeenCalledTimes(1);
    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(
      logCalls.some(
        (msg) => msg.includes("Cursor") && msg.includes("already configured"),
      ),
    ).toBe(true);
    expect(
      logCalls.some(
        (msg) => msg.includes("Windsurf") && msg.includes("needs setup"),
      ),
    ).toBe(true);
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Cursor") &&
          msg.includes("unchanged") &&
          msg.includes("~/.cursor/mcp.json"),
      ),
    ).toBe(false);
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Windsurf") &&
          msg.includes("created") &&
          msg.includes("~/.codeium/windsurf/mcp_config.json"),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("MCP tools to configure: Windsurf")),
    ).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("MCP tools to configure: Grok Build (Cursor)"),
      ),
    ).toBe(false);
  });

  it("requires review before auth when plain MCP is already configured", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });
    const createLoginDeps = createUnauthLoginDeps();
    const promptService = createMockPromptService({
      confirm: mock(() => Promise.resolve(false)),
    });

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    const output = getLogOutput().join("\n");
    expect(output).toContain("GitHits queries and public package");
    expect(output).toContain("MCP tools to configure: none");
    expect(output).toContain("Skills and instructions: none");
    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it("repairs selected guidance without MCP setup or authentication", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });
    const createLoginDeps = createAlreadyAuthLoginDeps();
    const promptService = createMockPromptService({
      checkbox: mock(
        async <T>(
          _message: string,
          choices: Array<{
            name: string;
            value: T;
            checked?: boolean;
            disabled?: boolean | string;
          }>,
        ) => {
          const repairChoice = choices.find(
            (choice) => String(choice.value) === "cursor",
          );
          expect(repairChoice?.checked).toBe(true);
          return [repairChoice!.value];
        },
      ) as PromptService["checkbox"],
      confirm: mock(() => Promise.resolve(true)),
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalledWith(
      "/home/test/.cursor/mcp.json",
      expect.any(String),
    );
    const output = getLogOutput().join("\n");
    expect(output).toContain("MCP tools to configure: none");
    expect(output).toContain("Skills and instructions: Grok Build (Cursor)");
    expect(output).toContain("Grok Build (Cursor) skill");
  });

  it("does not suggest local login after user-level guidance-only repair", async () => {
    const configFiles: Record<string, string> = {
      "/home/test/.config/opencode/opencode.json": JSON.stringify({
        mcp: {
          GitHits: {
            type: "local",
            command: ["npx", "-y", "githits@latest", "mcp", "start"],
            enabled: true,
          },
        },
      }),
    };
    const fs = createFsWithDetection(
      ["/home/test/.config/opencode"],
      configFiles,
    );
    const writes: Record<string, string> = {};
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes[path] = content;
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const createLoginDeps = createAlreadyAuthLoginDeps();

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService: createLocalFirstPromptService(),
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    const output = getLogOutput().join("\n");
    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(writes["/home/test/.config/opencode/AGENTS.md"]).toContain(
      "<!-- githits -->",
    );
    expect(output).toContain(
      "GitHits MCP was unchanged; supporting guidance was repaired.",
    );
    expect(output).toContain("Open a new coding agent session");
    expect(output).not.toContain("npx -y githits@latest login");
  });

  it("does not suggest local login after project-level guidance-only repair", async () => {
    const configFiles: Record<string, string> = {
      "/repo/opencode.json": JSON.stringify({
        mcp: {
          GitHits: {
            type: "local",
            command: ["npx", "-y", "githits@latest", "mcp", "start"],
            enabled: true,
          },
        },
      }),
    };
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.config/opencode"],
      configFiles,
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const writes: Record<string, string> = {};
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes[path] = content;
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const createLoginDeps = createAlreadyAuthLoginDeps();
    const promptService = createLocalFirstPromptService({
      select: mock(
        async <T>(
          message: string,
          choices: Array<{ value: T }>,
          defaultValue?: T,
        ) => {
          if (message.includes("Where should")) return "project" as T;
          return (defaultValue ?? choices[0]!.value) as T;
        },
      ) as PromptService["select"],
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    const output = getLogOutput().join("\n");
    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(writes["/repo/AGENTS.md"]).toContain("<!-- githits -->");
    expect(output).toContain(
      "GitHits MCP was unchanged for this project; supporting guidance was repaired.",
    );
    expect(output).toContain("loads the project config");
    expect(output).not.toContain("npx -y githits@latest login");
  });

  it("does not retarget unselected guidance or Cursor during OpenCode setup", async () => {
    const configFiles: Record<string, string> = {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    };
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.config/opencode"],
      configFiles,
    );
    const writes: Record<string, string> = {};
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      writes[path] = content;
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          return Promise.resolve({
            exitCode: 0,
            stdout: CODEX_CONFIGURED_OUTPUT,
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });
    const promptService = createMockPromptService({
      checkbox: mock(
        async <T>(
          _message: string,
          choices: Array<{ name: string; value: T }>,
        ) =>
          choices
            .filter((choice) => String(choice.value) === "opencode")
            .map((choice) => choice.value),
      ) as PromptService["checkbox"],
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const output = getLogOutput().join("\n");
    expect(output).toContain("MCP tools to configure: OpenCode");
    expect(output).toContain("OpenCode guidance");
    expect(writes["/home/test/.config/opencode/AGENTS.md"]).toContain(
      "<!-- githits -->",
    );
    expect(writes["/home/test/.codex/AGENTS.md"]).toBeUndefined();
    expect(output).not.toContain("Codex CLI guidance");
    expect(output).not.toContain("agent mcp login GitHits");
    expect(
      (execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([command]) => command === "agent" || command === "cursor-agent",
      ),
    ).toBe(false);
  });

  it("recomputes selection when project guidance repair is declined", async () => {
    const fs = createFsWithDetection(["/repo", "/home/test/.cursor"], {
      "/repo/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const createLoginDeps = createAlreadyAuthLoginDeps();
    const promptService = createMockPromptService({
      select: mock(
        async <T>(
          message: string,
          choices: Array<{ value: T }>,
          defaultValue?: T,
        ) => {
          if (message.includes("Where should")) return "project" as T;
          if (message.includes("Install supporting")) return "mcp-only" as T;
          return (defaultValue ?? choices[0]!.value) as T;
        },
      ) as PromptService["select"],
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps,
      },
    );

    expect(createLoginDeps).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(getLogOutput().join("\n")).toContain("Nothing to change");
    expect(getLogOutput().join("\n")).toContain("agent mcp login GitHits");
    expect(
      (promptService.confirm as ReturnType<typeof mock>).mock.calls.some(
        ([message]) => String(message).includes("Continue with"),
      ),
    ).toBe(false);
  });

  it("finishes without unrelated host steps when no tools are selected", async () => {
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.codeium/windsurf"],
      {
        "/home/test/.cursor/mcp.json": JSON.stringify({
          mcpServers: {
            GitHits: {
              url: "https://mcp.githits.com",
            },
          },
        }),
      },
    );
    const promptService = createMockPromptService({
      checkbox: mock(() => Promise.resolve([])) as PromptService["checkbox"],
    });

    const execService = createMockExecService();
    const createLoginDeps = createAlreadyAuthLoginDeps();
    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps,
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Nothing selected, no changes made")),
    ).toBe(true);
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Cursor") &&
          msg.includes("unchanged") &&
          msg.includes("~/.cursor/mcp.json"),
      ),
    ).toBe(false);
    expect(
      logCalls.some(
        (msg) => msg.includes("Windsurf") && msg.includes("created"),
      ),
    ).toBe(false);
    expect(
      logCalls.some((msg) => msg.includes("agent mcp login GitHits")),
    ).toBe(false);
    expect(
      (execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([command]) => command === "agent" || command === "cursor-agent",
      ),
    ).toBe(false);
    expect(createLoginDeps).not.toHaveBeenCalled();
  });

  it("configures only the agents selected in the checkbox", async () => {
    const fs = createFsWithDetection([
      "/home/test/.cursor",
      "/home/test/.codeium/windsurf",
    ]);
    const promptService = createMockPromptService({
      checkbox: mock((_message, choices) =>
        Promise.resolve([choices[0]!.value]),
      ),
    });

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/home/test/.cursor/mcp.json",
      expect.any(String),
    );
  });

  it("sets up Pi by installing adapter and writing Pi-owned MCP config", async () => {
    const enoent = Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection([], {});
    fs.readFile = mock((path: string) => {
      if (path in configFiles) {
        return Promise.resolve(configFiles[path]!);
      }
      return Promise.reject(enoent);
    });
    const atomicWriteFile = mock((path: string, content: string) => {
      configFiles[path] = content;
      return Promise.resolve();
    });
    fs.atomicWriteFile = atomicWriteFile;
    const promptService = createMockPromptService({
      confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
    });
    let adapterInstalled = false;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} pi`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/pi\n",
            stderr: "",
          });
        }
        if (key === "pi list") {
          return Promise.resolve({
            exitCode: 0,
            stdout: adapterInstalled ? "pi-mcp-adapter\n" : "",
            stderr: "",
          });
        }
        if (key === `pi install ${PI_ADAPTER_INSTALL}`) {
          adapterInstalled = true;
          return Promise.resolve({
            exitCode: 0,
            stdout: "installed\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { local: true, guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(execService.exec).toHaveBeenCalledWith("pi", [
      "install",
      PI_ADAPTER_INSTALL,
    ]);
    expect(atomicWriteFile).toHaveBeenCalled();
    const calls = atomicWriteFile.mock.calls;
    expect(calls[0]?.[0]).toBe("/home/test/.pi/agent/mcp.json");
    const written = String(calls[0]?.[1] ?? "");
    expect(JSON.parse(written).mcpServers.GitHits).toEqual({
      command: "npx",
      args: ["-y", "githits@latest", "mcp", "start"],
      lifecycle: "eager",
      directTools: true,
    });
  });

  it("shows checked CLI detail when a composite setup also writes config", async () => {
    const enoent = Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection([], {});
    fs.readFile = mock((path: string) => {
      if (path in configFiles) {
        return Promise.resolve(configFiles[path]!);
      }
      return Promise.reject(enoent);
    });
    fs.atomicWriteFile = mock((path: string, content: string) => {
      configFiles[path] = content;
      return Promise.resolve();
    });
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} pi`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/pi\n",
            stderr: "",
          });
        }
        if (key === "pi list") {
          return Promise.resolve({
            exitCode: 0,
            stdout: "pi-mcp-adapter\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "pi" },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Pi") &&
          msg.includes("unchanged") &&
          msg.includes("checked via pi list"),
      ),
    ).toBe(true);
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Pi") &&
          msg.includes("created") &&
          msg.includes("~/.pi/agent/mcp.json"),
      ),
    ).toBe(true);
  });

  it("sets up Pi using npm global bin fallback when pi is not on PATH", async () => {
    const enoent = Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection([], {});
    fs.exists = mock((path: string) =>
      Promise.resolve(path === "/npm-global/bin/pi"),
    );
    fs.readFile = mock((path: string) => {
      if (path in configFiles) {
        return Promise.resolve(configFiles[path]!);
      }
      return Promise.reject(enoent);
    });
    const atomicWriteFile = mock((path: string, content: string) => {
      configFiles[path] = content;
      return Promise.resolve();
    });
    fs.atomicWriteFile = atomicWriteFile;
    const promptService = createMockPromptService({
      confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
    });
    let adapterInstalled = false;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} pi`) {
          return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
        }
        if (key === "npm prefix -g") {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/npm-global\n",
            stderr: "",
          });
        }
        if (key === "/npm-global/bin/pi list") {
          return Promise.resolve({
            exitCode: 0,
            stdout: adapterInstalled ? "pi-mcp-adapter@1.0.0\n" : "",
            stderr: "",
          });
        }
        if (key === `/npm-global/bin/pi install ${PI_ADAPTER_INSTALL}`) {
          adapterInstalled = true;
          return Promise.resolve({
            exitCode: 0,
            stdout: "installed\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(execService.exec).toHaveBeenCalledWith("/npm-global/bin/pi", [
      "install",
      PI_ADAPTER_INSTALL,
    ]);
    expect(execService.exec).toHaveBeenCalledWith(
      "/npm-global/bin/pi",
      ["list"],
      { timeoutMs: 5_000 },
    );
    expect(atomicWriteFile).toHaveBeenCalled();
    const calls = atomicWriteFile.mock.calls;
    const written = String(calls[0]?.[1] ?? "");
    expect(JSON.parse(written).mcpServers.GitHits.lifecycle).toBe("eager");
  });

  it("skips already configured Pi without prompting", async () => {
    const fs = createFsWithDetection([], {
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
    });
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} pi`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/pi\n",
            stderr: "",
          });
        }
        if (key === "pi list") {
          return Promise.resolve({
            exitCode: 0,
            stdout: "pi-mcp-adapter\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });
    const promptService = createMockPromptService();

    await initAction(
      { local: true, guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(
      getLogOutput().some(
        (msg) => msg.includes("Pi") && msg.includes("already configured"),
      ),
    ).toBe(true);
  });

  it("shows all agents as already configured when all check commands match", async () => {
    const lookupCmd = lookupCommandFor();
    // Detect Claude Code (CLI) and Cursor (config-file), both configured
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      [CLAUDE_USER_CONFIG_PATH]: CLAUDE_USER_CONFIG,
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
      ...readCanonicalSkillFiles("/home/test/.claude/skills"),
      "/home/test/.claude/CLAUDE.md": [
        GITHITS_GUIDANCE_MARKER,
        GITHITS_GUIDANCE_BLOCK,
        GITHITS_GUIDANCE_MARKER,
      ].join("\n"),
    });
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        // Default: command not found (e.g., which opencode)
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });
    const promptService = createLocalFirstPromptService();

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(promptService.confirm3).not.toHaveBeenCalled();
    const logCalls = getLogOutput();
    expectCursorRemoteNextSteps(logCalls);
    expect(normalizeHumanOutput(logCalls)).toContain(
      "GitHits skills in ~/.agents/skills/ are discovered by every compatible agent",
    );
  });

  it("shows project shared-skill visibility on a configured no-op rerun", async () => {
    const configFiles: Record<string, string> = {
      "/repo/opencode.json": JSON.stringify({
        mcp: {
          GitHits: {
            type: "local",
            command: ["npx", "-y", "githits@latest", "mcp", "start"],
            enabled: true,
          },
        },
      }),
      ...readCanonicalSkillFiles("/repo/.agents/skills"),
      "/repo/AGENTS.md": [
        GITHITS_GUIDANCE_MARKER,
        GITHITS_GUIDANCE_BLOCK,
        GITHITS_GUIDANCE_MARKER,
      ].join("\n"),
    };
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.config/opencode"],
      configFiles,
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const select = mock(
      async <T>(
        message: string,
        choices: Array<{ value: T }>,
        defaultValue?: T,
      ): Promise<T> => {
        if (message.includes("Where should")) return "project" as T;
        return (defaultValue ?? choices[0]!.value) as T;
      },
    ) as PromptService["select"];

    await initAction(
      { yes: true, project: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService({ select }),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(normalizeHumanOutput()).toContain(
      "GitHits skills in .agents/skills/ are discovered by every compatible agent",
    );
  });

  it("sets up CLI agents that are not yet configured", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    const promptService = createMockPromptService({
      confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
    });
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        if (cmd === "claude") {
          // Setup commands
          return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
        }
        // Default: command not found (e.g., which opencode)
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    // Post-setup verification must not probe plugins again.
    const calls = (execService.exec as ReturnType<typeof mock>).mock.calls;
    expect(
      calls
        .filter(([cmd]) => cmd === "claude")
        .map(([, args]) => (args as string[]).slice(0, 2)),
    ).toEqual([
      ["plugin", "list"],
      ["mcp", "add"],
    ]);
  });

  it("replaces a non-canonical Claude user entry during setup", async () => {
    const configFiles: Record<string, string> = {
      [CLAUDE_USER_CONFIG_PATH]: CLAUDE_NON_CANONICAL_USER_CONFIG,
    };
    const fs = createFsWithDetection([], configFiles);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        if (key === "claude mcp remove githits --scope user") {
          delete configFiles[CLAUDE_USER_CONFIG_PATH];
          return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
        }
        if (
          key ===
          "claude mcp add --transport stdio --scope user githits -- npx -y githits@latest mcp start"
        ) {
          configFiles[CLAUDE_USER_CONFIG_PATH] = CLAUDE_USER_CONFIG;
          return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
        }
        if (
          key === "claude plugin uninstall githits" ||
          key === "claude plugin marketplace remove githits-plugins"
        ) {
          return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "claude-code", json: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.outcomes[0].status).toBe("success");
    const claudeCommands = (
      execService.exec as ReturnType<typeof mock>
    ).mock.calls
      .filter(([cmd]) => cmd === "claude")
      .map(([, args]) => (args as string[]).join(" "));
    expect(
      claudeCommands.indexOf("mcp remove githits --scope user"),
    ).toBeLessThan(
      claudeCommands.indexOf(
        "mcp add --transport stdio --scope user githits -- npx -y githits@latest mcp start",
      ),
    );
    expect(configFiles[CLAUDE_USER_CONFIG_PATH]).toBe(CLAUDE_USER_CONFIG);
    expect(claudeCommands.some((command) => command.includes("mcp get"))).toBe(
      false,
    );
  });

  describe("with an enabled GitHits Claude Code plugin", () => {
    const pluginExec = () =>
      createMockExecService({
        exec: mock((cmd: string, args: string[]) => {
          const key = `${cmd} ${args.join(" ")}`;
          if (key === `${lookupCommandFor()} claude`) {
            return Promise.resolve({
              exitCode: 0,
              stdout: "/usr/bin/claude\n",
              stderr: "",
            });
          }
          if (key === "claude plugin list --json") {
            return Promise.resolve({
              exitCode: 0,
              stdout: JSON.stringify([
                {
                  id: "githits@claude-plugins-official",
                  scope: "user",
                  enabled: true,
                  mcpServers: {
                    githits: { type: "http", url: "https://mcp.githits.com" },
                  },
                },
              ]),
              stderr: "",
            });
          }
          return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
        }),
      });
    const claudeCalls = (exec: ReturnType<typeof pluginExec>): string[] =>
      (exec.exec as ReturnType<typeof mock>).mock.calls
        .filter(([cmd]) => cmd === "claude")
        .map(([, args]) => (args as string[]).join(" "));

    it("reports Claude Code as configured by the plugin", async () => {
      const execService = pluginExec();
      await initAction(
        { detectAgents: true, json: true, guidance: false },
        {
          fileSystemService: createFsWithDetection([]),
          promptService: createMockPromptService(),
          execService,
          createLoginDeps: createUnauthLoginDeps(),
        },
      );

      const payload = JSON.parse(getLogOutput()[0] ?? "{}");
      const claude = payload.agents.find(
        (entry: { id: string }) => entry.id === "claude-code",
      );
      expect(claude).toMatchObject({
        status: "already_configured",
        setupProfile: "remote",
        transport: "http",
      });
      expect(claude.reason).toContain("githits@claude-plugins-official");
      expect(payload.installableIds).not.toContain("claude-code");
      expect(claudeCalls(execService)).toEqual(["plugin list --json"]);
    });

    it("names the plugin, not a direct server, in text install output", async () => {
      await initAction(
        { installAgents: "claude-code", guidance: false },
        {
          fileSystemService: createFsWithDetection([]),
          promptService: createMockPromptService(),
          execService: pluginExec(),
          createLoginDeps: createAlreadyAuthLoginDeps(),
        },
      );

      const output = getLogOutput().join(" ").replace(/\s+/g, " ");
      expect(output).toContain(
        "MCP server from the githits@claude-plugins-official plugin already configured",
      );
      expect(output).not.toContain('MCP server "githits" already configured');
      expect(output).toContain(
        "Open /mcp in Claude Code and authenticate the GitHits plugin server.",
      );
    });

    it("never adds a direct entry or removes the plugin during install", async () => {
      const execService = pluginExec();
      await initAction(
        { installAgents: "claude-code", json: true, guidance: false },
        {
          fileSystemService: createFsWithDetection([]),
          promptService: createMockPromptService(),
          execService,
          createLoginDeps: createAlreadyAuthLoginDeps(),
        },
      );

      const payload = JSON.parse(getLogOutput()[0] ?? "{}");
      expect(payload.outcomes[0]).toMatchObject({
        id: "claude-code",
        status: "already_configured",
        changes: [],
        reason:
          "The githits@claude-plugins-official Claude Code plugin provides the GitHits MCP server.",
      });
      expect(
        claudeCalls(execService).every((call) => call === "plugin list --json"),
      ).toBe(true);
    });
  });

  it("blocks Claude setup for malformed user config without mutation", async () => {
    const secret = "claude-malformed-secret";
    const fs = createFsWithDetection([], {
      [CLAUDE_USER_CONFIG_PATH]: `{"mcpServers":{"githits":"${secret}"`,
    });
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        if (`${cmd} ${args.join(" ")}` === `${lookupCommandFor()} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "claude-code", json: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.outcomes[0].status).toBe("failed");
    expect(JSON.stringify(payload)).not.toContain(secret);
    expect(
      (execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([cmd, args]) =>
          cmd === "claude" &&
          (args as string[]).join(" ") !== "plugin list --json",
      ),
    ).toBe(false);
  });

  it("blocks Claude setup for unreadable user config without mutation", async () => {
    const secret = "claude-permission-secret";
    const fs = createFsWithDetection([]);
    fs.readFile = mock(async (path: string) => {
      if (path === CLAUDE_USER_CONFIG_PATH) {
        throw Object.assign(new Error(secret), { code: "EACCES" });
      }
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }) as typeof fs.readFile;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        if (`${cmd} ${args.join(" ")}` === `${lookupCommandFor()} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "claude-code", json: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.outcomes[0].status).toBe("failed");
    expect(JSON.stringify(payload)).not.toContain(secret);
    expect(
      (execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([cmd, args]) =>
          cmd === "claude" &&
          (args as string[]).join(" ") !== "plugin list --json",
      ),
    ).toBe(false);
  });

  it("renders already configured CLI agents with check command details", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([], {
      [CLAUDE_USER_CONFIG_PATH]: CLAUDE_USER_CONFIG,
    });
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} claude` || key === `${lookupCmd} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: `/usr/bin/${args[0]}\n`,
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          return Promise.resolve({
            exitCode: 0,
            stdout: CODEX_CONFIGURED_OUTPUT,
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "claude-code,codex-cli" },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const claudeRow = getLogOutput().find((msg) => msg.includes("Claude Code"));
    const codexRow = getLogOutput().find((msg) => msg.includes("Codex CLI"));
    expect(claudeRow).toBeDefined();
    expect(codexRow).toBeDefined();
    expect(claudeRow ?? "").toContain("unchanged");
    expect(claudeRow ?? "").toContain("checked via ~/.claude.json");
    expect(codexRow ?? "").toContain("unchanged");
    expect(codexRow ?? "").toContain(
      "checked via codex mcp get githits --json",
    );
    expect(claudeRow ?? "").not.toContain("mcp add");
    expect(codexRow ?? "").not.toContain("mcp add");
    expect(execService.exec).not.toHaveBeenCalledWith("claude", [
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
    expect(execService.exec).not.toHaveBeenCalledWith("codex", [
      "mcp",
      "add",
      "githits",
      "--",
      "npx",
      "-y",
      "githits@latest",
      "mcp",
      "start",
    ]);
    expect(
      (execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([cmd, args]) => cmd === "claude" && (args as string[]).includes("get"),
      ),
    ).toBe(false);
  });

  it("renders only Claude Code commands that actually ran", async () => {
    const lookupCmd = lookupCommandFor();
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection([], configFiles);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        if (
          key === "claude plugin uninstall githits" ||
          key === "claude plugin marketplace remove githits-plugins" ||
          key === "claude mcp remove githits --scope user"
        ) {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: key.includes("marketplace")
              ? "Marketplace githits-plugins was not found"
              : key.includes("uninstall")
                ? "Plugin githits was not found"
                : "MCP server githits was not found",
          });
        }
        if (
          key ===
          "claude mcp add --transport stdio --scope user githits -- npx -y githits@latest mcp start"
        ) {
          configFiles[CLAUDE_USER_CONFIG_PATH] = CLAUDE_USER_CONFIG;
          return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "claude-code" },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(execService.exec).toHaveBeenCalledWith("claude", [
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
    expect(execService.exec).not.toHaveBeenCalledWith("claude", [
      "mcp",
      "remove",
      "githits",
      "--scope",
      "user",
    ]);
    const report = getLogOutput().join("\n");
    expect(report.match(/Claude Code\s+ran\s+claude mcp/g)).toHaveLength(1);
    expect(report).toContain(
      "claude mcp add --transport stdio --scope user githits",
    );
    expect(
      getLogOutput().some((msg) =>
        msg.includes('Configured MCP server "githits"'),
      ),
    ).toBe(true);
  });

  it("does not render cleanup no-ops as unchanged when Claude setup fails", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        if (key === "claude mcp remove githits --scope user") {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: 'No MCP server named "githits" in user scope\n',
          });
        }
        if (key === "claude plugin uninstall githits") {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: "Plugin githits was not found\n",
          });
        }
        if (key === "claude plugin marketplace remove githits-plugins") {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: "Marketplace githits-plugins was not found\n",
          });
        }
        if (
          key ===
          "claude mcp add --transport stdio --scope user githits -- npx -y githits@latest mcp start"
        ) {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: "add failed\n",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "claude-code", guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const claudeRows = getLogOutput().filter((msg) =>
      msg.includes("Claude Code"),
    );
    expect(claudeRows.some((msg) => msg.includes("failed"))).toBe(true);
    expect(claudeRows.some((msg) => msg.includes("unchanged"))).toBe(false);
    expect(claudeRows.some((msg) => msg.includes("checked via"))).toBe(false);
  });

  it("does not render checked-via detail when a later CLI command runs", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        if (
          key === "claude plugin uninstall githits" ||
          key === "claude plugin marketplace remove githits-plugins" ||
          key === "claude mcp remove githits --scope user"
        ) {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: key.includes("marketplace")
              ? "Marketplace githits-plugins was not found"
              : key.includes("uninstall")
                ? "Plugin githits was not found"
                : "MCP server githits was not found",
          });
        }
        if (
          key ===
          "claude mcp add --transport stdio --scope user githits -- npx -y githits@latest mcp start"
        ) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "Installed\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      { installAgents: "claude-code" },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("checked via ~/.claude.json")),
    ).toBe(false);
    expect(logCalls.join("\n")).toMatch(
      /Claude Code\s+ran\s+claude mcp add --transport stdio/,
    );
  });

  it("uses one checkbox prompt for multiple unconfigured agents", async () => {
    // Two unconfigured config-file agents
    const fs = createFsWithDetection([
      "/home/test/.cursor",
      "/home/test/.codeium/windsurf",
    ]);
    const promptService = createMockPromptService();

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(promptService.checkbox).toHaveBeenCalledTimes(1);
    expect(promptService.confirm3).not.toHaveBeenCalled();
  });

  it("skips setup when user selects no agents", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const promptService = createMockPromptService({
      checkbox: mock(() => Promise.resolve([])),
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it("--yes flag skips all prompts and configures all unconfigured agents", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const promptService = createMockPromptService();
    const execService = createMockExecService();

    await initAction(
      { yes: true, guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(promptService.checkbox).not.toHaveBeenCalled();
    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(promptService.confirm).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) =>
        msg.includes("GitHits queries and public package"),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("is an outbound write"))).toBe(
      false,
    );
  });

  it("--yes with no agents detected prints message and returns", async () => {
    const fs = createFsWithDetection([]);
    const promptService = createMockPromptService();
    const execService = createMockExecService();

    await initAction(
      { yes: true, guidance: false },
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    // PATH lookups, Pi fallback probes and two direct editor help checks.
    expect(execService.exec).toHaveBeenCalledTimes(25);
    for (const binary of ["code", "code-insiders"]) {
      expect(execService.exec).toHaveBeenCalledWith(
        binary,
        ["--help"],
        expect.objectContaining({ cwd: "/" }),
      );
    }
    expect(execService.exec).toHaveBeenCalledWith(
      lookupCommandFor(),
      ["agy"],
      expect.any(Object),
    );
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) =>
        msg.includes("No supported AI coding tools detected"),
      ),
    ).toBe(true);
  });

  it("--yes with all agents already configured shows unchanged paths", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });

    await initAction(
      { yes: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expectCursorRemoteNextSteps(logCalls);
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Cursor") &&
          msg.includes("unchanged") &&
          msg.includes("~/.cursor/mcp.json"),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("Nothing to install"))).toBe(
      false,
    );
    // The MCP server is still confirmed, with already-configured wording.
    expect(
      logCalls.some((msg) =>
        msg.includes('MCP server "GitHits" already configured'),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("Configured MCP server"))).toBe(
      false,
    );
  });

  it("migrates legacy local Cursor stdio config to the remote MCP", async () => {
    const configFiles: Record<string, string> = {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
    };
    const fs = createFsWithDetection(["/home/test/.cursor"], configFiles);
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initAction(
      { yes: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    const written = (fs.atomicWriteFile as ReturnType<typeof mock>).mock
      .calls[0]![1] as string;
    expect(JSON.parse(written).mcpServers.GitHits).toEqual({
      url: "https://mcp.githits.com",
    });
    const logCalls = getLogOutput();
    expectCursorRemoteNextSteps(logCalls);
  });

  it("migrates non-@latest local Cursor config to the remote MCP", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits", "mcp", "start"],
          },
        },
      }),
    });

    await initAction(
      { yes: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    const written = (fs.atomicWriteFile as ReturnType<typeof mock>).mock
      .calls[0]![1] as string;
    const parsed = JSON.parse(written);
    expect(parsed.mcpServers.GitHits).toEqual({
      url: "https://mcp.githits.com",
    });
  });

  it("rechecks a hosted repair when a duplicate appears after the scan", async () => {
    const path = "/home/test/.cline/data/settings/cline_mcp_settings.json";
    const fs = createFsWithDetection(["/home/test/.cline"], {
      [path]: '{"mcpServers":{"githits":{"url":"https://mcp.githits.com"}}}',
    });
    const read = fs.readFile;
    let reads = 0;
    fs.readFile = mock(async (file: string) =>
      file === path && ++reads > 2
        ? '{"mcpServers":{"githits":{"url":"https://mcp.githits.com"},"GitHits":{"command":"custom"}}}'
        : read(file),
    );
    await initAction(
      { installAgents: "cline", guidance: true, json: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );
    expect(process.exitCode).toBe(1);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    const result = JSON.parse(getLogOutput().join(""));
    expect(result.outcomes[0].message).toContain(
      "contains both `GitHits` and `githits`",
    );
    expect(result.guidance.status).toBe("skipped");
  });

  it("leaves ambiguous server names and guidance untouched in preserve mode", async () => {
    const fs = createFsWithDetection(["/home/test/.cline"], {
      "/home/test/.cline/data/settings/cline_mcp_settings.json":
        '{"mcpServers":{"GitHits":{"command":"first"},"githits":{"command":"second"}}}',
    });
    await initAction(
      { yes: true, guidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );
    expect(process.exitCode).toBe(1);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    const text = getLogOutput().join(" ").replace(/\s+/g, " ");
    expect(text).toContain("contains both `GitHits` and `githits`");
    expect(text).toContain(
      "Skipped until the GitHits entry above is fixed. Running setup again installs it.",
    );
    expect(text).toContain("Nothing was changed.");
  });

  it("cleans duplicate lowercase githits entry during explicit local setup", async () => {
    const fs = createFsWithDetection(["/home/test/.cline"], {
      "/home/test/.cline/data/settings/cline_mcp_settings.json": JSON.stringify(
        {
          mcpServers: {
            githits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
            GitHits: {
              command: "npx",
              args: ["-y", "githits", "mcp", "start"],
            },
          },
        },
      ),
    });

    await initAction(
      { yes: true, local: true, guidance: false },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    const written = (fs.atomicWriteFile as ReturnType<typeof mock>).mock
      .calls[0]![1] as string;
    const parsed = JSON.parse(written);
    expect(parsed.mcpServers.GitHits).toEqual({
      command: "npx",
      args: ["-y", "githits@latest", "mcp", "start"],
    });
    expect(parsed.mcpServers.githits).toBeUndefined();
  });

  it("continues to next agent when one fails", async () => {
    const lookupCmd = lookupCommandFor();
    // Claude (CLI, will fail) + cursor (config-file, should still work)
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        // Setup commands: fail
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "error" });
      }),
    });
    const promptService = createMockPromptService({
      confirm3: mock(() => Promise.resolve("always" as ConfirmChoice)),
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    // Both should be attempted
    expect(execService.exec).toHaveBeenCalled();
    expect(fs.atomicWriteFile).toHaveBeenCalled();

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Setup completed with errors")),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("GitHits is connected"))).toBe(
      false,
    );
    expect(logCalls.join("\n")).toMatch(/Claude Code\s+failed/);
  });

  it("accepts Gemini already-exists output when the stdio MCP verifies", async () => {
    const lookupCmd = lookupCommandFor();
    const configFiles: Record<string, string> = {};
    const fs = createFsWithDetection([], configFiles);
    const promptService = createLocalFirstPromptService();
    let listCalls = 0;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} gemini`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/gemini\n",
            stderr: "",
          });
        }
        if (key === "gemini mcp list") {
          listCalls += 1;
          return Promise.resolve({
            exitCode: 0,
            stdout:
              listCalls > 1
                ? "githits: npx -y githits@latest mcp start (stdio)\n"
                : "",
            stderr: "",
          });
        }
        if (key === "gemini extensions uninstall githits") {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: 'Extension "githits" is not installed.\n',
          });
        }
        if (key === "gemini mcp remove --scope user githits") {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: 'MCP server "githits" was not found.\n',
          });
        }
        if (
          key ===
          "gemini mcp add --transport stdio --scope user githits npx -- -y githits@latest mcp start"
        ) {
          configFiles["/home/test/.gemini/settings.json"] = CLAUDE_USER_CONFIG;
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: 'MCP server "githits" already exists.\n',
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    expect(execService.exec).toHaveBeenCalledWith("gemini", [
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
    ]);
    expect(listCalls).toBe(0);
    const output = [...getLogOutput(), ...getErrorOutput()];
    expect(output.some((msg) => msg.includes("failed to configure"))).toBe(
      false,
    );
  });

  it("marks Gemini setup as failed when the stdio MCP is not present after setup", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    const promptService = createLocalFirstPromptService({
      confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
    });
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} gemini`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/gemini\n",
            stderr: "",
          });
        }
        if (key === "gemini mcp list") {
          return Promise.resolve({
            exitCode: 0,
            stdout: "",
            stderr: "",
          });
        }
        if (key === "gemini extensions uninstall githits") {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: 'Extension "githits" is not installed.\n',
          });
        }
        if (key === "gemini mcp remove --scope user githits") {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: 'MCP server "githits" was not found.\n',
          });
        }
        if (
          key ===
          "gemini mcp add --transport stdio --scope user githits npx -- -y githits@latest mcp start"
        ) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "Added MCP server.\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = [...getLogOutput(), ...getErrorOutput()];
    expect(
      logCalls.some((msg) =>
        msg.includes("verification failed: not configured after setup"),
      ),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("failed to configure"))).toBe(
      true,
    );
    expect(logCalls.join("\n")).toMatch(/Gemini CLI\s+failed/);
  });

  it("does not attempt Gemini setup when only .gemini directory exists", async () => {
    const fs = createFsWithDetection(["/home/test/.gemini"]);
    const promptService = createMockPromptService();
    const execService = createMockExecService();

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService,
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("supported tools not found")),
    ).toBe(true);
    expect(
      logCalls.some(
        (msg) => msg.includes("Setting up") && msg.includes("Gemini CLI"),
      ),
    ).toBe(false);
    expect(promptService.confirm3).not.toHaveBeenCalled();
  });

  it("handles Ctrl+C on checkbox prompt gracefully", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const promptService = createMockPromptService({
      checkbox: mock(() =>
        Promise.reject(new ExitPromptError("User force closed")),
      ),
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("cancelled"))).toBe(true);
  });

  it("rethrows non-ExitPromptError from checkbox", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const promptService = createMockPromptService({
      checkbox: mock(() => Promise.reject(new Error("Unexpected error"))),
    });

    await expect(
      initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps: createAlreadyAuthLoginDeps(),
        },
      ),
    ).rejects.toThrow("Unexpected error");
  });

  it("shows 'Setup skipped' when all unconfigured agents are skipped", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    const promptService = createMockPromptService({
      checkbox: mock(() => Promise.resolve([])),
    });

    await initAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
        createLoginDeps: createAlreadyAuthLoginDeps(),
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Nothing selected, no changes made")),
    ).toBe(true);
  });

  describe("login integration", () => {
    it.each([-60000, 60000])(
      "keeps refresh recovery in setup with expiry offset %d",
      async (offset) => {
        const deps = await createUnauthLoginDeps()();
        const tokens = createValidTokenData({
          createdAt: new Date(Date.now() - 7200_000).toISOString(),
          expiresAt: new Date(Date.now() + offset).toISOString(),
        });
        const authStorage = createMockAuthStorage({
          loadTokens: mock(async () => tokens),
          loadClient: mock(async () => defaultClientRegistration),
          saveTokens: mock(async () => {
            throw new AuthStoragePolicyError("unavailable");
          }),
        });
        const createLoginDeps = mock(() =>
          createInitLoginDependencies(
            { refreshFailureMode: "return-undefined" },
            async (options) => {
              const manager = new TokenManager({
                ...deps,
                authStorage,
                ...options,
              });
              return {
                ...deps,
                authStorage,
                hasValidToken: !!(await manager.getToken()),
              };
            },
          ),
        );
        await initAction(
          { yes: true, guidance: false },
          {
            fileSystemService: createFsWithDetection(["/home/test/.cline"]),
            promptService: createMockPromptService(),
            execService: createMockExecService(),
            createLoginDeps,
          },
        );
        const output = normalizeHumanOutput();
        expect(
          output.match(/Could not save your refreshed GitHits sign-in/g),
        ).toHaveLength(1);
        expect(
          output.match(/npx -y githits@latest login --force/g),
        ).toHaveLength(1);
        expect(output).not.toContain("Ready");
        expect(getErrorOutput()).toEqual([]);
        expect(deps.authService.refreshAccessToken).toHaveBeenCalledTimes(1);
        expect(createLoginDeps).toHaveBeenCalledTimes(1);
      },
    );
    it.each([false, true])(
      "offers storage choices for unavailable keychain (shell override %s)",
      async (shell) => {
        const previous = process.env.GITHITS_AUTH_STORAGE;
        if (shell) process.env.GITHITS_AUTH_STORAGE = "keychain";
        else delete process.env.GITHITS_AUTH_STORAGE;
        try {
          await initAction(
            { yes: true, guidance: false },
            {
              fileSystemService: createFsWithDetection(["/home/test/.cline"]),
              promptService: createMockPromptService(),
              execService: createMockExecService(),
              createLoginDeps: async () => {
                throw new AuthStoragePolicyError(
                  "private-path",
                  "/home/test/.config/githits/config.toml",
                );
              },
            },
          );
          const output = normalizeHumanOutput();
          expect(output).toContain("Could not read your saved GitHits sign-in");
          expect(output).toContain(
            shell
              ? "GITHITS_AUTH_STORAGE=file"
              : "~/.config/githits/config.toml",
          );
          expect(output).not.toContain(
            shell ? "[auth]" : "GITHITS_AUTH_STORAGE=file",
          );
          if (!shell)
            expect(output).toContain(
              "If the section already exists, update it.",
            );
          expect(output).not.toMatch(
            /Login failed|private-path|Ready|Continuing without/,
          );
          expect(output.match(/npx -y githits@latest login/g)).toHaveLength(1);
        } finally {
          if (previous === undefined) delete process.env.GITHITS_AUTH_STORAGE;
          else process.env.GITHITS_AUTH_STORAGE = previous;
        }
      },
    );
    it.each(["retry", "cancel"])(
      "keeps guided %s after keychain read failure",
      async (choice) => {
        const fs = createFsWithDetection(["/home/test/.cline"]);
        const promptService = createLocalFirstPromptService({
          select: mock((message, choices, defaultValue) =>
            Promise.resolve(
              String(message).trim() === "What would you like to do?"
                ? choice
                : (defaultValue ?? choices[0]?.value),
            ),
          ),
        });
        let attempt = 0;
        await initAction(
          { guidance: false },
          {
            fileSystemService: fs,
            promptService,
            execService: createMockExecService(),
            createLoginDeps: async () => {
              if (++attempt === 1)
                throw new AuthStoragePolicyError(
                  "unavailable",
                  "/home/test/.config/githits/config.toml",
                );
              return {
                ...(await createUnauthLoginDeps()()),
                hasValidToken: true,
              };
            },
          },
        );
        const output = normalizeHumanOutput();
        expect(output).toContain("Could not read your saved GitHits sign-in");
        expect(output).not.toContain("Unlock or fix");
        if (choice === "cancel")
          expect(fs.atomicWriteFile).not.toHaveBeenCalled();
        else expect(output).toContain("Ready");
      },
    );
    it.each([true, false])(
      "retains callback port and browser choice after timeout (browser %s)",
      async (browser) => {
        const deps = await createUnauthLoginDeps()();
        deps.authService.startCallbackServer = mock(async (port: number) => ({
          port,
          result: new Promise<never>(() => {}),
          close: async () => {},
        }));
        const original = setTimeout;
        globalThis.setTimeout = ((callback: () => void, delay: number) =>
          original(
            callback,
            delay === 300_000 ? 0 : delay,
          )) as typeof setTimeout;
        try {
          await initAction(
            { yes: true, guidance: false, port: 9001, browser },
            {
              fileSystemService: createFsWithDetection(["/home/test/.cline"]),
              promptService: createMockPromptService(),
              execService: createMockExecService(),
              createLoginDeps: async () => deps,
            },
          );
          const output = normalizeHumanOutput();
          expect(output).toContain("The browser link has expired.");
          expect(output).toContain(
            "npx -y githits@latest login --no-browser --port 9001",
          );
          expect(
            output.includes("npx -y githits@latest login --port 9001"),
          ).toBe(browser);
          expect(output).not.toMatch(/Ready|Continuing without|Login failed/);
        } finally {
          globalThis.setTimeout = original;
        }
      },
    );
    it("keeps the override correction when MCP installation fails", async () => {
      const fs = createFsWithDetection(["/home/test/.cline"]);
      fs.atomicWriteFile = mock(async () => {
        throw new Error("Read-only folder");
      });
      await initAction(
        { yes: true, guidance: false },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService: createMockExecService(),
          createLoginDeps: async () => ({
            ...(await createUnauthLoginDeps()()),
            envApiToken: "fixture\nline",
            hasValidToken: true,
          }),
        },
      );
      expect(process.exitCode).toBe(1);
      expect(normalizeHumanOutput()).toContain(
        "GITHITS_API_TOKEN contains a line break",
      );
      expect(normalizeHumanOutput()).toContain(
        "npx -y githits@latest auth status",
      );
      expect(normalizeHumanOutput()).not.toMatch(
        /Ready|MCP is configured|fixture|login/,
      );
    });
    it("reports an unavailable client during early refresh instead of Ready", async () => {
      const deps = await createUnauthLoginDeps()();
      const tokens = createValidTokenData({
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const authStorage = createMockAuthStorage({
        loadTokens: mock(async () => tokens),
        loadClient: mock(async () => {
          throw new AuthStoragePolicyError(
            "unavailable",
            "/home/test/.config/githits/config.toml",
          );
        }),
      });
      const manager = new TokenManager({
        ...deps,
        authStorage,
        refreshFailureMode: "return-undefined",
      });
      await initAction(
        { yes: true, guidance: false },
        {
          fileSystemService: createFsWithDetection(["/home/test/.cline"]),
          promptService: createMockPromptService(),
          execService: createMockExecService(),
          createLoginDeps: async () => ({
            ...deps,
            hasValidToken: !!(await manager.getToken()),
          }),
        },
      );
      expect(normalizeHumanOutput()).toContain(
        "Could not read your saved GitHits sign-in",
      );
      expect(normalizeHumanOutput()).not.toContain("Ready");
      expect(deps.authService.refreshAccessToken).not.toHaveBeenCalled();
      const requestManager = new TokenManager({ ...deps, authStorage });
      expect(await requestManager.getToken()).toBeDefined();
    });

    it("preserves lock timeout recovery when the final save fails", async () => {
      const deps = await createUnauthLoginDeps()();
      deps.authStorage.saveAuthSession = mock(async (baseUrl: string) => {
        if (!baseUrl.includes("__githits_storage_probe__"))
          throw new AuthStorageLockTimeoutError(
            "Timed out waiting for GitHits auth storage lock at ~/.githits/auth.lock. After stopping all GitHits CLI and MCP processes, remove this directory and retry.",
          );
      });
      await initAction(
        { yes: true, guidance: false },
        {
          fileSystemService: createFsWithDetection(["/home/test/.cline"]),
          promptService: createMockPromptService(),
          execService: createMockExecService(),
          createLoginDeps: async () => deps,
        },
      );
      const output = normalizeHumanOutput();
      expect(output).toContain(
        "Timed out waiting for GitHits auth storage lock",
      );
      expect(output).toContain("remove this directory and retry.");
      expect(output).toContain("npx -y githits@latest login --force");
    });
    it.each(["cancel", "continue_without_auth"])(
      "keeps keychain recovery after confirming browser sign-in (%s)",
      async (choice) => {
        const fs = createFsWithDetection(["/home/test/.cline"]);
        const deps = await createUnauthLoginDeps()();
        deps.authStorage.loadTokens = mock(async () => {
          throw new AuthStoragePolicyError(
            "unavailable",
            "/home/test/.config/githits/config.toml",
          );
        });
        const promptService = createLocalFirstPromptService({
          select: mock((message, choices, defaultValue) => {
            if (String(message).trim() === "What would you like to do?") {
              expect(JSON.stringify(choices)).not.toContain(
                "githits@latest login",
              );
              return Promise.resolve(choice);
            }
            return Promise.resolve(defaultValue ?? choices[0]?.value);
          }),
        });
        await initAction(
          { guidance: false },
          {
            fileSystemService: fs,
            promptService,
            execService: createMockExecService(),
            createLoginDeps: async () => deps,
          },
        );
        const output = normalizeHumanOutput();
        expect(output).toContain("Could not read your saved GitHits sign-in");
        expect(deps.browserService.open).not.toHaveBeenCalled();
        expect(output.match(/githits@latest login/g) ?? []).toHaveLength(
          choice === "cancel" ? 0 : 1,
        );
        if (choice === "cancel") {
          expect(fs.atomicWriteFile).not.toHaveBeenCalled();
          expect(output).not.toContain("Next Steps");
        } else expect(output).toContain("Unlock or fix your system keychain");
      },
    );
    it("runs login flow and proceeds when already authenticated", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      const promptService = createLocalFirstPromptService({
        confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
      });

      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps: createAlreadyAuthLoginDeps(),
        },
      );

      const logCalls = getLogOutput();
      expect(logCalls.some((msg) => msg.includes("Already signed in"))).toBe(
        true,
      );
      expect(
        logCalls.some((msg) =>
          msg.includes("Already signed in (local CLI auth only)"),
        ),
      ).toBe(true);
      expect(fs.atomicWriteFile).toHaveBeenCalled();
    });

    it("skips browser login when token resolution already refreshed auth", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      const promptService = createLocalFirstPromptService({
        confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
      });
      const discoverEndpoints = mock(() =>
        Promise.reject(new Error("login flow should not run")),
      );
      const open = mock(() =>
        Promise.reject(new Error("browser not expected")),
      );
      const loadTokens = mock(() =>
        Promise.resolve(
          createValidTokenData({
            expiresAt: new Date(Date.now() - 3600_000).toISOString(),
          }),
        ),
      );
      const createLoginDeps = mock(() =>
        Promise.resolve({
          authService: createMockAuthService({ discoverEndpoints }),
          authStorage: createMockAuthStorage({ loadTokens }),
          browserService: createMockBrowserService({ open }),
          mcpUrl: "https://mcp.githits.com",
          hasValidToken: true,
        }),
      );

      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps,
        },
      );

      const logCalls = getLogOutput();
      expect(logCalls.some((msg) => msg.includes("Already signed in"))).toBe(
        true,
      );
      expect(discoverEndpoints).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(loadTokens).not.toHaveBeenCalled();
      expect(fs.atomicWriteFile).toHaveBeenCalled();
    });

    it("registers a fresh client during init when token resolution found no token", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      const promptService = createLocalFirstPromptService({
        confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
      });
      const authStorage = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(null)),
      });
      const authService = createMockAuthService();
      const createLoginDeps = mock(() =>
        Promise.resolve({
          authService,
          authStorage,
          browserService: createMockBrowserService(),
          mcpUrl: "https://mcp.githits.com",
          hasValidToken: false,
        }),
      );

      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps,
        },
      );

      expect(authService.registerClient).toHaveBeenCalledTimes(1);
      expect(authStorage.clearActiveClient).not.toHaveBeenCalled();
      expect(authStorage.saveAuthSession).toHaveBeenCalledWith(
        "https://mcp.githits.com",
        expect.any(Object),
        expect.any(Object),
      );
      expect(fs.atomicWriteFile).toHaveBeenCalled();
    });

    it("runs login flow and proceeds on success", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      const promptService = createLocalFirstPromptService({
        confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
      });
      const createLoginDeps = mock(() =>
        Promise.resolve({
          authService: createMockAuthService(),
          authStorage: createMockAuthStorage(),
          browserService: createMockBrowserService(),
          mcpUrl: "https://mcp.githits.com",
        }),
      );

      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps,
        },
      );

      const logCalls = getLogOutput();
      expect(
        logCalls.some((msg) => msg.includes("Signed in successfully")),
      ).toBe(true);
      expect(fs.atomicWriteFile).toHaveBeenCalled();
    });

    it("opens browser login for a retained expired token after the init probe finds no usable token", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      const promptService = createLocalFirstPromptService({
        confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
      });
      const expiredToken = createValidTokenData({
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const authStorage = createMockAuthStorage({
        loadTokens: mock(() => Promise.resolve(expiredToken)),
      });
      const browserService = createMockBrowserService();
      const createLoginDeps = mock(() =>
        Promise.resolve({
          authService: createMockAuthService(),
          authStorage,
          browserService,
          mcpUrl: "https://mcp.githits.com",
          hasValidToken: false,
        }),
      );

      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps,
        },
      );

      expect(createLoginDeps).toHaveBeenCalledWith({
        refreshFailureMode: "return-undefined",
      });
      expect(browserService.open).toHaveBeenCalledTimes(1);
      expect(authStorage.saveAuthSession).toHaveBeenCalledWith(
        "https://mcp.githits.com",
        expect.any(Object),
        expect.any(Object),
      );
    });

    it("reports invalid environment configuration without prompting for another login", async () => {
      const error = new ServiceUrlConfigError(
        "Invalid GITHITS_ENV: use prod or dev.",
      );
      await expect(
        initAction(
          {},
          {
            fileSystemService: createFsWithDetection([
              "/home/test/.cursor",
              "/home/test/.codeium/windsurf",
            ]),
            promptService: createLocalFirstPromptService({
              confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
            }),
            execService: createMockExecService(),
            createLoginDeps: async () => {
              throw error;
            },
          },
        ),
      ).rejects.toBe(error);
      expect(normalizeHumanOutput()).not.toContain("githits login --force");
    });

    it("defaults to continuing setup after a sign-in service response error", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      const promptService = createLocalFirstPromptService({
        confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
        select: mock((message, choices, defaultValue) => {
          if (String(message).includes("Authentication failed")) {
            expect(defaultValue).toBe("continue_without_auth");
            return Promise.resolve("continue_without_auth");
          }
          return Promise.resolve(defaultValue ?? choices[0]?.value);
        }),
      });
      const discoverEndpoints = mock(() =>
        Promise.reject(
          new OAuthResponseError(
            "The GitHits sign-in service returned an incomplete response.",
          ),
        ),
      );
      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps: async () => ({
            authService: createMockAuthService({ discoverEndpoints }),
            authStorage: createMockAuthStorage(),
            browserService: createMockBrowserService(),
            mcpUrl: "https://mcp.githits.com",
          }),
        },
      );
      expect(discoverEndpoints).toHaveBeenCalledTimes(1);
      expect(normalizeHumanOutput()).toContain(
        "Continuing without authentication",
      );
    });

    it("reaches browser login again when retrying after an OAuth failure", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      let recoveryPrompts = 0;
      const promptService = createLocalFirstPromptService({
        confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
        select: mock((message, choices, defaultValue) => {
          if (String(message).includes("Authentication failed")) {
            recoveryPrompts++;
            return Promise.resolve("retry");
          }
          return Promise.resolve(defaultValue ?? choices[0]?.value);
        }),
      });
      const browserService = createMockBrowserService();
      const expiredToken = createValidTokenData({
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      let dependencyAttempts = 0;
      const createLoginDeps = mock((_options?: InitLoginDependencyOptions) => {
        dependencyAttempts++;
        const authService =
          dependencyAttempts === 1
            ? createMockAuthService({
                startCallbackServer: mock((port: number) =>
                  Promise.resolve({
                    port: port || 49152,
                    result: Promise.resolve({
                      type: "oauth_error" as const,
                      message: "OAuth attempt cancelled",
                    }),
                    close: mock(() => Promise.resolve()),
                  }),
                ),
              })
            : createMockAuthService();
        return Promise.resolve({
          authService,
          authStorage: createMockAuthStorage({
            loadTokens: mock(() => Promise.resolve(expiredToken)),
          }),
          browserService,
          mcpUrl: "https://mcp.githits.com",
          hasValidToken: false,
        });
      });

      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps,
        },
      );

      expect(createLoginDeps).toHaveBeenCalledTimes(2);
      expect(createLoginDeps.mock.calls).toEqual([
        [{ refreshFailureMode: "return-undefined" }],
        [{ refreshFailureMode: "return-undefined" }],
      ]);
      expect(browserService.open).toHaveBeenCalledTimes(2);
      expect(recoveryPrompts).toBe(1);
      expect(
        getLogOutput().some((msg) => msg.includes("Signed in successfully")),
      ).toBe(true);
    });

    it("prints login URL instead of opening browser with --no-browser", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      const browserService = createMockBrowserService();
      const authService = createMockAuthService();
      const promptService = createLocalFirstPromptService({
        confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
      });
      const createLoginDeps = mock(() =>
        Promise.resolve({
          authService,
          authStorage: createMockAuthStorage(),
          browserService,
          mcpUrl: "https://mcp.githits.com",
        }),
      );

      await initAction(
        { browser: false, port: 8765 },
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps,
        },
      );

      const logCalls = getLogOutput();
      expect(browserService.open).not.toHaveBeenCalled();
      expect(authService.startCallbackServer).toHaveBeenCalledWith(
        8765,
        "test-state",
      );
      expect(
        logCalls.some((msg) => msg.includes("We'll print a sign-in URL")),
      ).toBe(true);
      expect(
        logCalls.some((msg) => msg.includes("Open this URL in your browser:")),
      ).toBe(true);
      expect(
        logCalls.some((msg) =>
          msg.includes("https://accounts.githits.com/oauth/authorize"),
        ),
      ).toBe(true);
      expect(
        logCalls.some((msg) =>
          msg.includes("ssh -N -L 8765:127.0.0.1:8765 user@remote-host"),
        ),
      ).toBe(true);
      expect(fs.atomicWriteFile).toHaveBeenCalled();
    });

    it("keeps hosted steps and gives one forced-login action after a guided save failure", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      const promptService = createLocalFirstPromptService({
        select: mock((message, choices, defaultValue) => {
          if (String(message).trim() === "What would you like to do?") {
            expect(JSON.stringify(choices)).not.toContain(
              "githits@latest login",
            );
            return Promise.resolve("continue_without_auth");
          }
          return Promise.resolve(defaultValue ?? choices[0]?.value);
        }),
      });
      const createLoginDeps = mock(() =>
        Promise.resolve({
          authService: createMockAuthService(),
          authStorage: createMockAuthStorage({
            saveAuthSession: mock((baseUrl: string) =>
              baseUrl.includes("__githits_storage_probe__")
                ? Promise.resolve()
                : Promise.reject(
                    Object.assign(new Error("ENOSPC: private-path"), {
                      errno: [...getSystemErrorMap()].find(
                        ([, [code]]) => code === "ENOSPC",
                      )?.[0],
                    }),
                  ),
            ),
          }),
          browserService: createMockBrowserService(),
          mcpUrl: "https://mcp.githits.com",
        }),
      );

      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps,
        },
      );

      const output = normalizeHumanOutput();
      expect(output).toContain(
        "Sign-in completed, but GitHits could not save it. No space left on device.",
      );
      expect(output).not.toContain("private-path");
      expect(output).not.toContain("Continuing without authentication");
      expect(output).toContain("Complete sign-in in Grok Build (Cursor):");
      expect(output).toContain(
        "GitHits CLI (local integrations) Once credential storage works",
      );
      expect(output.match(/npx -y githits@latest login --force/g)).toHaveLength(
        1,
      );
      expect(output).not.toContain("auth status");
      expect(fs.atomicWriteFile).toHaveBeenCalled();
    });

    it("does not claim GitHits is ready after continuing without auth", async () => {
      const configFiles: Record<string, string> = {};
      const fs = createFsWithDetection(
        ["/home/test/.cursor", "/home/test/.codeium/windsurf"],
        configFiles,
      );
      fs.atomicWriteFile = mock((path: string, content: string) => {
        configFiles[path] = content;
        return Promise.resolve();
      });
      const promptService = createLocalFirstPromptService({
        select: mock((message, choices, defaultValue) => {
          if (String(message).includes("Authentication failed")) {
            return Promise.resolve("continue_without_auth");
          }
          return Promise.resolve(defaultValue ?? choices[0]?.value);
        }),
      });
      const createLoginDeps = mock(() =>
        Promise.resolve({
          authService: createMockAuthService({
            discoverEndpoints: mock(() =>
              Promise.reject(new Error("Network error")),
            ),
          }),
          authStorage: createMockAuthStorage(),
          browserService: createMockBrowserService(),
          mcpUrl: "https://mcp.githits.com",
        }),
      );

      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps,
        },
      );

      const logCalls = getLogOutput();
      expect(logCalls.some((msg) => msg.includes("Sign-in is required"))).toBe(
        true,
      );
      expect(logCalls.some((msg) => msg.includes("GitHits is connected"))).toBe(
        false,
      );
    });

    it("cancels setup when login fails and user declines to continue", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      const promptService = createLocalFirstPromptService({
        select: mock((message, choices, defaultValue) => {
          if (String(message).includes("Authentication failed")) {
            return Promise.resolve("cancel");
          }
          return Promise.resolve(defaultValue ?? choices[0]?.value);
        }),
      });
      const createLoginDeps = mock(() =>
        Promise.resolve({
          authService: createMockAuthService({
            discoverEndpoints: mock(() =>
              Promise.reject(new Error("Network error")),
            ),
          }),
          authStorage: createMockAuthStorage(),
          browserService: createMockBrowserService(),
          mcpUrl: "https://mcp.githits.com",
        }),
      );

      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps,
        },
      );

      const logCalls = getLogOutput();
      expect(logCalls.some((msg) => msg.includes("Setup cancelled"))).toBe(
        true,
      );
      expect(
        logCalls.some((msg) =>
          msg.includes("Run `npx -y githits@latest login` to authenticate."),
        ),
      ).toBe(false);
      expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    });

    it("--skip-login skips authentication step", async () => {
      const fs = createFsWithDetection([
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
      ]);
      const promptService = createLocalFirstPromptService({
        confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
      });
      const createLoginDeps = mock(() =>
        Promise.reject(new Error("should not be called")),
      );

      await initAction(
        { skipLogin: true },
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
          createLoginDeps,
        },
      );

      expect(createLoginDeps).not.toHaveBeenCalled();
      expect(fs.atomicWriteFile).toHaveBeenCalled();
    });

    it.each([
      new Error("Network error"),
      new OAuthResponseError(
        "The GitHits sign-in service returned an incomplete response.",
      ),
    ])(
      "--yes mode continues on login failure without prompting: %s",
      async (failure) => {
        const fs = createFsWithDetection([
          "/home/test/.cursor",
          "/home/test/.codeium/windsurf",
        ]);
        const promptService = createLocalFirstPromptService();
        const createLoginDeps = mock(() =>
          Promise.resolve({
            authService: createMockAuthService({
              discoverEndpoints: mock(() => Promise.reject(failure)),
            }),
            authStorage: createMockAuthStorage(),
            browserService: createMockBrowserService(),
            mcpUrl: "https://mcp.githits.com",
          }),
        );

        await initAction(
          { yes: true },
          {
            fileSystemService: fs,
            promptService,
            execService: createMockExecService(),
            createLoginDeps,
          },
        );

        expect(promptService.confirm3).not.toHaveBeenCalled();
        expect(createLoginDeps).toHaveBeenCalledWith({
          refreshFailureMode: "return-undefined",
        });
        expect(
          getLogOutput().some((msg) =>
            msg.includes("Continuing without authentication"),
          ),
        ).toBe(true);
        expect(normalizeHumanOutput()).toContain("Could not start sign-in:");
        expect(normalizeHumanOutput()).not.toContain(
          "Login failed: Could not start sign-in:",
        );
        if (failure instanceof OAuthResponseError) {
          expect(getLogOutput().join("\n")).toContain(
            "If this keeps happening, contact support@githits.com.",
          );
        }
        expect(fs.atomicWriteFile).toHaveBeenCalled();
      },
    );

    it("skips login when createLoginDeps is not provided", async () => {
      const configFiles: Record<string, string> = {};
      const fs = createFsWithDetection(
        ["/home/test/.cursor", "/home/test/.codeium/windsurf"],
        configFiles,
      );
      fs.atomicWriteFile = mock((path: string, content: string) => {
        configFiles[path] = content;
        return Promise.resolve();
      });
      const promptService = createLocalFirstPromptService({
        confirm3: mock(() => Promise.resolve("yes" as ConfirmChoice)),
      });

      await initAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
        },
      );

      const logCalls = getLogOutput();
      expect(
        logCalls.some((msg) => msg.includes("Checking authentication")),
      ).toBe(false);
      expect(logCalls.some((msg) => msg.includes("GitHits is connected"))).toBe(
        false,
      );
      expectAuthNotCheckedNextSteps(logCalls);
      expect(fs.atomicWriteFile).toHaveBeenCalled();
    });
  });
});

describe("initUninstallAction", () => {
  it("removes project GitHits config and preserves other servers", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
        Other: { command: "other" },
      },
      custom: true,
    });
    const fs = createFsWithDetection(["/repo"], {
      "/repo/.mcp.json": currentConfig,
      "/repo/.githits/init/project-setup.json": JSON.stringify({
        version: 1,
        projectSetup: { pi: { installedPackages: ["npm:pi-mcp-adapter"] } },
      }),
    });
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.mcp.json") return currentConfig;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        currentConfig = content;
      },
    );
    const promptService = createMockPromptService({
      confirm: mock(() => Promise.resolve(true)),
    });

    await initUninstallAction(
      { project: true },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(promptService.confirm).toHaveBeenCalledTimes(1);
    expect(promptService.confirm).toHaveBeenCalledWith(
      "Remove GitHits MCP config and guidance from this project?",
      false,
    );
    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.mcp.json",
      expect.any(String),
    );
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/repo/.githits/init/project-setup.json",
    );
    const parsed = JSON.parse(currentConfig);
    expect(parsed.mcpServers.GitHits).toBeUndefined();
    expect(parsed.mcpServers.Other).toEqual({ command: "other" });
    expect(parsed.custom).toBe(true);
  });

  it("removes empty project mcpServers while preserving other top-level config", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
      custom: true,
    });
    const fs = createFsWithDetection(["/repo"], {
      "/repo/.mcp.json": currentConfig,
    });
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.mcp.json") return currentConfig;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        currentConfig = content;
      },
    );

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.mcp.json",
      expect.any(String),
    );
    expect(fs.deleteFile).not.toHaveBeenCalled();
    expect(JSON.parse(currentConfig)).toEqual({ custom: true, mcpServers: {} });
  });

  it("removes both Pi project entries without running Pi", async () => {
    const config = JSON.stringify({ mcpServers: { GitHits: {}, other: {} } });
    const files: Record<string, string> = {
      "/repo/.mcp.json": config,
      "/repo/.pi/mcp.json": config,
    };
    const fs = createFsWithDetection(["/repo"], files);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      files[path] = content;
    }) as typeof fs.atomicWriteFile;
    const execService = createMockExecService();

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    for (const content of Object.values(files))
      expect(JSON.parse(content).mcpServers).toEqual({ other: {} });
    expect(execService.exec).not.toHaveBeenCalled();
  });

  it("removes project GitHits config when only GitHits config remains", async () => {
    const fs = createFsWithDetection(["/repo"], {
      "/repo/.mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
    });
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.mcp.json",
      expect.any(String),
    );
    expect(fs.deleteFile).not.toHaveBeenCalled();
  });

  for (const [reverse, linkedHome] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ]) {
    it.skipIf(process.platform === "win32")(
      `preserves project links to user guidance (reverse: ${reverse}, linked home: ${linkedHome})`,
      async () => {
        // Output names the resolved link target, and macOS links its temp folder.
        const root = await realpath(
          await mkdtemp(join(tmpdir(), "githits-guidance-")),
        );
        try {
          const home = join(root, "home");
          const project = join(root, "project");
          if (linkedHome) {
            await mkdir(join(root, "volume"));
            await symlink(join(root, "volume"), home);
          }
          const fs = new FileSystemServiceImpl();
          fs.getHomeDir = () => home;
          fs.getCwd = () => project;
          await mkdir(join(home, ".claude"), { recursive: true });
          await mkdir(join(project, ".agents"), { recursive: true });
          const skills = join(home, ".agents", "skills");
          const skill = join(skills, "githits-code", "SKILL.md");
          await mkdir(join(skills, "githits-code"), { recursive: true });
          await writeFile(skill, "installed");
          if (reverse) {
            const refs = join(skills, "githits-code", "references");
            await mkdir(refs);
            await writeFile(join(refs, "code-and-docs.md"), "kept");
            const local = join(project, ".agents", "skills", "githits-code");
            await mkdir(local, { recursive: true });
            await writeFile(join(local, "SKILL.md"), "local");
            await symlink(refs, join(local, "references"));
          } else {
            await symlink(skills, join(project, ".agents", "skills"));
          }
          const userFile = join(home, ".claude", "CLAUDE.md");
          const projectFile = join(project, "CLAUDE.md");
          const text = "keep\n<!-- githits -->\nold\n<!-- githits -->\n";
          const bytes = reverse
            ? Buffer.from(text)
            : Buffer.from("\ufeff" + text, "utf16le");
          await writeFile(reverse ? projectFile : userFile, bytes);
          await symlink(
            reverse ? projectFile : userFile,
            reverse ? userFile : projectFile,
          );
          const config = join(project, ".mcp.json");
          await writeFile(config, CLAUDE_USER_CONFIG);
          await initUninstallAction(
            { project: true, yes: true },
            {
              fileSystemService: fs,
              promptService: createMockPromptService(),
              execService: createMockExecService(),
            },
          );
          expect(await readFile(userFile)).toEqual(bytes);
          expect(await readFile(skill, "utf8")).toBe("installed");
          expect(JSON.parse(await readFile(config, "utf8")).mcpServers).toEqual(
            {},
          );
          expect(normalizeHumanOutput()).toContain(
            reverse
              ? "Kept `./CLAUDE.md`: your user file `~/.claude/CLAUDE.md` links to it."
              : "Kept `./CLAUDE.md`: it links to your user file `~/.claude/CLAUDE.md`.",
          );
          expect(normalizeHumanOutput()).toContain(
            reverse
              ? "Kept `./.agents/skills/githits-code/references`: it links to your user folder `~/.agents/skills/githits-code/references`."
              : "Kept `./.agents/skills`: it links to your user folder `~/.agents/skills`.",
          );
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      },
    );
  }

  it("does not write project uninstall when config is missing", async () => {
    const fs = createFsWithDetection(["/repo"]);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const promptService = createMockPromptService();

    await initUninstallAction(
      { project: true },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(promptService.confirm).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(fs.deleteFile).not.toHaveBeenCalled();
    expect(normalizeHumanOutput()).not.toContain("Config:");
    expect(normalizeHumanOutput()).toContain(
      "Nothing to uninstall in this project.",
    );
    expect(process.exitCode).toBe(0);
  });

  it("unlinks a dangling skill directory even when no other project work remains", async () => {
    const link = "/repo/.kiro/skills/githits-mcp";
    const fs = createFsWithDetection(["/repo"]);
    fs.getCwd = () => "/repo";
    fs.isSymbolicLink = mock(async (path) => path === link);
    fs.danglingLink = mock(async (path) =>
      path === link ? { link, target: "/missing" } : undefined,
    );
    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );
    expect(fs.deleteFile).toHaveBeenCalledWith(link);
    expect(normalizeHumanOutput()).toContain(
      "removed ./.kiro/skills/githits-mcp",
    );
    expect(normalizeHumanOutput()).not.toContain(
      "./.kiro/skills/githits-mcp/SKILL.md",
    );
  });

  it.each([false, true])(
    "reports a broken skill link after MCP setup (project=%s)",
    async (project) => {
      const files: Record<string, string> = {};
      const fs = createFsWithDetection(["/repo", "/home/test/.cursor"], files);
      fs.getCwd = () => "/repo";
      const base = project ? "/repo" : "/home/test";
      const link = base + "/.agents/skills/githits-mcp/SKILL.md";
      fs.danglingLink = mock(async (path) =>
        path === link ? { link, target: base + "/missing" } : undefined,
      );
      await initAction(
        {
          project,
          installAgents: "cursor",
          skipLogin: true,
          json: true,
          remote: true,
        },
        {
          fileSystemService: fs,
          execService: createMockExecService(),
          promptService: createMockPromptService(),
        },
      );
      const result = JSON.parse(getLogOutput()[0] ?? "{}");
      expect(result.guidance.status).toBe("failed");
      expect(result.guidance.message).toContain(
        "This file was left unchanged.",
      );
      expect(result.guidance.message).toContain(
        `\nnpx -y githits@latest init${project ? " --project" : ""} --install-agents cursor --remote --json`,
      );
      expect(result.outcomes[0].changes[0].change).toBe("created");
      expect(files[base + "/.cursor/mcp.json"]).toBeDefined();
      expect(process.exitCode).toBe(1);
    },
  );

  it("removes project guidance when no MCP config exists", async () => {
    const configFiles = createProjectGuidanceOnlyFiles();
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.deleteFile = mock(async (path: string) => {
      delete configFiles[path];
    }) as typeof fs.deleteFile;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    for (const skill of GITHITS_SKILL_CATALOG) {
      expect(
        configFiles[`/repo/.agents/skills/${skill.name}/SKILL.md`],
      ).toBeUndefined();
    }
    expect(configFiles["/repo/AGENTS.md"]).toBe("Existing\n");
    const output = normalizeHumanOutput();
    expect(output).toContain(
      `Done! Removed ${GITHITS_SKILL_CATALOG.length + 1} items from this project.`,
    );
    expect(output).toContain(
      "`./.agents/skills` is shared, so other tools that read it no longer see these skills.",
    );
  });

  it("asks only about config when the user keeps project guidance", async () => {
    const fs = createFsWithDetection(["/repo"], {
      "/repo/.mcp.json": '{"mcpServers":{"GitHits":{}}}',
    });
    fs.getCwd = () => "/repo";
    const promptService = createMockPromptService({
      confirm: mock(async () => false),
    });
    await initUninstallAction(
      { project: true, keepGuidance: true },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );
    expect(promptService.confirm).toHaveBeenCalledWith(
      "Remove GitHits MCP config from this project?",
      false,
    );
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it("preserves project guidance-only state with --keep-guidance", async () => {
    const configFiles = createProjectGuidanceOnlyFiles();
    const original = { ...configFiles };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;

    await initUninstallAction(
      { project: true, yes: true, keepGuidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(configFiles).toEqual(original);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(fs.deleteFile).not.toHaveBeenCalled();
  });

  it("does not remove project guidance-only state without non-interactive --yes", async () => {
    const configFiles = createProjectGuidanceOnlyFiles();
    const original = { ...configFiles };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;

    await initUninstallAction(
      { project: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        isInteractive: false,
      },
    );

    expect(configFiles).toEqual(original);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(fs.deleteFile).not.toHaveBeenCalled();
    expect(normalizeHumanOutput()).toContain("no changes were made");
  });

  it("treats an unreadable project guidance target as actionable", async () => {
    const fs = createFsWithDetection(["/repo"]);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.exists = mock(
      async (path: string) => path === "/repo/AGENTS.md",
    ) as typeof fs.exists;
    const readFile = fs.readFile;
    fs.readFile = mock(async (path: string) => {
      if (path === "/repo/AGENTS.md") {
        throw new Error("guidance secret failure");
      }
      return readFile(path);
    }) as typeof fs.readFile;

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const output = normalizeHumanOutput();
    expect(process.exitCode).toBe(1);
    expect(output).toContain(
      "Removed 0 items. Could not finish: - Could not read `./AGENTS.md`. Check file permissions, then run this again:",
    );
    expect(output.split("AGENTS.md")).toHaveLength(2);
    expect(output).not.toContain("guidance targets failed");
    expect(getLogOutput()).toContain(
      "        npx -y githits@latest uninstall --project --yes",
    );
    expect(output).not.toContain("guidance secret failure");
  });

  it("removes stale project guidance when no MCP config exists", async () => {
    const configFiles: Record<string, string> = {
      "/repo/AGENTS.md": [
        "Existing",
        "",
        GITHITS_GUIDANCE_MARKER,
        "old guidance",
        GITHITS_GUIDANCE_MARKER,
        "",
      ].join("\n"),
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(configFiles["/repo/AGENTS.md"]).toBe("Existing\n");
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/AGENTS.md",
      "Existing\n",
    );
    expect(normalizeHumanOutput()).toContain(
      "Done! Removed 1 item from this project.",
    );
  });

  it("keeps project uninstall scope when retrying invalid text", async () => {
    const fs = createFsWithDetection(["/repo"]);
    fs.getCwd = mock(() => "/repo");
    const read = fs.readFile;
    fs.readFile = mock(async (path: string, decoding?: "strict") => {
      if (path === "/repo/.mcp.json") {
        if (decoding) throw new InvalidUtf8Error(path);
        return '{"other":"�","mcpServers":{"GitHits":{}}}';
      }
      return read(path);
    });
    await initUninstallAction(
      { project: true, yes: true, keepGuidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );
    expect(process.exitCode).toBe(1);
    expect(getLogOutput().join("\n")).toContain(
      "npx -y githits@latest uninstall --project --yes --keep-guidance",
    );
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "prints a single project retry after both config and guidance repairs (encoding: %s)",
    async (encoding) => {
      const fs = createFsWithDetection(["/repo"], {
        "/repo/.cursor/mcp.json": '{"mcpServers":{"GitHits":{}}}',
        "/repo/AGENTS.md": "<!-- githits -->\nexisting\n<!-- githits -->\n",
      });
      fs.getCwd = mock(() => "/repo");
      const read = fs.readFile;
      fs.readFile = mock(async (path: string, decoding?: "strict") => {
        if (!encoding && path === "/repo/.mcp.json") return "{";
        if (path === "/repo/.mcp.json" || path === "/repo/AGENTS.md") {
          if (decoding) throw new InvalidUtf8Error(path);
          return path.endsWith(".json")
            ? '{"other":"�","mcpServers":{"GitHits":{}}}'
            : "caf�\n<!-- githits -->\nexisting\n<!-- githits -->\n";
        }
        return read(path);
      });
      await initUninstallAction(
        { project: true, yes: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService: createMockExecService(),
        },
      );
      const output = normalizeHumanOutput();
      const [repairs, end] = output.split(
        "npx -y githits@latest uninstall --project --yes",
      );
      expect(repairs).toContain(".mcp.json");
      expect(output).not.toContain("then run uninstall again");
      expect(repairs).toContain("AGENTS.md");
      expect(end?.trim()).toBe("");
      expect(process.exitCode).toBe(1);
    },
  );

  it("keeps the successful config and scoped retry when project instructions are invalid", async () => {
    const fs = createFsWithDetection(["/repo", "/home/test/.cursor"]);
    fs.getCwd = mock(() => "/repo");
    const read = fs.readFile;
    fs.readFile = mock(async (path: string, decoding?: "strict") => {
      if (path === "/repo/AGENTS.md") {
        if (decoding) throw new InvalidUtf8Error(path);
        return "caf�\n<!-- githits -->\nexisting\n<!-- githits -->\n";
      }
      return read(path);
    });
    const deps = {
      fileSystemService: fs,
      promptService: createMockPromptService(),
      execService: createMockExecService(),
      createLoginDeps: createAlreadyAuthLoginDeps(),
    };
    await initAction(
      {
        project: true,
        installAgents: "cursor",
        remote: true,
        json: true,
        skipLogin: true,
      },
      deps,
    );
    const payload = JSON.parse(getLogOutput()[0] ?? "{}");
    expect(payload.outcomes[0].changes[0]).toMatchObject({
      path: "/repo/.cursor/mcp.json",
      change: "created",
    });
    expect(payload.guidance.status).toBe("failed");
    expect(payload.guidance.message).toEndWith(
      "init --project --install-agents cursor --remote --json",
    );
    const previous = getLogOutput().length;
    await initUninstallAction({ project: true, yes: true }, deps);
    const lines = getLogOutput().slice(previous);
    expect(process.exitCode).toBe(1);
    expect(normalizeHumanOutput(lines)).toContain(
      "`./AGENTS.md` is not valid UTF-8 text. Save it as UTF-8, then run this again:",
    );
    expect(lines.join("\n").split("AGENTS.md")).toHaveLength(2);
    expect(lines).toContain(
      "        npx -y githits@latest uninstall --project --yes",
    );
  });

  it("leaves malformed project .mcp.json unchanged during uninstall", async () => {
    const fs = createFsWithDetection(["/repo"], {
      "/repo/.mcp.json": "{bad json",
    });
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const promptService = createMockPromptService();

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(process.exitCode).toBe(1);
    expect(promptService.confirm).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(fs.deleteFile).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "keeps project uninstall non-interactive without --yes (keep guidance: %s)",
    async (keepGuidance) => {
      const fs = createFsWithDetection(["/repo"], {
        "/repo/.mcp.json": JSON.stringify({
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        }),
      });
      fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;

      await initUninstallAction(
        { project: true, keepGuidance },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService: createMockExecService(),
          isInteractive: false,
        },
      );

      expect(fs.atomicWriteFile).not.toHaveBeenCalled();
      expect(fs.deleteFile).not.toHaveBeenCalled();
      expect(
        getLogOutput().some(
          (msg) =>
            msg.trim() ===
            `npx -y githits@latest uninstall --project --yes${keepGuidance ? " --keep-guidance" : ""}`,
        ),
      ).toBe(true);
    },
  );

  it("prompts for project scope and removes project config without scanning global agents", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const configFiles: Record<string, string> = {
      "/repo/.mcp.json": currentConfig,
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.mcp.json") return currentConfig;
        if (path in configFiles) return configFiles[path]!;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        currentConfig = content;
      },
    );
    const promptService = createMockPromptService({
      select: mock(() => Promise.resolve("project")) as PromptService["select"],
      confirm: mock(() => Promise.resolve(true)),
    });

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(promptService.select).toHaveBeenCalledTimes(1);
    expect(promptService.confirm).toHaveBeenCalledTimes(1);
    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.mcp.json",
      expect.any(String),
    );
  });

  it("does not run Pi cleanup for shared config without ownership marker", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const configFiles: Record<string, string> = {
      "/repo/.mcp.json": currentConfig,
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.mcp.json") return currentConfig;
        if (path in configFiles) return configFiles[path]!;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        currentConfig = content;
      },
    );
    const execService = createMockExecService();
    const promptService = createMockPromptService();

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService,
        execService,
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.mcp.json",
      expect.any(String),
    );
    expect(promptService.confirm).not.toHaveBeenCalled();
    expect(execService.exec).not.toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("pi remove npm:pi-mcp-adapter")),
    ).toBe(false);
    expect(logCalls.some((msg) => msg.includes("Uninstalling Pi"))).toBe(false);
    expect(
      logCalls.some((msg) =>
        msg.includes("Cleanup: setup installed for this project"),
      ),
    ).toBe(false);
    expect(logCalls.some((msg) => msg.includes("Claude Code"))).toBe(false);
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("GitHits project config") &&
          msg.includes("updated") &&
          msg.includes("./.mcp.json"),
      ),
    ).toBe(true);
  });

  it("does not remove global Pi adapter and clears ownership marker", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const configFiles: Record<string, string> = {
      "/repo/.mcp.json": currentConfig,
      "/repo/.githits/init/project-setup.json": JSON.stringify({
        version: 1,
        projectSetup: { pi: { installedPackages: ["npm:pi-mcp-adapter"] } },
      }),
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.mcp.json") return currentConfig;
        if (path in configFiles) return configFiles[path]!;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string, content: string) => {
        if (path === "/repo/.mcp.json") currentConfig = content;
        configFiles[path] = content;
      },
    );
    const execService = createMockExecService();

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(execService.exec).not.toHaveBeenCalled();
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/repo/.githits/init/project-setup.json",
    );
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) =>
        msg.includes("Cleanup: setup installed for this project"),
      ),
    ).toBe(false);
    expect(logCalls.some((msg) => msg.includes("Project setup cleanup"))).toBe(
      false,
    );
    expect(logCalls.some((msg) => msg.includes("Uninstalling Pi"))).toBe(false);
  });

  it("ignores null project marker entries during project uninstall", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const configFiles: Record<string, string> = {
      "/repo/.mcp.json": currentConfig,
      "/repo/.githits/init/project-setup.json": JSON.stringify({
        version: 1,
        projectSetup: { pi: null },
      }),
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.mcp.json") return currentConfig;
        if (path in configFiles) return configFiles[path]!;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        currentConfig = content;
      },
    );
    const execService = createMockExecService();

    await expect(
      initUninstallAction(
        { project: true, yes: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService,
        },
      ),
    ).resolves.toBeUndefined();

    expect(JSON.parse(currentConfig).mcpServers?.GitHits).toBeUndefined();
    expect(execService.exec).not.toHaveBeenCalled();
  });

  it("ignores non-array installedPackages during project uninstall", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const configFiles: Record<string, string> = {
      "/repo/.mcp.json": currentConfig,
      "/repo/.githits/init/project-setup.json": JSON.stringify({
        version: 1,
        projectSetup: {
          pi: { installedPackages: "npm:pi-mcp-adapter" },
        },
      }),
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.mcp.json") return currentConfig;
        if (path in configFiles) return configFiles[path]!;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        currentConfig = content;
      },
    );
    const execService = createMockExecService();

    await expect(
      initUninstallAction(
        { project: true, yes: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService,
        },
      ),
    ).resolves.toBeUndefined();

    expect(JSON.parse(currentConfig).mcpServers?.GitHits).toBeUndefined();
    expect(execService.exec).not.toHaveBeenCalled();
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/repo/.githits/init/project-setup.json",
    );
  });

  it("clears valid project marker entries while ignoring invalid siblings", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const configFiles: Record<string, string> = {
      "/repo/.mcp.json": currentConfig,
      "/repo/.githits/init/project-setup.json": JSON.stringify({
        version: 1,
        projectSetup: {
          bad: null,
          pi: {
            installedPackages: ["npm:pi-mcp-adapter", "npm:pi-mcp-adapter"],
          },
        },
      }),
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.mcp.json") return currentConfig;
        if (path in configFiles) return configFiles[path]!;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string, content: string) => {
        if (path === "/repo/.mcp.json") currentConfig = content;
        configFiles[path] = content;
      },
    );

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(JSON.parse(currentConfig).mcpServers?.GitHits).toBeUndefined();
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/repo/.githits/init/project-setup.json",
    );
  });

  it("clears ownership marker without checking whether Pi adapter is already absent", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const configFiles: Record<string, string> = {
      "/repo/.mcp.json": currentConfig,
      "/repo/.githits/init/project-setup.json": JSON.stringify({
        version: 1,
        projectSetup: { pi: { installedPackages: ["npm:pi-mcp-adapter"] } },
      }),
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.mcp.json") return currentConfig;
        if (path in configFiles) return configFiles[path]!;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        currentConfig = content;
      },
    );
    const execService = createMockExecService();

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(process.exitCode).not.toBe(1);
    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    expect(execService.exec).not.toHaveBeenCalled();
    expect(
      getLogOutput().some((msg) => msg.includes("Project setup cleanup")),
    ).toBe(false);
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/repo/.githits/init/project-setup.json",
    );
  });

  it("preserves ownership marker when project marker cleanup fails", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const marker = JSON.stringify({
      version: 1,
      projectSetup: { pi: { installedPackages: ["npm:pi-mcp-adapter"] } },
    });
    const configFiles: Record<string, string> = {
      "/repo/.mcp.json": currentConfig,
      "/repo/.githits/init/project-setup.json": marker,
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.mcp.json") return currentConfig;
        if (path in configFiles) return configFiles[path]!;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string, content: string) => {
        if (path === "/repo/.mcp.json") {
          currentConfig = content;
          configFiles[path] = content;
          return;
        }
        configFiles[path] = content;
      },
    );
    (fs.deleteFile as ReturnType<typeof mock>).mockImplementation(async () => {
      throw new Error("marker delete failed");
    });
    const execService = createMockExecService();

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(process.exitCode).toBe(1);
    expect(execService.exec).not.toHaveBeenCalled();
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/repo/.githits/init/project-setup.json",
    );
    expect(configFiles["/repo/.githits/init/project-setup.json"]).toBe(marker);
    expect(
      getLogOutput().some((msg) => msg.includes("marker delete failed")),
    ).toBe(true);
  });

  it("does not run project cleanup when config removal fails", async () => {
    const fs = createFsWithDetection(["/repo"], {
      "/repo/.mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      "/repo/.githits/init/project-setup.json": JSON.stringify({
        version: 1,
        projectSetup: { pi: { installedPackages: ["npm:pi-mcp-adapter"] } },
      }),
    });
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async () => {
        throw new Error("Disk full");
      },
    );
    const execService = createMockExecService();

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(process.exitCode).toBe(1);
    expect(execService.exec).not.toHaveBeenCalled();
  });

  it("cleans legacy marker without claiming MCP config was removed", async () => {
    const fs = createFsWithDetection(["/repo"], {
      "/repo/.mcp.json": JSON.stringify({ mcpServers: {} }),
      "/repo/.githits/init/project-setup.json": JSON.stringify({
        version: 1,
        projectSetup: { pi: { installedPackages: ["npm:pi-mcp-adapter"] } },
      }),
    });
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const execService = createMockExecService();

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(execService.exec).not.toHaveBeenCalled();
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/repo/.githits/init/project-setup.json",
    );
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) =>
        msg.includes("Done! Removed 1 item from this project."),
      ),
    ).toBe(true);
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Legacy project setup marker") &&
          msg.includes("removed") &&
          msg.includes("./.githits/init/project-setup.json"),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("MCP configuration was removed from this project"),
      ),
    ).toBe(false);
  });

  it("keeps project uninstall failure exit code when sibling config removes", async () => {
    let cursorConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const fs = createFsWithDetection(["/repo"], {
      "/repo/.mcp.json": "{invalid",
      "/repo/.cursor/mcp.json": cursorConfig,
    });
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/repo/.cursor/mcp.json") return cursorConfig;
        if (path === "/repo/.mcp.json") return "{invalid";
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string, content: string) => {
        if (path === "/repo/.cursor/mcp.json") cursorConfig = content;
      },
    );

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(process.exitCode).toBe(1);
    expect(fs.atomicWriteFile).toHaveBeenCalledWith(
      "/repo/.cursor/mcp.json",
      expect.any(String),
    );
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("is not valid JSON or JSONC")),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("Done!"))).toBe(false);
  });

  it.each([false, true])(
    "reports legacy marker probe failure alongside project cleanup (guidance failure: %s)",
    async (guidanceFailure) => {
      let cursorConfig = JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      });
      const fs = createFsWithDetection(["/repo"], {
        "/repo/.cursor/mcp.json": cursorConfig,
      });
      fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
      (fs.readFile as ReturnType<typeof mock>).mockImplementation(
        async (path: string) => {
          if (guidanceFailure && path === "/repo/AGENTS.md")
            throw new Error("unreadable");
          if (path === "/repo/.cursor/mcp.json") return cursorConfig;
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        },
      );
      (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
        async (path: string, content: string) => {
          if (path === "/repo/.cursor/mcp.json") cursorConfig = content;
        },
      );
      (fs.exists as ReturnType<typeof mock>).mockImplementation(
        async (path) => {
          if (path === "/repo/.githits/init/project-setup.json") {
            throw new Error("marker stat failed");
          }
          return false;
        },
      );

      await initUninstallAction(
        { project: true, yes: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService: createMockExecService(),
        },
      );

      expect(process.exitCode).toBe(1);
      expect(fs.atomicWriteFile).toHaveBeenCalledWith(
        "/repo/.cursor/mcp.json",
        expect.any(String),
      );
      expect(JSON.parse(cursorConfig).mcpServers?.GitHits).toBeUndefined();
      const logCalls = getLogOutput();
      expect(logCalls.some((msg) => msg.includes("marker stat failed"))).toBe(
        true,
      );
      if (guidanceFailure) {
        expect(normalizeHumanOutput()).toContain(
          "Could not read `./AGENTS.md`",
        );
      } else {
        expect(
          logCalls.some((msg) => msg.includes("completed with errors")),
        ).toBe(true);
      }
    },
  );

  it("does not write when uninstall scope prompt is cancelled", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });
    const promptService = createMockPromptService({
      select: mock(() => Promise.reject(new ExitPromptError())),
    });

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(getLogOutput().some((msg) => msg.includes("No changes made"))).toBe(
      true,
    );
  });

  it("does not uninstall anything in non-interactive mode without yes", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
        isInteractive: false,
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(logCalls.join(" ")).toContain(
      "all configured tools for your user account",
    );
    expect(
      logCalls.some((msg) =>
        msg.includes("npx -y githits@latest uninstall --yes"),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("npx -y githits@latest uninstall --project --yes"),
      ),
    ).toBe(true);
  });

  it("prompts and removes configured config-file agents", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
        other: { command: "other" },
      },
    });
    const configFiles: Record<string, string> = {
      "/home/test/.cursor/mcp.json": currentConfig,
      "/home/test/.agents/skills/githits-mcp/SKILL.md": "skill",
    };
    const fs = createFsWithDetection(["/home/test/.cursor"], configFiles);
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/home/test/.cursor/mcp.json") {
          return currentConfig;
        }
        if (path in configFiles) return configFiles[path]!;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        currentConfig = content;
      },
    );
    // Default checkbox mock selects all pre-checked (configured) tools.
    const promptService = createMockPromptService();

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    // The selection checkbox is the consent — no per-agent confirm prompt.
    expect(promptService.checkbox).toHaveBeenCalledTimes(1);
    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(currentConfig);
    expect(parsed.mcpServers.GitHits).toBeUndefined();
    expect(parsed.mcpServers.other).toEqual({ command: "other" });
    const logCalls = getLogOutput();
    const cursor = logCalls.find((line) => line.includes("Cursor"))!;
    const guidance = logCalls.find((line) =>
      line.includes("GitHits guidance"),
    )!;
    expect(cursor.indexOf("updated")).toBeGreaterThan(0);
    expect(cursor.indexOf("updated")).toBe(guidance.indexOf("removed"));
    expect(logCalls.join("\n")).not.toMatch(
      /not detected|not configured|\n\n\n/,
    );
    expect(logCalls.some((msg) => msg.includes("Done!"))).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("Removed GitHits from 1 tool.")),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("Removed GitHits from 2 tools.")),
    ).toBe(false);
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("GitHits guidance") &&
          msg.includes("~/.agents/skills/githits-mcp/SKILL.md"),
      ),
    ).toBe(true);
  });

  it("--yes skips prompts", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": currentConfig,
    });
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async () => currentConfig,
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        currentConfig = content;
      },
    );
    const promptService = createMockPromptService();

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
  });

  it("removes legacy config entries that setup would migrate", async () => {
    let currentConfig = JSON.stringify({
      mcpServers: {
        githits: { url: "https://mcp.githits.com" },
        other: { command: "other" },
      },
    });
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": currentConfig,
    });
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async () => currentConfig,
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        currentConfig = content;
      },
    );

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(currentConfig);
    expect(parsed.mcpServers.githits).toBeUndefined();
    expect(parsed.mcpServers.other).toEqual({ command: "other" });
  });

  it("reports malformed detected config as failure without prompting", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": "{invalid",
    });
    const promptService = createMockPromptService();

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Uninstall completed with errors")),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("- Grok Build (Cursor):"))).toBe(
      true,
    );
    expect(
      logCalls.some((msg) => msg.includes("is not valid JSON or JSONC")),
    ).toBe(true);
  });

  it("reports non-ENOENT config read errors as failure", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"]);
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(async () => {
      throw Object.assign(new Error("Disk error"), { code: "EIO" });
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Uninstall completed with errors")),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("Cannot read"))).toBe(true);
  });

  it("skips agent when user responds no", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });
    // Deselecting everything in the checkbox keeps all tools.
    const promptService = createMockPromptService({
      checkbox: mock(() => Promise.resolve([])) as PromptService["checkbox"],
    });

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("Uninstall skipped"))).toBe(
      true,
    );
  });

  it("offers a single shared portable profile for removal without either launcher", async () => {
    process.env.VSCODE_PORTABLE = "/portable";
    const path = "/portable/user-data/User/mcp.json";
    const files = {
      [path]: JSON.stringify({
        servers: { GitHits: { command: "npx" }, Keep: {} },
      }),
    };
    const fs = createFsWithDetection(["/portable/user-data"], files);
    const promptService = createAgentSelectionPromptService("vscode");
    await initUninstallAction(
      { keepGuidance: true },
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );
    expect(process.exitCode).toBe(0);
    expect(promptService.checkbox).toHaveBeenCalledWith(expect.any(String), [
      expect.objectContaining({
        name: expect.stringContaining("portable (shared profile)"),
      }),
    ]);
    expect(JSON.parse(files[path])).toEqual({ servers: { Keep: {} } });
  });

  it("shortens a shared MCP entry under a linked home folder", async () => {
    const cursor = "/home/test/.cursor/mcp.json";
    const windsurf = "/home/test/.codeium/windsurf/mcp_config.json";
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.codeium/windsurf"],
      { [cursor]: CLAUDE_USER_CONFIG, [windsurf]: CLAUDE_USER_CONFIG },
    );
    fs.realpath = mock(async (path: string) =>
      [cursor, windsurf].includes(path)
        ? "/data/test/shared.json"
        : path.replace(/^\/home\/test/, "/data/test"),
    );
    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService: createAgentSelectionPromptService("windsurf"),
        execService: createMockExecService(),
      },
    );
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(normalizeHumanOutput()).toContain(
      "share the GitHits entry in `~/shared.json`.",
    );
  });

  it("rejects a partial selection sharing an MCP entry before removing anything", async () => {
    const cursor = "/home/test/.cursor/mcp.json";
    const windsurf = "/home/test/.codeium/windsurf/mcp_config.json";
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.codeium/windsurf"],
      { [cursor]: CLAUDE_USER_CONFIG, [windsurf]: CLAUDE_USER_CONFIG },
    );
    fs.realpath = mock(async (path: string) =>
      [cursor, windsurf].includes(path) ? "/home/test/shared.json" : path,
    );
    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService: createAgentSelectionPromptService("windsurf"),
        execService: createMockExecService(),
      },
    );
    expect(process.exitCode).toBe(1);
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(fs.deleteFile).not.toHaveBeenCalled();
    const text = normalizeHumanOutput();
    expect(text).toContain(
      "Windsurf and Grok Build (Cursor) share the GitHits entry in `~/shared.json`.",
    );
    expect(text).toContain(
      "To choose again, run: npx -y githits@latest uninstall No changes made.",
    );
    expect(text).not.toContain("completed with errors");
  });

  for (const yes of [false, true]) {
    it.skipIf(process.platform === "win32")(
      `removes a shared entry when both tools are selected (yes: ${yes})`,
      async () => {
        const home = await mkdtemp(join(tmpdir(), "githits-shared-"));
        try {
          const fs = new FileSystemServiceImpl();
          fs.getHomeDir = () => home;
          const shared = join(home, "shared.json");
          await writeFile(shared, CLAUDE_USER_CONFIG);
          for (const path of [
            join(home, ".cursor", "mcp.json"),
            join(home, ".codeium", "windsurf", "mcp_config.json"),
          ]) {
            await mkdir(fs.getDirname(path), { recursive: true });
            await symlink(shared, path);
          }
          await initUninstallAction(
            { yes, keepGuidance: true },
            {
              fileSystemService: fs,
              promptService: createMockPromptService(),
              execService: createMockExecService(),
            },
          );
          expect(process.exitCode).not.toBe(1);
          expect(JSON.parse(await readFile(shared, "utf8")).mcpServers).toEqual(
            {},
          );
        } finally {
          await rm(home, { recursive: true, force: true });
        }
      },
    );
  }

  it("protects the shared settings of an agent missing from PATH", async () => {
    const cursor = "/home/test/.cursor/mcp.json";
    const gemini = "/home/test/.gemini/settings.json";
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      [cursor]: CLAUDE_USER_CONFIG,
      [gemini]: CLAUDE_USER_CONFIG,
    });
    fs.realpath = mock(async (path: string) =>
      path === gemini ? cursor : path,
    );
    await initUninstallAction(
      { keepGuidance: true },
      {
        fileSystemService: fs,
        promptService: createAgentSelectionPromptService("cursor"),
        execService: createMockExecService(),
      },
    );
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(normalizeHumanOutput()).toContain(
      "Grok Build (Cursor) and Gemini CLI share the GitHits entry",
    );
    expect(normalizeHumanOutput()).toContain(
      "uninstall --keep-guidance No changes made.",
    );
  });

  it("checks a linked project entry before writing siblings even when decoding fails", async () => {
    const cursor = "/home/test/.cursor/mcp.json";
    const linked = "/repo/.cursor/mcp.json";
    const fs = createFsWithDetection(["/repo"], {
      "/repo/.mcp.json": CLAUDE_USER_CONFIG,
      [linked]: '{"note":"�","mcpServers":{"GitHits":{}}}',
    });
    fs.getCwd = mock(() => "/repo");
    fs.realpath = mock(async (path: string) =>
      path === cursor ? linked : path,
    );
    const read = fs.readFile;
    fs.readFile = mock(async (path: string, mode?: "strict") => {
      if (path === linked && mode) throw new InvalidUtf8Error(path);
      return read(path);
    });
    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(normalizeHumanOutput()).toContain(
      "Grok Build (Cursor) config is the same file as your user Grok Build (Cursor) config (`~/.cursor/mcp.json`)",
    );
  });

  for (const yes of [false, true]) {
    it(`rejects project removal through a linked user config before writes (yes: ${yes})`, async () => {
      const cursor = "/home/test/.cursor/mcp.json";
      const fs = createFsWithDetection(["/repo"], {
        "/repo/.mcp.json": CLAUDE_USER_CONFIG,
        "/repo/.cursor/mcp.json": CLAUDE_USER_CONFIG,
        [cursor]: CLAUDE_USER_CONFIG,
      });
      fs.getCwd = mock(() => "/repo");
      fs.realpath = mock(async (path: string) =>
        path === "/repo/.cursor/mcp.json" ? cursor : path,
      );
      const promptService = createMockPromptService();
      await initUninstallAction(
        { project: true, yes },
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
        },
      );
      expect(process.exitCode).toBe(1);
      expect(fs.atomicWriteFile).not.toHaveBeenCalled();
      expect(fs.deleteFile).not.toHaveBeenCalled();
      expect(promptService.confirm).not.toHaveBeenCalled();
      expect(normalizeHumanOutput()).toContain(
        "This project's Grok Build (Cursor) config is the same file as your user Grok Build (Cursor) config (`~/.cursor/mcp.json`)",
      );
      expect(normalizeHumanOutput()).toContain(
        "npx -y githits@latest uninstall --project No changes made.",
      );
    });

    it(`rejects home as project before removing user files (yes: ${yes})`, async () => {
      const fs = createFsWithDetection(["/home/test"], {
        "/home/test/.cursor/mcp.json": CLAUDE_USER_CONFIG,
      });
      fs.getCwd = fs.getHomeDir;
      await initUninstallAction(
        { project: true, yes },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService: createMockExecService(),
        },
      );
      expect(process.exitCode).toBe(1);
      expect(fs.atomicWriteFile).not.toHaveBeenCalled();
      expect(fs.deleteFile).not.toHaveBeenCalled();
      expect(normalizeHumanOutput()).toContain(
        "Your home folder is not a project",
      );
      expect(normalizeHumanOutput()).toContain(
        "npx -y githits@latest uninstall No changes made.",
      );
    });
  }

  it("removes all selected tools without per-agent prompts", async () => {
    let cursorConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    let windsurfConfig = cursorConfig;
    const fs = createFsWithDetection([
      "/home/test/.cursor",
      "/home/test/.codeium/windsurf",
    ]);
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/home/test/.cursor/mcp.json") return cursorConfig;
        if (path === "/home/test/.codeium/windsurf/mcp_config.json") {
          return windsurfConfig;
        }
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string, content: string) => {
        if (path === "/home/test/.cursor/mcp.json") cursorConfig = content;
        if (path === "/home/test/.codeium/windsurf/mcp_config.json") {
          windsurfConfig = content;
        }
      },
    );
    // Default checkbox selects both pre-checked configured tools.
    const promptService = createMockPromptService();

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(promptService.checkbox).toHaveBeenCalledTimes(1);
    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(2);
  });

  it("removes only the tools left selected in the checkbox", async () => {
    const githits = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const writes: string[] = [];
    const fs = createFsWithDetection([
      "/home/test/.cursor",
      "/home/test/.codeium/windsurf",
    ]);
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (
          path === "/home/test/.cursor/mcp.json" ||
          path === "/home/test/.codeium/windsurf/mcp_config.json"
        ) {
          return githits;
        }
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        writes.push(path);
      },
    );
    // Keep Windsurf by leaving only Cursor checked.
    const promptService = createAgentSelectionPromptService("cursor");

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(writes).toEqual(["/home/test/.cursor/mcp.json"]);
    const logCalls = getLogOutput();
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("Cursor") &&
          msg.includes("updated") &&
          msg.includes("~/.cursor/mcp.json"),
      ),
    ).toBe(true);
  });

  it("does not remove unrelated guidance when only Claude Desktop is selected", async () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    const desktopConfigPath =
      "/home/test/Library/Application Support/Claude/claude_desktop_config.json";
    const guidanceFiles = {
      ...readCanonicalSkillFiles("/home/test/.claude/skills"),
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
      ...readCanonicalSkillFiles("/home/test/.hermes/skills"),
    };
    const configFiles: Record<string, string> = {
      [desktopConfigPath]: JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      ...guidanceFiles,
    };
    const fs = createFsWithDetection(
      ["/home/test/Library/Application Support/Claude"],
      configFiles,
    );
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;
    const promptService = createAgentSelectionPromptService("claude-desktop");

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(JSON.parse(configFiles[desktopConfigPath]!).mcpServers.GitHits).toBe(
      undefined,
    );
    expect(deleteCalls).toEqual([]);
    for (const [path, content] of Object.entries(guidanceFiles)) {
      expect(configFiles[path]).toBe(content);
    }
    expect(
      getLogOutput().some((line) => line.includes("GitHits guidance")),
    ).toBe(false);
  });

  it("does not claim to keep guidance for MCP-only installs", async () => {
    const fs = createFsWithDetection(
      [
        "/home/test/.cursor",
        "/home/test/.codeium/windsurf",
        "/home/test/.cline",
      ],
      {
        "/home/test/.cursor/mcp.json": CLAUDE_USER_CONFIG,
        "/home/test/.cline/data/settings/cline_mcp_settings.json":
          CLAUDE_USER_CONFIG,
      },
    );
    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );
    const output = normalizeHumanOutput();
    expect(output).not.toContain("Kept GitHits guidance");
  });

  it("preserves shared guidance usable by an unselected detected tool", async () => {
    const githitsConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const guidanceFiles = readCanonicalSkillFiles("/home/test/.agents/skills");
    const configFiles: Record<string, string> = {
      "/home/test/.cursor/mcp.json": githitsConfig,
      ...guidanceFiles,
    };
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.codeium/windsurf"],
      configFiles,
    );
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;
    const promptService = createAgentSelectionPromptService("cursor");

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(
      JSON.parse(configFiles["/home/test/.cursor/mcp.json"]!).mcpServers,
    ).toEqual({});
    expect(
      configFiles["/home/test/.codeium/windsurf/mcp_config.json"],
    ).toBeUndefined();
    expect(deleteCalls).toEqual([]);
    for (const [path, content] of Object.entries(guidanceFiles)) {
      expect(configFiles[path]).toBe(content);
    }
    expect(normalizeHumanOutput()).toContain(
      "Kept GitHits guidance in 4 places other tools may still use.",
    );
  });

  it("preserves shared guidance usable by an unselected configured tool", async () => {
    const githitsConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const guidanceFiles = readCanonicalSkillFiles("/home/test/.agents/skills");
    const configFiles: Record<string, string> = {
      "/home/test/.cursor/mcp.json": githitsConfig,
      "/home/test/.codeium/windsurf/mcp_config.json": githitsConfig,
      ...guidanceFiles,
    };
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.codeium/windsurf"],
      configFiles,
    );
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService: createAgentSelectionPromptService("cursor"),
        execService: createMockExecService(),
      },
    );

    expect(
      JSON.parse(configFiles["/home/test/.cursor/mcp.json"]!).mcpServers,
    ).toEqual({});
    expect(
      JSON.parse(configFiles["/home/test/.codeium/windsurf/mcp_config.json"]!)
        .mcpServers.GitHits,
    ).toBeDefined();
    expect(deleteCalls).toEqual([]);
    for (const [path, content] of Object.entries(guidanceFiles)) {
      expect(configFiles[path]).toBe(content);
    }
    expect(normalizeHumanOutput()).toContain(
      "Kept GitHits guidance in 4 places other tools may still use.",
    );
  });

  it("cleans all guidance with --yes when configured agents exist", async () => {
    const cursorConfigPath = "/home/test/.cursor/mcp.json";
    const guidanceFiles = readCanonicalSkillFiles("/home/test/.claude/skills");
    const configFiles: Record<string, string> = {
      [cursorConfigPath]: JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
      ...guidanceFiles,
    };
    const fs = createFsWithDetection(["/home/test/.cursor"], configFiles);
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(JSON.parse(configFiles[cursorConfigPath]!).mcpServers).toEqual({});
    expect([...deleteCalls].sort()).toEqual(Object.keys(guidanceFiles).sort());
    for (const path of Object.keys(guidanceFiles)) {
      expect(configFiles[path]).toBeUndefined();
    }
  });

  it("removes guidance owned by the selected tool", async () => {
    const kiroConfigPath = "/home/test/.kiro/settings/mcp.json";
    const guidanceFiles = readCanonicalSkillFiles("/home/test/.kiro/skills");
    const configFiles: Record<string, string> = {
      [kiroConfigPath]: JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      ...guidanceFiles,
    };
    const fs = createFsWithDetection(["/home/test/.kiro"], configFiles);
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;
    const promptService = createAgentSelectionPromptService("kiro");

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    expect(JSON.parse(configFiles[kiroConfigPath]!).mcpServers).toEqual({});
    expect([...deleteCalls].sort()).toEqual(Object.keys(guidanceFiles).sort());
    for (const path of Object.keys(guidanceFiles)) {
      expect(configFiles[path]).toBeUndefined();
    }
  });

  it("scopes the encoding refusal when another agent was removed", async () => {
    const fs = createFsWithDetection(
      ["/home/test/.cursor", "/home/test/.kiro"],
      {
        "/home/test/.kiro/settings/mcp.json":
          '{"mcpServers":{"GitHits":{"command":"old"}}}',
      },
    );
    const read = fs.readFile;
    fs.readFile = mock(async (path: string, mode?: "strict") => {
      if (path === "/home/test/.cursor/mcp.json") {
        if (mode) throw new InvalidUtf8Error(path);
        return '{"keep":"�","mcpServers":{"GitHits":{}}}';
      }
      return read(path);
    });
    await initUninstallAction(
      { yes: true, keepGuidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );
    const output = getLogOutput().join("\n");
    expect(output).toContain("Removed GitHits from 1 tool.");
    expect(output).toContain("Could not remove GitHits from 1 tool:");
    expect(output).toContain("This file was left unchanged.");
    expect(output).not.toContain("Nothing was changed.");
  });

  it("keeps uninstall flags and skips unrelated invalid files", async () => {
    const fs = createFsWithDetection([
      "/home/test/.cursor",
      "/home/test/.kiro",
    ]);
    const read = fs.readFile;
    fs.readFile = mock(async (path: string, mode?: "strict") => {
      if (path.endsWith("/mcp.json")) {
        if (mode) throw new InvalidUtf8Error(path);
        return path.includes(".cursor")
          ? '{"keep":"�","mcpServers":{"GitHits":{}}}'
          : '{"keep":"�"}';
      }
      return read(path);
    });
    await initUninstallAction(
      { yes: true, keepGuidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );
    const output = getLogOutput().join("\n");
    expect(output).toContain(
      "npx -y githits@latest uninstall --yes --keep-guidance",
    );
    expect(output).not.toContain("Kiro — not configured");
    expect(fs.atomicWriteFile).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "keeps retained guidance safe after partial cleanup (invalid second config: %s)",
    async (mixed) => {
      const path = "/home/test/.kiro/steering/AGENTS.md";
      const files: Record<string, string> = {
        "/home/test/.kiro/settings/mcp.json":
          '{"mcpServers":{"GitHits":{"command":"old"}}}',
        "/home/test/.cursor/mcp.json":
          '{"mcpServers":{"GitHits":{"url":"https://mcp.githits.com"}}}',
        [path]:
          "caf�\n<!-- githits -->\nuser notes\n<!-- githits -->\nexisting\n<!-- githits -->\n",
      };
      if (mixed) files["/home/test/.qwen/settings.json"] = "{";
      const fs = createFsWithDetection(
        ["/home/test/.cursor", "/home/test/.kiro", "/home/test/.qwen"],
        files,
      );
      const read = fs.readFile;
      fs.readFile = mock(async (file: string, mode?: "strict") => {
        if (file === path && mode) throw new InvalidUtf8Error(file);
        return read(file);
      });
      const promptService = createAgentSelectionPromptService("kiro");
      const choose = promptService.checkbox;
      promptService.checkbox = async (...args) => {
        if (mixed)
          expect(normalizeHumanOutput()).toContain(
            "Qwen Code — cannot inspect config",
          );
        return choose(...args);
      };
      await initUninstallAction(
        {},
        {
          fileSystemService: fs,
          promptService,
          execService: createMockExecService(),
        },
      );
      const output = getLogOutput().join("\n");
      expect(normalizeHumanOutput().trim()).toEndWith(
        "Uninstall completed with errors.",
      );
      expect(normalizeHumanOutput()).toContain(
        "the two `<!-- githits -->` lines around it. Keep all other text.",
      );
      if (mixed)
        expect(output).toContain(
          "npx -y githits@latest uninstall --keep-guidance",
        );
      else expect(output).not.toContain("npx -y githits@latest uninstall");
      expect(files["/home/test/.cursor/mcp.json"]).toContain("GitHits");
      expect(files["/home/test/.kiro/settings/mcp.json"]).not.toContain(
        "GitHits",
      );
    },
  );

  it.each([true, false])(
    "names the failed skill operation after a picker selection (link: %s)",
    async (link) => {
      const dir = "/home/test/.kiro/skills/githits-code";
      const file = `${dir}/SKILL.md`;
      const files: Record<string, string> = {
        "/home/test/.kiro/settings/mcp.json": '{"mcpServers":{"GitHits":{}}}',
        [file]: "installed",
      };
      const fs = createFsWithDetection(["/home/test/.kiro"], files);
      fs.isSymbolicLink = mock(async (path: string) => link && path === dir);
      fs.deleteFile = mock(async (path: string) => {
        if (path === dir) throw new Error("blocked unlink");
        delete files[path];
      });
      fs.deleteDirIfEmpty = mock(async (path: string) => {
        if (path === dir) throw new Error("blocked prune");
      });
      await initUninstallAction(
        {},
        {
          fileSystemService: fs,
          promptService: createAgentSelectionPromptService("kiro"),
          execService: createMockExecService(),
        },
      );
      const output = normalizeHumanOutput();
      expect(output).toContain(
        link
          ? "remove only the link. Keep its destination."
          : "remove the folder only if it is empty.",
      );
      expect(output).toContain("`~/.kiro/skills/githits-code`");
      expect(output).not.toContain("npx -y githits@latest uninstall");
      expect(file in files).toBe(link);
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([true, false])(
    "names the skill folder after a nested picker failure (pruning: %s)",
    async (prune) => {
      const dir = "/home/test/.kiro/skills/githits-code";
      const ref = `${dir}/references/code-and-docs.md`;
      const files: Record<string, string> = {
        "/home/test/.kiro/settings/mcp.json": '{"mcpServers":{"GitHits":{}}}',
        [`${dir}/SKILL.md`]: "installed",
        [ref]: "reference",
      };
      const fs = createFsWithDetection(["/home/test/.kiro"], files);
      fs.deleteFile = mock(async (path: string) => {
        if (!prune && path === ref) throw new Error("blocked unlink");
        delete files[path];
      });
      fs.deleteDirIfEmpty = mock(async (path: string) => {
        if (path === `${dir}/references`) throw new Error("blocked prune");
      });
      await initUninstallAction(
        {},
        {
          fileSystemService: fs,
          promptService: createAgentSelectionPromptService("kiro"),
          execService: createMockExecService(),
        },
      );
      expect(normalizeHumanOutput()).toContain(
        "Could not clean up GitHits guidance in `~/.kiro/skills/githits-code`.",
      );
      expect(files[`${dir}/SKILL.md`]).toBe("installed");
      expect(ref in files).toBe(!prune);
      expect(process.exitCode).toBe(1);
    },
  );

  it("does not suggest a broader retry after the last selected MCP entry is removed", async () => {
    const path = "/home/test/.kiro/steering/AGENTS.md";
    const orphan = "/home/test/.claude/skills/githits-mcp/SKILL.md";
    const files: Record<string, string> = {
      "/home/test/.kiro/settings/mcp.json":
        '{"mcpServers":{"GitHits":{"command":"old"}}}',
      [path]: "my own instructions",
      [orphan]: "unselected",
    };
    const fs = createFsWithDetection(["/home/test/.kiro"], files);
    const read = fs.readFile;
    fs.readFile = mock(async (file: string) => {
      if (file === path) throw new Error("unreadable");
      return read(file);
    });
    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService: createAgentSelectionPromptService("kiro"),
        execService: createMockExecService(),
      },
    );
    const output = normalizeHumanOutput();
    expect(output).not.toContain("npx -y githits@latest uninstall");
    expect(output).toContain("Could not read `~/.kiro/steering/AGENTS.md`");
    expect(output).toContain("If you find a GitHits block");
    expect(files[orphan]).toBe("unselected");
    expect(files["/home/test/.kiro/settings/mcp.json"]).not.toContain(
      "GitHits",
    );
    expect(process.exitCode).toBe(1);
  });

  it("preserves selected tool guidance when its MCP uninstall fails", async () => {
    const kiroConfigPath = "/home/test/.kiro/settings/mcp.json";
    const guidanceFiles = readCanonicalSkillFiles("/home/test/.kiro/skills");
    const configFiles: Record<string, string> = {
      [kiroConfigPath]: JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      ...guidanceFiles,
    };
    const fs = createFsWithDetection(["/home/test/.kiro"], configFiles);
    fs.atomicWriteFile = mock(async () => {
      throw Object.assign(new Error("read only"), { code: "EACCES" });
    }) as typeof fs.atomicWriteFile;
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService: createAgentSelectionPromptService("kiro"),
        execService: createMockExecService(),
      },
    );

    expect(
      JSON.parse(configFiles[kiroConfigPath]!).mcpServers.GitHits,
    ).toBeDefined();
    expect(deleteCalls).toEqual([]);
    for (const [path, content] of Object.entries(guidanceFiles)) {
      expect(configFiles[path]).toBe(content);
    }
    expect(process.exitCode).toBe(1);
  });

  it("removes configured CLI agents with verified commands", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    let removed = false;
    let checkCalls = 0;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          checkCalls += 1;
          return Promise.resolve(
            removed
              ? { exitCode: 1, stdout: "", stderr: CODEX_MISSING_OUTPUT }
              : {
                  exitCode: 0,
                  stdout: CODEX_CONFIGURED_OUTPUT,
                  stderr: "",
                },
          );
        }
        if (key === "codex mcp remove githits") {
          removed = true;
          return Promise.resolve({
            exitCode: 0,
            stdout: "Removed\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(execService.exec).toHaveBeenCalledWith("codex", [
      "mcp",
      "remove",
      "githits",
    ]);
    expect(checkCalls).toBe(2);
    expect(
      getLogOutput().some((msg) =>
        msg.includes("Uninstall completed with errors"),
      ),
    ).toBe(false);
  });

  it("removes disabled Codex entries without overwriting them", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    let removed = false;
    let checkCalls = 0;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          checkCalls += 1;
          return Promise.resolve(
            removed
              ? { exitCode: 1, stdout: "", stderr: CODEX_MISSING_OUTPUT }
              : {
                  exitCode: 0,
                  stdout: JSON.stringify({
                    name: "githits",
                    enabled: false,
                    transport: {
                      type: "stdio",
                      command: "custom",
                      args: ["--pinned"],
                    },
                  }),
                  stderr: "",
                },
          );
        }
        if (key === "codex mcp remove githits") {
          removed = true;
          return Promise.resolve({
            exitCode: 0,
            stdout: "Removed\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(execService.exec).toHaveBeenCalledWith("codex", [
      "mcp",
      "remove",
      "githits",
    ]);
    expect(checkCalls).toBe(2);
  });

  it("removes non-canonical Claude entries instead of reporting a probe failure", async () => {
    const lookupCmd = lookupCommandFor();
    const configFiles: Record<string, string> = {
      [CLAUDE_USER_CONFIG_PATH]: CLAUDE_NON_CANONICAL_USER_CONFIG,
    };
    const fs = createFsWithDetection([], configFiles);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        if (key === "claude mcp remove githits --scope user") {
          delete configFiles[CLAUDE_USER_CONFIG_PATH];
          return Promise.resolve({
            exitCode: 0,
            stdout: "Removed\n",
            stderr: "",
          });
        }
        if (key === "claude plugin uninstall githits") {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: "Plugin githits was not found\n",
          });
        }
        if (key === "claude plugin marketplace remove githits-plugins") {
          return Promise.resolve({
            exitCode: 1,
            stdout: "",
            stderr: "Marketplace githits-plugins was not found\n",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(execService.exec).toHaveBeenCalledWith("claude", [
      "mcp",
      "remove",
      "githits",
      "--scope",
      "user",
    ]);
    expect(configFiles[CLAUDE_USER_CONFIG_PATH]).toBeUndefined();
    expect(
      (execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([cmd, args]) => cmd === "claude" && (args as string[]).includes("get"),
      ),
    ).toBe(false);
    expect(
      getLogOutput().some((msg) => msg.includes("Could not check Claude Code")),
    ).toBe(false);
  });

  it("skips Claude uninstall when the user config is absent", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        if (`${cmd} ${args.join(" ")}` === `${lookupCmd} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(
      (execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([cmd, args]) =>
          cmd === "claude" &&
          (args as string[]).join(" ") !== "plugin list --json",
      ),
    ).toBe(false);
    expect(
      getLogOutput().some(
        (msg) => msg.includes("Claude Code") && msg.includes("not configured"),
      ),
    ).toBe(false);
  });

  for (const scenario of [
    "adapter and entry",
    "adapter only",
    "unwritable file",
    "invalid encoding",
  ]) {
    it(`removes only the Pi file entry: ${scenario}`, async () => {
      const file = "/home/test/.pi/agent/mcp.json";
      const configs = {
        [file]: JSON.stringify({
          mcpServers: {
            GitHits: { command: "old" },
            other: { command: "keep" },
          },
        }),
      };
      if (scenario === "adapter only")
        configs[file] = JSON.stringify({
          mcpServers: { other: { command: "keep" } },
        });
      const fs = createFsWithDetection([], configs);
      if (scenario === "invalid encoding") {
        const read = fs.readFile;
        fs.readFile = mock(async (path: string, mode?: "strict") => {
          if (path === file && mode) throw new InvalidUtf8Error(path);
          return read(path);
        });
      }
      // The write reports success, but the entry stays.
      if (scenario === "unwritable file")
        fs.atomicWriteFile = mock(async () => {});
      const execService = createMockExecService({
        exec: mock(async (command: string, args: string[]) => ({
          exitCode: command === lookupCommandFor() && args[0] === "pi" ? 0 : 1,
          stdout: "",
          stderr: "",
        })),
      });
      await initUninstallAction(
        { yes: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService,
        },
      );
      // Uninstall neither checks nor changes Pi packages.
      expect(
        (execService.exec as ReturnType<typeof mock>).mock.calls.some(
          ([command]) => command === "pi",
        ),
      ).toBe(false);
      const failed =
        scenario === "unwritable file" || scenario === "invalid encoding";
      expect(configs[file].includes("GitHits")).toBe(failed);
      expect(configs[file]).toContain("keep");
      expect(process.exitCode).toBe(failed ? 1 : 0);
      const output = getLogOutput().join("\n");
      expect(output).not.toContain("pi-mcp-adapter");
      if (scenario === "invalid encoding")
        expect(output).toContain(
          "Save it as UTF-8, then run `npx -y githits@latest uninstall --yes` again.",
        );
      if (scenario === "unwritable file") {
        expect(output).toContain("Pi still lists GitHits after removal.");
        expect(output.replace(/\s+/g, " ")).toContain(
          "Check `~/.pi/agent/mcp.json` for the GitHits entry, then run this again:",
        );
      }
    });
  }

  it("removes stale Pi config when Pi CLI is missing", async () => {
    const lookupCmd = lookupCommandFor();
    let piConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
          lifecycle: "eager",
        },
      },
    });
    const fs = createFsWithDetection([], {
      "/home/test/.pi/agent/mcp.json": piConfig,
    });
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async (path: string) => {
        if (path === "/home/test/.pi/agent/mcp.json") return piConfig;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        piConfig = content;
      },
    );
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} pi`) {
          return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(execService.exec).not.toHaveBeenCalledWith("pi", [
      "remove",
      "npm:pi-mcp-adapter",
    ]);
    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    expect(JSON.parse(piConfig).mcpServers.GitHits).toBeUndefined();
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Pi") && msg.includes("updated")),
    ).toBe(true);
  });

  it("removes stale Pi config from PI_CODING_AGENT_DIR when Pi CLI is missing", async () => {
    const originalPiDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = "~/custom-pi";
    try {
      const lookupCmd = lookupCommandFor();
      let piConfig = JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
            lifecycle: "eager",
          },
        },
      });
      const fs = createFsWithDetection([], {
        "/home/test/custom-pi/mcp.json": piConfig,
      });
      (fs.readFile as ReturnType<typeof mock>).mockImplementation(
        async (path: string) => {
          if (path === "/home/test/custom-pi/mcp.json") return piConfig;
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        },
      );
      (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
        async (_path: string, content: string) => {
          piConfig = content;
        },
      );
      const execService = createMockExecService({
        exec: mock((cmd: string, args: string[]) => {
          const key = `${cmd} ${args.join(" ")}`;
          if (key === `${lookupCmd} pi`) {
            return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
          }
          return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
        }),
      });

      await initUninstallAction(
        { yes: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService,
        },
      );

      expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
      expect(JSON.parse(piConfig).mcpServers.GitHits).toBeUndefined();
    } finally {
      if (originalPiDir !== undefined) {
        process.env.PI_CODING_AGENT_DIR = originalPiDir;
      } else {
        delete process.env.PI_CODING_AGENT_DIR;
      }
    }
  });

  it("removes Claude's direct entry and notes a plugin it leaves installed", async () => {
    const configFiles: Record<string, string> = {
      [CLAUDE_USER_CONFIG_PATH]: CLAUDE_USER_CONFIG,
    };
    const fs = createFsWithDetection([], configFiles);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCommandFor()} claude`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/claude\n",
            stderr: "",
          });
        }
        if (key === "claude mcp remove githits --scope user") {
          delete configFiles[CLAUDE_USER_CONFIG_PATH];
          return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
        }
        if (key === "claude plugin list --json") {
          return Promise.resolve({
            exitCode: 0,
            stdout: JSON.stringify([
              {
                id: "githits@githits-plugins",
                scope: "user",
                enabled: true,
                mcpServers: {
                  githits: { type: "http", url: "https://mcp.githits.com" },
                },
              },
            ]),
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true, keepGuidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    const claudeCalls = (execService.exec as ReturnType<typeof mock>).mock.calls
      .filter(([cmd]) => cmd === "claude")
      .map(([, args]) => (args as string[]).join(" "));
    expect(claudeCalls).toEqual([
      "mcp remove githits --scope user",
      "plugin list --json",
    ]);
    const output = getLogOutput().join("\n");
    expect(output).toContain(
      "The githits@githits-plugins Claude Code plugin still provides GitHits.",
    );
    expect(output).toContain("/plugin");
  });

  it("reports extension cleanup failure as warning after server removal", async () => {
    const lookupCmd = lookupCommandFor();
    const settings = "/home/test/.gemini/settings.json";
    const configFiles: Record<string, string> = {
      [settings]: CLAUDE_USER_CONFIG,
    };
    const fs = createFsWithDetection([], configFiles);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} gemini`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/gemini\n",
            stderr: "",
          });
        }
        if (key === "gemini mcp remove --scope user githits") {
          configFiles[settings] = "{}";
          return Promise.resolve({
            exitCode: 0,
            stdout: "Removed\n",
            stderr: "",
          });
        }
        if (key === "gemini extensions uninstall githits") {
          return Promise.resolve({ exitCode: 1, stdout: "", stderr: "boom\n" });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Gemini CLI") && msg.includes("ran")),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("Warning:"))).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("Uninstall completed with errors")),
    ).toBe(false);
  });

  it("renders multi-step uninstall commands as continuation rows", async () => {
    const lookupCmd = lookupCommandFor();
    const settings = "/home/test/.gemini/settings.json";
    const configFiles: Record<string, string> = {
      [settings]: CLAUDE_USER_CONFIG,
    };
    const fs = createFsWithDetection([], configFiles);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} gemini`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/gemini\n",
            stderr: "",
          });
        }
        if (key === "gemini mcp remove --scope user githits") {
          configFiles[settings] = "{}";
          return Promise.resolve({
            exitCode: 0,
            stdout: "Removed\n",
            stderr: "",
          });
        }
        if (key === "gemini extensions uninstall githits") {
          return Promise.resolve({
            exitCode: 0,
            stdout: "Removed\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    const removeRow = getLogOutput().find(
      (msg) => msg.includes("Gemini CLI") && msg.includes("gemini mcp remove"),
    );
    const extensionRow = getLogOutput().find((msg) =>
      msg.includes("gemini extensions uninstall githits"),
    );
    expect(removeRow).toBeDefined();
    expect(extensionRow).toBeDefined();
    expect(extensionRow).not.toContain("Gemini CLI");
    expect(extensionRow?.indexOf("gemini extensions uninstall")).toBe(
      removeRow?.indexOf("gemini mcp remove"),
    );
    expect(
      getLogOutput().some((msg) =>
        msg.includes("Uninstall completed with errors"),
      ),
    ).toBe(false);
  });

  it("reports CLI probe failures as inspection failures without prompting", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    const promptService = createMockPromptService();
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          return Promise.reject(new Error("probe exploded"));
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService,
        execService,
      },
    );

    expect(promptService.confirm3).not.toHaveBeenCalled();
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Uninstall completed with errors")),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("- Could not check Codex CLI")),
    ).toBe(true);
  });

  it("reports a failed post-uninstall probe as inconclusive", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    let checkCalls = 0;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          checkCalls += 1;
          if (checkCalls === 1) {
            return Promise.resolve({
              exitCode: 0,
              stdout: CODEX_CONFIGURED_OUTPUT,
              stderr: "",
            });
          }
          return Promise.reject(new Error("post-uninstall probe failed"));
        }
        if (key === "codex mcp remove githits") {
          return Promise.resolve({
            exitCode: 0,
            stdout: "Removed\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) =>
        msg.includes("Could not confirm GitHits removal from Codex CLI"),
      ),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("still lists GitHits after removal")),
    ).toBe(false);
    expect(checkCalls).toBe(2);
  });

  it("does not use the legacy Gemini extension as an uninstall fallback", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([], {
      "/home/test/.gemini/settings.json": "{",
    });
    (fs.exists as ReturnType<typeof mock>).mockImplementation(
      async (path: string) =>
        path === "/home/test/.gemini/extensions/githits/gemini-extension.json",
    );
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} gemini`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/gemini\n",
            stderr: "",
          });
        }
        if (key === "gemini mcp list") {
          return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(execService.exec).not.toHaveBeenCalledWith("gemini", [
      "mcp",
      "remove",
      "--scope",
      "user",
      "githits",
    ]);
    expect(execService.exec).not.toHaveBeenCalledWith("gemini", [
      "extensions",
      "uninstall",
      "githits",
    ]);
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Could not check Gemini CLI")),
    ).toBe(true);
  });

  it("reports Gemini probe failure as inspection failure without fallback", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([], {
      "/home/test/.gemini/settings.json": "{",
    });
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} gemini`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/gemini\n",
            stderr: "",
          });
        }
        if (key === "gemini mcp list") {
          return Promise.reject(new Error("probe exploded"));
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("- Could not check Gemini CLI")),
    ).toBe(true);
  });

  it("reports an empty Gemini MCP list as not configured", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    const promptService = createMockPromptService();
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} gemini`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/gemini\n",
            stderr: "",
          });
        }
        if (key === "gemini mcp list") {
          return Promise.resolve({
            exitCode: 0,
            stdout: "",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService,
        execService,
      },
    );

    expect(promptService.confirm3).not.toHaveBeenCalled();
    expect(execService.exec).not.toHaveBeenCalledWith("gemini", [
      "extensions",
      "uninstall",
      "githits",
    ]);
    const logCalls = getLogOutput();
    expect(
      logCalls.some(
        (msg) => msg.includes("Gemini CLI") && msg.includes("not configured"),
      ),
    ).toBe(false);
    expect(
      logCalls.some((msg) => msg.includes("Could not check Gemini CLI")),
    ).toBe(false);
  });

  it("preserves warnings when verification fails after removal", async () => {
    const lookupCmd = lookupCommandFor();
    const settings = "/home/test/.gemini/settings.json";
    const configFiles: Record<string, string> = {
      [settings]: CLAUDE_USER_CONFIG,
    };
    const fs = createFsWithDetection([], configFiles);
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} gemini`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/gemini\n",
            stderr: "",
          });
        }
        if (key === "gemini mcp remove --scope user githits") {
          return Promise.resolve({
            exitCode: 0,
            stdout: "Removed\n",
            stderr: "",
          });
        }
        if (key === "gemini extensions uninstall githits") {
          return Promise.resolve({ exitCode: 1, stdout: "", stderr: "boom\n" });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("still lists GitHits after removal")),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("Warning:"))).toBe(true);
    expect(logCalls.some((msg) => msg.includes("boom"))).toBe(true);
    // The command that did run stays visible even though verification failed.
    expect(
      logCalls.some(
        (msg) =>
          msg.includes("ran") &&
          msg.includes("gemini mcp remove --scope user githits"),
      ),
    ).toBe(true);
    expect(
      logCalls.some(
        (msg) => msg.includes("Gemini CLI") && msg.includes("failed"),
      ),
    ).toBe(true);
  });

  it("fails verification when CLI agent is not detected after uninstall", async () => {
    const lookupCmd = lookupCommandFor();
    const fs = createFsWithDetection([]);
    let lookupCount = 0;
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} codex`) {
          lookupCount += 1;
          return Promise.resolve(
            lookupCount === 1
              ? { exitCode: 0, stdout: "/usr/bin/codex\n", stderr: "" }
              : { exitCode: 1, stdout: "", stderr: "" },
          );
        }
        if (key === "codex mcp get githits --json") {
          return Promise.resolve({
            exitCode: 0,
            stdout: CODEX_CONFIGURED_OUTPUT,
            stderr: "",
          });
        }
        if (key === "codex mcp remove githits") {
          return Promise.resolve({
            exitCode: 0,
            stdout: "Removed\n",
            stderr: "",
          });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(execService.exec).toHaveBeenCalledWith("codex", [
      "mcp",
      "remove",
      "githits",
    ]);
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Uninstall completed with errors")),
    ).toBe(true);
    expect(
      logCalls.some((msg) => msg.includes("removal could not be confirmed")),
    ).toBe(true);
  });

  it("gives each remaining tool its own check and one shared retry", async () => {
    const fs = createFsWithDetection([], {
      [CLAUDE_USER_CONFIG_PATH]: CLAUDE_USER_CONFIG,
      "/home/test/.gemini/settings.json": CLAUDE_USER_CONFIG,
    });
    const execService = createMockExecService({
      exec: mock(async (cmd: string, args: string[]) => {
        if (
          cmd === lookupCommandFor() &&
          ["gemini", "claude", "codex", "pi"].includes(args[0] ?? "")
        ) {
          return { exitCode: 0, stdout: `/usr/bin/${args[0]}\n`, stderr: "" };
        }
        return {
          exitCode: cmd === "claude" || cmd === "gemini" ? 0 : 1,
          stdout: "",
          stderr: "",
        };
      }),
    });
    await initUninstallAction(
      { yes: true, keepGuidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );
    const output = getLogOutput().join("\n");
    expect(process.exitCode).toBe(1);
    expect(output).toContain("Check `~/.claude.json` for the GitHits entry.");
    expect(output).toContain(
      "Check `~/.gemini/settings.json` for the GitHits entry.",
    );
    expect(output).toContain("Could not check Codex CLI.");
    expect(output).not.toContain("pi list");
    expect(
      output.match(/npx -y githits@latest uninstall --yes --keep-guidance/g),
    ).toHaveLength(1);
  });

  it.each(["stale", "absent", "unrelated encoding error"])(
    "verifies Gemini settings when both removals report absence (%s)",
    async (scenario) => {
      const stillConfigured = scenario === "stale";
      const settings = "/home/test/.gemini/settings.json";
      const files = { [settings]: CLAUDE_USER_CONFIG };
      const fs = createFsWithDetection([], files);
      const read = fs.readFile;
      fs.readFile = mock(async (path: string, mode?: "strict") => {
        if (path === settings && mode && files[settings]!.includes("note"))
          throw new InvalidUtf8Error(path);
        return read(path);
      });
      const execService = createMockExecService({
        exec: mock(async (cmd: string, args: string[]) => {
          const key = `${cmd} ${args.join(" ")}`;
          if (key === `${lookupCommandFor()} gemini`) {
            return { exitCode: 0, stdout: "/usr/bin/gemini\n", stderr: "" };
          }
          if (
            key === "gemini mcp remove --scope user githits" &&
            !stillConfigured
          ) {
            files[settings] = scenario === "absent" ? "{}" : '{"note":"�"}';
          }
          return {
            exitCode: 1,
            stdout: "",
            stderr: cmd === "gemini" ? "Unknown server githits" : "",
          };
        }),
      });

      await initUninstallAction(
        { yes: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService,
        },
      );

      expect(execService.exec).toHaveBeenCalledWith("gemini", [
        "extensions",
        "uninstall",
        "githits",
      ]);
      expect(process.exitCode).toBe(stillConfigured ? 1 : 0);
      expect(
        getLogOutput().join("\n").includes("still lists GitHits after removal"),
      ).toBe(stillConfigured);
    },
  );

  it.each([true, false])(
    "verifies Codex absence when removal finds no entry (still configured: %s)",
    async (stillConfigured) => {
      let removed = false;
      const lookupCmd = lookupCommandFor();
      const fs = createFsWithDetection([]);
      const execService = createMockExecService({
        exec: mock((cmd: string, args: string[]) => {
          const key = `${cmd} ${args.join(" ")}`;
          if (key === `${lookupCmd} codex`) {
            return Promise.resolve({
              exitCode: 0,
              stdout: "/usr/bin/codex\n",
              stderr: "",
            });
          }
          if (key === "codex mcp get githits --json") {
            if (removed && !stillConfigured)
              return Promise.resolve({
                exitCode: 1,
                stdout: "",
                stderr: CODEX_MISSING_OUTPUT,
              });
            return Promise.resolve({
              exitCode: 0,
              stdout: CODEX_CONFIGURED_OUTPUT,
              stderr: "",
            });
          }
          if (key === "codex mcp remove githits") {
            removed = true;
            return Promise.resolve({
              exitCode: 0,
              stdout: "No MCP server named 'githits' found.\n",
              stderr: "",
            });
          }
          return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
        }),
      });

      await initUninstallAction(
        { yes: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService,
        },
      );

      const logCalls = getLogOutput();
      if (stillConfigured) {
        expect(logCalls.join("\n")).toContain(
          "still lists GitHits after removal",
        );
        expect(logCalls.join("\n")).not.toContain("Codex CLI — not configured");
        return;
      }
      expect(logCalls.join("\n")).not.toContain("codex mcp get");
      expect(logCalls.join("\n")).not.toContain("codex mcp remove");
      expect(
        logCalls.some((msg) => msg.includes("Codex CLI — not configured")),
      ).toBe(false);
      expect(
        logCalls.some((msg) => msg.includes("Nothing to uninstall.")),
      ).toBe(true);
      expect(
        logCalls.some((msg) =>
          msg.includes("Done! GitHits MCP configuration was removed"),
        ),
      ).toBe(false);
    },
  );

  it("continues to next agent when one uninstall fails", async () => {
    const lookupCmd = lookupCommandFor();
    let cursorConfig = JSON.stringify({
      mcpServers: {
        GitHits: {
          command: "npx",
          args: ["-y", "githits@latest", "mcp", "start"],
        },
      },
    });
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": cursorConfig,
    });
    (fs.readFile as ReturnType<typeof mock>).mockImplementation(
      async () => cursorConfig,
    );
    (fs.atomicWriteFile as ReturnType<typeof mock>).mockImplementation(
      async (_path: string, content: string) => {
        cursorConfig = content;
      },
    );
    const execService = createMockExecService({
      exec: mock((cmd: string, args: string[]) => {
        const key = `${cmd} ${args.join(" ")}`;
        if (key === `${lookupCmd} codex`) {
          return Promise.resolve({
            exitCode: 0,
            stdout: "/usr/bin/codex\n",
            stderr: "",
          });
        }
        if (key === "codex mcp get githits --json") {
          return Promise.resolve({
            exitCode: 0,
            stdout: CODEX_CONFIGURED_OUTPUT,
            stderr: "",
          });
        }
        if (key === "codex mcp remove githits") {
          return Promise.resolve({ exitCode: 1, stdout: "", stderr: "boom\n" });
        }
        return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      }),
    });

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService,
      },
    );

    expect(fs.atomicWriteFile).toHaveBeenCalledTimes(1);
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Uninstall completed with errors")),
    ).toBe(true);
    expect(logCalls.some((msg) => msg.includes("- Codex CLI:"))).toBe(true);
  });

  it("handles Ctrl+C on the selection prompt gracefully", async () => {
    const fs = createFsWithDetection(["/home/test/.cursor"], {
      "/home/test/.cursor/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            url: "https://mcp.githits.com",
          },
        },
      }),
    });
    const promptService = createMockPromptService({
      checkbox: mock(() =>
        Promise.reject(new ExitPromptError("User force closed")),
      ) as PromptService["checkbox"],
    });

    await initUninstallAction(
      {},
      {
        fileSystemService: fs,
        promptService,
        execService: createMockExecService(),
      },
    );

    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("Uninstall cancelled"))).toBe(
      true,
    );
  });

  it("removes project skill references even when SKILL.md is absent", async () => {
    const reference =
      "/repo/.agents/skills/githits-code/references/code-and-docs.md";
    const configFiles: Record<string, string> = {
      [reference]: "Code reference\n",
    };
    const fs = createFsWithDetection(["/repo"], configFiles);
    fs.getCwd = mock(() => "/repo");
    fs.deleteFile = mock(async (path: string) => {
      delete configFiles[path];
    });

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(configFiles[reference]).toBeUndefined();
    expect(fs.deleteFile).toHaveBeenCalledWith(reference);
  });

  it("removes GitHits guidance when uninstalling without MCP configs", async () => {
    const block = [
      "Existing",
      "",
      "<!-- githits -->",
      "old guidance",
      "<!-- githits -->",
      "",
    ].join("\n");
    const configFiles: Record<string, string> = {
      "/home/test/.agents/skills/githits-code/SKILL.md":
        "---\nname: githits-code\n---\n",
      "/home/test/.agents/skills/githits-mcp/SKILL.md":
        "---\nname: githits-mcp\n---\n",
      "/home/test/.agents/skills/githits-onboarding/SKILL.md":
        "---\nname: githits-onboarding\n---\n",
      "/home/test/.agents/skills/githits-package/SKILL.md":
        "---\nname: githits-package\n---\n",
      "/home/test/.cline/skills/githits-mcp/SKILL.md":
        "---\nname: githits-mcp\n---\n",
      "/home/test/.junie/skills/githits-mcp/SKILL.md":
        "---\nname: githits-mcp\n---\n",
      "/home/test/.codex/AGENTS.md": block,
    };
    const fs = createFsWithDetection([], configFiles);
    fs.atomicWriteFile = mock(async (path: string, content: string) => {
      configFiles[path] = content;
    }) as typeof fs.atomicWriteFile;
    fs.deleteFile = mock(async (path: string) => {
      delete configFiles[path];
    }) as typeof fs.deleteFile;

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/home/test/.agents/skills/githits-code/SKILL.md",
    );
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/home/test/.agents/skills/githits-mcp/SKILL.md",
    );
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/home/test/.agents/skills/githits-onboarding/SKILL.md",
    );
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/home/test/.agents/skills/githits-package/SKILL.md",
    );
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/home/test/.cline/skills/githits-mcp/SKILL.md",
    );
    expect(fs.deleteFile).toHaveBeenCalledWith(
      "/home/test/.junie/skills/githits-mcp/SKILL.md",
    );
    expect(configFiles["/home/test/.codex/AGENTS.md"]).toBe("Existing\n");
    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) =>
        msg.includes("Done! GitHits guidance was removed."),
      ),
    ).toBe(true);
    expect(logCalls.join("\n")).not.toMatch(
      /Removed GitHits from \d+ tools?\./,
    );
    expect(normalizeHumanOutput(logCalls)).toContain(
      "`~/.agents/skills` is shared, so other tools that read it no longer see these skills.",
    );
    const unchanged = logCalls.filter(
      (msg) => msg.includes("guidance") && msg.includes("unchanged"),
    );
    expect(unchanged).toHaveLength(0);
    expect(logCalls.join("\n")).toContain(
      "~/.agents/skills/githits-code/SKILL.md",
    );
  });

  it("preserves active and historical user guidance with --keep-guidance", async () => {
    const guidanceFiles = {
      ...readCanonicalSkillFiles("/home/test/.agents/skills"),
      "/home/test/.cline/skills/githits-mcp/SKILL.md": "legacy Cline skill",
      "/home/test/.junie/skills/githits-mcp/SKILL.md": "legacy Junie skill",
    };
    const configFiles: Record<string, string> = {
      "/home/test/.cline/data/settings/cline_mcp_settings.json": JSON.stringify(
        {
          mcpServers: {
            GitHits: {
              command: "npx",
              args: ["-y", "githits@latest", "mcp", "start"],
            },
          },
        },
      ),
      ...guidanceFiles,
    };
    const fs = createFsWithDetection(["/home/test/.cline"], configFiles);

    await initUninstallAction(
      { yes: true, keepGuidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    for (const [path, content] of Object.entries(guidanceFiles)) {
      expect(configFiles[path]).toBe(content);
    }
    expect(getLogOutput().some((msg) => msg.includes("GitHits guidance"))).toBe(
      false,
    );
  });

  it("preserves active and historical project guidance with --keep-guidance", async () => {
    const guidanceFiles = {
      ...readCanonicalSkillFiles("/repo/.agents/skills"),
      "/repo/.cline/skills/githits-mcp/SKILL.md": "legacy Cline skill",
      "/repo/.junie/skills/githits-mcp/SKILL.md": "legacy Junie skill",
    };
    const configFiles: Record<string, string> = {
      "/repo/.junie/mcp/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      ...guidanceFiles,
    };
    const fs = createFsWithDetection(["/home/test/.junie"], configFiles);
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;

    await initUninstallAction(
      { project: true, yes: true, keepGuidance: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    for (const [path, content] of Object.entries(guidanceFiles)) {
      expect(configFiles[path]).toBe(content);
    }
    expect(getLogOutput().some((msg) => msg.includes("GitHits guidance"))).toBe(
      false,
    );
  });

  it("removes both historical project skill roots during project uninstall", async () => {
    const clineLegacyPath = "/repo/.cline/skills/githits-mcp/SKILL.md";
    const junieLegacyPath = "/repo/.junie/skills/githits-mcp/SKILL.md";
    const configFiles: Record<string, string> = {
      "/repo/.junie/mcp/mcp.json": JSON.stringify({
        mcpServers: {
          GitHits: {
            command: "npx",
            args: ["-y", "githits@latest", "mcp", "start"],
          },
        },
      }),
      ...readCanonicalSkillFiles("/repo/.agents/skills"),
      [clineLegacyPath]: "legacy Cline skill",
      [junieLegacyPath]: "legacy Junie skill",
    };
    const fs = createFsWithDetection(
      ["/repo", "/home/test/.junie"],
      configFiles,
    );
    fs.getCwd = mock(() => "/repo") as typeof fs.getCwd;
    const deleteCalls: string[] = [];
    fs.deleteFile = mock(async (path: string) => {
      deleteCalls.push(path);
      delete configFiles[path];
    }) as typeof fs.deleteFile;

    await initUninstallAction(
      { project: true, yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    expect(deleteCalls).toEqual(
      expect.arrayContaining([clineLegacyPath, junieLegacyPath]),
    );
    expect(configFiles[clineLegacyPath]).toBeUndefined();
    expect(configFiles[junieLegacyPath]).toBeUndefined();
    expect(normalizeHumanOutput()).toContain(
      "`./.agents/skills` is shared, so other tools that read it no longer see these skills.",
    );
  });

  it.each([true, false])(
    "continues guidance cleanup after multiple target failures (malformed config: %s)",
    async (malformed) => {
      const firstSkillPath = "/home/test/.claude/skills/githits-mcp/SKILL.md";
      const sharedSkillPath = "/home/test/.agents/skills/githits-mcp/SKILL.md";
      const laterSkillPath = "/home/test/.cline/skills/githits-mcp/SKILL.md";
      const managedBlockPath = "/home/test/.claude/CLAUDE.md";
      const configFiles: Record<string, string> = {
        [firstSkillPath]: "first skill",
        [sharedSkillPath]: "shared skill",
        [laterSkillPath]: "later skill",
        [managedBlockPath]: [
          "Existing",
          "",
          "<!-- githits -->",
          "old guidance",
          "<!-- githits -->",
          "",
        ].join("\n"),
      };
      if (malformed) configFiles["/home/test/.qwen/settings.json"] = "{";
      const fs = createFsWithDetection(
        malformed ? ["/home/test/.qwen"] : [],
        configFiles,
      );
      const deleteCalls: string[] = [];
      fs.deleteFile = mock(async (path: string) => {
        deleteCalls.push(path);
        if (path === firstSkillPath || path === sharedSkillPath) {
          throw new Error("guidance secret failure");
        }
        delete configFiles[path];
      }) as typeof fs.deleteFile;
      fs.atomicWriteFile = mock(async (path: string, content: string) => {
        configFiles[path] = content;
      }) as typeof fs.atomicWriteFile;

      await initUninstallAction(
        { yes: true },
        {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService: createMockExecService(),
        },
      );

      expect(deleteCalls).toContain(firstSkillPath);
      expect(deleteCalls).toContain(sharedSkillPath);
      expect(deleteCalls).toContain(laterSkillPath);
      expect(configFiles[laterSkillPath]).toBeUndefined();
      expect(configFiles[managedBlockPath]).toBe("Existing\n");
      const logCalls = getLogOutput();
      expect(
        logCalls.some((msg) => msg.includes("Uninstall completed with errors")),
      ).toBe(true);
      expect(logCalls.join("\n")).not.toMatch(
        /not detected|not configured|guidance unchanged|\n\n\n/,
      );
      const text = normalizeHumanOutput(logCalls);
      for (const dir of [".claude", ".agents"]) {
        const path = `~/${dir}/skills/githits-mcp/SKILL.md`;
        expect(text.split(path)).toHaveLength(2);
        expect(text).toContain(
          `Could not update \`${path}\`. Check file permissions.`,
        );
      }
      expect(text).not.toContain("guidance targets failed");
      expect(text.split("npx -y githits@latest uninstall")).toHaveLength(2);
      expect(logCalls).toContain("      npx -y githits@latest uninstall --yes");
      expect(
        logCalls.some((msg) =>
          msg.includes("~/.cline/skills/githits-mcp/SKILL.md"),
        ),
      ).toBe(true);
      expect(logCalls.some((msg) => msg.includes("~/.claude/CLAUDE.md"))).toBe(
        true,
      );
      expect(
        logCalls.some((msg) => msg.includes("guidance secret failure")),
      ).toBe(false);
      expect(normalizeHumanOutput(logCalls)).not.toContain(
        "GitHits removed shared skills from ~/.agents/skills/",
      );
      expect(text).not.toContain("then run uninstall again");
      expect(text.includes("Could not remove GitHits from 1 tool:")).toBe(
        malformed,
      );
      expect(process.exitCode).toBe(1);
    },
  );

  it("shows nothing to uninstall when no GitHits configs are found", async () => {
    const fs = createFsWithDetection([]);

    await initUninstallAction(
      { yes: true },
      {
        fileSystemService: fs,
        promptService: createMockPromptService(),
        execService: createMockExecService(),
      },
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.filter((line) => line.trim()).map((line) => line.trim()),
    ).toEqual(["Nothing to uninstall."]);
  });

  it.each([
    ["/custom/codex", "/custom/codex/config.toml", "/custom/codex/AGENTS.md"],
    [
      "../relative-codex",
      "/work/relative-codex/config.toml",
      "/work/relative-codex/AGENTS.md",
    ],
  ])(
    "installs, repairs, and uninstalls Codex global AGENTS.md under CODEX_HOME=%s while keeping shared skills and project paths unchanged",
    async (codexHome, expectedConfigPath, expectedAgentsPath) => {
      const originalCodexHome = process.env.CODEX_HOME;
      process.env.CODEX_HOME = codexHome;
      try {
        const configFiles: Record<string, string> = {
          "/home/test/.codex/AGENTS.md": "default codex file\n",
        };
        const fs = createFsWithDetection(["/work/project"], configFiles);
        fs.getCwd = mock(() => "/work/project");
        fs.deleteFile = mock(async (path: string) => {
          delete configFiles[path];
        });
        fs.realpath = mock(async (path: string) => path);

        let codexCliConfigured = false;
        const execService = createMockExecService({
          exec: mock(async (command: string, args: string[]) => {
            if (command === "which" && args[0] === "codex") {
              return { exitCode: 0, stdout: "/usr/bin/codex\n", stderr: "" };
            }
            if (
              command === "codex" &&
              args[0] === "mcp" &&
              args[1] === "get" &&
              args[2] === "githits"
            ) {
              return codexCliConfigured
                ? { exitCode: 0, stdout: CODEX_CONFIGURED_OUTPUT, stderr: "" }
                : { exitCode: 1, stdout: "", stderr: CODEX_MISSING_OUTPUT };
            }
            if (
              command === "codex" &&
              args[0] === "mcp" &&
              args[1] === "remove" &&
              args[2] === "githits"
            ) {
              codexCliConfigured = false;
              return { exitCode: 0, stdout: "", stderr: "" };
            }
            return { exitCode: 1, stdout: "", stderr: "" };
          }),
        });
        const deps = {
          fileSystemService: fs,
          promptService: createMockPromptService(),
          execService,
        };

        // Install remote MCP + guidance under CODEX_HOME.
        await initAction(
          { installAgents: "codex-cli", remote: true, json: true },
          deps,
        );
        expect(process.exitCode).toBe(0);
        expect(configFiles[expectedConfigPath]).toContain("mcp_servers");
        expect(configFiles[expectedAgentsPath]).toContain(
          GITHITS_GUIDANCE_BLOCK,
        );
        expect(
          configFiles["/home/test/.agents/skills/githits-mcp/SKILL.md"],
        ).toBeDefined();
        expect(configFiles["/home/test/.codex/AGENTS.md"]).toBe(
          "default codex file\n",
        );

        // Repair detects stale block under CODEX_HOME and updates it in place.
        configFiles[expectedAgentsPath] = [
          "User notes",
          "",
          GITHITS_GUIDANCE_MARKER,
          "stale",
          GITHITS_GUIDANCE_MARKER,
          "",
        ].join("\n");
        logSpy.mockClear();
        await initAction(
          { detectAgents: true, remote: true, json: true },
          deps,
        );
        const detectPayload = JSON.parse(getLogOutput().join("\n"));
        const codexEntry = detectPayload.agents.find(
          (entry: { id: string }) => entry.id === "codex-cli",
        );
        expect(codexEntry.status).toBe("already_configured");
        expect(codexEntry.guidanceStatus).toBe("needs_setup");

        logSpy.mockClear();
        await initAction(
          { installAgents: "codex-cli", remote: true, json: true },
          deps,
        );
        const repairPayload = JSON.parse(getLogOutput().join("\n"));
        expect(repairPayload.guidance.status).toBe("success");
        expect(repairPayload.guidance.changes).toContainEqual({
          kind: "managed-block",
          path: expectedAgentsPath,
          change: "updated",
        });
        expect(configFiles[expectedAgentsPath]).toContain("User notes\n\n");
        expect(configFiles[expectedAgentsPath]).toContain(
          GITHITS_GUIDANCE_BLOCK,
        );
        expect(configFiles["/home/test/.codex/AGENTS.md"]).toBe(
          "default codex file\n",
        );

        // Project scope stays under cwd regardless of CODEX_HOME.
        logSpy.mockClear();
        await initAction(
          {
            installAgents: "codex-cli",
            project: true,
            remote: true,
            json: true,
          },
          deps,
        );
        expect(process.exitCode).toBe(0);
        expect(configFiles["/work/project/AGENTS.md"]).toContain(
          GITHITS_GUIDANCE_BLOCK,
        );
        expect(
          configFiles["/work/project/.agents/skills/githits-mcp/SKILL.md"],
        ).toBeDefined();

        // User uninstall removes the managed block under CODEX_HOME and preserves user notes + default ~/.codex/AGENTS.md.
        codexCliConfigured = true;
        logSpy.mockClear();
        await initUninstallAction({ yes: true }, deps);
        expect(process.exitCode).toBe(0);
        expect(configFiles[expectedAgentsPath]).toBe("User notes\n");
        expect(
          configFiles["/home/test/.agents/skills/githits-mcp/SKILL.md"],
        ).toBeUndefined();
        expect(configFiles["/home/test/.codex/AGENTS.md"]).toBe(
          "default codex file\n",
        );
        expect(configFiles["/work/project/AGENTS.md"]).toContain(
          GITHITS_GUIDANCE_BLOCK,
        );
      } finally {
        if (originalCodexHome === undefined) {
          delete process.env.CODEX_HOME;
        } else {
          process.env.CODEX_HOME = originalCodexHome;
        }
      }
    },
  );
});

describe("registerInitCommand", () => {
  async function parseRegisteredInit(args: string[]): Promise<void> {
    const program = new Command();
    program.exitOverride();
    registerInitCommand(program);
    const originalCwd = process.cwd();
    const tempCwd = mkdtempSync(join(tmpdir(), "githits-init-test-"));
    process.chdir(tempCwd);
    try {
      await program.parseAsync(["node", "githits", ...args], { from: "node" });
    } finally {
      process.chdir(originalCwd);
    }
  }

  function withNonInteractiveStdio<T>(fn: () => Promise<T>): Promise<T> {
    const stdinDescriptor = Object.getOwnPropertyDescriptor(
      process.stdin,
      "isTTY",
    );
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(
      process.stdout,
      "isTTY",
    );
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: false,
    });
    Object.defineProperty(process.stdout, "isTTY", {
      configurable: true,
      value: false,
    });
    return fn().finally(() => {
      if (stdinDescriptor) {
        Object.defineProperty(process.stdin, "isTTY", stdinDescriptor);
      }
      if (stdoutDescriptor) {
        Object.defineProperty(process.stdout, "isTTY", stdoutDescriptor);
      }
    });
  }

  it("registers init, root uninstall, and nested uninstall commands", () => {
    const program = new Command();
    registerInitCommand(program);

    const initCommand = program.commands.find((cmd) => cmd.name() === "init");
    const rootUninstallCommand = program.commands.find(
      (cmd) => cmd.name() === "uninstall",
    );
    expect(initCommand).toBeDefined();
    expect(rootUninstallCommand).toBeDefined();
    expect(initCommand?.description()).toContain("skills and instructions");
    expect(initCommand?.description()).not.toContain("a small GitHits skill");
    expect(initCommand?.description()).not.toContain("signs you in");
    expect(
      initCommand?.commands.some((cmd) => cmd.name() === "uninstall"),
    ).toBe(true);
    expect(rootUninstallCommand?.description()).toContain(
      "npx githits@latest logout",
    );
    expect(rootUninstallCommand?.description()).not.toContain(
      "use `githits logout`",
    );
    expect(program.helpInformation()).toContain("uninstall");
  });

  it("maps the interactive init refresh policy into container options", async () => {
    const deps = {
      authService: createMockAuthService(),
      authStorage: createMockAuthStorage(),
      browserService: createMockBrowserService(),
      mcpUrl: "https://mcp.githits.com",
      hasValidToken: false,
    };
    const containerFactory = mock(() => Promise.resolve(deps));

    const result = await createInitLoginDependencies(
      { refreshFailureMode: "return-undefined" },
      containerFactory,
    );

    expect(result).toBe(deps);
    expect(containerFactory).toHaveBeenCalledWith({
      onUnsavedRefresh: expect.any(Function),
      refreshFailureMode: "return-undefined",
    });
  });

  it("preserves default container options when no init refresh policy is selected", async () => {
    const deps = {
      authService: createMockAuthService(),
      authStorage: createMockAuthStorage(),
      browserService: createMockBrowserService(),
      mcpUrl: "https://mcp.githits.com",
      hasValidToken: false,
    };
    const containerFactory = mock(() => Promise.resolve(deps));

    const result = await createInitLoginDependencies(
      undefined,
      containerFactory,
    );

    expect(result).toBe(deps);
    expect(containerFactory).toHaveBeenCalledWith({
      onUnsavedRefresh: expect.any(Function),
    });
  });

  it("registers staged agent-safe init options", () => {
    const program = new Command();
    registerInitCommand(program);

    const initCommand = program.commands.find((cmd) => cmd.name() === "init");
    const optionLongNames = initCommand?.options.map((option) => option.long);

    expect(optionLongNames).toContain("--detect-agents");
    expect(optionLongNames).toContain("--install-agents");
    expect(optionLongNames).toContain("--json");
    expect(optionLongNames).toContain("--project");
    expect(optionLongNames).toContain("--guidance");
    expect(optionLongNames).toContain("--no-guidance");
    expect(optionLongNames).toContain("--no-browser");
    expect(optionLongNames).toContain("--port");
  });

  it("registers identical root and nested uninstall options", () => {
    const program = new Command();
    registerInitCommand(program);

    const initCommand = program.commands.find((cmd) => cmd.name() === "init");
    const nestedUninstallCommand = initCommand?.commands.find(
      (cmd) => cmd.name() === "uninstall",
    );
    const rootUninstallCommand = program.commands.find(
      (cmd) => cmd.name() === "uninstall",
    );
    const describeOptions = (command: Command | undefined) =>
      command?.options.map((option) => ({
        flags: option.flags,
        description: option.description,
        required: option.required,
        optional: option.optional,
        defaultValue: option.defaultValue,
      }));

    expect(rootUninstallCommand?.summary()).toBe(
      nestedUninstallCommand?.summary(),
    );
    expect(rootUninstallCommand?.description()).toBe(
      nestedUninstallCommand?.description(),
    );
    expect(describeOptions(rootUninstallCommand)).toEqual(
      describeOptions(nestedUninstallCommand),
    );
  });

  it("routes root uninstall --project to project uninstall", async () => {
    await withNonInteractiveStdio(() =>
      parseRegisteredInit(["uninstall", "--project", "--yes"]),
    );

    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("Project:"))).toBe(true);
  });

  it("routes init uninstall --project to project uninstall", async () => {
    await withNonInteractiveStdio(() =>
      parseRegisteredInit(["init", "uninstall", "--project", "--yes"]),
    );

    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("Project:"))).toBe(true);
    expect(
      logCalls.some((msg) =>
        msg.includes("Project uninstall needs confirmation"),
      ),
    ).toBe(false);
  });

  it("routes parent init --project before uninstall to project uninstall", async () => {
    await withNonInteractiveStdio(() =>
      parseRegisteredInit(["init", "--project", "uninstall", "--yes"]),
    );

    const logCalls = getLogOutput();
    expect(logCalls.some((msg) => msg.includes("Project:"))).toBe(true);
  });

  it("routes init uninstall --yes without non-interactive guidance", async () => {
    await withNonInteractiveStdio(() =>
      parseRegisteredInit(["init", "uninstall", "--yes", "--project"]),
    );

    const logCalls = getLogOutput();
    expect(
      logCalls.some((msg) => msg.includes("Uninstall is interactive")),
    ).toBe(false);
    expect(
      logCalls.some((msg) =>
        msg.includes("Project uninstall needs confirmation"),
      ),
    ).toBe(false);
    expect(logCalls.some((msg) => msg.includes("Project:"))).toBe(true);
  });

  it("returns an argument error as JSON for an unknown action", async () => {
    await parseRegisteredInit(["init", "foo", "--detect-agents", "--json"]);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(getErrorOutput().join(""))).toMatchObject({
      code: "INVALID_ARGUMENT",
      retryable: false,
      error: expect.stringContaining("Unknown init action: foo"),
    });
  });

  it("preserves project scope and wraps an unknown action without wrapping the command", async () => {
    const width = Object.getOwnPropertyDescriptor(process.stderr, "columns");
    Object.defineProperty(process.stderr, "columns", {
      configurable: true,
      value: 40,
    });
    try {
      await parseRegisteredInit([
        "init",
        "--project",
        "uninstall-project-now",
        "--yes",
      ]);
      const lines = getErrorOutput().join("").split("\n");
      expect(lines.pop()).toBe("  npx -y githits@latest uninstall --project");
      expect(lines.every((line) => line.length <= 40)).toBe(true);
    } finally {
      if (width) Object.defineProperty(process.stderr, "columns", width);
      else Reflect.deleteProperty(process.stderr, "columns");
    }
  });

  it("rejects unknown init action with generic guidance", async () => {
    await parseRegisteredInit(["init", "foo"]);

    expect(process.exitCode).toBe(1);
    const errorCalls = getErrorOutput();
    expect(
      errorCalls.some((msg) => msg.includes("Unknown init action: foo")),
    ).toBe(true);
    expect(
      errorCalls.some((msg) =>
        msg.includes("\n  npx -y githits@latest uninstall"),
      ),
    ).toBe(true);
    expect(errorCalls.some((msg) => msg.includes("--project"))).toBe(false);
  });

  it("suggests root uninstall for a close root command typo", async () => {
    await expect(parseRegisteredInit(["uninztall"])).rejects.toMatchObject({
      code: "commander.unknownCommand",
      message: expect.stringContaining("Did you mean uninstall?"),
    });
  });
});

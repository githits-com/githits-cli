import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { ExitPromptError } from "@inquirer/core";
import { parse as parseToml } from "smol-toml";
import { version } from "../../../package.json";
import {
  type ExecResult,
  ExecTimeoutError,
} from "../../services/exec-service.js";
import { InvalidUtf8Error } from "../../services/filesystem-service.js";
import { renderManagedSkillContent } from "../../services/mcp-skill-content.js";
import {
  createMockExecService,
  createMockFileSystemService,
  createMockPromptService,
} from "../../services/test-helpers.js";
import { agentDefinitions } from "./agent-definitions.js";
import {
  GITHITS_SKILL_CATALOG,
  GITHITS_SKILL_SOURCE_PATHS,
  getSkillFilePaths,
} from "./guidance-assets.js";
import { type InitOptions, initAction, initUninstallAction } from "./init.js";

import { isolateInitHomes } from "./test-helpers.js";

const MCP_URL = "https://mcp.githits.com";
const CLAUDE_DIRECTORY_URL = "https://claude.ai/directory/githits";
const LOCAL = {
  command: "npx",
  args: ["-y", "githits@latest", "mcp", "start"],
};
const CLINE = "/home/remote-test/.cline/data/settings/cline_mcp_settings.json";
const OPEN = "/home/remote-test/.config/opencode/opencode.json";
let log: ReturnType<typeof spyOn>;
let error: ReturnType<typeof spyOn>;
let oldExit: typeof process.exitCode;
let oldPlatform: NodeJS.Platform;
let restoreHomes: () => void;
beforeEach(() => {
  restoreHomes = isolateInitHomes();
  oldPlatform = process.platform;
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: "linux",
  });
  oldExit = process.exitCode;
  process.exitCode = 0;
  log = spyOn(console, "log").mockImplementation(() => {});
  error = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  restoreHomes();
  process.exitCode = oldExit;
  log.mockRestore();
  error.mockRestore();
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: oldPlatform,
  });
});

function fixture(ids: string[], seed: Record<string, string> = {}) {
  const files = { ...seed };
  const directories = new Set<string>();
  const fs = createMockFileSystemService({
    getHomeDir: () => "/home/remote-test",
    getCwd: () => "/repo",
    joinPath: posix.join,
    getDirname: (path: string) => posix.dirname(path.replaceAll("\\", "/")),
  });
  for (const agent of agentDefinitions.filter((agent) =>
    ids.includes(agent.id),
  ))
    for (const path of agent.detectPaths?.(fs) ?? []) directories.add(path);
  const normalizeMockPath = (path: string): string =>
    path.replaceAll("\\", "/");
  const skills = new Map<string, string>();
  for (const skill of GITHITS_SKILL_CATALOG) {
    const source = GITHITS_SKILL_SOURCE_PATHS[skill.name];
    for (const relativePath of getSkillFilePaths(skill.name)) {
      const path = join(dirname(source.sourcePath), ...relativePath.split("/"));
      skills.set(normalizeMockPath(path), readFileSync(path, "utf8"));
    }
  }
  fs.isDirectory = mock(
    async (path: string) => directories.has(path) || path === "/repo",
  );
  fs.exists = mock(
    async (path: string) => path in files || directories.has(path),
  );
  fs.readFile = mock(async (path: string) => {
    if (path in files) return files[path]!;
    // Only exact packaged source paths bypass the mock file map.
    const source = skills.get(normalizeMockPath(path));
    if (source !== undefined) return source;
    throw Object.assign(new Error("Not found"), { code: "ENOENT" });
  });
  fs.atomicWriteFile = mock(async (path: string, content: string) => {
    files[path] = content;
  });
  fs.writeFile = mock(async (path: string, content: string) => {
    files[path] = content;
  });
  fs.deleteFile = mock(async (path: string) => {
    delete files[path];
  });
  const createLoginDeps = mock(async () => {
    throw new Error("Local auth factory must be explicitly needed");
  });
  const deps = {
    fileSystemService: fs,
    promptService: createMockPromptService(),
    execService: createMockExecService({
      exec: mock(async (command, args, options) => {
        const binaries: Record<string, string> = {
          "amazon-q-cli": "q",
          "codex-cli": "codex",
          "claude-code": "claude",
          "google-antigravity": "agy",
          pi: "pi",
        };
        if (
          (command === "which" || command === "where") &&
          ids.some((id) => binaries[id] === args[0])
        )
          return { exitCode: 0, stdout: `/bin/${args[0]}`, stderr: "" };
        if (command === "codex" && args[0] === "--version")
          return { exitCode: 0, stdout: "codex 0.163.0", stderr: "" };
        if (command === "codex" && args[0] === "mcp" && args[1] === "get") {
          const source =
            files[
              posix.join(
                options?.env?.CODEX_HOME ?? "/home/remote-test/.codex",
                "config.toml",
              )
            ];
          const entry = source
            ? (
                parseToml(source).mcp_servers as Record<
                  string,
                  Record<string, unknown>
                >
              )?.githits
            : undefined;
          return entry
            ? {
                exitCode: 0,
                stdout: JSON.stringify({
                  name: "githits",
                  enabled: entry.enabled !== false,
                  transport: entry.url
                    ? { type: "streamable_http", url: entry.url }
                    : {
                        type: "stdio",
                        command: entry.command,
                        args: entry.args,
                      },
                }),
                stderr: "",
              }
            : {
                exitCode: 1,
                stdout: "",
                stderr: "Error: No MCP server named 'githits' found.",
              };
        }
        if (command === "q" && args[0] === "mcp" && args[1] === "add") {
          files["/home/remote-test/.aws/amazonq/mcp.json"] = JSON.stringify({
            mcpServers: {
              githits: {
                type: "stdio",
                ...LOCAL,
                url: "",
                headers: {},
                oauthScopes: [],
              },
            },
          });
          return { exitCode: 0, stdout: "Added", stderr: "" };
        }
        if (command === "pi" && args[0] === "list")
          return { exitCode: 0, stdout: "pi-mcp-adapter", stderr: "" };
        return { exitCode: 1, stdout: "", stderr: "" };
      }),
    }),
    createLoginDeps,
    readStagedSignIn: createLoginDeps,
    isInteractive: true,
  };
  return {
    files,
    fs,
    deps,
    createLoginDeps,
    run: async (options: InitOptions) => {
      log.mockClear();
      await initAction(options, deps);
      return log.mock.calls
        .map((call: unknown[]) => String(call[0] ?? ""))
        .join("\n");
    },
    json: () => JSON.parse(String(log.mock.calls[0]?.[0] ?? "{}")),
  };
}

it("offers agy without any Gemini directories and installs only the selected project server", async () => {
  const f = fixture(["claude-code", "google-antigravity"]);
  f.fs.isDirectory = mock(async (path: string) => path === "/repo");
  let offered: string[] = [];
  f.deps.promptService.checkbox = mock(
    async (_message: string, choices: Array<{ value: string }>) => {
      offered = choices.map((choice) => choice.value);
      return ["google-antigravity"];
    },
  ) as typeof f.deps.promptService.checkbox;

  await f.run({ project: true, remote: true, guidance: false });

  expect(offered).toContain("claude-code");
  expect(offered).toContain("google-antigravity");
  const path = "/repo/.agents/mcp_config.json";
  expect(Object.keys(f.files)).toEqual([path]);
  expect(JSON.parse(f.files[path]!)).toEqual({
    mcpServers: { GitHits: { serverUrl: MCP_URL } },
  });
});

describe("official ChatGPT plugin in Codex", () => {
  const plugin = {
    name: "app-6a50ae4d69148191a8be900e47c6163b",
    marketplaceName: "openai-curated-remote",
    source: {
      source: "remote",
      id: "plugin_asdk_app_6ae059be511481918e3573fb5885dbb8",
    },
    installed: true,
    enabled: true,
  };
  const list = [
    "plugin",
    "list",
    "--marketplace",
    "openai-curated-remote",
    "--json",
  ];
  function withPlugin(
    entry: unknown = plugin,
    seed: Record<string, string> = {},
  ): ReturnType<typeof fixture> {
    return withInventory(
      {
        exitCode: 0,
        stdout: JSON.stringify({ installed: [entry] }),
        stderr: "",
      },
      seed,
    );
  }
  function withInventory(
    result: ExecResult | Error,
    seed: Record<string, string> = {},
    otherIds: string[] = [],
  ): ReturnType<typeof fixture> {
    const f = fixture(["codex-cli", ...otherIds], seed);
    const exec = f.deps.execService.exec;
    f.deps.execService.exec = mock(async (command, args, options) => {
      if (command === "codex" && args.join(" ") === list.join(" ")) {
        if (result instanceof Error) throw result;
        return result;
      }
      return exec(command, args, options);
    });
    return f;
  }

  for (const [label, result] of [
    ["invalid JSON", { exitCode: 0, stdout: "{", stderr: "" }],
    [
      "failed command",
      {
        exitCode: 1,
        stdout: JSON.stringify({ installed: [plugin] }),
        stderr: "",
      },
    ],
  ] as const) {
    it(`offers direct setup after a plugin inventory ${label}`, async () => {
      const f = withInventory(result);
      await f.run({
        remote: true,
        guidance: false,
        detectAgents: true,
        json: true,
      });
      expect(f.json().installableIds).toContain("codex-cli");
    });
  }

  for (const remote of [true, undefined]) {
    it(`blocks Codex writes on a plugin timeout in ${remote ? "remote" : "preserve"} mode`, async () => {
      const f = withInventory(new ExecTimeoutError("codex", list, 5_000));
      const options = { remote, json: true };
      await f.run({ ...options, detectAgents: true });
      expect(
        f.json().agents.find((a: { id: string }) => a.id === "codex-cli"),
      ).toMatchObject({
        status: "probe_failed",
        reason: expect.stringContaining("Codex plugin check timed out"),
      });
      expect(f.json().installableIds).not.toContain("codex-cli");
      expect(f.json().actionableIds).not.toContain("codex-cli");
      const output = await f.run({ ...options, installAgents: "codex-cli" });
      expect(process.exitCode).toBe(1);
      expect(f.json().outcomes[0]).toMatchObject({
        status: "failed",
        changes: [],
        message: expect.stringContaining(
          "codex plugin list --marketplace openai-curated-remote",
        ),
      });
      expect(f.json().guidance.status).toBe("skipped");
      expect(f.json().remoteAuth).toEqual([]);
      expect(output).toContain("--install-agents codex-cli");
      expect(output).not.toContain("codex mcp login");
      expect(f.files).toEqual({});
      expect(f.createLoginDeps).not.toHaveBeenCalled();
      expect(
        (f.deps.execService.exec as ReturnType<typeof mock>).mock.calls.some(
          ([, args]) => args[0] === "mcp" && args[1] === "add",
        ),
      ).toBe(false);
    });

    it(`reuses the enabled plugin for ${remote ? "remote" : "preserving"} user setup`, async () => {
      const f = withPlugin();
      const options = { remote, guidance: false, json: true };
      await f.run({ ...options, detectAgents: true });
      expect(
        f.json().agents.find((a: { id: string }) => a.id === "codex-cli"),
      ).toMatchObject({
        status: "already_configured",
        setupProfile: "remote",
        transport: "http",
        reason: expect.stringContaining("GitHits plugin"),
      });
      const output = await f.run({ ...options, installAgents: "codex-cli" });
      expect(f.json().outcomes[0]).toMatchObject({
        status: "already_configured",
        changes: [],
        reason: expect.stringContaining("GitHits plugin"),
      });
      expect(output).toContain("ChatGPT");
      expect(output).not.toContain("codex mcp login");
      expect(output).not.toContain("Claude Code");
      expect(f.files).toEqual({});
      expect(f.createLoginDeps).not.toHaveBeenCalled();
    });
  }

  it("reports shadowed Codex guidance without changing plugin setup or exposing the override", async () => {
    const path = "/home/remote-test/.codex/AGENTS.override.md";
    const f = withPlugin(plugin, { [path]: "private rules" });
    f.fs.isFile = mock(async (file: string) => file in f.files);
    const output = await f.run({
      remote: true,
      installAgents: "codex-cli",
      json: true,
    });
    expect(f.json().instructions.join(" ")).toContain("AGENTS.override.md");
    expect(f.json().outcomes[0]).toMatchObject({
      status: "already_configured",
      changes: [],
    });
    expect(output).toContain("ChatGPT");
    expect(output).not.toContain("private rules");
    expect(f.files[path]).toBe("private rules");
    expect(f.files["/home/remote-test/.codex/AGENTS.md"]).toContain(
      "<!-- githits -->",
    );
  });

  it("attributes guidance only to the hosts that can proceed", async () => {
    const f = withInventory(new ExecTimeoutError("codex", list, 5_000), {}, [
      "cline",
    ]);
    const output = await f.run({
      remote: true,
      installAgents: "codex-cli,cline",
    });
    expect(process.exitCode).toBe(1);
    expect(output).toContain("Codex plugin check timed out");
    expect(output).toContain("Cline CLI skill");
    expect(output).not.toContain("Shared Agent Skill");
    expect(f.files[CLINE]).toContain(MCP_URL);
    expect(Object.keys(f.files).some((path) => path.includes(".codex"))).toBe(
      false,
    );
  });

  it("skips guidance and sign-in on a terminal --yes timeout", async () => {
    const f = withInventory(new ExecTimeoutError("codex", list, 5_000));
    const output = await f.run({ yes: true });
    expect(process.exitCode).toBe(1);
    expect(output).toContain("plugin timeout");
    expect(output).toContain("codex plugin list");
    expect(f.files).toEqual({});
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });

  it("uses plugin sign-in on an interactive rerun", async () => {
    const f = withPlugin();
    const output = await f.run({ remote: true, guidance: false });
    expect(output).toContain("The GitHits plugin is enabled in Codex CLI.");
    expect(output).toContain("Complete sign-in in ChatGPT:");
    expect(output).not.toContain("remote MCP at");
    expect(output).not.toContain("Complete sign-in in Codex CLI:");
    expect(output).not.toContain("codex mcp login");
    expect(f.deps.execService.execInteractive).not.toHaveBeenCalled();
    expect(f.files).toEqual({});
  });

  it("keeps a direct entry authoritative and resolves a relative Codex home outside the project", async () => {
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = ".test-codex";
    try {
      const path = "/repo/.test-codex/config.toml";
      const seed = { [path]: `[mcp_servers.githits]\nurl = "${MCP_URL}"\n` };
      const f = withPlugin(plugin, seed);
      const options = {
        remote: true,
        guidance: false,
        installAgents: "codex-cli",
        json: true,
      };
      expect(await f.run(options)).toContain("codex mcp login githits");
      expect(f.files).toEqual(seed);
      expect(f.deps.execService.exec).not.toHaveBeenCalledWith(
        "codex",
        list,
        expect.anything(),
      );
      delete f.files[path];
      expect(await f.run(options)).toContain("ChatGPT");
      expect(f.deps.execService.exec).toHaveBeenCalledWith("codex", list, {
        cwd: expect.stringContaining("githits-init-probe-"),
        env: { CODEX_HOME: "/repo/.test-codex" },
        timeoutMs: 5000,
      });
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
    }
  });

  it("keeps the recovery for a broken user config link even with an enabled plugin", async () => {
    const f = withPlugin();
    f.fs.danglingLink = mock(async (link: string) => ({
      link,
      target: "/home/remote-test/missing.toml",
    }));
    await f.run({
      remote: true,
      detectAgents: true,
      guidance: false,
      json: true,
    });
    const entry = f
      .json()
      .agents.find((a: { id: string }) => a.id === "codex-cli");
    expect(entry.status).toBe("probe_failed");
    expect(entry.reason).toContain("missing.toml");
    expect(f.deps.execService.exec).not.toHaveBeenCalledWith(
      "codex",
      list,
      expect.anything(),
    );
  });

  it("does not query the Codex marketplace when installing for another agent", async () => {
    const f = fixture(["codex-cli", "cursor"]);
    await f.run({
      remote: true,
      guidance: false,
      installAgents: "cursor",
      json: true,
    });
    expect(f.deps.execService.exec).not.toHaveBeenCalledWith(
      "codex",
      list,
      expect.anything(),
    );
  });

  for (const change of [
    { enabled: false },
    { installed: false },
    { enabled: "true" },
    { marketplaceName: "workspace-directory" },
    { source: { ...plugin.source, source: "local" } },
    { source: { ...plugin.source, id: "other" }, name: "githits" },
  ]) {
    it(`keeps direct setup for ${JSON.stringify(change)}`, async () => {
      const f = withPlugin({ ...plugin, ...change });
      await f.run({
        remote: true,
        guidance: false,
        detectAgents: true,
        json: true,
      });
      expect(f.json().installableIds).toContain("codex-cli");
    });
  }

  for (const options of [{ project: true, remote: true }, { local: true }]) {
    it(`skips plugin lookup for ${JSON.stringify(options)}`, async () => {
      const f = withPlugin();
      await f.run({
        ...options,
        guidance: false,
        detectAgents: true,
        json: true,
      });
      expect(f.json().installableIds).toContain("codex-cli");
      expect(f.deps.execService.exec).not.toHaveBeenCalledWith(
        "codex",
        list,
        expect.anything(),
      );
    });
  }
});

describe("disabled project setup", () => {
  const path = "/repo/.codex/config.toml";
  const seed =
    '[mcp_servers.githits]\nenabled = false\nurl = "https://mcp.githits.com"\n';
  const options = { project: true, remote: true, guidance: false };
  const ids = ["claude-code", "codex-cli", "zed"];

  for (const [status, contents, recovery] of [
    ["disabled", seed, "disabled `githits` entry"],
    ["probe_failed", "[invalid", "is not valid TOML"],
  ] as const) {
    it(`excludes ${status} tools even when guidance needs repair`, async () => {
      const f = fixture(["codex-cli"], { [path]: contents });
      const detect = { project: true, remote: true, detectAgents: true };
      await f.run({ ...detect, json: true });
      const result = f.json();
      expect(
        result.agents.find((entry: { id: string }) => entry.id === "codex-cli"),
      ).toMatchObject({
        status,
        reason: expect.stringContaining(recovery),
        guidanceStatus: "needs_setup",
      });
      expect(result.installableIds).toEqual([]);
      expect(result.actionableIds).toEqual([]);
      expect(result.suggestedCommand).toBeNull();
      expect(result.instructions.join(" ")).toContain(recovery);
      expect(result.instructions.join(" ")).toContain("./.codex/config.toml");
      const text = await f.run(detect);
      expect(text.replace(/\s+/g, " ")).toContain(recovery);
      expect(text).toContain(
        status === "probe_failed" ? "unreadable" : "disabled",
      );
      expect(text).not.toContain("--install-agents");
      expect(text).not.toContain("already configured");
      expect(f.files[path]).toBe(contents);
      expect(f.createLoginDeps).not.toHaveBeenCalled();
    });
  }

  for (const problem of ["broken link", "invalid encoding"]) {
    it(`excludes a project file with ${problem} and gives the specific recovery`, async () => {
      const f = fixture(["codex-cli"]);
      const read = f.fs.readFile;
      const target = "/repo/settings/codex.toml";
      if (problem === "broken link") {
        f.fs.danglingLink = mock(async (link: string) =>
          link === path ? { link, target } : undefined,
        );
      } else {
        f.fs.readFile = mock(async (file: string, mode?: "strict") => {
          if (file === path && mode) throw new InvalidUtf8Error(file);
          return read(file, mode);
        });
      }
      const detect = { project: true, remote: true, detectAgents: true };
      await f.run({ ...detect, json: true });
      const result = f.json();
      const entry = result.agents.find(
        (row: { id: string }) => row.id === "codex-cli",
      );
      const recovery =
        problem === "broken link"
          ? "Restore `./settings/codex.toml` or remove the link"
          : "Save it as UTF-8";
      expect(entry.status).toBe("probe_failed");
      expect(entry.reason).toContain(recovery);
      expect(entry.verificationInstructions).toBeUndefined();
      expect(result.installableIds).toEqual([]);
      expect(result.actionableIds).toEqual([]);
      expect(result.suggestedCommand).toBeNull();
      expect((await f.run(detect)).replace(/\s+/g, " ")).toContain(recovery);
      expect(f.createLoginDeps).not.toHaveBeenCalled();
    });
  }

  it("separates a blocked project from an unsupported project tool", async () => {
    const f = fixture(["codex-cli", "claude-desktop"], { [path]: "[invalid" });
    const text = await f.run({ ...options, detectAgents: true });
    expect(text.replace(/\s+/g, " ")).toContain("is not valid TOML");
    expect(text).toContain("unsupported project config");
    expect(text).not.toContain("No detected tools can be installed");
    expect(text).not.toContain("--install-agents");
  });

  it("recommends only unblocked tools in a mixed scan", async () => {
    const f = fixture(ids, { [path]: seed });
    await f.run({ ...options, detectAgents: true, json: true });
    const result = f.json();
    expect(result.installableIds).toEqual(["claude-code", "zed"]);
    expect(result.actionableIds).toEqual(result.installableIds);
    expect(result.suggestedCommand).toContain(
      "--install-agents claude-code,zed",
    );
    expect(result.instructions.join(" ")).toContain("Re-enable");
  });

  it("leaves disabled hosts unchecked and explains recovery", async () => {
    const f = fixture(ids, { [path]: seed });
    const output = await f.run(options);
    expect(output.slice(0, output.indexOf("Review and confirm"))).toContain(
      "Codex CLI  disabled",
    );
    expect(output).toContain("./.codex/config.toml");
    expect(output).toContain("2 tools configured.");
    expect(output).not.toContain("failed to configure");
    expect(f.files[path]).toBe(seed);
    expect(process.exitCode).toBe(0);
  });

  for (const json of [true, false]) {
    it(`keeps staged recovery scoped and prints one path (json=${json})`, async () => {
      const f = fixture(ids, { [path]: seed });
      const output = await f.run({
        ...options,
        installAgents: "codex-cli",
        json,
      });
      expect(output.match(/\.codex\/config\.toml/g)).toHaveLength(1);
      expect(output).toContain(
        "init --project --install-agents codex-cli --remote --no-guidance" +
          (json ? " --json" : ""),
      );
      expect(f.files[path]).toBe(seed);
      expect(process.exitCode).toBe(1);
    });
  }

  it("treats terminal --yes as explicit selection of every detected tool", async () => {
    const f = fixture(ids, { [path]: seed });
    const output = await f.run({ ...options, yes: true });
    expect(output).toContain("2 tools configured.");
    expect(output).toContain("1 tool failed to configure.");
    expect(output.match(/\.codex\/config\.toml/g)).toHaveLength(1);
    expect(f.files[path]).toBe(seed);
    expect(process.exitCode).toBe(1);
  });

  it("does not start local sign-in solely for a disabled selection", async () => {
    const f = fixture(["codex-cli"], { [path]: seed });
    f.deps.promptService.checkbox = mock(async () => [
      "codex-cli",
    ]) as typeof f.deps.promptService.checkbox;
    f.deps.promptService.select = mock(
      async () => "cancel",
    ) as typeof f.deps.promptService.select;
    const output = await f.run({ project: true, local: true, guidance: false });
    expect(f.createLoginDeps).not.toHaveBeenCalled();
    expect(output).toContain("1 tool failed to configure.");
    expect(process.exitCode).toBe(1);
  });

  it("names the local CLI probe's effective Codex home", async () => {
    const old = process.env.CODEX_HOME;
    process.env.CODEX_HOME = "Personal Profiles/Codex";
    try {
      const f = fixture(["codex-cli"], {
        "/repo/Personal Profiles/Codex/config.toml": seed,
      });
      const output = await f.run({ local: true, guidance: false });
      expect(output).toContain("./Personal Profiles/Codex/config.toml");
    } finally {
      if (old === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = old;
    }
  });

  it("preserves spaces in a malformed config location", async () => {
    const old = process.env.CODEX_HOME;
    process.env.CODEX_HOME =
      "/home/remote-test/Personal Profiles/My Codex Folder";
    try {
      const path = `${process.env.CODEX_HOME}/config.toml`;
      const f = fixture(["codex-cli"], { [path]: "[" });
      const output = await f.run({ remote: true, guidance: false });
      expect(output).toContain(
        "~/Personal Profiles/My Codex Folder/config.toml",
      );
      expect(output).not.toMatch(/Codex CLI\s+failed\s+Codex CLI/);
    } finally {
      if (old === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = old;
    }
  });

  for (const width of [48, 55, 80]) {
    it(`reports a selected disabled host once at ${width} columns`, async () => {
      const old = Object.getOwnPropertyDescriptor(process.stdout, "columns");
      Object.defineProperty(process.stdout, "columns", {
        configurable: true,
        value: width,
      });
      try {
        const f = fixture(ids, { [path]: seed });
        f.deps.promptService.checkbox = mock(
          async () => ids,
        ) as typeof f.deps.promptService.checkbox;
        const output = await f.run(options);
        const review = output
          .split("Review and confirm")[1]!
          .split("Install and verify")[0]!;
        expect(review).toContain("Codex CLI");
        expect(review).toContain("disabled");
        expect(review).toContain(MCP_URL);
        expect(output.match(/\.codex\/config\.toml/g)).toHaveLength(1);
        expect(output.match(/Re-enable/g)).toHaveLength(1);
        expect(output).toContain("1 tool failed to configure.");
        expect(output).not.toMatch(/Codex CLI\s+failed\s+Codex CLI/);
        const signin = output.split("Complete sign-in in each tool:")[1]!;
        expect(signin).toContain("Claude Code");
        expect(signin).toContain("Zed");
        expect(signin).not.toContain("Codex");
        expect(output).toContain("Google Antigravity");
        expect(
          output
            .split("\n")
            .filter(
              (line: string) =>
                line.length > width && !line.includes("TROUBLESHOOTING.md"),
            ),
        ).toEqual([]);
        expect(f.files[path]).toBe(seed);
        expect(process.exitCode).toBe(1);
      } finally {
        if (old) Object.defineProperty(process.stdout, "columns", old);
        else Reflect.deleteProperty(process.stdout, "columns");
      }
    });
  }
});

describe("remote init profile", () => {
  it("discloses replacement of a local entry and its custom settings before migration", async () => {
    const path = "/home/remote-test/.codeium/windsurf/mcp_config.json";
    const f = fixture(["windsurf"], {
      [path]: JSON.stringify({
        mcpServers: {
          GitHits: { ...LOCAL, env: { FOO: "DO_NOT_PRINT_TEST_VALUE" } },
          other: { command: "keep" },
        },
      }),
    });
    const output = await f.run({ remote: true, guidance: false });
    expect(output).toContain("Replaces existing GitHits settings: Windsurf");
    expect(output).toContain("Custom settings on those");
    expect(output).not.toContain("DO_NOT_PRINT_TEST_VALUE");
    expect(JSON.parse(f.files[path]!).mcpServers.other).toEqual({
      command: "keep",
    });
  });
  it("omits unselected Cursor sign-in steps in a mixed local rerun", async () => {
    const path = "/home/remote-test/.cursor/mcp.json";
    const f = fixture(["cursor", "opencode"], {
      [path]: JSON.stringify({ mcpServers: { GitHits: { url: MCP_URL } } }),
    });
    const output = await f.run({
      local: true,
      guidance: false,
      skipLogin: true,
    });
    expect(output).not.toContain("agent mcp login GitHits");
    expect(
      (f.deps.execService.exec as ReturnType<typeof mock>).mock.calls.some(
        ([command]) => command === "agent" || command === "cursor-agent",
      ),
    ).toBe(false);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });
  it("groups hosted sign-in actions and links to verification help", async () => {
    const f = fixture(["cline", "windsurf", "opencode"]);
    const output = (await f.run({ remote: true, guidance: false })).replace(
      /\s+/g,
      " ",
    );
    expect(
      output.split(
        "Open a new agent session and verify that GitHits tools are available.",
      ),
    ).toHaveLength(1);
    expect(output.split("Open a new coding agent session")).toHaveLength(2);
    expect(output).toContain("Cline");
    expect(output).toContain("Windsurf");
    expect(output).toContain("OpenCode");
    expect(output.split("TROUBLESHOOTING.md")).toHaveLength(2);
    expect(output).not.toContain("Each agent manages its own sign-in.");
  });

  it("accepts guided defaults without failing on an unreadable host", async () => {
    const f = fixture(["cline", "codex-cli"], { [CLINE]: "{ malformed" });
    const output = await f.run({ remote: true, guidance: false });
    expect(output).toContain("codex mcp login githits");
    expect(output).toContain("~/.cline/data/settings/cline_mcp_settings.json");
    expect(output).not.toContain("Setup completed with errors");
    expect(f.files[CLINE]).toBe("{ malformed");
    expect(process.exitCode).toBe(0);
  });
  it("keeps successful host sign-in steps after a partial failure and exits nonzero", async () => {
    const f = fixture(["cline", "codex-cli"], { [CLINE]: "{ malformed" });
    const defaultCheckbox = f.deps.promptService.checkbox;
    f.deps.promptService.checkbox = mock(async () => [
      "cline",
      "codex-cli",
    ]) as typeof f.deps.promptService.checkbox;
    const output = await f.run({ remote: true, guidance: false });
    expect(output).toContain("Setup completed with errors");
    expect(output).toContain("Open a new coding agent session");
    expect(output).toContain("codex mcp login githits");
    expect(output).toContain("~/.cline/data/settings/cline_mcp_settings.json");
    expect(output.replace(/\s+/g, " ")).toContain("is not valid JSON or JSONC");
    expect(f.files[CLINE]).toBe("{ malformed");
    expect(process.exitCode).toBe(1);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
    expect(output).not.toContain("You are signed in to GitHits");
    f.files[CLINE] = "{}";
    process.exitCode = 0;
    f.deps.promptService.checkbox = defaultCheckbox;
    const rerun = await f.run({ remote: true, guidance: false });
    expect(rerun).not.toContain("codex mcp login githits");
    expect(process.exitCode).toBe(0);
  });
  it("keeps hosted sign-in steps when guidance repair fails on configured MCP", async () => {
    const f = fixture(["codex-cli"]);
    await f.run({ remote: true, guidance: false });
    f.fs.atomicWriteFile = mock(async () => {
      throw new Error("Read-only skill folder");
    });
    const output = await f.run({ remote: true, guidance: true });
    expect(output).not.toContain("failed to configure.");
    expect(output).toContain("Read-only skill folder");
    expect(output).toContain("Setup completed with errors");
    expect(output).not.toContain("Open a new coding agent session");
    expect(output).toContain("codex mcp login githits");
    expect(process.exitCode).toBe(1);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });

  it("defaults interactive setup to hosted MCP and only the MCP skill without local auth", async () => {
    const f = fixture(["cline"]);
    await f.run({});
    expect(JSON.parse(f.files[CLINE]!).mcpServers.GitHits).toEqual({
      type: "streamableHttp",
      url: MCP_URL,
    });
    expect(f.deps.promptService.select).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining([
        expect.objectContaining({ value: "remote-guided" }),
      ]),
      "remote-guided",
    );
    expect(
      Object.keys(f.files).filter((path) => path.endsWith("/SKILL.md")),
    ).toEqual(["/home/remote-test/.agents/skills/githits-mcp/SKILL.md"]);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });
  it("retains the explicit remote selector and no-guidance in staged detect follow-ups", async () => {
    const f = fixture(["cline"]);
    await f.run({
      remote: true,
      guidance: false,
      detectAgents: true,
      json: true,
    });
    const payload = f.json();
    expect(payload.setupProfile).toBe("remote");
    expect(payload.suggestedCommand).toContain("--remote --no-guidance");
    expect(
      payload.agents.find((agent: { id: string }) => agent.id === "cline")
        .transport,
    ).toBe("http");
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });
  it("preserves hosted transport on no-selector detection and install, preserving extra CLI skills", async () => {
    const extra = "/home/remote-test/.agents/skills/githits-code/SKILL.md";
    const f = fixture(["cline"], {
      [CLINE]: JSON.stringify({
        mcpServers: {
          GitHits: { type: "streamableHttp", url: MCP_URL, autoApprove: [] },
        },
      }),
      [extra]: "existing CLI guidance",
    });
    await f.run({ detectAgents: true, json: true });
    let payload = f.json();
    expect(payload.setupProfile).toBe("preserve");
    expect(payload.installableIds).toEqual([]);
    expect(payload.suggestedCommand).not.toContain("--remote");
    await f.run({ installAgents: "cline", json: true });
    payload = f.json();
    expect(payload.outcomes[0].status).toBe("already_configured");
    expect(payload.auth.status).toBe("managed_by_host");
    expect(JSON.parse(f.files[CLINE]!).mcpServers.GitHits.autoApprove).toEqual(
      [],
    );
    expect(f.files[extra]).toBe("existing CLI guidance");
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });
  it("preserves hosted transport during no-selector yes reruns", async () => {
    const f = fixture(["cline"], {
      [CLINE]: JSON.stringify({
        mcpServers: { GitHits: { type: "streamableHttp", url: MCP_URL } },
      }),
    });
    await f.run({ yes: true });
    expect(JSON.parse(f.files[CLINE]!).mcpServers.GitHits.url).toBe(MCP_URL);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });
  it("keeps fresh no-selector staged setup local-first", async () => {
    const f = fixture(["cline"]);
    await f.run({ installAgents: "cline", guidance: false, json: true });
    expect(JSON.parse(f.files[CLINE]!).mcpServers.GitHits).toEqual(LOCAL);
    expect(f.createLoginDeps).toHaveBeenCalledTimes(1);
  });
  it("migrates explicit local to remote without local login", async () => {
    const f = fixture(["cline"], {
      [CLINE]: JSON.stringify({
        mcpServers: { GitHits: LOCAL, other: { command: "other" } },
      }),
    });
    await f.run({
      remote: true,
      installAgents: "cline",
      guidance: false,
      json: true,
    });
    expect(JSON.parse(f.files[CLINE]!).mcpServers).toEqual({
      GitHits: { type: "streamableHttp", url: MCP_URL },
      other: { command: "other" },
    });
    expect(f.createLoginDeps).not.toHaveBeenCalled();
    expect(f.json().outcomes[0].status).toBe("success");
  });
  it("migrates explicit remote to local and checks local authentication", async () => {
    const f = fixture(["cline"], {
      [CLINE]: JSON.stringify({
        mcpServers: { GitHits: { type: "streamableHttp", url: MCP_URL } },
      }),
    });
    await f.run({
      local: true,
      installAgents: "cline",
      guidance: false,
      json: true,
    });
    expect(JSON.parse(f.files[CLINE]!).mcpServers.GitHits).toEqual(LOCAL);
    expect(f.createLoginDeps).toHaveBeenCalledTimes(1);
  });
  for (const [name, content] of Object.entries({
    malformed: "{",
    disabled: JSON.stringify({
      mcpServers: {
        GitHits: { type: "streamableHttp", url: MCP_URL, disabled: true },
      },
    }),
  })) {
    it(`blocks ${name} configuration before MCP mutation`, async () => {
      const f = fixture(["cline"], { [CLINE]: content });
      await f.run({
        remote: true,
        installAgents: "cline",
        guidance: false,
        json: true,
      });
      expect(f.files[CLINE]).toBe(content);
      expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
      expect(f.createLoginDeps).not.toHaveBeenCalled();
      expect(f.json().outcomes[0].status).toBe("failed");
      expect(process.exitCode).toBe(1);
    });
  }
  for (const order of ["cline,opencode", "opencode,cline"])
    it(`unions mixed preserve profiles on shared skill roots: ${order}`, async () => {
      const f = fixture(["cline", "opencode"], {
        [CLINE]: JSON.stringify({
          mcpServers: { GitHits: { type: "streamableHttp", url: MCP_URL } },
        }),
        [OPEN]: JSON.stringify({
          mcp: {
            GitHits: {
              type: "local",
              command: [LOCAL.command, ...LOCAL.args],
              enabled: true,
            },
          },
        }),
      });
      await f.run({ installAgents: order, json: true });
      expect(
        Object.keys(f.files)
          .filter((path) => path.endsWith("/SKILL.md"))
          .sort(),
      ).toEqual(
        GITHITS_SKILL_CATALOG.map(
          (skill) => `/home/remote-test/.agents/skills/${skill.name}/SKILL.md`,
        ).sort(),
      );
      expect(f.createLoginDeps).not.toHaveBeenCalled();
      const writes = (
        f.fs.atomicWriteFile as ReturnType<typeof mock>
      ).mock.calls.filter((call) =>
        String(call[0]).endsWith("githits-mcp/SKILL.md"),
      );
      expect(writes).toHaveLength(1);
      expect(
        f
          .json()
          .outcomes.every(
            (outcome: { status: string }) =>
              outcome.status === "already_configured",
          ),
      ).toBe(true);
    });
  it("rejects conflicting selectors before detection, auth or writes", async () => {
    const f = fixture(["cline"]);
    await f.run({ remote: true, local: true, detectAgents: true, json: true });
    expect(f.fs.isDirectory).not.toHaveBeenCalled();
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(f.createLoginDeps).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
});

const GUIDANCE_PROMPT = "  Install supporting skills and instructions?";

type PromptCall = unknown[];

function selectCalls(f: ReturnType<typeof fixture>): PromptCall[] {
  return (
    f.deps.promptService.select as unknown as {
      mock: { calls: PromptCall[] };
    }
  ).mock.calls;
}

function expectGuidancePromptNotAsked(f: ReturnType<typeof fixture>): void {
  expect(selectCalls(f).some(([message]) => message === GUIDANCE_PROMPT)).toBe(
    false,
  );
}

function expectGuidancePrompt(
  f: ReturnType<typeof fixture>,
  scope: "user" | "project",
): void {
  const call = selectCalls(f).find(([message]) => message === GUIDANCE_PROMPT);
  const installDescription =
    scope === "project"
      ? "Help your agent use GitHits. Files may be committed."
      : "Help your agent know when and how to use GitHits.";

  expect(call).toBeDefined();
  expect(call?.[1]).toEqual([
    {
      name: "Install skills and instructions (recommended)",
      short: "Skills and instructions",
      value: "install",
      description: installDescription,
    },
    {
      name: "Configure MCP only",
      short: "MCP only",
      value: "mcp-only",
      description: "Connect without skills or instruction files.",
    },
  ]);
  expect(call?.[2]).toBe("install");
}

function chooseGuidance(
  f: ReturnType<typeof fixture>,
  choose: () => Promise<string>,
): void {
  const originalSelect = f.deps.promptService.select;
  f.deps.promptService.select = mock(
    async (
      message: string,
      choices: Array<{ name: string; value: string; description?: string }>,
      defaultValue?: string,
    ) => {
      if (message === GUIDANCE_PROMPT) return choose();
      return originalSelect(message, choices, defaultValue);
    },
  ) as typeof f.deps.promptService.select;
}

const guidanceScopes = [
  {
    name: "user",
    ids: ["cline"],
    options: { remote: true },
    configPath: CLINE,
    skillPath: "/home/remote-test/.agents/skills/githits-mcp/SKILL.md",
    instructionPath: undefined,
    expectedMcp: { type: "streamableHttp", url: MCP_URL },
  },
  {
    name: "project",
    ids: ["claude-code"],
    options: { remote: true, project: true },
    configPath: "/repo/.mcp.json",
    skillPath: "/repo/.claude/skills/githits-mcp/SKILL.md",
    instructionPath: "/repo/CLAUDE.md",
    expectedMcp: { type: "http", url: MCP_URL },
  },
] as const;

describe("MCP guidance consent", () => {
  it("keeps the interactive remote default with --no-guidance", async () => {
    const f = fixture(["cline"]);
    await f.run({ guidance: false });
    expect(JSON.parse(f.files[CLINE]!).mcpServers.GitHits.url).toBe(MCP_URL);
    expectGuidancePromptNotAsked(f);
    expect(Object.keys(f.files)).toEqual([CLINE]);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });

  for (const scope of guidanceScopes) {
    it(`selects guidance by default at ${scope.name} scope and explains both choices`, async () => {
      const f = fixture([...scope.ids]);
      await f.run(scope.options);

      expectGuidancePrompt(f, scope.name);
      const checkboxCall = (
        f.deps.promptService.checkbox as unknown as {
          mock: { calls: PromptCall[] };
        }
      ).mock.calls.find(
        ([message]) => message === "  Select which tools should use GitHits:",
      );
      expect(checkboxCall).toBeDefined();
      if (!checkboxCall) throw new Error("Tool-selection prompt was not shown");
      const labels = (checkboxCall[1] as Array<{ name: string }>).map(
        (choice) => choice.name,
      );

      expect(labels).toEqual([
        scope.name === "user" ? "Cline CLI" : "Claude Code",
      ]);
      expect(JSON.parse(f.files[scope.configPath]!).mcpServers.GitHits).toEqual(
        scope.expectedMcp,
      );
      expect(f.files[scope.skillPath]).toBeDefined();
      if (scope.instructionPath)
        expect(f.files[scope.instructionPath]).toBeDefined();
      expect(f.createLoginDeps).not.toHaveBeenCalled();
    });

    it(`retains hosted next steps when guidance repair is declined at ${scope.name} scope`, async () => {
      const initial = JSON.stringify({
        mcpServers: { GitHits: scope.expectedMcp },
      });
      const f = fixture([...scope.ids], { [scope.configPath]: initial });
      chooseGuidance(f, async () => "mcp-only");
      const output = (await f.run(scope.options)).replace(/\s+/g, " ");
      expectGuidancePrompt(f, scope.name);
      expect(output).toContain("Nothing to change");
      expect(output).toContain(
        scope.name === "user" ? "Cline CLI unchanged" : "Claude Code unchanged",
      );
      expect(output).toContain("TROUBLESHOOTING.md");
      expect(f.files).toEqual({ [scope.configPath]: initial });
      expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
      expect(f.fs.writeFile).not.toHaveBeenCalled();
      expect(f.createLoginDeps).not.toHaveBeenCalled();
      expect(
        (
          f.deps.promptService.confirm as ReturnType<typeof mock>
        ).mock.calls.some(([message]) =>
          String(message).includes("Continue with"),
        ),
      ).toBe(false);
    });

    it(`configures MCP only when guidance is declined at ${scope.name} scope`, async () => {
      const f = fixture([...scope.ids]);
      chooseGuidance(f, async () => "mcp-only");
      await f.run(scope.options);

      expectGuidancePrompt(f, scope.name);
      expect(JSON.parse(f.files[scope.configPath]!).mcpServers.GitHits).toEqual(
        scope.expectedMcp,
      );
      expect(Object.keys(f.files).sort()).toEqual([scope.configPath]);
      expect(f.fs.atomicWriteFile).toHaveBeenCalledTimes(1);
      expect(f.fs.writeFile).not.toHaveBeenCalled();
      expect(f.createLoginDeps).not.toHaveBeenCalled();
    });
  }

  it("cancels without writes or auth when the consent selector is closed", async () => {
    const f = fixture(["cline"]);
    chooseGuidance(f, async () => {
      throw new ExitPromptError();
    });
    const output = await f.run({ remote: true });

    expect(
      selectCalls(f).some(([message]) => message === GUIDANCE_PROMPT),
    ).toBe(true);
    expect(output).toContain("Setup cancelled. No changes made.");
    expect(f.files).toEqual({});
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(f.fs.writeFile).not.toHaveBeenCalled();
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });

  for (const guidance of [true, false]) {
    it(`uses explicit guidance=${guidance} without asking for consent again`, async () => {
      const f = fixture(["cline"]);
      await f.run({ remote: true, guidance });

      expectGuidancePromptNotAsked(f);
      expect(f.files[CLINE]).toBeDefined();
      expect(
        "/home/remote-test/.agents/skills/githits-mcp/SKILL.md" in f.files,
      ).toBe(guidance);
      expect(f.createLoginDeps).not.toHaveBeenCalled();
    });
  }

  it("uses --yes without opening the guidance consent selector", async () => {
    const f = fixture(["cline"]);
    await f.run({ remote: true, yes: true });

    expectGuidancePromptNotAsked(f);
    expect(f.files[CLINE]).toBeDefined();
    expect(
      f.files["/home/remote-test/.agents/skills/githits-mcp/SKILL.md"],
    ).toBeDefined();
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });

  it("skips consent for an already configured interactive no-op", async () => {
    const skillPath = "/home/remote-test/.agents/skills/githits-mcp/SKILL.md";
    const skillSource = GITHITS_SKILL_SOURCE_PATHS["githits-mcp"];
    if (!skillSource) throw new Error("GitHits MCP skill source is missing");
    const config = JSON.stringify({
      mcpServers: { GitHits: { type: "streamableHttp", url: MCP_URL } },
    });
    const f = fixture(["cline"], {
      [CLINE]: config,
      [skillPath]: renderManagedSkillContent(
        readFileSync(skillSource.sourcePath, "utf8"),
        version,
      ),
    });
    await f.run({ remote: true });

    expectGuidancePromptNotAsked(f);
    expect(f.files[CLINE]).toBe(config);
    expect(f.files[skillPath]).toBeDefined();
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(f.fs.writeFile).not.toHaveBeenCalled();
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });
});

describe("Desktop directory handoff", () => {
  function expectDesktopDetectHandoff(
    f: ReturnType<typeof fixture>,
    expectedProfile: string,
  ) {
    const payload = f.json();
    const desktop = payload.agents.find(
      (agent: { id: string }) => agent.id === "claude-desktop",
    );

    expect(payload.setupProfile).toBe(expectedProfile);
    expect(payload.manualActionIds).toContain("claude-desktop");
    expect(payload.installableIds).not.toContain("claude-desktop");
    expect(payload.actionableIds).not.toContain("claude-desktop");
    expect(payload.installableIds).toEqual([]);
    expect(payload.actionableIds).toEqual([]);
    expect(payload.suggestedCommand).toBeNull();
    expect(desktop.status).toBe("manual_action_required");
    expect(desktop.manualAction.url).toBe(CLAUDE_DIRECTORY_URL);
    expect(desktop.guidanceStatus).toBe("not_applicable");
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(f.fs.writeFile).not.toHaveBeenCalled();
    expect(f.createLoginDeps).not.toHaveBeenCalled();
    return payload;
  }

  it("ends Desktop-only text detection at the manual handoff", async () => {
    const f = fixture(["claude-desktop"]);
    const text = await f.run({ detectAgents: true });
    expect(text).toContain(CLAUDE_DIRECTORY_URL);
    expect(text).not.toContain("already configured");
    expect(text).not.toContain("No detected tools need");
    expect(text).not.toContain("--install-agents");
  });

  it("reports the directory handoff in explicit remote detect JSON", async () => {
    const f = fixture(["claude-desktop"]);
    await f.run({ remote: true, detectAgents: true, json: true });
    expectDesktopDetectHandoff(f, "remote");
  });

  it("reports the directory handoff in explicit local detect JSON", async () => {
    const f = fixture(["claude-desktop"]);
    await f.run({ local: true, detectAgents: true, json: true });
    expectDesktopDetectHandoff(f, "local");
  });

  it("reports the directory handoff in no-selector detect JSON", async () => {
    const f = fixture(["claude-desktop"]);
    await f.run({ detectAgents: true, json: true });
    expectDesktopDetectHandoff(f, "preserve");
  });

  it("returns a manual outcome for explicit staged Desktop install", async () => {
    const f = fixture(["claude-desktop"]);
    await f.run({
      remote: true,
      installAgents: "claude-desktop",
      guidance: false,
      json: true,
    });
    const payload = f.json();
    const outcome = payload.outcomes.find(
      (entry: { id: string }) => entry.id === "claude-desktop",
    );

    expect(outcome.status).toBe("manual_action_required");
    expect(outcome.manualAction.url).toBe(CLAUDE_DIRECTORY_URL);
    expect(payload.auth.status).toBe("not_applicable");
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(f.fs.writeFile).not.toHaveBeenCalled();
    expect(
      Object.keys(f.files).filter((path) => path.endsWith("/SKILL.md")),
    ).toEqual([]);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });

  it("prints the directory handoff interactively and retains legacy local bytes", async () => {
    const f = fixture(["claude-desktop"]);
    const desktop = agentDefinitions.find(
      (agent) => agent.id === "claude-desktop",
    );
    expect(desktop).toBeDefined();
    const legacySetup = desktop!.getSetupConfig(f.fs);
    expect(legacySetup.method).toBe("config-file");
    if (legacySetup.method !== "config-file") {
      throw new Error("Claude Desktop legacy setup must use a config file");
    }
    const legacyBytes = JSON.stringify({
      [legacySetup.serversKey]: {
        [legacySetup.serverName]: legacySetup.serverConfig,
      },
    });
    f.files[legacySetup.configPath] = legacyBytes;

    const output = await f.run({ local: true });
    const normalizedOutput = output.replace(/\s+/g, " ");

    expect(normalizedOutput).toContain(
      `Claude Desktop: connect through the Claude directory: ${CLAUDE_DIRECTORY_URL}`,
    );
    expect(normalizedOutput).toContain(
      "Open this page, choose Connect or Install, and complete sign-in in Claude. Then verify GitHits tools in a new Claude conversation.",
    );
    expect(normalizedOutput).toContain(
      "Existing Claude Desktop local GitHits configuration was retained; legacy cleanup is available through npx -y githits@latest uninstall.",
    );
    expect(normalizedOutput).toContain(
      "The connector needs action in Claude; do not retry CLI installation to activate it.",
    );
    expect(normalizedOutput).not.toContain("Already signed in");
    expect(normalizedOutput).not.toContain("GitHits is connected");
    expect(f.files[legacySetup.configPath]).toBe(legacyBytes);
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(f.fs.writeFile).not.toHaveBeenCalled();
    expect(f.deps.promptService.confirm).not.toHaveBeenCalled();
    expect(f.deps.promptService.confirm3).not.toHaveBeenCalled();
    expectGuidancePromptNotAsked(f);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });
});

describe("mixed Desktop setup", () => {
  function seedLegacyDesktopConfig(f: ReturnType<typeof fixture>) {
    const desktop = agentDefinitions.find(
      (agent) => agent.id === "claude-desktop",
    );
    if (!desktop) throw new Error("Claude Desktop base definition is missing");
    const setup = desktop.getSetupConfig(f.fs);
    if (setup.method !== "config-file") {
      throw new Error("Claude Desktop legacy setup must use a config file");
    }
    const contents = JSON.stringify({
      [setup.serversKey]: {
        [setup.serverName]: setup.serverConfig,
      },
    });
    f.files[setup.configPath] = contents;
    return { path: setup.configPath, contents };
  }

  async function expectMixedDetection(
    f: ReturnType<typeof fixture>,
    profile: "remote" | "local",
  ) {
    await f.run({
      ...(profile === "remote" ? { remote: true } : { local: true }),
      detectAgents: true,
      guidance: false,
      json: true,
    });
    const payload = f.json();
    const desktop = payload.agents.find(
      (agent: { id: string }) => agent.id === "claude-desktop",
    );

    expect(payload.setupProfile).toBe(profile);
    expect(payload.manualActionIds).toEqual(["claude-desktop"]);
    expect(payload.installableIds).toEqual(["cline"]);
    expect(payload.actionableIds).toEqual(["cline"]);
    expect(payload.suggestedCommand).toContain(
      `--install-agents cline --${profile} --no-guidance`,
    );
    expect(payload.suggestedCommand).not.toContain("claude-desktop");
    expect(desktop.status).toBe("manual_action_required");
    expect(desktop.manualAction.url).toBe(CLAUDE_DIRECTORY_URL);
    expect(desktop.guidanceStatus).toBe("not_applicable");
    expect(f.createLoginDeps).not.toHaveBeenCalled();
    return payload;
  }

  async function installMixedProfile(
    f: ReturnType<typeof fixture>,
    profile: "remote" | "local",
  ) {
    await f.run({
      ...(profile === "remote" ? { remote: true } : { local: true }),
      installAgents: "claude-desktop,cline",
      guidance: false,
      json: true,
    });
    const payload = f.json();
    const desktop = payload.outcomes.find(
      (outcome: { id: string }) => outcome.id === "claude-desktop",
    );
    const cline = payload.outcomes.find(
      (outcome: { id: string }) => outcome.id === "cline",
    );

    expect(payload.outcomes).toHaveLength(2);
    expect(desktop.status).toBe("manual_action_required");
    expect(desktop.manualAction.url).toBe(CLAUDE_DIRECTORY_URL);
    expect(cline.status).toBe("success");
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalledWith(
      expect.stringContaining("claude_desktop_config.json"),
      expect.any(String),
    );
    expect(f.fs.writeFile).not.toHaveBeenCalledWith(
      expect.stringContaining("claude_desktop_config.json"),
      expect.any(String),
    );
    const skillWrites = [
      ...(f.fs.atomicWriteFile as ReturnType<typeof mock>).mock.calls,
      ...(f.fs.writeFile as ReturnType<typeof mock>).mock.calls,
    ].filter((call) => String(call[0]).endsWith("/SKILL.md"));
    expect(skillWrites).toHaveLength(0);
    expect(
      Object.keys(f.files).filter((path) => path.endsWith("/SKILL.md")),
    ).toEqual([]);
    return payload;
  }

  it("keeps Desktop manual and configures Cline remotely when both are selected", async () => {
    const f = fixture(["claude-desktop", "cline"]);
    const legacy = seedLegacyDesktopConfig(f);
    await expectMixedDetection(f, "remote");
    const payload = await installMixedProfile(f, "remote");

    expect(JSON.parse(f.files[CLINE]!).mcpServers.GitHits).toEqual({
      type: "streamableHttp",
      url: MCP_URL,
    });
    expect(f.files[legacy.path]).toBe(legacy.contents);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
    expect(payload.auth.status).toBe("managed_by_host");
  });

  it("keeps Desktop manual and configures Cline locally when both are selected", async () => {
    const f = fixture(["claude-desktop", "cline"]);
    const legacy = seedLegacyDesktopConfig(f);
    await expectMixedDetection(f, "local");
    await installMixedProfile(f, "local");

    expect(JSON.parse(f.files[CLINE]!).mcpServers.GitHits).toEqual(LOCAL);
    expect(f.files[legacy.path]).toBe(legacy.contents);
    expect(f.createLoginDeps).toHaveBeenCalledTimes(1);
  });

  it("does not hand off unselected Desktop when interactive selection chooses only Cline", async () => {
    const f = fixture(["claude-desktop", "cline"]);
    const legacy = seedLegacyDesktopConfig(f);
    let offeredIds: string[] = [];
    const checkbox = mock(
      async (_message: string, choices: Array<{ value: string }>) => {
        offeredIds = choices.map((choice) => choice.value);
        return ["cline"];
      },
    ) as typeof f.deps.promptService.checkbox;
    f.deps.promptService.checkbox = checkbox;

    const output = await f.run({ remote: true, guidance: false });

    expect(offeredIds).toContain("claude-desktop");
    expect(offeredIds).toContain("cline");
    expect(output).not.toContain(CLAUDE_DIRECTORY_URL);
    expect(output).not.toContain("External action required:");
    expect(output).toContain("1 tool configured.");
    expect(output).not.toContain("2 tools configured.");
    expect(JSON.parse(f.files[CLINE]!).mcpServers.GitHits).toEqual({
      type: "streamableHttp",
      url: MCP_URL,
    });
    expect(f.files[legacy.path]).toBe(legacy.contents);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });
});

describe("remote next-step disclosures", () => {
  function normalizeOutput(output: string): string {
    return output.replace(/\s+/g, " ");
  }

  function expectNoReadyClaim(output: string): void {
    expect(output).not.toContain("Ready");
    expect(output).not.toContain("GitHits is ready");
  }

  it("discloses user shared-root skill discovery after remote Cline setup", async () => {
    const f = fixture(["cline"]);
    const output = normalizeOutput(
      await f.run({ remote: true, guidance: true }),
    );

    expect(output).toContain(
      "GitHits skills in ~/.agents/skills/ are discovered by every compatible agent that reads that directory.",
    );
    expectNoReadyClaim(output);
  });

  it("discloses project shared-root skill discovery after remote OpenCode setup", async () => {
    const f = fixture(["opencode"]);
    const output = normalizeOutput(
      await f.run({
        remote: true,
        project: true,
        guidance: true,
      }),
    );

    expect(output).toContain(
      "GitHits skills in .agents/skills/ are discovered by every compatible agent that reads that directory.",
    );
    expectNoReadyClaim(output);
  });

  it("prints only selected local setup guidance in mixed preserve mode", async () => {
    const f = fixture(["cline", "opencode"], {
      [CLINE]: JSON.stringify({
        mcpServers: {
          GitHits: { type: "streamableHttp", url: MCP_URL },
        },
      }),
    });
    const output = normalizeOutput(
      await f.run({ yes: true, skipLogin: true, guidance: false }),
    );

    expect(output).not.toContain(
      "Hosted GitHits MCP: https://mcp.githits.com. Each agent manages its own sign-in.",
    );
    expect(output).not.toContain(
      "Run `cline mcp` and choose Authorize OAuth for GitHits, or authorize GitHits in the Cline extension under MCP Servers.",
    );
    expect(output).not.toContain(
      "Open a new agent session and verify that GitHits tools are available.",
    );
    expect(output).toContain(
      "If your agent asks you to sign in, run: npx -y githits@latest login",
    );
    expectNoReadyClaim(output);
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });
});

describe("staged mixed host auth disclosures", () => {
  function normalizeOutput(output: string): string {
    return output.replace(/\s+/g, " ");
  }

  it("prints host auth and local CLI verification for preserved remote Cline with fresh local OpenCode", async () => {
    const clineConfig = JSON.stringify({
      mcpServers: {
        GitHits: { type: "streamableHttp", url: MCP_URL },
      },
    });
    const f = fixture(["cline", "opencode"], { [CLINE]: clineConfig });
    const output = normalizeOutput(
      await f.run({ installAgents: "cline,opencode", guidance: false }),
    );

    expect(output).toContain("TROUBLESHOOTING.md");
    expect(output).toContain(
      "Run `cline mcp` and choose Authorize OAuth for GitHits, or authorize GitHits in the Cline extension under MCP Servers.",
    );
    expect(output.split("TROUBLESHOOTING.md")).toHaveLength(2);
    expect(output).toContain(
      "If the user is not already signed in, ask before running: npx -y githits@latest login",
    );
    expect(f.files[CLINE]).toBe(clineConfig);
    expect(f.files[OPEN]).toBeDefined();
    expect(f.createLoginDeps).toHaveBeenCalledTimes(1);
  });

  it("omits failed Cursor auth instructions but keeps local login and failure output", async () => {
    const cursorConfig = "/home/remote-test/.cursor/mcp.json";
    const f = fixture(["cursor", "opencode"]);
    const writeAtomicFile = f.fs.atomicWriteFile;
    f.fs.atomicWriteFile = mock(async (path: string, contents: string) => {
      if (path === cursorConfig)
        throw new Error("Simulated Cursor config write failure");
      await writeAtomicFile(path, contents);
    }) as typeof f.fs.atomicWriteFile;

    const output = normalizeOutput(
      await f.run({ installAgents: "cursor,opencode", guidance: false }),
    );

    expect(output).toContain(
      "Grok Build (Cursor) failed Failed to configure: Simulated Cursor config write failure",
    );
    expect(output).toContain(
      "OpenCode created ~/.config/opencode/opencode.json",
    );
    expect(output).toContain(
      "If the user is not already signed in, ask before running: npx -y githits@latest login",
    );
    expect(output).not.toContain(
      "Grok Build manages sign-in for hosted GitHits",
    );
    expect(output).not.toContain("On desktop, open Customize > MCPs");
    expect(output).not.toContain("agent mcp login GitHits");
    expect(output).not.toContain("click Authenticate once for GitHits");
    expect(f.files[cursorConfig]).toBeUndefined();
    expect(f.files[OPEN]).toBeDefined();
    expect(f.createLoginDeps).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
  });
});

describe("native hosted route regressions", () => {
  it("migrates Q in both explicit directions and preserves serialized remote defaults", async () => {
    const path = "/home/remote-test/.aws/amazonq/mcp.json";
    const f = fixture(["amazon-q-cli"], {
      [path]: JSON.stringify({
        mcpServers: {
          githits: {
            type: "http",
            url: MCP_URL,
            command: "",
            args: [],
            headers: {},
            oauthScopes: [],
            timeout: 60000,
          },
        },
      }),
    });
    await f.run({ installAgents: "amazon-q-cli", guidance: false, json: true });
    expect(f.json().outcomes[0].status).toBe("already_configured");
    expect(f.createLoginDeps).not.toHaveBeenCalled();
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
    await f.run({
      local: true,
      installAgents: "amazon-q-cli",
      guidance: false,
      json: true,
    });
    expect(f.json().outcomes[0].status).toBe("success");
    expect(f.deps.execService.exec).toHaveBeenCalledWith("q", [
      "mcp",
      "add",
      "--name",
      "githits",
      "--force",
      "--command",
      "npx",
      ...LOCAL.args.flatMap((arg) => ["--args", arg]),
    ]);
    f.createLoginDeps.mockClear();
    await f.run({
      remote: true,
      installAgents: "amazon-q-cli",
      guidance: false,
      json: true,
    });
    expect(f.json().outcomes[0].status).toBe("success");
    expect(JSON.parse(f.files[path]!).mcpServers.githits).toEqual({
      type: "http",
      url: MCP_URL,
    });
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });
  it("writes remote Codex TOML preserving annotations without native add or login", async () => {
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = "";
    try {
      const path = "/home/remote-test/.codex/config.toml";
      const before =
        '# Model note\nmodel = "example" # inline note\n\n# Sibling note\n[mcp_servers.other]\nurl = "https://example.com"\n\n[mcp_servers.githits]\ncommand = "custom"\nargs = ["--pinned"]\n';
      const f = fixture(["codex-cli"], { [path]: before });
      await f.run({
        remote: true,
        installAgents: "codex-cli",
        guidance: false,
        json: true,
      });
      expect(f.json().outcomes[0].status).toBe("success");
      expect(f.files[path]).toStartWith(
        before.slice(0, before.indexOf("[mcp_servers.githits]")),
      );
      expect(
        (parseToml(f.files[path]!).mcp_servers as Record<string, unknown>)
          .githits,
      ).toEqual({ url: MCP_URL });
      expect(f.createLoginDeps).not.toHaveBeenCalled();
      expect(
        (f.deps.execService.exec as ReturnType<typeof mock>).mock.calls.some(
          ([command, args]) =>
            command === "codex" &&
            (args as string[])[0] === "mcp" &&
            ["add", "login"].includes((args as string[])[1]!),
        ),
      ).toBe(false);
      await f.run({ installAgents: "codex-cli", guidance: false, json: true });
      expect(f.json().outcomes[0].status).toBe("already_configured");
      expect(f.createLoginDeps).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
    }
  });
  it("discloses the shared Claude/Pi project entry in staged detection and before confirmation", async () => {
    const f = fixture(["claude-code", "pi"]);
    await f.run({
      remote: true,
      project: true,
      detectAgents: true,
      guidance: false,
      json: true,
    });
    const p = f.json();
    expect(p.instructions.join(" ")).toContain(
      "Copilot CLI ignores .github/mcp.json",
    );
    expect(p.instructions.join(" ")).toContain(
      "Changes affect every tool using it",
    );
    expect(
      p.agents.find((agent: { id: string }) => agent.id === "claude-code")
        .sharedConfigNotice,
    ).toContain(".mcp.json");
    let review = "";
    f.deps.promptService.confirm = mock(async (message: string) => {
      if (message.includes("Continue"))
        review = log.mock.calls
          .map((call: unknown[]) => String(call[0] ?? ""))
          .join(" ");
      return true;
    });
    await f.run({ remote: true, project: true, guidance: false });
    expect(review.replace(/\s+/g, " ")).toContain(
      "Changes affect every tool using it",
    );
    expect(f.createLoginDeps).not.toHaveBeenCalled();
    expect(JSON.parse(f.files["/repo/.mcp.json"]!).mcpServers.GitHits).toEqual({
      type: "http",
      url: MCP_URL,
    });
  });
  for (const keepGuidance of [false, true])
    it(`remote uninstall retains canonical cleanup policy; keepGuidance=${keepGuidance}`, async () => {
      const extra = "/home/remote-test/.agents/skills/githits-code/SKILL.md";
      const f = fixture(["cline"], { [extra]: "pre-existing CLI skill" });
      await f.run({ remote: true, installAgents: "cline", json: true });
      expect(f.files[extra]).toBe("pre-existing CLI skill");
      await initUninstallAction({ yes: true, keepGuidance }, f.deps);
      expect(JSON.parse(f.files[CLINE]!).mcpServers.GitHits).toBeUndefined();
      expect(extra in f.files).toBe(keepGuidance);
    });
});

describe("manual handoff completion reporting", () => {
  for (const yes of [false, true]) {
    for (const remote of [false, true]) {
      it(`omits unselected sign-in guidance beside Desktop; yes=${yes}, remote=${remote}`, async () => {
        const cline = JSON.stringify({
          mcpServers: {
            GitHits: remote ? { type: "streamableHttp", url: MCP_URL } : LOCAL,
          },
        });
        const f = fixture(["claude-desktop", "cline"], { [CLINE]: cline });
        const output = (
          await f.run({
            yes,
            remote,
            local: !remote,
            guidance: false,
            skipLogin: true,
          })
        ).replace(/\s+/g, " ");
        expect(output).toContain(CLAUDE_DIRECTORY_URL);
        expect(output).not.toContain("Run `cline mcp`");
        expect(output).not.toContain("Cline CLI unchanged");
        expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
        expect(f.createLoginDeps).not.toHaveBeenCalled();
      });
    }
  }
  it("keeps the default Desktop rerun focused on its directory handoff", async () => {
    const f = fixture(["claude-desktop", "cline"]);
    await f.run({ installAgents: "cline", remote: true, guidance: true });
    (f.fs.atomicWriteFile as ReturnType<typeof mock>).mockClear();
    (f.fs.writeFile as ReturnType<typeof mock>).mockClear();
    const output = (await f.run({})).replace(/\s+/g, " ");
    expect(output).toContain(CLAUDE_DIRECTORY_URL);
    expect(output).not.toContain(
      "Run `cline mcp` and choose Authorize OAuth for GitHits, or authorize GitHits in the Cline extension under MCP Servers.",
    );
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
    expect(f.fs.writeFile).not.toHaveBeenCalled();
    expect(f.createLoginDeps).not.toHaveBeenCalled();
  });
  it("finishes without an empty install section when Desktop is deselected", async () => {
    const f = fixture(["claude-desktop"]);
    f.deps.promptService.checkbox = mock(async () => []);
    const output = await f.run({ remote: true, guidance: false });
    expect(output).toContain("Nothing selected, no changes made.");
    expect(output).not.toContain("Install and verify");
    expect(output).not.toContain("Review and confirm");
    expect(output).not.toContain(CLAUDE_DIRECTORY_URL);
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
  });
  it("omits hosted instructions when all tools are deselected", async () => {
    const f = fixture(["cline", "opencode"], {
      [CLINE]: JSON.stringify({
        mcpServers: { GitHits: { type: "streamableHttp", url: MCP_URL } },
      }),
    });
    f.deps.promptService.checkbox = mock(async () => []);
    const output = (await f.run({ remote: true, guidance: false })).replace(
      /\s+/g,
      " ",
    );
    expect(output).not.toContain(
      "Run `cline mcp` and choose Authorize OAuth for GitHits, or authorize GitHits in the Cline extension under MCP Servers.",
    );
    expect(output).not.toContain("OpenCode:");
    expect(f.fs.atomicWriteFile).not.toHaveBeenCalled();
  });
  it("shares human detection instructions while keeping per-agent JSON complete", async () => {
    const f = fixture(["cline", "windsurf", "opencode"], {
      [CLINE]: JSON.stringify({
        mcpServers: { GitHits: { type: "streamableHttp", url: MCP_URL } },
      }),
      [OPEN]: JSON.stringify({
        mcp: { GitHits: { type: "remote", url: MCP_URL, enabled: true } },
      }),
      "/home/remote-test/.codeium/windsurf/mcp_config.json": JSON.stringify({
        mcpServers: { GitHits: { serverUrl: MCP_URL } },
      }),
    });
    const output = (
      await f.run({ detectAgents: true, remote: true, guidance: false })
    ).replace(/\s+/g, " ");
    expect(
      output.split(
        "Open a new agent session and verify that GitHits tools are available.",
      ),
    ).toHaveLength(1);
    expect(output.split("TROUBLESHOOTING.md")).toHaveLength(2);
    expect(output).toContain("Run `cline mcp`");
    expect(output).toContain("Open Windsurf's MCP settings");
    expect(output).toContain("opencode mcp auth GitHits");
    await f.run({
      detectAgents: true,
      remote: true,
      guidance: false,
      json: true,
    });
    for (const entry of f
      .json()
      .agents.filter((entry: { id: string }) =>
        ["cline", "windsurf", "opencode"].includes(entry.id),
      )) {
      expect(entry.status).toBe("already_configured");
      expect(entry.verificationInstructions).toContain(
        "Open a new agent session and verify that GitHits tools are available.",
      );
    }
  });
});

describe("selected-host next steps", () => {
  for (const failedGuidance of [false, true]) {
    it(`keeps Claude-only guidance repair scoped to Claude; failed=${failedGuidance}`, async () => {
      const oldCodex = process.env.CODEX_HOME;
      const oldClaude = process.env.CLAUDE_CONFIG_DIR;
      process.env.CODEX_HOME = "";
      process.env.CLAUDE_CONFIG_DIR = "";
      try {
        const cursor = "/home/remote-test/.cursor/mcp.json";
        const codex = "/home/remote-test/.codex/config.toml";
        const claude = "/home/remote-test/.claude.json";
        const seed = {
          [cursor]: JSON.stringify({
            mcpServers: { GitHits: { url: MCP_URL } },
          }),
          [codex]: `[mcp_servers.githits]\nurl = "${MCP_URL}"\n`,
          [claude]: JSON.stringify({
            mcpServers: { githits: { type: "http", url: MCP_URL } },
          }),
        };
        const f = fixture(["claude-code", "cursor", "codex-cli"], seed);
        f.deps.promptService.checkbox = mock(async () => [
          "claude-code",
        ]) as typeof f.deps.promptService.checkbox;
        if (failedGuidance)
          f.fs.atomicWriteFile = mock(async () => {
            throw new Error("Read-only guidance directory");
          });
        const output = (await f.run({ remote: true })).replace(/\s+/g, " ");
        expect(output).toContain(
          "Open /mcp in Claude Code and authenticate githits.",
        );
        expect(output).not.toContain("agent mcp login GitHits");
        expect(output).not.toContain("codex mcp login githits");
        expect(output).not.toContain("Grok Build manages sign-in");
        expect(f.files[cursor]).toBe(seed[cursor]);
        expect(f.files[codex]).toBe(seed[codex]);
        expect(f.files[claude]).toBe(seed[claude]);
        expect(f.createLoginDeps).not.toHaveBeenCalled();
        expect(process.exitCode).toBe(failedGuidance ? 1 : 0);
      } finally {
        if (oldCodex === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = oldCodex;
        if (oldClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = oldClaude;
      }
    });
  }
});

describe("compact setup choice help", () => {
  for (const project of [false, true]) {
    it(`keeps all selector descriptions on one 80-column line; project=${project}`, async () => {
      const f = fixture(project ? ["opencode"] : ["cline"]);
      await f.run({ project });
      for (const [, choices] of selectCalls(f)) {
        for (const choice of choices as Array<{ description?: string }>) {
          if (choice.description) {
            expect(choice.description).not.toContain("\n");
            expect(choice.description.length).toBeLessThanOrEqual(79);
          }
        }
      }
    });
  }
});

it("prints current Cursor instructions once during human detection", async () => {
  const f = fixture(["cursor"], {
    "/home/remote-test/.cursor/mcp.json": JSON.stringify({
      mcpServers: { GitHits: { url: MCP_URL } },
    }),
  });
  const output = (await f.run({ detectAgents: true, guidance: false })).replace(
    /\s+/g,
    " ",
  );
  expect(output.split("On desktop, open Customize > MCPs")).toHaveLength(2);
  expect(output.split("open /mcps")).toHaveLength(2);
  expect(output.split("grok inspect")).toHaveLength(2);
  expect(output.split("agent mcp login GitHits")).toHaveLength(2);
  expect(output).not.toContain("cursor-agent");
});

describe("authentication completion layout", () => {
  for (const useColors of [false, true]) {
    it(`groups authentication actions without troubleshooting commands; colors=${useColors}`, async () => {
      const oldTty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
      const oldNoColor = process.env.NO_COLOR;
      Object.defineProperty(process.stdout, "isTTY", {
        configurable: true,
        value: useColors,
      });
      if (useColors) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = "1";
      try {
        const f = fixture(["cursor", "vscode", "opencode", "zed"]);
        const output = await f.run({ remote: true });
        const nextSteps = output.slice(output.lastIndexOf("Next Steps"));
        for (const name of [
          "Grok Build (Cursor)",
          "VS Code / Copilot",
          "OpenCode",
          "Zed",
        ]) {
          expect(nextSteps).toContain(
            useColors ? `  \x1b[1m${name}\x1b[0m\n` : `  ${name}\n`,
          );
        }
        const plain = stripVTControlCharacters(nextSteps);
        expect(plain).toContain(
          "\n\n  OpenCode\n    opencode mcp auth GitHits\n\n",
        );
        expect(plain).toContain("For the legacy Cursor CLI:");
        expect(plain).toContain("      agent mcp login GitHits");
        expect(plain).toContain("On desktop, open Customize > MCPs");
        expect(plain.split("TROUBLESHOOTING.md")).toHaveLength(2);
        expect(plain).not.toContain("agent mcp list");
        expect(plain).not.toContain("verify");
        expect(plain).not.toContain("Hosted GitHits MCP:");
        expect(plain).not.toContain(".agents/skills");
        expect(output.indexOf("GitHits skills in")).toBeLessThan(
          output.lastIndexOf("Next Steps"),
        );
        expect(
          readFileSync(
            new URL("../../../TROUBLESHOOTING.md", import.meta.url),
            "utf8",
          ),
        ).toContain("agent mcp list-tools GitHits");
        expect(f.createLoginDeps).not.toHaveBeenCalled();
      } finally {
        if (oldTty) Object.defineProperty(process.stdout, "isTTY", oldTty);
        else Reflect.deleteProperty(process.stdout, "isTTY");
        if (oldNoColor === undefined) delete process.env.NO_COLOR;
        else process.env.NO_COLOR = oldNoColor;
      }
    });
  }
  it("retains structured Cursor verification fields", async () => {
    const f = fixture(["cursor"]);
    await f.run({
      remote: true,
      installAgents: "cursor",
      guidance: false,
      json: true,
    });
    expect(f.json().outcomes[0]).toMatchObject({
      id: "cursor",
      name: "Grok Build (Cursor)",
    });
    expect(f.json().auth).toMatchObject({
      status: "managed_by_cursor",
      loginCommand: "agent mcp login GitHits",
    });
    const steps = f.json().remoteAuth[0].instructions.join(" ");
    expect(steps).toContain("open /mcps");
    expect(steps).toContain("grok inspect");
    expect(steps).toContain("If GitHits comes from .cursor/mcp.json");
    expect(steps).toContain("legacy Cursor CLI");
    expect(f.json().auth.verificationCommands).toEqual([
      "agent mcp list",
      "agent mcp list-tools GitHits",
    ]);
    expect(
      f
        .json()
        .instructions.some((line: string) =>
          line.includes("agent mcp list-tools GitHits"),
        ),
    ).toBe(true);
  });
});

describe("authentication block context", () => {
  for (const project of [false, true]) {
    it(`finishes mixed local/hosted sign-in steps with one troubleshooting link; project=${project}`, async () => {
      const f = fixture(["cursor", "opencode"]);
      const output = await f.run({
        local: true,
        project,
        guidance: false,
        skipLogin: true,
      });
      const nextSteps = output.slice(output.lastIndexOf("Next Steps"));
      expect(nextSteps).toContain("GitHits CLI (local integrations)");
      expect(nextSteps).toContain("Sign-in was not checked");
      expect(nextSteps).toContain("agent mcp login GitHits");
      expect(nextSteps).toContain("npx -y githits@latest login");
      const lines = nextSteps.split("\n").filter((line: string) => line.trim());
      expect(lines.slice(-2).join(" ").replace(/\s+/g, " ").trim()).toBe(
        "Troubleshooting: https://github.com/githits-com/githits-cli/blob/main/TROUBLESHOOTING.md",
      );
      expect(nextSteps.split("TROUBLESHOOTING.md")).toHaveLength(2);
      expect(
        nextSteps.indexOf("GitHits CLI (local integrations)"),
      ).toBeLessThan(nextSteps.indexOf("TROUBLESHOOTING.md"));
      expect(f.createLoginDeps).not.toHaveBeenCalled();
    });
  }
  it("counts only the failed host when supporting guidance also fails", async () => {
    const f = fixture(["cursor", "cline"], { [CLINE]: "{ malformed" });
    f.deps.promptService.checkbox = mock(async () => [
      "cursor",
      "cline",
    ]) as typeof f.deps.promptService.checkbox;
    const write = f.fs.atomicWriteFile;
    f.fs.atomicWriteFile = mock(async (path: string, contents: string) => {
      if (path.endsWith("/SKILL.md")) throw new Error("Read-only skill folder");
      await write(path, contents);
    });
    const output = await f.run({ remote: true, guidance: true });
    expect(output).toContain("Read-only skill folder");
    expect(output).toContain("1 tool configured.");
    expect(output).toContain("1 tool failed to configure.");
    expect(output).toContain("Setup completed with errors.");
    expect(output).toContain("Open a new coding agent session");
    expect(output).toContain("Complete sign-in in Grok Build (Cursor):");
    expect(process.exitCode).toBe(1);
  });
  it("introduces sign-in actions after a setup error", async () => {
    const f = fixture(["cursor", "cline"], { [CLINE]: "{ malformed" });
    f.deps.promptService.checkbox = mock(async () => [
      "cursor",
      "cline",
    ]) as typeof f.deps.promptService.checkbox;
    const output = await f.run({ remote: true, guidance: true });
    expect(output).toContain(
      "Setup completed with errors.\n\n  Next Steps\n  ----------\n  Open a new coding agent session",
    );
    expect(output).toContain(
      "\n\n  Complete sign-in in Grok Build (Cursor):\n\n",
    );
    expect(output).toContain("TROUBLESHOOTING.md");
    const skillNotice = output.indexOf("GitHits skills in");
    const errorCount = output.indexOf("1 tool failed to configure.");
    expect(skillNotice).toBeGreaterThanOrEqual(0);
    expect(errorCount).toBeGreaterThan(skillNotice);
    expect(
      output.slice(errorCount, output.indexOf("Setup completed with errors.")),
    ).not.toContain("GitHits skills in");
    expect(process.exitCode).toBe(1);
  });
});

describe("interactive hosted authentication integration", () => {
  function enableCodexAuth(f: ReturnType<typeof fixture>) {
    const original = f.deps.execService.exec;
    let signedIn = false;
    const statuses: string[] = [];
    f.deps.execService.exec = mock(async (command, args, options) => {
      if (command === "codex" && args.join(" ") === "mcp --help")
        return { exitCode: 0, stdout: "  list\n  login", stderr: "" };
      if (command === "codex" && args.join(" ") === "mcp list --json") {
        statuses.push(options?.cwd ?? "");
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              name: "githits",
              enabled: true,
              transport: { type: "streamable_http", url: MCP_URL },
              auth_status: signedIn ? "o_auth" : "not_logged_in",
            },
          ]),
          stderr: "",
        };
      }
      return original(command, args, options);
    });
    f.deps.execService.execInteractive = mock(async () => {
      signedIn = true;
      return { exitCode: 0, signal: null };
    });
    return { statuses };
  }
  it("keeps the configured host and its sign-in instructions after Windows Ctrl-C", async () => {
    const f = fixture(["codex-cli"]);
    enableCodexAuth(f);
    f.deps.execService.execInteractive = mock(async () => ({
      exitCode: 0xc000013a,
      signal: null,
    }));
    const output = await f.run({ remote: true, guidance: false });
    expect(output).toContain(
      "Sign-in cancelled. Your GitHits configuration is saved.",
    );
    expect(output.slice(output.lastIndexOf("Next Steps"))).toContain(
      "codex mcp login githits",
    );
    expect(output).not.toContain("Sign-in is complete");
    expect(process.exitCode).toBe(0);
  });
  it("finishes sign-in, then rerun reports already signed in without another command", async () => {
    const f = fixture(["codex-cli"]);
    const auth = enableCodexAuth(f);
    const output = await f.run({ remote: true, guidance: false });
    expect(f.deps.execService.execInteractive).toHaveBeenCalledTimes(1);
    expect(output).toContain("Codex CLI: Signed in.");
    expect(output).toContain("GitHits sign-in is complete");
    expect(output).not.toContain("Complete sign-in in each tool");
    expect(output).not.toContain("Local integrations");
    expect(auth.statuses).toHaveLength(2);
    const rerun = await f.run({ remote: true, guidance: false });
    expect(rerun).toContain("Already signed in");
    expect(f.deps.execService.execInteractive).toHaveBeenCalledTimes(1);
  });
  for (const guidance of [false, true])
    it(`finishes previously skipped auth on ${guidance ? "guidance repair" : "no-op rerun"} with both consent steps`, async () => {
      const f = fixture(["codex-cli"]);
      const auth = enableCodexAuth(f);
      await f.run({ remote: true, guidance: false, skipLogin: true });
      expect(auth.statuses).toHaveLength(0);
      const output = await f.run({ remote: true, guidance });
      const calls = (f.deps.promptService.select as ReturnType<typeof mock>)
        .mock.calls;
      expect(
        calls.some(([message]) =>
          String(message).includes("Complete sign-in now?"),
        ),
      ).toBe(true);
      expect(
        calls.some(([message]) =>
          String(message).includes("Run this command?"),
        ),
      ).toBe(true);
      expect(f.deps.execService.execInteractive).toHaveBeenCalledTimes(1);
      expect(output).toContain("Codex CLI: Signed in.");
      expect(output).not.toContain("codex mcp add");
    });
  for (const options of [
    { remote: true, guidance: false, skipLogin: true },
    { remote: true, guidance: false, yes: true },
    { remote: true, guidance: false, installAgents: "codex-cli", json: true },
  ])
    it(`keeps unattended/skipped authentication manual: ${JSON.stringify(options)}`, async () => {
      const f = fixture(["codex-cli"]);
      const auth = enableCodexAuth(f);
      await f.run(options);
      expect(f.deps.execService.execInteractive).not.toHaveBeenCalled();
      expect(auth.statuses).toEqual([]);
    });
  it("retains only unresolved selected host instructions", async () => {
    const f = fixture(["codex-cli", "cursor"]);
    enableCodexAuth(f);
    const output = await f.run({ remote: true, guidance: false });
    const steps = output.slice(output.lastIndexOf("Next Steps"));
    expect(steps).toContain("Cursor");
    expect(steps).not.toContain("codex mcp login");
    expect(steps.match(/Troubleshooting:/g)).toHaveLength(1);
  });
  it("does not check an unselected host", async () => {
    const f = fixture(["codex-cli", "cursor"]);
    const auth = enableCodexAuth(f);
    f.deps.promptService.checkbox = mock(
      async <T>() => ["cursor"] as T[],
    ) as typeof f.deps.promptService.checkbox;
    await f.run({ remote: true, guidance: false });
    expect(auth.statuses).toEqual([]);
    expect(f.deps.execService.execInteractive).not.toHaveBeenCalled();
  });
  it("does not authenticate a failed installation", async () => {
    const f = fixture(["codex-cli"]);
    const auth = enableCodexAuth(f);
    f.fs.atomicWriteFile = mock(async () => {
      throw new Error("fixture write failure");
    });
    await f.run({ remote: true, guidance: false });
    expect(auth.statuses).toEqual([]);
    expect(f.deps.execService.execInteractive).not.toHaveBeenCalled();
  });
});

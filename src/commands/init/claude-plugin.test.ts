import { describe, expect, it, mock } from "bun:test";
import { ExecTimeoutError } from "../../services/exec-service.js";
import { createMockExecService } from "../../services/test-helpers.js";
import {
  CLAUDE_PLUGIN_PROBE_TIMEOUT_MS,
  findClaudeGitHitsPlugin,
  parseClaudeGitHitsPlugin,
} from "./claude-plugin.js";

function plugin(overrides: Record<string, unknown> = {}) {
  return {
    id: "githits@claude-plugins-official",
    version: "0.47.0",
    scope: "user",
    enabled: true,
    mcpServers: {
      githits: { type: "http", url: "https://mcp.githits.com" },
    },
    ...overrides,
  };
}

const list = (...entries: unknown[]): string => JSON.stringify(entries);

describe("parseClaudeGitHitsPlugin", () => {
  it("returns an enabled user plugin that serves hosted GitHits", () => {
    expect(parseClaudeGitHitsPlugin(list(plugin()))).toBe(
      "githits@claude-plugins-official",
    );
  });

  it("matches by server URL whatever the plugin id or server key", () => {
    const entry = plugin({
      id: "83ca143a@directory",
      mcpServers: {
        renamed: { type: "http", url: "https://mcp.githits.com/" },
      },
    });
    expect(parseClaudeGitHitsPlugin(list(entry))).toBe("83ca143a@directory");
  });

  it.each([
    ["disabled", plugin({ enabled: false })],
    ["project scope", plugin({ scope: "project" })],
    ["local scope", plugin({ scope: "local" })],
    ["no MCP servers", plugin({ mcpServers: undefined })],
    [
      "another endpoint",
      plugin({
        mcpServers: { githits: { url: "https://mcp-dev.githits.com" } },
      }),
    ],
    [
      "a different path",
      plugin({ mcpServers: { githits: { url: "https://mcp.githits.com/x" } } }),
    ],
    [
      "an explicit port",
      plugin({
        mcpServers: { githits: { url: "https://mcp.githits.com:443/" } },
      }),
    ],
    [
      "a query string",
      plugin({
        mcpServers: { githits: { url: "https://mcp.githits.com/?a=b" } },
      }),
    ],
    [
      "a stdio server",
      plugin({
        mcpServers: { githits: { command: "npx", args: ["githits"] } },
      }),
    ],
  ])("ignores a plugin with %s", (_label, entry) => {
    expect(parseClaudeGitHitsPlugin(list(entry))).toBeNull();
  });

  it("finds the GitHits plugin among other plugins", () => {
    const other = {
      id: "other-tool@claude-plugins-official",
      scope: "user",
      enabled: true,
      mcpServers: { mcp: { type: "http", url: "https://example.com/mcp" } },
    };
    const builtin = { id: "agents-md@builtin", scope: "user", enabled: true };
    expect(parseClaudeGitHitsPlugin(list(other, builtin, plugin()))).toBe(
      "githits@claude-plugins-official",
    );
  });

  it.each(["", "not json", "{}", "[1, null]", '{"plugins":[]}'])(
    "returns null for unusable output %j",
    (stdout) => {
      expect(parseClaudeGitHitsPlugin(stdout)).toBeNull();
    },
  );
});

describe("findClaudeGitHitsPlugin", () => {
  it("runs a bounded read-only plugin listing", async () => {
    const exec = createMockExecService({
      exec: mock(async () => ({
        exitCode: 0,
        stdout: list(plugin()),
        stderr: "",
      })),
    });

    expect(await findClaudeGitHitsPlugin(exec, "/opt/claude")).toBe(
      "githits@claude-plugins-official",
    );
    expect(exec.exec).toHaveBeenCalledWith(
      "/opt/claude",
      ["plugin", "list", "--json"],
      { timeoutMs: CLAUDE_PLUGIN_PROBE_TIMEOUT_MS },
    );
  });

  it("returns null when the command fails", async () => {
    const exec = createMockExecService({
      exec: mock(async () => ({
        exitCode: 1,
        stdout: list(plugin()),
        stderr: "unknown command 'plugin'",
      })),
    });
    expect(await findClaudeGitHitsPlugin(exec)).toBeNull();
  });

  it("returns null when the command times out or cannot start", async () => {
    for (const error of [
      new ExecTimeoutError("claude", ["plugin", "list", "--json"], 10_000),
      Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }),
    ]) {
      const exec = createMockExecService({
        exec: mock(async () => {
          throw error;
        }),
      });
      expect(await findClaudeGitHitsPlugin(exec)).toBeNull();
    }
  });
});

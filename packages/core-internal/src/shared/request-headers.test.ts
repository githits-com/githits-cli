import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import {
  buildClientHeaders,
  createClientHeaderBuilder,
  createLocalClientHeaderBuilder,
  getEnvSessionId,
  getSessionId,
  parseAgentString,
  resetRequestHeadersState,
  resolveAgentInfo,
  resolveRawSessionId,
  SessionIdConfigError,
  sanitizeHeaderValue,
  setAgentInfo,
  setClientMode,
  setClientVersion,
  setMcpClientVersionProvider,
} from "./request-headers.js";

/** Compute the same hash the module uses internally. */
function sha256Prefix(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 16);
}

afterEach(() => {
  resetRequestHeadersState();
});

describe("local session attribution", () => {
  it.each([
    ["terminal:linux:42:34816", "9a8a5a2acb2a3ac7"],
    ["terminal:darwin:ttys089:15963", "e4b4541f108b4773"],
  ])("hashes %s ahead of inherited terminal markers", (raw, expected) => {
    const build = createLocalClientHeaderBuilder(
      { clientName: "local", env: { ITERM_SESSION_ID: "inherited" } },
      () => raw,
    );
    expect(build()["x-githits-session-id"]).toBe(expected);
  });

  it("keeps explicit, Claude and Codex identities ahead of the terminal probe", () => {
    let probes = 0;
    const probe = () => {
      probes++;
      return "terminal:linux:42:34816";
    };
    const codex = { CODEX_THREAD_ID: " thread-fixture " };
    const claude = { ...codex, CLAUDE_CODE_SESSION_ID: " claude-fixture " };
    expect(getSessionId(codex, 42, probe)).toBe("7550eda45179162b");
    expect(getSessionId(claude, 42, probe)).toBe("39f4cddb0617cfd6");
    expect(
      getSessionId({ ...claude, GITHITS_SESSION_ID: "override" }, 42, probe),
    ).toBe("override");
    expect(probes).toBe(0);
  });

  it("retains attribution when terminal discovery fails", () => {
    const build = createLocalClientHeaderBuilder(
      { clientName: "local", ppid: 42, env: {} },
      () => {
        throw new Error("ps failure");
      },
    );
    expect(build()).toEqual({
      "x-githits-client-name": "local",
      "x-githits-session-id": "73475cb40a568e8d",
    });
  });

  it("caches local terminal discovery separately from the public builder", () => {
    const keys = [
      "GITHITS_SESSION_ID",
      "CLAUDE_CODE_SESSION_ID",
      "CODEX_THREAD_ID",
      "TERM_SESSION_ID",
    ];
    const original = keys.map((key) => process.env[key]);
    try {
      for (const key of keys) delete process.env[key];
      process.env.TERM_SESSION_ID = "shared-emulator";
      let probes = 0;
      const local = createLocalClientHeaderBuilder(
        { clientName: "local" },
        () => {
          probes++;
          return "terminal:linux:42:34816";
        },
      );
      const publicBuilder = createClientHeaderBuilder({ clientName: "public" });
      expect(publicBuilder()["x-githits-session-id"]).toBe(
        sha256Prefix("shared-emulator"),
      );
      expect(local()["x-githits-session-id"]).toBe("9a8a5a2acb2a3ac7");
      expect(local()["x-githits-session-id"]).toBe("9a8a5a2acb2a3ac7");
      expect(publicBuilder()["x-githits-session-id"]).toBe(
        sha256Prefix("shared-emulator"),
      );
      expect(probes).toBe(1);
    } finally {
      keys.forEach((key, index) => {
        const value = original[index];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      });
    }
  });
});

describe("getEnvSessionId", () => {
  it("returns undefined only when the override is unset", () => {
    expect(getEnvSessionId({})).toBeUndefined();
  });

  it.each(["A", "z", "0", "_", "-", "User_Project-run_42", "x".repeat(64)])(
    "preserves a valid identifier unchanged (%j)",
    (value) => {
      expect(getEnvSessionId({ GITHITS_SESSION_ID: value })).toBe(value);
    },
  );

  // Escape DEL in the report label while preserving the original fixture input.
  it.each(
    [
      "",
      " ",
      "\t",
      " leading",
      "trailing ",
      "two words",
      "user/project",
      "run:42",
      "a.b",
      "工場",
      "🐦",
      "x".repeat(65),
      "line\n",
      `${"x".repeat(63)}\n`,
      "line\r\n",
      "a\0b",
      "a\u007fb",
    ].map(
      (value) =>
        [JSON.stringify(value).replaceAll("\u007f", "\\u007f"), value] as const,
    ),
  )(
    "rejects invalid identifiers without echoing them (%s)",
    (_label, value) => {
      expect(() => getEnvSessionId({ GITHITS_SESSION_ID: value })).toThrow(
        new SessionIdConfigError(),
      );
    },
  );
});

// ---------------------------------------------------------------------------
// resolveRawSessionId
// ---------------------------------------------------------------------------

describe("resolveRawSessionId", () => {
  it("prefers GITHITS_SESSION_ID over automatic detection", () => {
    const env = {
      GITHITS_SESSION_ID: "Factory_run-42_agent-a",
      CLAUDE_CODE_SESSION_ID: "claude-session",
      TERM_SESSION_ID: "terminal-session",
      ITERM_SESSION_ID: "iterm-session",
    };
    expect(resolveRawSessionId(env, 999)).toBe("Factory_run-42_agent-a");
  });

  it("uses an explicit session ID without terminal env variables", () => {
    const env = { GITHITS_SESSION_ID: "Factory_run-42_agent-a" };
    expect(resolveRawSessionId(env, 999)).toBe("Factory_run-42_agent-a");
  });

  it.each(["", " \t\n "])(
    "rejects a blank override instead of falling back (%j)",
    (value) => {
      expect(() =>
        resolveRawSessionId(
          { GITHITS_SESSION_ID: value, TERM_SESSION_ID: "terminal-session" },
          999,
        ),
      ).toThrow(SessionIdConfigError);
      expect(() =>
        resolveRawSessionId({ GITHITS_SESSION_ID: value }, 999),
      ).toThrow(SessionIdConfigError);
    },
  );

  it("returns TERM_SESSION_ID when set", () => {
    const env = { TERM_SESSION_ID: "abc-123" };
    expect(resolveRawSessionId(env, 999)).toBe("abc-123");
  });

  it("returns ITERM_SESSION_ID when TERM_SESSION_ID is absent", () => {
    const env = { ITERM_SESSION_ID: "iterm-456" };
    expect(resolveRawSessionId(env, 999)).toBe("iterm-456");
  });

  it("returns WEZTERM_PANE when higher-priority vars are absent", () => {
    const env = { WEZTERM_PANE: "0" };
    expect(resolveRawSessionId(env, 999)).toBe("0");
  });

  it("returns WT_SESSION for Windows Terminal", () => {
    const env = { WT_SESSION: "win-sess-789" };
    expect(resolveRawSessionId(env, 999)).toBe("win-sess-789");
  });

  it("returns SSH_CONNECTION for SSH sessions", () => {
    const env = { SSH_CONNECTION: "192.168.1.1 12345 10.0.0.1 22" };
    expect(resolveRawSessionId(env, 999)).toBe("192.168.1.1 12345 10.0.0.1 22");
  });

  it("prefers higher-priority var when multiple are set", () => {
    const env = {
      TERM_SESSION_ID: "first",
      ITERM_SESSION_ID: "second",
      WT_SESSION: "third",
    };
    expect(resolveRawSessionId(env, 999)).toBe("first");
  });

  it("skips blank values", () => {
    const env = {
      CLAUDE_CODE_SESSION_ID: "   ",
      TERM_SESSION_ID: "   ",
      ITERM_SESSION_ID: "real",
    };
    expect(resolveRawSessionId(env, 999)).toBe("real");
  });

  it("skips empty string values", () => {
    const env = { TERM_SESSION_ID: "" };
    expect(resolveRawSessionId(env, 999)).toBe("999");
  });

  it("falls back to PPID when no env vars are set", () => {
    expect(resolveRawSessionId({}, 42)).toBe("42");
  });

  it("falls back to PPID when env is empty", () => {
    expect(resolveRawSessionId({}, 1234)).toBe("1234");
  });

  it("generates a random UUID when PPID is NaN", () => {
    const result = resolveRawSessionId({}, NaN);
    // UUID v4 format: 8-4-4-4-12 hex chars
    expect(result).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it("generates unique values on each call when PPID is NaN", () => {
    const a = resolveRawSessionId({}, NaN);
    const b = resolveRawSessionId({}, NaN);
    expect(a).not.toBe(b);
  });

  it("generates a random UUID when PPID is zero", () => {
    const result = resolveRawSessionId({}, 0);
    expect(result).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it("returns SUPERSET_PANE_ID for Superset/OpenCode", () => {
    const env = { SUPERSET_PANE_ID: "pane-abc-123" };
    expect(resolveRawSessionId(env, 999)).toBe("pane-abc-123");
  });

  it("returns STARSHIP_SESSION_KEY for Starship prompt", () => {
    const env = { STARSHIP_SESSION_KEY: "1283792602727211" };
    expect(resolveRawSessionId(env, 999)).toBe("1283792602727211");
  });
});

// ---------------------------------------------------------------------------
// getSessionId
// ---------------------------------------------------------------------------

describe("getSessionId", () => {
  it("rejects invalid process configuration even after caching a session", () => {
    const previous = process.env.GITHITS_SESSION_ID;
    try {
      process.env.GITHITS_SESSION_ID = "Valid_cached-session";
      expect(getSessionId()).toBe("Valid_cached-session");
      process.env.GITHITS_SESSION_ID = "invalid/session";
      expect(() => getSessionId()).toThrow(SessionIdConfigError);
    } finally {
      if (previous === undefined) delete process.env.GITHITS_SESSION_ID;
      else process.env.GITHITS_SESSION_ID = previous;
    }
  });

  it("preserves an explicit session identifier instead of hashing it", () => {
    const env = {
      GITHITS_SESSION_ID: "User_project_run-42_agent-a",
      TERM_SESSION_ID: "terminal-session",
    };
    expect(getSessionId(env, 999)).toBe("User_project_run-42_agent-a");
  });

  it.each(["", " \t\n "])(
    "rejects a blank explicit session instead of hashing a fallback (%j)",
    (value) => {
      expect(() =>
        getSessionId(
          { GITHITS_SESSION_ID: value, TERM_SESSION_ID: "terminal-session" },
          999,
        ),
      ).toThrow(SessionIdConfigError);
      expect(() => getSessionId({ GITHITS_SESSION_ID: value }, 999)).toThrow(
        SessionIdConfigError,
      );
    },
  );

  it("returns a 16-char hex string", () => {
    const id = getSessionId({}, 42);
    expect(id).toMatch(/^[0-9a-f]{16}$/);
  });

  it("hashes the raw session value", () => {
    const env = { TERM_SESSION_ID: "my-session" };
    const id = getSessionId(env, 999);
    expect(id).toBe(sha256Prefix("my-session"));
  });

  it("hashes PPID fallback", () => {
    const id = getSessionId({}, 9999);
    expect(id).toBe(sha256Prefix("9999"));
  });

  it("produces stable output for the same input", () => {
    const env = { TERM_SESSION_ID: "stable" };
    const a = getSessionId(env, 1);
    resetRequestHeadersState();
    const b = getSessionId(env, 1);
    expect(a).toBe(b);
  });

  it("produces different output for different inputs", () => {
    const a = getSessionId({ TERM_SESSION_ID: "session-a" }, 1);
    resetRequestHeadersState();
    const b = getSessionId({ TERM_SESSION_ID: "session-b" }, 1);
    expect(a).not.toBe(b);
  });

  it("does not expose the raw session value", () => {
    const raw = "secret-terminal-id-12345";
    const env = { TERM_SESSION_ID: raw };
    const id = getSessionId(env, 1);
    expect(id).not.toContain(raw);
    expect(id).not.toContain("secret");
  });
});

// ---------------------------------------------------------------------------
// parseAgentString
// ---------------------------------------------------------------------------

describe("parseAgentString", () => {
  it("parses name/version format", () => {
    expect(parseAgentString("claude-code/1.0.0")).toEqual({
      name: "claude-code",
      version: "1.0.0",
    });
  });

  it("parses name only (no slash)", () => {
    expect(parseAgentString("cursor")).toEqual({ name: "cursor" });
  });

  it("handles trailing slash with no version", () => {
    expect(parseAgentString("agent/")).toEqual({ name: "agent" });
  });

  it("returns undefined for empty string", () => {
    expect(parseAgentString("")).toBeUndefined();
  });

  it("returns undefined for whitespace-only string", () => {
    expect(parseAgentString("   ")).toBeUndefined();
  });

  it("returns undefined when name is empty (starts with slash)", () => {
    expect(parseAgentString("/1.0.0")).toBeUndefined();
  });

  it("trims whitespace", () => {
    expect(parseAgentString("  agent/1.0  ")).toEqual({
      name: "agent",
      version: "1.0",
    });
  });

  it("handles version with multiple slashes", () => {
    // Only split on first slash
    expect(parseAgentString("agent/1.0/beta")).toEqual({
      name: "agent",
      version: "1.0/beta",
    });
  });
});

// ---------------------------------------------------------------------------
// resolveAgentInfo
// ---------------------------------------------------------------------------

describe("resolveAgentInfo", () => {
  it("returns undefined when no agent env vars are set", () => {
    expect(resolveAgentInfo({})).toBeUndefined();
  });

  it("uses GITHITS_AGENT explicit override", () => {
    const env = { GITHITS_AGENT: "claude-code/1.0.0" };
    expect(resolveAgentInfo(env)).toEqual({
      name: "claude-code",
      version: "1.0.0",
    });
  });

  it("GITHITS_AGENT takes precedence over auto-detected agents", () => {
    const env = {
      GITHITS_AGENT: "custom-agent/2.0",
      OPENCODE: "1",
      CLAUDECODE: "1",
    };
    expect(resolveAgentInfo(env)).toEqual({
      name: "custom-agent",
      version: "2.0",
    });
  });

  it("detects OpenCode", () => {
    expect(resolveAgentInfo({ OPENCODE: "1" })).toEqual({ name: "opencode" });
  });

  it("detects Claude Code", () => {
    expect(resolveAgentInfo({ CLAUDECODE: "1" })).toEqual({
      name: "claude-code",
    });
  });

  it("detects Cursor", () => {
    expect(resolveAgentInfo({ CURSOR_TRACE_ID: "abc-123" })).toEqual({
      name: "cursor",
    });
  });

  it("detects Windsurf", () => {
    expect(
      resolveAgentInfo({ WINDSURF_CONFIG_DIR: "/home/user/.windsurf" }),
    ).toEqual({ name: "windsurf" });
  });

  it("detects Zed", () => {
    expect(resolveAgentInfo({ ZED_TERM: "1" })).toEqual({ name: "zed" });
  });

  it("detects VS Code", () => {
    expect(resolveAgentInfo({ VSCODE_PID: "12345" })).toEqual({
      name: "vscode",
    });
  });

  it("prefers higher-priority agent when multiple are set", () => {
    const env = { OPENCODE: "1", VSCODE_PID: "12345" };
    expect(resolveAgentInfo(env)).toEqual({ name: "opencode" });
  });

  it("skips blank GITHITS_AGENT and falls back to probes", () => {
    const env = { GITHITS_AGENT: "   ", OPENCODE: "1" };
    expect(resolveAgentInfo(env)).toEqual({ name: "opencode" });
  });
});

// ---------------------------------------------------------------------------
// sanitizeHeaderValue
// ---------------------------------------------------------------------------

describe("sanitizeHeaderValue", () => {
  it("returns clean strings unchanged", () => {
    expect(sanitizeHeaderValue("hello")).toBe("hello");
  });

  it("returns undefined for undefined input", () => {
    expect(sanitizeHeaderValue(undefined)).toBeUndefined();
  });

  it("returns undefined for empty string", () => {
    expect(sanitizeHeaderValue("")).toBeUndefined();
  });

  it("returns undefined for whitespace-only string", () => {
    expect(sanitizeHeaderValue("   ")).toBeUndefined();
  });

  it("strips control characters", () => {
    expect(sanitizeHeaderValue("hello\x00world")).toBe("helloworld");
    expect(sanitizeHeaderValue("tab\there")).toBe("tabhere");
    expect(sanitizeHeaderValue("new\nline")).toBe("newline");
    expect(sanitizeHeaderValue("cr\rreturn")).toBe("crreturn");
  });

  it("strips C1 control characters (0x80-0x9F)", () => {
    expect(sanitizeHeaderValue("a\x80b\x9fc")).toBe("abc");
  });

  it("trims whitespace", () => {
    expect(sanitizeHeaderValue("  hello  ")).toBe("hello");
  });

  it("returns undefined when only control chars remain", () => {
    expect(sanitizeHeaderValue("\x00\x01\x02")).toBeUndefined();
  });

  it("returns undefined for oversized values", () => {
    const longValue = "x".repeat(257);
    expect(sanitizeHeaderValue(longValue)).toBeUndefined();
  });

  it("accepts values at the byte limit", () => {
    const exactValue = "x".repeat(256);
    expect(sanitizeHeaderValue(exactValue)).toBe(exactValue);
  });

  it("checks byte length not char length for multibyte", () => {
    // Each emoji is 4 bytes in UTF-8; 65 of them = 260 bytes > 256
    const multibyteValue = "\u{1F600}".repeat(65);
    expect(sanitizeHeaderValue(multibyteValue)).toBeUndefined();
  });

  it("returns undefined for non-string inputs at runtime", () => {
    // These can happen if external data (e.g. MCP clientInfo) has unexpected types
    expect(sanitizeHeaderValue(42 as unknown as string)).toBeUndefined();
    expect(sanitizeHeaderValue(true as unknown as string)).toBeUndefined();
    expect(sanitizeHeaderValue({} as unknown as string)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// buildClientHeaders
// ---------------------------------------------------------------------------

describe("buildClientHeaders", () => {
  it("includes base headers without agent when no agent env is set", () => {
    setClientVersion("1.2.3");
    const headers = buildClientHeaders({}, 42);
    expect(headers["x-githits-client-name"]).toBe("githits-cli");
    expect(headers["x-githits-client-version"]).toBe("1.2.3");
    expect(headers["x-githits-session-id"]).toMatch(/^[0-9a-f]{16}$/);
    expect(headers["x-githits-agent"]).toBeUndefined();
  });

  it("omits client version when no version is configured", () => {
    const headers = buildClientHeaders({}, 42);
    expect(headers["x-githits-client-version"]).toBeUndefined();
  });

  it("includes agent header when agent env is set", () => {
    const env = { GITHITS_AGENT: "claude-code/1.0.0" };
    const headers = buildClientHeaders(env, 42);
    expect(headers["x-githits-agent"]).toBe("claude-code/1.0.0");
  });

  it("includes agent header from auto-detected env", () => {
    const env = { OPENCODE: "1" };
    const headers = buildClientHeaders(env, 42);
    expect(headers["x-githits-agent"]).toBe("opencode");
  });

  it("includes agent header after setAgentInfo", () => {
    setAgentInfo({ name: "claude-code", version: "1.2.3" });
    const headers = buildClientHeaders({}, 42);
    expect(headers["x-githits-agent"]).toBe("claude-code/1.2.3");
  });

  it("setAgentInfo overrides env-detected agent", () => {
    // First call detects from env
    const env = { OPENCODE: "1" };
    const before = buildClientHeaders(env, 42);
    expect(before["x-githits-agent"]).toBe("opencode");

    // MCP clientInfo overrides
    setAgentInfo({ name: "cursor", version: "0.45.0" });
    const after = buildClientHeaders({}, 42);
    expect(after["x-githits-agent"]).toBe("cursor/0.45.0");
  });

  it("only includes x-githits-* headers", () => {
    const headers = buildClientHeaders({}, 42);
    for (const key of Object.keys(headers)) {
      expect(key.startsWith("x-githits-")).toBe(true);
    }
  });

  it("returns three headers when no agent detected", () => {
    setClientVersion("1.2.3");
    const headers = buildClientHeaders({}, 42);
    expect(Object.keys(headers)).toHaveLength(3);
  });

  it("returns four headers when agent is detected", () => {
    setClientVersion("1.2.3");
    const headers = buildClientHeaders({ OPENCODE: "1" }, 42);
    expect(Object.keys(headers)).toHaveLength(4);
  });

  it("session-id is stable across calls with same env", () => {
    const env = { TERM_SESSION_ID: "test-session" };
    const a = buildClientHeaders(env, 42);
    const b = buildClientHeaders(env, 42);
    expect(a["x-githits-session-id"]).toBe(b["x-githits-session-id"]);
  });

  it("sends a hashed Claude conversation ID before terminal or PID fallbacks", () => {
    const claudeSession = "5a45b088-eaa6-4b6c-81e2-d5d240d58066";
    const env = {
      CLAUDE_CODE_SESSION_ID: claudeSession,
      TERM_SESSION_ID: "first-terminal",
    };
    const header = "x-githits-session-id";

    expect(buildClientHeaders(env, 42)[header]).toBe(
      sha256Prefix(claudeSession),
    );
    expect(
      buildClientHeaders({ ...env, TERM_SESSION_ID: "second-terminal" }, 43)[
        header
      ],
    ).toBe(sha256Prefix(claudeSession));
    expect(
      buildClientHeaders(
        { ...env, CLAUDE_CODE_SESSION_ID: "other-session" },
        42,
      )[header],
    ).toBe(sha256Prefix("other-session"));
  });

  it("defaults client-name to githits-cli", () => {
    const headers = buildClientHeaders({}, 42);
    expect(headers["x-githits-client-name"]).toBe("githits-cli");
  });

  it("changes client-name after setClientMode", () => {
    setClientMode("mcp");
    const headers = buildClientHeaders({}, 42);
    expect(headers["x-githits-client-name"]).toBe("githits-cli/mcp");
  });

  it("resets client-name after state reset", () => {
    setClientMode("mcp");
    resetRequestHeadersState();
    const headers = buildClientHeaders({}, 42);
    expect(headers["x-githits-client-name"]).toBe("githits-cli");
  });

  it("still produces a session-id when PPID is NaN", () => {
    const headers = buildClientHeaders({}, NaN);
    expect(headers["x-githits-session-id"]).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("createClientHeaderBuilder", () => {
  it("preserves a session ID at the 64-character limit", () => {
    const sessionId = "x".repeat(64);
    const build = createClientHeaderBuilder({
      clientName: "githits-cli/mcp",
      env: { GITHITS_SESSION_ID: sessionId },
    });
    expect(build()["x-githits-session-id"]).toBe(sessionId);
  });

  it.each(["x".repeat(65), "invalid/value", "", "value\n"])(
    "rejects invalid session configuration when building headers (%j)",
    (sessionId) => {
      const build = createClientHeaderBuilder({
        clientName: "githits-cli/mcp",
        env: { GITHITS_SESSION_ID: sessionId },
      });
      expect(build).toThrow(SessionIdConfigError);
      expect(() =>
        buildClientHeaders({ GITHITS_SESSION_ID: sessionId }, 42),
      ).toThrow(SessionIdConfigError);
    },
  );

  it("preserves an explicit override across parent processes", () => {
    const raw = "User_project_run-42_agent-a";
    const env = {
      GITHITS_SESSION_ID: raw,
      TERM_SESSION_ID: "terminal-session",
    };
    const build = createClientHeaderBuilder({
      clientName: "githits-cli/mcp",
      env,
      ppid: 42,
    });
    const headers = build();
    expect(headers["x-githits-session-id"]).toBe(raw);
    expect(headers["x-githits-session-id"]).toBe(
      buildClientHeaders({ GITHITS_SESSION_ID: raw }, 999)[
        "x-githits-session-id"
      ],
    );
  });

  it("builds isolated headers from explicit runtime metadata", () => {
    const build = createClientHeaderBuilder({
      clientName: "githits-cli/mcp",
      clientVersion: "9.8.7",
      agentProvider: () => ({ name: "cursor", version: "1.0.0" }),
      env: {},
      ppid: 42,
    });

    const headers = build();

    expect(headers["x-githits-client-name"]).toBe("githits-cli/mcp");
    expect(headers["x-githits-client-version"]).toBe("9.8.7");
    expect(headers["x-githits-agent"]).toBe("cursor/1.0.0");
    expect(headers["x-githits-session-id"]).toMatch(/^[0-9a-f]{16}$/);
  });

  it("does not share legacy module-level client mode", () => {
    setClientMode("mcp");
    const build = createClientHeaderBuilder({
      clientName: "remote-mcp",
      clientVersion: "1.0.0",
      env: {},
      ppid: 42,
    });

    expect(build()["x-githits-client-name"]).toBe("remote-mcp");
  });
});

// ---------------------------------------------------------------------------
// setMcpClientVersionProvider — MCP clientInfo lazy reader
// ---------------------------------------------------------------------------

describe("setMcpClientVersionProvider", () => {
  it("uses the provider's return value for x-githits-agent", () => {
    setMcpClientVersionProvider(() => ({
      name: "cursor",
      version: "0.42.0",
    }));
    const headers = buildClientHeaders({});
    expect(headers["x-githits-agent"]).toBe("cursor/0.42.0");
  });

  it("runs the provider on every buildClientHeaders call (no caching)", () => {
    let current: { name: string; version?: string } | undefined = {
      name: "first",
    };
    setMcpClientVersionProvider(() => current);

    expect(buildClientHeaders({})["x-githits-agent"]).toBe("first");

    // Simulate MCP clientInfo arriving later (post-handshake).
    current = { name: "claude-code", version: "1.0.0" };
    expect(buildClientHeaders({})["x-githits-agent"]).toBe("claude-code/1.0.0");
  });

  it("falls back to env detection when the provider returns undefined", () => {
    setMcpClientVersionProvider(() => undefined);
    const headers = buildClientHeaders({ OPENCODE: "1" });
    expect(headers["x-githits-agent"]).toBe("opencode");
  });

  it("falls back to env detection when provider returns a blank name", () => {
    setMcpClientVersionProvider(() => ({ name: "   " }));
    const headers = buildClientHeaders({ CURSOR_TRACE_ID: "abc" });
    expect(headers["x-githits-agent"]).toBe("cursor");
  });

  it("falls back to env detection when the provider throws", () => {
    setMcpClientVersionProvider(() => {
      throw new Error("sdk not ready");
    });
    const headers = buildClientHeaders({ CLAUDECODE: "1" });
    expect(headers["x-githits-agent"]).toBe("claude-code");
  });

  it("is overridden by setAgentInfo (explicit override wins)", () => {
    setMcpClientVersionProvider(() => ({ name: "cursor" }));
    setAgentInfo({ name: "override", version: "1.0" });
    const headers = buildClientHeaders({});
    expect(headers["x-githits-agent"]).toBe("override/1.0");
  });
});

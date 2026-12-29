import { describe, expect, it, mock } from "bun:test";
import { execFileSync } from "node:child_process";
import { createMockFileSystemService } from "../../services/test-helpers.js";
import {
  agentDefinitions,
  type CliSetup,
  type CompositeSetup,
  type ConfigFileSetup,
} from "./agent-definitions.js";
import {
  CHANGE_VERB_WIDTH,
  type ChangeRow,
  changeRowColumnWidths,
  describeConfigAsUnchanged,
  formatCliCommand,
  formatConfigPath,
  formatPiExecutable,
  renderChangeRows,
  restoreHomePrefix,
  wrapInitProse,
} from "./setup-format.js";

function fsWith(home: string, cwd: string) {
  return createMockFileSystemService({
    getHomeDir: mock(() => home),
    getCwd: mock(() => cwd),
  });
}

describe("restoreHomePrefix", () => {
  const linked = (home: string, resolved: string, cwd: string) =>
    createMockFileSystemService({
      getHomeDir: mock(() => home),
      getCwd: mock(() => cwd),
      realpath: mock(async (path: string) => (path === home ? resolved : path)),
    });

  it("puts a resolved path back under a linked home folder", async () => {
    const fs = linked("/home/user", "/data/user", "/work");
    expect(await restoreHomePrefix("/data/user/.claude/CLAUDE.md", fs)).toBe(
      "/home/user/.claude/CLAUDE.md",
    );
    expect(await restoreHomePrefix("/data/user2/file", fs)).toBe(
      "/data/user2/file",
    );
  });

  it("handles Windows paths", async () => {
    const fs = linked("C:\\Users\\me", "D:\\Profiles\\me", "C:\\work");
    expect(await restoreHomePrefix("d:\\profiles\\me\\mcp.json", fs)).toBe(
      "C:\\Users\\me\\mcp.json",
    );
  });

  it("keeps a path in the project relative to the project", async () => {
    const fs = linked("/home/user", "/data/user", "/data/user/repo");
    expect(await restoreHomePrefix("/data/user/repo/.mcp.json", fs)).toBe(
      "/data/user/repo/.mcp.json",
    );
  });

  it("prefers the home folder to a current folder that contains it", async () => {
    const fs = linked("/home/user", "/data/user", "/data");
    const path = await restoreHomePrefix("/data/user/shared.json", fs);
    expect(formatConfigPath(path, fs)).toBe("~/shared.json");
  });

  it("keeps the path when the home folder cannot be resolved", async () => {
    const fs = createMockFileSystemService({
      getHomeDir: mock(() => "/home/user"),
      getCwd: mock(() => "/work"),
      realpath: mock(async () => {
        throw new Error("ENOENT");
      }),
    });
    expect(await restoreHomePrefix("/data/user/file", fs)).toBe(
      "/data/user/file",
    );
  });
});

describe("formatConfigPath", () => {
  it("collapses the home directory to ~", () => {
    const fs = fsWith("/home/user", "/elsewhere");
    expect(formatConfigPath("/home/user/.cursor/mcp.json", fs)).toBe(
      "~/.cursor/mcp.json",
    );
  });

  it("collapses the cwd to .", () => {
    const fs = fsWith("/home/user", "/work/repo");
    expect(formatConfigPath("/work/repo/.mcp.json", fs)).toBe("./.mcp.json");
  });

  it("prefers the longest matching prefix when cwd is under home", () => {
    const fs = fsWith("/home/user", "/home/user/repo");
    // Both home and cwd match; cwd is longer, so it wins.
    expect(formatConfigPath("/home/user/repo/.mcp.json", fs)).toBe(
      "./.mcp.json",
    );
  });

  it("returns the path unchanged when no prefix matches", () => {
    const fs = fsWith("/home/user", "/work/repo");
    expect(formatConfigPath("/etc/app/config.json", fs)).toBe(
      "/etc/app/config.json",
    );
  });

  it("does not treat a sibling directory as being under a prefix", () => {
    const fs = fsWith("/home/user", "/work/repo");
    // /home/user2 must not collapse against /home/user.
    expect(formatConfigPath("/home/user2/.cursor/mcp.json", fs)).toBe(
      "/home/user2/.cursor/mcp.json",
    );
  });

  it("collapses Windows-style paths", () => {
    const fs = fsWith("C:\\Users\\me", "C:\\Users\\me\\repo");
    expect(
      formatConfigPath("C:\\Users\\me\\AppData\\Roaming\\Code\\mcp.json", fs),
    ).toBe("~\\AppData\\Roaming\\Code\\mcp.json");
    expect(formatConfigPath("C:\\Users\\me\\repo\\.mcp.json", fs)).toBe(
      ".\\.mcp.json",
    );
  });

  it("matches Windows paths case-insensitively while preserving casing", () => {
    const fs = fsWith("C:\\Users\\Me", "D:\\nope");
    // Drive/dir casing differs from the prefix but should still collapse, and
    // the original casing of the remainder is preserved.
    expect(
      formatConfigPath("c:\\users\\me\\AppData\\Roaming\\Code\\mcp.json", fs),
    ).toBe("~\\AppData\\Roaming\\Code\\mcp.json");
  });

  it("ignores empty home/cwd prefixes", () => {
    const fs = fsWith("", "");
    expect(formatConfigPath("/home/user/.cursor/mcp.json", fs)).toBe(
      "/home/user/.cursor/mcp.json",
    );
  });
});

describe("formatPiExecutable", () => {
  it("quotes a resolved POSIX path", () => {
    expect(formatPiExecutable("pi", "linux")).toBe("pi");
    expect(formatPiExecutable("/global & tools/pi", "linux")).toBe(
      "'/global & tools/pi'",
    );
  });
  it("invokes a Windows path with PowerShell quoting", () => {
    expect(formatPiExecutable("C:\\User's tools\\pi.cmd", "win32")).toBe(
      "& 'C:\\User''s tools\\pi.cmd'",
    );
  });
});

describe("formatCliCommand", () => {
  it.skipIf(process.platform === "win32")(
    "pastes the displayed Q command through /bin/sh with each launch argument intact",
    () => {
      const agent = agentDefinitions.find((item) => item.id === "amazon-q-cli");
      const setup = agent?.getSetupConfig(createMockFileSystemService());
      if (setup?.method !== "cli" || !setup.commands[0])
        throw new Error("Missing Q command");
      const cmd = setup.commands[0];
      const line = formatCliCommand(cmd);
      const result = execFileSync(
        "/bin/sh",
        ["-c", `q() { printf '%s\\0' "$@"; }; ${line}`],
        { env: { PATH: "" }, encoding: "utf8" },
      );
      expect(result.split("\0")).toEqual([...cmd.args, ""]);
    },
  );

  it("joins command and args", () => {
    expect(
      formatCliCommand({ command: "claude", args: ["plugin", "install", "x"] }),
    ).toBe("claude plugin install x");
  });

  it("returns the bare command when there are no args", () => {
    expect(formatCliCommand({ command: "claude", args: [] })).toBe("claude");
  });
});

describe("wrapInitProse", () => {
  it("wraps at word boundaries while preserving ordinary indentation", () => {
    const lines = wrapInitProse(
      "  GitHits configures your selected coding agents with the MCP server.",
      44,
    );

    expect(lines).toEqual([
      "  GitHits configures your selected coding",
      "  agents with the MCP server.",
    ]);
    expect(lines.every((line) => line.length <= 44)).toBe(true);
    expect(lines.join(" ")).not.toContain("codin g");
  });

  it("preserves bullet indentation with a hanging continuation", () => {
    expect(
      wrapInitProse(
        "  • Search package documentation and inspect implementation details.",
        42,
      ),
    ).toEqual([
      "  • Search package documentation and",
      "    inspect implementation details.",
    ]);
  });

  it("does not substitute whitespace in a copyable path", () => {
    const path = "`./My\u00a0Profiles/Codex Files/config.toml`";
    expect(wrapInitProse(`Check the disabled entry in ${path}`, 48)).toContain(
      path,
    );
  });

  it("keeps host names and inline commands copyable", () => {
    const lines = wrapInitProse(
      "    Remote MCP at https://mcp.githits.com for Codex CLI. Sign in later with `npx -y githits@latest login`.",
      48,
      ["Codex CLI"],
    );
    expect(lines).toEqual([
      "    Remote MCP at https://mcp.githits.com for",
      "    Codex CLI. Sign in later with",
      "    `npx -y githits@latest login`.",
    ]);
  });

  it("uses the fallback width when columns are absent", () => {
    const text = `  ${"word ".repeat(20)}`.trimEnd();
    const lines = wrapInitProse(text);

    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((line) => line.length <= 80)).toBe(true);
  });

  it("uses the conservative minimum for narrow terminals", () => {
    const lines = wrapInitProse(`  ${"word ".repeat(12)}`, 10);

    expect(lines.every((line) => line.length <= 40)).toBe(true);
    expect(lines[0]).toBe("  word word word word word word word");
  });
});

describe("describeConfigAsUnchanged", () => {
  it("maps a config-file setup to one unchanged path change", () => {
    const config: ConfigFileSetup = {
      method: "config-file",
      configPath: "/home/user/.cursor/mcp.json",
      serversKey: "mcpServers",
      serverName: "GitHits",
      serverConfig: {},
    };
    expect(describeConfigAsUnchanged(config)).toEqual([
      {
        kind: "config-file",
        path: "/home/user/.cursor/mcp.json",
        change: "unchanged",
      },
    ]);
  });

  it("maps a CLI setup to one unchanged change per command", () => {
    const config: CliSetup = {
      method: "cli",
      commands: [
        { command: "claude", args: ["plugin", "marketplace", "add", "x"] },
        { command: "claude", args: ["plugin", "install", "y"] },
      ],
    };
    expect(describeConfigAsUnchanged(config)).toEqual([
      {
        kind: "command",
        command: "claude plugin marketplace add x",
        change: "unchanged",
      },
      {
        kind: "command",
        command: "claude plugin install y",
        change: "unchanged",
      },
    ]);
  });

  it("recurses into composite steps", () => {
    const config: CompositeSetup = {
      method: "composite",
      steps: [
        {
          method: "cli",
          commands: [{ command: "pi", args: ["install", "x"] }],
        },
        {
          method: "config-file",
          configPath: "/home/user/.pi/agent/mcp.json",
          serversKey: "mcpServers",
          serverName: "GitHits",
          serverConfig: {},
        },
      ],
    };
    expect(describeConfigAsUnchanged(config)).toEqual([
      { kind: "command", command: "pi install x", change: "unchanged" },
      {
        kind: "config-file",
        path: "/home/user/.pi/agent/mcp.json",
        change: "unchanged",
      },
    ]);
  });
});

describe("renderChangeRows", () => {
  const rows: ChangeRow[] = [
    {
      tone: "ok",
      label: "Claude Code",
      verb: "ran",
      detail: "claude plugin install x",
    },
    {
      tone: "ok",
      label: "VS Code",
      verb: "updated",
      detail: "~/.config/Code/User/mcp.json",
    },
    { tone: "error", label: "Cline", verb: "failed", detail: "boom" },
  ];

  it("aligns the detail column across rows of differing label/verb lengths", () => {
    const widths = changeRowColumnWidths(rows);
    const lines = renderChangeRows(rows, {
      useColors: false,
      labelWidth: widths.labelWidth,
      verbWidth: widths.verbWidth,
    });
    // The label column width equals the longest label ("Claude Code" = 11).
    expect(widths.labelWidth).toBe("Claude Code".length);
    // Each row's detail begins at the exact same column despite different
    // label and verb lengths.
    const detailOffsets = rows.map((row, i) => lines[i]!.indexOf(row.detail));
    expect(detailOffsets.every((offset) => offset > 0)).toBe(true);
    expect(new Set(detailOffsets).size).toBe(1);
    // Glyphs reflect tone.
    expect(lines[0]).toContain("✓");
    expect(lines[2]).toContain("✗");
  });

  it("aligns continuation rows to the detail column", () => {
    const continuationRows: ChangeRow[] = [
      rows[0]!,
      {
        tone: "ok",
        label: "",
        verb: "",
        detail: "claude plugin install y",
      },
    ];
    const widths = changeRowColumnWidths(rows);
    const lines = renderChangeRows(continuationRows, {
      useColors: false,
      labelWidth: widths.labelWidth,
      verbWidth: widths.verbWidth,
    });

    expect(lines[1]!.trim()).toBe("claude plugin install y");
    expect(lines[1]!.indexOf("claude plugin install y")).toBe(
      lines[0]!.indexOf("claude plugin install x"),
    );
  });

  for (const commands of [
    ["short", "a long command that needs its own line"],
    ["a long command that needs its own line", "short"],
  ]) {
    it(`keeps command indentation when the first command is ${commands[0]}`, () => {
      const lines = renderChangeRows(
        [
          {
            tone: "ok",
            label: "Claude Code",
            verb: "ran",
            detail: commands[0]!,
          },
          { tone: "ok", label: "", verb: "", detail: commands[1]! },
        ],
        { useColors: false, labelWidth: 11, verbWidth: 9, columns: 48 },
      );
      expect(lines.slice(1)).toEqual(commands.map((cmd) => `      ${cmd}`));
    });
  }

  it("produces equal visible column widths regardless of color", () => {
    const opts = { labelWidth: 11, verbWidth: CHANGE_VERB_WIDTH };
    const plain = renderChangeRows(rows, { ...opts, useColors: false });
    const colored = renderChangeRows(rows, { ...opts, useColors: true });
    // Colored output contains ANSI escapes...
    expect(colored.join("")).toContain("\x1b[");
    // ...but stripping them yields identical text to the plain render.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI.
    const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
    expect(colored.map(strip)).toEqual(plain);
  });
});

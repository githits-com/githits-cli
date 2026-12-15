import { describe, expect, it, mock } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createMockFileSystemService } from "../../services/test-helpers.js";
import type { ConfigFileSetup } from "./agent-definitions.js";
import {
  executeConfigFileSetup,
  executeConfigFileUninstall,
  getConfigUninstallCheckStatus,
} from "./setup-handlers.js";

const sentinel = "SENTINEL_PRIVATE_VALUE";
const invalid = [
  ["json", sentinel, "is not valid JSON or JSONC (line 1, column 1)"],
  [
    "json",
    `// settings\r\n{"x": ${sentinel}}`,
    "is not valid JSON or JSONC (line 2, column 7)",
  ],
  [
    "toml",
    `other=1\nvalue = ${sentinel}`,
    "is not valid TOML (line 2, column 9)",
  ],
  [
    "yaml",
    `value: [bad\nother: ${sentinel}`,
    "is not valid YAML (line 2, column 1)",
  ],
] as const;

describe("configuration diagnostics", () => {
  for (const [format, source, detail] of invalid) {
    it(`reports only safe locations for ${detail}`, async () => {
      const config: ConfigFileSetup = {
        method: "config-file",
        configPath: "/example/config",
        format,
        serversKey: "mcpServers",
        serverName: "githits",
        serverConfig: { url: "https://example.test" },
      };
      const fs = createMockFileSystemService({
        readFile: mock(async () => source),
      });
      for (const check of [
        getConfigUninstallCheckStatus,
        executeConfigFileSetup,
        executeConfigFileUninstall,
      ]) {
        expect(await check(config, fs)).toMatchObject({
          status: "failed",
          message: `\`/example/config\` ${detail}. It was left unchanged. Fix the file, then run ${check === executeConfigFileSetup ? "setup" : "uninstall"} again.`,
        });
      }
      expect(fs.atomicWriteFile).not.toHaveBeenCalled();
    });
  }

  it("omits unresolved alias names when YAML gives no position", async () => {
    const result = await getConfigUninstallCheckStatus(
      {
        method: "config-file",
        configPath: "/example/config",
        format: "yaml",
        serversKey: "mcp_servers",
        serverName: "githits",
        serverConfig: {},
      },
      createMockFileSystemService({
        readFile: mock(async () => `key: *${sentinel}`),
      }),
    );
    expect(result).toMatchObject({
      status: "failed",
      message:
        "`/example/config` is not valid YAML. It was left unchanged. Fix the file, then run uninstall again.",
    });
  });

  it("keeps config values out of CLI output, including YAML warnings", () => {
    const root = mkdtempSync(join(tmpdir(), "config-errors-"));
    const home = join(root, "home"),
      project = join(root, "project"),
      bin = join(root, "bin");
    function write(path: string, source: string): void {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, source, { mode: 0o755 });
    }
    const windows = process.platform === "win32";
    const path =
      windows && process.env.SystemRoot
        ? [bin, join(process.env.SystemRoot, "System32")].join(delimiter)
        : bin;
    function run(args: string[], code: number): string {
      const result = spawnSync(
        process.execPath,
        [fileURLToPath(new URL("../../cli.ts", import.meta.url)), ...args],
        {
          cwd: project,
          encoding: "utf8",
          env: {
            HOME: home,
            USERPROFILE: home,
            APPDATA: join(home, ".config"),
            XDG_CONFIG_HOME: join(home, ".config"),
            PATH: path,
            ...(windows
              ? { SystemRoot: process.env.SystemRoot, PATHEXT: ".EXE;.CMD" }
              : {}),
            NO_COLOR: "1",
          },
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.stdout + result.stderr).not.toContain(sentinel);
      expect(result.status).toBe(code);
      if (args.includes("--json"))
        expect(JSON.parse(result.stdout)).toHaveProperty("mode");
      return result.stdout + result.stderr;
    }
    try {
      mkdirSync(join(project, ".git"), { recursive: true });
      write(
        join(bin, windows ? "codex.cmd" : "codex"),
        windows
          ? '@echo off\r\nif "%~1"=="--version" exit /b 0\r\nexit /b 1\r\n'
          : '#!/bin/sh\n[ "$1" = "--version" ]\n',
      );
      if (!windows) symlinkSync("/usr/bin/which", join(bin, "which"));
      const yaml = join(home, ".hermes/config.yaml");
      write(yaml, invalid[3][1]);
      for (const scope of [home, project]) {
        const flags = scope === home ? [] : ["--project"];
        const files = [
          [".cursor/mcp.json", invalid[0][1]],
          [
            scope === project
              ? ".vscode/mcp.json"
              : join(
                  process.platform === "darwin"
                    ? "Library/Application Support"
                    : ".config",
                  "Code/User/mcp.json",
                ),
            invalid[1][1],
          ],
          [".codex/config.toml", invalid[2][1]],
        ] as const;
        for (const [name, source] of files) write(join(scope, name), source);
        for (const mode of [[], ["--json"]]) {
          const common = ["--remote", "--no-guidance", ...flags, ...mode];
          expect(run(["init", "--detect-agents", ...common], 0)).toContain(
            "Cursor",
          );
          expect(
            run(
              [
                "init",
                "--install-agents",
                scope === home
                  ? "cursor,vscode,hermes-agent,codex-cli"
                  : "cursor,vscode,codex-cli",
                "--skip-login",
                ...common,
              ],
              1,
            ),
          ).toContain("Cursor");
        }
        const output = run(
          ["uninstall", "--yes", "--keep-guidance", ...flags],
          1,
        );
        for (const row of output
          .split("\n")
          .filter((line) => line.includes("is not valid"))) {
          expect(row.match(/mcp\.json|config\.(?:toml|yaml)/g)).toHaveLength(1);
        }
        expect(output).toContain(invalid[0][2]);
        expect(output).toContain(
          scope === home ? invalid[3][2] : invalid[2][2],
        );
        expect(output).toContain(invalid[1][2]);
        for (const [name, source] of files)
          expect(readFileSync(join(scope, name), "utf8")).toBe(source);
      }
      expect(readFileSync(yaml, "utf8")).toBe(invalid[3][1]);
      write(yaml, `key: !${sentinel} value\n? [${sentinel}, other]\n: value\n`);
      expect(
        run(
          [
            "init",
            "--install-agents",
            "hermes-agent",
            "--remote",
            "--no-guidance",
            "--skip-login",
            "--json",
          ],
          0,
        ),
      ).toContain("Hermes");
      expect(readFileSync(yaml, "utf8")).toContain("githits");
      const settings = join(home, ".config/githits/config.toml");
      write(settings, invalid[2][1]);
      expect(run(["auth", "status"], 1).replace(/\s+/g, " ")).toContain(
        invalid[2][2],
      );
      write(settings, `[auth]\nstorage="${sentinel}"`);
      expect(run(["auth", "status"], 1)).toContain("`auth.storage` in");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
});

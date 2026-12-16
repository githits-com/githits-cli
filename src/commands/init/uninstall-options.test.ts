import { expect, it, spyOn } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { ExecServiceImpl } from "../../services/exec-service.js";
import { FileSystemServiceImpl } from "../../services/filesystem-service.js";
import { registerInitCommand } from "./init.js";

const cli = fileURLToPath(new URL("../../cli.ts", import.meta.url));

function expectRejection(flag: string, args: string[], err: string): void {
  const project = args.includes("--project");
  const message =
    `${flag} only applies to setup. No changes made.\n` +
    (project
      ? "To remove GitHits from this project's MCP files, run:\n  npx -y githits@latest uninstall --project --keep-guidance"
      : "To choose which tools to remove GitHits from, run in a terminal:\n  npx -y githits@latest uninstall");
  if (args.includes("--json"))
    expect(JSON.parse(err)).toEqual({
      error: message,
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
  else expect(err.trimEnd()).toBe(message);
}

function unexpectedDiscovery(): never {
  throw new Error(
    "Uninstall reached tool discovery before rejecting setup options",
  );
}

for (const flag of [
  "--install-agents cursor",
  "--detect-agents",
  "--remote",
  "--local",
  "--no-guidance",
  "--guidance",
  "--json",
  "--skip-login",
  "--no-browser",
  "--port 4321",
]) {
  const option = flag.split(" ");
  for (const args of [
    [...option, "uninstall", "--yes"],
    ["uninstall", ...option, "--yes"],
    ["--project", "--yes", "uninstall", ...option, "--keep-guidance", "--json"],
  ]) {
    it(`rejects init ${args.join(" ")} before touching any tool`, async () => {
      const program = new Command().exitOverride();
      registerInitCommand(program);
      // Bun ignores assignments of undefined to exitCode.
      const previous = process.exitCode ?? 0;
      const columns = Object.getOwnPropertyDescriptor(
        process.stderr,
        "columns",
      );
      const stdout = spyOn(console, "log").mockImplementation(() => {});
      const stderr = spyOn(console, "error").mockImplementation(() => {});
      // A regression must never scan the developer's tools or project.
      const home = spyOn(
        FileSystemServiceImpl.prototype,
        "getHomeDir",
      ).mockImplementation(unexpectedDiscovery);
      const cwd = spyOn(
        FileSystemServiceImpl.prototype,
        "getCwd",
      ).mockImplementation(unexpectedDiscovery);
      const exec = spyOn(ExecServiceImpl.prototype, "exec").mockImplementation(
        unexpectedDiscovery,
      );
      try {
        // Match the redirected CLI regardless of the developer's terminal width.
        Object.defineProperty(process.stderr, "columns", {
          configurable: true,
          value: undefined,
        });
        process.exitCode = 0;
        await program.parseAsync(["init", ...args], { from: "user" });
        expect(process.exitCode).toBe(1);
        expect(stdout).not.toHaveBeenCalled();
        expect(home).not.toHaveBeenCalled();
        expect(cwd).not.toHaveBeenCalled();
        expect(exec).not.toHaveBeenCalled();
        expect(stderr).toHaveBeenCalledTimes(1);
        expectRejection(option[0]!, args, String(stderr.mock.calls[0]?.[0]));
      } finally {
        process.exitCode = previous;
        if (columns) Object.defineProperty(process.stderr, "columns", columns);
        else Reflect.deleteProperty(process.stderr, "columns");
        stdout.mockRestore();
        stderr.mockRestore();
        home.mockRestore();
        cwd.mockRestore();
        exec.mockRestore();
      }
    });
  }
}

// Keep both real entry-point formats and verify the config bytes in both scopes.
// Windows CI has exceeded five seconds for a single cold CLI start.
for (const args of [
  ["--install-agents", "cursor", "uninstall", "--yes"],
  [
    "--project",
    "--yes",
    "uninstall",
    "--install-agents",
    "cursor",
    "--keep-guidance",
    "--json",
  ],
]) {
  it(`CLI rejects init ${args.join(" ")} without writing config`, async () => {
    const root = await mkdtemp(join(tmpdir(), "uninstall-options-"));
    const home = join(root, "home");
    const cwd = join(root, "project");
    const config = '{"mcpServers":{"GitHits":{"command":"npx"}}}\n';
    const files = [
      join(home, ".cursor/mcp.json"),
      join(home, ".kiro/settings/mcp.json"),
      join(cwd, ".mcp.json"),
    ];
    try {
      for (const file of files) {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, config);
      }
      const child = Bun.spawn([process.execPath, cli, "init", ...args], {
        cwd,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        env: {
          HOME: home,
          USERPROFILE: home,
          APPDATA: home,
          LOCALAPPDATA: home,
          XDG_CONFIG_HOME: home,
          PATH: root,
          ...(process.platform === "win32"
            ? { SystemRoot: process.env.SystemRoot }
            : {}),
          NO_COLOR: "1",
          npm_lifecycle_event: "npx",
          GITHITS_AUTH_STORAGE: "file",
        },
      });
      const [code, out, err] = await Promise.all([
        child.exited,
        child.stdout.text(),
        child.stderr.text(),
      ]);
      for (const file of files)
        expect(await readFile(file, "utf8")).toBe(config);
      expect(code).toBe(1);
      expect(out).toBe("");
      expectRejection("--install-agents", args, err);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);
}

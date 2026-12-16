import { expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../cli.ts", import.meta.url));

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
  it(`rejects ${flag} on either side of uninstall before touching any tool`, async () => {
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
      const option = flag.split(" ");
      for (const args of [
        [...option, "uninstall", "--yes"],
        ["uninstall", ...option, "--yes"],
        [
          "--project",
          "--yes",
          "uninstall",
          ...option,
          "--keep-guidance",
          "--json",
        ],
      ]) {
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
        const project = args.includes("--project");
        const message =
          `${option[0]} only applies to setup. No changes made.\n` +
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
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

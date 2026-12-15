import { expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInstall } from "./launch.ts";
import { startRegistry } from "./registry.ts";

it.skipIf(process.platform === "win32")(
  "prepares the global library directory before a fresh npx lookup",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "fresh-npx-"));
    try {
      const install = await createInstall(root, "http://127.0.0.1:1", "npx");
      expect(
        (await stat(join(install.cwd, "prefix", "lib"))).isDirectory(),
      ).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "changes latest in place in isolated global and npx installs",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "local-install-"));
    try {
      const packages = join(root, "packs");
      const source = join(root, "package");
      await mkdir(packages);
      await mkdir(source);
      await writeFile(
        join(source, "cli.js"),
        '#!/usr/bin/env node\nconsole.log(require("./package.json").version);',
        { mode: 0o755 },
      );
      for (const version of ["1.0.0", "1.0.1", "1.0.2"]) {
        await writeFile(
          join(source, "package.json"),
          JSON.stringify({
            name: "githits",
            version,
            bin: { githits: "cli.js" },
          }),
        );
        execFileSync(
          "tar",
          ["-czf", join(packages, `${version}.tgz`), "package"],
          { cwd: root },
        );
      }
      const registry = await startRegistry(packages);
      try {
        const npx = await createInstall(
          join(root, "npx"),
          registry.origin,
          "npx",
        );
        const global = await createInstall(
          join(root, "global"),
          registry.origin,
          "global",
        );
        for (const version of ["1.0.0", "1.0.1", "1.0.2"]) {
          registry.setLatest(version);
          await global.install();
          for (const target of [global, npx]) {
            const result = await target.run(["--version"]);
            expect(result.stdout.trim()).toBe(version);
            expect(result.code).toBe(0);
          }
        }
      } finally {
        registry.stop();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30000,
);

it.skipIf(process.platform === "win32")(
  "keeps npm cache paths physical under an aliased temp directory",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "alias-"));
    try {
      await symlink(root, join(root, "alias"));
      const install = await createInstall(
        join(root, "alias", "work"),
        "http://127.0.0.1",
        "npx",
      );
      expect(install.env.npm_config_cache).toBe(
        join(await realpath(root), "work", "cache"),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("rejects ambient npm configuration before running a session probe", async () => {
  const probe = Bun.spawn(
    [
      process.execPath,
      "scripts/cli-smoke-session.ts",
      "--cli-bin",
      process.execPath,
      "--npm",
    ],
    {
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        npm_config_registry: "https://example.invalid",
      },
      stderr: "pipe",
      stdout: "ignore",
    },
  );
  const stderr = await new Response(probe.stderr).text();
  expect(await probe.exited).not.toBe(0);
  expect(stderr).toContain(
    "The npm rehearsal requires a loopback registry and proxy",
  );
});

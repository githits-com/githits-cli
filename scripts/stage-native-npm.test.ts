import { expect, it } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { targets } from "../src/cli/native-targets.mjs";
import { stageLauncher } from "./stage-native-npm.ts";

it.each(
  Array.from({ length: process.platform === "win32" ? 16 : 1 }, (_, i) => i),
)(
  "launches the matching optional package locally with unchanged streams, argv, caller and exit %i",
  async (i) => {
    const trace =
      process.platform === "win32"
        ? (await import("./stage-lock-probe.ts")).trace
        : undefined;
    let exe = "",
      pid = 0,
      ppid = 0;
    const root = await mkdtemp(join(tmpdir(), "native cli "));
    try {
      const manifest = await stageLauncher(root);
      const target = targets.find(
        (t) => t.os === process.platform && t.cpu === process.arch,
      );
      expect(manifest.optionalDependencies).toEqual(
        Object.fromEntries(targets.map((t) => [t.name, manifest.version])),
      );
      expect(manifest).not.toHaveProperty("dependencies");
      const entry = join(root, manifest.bin.githits);
      const cwd = tmpdir();
      const node = execFileSync("node", ["-p", "process.execPath"], {
        encoding: "utf8",
      }).trim();
      const launch = (...args: string[]) =>
        spawnSync(node, args, {
          input: "from stdin",
          encoding: "utf8",
          cwd,
          env: {
            ...process.env,
            GITHITS_LAUNCHER_PIDS: "old",
            npm_lifecycle_event: "npx",
          },
        });
      const unsupported = launch(
        "--import",
        "data:text/javascript,Object.defineProperties(process,{platform:{value:'darwin'},arch:{value:'x64'}})",
        entry,
      );
      expect(unsupported.status).toBe(1);
      expect(unsupported.stderr).toContain("Unsupported platform darwin-x64");
      expect(unsupported.stderr.replace(/\s+/g, " ")).toContain(
        "last TypeScript CLI release",
      );
      expect(manifest.optionalDependencies).not.toHaveProperty(
        "@githits/cli-darwin-x64",
      );
      expect(unsupported.stdout).toBe("");
      const missing = launch(entry);
      expect(missing.status).toBe(1);
      if (!target) {
        expect(missing.stderr).toContain(
          `Unsupported platform ${process.platform}-${process.arch}`,
        );
        return;
      }
      expect(missing.stderr).toContain(target.name);
      expect(missing.stderr).toContain("--include=optional");
      expect(
        launch(entry, "grep", "-F", "--", "--json", "npm:commander").stderr,
      ).toBe(missing.stderr);
      const json = launch(entry, "doctor", "--json");
      expect(JSON.parse(json.stderr)).toEqual({
        error: expect.stringContaining(target.name),
        code: "UNKNOWN",
        retryable: false,
      });
      expect(json.stdout).toBe("");
      const dir = join(root, "node_modules", target.name);
      await mkdir(join(dir, "bin"), { recursive: true });
      const install = (version: string) =>
        writeFile(
          join(dir, "package.json"),
          JSON.stringify({ name: target.name, version }),
        );
      await writeFile(join(dir, "package.json"), "{");
      expect(JSON.parse(launch(entry, "--json").stderr).error).toContain(
        target.name,
      );
      await install("0.0.0");
      const mismatch = launch(entry);
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain(manifest.version);
      expect(mismatch.stderr).toContain("0.0.0");
      await install(manifest.version);
      const noBin = launch(entry);
      expect(noBin.status).toBe(1);
      expect(noBin.stdout).toBe("");
      expect(noBin.stderr).toContain(`Cannot run ${target.name}`);
      const noBinJson = launch(entry, "--json");
      expect(noBinJson.status).toBe(1);
      expect(noBinJson.stdout).toBe("");
      expect(JSON.parse(noBinJson.stderr)).toEqual({
        error: expect.stringContaining(`Cannot run ${target.name}`),
        code: "UNKNOWN",
        retryable: false,
      });
      exe = join(dir, target.executable);
      await copyFile(node, exe);
      trace?.(`staged${i}`, root, exe, 0, 0);
      if (process.platform !== "win32") {
        execFileSync(
          "python3",
          [
            join(import.meta.dir, "native-npm/launcher_signals.py"),
            node,
            entry,
          ],
          { cwd: root, env: { HOME: root, PATH: process.env.PATH } },
        );
        const link = join(root, "consumer", "node_modules", ".bin", "githits");
        await mkdir(join(root, "consumer", "node_modules", ".bin"), {
          recursive: true,
        });
        await writeFile(
          join(root, "consumer/package.json"),
          '{"type":"commonjs"}',
        );
        await symlink(entry, link);
        expect(
          launch(
            "--preserve-symlinks-main",
            "--no-experimental-detect-module",
            link,
            "--version",
          ).status,
        ).toBe(0);
      }
      const args = ["space here", "雪", "$(echo no)", "*", ""];
      const child = launch(
        entry,
        "-e",
        `console.error("stderr");console.log(JSON.stringify([require("fs").readFileSync(0,"utf8"),process.argv.slice(1),process.env.npm_lifecycle_event,process.env.GITHITS_LAUNCHER_PIDS,process.ppid,process.cwd(),process.pid]));process.exitCode=23`,
        "--",
        ...args,
      );
      if (trace && child.status === 23) {
        pid = JSON.parse(child.stdout)[6];
        ppid = child.pid;
        trace(`returned${i}`, root, exe, pid, ppid);
      }
      expect(child.stderr.trim()).toBe("stderr");
      expect(child.status).toBe(23);
      const [input, argv, event, pids, parent, dirName] = JSON.parse(
        child.stdout,
      );
      expect([input, argv, event, pids, dirName]).toEqual([
        "from stdin",
        args,
        "npx",
        `${parent},${process.pid}`,
        execFileSync(node, ["-p", "process.cwd()"], {
          cwd,
          encoding: "utf8",
        }).trim(),
      ]);
    } finally {
      trace?.(`cleanup${i}`, root, exe, pid, ppid);
      await rm(root, { recursive: true, force: true }).catch((error) => {
        trace?.("error", root, exe, pid, ppid);
        throw error;
      });
    }
  },
  20000,
);

it.skipIf(process.platform === "win32")(
  "packs only the launcher and restricted platform payloads outside the workspace",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "native-pack-"));
    try {
      const input = join(root, "input");
      const out = join(root, "out");
      await mkdir(input);
      const { stageNativePackages } = await import("./stage-native-npm.ts");
      await expect(stageNativePackages(input, out)).rejects.toThrow();
      for (const target of targets) {
        const dir = join(input, target.triple);
        await mkdir(join(dir, "bin"), { recursive: true });
        await writeFile(join(dir, target.executable), target.triple);
      }
      const last = targets.at(-1)!;
      const path = join(input, last.triple, last.executable);
      await rm(path);
      await expect(stageNativePackages(input, out)).rejects.toThrow();
      expect(await readdir(out)).toEqual([]);
      await writeFile(path, last.triple);
      const alias = join(root, "output-alias");
      await symlink(out, alias);
      execFileSync(
        process.execPath,
        ["scripts/stage-native-npm.ts", input, alias],
        { env: { ...process.env, npm_config_json: "true" } },
      );
      const files = await readdir(out);
      expect(files.length).toBe(targets.length + 1);
      for (const file of files) {
        const archive = join(out, file);
        const data = JSON.parse(
          execFileSync("tar", ["-xOf", archive, "package/package.json"], {
            encoding: "utf8",
          }),
        );
        if (data.name === "githits") {
          expect(data.bin).toEqual({ githits: "dist/cli.js" });
          expect(data.scripts).toBeUndefined();
          expect(Object.keys(data.optionalDependencies).sort()).toEqual(
            targets.map((t) => t.name).sort(),
          );
          continue;
        }
        const target = targets.find((t) => t.name === data.name);
        if (!target) throw new Error("unexpected package");
        expect([data.os, data.cpu]).toEqual([[target.os], [target.cpu]]);
        expect(
          execFileSync("tar", ["-tf", archive], { encoding: "utf8" })
            .trim()
            .split("\n")
            .sort(),
        ).toEqual([
          "package/LICENSE",
          `package/${target.executable}`,
          "package/package.json",
        ]);
        expect(
          execFileSync(
            "tar",
            ["-xOf", archive, `package/${target.executable}`],
            { encoding: "utf8" },
          ),
        ).toBe(target.triple);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30000,
);

it("exposes the staged version to an isolated NodeNext consumer", async () => {
  const root = await mkdtemp(join(tmpdir(), "native-consumer-"));
  try {
    const manifest = await stageLauncher(join(root, "node_modules/githits"));
    const source = 'import { version } from "githits";';
    await writeFile(
      join(root, "consumer.mts"),
      `${source}\nconst installed: string = version;\n`,
    );
    const types = spawnSync(
      "node",
      [
        join(import.meta.dir, "../node_modules/typescript/bin/tsc"),
        "--strict",
        "--module",
        "NodeNext",
        "--noEmit",
        "consumer.mts",
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(types.stdout + types.stderr).toBe("");
    expect(types.status).toBe(0);
    expect(
      execFileSync(
        "node",
        ["--input-type=module", "-e", `${source} console.log(version)`],
        { cwd: root, encoding: "utf8" },
      ).trim(),
    ).toBe(manifest.version);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20000);

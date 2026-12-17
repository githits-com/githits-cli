import { expect, it } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastTypeScriptVersion, targets } from "../src/cli/native-targets.mjs";
import {
  checkNotices,
  isNotice,
  noticesFile,
  stdNotices,
} from "./native-npm/notices.ts";
import { withCleanup } from "./smoke-cleanup.ts";
import { stageLauncher } from "./stage-native-npm.ts";

it("launches the matching optional package locally with unchanged streams, argv, caller and exit", async () => {
  const root = await mkdtemp(join(tmpdir(), "native cli "));
  async function checkLauncher(): Promise<void> {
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
    const unsupported = (os: string, arch: string, ...args: string[]) =>
      launch(
        "--import",
        `data:text/javascript,Object.defineProperties(process,{platform:{value:'${os}'},arch:{value:'${arch}'}})`,
        entry,
        ...args,
      );
    for (const [os, arch, name] of [
      ["darwin", "x64", "Intel Macs"],
      ["win32", "ia32", "32-bit Windows"],
      ["freebsd", "x64", "FreeBSD"],
    ] as const) {
      const result = unsupported(os, arch, "mcp", "start");
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(`${name} (${os}-${arch})`);
      expect(result.stderr.split("\n")).toContain(
        `  npx -y githits@${lastTypeScriptVersion}`,
      );
      expect(result.stderr.replace(/\s+/g, " ")).toContain(
        `replace githits@latest with githits@${lastTypeScriptVersion}`,
      );
      expect(manifest.optionalDependencies).not.toHaveProperty(
        `@githits/cli-${os}-${arch}`,
      );
    }
    const jsonFailure = unsupported("darwin", "x64", "--json");
    expect(jsonFailure.stdout).toBe("");
    expect(JSON.parse(jsonFailure.stderr)).toEqual({
      error: expect.stringContaining(
        `  npx -y githits@${lastTypeScriptVersion}`,
      ),
      code: "UNKNOWN",
      retryable: false,
    });
    for (const os of ["freebsd", "openbsd"]) {
      const result = unsupported(os, "arm64");
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(`${os}-arm64`);
      expect(result.stderr).not.toContain("githits@");
    }
    const missing = launch(entry);
    expect(missing.status).toBe(1);
    if (!target) {
      expect(missing.stderr).toContain(`${process.platform}-${process.arch}`);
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
    await copyFile(node, join(dir, target.executable));
    if (process.platform !== "win32") {
      execFileSync(
        "python3",
        [join(import.meta.dir, "native-npm/launcher_signals.py"), node, entry],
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
    expect(child.stderr.trim()).toBe("stderr");
    expect(child.status).toBe(23);
    const [input, argv, event, pids, parent, dirName, pid] = JSON.parse(
      child.stdout,
    );
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrow(
      expect.objectContaining({ code: "ESRCH" }),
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
  }
  await withCleanup(checkLauncher, async () => {
    if (process.platform !== "win32")
      return rm(root, { recursive: true, force: true });
    // Windows reported EBUSY here. Separate traced launches left no child.
    // Bun 1.4.4 ignored recursive rm retries on a locked directory. Node
    // honored the same bounds and still failed when the lock persisted.
    execFileSync("node", [
      "--unhandled-rejections=strict",
      "-e",
      'require("node:fs/promises").rm(process.argv[1], {recursive: true, force: true, maxRetries: 3, retryDelay: 100})',
      root,
    ]);
  });
}, 20000);

it("includes inherited licenses named after their authors", () => {
  expect(isNotice(".licenses/ChenYuheng-MIT")).toBe(true);
  expect(isNotice("vendor/licenses/Ethiraric-Apache")).toBe(true);
  expect(isNotice("src/lib.rs")).toBe(false);
});

const cdla =
  "webpki-root-certs v1.0.12 (CDLA-Permissive-2.0) — LICENSE\n\n" +
  (await Bun.file(
    join(import.meta.dir, "native-npm/CDLA-Permissive-2.0.txt"),
  ).text());
const roots =
  cdla +
  "\n" +
  (await Bun.file(
    join(import.meta.dir, "native-npm/musl-1.2.5-COPYRIGHT.txt"),
  ).text());
it("requires the Linux root attribution, license text and musl copyright", () => {
  const linux = targets.find((t) => t.os === "linux")!;
  expect(() => checkNotices(linux, cdla)).toThrow("Missing musl copyright");
  expect(() => checkNotices(linux, "fixture".repeat(30000))).toThrow(
    new Error(`Missing webpki-root-certs attribution for ${linux.triple}`),
  );
  expect(() => checkNotices(linux, roots.split("\n")[0]!)).toThrow();
  expect(() => checkNotices(linux, roots.split("\n")[2]!)).toThrow();
  expect(() =>
    checkNotices(linux, roots.split("\n").slice(0, 3).join("\n")),
  ).toThrow();
  expect(() =>
    checkNotices(targets.find((t) => t.os === "win32")!, "  "),
  ).toThrow();
});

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
        await writeFile(
          join(dir, stdNotices),
          "<title>Copyright notices for The Rust Standard Library</title></html>",
        );
        await writeFile(join(dir, target.executable), target.triple);
        await writeFile(
          join(dir, noticesFile),
          target.os === "linux" ? roots : `${target.triple} notices`,
        );
      }
      const linux = targets.find((t) => t.os === "linux")!;
      const notice = join(input, linux.triple, noticesFile);
      await writeFile(notice, roots.split("\n").slice(0, 3).join("\n"));
      await expect(stageNativePackages(input, out)).rejects.toThrow(
        "Missing full CDLA",
      );
      expect(await readdir(root)).toEqual(["input"]);
      await writeFile(notice, roots);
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
          `package/${stdNotices}`,
          "package/LICENSE",
          `package/${noticesFile}`,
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
        expect(
          execFileSync("tar", ["-xOf", archive, `package/${noticesFile}`], {
            encoding: "utf8",
          }),
        ).toBe(target.os === "linux" ? roots : `${target.triple} notices`);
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

it("keeps the native migration instructions on the same TypeScript release as the launcher", async () => {
  for (const path of ["README.md", "docs/native-cli.md"]) {
    const text = await readFile(join(import.meta.dir, "..", path), "utf8");
    const pins = text.match(/\bgithits@\d+\.\d+\.\d+/g);
    expect([...new Set(pins)]).toEqual([`githits@${lastTypeScriptVersion}`]);
  }
});

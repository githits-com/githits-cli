import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import root from "../package.json";
import { targets } from "../src/cli/native-targets.mjs";

import { checkNotices, noticesFile, stdNotices } from "./native-npm/notices.ts";

const checkout = resolve(import.meta.dir, "..");
const { dependencies, devDependencies, scripts, workspaces, ...metadata } =
  root;
const launcher = {
  ...metadata,
  optionalDependencies: Object.fromEntries(
    targets.map((t) => [t.name, root.version]),
  ),
};

async function writeManifest(dir: string, manifest: object): Promise<void> {
  const json = JSON.stringify(manifest, null, 2);
  assert.doesNotMatch(
    json,
    /workspace:|@githits\/core-internal|@githits\/mcp\/internal/,
  );
  await writeFile(join(dir, "package.json"), `${json}\n`);
}

/** Stage the root bin separately from the published bunup build. */
export async function stageLauncher(dir: string): Promise<typeof launcher> {
  assert.deepEqual(root.bin, { githits: "dist/cli.js" });
  await mkdir(join(dir, "dist"), { recursive: true });
  await writeManifest(dir, launcher);
  for (const file of [...root.files, "README.md"]) {
    if (file === "dist") continue;
    const from = join(checkout, file);
    // npm omits symlinks, including the two aliases of AGENTS.md.
    if (!(await lstat(from)).isSymbolicLink())
      await cp(from, join(dir, file), { recursive: true });
  }
  await copyFile(
    join(checkout, "src/cli/native-launcher.mjs"),
    join(dir, root.bin.githits),
  );
  await chmod(join(dir, root.bin.githits), 0o755);
  await copyFile(
    join(checkout, "src/cli/native-targets.mjs"),
    join(dir, "dist/native-targets.mjs"),
  );
  // Emit from the public entry so staged types follow the same API as bunup.
  execFileSync(
    "node",
    [
      join(checkout, "node_modules/typescript/bin/tsc"),
      "--ignoreConfig",
      "--declaration",
      "--emitDeclarationOnly",
      "--module",
      "preserve",
      "--resolveJsonModule",
      "--skipLibCheck",
      "--rootDir",
      "src",
      "--outDir",
      resolve(dir, "dist"),
      "src/index.ts",
    ],
    { cwd: checkout },
  );
  const build = await Bun.build({
    entrypoints: [join(checkout, "src/index.ts")],
    target: "node",
    outdir: join(dir, "dist"),
  });
  assert(build.success, build.logs.join("\n"));
  return launcher;
}

type Target = (typeof targets)[number];
async function stagePlatform(
  dir: string,
  target: Target,
  input: string,
): Promise<void> {
  await mkdir(join(dir, "bin"), { recursive: true });
  await writeManifest(dir, {
    name: target.name,
    version: root.version,
    os: [target.os],
    cpu: [target.cpu],
    license: root.license,
    files: [target.executable, noticesFile, stdNotices],
  });
  await copyFile(join(checkout, "LICENSE"), join(dir, "LICENSE"));
  await copyFile(join(input, stdNotices), join(dir, stdNotices));
  await copyFile(join(input, noticesFile), join(dir, noticesFile));
  await copyFile(join(input, target.executable), join(dir, target.executable));
  await chmod(join(dir, target.executable), 0o755);
}

async function digest(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

async function packageFiles(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).slice(dir.length + 1))
    .sort();
}

async function pack(
  dir: string,
  out: string,
  executable: string,
  platform?: Target,
): Promise<void> {
  const files = await packageFiles(dir);
  const filename = execFileSync(
    "npm",
    [
      "pack",
      "--offline",
      "--ignore-scripts",
      "--silent",
      "--no-json",
      "--pack-destination",
      out,
    ],
    { cwd: dir, encoding: "utf8" },
  ).trim();
  const unpack = join(dir, "unpacked");
  await mkdir(unpack);
  execFileSync("tar", ["-xzf", join(out, filename), "-C", unpack]);
  const pkg = join(unpack, "package");
  assert.deepEqual(await packageFiles(pkg), files);
  if (platform)
    checkNotices(platform, await readFile(join(pkg, noticesFile), "utf8"));
  for (const file of files)
    assert.equal(
      await digest(join(pkg, file)),
      await digest(join(dir, file)),
      file,
    );
  assert((await stat(join(pkg, executable))).mode & 0o111, executable);
}

/** Run on the POSIX collection host with verified binaries under <triple>/bin/. */
export async function stageNativePackages(
  input: string,
  out: string,
): Promise<void> {
  assert.deepEqual(
    (await readdir(input)).sort(),
    targets.map((t) => t.triple).sort(),
  );
  for (const t of targets) {
    const library = await readFile(join(input, t.triple, stdNotices), "utf8");
    assert(
      library.includes(
        "<title>Copyright notices for The Rust Standard Library</title>",
      ) && library.trimEnd().endsWith("</html>"),
      `Missing Rust standard library notices for ${t.triple}`,
    );
    checkNotices(t, await readFile(join(input, t.triple, noticesFile), "utf8"));
  }
  const temp = await mkdtemp(join(tmpdir(), "githits-npm-"));
  try {
    await mkdir(out, { recursive: true });
    const destination = await realpath(out);
    assert.deepEqual(await readdir(destination), []);
    const archives = await mkdtemp(
      join(dirname(destination), ".native-archives-"),
    );
    try {
      for (const t of targets) {
        const dir = join(temp, t.triple);
        await stagePlatform(dir, t, join(input, t.triple));
        await pack(dir, archives, t.executable, t);
      }
      const dir = join(temp, "launcher");
      await stageLauncher(dir);
      await pack(dir, archives, root.bin.githits);
      await rename(archives, destination);
    } finally {
      await rm(archives, { recursive: true, force: true });
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [input, out] = Bun.argv.slice(2);
  assert(
    input && out,
    "Usage: bun scripts/stage-native-npm.ts <collected> <tarballs>",
  );
  await stageNativePackages(resolve(input), resolve(out));
}

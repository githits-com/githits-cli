import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import root from "../../package.json";
import { dependencies } from "./control.ts";
import {
  checkNotices,
  noticesFile,
  platformNotices,
  stdNotices,
  stdNoticesPath,
} from "./notices.ts";
import { prepare, versions } from "./versions.ts";

export interface Target {
  os: string;
  cpu: string;
  name: string;
  triple: string;
  executable: string;
  runner: string;
}
const release = versions(root.version);
export async function digest(path: string): Promise<string> {
  return createHash("sha256")
    .update(await Bun.file(path).bytes())
    .digest("hex");
}
export async function packageBinary(
  dir: string,
  target: Target,
  commit: string,
): Promise<void> {
  const path = join(dir, target.executable);
  assert.equal(
    execFileSync(path, ["--version"], { encoding: "utf8" }).trim(),
    `githits ${release.candidate}`,
  );
  const notices = await platformNotices(target.triple);
  checkNotices(target, notices);
  await copyFile(stdNoticesPath(), join(dir, stdNotices));
  await writeFile(join(dir, noticesFile), notices);
  const manifest = {
    stdNoticesSha256: await digest(join(dir, stdNotices)),
    noticesSha256: await digest(join(dir, noticesFile)),
    target: target.triple,
    commit,
    version: release.candidate,
    sha256: await digest(path),
  };
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
  execFileSync(
    "tar",
    [
      "-czf",
      `${target.triple}.tar.gz`,
      "manifest.json",
      target.executable,
      noticesFile,
      stdNotices,
    ],
    { cwd: dir },
  );
}

export async function collect(
  targets: Target[],
  commit: string,
  tree: string,
  archives: string,
  out: string,
): Promise<void> {
  const inputs = resolve(archives, "verified");
  assert.deepEqual(
    (await readdir(archives)).sort(),
    targets.map((t) => `${t.triple}.tar.gz`).sort(),
  );
  const builds = [];
  for (const target of targets) {
    const dir = join(inputs, target.triple);
    await mkdir(dir, { recursive: true });
    const file = `${target.triple}.tar.gz`;
    assert.deepEqual(
      execFileSync("tar", ["-tf", file], { cwd: archives, encoding: "utf8" })
        .trim()
        .split(/\r?\n/)
        .sort(),
      [target.executable, "manifest.json", noticesFile, stdNotices].sort(),
    );
    execFileSync("tar", ["-xzf", file, "-C", dir], { cwd: archives });
    const manifest = await Bun.file(join(dir, "manifest.json")).json();
    assert.deepEqual(manifest, {
      stdNoticesSha256: await digest(join(dir, stdNotices)),
      noticesSha256: await digest(join(dir, noticesFile)),
      target: target.triple,
      commit,
      version: release.candidate,
      sha256: await digest(join(dir, target.executable)),
    });
    builds.push(manifest);
  }
  await prepare(tree, release.candidate);
  execFileSync(process.execPath, ["scripts/stage-native-npm.ts", inputs, out], {
    cwd: tree,
    stdio: "inherit",
  });
  for (const version of [release.control, release.rollback]) {
    await prepare(tree, version);
    execFileSync(process.execPath, ["run", "build"], {
      cwd: tree,
      stdio: "inherit",
    });
    execFileSync(
      "npm",
      [
        "pack",
        "--offline",
        "--ignore-scripts",
        "--silent",
        "--pack-destination",
        out,
      ],
      { cwd: tree },
    );
  }
  await dependencies(out);
  const sizes = Object.fromEntries(
    (await readdir(out)).map((name) => [name, Bun.file(join(out, name)).size]),
  );
  await writeFile(
    join(out, "manifest.json"),
    JSON.stringify({ commit, release, builds, sizes }, null, 2),
  );
}

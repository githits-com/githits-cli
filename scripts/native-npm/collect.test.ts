import { expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import root from "../../package.json";
import { targets } from "../../src/cli/native-targets.mjs";
import { collect, digest } from "./collect.ts";
import { noticesFile, stdNotices } from "./notices.ts";
import { versions } from "./versions.ts";

it("rejects archives with a different commit, version, target or executable before staging", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rehearsal-build-"));
  const target = targets[0];
  if (!target) throw new Error("Missing target");
  try {
    await mkdir(join(dir, "bin"));
    const binary = join(dir, target.executable);
    await writeFile(binary, "fixture");
    await writeFile(join(dir, noticesFile), "fixture notices");
    await writeFile(join(dir, stdNotices), "fixture library notices");
    const manifest = {
      stdNoticesSha256: await digest(join(dir, stdNotices)),
      noticesSha256: await digest(join(dir, noticesFile)),
      commit: "expected",
      version: versions(root.version).candidate,
      sha256: await digest(binary),
      target: target.triple,
    };
    for (const [field, value] of Object.entries(manifest)) {
      const builds = join(dir, field);
      await mkdir(builds);
      await writeFile(
        join(dir, "manifest.json"),
        JSON.stringify({ ...manifest, [field]: "wrong" }),
      );
      execFileSync(
        "tar",
        [
          "-czf",
          `${field}/${target.triple}.tar.gz`,
          "manifest.json",
          noticesFile,
          stdNotices,
          target.executable,
        ],
        { cwd: dir },
      );
      await expect(
        collect(
          [target],
          "expected",
          join(dir, "unused"),
          builds,
          join(dir, "out"),
        ),
      ).rejects.toThrow(String(value));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

import { expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRegistry } from "./registry.ts";

it.skipIf(process.platform === "win32")(
  "serves local versions and integrity for scoped and unscoped packages with mutable latest",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "local-registry-"));
    try {
      const packages = join(root, "packs");
      await mkdir(packages);
      await mkdir(join(root, "package"));
      for (const [name, version] of [
        ["githits", "1.0.0"],
        ["githits", "1.0.1"],
        ["@githits/test", "1.0.1"],
      ] as const) {
        await writeFile(
          join(root, "package/package.json"),
          JSON.stringify({ name, version }),
        );
        execFileSync(
          "tar",
          [
            "-czf",
            join(packages, `${name.replace("/", "-") + version}.tgz`),
            "package",
          ],
          { cwd: root },
        );
      }
      const registry = await startRegistry(packages);
      try {
        for (const version of ["1.0.0", "1.0.1"]) {
          registry.setLatest(version);
          const data = (await fetch(`${registry.origin}/githits`).then((r) =>
            r.json(),
          )) as { "dist-tags": { latest: string } };
          expect(data["dist-tags"].latest).toBe(version);
        }
        const scoped = (await fetch(`${registry.origin}/@githits%2ftest`).then(
          (r) => r.json(),
        )) as {
          versions: {
            "1.0.1": { dist: { tarball: string; integrity: string } };
          };
        };
        const dist = scoped.versions["1.0.1"].dist;
        const response = await fetch(dist.tarball);
        expect(dist.integrity).toBe(
          `sha512-${createHash("sha512")
            .update(await response.bytes())
            .digest("base64")}`,
        );
        expect(registry.downloads).toEqual(["@githits/test@1.0.1"]);
        expect((await fetch(`${registry.origin}/unknown`)).status).toBe(404);
      } finally {
        registry.stop();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

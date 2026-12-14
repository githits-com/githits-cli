import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import semver from "semver";

interface Archive {
  manifest: { name: string; version: string };
  path: string;
  integrity: string;
}
interface Registry {
  origin: string;
  downloads: string[];
  setLatest(version: string): void;
  stop(): void;
}

/** Serve only the integrity-checked inputs. No forwarding to a public registry. */
export async function startRegistry(dir: string): Promise<Registry> {
  const packages = new Map<string, Map<string, Archive>>();
  const files = new Map<string, Archive>();
  const downloads: string[] = [];
  for (const file of await readdir(dir)) {
    if (!file.endsWith(".tgz")) continue;
    const path = join(dir, file);
    const entry = execFileSync("tar", ["-tf", file], {
      cwd: dir,
      encoding: "utf8",
    })
      .split(/\r?\n/)
      .find((key) => /^[^/]+\/package\.json$/.test(key));
    assert(entry, file);
    const manifest = JSON.parse(
      execFileSync("tar", ["-xOf", file, entry], {
        cwd: dir,
        encoding: "utf8",
      }),
    );
    const { name, version } = manifest;
    const versions = packages.get(name) ?? new Map<string, Archive>();
    assert(!versions.has(version), `Duplicate ${name}@${version}`);
    const integrity = `sha512-${createHash("sha512")
      .update(await Bun.file(path).bytes())
      .digest("base64")}`;
    const archive = { manifest, path, integrity };
    versions.set(version, archive);
    packages.set(name, versions);
    files.set(`/${name}/-/${name.split("/").at(-1)}-${version}.tgz`, archive);
  }
  let latest: string;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      const archive = files.get(path);
      if (archive) {
        downloads.push(`${archive.manifest.name}@${archive.manifest.version}`);
        return new Response(Bun.file(archive.path));
      }
      const name = path.slice(1);
      const versions = packages.get(name);
      if (!versions)
        return Response.json({ error: "Not in rehearsal" }, { status: 404 });
      const tag =
        name === "githits" ? latest : semver.rsort([...versions.keys()])[0];
      const entries = Array.from(
        versions,
        ([version, { manifest, integrity }]) => [
          version,
          {
            ...manifest,
            dist: {
              integrity,
              tarball: `${new URL(request.url).origin}/${name}/-/${name.split("/").at(-1)}-${version}.tgz`,
            },
          },
        ],
      );
      return Response.json(
        {
          name,
          "dist-tags": { latest: tag },
          versions: Object.fromEntries(entries),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    },
  });
  return {
    origin: server.url.origin,
    downloads,
    setLatest(version) {
      assert(packages.get("githits")?.has(version));
      latest = version;
    },
    stop() {
      void server.stop(true);
    },
  };
}

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { join } from "node:path";
import root from "../../package.json";

interface PackageMetadata {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalPeers?: string[];
}
interface Locked {
  packages: Record<string, [string, string, PackageMetadata, string]>;
}

/** Fetch public tarballs without npm user configuration. Only lock-verified bytes enter the fixture. */
export async function dependencies(dir: string): Promise<void> {
  const lock = Bun.JSONC.parse(
    await Bun.file(new URL("../../bun.lock", import.meta.url)).text(),
  ) as Locked;
  const seen = new Set<string>();
  async function visit(name: string, key: string): Promise<void> {
    if (seen.has(key)) return;
    seen.add(key);
    const entry = lock.packages[key];
    assert(entry, `Missing ${key} in bun.lock`);
    const [id, registry, metadata, hash] = entry;
    assert(
      id.startsWith(`${name}@`) &&
        registry === "" &&
        hash.startsWith("sha512-"),
      id,
    );
    const file = `${name.split("/").at(-1)}-${id.slice(name.length + 1)}.tgz`;
    const signal = AbortSignal.timeout(15_000);
    let bytes: Uint8Array;
    try {
      const response = await fetch(
        `https://registry.npmjs.org/${name}/-/${file}`,
        { redirect: "error", signal },
      );
      assert(response.ok, `${id}: ${response.status}`);
      bytes = await response.bytes();
    } catch (error) {
      throw new Error(`Could not download ${id}`, { cause: error });
    }
    assert.equal(
      `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      hash,
      id,
    );
    await Bun.write(join(dir, `${name.replace("/", "-")}-${file}`), bytes);
    for (const child of Object.keys({
      ...metadata.dependencies,
      ...metadata.optionalDependencies,
      ...metadata.peerDependencies,
    })) {
      if (!lock.packages[child] && metadata.optionalPeers?.includes(child))
        continue;
      const nested = `${key}/${child}`;
      await visit(child, lock.packages[nested] ? nested : child);
    }
  }
  await Promise.all(
    Object.keys(root.dependencies).map((name) => visit(name, name)),
  );
}

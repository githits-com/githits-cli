import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import semver from "semver";

export function versions(control: string): {
  control: string;
  candidate: string;
  rollback: string;
} {
  const candidate = semver.inc(control, "patch");
  assert(candidate && semver.gt(candidate, control));
  const rollback = semver.inc(candidate, "patch");
  assert(rollback);
  return { control, candidate, rollback };
}

/** Used only inside an exported disposable tree. */
export async function prepare(dir: string, version: string): Promise<void> {
  assert(
    !(await Bun.file(`${dir}/.git/HEAD`).exists()) &&
      !(await Bun.file(`${dir}/.git`).exists()),
    "Use an exported checkout",
  );
  for (const file of ["package.json", "server.json"]) {
    const path = `${dir}/${file}`;
    const manifest = await Bun.file(path).json();
    manifest.version = version;
    if (file === "server.json") {
      for (const pkg of manifest.packages)
        if (pkg.identifier === "githits") pkg.version = version;
    }
    await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  for (const task of ["plugins:generate", "plugins:check"])
    execFileSync(process.execPath, ["run", task], {
      cwd: dir,
      stdio: "inherit",
    });
  const metadata = JSON.parse(
    execFileSync("cargo", ["metadata", "--format-version", "1", "--locked"], {
      cwd: dir,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    }),
  );
  assert.deepEqual(
    metadata.packages
      .filter(
        (p: { name: string; source: string | null }) =>
          p.name === "githits" && p.source === null,
      )
      .map((p: { version: string }) => p.version),
    [version],
  );
}

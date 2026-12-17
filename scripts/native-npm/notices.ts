import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { copyFile, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

export const stdNotices = "COPYRIGHT-library.html";
function stdNoticesPath(): string {
  const sysroot = execFileSync("rustc", ["--print", "sysroot"], {
    cwd: join(import.meta.dir, "../.."),
    encoding: "utf8",
  }).trim();
  return join(sysroot, "share/doc/rust", stdNotices);
}

export const noticesFile = "THIRD-PARTY-NOTICES.txt";

interface Crate {
  name: string;
  version: string;
  license: string;
  manifest_path: string;
  source: string | null;
}

function cargo(args: string[]): string {
  return execFileSync("cargo", [...args, "--locked", "--offline"], {
    cwd: join(import.meta.dir, "../.."),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

// granit-parser puts its inherited licenses in .licenses/ under author names.
export function isNotice(path: string): boolean {
  return (
    /(^|\/)\.?licen[cs]es?\//i.test(path) ||
    /(^|\/)(licen[cs]e|copying|(?:third[._-]?party[._-]?)?notices?|copyright|unlicense)([._-]|$)/i.test(
      path,
    )
  );
}

// Rust 1.100.1 src/ci/docker/scripts/musl.sh pins the statically linked libc.
// https://www.musl-libc.org/releases/musl-1.2.5.tar.gz, musl-1.2.5/COPYRIGHT
const muslFile = "musl-1.2.5-COPYRIGHT.txt";
function terms(file: string): string {
  return readFileSync(join(import.meta.dir, file), "utf8")
    .replaceAll("\r\n", "\n")
    .trim();
}

/** Use the target's normal dependency graph, excluding tests and build tools. */
async function platformNotices(triple: string): Promise<string> {
  const { packages }: { packages: Crate[] } = JSON.parse(
    cargo(["metadata", "--filter-platform", triple, "--format-version", "1"]),
  );
  const byId = new Map(packages.map((p) => [`${p.name} v${p.version}`, p]));
  const tree = cargo([
    "tree",
    "-p",
    "githits",
    "--target",
    triple,
    "--edges",
    "normal",
    "--prefix",
    "none",
  ]);
  const ids = new Set(
    tree
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(" ", 2).join(" ")),
  );
  // Share identical texts while keeping every crate and bundled attribution.
  const texts = new Map<string, string[]>();
  for (const id of [...ids].sort()) {
    const pkg = byId.get(id);
    assert(pkg, id);
    if (!pkg.source) continue;
    const root = dirname(pkg.manifest_path);
    const files = (
      await readdir(root, { recursive: true, withFileTypes: true })
    )
      .filter((f) => f.isFile())
      .map((f) =>
        relative(root, join(f.parentPath, f.name)).split(sep).join("/"),
      )
      .filter(isNotice)
      .sort();
    // These two archives omit the workspace license. Both .cargo_vcs_info.json
    // files point at https://github.com/madsmtm/objc2/blob/7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md
    if (id === "objc2-core-foundation v0.3.2" || id === "objc2-io-kit v0.3.2") {
      const license = (
        await readFile(join(import.meta.dir, "objc2-LICENSE.md"), "utf8")
      ).trim();
      const owners = texts.get(license) ?? [];
      owners.push(`${id} (Apache-2.0) — upstream LICENSE.md`);
      texts.set(license, owners);
      continue;
    }
    assert(files.length, `Missing license for ${id}`);
    for (const file of files) {
      const text = (await readFile(join(root, file), "utf8")).trim();
      assert(text, `Empty ${file} for ${id}`);
      const owners = texts.get(text) ?? [];
      owners.push(`${id} (${pkg.license}) — ${file}`);
      texts.set(text, owners);
    }
  }
  if (triple.endsWith("-linux-musl")) {
    texts.set(terms(muslFile), ["musl v1.2.5 — COPYRIGHT"]);
  }
  if (triple.endsWith("-apple-darwin")) {
    assert(
      [...texts.keys()].some(
        (text) =>
          text.startsWith("Apache License") &&
          text.includes("END OF TERMS AND CONDITIONS"),
      ),
      "Missing Apache-2.0 terms for objc2",
    );
  }
  return [...texts]
    .map(([text, owners]) => `${owners.join("\n")}\n\n${text}\n`)
    .join("\n--------\n\n");
}

export function checkNotices(
  { os, triple }: { os: string; triple: string },
  text: string,
): void {
  assert(text.trim(), `Missing third-party notices for ${triple}`);
  if (os === "linux") {
    assert(
      /^webpki-root-certs v\S+ \(CDLA-Permissive-2\.0\) — LICENSE$/m.test(text),
      `Missing webpki-root-certs attribution for ${triple}`,
    );
    const normalized = text.replaceAll("\r\n", "\n");
    assert(
      normalized.includes(terms("CDLA-Permissive-2.0.txt")),
      `Missing full CDLA-Permissive-2.0 terms for ${triple}`,
    );
    assert(
      normalized.includes(terms(muslFile)),
      `Missing musl copyright and license for ${triple}`,
    );
  }
}

/** Emit the same build-host notices for npm packages and standalone previews. */
export async function writeNotices(
  dir: string,
  target: { os: string; triple: string },
): Promise<void> {
  const notices = await platformNotices(target.triple);
  checkNotices(target, notices);
  await copyFile(stdNoticesPath(), join(dir, stdNotices));
  await writeFile(join(dir, noticesFile), notices);
}

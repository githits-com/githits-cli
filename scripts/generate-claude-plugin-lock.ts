/**
 * Write `plugins/claude/package-lock.json` for the root package version.
 *
 * `--source registry` locks an already published `githits` release.
 * `--source pack` locks the tarball this checkout packs, before publication;
 * run it on Linux from an LF checkout (CI's lock check does), because CRLF
 * text or a missing executable bit changes the tarball bytes. The release
 * workflow later checks that npm publishes exactly the locked tarball.
 * Build `dist` first; packing skips lifecycle scripts.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLAUDE_PLUGIN_LOCK_PATH,
  countLockedPackages,
  githitsTarballUrl,
  renderClaudePluginPackageJson,
  validateClaudePluginLock,
} from "./claude-plugin-lock.js";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

async function run(command: string[], cwd: string): Promise<string> {
  const child = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "inherit" });
  const [code, stdout] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
  ]);
  if (code !== 0) throw new Error(`${command.join(" ")} exited with ${code}`);
  return stdout;
}

interface PackResult {
  filename: string;
  integrity: string;
}

/** Pack the checkout without lifecycle scripts; the caller builds `dist` first. */
export async function packCheckout(destination: string): Promise<PackResult> {
  const output = await run(
    [
      "npm",
      "pack",
      "--ignore-scripts",
      "--json",
      "--pack-destination",
      destination,
    ],
    ROOT,
  );
  const [result] = JSON.parse(output) as PackResult[];
  if (!result?.integrity?.startsWith("sha512-")) {
    throw new Error("npm pack did not report a sha512 integrity");
  }
  return result;
}

async function lockFor(dependency: string, cwd: string): Promise<string> {
  const manifest = JSON.parse(renderClaudePluginPackageJson("0.0.0"));
  manifest.dependencies.githits = dependency;
  await writeFile(
    join(cwd, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  await run(
    [
      "npm",
      "install",
      "--package-lock-only",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    cwd,
  );
  return readFile(join(cwd, "package-lock.json"), "utf8");
}

/** Point a lock made from a local tarball at the release's registry tarball. */
export function rewritePackedLock(
  lockText: string,
  version: string,
  integrity: string,
): string {
  const lock = JSON.parse(lockText);
  lock.packages[""].dependencies = { githits: version };
  const githits = lock.packages["node_modules/githits"];
  if (!githits) throw new Error("The packed lock has no githits entry");
  githits.version = version;
  githits.resolved = githitsTarballUrl(version);
  githits.integrity = integrity;
  return `${JSON.stringify(lock, null, 2)}\n`;
}

export type ClaudePluginLockSource = "registry" | "pack";

/** Read the root package version that the Claude plugin pins. */
export async function rootVersion(): Promise<string> {
  const { version } = JSON.parse(
    await readFile(join(ROOT, "package.json"), "utf8"),
  ) as { version: string };
  return version;
}

/**
 * Render and validate the Claude plugin lock for `version` without writing
 * it. For `pack`, the caller builds `dist` first.
 */
export async function buildClaudePluginLock(
  source: ClaudePluginLockSource,
  version: string,
): Promise<string> {
  const work = await mkdtemp(join(tmpdir(), "githits-claude-lock-"));
  try {
    let lock: string;
    if (source === "registry") {
      lock = await lockFor(version, work);
    } else {
      if (process.platform !== "linux") {
        throw new Error("Pack the release lock on Linux from an LF checkout");
      }
      const packed = await packCheckout(work);
      const tarball = join(work, packed.filename);
      const project = join(work, "project");
      await mkdir(project);
      lock = rewritePackedLock(
        await lockFor(`file:${tarball}`, project),
        version,
        packed.integrity,
      );
    }
    const problems = validateClaudePluginLock(lock, version);
    if (problems.length > 0) {
      throw new Error(
        `Invalid Claude plugin lock:\n- ${problems.join("\n- ")}`,
      );
    }
    return lock;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const sourceIndex = process.argv.indexOf("--source");
  const source = sourceIndex >= 0 ? process.argv[sourceIndex + 1] : undefined;
  if (source !== "registry" && source !== "pack") {
    throw new Error(
      "Usage: generate-claude-plugin-lock --source registry|pack",
    );
  }
  const version = await rootVersion();
  const lock = await buildClaudePluginLock(source, version);
  await writeFile(join(ROOT, CLAUDE_PLUGIN_LOCK_PATH), lock);
  console.log(
    `Locked githits@${version} and ${countLockedPackages(lock) - 1} dependencies in ${CLAUDE_PLUGIN_LOCK_PATH}.`,
  );
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

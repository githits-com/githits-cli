/**
 * Release gate for the Claude plugin lock.
 *
 * `pack`: before publication, pack this checkout as `npm publish
 * --ignore-scripts` will and require the locked `githits` integrity. A
 * mismatch stops the release before anything is published.
 * `registry`: after publication, require the registry's `dist.integrity`.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLAUDE_PLUGIN_LOCK_PATH,
  lockedGithitsIntegrity,
  validateClaudePluginLock,
} from "./claude-plugin-lock.js";
import { packCheckout } from "./generate-claude-plugin-lock.js";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** Compare an observed tarball integrity with the lock; returns a problem or null. */
export function compareLockedIntegrity(
  locked: string | undefined,
  observed: string,
  source: string,
): string | null {
  return locked === observed
    ? null
    : `${source} integrity ${observed} does not match ${CLAUDE_PLUGIN_LOCK_PATH} (${locked ?? "missing"}). Apply the lock that CI's "Check the Claude plugin lock" step attaches.`;
}

/**
 * The registry's `dist.integrity` for `githits@version`, or null when npm
 * reports that version as not found (E404). Other failures throw, so a
 * network error never reads as "unpublished".
 */
export async function publishedIntegrity(
  version: string,
): Promise<string | null> {
  const child = Bun.spawn(
    ["npm", "view", `githits@${version}`, "dist.integrity"],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) {
    if (/\bE404\b/.test(stderr)) return null;
    throw new Error(`npm view githits@${version} failed:\n${stderr.trim()}`);
  }
  const integrity = stdout.trim();
  // npm reports an unknown exact version as E404, so empty success is unexpected.
  if (!integrity) {
    throw new Error(`npm view githits@${version} returned no integrity`);
  }
  return integrity;
}

async function registryIntegrity(version: string): Promise<string> {
  const integrity = await publishedIntegrity(version);
  if (!integrity) throw new Error(`githits@${version} is not published`);
  return integrity;
}

/** Pack this checkout as `npm publish --ignore-scripts` will; `dist` must be built. */
export async function packedIntegrity(): Promise<string> {
  const work = await mkdtemp(join(tmpdir(), "githits-claude-verify-"));
  try {
    return (await packCheckout(work)).integrity;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== "pack" && mode !== "registry") {
    throw new Error("Usage: verify-claude-plugin-lock pack|registry");
  }
  const { version } = JSON.parse(
    await readFile(join(ROOT, "package.json"), "utf8"),
  ) as { version: string };
  const lock = await readFile(join(ROOT, CLAUDE_PLUGIN_LOCK_PATH), "utf8");
  const problems = validateClaudePluginLock(lock, version);
  if (problems.length > 0) {
    throw new Error(`${CLAUDE_PLUGIN_LOCK_PATH} ${problems.join("; ")}`);
  }
  const observed =
    mode === "pack"
      ? await packedIntegrity()
      : await registryIntegrity(version);
  const problem = compareLockedIntegrity(
    lockedGithitsIntegrity(lock),
    observed,
    mode === "pack" ? "Packed githits" : "Published githits",
  );
  if (problem) throw new Error(problem);
  console.log(`githits@${version} matches ${CLAUDE_PLUGIN_LOCK_PATH}.`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

/**
 * Release gate for the Claude plugin lock.
 *
 * `pack <dir>`: before publication, pack this checkout into `<dir>` and require
 * the locked `githits` integrity. The release then publishes that exact
 * tarball, so a later rebuild cannot change the bytes. A mismatch stops the
 * release before anything is published.
 * `registry`: after publication, require the registry's `dist.integrity`.
 */
import { mkdir, readFile } from "node:fs/promises";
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
    : `${source} integrity ${observed} does not match ${CLAUDE_PLUGIN_LOCK_PATH} (${locked ?? "missing"}). Regenerate the lock with the Claude plugin lock workflow.`;
}

async function registryIntegrity(version: string): Promise<string> {
  const child = Bun.spawn(
    ["npm", "view", `githits@${version}`, "dist.integrity"],
    { stdout: "pipe", stderr: "inherit" },
  );
  const [code, stdout] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
  ]);
  if (code !== 0) throw new Error(`npm view githits@${version} failed`);
  return stdout.trim();
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  const output = process.argv[3];
  if ((mode !== "pack" || !output) && mode !== "registry") {
    throw new Error("Usage: verify-claude-plugin-lock pack <dir> | registry");
  }
  const { version } = JSON.parse(
    await readFile(join(ROOT, "package.json"), "utf8"),
  ) as { version: string };
  const lock = await readFile(join(ROOT, CLAUDE_PLUGIN_LOCK_PATH), "utf8");
  const problems = validateClaudePluginLock(lock, version);
  if (problems.length > 0) {
    throw new Error(`${CLAUDE_PLUGIN_LOCK_PATH} ${problems.join("; ")}`);
  }
  let observed: string;
  if (mode === "pack" && output) {
    await mkdir(output, { recursive: true });
    const packed = await packCheckout(output);
    observed = packed.integrity;
    console.log(`Packed ${join(output, packed.filename)}.`);
  } else {
    observed = await registryIntegrity(version);
  }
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

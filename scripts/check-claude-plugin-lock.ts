/**
 * CI check for the Claude plugin lock (`plugins/claude/package-lock.json`).
 *
 * When the root version is already on npm, the lock must name that release and
 * its published integrity. When it is not (a release PR, or main between the
 * release merge and publication), the lock must match the tarball this
 * checkout packs, which is what the release workflow will publish.
 *
 * On a mismatch it writes the correct lock to `--out <dir>`, prints how to
 * apply it, and exits non-zero. CI uploads that directory as the
 * `claude-plugin-lock` artifact. Build `dist` first; packing skips lifecycle
 * scripts. Run on Linux from an LF checkout, as CI does.
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLAUDE_PLUGIN_LOCK_PATH,
  lockedGithitsIntegrity,
  validateClaudePluginLock,
} from "./claude-plugin-lock.js";
import {
  buildClaudePluginLock,
  type ClaudePluginLockSource,
  rootVersion,
} from "./generate-claude-plugin-lock.js";
import {
  packedIntegrity,
  publishedIntegrity,
} from "./verify-claude-plugin-lock.js";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

export interface ClaudePluginLockCheckDeps {
  version: () => Promise<string>;
  /** The committed lock text, or null when the file is missing. */
  committedLock: () => Promise<string | null>;
  publishedIntegrity: (version: string) => Promise<string | null>;
  packedIntegrity: () => Promise<string>;
  buildLock: (
    source: ClaudePluginLockSource,
    version: string,
  ) => Promise<string>;
}

export type ClaudePluginLockCheck =
  | { status: "current"; source: ClaudePluginLockSource; version: string }
  | {
      status: "stale";
      source: ClaudePluginLockSource;
      version: string;
      reasons: string[];
      expectedLock: string;
    };

/** Decide whether the committed lock is current; build the correct one if not. */
export async function checkClaudePluginLock(
  deps: ClaudePluginLockCheckDeps,
): Promise<ClaudePluginLockCheck> {
  const version = await deps.version();
  const lock = await deps.committedLock();
  const reasons =
    lock === null
      ? [`${CLAUDE_PLUGIN_LOCK_PATH} is missing`]
      : validateClaudePluginLock(lock, version).map(
          (problem) => `${CLAUDE_PLUGIN_LOCK_PATH} ${problem}`,
        );
  const published = await deps.publishedIntegrity(version);
  const source: ClaudePluginLockSource = published ? "registry" : "pack";
  if (lock !== null && reasons.length === 0) {
    const expected = published ?? (await deps.packedIntegrity());
    const locked = lockedGithitsIntegrity(lock);
    if (locked !== expected) {
      reasons.push(
        published
          ? `The lock's githits integrity ${locked ?? "(missing)"} is not the published githits@${version} (${expected}).`
          : `The lock's githits integrity ${locked ?? "(missing)"} is not this checkout's packed githits@${version} (${expected}). A packed file changed after the lock was made.`,
      );
    }
  }
  if (reasons.length === 0) return { status: "current", source, version };
  return {
    status: "stale",
    source,
    version,
    reasons,
    expectedLock: await deps.buildLock(source, version),
  };
}

/** Explain a stale lock and how to apply the one CI built. */
export function describeStaleLock(
  check: Extract<ClaudePluginLockCheck, { status: "stale" }>,
  runId: string | undefined,
): string {
  const apply = runId
    ? [
        "Apply the lock this run built:",
        "",
        // gh does not overwrite an existing file.
        "    rm plugins/claude/package-lock.json",
        `    gh run download ${runId} --name claude-plugin-lock --dir plugins/claude`,
        "    bun run plugins:generate",
        "    git add plugins/claude/package-lock.json plugins/claude/README.md",
      ]
    : check.source === "registry"
      ? [
          "Regenerate it:",
          "",
          "    bun run scripts/generate-claude-plugin-lock.ts --source registry",
          "    bun run plugins:generate",
        ]
      : [
          "Push the branch and open its pull request: the Build & Checks job builds the lock on Linux and attaches it.",
        ];
  return [
    `The Claude plugin lock is out of date for githits@${check.version}.`,
    ...check.reasons.map((reason) => `- ${reason}`),
    "",
    ...apply,
  ].join("\n");
}

function parseOut(args: string[]): string | undefined {
  const index = args.indexOf("--out");
  return index >= 0 ? args[index + 1] : undefined;
}

async function readCommittedLock(): Promise<string | null> {
  try {
    return await readFile(join(ROOT, CLAUDE_PLUGIN_LOCK_PATH), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Add a section to the GitHub job summary when CI provides one. */
async function summarize(text: string): Promise<void> {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    `## Claude plugin lock\n\n\`\`\`text\n${text}\n\`\`\`\n`,
  );
}

async function main(): Promise<void> {
  const out = parseOut(process.argv.slice(2));
  const check = await checkClaudePluginLock({
    version: rootVersion,
    committedLock: readCommittedLock,
    publishedIntegrity,
    packedIntegrity,
    buildLock: buildClaudePluginLock,
  });
  if (check.status === "current") {
    console.log(
      check.source === "registry"
        ? `${CLAUDE_PLUGIN_LOCK_PATH} matches the published githits@${check.version}.`
        : `${CLAUDE_PLUGIN_LOCK_PATH} matches this checkout's packed githits@${check.version}.`,
    );
    return;
  }
  if (out) {
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "package-lock.json"), check.expectedLock);
  }
  const message = describeStaleLock(
    check,
    out ? process.env.GITHUB_RUN_ID : undefined,
  );
  console.error(message);
  await summarize(message);
  process.exitCode = 1;
}

if (import.meta.main) {
  main().catch(async (error: unknown) => {
    const message = `The Claude plugin lock check could not finish:\n${error instanceof Error ? error.message : String(error)}`;
    console.error(message);
    await summarize(message).catch(() => {});
    process.exitCode = 1;
  });
}

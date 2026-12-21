/**
 * Pinned GitHits CLI for the Claude plugin payload.
 *
 * The Claude plugin's CLI skills run `npx -y githits@<version>`. Claude Code
 * installs the plugin root's `package.json` and `package-lock.json` with
 * `--ignore-scripts` when the plugin is installed or updated, so every
 * package the skills can run is fixed by version and sha512 integrity.
 *
 * `plugins:generate` renders the manifest and pins the skill copies;
 * `scripts/generate-claude-plugin-lock.ts` writes the lock; `plugins:check`
 * validates it offline. Release publication compares the packed tarball's
 * integrity with the lock before and after `npm publish`.
 */

export const CLAUDE_PLUGIN_LOCK_PATH = "plugins/claude/package-lock.json";
export const CLAUDE_PLUGIN_PACKAGE_PATH = "plugins/claude/package.json";
const PACKAGE_NAME = "githits";
const MANIFEST_NAME = "githits-claude-plugin";
const REGISTRY = "https://registry.npmjs.org/";

/** Registry URL npm records for a published `githits` tarball. */
export function githitsTarballUrl(version: string): string {
  return `${REGISTRY}${PACKAGE_NAME}/-/${PACKAGE_NAME}-${version}.tgz`;
}

/** The plugin's dependency manifest: one exact `githits` dependency. */
export function renderClaudePluginPackageJson(version: string): string {
  return `${JSON.stringify(
    {
      name: MANIFEST_NAME,
      private: true,
      description:
        "Pins the GitHits CLI that the Claude plugin's skills run with npx.",
      dependencies: { [PACKAGE_NAME]: version },
    },
    null,
    2,
  )}\n`;
}

/**
 * Pin the Claude copies of the shared skills. Other hosts keep `@latest`
 * because their users update skills by hand.
 */
export function pinClaudeSkillText(content: string, version: string): string {
  return content.replaceAll(
    `${PACKAGE_NAME}@latest`,
    `${PACKAGE_NAME}@${version}`,
  );
}

interface LockPackage {
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  hasInstallScript?: boolean;
  dependencies?: Record<string, string>;
}

interface PackageLock {
  name?: string;
  lockfileVersion?: number;
  packages?: Record<string, LockPackage>;
}

/** Number of installed packages the lock fixes, for the README disclosure. */
export function countLockedPackages(lockText: string): number {
  const lock = JSON.parse(lockText) as PackageLock;
  return Object.keys(lock.packages ?? {}).filter((key) => key !== "").length;
}

/**
 * Offline problems that would let the plugin install something other than the
 * reviewed packages. An empty list means the lock pins `githits@<version>`
 * and every installed package by registry source and sha512 integrity.
 */
export function validateClaudePluginLock(
  lockText: string,
  version: string,
): string[] {
  let lock: PackageLock;
  try {
    lock = JSON.parse(lockText) as PackageLock;
  } catch {
    return ["is not valid JSON"];
  }
  const problems: string[] = [];
  if (lock.lockfileVersion !== 3) problems.push("must use lockfileVersion 3");
  if (lock.name !== MANIFEST_NAME)
    problems.push(`must be named ${MANIFEST_NAME}`);
  const packages = lock.packages ?? {};
  const rootDependencies = packages[""]?.dependencies ?? {};
  if (
    Object.keys(rootDependencies).length !== 1 ||
    rootDependencies[PACKAGE_NAME] !== version
  ) {
    problems.push(`must depend only on ${PACKAGE_NAME} ${version}`);
  }
  const githits = packages[`node_modules/${PACKAGE_NAME}`];
  if (
    githits?.version !== version ||
    githits.resolved !== githitsTarballUrl(version)
  ) {
    problems.push(`must resolve ${PACKAGE_NAME}@${version} from the registry`);
  }
  for (const [key, entry] of Object.entries(packages)) {
    if (key === "") continue;
    if (entry.link) problems.push(`${key} is a link`);
    if (!entry.resolved?.startsWith(REGISTRY)) {
      problems.push(`${key} is not resolved from the npm registry`);
    }
    if (!entry.integrity?.startsWith("sha512-")) {
      problems.push(`${key} has no sha512 integrity`);
    }
    if (entry.hasInstallScript) problems.push(`${key} has an install script`);
  }
  return problems;
}

/** The lock's integrity for the pinned `githits` tarball. */
export function lockedGithitsIntegrity(lockText: string): string | undefined {
  const lock = JSON.parse(lockText) as PackageLock;
  return lock.packages?.[`node_modules/${PACKAGE_NAME}`]?.integrity;
}

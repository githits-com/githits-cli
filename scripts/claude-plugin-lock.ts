import semver from "semver";

/**
 * Pinned GitHits CLI for the Claude plugin payload.
 *
 * The Claude plugin's CLI skills run `npx -y githits@<version>`: the exact
 * version is the pin for what npx runs, which npx resolves from the project or
 * its own cache. Claude Code separately installs the plugin root's
 * `package.json` and `package-lock.json`, with install scripts disabled, into
 * the plugin cache when the plugin is installed or updated; the lock fixes that
 * set by registry source and sha512 integrity, as the directory requires.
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
 * Pin the CLI invocations in the Claude copies of the shared skills. Other
 * hosts keep `@latest` because their users update skills by hand. Text that
 * describes the stdio command `init` writes into other tools' configs
 * (`githits@latest mcp start`) stays as written, because init still writes it.
 */
export function pinClaudeSkillText(content: string, version: string): string {
  return content.replace(
    /githits@latest(?! mcp start)/g,
    `${PACKAGE_NAME}@${version}`,
  );
}

interface LockPackage {
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  inBundle?: boolean;
  hasInstallScript?: boolean;
  hasShrinkwrap?: boolean;
  bundleDependencies?: unknown;
  bundledDependencies?: unknown;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

/** A 64-byte sha512 digest in npm's base64 SRI form. */
const SHA512 = /^sha512-[A-Za-z0-9+/]{86}==$/;

/** Node resolution: the nearest `node_modules/<name>` from `key` upward. */
function resolveFrom(
  packages: Record<string, LockPackage>,
  key: string,
  name: string,
): LockPackage | undefined {
  let base = key;
  for (;;) {
    const entry = packages[`${base ? `${base}/` : ""}node_modules/${name}`];
    if (entry) return entry;
    if (!base) return undefined;
    const parent = base.lastIndexOf("/node_modules/");
    base = parent >= 0 ? base.slice(0, parent) : "";
  }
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
    const optional = entry.optionalDependencies ?? {};
    const required = entry.dependencies ?? {};
    for (const [name, range] of Object.entries({ ...optional, ...required })) {
      const locked = resolveFrom(packages, key, name);
      const owner = key || "the root";
      if (!locked) {
        // An optional dependency for another platform is legitimately absent.
        if (!(name in required)) continue;
        problems.push(`${owner} needs ${name}, which is not locked`);
      } else if (
        !locked.version ||
        !semver.valid(locked.version) ||
        // npm's own check (arborist dep-valid): loose, without prereleases.
        !semver.satisfies(locked.version, range, true)
      ) {
        problems.push(
          `${owner} needs ${name}@${range}, but the lock has ${locked.version ?? "no version"}`,
        );
      }
    }
    if (key === "") continue;
    if (entry.link) problems.push(`${key} is a link`);
    if (!entry.resolved?.startsWith(REGISTRY)) {
      problems.push(`${key} is not resolved from the npm registry`);
    }
    if (!entry.integrity || !SHA512.test(entry.integrity)) {
      problems.push(`${key} has no sha512 integrity`);
    }
    if (entry.hasInstallScript) problems.push(`${key} has an install script`);
    if (entry.hasShrinkwrap) problems.push(`${key} ships its own shrinkwrap`);
    if (
      entry.inBundle ||
      entry.bundleDependencies ||
      entry.bundledDependencies
    ) {
      problems.push(`${key} bundles dependencies`);
    }
  }
  return problems;
}

/** The lock's integrity for the pinned `githits` tarball. */
export function lockedGithitsIntegrity(lockText: string): string | undefined {
  const lock = JSON.parse(lockText) as PackageLock;
  return lock.packages?.[`node_modules/${PACKAGE_NAME}`]?.integrity;
}

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";
import { parse as parseYaml } from "yaml";
import { FileSystemServiceImpl } from "../src/services/filesystem-service.js";
import {
  CLAUDE_PLUGIN_LOCK_PATH,
  CLAUDE_PLUGIN_PACKAGE_PATH,
  countLockedPackages,
  pinClaudeSkillText,
  renderClaudePluginPackageJson,
  validateClaudePluginLock,
} from "./claude-plugin-lock.js";

export const CANONICAL_SKILL_NAMES = [
  "githits-code",
  "githits-mcp",
  "githits-onboarding",
  "githits-package",
] as const;

export const AGENT_PLUGINS_VERSION = "1.0.0";
export const AGENT_PLUGINS_SCHEMA_URL = `https://agent-plugins.org/schemas/${AGENT_PLUGINS_VERSION}/plugin.schema.json`;
export const AGENT_PLUGINS_MCP_SCHEMA_URL = `https://agent-plugins.org/schemas/${AGENT_PLUGINS_VERSION}/mcp.schema.json`;
export const CLAUDE_PLUGIN_ROOT = "plugins/claude";
export const ANTIGRAVITY_PLUGIN_ROOT = "plugins/antigravity";
export const ANTIGRAVITY_PLUGIN_SCHEMA_URL =
  "https://antigravity.google/schemas/v1/plugin.json";
/** Generated plugin directories; each must contain only generated files. */
export const PLUGIN_PAYLOAD_ROOTS = [
  CLAUDE_PLUGIN_ROOT,
  ANTIGRAVITY_PLUGIN_ROOT,
] as const;

export const GENERATED_PLUGIN_ASSET_PATHS = [
  ".plugin/plugin.json",
  ".claude-plugin/plugin.json",
  ".claude-plugin/marketplace.json",
  ".codex-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
  ".antigravity-plugin/plugin.json",
  ".mcp.json",
  "mcp.json",
  "gemini-extension.json",
  "plugin.json",
  "mcp_config.json",
] as const;

interface PackageRepository {
  type?: string;
  url?: string;
}

interface PackageAuthor {
  name?: string;
}

export interface PluginPackageJson {
  name?: string;
  version?: string;
  description?: string;
  author?: string | PackageAuthor;
  homepage?: string;
  repository?: string | PackageRepository;
  license?: string;
  keywords?: string[];
}

interface RegistryRemote {
  type?: string;
  url?: string;
}

interface RegistryPackage {
  identifier?: string;
  version?: string;
}

interface RegistryPublisherMetadata {
  keywords?: string[];
}

interface RegistryMeta {
  "io.modelcontextprotocol.registry/publisher-provided"?: RegistryPublisherMetadata;
}

interface SkillFrontmatter {
  metadata?: {
    internal?: unknown;
  };
}

export interface PluginServerJson {
  version?: string;
  remotes?: RegistryRemote[];
  packages?: RegistryPackage[];
  _meta?: RegistryMeta;
}

export interface PluginAssetInputs {
  name: string;
  version: string;
  description: string;
  authorName: string;
  homepage: string;
  repository: string;
  license: string;
  keywords: string[];
  remoteMcpUrl: string;
  skillNames: string[];
}

export interface GeneratedPluginAsset {
  path: string;
  content: string;
}

export interface GeneratePluginAssetsOptions {
  root?: string;
  check?: boolean;
}

function requireString(value: string | undefined, field: string): string {
  if (!value?.trim()) {
    throw new Error(`Missing required plugin metadata: ${field}`);
  }
  return value;
}

function normalizeRepository(
  repository: string | PackageRepository | undefined,
): string {
  const raw = typeof repository === "string" ? repository : repository?.url;
  return requireString(raw, "package.json#repository")
    .replace(/^git\+/, "")
    .replace(/\.git$/, "");
}

function resolveAuthorName(author: string | PackageAuthor | undefined): string {
  return requireString(
    typeof author === "string" ? author : author?.name,
    "package.json#author",
  );
}

function assertCanonicalSkills(skillNames: string[]): void {
  const actual = [...skillNames].sort();
  const expected = [...CANONICAL_SKILL_NAMES];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Canonical skill set mismatch. Expected ${expected.join(", ")}; received ${actual.join(", ") || "none"}`,
    );
  }
}

function parseSkillFrontmatter(
  content: string,
  path: string,
): SkillFrontmatter {
  const match = content.match(/^---\r?\n(.*?)\r?\n---/s);
  if (!match) {
    throw new Error(`${path} must start with YAML frontmatter`);
  }

  const parsed = parseYaml(match[1] ?? "") as unknown;
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`${path} frontmatter must parse to an object`);
  }

  return parsed as SkillFrontmatter;
}

export function createPluginAssetInputs(
  packageJson: PluginPackageJson,
  serverJson: PluginServerJson,
  skillNames: string[],
): PluginAssetInputs {
  const name = requireString(packageJson.name, "package.json#name");
  const version = packageJson.version;
  // npm normalizes prefixes, whitespace and build metadata. Every host must
  // report exactly the version npm will use.
  if (typeof version !== "string" || semver.valid(version) !== version) {
    throw new Error("Expected a canonical npm version in package.json#version");
  }
  const serverVersion = requireString(
    serverJson.version,
    "server.json#version",
  );

  if (serverVersion !== version) {
    throw new Error(
      `Root version mismatch: package.json=${version}, server.json=${serverVersion}`,
    );
  }

  const registryPackage = serverJson.packages?.find(
    (entry) => entry.identifier === name,
  );
  if (!registryPackage) {
    throw new Error(`server.json does not contain the ${name} npm package`);
  }
  if (registryPackage.version !== version) {
    throw new Error(
      `Registry package version mismatch: package.json=${version}, server.json=${registryPackage.version ?? "missing"}`,
    );
  }

  const remoteMcpUrl = serverJson.remotes?.find(
    (remote) => remote.type === "streamable-http",
  )?.url;
  const registryKeywords =
    serverJson._meta?.["io.modelcontextprotocol.registry/publisher-provided"]
      ?.keywords;
  if (!registryKeywords?.length) {
    throw new Error(
      "Missing required plugin metadata: server.json registry keywords",
    );
  }
  const keywords = registryKeywords.map((keyword, index) =>
    requireString(keyword, `server.json registry keyword ${index}`),
  );
  if (new Set(keywords).size !== keywords.length) {
    throw new Error("server.json registry keywords must be unique");
  }
  if (JSON.stringify(packageJson.keywords ?? []) !== JSON.stringify(keywords)) {
    throw new Error(
      "Plugin keyword mismatch between package.json and server.json registry metadata",
    );
  }
  assertCanonicalSkills(skillNames);

  return {
    name,
    version,
    description: requireString(
      packageJson.description,
      "package.json#description",
    ),
    authorName: resolveAuthorName(packageJson.author),
    homepage: requireString(packageJson.homepage, "package.json#homepage"),
    repository: normalizeRepository(packageJson.repository),
    license: requireString(packageJson.license, "package.json#license"),
    keywords,
    remoteMcpUrl: requireString(
      remoteMcpUrl,
      "server.json#remotes[streamable-http].url",
    ),
    skillNames: [...skillNames].sort(),
  };
}

function json(value: unknown): string {
  const pretty = JSON.stringify(value, null, 2);
  const compactShortStringArrays = pretty.replace(
    /\[\n((?:\s+"(?:[^"\\]|\\.)*",?\n)+)\s*\]/g,
    (match: string, body: string): string => {
      const compact = `[${body
        .trim()
        .split("\n")
        .map((line: string): string => line.trim())
        .join(" ")}]`;
      return compact.length <= 80 ? compact : match;
    },
  );
  return `${compactShortStringArrays}\n`;
}

export function renderPluginAssets(
  inputs: PluginAssetInputs,
): GeneratedPluginAsset[] {
  assertCanonicalSkills(inputs.skillNames);

  const sharedManifest = {
    name: inputs.name,
    version: inputs.version,
    description: inputs.description,
    author: { name: inputs.authorName },
    homepage: inputs.homepage,
    repository: inputs.repository,
    license: inputs.license,
    keywords: inputs.keywords,
  };

  return [
    {
      path: ".plugin/plugin.json",
      content: json(sharedManifest),
    },
    {
      path: ".claude-plugin/plugin.json",
      content: json({
        ...sharedManifest,
        displayName: "GitHits",
        author: {
          ...sharedManifest.author,
          email: "support@githits.com",
          url: inputs.homepage,
        },
        icon: "githits-icon.svg",
        privacyPolicyUrl: "https://githits.com/legal/privacy-policy/",
        supportUrl: "https://githits.com/support/",
        documentationUrl: inputs.homepage,
        termsOfServiceUrl: "https://githits.com/legal/terms-of-service/",
      }),
    },
    {
      path: ".claude-plugin/marketplace.json",
      content: json({
        name: "githits-plugins",
        owner: {
          name: inputs.authorName,
          email: "support@githits.com",
        },
        metadata: {
          description: inputs.description,
          version: inputs.version,
        },
        plugins: [
          {
            ...sharedManifest,
            source: {
              source: "git-subdir",
              url: "https://github.com/githits-com/githits-cli.git",
              path: CLAUDE_PLUGIN_ROOT,
            },
            category: "developer-tools",
          },
        ],
      }),
    },
    {
      path: ".codex-plugin/plugin.json",
      content: json({
        ...sharedManifest,
        skills: "./skills/",
        mcpServers: "./.mcp.json",
        interface: {
          displayName: "GitHits",
          shortDescription: inputs.description,
          longDescription:
            "Search public open-source code, documentation, package metadata, vulnerabilities, changelogs, dependencies, and implementation examples.",
          developerName: inputs.authorName,
          category: "Developer Tools",
          capabilities: [
            "Code Search",
            "Documentation Search",
            "Package Research",
          ],
          websiteURL: inputs.homepage,
          defaultPrompt: [
            "Use GitHits to inspect this project's open-source dependencies.",
            "Find source-backed examples for this implementation.",
            "Research package documentation and upgrade risks.",
          ],
        },
      }),
    },
    {
      path: ".cursor-plugin/plugin.json",
      content: json({
        ...sharedManifest,
        skills: "skills",
        mcpServers: ".mcp.json",
        logo: "github-githits.png",
      }),
    },
    {
      path: ".mcp.json",
      content: json({
        mcpServers: {
          githits: {
            type: "http",
            url: inputs.remoteMcpUrl,
          },
        },
      }),
    },
    {
      path: "mcp.json",
      content: json({
        $schema: AGENT_PLUGINS_MCP_SCHEMA_URL,
        mcpServers: {
          githits: {
            type: "streamable-http",
            url: inputs.remoteMcpUrl,
          },
        },
      }),
    },
    {
      path: "gemini-extension.json",
      content: json({
        name: inputs.name,
        version: inputs.version,
        description: inputs.description,
        mcpServers: {
          githits: {
            httpUrl: inputs.remoteMcpUrl,
          },
        },
        contextFileName: "GEMINI.md",
      }),
    },
    {
      // Antigravity reads this instead of the root plugin.json, so direct
      // installs from the repository show the Marketplace card fields that
      // the Agent Plugins schema does not allow.
      path: ".antigravity-plugin/plugin.json",
      content: json(
        antigravityManifest(
          inputs,
          `${ANTIGRAVITY_PLUGIN_ROOT}/assets/logo.svg`,
        ),
      ),
    },
    {
      path: "plugin.json",
      content: json({
        $schema: AGENT_PLUGINS_SCHEMA_URL,
        ...sharedManifest,
      }),
    },
    {
      path: "mcp_config.json",
      content: json({
        mcpServers: {
          githits: {
            serverUrl: inputs.remoteMcpUrl,
          },
        },
      }),
    },
  ];
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

/** Enumerate regular payload files; directory submissions cannot load symlinks. */
async function listPayloadFiles(
  root: string,
  directory: string,
): Promise<string[]> {
  const paths: string[] = [];
  const entries = await readdir(join(root, directory), { withFileTypes: true });
  for (const entry of entries) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      paths.push(...(await listPayloadFiles(root, path)));
    } else if (entry.isFile()) {
      paths.push(path);
    } else {
      throw new Error(`Plugin payload must contain regular files: ${path}`);
    }
  }
  return paths.sort();
}

async function readClaudeLock(root: string): Promise<string | undefined> {
  try {
    return await readFile(join(root, CLAUDE_PLUGIN_LOCK_PATH), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Package Claude without the monorepo manifests. Its own manifest pins the
 * GitHits CLI that the skill copies run; the lock is written separately.
 */
async function renderClaudePayload(
  root: string,
  assets: GeneratedPluginAsset[],
  skillNames: string[],
  version: string,
  lock: string | undefined,
): Promise<GeneratedPluginAsset[]> {
  const payload = assets
    .filter((asset) =>
      [".claude-plugin/plugin.json", ".mcp.json"].includes(asset.path),
    )
    .map((asset) => ({
      ...asset,
      path: `${CLAUDE_PLUGIN_ROOT}/${asset.path}`,
    }));
  const paths = ["LICENSE", "githits-icon.svg"];
  for (const name of skillNames) {
    paths.push(...(await listPayloadFiles(root, `skills/${name}`)));
  }
  for (const path of paths) {
    const content = await readFile(join(root, path), "utf8");
    payload.push({
      path: `${CLAUDE_PLUGIN_ROOT}/${path}`,
      content: path.startsWith("skills/")
        ? pinClaudeSkillText(content, version)
        : content,
    });
  }
  payload.push({
    path: CLAUDE_PLUGIN_PACKAGE_PATH,
    content: renderClaudePluginPackageJson(version),
  });
  const dependencies = lock ? countLockedPackages(lock) - 1 : 0;
  payload.push({
    path: `${CLAUDE_PLUGIN_ROOT}/README.md`,
    content: `# GitHits for Claude

GitHits connects Claude to public open-source code, documentation, package
metadata, vulnerabilities, changelogs, and implementation examples. The plugin
includes four skills for MCP research, CLI code and package research, and setup.

Install in Claude Code:

    /plugin install githits --marketplace githits-com/githits-cli

The connector uses the hosted MCP server at https://mcp.githits.com. Sign in to
GitHits when prompted. Research requests send public repository or package
targets and search queries to GitHits; do not send private code or credentials.
Some research tools consume credits and save results or research threads.

The CLI skills require shell access and Node.js. They run the GitHits CLI pinned
to version ${version} (\`npx -y githits@${version}\`). When Claude Code installs or
updates this plugin, it installs githits ${version} and its ${dependencies} locked
dependencies from the npm registry (registry.npmjs.org), with install scripts
disabled. The onboarding skill configures other coding tools only after you
approve the tools and changes it names.

Documentation: https://docs.githits.com
Privacy policy: https://githits.com/legal/privacy-policy/
`,
  });
  return payload;
}

/** Marketplace card copy: 120-160 characters, as the Antigravity guide recommends. */
export const ANTIGRAVITY_DESCRIPTION =
  "Search and read public open-source code and docs, and check packages: versions, vulnerabilities, changelogs, dependencies and upgrades.";

export const ANTIGRAVITY_SUGGESTED_PROMPTS = [
  "How does Express match routes with trailing slashes? Show me the source.",
  "Review the upgrade from zod 4.3.6 to 4.4.3.",
  "Which known vulnerabilities affect lodash 4.17.20?",
] as const;

/**
 * Pad the square brand icon by about 10% and round its corners, as the
 * Antigravity guide asks for Marketplace logos on light and dark themes.
 */
export function renderAntigravityLogo(icon: string): string {
  const viewBox = 'viewBox="0 0 1024 1024"';
  const background =
    '<rect fill="url(#linear-gradient)" width="1024" height="1024"/>';
  if (!icon.includes(viewBox) || !icon.includes(background)) {
    throw new Error(
      "githits-icon.svg no longer matches the Antigravity logo transform",
    );
  }
  return icon
    .replace(viewBox, 'viewBox="-102 -102 1228 1228"')
    .replace(
      background,
      '<rect fill="url(#linear-gradient)" width="1024" height="1024" rx="180"/>',
    );
}

/**
 * Native Antigravity manifest with the Marketplace fields. The Marketplace
 * payload and the repository root's `.antigravity-plugin/plugin.json` share
 * it; only the logo path differs.
 */
export function antigravityManifest(
  inputs: PluginAssetInputs,
  logo: string,
): Record<string, unknown> {
  return {
    $schema: ANTIGRAVITY_PLUGIN_SCHEMA_URL,
    name: inputs.name,
    displayName: "GitHits",
    version: inputs.version,
    description: ANTIGRAVITY_DESCRIPTION,
    logo,
    suggestedPrompts: ANTIGRAVITY_SUGGESTED_PROMPTS,
    author: {
      name: inputs.authorName,
      email: "support@githits.com",
      url: "https://githits.com",
    },
    homepage: inputs.homepage,
    repository: inputs.repository,
    license: inputs.license,
    keywords: inputs.keywords,
  };
}

/** Package the native Antigravity plugin that the Marketplace bundles. */
async function renderAntigravityPayload(
  root: string,
  inputs: PluginAssetInputs,
  skillNames: string[],
): Promise<GeneratedPluginAsset[]> {
  const payload: GeneratedPluginAsset[] = [
    {
      path: `${ANTIGRAVITY_PLUGIN_ROOT}/plugin.json`,
      content: json(antigravityManifest(inputs, "assets/logo.svg")),
    },
    {
      path: `${ANTIGRAVITY_PLUGIN_ROOT}/mcp_config.json`,
      content: json({
        mcpServers: {
          githits: {
            serverUrl: inputs.remoteMcpUrl,
          },
        },
      }),
    },
    {
      path: `${ANTIGRAVITY_PLUGIN_ROOT}/assets/logo.svg`,
      content: renderAntigravityLogo(
        await readFile(join(root, "githits-icon.svg"), "utf8"),
      ),
    },
    {
      path: `${ANTIGRAVITY_PLUGIN_ROOT}/LICENSE`,
      content: await readFile(join(root, "LICENSE"), "utf8"),
    },
  ];
  for (const name of skillNames) {
    for (const path of await listPayloadFiles(root, `skills/${name}`)) {
      payload.push({
        path: `${ANTIGRAVITY_PLUGIN_ROOT}/${path}`,
        content: await readFile(join(root, path), "utf8"),
      });
    }
  }
  payload.push({
    path: `${ANTIGRAVITY_PLUGIN_ROOT}/README.md`,
    content: `# GitHits

GitHits connects Antigravity to public open-source code, documentation and
package data. Agents read the exact source and docs of the libraries you use,
and check package versions, vulnerabilities, changelogs, dependencies and
upgrades before they answer or change code.

## What's included

- **MCP server**: the hosted GitHits server (${inputs.remoteMcpUrl}). Its tools
  search, list and read public repositories, packages and documentation sites,
  answer research questions, find examples across projects, and review packages
  and upgrades.
- **Skills**: \`githits-mcp\` routes questions to the right GitHits tool.
  \`githits-code\` and \`githits-package\` cover the same work through the
  GitHits CLI when it is installed. \`githits-onboarding\` helps install the CLI
  and connect other coding tools when you ask for it.

## Sign in

Antigravity opens a browser sign-in for GitHits when the plugin's
\`githits_githits\` MCP server first connects.

## Examples

${ANTIGRAVITY_SUGGESTED_PROMPTS.map((prompt) => `- "${prompt}"`).join("\n")}

## Data and privacy

Requests send public repository or package names and your search terms to
GitHits. Do not send private code, local paths or credentials. Some research
tools use credits and save results or research threads to your account.

Documentation: ${inputs.homepage}
Privacy policy: https://githits.com/legal/privacy-policy/
Terms of service: https://githits.com/legal/terms-of-service/
Support: https://githits.com/support/
`,
  });
  return payload;
}

async function discoverSkillNames(root: string): Promise<string[]> {
  const skillsRoot = join(root, "skills");
  const entries = await readdir(skillsRoot, { withFileTypes: true });
  const skillNames: string[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    try {
      const path = join(skillsRoot, entry.name, "SKILL.md");
      const frontmatter = parseSkillFrontmatter(
        await readFile(path, "utf8"),
        path,
      );
      if (
        (CANONICAL_SKILL_NAMES as readonly string[]).includes(entry.name) &&
        frontmatter.metadata?.internal === true
      ) {
        throw new Error(
          `${path} is in the public skill allow-list and must not set metadata.internal: true`,
        );
      }
      skillNames.push(entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      // Non-skill directories do not belong to the public skill surface.
    }
  }

  return skillNames.sort();
}

async function assertInternalSkills(root: string): Promise<void> {
  const skillsRoot = join(root, ".agents", "skills");
  const entries = await readdir(skillsRoot, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const path = join(skillsRoot, entry.name, "SKILL.md");
    let content: string;
    try {
      content = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        continue;
      }
      throw error;
    }
    const frontmatter = parseSkillFrontmatter(content, path);
    if (frontmatter.metadata?.internal !== true) {
      throw new Error(`${path} must set metadata.internal: true`);
    }
  }
}

/** Change only the host version in the two Cargo-owned files, preserving
 * dependency versions, comments, line endings and the lockfile format. */
async function nativeVersionAssets(
  root: string,
  version: string,
): Promise<GeneratedPluginAsset[]> {
  const changes: GeneratedPluginAsset[] = [];
  for (const [path, header] of [
    ["crates/githits/Cargo.toml", "[package]"],
    ["Cargo.lock", "[[package]]"],
  ] as const) {
    const source = await readFile(join(root, path), "utf8");
    // Match by package table, independent of field order and comments.
    const sections = source.split(/(?=^[ \t]*\[)/m);
    const hosts = sections.filter(
      (section) =>
        section.trimStart().startsWith(header) &&
        /^[ \t]*name[ \t]*=[ \t]*["']githits["']/m.test(section),
    );
    const host = hosts[0];
    const field = /^([ \t]*version[ \t]*=[ \t]*)(["'])[^"'\r\n]*\2/gm;
    if (hosts.length !== 1 || !host || host.match(field)?.length !== 1) {
      throw new Error(`Expected one githits package version in ${path}`);
    }
    const updated = host.replace(field, `$1$2${version}$2`);
    if (updated !== host) {
      changes.push({ path, content: source.replace(host, () => updated) });
    }
  }
  return changes;
}

export async function generatePluginAssets(
  options: GeneratePluginAssetsOptions = {},
): Promise<GeneratedPluginAsset[]> {
  const root = resolve(
    options.root ?? fileURLToPath(new URL("..", import.meta.url)),
  );
  const packageJson = await readJson<PluginPackageJson>(
    join(root, "package.json"),
  );
  const serverJson = await readJson<PluginServerJson>(
    join(root, "server.json"),
  );
  const skillNames = await discoverSkillNames(root);
  await assertInternalSkills(root);
  const inputs = createPluginAssetInputs(packageJson, serverJson, skillNames);
  const assets = renderPluginAssets(inputs);
  const nativeChanges = await nativeVersionAssets(root, inputs.version);
  const claudeLock = await readClaudeLock(root);
  const claudePayload = await renderClaudePayload(
    root,
    assets,
    skillNames,
    inputs.version,
    claudeLock,
  );
  const antigravityPayload = await renderAntigravityPayload(
    root,
    inputs,
    skillNames,
  );
  assets.push(...claudePayload, ...antigravityPayload);
  const lockProblems = claudeLock
    ? validateClaudePluginLock(claudeLock, inputs.version)
    : ["is missing"];

  // Reject obsolete or accidental additions, including package manifests and locks.
  const expectedPayloadPaths = new Set([
    ...[...claudePayload, ...antigravityPayload].map((asset) => asset.path),
    CLAUDE_PLUGIN_LOCK_PATH,
  ]);
  for (const payloadRoot of PLUGIN_PAYLOAD_ROOTS) {
    let existingPayloadPaths: string[] = [];
    try {
      existingPayloadPaths = await listPayloadFiles(root, payloadRoot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
    const unexpectedPaths = existingPayloadPaths.filter(
      (path) => !expectedPayloadPaths.has(path),
    );
    if (unexpectedPaths.length > 0) {
      throw new Error(
        `Unexpected files in ${payloadRoot}:\n${unexpectedPaths.join("\n")}`,
      );
    }
  }

  const stalePaths: string[] = [];
  for (const change of nativeChanges) {
    if (options.check) {
      stalePaths.push(change.path);
    } else {
      await new FileSystemServiceImpl().atomicWriteFile(
        join(root, change.path),
        change.content,
      );
    }
  }
  for (const asset of assets) {
    const outputPath = join(root, asset.path);
    if (options.check) {
      try {
        if ((await readFile(outputPath, "utf8")) !== asset.content) {
          stalePaths.push(asset.path);
        }
      } catch {
        stalePaths.push(asset.path);
      }
      continue;
    }

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, asset.content);
  }

  if (stalePaths.length > 0) {
    throw new Error(
      `Generated plugin assets are stale:\n${stalePaths.map((path) => `- ${path}`).join("\n")}`,
    );
  }
  if (lockProblems.length > 0) {
    // Release preparation bumps the version before the release lock exists.
    const message = `${CLAUDE_PLUGIN_LOCK_PATH} ${lockProblems.join("; ")}. Run \`bun run scripts/generate-claude-plugin-lock.ts --source registry\` for a published version; for a release, apply the lock that CI's Build & Checks job attaches.`;
    if (options.check) throw new Error(message);
    console.warn(message);
  }

  return assets;
}

function parseArgs(args: string[]): GeneratePluginAssetsOptions {
  const options: GeneratePluginAssetsOptions = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--check") {
      options.check = true;
      continue;
    }
    if (arg === "--root") {
      const value = args[index + 1];
      if (!value) {
        throw new Error("--root requires a path");
      }
      options.root = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

const scriptPath = process.argv[1] ? resolve(process.argv[1]) : null;
if (scriptPath === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  const assets = await generatePluginAssets(options);
  const action = options.check ? "Validated" : "Generated";
  console.error(`${action} ${assets.length} plugin assets.`);
}

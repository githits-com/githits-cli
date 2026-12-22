import { describe, expect, it } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGENT_PLUGINS_MCP_SCHEMA_URL,
  AGENT_PLUGINS_SCHEMA_URL,
  ANTIGRAVITY_DESCRIPTION,
  ANTIGRAVITY_SUGGESTED_PROMPTS,
  CANONICAL_SKILL_NAMES,
  createPluginAssetInputs,
  generatePluginAssets,
  type PluginPackageJson,
  type PluginServerJson,
  renderAntigravityLogo,
  renderPluginAssets,
} from "./generate-plugin-assets.ts";

const registryKeywords = [
  "githits",
  "context layer",
  "public open-source",
  "open-source code",
  "code search",
  "package documentation",
  "documentation search",
  "package metadata",
  "vulnerabilities",
  "changelogs",
  "dependency graphs",
  "upgrade evidence",
  "implementation examples",
];

const packageJson: PluginPackageJson = {
  name: "githits",
  version: "1.2.3",
  description:
    "The infrastructure layer connecting agents to the open-source ecosystem",
  author: "GitHits",
  homepage: "https://githits.com",
  repository: {
    type: "git",
    url: "git+https://github.com/githits-com/githits-cli.git",
  },
  license: "Apache-2.0",
  keywords: registryKeywords,
};

const serverJson: PluginServerJson = {
  version: "1.2.3",
  remotes: [{ type: "streamable-http", url: "https://mcp.githits.com" }],
  packages: [{ identifier: "githits", version: "1.2.3" }],
  _meta: {
    "io.modelcontextprotocol.registry/publisher-provided": {
      keywords: registryKeywords,
    },
  },
};

/** A minimal valid Claude plugin lock for the fixture version. */
function fixturePluginLock(version: string): string {
  return `${JSON.stringify(
    {
      name: "githits-claude-plugin",
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": {
          name: "githits-claude-plugin",
          dependencies: { githits: version },
        },
        "node_modules/githits": {
          version,
          resolved: `https://registry.npmjs.org/githits/-/githits-${version}.tgz`,
          integrity:
            "sha512-lOlQ7aSocOZWXUThS5DxbAo4HNaTBFKcgfa9QIrxPFFVFrhBfgBfwxCT+qSxPekkNkVt0lKJqyhnw6V2+pSESQ==",
          dependencies: { zod: "^4.0.0" },
        },
        "node_modules/zod": {
          version: "4.0.0",
          resolved: "https://registry.npmjs.org/zod/-/zod-4.0.0.tgz",
          integrity:
            "sha512-lOlQ7aSocOZWXUThS5DxbAo4HNaTBFKcgfa9QIrxPFFVFrhBfgBfwxCT+qSxPekkNkVt0lKJqyhnw6V2+pSESQ==",
        },
      },
    },
    null,
    2,
  )}\n`;
}

const iconFixture =
  '<svg viewBox="0 0 1024 1024"><rect fill="url(#linear-gradient)" width="1024" height="1024"/></svg>\n';

describe("plugin asset generation", () => {
  it("pads and rounds the Antigravity logo, and rejects an unknown icon", () => {
    expect(renderAntigravityLogo(iconFixture)).toBe(
      '<svg viewBox="-102 -102 1228 1228"><rect fill="url(#linear-gradient)" width="1024" height="1024" rx="180"/></svg>\n',
    );
    expect(() => renderAntigravityLogo("<svg/>")).toThrow(
      "no longer matches the Antigravity logo transform",
    );
  });

  it("keeps Antigravity Marketplace copy within the guide's limits", () => {
    expect(ANTIGRAVITY_DESCRIPTION.length).toBeGreaterThanOrEqual(120);
    expect(ANTIGRAVITY_DESCRIPTION.length).toBeLessThanOrEqual(160);
    expect(ANTIGRAVITY_SUGGESTED_PROMPTS.length).toBeLessThanOrEqual(3);
    for (const text of [
      ANTIGRAVITY_DESCRIPTION,
      ...ANTIGRAVITY_SUGGESTED_PROMPTS,
    ]) {
      expect(text).toMatch(/^[\x20-\x7e]+$/);
    }
  });

  it("renders host-specific transports from canonical inputs", () => {
    const inputs = createPluginAssetInputs(packageJson, serverJson, [
      ...CANONICAL_SKILL_NAMES,
    ]);
    const assets = new Map(
      renderPluginAssets(inputs).map((asset) => [asset.path, asset.content]),
    );

    expect(JSON.parse(assets.get(".mcp.json") ?? "{}")).toEqual({
      mcpServers: {
        githits: {
          type: "http",
          url: "https://mcp.githits.com",
        },
      },
    });
    const assetPaths: string[] = [...assets.keys()];
    expect(assetPaths).toContain("mcp.json");
    expect(JSON.parse(assets.get("mcp.json") ?? "{}")).toEqual({
      $schema: AGENT_PLUGINS_MCP_SCHEMA_URL,
      mcpServers: {
        githits: {
          type: "streamable-http",
          url: "https://mcp.githits.com",
        },
      },
    });
    expect(
      JSON.parse(assets.get("gemini-extension.json") ?? "{}").mcpServers,
    ).toEqual({
      githits: {
        httpUrl: "https://mcp.githits.com",
      },
    });
    expect(JSON.parse(assets.get("plugin.json") ?? "{}")).toEqual({
      $schema: AGENT_PLUGINS_SCHEMA_URL,
      name: "githits",
      version: "1.2.3",
      description:
        "The infrastructure layer connecting agents to the open-source ecosystem",
      author: { name: "GitHits" },
      homepage: "https://githits.com",
      repository: "https://github.com/githits-com/githits-cli",
      license: "Apache-2.0",
      keywords: registryKeywords,
    });
    expect(JSON.parse(assets.get("mcp_config.json") ?? "{}")).toEqual(
      expect.objectContaining({
        mcpServers: {
          githits: {
            serverUrl: "https://mcp.githits.com",
          },
        },
      }),
    );
    expect(JSON.parse(assets.get(".codex-plugin/plugin.json") ?? "{}")).toEqual(
      expect.objectContaining({
        name: "githits",
        skills: "./skills/",
        mcpServers: "./.mcp.json",
      }),
    );
    expect(
      JSON.parse(assets.get(".cursor-plugin/plugin.json") ?? "{}"),
    ).toEqual(
      expect.objectContaining({
        name: "githits",
        skills: "skills",
        mcpServers: ".mcp.json",
      }),
    );
    expect(
      JSON.parse(assets.get(".claude-plugin/plugin.json") ?? "{}"),
    ).toEqual(
      expect.objectContaining({
        displayName: "GitHits",
        author: {
          name: "GitHits",
          email: "support@githits.com",
          url: "https://githits.com",
        },
        icon: "githits-icon.svg",
        privacyPolicyUrl: "https://githits.com/legal/privacy-policy/",
        supportUrl: "https://githits.com/support/",
        documentationUrl: "https://githits.com",
        termsOfServiceUrl: "https://githits.com/legal/terms-of-service/",
      }),
    );
  });

  it("points the first-party Claude marketplace at the dependency-free payload", () => {
    const inputs = createPluginAssetInputs(packageJson, serverJson, [
      ...CANONICAL_SKILL_NAMES,
    ]);
    const marketplace = JSON.parse(
      renderPluginAssets(inputs).find(
        (asset) => asset.path === ".claude-plugin/marketplace.json",
      )?.content ?? "{}",
    ) as {
      plugins?: Array<{
        source?: { source?: string; url?: string; path?: string };
      }>;
    };

    expect(marketplace.plugins?.[0]?.source).toEqual({
      source: "git-subdir",
      url: "https://github.com/githits-com/githits-cli.git",
      path: "plugins/claude",
    });
  });

  it.each(["v1.2.3", "01.2.3", "1.2", "1.2.3+build", "1.2.3-"])(
    "rejects a noncanonical CLI version even when the registry agrees: %s",
    (version) => {
      expect(() =>
        createPluginAssetInputs(
          { ...packageJson, version },
          {
            ...serverJson,
            version,
            packages: [{ identifier: "githits", version }],
          },
          [...CANONICAL_SKILL_NAMES],
        ),
      ).toThrow("package.json#version");
    },
  );

  it("rejects release and canonical skill drift", () => {
    expect(() =>
      createPluginAssetInputs(
        packageJson,
        { ...serverJson, version: "1.2.2" },
        [...CANONICAL_SKILL_NAMES],
      ),
    ).toThrow("Root version mismatch");

    expect(() =>
      createPluginAssetInputs(packageJson, serverJson, ["githits-mcp"]),
    ).toThrow("Canonical skill set mismatch");

    expect(() =>
      createPluginAssetInputs(
        { ...packageJson, keywords: ["outdated"] },
        serverJson,
        [...CANONICAL_SKILL_NAMES],
      ),
    ).toThrow("Plugin keyword mismatch");
  });

  it("writes assets and detects stale generated output", async () => {
    const root = await mkdtemp(join(tmpdir(), "githits-plugin-assets-"));
    try {
      await writeFile(join(root, "package.json"), JSON.stringify(packageJson));
      await writeFile(join(root, "server.json"), JSON.stringify(serverJson));
      const manifest = join(root, "crates/githits/Cargo.toml");
      const lock = join(root, "Cargo.lock");
      const host = 'name = "githits"\n# CLI version\n\nversion = "1.2.2"\n';
      const tools = '[[package]]\nname = "githits-tools"\nversion = "1.2.2"\n';
      await mkdir(join(root, "crates/githits"), { recursive: true });
      await writeFile(
        manifest,
        `[package]\n${host}\n[dependencies]\nexample = "1.2.2"\n`,
      );
      const lockSource = `version = 4\n\n${tools}\n[[package]]\n${host}`;
      await writeFile(lock, lockSource.replaceAll("\n", "\r\n"));
      await writeFile(join(root, "LICENSE"), "License fixture\n");
      await writeFile(join(root, "githits-icon.svg"), iconFixture);
      for (const skillName of CANONICAL_SKILL_NAMES) {
        const skillRoot = join(root, "skills", skillName);
        await mkdir(skillRoot, { recursive: true });
        await writeFile(
          join(skillRoot, "SKILL.md"),
          `---\nname: ${skillName}\ndescription: Public skill.\n---\n`,
        );
      }
      await mkdir(join(root, "skills/githits-code/references"));
      await writeFile(
        join(root, "skills/githits-code/references/example.md"),
        "Reference fixture\n",
      );
      const internalSkillRoot = join(
        root,
        ".agents",
        "skills",
        "internal-evals",
      );
      const internalSkillPath = join(internalSkillRoot, "SKILL.md");
      await mkdir(internalSkillRoot, { recursive: true });
      await writeFile(
        internalSkillPath,
        "---\nname: internal-evals\ndescription: Internal skill.\nmetadata:\n  internal: true\n---\n",
      );

      await writeFile(
        join(root, "skills/githits-code/references/cli.md"),
        "Run `npx -y githits@latest`.\n",
      );
      await mkdir(join(root, "plugins/claude"), { recursive: true });
      const pluginLock = join(root, "plugins/claude/package-lock.json");
      await writeFile(pluginLock, fixturePluginLock("1.2.3"));

      await expect(generatePluginAssets({ root, check: true })).rejects.toThrow(
        "crates/githits/Cargo.toml",
      );
      await generatePluginAssets({ root });
      for (const path of [manifest, lock]) {
        await utimes(path, 1, 1);
      }
      await generatePluginAssets({ root });
      for (const path of [manifest, lock]) {
        expect((await stat(path)).mtimeMs).toBe(1000);
      }
      const updated = host.replace("1.2.2", "1.2.3");
      expect(await readFile(manifest, "utf8")).toBe(
        `[package]\n${updated}\n[dependencies]\nexample = "1.2.2"\n`,
      );
      expect(await readFile(lock, "utf8")).toBe(
        lockSource.replace(host, updated).replaceAll("\n", "\r\n"),
      );
      await writeFile(lock, lockSource.replace(host, updated));
      await expect(
        generatePluginAssets({ root, check: true }),
      ).resolves.toHaveLength(34);
      expect(
        await readFile(
          join(root, "plugins/claude/skills/githits-code/references/cli.md"),
          "utf8",
        ),
      ).toBe("Run `npx -y githits@1.2.3`.\n");
      expect(
        await readFile(
          join(root, "skills/githits-code/references/cli.md"),
          "utf8",
        ),
      ).toBe("Run `npx -y githits@latest`.\n");
      expect(
        JSON.parse(
          await readFile(join(root, "plugins/claude/package.json"), "utf8"),
        ).dependencies,
      ).toEqual({ githits: "1.2.3" });
      expect(
        await readFile(join(root, "plugins/claude/README.md"), "utf8"),
      ).toContain("githits 1.2.3 and its 1 locked");
      await writeFile(pluginLock, fixturePluginLock("1.2.2"));
      await expect(generatePluginAssets({ root, check: true })).rejects.toThrow(
        "plugins/claude/package-lock.json must depend only on githits 1.2.3",
      );
      await writeFile(pluginLock, fixturePluginLock("1.2.3"));
      for (const path of [manifest, lock]) {
        const stale = (await readFile(path, "utf8")).replace(updated, host);
        await writeFile(path, stale);
        await expect(
          generatePluginAssets({ root, check: true }),
        ).rejects.toThrow(
          new Error(
            `Generated plugin assets are stale:\n- ${path === lock ? "Cargo.lock" : "crates/githits/Cargo.toml"}`,
          ),
        );
        expect(await readFile(path, "utf8")).toBe(stale);
        await generatePluginAssets({ root });
      }
      const current = await readFile(manifest, "utf8");
      for (const invalid of [
        current.replace('version = "1.2.3"', "version.workspace = true"),
        current
          .replace('version = "1.2.3"', "")
          .concat('\n[workspace.package]\nversion = "1.2.3"\n'),
      ]) {
        await writeFile(manifest, invalid);
        await expect(generatePluginAssets({ root })).rejects.toThrow(
          "Expected one githits package version in crates/githits/Cargo.toml",
        );
      }
      await writeFile(manifest, current);
      await writeFile(lock, lockSource + `\n[[package]]\n${host}`);
      await expect(generatePluginAssets({ root })).rejects.toThrow(
        "Expected one githits package version in Cargo.lock",
      );
      await writeFile(lock, lockSource.replace(host, updated));
      expect(
        await readFile(
          join(
            root,
            "plugins/claude/skills/githits-code/references/example.md",
          ),
          "utf8",
        ),
      ).toBe("Reference fixture\n");

      const copiedSkillPath = join(
        root,
        "plugins/claude/skills/githits-mcp/SKILL.md",
      );
      await writeFile(copiedSkillPath, "stale\n");
      await expect(generatePluginAssets({ root, check: true })).rejects.toThrow(
        "- plugins/claude/skills/githits-mcp/SKILL.md",
      );
      await generatePluginAssets({ root });
      expect(await readFile(copiedSkillPath, "utf8")).toBe(
        await readFile(join(root, "skills/githits-mcp/SKILL.md"), "utf8"),
      );

      const unwantedPath = join(root, "plugins/claude/bun.lock");
      await writeFile(unwantedPath, "{}\n");
      await expect(generatePluginAssets({ root, check: true })).rejects.toThrow(
        "Unexpected files in plugins/claude:\nplugins/claude/bun.lock",
      );
      await rm(unwantedPath);

      const antigravityRules = join(root, "plugins/antigravity/rules");
      await mkdir(antigravityRules, { recursive: true });
      await writeFile(join(antigravityRules, "AGENTS.md"), "rule\n");
      await expect(generatePluginAssets({ root, check: true })).rejects.toThrow(
        "Unexpected files in plugins/antigravity:\nplugins/antigravity/rules/AGENTS.md",
      );
      await rm(antigravityRules, { recursive: true });

      await writeFile(join(root, ".mcp.json"), "{}\n");
      await expect(generatePluginAssets({ root, check: true })).rejects.toThrow(
        "- .mcp.json",
      );

      await generatePluginAssets({ root });
      expect(await readFile(join(root, ".mcp.json"), "utf8")).toContain(
        "https://mcp.githits.com",
      );

      await writeFile(
        internalSkillPath,
        "---\nname: internal-evals\ndescription: Internal skill.\n---\n",
      );
      await expect(generatePluginAssets({ root })).rejects.toThrow(
        "must set metadata.internal: true",
      );

      await writeFile(
        internalSkillPath,
        "---\nname: internal-evals\ndescription: Internal skill.\nmetadata:\n  internal: true\n---\n",
      );
      await writeFile(
        join(root, "skills", "githits-code", "SKILL.md"),
        "---\nname: githits-code\ndescription: Public skill.\nmetadata:\n  internal: true\n---\n",
      );
      await expect(generatePluginAssets({ root })).rejects.toThrow(
        "is in the public skill allow-list",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

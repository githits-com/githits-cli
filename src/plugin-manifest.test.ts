import { describe, expect, it } from "bun:test";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { pinClaudeSkillText } from "../scripts/claude-plugin-lock.js";
import { GITHITS_SKILL_CATALOG } from "./commands/init/guidance-assets.js";

describe("plugin manifest wiring", () => {
  const root = join(import.meta.dir, "..");

  it("points the first-party Claude marketplace at the dependency-free payload", async () => {
    const marketplacePath = join(root, ".claude-plugin", "marketplace.json");
    const contents = await readFile(marketplacePath, "utf8");
    const parsed = JSON.parse(contents) as {
      plugins?: Array<{
        name?: string;
        source?: { source?: string; url?: string; path?: string };
      }>;
    };

    const githitsPlugin = parsed.plugins?.find(
      (plugin) => plugin.name === "githits",
    );
    expect(githitsPlugin).toBeDefined();
    expect(githitsPlugin?.source).toEqual({
      source: "git-subdir",
      url: "https://github.com/githits-com/githits-cli.git",
      path: "plugins/claude",
    });
  });

  it("ships a self-contained Claude payload with canonical skill bytes", async () => {
    const payloadRoot = join(root, "plugins", "claude");
    const paths = (await readdir(payloadRoot, { recursive: true })).map(
      (path) => path.replaceAll("\\", "/"),
    );
    const files: string[] = [];
    for (const path of paths) {
      const stats = await lstat(join(payloadRoot, path));
      expect(stats.isSymbolicLink()).toBe(false);
      if (stats.isFile()) files.push(path);
    }
    const skills = (await readdir(join(root, "skills"), { recursive: true }))
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => path.endsWith(".md"))
      .map((path) => `skills/${path}`);
    const copiedPaths = [
      ".claude-plugin/plugin.json",
      ".mcp.json",
      "LICENSE",
      "githits-icon.svg",
      ...skills,
    ];
    expect(files.sort()).toEqual(
      [...copiedPaths, "README.md", "package.json", "package-lock.json"].sort(),
    );
    const { version } = JSON.parse(
      await readFile(join(root, "package.json"), "utf8"),
    ) as { version: string };
    for (const path of copiedPaths) {
      const source = await readFile(join(root, path), "utf8");
      // Claude's skill copies run the CLI pinned to this release.
      expect(await readFile(join(payloadRoot, path), "utf8")).toBe(
        path.startsWith("skills/")
          ? pinClaudeSkillText(source, version)
          : source,
      );
    }
    expect(
      JSON.parse(await readFile(join(payloadRoot, "package.json"), "utf8"))
        .dependencies,
    ).toEqual({ githits: version });
    const readme = await readFile(join(payloadRoot, "README.md"), "utf8");
    expect(readme.trim().split(/\s+/).length).toBeGreaterThanOrEqual(40);
  });

  it("keeps generated host manifest versions aligned", async () => {
    const packageJson = JSON.parse(
      await readFile(join(root, "package.json"), "utf8"),
    ) as { version?: string };
    const manifestPaths = [
      [".plugin", "plugin.json"],
      [".claude-plugin", "plugin.json"],
      [".codex-plugin", "plugin.json"],
      [".cursor-plugin", "plugin.json"],
      ["gemini-extension.json"],
      ["plugin.json"],
      ["plugins", "antigravity", "plugin.json"],
      [".antigravity-plugin", "plugin.json"],
    ];

    for (const parts of manifestPaths) {
      const manifest = JSON.parse(
        await readFile(join(root, ...parts), "utf8"),
      ) as { version?: string };
      expect(manifest.version).toBe(packageJson.version);
    }
  });

  it("uses MCP registry keywords across generated plugin manifests", async () => {
    const serverJson = JSON.parse(
      await readFile(join(root, "server.json"), "utf8"),
    ) as {
      _meta?: {
        "io.modelcontextprotocol.registry/publisher-provided"?: {
          keywords?: string[];
        };
      };
    };
    const keywords =
      serverJson._meta?.["io.modelcontextprotocol.registry/publisher-provided"]
        ?.keywords;

    for (const parts of [
      [".plugin", "plugin.json"],
      [".claude-plugin", "plugin.json"],
      [".codex-plugin", "plugin.json"],
      [".cursor-plugin", "plugin.json"],
      ["plugin.json"],
      ["plugins", "antigravity", "plugin.json"],
    ]) {
      const manifest = JSON.parse(
        await readFile(join(root, ...parts), "utf8"),
      ) as { keywords?: string[] };
      expect(manifest.keywords).toEqual(keywords);
    }

    const marketplace = JSON.parse(
      await readFile(join(root, ".claude-plugin", "marketplace.json"), "utf8"),
    ) as { plugins?: Array<{ keywords?: string[] }> };
    expect(marketplace.plugins?.[0]?.keywords).toEqual(keywords);
  });

  it("declares the shared skills and host-specific MCP configs", async () => {
    const codexManifest = JSON.parse(
      await readFile(join(root, ".codex-plugin", "plugin.json"), "utf8"),
    ) as { skills?: string; mcpServers?: string };
    expect(codexManifest.skills).toBe("./skills/");
    expect(codexManifest.mcpServers).toBe("./.mcp.json");

    const cursorManifest = JSON.parse(
      await readFile(join(root, ".cursor-plugin", "plugin.json"), "utf8"),
    ) as { skills?: string; mcpServers?: string };
    expect(cursorManifest.skills).toBe("skills");
    expect(cursorManifest.mcpServers).toBe(".mcp.json");
  });

  it("provides the shared Agent Plugins and Antigravity manifest", async () => {
    const manifest = JSON.parse(
      await readFile(join(root, "plugin.json"), "utf8"),
    ) as { name?: string };

    expect(manifest).toEqual(
      expect.objectContaining({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: "githits",
      }),
    );
  });

  it("ships an Antigravity Marketplace payload with canonical skill bytes", async () => {
    const payloadRoot = join(root, "plugins", "antigravity");
    const paths = (await readdir(payloadRoot, { recursive: true })).map(
      (path) => path.replaceAll("\\", "/"),
    );
    const files: string[] = [];
    for (const path of paths) {
      const stats = await lstat(join(payloadRoot, path));
      expect(stats.isSymbolicLink()).toBe(false);
      if (stats.isFile()) files.push(path);
    }
    const skills = (await readdir(join(root, "skills"), { recursive: true }))
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => path.endsWith(".md"))
      .map((path) => `skills/${path}`);
    expect(files.sort()).toEqual(
      [
        "LICENSE",
        "README.md",
        "assets/logo.svg",
        "mcp_config.json",
        "plugin.json",
        ...skills,
      ].sort(),
    );
    for (const path of ["LICENSE", ...skills]) {
      expect(await readFile(join(payloadRoot, path), "utf8")).toBe(
        await readFile(join(root, path), "utf8"),
      );
    }

    const manifest = JSON.parse(
      await readFile(join(payloadRoot, "plugin.json"), "utf8"),
    ) as Record<string, unknown>;
    // Fields the Antigravity Marketplace requires to list a plugin.
    for (const field of [
      "name",
      "displayName",
      "description",
      "version",
      "logo",
      "suggestedPrompts",
      "author",
    ]) {
      expect(manifest[field], field).toBeTruthy();
    }
    expect(manifest.$schema).toBe(
      "https://antigravity.google/schemas/v1/plugin.json",
    );
    expect(manifest.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(manifest.logo).toBe("assets/logo.svg");

    const serverJson = JSON.parse(
      await readFile(join(root, "server.json"), "utf8"),
    ) as { remotes?: Array<{ type?: string; url?: string }> };
    const remote = serverJson.remotes?.find(
      (entry) => entry.type === "streamable-http",
    )?.url;
    expect(
      JSON.parse(await readFile(join(payloadRoot, "mcp_config.json"), "utf8")),
    ).toEqual({ mcpServers: { githits: { serverUrl: remote } } });
    expect(await readFile(join(root, "mcp_config.json"), "utf8")).toBe(
      await readFile(join(payloadRoot, "mcp_config.json"), "utf8"),
    );
  });

  it("gives direct Antigravity installs the Marketplace manifest", async () => {
    const payload = JSON.parse(
      await readFile(
        join(root, "plugins", "antigravity", "plugin.json"),
        "utf8",
      ),
    ) as Record<string, unknown>;
    const direct = JSON.parse(
      await readFile(join(root, ".antigravity-plugin", "plugin.json"), "utf8"),
    ) as Record<string, unknown>;
    // Antigravity resolves the logo against the repository root here.
    expect(direct).toEqual({
      ...payload,
      logo: "plugins/antigravity/assets/logo.svg",
    });
    expect((await lstat(join(root, String(direct.logo)))).isFile()).toBe(true);
  });

  it("uses only the canonical root skill tree", async () => {
    const skillEntries = await readdir(join(root, "skills"), {
      withFileTypes: true,
    });
    expect(
      skillEntries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort(),
    ).toEqual([
      "githits-code",
      "githits-mcp",
      "githits-onboarding",
      "githits-package",
    ]);

    for (const legacyPath of [join(root, "commands")]) {
      try {
        const entries = await readdir(legacyPath, {
          recursive: true,
          withFileTypes: true,
        });
        expect(entries.filter((entry) => entry.isFile())).toEqual([]);
      } catch (error) {
        expect((error as NodeJS.ErrnoException).code).toBe("ENOENT");
      }
    }
  });

  it("keeps the runtime guidance catalog in parity with packaged skills", async () => {
    const packagedSkills = (
      await readdir(join(root, "skills"), { withFileTypes: true })
    )
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    const runtimeSkills: string[] = GITHITS_SKILL_CATALOG.map(
      (skill) => skill.name,
    ).sort();

    expect(runtimeSkills).toEqual(packagedSkills);
    expect(runtimeSkills).toEqual([
      "githits-code",
      "githits-mcp",
      "githits-onboarding",
      "githits-package",
    ]);
  });

  it("shares repository guidance through host symlinks", async () => {
    for (const filename of ["CLAUDE.md", "GEMINI.md"]) {
      const path = join(root, filename);
      expect((await lstat(path)).isSymbolicLink()).toBe(true);
      expect(await readlink(path)).toBe("AGENTS.md");
    }
  });
});

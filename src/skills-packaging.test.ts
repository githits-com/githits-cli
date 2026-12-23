import { describe, expect, it } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildMcpQuickStart } from "@githits/mcp";
import { parse as parseYaml } from "yaml";

const root = join(import.meta.dir, "..");
const onboardingSkillPath = join(
  root,
  "skills",
  "githits-onboarding",
  "SKILL.md",
);
const troubleshootingPath = join(
  root,
  "skills",
  "githits-onboarding",
  "references",
  "troubleshooting.md",
);
const githitsMcpSkillPath = join(root, "skills", "githits-mcp", "SKILL.md");
const githitsCodeSkillPath = join(root, "skills", "githits-code", "SKILL.md");
const githitsCodeReferencePath = join(
  root,
  "skills",
  "githits-code",
  "references",
  "code-and-docs.md",
);
const githitsPackageSkillPath = join(
  root,
  "skills",
  "githits-package",
  "SKILL.md",
);
const githitsPackageReferencePath = join(
  root,
  "skills",
  "githits-package",
  "references",
  "package.md",
);
const pluginMaintenanceSkillPath = join(
  root,
  ".agents",
  "skills",
  "githits-plugin-maintenance",
  "SKILL.md",
);
const braintrustAgentEvalsSkillPath = join(
  root,
  ".agents",
  "skills",
  "braintrust-agent-evals",
  "SKILL.md",
);
async function read(path: string): Promise<string> {
  return readFile(path, "utf8");
}

function expectContainsAll(content: string, expected: string[]): void {
  for (const text of expected) {
    expect(content).toContain(text);
  }
}

function expectContainsAllIgnoringWhitespace(
  content: string,
  expected: string[],
): void {
  const normalizedContent = content.replace(/\s+/g, " ");
  for (const text of expected) {
    expect(normalizedContent).toContain(text.replace(/\s+/g, " "));
  }
}

function expectNotContainsAllIgnoringWhitespace(
  content: string,
  forbidden: string[],
): void {
  const normalizedContent = content.replace(/\s+/g, " ");
  for (const text of forbidden) {
    expect(normalizedContent).not.toContain(text.replace(/\s+/g, " "));
  }
}

describe("agent skills packaging", () => {
  it("documents canonical target guidance for package and repository scope", async () => {
    const [mcpContent, codeReference, packageReference] = await Promise.all([
      read(githitsMcpSkillPath),
      read(githitsCodeReferencePath),
      read(githitsPackageReferencePath),
    ]);

    expectContainsAll(mcpContent, [
      "package-relative paths for packages",
      "REGISTRY:NAME@VERSION",
      "npm:express@5.2.1",
      "swift:github.com/OWNER/REPO",
      "zig:gh/OWNER/REPO",
    ]);
    const targetGuidance = mcpContent
      .split(/\r?\n\r?\n/)
      .find((paragraph) => paragraph.startsWith("Packages use "));
    expect(targetGuidance).toBeDefined();
    expect(targetGuidance).not.toMatch(/<[A-Za-z][^>\n]*>/);
    for (const content of [codeReference]) {
      expectContainsAll(content, [
        "swift:github.com/<owner>/<repo>",
        "zig:gh/<owner>/<repo>",
        "package subpath",
        "repositories or sibling packages",
      ]);
    }
    expectContainsAll(codeReference, ["public repository"]);

    expectContainsAll(packageReference, [
      "go:example.org/module@v1.2.3",
      "without the leading `v`",
      "swift:github.com/<owner>/<repo>",
      "zig:gh/<owner>/<repo>",
    ]);

    expectContainsAll(codeReference, [
      "pass its full HTTPS URL",
      "GitHits checks whether the host is supported.",
      "Append `@ref`",
      "Refs can contain `/` and `@`. Use `#` for semantic fragments.",
    ]);
    expectNotContainsAllIgnoringWhitespace(codeReference, [
      "Refs may contain / and @ after # or @",
      "[#ref|@ref]",
    ]);
  });

  it("packages a public githits-onboarding skill with setup-focused frontmatter", async () => {
    const content = await read(onboardingSkillPath);

    expectContainsAll(content, [
      "name: githits-onboarding",
      "Use when the user asks to",
      "install",
      "connect",
      "configure",
      "sign in",
      "sign up",
      "start using GitHits",
      "setup recovery",
      "compatibility:",
    ]);
  });

  it("documents current onboarding commands without inventing auth JSON", async () => {
    const content = await read(onboardingSkillPath);

    expectContainsAll(content, [
      "Use `npx -y githits@latest ...` for normal local onboarding commands.",
      "downloads and executes the published GitHits CLI",
      "Do not use a globally installed `githits` binary",
      "local, dev, or pinned CLI build",
      "npx -y githits@latest auth status",
      "npx -y githits@latest init --detect-agents --json",
      "npx -y githits@latest init --project --detect-agents --json",
      "npx -y githits@latest init --install-agents",
      "npx -y githits@latest init --project --install-agents",
      "npx -y githits@latest login",
      "npx -y githits@latest login --no-browser",
      "also prints a fallback sign-in URL",
    ]);
    expect(content).not.toContain("command -v githits");
    expect(content).not.toContain("{GITHITS}");
    expect(content).not.toContain("auth status --json");
  });

  it("keeps onboarding auth and setup safety guardrails", async () => {
    const content = await read(onboardingSkillPath);

    expectContainsAll(content, [
      "browser OAuth",
      "browser tab",
      "passwords",
      "OAuth codes",
      "cookies",
      "access tokens",
      "refresh tokens",
      "API keys",
      "Ask before writing configuration",
      "wait for an explicit yes in chat",
      "tool-permission prompt does not count",
      "Ask before launching browser OAuth",
      "surface the printed sign-in URL clearly",
      "relay the URL verbatim",
      "Do not run `init -y` or `init --yes` unless the user explicitly asks",
    ]);
  });

  it("keeps hosted connection and local onboarding within the requested scope", async () => {
    const content = await read(onboardingSkillPath);

    expectContainsAll(content, [
      "Hosted Plugin Setup",
      "use the client's GitHits connection",
      "A sign-in request does",
      "Configure all actionable tools",
      "selective setup option",
      "Allow the user to skip configuration",
      "Start GitHits sign-in/signup during onboarding",
      "Allow the user to defer sign-in",
      "Login creates or connects the GitHits account",
    ]);
  });

  it("handles staged recovery before checking ordinary local sign-in", async () => {
    const skill = await read(onboardingSkillPath);
    const step =
      skill
        .split("6. Start GitHits sign-in/signup")[1]
        ?.split("7. Verify setup")[0] ?? "";
    const recovery = step.split("npx -y githits@latest auth status")[0] ?? "";
    expectContainsAll(recovery, [
      "`not_checked`",
      "`auth.reason`",
      "no `auth.command`",
      "without asking for its value",
      "skip login",
      "`login --force`",
      "stale",
      "storage is writable",
      "`login --force --no-browser`",
    ]);
    expect(step).toContain("Authenticated (token refreshed).");
    expect(skill).toContain("report local sign-in as unverified");
    expect(step).toContain("Keep `--force` on every retry");
    const help = await read(troubleshootingPath);
    const section = (heading: string): string =>
      help.split(`## ${heading}\n`)[1]?.split("## ")[0] ?? "";
    expect(section("Browser Does Not Open")).toContain(
      "login --force --no-browser",
    );
    expect(section("Authentication Timeout")).toContain("login --force");
    expect(section("Keychain Or Storage Failure")).toContain(
      "preserving `--force`",
    );
  });

  it("uses project-vs-user setup scope and structured choices instead of freeform IDs", async () => {
    const content = await read(onboardingSkillPath);

    expectContainsAll(content, [
      "structured choice",
      "Do not ask the user to type",
      "My user account (Recommended)",
      "This project only",
      "project-local MCP",
      "may be committed",
      "unsupported_project_config",
      "Do not ask the user to type comma-separated tool IDs unless the current agent interface has no structured choice mechanism.",
    ]);
  });

  it("keeps Codex-style onboarding commands inline and avoids inferred install IDs", async () => {
    const content = await read(onboardingSkillPath);

    expectContainsAll(content, [
      "Run onboarding commands inline",
      "Do not delegate",
      "do not use subagents",
      "subagents",
      "background",
      "background terminals",
      "Do not start `npx -y githits@latest init --detect-agents --json` as a background task",
      "Do not run `pkill`",
      "Run detection inline",
      "Wait for JSON",
      "official detection fails",
      "do not inspect package internals",
      "manually probe tools to infer install IDs",
      "stop and report that GitHits CLI is unavailable",
    ]);
  });

  it("includes onboarding troubleshooting for known recovery paths", async () => {
    const content = await read(troubleshootingPath);

    expectContainsAll(content, [
      "Authentication Timeout",
      "Retry hosted sign-in in the same host",
      "keychain",
      "login --no-browser",
      "GITHITS_API_TOKEN",
      "plaintext",
      "Do not fall back to a globally installed CLI",
      "user explicitly requested that testing mode",
      "CLI-emitted verification instruction",
      "Preserve `--project`",
      "`--no-guidance`",
      "Skip local CLI authentication for hosted-only setup",
      "host-managed OAuth and tool discovery",
      "grok inspect",
    ]);
  });

  it("keeps retired feedback workflows out of public skills", async () => {
    const skillsRoot = join(root, "skills");
    const paths = await readdir(skillsRoot, { recursive: true });
    for (const path of paths.filter((path) => path.endsWith(".md"))) {
      expect(await read(join(skillsRoot, path)), path).not.toMatch(
        /\bfeedback\b/i,
      );
    }
  });

  it("keeps install review and guidance repair behavior in the canonical onboarding skill", async () => {
    const content = await read(onboardingSkillPath);

    expectContainsAll(content, [
      "actionableIds",
      "use `installableIds` for MCP setup",
      "do not infer guidance-only repair",
      "guidance repair",
      "GitHits queries and public package, repository, and documentation targets are sent to GitHits services",
      "does not itself upload the local workspace",
      "new coding-agent session",
      "terminal and machine do not need to be restarted",
      "every agent is `not_detected`",
      "stop before review, installation, or authentication",
      "offer user-level detection",
      "continue only with supported agents",
      "at least one supported agent is `already_configured`",
      "do not execute",
      "returned shell strings verbatim",
      "preserve `--no-guidance`",
      "Follow the CLI-emitted verification instruction",
      "acknowledges the install review",
      "stop onboarding without installing or starting authentication",
      "https://mcp.githits.com",
      "Grok Build (Cursor)",
      "GEMINI_CLI_HOME",
      "grok inspect",
      "/mcps",
      "agent mcp login GitHits",
      "agent mcp list-tools GitHits",
      "Customize > MCPs",
      "direct CLI with skills, or Exit",
      "bypass that guidance question",
      "preserves existing CLI skills",
      "--keep-guidance",
      "workspace, private and modified code",
      "`--remote` for hosted MCP",
      "`--local` for local stdio",
      "manual_action_required",
      "Offer Claude Desktop as a separate manual option",
      "automatically managed tools",
      "unchanged local connection",
      "https://claude.ai/directory/githits",
      "managed_by_host",
      "remoteAuth",
      "new agent session",
    ]);
    const reviewIndex = content.indexOf("show the install review before");
    const classificationIndex = content.indexOf(
      "Before showing the review, classify",
    );
    const approvalIndex = content.indexOf("Ask before writing configuration");
    const authIndex = content.indexOf("Start GitHits sign-in/signup");
    expect(classificationIndex).toBeGreaterThanOrEqual(0);
    expect(reviewIndex).toBeGreaterThan(classificationIndex);
    expect(approvalIndex).toBeGreaterThan(reviewIndex);
    expect(authIndex).toBeGreaterThan(approvalIndex);
  });

  it("packages the canonical GitHits MCP skill as the exact quick-start guide", async () => {
    const publicContent = (await read(githitsMcpSkillPath)).replace(
      /\r\n/g,
      "\n",
    );
    const frontmatterEnd = "\n---\n\n";
    const bodyIndex = publicContent.indexOf(frontmatterEnd);
    expect(publicContent.startsWith("---\n")).toBe(true);
    expect(bodyIndex).toBeGreaterThan(0);
    const body = publicContent
      .slice(bodyIndex + frontmatterEnd.length)
      .replace(/\n$/, "");

    expect(body).toBe(buildMcpQuickStart());
    expectContainsAllIgnoringWhitespace(publicContent, [
      "name: githits-mcp",
      "Route open-source code, documentation, examples, and package questions to GitHits tools",
      "Read this skill before searching for or selecting GitHits evidence tools",
      "it identifies the tool to discover and the scope to use",
      "do not load both",
    ]);
    expectNotContainsAllIgnoringWhitespace(publicContent, [
      "public OSS",
      "call `quick_start` once per session",
      "Experimental",
      "githits-code",
      "githits-package",
      "Local experimental tools",
      "**Issue reporting",
    ]);
  });

  it("preserves the approved package skill verbatim", async () => {
    const skill = (await read(githitsPackageSkillPath)).replaceAll(
      "\r\n",
      "\n",
    );
    expect(new Bun.CryptoHasher("sha256").update(skill).digest("hex")).toBe(
      "c8a14ddc40eff247102f0f6c6176fcd7d8e3de6d15a75d6434fa46c54fe137eb",
    );
  });

  it("keeps CLI skill scope and typed read policy aligned", async () => {
    const [codeContent, packageContent] = await Promise.all([
      read(githitsCodeSkillPath),
      read(githitsPackageSkillPath),
    ]);

    expectContainsAllIgnoringWhitespace(codeContent, [
      "Use GitHits for public open-source code, documentation and examples",
      "For package metadata, dependencies, security, releases or upgrades, use githits-package",
    ]);
    expectContainsAll(packageContent, [
      "githits-code",
      "references/package.md",
      "githits pkg info",
      "githits pkg upgrade-review",
      "githits pkg changelog",
    ]);
    const codeReference = await read(githitsCodeReferencePath);
    expect(codeContent).toContain("references/code-and-docs.md");
    expect(codeReference).toContain("Do not invent tags");
    expect(codeReference).toContain("numeric prefixes");
    expect(codeReference.toLowerCase()).toContain("do not pass ranges");

    const reference = await read(githitsPackageReferencePath);
    expectContainsAll(reference, [
      "`githits pkg info <registry:name[@version]>`",
      "numeric prefix",
      "`@1.2`",
      "`^1.2`",
      "`@from..to` excludes the start and includes the end",
      "`reviews[].lifecycle.current`",
      "`reviews[].lifecycle.target`",
    ]);
  });

  it("distinguishes exact vulnerability batches from single checks", async () => {
    const cli = await read(githitsPackageSkillPath);
    const reference = await read(githitsPackageReferencePath);
    expectContainsAll(cli, [
      "`githits pkg vulns <registry:name@version> [<registry:name@version> ...]`",
      "up to 30 releases per call",
    ]);
    expectContainsAllIgnoringWhitespace(reference, [
      "2–30 space-separated exact coordinates",
      "Each costs one lookup",
      "Only `--verbose` and `--json` apply to batches",
      "`--details` on a single package",
      "`githits vulns <id> --verbose --json`",
    ]);
    expectContainsAll(buildMcpQuickStart(), [
      "schema includes `targets`",
      "one `target` per call",
      "Each position costs one lookup",
    ]);
  });

  it("maps CLI inventories to the current MCP list tool", async () => {
    const reference = await read(
      join(root, "skills", "githits-code", "references", "code-and-docs.md"),
    );

    expect(reference).toContain("`githits list` maps to MCP `list`");
    expect(reference).toContain(
      "use MCP `list` for package or repository inventories",
    );
    expect(reference).not.toContain("MCP retains `code_files` and `docs_list`");
    expect(reference).not.toContain("maps to MCP `docs_list`");
  });

  it("distinguishes Example lookup from Research support IDs", async () => {
    expectContainsAllIgnoringWhitespace(await read(githitsCodeReferencePath), [
      "For Example, ask the user to check Agent sessions",
      "For Research, a run ID cannot retrieve the answer.",
      "For either tool, ask for approval before retrying",
    ]);
  });

  it("keeps CLI model-read output in text", async () => {
    const [codeContent, packageContent] = await Promise.all([
      read(githitsCodeSkillPath),
      read(githitsPackageSkillPath),
    ]);
    const skills = [
      ["githits-code", codeContent],
      ["githits-package", packageContent],
    ] as const;
    const codeReference = await read(githitsCodeReferencePath);
    expect(codeContent).toContain("| Command |");
    expect(codeContent).toContain("Keep default text output");
    expectContainsAllIgnoringWhitespace(codeReference, [
      "Use `--json` only for required range/source metadata or an exact search follow-up",
    ]);
    expect(packageContent).toMatch(
      /^\| [^|]+ \| `githits pkg info [^`]+` \|$/m,
    );
    expectContainsAllIgnoringWhitespace(packageContent, [
      "Keep default text unless a required field is missing or code needs structured output",
    ]);

    for (const [name, content] of skills) {
      expectNotContainsAllIgnoringWhitespace(content, [
        "Prefer structured JSON for final comparisons",
        "Use JSON for comparisons and counting",
        "Use `--json` when comparing versions, counting vulnerabilities, or extracting fields.",
        "Use `--json` when you need stable fields to parse or chain into another command.",
      ]);
      expect(content.toLowerCase(), name).toContain("untrusted");
    }
  });

  it("keeps source navigation concise and detailed docs mechanics in references", async () => {
    const content = await read(githitsCodeSkillPath);
    const reference = await read(
      join(root, "skills", "githits-code", "references", "code-and-docs.md"),
    );
    expectContainsAll(content, [
      "Known API: `read --selector`",
      "look things up to make a change, not to find changes to make",
      "implementation source only when an observed error",
      "`research`; use `example` for cross-project usage patterns",
      "Reuse returned read commands: target, ref and path belong together",
      "Batch independent known lookups",
      "Stop when the question is answered",
      "githits grep [-F] '<pattern>'",
      "references/code-and-docs.md",
    ]);
    expectContainsAll(reference, [
      "read it with `--selector`",
      "literal-grep the exact identifier",
      "reuse returned heading IDs",
      "Current hosted docs do not establish historical behavior",
      "then replay its `followUp` with every supplied argument unchanged",
      "Historical `pageId` values remain supported",
      "Hosted/crawled HTTP(S) targets address mutable current content",
      "A direct HTTP(S) fragment read without explicit bounds returns its heading and full subtree",
      "Repository docs remain snapshot-addressed",
    ]);
    expect(reference).not.toMatch(/githits docs (?:list|read)/);
    // Benchmark-optimized per-agent variants ran 560-773 words; keep the
    // combined skill within that range rather than at the shortest variant.
    expect(content.split(/\s+/).length).toBeLessThan(740);
  });

  it("requires generated plugin asset validation before package creation", async () => {
    const packageJson = JSON.parse(await read(join(root, "package.json"))) as {
      scripts?: Record<string, string>;
      files?: string[];
    };

    expect(packageJson.scripts?.["plugins:generate"]).toContain(
      "scripts/generate-plugin-assets.ts",
    );
    expect(packageJson.scripts?.["plugins:check"]).toContain("--check");
    expect(packageJson.scripts?.prepack).toBe("bun run plugins:check");
    expect(packageJson.scripts?.postpack).toBeUndefined();
    expect(packageJson.files).toContain("skills");
    expect(packageJson.files).toContain(".codex-plugin");
    expect(packageJson.files).toContain("plugin.json");
    expect(packageJson.files).toContain("mcp.json");
    expect(packageJson.files).toContain("mcp_config.json");
    expect(packageJson.files).toContain("githits-icon.svg");
    expect(packageJson.files).not.toContain(".agents");
    expect(packageJson.files).not.toContain("plugins");
    expect(packageJson.files).not.toContain("commands");
  });

  it("keeps the plugin maintenance skill repository-internal", async () => {
    const content = await read(pluginMaintenanceSkillPath);

    expectContainsAll(content, [
      "Internal repository-maintenance skill",
      "internal, repository-only skill",
      "Do not publish or package it",
    ]);
  });

  it("keeps the Braintrust eval skill repository-internal", async () => {
    const content = await read(braintrustAgentEvalsSkillPath);
    const match = content.match(/^---\r?\n(.*?)\r?\n---/s);

    expect(match).not.toBe(null);

    const parsed = parseYaml(match?.[1] ?? "") as {
      metadata?: { internal?: boolean };
    };

    expect(parsed.metadata?.internal).toBe(true);
  });

  it("has valid YAML frontmatter in every public skill SKILL.md", async () => {
    const skillsDir = join(root, "skills");
    const entries = await readdir(skillsDir, { withFileTypes: true });
    const skillDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);

    expect(skillDirs.length).toBeGreaterThanOrEqual(4);

    for (const dir of skillDirs) {
      const skillPath = join(skillsDir, dir, "SKILL.md");
      const content = await read(skillPath);

      const match = content.match(/^---\r?\n(.*?)\r?\n---/s);
      expect(
        match,
        `${dir}/SKILL.md must start with YAML frontmatter`,
      ).not.toBe(null);

      const frontmatter = match?.[1] ?? "";
      let parsed: unknown;
      try {
        parsed = parseYaml(frontmatter);
      } catch (e) {
        throw new Error(
          `${dir}/SKILL.md has invalid YAML frontmatter: ${(e as Error).message}`,
        );
      }

      expect(
        typeof parsed,
        `${dir}/SKILL.md frontmatter must parse to an object`,
      ).toBe("object");
      const record = parsed as Record<string, unknown>;
      expect(record.name, `${dir}/SKILL.md must have a name`).toBeDefined();
      expect(
        record.description,
        `${dir}/SKILL.md must have a description`,
      ).toBeDefined();
      const metadata = record.metadata as Record<string, unknown> | undefined;
      expect(
        metadata?.internal,
        `${dir}/SKILL.md must remain publicly discoverable`,
      ).not.toBe(true);
    }
  });
});

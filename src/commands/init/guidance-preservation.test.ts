import { describe, expect, it } from "bun:test";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSystemServiceImpl } from "../../services/filesystem-service.js";
import type { ManagedBlockSetup, SkillSetup } from "./agent-definitions.js";
import {
  GITHITS_GUIDANCE_BLOCK as body,
  GITHITS_CLI_GUIDANCE_BLOCK as cliBody,
  GITHITS_CLI_VSCODE_INSTRUCTIONS_HEADER as cliVscodeHeader,
  GITHITS_SKILL_SOURCE_PATHS,
  GITHITS_GUIDANCE_MARKER as marker,
  GITHITS_VSCODE_INSTRUCTIONS_HEADER as vscodeHeader,
} from "./guidance-assets.js";
import { isCliGuidanceBody } from "./guidance-block.js";
import { unprotectedGuidance } from "./guidance-paths.js";
import {
  executeManagedBlockSetup,
  executeManagedBlockUninstall,
  executeSkillSetup,
  executeSkillUninstall,
  mergeManagedBlock,
  removeManagedBlock,
} from "./setup-handlers.js";

describe("instruction preservation", () => {
  for (const eol of ["\n", "\r\n"]) {
    it(`round-trips an orphan and hard breaks with ${JSON.stringify(eol)}`, () => {
      const original = [
        "\uFEFFBefore  ",
        "",
        "",
        marker,
        "Keep me  ",
        "\t",
      ].join(eol);
      const installed = mergeManagedBlock(original, marker, body);
      if (installed.status !== "added") throw new Error(installed.status);
      expect(installed.content).toBe(
        original.replace(
          marker,
          [marker, body.replaceAll("\n", eol), marker, marker].join(eol),
        ),
      );
      expect(mergeManagedBlock(installed.content, marker, body).status).toBe(
        "already_configured",
      );
      expect(removeManagedBlock(installed.content, marker)).toEqual({
        status: "removed",
        content: original,
      });
    });
    it(`updates only the pair with ${JSON.stringify(eol)}`, () => {
      const original = [
        "\uFEFFBefore  ",
        "",
        "",
        "Paragraph",
        "",
        marker,
        "old",
        marker,
        "---",
        "End  ",
        "\t",
      ].join(eol);
      const result = mergeManagedBlock(original, marker, body);
      if (result.status !== "updated") throw new Error(result.status);
      expect(result.content).toBe(
        original.replace("old", body.replaceAll("\n", eol)),
      );
      expect(mergeManagedBlock(result.content, marker, body).status).toBe(
        "already_configured",
      );
      expect(removeManagedBlock(result.content, marker)).toEqual({
        status: "removed",
        content: original.replace([marker, "old", marker, ""].join(eol), ""),
      });
    });
  }
  it("recognizes the shipped pair after an old installer appended to an orphan", () => {
    const original = `Before\n${marker}\nUser text\n`;
    const historical =
      "GitHits is installed for public OSS/package evidence. Prefer the `githits-mcp` skill when available; otherwise call GitHits `quick_start` once before choosing tools.";
    for (const text of [body, historical]) {
      const old = `${original}\n${marker}\n${text}\n${marker}\n`;
      expect(removeManagedBlock(old, marker)).toEqual({
        status: "removed",
        content: original,
      });
      const result = mergeManagedBlock(old, marker, body);
      if (text === body) expect(result.status).toBe("already_configured");
      else
        expect(result).toEqual({
          status: "updated",
          content: old.replace(text, body),
        });
    }
  });
  it("keeps first-pair ownership when neither body shipped", () => {
    const original = `${marker}\none\n${marker}\nmy githits-mcp notes\n${marker}\n`;
    expect(mergeManagedBlock(original, marker, body)).toEqual({
      status: "updated",
      content: original.replace("one", body),
    });
  });
});

describe("guidance block variants", () => {
  const cliOnly = { keepNonCliBlock: true };
  const file = (text: string): string =>
    `Notes\n\n${marker}\n${text}\n${marker}\n`;
  const previousMcpBlock =
    "Use GitHits for open-source dependency code navigation, research, documentation, package data, vulnerabilities, upgrade reviews, changelogs, code diffs between versions or refs, and package dependencies. You can also use it to inspect locally installed open-source dependencies more effectively. Use it for OSS examples and package questions too. Read the `githits-mcp` skill before external lookups; if absent, call GitHits `quick_start` once per session before other GitHits tools. Inspect workspace, private and modified code locally. If GitHits is unavailable or lacks the needed version or content, use another source and state the gap.";

  it("names the CLI skills only in the CLI block", () => {
    expect(cliBody).toContain("`githits-code`");
    expect(cliBody).toContain("`githits-package`");
    expect(cliBody).not.toContain("githits-mcp");
    expect(cliBody).not.toContain("quick_start");
    expect(body).toContain("`githits-mcp`");
    expect(body).toContain("`quick_start`");
    expect(body).not.toContain("githits-code");
    expect(isCliGuidanceBody(cliBody)).toBe(true);
    expect(isCliGuidanceBody(body)).toBe(false);
  });

  it("shares the checkout and fallback paragraphs between both blocks", () => {
    expect(body.split("\n\n").slice(1)).toEqual(cliBody.split("\n\n").slice(1));
  });

  it("adds the CLI block where no GitHits block exists", () => {
    expect(
      mergeManagedBlock("Notes\n", marker, cliBody, undefined, cliOnly),
    ).toEqual({ status: "added", content: file(cliBody) });
  });

  it.each([
    ["the current MCP block", body],
    ["the previous MCP block", previousMcpBlock],
    ["a block the user edited", "my own GitHits notes"],
  ])("keeps %s during CLI-only setup", (_name, existing) => {
    expect(
      mergeManagedBlock(file(existing), marker, cliBody, undefined, cliOnly),
    ).toEqual({ status: "already_configured" });
  });

  it("recognizes an installed CLI block as configured", () => {
    expect(
      mergeManagedBlock(file(cliBody), marker, cliBody, undefined, cliOnly),
    ).toEqual({ status: "already_configured" });
  });

  it("replaces a CLI block and the previous MCP block during MCP setup", () => {
    for (const existing of [cliBody, previousMcpBlock])
      expect(mergeManagedBlock(file(existing), marker, body)).toEqual({
        status: "updated",
        content: file(body),
      });
  });

  it("deletes a VS Code file that only kept either GitHits header", () => {
    for (const header of [vscodeHeader, cliVscodeHeader])
      expect(
        removeManagedBlock(
          `${header}\n\n${marker}\n${cliBody}\n${marker}\n`,
          marker,
          vscodeHeader,
        ),
      ).toEqual({ status: "removed", content: "" });
  });

  it("keeps header-like text in files without a GitHits header", () => {
    const source = `${cliVscodeHeader}\n\n${marker}\n${body}\n${marker}\n`;
    expect(removeManagedBlock(source, marker)).toEqual({
      status: "removed",
      content: `${cliVscodeHeader}\n`,
    });
  });

  for (const eol of ["\n", "\r\n"])
    for (const bom of ["", "﻿"])
      it(`upgrades a previous block after an orphan with ${JSON.stringify(eol)}${bom ? " and a BOM" : ""}`, () => {
        const original = `${bom}${["Intro", marker, "User text", ""].join(eol)}`;
        const prior = `${original}${eol}${[marker, previousMcpBlock, marker, ""].join(eol)}`;
        const upgraded = mergeManagedBlock(prior, marker, body);
        if (upgraded.status !== "updated") throw new Error(upgraded.status);
        expect(upgraded.content).toContain(`${eol}User text${eol}`);
        for (const [next, options] of [
          [body, {}],
          [cliBody, cliOnly],
        ] as const)
          expect(
            mergeManagedBlock(
              upgraded.content,
              marker,
              next,
              undefined,
              options,
            ).status,
          ).toBe("already_configured");
        expect(removeManagedBlock(upgraded.content, marker)).toEqual({
          status: "removed",
          content: original,
        });
      });

  it("keeps a CLI block with whitespace edits during CLI-only setup", () => {
    const edited = `    ${cliBody}\n`;
    expect(
      mergeManagedBlock(file(edited), marker, cliBody, undefined, cliOnly),
    ).toEqual({ status: "already_configured" });
  });

  it("swaps only an exact GitHits VS Code header when the block changes", () => {
    const cliFile = `${cliVscodeHeader}\n\n${marker}\n${cliBody}\n${marker}\n`;
    const mcpFile = `${vscodeHeader}\n\n${marker}\n${body}\n${marker}\n`;
    expect(mergeManagedBlock(cliFile, marker, body, vscodeHeader)).toEqual({
      status: "updated",
      content: mcpFile,
    });
    expect(mergeManagedBlock(mcpFile, marker, body, vscodeHeader).status).toBe(
      "already_configured",
    );
    const stale = `${cliVscodeHeader}\n\n${marker}\n${body}\n${marker}\n`;
    expect(mergeManagedBlock(stale, marker, body, vscodeHeader)).toEqual({
      status: "updated",
      content: mcpFile,
    });
    const custom = `---\nname: Mine\n---\n\n${marker}\n${cliBody}\n${marker}\n`;
    expect(mergeManagedBlock(custom, marker, body, vscodeHeader)).toEqual({
      status: "updated",
      content: custom.replace(cliBody, body),
    });
    expect(
      mergeManagedBlock(mcpFile, marker, cliBody, cliVscodeHeader, cliOnly),
    ).toEqual({ status: "already_configured" });
  });
});

const fs = new FileSystemServiceImpl();
function skill(
  root: string,
  skillName: "githits-mcp" | "githits-code" = "githits-mcp",
): SkillSetup {
  return {
    method: "skill",
    skillName,
    targetPath: join(root, skillName, "SKILL.md"),
    ...GITHITS_SKILL_SOURCE_PATHS[skillName],
  };
}
async function fixture(test: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "guidance-links-"));
  const inherited = process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME = join(root, ".codex");
    await test(root);
  } finally {
    if (inherited === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = inherited;
    await rm(root, { recursive: true, force: true });
  }
}

it("unlinks a skill directory junction without deleting its target", async () =>
  fixture(async (root) => {
    const setup = skill(root);
    const target = join(root, "dotfiles");
    await mkdir(target);
    await writeFile(join(target, "SKILL.md"), "keep");
    const link = join(root, setup.skillName);
    await symlink(target, link, "junction");
    expect((await executeSkillUninstall(setup, fs)).status).toBe("removed");
    expect(await fs.isSymbolicLink(link)).toBe(false);
    expect(await readFile(join(target, "SKILL.md"), "utf8")).toBe("keep");
  }));

it("removes dangling directory links left after bulk uninstall and supports reinstall", async () =>
  fixture(async (root) => {
    const setup = skill(root);
    const target = join(root, "shared");
    await mkdir(target);
    const link = join(root, setup.skillName);
    await symlink(target, link, "junction");
    await rm(target, { recursive: true });
    expect((await executeSkillUninstall(setup, fs)).status).toBe("removed");
    expect(await fs.isSymbolicLink(link)).toBe(false);
    expect((await executeSkillSetup(setup, fs)).status).toBe("success");
  }));

it.skipIf(process.platform === "win32")(
  "writes through skill links and preflights dangling references",
  async () =>
    fixture(async (root) => {
      const setup = skill(root, "githits-code");
      const target = join(root, "dotfile");
      const ref = join(root, setup.skillName, "references", "code-and-docs.md");
      await mkdir(fs.getDirname(ref), { recursive: true });
      await writeFile(target, "initial");
      await symlink(target, setup.targetPath);
      await symlink(join(root, "missing"), ref);
      const failure = await executeSkillSetup(setup, fs);
      expect(failure.status).toBe("failed");
      expect(failure.retrySetup).toBe(true);
      expect(await readFile(target, "utf8")).toBe("initial");
      expect((await lstat(ref)).isSymbolicLink()).toBe(true);
      await rm(ref);
      expect((await executeSkillSetup(setup, fs)).status).toBe("success");
      expect((await lstat(setup.targetPath)).isSymbolicLink()).toBe(true);
      expect(await readFile(target, "utf8")).toBe(
        await readFile(setup.sourcePath, "utf8"),
      );
      expect((await executeSkillUninstall(setup, fs)).status).toBe("removed");
      expect(await fs.exists(target)).toBe(true);
    }),
);

it("protects the retained skill through a directory alias in either direction", async () =>
  fixture(async (root) => {
    const shared = skill(join(root, ".agents", "skills"));
    const linked = skill(join(root, ".claude", "skills"));
    await mkdir(fs.getDirname(shared.targetPath), { recursive: true });
    await writeFile(shared.targetPath, "kept");
    await mkdir(join(root, ".claude", "skills"), { recursive: true });
    await symlink(
      fs.getDirname(shared.targetPath),
      fs.getDirname(linked.targetPath),
      "junction",
    );
    expect(await unprotectedGuidance([shared], [linked], fs)).toEqual([]);
    expect(await unprotectedGuidance([linked], [shared], fs)).toEqual([linked]);
    const legacy = skill(join(root, ".junie", "skills"));
    await mkdir(join(root, ".junie"));
    await symlink(
      join(root, ".agents", "skills"),
      join(root, ".junie", "skills"),
      "junction",
    );
    expect(await unprotectedGuidance([legacy], [shared], fs)).toEqual([]);
  }));

it.skipIf(process.platform === "win32")(
  "retains a directory referenced through an intermediate link",
  async () =>
    fixture(async (root) => {
      const active = skill(join(root, "active"));
      const legacy = skill(join(root, "legacy"));
      await mkdir(fs.getDirname(active.targetPath), { recursive: true });
      await mkdir(join(root, "legacy"));
      await mkdir(join(root, "real"));
      await writeFile(join(root, "real", "SKILL.md"), "kept");
      await symlink(join(root, "real"), fs.getDirname(legacy.targetPath));
      await symlink(legacy.targetPath, join(root, "intermediate"));
      await symlink(join(root, "intermediate"), active.targetPath);
      expect(await unprotectedGuidance([legacy], [active], fs)).toEqual([]);
    }),
);

it("treats a regular file in place of a skill parent as absence", async () =>
  fixture(async (root) => {
    const parent = join(root, "junie");
    await writeFile(parent, "mine");
    expect((await executeSkillUninstall(skill(parent), fs)).status).toBe(
      "not_configured",
    );
    expect(await readFile(parent, "utf8")).toBe("mine");
  }));

it("records reference removal before an entrypoint failure", async () =>
  fixture(async (root) => {
    const setup = skill(root, "githits-code");
    const file = join(root, setup.skillName, "references", "code-and-docs.md");
    await mkdir(fs.getDirname(file), { recursive: true });
    await writeFile(file, "owned");
    await mkdir(setup.targetPath);
    const out = await executeSkillUninstall(setup, fs);
    expect(out.status).toBe("failed");
    expect(out.changes).toEqual([
      { kind: "skill", path: file, change: "removed" },
    ]);
    expect(await fs.exists(file)).toBe(false);
  }));

it("reports an installed skill entrypoint if a later reference write fails", async () =>
  fixture(async (root) => {
    const setup = skill(root, "githits-code");
    const writer = new FileSystemServiceImpl();
    writer.atomicWriteFile = async (path, text) => {
      if (path !== setup.targetPath) throw new Error("reference unavailable");
      await fs.atomicWriteFile(path, text);
    };
    const failed = await executeSkillSetup(setup, writer);
    expect(failed.status).toBe("failed");
    expect(failed.changes).toEqual([
      { kind: "skill", path: setup.targetPath, change: "created" },
    ]);
    expect(await fs.exists(setup.targetPath)).toBe(true);
    expect((await executeSkillSetup(setup, fs)).status).toBe("success");
  }));

it("keeps a linked references directory and unrelated files", async () =>
  fixture(async (root) => {
    const setup = skill(root, "githits-code");
    const refs = join(root, "refs");
    const link = join(fs.getDirname(setup.targetPath), "references");
    await mkdir(fs.getDirname(setup.targetPath));
    await mkdir(refs);
    await writeFile(join(refs, "notes"), "mine");
    await symlink(refs, link, "junction");
    expect((await executeSkillSetup(setup, fs)).status).toBe("success");
    expect((await executeSkillUninstall(setup, fs)).status).toBe("removed");
    expect(await fs.isSymbolicLink(link)).toBe(true);
    expect(await fs.exists(join(refs, "code-and-docs.md"))).toBe(false);
    expect(await readFile(join(refs, "notes"), "utf8")).toBe("mine");
  }));

it("leaves a linked folder containing no owned files intact", async () =>
  fixture(async (root) => {
    const setup = skill(root);
    const target = join(root, "other");
    await mkdir(target);
    await writeFile(join(target, "notes"), "mine");
    await symlink(target, fs.getDirname(setup.targetPath), "junction");
    expect((await executeSkillUninstall(setup, fs)).status).toBe(
      "not_configured",
    );
    expect(await fs.isSymbolicLink(fs.getDirname(setup.targetPath))).toBe(true);
  }));

it.skipIf(process.platform === "win32")(
  "protects the directory reached before a parent traversal and its physical destination",
  async () =>
    fixture(async (root) => {
      const active = skill(join(root, ".agents", "skills"));
      const old = skill(join(root, ".junie", "skills"));
      const alias = skill(join(root, ".claude", "skills"));
      await mkdir(fs.getDirname(active.targetPath), { recursive: true });
      await mkdir(fs.getDirname(old.targetPath), { recursive: true });
      await mkdir(join(root, ".junie", "skills", "nested"));
      await mkdir(join(root, ".claude", "skills"), { recursive: true });
      await symlink(
        join(root, ".junie", "skills", "nested"),
        fs.getDirname(alias.targetPath),
      );
      await writeFile(old.targetPath, "mine");
      await symlink(
        "../../../.claude/skills/githits-mcp/../githits-mcp/SKILL.md",
        active.targetPath,
      );
      expect(await readFile(active.targetPath, "utf8")).toBe("mine");
      expect(await unprotectedGuidance([old, alias], [active], fs)).toEqual([]);
    }),
);

it("does not mistake an inaccessible link destination for absence", async () =>
  fixture(async (root) => {
    const target = skill(root);
    const unreadable = new FileSystemServiceImpl();
    unreadable.isSymbolicLink = async (path) =>
      path === fs.getDirname(target.targetPath);
    unreadable.danglingLink = async () => {
      throw Object.assign(new Error("not searchable"), { code: "EACCES" });
    };
    unreadable.exists = async () => false;
    let deleted = false;
    unreadable.deleteFile = async () => {
      deleted = true;
    };
    expect((await executeSkillUninstall(target, unreadable)).status).toBe(
      "failed",
    );
    expect(deleted).toBe(false);
  }));

it("keeps an unreadable retained path without aborting unrelated cleanup", async () =>
  fixture(async (root) => {
    const kept = skill(join(root, ".agents"));
    const separate = skill(join(root, ".kiro"));
    const unreadable = new FileSystemServiceImpl();
    unreadable.linkTarget = async (path) => {
      if (path.endsWith("SKILL.md"))
        throw Object.assign(new Error("not searchable"), { code: "EACCES" });
      return undefined;
    };
    expect(
      await unprotectedGuidance([kept, separate], [kept], unreadable),
    ).toEqual([separate]);
  }));

it("reports the changed reference and leaves a current entrypoint alone", async () =>
  fixture(async (root) => {
    const setup = skill(root, "githits-code");
    const path = join(root, setup.skillName, "references", "code-and-docs.md");
    await executeSkillSetup(setup, fs);
    await rm(path);
    expect((await executeSkillSetup(setup, fs)).changes).toEqual([
      { kind: "skill", path, change: "created" },
    ]);
    await writeFile(path, "stale");
    expect((await executeSkillSetup(setup, fs)).changes).toEqual([
      { kind: "skill", path, change: "updated" },
    ]);
    await rm(setup.targetPath);
    expect((await executeSkillUninstall(setup, fs)).changes).toEqual([
      { kind: "skill", path, change: "removed" },
    ]);
  }));

it("identifies the link that could not be removed", async () =>
  fixture(async (root) => {
    const setup = skill(root);
    const target = join(root, "dotfiles");
    const link = fs.getDirname(setup.targetPath);
    await mkdir(target);
    await writeFile(join(target, "SKILL.md"), "keep");
    await symlink(target, link, "junction");
    const reader = new FileSystemServiceImpl();
    reader.deleteFile = async () => {
      throw new Error("read only");
    };
    const result = await executeSkillUninstall(setup, reader);
    expect(result.failedPath).toBe(link);
    expect(result.status).toBe("failed");
  }));

it.skipIf(process.platform === "win32")(
  "protects different spellings of the same skill and its intermediate link",
  async () =>
    fixture(async (root) => {
      const shared = skill(join(root, "shared"));
      const retained = skill(join(root, "retained"));
      const linked = skill(join(root, "linked"));
      await mkdir(fs.getDirname(shared.targetPath), { recursive: true });
      await writeFile(shared.targetPath, "mine");
      await mkdir(fs.getDirname(retained.targetPath), { recursive: true });
      await mkdir(join(root, "linked"));
      await symlink(
        fs.getDirname(shared.targetPath),
        fs.getDirname(linked.targetPath),
      );
      const alternative = join(root, "linked", "GITHITS-MCP", "skill.md");
      await symlink(alternative, retained.targetPath);
      const insensitive = await fs.exists(alternative);
      expect(
        await unprotectedGuidance([shared, linked], [retained], fs),
      ).toEqual(insensitive ? [] : [shared, linked]);
    }),
);

it("identifies an inaccessible reference during the removal check", async () =>
  fixture(async (root) => {
    const setup = skill(root, "githits-code");
    const reader = new FileSystemServiceImpl();
    const reference = join(
      root,
      setup.skillName,
      "references",
      "code-and-docs.md",
    );
    reader.isSymbolicLink = async (path) => {
      if (path === reference)
        throw Object.assign(new Error("not searchable"), {
          code: "EACCES",
          path,
        });
      return false;
    };
    const failed = await executeSkillUninstall(setup, reader);
    expect(failed.status).toBe("failed");
    expect(failed.failedPath).toBe(reference);
  }));

it("protects the resolved instruction file across case variants", async () =>
  fixture(async (root) => {
    const disk = join(root, "claude.md");
    const retained = {
      method: "managed-block" as const,
      targetPath: join(root, "CLAUDE.md"),
      marker,
      blockContent: body,
    };
    const selected = { ...retained, targetPath: join(root, "AGENTS.md") };
    await writeFile(disk, "mine");
    await symlink(disk, selected.targetPath);
    expect(await unprotectedGuidance([selected], [retained], fs)).toEqual(
      (await fs.exists(retained.targetPath)) ? [] : [selected],
    );
  }));

it("leaves linked instruction targets usable when either or both agents uninstall", async () => {
  for (const names of [
    ["AGENTS.md", "CLAUDE.md"],
    ["CLAUDE.md", "AGENTS.md"],
    ["AGENTS.md"],
  ]) {
    await fixture(async (root) => {
      const files = new FileSystemServiceImpl();
      files.getCwd = () => root;
      files.getHomeDir = () => join(root, "home");
      const step = (name: string): ManagedBlockSetup => ({
        method: "managed-block",
        targetPath: join(root, name),
        marker,
        blockContent: body,
      });
      const link = step("CLAUDE.md");
      const target = step("AGENTS.md");
      await symlink("AGENTS.md", link.targetPath, "file");
      expect((await executeManagedBlockSetup(target, files)).status).toBe(
        "success",
      );
      for (const name of names) {
        const removal = await executeManagedBlockUninstall(step(name), files);
        expect(removal.status).toBe(
          name === names[0] ? "removed" : "not_configured",
        );
      }
      expect(await files.isSymbolicLink(link.targetPath)).toBe(true);
      expect(await readFile(link.targetPath, "utf8")).toBe("");
      expect((await executeManagedBlockSetup(link, files)).status).toBe(
        "success",
      );
      expect(await readFile(target.targetPath, "utf8")).toContain(body);
    });
  }
});

it("keeps a user instruction target linked from a different agent directory", async () =>
  fixture(async (root) => {
    const files = new FileSystemServiceImpl();
    files.getCwd = () => join(root, "project");
    files.getHomeDir = () => root;
    const target: ManagedBlockSetup = {
      method: "managed-block",
      targetPath: join(root, ".codex", "AGENTS.md"),
      marker,
      blockContent: body,
    };
    const link = join(root, ".claude", "CLAUDE.md");
    await mkdir(join(root, ".claude"));
    expect((await executeManagedBlockSetup(target, files)).status).toBe(
      "success",
    );
    await symlink(target.targetPath, link, "file");
    expect((await executeManagedBlockUninstall(target, files)).status).toBe(
      "removed",
    );
    expect(await readFile(link, "utf8")).toBe("");
  }));

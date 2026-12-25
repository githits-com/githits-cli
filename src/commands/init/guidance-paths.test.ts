import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import {
  createPlatformMockFileSystemService,
  withTestPlatform,
} from "../../services/test-helpers.js";
import {
  hasInstructionLink,
  resolveGuidanceInstructionPath,
} from "./guidance-paths.js";
import { isolateInitHomes } from "./test-helpers.js";

describe("resolveGuidanceInstructionPath", () => {
  let originalCodexHome: string | undefined;

  beforeEach(() => {
    originalCodexHome = process.env.CODEX_HOME;
    delete process.env.CODEX_HOME;
  });

  afterEach(() => {
    if (originalCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = originalCodexHome;
    }
  });

  it("keeps OpenCode user instructions in the active config home and project instructions in the checkout", async () => {
    const restore = isolateInitHomes();
    try {
      await withTestPlatform("linux", () => {
        const fs = createPlatformMockFileSystemService("linux", {
          getCwd: () => "/work/project",
        });
        const user = () =>
          resolveGuidanceInstructionPath("opencode", "user", fs);
        expect(user()).toBe("/home/test/.config/opencode/AGENTS.md");
        process.env.XDG_CONFIG_HOME = "/custom/config";
        expect(user()).toBe("/custom/config/opencode/AGENTS.md");
        process.env.OPENCODE_CONFIG_DIR = "../profile";
        expect(user()).toBe("/work/profile/AGENTS.md");
        expect(resolveGuidanceInstructionPath("opencode", "project", fs)).toBe(
          "/work/project/AGENTS.md",
        );
      });
    } finally {
      restore();
    }
  });

  it("defaults Codex user instructions to ~/.codex/AGENTS.md when CODEX_HOME is unset or empty", async () => {
    await withTestPlatform("linux", () => {
      const fs = createPlatformMockFileSystemService("linux");
      expect(resolveGuidanceInstructionPath("codex-cli", "user", fs)).toBe(
        "/home/test/.codex/AGENTS.md",
      );

      process.env.CODEX_HOME = "";
      expect(resolveGuidanceInstructionPath("codex-cli", "user", fs)).toBe(
        "/home/test/.codex/AGENTS.md",
      );
    });
  });

  it("resolves Codex user instructions under absolute and relative CODEX_HOME on POSIX", async () => {
    await withTestPlatform("linux", () => {
      const fs = createPlatformMockFileSystemService("linux", {
        getCwd: mock(() => "/work/project"),
      });

      process.env.CODEX_HOME = "/custom/codex";
      expect(resolveGuidanceInstructionPath("codex-cli", "user", fs)).toBe(
        "/custom/codex/AGENTS.md",
      );

      process.env.CODEX_HOME = "../relative-codex";
      expect(resolveGuidanceInstructionPath("codex-cli", "user", fs)).toBe(
        "/work/relative-codex/AGENTS.md",
      );
    });
  });

  it("resolves Codex user instructions under absolute and relative CODEX_HOME on Windows", async () => {
    await withTestPlatform("win32", () => {
      const fs = createPlatformMockFileSystemService("win32", {
        getCwd: mock(() => "C:\\work\\project"),
      });

      process.env.CODEX_HOME = "D:\\custom\\codex";
      expect(resolveGuidanceInstructionPath("codex-cli", "user", fs)).toBe(
        "D:\\custom\\codex\\AGENTS.md",
      );

      process.env.CODEX_HOME = "..\\relative-codex";
      expect(resolveGuidanceInstructionPath("codex-cli", "user", fs)).toBe(
        "C:\\work\\relative-codex\\AGENTS.md",
      );
    });
  });

  it("keeps project-level and non-Codex instruction paths unchanged when CODEX_HOME is set", async () => {
    await withTestPlatform("linux", () => {
      const fs = createPlatformMockFileSystemService("linux", {
        getCwd: mock(() => "/work/project"),
      });
      process.env.CODEX_HOME = "/custom/codex";

      expect(resolveGuidanceInstructionPath("codex-cli", "project", fs)).toBe(
        "/work/project/AGENTS.md",
      );
      expect(resolveGuidanceInstructionPath("claude-code", "user", fs)).toBe(
        "/home/test/.claude/CLAUDE.md",
      );
      expect(resolveGuidanceInstructionPath("cursor", "user", fs)).toBeNull();
    });
  });
});

describe("hasInstructionLink", () => {
  let originalCodexHome: string | undefined;

  beforeEach(() => {
    originalCodexHome = process.env.CODEX_HOME;
    delete process.env.CODEX_HOME;
  });

  afterEach(() => {
    if (originalCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = originalCodexHome;
    }
  });

  it("detects another user instruction symlink pointing to CODEX_HOME/AGENTS.md", async () => {
    await withTestPlatform("linux", async () => {
      process.env.CODEX_HOME = "../custom-codex";
      const codexAgents = "/work/custom-codex/AGENTS.md";
      const claudeMd = "/home/test/.claude/CLAUDE.md";
      const fs = createPlatformMockFileSystemService("linux", {
        getCwd: mock(() => "/work/project"),
        isSymbolicLink: mock(async (path: string) => path === claudeMd),
        realpath: mock(async (path: string) =>
          path === claudeMd || path === codexAgents ? codexAgents : path,
        ),
      });

      await expect(hasInstructionLink(codexAgents, fs)).resolves.toBe(true);
    });
  });
});

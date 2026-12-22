import { describe, expect, it, mock } from "bun:test";
import {
  type ClaudePluginLockCheckDeps,
  checkClaudePluginLock,
  describeStaleLock,
} from "./check-claude-plugin-lock.js";
import { githitsTarballUrl } from "./claude-plugin-lock.js";

const LOCKED =
  "sha512-NRSviN+wohGbHngyFcWcY/BxomB3ZH1FsanSSrHzEplGUbXnl/7iuN/goX675mejmaCcJOJxtioadcr1EDCeSw==";
const OTHER =
  "sha512-+VVcLfvhYjIfHVeV3UM7uVJDMKk2bi0J/QS6ZmVCQWf+PMX92YkMm6GrnNGt32Sk7ajNYJFruhwnTfNddtClEQ==";

function lock(version: string, integrity = LOCKED): string {
  return JSON.stringify({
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
        resolved: githitsTarballUrl(version),
        integrity,
      },
    },
  });
}

function deps(
  overrides: Partial<ClaudePluginLockCheckDeps>,
): ClaudePluginLockCheckDeps {
  return {
    version: async () => "1.2.3",
    committedLock: async () => lock("1.2.3"),
    publishedIntegrity: async () => null,
    packedIntegrity: async () => LOCKED,
    buildLock: mock(async (source, version) => `${source}:${version}`),
    ...overrides,
  };
}

describe("checkClaudePluginLock", () => {
  it("accepts a lock that matches the published release without packing", async () => {
    const packedIntegrity = mock(async () => OTHER);
    const result = await checkClaudePluginLock(
      deps({ publishedIntegrity: async () => LOCKED, packedIntegrity }),
    );
    expect(result).toEqual({
      status: "current",
      source: "registry",
      version: "1.2.3",
    });
    expect(packedIntegrity).not.toHaveBeenCalled();
  });

  it("accepts an unpublished release whose packed tarball matches the lock", async () => {
    expect(await checkClaudePluginLock(deps({}))).toEqual({
      status: "current",
      source: "pack",
      version: "1.2.3",
    });
  });

  it("builds a packed lock after a version bump", async () => {
    const result = await checkClaudePluginLock(
      deps({ committedLock: async () => lock("1.2.2") }),
    );
    expect(result).toMatchObject({
      status: "stale",
      source: "pack",
      expectedLock: "pack:1.2.3",
    });
    if (result.status !== "stale") throw new Error("expected stale");
    expect(result.reasons.join("\n")).toContain(
      "must depend only on githits 1.2.3",
    );
  });

  it("flags a packed file that changed after the lock was made", async () => {
    const result = await checkClaudePluginLock(
      deps({ packedIntegrity: async () => OTHER }),
    );
    expect(result).toMatchObject({ status: "stale", source: "pack" });
    if (result.status !== "stale") throw new Error("expected stale");
    expect(result.reasons[0]).toContain("A packed file changed");
  });

  it("rebuilds from the registry when the lock disagrees with the published release", async () => {
    const result = await checkClaudePluginLock(
      deps({ publishedIntegrity: async () => OTHER }),
    );
    expect(result).toMatchObject({
      status: "stale",
      source: "registry",
      expectedLock: "registry:1.2.3",
    });
  });

  it("propagates registry failures instead of treating them as unpublished", async () => {
    await expect(
      checkClaudePluginLock(
        deps({
          publishedIntegrity: async () => {
            throw new Error("npm view githits@1.2.3 failed");
          },
        }),
      ),
    ).rejects.toThrow("npm view githits@1.2.3 failed");
  });
});

describe("describeStaleLock", () => {
  const stale = {
    status: "stale" as const,
    source: "pack" as const,
    version: "1.2.3",
    reasons: ["A packed file changed after the lock was made."],
    expectedLock: "{}",
  };

  it("gives the artifact commands in CI", () => {
    const text = describeStaleLock(stale, "123");
    expect(text).toContain(
      "gh run download 123 --name claude-plugin-lock --dir plugins/claude",
    );
    expect(text).toContain("bun run plugins:generate");
  });

  it("points local packed runs to CI and registry runs to the generator", () => {
    expect(describeStaleLock(stale, undefined)).toContain(
      "open its pull request",
    );
    expect(
      describeStaleLock({ ...stale, source: "registry" }, undefined),
    ).toContain("generate-claude-plugin-lock.ts --source registry");
  });
});

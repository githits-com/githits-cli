import { describe, expect, it } from "bun:test";
import {
  countLockedPackages,
  githitsTarballUrl,
  lockedGithitsIntegrity,
  pinClaudeSkillText,
  renderClaudePluginPackageJson,
  validateClaudePluginLock,
} from "./claude-plugin-lock.js";
import { rewritePackedLock } from "./generate-claude-plugin-lock.js";
import { compareLockedIntegrity } from "./verify-claude-plugin-lock.js";

type Entry = Record<string, unknown>;

function lock(version: string, overrides: Record<string, Entry> = {}): string {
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
        integrity: "sha512-githits",
        dependencies: { zod: "^4.0.0" },
      },
      "node_modules/zod": {
        version: "4.0.0",
        resolved: "https://registry.npmjs.org/zod/-/zod-4.0.0.tgz",
        integrity: "sha512-zod",
      },
      ...overrides,
    },
  });
}

describe("Claude plugin lock", () => {
  it("renders an exact dependency on the root version", () => {
    expect(
      JSON.parse(renderClaudePluginPackageJson("1.2.3")).dependencies,
    ).toEqual({ githits: "1.2.3" });
  });

  it("pins only the GitHits latest tag in skill copies", () => {
    expect(
      pinClaudeSkillText(
        "Run `npx -y githits@latest init` or `npx other@latest`.",
        "1.2.3",
      ),
    ).toBe("Run `npx -y githits@1.2.3 init` or `npx other@latest`.");
  });

  it("accepts a registry lock with sha512 for every package", () => {
    const text = lock("1.2.3");
    expect(validateClaudePluginLock(text, "1.2.3")).toEqual([]);
    expect(countLockedPackages(text)).toBe(2);
    expect(lockedGithitsIntegrity(text)).toBe("sha512-githits");
  });

  it("rejects a lock for another version", () => {
    expect(validateClaudePluginLock(lock("1.2.2"), "1.2.3")).toEqual([
      "must depend only on githits 1.2.3",
      "must resolve githits@1.2.3 from the registry",
    ]);
  });

  it.each([
    [
      "a git source",
      { resolved: "git+https://github.com/example/zod.git" },
      "node_modules/zod is not resolved from the npm registry",
    ],
    [
      "a weaker integrity",
      { integrity: "sha1-abc" },
      "node_modules/zod has no sha512 integrity",
    ],
    [
      "an install script",
      { hasInstallScript: true },
      "node_modules/zod has an install script",
    ],
    ["a link", { link: true }, "node_modules/zod is a link"],
  ])("rejects %s", (_label, change, problem) => {
    const text = lock("1.2.3", {
      "node_modules/zod": {
        version: "4.0.0",
        resolved: "https://registry.npmjs.org/zod/-/zod-4.0.0.tgz",
        integrity: "sha512-zod",
        ...change,
      },
    });
    expect(validateClaudePluginLock(text, "1.2.3")).toContain(problem);
  });

  it("rejects unparseable input", () => {
    expect(validateClaudePluginLock("{", "1.2.3")).toEqual([
      "is not valid JSON",
    ]);
  });

  it("points a packed lock at the release tarball", () => {
    const packed = lock("1.2.3", {
      "": {
        name: "githits-claude-plugin",
        dependencies: { githits: "file:/tmp/githits-1.2.3.tgz" },
      },
      "node_modules/githits": {
        version: "1.2.3",
        resolved: "file:/tmp/githits-1.2.3.tgz",
        integrity: "sha512-local",
      },
    });
    const rewritten = rewritePackedLock(packed, "1.2.3", "sha512-packed");
    expect(validateClaudePluginLock(rewritten, "1.2.3")).toEqual([]);
    expect(lockedGithitsIntegrity(rewritten)).toBe("sha512-packed");
  });

  it("reports a tarball that differs from the lock", () => {
    expect(
      compareLockedIntegrity("sha512-a", "sha512-a", "Packed githits"),
    ).toBeNull();
    expect(
      compareLockedIntegrity("sha512-a", "sha512-b", "Packed githits"),
    ).toContain("Packed githits integrity sha512-b does not match");
  });
});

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

const GITHITS_SRI =
  "sha512-NRSviN+wohGbHngyFcWcY/BxomB3ZH1FsanSSrHzEplGUbXnl/7iuN/goX675mejmaCcJOJxtioadcr1EDCeSw==";
const ZOD_SRI =
  "sha512-+VVcLfvhYjIfHVeV3UM7uVJDMKk2bi0J/QS6ZmVCQWf+PMX92YkMm6GrnNGt32Sk7ajNYJFruhwnTfNddtClEQ==";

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
        integrity: GITHITS_SRI,
        dependencies: { zod: "^4.0.0" },
      },
      "node_modules/zod": {
        version: "4.0.0",
        resolved: "https://registry.npmjs.org/zod/-/zod-4.0.0.tgz",
        integrity: ZOD_SRI,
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
    expect(lockedGithitsIntegrity(text)).toBe(GITHITS_SRI);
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
    [
      "a malformed sha512",
      { integrity: "sha512-fixture" },
      "node_modules/zod has no sha512 integrity",
    ],
    [
      "its own shrinkwrap",
      { hasShrinkwrap: true },
      "node_modules/zod ships its own shrinkwrap",
    ],
    [
      "bundled dependencies",
      { bundleDependencies: ["x"] },
      "node_modules/zod bundles dependencies",
    ],
  ])("rejects %s", (_label, change, problem) => {
    const text = lock("1.2.3", {
      "node_modules/zod": {
        version: "4.0.0",
        resolved: "https://registry.npmjs.org/zod/-/zod-4.0.0.tgz",
        integrity: ZOD_SRI,
        ...change,
      },
    });
    expect(validateClaudePluginLock(text, "1.2.3")).toContain(problem);
  });

  it("rejects a dependency missing from the lock", () => {
    const text = lock("1.2.3", {
      "node_modules/zod": {
        version: "4.0.0",
        resolved: "https://registry.npmjs.org/zod/-/zod-4.0.0.tgz",
        integrity: ZOD_SRI,
        dependencies: { tslib: "^2.0.0" },
      },
    });
    expect(validateClaudePluginLock(text, "1.2.3")).toContain(
      "node_modules/zod needs tslib, which is not locked",
    );
  });

  it.each([
    [undefined, "no version"],
    ["3.0.0", "3.0.0"],
    ["not-a-version", "not-a-version"],
  ])(
    "rejects a locked version %s outside the parent range",
    (version, shown) => {
      const text = lock("1.2.3", {
        "node_modules/zod": {
          version,
          resolved: "https://registry.npmjs.org/zod/-/zod-4.0.0.tgz",
          integrity: ZOD_SRI,
        },
      });
      expect(validateClaudePluginLock(text, "1.2.3")).toContain(
        `node_modules/githits needs zod@^4.0.0, but the lock has ${shown}`,
      );
    },
  );

  it("checks present optional dependencies and npm prerelease ranges", () => {
    const keyring = {
      version: "2.1.3",
      resolved: "https://registry.npmjs.org/kr/-/kr-2.1.3.tgz",
      integrity: ZOD_SRI,
    };
    const withOptional = (version: string, zod = "4.0.0") =>
      lock("1.2.3", {
        "node_modules/githits": {
          version: "1.2.3",
          resolved: githitsTarballUrl("1.2.3"),
          integrity: GITHITS_SRI,
          dependencies: { zod: "^4.0.0" },
          optionalDependencies: { kr: "2.1.3", "kr-other-platform": "2.1.3" },
        },
        "node_modules/zod": {
          version: zod,
          resolved: "https://registry.npmjs.org/zod/-/zod-4.0.0.tgz",
          integrity: ZOD_SRI,
        },
        "node_modules/kr": { ...keyring, version },
      });
    expect(validateClaudePluginLock(withOptional("2.1.3"), "1.2.3")).toEqual(
      [],
    );
    expect(validateClaudePluginLock(withOptional("1.0.0"), "1.2.3")).toContain(
      "node_modules/githits needs kr@2.1.3, but the lock has 1.0.0",
    );
    expect(
      validateClaudePluginLock(withOptional("2.1.3", "4.0.1-beta.1"), "1.2.3"),
    ).toContain(
      "node_modules/githits needs zod@^4.0.0, but the lock has 4.0.1-beta.1",
    );
  });

  it("leaves the stdio config command that init writes unpinned", () => {
    expect(
      pinClaudeSkillText(
        "Run `npx -y githits@latest init`; init writes `npx -y githits@latest mcp start`.",
        "1.2.3",
      ),
    ).toBe(
      "Run `npx -y githits@1.2.3 init`; init writes `npx -y githits@latest mcp start`.",
    );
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
    const rewritten = rewritePackedLock(packed, "1.2.3", ZOD_SRI);
    expect(validateClaudePluginLock(rewritten, "1.2.3")).toEqual([]);
    expect(lockedGithitsIntegrity(rewritten)).toBe(ZOD_SRI);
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

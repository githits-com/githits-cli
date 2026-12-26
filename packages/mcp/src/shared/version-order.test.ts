import { describe, expect, it } from "bun:test";
import { packageUpgradeSentence } from "./bundled-upgrades.js";
import { isPrerelease, precedesRelease } from "./version-order.js";

describe("isPrerelease", () => {
  it.each([
    ["npm", "5.0.0-rc.1", true],
    ["npm", "5.0.0+build-1", false],
    ["go", "v2.0.0-beta.1", true],
    ["pypi", "5.0.0rc1", true],
    ["pypi", "5.0.dev3", true],
    ["pypi", "5.0.post1", false],
    ["pypi", "5.0+local.a1", false],
    ["rubygems", "2.0.0.pre", true],
    ["rubygems", "2.0.0", false],
    ["maven", "31.1-jre", false],
    ["maven", "6.0.0.Final", false],
    ["maven", "6.0.0-M2", true],
    ["maven", "6.0.0.RC1", true],
    ["packagist", "2.0.0-beta1", true],
    ["vcpkg", "2024-01-05", false],
  ])("%s %s: %s", (registry, version, expected) => {
    expect(isPrerelease(registry, version)).toBe(expected);
  });
});

it("orders releases by their numbers only", () => {
  expect(precedesRelease("4.9.0", "4.10.0")).toBe(true);
  // Suffix order depends on the registry, so these count as the same release.
  expect(precedesRelease("5.0.0-rc.9", "5.0.0-rc.10")).toBe(false);
  expect(precedesRelease("5.0.0-rc.10", "5.0.0-rc.9")).toBe(false);
});

describe("packageUpgradeSentence", () => {
  const sentence = (
    paths: string[] | undefined,
    over: Partial<Parameters<typeof packageUpgradeSentence>[0]> = {},
  ) =>
    packageUpgradeSentence({
      registry: "npm",
      version: "4.0.0",
      paths,
      direct: 4,
      bundled: false,
      ...over,
    });

  it.each([
    [["4.1.0"], "Upgrade to 4.1.0 fixes all 4 advisories."],
    [
      ["4.1.0", "5.0.0", "6.0.0"],
      "Upgrade to 4.1.0, 5.0.0 or 6.0.0 fixes all 4 advisories.",
    ],
    [
      ["5.0.0-rc.1"],
      "Prerelease 5.0.0-rc.1 fixes all 4 advisories; no stable release is verified.",
    ],
    [
      ["5.0.0-rc.1", "5.0.0-rc.2"],
      "Prereleases 5.0.0-rc.1 and 5.0.0-rc.2 fix all 4 advisories; no stable release is verified.",
    ],
    [
      ["3.1.0"],
      "Downgrade to 3.1.0 fixes all 4 advisories; no newer stable release is verified.",
    ],
    [
      ["5.0.0-rc.1", "3.1.0"],
      "Prerelease 5.0.0-rc.1 fixes all 4 advisories; downgrade to 3.1.0 fixes them too; no newer stable release is verified.",
    ],
    [[], "No upgrade is confirmed to fix them."],
  ])("%j", (paths, expected) => {
    expect(sentence(paths)).toBe(expected);
  });

  it("fits one or two advisories", () => {
    expect(sentence(["4.1.0"], { direct: 1 })).toBe(
      "Upgrade to 4.1.0 fixes it.",
    );
    expect(sentence([], { direct: 1 })).toBe(
      "No upgrade is confirmed to fix it.",
    );
    expect(sentence(["4.1.0"], { direct: 2 })).toBe(
      "Upgrade to 4.1.0 fixes both advisories.",
    );
  });

  it("leaves bundled components to their own sentence and gives no total for both", () => {
    const bundled = { bundled: true, direct: 1 };
    expect(sentence([], bundled)).toBeUndefined();
    expect(
      sentence(["4.1.0"], { ...bundled, stated: ["4.1.0"] }),
    ).toBeUndefined();
    expect(sentence(["4.1.0"], bundled)).toBe(
      "Upgrade to 4.1.0 fixes all of these advisories.",
    );
  });

  it("says nothing without a version, an affected advisory or the backend's answer", () => {
    expect(sentence(undefined)).toBeUndefined();
    expect(sentence(["4.1.0"], { version: null })).toBeUndefined();
    expect(sentence(["4.1.0"], { direct: 0 })).toBeUndefined();
  });
});

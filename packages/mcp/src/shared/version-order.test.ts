import { describe, expect, it } from "bun:test";
import {
  firstVerifiedVersion,
  packageUpgradeSentence,
} from "./bundled-upgrades.js";
import { isPrerelease, releaseDirection } from "./version-order.js";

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

describe("releaseDirection", () => {
  it.each([
    ["npm", "4.9.0", "4.10.0", "newer"],
    ["npm", "5.0.0-rc.1", "5.0.0", "newer"],
    ["go", "v1.2.0", "v1.1.9", "older"],
    ["pypi", "5.0", "5.1.post1", "newer"],
    ["vcpkg", "2024-12-01", "2024-01-05", "older"],
    ["vcpkg", "2024-01-05", "2024-12-01", "newer"],
    ["vcpkg", "2024-01-05#1", "2024-01-05#3", "newer"],
    ["vcpkg", "20240105.2", "20240105.1", "older"],
    ["vcpkg", "3.6.1#2", "3.6.1#1", "older"],
    ["vcpkg", "3.6.1#9", "3.6.1#10", "newer"],
    ["vcpkg", "3.6.1#2", "3.6.2#0", "newer"],
    ["vcpkg", "1.1.1n#2", "1.1.1n#1", "older"],
  ])("%s %s to %s: %s", (registry, installed, version, expected) => {
    expect(releaseDirection(registry, installed, version)).toBe(
      expected as "newer" | "older",
    );
  });

  it.each([
    // Suffix order depends on the registry.
    ["npm", "5.0.0-rc.9", "5.0.0-rc.10"],
    ["maven", "31.1-android", "31.1-jre"],
    ["pypi", "5.0", "5.0.post1"],
    ["pypi", "1!2.0", "3.0"],
    // Other schemes, other letters, or a revision only one side states.
    ["vcpkg", "2024-01-05", "1.2.0"],
    ["vcpkg", "20240105.1", "1.2.0"],
    ["vcpkg", "1.1.1n#2", "1.1.1w#0"],
    ["vcpkg", "3.6.1", "3.6.1#1"],
    ["vcpkg", "alpine", "3.6.1"],
  ])("%s %s to %s stays open", (registry, installed, version) => {
    expect(releaseDirection(registry, installed, version)).toBeUndefined();
    expect(releaseDirection(registry, version, installed)).toBeUndefined();
  });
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

  it("names an older vcpkg date or port revision as a downgrade", () => {
    const vcpkg = (version: string, path: string) =>
      sentence([path], { registry: "vcpkg", version });
    expect(vcpkg("2024-12-01", "2024-01-05")).toBe(
      "Downgrade to 2024-01-05 fixes all 4 advisories; no newer stable release is verified.",
    );
    expect(vcpkg("3.6.1#2", "3.6.1#1")).toBe(
      "Downgrade to 3.6.1#1 fixes all 4 advisories; no newer stable release is verified.",
    );
    expect(vcpkg("3.6.1#1", "3.6.1#2")).toBe(
      "Upgrade to 3.6.1#2 fixes all 4 advisories.",
    );
  });

  it("claims no direction it cannot establish", () => {
    const maven = { registry: "maven", version: "31.1-android" };
    expect(sentence(["31.1-jre"], maven)).toBe(
      "Version 31.1-jre fixes all 4 advisories.",
    );
    expect(sentence(["31.1-jre", "31.1-redhat"], maven)).toBe(
      "Versions 31.1-jre and 31.1-redhat fix all 4 advisories.",
    );
    expect(sentence(["31.1-jre", "32.0-jre"], maven)).toBe(
      "Upgrade to 32.0-jre fixes all 4 advisories; version 31.1-jre fixes them too.",
    );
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

describe("firstVerifiedVersion", () => {
  it.each([
    [["4.20.0", "5.0.0"], undefined, "4.20.0"],
    [["5.0.0", "4.20.0"], undefined, "4.20.0"],
    [["3.0.0", "5.0.0-rc.1"], undefined, "5.0.0-rc.1"],
    [["3.0.0", "3.1.0"], undefined, "3.0.0"],
    // The bundled sentence comes first, but only verified versions count.
    [["4.20.0", "5.0.0"], ["5.0.0"], "5.0.0"],
    [["4.20.0"], ["6.0.0"], "4.20.0"],
    [[], ["6.0.0"], undefined],
  ])("%j after %j: %s", (paths, stated, expected) => {
    expect(firstVerifiedVersion("npm", "4.17.1", paths, stated)).toBe(
      expected as string,
    );
  });
});

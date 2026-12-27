import { describe, expect, it } from "bun:test";
import { verifiedPaths } from "../../../core-internal/src/services/upgrade-path-test-helpers.js";
import {
  describedUpgradePaths,
  firstVerifiedVersion,
  packageUpgradeSentence,
  unpublishedPathNotice,
} from "./bundled-upgrades.js";

type Path = Parameters<typeof verifiedPaths>[number];
const prerelease = (version: string) => ({ version, prerelease: true });
const unclassified = (version: string) => ({ version, prerelease: null });
const older = (version: string) => ({ version, direction: "DOWNGRADE" });

describe("packageUpgradeSentence", () => {
  const sentence = (
    paths: Path[],
    over: Partial<Parameters<typeof packageUpgradeSentence>[0]> = {},
  ) =>
    packageUpgradeSentence({
      version: "4.0.0",
      paths: verifiedPaths(...paths).upgradePathDetails,
      direct: 4,
      bundled: false,
      ...over,
    });

  it.each<[Path[], string]>([
    [["4.1.0"], "Upgrade to 4.1.0 fixes all 4 advisories."],
    [
      ["4.1.0", "5.0.0", "6.0.0"],
      "Upgrade to 4.1.0, 5.0.0 or 6.0.0 fixes all 4 advisories.",
    ],
    // The backend's evidence decides, whatever the version looks like.
    [["31.1-rc-jre"], "Upgrade to 31.1-rc-jre fixes all 4 advisories."],
    [
      [prerelease("5.0.0-rc.1")],
      "Prerelease 5.0.0-rc.1 fixes all 4 advisories; no stable release is verified.",
    ],
    [
      [prerelease("5.0.0-rc.1"), prerelease("5.0.0-rc.2")],
      "Prereleases 5.0.0-rc.1 and 5.0.0-rc.2 fix all 4 advisories; no stable release is verified.",
    ],
    [
      [older("3.1.0")],
      "Downgrade to 3.1.0 fixes all 4 advisories; no newer stable release is verified.",
    ],
    [
      [older("3.9.0"), { ...older("3.8.0-rc.1"), prerelease: true }],
      "Downgrade to 3.9.0 or 3.8.0-rc.1 (prerelease) fixes all 4 advisories; no newer stable release is verified.",
    ],
    [
      [prerelease("5.0.0-rc.1"), older("3.1.0")],
      "Prerelease 5.0.0-rc.1 fixes all 4 advisories; downgrade to 3.1.0 fixes them too; no newer stable release is verified.",
    ],
    [[], "No upgrade is confirmed to fix them."],
  ])("%j", (paths, expected) => {
    expect(sentence(paths)).toBe(expected);
  });

  it.each<[Path[], string]>([
    [
      [unclassified("5.0.x")],
      "Newer version 5.0.x fixes all 4 advisories; GitHits could not tell whether 5.0.x is a prerelease.",
    ],
    [
      [prerelease("5.0.0-rc.1"), unclassified("5.0.x")],
      "Prerelease 5.0.0-rc.1 fixes all 4 advisories; newer version 5.0.x fixes them too; GitHits could not tell whether 5.0.x is a prerelease.",
    ],
    [
      [{ ...older("3.x"), prerelease: null }],
      "Downgrade to 3.x fixes all 4 advisories; GitHits could not tell whether 3.x is a prerelease.",
    ],
  ])("never presents an unclassified version as stable: %j", (paths, text) => {
    expect(sentence(paths)).toBe(text);
  });

  it("keeps the backend's order between kinds that alternate", () => {
    const paths = [
      prerelease("5.0.0-rc.1"),
      unclassified("5.0.x"),
      prerelease("5.1.0-rc.1"),
    ];
    expect(sentence(paths)).toBe(
      "Prerelease 5.0.0-rc.1 fixes all 4 advisories; newer version 5.0.x fixes them too; prerelease 5.1.0-rc.1 fixes them too; GitHits could not tell whether 5.0.x is a prerelease.",
    );
  });

  it("says which release the advisory names when the fix is another build of it", () => {
    const jre8 = {
      version: "12.10.2.jre8",
      sourceNamedVersion: "12.10.2.jre11",
    };
    expect(sentence([jre8], { direct: 1 })).toBe(
      "Upgrade to 12.10.2.jre8 fixes it; the advisory names 12.10.2.jre11, another build of the same release.",
    );
    // With several, it does not claim that each of them names it. Beside other
    // versions it says which one is meant.
    expect(sentence([jre8, "13.2.1.jre8"])).toBe(
      "Upgrade to 12.10.2.jre8 or 13.2.1.jre8 fixes all 4 advisories; an advisory names 12.10.2.jre11, another build of the same release as 12.10.2.jre8.",
    );
    expect(sentence([jre8], { direct: 1, bundled: true })).toContain(
      "fixes all of these advisories; an advisory names 12.10.2.jre11, another build of the same release.",
    );
    expect(sentence([{ ...jre8, prerelease: true }], { direct: 1 })).toBe(
      "Prerelease 12.10.2.jre8 fixes it; the advisory names 12.10.2.jre11, another build of the same release; no stable release is verified.",
    );
    expect(
      sentence([{ ...jre8, direction: "DOWNGRADE", prerelease: true }], {
        direct: 1,
      }),
    ).toBe(
      "Downgrade to 12.10.2.jre8 (prerelease) fixes it; the advisory names 12.10.2.jre11, another build of the same release; no newer stable release is verified.",
    );
  });

  it("names the releases of several other builds once, after the fixes", () => {
    const build = (version: string, sourceNamedVersion: string) => ({
      version,
      sourceNamedVersion,
    });
    const two = [
      build("12.10.2.jre8", "12.10.2.jre11"),
      build("13.2.1.jre8", "13.2.1.jre11"),
    ];
    expect(sentence(two, { direct: 1 })).toBe(
      "Upgrade to 12.10.2.jre8 or 13.2.1.jre8 fixes it; the advisory names 12.10.2.jre11 and 13.2.1.jre11, other builds of the same releases.",
    );
    expect(sentence(two)).toBe(
      "Upgrade to 12.10.2.jre8 or 13.2.1.jre8 fixes all 4 advisories; 12.10.2.jre11 and 13.2.1.jre11, other builds of the same releases, are each named by an advisory.",
    );
    // Only these are other builds, and both of one release.
    expect(
      sentence(["4.1.0", build("5.0.0.a", "5.0.0"), build("5.0.0.b", "5.0.0")]),
    ).toBe(
      "Upgrade to 4.1.0, 5.0.0.a or 5.0.0.b fixes all 4 advisories; an advisory names 5.0.0, another build of the same release as 5.0.0.a and 5.0.0.b.",
    );
    expect(
      sentence([
        "4.1.0",
        build("5.0.0.a", "5.0.0.b"),
        build("6.0.0.a", "6.0.0.b"),
      ]),
    ).toBe(
      "Upgrade to 4.1.0, 5.0.0.a or 6.0.0.a fixes all 4 advisories; 5.0.0.b and 6.0.0.b, other builds of the same releases as 5.0.0.a and 6.0.0.a, are each named by an advisory.",
    );
    // Across phrases, before what is not verified.
    expect(
      sentence(
        [
          { ...build("5.0.0-rc.a", "5.0.0-rc.b"), prerelease: true },
          {
            ...build("3.0.0-rc.a", "3.0.0-rc.b"),
            direction: "DOWNGRADE",
            prerelease: true,
          },
        ],
        { direct: 1 },
      ),
    ).toBe(
      "Prerelease 5.0.0-rc.a fixes it; downgrade to 3.0.0-rc.a (prerelease) fixes it too; the advisory names 5.0.0-rc.b and 3.0.0-rc.b, other builds of the same releases; no newer stable release is verified.",
    );
    // One release named again after another, in a phrase of its own.
    const alternating = [
      { ...build("5.0.0-rc.a", "5.0.0-rc.c"), prerelease: true },
      { ...build("5.0.x.a", "5.0.x.c"), prerelease: null },
      { ...build("5.0.0-rc.b", "5.0.0-rc.c"), prerelease: true },
    ];
    expect(sentence(alternating)).toBe(
      "Prerelease 5.0.0-rc.a fixes all 4 advisories; newer version 5.0.x.a fixes them too; prerelease 5.0.0-rc.b fixes them too; 5.0.0-rc.c and 5.0.x.c, other builds of the same releases, are each named by an advisory; GitHits could not tell whether 5.0.x.a is a prerelease.",
    );
  });

  it("claims no direction when the service gives no evidence", () => {
    const plain = (...upgradePaths: string[]) =>
      sentence([], { paths: describedUpgradePaths({ upgradePaths }) });
    expect(plain("5.0.0-rc.1")).toBe(
      "Version 5.0.0-rc.1 fixes all 4 advisories.",
    );
    expect(plain("3.1.0", "4.1.0")).toBe(
      "Versions 3.1.0 and 4.1.0 fix all 4 advisories.",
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
    // Its "Upgrade to" says nothing about these.
    expect(
      sentence(["4.1.0", unclassified("5.x")], {
        ...bundled,
        stated: ["4.1.0", "5.x"],
      }),
    ).toBe(
      "Newer version 5.x fixes all of these advisories; GitHits could not tell whether 5.x is a prerelease.",
    );
    // Nor that it is another build of the release an advisory names.
    expect(
      sentence(
        ["4.1.0", { version: "5.0.0.a", sourceNamedVersion: "5.0.0.b" }],
        { ...bundled, stated: ["4.1.0", "5.0.0.a"] },
      ),
    ).toBe(
      "Upgrade to 5.0.0.a fixes all of these advisories; an advisory names 5.0.0.b, another build of the same release.",
    );
    // A stable version it named still counts as verified.
    expect(
      sentence(["4.1.0", prerelease("5.0.0-rc.1")], {
        ...bundled,
        stated: ["4.1.0", "5.0.0-rc.1"],
      }),
    ).toBe("Prerelease 5.0.0-rc.1 fixes all of these advisories.");
    expect(sentence(["4.1.0"], bundled)).toBe(
      "Upgrade to 4.1.0 fixes all of these advisories.",
    );
  });

  it("says nothing without a version, an affected advisory or the backend's answer", () => {
    expect(sentence([], { paths: undefined })).toBeUndefined();
    expect(sentence(["4.1.0"], { version: null })).toBeUndefined();
    expect(sentence(["4.1.0"], { direct: 0 })).toBeUndefined();
  });
});

it("looks up the evidence of each version of upgradePaths", () => {
  const { upgradePathDetails } = verifiedPaths("2");
  expect(
    describedUpgradePaths({ upgradePaths: ["3", "2"], upgradePathDetails }),
  ).toEqual([{ version: "3" }, ...upgradePathDetails]);
  expect(describedUpgradePaths({ upgradePathDetails: [] })).toBeUndefined();
});

it("asks once for a retry when the registry check did not finish", () => {
  const notice = (...paths: Path[]) =>
    unpublishedPathNotice(verifiedPaths(...paths).upgradePathDetails);
  const open = (version: string) => ({ version, publication: "NOT_CHECKED" });
  expect(notice(open("4.1.0"))).toBe(
    "GitHits has not finished checking whether 4.1.0 is published. Try again shortly.",
  );
  expect(notice(open("4.1.0"), open("5.0.0"))).toBe(
    "GitHits has not finished checking whether 4.1.0 and 5.0.0 are published. Try again shortly.",
  );
  expect(notice("4.1.0")).toBeUndefined();
  expect(notice()).toBeUndefined();
  expect(unpublishedPathNotice([{ version: "4.1.0" }])).toBeUndefined();
});

it.each([
  [["4.20.0", "5.0.0"], undefined, "4.20.0"],
  [["5.0.0-rc.1", "3.0.0"], undefined, "5.0.0-rc.1"],
  // Downgrades keep the backend's order too.
  [["3.1.0", "3.0.0"], undefined, "3.1.0"],
  // The bundled sentence comes first, but only verified versions count.
  [["4.20.0", "5.0.0"], ["5.0.0"], "5.0.0"],
  [["4.20.0"], ["6.0.0"], "4.20.0"],
  [[], ["6.0.0"], undefined],
])(
  "reviews the version named first of %j after %j: %s",
  (paths, stated, expected) => {
    expect(firstVerifiedVersion(paths, stated)).toBe(expected as string);
  },
);

import { describe, expect, it } from "bun:test";
import { formatPlatformCoverage } from "./advisory-coverage.js";

type Result = Parameters<typeof formatPlatformCoverage>[0][number];

const component = (unresolved: string[], remaining: string[] = []) => ({
  component: "liba",
  candidateVersions: ["2"],
  clearedAdvisoryCount: 0,
  remainingAdvisoryIds: remaining,
  introducedAdvisoryIds: [],
  unresolvedAdvisoryIds: unresolved,
  unresolvedCandidateAdvisoryIds: [],
});
const row = (wheel: string, ids: string[], version = "2") => ({
  component: "liba",
  componentVersion: version,
  platform: wheel,
  unresolvedAdvisoryCount: ids.length,
  continuingAdvisoryCount: 0,
  reasons: [
    {
      summary: "The fix is on another branch.",
      nextStep: "Check the releases.",
      progress: "STOPPED",
      advisoryCount: ids.length,
      advisoryIds: ids,
    },
  ],
});
const check = (message: string, fields: object = {}) => ({
  reason: "fixture",
  message,
  nextStep: "",
  advisoryId: null,
  component: null,
  ...fields,
});
const result = (platform: string, fields: Partial<Result> = {}): Result => ({
  platform,
  coverageGaps: [],
  componentCoverage: [],
  components: [],
  ...fields,
});
const text = (...results: Result[]) =>
  formatPlatformCoverage(results, "cli").join("\n");

describe("coverage of an upgrade on several platforms", () => {
  it("lists equal component rows once, under the names of the installed wheels", () => {
    const on = (platform: string, wheel: string) =>
      result(platform, {
        componentCoverage: [row(wheel, ["CVE-1", "CVE-2"])],
        components: [component(["CVE-1", "CVE-2"])],
      });
    expect(text(on("x64", "new_x64"), on("arm", "new_arm"))).toBe(
      [
        "GitHits could not determine whether 2 bundled advisories apply.",
        "  liba 2 (x64, arm): 2 advisories",
        "    Check the releases.",
        "      2: The fix is on another branch.",
        "        IDs: CVE-1, CVE-2",
      ].join("\n"),
    );
  });

  it("names the platform of a row the others lack", () => {
    const only = text(
      result("x64", {
        componentCoverage: [row("x64", ["CVE-1"])],
        components: [component(["CVE-1"])],
      }),
      result("arm"),
    );
    expect(only).toContain("1 bundled advisory applies on x64.");
    expect(only).toContain("  liba 2 (x64): 1 advisory");
  });

  it("keeps rows apart that differ, and an advisory undecided on one platform only", () => {
    const split = text(
      result("x64", {
        componentCoverage: [row("x64", ["CVE-1"])],
        components: [component(["CVE-1"])],
      }),
      result("arm", {
        componentCoverage: [row("arm", ["CVE-2"])],
        components: [component(["CVE-2"], ["CVE-1"])],
      }),
    );
    expect(split).toContain("  liba 2 (x64): 1 advisory");
    expect(split).toContain("  liba 2 (arm): 1 advisory");
    // CVE-1 is confirmed on arm and still undecided on x64.
    expect(split).toContain(
      "1 of the affected advisories is also undecided for another component, version or platform.",
    );
  });

  it("states a check once, with its platforms unless all have it", () => {
    const shared = check("The inventory is incomplete.");
    expect(
      text(
        result("x64", {
          coverageGaps: [shared, check("The build is unknown.")],
        }),
        result("arm", { coverageGaps: [shared] }),
        result("musl", {
          coverageGaps: [shared, check("The build is unknown.")],
        }),
      ),
    ).toBe("The inventory is incomplete.\nx64, musl: The build is unknown.");
  });

  it("gives advisories without a check a line per set of platforms", () => {
    // Another platform's row must not hide that one here has no check.
    const lines = text(
      result("x64", {
        componentCoverage: [row("x64", ["CVE-1"])],
        components: [component(["CVE-1"])],
      }),
      result("arm", { components: [component(["CVE-1"])] }),
      result("musl", { components: [component(["CVE-1"])] }),
    );
    expect(lines).toContain(
      "  liba (arm, musl): 1 advisory without a per-advisory check\n    IDs: CVE-1",
    );
  });

  it("puts a component check under its row, else names the component", () => {
    const about = { component: "liba", componentVersion: "2" };
    const lines = text(
      result("x64", {
        componentCoverage: [row("new_x64", ["CVE-1"])],
        components: [component(["CVE-1"])],
        coverageGaps: [
          check("The build is unconfirmed.", { ...about, platform: "new_x64" }),
        ],
      }),
      result("arm", {
        coverageGaps: [check("The build is unconfirmed.", about)],
      }),
    );
    expect(lines).toContain("    Check incomplete: The build is unconfirmed.");
    expect(lines).toContain(
      "arm:\n  Incomplete checks for bundled components\n    liba 2: The build is unconfirmed.",
    );
  });
});

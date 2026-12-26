import { describe, expect, it } from "bun:test";
import { upgradeOutcome } from "./bundled-upgrades.js";

const ids = (count: number, start = 1) =>
  Array.from({ length: count }, (_, at) => `CVE-2030-${start + at}`);

const candidate = (over: object = {}, component: object = {}) => ({
  version: "2.0.0",
  status: "STILL_AFFECTED",
  requiredGlibcVersion: null,
  packageCheck: "NON_AFFECTING",
  coverageGaps: [],
  componentCoverage: [],
  ...over,
  components: [
    {
      component: "libfoo",
      fixesComponent: false,
      candidateVersions: [],
      clearedAdvisoryCount: 0,
      remainingAdvisoryIds: ids(5),
      introducedAdvisoryIds: [],
      unresolvedAdvisoryIds: [],
      unresolvedCandidateAdvisoryIds: [],
      ...component,
    },
  ],
});

const outcome = (
  candidates: ReturnType<typeof candidate>[],
  {
    status = "NO_VERIFIED_REPLACEMENT",
    direct = false,
    installed = 5,
    coverageGaps = [] as { reason: string }[],
  } = {},
) =>
  upgradeOutcome(
    "demo",
    new Map([["libfoo", new Set(ids(installed))]]),
    { status, candidates: candidates as never, coverageGaps },
    direct,
  );

const worse = candidate({}, { introducedAdvisoryIds: ids(3, 100) });
const helps = candidate(
  { version: "1.5.0", status: "PARTIAL" },
  { clearedAdvisoryCount: 3, remainingAdvisoryIds: ids(2, 4) },
);

describe("upgradeOutcome", () => {
  it("says that no upgrade fixes them when every verdict is definite", () => {
    expect(outcome([worse, candidate({ version: "1.5.0" })]).sentence).toBe(
      "No upgrade fixes them: 2.0.0 leaves 5 and adds 3; 1.5.0 leaves 5.",
    );
  });

  it("does not claim more than the verdicts", () => {
    const unverified = candidate({ version: "3.0.0", status: "UNVERIFIED" });
    expect(outcome([worse, unverified]).sentence).toBe(
      "No upgrade is confirmed to fix them: 2.0.0 leaves 5 and adds 3; 3.0.0 is unverified.",
    );
    // Another status leaves the answer open.
    expect(outcome([worse], { status: "FUTURE" }).sentence).toStartWith(
      "No upgrade is confirmed to fix them:",
    );
    expect(outcome([], { status: "FUTURE" }).sentence).toBe(
      "No upgrade is confirmed to fix them.",
    );
  });

  it("puts an upgrade that fixes something first and still names the others", () => {
    const result = outcome([worse, helps]);
    expect(result.sentence).toBe(
      "Upgrade to 1.5.0 fixes 3 of 5 bundled advisories; 2.0.0 leaves 5 and adds 3.",
    );
    expect(result).toMatchObject({ verified: false, reviewTarget: "1.5.0" });
  });

  it("offers no single upgrade to review when several help", () => {
    expect(
      outcome([helps, { ...helps, version: "1.6.0" }]).reviewTarget,
    ).toBeUndefined();
  });

  it.each([
    [1, "the bundled advisory"],
    [2, "both bundled advisories"],
    [5, "all 5 bundled advisories"],
  ])("states a verified upgrade for %i advisories", (installed, fixed) => {
    const result = outcome(
      [
        candidate(
          { status: "VERIFIED" },
          { clearedAdvisoryCount: installed, remainingAdvisoryIds: [] },
        ),
      ],
      { status: "VERIFIED_REPLACEMENT_AVAILABLE", installed },
    );
    expect(result.sentence).toBe(`Upgrade to 2.0.0 fixes ${fixed} (verified).`);
    expect(result.verified).toBe(true);
  });

  it("tells whether the upgrade also clears an affected package", () => {
    expect(outcome([helps], { direct: true }).sentence).toBe(
      "Upgrade to 1.5.0 fixes 3 of 5 bundled advisories (package itself not affected).",
    );
    expect(
      outcome([candidate({ packageCheck: "AFFECTED" })], { direct: true })
        .sentence,
    ).toBe(
      "No upgrade fixes the bundled advisories: 2.0.0 leaves 5 (package itself affected).",
    );
  });

  it("states undecided advisories and platform requirements of an upgrade", () => {
    expect(
      outcome([
        candidate(
          { status: "CONDITIONAL_PLATFORM", requiredGlibcVersion: "2.34" },
          {
            clearedAdvisoryCount: 4,
            remainingAdvisoryIds: [],
            unresolvedAdvisoryIds: ids(1),
          },
        ),
      ]).sentence,
    ).toBe(
      "Upgrade to 2.0.0 fixes 4 of 5 bundled advisories (outcome unknown for 1 of the 5), requires glibc 2.34+.",
    );
  });

  it("says why there is no upgrade to compare", () => {
    expect(outcome([], { status: "NO_NEWER_STABLE_RELEASE" }).sentence).toBe(
      "No upgrade is available: there is no newer stable demo release.",
    );
    const running = { status: "CHECKS_IN_PROGRESS" };
    const generic =
      "GitHits has not finished checking newer package releases for these fixes.";
    expect(outcome([], running).sentence).toBe(generic);
    expect(outcome([helps], running).sentence).toBe(
      `Upgrade to 1.5.0 fixes 3 of 5 bundled advisories. ${generic}`,
    );
    // The backend's own reason replaces the general one.
    expect(
      outcome([], {
        ...running,
        coverageGaps: [
          { reason: "other" },
          { reason: "upgrade_catalog_unavailable" },
        ],
      }).sentence,
    ).toBe(
      "GitHits could not check which newer versions of this package are available.",
    );
    // An upgrade that is still being checked says so itself.
    expect(
      outcome([candidate({ status: "CHECKS_IN_PROGRESS" })], running).sentence,
    ).toBe(
      "No upgrade is confirmed to fix them: 2.0.0 is still being checked.",
    );
  });
});

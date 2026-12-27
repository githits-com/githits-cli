import { describe, expect, it } from "bun:test";
import { formatUpgradeCoverage } from "./advisory-coverage.js";

type Result = Parameters<
  typeof formatUpgradeCoverage
>[0][number]["results"][number];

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
  formatUpgradeCoverage([{ version: "2", results }], "cli").own[0]?.join("\n");
/** Two upgrades, then what they have in common. */
const both = (first: Result[], second: Result[]) => {
  const { own, shared } = formatUpgradeCoverage(
    [
      { version: "3", results: first },
      { version: "2", results: second },
    ],
    "cli",
  );
  return {
    own: own.map((lines) => lines.join("\n")),
    shared: shared.map(({ versions, lines }) => [versions, lines.join("\n")]),
  };
};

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

  /** A check of one advisory that no component row holds. */
  const about = (id: string, fields: object = {}) =>
    check(`The range of ${id} has no end.`, {
      advisoryId: id,
      nextStep: "Ask the publisher.",
      ...fields,
    });
  const line = (id: string) =>
    `  The range of ${id} has no end. Ask the publisher.\n  Details: githits vulns ${id}`;

  it("folds each advisory's check by itself, counted per set of platforms", () => {
    expect(
      text(
        result("x64", { coverageGaps: [about("CVE-1"), about("CVE-2")] }),
        result("arm", { coverageGaps: [about("CVE-1")] }),
      ),
    ).toBe(
      [
        "1 undecided advisory",
        line("CVE-1"),
        "x64:",
        "  1 undecided advisory",
        ...line("CVE-2")
          .split("\n")
          .map((part) => `  ${part}`),
      ].join("\n"),
    );
  });

  it("states a check of several upgrades once, for all of them", () => {
    const shared = [
      check("The inventory is incomplete."),
      about("CVE-1"),
      about("CVE-2"),
    ];
    const on = (platform: string, ...more: ReturnType<typeof check>[]) =>
      result(platform, { coverageGaps: [...shared, ...more] });
    expect(
      both(
        [on("x64", about("CVE-3")), on("arm", about("CVE-3"))],
        [on("x64"), on("arm")],
      ),
    ).toEqual({
      own: [`1 undecided advisory\n${line("CVE-3")}`, ""],
      shared: [
        [
          ["3", "2"],
          `The inventory is incomplete.\n2 undecided advisories\n${line("CVE-1")}\n${line("CVE-2")}`,
        ],
      ],
    });
  });

  it("keeps two versions of a library apart in a check of several upgrades", () => {
    const on = () => [
      result("x64", {
        coverageGaps: ["1", "2"].map((componentVersion) =>
          about("CVE-1", { component: "liba", componentVersion }),
        ),
      }),
    ];
    const entry = `  1 undecided advisory\n${line("CVE-1").replace(/^/gm, "  ")}`;
    expect(both(on(), on())).toEqual({
      own: ["", ""],
      shared: [[["3", "2"], `liba 1:\n${entry}\nliba 2:\n${entry}`]],
    });
  });

  it("names the platforms of a shared check, per upgrade where they differ", () => {
    const incomplete = result("x64", {
      coverageGaps: [check("The inventory is incomplete.")],
    });
    const arm = { ...incomplete, platform: "arm" };
    expect(
      both([incomplete, result("arm")], [incomplete, result("arm")]).shared,
    ).toEqual([[["3", "2"], "x64: The inventory is incomplete."]]);
    expect(both([incomplete, arm], [incomplete, result("arm")]).shared).toEqual(
      [[["3", "2"], "3 (x64, arm); 2 (x64): The inventory is incomplete."]],
    );
  });

  it.each([
    ["component", { component: "liba" }, { component: "libb" }],
    [
      "version",
      { component: "liba", componentVersion: "1" },
      { component: "liba", componentVersion: "2" },
    ],
    ["next step", { nextStep: "Wait." }, { nextStep: "Ask." }],
    [
      "retry",
      { retryAt: "2030-01-01T00:00:00Z" },
      { retryAt: "2030-01-02T00:00:00Z" },
    ],
    ["progress", { progress: "STOPPED" }, { progress: "CONTINUING" }],
  ])("keeps checks apart that differ in their %s", (_, first, second) => {
    const { own, shared } = both(
      [result("x64", { coverageGaps: [about("CVE-1", first)] })],
      [result("x64", { coverageGaps: [about("CVE-1", second)] })],
    );
    expect(shared).toEqual([]);
    for (const lines of own) expect(lines).toContain("CVE-1");
  });

  it("states a platform's reason above its checks and not again in an Also line", () => {
    const reason = {
      code: "fixture",
      summary: "Tags are missing.",
      nextStep: "Compare the files.",
      retryAt: null,
    };
    const about = (message: string) => ({
      ...check(message, {
        advisoryId: "CVE-1",
        component: "liba",
        componentVersion: "2",
      }),
      nextStep: "Compare the files.",
    });
    const on = (platform: string, message: string, fields: object = {}) =>
      result(platform, {
        coverageGaps: [about(message), check("The archive is new.")],
        componentCoverage: [row(platform, ["CVE-1"])],
        components: [component(["CVE-1"])],
        reason,
        ...fields,
      });
    expect(text(on("x64", "Tags are missing."))).toBe(
      [
        "Undecided: Tags are missing. Compare the files.",
        "GitHits could not determine whether 1 bundled advisory applies.",
        "  liba 2: 1 advisory",
        "    Check the releases.",
        "      1: The fix is on another branch.",
        "        IDs: CVE-1",
        "The archive is new.",
      ].join("\n"),
    );
    // What the reason leaves out stays, and so does everything without one.
    expect(text(on("x64", "Tags are missing. One is signed."))).toContain(
      "Also: One is signed.\n",
    );
    expect(text(on("x64", "Tags are missing.", { reason: null }))).toContain(
      "Also: Tags are missing. Compare the files.\n",
    );
    const later = { ...reason, retryAt: "2026-12-27T10:00:00Z" };
    expect(
      text(
        on("x64", "Tags are missing."),
        on("arm", "Tags are missing."),
        on("musl", "Tags are missing.", { reason: later }),
      )?.split("\n"),
    ).toEqual(
      expect.arrayContaining([
        "Undecided (x64, arm): Tags are missing. Compare the files.",
        "Undecided (musl): Tags are missing. Compare the files. Read again after 2026-12-27T10:00:00Z.",
      ]),
    );
  });

  it.each([
    ["code", { code: "other" }],
    ["summary", { summary: "The registry has no wheel." }],
    ["nextStep", { nextStep: "Ask the publisher." }],
    ["retryAt", { retryAt: "2026-12-27T10:00:50Z" }],
  ])("keeps verbose reasons that differ only in %s apart", (_, change) => {
    const reason = {
      code: "fixture",
      summary: "Tags are missing.",
      nextStep: "Compare the files.",
      retryAt: "2026-12-27T10:00:10Z",
    };
    const lines = text(
      result("x64", { reason }),
      result("arm", { reason: { ...reason, ...change } }),
    )?.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines?.[0]).toStartWith("Undecided (x64): ");
    expect(lines?.[1]).toStartWith("Undecided (arm): ");
  });

  it.each([
    // The text of both starts with "Check e.g.", which is not a sentence.
    ["Check e.g. the source archive.", "Check e.g. the wheel tags."],
    ["Check e.g. OpenSSL releases.", "Check e.g. OpenSSL tags."],
    ["Fixed in approx. 3.5 only.", "Fixed in approx. 3.4 only."],
    ["Fixed in v. 3.5 only.", "Fixed in v. 3.4 only."],
    ["Files, etc. The tags differ.", "Files, etc. The names differ."],
  ])("never cuts a sentence in an Also line: %s", (message, summary) => {
    const about = check(message, {
      advisoryId: "CVE-1",
      component: "liba",
      componentVersion: "2",
    });
    expect(
      text(
        result("x64", {
          coverageGaps: [about],
          componentCoverage: [row("x64", ["CVE-1"])],
          components: [component(["CVE-1"])],
          reason: { code: "a", summary, nextStep: "", retryAt: null },
        }),
      ),
    ).toContain(`Also: ${message}`);
  });

  it("leaves out a whole sentence that ends in a version", () => {
    const about = check("Fixed in 3.5-1.el8_10. The build has 3.4.", {
      advisoryId: "CVE-1",
      component: "liba",
      componentVersion: "2",
    });
    expect(
      text(
        result("x64", {
          coverageGaps: [about],
          componentCoverage: [row("x64", ["CVE-1"])],
          components: [component(["CVE-1"])],
          reason: {
            code: "a",
            summary: "Fixed in 3.5-1.el8_10. Rebuild it.",
            nextStep: "",
            retryAt: null,
          },
        }),
      ),
    ).toContain("Also: The build has 3.4.");
  });
});

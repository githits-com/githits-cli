import { describe, expect, it } from "bun:test";
import {
  formatComponentCoverage,
  formatUpgradeCoverage,
  formatVerboseCoverage,
} from "./advisory-coverage.js";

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
    // The same text in one field, and any gap when there is no reason.
    const whole = "Tags are missing.\n Compare the files.";
    expect(text(on("x64", whole))).not.toContain("Also:");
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
    ["The tags are missing.", "The names are missing."],
    ["Tags are missing", "Tags are missing."],
    ["Tags are missing. One is signed.", "Tags are missing."],
    [
      "Contact Prof. Adams about the fix.",
      "Contact Prof. Brown about the build.",
    ],
    ["Fixed in 1.3. Debian packages only.", "Fixed in 1.3. Rebuild it."],
  ])("prints a check whole when any of it differs: %s", (message, summary) => {
    const fields = {
      advisoryId: "CVE-1",
      component: "liba",
      componentVersion: "2",
    };
    const reason = {
      code: "a",
      summary,
      nextStep: "Compare the files.",
      retryAt: null,
    };
    const lines = (nextStep: string, own = message) =>
      text(
        result("x64", {
          coverageGaps: [{ ...check(own, fields), nextStep }],
          componentCoverage: [row("x64", ["CVE-1"])],
          components: [component(["CVE-1"])],
          reason,
        }),
      );
    expect(lines(reason.nextStep)).toContain(
      `Also: ${message} Compare the files.`,
    );
    expect(lines(reason.nextStep, summary)).not.toContain("Also:");
    // Another action is not what the reason says.
    expect(lines("Ask the publisher.", summary)).toContain(
      `Also: ${summary} Ask the publisher.`,
    );
  });

  // The backend sends no message for a check that the reasons explain.
  it.each([
    ["a listed advisory", "CVE-1"],
    // The rows can list the advisory under another of its IDs.
    ["an alias of one", "GHSA-1"],
  ])("prints nothing for an explained check of %s", (_, advisoryId) => {
    const explained = {
      ...check("", {
        advisoryId,
        component: "liba",
        componentVersion: "2",
        platform: "x64",
      }),
      nextStep: "Check the releases.",
    };
    const upgrade = (coverageGaps: Result["coverageGaps"]) =>
      result("x64", {
        coverageGaps,
        componentCoverage: [row("x64", ["CVE-1"])],
        components: [component(["CVE-1"])],
      });
    const without = both([upgrade([])], [upgrade([])]);
    expect(both([upgrade([explained])], [upgrade([explained])])).toEqual(
      without,
    );
    const rows = [row("x64", ["CVE-1"])];
    const release = (gaps: (typeof explained)[]) => [
      formatComponentCoverage(rows, { gaps }),
      formatVerboseCoverage(gaps, rows, "cli"),
    ];
    expect(release([explained])).toEqual(release([]));
    // The reasons have no retry time, so a check with one still says so.
    const retry = { ...explained, retryAt: "2026-12-28T10:00:00Z" };
    expect(release([retry]).flat().join("\n")).toMatch(
      /Check the releases\..*2026-12-28T10:00:00Z|2026-12-28T10:00:00Z.*Check the releases\./s,
    );
  });

  it("puts what several checks add under the one reason that lists them all", () => {
    const base = row("x64", ["CVE-3", "CVE-1", "CVE-2"]);
    const [all] = base.reasons;
    const lines = formatComponentCoverage(
      [
        {
          ...base,
          reasons: [
            all!,
            ...["CVE-1", "CVE-2", "CVE-3"].map((id) => ({
              ...all!,
              summary: `Tags of ${id} are missing.`,
              advisoryCount: 1,
              advisoryIds: [id],
            })),
          ],
        },
      ],
      {
        gaps: ["CVE-1", "CVE-2", "CVE-3"].map((advisoryId) => ({
          ...check("Verified build a.", {
            advisoryId,
            component: "liba",
            componentVersion: "2",
          }),
          nextStep: "Check the releases.",
        })),
      },
    );
    const at = lines.indexOf("        Also: Verified build a.");
    // The reason's own list has the IDs.
    expect(lines.slice(at - 1, at + 2)).toEqual([
      "        IDs: CVE-3, CVE-1, CVE-2",
      "        Also: Verified build a.",
      "      1: Tags of CVE-1 are missing.",
    ]);
  });

  it("puts such a note after the reasons when a pointer covers part of the list", () => {
    // The installed release has CVE-1 undecided for the same reason.
    const ids = ["CVE-1", "CVE-2", "CVE-3"];
    const installed = row("x64", ["CVE-1"]);
    const lines = formatUpgradeCoverage(
      [
        {
          version: "2",
          results: [
            result("x64", {
              coverageGaps: ids.map((advisoryId) => ({
                ...check("Verified build a.", {
                  advisoryId,
                  component: "liba",
                  componentVersion: "2",
                }),
                nextStep: "Check the releases.",
              })),
              componentCoverage: [row("x64", ids)],
              components: [component(ids)],
            }),
          ],
        },
      ],
      "cli",
      { name: "demo 1", where: "above", rows: [installed], gaps: [] },
    ).own[0];
    expect(lines?.slice(-5)).toEqual([
      "    Check the releases.",
      "      2: The fix is on another branch.",
      "        IDs: CVE-2, CVE-3",
      "    Also: Verified build a.",
      "      IDs: CVE-1, CVE-2, CVE-3",
    ]);
  });

  it("refers to an equal ID list by the ID it starts with", () => {
    const base = row("x64", ["CVE-3", "CVE-1", "CVE-2"]);
    const [first] = base.reasons;
    expect(
      formatComponentCoverage([
        {
          ...base,
          reasons: [
            first!,
            {
              ...first!,
              summary: "The range is open.",
              advisoryIds: ["CVE-1", "CVE-2", "CVE-3"],
            },
          ],
        },
      ]).at(-1),
    ).toBe("        The same 3 as above, from CVE-3 on.");
  });

  it("refers only to ID lists it printed", () => {
    const ids = ["CVE-1", "CVE-2", "CVE-3"];
    const base = {
      ...row("x64", ids),
      versionMatchedAdvisoryIds: ids,
    };
    const reason = (summary: string, advisoryIds: string[]) => ({
      ...base.reasons[0]!,
      summary,
      advisoryIds,
    });
    const lines = formatComponentCoverage(
      [
        {
          ...base,
          reasons: [
            reason("Tags are missing.", ["CVE-3", "CVE-1", "CVE-2"]),
            reason("The range is open.", ids),
          ],
        },
      ],
      { possibleListed: true },
    );
    // Both refer to the list above the row, which starts at CVE-1.
    expect(lines.filter((line) => /IDs:|same 3|All 3/.test(line))).toEqual([
      "        All 3 listed above as possibly affecting it.",
      "        All 3 listed above as possibly affecting it.",
    ]);
  });

  it("adds the same to a row as a check of the release itself", () => {
    const base = row("x64", ["CVE-1"]);
    const own = {
      ...base,
      reasons: [
        {
          ...base.reasons[0]!,
          summary: "Fixed in 1.3. Contact Prof. Brown about the build.",
        },
      ],
    };
    const gap = {
      ...check("Fixed in 1.3. Contact Prof. Adams about the fix.", {
        advisoryId: "CVE-1",
        component: "liba",
        componentVersion: "2",
      }),
      nextStep: "Check the releases.",
    };
    const release = formatComponentCoverage([own], { gaps: [gap] });
    expect(release.join("\n")).toContain("Also: ");
    expect(
      text(
        result("x64", {
          coverageGaps: [gap],
          componentCoverage: [own],
          components: [component(["CVE-1"])],
          reason: {
            code: "a",
            summary: "Tags are missing.",
            nextStep: "",
            retryAt: null,
          },
        }),
      )?.split("\n"),
    ).toEqual(["Undecided: Tags are missing.", ...release]);
  });

  it.each([
    [
      "retry time",
      { retryAt: "2026-12-28T10:00:00Z" },
      "Also (scheduled retry: 2026-12-28T10:00:00Z): Tags are missing.",
    ],
    [
      "origin",
      {
        distributionOrigins: [
          {
            evidenceKind: "DECLARED_SBOM",
            distribution: "centos",
            packageName: "liba",
            release: "2-1.el7",
            declarationPath: "demo.dist-info/sboms/a.json",
          },
        ],
      },
      "Also: Tags are missing.\n          Origin: centos liba 2-1.el7\n            Declared in: demo.dist-info/sboms/a.json",
    ],
  ])(
    "keeps a check equal to the reason that has its own %s",
    (_, own, shown) => {
      const lines = text(
        result("x64", {
          coverageGaps: [
            check("Tags are missing.", {
              advisoryId: "CVE-1",
              component: "liba",
              componentVersion: "2",
              ...own,
            }),
          ],
          componentCoverage: [row("x64", ["CVE-1"])],
          components: [component(["CVE-1"])],
          reason: {
            code: "a",
            summary: "Tags are missing.",
            nextStep: "",
            retryAt: "2026-12-27T10:00:00Z",
          },
        }),
      );
      expect(lines).toContain(shown);
    },
  );

  it("leaves a reason to the rows that give the cause of each of its advisories", () => {
    const [stated] = row("x64", ["CVE-1"]).reasons;
    const reason = {
      code: "diverged_git_fix_boundary",
      summary: "Git history does not show whether this release has the fix.",
      nextStep: stated!.nextStep,
      retryAt: null,
    };
    // The backend sends no message for a check that the row explains.
    const about = (fields: object = {}, message = "") => ({
      ...check(message, {
        advisoryId: "CVE-1",
        component: "liba",
        componentVersion: "2",
      }),
      reason: "DIVERGED_GIT_FIX_BOUNDARY",
      nextStep: stated!.nextStep,
      ...fields,
    });
    const on = (gap: ReturnType<typeof about>, fields: object = {}) =>
      text(
        result("x64", {
          coverageGaps: [gap],
          componentCoverage: [row("x64", ["CVE-1"])],
          components: [component(["CVE-1"])],
          reason: { ...reason, ...fields },
        }),
      );
    const rows = [
      "GitHits could not determine whether 1 bundled advisory applies.",
      "  liba 2: 1 advisory",
      "    Check the releases.",
      "      1: The fix is on another branch.",
      "        IDs: CVE-1",
    ].join("\n");
    expect(on(about())).toBe(rows);
    expect(on(about(), { retryAt: "2026-12-27T10:00:00Z" })).toBe(
      `Undecided: Read again after 2026-12-27T10:00:00Z.\n${rows}`,
    );
    // Nothing says that the rows explain these.
    const kept = `Undecided: ${reason.summary}`;
    expect(on(about({}, "The tag is missing."))).toContain(kept);
    expect(on(about({ reason: "another_check" }))).toContain(kept);
    expect(on(about(), { nextStep: "Ask the publisher." })).toContain(
      `${kept} Ask the publisher.`,
    );
  });

  it("keeps the retry time of a reason that the component rows give", () => {
    const [stated] = row("x64", ["CVE-1"]).reasons;
    const reason = {
      code: "fixture",
      summary: stated!.summary,
      nextStep: stated!.nextStep,
      retryAt: "2026-12-27T10:00:00Z",
    };
    const on = (platform: string, fields: object = {}) =>
      result(platform, {
        componentCoverage: [row(platform, ["CVE-1"])],
        components: [component(["CVE-1"])],
        reason: { ...reason, ...fields },
      });
    const lines = (...results: Result[]) =>
      text(...results)
        ?.split("\n")
        .filter((line) => line.startsWith("Undecided"));
    expect(lines(on("x64", { retryAt: null }))).toEqual([]);
    expect(lines(on("x64"))).toEqual([
      "Undecided: Read again after 2026-12-27T10:00:00Z.",
    ]);
    expect(lines(on("x64"), on("arm", { retryAt: null }))).toEqual([
      "Undecided (x64): Read again after 2026-12-27T10:00:00Z.",
    ]);
  });

  it("lists an advisory as new or as undecided, not as both", () => {
    const about = (advisoryId: string) =>
      check(`${advisoryId} has no fix record.`, {
        advisoryId,
        component: "liba",
        componentVersion: "2",
      });
    const lines = text(
      result("x64", {
        coverageGaps: [about("CVE-1"), about("CVE-2"), about("CVE-3")],
        components: [
          {
            ...component([], ["CVE-3"]),
            introducedAdvisoryIds: ["CVE-1"],
            unresolvedCandidateAdvisoryIds: ["CVE-2"],
          },
        ],
      }),
    );
    expect(lines).toContain("CVE-2 has no fix record.");
    expect(lines).not.toMatch(/CVE-[13]/);
  });

  describe("an upgrade with the installed release's reasons", () => {
    const ids = ["CVE-1", "CVE-2", "CVE-3"];
    const about = (fields: object = {}) => ({
      ...check("See https://example.test/notice.", {
        advisoryIds: ids,
        advisoryCount: ids.length,
        component: "liba",
        componentVersion: "2",
        platform: "x64",
      }),
      ...fields,
    });
    const upgrade = (
      gaps: object[],
      listed: object[] = [],
      /** What the rows of the upgrade and of the installed release have. */
      own: object = {},
      theirs: object = own,
    ) =>
      formatUpgradeCoverage(
        [
          {
            version: "3",
            results: ["x64", "arm"].map((platform) =>
              result(platform, {
                coverageGaps: gaps.filter(
                  (gap) =>
                    ((gap as { platform?: string }).platform ?? platform) ===
                    platform,
                ) as never,
                componentCoverage: [{ ...row(platform, ids), ...own }],
                components: [component(ids)],
              }),
            ),
          },
        ],
        "cli",
        {
          name: "demo 1",
          where: "above",
          rows: ["x64", "arm"].map((platform) => ({
            ...row(platform, ids),
            ...theirs,
          })),
          gaps: listed as never,
        },
      ).own[0] ?? [];
    const pointer =
      "    The same advisories, for the same reasons, as in demo 1; they are listed above.";

    it("keeps what only its own checks say", () => {
      expect(upgrade([])).toContain(pointer);
      expect(upgrade([]).join()).not.toContain("Also");
      const lines = upgrade([
        about(),
        about({
          message: "Ask the vendor.",
          platform: "arm",
          progress: "REQUEST_AGAIN",
          retryAt: "2030-01-02T03:04:05Z",
          advisoryIds: ["CVE-2"],
          advisoryCount: 1,
        }),
      ]);
      expect(lines.slice(-5)).toEqual([
        pointer,
        "    Also (x64): See https://example.test/notice.",
        "      IDs: CVE-1, CVE-2, CVE-3",
        "    Also (arm, request again after 2030-01-02T03:04:05Z): Ask the vendor.",
        "      IDs: CVE-2",
      ]);
    });

    it("leaves a check to the installed release only when it is the same there", () => {
      expect(upgrade([about()], [about()]).join()).not.toContain("Also");
      expect(
        upgrade(
          [about()],
          [about({ advisoryIds: ["CVE-1"], advisoryCount: 1 })],
        ).join("\n"),
      ).toContain("Also (x64): See https://example.test/notice.");
    });

    it("tells checks of different builds apart", () => {
      const build = (release: string) => ({
        distributionOrigins: [
          {
            evidenceKind: "VERIFIED_BUILD",
            distribution: "alpine",
            stream: "alpine:3.22",
            packageName: "liba",
            release,
          },
        ],
      });
      const [first, second] = [build("2-r0"), build("2-r1")];
      const also = "Also (x64): See https://example.test/notice.";
      // Each row lists its own build, so neither check names it again.
      expect(
        upgrade([about(first)], [about(first)], first).join(),
      ).not.toContain("Also");
      expect(
        upgrade([about(second)], [about(first)], second, first).join("\n"),
      ).toContain(also);
      // Nor is a check without a build the same as one about a build.
      expect(upgrade([about()], [about(first)], first).join("\n")).toContain(
        also,
      );
    });

    it("tells a check that runs from one that stopped", () => {
      const [stopped] = row("x64", ids).reasons;
      const mixed = {
        reasons: [
          stopped!,
          { ...stopped!, summary: "A check runs.", progress: "CONTINUING" },
        ],
      };
      const running = about({ progress: "CONTINUING" });
      expect(upgrade([running], [running], mixed).join()).not.toContain("Also");
      expect(upgrade([running], [about()], mixed).slice(2)).toEqual([
        pointer,
        "    Also (x64, still being checked): See https://example.test/notice.",
        "      IDs: CVE-1, CVE-2, CVE-3",
      ]);
    });

    it("points to the part of the advisories that it shares", () => {
      const [reason] = row("x64", ids).reasons;
      const part = (advisoryIds: string[], summary: string) => ({
        ...reason!,
        summary,
        advisoryIds,
        advisoryCount: advisoryIds.length,
      });
      const lines = upgrade(
        [about()],
        [],
        {
          reasons: [
            part(["CVE-1", "CVE-2"], reason!.summary),
            part(["CVE-3"], "The tag is missing."),
          ],
        },
        {},
      );
      expect(lines.slice(2)).toEqual([
        "    2 of the 3 advisories listed above for demo 1, for the same reasons: all but CVE-3.",
        "    Check the releases.",
        "      1: The tag is missing.",
        "        IDs: CVE-3",
        "    Also (x64): See https://example.test/notice.",
        "      IDs: CVE-1, CVE-2, CVE-3",
      ]);
    });
  });
});

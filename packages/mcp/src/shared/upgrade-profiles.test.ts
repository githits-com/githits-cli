import { describe, expect, it } from "bun:test";
import type { BundledUpgradeProfile } from "@githits/core-internal";
import {
  bundledUpgradePlatform,
  scopedUpgradeOutcome,
} from "./bundled-upgrades.js";
import { upgradePlatforms } from "./upgrade-profiles.js";

const TAGS = {
  "linux-x64": "manylinux_2_17_x86_64",
  "linux-arm64": "manylinux_2_17_aarch64",
  "linuxmusl-x64": "musllinux_1_1_x86_64",
} as const;
type Profile = keyof typeof TAGS;
const X64 = TAGS["linux-x64"];
const ARM = TAGS["linux-arm64"];
const MUSL = TAGS["linuxmusl-x64"];

const group = (
  profile: Profile,
  ids: string,
  platform: string = TAGS[profile],
) => ({
  component: "OpenSSL",
  platform,
  ids: [...ids],
  replacementCheck: {
    verifiedVersions: [],
    verifiedProfiles: [],
    unverifiedProfiles: [profile] as string[],
    message: `No replacement was verified for the ${profile} wheel. Consult the candidate checks for that profile.`,
  },
});
const row = (
  cleared: number,
  remaining = "",
  added = "",
  unresolved = "",
  component = "OpenSSL",
): BundledUpgradeProfile["components"][number] => ({
  component,
  installedVersions: ["1"],
  candidateVersions: [],
  clearedAdvisoryCount: cleared,
  remainingAdvisoryIds: [...remaining],
  introducedAdvisoryIds: [...added],
  unresolvedAdvisoryIds: [...unresolved],
  unresolvedCandidateAdvisoryIds: [],
});
const gap = (
  message: string,
  fields: Partial<BundledUpgradeProfile["coverageGaps"][number]> = {},
) => ({
  reason: "fixture",
  message,
  nextStep: "",
  advisoryId: null,
  component: null,
  ...fields,
});
const on = (
  profile: Profile,
  components: BundledUpgradeProfile["components"],
  fields: Partial<BundledUpgradeProfile> = {},
): BundledUpgradeProfile => ({
  profile,
  status: "PARTIAL",
  requiredGlibcVersion: null,
  requiredMuslVersion: null,
  coverageGaps: [],
  components,
  ...fields,
});
const upgrade = (
  version: string,
  profiles: BundledUpgradeProfile[],
  status = "PARTIAL",
) => ({
  version,
  status,
  requiredGlibcVersion: null,
  packageCheck: "NON_AFFECTING",
  components: profiles[0]?.components ?? [],
  profiles,
});
const outcome = (
  groups: ReturnType<typeof group>[],
  candidates: ReturnType<typeof upgrade>[],
  paths: string[] = [],
  status = "NO_VERIFIED_REPLACEMENT",
) =>
  scopedUpgradeOutcome(
    "pkg",
    groups,
    ({ ids }) => ids,
    { status, candidates: candidates as never },
    false,
    paths,
  );

describe("upgrade outcome per platform", () => {
  const verified = { status: "VERIFIED" };

  it("gives each set of platforms with its own result a line, the most helpful first", () => {
    expect(
      outcome(
        [
          group("linux-x64", "abc"),
          group("linux-arm64", "abc"),
          group("linuxmusl-x64", "ab"),
        ],
        [
          upgrade("2", [
            on("linux-x64", [row(1, "bc", "x")]),
            on("linux-arm64", [row(1, "bc", "x")]),
            on("linuxmusl-x64", [row(2)], verified),
          ]),
        ],
      ),
    ).toEqual({
      sentence: [
        `${MUSL}: Upgrade to 2 fixes both bundled advisories (verified).`,
        `${X64}, ${ARM}: Upgrade to 2 fixes 1 of 3 bundled advisories and adds 1.`,
      ].join("\n"),
      verified: false,
      scoped: true,
      reviewTarget: "2",
    });
  });

  it("names no platform where the results are the same", () => {
    const result = outcome(
      [group("linux-arm64", "ab"), group("linuxmusl-x64", "ab")],
      [
        upgrade("2", [
          on("linux-arm64", [row(0, "ab")]),
          on("linuxmusl-x64", [row(0, "ab")]),
        ]),
      ],
    );
    expect(result?.sentence).toBe("No upgrade fixes them: 2 leaves 2.");
    expect(result?.scoped).toBeUndefined();
  });

  it("claims an unqualified full fix only for a proven upgrade path", () => {
    const groups = [group("linux-x64", "abc"), group("linux-arm64", "abcd")];
    const both = [
      upgrade(
        "2",
        [
          on("linux-x64", [row(3)], verified),
          on("linux-arm64", [row(4)], verified),
        ],
        "VERIFIED",
      ),
    ];
    // Distinct advisories of both platforms, not their sum.
    expect(outcome(groups, both, ["2"])).toMatchObject({
      sentence: "Upgrade to 2 fixes all 4 bundled advisories (verified).",
      verified: true,
    });
    expect(outcome(groups, both)).toMatchObject({
      sentence: `Upgrade to 2 fixes all 4 bundled advisories on ${X64}, ${ARM} (verified).`,
      verified: false,
    });
    // What else applies already qualifies the claim.
    const floor = { requiredMuslVersion: "1.2" };
    for (const [profile, claim] of [
      [
        on("linux-x64", [row(3, "", "xy")]),
        "fixes all 3 bundled advisories and adds 2.",
      ],
      [
        on("linux-x64", [row(3)], floor),
        "fixes all 3 bundled advisories (other checks failed or incomplete), requires musl 1.2+.",
      ],
      [
        on("linux-x64", [row(3)]),
        "fixes all 3 bundled advisories (other checks failed or incomplete).",
      ],
    ] as const)
      expect(
        outcome(groups.slice(0, 1), [upgrade("2", [profile])])?.sentence,
      ).toBe(`Upgrade to 2 ${claim}`);
  });

  it("keeps platforms apart whose verified upgrade ships other versions", () => {
    const ships = (version: string, cleared: number) => [
      { ...row(cleared), candidateVersions: [version] },
    ];
    expect(
      outcome(
        [group("linux-x64", "abc"), group("linux-arm64", "abcd")],
        [
          upgrade(
            "2",
            [
              on("linux-x64", ships("3.5", 3), verified),
              on("linux-arm64", ships("3.6", 4), verified),
            ],
            "VERIFIED",
          ),
        ],
        ["2"],
      ),
    ).toMatchObject({
      sentence: [
        `${X64}: Upgrade to 2 (OpenSSL 3.5) fixes all 3 bundled advisories (verified).`,
        `${ARM}: Upgrade to 2 (OpenSSL 3.6) fixes all 4 bundled advisories (verified).`,
      ].join("\n"),
      verified: true,
      scoped: true,
    });
  });

  it("states a libc floor for the platforms that have it", () => {
    const groups = [group("linux-x64", "ab"), group("linuxmusl-x64", "ab")];
    const floor = { requiredMuslVersion: "1.2" };
    const partial = [row(1, "b")];
    expect(
      outcome(groups, [
        upgrade("2", [
          on("linux-x64", partial),
          on("linuxmusl-x64", partial, floor),
        ]),
      ]),
    ).toMatchObject({
      sentence: `Upgrade to 2 fixes 1 of 2 bundled advisories, requires musl 1.2+ on ${MUSL}.`,
      reviewTarget: "2",
    });
    expect(
      outcome(groups.slice(1), [
        upgrade("2", [on("linuxmusl-x64", partial, floor)]),
      ]),
    ).toEqual({
      sentence:
        "Upgrade to 2 fixes 1 of 2 bundled advisories, requires musl 1.2+.",
      verified: false,
    });
    expect(
      bundledUpgradePlatform({
        requiredGlibcVersion: "2.28",
        requiredMuslVersion: "1.2",
      }),
    ).toBe("requires glibc 2.28+ and musl 1.2+");
  });

  const reason = {
    code: "upgrade_inventory_incomplete",
    summary: "GitHits could not finish the inventory.",
    nextStep: "Check the release.",
    retryAt: null as string | null,
  };

  it("gives a blocked platform the backend's reason, beside what is known", () => {
    const groups = [group("linux-x64", "ab"), group("linux-arm64", "ab")];
    const blocked = (fields: Partial<BundledUpgradeProfile> = {}) =>
      on("linux-arm64", [], {
        status: "UNVERIFIED",
        requiredGlibcVersion: "2.27",
        reason,
        // Verbose text and JSON have the checks too; the reason is one of them.
        coverageGaps: [gap("GitHits could not identify all components.")],
        ...fields,
      });
    const three = (arm: BundledUpgradeProfile) =>
      upgrade("3", [on("linux-x64", [row(1, "b")]), arm]);
    const two = upgrade("2", [
      on("linux-x64", [row(0, "ab")]),
      on("linux-arm64", [row(0, "ab")]),
    ]);
    expect(outcome(groups, [three(blocked()), two])?.sentence).toBe(
      [
        `${X64}: Upgrade to 3 fixes 1 of 2 bundled advisories; 2 leaves 2.`,
        // Not "No upgrade fixes": the open one might.
        `${ARM}: No upgrade is confirmed to fix the bundled advisories: 2 leaves 2. 3 (requires glibc 2.27+) could not be compared: GitHits could not finish the inventory. Check the release.`,
      ].join("\n"),
    );
    const only = (fields: Partial<BundledUpgradeProfile>) =>
      outcome(groups, [three(blocked(fields))])?.sentence.split("\n")[1];
    expect(only({ requiredGlibcVersion: null })).toBe(
      `${ARM}: 3 could not be compared: GitHits could not finish the inventory. Check the release.`,
    );
    expect(
      only({
        requiredGlibcVersion: null,
        reason: { ...reason, retryAt: "2026-12-27T10:00:30Z" },
      }),
    ).toEndWith("Check the release. Read again after 2026-12-27 10:01 UTC.");
    // The libc version alone explains it.
    expect(only({ reason: null })).toBe(
      `${ARM}: No upgrade is confirmed to fix the bundled advisories: 3 could not be compared, requires glibc 2.27+.`,
    );
  });

  it("shares a reason between platforms and upgrades that have the same", () => {
    const groups = [group("linux-x64", "ab"), group("linux-arm64", "ab")];
    const open = { status: "UNVERIFIED", reason };
    const profiles = [on("linux-x64", [], open), on("linux-arm64", [], open)];
    expect(
      outcome(groups, [upgrade("3", profiles), upgrade("2", profiles)])
        ?.sentence,
    ).toBe(
      "3, 2 could not be compared: GitHits could not finish the inventory. Check the release.",
    );
    // A floor stays with its version, or its platform, when they share one.
    const newer = { ...open, requiredGlibcVersion: "2.27" };
    expect(
      outcome(groups, [
        upgrade("3", [
          on("linux-x64", [], newer),
          on("linux-arm64", [], newer),
        ]),
        upgrade("2", profiles),
      ])?.sentence,
    ).toStartWith("3 (requires glibc 2.27+), 2 could not be compared: GitHits");
    const newest = { ...open, requiredGlibcVersion: "2.34" };
    expect(
      outcome(groups, [
        upgrade("3", [
          on("linux-x64", [], newest),
          on("linux-arm64", [], newest),
        ]),
        upgrade("2", [
          on("linux-x64", [], newer),
          on("linux-arm64", [], newer),
        ]),
      ])?.sentence,
    ).toStartWith(
      "3 (requires glibc 2.34+), 2 (requires glibc 2.27+) could not be compared: GitHits",
    );
    expect(
      outcome(groups, [
        upgrade("3", [on("linux-x64", [], open), on("linux-arm64", [], newer)]),
      ])?.sentence,
    ).toStartWith(
      `3 (requires glibc 2.27+ on ${ARM}) could not be compared: GitHits`,
    );
    expect(
      outcome(groups, [
        upgrade("3", [
          on("linux-x64", [], open),
          on("linux-arm64", [], {
            ...open,
            reason: { ...reason, summary: "The registry has no wheel." },
          }),
        ]),
      ])?.sentence,
    ).toBe(
      [
        `${X64}: 3 could not be compared: GitHits could not finish the inventory. Check the release.`,
        `${ARM}: 3 could not be compared: The registry has no wheel. Check the release.`,
      ].join("\n"),
    );
  });

  it.each([
    ["code", { code: "other" }, ""],
    ["summary", { summary: "The registry has no wheel." }, ""],
    ["nextStep", { nextStep: "Ask the publisher." }, ""],
    // Both print as 10:01 UTC.
    ["retryAt", { retryAt: "2026-12-27T10:00:50Z" }, "2026-12-27T10:00:10Z"],
  ] as const)(
    "keeps reasons that differ only in %s apart",
    (_field, change, retryAt) => {
      const groups = [group("linux-x64", "ab"), group("linux-arm64", "ab")];
      const one = { ...reason, retryAt: retryAt || null };
      const open = (own: typeof reason) => ({
        status: "UNVERIFIED",
        reason: own,
      });
      const other = { ...one, ...change };
      const platforms = outcome(groups, [
        upgrade("3", [
          on("linux-x64", [], open(one)),
          on("linux-arm64", [], open(other)),
        ]),
      ])?.sentence.split("\n");
      expect(platforms).toHaveLength(2);
      expect(platforms?.[0]).toStartWith(`${X64}: 3 could not be compared: `);
      expect(platforms?.[1]).toStartWith(`${ARM}: 3 could not be compared: `);
      const both = (own: typeof reason) => [
        on("linux-x64", [], open(own)),
        on("linux-arm64", [], open(own)),
      ];
      const upgrades = outcome(groups, [
        upgrade("3", both(one)),
        upgrade("2", both(other)),
      ])?.sentence;
      expect(upgrades).toStartWith("3 could not be compared: ");
      expect(upgrades).toContain(" 2 could not be compared: ");
    },
  );

  it("explains a platform where every outcome is unknown, not one with counts", () => {
    const text = (
      components: BundledUpgradeProfile["components"],
      fields: Partial<BundledUpgradeProfile> = {},
    ) =>
      outcome(
        [group("linux-arm64", "ab")],
        [upgrade("2", [on("linux-arm64", components, { reason, ...fields })])],
      )?.sentence;
    expect(text([row(0, "", "", "ab")])).toBe(
      "2 has no confirmed fixes (outcome unknown for all 2): GitHits could not finish the inventory. Check the release.",
    );
    expect(
      text([row(0, "", "", "ab")], { requiredGlibcVersion: "2.27" }),
    ).toStartWith(
      "2 (requires glibc 2.27+) has no confirmed fixes (outcome unknown for all 2): GitHits",
    );
    expect(text([row(1, "", "", "b")])).toBe(
      "Upgrade to 2 fixes 1 of 2 bundled advisories (outcome unknown for 1 of the 2).",
    );
  });

  it("keeps the backend's message only for a platform nothing was compared on", () => {
    const arm = group("linux-arm64", "ab");
    arm.replacementCheck.message = "Arm was not selected.";
    expect(
      outcome(
        [group("linux-x64", "ab"), arm],
        [upgrade("2", [on("linux-x64", [row(1, "b")])])],
      )?.sentence,
    ).toBe(
      `${X64}: Upgrade to 2 fixes 1 of 2 bundled advisories.\nArm was not selected.`,
    );
  });

  it("states pending checks once", () => {
    const result = outcome(
      [group("linux-x64", "ab"), group("linux-arm64", "ab")],
      [
        upgrade("2", [
          on("linux-x64", [row(1, "b")]),
          on("linux-arm64", [row(0, "ab")]),
        ]),
      ],
      [],
      "CHECKS_IN_PROGRESS",
    );
    expect(result?.sentence.split("has not finished checking")).toHaveLength(2);
  });

  it("tells the platforms of one universal wheel apart by profile", () => {
    const any = group("linux-x64", "ab", "any");
    any.replacementCheck.unverifiedProfiles.push("linux-arm64");
    expect(
      outcome(
        [any],
        [
          upgrade("2", [
            on("linux-x64", [row(1, "b")]),
            on("linux-arm64", [row(0, "ab")]),
          ]),
        ],
      )?.sentence.split("\n"),
    ).toEqual([
      "Linux x64: Upgrade to 2 fixes 1 of 2 bundled advisories.",
      "linux-arm64: No upgrade fixes the bundled advisories: 2 leaves 2.",
    ]);
  });

  it("reads only the platforms of a compared upgrade, whose own rows compact text does not select", () => {
    const groups = [group("linux-x64", "ab"), group("linux-arm64", "ab")];
    const compared = upgrade("2", [
      on("linux-x64", [row(1, "b")]),
      on("linux-arm64", [row(0, "ab")]),
    ]);
    const expected = outcome(groups, [compared]);
    expect(expected?.sentence).toContain("fixes 1 of 2");
    for (const components of [[], [row(2)]])
      expect(outcome(groups, [{ ...compared, components }])).toEqual(expected);
    // Without either, nothing claims a result.
    expect(
      outcome(groups, [{ ...upgrade("2", []), components: [] }])?.sentence,
    ).toStartWith(
      `${X64}: No upgrade is confirmed to fix the bundled advisories: 2 could not be compared.`,
    );
  });

  it("keeps the single comparison of a report without profiles", () => {
    expect(
      outcome(
        [group("linux-x64", "ab"), group("linux-arm64", "ab")],
        [{ ...upgrade("2", []), components: [row(1, "b")] }],
      )?.sentence,
    ).toStartWith(
      `${X64}: Upgrade to 2 fixes 1 of 2 bundled advisories. No replacement was verified for the linux-arm64 wheel.`,
    );
  });
});

describe("upgrade platforms", () => {
  it("marks a platform one upgrade leaves out as unverified for it", () => {
    const [, arm] = upgradePlatforms(
      [group("linux-x64", "a"), group("linux-arm64", "a")],
      [
        upgrade("3", [on("linux-x64", []), on("linux-arm64", [])]),
        upgrade("2", [on("linux-x64", [])]),
      ],
    );
    expect(arm?.candidates.map(({ status }) => status)).toEqual([
      "PARTIAL",
      "UNVERIFIED",
    ]);
  });

  it("gives such a platform none of the evidence of another one", () => {
    const [, arm] = upgradePlatforms(
      [group("linux-x64", "a"), group("linux-arm64", "a")],
      [
        upgrade("3", [on("linux-x64", []), on("linux-arm64", [])]),
        {
          ...upgrade("2", [on("linux-x64", [row(1)])]),
          artifactPath: "/x64.whl",
          artifactDigest: "sha256:00",
          componentCoverage: [{ component: "OpenSSL" }],
          coverageGaps: [gap("About x64.")],
        } as ReturnType<typeof upgrade>,
      ],
    );
    expect(arm?.candidates[1]).toMatchObject({
      version: "2",
      artifactPath: null,
      artifactDigest: null,
      componentCoverage: [],
      coverageGaps: [],
      components: [],
    });
  });

  it("leaves out platforms without an affected wheel", () => {
    expect(
      upgradePlatforms(
        [group("linux-x64", "a")],
        [upgrade("2", [on("linux-x64", []), on("linuxmusl-x64", [])])],
      ).map(({ profile }) => profile),
    ).toEqual(["linux-x64"]);
  });
});

describe("several rows for one library", () => {
  const X = "linux-x64";
  const versions = (
    installedVersions: string[],
    result: ReturnType<typeof row>,
  ) => ({ ...result, installedVersions });
  const compared = (rows: ReturnType<typeof row>[], ids = "abcd") =>
    outcome([group(X, ids)], [upgrade("2", [on(X, rows)])])?.sentence;

  it("claims no fix from the overlapping counts of two installed versions", () => {
    // Each version cleared two of the four, and they can be the same two.
    expect(compared([versions(["1"], row(2)), versions(["1.1"], row(2))])).toBe(
      "No upgrade is confirmed to fix them: 2 has no confirmed fixes (outcome unknown for all 4).",
    );
    // What a row confirms still counts.
    expect(
      compared([versions(["1"], row(1, "a", "x")), versions(["1.1"], row(2))]),
    ).toBe(
      "No upgrade fixes them: 2 leaves 1 and adds 1 (outcome unknown for 3 of the 4).",
    );
    // Without an installed row nothing says what was cleared.
    expect(compared([versions([], row(4)), versions([], row(0))])).toContain(
      "outcome unknown for all 4",
    );
  });

  it("keeps the result of the other libraries", () => {
    const other = { ...group(X, "yz"), component: "zlib" };
    expect(
      outcome(
        [group(X, "ab"), other],
        [
          upgrade("2", [
            on(X, [
              versions(["1"], row(1)),
              versions(["1.1"], row(1)),
              row(2, "", "", "", "zlib"),
            ]),
          ]),
        ],
      )?.sentence,
    ).toBe(
      "Upgrade to 2 fixes 2 of 4 bundled advisories (outcome unknown for 2 of the 4).",
    );
  });

  it("adds a copy only the upgrade ships to the installed version's result", () => {
    expect(
      compared([
        versions([], row(0, "", "x")),
        versions(["1"], row(2, "a", "", "b")),
      ]),
    ).toBe(
      "Upgrade to 2 fixes 2 of 4 bundled advisories and adds 1 (outcome unknown for 1 of the 4).",
    );
  });

  it("does not count an installed advisory as fixed while a new copy has it", () => {
    const copy = {
      ...versions([], row(0, "", "a")),
      unresolvedCandidateAdvisoryIds: ["b"],
    };
    expect(compared([versions(["1"], row(4)), copy])).toBe(
      "Upgrade to 2 fixes 2 of 4 bundled advisories (outcome unknown for 1 of the 4).",
    );
  });

  // libb is installed with a and b, and the upgrade clears its own copy.
  const libb = versions(["1"], row(2, "", "", "", "libb"));
  const copy = (result: ReturnType<typeof row>) =>
    versions([], { ...result, component: "liba" });
  it.each([
    ["one new row", [copy(row(0, "b"))], 1, ""],
    ["several new rows", [copy(row(0)), copy(row(0, "b"))], 1, ""],
    [
      "one undecided new row",
      [copy(row(0, "", "", "b"))],
      1,
      " (outcome unknown for 1 of the 2)",
    ],
    [
      "several undecided new rows",
      [copy(row(0, "", "", "b")), copy(row(0))],
      1,
      " (outcome unknown for 1 of the 2)",
    ],
    [
      "rows of several versions and a new one",
      [
        versions(["1"], row(0, "", "", "", "liba")),
        versions(["2"], row(0, "", "", "", "liba")),
        copy(row(0, "b")),
      ],
      1,
      "",
    ],
  ] as const)(
    "does not call an advisory fixed that another library has in %s",
    (_, rows, fixed, unknown) => {
      expect(
        outcome(
          [{ ...group(X, "ab"), component: "libb" }],
          [upgrade("2", [on(X, [libb, ...rows])])],
        )?.sentence,
      ).toBe(`Upgrade to 2 fixes ${fixed} of 2 bundled advisories${unknown}.`);
    },
  );

  it("counts what a new library has as added", () => {
    expect(
      outcome(
        [{ ...group(X, "ab"), component: "libb" }],
        [upgrade("2", [on(X, [libb, copy(row(0, "x"))])])],
      )?.sentence,
    ).toBe("Upgrade to 2 fixes both bundled advisories and adds 1.");
  });

  it("reads the first row of a report without profiles, as before them", () => {
    expect(
      outcome(
        [group(X, "abcd")],
        [
          {
            ...upgrade("2", []),
            components: [
              versions(["1"], row(3, "a")),
              versions(["1.1"], row(1)),
            ],
          },
        ],
      )?.sentence,
    ).toBe("Upgrade to 2 fixes 3 of 4 bundled advisories.");
  });
});

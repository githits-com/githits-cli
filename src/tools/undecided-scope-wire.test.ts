import { expect, it } from "bun:test";
import {
  type VulnerabilityWireRequest,
  vulnerabilityWireHarness,
} from "./vulnerability-wire-test-helpers.js";

/**
 * Which undecided advisories a single report counts as the package's. The
 * coordinates, IDs and counts of the two releases are those of real backend
 * responses, with fewer affected advisories.
 */
interface Row {
  component: string;
  componentVersion: string;
  platform: string;
  ids: string[];
}
interface Gap {
  advisoryId?: string;
  undecidedAdvisoryIds?: string[];
  component?: string;
  componentVersion?: string;
  platform?: string;
  message?: string;
  nextStep?: string;
  advisoryIds?: string[];
}
interface Release {
  name: string;
  version: string;
  /** One advisory that affects a bundled component. */
  affected?: Omit<Row, "ids"> & { id: string; incomplete?: boolean };
  rows: Row[];
  gaps: Gap[];
  /** Undecided findings, each with its aliases. */
  undecided: { id: string; aliases?: string[]; score?: number }[];
  outside: number;
  /** The package's own decided findings, which --scope all lists. */
  decided?: { id: string; status: string; score: number }[];
  /** Findings per page; all on one by default. */
  pageSize?: number;
  nonAffecting?: number;
  /** Those the non-affecting scope lists; all of them by default. */
  nonAffectingListed?: number;
  /** What the backend counts at each severity filter. */
  outsideAt?: Record<number, number>;
}

const curl = (platform: string): Row => ({
  component: "curl",
  componentVersion: "8.23.0",
  platform,
  ids: ["CVE-2023-38545", "CVE-2025-0725", "CVE-2023-38546"],
});
const MANYLINUX = ["manylinux_2_28_aarch64", "manylinux_2_28_x86_64"];
const MEMRAY: Release = {
  name: "memray",
  version: "1.21.0",
  affected: {
    component: "curl",
    componentVersion: "8.14.1",
    platform: "musllinux_1_2_x86_64",
    id: "CVE-2026-10536",
  },
  rows: [
    {
      component: "curl",
      componentVersion: "8.14.1",
      platform: "musllinux_1_2_x86_64",
      ids: [],
    },
    ...MANYLINUX.map(curl),
  ],
  gaps: MANYLINUX.map(curl).flatMap(({ ids, ...component }) =>
    ids.map((advisoryId) => ({
      ...component,
      advisoryId,
      undecidedAdvisoryIds: [advisoryId],
    })),
  ),
  undecided: ["CVE-2023-38545", "CVE-2025-0725", "CVE-2023-38546"].map(
    (id) => ({ id, aliases: [`CURL-${id}`] }),
  ),
  outside: 0,
};

const kerberos = (
  componentVersion: string,
  platform: string,
  ids: string[],
): Row => ({ component: "MIT Kerberos", componentVersion, platform, ids });
const MUSL = ["musllinux_1_2_aarch64", "musllinux_1_2_x86_64"];
const PSYCOPG: Release = {
  name: "psycopg2-binary",
  version: "2.9.13",
  affected: {
    component: "MIT Kerberos",
    componentVersion: "1.21.3",
    platform: MUSL[0]!,
    id: "CVE-2026-137717",
  },
  rows: [
    kerberos("1.15.1", "manylinux_2_17_x86_64", [
      "CVE-2026-155441",
      "CVE-2018-5709",
      "CVE-2018-5710",
      "CVE-2021-37750",
    ]),
    ...MUSL.map((platform) =>
      kerberos("1.21.3", platform, [
        "CVE-2026-155441",
        "CVE-2017-11368",
        "CVE-2016-3119",
      ]),
    ),
  ],
  gaps: [
    {
      component: "MIT Kerberos",
      componentVersion: "1.15.1",
      platform: "manylinux_2_17_x86_64",
      undecidedAdvisoryIds: ["CVE-2018-5709", "CVE-2018-5710"],
    },
  ],
  undecided: [
    { id: "CVE-2018-5709" },
    { id: "CVE-2017-11368" },
    { id: "CVE-2018-5710" },
    { id: "CVE-2021-37750" },
    { id: "CVE-2016-3119" },
  ],
  outside: 0,
};

function respond(release: Release) {
  return ({ query, variables }: VulnerabilityWireRequest): unknown => {
    const page = (entries: unknown[]) => ({
      entries,
      pageInfo: {
        hasNextPage: false,
        endCursor: null,
        totalCount: entries.length,
      },
    });
    const { affected } = release;
    const finding = (
      osvId: string,
      aliases: string[],
      assessmentStatus: string,
      severityScore = 7.5,
    ) => ({
      osvId,
      relationship: "PACKAGE",
      assessmentComplete: assessmentStatus !== "UNKNOWN",
      summary: `Title of ${osvId}`,
      aliases,
      duplicateIds: [],
      severityScore,
      severityType: "CVSS_V3",
      affectedVersionRanges: [],
      affectedVersionRangesCount: 0,
      affectedVersionRangesTruncated: false,
      fixedInVersions: [],
      publishedAt: null,
      modifiedAt: null,
      withdrawnAt: null,
      isMalicious: false,
      affectsInspectedVersion: assessmentStatus === "AFFECTED",
      assessmentStatus,
      assessmentReasons: [],
      matchedAffectedVersionRanges: [],
      sourceDetails: null,
      evidence: page([]),
    });
    const gaps = release.gaps.map((gap) => ({
      check: "shipped_components",
      reason: "bundled_git_scope_unresolved",
      message: gap.message ?? "GitHits could not match a release tag.",
      nextStep: gap.nextStep ?? "Check the publisher's affected releases.",
      retryAt: null,
      progress: "STOPPED",
      advisoryId: gap.advisoryId ?? null,
      advisoryCount: gap.advisoryId
        ? null
        : (gap.undecidedAdvisoryIds?.length ?? 1),
      component: gap.component ?? null,
      componentVersion: gap.componentVersion ?? null,
      platform: gap.platform ?? null,
      ...(gap.advisoryIds && { advisoryIds: gap.advisoryIds }),
      ...(gap.undecidedAdvisoryIds && {
        undecidedAdvisoryIds: gap.undecidedAdvisoryIds,
      }),
    }));
    const lists = variables.scope === "UNKNOWN" || variables.scope === "ALL";
    const undecided = release.undecided.filter(
      ({ score = 7.5 }) => score >= (variables.minSeverity ?? 0),
    );
    const decided = (release.decided ?? []).filter(
      ({ score }) => score >= (variables.minSeverity ?? 0),
    );
    const own = decided.filter(({ status }) => status === "AFFECTED").length;
    const total = own + (affected ? 1 : 0);
    const listed = lists
      ? [
          ...undecided.map(({ id, aliases = [], score }) =>
            finding(id, aliases, "UNKNOWN", score),
          ),
          ...(variables.scope === "ALL"
            ? decided.map(({ id, status, score }) =>
                finding(id, [], status, score),
              )
            : []),
        ]
      : variables.scope === "NON_AFFECTING"
        ? Array.from(
            {
              length: release.nonAffectingListed ?? release.nonAffecting ?? 0,
            },
            (_, index) => finding(`GHSA-other-${index}`, [], "NON_AFFECTING"),
          )
        : [];
    const start = Number(variables.after ?? 0);
    const end = start + (release.pageSize ?? listed.length);
    const more = end < listed.length;
    return {
      data: {
        packageVulnerabilities: {
          package: {
            registry: "PYPI",
            name: release.name,
            version: release.version,
          },
          security: {
            assessmentStatus: affected ? "AFFECTED" : "UNKNOWN",
            assessmentReasons: [],
            assessmentComplete: false,
            unknownVulnerabilityCount: undecided.length,
            ...(query.includes("undecidedOutsideComponentsCount") && {
              undecidedOutsideComponentsCount:
                release.outsideAt?.[variables.minSeverity ?? 0] ??
                release.outside,
            }),
            affectedVulnerabilityCount: total,
            nonAffectingVulnerabilityCount: release.nonAffecting ?? 0,
            allVulnerabilityCount:
              total + undecided.length + (release.nonAffecting ?? 0),
            currentVersionAffected: !!affected,
            upgradePaths: [],
            upgradePathDetails: [],
            corpusChecks: [],
            [query.includes("compactGaps:") ? "compactGaps" : "coverageGaps"]:
              gaps,
            componentCoverage: release.rows.map(({ ids, ...row }) => ({
              ...row,
              unresolvedAdvisoryCount: ids.length,
              continuingAdvisoryCount: 0,
              ...(query.includes("reasons {")
                ? {
                    reasons: ids.length
                      ? [
                          {
                            ...(query.includes("reasonCode") && {
                              reasonCode: "fixture",
                            }),
                            summary: "GitHits could not match a release tag.",
                            nextStep: "Check the publisher's releases.",
                            progress: "STOPPED",
                            advisoryCount: ids.length,
                            advisoryIds: ids,
                          },
                        ]
                      : [],
                  }
                : { advisoryIds: ids }),
            })),
            bundledAdvisoryGroups: affected
              ? [
                  {
                    component: affected.component,
                    componentVersion: affected.componentVersion,
                    platform: affected.platform,
                    artifactPath: "example.whl",
                    artifactDigest: `sha256:${"0".repeat(64)}`,
                    matchBasis: "BINARY",
                    memberPaths: ["example.libs/member.so"],
                    uncertaintyFlags: [],
                    upstreamCommit: null,
                    advisoryCount: 1,
                    componentAdvisories: [
                      {
                        advisoryId: affected.id,
                        severityScore: 7.5,
                        severityType: "CVSS_V3",
                        severityBand: "high",
                      },
                    ],
                    componentSeveritySummary: {
                      highestScore: 7.5,
                      critical: 0,
                      high: 1,
                      medium: 0,
                      low: 0,
                      unscored: 0,
                    },
                  },
                ]
              : [],
            bundledUpgradeGuidance: null,
            regularAffected: { pageInfo: { totalCount: own } },
            advisories: {
              entries: listed.slice(start, end),
              pageInfo: {
                hasNextPage: more,
                endCursor: more ? String(end) : null,
                totalCount: listed.length,
              },
            },
            related: page([]),
            ...(query.includes("bundledAdvisories:") && {
              bundledAdvisories: page(
                affected
                  ? [
                      {
                        ...finding(affected.id, [], "AFFECTED"),
                        assessmentComplete: !affected.incomplete,
                      },
                    ]
                  : [],
              ),
            }),
          },
        },
      },
    };
  };
}

const run = (release: Release) =>
  vulnerabilityWireHarness(
    `pypi:${release.name}@${release.version}`,
    respond(release),
  );
const flat = (text: string): string => text.replace(/\s+/g, " ");
/** The same view from both surfaces. */
async function both(
  release: Release,
  scope?: "unknown" | "all" | "non_affecting",
  verbose = false,
): Promise<{ cli: string; mcp: string }> {
  const h = run(release);
  return {
    cli: flat(await h.cli({ scope, verbose })),
    mcp: flat(await h.mcp({ advisory_scope: scope, verbose })),
  };
}
const outside = (count: string): string =>
  `GitHits could not determine whether ${count} to the package or to bundled files it could not identify.`;

it("leaves advisories undecided only for bundled components to their own statement", async () => {
  for (const [release, statement] of [
    [
      MEMRAY,
      `GitHits could not determine whether 3 more bundled advisories apply on ${MANYLINUX.join(", ")}.`,
    ],
    [
      PSYCOPG,
      `GitHits could not determine whether 6 more bundled advisories apply: 4 on manylinux_2_17_x86_64; 3 on ${MUSL.join(", ")}.`,
    ],
  ] as const)
    for (const verbose of [false, true])
      for (const text of Object.values(
        await both(release, undefined, verbose),
      )) {
        expect(text).toContain(statement);
        expect(text.match(/could not determine/g)).toHaveLength(1);
        expect(text).not.toContain("package advisor");
        expect(text).not.toMatch(/scope unknown|advisory_scope/);
      }
});

/** The headings of a list and the IDs of the rows under each. */
function groups(text: string): [heading: string, ids: string[]][] {
  const result: [string, string[]][] = [["", []]];
  // Titles tell the rows of the list from other mentions of an ID.
  const [list = ""] = text.split("Affected bundled components");
  for (const [, heading, id] of list.matchAll(
    /(Undecided for bundled [^:]+:)|Title of (\S+)/g,
  ))
    if (heading) result.push([heading, []]);
    else result.at(-1)?.[1].push(id!);
  return result.filter(([heading, ids]) => heading || ids.length);
}
const CURL = `Undecided for bundled curl 8.23.0 (${MANYLINUX.join(", ")}):`;

it("groups the bundled rows of --scope unknown and counts them once", async () => {
  for (const verbose of [false, true]) {
    for (const text of Object.values(await both(MEMRAY, "unknown", verbose))) {
      expect(text).toContain(
        "Showing 3 undecided advisories, only for bundled components.",
      );
      expect(groups(text)).toEqual([
        [CURL, ["CVE-2023-38545", "CVE-2023-38546", "CVE-2025-0725"]],
      ]);
      expect(text).not.toContain("could not complete");
      // The rows above are all of them.
      expect(text).not.toContain("could not determine");
      expect(text).not.toContain("could not be determined");
      expect(text).toContain(
        verbose
          ? "The reasons below include those of the undecided advisories listed above."
          : " Reasons: ",
      );
    }
    for (const text of Object.values(await both(PSYCOPG, "unknown", verbose))) {
      expect(text).toContain(
        "Showing 5 undecided advisories, only for bundled components.",
      );
      expect(groups(text)).toEqual([
        [
          `Undecided for bundled MIT Kerberos 1.21.3 (${MUSL.join(", ")}):`,
          ["CVE-2016-3119", "CVE-2017-11368"],
        ],
        [
          "Undecided for bundled MIT Kerberos 1.15.1 (manylinux_2_17_x86_64):",
          ["CVE-2018-5709", "CVE-2018-5710", "CVE-2021-37750"],
        ],
      ]);
      // The sixth is not in the list.
      expect(text).toContain(
        "GitHits could not determine whether 1 other bundled advisory applies",
      );
    }
  }
});

it("counts one check for several platforms with its component", async () => {
  // The backend leaves out the platform of a check that is the same on several.
  const shared: Release = {
    ...MEMRAY,
    gaps: curl("").ids.map((advisoryId) => ({
      component: "curl",
      componentVersion: "8.23.0",
      advisoryId,
      undecidedAdvisoryIds: [advisoryId],
    })),
  };
  for (const scope of [undefined, "unknown", "all"] as const) {
    const text = await both(shared, scope);
    expect(text).toEqual(await both(MEMRAY, scope));
  }

  // Verbose text prints what the reasons lack, and why an affected advisory
  // has an incomplete check.
  const affected = { ...MEMRAY.affected!, incomplete: true };
  const guidance = {
    message: "The fork renamed its tags.",
    nextStep: "Ask the maintainer.",
  };
  const incomplete: Gap = {
    component: affected.component,
    componentVersion: affected.componentVersion,
    advisoryId: affected.id,
    undecidedAdvisoryIds: [],
    message: "One source could not be read.",
    nextStep: "Read the advisory.",
  };
  const withGaps = (gaps: Gap[], own: Gap): Release => ({
    ...MEMRAY,
    affected,
    gaps: [...gaps.map((gap) => ({ ...gap, ...guidance })), own],
  });
  for (const scope of [undefined, "unknown", "all"] as const) {
    const text = await both(withGaps(shared.gaps, incomplete), scope, true);
    expect(text).toEqual(
      await both(
        withGaps(MEMRAY.gaps, { ...incomplete, platform: affected.platform }),
        scope,
        true,
      ),
    );
    for (const output of Object.values(text)) {
      expect(output.split("Also: The fork renamed its tags.")).toHaveLength(2);
      // --scope unknown leaves the affected bundled advisories out.
      expect(
        output.split(
          "Check incomplete: One source could not be read. Read the advisory.",
        ),
      ).toHaveLength(scope === "unknown" ? 1 : 2);
    }
  }
});

/** The rows of a list with undecided bundled groups, over two pages. */
const MIXED: Release = {
  ...PSYCOPG,
  gaps: [
    ...PSYCOPG.gaps,
    ...["GHSA-own", "GHSA-low"].map((id) => ({
      advisoryId: id,
      undecidedAdvisoryIds: [id],
    })),
  ],
  undecided: [
    { id: "CVE-2018-5709", score: 9 },
    { id: "CVE-2018-5710", score: 4 },
    { id: "CVE-2016-3119", score: 9.5 },
    { id: "GHSA-own", score: 7.2 },
    { id: "GHSA-low", score: 2 },
    { id: "CVE-2017-11368", score: 8 },
    { id: "CVE-2021-37750", score: 7 },
  ],
  outside: 2,
  outsideAt: { 7: 1 },
};
const KERBEROS = [
  `Undecided for bundled MIT Kerberos 1.21.3 (${MUSL.join(", ")}):`,
  "Undecided for bundled MIT Kerberos 1.15.1 (manylinux_2_17_x86_64):",
] as const;

it("groups the rows of all pages under a severity filter", async () => {
  // At 7 and above five are left, so the second page has two.
  const release = { ...MIXED, pageSize: 3 };
  for (const verbose of [false, true]) {
    const h = run(release);
    for (const [output, pages] of [
      [
        await h.cli({ scope: "unknown", severity: "high", verbose }),
        h.requests.length,
      ],
      [
        await h.mcp({
          advisory_scope: "unknown",
          min_severity: "high",
          verbose,
        }),
        h.requests.length / 2,
      ],
    ] as const) {
      expect(pages).toBe(2);
      const text = flat(output);
      expect(text).toContain(
        "Showing 5 undecided advisories, 4 of them only for bundled components.",
      );
      expect(groups(text)).toEqual([
        ["", ["GHSA-own"]],
        [KERBEROS[0], ["CVE-2016-3119", "CVE-2017-11368"]],
        [KERBEROS[1], ["CVE-2018-5709", "CVE-2021-37750"]],
      ]);
    }
  }
});

it("lists every other row of --scope all before the first heading", async () => {
  const release: Release = {
    ...MIXED,
    decided: [
      { id: "GHSA-affects", status: "AFFECTED", score: 3 },
      { id: "GHSA-spared", status: "NON_AFFECTING", score: 8.8 },
    ],
    nonAffecting: 1,
  };
  for (const verbose of [false, true])
    for (const text of Object.values(await both(release, "all", verbose))) {
      expect(text).toContain("showing 9 advisories across");
      expect(groups(text)).toEqual([
        ["", ["GHSA-spared", "GHSA-own", "GHSA-affects", "GHSA-low"]],
        [KERBEROS[0], ["CVE-2016-3119", "CVE-2017-11368"]],
        [KERBEROS[1], ["CVE-2018-5709", "CVE-2021-37750", "CVE-2018-5710"]],
      ]);
    }
});

it("orders groups by their most severe row, after the package's own", async () => {
  const release: Release = {
    ...PSYCOPG,
    gaps: [
      ...PSYCOPG.gaps,
      { advisoryId: "GHSA-own", undecidedAdvisoryIds: ["GHSA-own"] },
    ],
    undecided: [
      { id: "CVE-2018-5709", score: 5 },
      { id: "CVE-2018-5710", score: 8 },
      { id: "CVE-2017-11368", score: 4 },
      { id: "CVE-2016-3119", score: 9.5 },
      { id: "GHSA-own", score: 2 },
    ],
    outside: 1,
  };
  for (const scope of ["unknown", "all"] as const)
    for (const verbose of [false, true])
      for (const text of Object.values(await both(release, scope, verbose)))
        expect(groups(text)).toEqual([
          ["", ["GHSA-own"]],
          [
            `Undecided for bundled MIT Kerberos 1.21.3 (${MUSL.join(", ")}):`,
            ["CVE-2016-3119", "CVE-2017-11368"],
          ],
          [
            "Undecided for bundled MIT Kerberos 1.15.1 (manylinux_2_17_x86_64):",
            ["CVE-2018-5710", "CVE-2018-5709"],
          ],
        ]);
});

it("names every component of a row, and finds a row by an alias", async () => {
  const [first] = PSYCOPG.rows;
  const text = await both(
    {
      ...PSYCOPG,
      rows: [
        first!,
        ...PSYCOPG.rows.slice(1).map((row) => ({
          ...row,
          ids: [...row.ids, "CVE-2018-5709"],
        })),
      ],
      undecided: [{ id: "GHSA-alias", aliases: ["CVE-2018-5709"] }],
    },
    "unknown",
  );
  for (const output of Object.values(text)) {
    expect(groups(output)).toEqual([
      [
        `Undecided for bundled MIT Kerberos 1.15.1 (manylinux_2_17_x86_64); MIT Kerberos 1.21.3 (${MUSL.join(", ")}):`,
        ["GHSA-alias"],
      ],
    ]);
    expect(output).toContain(
      "Showing 1 undecided advisory, only for a bundled component.",
    );
  }
});

it("keeps the form of the package's own rows beside bundled ones", async () => {
  const own: Release = {
    ...MEMRAY,
    gaps: [
      ...MEMRAY.gaps,
      { advisoryId: "GHSA-own", undecidedAdvisoryIds: ["GHSA-own"] },
      // Undecided for the package too, so not only for curl.
      {
        advisoryId: "CVE-2025-0725",
        undecidedAdvisoryIds: ["CVE-2025-0725"],
      },
    ],
    undecided: [...MEMRAY.undecided, { id: "GHSA-own" }],
    outside: 2,
  };
  for (const scope of ["unknown", "all"] as const)
    for (const verbose of [false, true])
      for (const text of Object.values(await both(own, scope, verbose))) {
        if (scope === "unknown")
          expect(text).toContain(
            "Showing 4 undecided advisories, 2 of them only for bundled components.",
          );
        // Before the first heading, so not part of a group.
        expect(groups(text)).toEqual([
          ["", ["CVE-2025-0725", "GHSA-own"]],
          [CURL, ["CVE-2023-38545", "CVE-2023-38546"]],
        ]);
        // The list has every bundled one, also the one with both.
        expect(text).not.toMatch(/bundled advisor(y|ies) appl/);
      }
  // By default the CLI lists both with their reason and lookup; MCP adds the
  // scope that has their details.
  const text = await both(own);
  expect(text.cli).toContain("2 undecided advisories");
  expect(text.cli).not.toContain("to the package or to");
  expect(text.mcp).toContain(
    `${outside("2 advisories apply")} Use advisory_scope="unknown" for severity and affected ranges.`,
  );
});

it("counts the package's own undecided advisories that no check names", async () => {
  const own: Release = {
    ...MEMRAY,
    gaps: [...MEMRAY.gaps, {}],
    undecided: [...MEMRAY.undecided, { id: "GHSA-own" }],
    outside: 1,
  };
  const text = await both(own);
  expect(text.cli).toContain(
    `${outside("1 advisory applies")} Use --scope unknown to list.`,
  );
  expect(text.mcp).toContain(
    `${outside("1 advisory applies")} Use advisory_scope="unknown" to list.`,
  );
});

it("states a check of files it could not identify, which no scope lists", async () => {
  const release: Release = {
    name: "example",
    version: "1.0.0",
    rows: [],
    gaps: [{}],
    undecided: [],
    outside: 1,
  };
  for (const scope of [undefined, "unknown"] as const)
    for (const text of Object.values(await both(release, scope))) {
      expect(text).toContain(outside("1 advisory applies"));
      expect(text).not.toMatch(/Use (--scope|advisory_scope)/);
      expect(text).not.toContain("Showing");
    }
  // With its ID, the list of undecided advisories has it.
  for (const text of Object.values(
    await both({
      ...release,
      gaps: [
        { advisoryId: "CVE-2030-1", undecidedAdvisoryIds: ["CVE-2030-1"] },
      ],
    }),
  )) {
    expect(text).toContain("1 undecided advisory");
    expect(text).not.toContain("to the package or to");
  }
});

it("states the count without any check or component row, beside confirmed findings", async () => {
  for (const affected of [undefined, MEMRAY.affected])
    for (const undecided of [[], [{ id: "GHSA-own" }]]) {
      const release: Release = {
        ...MEMRAY,
        affected,
        rows: [],
        gaps: [],
        undecided,
        outside: 1,
      };
      const { cli, mcp } = await both(release);
      const hint = (scope: string): string =>
        undecided.length ? ` Use ${scope} to list.` : "";
      expect(cli).toContain(
        `${outside("1 advisory applies")}${hint("--scope unknown")}`,
      );
      expect(mcp).toContain(
        `${outside("1 advisory applies")}${hint('advisory_scope="unknown"')}`,
      );
      for (const text of [cli, mcp]) {
        expect(text).not.toContain("1 undecided");
        expect(text).not.toContain("advisory undecided");
        expect(text.includes("to list")).toBe(undecided.length > 0);
      }
    }
});

it("keeps the non-affecting count beside the undecided one, without a total", async () => {
  for (const affected of [undefined, MEMRAY.affected]) {
    const release: Release = {
      ...MEMRAY,
      affected,
      rows: [],
      gaps: [],
      undecided: [{ id: "GHSA-a" }, { id: "GHSA-b" }],
      outside: 2,
      nonAffecting: 1,
    };
    const { cli, mcp } = await both(release);
    const start = `1 advisory does not affect this version. ${outside("2 advisories apply")}`;
    expect(cli).toContain(`${start} Use --scope unknown to list.`);
    expect(mcp).toContain(`${start} Use advisory_scope="unknown" to list.`);
    for (const text of [
      cli,
      mcp,
      ...Object.values(await both(release, "unknown")),
    ]) {
      expect(text.split("does not affect this version")).toHaveLength(2);
      expect(text).not.toContain("in total");
    }
  }
});

it("gives the non-affecting count once when the scope's header has it", async () => {
  const release: Release = {
    ...MEMRAY,
    rows: [],
    gaps: [],
    undecided: [{ id: "GHSA-a" }, { id: "GHSA-b" }],
    outside: 2,
    nonAffecting: 1,
  };
  for (const text of Object.values(await both(release, "non_affecting"))) {
    expect(text).toContain("showing 1 non-affecting advisory");
    expect(text).not.toContain("does not affect this version");
    expect(text).toContain(outside("2 advisories apply"));
  }
  // The header counts what the scope lists, which can be fewer.
  for (const text of Object.values(
    await both(
      { ...release, nonAffecting: 3, nonAffectingListed: 1 },
      "non_affecting",
    ),
  )) {
    expect(text).toContain("showing 1 non-affecting advisory");
    expect(text).toContain("3 advisories do not affect this version.");
  }
  // Without a confirmed finding no header gives a count.
  for (const text of Object.values(
    await both({ ...release, affected: undefined }, "non_affecting"),
  ))
    expect(text).toContain("1 advisory does not affect this version.");
});

it("names the platform of a bundled row when the release has only one", async () => {
  const platform = MANYLINUX[1]!;
  const release: Release = {
    ...MEMRAY,
    affected: { ...MEMRAY.affected!, platform },
    rows: [curl(platform)],
    gaps: MEMRAY.gaps.filter((gap) => gap.platform === platform),
  };
  for (const verbose of [false, true])
    for (const text of Object.values(await both(release, "unknown", verbose)))
      expect(groups(text).map(([heading]) => heading)).toEqual([
        `Undecided for bundled curl 8.23.0 (${platform}):`,
      ]);
});

it("prints the backend's count under a severity filter as it is", async () => {
  // The backend leaves out the package's own advisory, rated 7.5, at critical.
  // A check known only from a gap has no rating and counts at any severity.
  const release: Release = {
    ...MEMRAY,
    gaps: [...MEMRAY.gaps, {}],
    undecided: [...MEMRAY.undecided, { id: "GHSA-own" }],
    outside: 2,
    outsideAt: { 7: 2, 9: 1 },
  };
  for (const [severity, count, sentence, listable] of [
    ["high", 2, outside("2 advisories apply"), true],
    ["critical", 1, outside("1 advisory applies"), false],
  ] as const) {
    const h = run(release);
    const cli = flat(await h.cli({ severity }));
    const mcp = flat(await h.mcp({ min_severity: severity }));
    expect(cli).toContain(sentence);
    expect(mcp).toContain(sentence);
    // The scope lists findings, which the filter applies to as well.
    expect(cli.includes("Use --scope unknown to list.")).toBe(listable);
    expect(mcp.includes('Use advisory_scope="unknown" to list.')).toBe(
      listable,
    );
    expect(cli + mcp).not.toContain("of any severity");
    expect(
      JSON.parse(await h.cli({ severity, json: true })).summary
        .undecidedOutsideComponentsCount,
    ).toBe(count);
  }
});

it("does not call the rows of --scope all the package's", async () => {
  for (const text of Object.values(await both(MEMRAY, "all"))) {
    expect(text).toContain("Scope all advisories");
    expect(text).toContain("showing 3 advisories across");
    expect(groups(text).map(([heading]) => heading)).toContain(CURL);
    expect(text.split("Undecided for bundled")).toHaveLength(2);
    expect(text).not.toContain("package advisor");
  }
});

it("gives the count in every JSON view and selects it once per report", async () => {
  const release = { ...MEMRAY, outside: 2 };
  const h = run(release);
  for (const verbose of [false, true]) {
    const cli = JSON.parse(await h.cli({ json: true, verbose }));
    const mcp = JSON.parse(await h.mcp({ format: "json", verbose }));
    expect(cli).toEqual(mcp);
    expect(cli.summary).toMatchObject({
      unknownVulnerabilityCount: 3,
      undecidedOutsideComponentsCount: 2,
    });
  }
  const counts = h.requests.map(
    ({ query }) => query.split("undecidedOutsideComponentsCount").length - 1,
  );
  expect(counts.every((count) => count <= 1)).toBe(true);
  expect(counts.filter(Boolean)).toHaveLength(4);
});

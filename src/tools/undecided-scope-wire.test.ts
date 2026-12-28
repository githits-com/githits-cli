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
}
interface Release {
  name: string;
  version: string;
  /** One advisory that affects a bundled component. */
  affected?: Omit<Row, "ids"> & { id: string };
  rows: Row[];
  gaps: Gap[];
  /** Undecided findings, each with its aliases. */
  undecided: { id: string; aliases?: string[] }[];
  outside: number;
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
    ) => ({
      osvId,
      relationship: "PACKAGE",
      assessmentComplete: assessmentStatus !== "UNKNOWN",
      summary: `Title of ${osvId}`,
      aliases,
      duplicateIds: [],
      severityScore: 7.5,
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
      message: "GitHits could not match a release tag.",
      nextStep: "Check the publisher's affected releases.",
      retryAt: null,
      progress: "STOPPED",
      advisoryId: gap.advisoryId ?? null,
      advisoryCount: gap.advisoryId
        ? null
        : (gap.undecidedAdvisoryIds?.length ?? 1),
      component: gap.component ?? null,
      componentVersion: gap.componentVersion ?? null,
      platform: gap.platform ?? null,
      ...(gap.undecidedAdvisoryIds && {
        undecidedAdvisoryIds: gap.undecidedAdvisoryIds,
      }),
    }));
    const lists = variables.scope === "UNKNOWN" || variables.scope === "ALL";
    const total = affected ? 1 : 0;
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
            unknownVulnerabilityCount: release.undecided.length,
            ...(query.includes("undecidedOutsideComponentsCount") && {
              undecidedOutsideComponentsCount: release.outside,
            }),
            affectedVulnerabilityCount: total,
            nonAffectingVulnerabilityCount: 0,
            allVulnerabilityCount: total + release.undecided.length,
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
            regularAffected: { pageInfo: { totalCount: 0 } },
            advisories: page(
              lists
                ? release.undecided.map(({ id, aliases = [] }) =>
                    finding(id, aliases, "UNKNOWN"),
                  )
                : [],
            ),
            related: page([]),
            ...(query.includes("bundledAdvisories:") && {
              bundledAdvisories: page(
                affected ? [finding(affected.id, [], "AFFECTED")] : [],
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
  scope?: "unknown" | "all",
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

it("labels the bundled rows of --scope unknown and counts them once", async () => {
  for (const verbose of [false, true]) {
    for (const text of Object.values(await both(MEMRAY, "unknown", verbose))) {
      expect(text).toContain(
        "Showing 3 undecided advisories, all for bundled components.",
      );
      expect(
        text.split(
          `Undecided for bundled curl 8.23.0 (${MANYLINUX.join(", ")}).`,
        ),
      ).toHaveLength(4);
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
        "Showing 5 undecided advisories, all for bundled components.",
      );
      expect(text).toContain(
        "Title of CVE-2018-5709 Undecided for bundled MIT Kerberos 1.15.1 (manylinux_2_17_x86_64).",
      );
      expect(text).toContain(
        `Title of CVE-2016-3119 Undecided for bundled MIT Kerberos 1.21.3 (${MUSL.join(", ")}).`,
      );
      // The sixth is not in the list.
      expect(text).toContain(
        "GitHits could not determine whether 1 other bundled advisory applies",
      );
    }
  }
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
    expect(output).toContain(
      `Undecided for bundled MIT Kerberos 1.15.1 (manylinux_2_17_x86_64); MIT Kerberos 1.21.3 (${MUSL.join(", ")}).`,
    );
    expect(output).toContain(
      "Showing 1 undecided advisory, for a bundled component.",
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
  for (const text of Object.values(await both(own, "unknown"))) {
    expect(text).toContain(
      "Showing 4 undecided advisories, 2 of them for bundled components.",
    );
    expect(text.split("Undecided for bundled curl")).toHaveLength(3);
    expect(text).not.toContain("Title of GHSA-own Undecided for");
    expect(text).not.toContain("Title of CVE-2025-0725 Undecided for");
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

it("does not call the rows of --scope all the package's", async () => {
  for (const text of Object.values(await both(MEMRAY, "all"))) {
    expect(text).toContain("Scope all advisories");
    expect(text).toContain("showing 3 advisories across");
    expect(text.split("Undecided for bundled curl 8.23.0")).toHaveLength(4);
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

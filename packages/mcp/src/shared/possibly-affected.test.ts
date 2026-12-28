import { describe, expect, it } from "bun:test";
import type {
  PackageIntelligenceService,
  VulnerabilityComponentCoverage,
  VulnerabilityReport,
} from "@githits/core-internal";
import {
  prepareVulnerabilityBatch,
  renderVulnerabilityBatch,
} from "./package-vulnerabilities-batch.js";
import { formatPackageVulnerabilitiesTerminal } from "./package-vulnerabilities-response.js";
import {
  type IdListing,
  possiblyAffectedIds,
  possiblyAffectedLines,
} from "./possibly-affected.js";
import { incompleteAssessment } from "./vulnerability-assessment.js";

const NONE = { critical: 0, high: 0, medium: 0, low: 0, unscored: 0 };
type Severities = Partial<typeof NONE> & { highestScore: number | null };

/** An undecided row: `matched` IDs are in range, `other` ones are not. */
function row(
  platform: string,
  matched: string[],
  severities: Severities,
  fields: Partial<VulnerabilityComponentCoverage> & { other?: string[] } = {},
): VulnerabilityComponentCoverage {
  const { other = [], ...rest } = fields;
  const ids = [...matched, ...other];
  return {
    component: "liba",
    componentVersion: "1.0",
    platform,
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
    versionMatchedAdvisoryIds: matched,
    versionMatchedAdvisoryCount: matched.length,
    versionMatchedSeveritySummary: { ...NONE, ...severities },
    ...rest,
  };
}
const lines = (
  rows: VulnerabilityComponentCoverage[],
  options: { listing?: IdListing; severityFiltered?: boolean } = {},
) =>
  possiblyAffectedLines(rows, {
    groups: [],
    listing: "all",
    ...options,
  }).slice(2);

const FOUR = ["CVE-1", "CVE-2", "CVE-3", "CVE-4"];
const SPREAD = { highestScore: 9.1, critical: 1, high: 1, low: 1, unscored: 1 };

describe("possiblyAffectedLines", () => {
  it("prints nothing without a version match or from a service without the fields", () => {
    const {
      versionMatchedAdvisoryIds: _ids,
      versionMatchedSeveritySummary: _summary,
      ...old
    } = row("a", ["CVE-1"], { highestScore: null, unscored: 1 });
    for (const rows of [[], [old], [row("a", [], { highestScore: null })]]) {
      expect(
        possiblyAffectedLines(rows, { groups: [], listing: "all" }),
      ).toEqual([]);
      expect(possiblyAffectedIds(rows)).toEqual([]);
    }
  });

  it("says what is not confirmed, then a row per component version", () => {
    expect(
      possiblyAffectedLines([row("a", FOUR, SPREAD)], {
        groups: [],
        listing: "all",
      }),
    ).toEqual([
      "Possibly affected bundled components (a)",
      "  Not confirmed: published version ranges include these versions, but GitHits could not confirm that the shipped code is affected.",
      "  liba 1.0: 4 advisories, 1 critical, 1 high, 1 low, 1 unrated (highest 9.1)",
      "    IDs: CVE-1, CVE-2, CVE-3, CVE-4",
    ]);
  });

  // `POSSIBLY_AFFECTED_IDS` picks one of these for default text; verbose text lists all.
  it.each([
    ["all", ["    IDs: CVE-1, CVE-2, CVE-3, CVE-4"], ", all but CVE-1"],
    ["severe", ["    Critical and high IDs: CVE-1, CVE-2"], ""],
    ["none", [], ""],
  ] as const)("lists %s IDs under the same counts", (listing, ids, rest) => {
    const smaller = row("b", FOUR.slice(1), {
      highestScore: 7.5,
      high: 1,
      low: 1,
      unscored: 1,
    });
    expect(lines([row("a", FOUR, SPREAD), smaller], { listing })).toEqual([
      "  liba 1.0 (a): 4 advisories, 1 critical, 1 high, 1 low, 1 unrated (highest 9.1)",
      ...ids,
      `    b: 3 of these advisories (highest 7.5)${rest}`,
    ]);
  });

  it("lists no severe IDs where there are none", () => {
    const only = row("a", ["CVE-1"], { highestScore: 5, medium: 1 });
    expect(lines([only], { listing: "severe" })).toEqual([
      "  liba 1.0: 1 advisory, 1 medium (highest 5)",
    ]);
  });

  it("puts platforms with the same result in one row", () => {
    const one = { highestScore: null, unscored: 1 };
    const rows = [row("a", ["CVE-1"], one), row("b", ["CVE-1"], one)];
    expect(lines(rows)[0]).toBe("  liba 1.0: 1 advisory, 1 unrated");
    // A third platform was checked and has no match.
    expect(lines([...rows, row("c", [], { highestScore: null })])[0]).toBe(
      "  liba 1.0 (a, b): 1 advisory, 1 unrated",
    );
    expect(possiblyAffectedIds(rows)).toEqual(["CVE-1"]);
  });

  it("puts the most severe component first and keeps its versions together", () => {
    const rows = [
      row("a", ["CVE-1"], { highestScore: 9, critical: 1 }),
      row("a", ["CVE-2"], { highestScore: 5, medium: 1 }, { component: "z" }),
      row(
        "a",
        ["CVE-3"],
        { highestScore: 3, low: 1 },
        { componentVersion: "2" },
      ),
      row(
        "a",
        ["CVE-4"],
        { highestScore: 9.8, critical: 1 },
        { component: "b" },
      ),
    ];
    expect(
      lines(rows).flatMap((line) => /^ {2}(\w+ \S+):/.exec(line)?.[1] ?? []),
    ).toEqual(["b 1.0", "liba 1.0", "liba 2", "z 1.0"]);
  });

  it("does not present unfiltered counts as filtered", () => {
    expect(lines([row("a", FOUR, SPREAD)], { severityFiltered: true })[0]).toBe(
      "  liba 1.0: 4 advisories of any severity, 1 critical, 1 high, 1 low, 1 unrated (highest 9.1)",
    );
  });

  it("says that checks still run when the undecided statement cannot", () => {
    const one = { highestScore: 9, critical: 1 };
    const note = (other: string[], confirmed: string[] = []) =>
      possiblyAffectedLines(
        [row("a", ["CVE-1"], one, { other, continuingAdvisoryCount: 1 })],
        { groups: [], confirmed, listing: "none" },
      )[1]?.endsWith("Some are still being checked; read again later.");
    expect(note([])).toBe(true);
    expect(note(["CVE-2"])).toBe(false);
    // The statement leaves out one confirmed elsewhere.
    expect(note(["CVE-2"], ["CVE-2"])).toBe(true);
  });
});

/** A release with these affected advisories of `libfoo` and undecided rows. */
function report(
  rows: VulnerabilityComponentCoverage[],
  affected: { advisoryId: string; severityScore: number | null }[] = [],
): VulnerabilityReport {
  return {
    package: { name: "example", registry: "PYPI", version: "1.0.0" },
    security: {
      assessmentStatus: affected.length ? "AFFECTED" : "NON_AFFECTING",
      assessmentComplete: false,
      affectedVulnerabilityCount: affected.length,
      regularAffectedVulnerabilityCount: 0,
      unknownVulnerabilityCount: 0,
      nonAffectingVulnerabilityCount: 0,
      vulnerabilityCount: affected.length,
      vulnerabilities: [],
      coverageGaps: [],
      componentCoverage: rows,
      bundledAdvisoryGroups: affected.length
        ? [
            {
              component: "libfoo",
              componentVersion: "2.0",
              platform: "a",
              uncertaintyFlags: [],
              artifactPath: "example.whl",
              matchBasis: "BINARY",
              componentSeveritySummary: { ...NONE, highestScore: 9.1, high: 2 },
              advisoryCount: affected.length,
              componentAdvisories: affected,
            },
          ]
        : [],
    },
  } as unknown as VulnerabilityReport;
}
const flat = (text: string): string => text.replace(/\s+/g, " ");
type Options = Parameters<typeof formatPackageVulnerabilitiesTerminal>[1];

async function views(
  value: VulnerabilityReport,
  options: Options = {},
): Promise<string[]> {
  const { security } = value;
  const service = {
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          ...security,
          version: "1.0.0",
          affectedVulnerabilityCount: 0,
          assessmentStatus: security?.assessmentStatus?.toLowerCase(),
          findings: [],
          upgradePaths: [],
          bundledAdvisoryGroups: security?.bundledAdvisoryGroups?.map((g) => ({
            ...g,
            advisoryIds: g.componentAdvisories.map((row) => row.advisoryId),
            componentSeveritySummary: { highestScore: 9 },
          })),
        },
      },
    ],
  } as unknown as PackageIntelligenceService;
  const { output } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["pypi:example@1.0.0"], {
      verbose: options.verbose,
    }),
    { surface: options.surface ?? "cli", width: 200 },
  );
  return [
    flat(
      formatPackageVulnerabilitiesTerminal(value, {
        terminalWidth: 200,
        ...options,
      }),
    ),
    flat(output),
  ];
}

const MATCHED = row("a", ["CVE-1", "CVE-2"], {
  highestScore: 9.1,
  critical: 1,
  high: 1,
});
const WITH_REST = row(
  "a",
  ["CVE-1", "CVE-2"],
  { highestScore: 9.1, critical: 1, high: 1 },
  { other: ["CVE-3"] },
);
const AFFECTED = [
  { advisoryId: "CVE-8", severityScore: 9.1 },
  { advisoryId: "CVE-9", severityScore: 7.5 },
];
const SECTION =
  "Possibly affected bundled components (a) Not confirmed: published version ranges include these versions, but GitHits could not confirm that the shipped code is affected. liba 1.0: 2 advisories, 1 critical, 1 high (highest 9.1)";

describe("the possibly affected section of reports and batches", () => {
  it.each(["cli", "mcp"] as const)(
    "%s: follows the affected components in the same layout, before the rest",
    async (surface) => {
      for (const text of await views(report([WITH_REST], AFFECTED), {
        surface,
      })) {
        expect(text).toContain(" affect bundled components");
        expect(text).not.toContain("possibly affect bundled");
        expect(text).toContain(
          `libfoo 2.0: 2 advisories, 1 critical, 1 high (highest 9.1) IDs: CVE-8, CVE-9 ${SECTION} GitHits could not determine whether 1 other bundled advisory applies. Reasons and IDs: `,
        );
      }
    },
  );

  it("keeps the call for the reasons when nothing else is undecided", async () => {
    for (const text of await views(report([MATCHED], AFFECTED))) {
      expect(text).toContain(`${SECTION} Reasons and IDs: githits pkg vulns `);
      expect(text).not.toContain("could not determine");
      expect(text).not.toContain(incompleteAssessment);
    }
  });

  it("puts that call in the section it is about, above related advisories", () => {
    const value = report([MATCHED], AFFECTED);
    value.related = {
      totalCount: 1,
      vulnerabilities: [
        {
          osvId: "CVE-RELATED",
          relationship: "RELATED",
          assessmentStatus: "NOT_ASSESSED",
          affectsInspectedVersion: false,
        },
      ],
    } as unknown as VulnerabilityReport["related"];
    const text = formatPackageVulnerabilitiesTerminal(value, {
      terminalWidth: 200,
    });
    expect(text).toContain(
      "  liba 1.0: 2 advisories, 1 critical, 1 high (highest 9.1)\n  Reasons and IDs: githits pkg vulns 'pypi:example@1.0.0' --verbose\n\nRelated vulnerabilities",
    );
    expect(text.split("--verbose")).toHaveLength(2);
  });

  // Each setting of `POSSIBLY_AFFECTED_IDS` in a whole default report: with some IDs
  // left out, the call has more than the reasons, whether or not others are open.
  it.each([
    ["all", " IDs: CVE-1, CVE-2", "Reasons: "],
    ["severe", " Critical and high IDs: CVE-1", "Reasons and IDs: "],
    ["none", "", "Reasons and IDs: "],
  ] as const)(
    "a report that lists %s IDs says what the call adds",
    (listing, ids, label) => {
      const mixed = { highestScore: 9.1, critical: 1, low: 1 };
      const text = (other: string[]) =>
        flat(
          formatPackageVulnerabilitiesTerminal(
            report([row("a", ["CVE-1", "CVE-2"], mixed, { other })], AFFECTED),
            { terminalWidth: 200, possiblyAffectedIds: listing },
          ),
        );
      const counts = `liba 1.0: 2 advisories, 1 critical, 1 low (highest 9.1)${ids}`;
      expect(text([])).toContain(`${counts} ${label}githits pkg vulns `);
      expect(text([])).not.toContain("could not determine");
      expect(text([])).not.toContain(incompleteAssessment);
      expect(text(["CVE-3"])).toContain(
        `${counts} GitHits could not determine whether 1 other bundled advisory applies. Reasons and IDs: githits pkg vulns `,
      );
    },
  );

  it("counts them in the opening only when nothing is confirmed", async () => {
    for (const text of await views(report([WITH_REST]))) {
      expect(text).toContain(
        "No advisories are confirmed to affect this version; 2 possibly affect bundled components. GitHits could not determine whether 1 other bundled advisory applies.",
      );
      expect(text.indexOf("Reasons and IDs: ")).toBeLessThan(
        text.indexOf(SECTION),
      );
      // Default text gives these no IDs.
      expect(text).not.toMatch(/CVE-[12]/);
      expect(text).toContain(SECTION);
    }
    for (const text of await views(report([MATCHED]))) {
      expect(text).toContain(
        "2 possibly affect bundled components. Reasons and IDs: githits",
      );
      expect(text).not.toContain("could not determine");
    }
  });

  it("does not count an advisory confirmed elsewhere among the undecided", async () => {
    const shared = [{ advisoryId: "CVE-1", severityScore: 9.1 }];
    for (const text of await views(report([WITH_REST], shared))) {
      expect(text).toContain("liba 1.0: 2 advisories, 1 critical, 1 high");
      expect(text).toContain("whether 1 other bundled advisory applies.");
    }
  });

  it("verbose text has the same section and keeps every reason", async () => {
    for (const text of await views(report([WITH_REST], AFFECTED), {
      verbose: true,
    })) {
      expect(text).toContain(`${SECTION} IDs: CVE-1, CVE-2`);
      expect(text).toContain(
        "GitHits could not determine whether 1 other bundled advisory applies. The reasons below include those of the possibly affected advisories. liba 1.0: 3 advisories",
      );
      expect(text).toContain("IDs: CVE-1, CVE-2, CVE-3");
    }
  });

  it("lists every ID in verbose text, whatever default text lists", () => {
    for (const possiblyAffectedIds of ["severe", "none"] as const)
      expect(
        flat(
          formatPackageVulnerabilitiesTerminal(report([MATCHED], AFFECTED), {
            terminalWidth: 200,
            verbose: true,
            possiblyAffectedIds,
          }),
        ),
      ).toContain(`${SECTION} IDs: CVE-1, CVE-2`);
  });

  it("a severity filter says that these rows have every severity", async () => {
    const [text] = await views(report([WITH_REST]), {
      filter: { minSeverity: "critical" },
    });
    expect(text).toContain(
      "matches the severity filter; 2 advisories of any severity possibly affect bundled components.",
    );
    expect(text).toContain(
      "liba 1.0: 2 advisories of any severity, 1 critical",
    );
  });

  it("without the fields counts them as undecided, as before", async () => {
    const { versionMatchedAdvisoryIds: _ids, ...old } = WITH_REST;
    for (const text of await views(report([old], AFFECTED))) {
      expect(text).not.toContain("ossibly affect");
      expect(text).toContain("whether 3 more bundled advisories apply.");
    }
  });
});

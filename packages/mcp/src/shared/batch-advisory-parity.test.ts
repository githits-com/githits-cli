import { describe, expect, it } from "bun:test";
import type {
  VulnerabilityBatchAssessment,
  VulnerabilityReport,
} from "@githits/core-internal";
import { createMockPackageIntelligenceService } from "../services/test-helpers.js";
import {
  prepareVulnerabilityBatch,
  renderVulnerabilityBatch,
} from "./package-vulnerabilities-batch.js";
import { formatPackageVulnerabilitiesTerminal } from "./package-vulnerabilities-response.js";

const BUNDLED = [
  {
    advisoryId: "CVE-2030-0001",
    severityScore: 9.1,
    severityType: "CVSS_V3",
    severityBand: "CRITICAL",
    summary: "Use after free in the parser",
  },
  {
    advisoryId: "CVE-2030-0002",
    severityScore: null,
    severityType: "SEVERITY_LABEL",
    severityBand: "HIGH",
    summary: "No summary available",
  },
  {
    advisoryId: "CVE-2030-0003",
    severityScore: 5.3,
    severityType: "CVSS_V3",
    severityBand: "MEDIUM",
    summary:
      "A long title that explains how a crafted archive makes the decoder read past the end of its buffer and crash",
  },
];
const DIRECT = {
  osvId: "GHSA-direct",
  aliases: ["CVE-2030-0100"],
  summary: "Direct advisory",
  severityScore: 7.5,
  severityType: "CVSS_V3",
  isMalicious: false,
  assessmentComplete: true,
  advisoryPublications: [],
  matchedAffectedVersionRanges: ["<2", ">=0.5 <1.5"],
};
const related = (osvId: string, over: object = {}) => ({
  osvId,
  relationship: "RELATED" as const,
  aliases: [`GHSA-of-${osvId}`],
  summary: `Title of ${osvId}`,
  severityScore: 8.2,
  affectedVersionRanges: ["<3"],
  affectedVersionRangesCount: 1,
  affectedVersionRangesTruncated: false,
  publishedAt: "2026-08-20T00:00:00Z",
  assessmentStatus: "NOT_ASSESSED",
  assessmentReasons: ["RELATED_APPLICABILITY_UNPROVED"],
  ...over,
});
const gap = (advisoryId: string, message = "The scope is unproved.") => ({
  reason: "related_scope",
  message,
  nextStep: "Check the release.",
  advisoryId,
  progress: "stopped",
});
const release = (fixedRelease: string | null, ...advisoryIds: string[]) => ({
  component: "SQLite",
  advisoryIds,
  newestRelease: "3.55",
  fixedRelease,
});

interface Facts {
  direct?: boolean;
  related?: ReturnType<typeof related>[];
  gaps?: ReturnType<typeof gap>[];
  releases?: ReturnType<typeof release>[];
  releaseGaps?: {
    advisoryId: string | null;
    sampleAdvisoryIds: string[] | null;
  }[];
  over?: Partial<VulnerabilityBatchAssessment>;
}

function guidanceOf({ releases = [], releaseGaps = [] }: Facts) {
  return {
    status: "NO_NEWER_STABLE_RELEASE",
    candidates: [],
    upstreamReleases: releases,
    coverageGaps: releaseGaps.map((ids) => ({
      reason: "upstream_release_unread",
      message: "",
      nextStep: "",
      retryAt: null,
      ...ids,
    })),
  };
}

function single(facts: Facts, verbose: boolean): string[] {
  const report = {
    package: { registry: "NPM", name: "demo", version: "1.0.0" },
    related: {
      totalCount: facts.related?.length ?? 0,
      vulnerabilities: facts.related ?? [],
    },
    bundled: {
      vulnerabilities: BUNDLED.map(({ advisoryId: osvId, summary }) => ({
        osvId,
        summary,
      })),
    },
    security: {
      assessmentStatus: "AFFECTED",
      assessmentComplete: false,
      assessmentReasons: [],
      coverageGaps: facts.gaps ?? [],
      upgradePaths: [],
      currentVersionAffected: true,
      affectedVulnerabilityCount: BUNDLED.length + (facts.direct ? 1 : 0),
      regularAffectedVulnerabilityCount: facts.direct ? 1 : 0,
      nonAffectingVulnerabilityCount: 0,
      unknownVulnerabilityCount: 0,
      vulnerabilities: facts.direct
        ? [
            {
              ...DIRECT,
              assessmentStatus: "AFFECTED",
              affectsInspectedVersion: true,
            },
          ]
        : [],
      bundledAdvisoryGroups: [
        {
          component: "SQLite",
          componentVersion: "3.50",
          platform: "any",
          uncertaintyFlags: [],
          artifactPath: "demo.node",
          matchBasis: "VERIFIED_NATIVE_IDENTITY",
          advisoryCount: BUNDLED.length,
          componentAdvisories: BUNDLED.map(({ summary: _, ...row }) => row),
          componentSeveritySummary: {
            highestScore: 9.1,
            critical: 1,
            high: 1,
            medium: 1,
            low: 0,
            unscored: 0,
          },
        },
      ],
      bundledUpgradeGuidance: guidanceOf(facts),
    },
  } as unknown as VulnerabilityReport;
  return formatPackageVulnerabilitiesTerminal(report, {
    surface: "cli",
    verbose,
    terminalWidth: 78,
    requestedVersion: "1.0.0",
  }).split("\n");
}

function assessmentOf(facts: Facts): VulnerabilityBatchAssessment {
  const { matchedAffectedVersionRanges, assessmentComplete, ...finding } =
    DIRECT;
  return {
    version: "1.0.0",
    assessmentStatus: "affected",
    assessmentComplete: false,
    assessmentReasons: [],
    coverageGaps: facts.gaps ?? [],
    affectedVulnerabilityCount: facts.direct ? 1 : 0,
    unknownVulnerabilityCount: 0,
    upgradePaths: [],
    findings: facts.direct
      ? [
          {
            ...finding,
            assessmentComplete,
            sourceUrl: "https://osv.example/GHSA-direct",
            assessmentStatus: "affected",
          },
        ]
      : [],
    bundledAdvisoryGroups: [
      {
        component: "SQLite",
        componentVersion: "3.50",
        platform: "any",
        uncertaintyFlags: [],
        advisoryIds: BUNDLED.map(({ advisoryId }) => advisoryId),
        componentSeveritySummary: { highestScore: 9.1 },
        componentAdvisories: BUNDLED.map(({ summary: _, ...row }) => row),
      },
    ],
    bundledUpgradeGuidance: guidanceOf(facts),
    affectedAdvisories: {
      complete: true,
      entries: [
        ...BUNDLED.map(({ advisoryId: osvId, summary }) => ({
          osvId,
          summary,
          matchedAffectedVersionRanges: [],
        })),
        { osvId: DIRECT.osvId, matchedAffectedVersionRanges },
      ],
    },
    relatedAdvisories: { complete: true, entries: facts.related ?? [] },
    ...facts.over,
  };
}

/** The batch body, without the indent of its target. */
async function batch(facts: Facts, verbose: boolean): Promise<string[]> {
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      { assessment: assessmentOf(facts) },
    ],
  });
  const { output } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1.0.0"], { verbose }),
    { surface: "cli", width: 80 },
  );
  return output.split("\n").map((line) => line.replace(/^ {2}/, ""));
}

/** From the line that starts with `from`, up to the next blank line. */
function block(lines: readonly string[], from: string): string[] {
  const start = lines.findIndex((line) => line.startsWith(from));
  expect(start).toBeGreaterThanOrEqual(0);
  const end = lines.indexOf("", start);
  return lines.slice(start, end < 0 ? undefined : end);
}

describe.each([
  ["compact", false],
  ["verbose", true],
] as const)("a %s batch target and the single report", (_, verbose) => {
  it("list a related advisory with the same rows, in place of an undecided one", async () => {
    const facts = { related: [related("CVE-A")], gaps: [gap("CVE-A")] };
    const lines = await batch(facts, verbose);
    const own = block(lines, "Related vulnerabilities");
    expect(own).toEqual(
      block(single(facts, verbose), "Related vulnerabilities"),
    );
    expect(own.join("\n")).toContain("  high  CVE-A  2026-08-20");
    expect(own.join(" ").replace(/\s+/g, " ")).toContain(
      "reason The scope is unproved. Check the release.",
    );
    const text = lines.join("\n");
    expect(text.split("The scope is unproved.")).toHaveLength(2);
    expect(text).not.toContain("undecided advisory");
  });

  it("state a reason that several related advisories share once", async () => {
    const facts = {
      related: [related("CVE-A"), related("CVE-B"), related("CVE-C")],
      gaps: [gap("CVE-A"), gap("CVE-B")],
    };
    const own = await batch(facts, verbose);
    const other = single(facts, verbose);
    const from = (lines: string[]) => {
      const start = lines.indexOf(
        "Related vulnerabilities (package applicability unproved)",
      );
      expect(start).toBeGreaterThan(0);
      return lines.slice(start, start + 12);
    };
    expect(from(own)).toEqual(from(other));
    expect(own.join("\n").split("The scope is unproved.")).toHaveLength(2);
  });

  it("keep the check of an advisory that no page lists", async () => {
    const facts = {
      related: [related("CVE-A")],
      gaps: [gap("CVE-A"), gap("CVE-Z", "Another scope is unproved.")],
    };
    const text = (await batch(facts, verbose)).join("\n");
    expect(text).toContain("Another scope is unproved.");
    expect(text).toContain("CVE-Z");
  });

  it("name the matched ranges of an affected finding", async () => {
    const lines = await batch({ direct: true }, verbose);
    const matched = lines.find((line) => line.trim().startsWith("matched"));
    expect(matched?.trim()).toMatch(/^matched +<2, >=0\.5 <1\.5$/);
    if (!verbose)
      expect(single({ direct: true }, false)).toContain(`  ${matched}`);
  });
});

it("lists bundled advisories in verbose text with the single report's rows", async () => {
  const rows = [
    "    CVE-2030-0001 | critical 9.1",
    "      Use after free in the parser",
    // The publisher named a band without a score, and gave no title.
    "    CVE-2030-0002 | high (publisher label)",
    "    CVE-2030-0003 | medium 5.3",
    "      A long title that explains how a crafted archive makes the decoder read",
    "      past the end of its buffer and crash",
  ];
  const at = (lines: string[]) => {
    const start = lines.indexOf(rows[0] ?? "");
    return lines.slice(start, start + rows.length);
  };
  const lines = await batch({}, true);
  expect(at(lines)).toEqual(rows);
  expect(at(single({}, true))).toEqual(rows);
  expect(lines.join("\n")).not.toContain("IDs:");
  // Compact text keeps the ranked IDs in both.
  const ids = "    IDs: CVE-2030-0001, CVE-2030-0002, CVE-2030-0003";
  expect(await batch({}, false)).toContain(ids);
  expect(single({}, false)).toContain(ids);
});

describe("upstream fixes", () => {
  it.each<Facts & { line: string }>([
    {
      releases: [
        release("3.54", "CVE-2030-0001"),
        release(null, "CVE-2030-0002"),
      ],
      line: "    Upstream: 1 fixed in 3.54, 1 not fixed through 3.55, 1 unknown",
    },
    {
      releases: [release("3.54", ...BUNDLED.map((row) => row.advisoryId))],
      releaseGaps: [{ advisoryId: null, sampleAdvisoryIds: ["CVE-2030-0003"] }],
      line: "    Upstream: 3 fixed in 3.54 (incomplete check)",
    },
    {
      releases: [release(null, ...BUNDLED.map((row) => row.advisoryId))],
      line: "  No fix yet: SQLite has none through 3.55",
    },
  ])("say $line", async ({ line, ...facts }) => {
    expect(await batch(facts, false)).toContain(line);
    expect(single(facts, false)).toContain(line);
    // Verbose batch text has no other upstream result.
    expect(await batch(facts, true)).toContain(line);
  });
});

it("says which details a failed page left out, and keeps every advisory", async () => {
  const failed = { entries: [], complete: false };
  const lines = await batch(
    {
      direct: true,
      over: { affectedAdvisories: failed, relatedAdvisories: failed },
    },
    true,
  );
  const text = lines.join(" ").replace(/\s+/g, " ");
  expect(text).toContain(
    "Some details could not be loaded: advisory titles, matched version ranges, related advisories. Try this target again.",
  );
  expect(text).toContain("IDs: CVE-2030-0001, CVE-2030-0002, CVE-2030-0003");
  // Compact text has no titles to miss, and this target no direct finding.
  const compact = (
    await batch({ over: { affectedAdvisories: failed } }, false)
  ).join("\n");
  expect(compact).not.toContain("could not be loaded");
});

it("renders an older host's assessment without the pages", async () => {
  const over = {
    affectedAdvisories: undefined,
    relatedAdvisories: undefined,
    bundledUpgradeGuidance: null,
  };
  for (const verbose of [false, true]) {
    const text = (await batch({ gaps: [gap("CVE-A")], over }, verbose)).join(
      "\n",
    );
    expect(text).toContain("IDs: CVE-2030-0001, CVE-2030-0002, CVE-2030-0003");
    expect(text).toContain("CVE-A");
    expect(text).not.toMatch(/Related|Upstream:|could not be loaded/);
  }
});

import { describe, expect, it } from "bun:test";
import {
  PackageIntelligenceVersionNotFoundError,
  type VulnerabilityReport,
} from "@githits/core-internal";
import { verifiedPaths } from "../../../core-internal/src/services/upgrade-path-test-helpers.js";
import { createMockPackageIntelligenceService } from "../services/test-helpers.js";
import {
  prepareVulnerabilityBatch,
  renderVulnerabilityBatch,
} from "./package-vulnerabilities-batch.js";
import {
  buildPackageVulnerabilitiesSuccessPayload,
  formatPackageVulnerabilitiesTerminal,
} from "./package-vulnerabilities-response.js";

it("wraps narrow batch prose without splitting the single-pin retry", async () => {
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        error: new PackageIntelligenceVersionNotFoundError(
          "Missing version",
          "npm:demo",
          "1",
          ["2"],
        ),
      },
    ],
  });
  const { output } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], { verbose: true }),
    { surface: "cli", width: 24 },
  );
  expect(output.split("\n")[0]?.length).toBeLessThanOrEqual(24);
  // Failed targets indent under their heading like assessments.
  expect(output.split("\n")).toContain(
    "  Try: githits pkg vulns npm:demo@2 --verbose",
  );
});

it.each([
  {
    fixed: ["brace-expansion", "diff"],
    summary: "fixes 2 of 3 components; still affected or undecided: tar",
  },
  { fixed: ["diff"], summary: "fixes 1 of 3 components: diff" },
  { fixed: [], summary: "fixes 0 of 3 components | some advisories fixed" },
])(
  "summarizes bundled component fixes as $summary",
  async ({ fixed, summary }) => {
    const installed = ["brace-expansion", "diff", "tar"];
    const fixedNames = new Set<string>(fixed);
    const service = createMockPackageIntelligenceService({
      packageVulnerabilitiesBatch: async () => [
        {
          assessment: {
            version: "1",
            assessmentStatus: "affected",
            assessmentComplete: true,
            assessmentReasons: [],
            coverageGaps: [],
            affectedVulnerabilityCount: 0,
            unknownVulnerabilityCount: 0,
            upgradePaths: [],
            findings: [],
            bundledAdvisoryGroups: installed.map((component) => ({
              component,
              componentVersion: "1",
              platform: "any",
              uncertaintyFlags: [],
              advisoryIds: [`GHSA-${component}-a`, `GHSA-${component}-b`],
              componentSeveritySummary: { highestScore: null },
            })),
            bundledUpgradeGuidance: {
              status: "NO_VERIFIED_REPLACEMENT",
              coverageGaps: [],
              candidates: [
                {
                  version: "2",
                  status: "PARTIAL",
                  requiredGlibcVersion: null,
                  coverageGaps: [],
                  components: installed.map((component) => ({
                    component,
                    fixesComponent: fixedNames.has(component),
                    clearedAdvisoryCount: fixedNames.has(component)
                      ? 2
                      : component === "tar"
                        ? 1
                        : 0,
                  })),
                },
              ],
            },
          },
        },
      ],
    });
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["npm:demo@1"], {}),
      { surface: "mcp" },
    );
    expect(output).toContain(`Upgrade: demo 2 ${summary}`);
    expect(output).not.toContain("partial fix");
  },
);

it("does not call a target clear while a bundled advisory is unresolved", async () => {
  // Completeness settles the package's findings, not the bundled advisories.
  const assessment = (unresolved: number) => ({
    version: "1.0.0",
    assessmentStatus: "non_affecting",
    assessmentComplete: true,
    assessmentReasons: [],
    coverageGaps: [],
    componentCoverage: [
      {
        component: "libfoo",
        componentVersion: "1.0",
        platform: "manylinux_2_28_x86_64",
        unresolvedAdvisoryCount: unresolved,
        continuingAdvisoryCount: 0,
        reasons: unresolved
          ? [
              {
                reasonCode: "range",
                summary: "The range is open.",
                nextStep: "Check the releases.",
                progress: "STOPPED",
                advisoryCount: 1,
                advisoryIds: ["CVE-OPEN"],
              },
            ]
          : [],
      },
    ],
    affectedVulnerabilityCount: 0,
    unknownVulnerabilityCount: 0,
    findings: [],
    upgradePaths: [],
  });
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () =>
      [1, 0].map((count) => ({ assessment: assessment(count) })) as never,
  });
  for (const surface of ["cli", "mcp"] as const)
    for (const verbose of [false, true]) {
      const { output } = await renderVulnerabilityBatch(
        service,
        prepareVulnerabilityBatch(["pypi:open@1.0.0", "pypi:clear@1.0.0"], {
          verbose,
        }),
        { surface },
      );
      const [summary, open, clear] = output
        .replace(/\s+/g, " ")
        .split(/\[\d\] pypi:/);
      expect(summary).toBe(
        "Vulnerabilities: 0 of 2 targets affected, 1 with no known advisories, 1 with none confirmed. ",
      );
      expect(open).toContain(
        "No advisories are confirmed to affect this version; GitHits could not determine whether 1 bundled advisory applies",
      );
      expect(open).not.toContain("No known advisories");
      expect(clear).toContain("No known advisories affect this version.");
    }
});

it("keeps support with its own position even for zero findings and incomplete coverage", async () => {
  const assessment = {
    version: "4.2.30",
    assessmentStatus: "non_affecting",
    assessmentComplete: true,
    assessmentReasons: [],
    coverageGaps: [],
    affectedVulnerabilityCount: 0,
    unknownVulnerabilityCount: 0,
    findings: [],
    upgradePaths: [],
  };
  const lifecycle = {
    findings: [],
    retainedWarnings: [],
    contentSafety: { filtered: false },
    upstreamSupport: {
      product: "Django",
      line: "4.2",
      status: "END_OF_LIFE",
      endsOn: "2026-04-07",
      stale: false,
      securityEvidence: [
        { source: "endoflife.date", observedAt: "2026-09-10" },
      ],
    },
  };
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      { assessment: { ...assessment, lifecycle } },
      { assessment: { ...assessment, lifecycle: null, version: "20.19.0" } },
      {
        assessment: {
          ...assessment,
          assessmentComplete: false,
          assessmentReasons: ["INCOMPLETE"],
          lifecycle,
        },
      },
    ],
  });
  const targets = [
    "pypi:Django@4.2.30",
    "npm:node@20.19.0",
    "pypi:Django@4.2.30",
  ];
  const { output, failed } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(targets, {}),
    { surface: "cli", width: 40 },
  );
  expect(failed).toBe(0);
  expect(output).toContain("Source: endoflife.date\n\n[2]");
  expect(output).toMatch(/Source: endoflife\.date\n\n[^[]/);
  const text = output.replace(/\s+/g, " ");
  expect(text).toContain(
    "Vulnerabilities: 0 of 3 targets affected, 2 with no known advisories, 1 with none confirmed; 1 assessment incomplete.",
  );
  expect(text.match(/WARNING:/g)).toHaveLength(2);
  expect(text).toContain(
    "No known advisories affect this version. WARNING: Django 4.2 security support ended 2026-04-07.",
  );
  expect(text).not.toContain("Assessment incomplete");
  expect(text).toContain(
    "No advisories are confirmed to affect this version. WARNING:",
  );
  // Nothing else says what is missing.
  expect(text).toEndWith("Some advisory results could not be determined.");
  expect(text.split("[2]")[1]?.split("[3]")[0]).not.toContain("support");
  const json = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(targets, { json: true }),
    { surface: "mcp" },
  );
  expect(JSON.parse(json.output).results[1].assessment).not.toHaveProperty(
    "lifecycle",
  );
});

it("keeps an unknown finding distinct from package upgrades and prefers the original citation", async () => {
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "1",
          assessmentStatus: "unknown",
          assessmentComplete: false,
          assessmentReasons: [],
          coverageGaps: [],
          affectedVulnerabilityCount: 0,
          unknownVulnerabilityCount: 1,
          ...verifiedPaths("3"),
          findings: [
            {
              osvId: "GHSA-example",
              sourceUrl: "https://example.org/mirror",
              summary: "No summary available",
              fixedInVersions: null,
              severityScore: null,
              severityType: null,
              isMalicious: false,
              assessmentStatus: "unknown",
              assessmentComplete: false,
              advisoryPublications: [
                {
                  originalId: "GHSA-example",
                  sourcePublisher: "github_project",
                  url: "https://example.org/original",
                },
              ],
            },
          ],
        },
      },
    ],
  });
  const { output } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], {}),
    { surface: "cli" },
  );
  expect(output).toContain(
    [
      "  githits pkg upgrade-review 'npm:demo@1' --to '3'",
      "",
      "  unrated  GHSA-example [1]  [unknown]",
      "    Some advisory results could not be determined.",
      "    fix      none reported",
      "",
      "Advisory sources",
      "  [1] GHSA-example (GitHub) - https://example.org/original",
    ].join("\n"),
  );
  expect(output).not.toMatch(/mirror|No summary/);
});

it("retains version-specific upstream status and both branches without deciding build exposure", async () => {
  const versions = ["2.1", "2.2"];
  const rows = versions.map((version, index) => ({
    assessment: {
      version,
      assessmentStatus: "unknown",
      assessmentComplete: false,
      assessmentReasons: [],
      coverageGaps: [
        {
          reason: "partial",
          message: "Limited coverage",
          nextStep: "Check the port",
        },
      ],
      affectedVulnerabilityCount: 0,
      unknownVulnerabilityCount: 0,
      upgradePaths: [],
      findings: [],
      upstreamAdvisories: {
        truncated: false,
        entries: [
          {
            osvId: "CVE-example",
            ghsaId: "GHSA-example",
            sourceUrl: "https://example.org/advisory",
            summary: "Optional image codec",
            descriptionExcerpt: "Requires CODEC=ON.\n\x1b[31mCheck build logs.",
            descriptionTruncated: true,
            repositoryUrl: "https://example.org/codec",
            commitSha: String(index).repeat(40),
            commitStatus:
              index === 0 ? ("AFFECTED" as const) : ("NON_AFFECTING" as const),
            complete: true,
            components: ["1.5", "2.2"].map((v) => ({
              ecosystem: null,
              name: "decoder",
              vulnerableVersionRange: `<${v}`,
              patchedVersions: v,
            })),
          },
        ],
      },
    },
  }));
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => rows,
  });
  const targets = versions.map((v) => `vcpkg:codec@${v}`);
  for (const verbose of [false, true]) {
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(targets, { verbose }),
      { surface: "mcp" },
    );
    expect(output.replace(/\s+/g, " ")).toStartWith(
      "Vulnerabilities: 0 of 2 targets affected, 2 with none confirmed; 2 assessments incomplete.",
    );
    expect(output).toContain("Git commit: affected");
    expect(output).toContain("Git commit: non-affecting");
    expect(output).toContain("decoder | affected: <1.5 | source patches: 1.5");
    expect(output).toContain("decoder | affected: <2.2 | source patches: 2.2");
    expect(output).toContain("https://example.org/advisory");
    expect(output).not.toContain("\x1b");
    expect(output.match(/Requires CODEC=ON/g)).toHaveLength(verbose ? 2 : 1);
    expect(output.includes("Same advisory excerpt as [1]")).toBe(!verbose);
  }
  const { output } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(targets, { json: true }),
    { surface: "cli" },
  );
  expect(
    JSON.parse(output).results.map(
      (r: { assessment: unknown }) => r.assessment,
    ),
  ).toEqual(rows.map((r) => r.assessment));
});

it("keeps a confirmed disagreement complete and hides unknown reason codes", async () => {
  const assessment = {
    version: "13.0.7",
    assessmentStatus: "affected",
    assessmentComplete: true,
    assessmentReasons: ["reviewed_fix_disagreement", "future_reason"],
    coverageGaps: [],
    affectedVulnerabilityCount: 1,
    unknownVulnerabilityCount: 0,
    findings: [],
    upgradePaths: [],
  };
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      { assessment },
      {
        assessment: {
          ...assessment,
          version: "0.33.0",
          assessmentComplete: false,
          assessmentReasons: ["future_reason"],
        },
      },
    ],
  });
  for (const surface of ["cli", "mcp"] as const)
    for (const width of [40, 80]) {
      const { output, failed } = await renderVulnerabilityBatch(
        service,
        prepareVulnerabilityBatch(["npm:glob@13.0.7", "npm:axios@0.33.0"], {}),
        { surface, width },
      );
      const text = output.replace(/\s+/g, " ");
      expect(failed).toBe(0);
      expect(text).toContain(
        "Vulnerabilities: 2 of 2 targets affected; 1 assessment incomplete.",
      );
      expect(
        text.split(
          "GitHub and the project disagree about fixes in this version.",
        ),
      ).toHaveLength(2);
      expect(output.split("\n")).toContain(
        surface === "cli"
          ? "  githits pkg vulns npm:glob@13.0.7"
          : '  pkg_vulns target="npm:glob@13.0.7"',
      );
      expect(text).not.toMatch(/future_reason/i);
      expect(
        text.split("Some advisory results could not be determined."),
      ).toHaveLength(2);
    }
});

it("lists every batch finding in report order, each disputed one with its warning", async () => {
  const finding = (osvId: string, severityScore: number) => ({
    osvId,
    assessmentStatus: "affected" as const,
    assessmentComplete: true,
    fixedInVersions: ["2.0.0"],
    sourceUrl: `https://osv.example/${osvId}`,
    severityScore,
    severityType: "CVSS_V3",
    isMalicious: false,
    advisoryPublications: [],
  });
  // Service order is shuffled; a score orders each severity band.
  const findings = [
    finding("GHSA-m-2", 5.0),
    finding("GHSA-c-2", 9.1),
    finding("GHSA-h-1", 7.5),
    finding("GHSA-c-1", 9.8),
    finding("GHSA-l-1", 2.0),
    finding("GHSA-m-1", 6.0),
    finding("GHSA-h-3", 8.0),
    finding("GHSA-l-2", 3.0),
    finding("GHSA-h-2", 7.0),
    finding("GHSA-c-3", 9.0),
    finding("GHSA-m-3", 4.5),
    finding("GHSA-l-3", 1.0),
    // Lowest severity, so it comes last, and it disputes the reviewed fix.
    { ...finding("GHSA-z-low", 0.5), fixedInVersions: ["1.0.0"] },
  ];
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "1.0.0",
          assessmentStatus: "affected",
          assessmentComplete: true,
          assessmentReasons: ["REVIEWED_FIX_DISAGREEMENT"],
          coverageGaps: [],
          affectedVulnerabilityCount: 13,
          unknownVulnerabilityCount: 0,
          ...verifiedPaths("2.0.0"),
          findings,
        },
      },
    ],
  });
  for (const surface of ["cli", "mcp"] as const) {
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["npm:lib@1.0.0"], {}),
      { surface, width: 80 },
    );
    const lines = output.split("\n");
    const shown = lines.flatMap(
      (line) => line.match(/^ {2}[a-z]+ +(GHSA-\S+)/)?.[1] ?? [],
    );
    expect(shown).toEqual([
      "GHSA-c-1",
      "GHSA-c-2",
      "GHSA-c-3",
      "GHSA-h-3",
      "GHSA-h-1",
      "GHSA-h-2",
      "GHSA-m-1",
      "GHSA-m-2",
      "GHSA-m-3",
      "GHSA-l-2",
      "GHSA-l-1",
      "GHSA-l-3",
      "GHSA-z-low",
    ]);
    const disputed = lines.findIndex((line) => line.includes("GHSA-z-low"));
    expect(
      lines
        .slice(disputed + 1)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    ).toStartWith("GitHub's reviewed advisory");
    expect(output).not.toContain("not shown");
    expect(output).not.toContain("See which");
  }
  // JSON keeps the service order.
  const { output: json } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:lib@1.0.0"], { json: true }),
    { surface: "cli" },
  );
  expect(
    (
      JSON.parse(json) as {
        results: { assessment: { findings: { osvId: string }[] } }[];
      }
    ).results[0]!.assessment.findings.map(({ osvId }) => osvId),
  ).toEqual(findings.map(({ osvId }) => osvId));
});

it("keeps each reordered full block with its own source link", async () => {
  const finding = (osvId: string, severityScore: number) => ({
    osvId,
    summary: `Title of ${osvId}`,
    assessmentStatus: "affected" as const,
    assessmentComplete: true,
    fixedInVersions: ["2.0.0"],
    sourceUrl: `https://osv.example/${osvId}`,
    severityScore,
    severityType: "CVSS_V3",
    isMalicious: false,
    advisoryPublications: [] as {
      originalId: string;
      sourcePublisher: string;
      url: string;
    }[],
  });
  // Service order is the reverse of report order; one finding has a publication.
  const findings = [
    finding("GHSA-low", 2.0),
    finding("GHSA-medium", 5.0),
    {
      ...finding("GHSA-critical", 9.8),
      advisoryPublications: [
        {
          originalId: "GHSA-critical",
          sourcePublisher: "github_project",
          url: "https://project.example/GHSA-critical",
        },
      ],
    },
  ];
  const links: Record<string, string> = {
    "GHSA-low": "https://osv.example/GHSA-low",
    "GHSA-medium": "https://osv.example/GHSA-medium",
    "GHSA-critical": "https://project.example/GHSA-critical",
  };
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "1.0.0",
          assessmentStatus: "affected",
          assessmentComplete: true,
          assessmentReasons: [],
          coverageGaps: [],
          affectedVulnerabilityCount: 3,
          unknownVulnerabilityCount: 0,
          ...verifiedPaths("2.0.0"),
          findings,
        },
      },
    ],
  });
  for (const surface of ["cli", "mcp"] as const) {
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["npm:lib@1.0.0"], {}),
      { surface, width: 80 },
    );
    const lines = output.split("\n");
    const starts = ["GHSA-critical", "GHSA-medium", "GHSA-low"].map((id) =>
      lines.findIndex((line) => new RegExp(`^ {2}[a-z]+ +${id}\\b`).test(line)),
    );
    expect(starts.every((start, i) => i === 0 || start > starts[i - 1]!)).toBe(
      true,
    );
    for (const [i, id] of [
      "GHSA-critical",
      "GHSA-medium",
      "GHSA-low",
    ].entries()) {
      const end = lines.indexOf("", starts[i]!);
      const block = lines
        .slice(starts[i], end === -1 ? undefined : end)
        .join("\n");
      expect(block).toContain(`Title of ${id}`);
      expect(block).toContain(links[id]!);
      for (const other of Object.keys(links))
        if (other !== id) expect(block).not.toContain(links[other]!);
    }
  }
});

it("ties each reviewed fix to an affected exact match only with the package reason", async () => {
  const finding = {
    osvId: "GHSA-right",
    assessmentStatus: "affected" as const,
    assessmentComplete: true,
    fixedInVersions: ["1.0", "13.0.7"],
    sourceUrl: "https://example.org",
    severityScore: null,
    severityType: null,
    isMalicious: false,
    advisoryPublications: [],
  };
  const assessment = {
    version: "13.0.7",
    assessmentStatus: "affected",
    assessmentComplete: false,
    coverageGaps: [],
    affectedVulnerabilityCount: 3,
    unknownVulnerabilityCount: 1,
    upgradePaths: [],
    findings: [
      finding,
      { ...finding, osvId: "GHSA-wrong", fixedInVersions: ["13.0.70"] },
      {
        ...finding,
        osvId: "GHSA-unknown",
        assessmentStatus: "unknown" as const,
      },
      { ...finding, osvId: "GHSA-other" },
    ],
  };
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          ...assessment,
          assessmentReasons: ["REVIEWED_FIX_DISAGREEMENT"],
        },
      },
      { assessment: { ...assessment, assessmentReasons: [] } },
    ],
  });
  for (const surface of ["cli", "mcp"] as const)
    for (const width of [40, 80]) {
      const { output } = await renderVulnerabilityBatch(
        service,
        prepareVulnerabilityBatch(["npm:glob@13.0.7", "npm:glob@13.0.7"], {}),
        { surface, width },
      );
      const text = output.replace(/\s+/g, " ");
      expect(text.match(/GitHub's reviewed advisory/g)).toHaveLength(2);
      expect(text).toContain(
        "3 advisories affect this version (3 unrated). No upgrade is confirmed to fix them. 1 package advisory undecided.",
      );
      for (const id of ["GHSA-right", "GHSA-other"])
        expect(text).toMatch(
          new RegExp(
            `unrated ${id} (fixed in 1\\.0, 13\\.0\\.7 )?GitHub's reviewed advisory`,
          ),
        );
      expect(text).not.toContain("See which");
    }
});

it("indents each target and renders direct findings as advisory blocks", async () => {
  const finding = {
    osvId: "GHSA-high",
    summary:
      "Code injection through templates in a deliberately long advisory title",
    fixedInVersions: ["2.0.0", "2.0.1"],
    sourceUrl: "https://osv.example/GHSA-high",
    aliases: ["CVE-high", "CVE-high-2", "CVE-high-3"],
    severityScore: 8.1,
    severityType: "CVSS_V3",
    isMalicious: false,
    assessmentStatus: "affected" as const,
    assessmentComplete: true,
    advisoryPublications: [
      {
        originalId: "GHSA-high",
        sourcePublisher: "github_project",
        url: "https://project.example/GHSA-high",
      },
    ],
  };
  const affected = {
    version: "1.0.0",
    assessmentStatus: "affected",
    assessmentComplete: true,
    assessmentReasons: [],
    coverageGaps: [],
    affectedVulnerabilityCount: 2,
    unknownVulnerabilityCount: 0,
    ...verifiedPaths("2.0.1"),
    findings: [
      finding,
      {
        ...finding,
        osvId: "GHSA-medium",
        summary: "ReDoS",
        fixedInVersions: [],
        aliases: [],
        severityScore: 5.3,
        advisoryPublications: [],
        sourceUrl: "https://osv.example/GHSA-medium",
      },
    ],
  };
  const bundled = {
    version: "3.0.0",
    assessmentStatus: "affected",
    assessmentComplete: false,
    assessmentReasons: [],
    coverageGaps: [
      {
        reason: "invalid_events",
        message: "CVE-gap — The advisory gives no usable commits.",
        nextStep: "Ask the publisher for ranges.",
        advisoryId: "CVE-gap",
      },
    ],
    affectedVulnerabilityCount: 0,
    unknownVulnerabilityCount: 0,
    upgradePaths: [],
    findings: [],
    bundledAdvisoryGroups: [
      {
        component: "tar",
        componentVersion: "6.2.1",
        platform: "any",
        uncertaintyFlags: [],
        advisoryIds: ["GHSA-tar"],
        componentSeveritySummary: { highestScore: 9.2 },
      },
    ],
    bundledUpgradeGuidance: null,
  };
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      { assessment: bundled },
      { assessment: affected },
    ],
  });
  const targets = ["npm:tool@3.0.0", "npm:lib@1.0.0"];
  const render = async (surface: "cli" | "mcp", verbose = false, width = 60) =>
    (
      await renderVulnerabilityBatch(
        service,
        prepareVulnerabilityBatch(targets, { verbose }),
        { surface, width },
      )
    ).output;
  const cli = await render("cli");
  expect(cli).toBe(
    [
      "Vulnerabilities: 2 of 2 targets affected; 1 assessment",
      "incomplete.",
      "",
      "[1] npm:tool@3.0.0",
      "  1 advisory affects bundled components; none are known to",
      "  affect the package itself.",
      "",
      "  Affected bundled components",
      "    tar 6.2.1: 1 advisory (highest 9.2)",
      "      IDs: GHSA-tar",
      "",
      "  1 undecided advisory",
      "    The advisory gives no usable commits. Ask the publisher",
      "    for ranges.",
      "    Details: githits vulns CVE-gap",
      "",
      "[2] npm:lib@1.0.0",
      "  2 advisories affect this version (1 high, 1 medium).",
      "  Upgrade to 2.0.1 fixes both advisories.",
      "",
      "  githits pkg upgrade-review 'npm:lib@1.0.0' --to '2.0.1'",
      "",
      "  high    GHSA-high  CVE-high, CVE-high-2, +1 alias",
      "    Code injection through templates in a deliberately long",
      "    advisory title",
      "    fixed in 2.0.0, 2.0.1 (source-reported)",
      "    GitHub  https://project.example/GHSA-high",
      "",
      "  medium  GHSA-medium",
      "    ReDoS",
      "    fix      none reported",
      "    https://osv.example/GHSA-medium",
    ].join("\n"),
  );
  const mcp = await render("mcp");
  expect(mcp).not.toContain("Details:");
  expect(mcp).toContain(
    '  Upgrade to 2.0.1 fixes both advisories.\n\n  pkg_upgrade_review registry="npm" package_name="lib" current_version="1.0.0" target_version="2.0.1"',
  );
  const verbose = (await render("cli", true)).split("\n");
  expect(verbose).toContain("    Details: githits vulns CVE-gap");
  const high = verbose.indexOf("  high    GHSA-high [1]");
  // The aliases have a row of their own. Verbose
  // blocks cite the single report's sources section instead of URLs.
  expect(verbose.slice(high + 1, high + 7)).toEqual([
    "    Code injection through templates in a deliberately long",
    "    advisory title",
    "    fixed in     2.0.0, 2.0.1 (source-reported)",
    "    aliases      CVE-high, CVE-high-2, CVE-high-3",
    "    severity     8.1 (CVSS)",
    "",
  ]);
  expect(verbose).toContain("    https://osv.example/GHSA-medium");
  expect(verbose).not.toContain("    https://osv.example/GHSA-high");
  // Narrow terminals wrap detail values under their value column.
  const narrow = (await render("cli", false, 40)).split("\n");
  const narrowHigh = narrow.indexOf(
    "  high    GHSA-high  CVE-high, CVE-high-2, +1 alias",
  );
  expect(narrow.slice(narrowHigh + 1, narrowHigh + 8)).toEqual([
    "    Code injection through templates in",
    "    a deliberately long advisory title",
    "    fixed in 2.0.0",
    "             2.0.1 (source-reported)",
    "    GitHub",
    "      https://project.example/GHSA-high",
    "",
  ]);
  const narrowVerbose = (await render("cli", true, 40)).split("\n");
  const narrowVerboseHigh = narrowVerbose.indexOf("  high    GHSA-high [1]");
  expect(
    narrowVerbose.slice(narrowVerboseHigh + 3, narrowVerboseHigh + 8),
  ).toEqual([
    "    fixed in     2.0.0",
    "                 2.0.1 (source-reported)",
    "    aliases      CVE-high, CVE-high-2",
    "                 CVE-high-3",
    "    severity     8.1 (CVSS)",
  ]);
  expect(verbose.slice(-3)).toEqual([
    "",
    "Advisory sources",
    "  [1] GitHub: https://project.example/GHSA-high",
  ]);
});

it("names every verified upgrade and reviews the first one named", async () => {
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "1",
          assessmentStatus: "affected",
          assessmentComplete: true,
          assessmentReasons: [],
          coverageGaps: [],
          affectedVulnerabilityCount: 1,
          unknownVulnerabilityCount: 0,
          ...verifiedPaths("1.5", "2"),
          findings: [
            {
              osvId: "MAL-1",
              summary: null,
              fixedInVersions: null,
              sourceUrl: "https://osv.example/MAL-1",
              severityScore: null,
              severityType: null,
              isMalicious: true,
              assessmentStatus: "affected" as const,
              assessmentComplete: true,
              advisoryPublications: [],
            },
          ],
        },
      },
    ],
  });
  const { output } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], {}),
    { surface: "cli" },
  );
  expect(output).toContain(
    [
      "  1 advisory affects this version (1 malware).",
      "  Upgrade to 1.5 or 2 fixes it.",
      "",
      "  githits pkg upgrade-review 'npm:demo@1' --to '1.5'",
      "",
      "  MALWARE  MAL-1",
      "    fix      none reported",
      "    https://osv.example/MAL-1",
    ].join("\n"),
  );
});

it("offers bundled-only releases a review and names candidate gap lookups in the CLI", async () => {
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "4.0.7",
          assessmentStatus: "affected",
          assessmentComplete: true,
          assessmentReasons: [],
          coverageGaps: [],
          affectedVulnerabilityCount: 0,
          unknownVulnerabilityCount: 0,
          upgradePaths: [],
          findings: [],
          bundledAdvisoryGroups: [
            {
              component: "tar",
              componentVersion: "6.2.1",
              platform: "any",
              uncertaintyFlags: [],
              advisoryIds: ["GHSA-tar"],
              componentSeveritySummary: { highestScore: 9 },
            },
          ],
          bundledUpgradeGuidance: {
            status: "checks_in_progress",
            coverageGaps: [
              {
                reason: "guidance_gap",
                message: "Guidance is incomplete.",
                nextStep: "Try later.",
                retryAt: null,
                advisoryId: "GHSA-guidance",
              },
            ],
            candidates: [
              {
                version: "5.0.0",
                status: "PARTIAL",
                requiredGlibcVersion: null,
                packageCheck: "NON_AFFECTING",
                coverageGaps: [
                  {
                    reason: "candidate_gap",
                    message: "Another check is incomplete.",
                    nextStep: "Check the candidate publication.",
                    retryAt: null,
                    advisoryId: "GHSA-bundle",
                  },
                ],
                components: [
                  {
                    component: "tar",
                    fixesComponent: true,
                    candidateVersions: ["7.5.2"],
                    clearedAdvisoryCount: 1,
                    remainingAdvisoryIds: [],
                    unresolvedAdvisoryIds: [],
                    unresolvedCandidateAdvisoryIds: [],
                    introducedAdvisoryIds: [],
                  },
                ],
              },
            ],
          },
        },
      },
    ],
  });
  for (const verbose of [false, true]) {
    const render = async (surface: "cli" | "mcp") =>
      (
        await renderVulnerabilityBatch(
          service,
          prepareVulnerabilityBatch(["npm:form-data@4.0.7"], { verbose }),
          { surface, width: 100 },
        )
      ).output;
    const cli = await render("cli");
    // Checks of the suggested upgrades are in verbose text only.
    for (const id of ["GHSA-guidance", "GHSA-bundle"])
      expect(cli.includes(`Details: githits vulns ${id}`)).toBe(verbose);
    expect(cli).toContain(
      "  githits pkg upgrade-review 'npm:form-data@4.0.7' --to '5.0.0'",
    );
    const mcp = await render("mcp");
    expect(mcp).not.toContain("Details:");
    expect(mcp).toContain(
      '  pkg_upgrade_review registry="npm" package_name="form-data" current_version="4.0.7" target_version="5.0.0"',
    );
  }
});

it("offers no bundled review unless exactly one candidate qualifies", async () => {
  const candidate = (
    version: string,
    status: string,
    fixesComponent = true,
    requiredGlibcVersion: string | null = null,
  ) => ({
    version,
    status,
    requiredGlibcVersion,
    packageCheck: "NON_AFFECTING",
    coverageGaps: [],
    components: [
      {
        component: "tar",
        fixesComponent,
        candidateVersions: ["7.5.2"],
        clearedAdvisoryCount: fixesComponent ? 1 : 0,
        remainingAdvisoryIds: fixesComponent ? [] : ["GHSA-tar"],
        unresolvedAdvisoryIds: [],
        unresolvedCandidateAdvisoryIds: [],
        introducedAdvisoryIds: [],
      },
    ],
  });
  const cases = {
    "several qualify": [
      candidate("5.0.0", "VERIFIED"),
      candidate("6.0.0", "PARTIAL"),
    ],
    "needs a newer glibc": [candidate("5.0.0", "PARTIAL", true, "2.28")],
    "fixes no component": [candidate("5.0.0", "VERIFIED", false)],
  };
  for (const [label, candidates] of Object.entries(cases)) {
    const service = createMockPackageIntelligenceService({
      packageVulnerabilitiesBatch: async () => [
        {
          assessment: {
            version: "4.0.7",
            assessmentStatus: "affected",
            assessmentComplete: true,
            assessmentReasons: [],
            coverageGaps: [],
            affectedVulnerabilityCount: 0,
            unknownVulnerabilityCount: 0,
            upgradePaths: [],
            findings: [],
            bundledAdvisoryGroups: [
              {
                component: "tar",
                componentVersion: "6.2.1",
                platform: "any",
                uncertaintyFlags: [],
                advisoryIds: ["GHSA-tar"],
                componentSeveritySummary: { highestScore: 9 },
              },
            ],
            bundledUpgradeGuidance: {
              status: "complete",
              coverageGaps: [],
              candidates,
            },
          },
        },
      ],
    });
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["npm:form-data@4.0.7"], {}),
      { surface: "cli", width: 100 },
    );
    // As in a single report, with no single target there is no call.
    expect(output, label).toMatch(/Upgrade to 5\.0\.0|No upgrade/);
    expect(output, label).not.toContain("upgrade-review");
  }
});

it.each([1, 3, 4, 10])(
  "names all %i advisories of a group once, in one row",
  async (count) => {
    const ids = Array.from(
      { length: count },
      (_, index) => `CVE-${String(index + 1).padStart(2, "0")}`,
    );
    const service = createMockPackageIntelligenceService({
      packageVulnerabilitiesBatch: async () => [
        {
          assessment: {
            version: "1.0.0",
            assessmentStatus: "unknown",
            assessmentComplete: false,
            assessmentReasons: [],
            coverageGaps: ids.map((advisoryId) => ({
              reason: "diverged_git_fix_boundary",
              message: "GitHits needs release evidence.",
              nextStep: "Check the publisher's affected releases.",
              advisoryId,
            })),
            affectedVulnerabilityCount: 0,
            unknownVulnerabilityCount: 0,
            upgradePaths: [],
            findings: [],
          },
        },
      ],
    });
    const render = async (surface: "cli" | "mcp", verbose = false) =>
      (
        await renderVulnerabilityBatch(
          service,
          prepareVulnerabilityBatch(["npm:demo@1.0.0"], { verbose }),
          { surface, width: 200 },
        )
      ).output.split("\n");
    // Identical messages that do not name an advisory group.
    const guidance =
      "GitHits needs release evidence. Check the publisher's affected releases.";
    const cli = await render("cli");
    const row = cli.indexOf(`    ${guidance}`);
    expect(row).toBeGreaterThan(0);
    // One advisory is a lookup; several are one list.
    const named =
      count === 1
        ? `Details: githits vulns ${ids[0]}`
        : `IDs: ${ids.join(", ")}`;
    expect(cli.slice(row + 1)).toEqual([`    ${named}`]);
    expect(cli.join("\n").match(/CVE-\d/g)).toHaveLength(count);
    expect(cli.join("\n")).not.toContain("not shown");
    const mcp = await render("mcp");
    expect(mcp.join(" ").replace(/\s+/g, " ")).toContain(
      count === 1 ? ` ${ids[0]}: ${guidance}` : `${guidance} ${named}`,
    );
    expect(mcp.join("\n")).not.toContain("Details:");
    expect(mcp.join("\n")).not.toContain("not shown");
    const verbose = await render("cli", true);
    // Verbose text groups them the same way.
    expect(verbose.filter((line) => line.includes(guidance))).toHaveLength(1);
    expect(verbose).toContain(`    ${named}`);
  },
);

it("leaves verbose batch shipped-code incompleteness to any listed gap", async () => {
  const assessment = (gaps: boolean) => ({
    version: "1.19.7",
    assessmentStatus: "unknown",
    assessmentComplete: false,
    assessmentReasons: ["shipped_components_incomplete"],
    coverageGaps: gaps
      ? [
          {
            reason: "additional_checks",
            message: "2 more advisory checks are unresolved.",
            nextStep: "Use the JSON report for every check.",
          },
        ]
      : [],
    affectedVulnerabilityCount: 0,
    unknownVulnerabilityCount: 0,
    upgradePaths: [],
    findings: [],
  });
  for (const gaps of [true, false]) {
    const service = createMockPackageIntelligenceService({
      packageVulnerabilitiesBatch: async () => [
        { assessment: assessment(gaps) },
      ],
    });
    const text = (
      await renderVulnerabilityBatch(
        service,
        prepareVulnerabilityBatch(["rubygems:nokogiri@1.19.7"], {
          verbose: true,
        }),
        { surface: "cli", width: 200 },
      )
    ).output;
    expect(text.includes("2 more advisory checks are unresolved.")).toBe(gaps);
    expect(text.includes("  Bundled-component checks are incomplete.")).toBe(
      !gaps,
    );
  }
});

it("names each advisory in verbose batch gaps whose message does not name it", async () => {
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "1.19.7",
          assessmentStatus: "unknown",
          assessmentComplete: false,
          assessmentReasons: [],
          coverageGaps: ["CVE-1", "CVE-2"].map((advisoryId) => ({
            reason: "diverged_git_fix_boundary",
            advisoryId,
            message: "The recorded Git boundaries are not settled.",
            nextStep: "Check the publisher's affected releases.",
          })),
          affectedVulnerabilityCount: 0,
          unknownVulnerabilityCount: 0,
          upgradePaths: [],
          findings: [],
        },
      },
    ],
  });
  const render = async (verbose: boolean) =>
    (
      await renderVulnerabilityBatch(
        service,
        prepareVulnerabilityBatch(["rubygems:nokogiri@1.19.7"], { verbose }),
        { surface: "cli", width: 200 },
      )
    ).output;
  const compact = await render(false);
  expect(compact).toContain(
    "    The recorded Git boundaries are not settled. Check the publisher's affected releases.\n    IDs: CVE-1, CVE-2",
  );
  expect(await render(true)).toContain(
    "    The recorded Git boundaries are not settled. Check the publisher's affected releases.\n    IDs: CVE-1, CVE-2",
  );
});

it("replaces component-scoped batch gaps with component rows and keeps the rest", async () => {
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "2.9.13",
          assessmentStatus: "unknown",
          assessmentComplete: false,
          assessmentReasons: [],
          coverageGaps: [
            {
              reason: "diverged_git_fix_boundary",
              advisoryId: "CVE-2030-0003",
              component: "libfoo",
              componentVersion: "1.15.1",
              platform: "manylinux_2_17_x86_64",
              progress: "stopped",
              message: "A Git scope for CVE-2030-0003 remains unresolved.",
              nextStep: "Check the publisher's affected releases.",
              undecidedAdvisoryIds: ["CVE-2030-0003"],
            },
            // The backend reports this advisory as affected for the component.
            {
              reason: "diverged_git_fix_boundary",
              advisoryId: "CVE-2018-5729",
              component: "libfoo",
              componentVersion: "1.15.1",
              platform: "manylinux_2_17_x86_64",
              progress: "stopped",
              undecidedAdvisoryIds: [],
              message: "A Git scope for CVE-2018-5729 remains unresolved.",
              nextStep: "Check the publisher's affected releases.",
            },
            {
              reason: "additional_advisory_gaps",
              advisoryCount: 10,
              component: "libfoo",
              componentVersion: "1.15.1",
              platform: "manylinux_2_17_x86_64",
              progress: "request_again",
              retryAt: "2026-12-24T08:00:00Z",
              message: "10 more advisories have incomplete checks.",
              nextStep: "Check the publisher's affected releases.",
            },
            {
              reason: "publisher_condition",
              advisoryId: "GHSA-jruby",
              progress: "stopped",
              message: "The publisher limits the affected versions to JRuby.",
              nextStep: "Check whether you run JRuby.",
            },
          ],
          componentCoverage: [
            {
              component: "libfoo",
              componentVersion: "1.15.1",
              platform: "manylinux_2_17_x86_64",
              unresolvedAdvisoryCount: 3,
              continuingAdvisoryCount: 1,
              reasons: [
                {
                  summary: "The fix is on another branch.",
                  nextStep: "Check whether this release contains the fix.",
                  progress: "continuing",
                  advisoryCount: 2,
                  advisoryIds: ["CVE-2030-0002", "CVE-2030-0001"],
                },
                {
                  summary: "The range is unusable.",
                  nextStep: "Check whether this release contains the fix.",
                  progress: "stopped",
                  advisoryCount: 2,
                  advisoryIds: ["CVE-2030-0001", "CVE-2030-0003"],
                },
              ],
            },
          ],
          affectedVulnerabilityCount: 0,
          unknownVulnerabilityCount: 0,
          upgradePaths: [],
          findings: [],
        },
      },
    ],
  });
  const render = async (surface: "cli" | "mcp", verbose: boolean) =>
    (
      await renderVulnerabilityBatch(
        service,
        prepareVulnerabilityBatch(["pypi:psycopg2-binary@2.9.13"], {
          verbose,
        }),
        { surface, width: 200 },
      )
    ).output;
  const cli = await render("cli", false);
  expect(cli).toContain(
    [
      "  1 undecided advisory",
      "    The publisher limits the affected versions to JRuby. Check whether you run JRuby.",
      "    Details: githits vulns GHSA-jruby",
    ].join("\n"),
  );
  expect(cli).not.toContain("CVE-2018-5729");
  expect(cli).not.toContain("10 more advisories");
  // A zero for the package itself must not read as nothing undecided.
  expect(cli).toContain(
    "  No advisories are confirmed to affect this version; GitHits could not determine whether 3 bundled advisories apply (1 still being checked; read again later). Some checks can be requested again;\n  --verbose shows when.\n  Reasons and IDs: githits pkg vulns 'pypi:psycopg2-binary@2.9.13' --verbose\n",
  );
  // The opening is the only place that counts them.
  expect(cli.split("could not determine")).toHaveLength(2);
  // MCP has the same layout with its own call.
  expect(await render("mcp", false)).toContain(
    '  verbose=true shows when.\n  Reasons and IDs: pkg_vulns target="pypi:psycopg2-binary@2.9.13" verbose=true\n',
  );
  const verbose = await render("cli", true);
  expect(verbose).toContain(
    [
      "  GitHits could not determine whether 3 bundled advisories apply (1 still being checked; read again later).",
      "    libfoo 1.15.1: 3 advisories, 1 still being checked, some with several reasons",
      "      Check whether this release contains the fix.",
      "        2, still being checked: The fix is on another branch.",
      "          IDs: CVE-2030-0002, CVE-2030-0001",
      "        2: The range is unusable.",
      "          IDs: CVE-2030-0001, CVE-2030-0003",
      "          Also: A Git scope for CVE-2030-0003 remains unresolved. Check the publisher's affected releases.",
    ].join("\n"),
  );
  // A count without IDs belongs to no reason; it prints once, on its own.
  expect(verbose.split("10 more advisories")).toHaveLength(2);
  expect(verbose).not.toContain("CVE-2018-5729");
  expect(await render("mcp", true)).not.toContain("CVE-2018-5729");
  expect(verbose).toContain(
    "10 more advisories have incomplete checks. Check the publisher's affected releases. Request again after 2026-12-24T08:00:00Z.",
  );
});

it("names only the backend's undecided gap IDs in batch text", async () => {
  // Batch text selects only the undecided IDs, and their count is the
  // list's length, never the gap's advisoryCount.
  const gap = (
    message: string,
    advisoryCount: number,
    undecidedAdvisoryIds: string[],
    extra: Record<string, string> = {},
  ) => ({
    reason: "disputed_release",
    progress: "stopped",
    message,
    nextStep: "Check the release notes.",
    advisoryCount,
    undecidedAdvisoryIds,
    ...extra,
  });
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "1.0.0",
          assessmentStatus: "affected",
          assessmentComplete: false,
          assessmentReasons: [],
          coverageGaps: [
            gap("3 advisories dispute this release.", 3, ["CVE-2030-0501"]),
            gap("2 affected advisories dispute this release.", 2, []),
            // No row for this platform: the gap names its undecided IDs.
            gap(
              "2 libbar advisories have incomplete checks.",
              2,
              ["CVE-2030-0700"],
              {
                component: "libbar",
                componentVersion: "1.0.4",
                platform: "macosx_11_0_arm64",
              },
            ),
          ],
          bundledAdvisoryGroups: [
            {
              component: "libbar",
              componentVersion: "1.0.4",
              platform: "manylinux_2_17_x86_64",
              uncertaintyFlags: [],
              advisoryIds: ["CVE-2030-0600"],
              componentSeveritySummary: { highestScore: 7.5 },
            },
          ],
          affectedVulnerabilityCount: 1,
          unknownVulnerabilityCount: 0,
          upgradePaths: [],
          findings: [
            {
              osvId: "CVE-2030-0500",
              summary: "Affected advisory",
              fixedInVersions: [],
              sourceUrl: "https://example.org/CVE-2030-0500",
              aliases: [],
              severityScore: 7.5,
              severityType: "CVSS_V3",
              isMalicious: false,
              assessmentStatus: "affected",
              assessmentComplete: true,
              advisoryPublications: [],
            },
          ],
        },
      },
    ],
  });
  for (const surface of ["cli", "mcp"] as const) {
    for (const verbose of [false, true]) {
      const text = (
        await renderVulnerabilityBatch(
          service,
          prepareVulnerabilityBatch(["npm:example@1.0.0"], { verbose }),
          { surface, width: 200 },
        )
      ).output;
      const label = `${surface} verbose=${verbose}`;
      const named = (id: string) =>
        surface === "cli" ? `Details: githits vulns ${id}` : `IDs: ${id}`;
      expect(text, label).toContain("3 advisories dispute this release.");
      expect(text, label).toContain(named("CVE-2030-0501"));
      expect(text, label).toContain(named("CVE-2030-0700"));
      expect(text, label).not.toContain("2 affected advisories dispute");
      expect(text, label).not.toMatch(
        /CVE-2030-0500[ ,]+CVE-2030-0600|CVE-2030-0600[ ,]+CVE-2030-0700/,
      );
    }
  }
});

it("wraps a long batch ID list under its indent", async () => {
  const ids = [
    "-GHSA-dash",
    ...Array.from({ length: 9 }, (_, index) => `CVE-2026-10000${index + 1}`),
  ];
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "1.0.0",
          assessmentStatus: "unknown",
          assessmentComplete: false,
          assessmentReasons: [],
          coverageGaps: ids.map((advisoryId) => ({
            reason: "invalid_range",
            message: `${advisoryId} — The range is invalid.`,
            nextStep: "Check the publisher's ranges.",
            advisoryId,
          })),
          affectedVulnerabilityCount: 0,
          unknownVulnerabilityCount: 0,
          upgradePaths: [],
          findings: [],
        },
      },
    ],
  });
  const lines = (
    await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["npm:demo@1.0.0"], { verbose: false }),
      { surface: "cli", width: 80 },
    )
  ).output.split("\n");
  const row = lines.indexOf("  10 undecided advisories");
  expect(lines[row + 1]).toBe(
    "    The range is invalid. Check the publisher's ranges.",
  );
  const list = lines.slice(row + 2);
  expect(list.length).toBeGreaterThan(1);
  expect(list.every((line) => /^ {4}\S/.test(line))).toBe(true);
  expect(list.every((line) => line.length <= 80)).toBe(true);
  expect(list.map((line) => line.trim()).join(" ")).toBe(
    `IDs: ${ids.join(", ")}`,
  );
});

it("renders an unresolved analysis under its finding and keeps it in JSON", async () => {
  const analysis = {
    packageVersion: "1",
    sourceCommitSha: "9".repeat(40),
    conclusion: "UNRESOLVED",
    reasonCode: "SOURCES_DISAGREE",
    reason: "Package version 1 at source commit 99999999 is unresolved.",
    conflicts: [
      {
        decidedByClaimId: null,
        reason: "The sources disagree.",
        claims: [
          {
            id: "a",
            sourcePublisher: "GITHUB_PROJECT",
            sourceId: "GHSA-example",
            origin: "PUBLISHED",
            kind: "AFFECTED_VERSIONS",
            statement: "Affects versions <2.",
            versionRange: "<2",
            implies: "AFFECTED",
          },
          {
            id: "b",
            sourcePublisher: "CVE_LIST",
            sourceId: "CVE-example",
            origin: "PUBLISHED",
            kind: "AFFECTED_VERSIONS",
            statement: "Affects versions <1.",
            versionRange: "<1",
            implies: "NON_AFFECTING",
          },
        ],
      },
    ],
    openChecks: [{ code: "ANCESTRY_PENDING", retryAt: null }],
  };
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "1",
          assessmentStatus: "unknown",
          assessmentComplete: false,
          assessmentReasons: [],
          coverageGaps: [],
          affectedVulnerabilityCount: 0,
          unknownVulnerabilityCount: 1,
          upgradePaths: [],
          findings: [
            {
              osvId: "GHSA-example",
              analysis,
              sourceUrl: "https://example.org/mirror",
              summary: "Example",
              fixedInVersions: null,
              severityScore: null,
              severityType: null,
              isMalicious: false,
              assessmentStatus: "unknown",
              assessmentComplete: false,
              advisoryPublications: [],
            },
          ],
        },
      },
    ],
  });
  const { output } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], {}),
    { surface: "cli", width: 200 },
  );
  expect(output).toContain(
    [
      "    analysis Package version 1 at source commit 99999999 is unresolved.",
      "    conflict GHSA-example (GitHub) says affected: Affects versions <2. CVE-example (CVE List) says not affected: Affects versions <1. Not settled. The sources disagree.",
      "    check    Still checking whether package version 1 at source commit 99999999 contains a linked change. Read again after the check finishes.",
    ].join("\n"),
  );
  const json = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], { json: true }),
    { surface: "cli" },
  );
  const [finding] = JSON.parse(json.output).results[0].assessment.findings;
  expect(finding.analysis).toEqual({
    ...analysis,
    conflicts: [{ ...analysis.conflicts[0], decidedByClaimId: undefined }],
    openChecks: [{ code: "ANCESTRY_PENDING" }],
  });
  expect(finding.analysis.conflicts[0]).not.toHaveProperty("decidedByClaimId");
  // Verbose JSON carries the analysis exactly as the backend returned it.
  const full = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], { json: true, verbose: true }),
    { surface: "cli" },
  );
  expect(
    JSON.parse(full.output).results[0].assessment.findings[0].analysis,
  ).toEqual(analysis);
});

it("keeps a batch finding whose analysis is unavailable and marks it", async () => {
  const analysisError = {
    message: "Vulnerability analysis is temporarily unavailable.",
    code: "UPSTREAM_ERROR" as const,
    retryable: true as const,
  };
  const base = {
    sourceUrl: "https://example.org/mirror",
    summary: "Example",
    fixedInVersions: ["2"],
    severityScore: null,
    severityType: null,
    isMalicious: false,
    assessmentStatus: "affected" as const,
    assessmentComplete: true,
    advisoryPublications: [],
  };
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "1",
          assessmentStatus: "affected",
          assessmentComplete: true,
          assessmentReasons: [],
          coverageGaps: [],
          affectedVulnerabilityCount: 2,
          unknownVulnerabilityCount: 0,
          ...verifiedPaths("2"),
          findings: [
            { ...base, osvId: "GHSA-failed", analysis: null, analysisError },
            { ...base, osvId: "GHSA-intact" },
          ],
        },
      },
    ],
  });
  const note =
    "analysis Unavailable for this finding; read the report again later.";
  const compact = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], {}),
    { surface: "cli", width: 200 },
  );
  expect(compact.output).not.toContain("Unavailable");
  expect(compact.output).toContain("GHSA-intact");
  const verbose = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], { verbose: true }),
    { surface: "cli", width: 200 },
  );
  expect(verbose.output.replace(/ +/g, " ").split(note)).toHaveLength(2);
  const json = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], { json: true }),
    { surface: "cli" },
  );
  const [failed, intact] = JSON.parse(json.output).results[0].assessment
    .findings;
  expect(failed).toMatchObject({ osvId: "GHSA-failed", analysisError });
  expect(failed).not.toHaveProperty("analysis");
  expect(intact).not.toHaveProperty("analysisError");
});

it("points a batch target to its disputed exclusions with a runnable call", async () => {
  const assessment = {
    version: "1",
    assessmentStatus: "non_affecting",
    assessmentComplete: true,
    assessmentReasons: [],
    coverageGaps: [],
    affectedVulnerabilityCount: 0,
    unknownVulnerabilityCount: 0,
    nonAffectingDisagreementCount: 1,
    upgradePaths: [],
    findings: [],
  };
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async ({ targets }) =>
      targets.map((_, i) => ({
        assessment: { ...assessment, nonAffectingDisagreementCount: 1 - i },
      })),
  });
  const lead =
    "1 non-affecting advisory is disputed: a package source says it affects package version 1. List it with:";
  const cli = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1", "npm:other@1"], {}),
    { surface: "cli", width: 200 },
  );
  expect(cli.output).toContain(
    `  ${lead}\n  githits pkg vulns 'npm:demo@1' --scope disputed\n`,
  );
  expect(cli.output.split(lead)).toHaveLength(2);
  const mcp = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], { verbose: true }),
    { surface: "mcp", width: 200 },
  );
  expect(mcp.output).toContain(
    `  ${lead}\n  pkg_vulns target="npm:demo@1" advisory_scope="disputed"`,
  );
  const json = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], { json: true }),
    { surface: "cli" },
  );
  expect(
    JSON.parse(json.output).results[0].assessment.nonAffectingDisagreementCount,
  ).toBe(1);
});

it("lists every batch finding as a row, as a single report does", async () => {
  const finding = (i: number) => ({
    osvId: `GHSA-row-${String(i).padStart(2, "0")}`,
    summary: `Finding ${i}`,
    assessmentStatus: "affected" as const,
    assessmentComplete: true,
    fixedInVersions: ["2.0.0"],
    sourceUrl: `https://osv.example/GHSA-row-${i}`,
    severityScore: 9.9 - i * 0.1,
    severityType: "CVSS_V3",
    isMalicious: false,
    advisoryPublications: [],
  });
  const findings = Array.from({ length: 13 }, (_, i) => finding(i));
  // The last finding explains its outcome; its row keeps the explanation.
  Object.assign(findings[12]!, {
    analysis: {
      packageVersion: "1.0.0",
      sourceCommitSha: null,
      sourceCommitUrl: null,
      conclusion: "NOT_AFFECTED",
      reasonCode: "FIX_COMMIT_CONTAINED",
      reason: "The fix commit is in this package version.",
      claims: [],
      conflicts: [],
      openChecks: [],
    },
  });
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "1.0.0",
          assessmentStatus: "affected",
          assessmentComplete: true,
          assessmentReasons: [],
          coverageGaps: [],
          affectedVulnerabilityCount: 13,
          unknownVulnerabilityCount: 0,
          ...verifiedPaths("2.0.0"),
          findings,
        },
      },
    ],
  });
  for (const surface of ["cli", "mcp"] as const) {
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["npm:lib@1.0.0"], {}),
      { surface, width: 80 },
    );
    const lines = output.split("\n");
    const first = lines.indexOf("  critical  GHSA-row-00  fixed in 2.0.0");
    expect(first).toBeGreaterThan(
      lines.findIndex((line) => line.includes("upgrade")),
    );
    expect(lines[first + 1]).toBe("    Finding 0");
    expect(lines[first + 2]).toStartWith("  critical  GHSA-row-01");
    for (let i = 0; i < 13; i++)
      expect(output).toContain(`GHSA-row-${String(i).padStart(2, "0")}`);
    const kept = lines.findIndex((line) => line.includes("GHSA-row-12"));
    expect(lines[kept + 2]).toBe(
      "    analysis The fix commit is in this package version.",
    );
    expect(output).not.toContain("not shown");
    // Rows are located by ID; source links stay in verbose output.
    expect(output).not.toContain("https://osv.example");
  }
  const { output: verbose } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:lib@1.0.0"], { verbose: true }),
    { surface: "cli", width: 80 },
  );
  expect(verbose).toContain("GHSA-row-11");
});

/**
 * Two upgrade candidates of opencv-python 4.10.0.84 as production reported
 * them, cut to a few advisories per reason, in the shape with component rows.
 */
function opencvCandidates() {
  const diverged =
    "The advisory's fix commits are on another branch, and the release interval uses a version with fewer than three numeric parts, which this check cannot compare. GitHits cannot tell whether this release has an equivalent fix.";
  const repository =
    "GitHits cannot check the repository named in the advisory.";
  const named = (
    reason: string,
    message: string,
    nextStep: string,
    advisoryId: string,
  ) => ({
    reason,
    message,
    nextStep,
    retryAt: null,
    progress: "STOPPED",
    advisoryId,
    advisoryCount: null,
    component: "FFmpeg",
  });
  const standalone = (reason: string, message: string, nextStep: string) => ({
    reason,
    message,
    nextStep,
    retryAt: null,
    progress: "STOPPED",
    advisoryId: null,
    advisoryCount: null,
    component: null,
  });
  const boundary = (id: string) =>
    named(
      "diverged_git_fix_boundary",
      `A Git scope for ${id} remains unresolved. ${diverged}`,
      "Check the publisher's affected releases or confirm whether an equivalent fix reached this Git path.",
      id,
    );
  const boundaryIds = ["CVE-2020-14212", "CVE-2023-49502"];
  const repositoryIds = ["CVE-2019-12730", "CVE-2022-2566", "CVE-2022-3109"];
  // Reported as affecting the candidate, so the backend's row leaves it out.
  const confirmedId = "CVE-2026-135703";
  const inventory = standalone(
    "upgrade_installed_inventory_incomplete",
    "GitHits could not identify all components in the installed package.",
    "Check the installed package's component versions before comparing releases.",
  );
  const components = [{ component: "FFmpeg", fixesComponent: false }];
  return {
    ids: [...boundaryIds, ...repositoryIds],
    boundaryIds,
    repositoryIds,
    confirmedId,
    inventory,
    candidates: [
      {
        version: "5.1.0.95",
        status: "STILL_AFFECTED",
        requiredGlibcVersion: null,
        coverageGaps: [
          ...boundaryIds.map(boundary),
          boundary(confirmedId),
          ...repositoryIds.map((id) =>
            named(
              "bundled_git_scope_unresolved",
              `${id} \u2014 GitHits could not tell whether the bundled code is affected. ${repository}`,
              "Check the publisher's affected releases for this component version.",
              id,
            ),
          ),
          inventory,
          standalone(
            "upgrade_candidate_advisories_unresolved",
            "GitHits could not tell whether 5 advisories flagged for this release's components apply.",
            "Check whether the listed advisories affect this release or the component versions it includes.",
          ),
        ],
        componentCoverage: [
          {
            component: "FFmpeg",
            componentVersion: "9.0.2",
            platform: "manylinux_2_28_x86_64",
            unresolvedAdvisoryCount: 5,
            continuingAdvisoryCount: 0,
            reasons: [
              {
                summary: repository,
                nextStep:
                  "Check which releases the publisher lists as affected.",
                progress: "stopped",
                advisoryCount: 3,
                advisoryIds: repositoryIds,
              },
              {
                summary: diverged,
                nextStep:
                  "Check whether this release contains the fix, for example in its source or release notes.",
                progress: "stopped",
                advisoryCount: 2,
                advisoryIds: boundaryIds,
              },
            ],
          },
        ],
      },
      {
        version: "4.11.0.86",
        status: "STILL_AFFECTED",
        requiredGlibcVersion: null,
        // No row: the only component advisory is confirmed.
        coverageGaps: [boundary(confirmedId), inventory],
        componentCoverage: [],
      },
    ].map((candidate) => ({ ...candidate, components })),
  };
}

async function renderCandidates(
  candidates: unknown[],
  surface: "cli" | "mcp",
  verbose = false,
  over: object = {},
): Promise<string> {
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          version: "4.10.0.84",
          assessmentStatus: "affected",
          assessmentComplete: true,
          assessmentReasons: [],
          coverageGaps: [],
          affectedVulnerabilityCount: 0,
          unknownVulnerabilityCount: 0,
          upgradePaths: [],
          findings: [],
          bundledAdvisoryGroups: [
            {
              component: "FFmpeg",
              componentVersion: "5.1.4",
              platform: "any",
              uncertaintyFlags: [],
              advisoryIds: ["CVE-2023-6605"],
              componentSeveritySummary: { highestScore: 8.5 },
            },
          ],
          bundledUpgradeGuidance: {
            status: "NO_VERIFIED_REPLACEMENT",
            coverageGaps: [],
            candidates: candidates as never,
          },
          ...over,
        },
      },
    ],
  });
  const { output } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["pypi:opencv-python@4.10.0.84"], { verbose }),
    { surface, width: 80 },
  );
  return output;
}

it("reviews the version the opening names when an older service gives no comparison", async () => {
  const candidate = {
    version: "3",
    status: "VERIFIED",
    requiredGlibcVersion: null,
    coverageGaps: [],
    components: [
      {
        component: "FFmpeg",
        candidateVersions: ["9.0.2"],
        fixesComponent: true,
        clearedAdvisoryCount: 1,
        remainingAdvisoryIds: [],
        unresolvedAdvisoryIds: [],
        introducedAdvisoryIds: [],
        unresolvedCandidateAdvisoryIds: [],
      },
    ],
  };
  const target = {
    cli: (version: string) => `--to '${version}'`,
    mcp: (version: string) => `target_version="${version}"`,
  };
  const over = { version: "1", ...verifiedPaths("2", "3") };
  for (const surface of ["cli", "mcp"] as const)
    for (const verbose of [false, true]) {
      const older = await renderCandidates([candidate], surface, verbose, over);
      expect(older).toContain(
        "Upgrade to 2 or 3 fixes all of these advisories.",
      );
      expect(older).toContain(target[surface]("2"));
      // With a comparison the bundled sentence comes first and names 3.
      const compared = await renderCandidates(
        [{ ...candidate, packageCheck: "NON_AFFECTING" }],
        surface,
        verbose,
        over,
      );
      expect(compared).toMatch(/Upgrade to 3 [\s\S]*Upgrade to 2 fixes all/);
      expect(compared).toContain(target[surface]("3"));
    }
});

it("qualifies a version that the bundled sentence calls an upgrade", async () => {
  const candidate = {
    version: "3",
    status: "VERIFIED",
    requiredGlibcVersion: null,
    packageCheck: "NON_AFFECTING",
    coverageGaps: [],
    components: [
      {
        component: "FFmpeg",
        candidateVersions: ["9.0.2"],
        fixesComponent: true,
        clearedAdvisoryCount: 1,
        remainingAdvisoryIds: [],
        unresolvedAdvisoryIds: [],
        introducedAdvisoryIds: [],
        unresolvedCandidateAdvisoryIds: [],
      },
    ],
  };
  for (const [evidence, expected] of [
    [
      { sourceNamedVersion: "3.b" },
      "Upgrade to 3 fixes all of these advisories; an advisory names 3.b, another build of the same release.",
    ],
    [
      { prerelease: null },
      "Newer version 3 fixes all of these advisories; GitHits could not tell whether 3 is a prerelease.",
    ],
    [
      { prerelease: true },
      "Prerelease 3 fixes all of these advisories; no stable release is verified.",
    ],
    [{}, undefined],
  ] as const) {
    const paths = verifiedPaths({ version: "3", ...evidence });
    for (const surface of ["cli", "mcp"] as const)
      for (const verbose of [false, true]) {
        const text = await renderCandidates([candidate], surface, verbose, {
          version: "1",
          ...paths,
        });
        const words = text.replace(/\s+/g, " ");
        expect(words).toContain("Upgrade to 3");
        if (expected) expect(words).toContain(expected);
        else expect(words).not.toContain("3 fixes all of these advisories");
      }
  }
});

it("leaves what an upgrade adds or leaves undecided to verbose text", async () => {
  const { candidates, ids, confirmedId } = opencvCandidates();
  const cli = await renderCandidates(candidates, "cli");
  const lines = cli.split("\n");
  const start = lines.findIndex((line) => line.includes("5.1.0.95"));
  expect(lines.slice(start)).toEqual([
    "    Upgrade: opencv-python 5.1.0.95 still affected",
    "    Upgrade: opencv-python 4.11.0.86 still affected",
  ]);
  const mcp = await renderCandidates(candidates, "mcp");
  expect(mcp).not.toContain("Details:");
  for (const text of [cli, mcp]) {
    for (const id of ids) expect(text).not.toContain(id);
    // Text never presents a confirmed advisory as unresolved.
    expect(text).not.toContain(confirmedId);
  }
  const verbose = await renderCandidates(candidates, "cli", true);
  expect(verbose).toContain(
    [
      "    GitHits could not determine whether 5 bundled advisories apply.",
      "      FFmpeg 9.0.2: 5 advisories",
      "        Check which releases the publisher lists as affected.",
      "          3: GitHits cannot check the repository named in the advisory.",
      "            IDs: CVE-2019-12730, CVE-2022-2566, CVE-2022-3109",
      "            Also: GitHits could not tell whether the bundled code is affected.",
      "              Check the publisher's affected releases for this component",
      "              version.",
      "        Check whether this release contains the fix, for example in its source",
      "        or release notes.",
      "          2: The advisory's fix commits are on another branch, and the release",
      "            interval uses a version with fewer than three numeric parts, which",
      "            this check cannot compare. GitHits cannot tell whether this release",
      "            has an equivalent fix.",
      "            IDs: CVE-2020-14212, CVE-2023-49502",
      "            Also: A Git scope for CVE-2020-14212 remains unresolved. A Git scope",
      "              for CVE-2023-49502 remains unresolved. Check the publisher's",
      "              affected releases or confirm whether an equivalent fix reached",
      "              this Git path.",
    ].join("\n"),
  );
});

it("names a candidate row's own origins and unchecked vendor patches in verbose text", async () => {
  const { candidates } = opencvCandidates();
  const row = candidates[0]!.componentCoverage[0]!;
  const origin = {
    evidenceKind: "verified_build",
    distribution: "almalinux",
    stream: "almalinux:8",
    packageName: "ffmpeg-libs",
    release: "0:9.0.2-1.el8",
    architecture: "x86_64",
    memberPaths: ["cv2.libs/libavcodec.so"],
  };
  const render = (unchecked: number, verbose: boolean) =>
    renderCandidates(
      [
        {
          ...candidates[0]!,
          componentCoverage: [
            {
              ...row,
              distributionOrigins: [origin],
              memberCount: 4,
              uncheckedVendorPatchMemberCount: unchecked,
            },
          ],
        },
      ],
      "cli",
      verbose,
    );
  const label =
    "        Verified distribution build: almalinux:8 ffmpeg-libs 0:9.0.2-1.el8";
  // Compact text only counts the row's advisories.
  expect(await render(1, false)).not.toMatch(
    /Verified distribution build|Vendor patches/,
  );
  const partial = (await render(1, true)).split("\n");
  const at = partial.indexOf("      FFmpeg 9.0.2: 5 advisories");
  expect(partial.slice(at + 1, at + 3)).toEqual([label, "        (x86_64)"]);
  expect(partial).toContain(
    "        Vendor patches not checked for FFmpeg 9.0.2 (1 of 4 files).",
  );
  expect(await render(0, true)).not.toContain("Vendor patches");
  const verbose = await render(4, true);
  expect(verbose).toContain("File: cv2.libs/libavcodec.so");
  expect(verbose).toContain("Vendor patches not checked for FFmpeg 9.0.2.");
});

describe("a compared upgrade", () => {
  const compared = (over: object, component: object = {}) => ({
    version: "5.1.0.95",
    status: "STILL_AFFECTED",
    requiredGlibcVersion: null,
    packageCheck: "NON_AFFECTING",
    coverageGaps: [],
    componentCoverage: [],
    ...over,
    components: [
      {
        component: "FFmpeg",
        fixesComponent: false,
        candidateVersions: ["9.0.2"],
        clearedAdvisoryCount: 0,
        remainingAdvisoryIds: ["CVE-2023-6605"],
        introducedAdvisoryIds: [],
        unresolvedAdvisoryIds: [],
        unresolvedCandidateAdvisoryIds: [],
        ...component,
      },
    ],
  });
  // The single report's opening for the same installed advisory and candidate.
  const single = (candidate: ReturnType<typeof compared>) => {
    const text = formatPackageVulnerabilitiesTerminal(
      {
        package: {
          name: "opencv-python",
          registry: "PYPI",
          version: "4.10.0.84",
        },
        security: {
          // Counts the bundled advisory, as the backend does.
          affectedVulnerabilityCount: 1,
          regularAffectedVulnerabilityCount: 0,
          nonAffectingVulnerabilityCount: 0,
          unknownVulnerabilityCount: 0,
          currentVersionAffected: true,
          vulnerabilities: [],
          bundledAdvisoryGroups: [
            {
              component: "FFmpeg",
              componentVersion: "5.1.4",
              platform: "any",
              uncertaintyFlags: [],
              componentAdvisories: [
                { advisoryId: "CVE-2023-6605", severityScore: 8.5 },
              ],
              artifactPath: "a.whl",
              matchBasis: "VERIFIED_NATIVE_IDENTITY",
              advisoryCount: 1,
            },
          ],
          bundledUpgradeGuidance: {
            status: "NO_VERIFIED_REPLACEMENT",
            coverageGaps: [],
            upstreamReleases: [],
            candidates: [candidate],
          },
        },
      } as never,
      { surface: "cli", terminalWidth: 200 },
    );
    return text.split("\n").find((line) => / upgrade |^Upgrade /.test(line));
  };

  it("states the single report's verdict and lists new advisories in verbose text", async () => {
    const added = Array.from({ length: 113 }, (_, i) => `CVE-2030-${1000 + i}`);
    const candidate = compared({}, { introducedAdvisoryIds: added });
    const opening = "No upgrade fixes them: 5.1.0.95 leaves 1 and adds 113.";
    const verdict =
      "Upgrade: opencv-python 5.1.0.95 does not help (1 still applies, 113 new)";
    expect(single(candidate)).toBe(opening);
    for (const verbose of [false, true]) {
      const cli = await renderCandidates([candidate], "cli", verbose);
      expect(cli).toContain(`  itself.\n  ${opening}\n`);
      // Verbose text also has the verdict with the evidence.
      expect(cli.replace(/\s+/g, " ").includes(verdict)).toBe(verbose);
      const section = `Upgrade to opencv-python 5.1.0.95 113 new advisories IDs: ${added.join(", ")}`;
      expect(cli.replace(/\s+/g, " ").includes(section)).toBe(verbose);
      expect(cli.includes("CVE-2030-")).toBe(verbose);
      const mcp = await renderCandidates([candidate], "mcp", verbose);
      expect(mcp).toContain(`  itself.\n  ${opening}\n`);
      expect(mcp.replace(/\s+/g, " ").includes(verdict)).toBe(verbose);
      expect(mcp.replace(/\s+/g, " ").includes(section)).toBe(verbose);
      expect(mcp).not.toContain("Details:");
      for (const text of [cli, mcp])
        expect(text).not.toContain("still affected");
    }
  });

  it.each([
    [
      "a verified upgrade",
      compared(
        { status: "VERIFIED" },
        {
          fixesComponent: true,
          clearedAdvisoryCount: 1,
          remainingAdvisoryIds: [],
        },
      ),
      "Upgrade to 5.1.0.95 (FFmpeg 9.0.2) fixes the bundled advisory (verified).",
      "(FFmpeg 9.0.2) fixes 1 of 1 | fixes 1 of 1 component | verified",
    ],
    [
      "an affected package",
      compared({ packageCheck: "AFFECTED" }),
      "No upgrade fixes them: 5.1.0.95 leaves 1 (package itself affected).",
      "does not help (1 still applies, package itself affected)",
    ],
    [
      "a running check",
      compared({ status: "CHECKS_IN_PROGRESS" }),
      "No upgrade is confirmed to fix them: 5.1.0.95 is still being checked.",
      "checks in progress",
    ],
  ])(
    "keeps the shared verdict for %s",
    async (_, candidate, opening, verdict) => {
      expect(single(candidate)).toBe(opening);
      for (const verbose of [false, true]) {
        const batch = (
          await renderCandidates([candidate], "cli", verbose)
        ).replace(/\s+/g, " ");
        expect(batch).toContain(opening);
        expect(
          batch.includes(`Upgrade: opencv-python 5.1.0.95 ${verdict}`),
        ).toBe(verbose);
        expect(batch).not.toMatch(/\d new advisor/);
      }
    },
  );
});

it("keeps every candidate gap and unresolved ID when the response has no component rows field", async () => {
  const { candidates, ids, confirmedId } = opencvCandidates();
  const [first] = candidates;
  if (!first) throw new Error("missing candidate");
  const { componentCoverage: _rows, ...older } = first;
  const candidate = {
    ...older,
    components: [
      {
        component: "FFmpeg",
        fixesComponent: false,
        // A gap already names the first ID of each list.
        unresolvedAdvisoryIds: [ids[0], "GHSA-installed-only"],
        unresolvedCandidateAdvisoryIds: [ids[1], "GHSA-candidate-only"],
      },
      {
        component: "libpng",
        fixesComponent: false,
        unresolvedAdvisoryIds: [],
        unresolvedCandidateAdvisoryIds: ["GHSA-libpng-only"],
      },
    ],
  };
  for (const surface of ["cli", "mcp"] as const) {
    const output = await renderCandidates([candidate], surface, true);
    for (const id of [...ids, confirmedId]) expect(output).toContain(id);
    expect(output).toContain(
      [
        "    GitHits could not determine whether 3 bundled advisories apply.",
        "      FFmpeg: 2 advisories",
        "        IDs: GHSA-installed-only, GHSA-candidate-only",
        "      libpng: 1 advisory",
        "        IDs: GHSA-libpng-only",
      ].join("\n"),
    );
    // Without reason data, text cannot say that no check covers them.
    expect(output).not.toContain("per-advisory check");
  }
});

it("lists the unresolved candidate IDs that no component reason names", async () => {
  const { candidates, ids } = opencvCandidates();
  const [first] = candidates;
  if (!first) throw new Error("missing candidate");
  const range = (start: number, count: number) =>
    Array.from({ length: count }, (_, i) => `CVE-2030-${start + i}`);
  // Counts from production opencv-python 4.10.0.84 to 5.1.0.95: 28 installed
  // and 43 candidate-only advisories have no gap of their own.
  const ffmpeg = [...range(1000, 15), ...range(2000, 42)];
  const libpng = [...range(3000, 13), ...range(4000, 1)];
  const candidate = {
    ...first,
    components: [
      {
        component: "FFmpeg",
        fixesComponent: false,
        // IDs a reason already names are not repeated.
        unresolvedAdvisoryIds: [...ids.slice(0, 2), ...ffmpeg.slice(0, 15)],
        unresolvedCandidateAdvisoryIds: [...ids.slice(2), ...ffmpeg.slice(15)],
      },
      {
        // No row at all.
        component: "libpng",
        fixesComponent: false,
        unresolvedAdvisoryIds: libpng.slice(0, 13),
        unresolvedCandidateAdvisoryIds: libpng.slice(13),
      },
      {
        component: "OpenSSL",
        fixesComponent: false,
        unresolvedAdvisoryIds: [],
        unresolvedCandidateAdvisoryIds: [],
      },
    ],
  };
  for (const surface of ["cli", "mcp"] as const) {
    const verbose = await renderCandidates([candidate], surface, true);
    const lines = verbose.split("\n");
    const at = lines.indexOf("        57 more without a per-advisory check");
    expect(at).toBeGreaterThan(0);
    expect(
      lines
        .slice(at + 1)
        .map((line) => line.trim())
        .join(" "),
    ).toStartWith(
      `IDs: ${ffmpeg.join(", ")} libpng: 14 advisories without a per-advisory check IDs: ${libpng.join(", ")}`,
    );
    for (const id of [...ffmpeg, ...libpng])
      expect(verbose.split(new RegExp(`${id}\\b`))).toHaveLength(2);
    expect(verbose).not.toContain("OpenSSL");
    // 5 with a check and 71 without.
    expect(verbose).toContain(
      "    GitHits could not determine whether 76 bundled advisories apply.\n",
    );
  }
});

it("shows no candidate row without unresolved advisories, but its component's unchecked ones", async () => {
  const { candidates } = opencvCandidates();
  const [row] = candidates[0]?.componentCoverage ?? [];
  const candidate = {
    ...candidates[0],
    componentCoverage: [
      row,
      ...["OpenSSL", "libpng"].map((component) => ({
        ...row,
        component,
        unresolvedAdvisoryCount: 0,
        reasons: [],
      })),
    ],
    components: [
      {
        component: "OpenSSL",
        fixesComponent: false,
        unresolvedAdvisoryIds: [],
        unresolvedCandidateAdvisoryIds: [],
      },
      {
        component: "libpng",
        fixesComponent: false,
        unresolvedAdvisoryIds: ["CVE-2030-0001"],
        unresolvedCandidateAdvisoryIds: ["CVE-2030-0002"],
      },
    ],
  };
  for (const surface of ["cli", "mcp"] as const) {
    const text = await renderCandidates([candidate], surface, true);
    expect(text).toContain(
      "GitHits could not determine whether 7 bundled advisories apply.\n",
    );
    expect(text).toContain("      FFmpeg 9.0.2: 5 advisories\n");
    expect(text).not.toMatch(/OpenSSL|: 0 advisories|libpng 9/);
    expect(text).toContain(
      "      libpng: 2 advisories without a per-advisory check\n        IDs: CVE-2030-0001, CVE-2030-0002",
    );
  }
});

it("prints no batch section for report rows without unresolved advisories", async () => {
  const row = (component: string, unresolvedAdvisoryCount: number) => ({
    component,
    componentVersion: "1.1.1w",
    platform: "any",
    unresolvedAdvisoryCount,
    continuingAdvisoryCount: 0,
    reasons: unresolvedAdvisoryCount
      ? [
          {
            summary: "The advisory gives no usable range.",
            nextStep: "Check the release notes.",
            progress: "stopped",
            advisoryCount: 1,
            advisoryIds: ["CVE-2030-0001"],
          },
        ]
      : [],
  });
  const render = async (
    componentCoverage: (ReturnType<typeof row> & {
      memberCount?: number;
      uncheckedVendorPatchMemberCount?: number;
    })[],
  ) => {
    const service = createMockPackageIntelligenceService({
      packageVulnerabilitiesBatch: async () => [
        {
          assessment: {
            version: "1",
            assessmentStatus: "non_affecting",
            assessmentComplete: true,
            assessmentReasons: [],
            coverageGaps: [],
            componentCoverage,
            affectedVulnerabilityCount: 0,
            unknownVulnerabilityCount: 0,
            upgradePaths: [],
            findings: [],
          },
        },
      ],
    });
    return Promise.all(
      [false, true].map(
        async (verbose) =>
          (
            await renderVulnerabilityBatch(
              service,
              prepareVulnerabilityBatch(["npm:demo@1"], { verbose }),
              { surface: "cli", width: 100 },
            )
          ).output,
      ),
    );
  };
  for (const text of await render([row("OpenSSL", 0)]))
    expect(text).not.toMatch(/could not determine|OpenSSL/);
  // Verbose text keeps such a row's own facts, apart from the unresolved ones.
  const [compact, verbose] = await render([
    {
      ...row("OpenSSL", 0),
      memberCount: 2,
      uncheckedVendorPatchMemberCount: 1,
    },
  ]);
  expect(compact).not.toContain("OpenSSL");
  expect(verbose).toContain("Bundled components without undecided advisories");
  expect(verbose).toContain(
    "Vendor patches not checked for OpenSSL 1.1.1w (1 of 2 files).",
  );
  expect(verbose).not.toContain("could not determine");
  const texts = await render([row("OpenSSL", 0), row("libfoo", 1)]);
  for (const text of texts) {
    expect(text.replace(/\s+/g, " ")).toContain(
      "whether 1 bundled advisory applies.",
    );
    expect(text).not.toContain("OpenSSL");
  }
  expect(
    texts.map((text) => text.includes("libfoo 1.1.1w: 1 advisory")),
  ).toEqual([false, true]);
});

it("pairs a candidate's rows and components whatever their name case", async () => {
  const { candidates, ids } = opencvCandidates();
  const candidate = {
    ...candidates[0],
    components: [
      {
        component: "ffmpeg",
        fixesComponent: false,
        unresolvedAdvisoryIds: ids,
        unresolvedCandidateAdvisoryIds: ["CVE-2030-0001"],
      },
    ],
  };
  const verbose = await renderCandidates([candidate], "cli", true);
  expect(verbose).toContain(
    "        1 more without a per-advisory check\n          IDs: CVE-2030-0001",
  );
  expect(verbose).not.toContain("ffmpeg:");
  // The row's five and the one without a check.
  expect(verbose).toContain("whether 6 bundled advisories apply.\n");
});

it("leaves an upgrade's component check and every ID to verbose text", async () => {
  const { candidates, inventory } = opencvCandidates();
  const [first] = candidates;
  if (!first) throw new Error("missing candidate");
  const ids = Array.from({ length: 150 }, (_, i) => `CVE-2026-${120000 + i}`);
  const [row] = first.componentCoverage;
  const render = (verbose: boolean) =>
    renderCandidates(
      [
        {
          ...first,
          coverageGaps: [{ ...inventory, component: "FFmpeg" }],
          componentCoverage: [
            {
              ...row,
              unresolvedAdvisoryCount: 150,
              reasons: [
                { ...row?.reasons[0], advisoryCount: 150, advisoryIds: ids },
              ],
            },
          ],
        },
      ],
      "cli",
      verbose,
    );
  const compact = await render(false);
  expect(compact).not.toContain("could not identify all components");
  expect(compact).not.toContain("150");
  const verbose = await render(true);
  expect(verbose).toContain("could not identify all components");
  expect(verbose.replace(/\s+/g, " ")).toContain(`IDs: ${ids.join(", ")}`);
});

it("lists a candidate's rows in verbose batch text, with only the gaps they do not state", async () => {
  const { candidates } = opencvCandidates();
  const output = await renderCandidates(candidates, "cli", true);
  const text = output.replace(/\s+/g, " ");
  expect(text).toContain(
    "GitHits could not determine whether 5 bundled advisories apply. FFmpeg 9.0.2",
  );
  for (const { coverageGaps, componentCoverage } of candidates)
    for (const gap of coverageGaps) {
      // The statement and rows have the IDs that this check only counts.
      const stated =
        gap.reason === "upgrade_candidate_advisories_unresolved" ||
        componentCoverage.some(({ reasons }) =>
          reasons.some(({ advisoryIds }) =>
            (advisoryIds as string[]).includes(gap.advisoryId ?? ""),
          ),
        );
      expect(text.includes(`${gap.message} ${gap.nextStep}`)).toBe(!stated);
      if (gap.advisoryId) expect(text).toContain(gap.advisoryId);
    }
});

it.each([
  ["cli", false],
  ["cli", true],
  ["mcp", false],
  ["mcp", true],
] as const)(
  "leads a batch entry with findings and upgrades before what is undecided (%s, verbose=%s)",
  async (surface, verbose) => {
    const { candidates } = opencvCandidates();
    const service = createMockPackageIntelligenceService({
      packageVulnerabilitiesBatch: async () => [
        {
          assessment: {
            version: "1.0.0",
            assessmentStatus: "affected",
            assessmentComplete: false,
            assessmentReasons: [],
            coverageGaps: [
              {
                check: "advisory_sources",
                reason: "fixture",
                message: "Fixture release-wide message.",
                nextStep: "Fixture release-wide action.",
              },
            ],
            componentCoverage: [
              {
                component: "libbar",
                componentVersion: "3.0",
                platform: "any",
                unresolvedAdvisoryCount: 1,
                continuingAdvisoryCount: 0,
                reasons: [
                  {
                    summary: "Fixture reason.",
                    nextStep: "Fixture component action.",
                    progress: "stopped",
                    advisoryCount: 1,
                    advisoryIds: ["CVE-2030-0002"],
                  },
                ],
              },
            ],
            affectedVulnerabilityCount: 0,
            unknownVulnerabilityCount: 0,
            upgradePaths: [],
            findings: [],
            bundledAdvisoryGroups: [
              {
                component: "FFmpeg",
                componentVersion: "5.1.4",
                platform: "any",
                uncertaintyFlags: [],
                advisoryIds: ["CVE-2023-6605"],
                componentSeveritySummary: { highestScore: 8.5 },
              },
            ],
            bundledUpgradeGuidance: {
              status: "NO_VERIFIED_REPLACEMENT",
              coverageGaps: [],
              candidates: candidates as never,
            },
          },
        },
      ],
    });
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["pypi:demo@1.0.0"], { verbose }),
      { surface, width: 100 },
    );
    const lines = output.split("\n");
    const at = [
      "  Affected bundled components",
      "    Upgrade: demo 5.1.0.95",
      "  GitHits could not determine whether 1 more bundled advisory applies.",
      ...(verbose
        ? []
        : [
            surface === "cli"
              ? "  Reasons and IDs: githits pkg vulns 'pypi:demo@1.0.0' --verbose"
              : '  Reasons and IDs: pkg_vulns target="pypi:demo@1.0.0" verbose=true',
          ]),
      "  Incomplete checks for this release",
      "    Fixture release-wide message.",
      ...(verbose ? ["  Upgrade to demo 5.1.0.95"] : []),
    ].map((part) => lines.findIndex((line) => line.startsWith(part)));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  },
);

it.each(
  (["cli", "mcp"] as const).flatMap((surface) =>
    [false, true].map((verbose) => [surface, verbose] as const),
  ),
)(
  "places a check about one bundled component with it in batches and upgrades (%s, verbose=%s)",
  async (surface, verbose) => {
    const { candidates } = opencvCandidates();
    const [first] = candidates;
    const [ffmpeg] = first?.componentCoverage ?? [];
    if (!first || !ffmpeg) throw new Error("missing candidate");
    const about = (
      component: string | null,
      message: string,
      componentVersion: string | null = null,
    ) => ({
      check: "shipped_components",
      reason: "distribution_fix_unresolved",
      message,
      nextStep: "Fixture action.",
      retryAt: null,
      progress: "stopped",
      advisoryId: null,
      advisoryCount: null,
      component,
      componentVersion,
      platform: null,
    });
    const ids = ["CVE-2030-0001", "CVE-2030-0002"];
    const service = createMockPackageIntelligenceService({
      packageVulnerabilitiesBatch: async () => [
        {
          assessment: {
            version: "1.0.0",
            assessmentStatus: "affected",
            assessmentComplete: false,
            assessmentReasons: [],
            coverageGaps: [
              about("libbar", "Undecided row check.", "3.0"),
              about("libaff", "Affected component check.", "5.1.4"),
              about("libaff", "Unversioned component check."),
              about("libnone", "Unlisted component check."),
              about(null, "Release check."),
              {
                ...about("libbar", "No record for 2 libbar advisories."),
                componentVersion: "3.0",
                platform: "any",
                advisoryCount: 2,
                undecidedAdvisoryIds: ids,
              },
            ] as never,
            componentCoverage: [
              {
                component: "libbar",
                componentVersion: "3.0",
                platform: "any",
                unresolvedAdvisoryCount: 2,
                continuingAdvisoryCount: 0,
                reasons: [
                  {
                    summary: "Fixture reason.",
                    nextStep: "Fixture component action.",
                    progress: "stopped",
                    advisoryCount: 2,
                    advisoryIds: ids,
                  },
                ],
              },
            ],
            affectedVulnerabilityCount: 0,
            unknownVulnerabilityCount: 0,
            upgradePaths: [],
            findings: [],
            bundledAdvisoryGroups: [
              {
                component: "libaff",
                componentVersion: "5.1.4",
                platform: "any",
                uncertaintyFlags: [],
                advisoryIds: ["CVE-2023-6605"],
                componentSeveritySummary: { highestScore: 8.5 },
              },
            ],
            bundledUpgradeGuidance: {
              status: "NO_VERIFIED_REPLACEMENT",
              coverageGaps: [],
              candidates: [
                {
                  ...first,
                  coverageGaps: [
                    about(
                      ffmpeg.component,
                      "Upgrade row check.",
                      ffmpeg.componentVersion,
                    ),
                    about(ffmpeg.component, "Unversioned upgrade check."),
                    about("libnew", "Upgrade component check."),
                  ],
                },
              ] as never,
            },
          },
        },
      ],
    });
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["pypi:demo@1.0.0"], { verbose }),
      { surface, width: 120 },
    );
    const lines = output.split("\n");
    const before = (text: string) => {
      const at = lines.findIndex((line) => line.includes(text));
      expect(at).toBeGreaterThan(0);
      expect(output.split(text)).toHaveLength(2);
      return lines[at - 1];
    };
    // Compact text counts libbar's advisories and leaves its check to verbose.
    if (verbose)
      expect(before("Check incomplete: Undecided row check. Fixture")).toBe(
        "    libbar 3.0: 2 advisories",
      );
    else expect(output).not.toContain("Undecided row check.");
    expect(before("Check incomplete: Affected component check.")).toBe(
      "      IDs: CVE-2023-6605",
    );
    expect(before("      IDs: CVE-2023-6605")).toStartWith(
      "    libaff 5.1.4: 1 advisory",
    );
    // Without a version it is under no component, even the only one.
    expect(before("    libaff: Unversioned component check.")).toBe(
      "  Incomplete checks for bundled components",
    );
    expect(before("    libnone: Unlisted component check.")).toStartWith(
      "    libaff: Unversioned",
    );
    expect(before("    Release check. Fixture action.")).toBe(
      "  Incomplete checks for this release",
    );
    if (verbose)
      expect(before("Check incomplete: Upgrade row check.")).toStartWith(
        "      FFmpeg 9.0.2: 5 advisories",
      );
    else expect(output).not.toContain("Upgrade row check.");
    if (verbose)
      expect(before("      FFmpeg: Unversioned upgrade check.")).toBe(
        "    Incomplete checks for bundled components",
      );
    else expect(output).not.toContain("Unversioned upgrade check.");
    expect(output.includes("      libnew: Upgrade component check.")).toBe(
      verbose,
    );
    // What a check that counts its advisories adds follows its reason.
    expect(output).toContain(
      "  GitHits could not determine whether 2 more bundled advisories apply.\n",
    );
    expect(
      output.includes(
        "Also: No record for 2 libbar advisories. Fixture action.",
      ),
    ).toBe(verbose);
  },
);

describe("bundled libraries by severity", () => {
  // The backend sends them by name. CVE-2030-9 is in two artifacts.
  const libraries: [string, string, [string, number, string][]][] = [
    [
      "liba",
      "linux",
      [
        ["CVE-2030-1", 5, "MEDIUM"],
        ["CVE-2030-2", 6, "MEDIUM"],
      ],
    ],
    [
      "libb",
      "linux",
      [
        ["CVE-2030-3", 7.1, "HIGH"],
        ["CVE-2030-9", 9.8, "CRITICAL"],
      ],
    ],
    ["libb", "mac", [["CVE-2030-9", 9.8, "CRITICAL"]]],
    ["libc", "linux", [["CVE-2030-4", 8.1, "HIGH"]]],
  ];
  const opening =
    "5 advisories affect bundled components (1 critical, 2 high, 2 medium); none are known to affect the package itself.\n";
  const order = ["libb 1.0", "libc 1.0", "liba 1.0"];
  const expectOrder = (text: string) => {
    const at = order.map((name) => text.indexOf(name));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  };

  it.each(
    (["cli", "mcp"] as const).flatMap((surface) =>
      [false, true].map((verbose) => [surface, verbose] as const),
    ),
  )(
    "lead the report and a batch alike (%s, verbose=%s)",
    async (surface, verbose) => {
      const service = createMockPackageIntelligenceService({
        packageVulnerabilitiesBatch: async () => [
          {
            assessment: {
              version: "1.0.0",
              assessmentStatus: "affected",
              assessmentComplete: true,
              assessmentReasons: [],
              coverageGaps: [],
              affectedVulnerabilityCount: 0,
              unknownVulnerabilityCount: 0,
              upgradePaths: [],
              findings: [],
              bundledAdvisoryGroups: libraries.map(
                ([component, platform, advisories]) => ({
                  component,
                  componentVersion: "1.0",
                  platform,
                  uncertaintyFlags:
                    component === "libc" ? [] : ["DOWNSTREAM_PATCH_STATE"],
                  advisoryIds: advisories.map(([id]) => id),
                  componentSeveritySummary: {
                    highestScore: Math.max(...advisories.map(([, n]) => n)),
                  },
                  componentAdvisories: advisories.map(
                    ([advisoryId, severityScore, severityBand]) => ({
                      advisoryId,
                      severityScore,
                      severityBand,
                    }),
                  ),
                }),
              ),
            },
          },
        ],
      });
      const { output } = await renderVulnerabilityBatch(
        service,
        prepareVulnerabilityBatch(["pypi:demo@1.0.0"], { verbose }),
        { surface, width: 200 },
      );
      expect(output).toContain(opening);
      const caveat = "Vendor patches not checked for libb, liba.";
      expect(output).toContain(caveat);
      expectOrder(output);
      expect(output).toContain("      IDs: CVE-2030-9, CVE-2030-3\n");
      expect(output).toEndWith("      IDs: CVE-2030-2, CVE-2030-1");

      const single = formatPackageVulnerabilitiesTerminal(
        {
          package: { name: "demo", registry: "PYPI", version: "1.0.0" },
          security: {
            affectedVulnerabilityCount: 5,
            regularAffectedVulnerabilityCount: 0,
            nonAffectingVulnerabilityCount: 0,
            unknownVulnerabilityCount: 0,
            currentVersionAffected: true,
            vulnerabilities: [],
            bundledAdvisoryGroups: libraries.map(
              ([component, platform, advisories]) => ({
                component,
                componentVersion: "1.0",
                platform,
                uncertaintyFlags:
                  component === "libc" ? [] : ["DOWNSTREAM_PATCH_STATE"],
                componentAdvisories: advisories.map(
                  ([advisoryId, severityScore, severityBand]) => ({
                    advisoryId,
                    severityScore,
                    severityBand,
                  }),
                ),
                artifactPath: `${platform}.whl`,
                matchBasis: "VERIFIED_NATIVE_IDENTITY",
                advisoryCount: advisories.length,
                memberPaths: [],
                upstreamCommit: null,
                componentSeveritySummary: {
                  critical: 0,
                  high: 0,
                  medium: 0,
                  low: 0,
                  unscored: 0,
                  highestScore: null,
                },
              }),
            ),
          },
        } as never,
        { surface, verbose, terminalWidth: 200 },
      );
      expect(single).toContain(opening);
      expectOrder(single);
      // Every ID, most severe first.
      if (!verbose) {
        expect(single).toContain("IDs: CVE-2030-9, CVE-2030-3\n");
        expect(single).toContain(caveat);
      } else
        expect(single).toMatch(
          /CVE-2030-9[^\n]*\n[\s\S]*CVE-2030-3[\s\S]*CVE-2030-2[^\n]*\n[\s\S]*CVE-2030-1 /,
        );
    },
  );
});

describe("an incomplete batch result", () => {
  const unknown = (osvId: string) => ({
    osvId,
    summary: `${osvId} title`,
    sourceUrl: `https://osv.example/${osvId}`,
    severityScore: 5,
    severityType: "CVSS_V3",
    isMalicious: false,
    assessmentStatus: "unknown" as const,
    assessmentComplete: false,
    advisoryPublications: [],
  });
  const gap = (advisoryId: string, message: string) => ({
    reason: "fixture",
    message,
    nextStep: "Check the release notes.",
    advisoryId,
  });
  const render = async (over: object, verbose = false) => {
    const service = createMockPackageIntelligenceService({
      packageVulnerabilitiesBatch: async () => [
        {
          assessment: {
            version: "1.0.0",
            assessmentStatus: "unknown",
            assessmentComplete: false,
            assessmentReasons: [],
            coverageGaps: [],
            affectedVulnerabilityCount: 0,
            unknownVulnerabilityCount: 0,
            upgradePaths: [],
            findings: [],
            ...over,
          },
        },
      ],
    });
    const { output } = await renderVulnerabilityBatch(
      service,
      prepareVulnerabilityBatch(["pypi:demo@1.0.0"], { verbose }),
      { surface: "cli", width: 120 },
    );
    return output.split("\n").slice(3).join("\n");
  };

  it("says what is incomplete only where nothing else does", async () => {
    const verdict = "  No advisories are confirmed to affect this version.";
    expect(await render({})).toBe(
      `${verdict}\n  Some advisory results could not be determined.`,
    );
    expect(
      await render({ assessmentReasons: ["shipped_components_incomplete"] }),
    ).toBe(`${verdict}\n  Bundled-component checks are incomplete.`);
    // The undecided count already says it.
    const row = {
      component: "libfoo",
      componentVersion: "1",
      platform: "any",
      unresolvedAdvisoryCount: 1,
      continuingAdvisoryCount: 0,
      advisoryIds: ["CVE-2030-0001"],
      reasons: [],
    };
    expect(
      await render({
        assessmentReasons: ["shipped_components_incomplete"],
        componentCoverage: [row],
      }),
    ).toBe(
      [
        "  No advisories are confirmed to affect this version; GitHits could not determine whether 1 bundled advisory applies.",
        "  Reasons and IDs: githits pkg vulns 'pypi:demo@1.0.0' --verbose",
      ].join("\n"),
    );
    expect(
      await render({ coverageGaps: [gap("CVE-2030-0001", "Fixture check.")] }),
    ).toBe(
      `${verdict}\n\n  1 undecided advisory\n    Fixture check. Check the release notes.\n    Details: githits vulns CVE-2030-0001`,
    );
  });

  it("gives a listed advisory its check once, and keeps the others' section", async () => {
    const over = {
      unknownVulnerabilityCount: 1,
      findings: [unknown("CVE-2030-0001")],
      coverageGaps: [
        gap("CVE-2030-0001", "Fixture check."),
        gap("CVE-2030-0002", "Other check."),
      ],
    };
    const text = await render(over);
    expect(text).toContain(
      "[unknown]\n    CVE-2030-0001 title\n    Fixture check. Check the release notes.\n",
    );
    expect(text).toContain("  1 undecided advisory\n    Other check.");
    expect(text.split("Fixture check.")).toHaveLength(2);
    expect(text).not.toContain("could not be determined");
    // Several findings with one reason keep it in their section.
    const shared = await render({
      ...over,
      unknownVulnerabilityCount: 2,
      findings: [unknown("CVE-2030-0001"), unknown("CVE-2030-0002")],
      coverageGaps: ["CVE-2030-0001", "CVE-2030-0002"].map((id) =>
        gap(id, "Fixture check."),
      ),
    });
    expect(shared).toContain("  2 undecided advisories\n    Fixture check.");
    expect(shared.split("Fixture check.")).toHaveLength(2);
    // An advisory's own check stands apart from the one it shares.
    const mixed = await render({
      ...over,
      unknownVulnerabilityCount: 3,
      findings: [],
      coverageGaps: [
        gap("CVE-2030-0002", "Own check."),
        ...["CVE-2030-0001", "CVE-2030-0002", "CVE-2030-0003"].map((id) =>
          gap(id, "Fixture check."),
        ),
      ],
    });
    expect(mixed).toContain(
      [
        "  3 undecided advisories",
        "    Fixture check. Check the release notes.",
        "    IDs: CVE-2030-0001, CVE-2030-0002, CVE-2030-0003",
        "    Own check. Check the release notes.",
        "    Details: githits vulns CVE-2030-0002",
      ].join("\n"),
    );
  });

  it("offers no review without an upgrade that helps", async () => {
    const bundled = (status: string) =>
      render({
        assessmentStatus: "affected",
        assessmentComplete: true,
        bundledAdvisoryGroups: [
          {
            component: "libfoo",
            componentVersion: "1",
            platform: "any",
            uncertaintyFlags: [],
            advisoryIds: ["CVE-2030-0001"],
            componentSeveritySummary: { highestScore: 5 },
          },
        ],
        bundledUpgradeGuidance: { status, coverageGaps: [], candidates: [] },
      });
    for (const status of ["NO_NEWER_STABLE_RELEASE", "NO_VERIFIED_REPLACEMENT"])
      expect(await bundled(status)).not.toContain("upgrade-review");
  });
});

it("opens and orders a batch target as the single report does", async () => {
  // Newest first in the feed, which is not the order of the scores.
  const advisories = [
    { osvId: "GHSA-new", severityScore: 7.1, publishedAt: "2026-02-01" },
    { osvId: "GHSA-old", severityScore: 8.8, publishedAt: "2020-01-01" },
    { osvId: "GHSA-mid", severityScore: 5, publishedAt: "2023-01-01" },
  ].map((row) => ({ ...row, fixedInVersions: ["2.0.0"] }));
  const facts = {
    ...verifiedPaths({ version: "2.0.0", publication: "NOT_CHECKED" }),
    affectedVulnerabilityCount: 3,
    unknownVulnerabilityCount: 0,
    assessmentComplete: true,
  };
  const report: VulnerabilityReport = {
    package: { registry: "NPM", name: "demo", version: "1.0.0" },
    security: {
      ...facts,
      assessmentStatus: "AFFECTED",
      currentVersionAffected: true,
      nonAffectingVulnerabilityCount: 0,
      allVulnerabilityCount: 3,
      vulnerabilities: advisories.map((row) => ({
        ...row,
        assessmentStatus: "AFFECTED",
        affectsInspectedVersion: true,
      })),
    },
  };
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        assessment: {
          ...facts,
          version: "1.0.0",
          assessmentStatus: "affected",
          assessmentReasons: [],
          coverageGaps: [],
          findings: advisories.map(({ publishedAt: _, ...row }) => ({
            ...row,
            summary: null,
            sourceUrl: `https://osv.example/${row.osvId}`,
            severityType: "CVSS_V3",
            isMalicious: false,
            assessmentStatus: "affected" as const,
            assessmentComplete: true,
            advisoryPublications: [],
          })),
        },
      },
    ],
  });
  for (const surface of ["cli", "mcp"] as const)
    for (const verbose of [false, true]) {
      const single = formatPackageVulnerabilitiesTerminal(report, {
        surface,
        verbose,
        requestedVersion: "1.0.0",
      });
      const { output } = await renderVulnerabilityBatch(
        service,
        prepareVulnerabilityBatch(["npm:demo@1.0.0"], { verbose }),
        { surface, width: 80 },
      );
      for (const text of [single, output]) {
        expect(text.replace(/\s+/g, " ")).toContain(
          "3 advisories affect this version (2 high, 1 medium). Upgrade to 2.0.0 fixes all 3 advisories. GitHits has not finished checking whether 2.0.0 is published. Try again shortly.",
        );
        expect(
          [...text.matchAll(/^ {2}[a-z]+ +(GHSA-\S+)/gm)].map(([, id]) => id),
        ).toEqual(["GHSA-old", "GHSA-new", "GHSA-mid"]);
      }
    }
  // JSON keeps the order by date.
  expect(
    buildPackageVulnerabilitiesSuccessPayload(report).advisories?.map(
      ({ id }) => id,
    ),
  ).toEqual(["GHSA-new", "GHSA-old", "GHSA-mid"]);
});

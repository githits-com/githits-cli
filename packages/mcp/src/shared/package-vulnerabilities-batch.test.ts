import { expect, it } from "bun:test";
import { PackageIntelligenceVersionNotFoundError } from "@githits/core-internal";
import { createMockPackageIntelligenceService } from "../services/test-helpers.js";
import {
  prepareVulnerabilityBatch,
  renderVulnerabilityBatch,
} from "./package-vulnerabilities-batch.js";

it("renders and serializes contained changes on the matching batch finding", async () => {
  const sha = "b".repeat(40);
  const url = "https://example.test/commit/b";
  const advisoryUrl = "https://example.test/advisory";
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
              osvId: "GHSA-batch",
              sourceUrl: advisoryUrl,
              severityScore: null,
              severityType: null,
              isMalicious: false,
              assessmentStatus: "unknown",
              assessmentComplete: false,
              advisoryPublications: [],
              containedChanges: {
                inspectedCommitSha: null,
                items: [
                  {
                    sourceUrl: advisoryUrl,
                    kind: "MERGED_PULL",
                    referenceRole: "RELATED",
                    sourceId: "GHSA-batch",
                    linkedCommitSha: sha,
                    containedCommitSha: sha,
                    commitUrl: url,
                  },
                ],
                openChecks: [
                  { code: "FIRST_RELEASE" },
                  { code: "FIRST_RELEASE" },
                ],
              },
            },
          ],
        },
      },
    ],
  });
  const pins = ["npm:demo@1"];
  const options = { surface: "mcp" as const };
  const compact = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(pins, {}),
    options,
  );
  expect(compact.output).toContain("GHSA-batch | unknown");
  expect(compact.output).toContain("pull request merge bbbbbbbb");
  expect(compact.output.replace(/\s+/g, " ")).toContain(
    `${advisoryUrl} Linked changes not verified for 1 advisory: check the release history. Details: verbose=true`,
  );
  expect(compact.output).not.toContain(url);
  const verbose = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(pins, { verbose: true }),
    options,
  );
  expect(verbose.output).toContain(url);
  expect(verbose.output.split(advisoryUrl)).toHaveLength(2);
  const json = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(pins, { json: true }),
    options,
  );
  const finding = JSON.parse(json.output).results[0].assessment.findings[0];
  expect(finding.containedChanges.items[0].containedCommitSha).toBe(sha);
  expect(finding.containedChanges.openChecks).toHaveLength(2);
});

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
  expect(output.split("\n")).toContain(
    "Try: githits pkg vulns npm:demo@2 --verbose",
  );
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
  expect(text).toContain("2/3 complete, 1 incomplete");
  expect(text.match(/WARNING:/g)).toHaveLength(2);
  expect(text).toContain(
    "No known direct vulnerabilities found. WARNING: Django 4.2 security support ended 2026-04-07.",
  );
  expect(text).toContain(
    "Assessment incomplete | 0 affected, 0 unknown WARNING:",
  );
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
          upgradePaths: ["3"],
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
  expect(output).toContain("GHSA-example | unknown | severity unknown");
  expect(output).toContain(
    "Fix not reported\nhttps://example.org/original\nVerified upgrades: 3",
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
    expect(output).toContain("0/2 complete");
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
      expect(text).toContain("1/2 complete, 1 incomplete");
      expect(
        text.split(
          "GitHub and the project disagree about fixes in this version.",
        ),
      ).toHaveLength(2);
      expect(output.split("\n")).toContain(
        surface === "cli"
          ? "githits pkg vulns npm:glob@13.0.7"
          : 'pkg_vulns target="npm:glob@13.0.7"',
      );
      expect(text).not.toMatch(/future_reason/i);
      expect(
        text.split("Some advisory results could not be determined."),
      ).toHaveLength(2);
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
      for (const id of ["GHSA-right", "GHSA-other"])
        expect(text).toContain(
          id + " | affected | severity unknown GitHub's reviewed advisory",
        );
      expect(text).not.toContain("See which");
    }
});

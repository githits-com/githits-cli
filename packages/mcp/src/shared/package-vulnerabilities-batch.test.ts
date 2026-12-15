import { expect, it } from "bun:test";
import { PackageIntelligenceVersionNotFoundError } from "@githits/core-internal";
import { createMockPackageIntelligenceService } from "../services/test-helpers.js";
import {
  prepareVulnerabilityBatch,
  renderVulnerabilityBatch,
} from "./package-vulnerabilities-batch.js";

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

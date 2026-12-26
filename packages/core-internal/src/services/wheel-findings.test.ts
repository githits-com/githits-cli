import { describe, expect, it, mock } from "bun:test";
import { PackageIntelligenceServiceImpl } from "./package-intelligence-service.js";
import { createMockTokenProvider } from "./test-helpers.js";

const wheel = (platform: string, advisoryIds: string[]) => ({
  component: "libfoo",
  componentVersion: "1.0",
  platform,
  unresolvedAdvisoryCount: advisoryIds.length,
  continuingAdvisoryCount: 0,
  advisoryIds,
});
const info = (name: string) => ({
  package: { name, registry: "PYPI" },
  selectedVersion: {
    requestedVersion: "1.0.0",
    resolvedVersion: "1.0.0",
    isLatest: true,
    publishedAt: null,
    registryLatestDifference: null,
    registryRepository: null,
  },
  // The reference wheel alone.
  security: {
    selectedVersionAffected: false,
    assessmentStatus: "NON_AFFECTING",
    assessmentComplete: true,
    assessmentReasons: [],
    corpusChecks: [],
    coverageGaps: [],
    componentCoverage: [wheel("glibc", ["CVE-9"])],
    undecidedOutsideComponentsCount: 0,
    affectedVulnerabilityCount: 0,
    unknownVulnerabilityCount: 0,
  },
  advisoryHistory: { total: 3 },
});
const report = {
  assessmentStatus: "AFFECTED",
  assessmentComplete: false,
  findings: [
    { osvId: "GHSA-own", aliases: ["CVE-5"], assessmentStatus: "AFFECTED" },
    // Also a bundled one, under its alias.
    { osvId: "GHSA-both", aliases: ["CVE-1"], assessmentStatus: "AFFECTED" },
    { osvId: "GHSA-open", aliases: [], assessmentStatus: "UNKNOWN" },
  ],
  bundledAdvisoryGroups: [
    { advisoryIds: ["CVE-1", "CVE-2"] },
    { advisoryIds: ["CVE-2", "CVE-3"] },
  ],
  componentCoverage: [wheel("glibc", ["CVE-9"]), wheel("musl", ["CVE-8"])],
};

function serve(reports: object, status = 200) {
  const requests: { query: string; variables: { targets?: unknown } }[] = [];
  const fetchFn = mock((_url: unknown, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body));
    requests.push(request);
    const query: string = request.query;
    const body = query.includes("query PackageWheelFindings")
      ? reports
      : query.includes("packageInfoBatch")
        ? {
            data: {
              packageInfoBatch: request.variables.targets.map(
                ({ name }: { name: string }) => ({ info: info(name) }),
              ),
            },
          }
        : { data: { packageInfo: info(request.variables.name) } };
    return Promise.resolve(
      Response.json(body, body === reports ? { status } : undefined),
    );
  });
  const service = new PackageIntelligenceServiceImpl(
    "https://pkgseer.test",
    createMockTokenProvider(),
    fetchFn as unknown as typeof fetch,
  );
  return { service, requests };
}
const rows = (...assessments: (object | null)[]) =>
  assessments.map((assessment) => ({ assessment }));
const target = {
  registry: "PYPI",
  packageName: "demo",
  version: "1.0.0",
} as const;

describe("package overview over every wheel", () => {
  it("counts each affected advisory once in text, from a minimal selection", async () => {
    const { service, requests } = serve({
      data: { packageVulnerabilitiesBatch: rows(report) },
    });
    const { security } = await service.packageSummary({
      ...target,
      view: "text",
    });
    expect(security).toMatchObject({
      // CVE-1, CVE-2, CVE-3 and GHSA-own.
      vulnerabilityCount: 4,
      hasCurrentVulnerabilities: true,
      assessmentStatus: "AFFECTED",
      assessmentComplete: false,
      allVulnerabilityCount: 3,
    });
    expect(security?.componentCoverage).toHaveLength(2);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.variables).toEqual({
      targets: [{ registry: "PYPI", name: "demo", version: "1.0.0" }],
    });
    expect(requests[1]?.query.replace(/\s+/g, " ")).toBe(
      "query PackageWheelFindings($targets: [PackageVulnerabilityTargetInput!]!) { packageVulnerabilitiesBatch(targets: $targets) { assessment { assessmentStatus assessmentComplete findings { osvId aliases assessmentStatus } bundledAdvisoryGroups { advisoryIds } componentCoverage { component componentVersion platform unresolvedAdvisoryCount continuingAdvisoryCount advisoryIds } } } }",
    );
  });

  it("sends nothing more for JSON or another registry", async () => {
    for (const params of [{ ...target, view: "json" }, target] as const) {
      const { service, requests } = serve({});
      expect(
        (await service.packageSummary(params)).security?.vulnerabilityCount,
      ).toBe(0);
      expect(requests).toHaveLength(1);
    }
    const { service, requests } = serve({});
    await service.packageSummaryBatch({
      targets: [{ registry: "NPM", packageName: "demo" }],
      view: "text",
    });
    expect(requests).toHaveLength(1);
  });

  it("keeps the overview without a count when the second request fails", async () => {
    const { service } = serve({}, 500);
    const summary = await service.packageSummary({ ...target, view: "text" });
    expect(summary.package.name).toBe("demo");
    expect(summary.security?.vulnerabilityCount).toBeUndefined();
    expect(summary.security?.allVulnerabilityCount).toBe(3);
  });

  it("reports a refused second request and a caller's cancellation", async () => {
    const refused = serve({}, 403);
    await expect(
      refused.service.packageSummary({ ...target, view: "text" }),
    ).rejects.toThrow();
    const controller = new AbortController();
    const { service } = serve({
      get data() {
        controller.abort();
        return undefined;
      },
    });
    await expect(
      service.packageSummary(
        { ...target, view: "text" },
        { signal: controller.signal },
      ),
    ).rejects.toThrow();
  });

  it("asks once for the PyPI targets of a batch and gives no count for a failed report", async () => {
    const { service, requests } = serve({
      data: { packageVulnerabilitiesBatch: rows(report, null) },
      errors: [
        {
          message: "Timed out.",
          path: ["packageVulnerabilitiesBatch", 1, "assessment"],
          extensions: { code: "TIMEOUT" },
        },
      ],
    });
    const items = await service.packageSummaryBatch({
      targets: [
        target,
        { registry: "NPM", packageName: "other" },
        { ...target, packageName: "failed" },
      ],
      view: "text",
    });
    const security = items.map((item) =>
      "info" in item ? item.info.security : undefined,
    );
    expect(security.map((entry) => entry?.vulnerabilityCount)).toEqual([
      4,
      0,
      undefined,
    ]);
    expect(security[2]?.allVulnerabilityCount).toBe(3);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.variables.targets).toEqual([
      { registry: "PYPI", name: "demo", version: "1.0.0" },
      { registry: "PYPI", name: "failed", version: "1.0.0" },
    ]);
  });
});

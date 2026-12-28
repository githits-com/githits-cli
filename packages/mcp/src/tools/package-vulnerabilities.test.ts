import { describe, expect, it, mock } from "bun:test";
import type { VulnerabilityReport } from "@githits/core-internal";
import { PackageIntelligenceTargetNotFoundError } from "@githits/core-internal";
import { verifiedPaths } from "../../../core-internal/src/services/upgrade-path-test-helpers.js";
import {
  createMockPackageIntelligenceService,
  defaultVulnerabilityReport,
} from "../services/test-helpers.js";
import { createPackageVulnerabilitiesTool } from "./package-vulnerabilities.js";

function parseText(result: { content: Array<{ text: string }> }): unknown {
  return JSON.parse(result.content[0]?.text ?? "");
}

function transitiveVulnerabilityReport(): VulnerabilityReport {
  const report = structuredClone(defaultVulnerabilityReport);
  report.transitive = {
    affectedCount: 1,
    nonAffectingCount: 0,
    unknownCount: 0,
    totalCount: 1,
    advisoryScope: "AFFECTED",
    totalPackagesAnalyzed: 2,
    packageCount: 1,
    occurrenceCount: 1,
    packages: [
      {
        affectedCount: 1,
        nonAffectingCount: 0,
        unknownCount: 0,
        totalCount: 1,
        registry: "NPM",
        name: "body-parser",
        occurrenceCount: 1,
        occurrences: [
          {
            version: "1.19.0",
            affectsResolvedVersion: true,
            matchedAffectedVersionRanges: ["< 2.0.0"],
            fixVersionsAboveResolved: ["2.0.0"],
            nearestFixedVersion: "2.0.0",
            advisory: {
              osvId: "GHSA-body-parser",
              aliases: ["CVE-body-parser"],
              summary: "Body parser issue",
              severityScore: 8.0,
            },
          },
        ],
      },
    ],
  };
  return report;
}

describe("createPackageVulnerabilitiesTool — metadata", () => {
  it("registers the correct tool name, description, and schema keys", () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    expect(tool.name).toBe("pkg_vulns");
    expect(tool.description).toContain("NuGet, Maven, vcpkg, Packagist");
    expect(tool.description).toContain("vcpkg advisory coverage is partial.");
    expect(tool.description).toContain("Zig is unsupported.");
    expect(tool.description).toContain("source-reported fixes");
    // Default text lists every finding and transitive row; nothing is capped.
    expect(tool.description).toContain(
      "Default text lists every selected finding and transitive row compactly",
    );
    expect(tool.description).not.toContain("caps");
    expect(tool.description).not.toContain("Default text is capped");
    expect(tool.description).toContain(
      "Compare upstream advisory prerequisites with local build records.",
    );
    expect(tool.description).toContain(
      "Check package vulnerabilities and full advisory reports; never rely on memory.",
    );
    expect(tool.description).toContain(
      "Advisories can be published or revised after training; a cutoff disclaimer is not current evidence.",
    );
    expect(tool.description).toContain(
      '`{"target":"npm:next","advisory_scope":"all"}`',
    );
    expect(tool.description).toContain(
      "identifiers/aliases (CVEs when available)",
    );
    expect(tool.schema.include_transitive?.description).toContain(
      "dependency vulnerability evidence for the resolved graph",
    );
    expect(tool.schema.include_transitive?.description).toContain(
      "min_severity and advisory_scope apply to direct and transitive rows",
    );
    expect(tool.schema.include_transitive?.description).toContain(
      "include_withdrawn affects direct rows only",
    );
    expect(tool.schema.include_transitive?.description).toContain(
      "Transitive withdrawn advisories remain excluded",
    );
    expect(Object.keys(tool.schema).sort()).toEqual([
      "advisory_scope",
      "details",
      "format",
      "include_transitive",
      "include_withdrawn",
      "min_severity",
      "target",
      "targets",
      "verbose",
    ]);
    expect(tool.schema.target?.description).toContain(
      "npm:lodash@4.17.20 (exact)",
    );
    expect(tool.schema.target?.description).toContain(
      "npm:lodash@4 (numeric prefix)",
    );
    expect(tool.annotations?.readOnlyHint).toBe(true);
  });

  it("keeps the discovery sentence and first 80 characters stable", () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const firstSentence = tool.description.match(/^[^.]+\./)?.[0] ?? "";
    expect(firstSentence).toBe(
      "Check package vulnerabilities and full advisory reports; never rely on memory.",
    );
    expect(firstSentence.length).toBeLessThanOrEqual(79);
    expect(tool.description.slice(0, 80)).toBe(
      "Check package vulnerabilities and full advisory reports; never rely on memory. A",
    );
  });
});

describe("createPackageVulnerabilitiesTool — happy path", () => {
  it("calls service.packageVulnerabilities with normalised params", async () => {
    const packageVulnerabilities = mock(() =>
      Promise.resolve(defaultVulnerabilityReport),
    );
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities,
    });
    const tool = createPackageVulnerabilitiesTool(service);

    await tool.handler(
      {
        target: "npm:express@4.18.0",
        min_severity: "high",
        advisory_scope: "all",
        include_withdrawn: true,
      },
      {},
    );

    const calls = packageVulnerabilities.mock.calls as unknown as Array<
      [
        {
          registry: string;
          packageName: string;
          version?: string;
          minSeverity?: number;
          includeWithdrawn?: boolean;
          advisoryScope?: string;
        },
      ]
    >;
    expect(calls[0]?.[0]?.registry).toBe("NPM");
    expect(calls[0]?.[0]?.packageName).toBe("express");
    expect(calls[0]?.[0]?.version).toBe("4.18.0");
    expect(calls[0]?.[0]?.minSeverity).toBe(7.0);
    expect(calls[0]?.[0]?.includeWithdrawn).toBe(true);
    expect(calls[0]?.[0]?.advisoryScope).toBe("ALL");
  });

  it("normalizes a trimmed uppercase npm scoped pin exactly", async () => {
    const packageVulnerabilities = mock(() =>
      Promise.resolve(defaultVulnerabilityReport),
    );
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({ packageVulnerabilities }),
    );

    await tool.handler({ target: " NPM:@types/node@22.0.0 " }, {});

    expect(packageVulnerabilities).toHaveBeenCalledWith({
      registry: "NPM",
      packageName: "@types/node",
      version: "22.0.0",
      minSeverity: undefined,
      includeWithdrawn: undefined,
      includeTransitive: undefined,
      advisoryScope: undefined,
      includeTransitiveAdvisoryDetails: false,
      bundledGuidanceView: "text",
      includeVulnerabilityEvidence: false,
      compactEvidence: true,
    });
  });

  it("normalizes an unpinned npm target exactly", async () => {
    const packageVulnerabilities = mock(() =>
      Promise.resolve(defaultVulnerabilityReport),
    );
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({ packageVulnerabilities }),
    );

    await tool.handler({ target: "npm:express" }, {});

    expect(packageVulnerabilities).toHaveBeenCalledWith({
      registry: "NPM",
      packageName: "express",
      version: undefined,
      minSeverity: undefined,
      includeWithdrawn: undefined,
      includeTransitive: undefined,
      advisoryScope: undefined,
      includeTransitiveAdvisoryDetails: false,
      bundledGuidanceView: "text",
      includeVulnerabilityEvidence: false,
      compactEvidence: true,
    });
  });

  it.each([
    "go:github.com/gin-gonic/gin@1.2.3",
    "go:github.com/gin-gonic/gin@v1.2.3",
  ])("normalizes Go target %s exactly", async (target) => {
    const packageVulnerabilities = mock(() =>
      Promise.resolve(defaultVulnerabilityReport),
    );
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({ packageVulnerabilities }),
    );

    await tool.handler({ target }, {});

    expect(packageVulnerabilities).toHaveBeenCalledWith({
      registry: "GO",
      packageName: "github.com/gin-gonic/gin",
      version: "v1.2.3",
      minSeverity: undefined,
      includeWithdrawn: undefined,
      includeTransitive: undefined,
      advisoryScope: undefined,
      includeTransitiveAdvisoryDetails: false,
      bundledGuidanceView: "text",
      includeVulnerabilityEvidence: false,
      compactEvidence: true,
    });
  });

  it("normalizes a Swift target exactly while preserving name casing", async () => {
    const packageVulnerabilities = mock(() =>
      Promise.resolve(defaultVulnerabilityReport),
    );
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({ packageVulnerabilities }),
    );

    await tool.handler(
      { target: "swift:github.com/Apple/Swift-Argument-Parser@v1.5.0" },
      {},
    );

    expect(packageVulnerabilities).toHaveBeenCalledWith({
      registry: "SWIFT",
      packageName: "github.com/Apple/Swift-Argument-Parser",
      version: "v1.5.0",
      minSeverity: undefined,
      includeWithdrawn: undefined,
      includeTransitive: undefined,
      advisoryScope: undefined,
      includeTransitiveAdvisoryDetails: false,
      bundledGuidanceView: "text",
      includeVulnerabilityEvidence: false,
      compactEvidence: true,
    });
  });

  it("normalizes a Maven target exactly while preserving its colon", async () => {
    const packageVulnerabilities = mock(() =>
      Promise.resolve(defaultVulnerabilityReport),
    );
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({ packageVulnerabilities }),
    );

    await tool.handler(
      { target: "maven:org.apache.commons:commons-lang3@3.17.0" },
      {},
    );

    expect(packageVulnerabilities).toHaveBeenCalledWith({
      registry: "MAVEN",
      packageName: "org.apache.commons:commons-lang3",
      version: "3.17.0",
      minSeverity: undefined,
      includeWithdrawn: undefined,
      includeTransitive: undefined,
      advisoryScope: undefined,
      includeTransitiveAdvisoryDetails: false,
      bundledGuidanceView: "text",
      includeVulnerabilityEvidence: false,
      compactEvidence: true,
    });
  });

  it("uses the canonical Go version for wire and response comparisons", async () => {
    const goReport = structuredClone(defaultVulnerabilityReport);
    goReport.package = {
      name: "example.com/mod",
      registry: "GO",
      version: "v1.2.3",
    };
    const packageVulnerabilities = mock(() => Promise.resolve(goReport));
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({ packageVulnerabilities }),
    );

    const jsonResult = await tool.handler(
      {
        target: "go:example.com/mod@1.2.3",
        format: "json",
      },
      {},
    );
    const textResult = await tool.handler(
      {
        target: "go:example.com/mod@1.2.3",
      },
      {},
    );

    const calls = packageVulnerabilities.mock.calls as unknown as Array<
      [{ version?: string }]
    >;
    expect(calls.map(([params]) => params.version)).toEqual([
      "v1.2.3",
      "v1.2.3",
    ]);
    expect(
      (parseText(jsonResult) as { requestedVersion?: string }).requestedVersion,
    ).toBeUndefined();
    expect(textResult.content[0]?.text).not.toContain("(requested");
  });

  it("returns compact text on success by default", async () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const result = await tool.handler({ target: "npm:express" }, {});
    expect(result.isError).toBeUndefined();
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("express @ 4.18.0 | npm");
    expect(text).toContain("6 advisories affect this version");
    expect(() => JSON.parse(text)).toThrow();
  });

  it("returns complete text when verbose=true", async () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const result = await tool.handler(
      { target: "npm:express", verbose: true },
      {},
    );
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("GHSA-nnnn-nnnn-nnnn");
    expect(text).not.toContain("use -v");
    expect(text).not.toContain("... (+1 more");
  });

  it.each([undefined, false, true] as const)(
    "passes include_transitive=%s to the service without changing the direct request",
    async (includeTransitive) => {
      const packageVulnerabilities = mock(() =>
        Promise.resolve(defaultVulnerabilityReport),
      );
      const tool = createPackageVulnerabilitiesTool(
        createMockPackageIntelligenceService({ packageVulnerabilities }),
      );
      await tool.handler(
        {
          target: "npm:express",
          min_severity: "high",
          advisory_scope: "all",
          include_withdrawn: true,
          ...(includeTransitive === undefined
            ? {}
            : { include_transitive: includeTransitive }),
        },
        {},
      );
      const params = (
        packageVulnerabilities.mock.calls as unknown as Array<
          [
            {
              registry: string;
              packageName: string;
              minSeverity?: number;
              advisoryScope?: string;
              includeWithdrawn?: boolean;
              includeTransitive?: boolean;
            },
          ]
        >
      )[0]?.[0] as {
        registry: string;
        packageName: string;
        minSeverity?: number;
        advisoryScope?: string;
        includeWithdrawn?: boolean;
        includeTransitive?: boolean;
      };
      expect(params).toMatchObject({
        registry: "NPM",
        packageName: "express",
        minSeverity: 7.0,
        advisoryScope: "ALL",
        includeWithdrawn: true,
      });
      expect(params.includeTransitive).toBe(includeTransitive);
    },
  );

  it.each([
    ["normal text", { include_transitive: true }, false],
    [
      "verbose affected text",
      { include_transitive: true, verbose: true },
      false,
    ],
    [
      "verbose all text",
      { include_transitive: true, verbose: true, advisory_scope: "all" },
      true,
    ],
    [
      "verbose historical text",
      {
        include_transitive: true,
        verbose: true,
        advisory_scope: "non_affecting",
      },
      true,
    ],
    ["JSON affected", { include_transitive: true, format: "json" }, true],
  ] as const)(
    "passes transitive advisory details for %s",
    async (_label, args, expected) => {
      const packageVulnerabilities = mock(() =>
        Promise.resolve(defaultVulnerabilityReport),
      );
      const tool = createPackageVulnerabilitiesTool(
        createMockPackageIntelligenceService({ packageVulnerabilities }),
      );

      await tool.handler({ target: "npm:express", ...args }, {});

      const params = (
        packageVulnerabilities.mock.calls as unknown as Array<
          [
            {
              includeTransitive?: boolean;
              includeTransitiveAdvisoryDetails?: boolean;
            },
          ]
        >
      )[0]?.[0];
      expect(params).toMatchObject({
        includeTransitive: true,
        includeTransitiveAdvisoryDetails: expected,
      });
    },
  );

  it("renders and returns the complete transitive audit when requested", async () => {
    const report = transitiveVulnerabilityReport();
    const packageVulnerabilities = mock(() => Promise.resolve(report));
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({ packageVulnerabilities }),
    );
    const textResult = await tool.handler(
      { target: "npm:express", include_transitive: true },
      {},
    );
    expect(textResult.content[0]?.text).toContain("Resolved dependencies");
    expect(textResult.content[0]?.text).toContain("body-parser@1.19.0");
    const verboseResult = await tool.handler(
      {
        target: "npm:express",
        include_transitive: true,
        verbose: true,
      },
      {},
    );
    expect(verboseResult.content[0]?.text).toContain("nearest fix     2.0.0");
    expect(verboseResult.content[0]?.text).not.toContain("higher fixes");

    const jsonResult = await tool.handler(
      {
        target: "npm:express",
        include_transitive: true,
        format: "json",
      },
      {},
    );
    const payload = parseText(jsonResult) as {
      transitive?: { packages: Array<{ name: string }> };
    };
    expect(payload.transitive?.packages[0]?.name).toBe("body-parser");
    expect(
      (
        packageVulnerabilities.mock.calls as unknown as Array<
          [Record<string, unknown>]
        >
      )[0]?.[0],
    ).toMatchObject({
      includeTransitive: true,
    });
  });

  it("uses MCP-native follow-ups in default text", async () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const result = await tool.handler({ target: "npm:express" }, {});
    const text = result.content[0]?.text ?? "";
    // Six findings list as rows, all named, with MCP follow-ups only.
    expect(text).toMatch(/^ {2}unrated +GHSA-nnnn-nnnn-nnnn/m);
    expect(text).toContain("pkg_upgrade_review");
    expect(text).not.toMatch(/use -v|--verbose|githits /);
  });

  it("returns JSON-stringified lean envelope when format=json", async () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const result = await tool.handler(
      { target: "npm:express", format: "json" },
      {},
    );
    const payload = parseText(result) as Record<string, unknown>;
    expect(payload.registry).toBe("npm");
    expect(payload.name).toBe("express");
    expect(payload.version).toBe("4.18.0");
    expect((payload.summary as { total: number }).total).toBe(6);
  });

  it("echoes explicit filters in JSON", async () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const result = await tool.handler(
      {
        target: "npm:express",
        min_severity: "HIGH",
        advisory_scope: "non_affecting",
        include_withdrawn: true,
        format: "json",
      },
      {},
    );
    const payload = parseText(result) as { filter?: unknown };
    expect(payload.filter).toEqual({
      minSeverity: "high",
      advisoryScope: "non_affecting",
      includeWithdrawn: true,
    });
  });

  it("applies advisory scope to direct and transitive rows while withdrawal remains direct-only", async () => {
    const report = transitiveVulnerabilityReport();
    report.transitive = {
      affectedCount: 0,
      nonAffectingCount: 0,
      unknownCount: 0,
      totalCount: 0,
      advisoryScope: "ALL",
      totalPackagesAnalyzed: 0,
      packageCount: 0,
      occurrenceCount: 0,
      packages: [],
    };
    const packageVulnerabilities = mock(() => Promise.resolve(report));
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({ packageVulnerabilities }),
    );
    const result = await tool.handler(
      {
        target: "npm:express",
        min_severity: "high",
        advisory_scope: "all",
        include_withdrawn: true,
        include_transitive: true,
        format: "json",
      },
      {},
    );
    expect(parseText(result)).toMatchObject({
      filter: {
        minSeverity: "high",
        advisoryScope: "all",
        includeWithdrawn: true,
      },
      transitive: {
        withdrawnAdvisoriesIncluded: false,
      },
    });
    expect(
      (
        packageVulnerabilities.mock.calls as unknown as Array<
          [Record<string, unknown>]
        >
      )[0]?.[0],
    ).toMatchObject({
      minSeverity: 7.0,
      advisoryScope: "ALL",
      includeWithdrawn: true,
      includeTransitive: true,
    });
  });

  it("keeps actionable advisory fields in default JSON and provenance in verbose JSON", async () => {
    const report = structuredClone(defaultVulnerabilityReport);
    const row = report.security?.vulnerabilities?.[0];
    if (!row) throw new Error("Missing advisory fixture");
    row.relationship = "PACKAGE";
    row.assessmentComplete = true;
    row.evidence = [];
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({
        packageVulnerabilities: async () => report,
      }),
    );
    const normal = await tool.handler(
      { target: "npm:express", format: "json" },
      {},
    );
    const verbose = await tool.handler(
      {
        target: "npm:express",
        format: "json",
        verbose: true,
      },
      {},
    );
    const compact = parseText(normal);
    expect(compact).toHaveProperty(
      "advisories.0.advisoryUrl",
      `https://github.com/advisories/${row.osvId}`,
    );
    expect(compact).not.toHaveProperty("advisories.0.evidence");
    expect(compact).not.toHaveProperty("advisories.0.assessmentComplete");
    expect(compact).not.toHaveProperty("advisories.0.relationship");
    expect(parseText(verbose)).toHaveProperty("advisories.0.evidence", []);
  });

  it("surfaces requestedVersion when caller passes a real-diff version", async () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const result = await tool.handler(
      {
        target: "npm:express@4.17",
        format: "json",
      },
      {},
    );
    const payload = parseText(result) as { requestedVersion?: string };
    expect(payload.requestedVersion).toBe("4.17");
  });

  it("rejects tag-style versions with INVALID_ARGUMENT", async () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const result = await tool.handler(
      { target: "npm:express@v4.18.0", format: "json" },
      {},
    );
    expect(result.isError).toBe(true);
    const payload = parseText(result) as { code: string; error: string };
    expect(payload.code).toBe("INVALID_ARGUMENT");
    expect(payload.error).toContain("without a leading 'v'");
  });
});

describe("createPackageVulnerabilitiesTool — compact target validation", () => {
  it.each([
    "",
    "   ",
    "express",
    "npm:",
    "npm:express@",
    "madeup:express",
    "github:expressjs/express",
    "site:expressjs.com",
  ])(
    "rejects invalid compact target %j without calling service",
    async (target) => {
      const packageVulnerabilities = mock(() =>
        Promise.resolve(defaultVulnerabilityReport),
      );
      const tool = createPackageVulnerabilitiesTool(
        createMockPackageIntelligenceService({ packageVulnerabilities }),
      );

      const result = await tool.handler({ target, format: "json" }, {});

      expect(result.isError).toBe(true);
      expect(parseText(result)).toMatchObject({
        code: "INVALID_ARGUMENT",
        retryable: false,
      });
      expect(packageVulnerabilities).not.toHaveBeenCalled();
    },
  );
});

describe("createPackageVulnerabilitiesTool — validation errors via shared parsing and builder", () => {
  it("returns INVALID_ARGUMENT envelope for unsupported registry (zig)", async () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const result = await tool.handler(
      { target: "zig:foo", format: "json" },
      {},
    );
    expect(result.isError).toBe(true);
    const payload = parseText(result) as {
      code: string;
      retryable: boolean;
      error: string;
    };
    expect(payload.code).toBe("INVALID_ARGUMENT");
    expect(payload.retryable).toBe(false);
    expect(payload.error).toBe(
      "pkg vulns only supports npm, pypi, hex, crates, nuget, maven, vcpkg, packagist, rubygems, go, swift, and pub. Got: zig.",
    );
  });

  it("returns INVALID_ARGUMENT envelope for truly unknown registry", async () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const result = await tool.handler(
      { target: "foobar:serde", format: "json" },
      {},
    );
    expect(result.isError).toBe(true);
    const payload = parseText(result) as { code: string; error: string };
    expect(payload.code).toBe("INVALID_ARGUMENT");
    expect(payload.error.toLowerCase()).toContain("unsupported registry");
  });

  it("returns INVALID_ARGUMENT envelope for a missing package name", async () => {
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService(),
    );
    const result = await tool.handler({ target: "npm:", format: "json" }, {});
    expect(result.isError).toBe(true);
    const payload = parseText(result) as { code: string };
    expect(payload.code).toBe("INVALID_ARGUMENT");
  });
});

describe("createPackageVulnerabilitiesTool — service errors", () => {
  it("classifies PackageIntelligenceTargetNotFoundError as NOT_FOUND envelope", async () => {
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities: mock(() =>
        Promise.reject(
          new PackageIntelligenceTargetNotFoundError("Package not found"),
        ),
      ),
    });
    const tool = createPackageVulnerabilitiesTool(service);
    const result = await tool.handler(
      { target: "npm:ghost", format: "json" },
      {},
    );
    expect(result.isError).toBe(true);
    const payload = parseText(result) as { code: string };
    expect(payload.code).toBe("NOT_FOUND");
  });

  it("classifies unexpected Error as UNKNOWN", async () => {
    const service = createMockPackageIntelligenceService({
      packageVulnerabilities: mock(() => Promise.reject(new Error("boom"))),
    });
    const tool = createPackageVulnerabilitiesTool(service);
    const result = await tool.handler(
      { target: "npm:express", format: "json" },
      {},
    );
    expect(result.isError).toBe(true);
    const payload = parseText(result) as { code: string };
    expect(payload.code).toBe("UNKNOWN");
  });

  it("rethrows caller cancellation while transitive mode is requested", async () => {
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    controller.abort(reason);
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({
        packageVulnerabilities: mock(() => Promise.reject(reason)),
      }),
    );
    await expect(
      tool.handler(
        {
          target: "npm:express",
          include_transitive: true,
        },
        { signal: controller.signal },
      ),
    ).rejects.toBe(reason);
  });
});

describe("direct vulnerability batches", () => {
  const pin = "npm:demo@1";
  const assessment = {
    version: "1",
    assessmentStatus: "non_affecting",
    assessmentComplete: true,
    assessmentReasons: [],
    coverageGaps: [],
    affectedVulnerabilityCount: 0,
    unknownVulnerabilityCount: 0,
    nonAffectingVulnerabilityCount: 0,
    upgradePaths: [],
    findings: [],
  };
  it("rejects ambiguous targets, missing pins and scalar flags without any lookup", async () => {
    const service = createMockPackageIntelligenceService();
    const tool = createPackageVulnerabilitiesTool(service);
    for (const args of [
      {},
      { target: " ", targets: [] },
      { target: pin, targets: [pin] },
      { targets: Array(31).fill(pin) },
      { targets: [""] },
      { targets: ["npm:demo"] },
      { targets: ["npm:demo@"] },
      ...["details", "include_transitive", "include_withdrawn"].map((key) => ({
        targets: [pin],
        [key]: true,
      })),
      { targets: [pin], min_severity: "high" },
      { targets: [pin], advisory_scope: "affected" },
    ]) {
      const result = await tool.handler({ ...args, format: "json" }, {});
      expect(result.isError).toBe(true);
      expect(parseText(result)).toMatchObject({ code: "INVALID_ARGUMENT" });
      expect(result.content[0]?.text).not.toContain("Omit the");
    }
    expect(service.packageVulnerabilitiesBatch).not.toHaveBeenCalled();
    expect(service.packageVulnerabilities).not.toHaveBeenCalled();
  });
  it("keeps literal registry versions and duplicates and treats inactive controls as absent", async () => {
    const batch = mock(async () => Array(30).fill({ assessment }));
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({
        packageVulnerabilitiesBatch: batch,
      }),
    );
    const targets = [
      "go:example.org/demo@1.2.3",
      "vcpkg:openssl@3.6.1#2",
      "pypi:demo@1.2",
      ...Array(27).fill(pin),
    ];
    const result = await tool.handler(
      {
        target: " ",
        targets,
        include_transitive: false,
        include_withdrawn: false,
        details: false,
        min_severity: "",
        advisory_scope: " ",
        format: "json",
      },
      {},
    );
    expect(result.isError).toBeFalsy();
    expect(parseText(result)).toEqual({
      results: targets.map((target) => ({ target, assessment })),
    });
    expect(batch).toHaveBeenCalledWith({
      targets: [
        { registry: "GO", name: "example.org/demo", version: "1.2.3" },
        { registry: "VCPKG", name: "openssl", version: "3.6.1#2" },
        { registry: "PYPI", name: "demo", version: "1.2" },
        ...Array(27).fill({ registry: "NPM", name: "demo", version: "1" }),
      ],
      format: "json",
      verbose: false,
    });
  });
  it("keeps incomplete evidence distinct from a checked nonmatch and retains all findings", async () => {
    const finding = {
      osvId: "GHSA-1",
      summary: "Example title",
      fixedInVersions: ["1.1", "1.5.2"],
      sourceUrl: "https://example.test/1",
      aliases: ["CVE-1"],
      severityScore: 8,
      severityType: "CVSS",
      isMalicious: true,
      assessmentStatus: "unknown" as const,
      assessmentComplete: false,
      advisoryPublications: [
        { sourcePublisher: "github", url: "https://example.test/1" },
      ],
    };
    const tool = createPackageVulnerabilitiesTool(
      createMockPackageIntelligenceService({
        packageVulnerabilitiesBatch: async () => [
          { assessment },
          { assessment: { ...assessment, version: null } },
          { assessment: { ...assessment, assessmentStatus: "unsupported" } },
          {
            assessment: {
              ...assessment,
              version: "1.0",
              assessmentStatus: "unknown",
              unknownVulnerabilityCount: 1,
              findings: [finding],
              coverageGaps: [
                {
                  reason: "unresolved",
                  message: "Uncertain range",
                  nextStep: "Check upstream",
                  retryAt: "later",
                  advisoryId: "GHSA-1",
                },
              ],
              ...verifiedPaths("2.0"),
            },
          },
        ],
      }),
    );
    for (const verbose of [false, true]) {
      const result = await tool.handler(
        { targets: Array(4).fill(pin), verbose },
        {},
      );
      const text = result.content[0]?.text ?? "";
      expect(result.isError).toBeFalsy();
      expect(text.replace(/\s+/g, " ")).toContain(
        "Vulnerabilities: 0 of 4 targets affected, 1 with no known advisories, 2 with none confirmed, 1 not checked; 3 assessments incomplete.",
      );
      expect(text.match(/No known advisories/g)).toHaveLength(1);
      expect(text).toContain("Inspected version unconfirmed");
      expect(text).toContain("Inspected version: 1.0");
      expect(text).toContain("not supported");
      expect(text).toContain("  MALWARE | high  GHSA-1  [unknown]");
      expect(text.split("https://example.test/1")).toHaveLength(2);
      expect(text.includes("CVE-1")).toBe(verbose);
      expect(text).toContain("Example title");
      expect(text).toMatch(/fixed in +1\.1, 1\.5\.2 \(source-reported\)/);
      expect(text).toContain(
        '  pkg_upgrade_review registry="npm" package_name="demo" current_version="1.0" target_version="2.0"',
      );
      expect(text).toContain("Check upstream");
    }
  });
});
